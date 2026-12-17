import {
  CAMERA_CALL_SPECS,
  CAMERA_GRANTS_MAX,
  CAMERA_GRANTS_PAGE_MAX,
  CAMERA_SNAPSHOT_HOLD_SECONDS,
  CAMERA_SNAPSHOTS_PER_MINUTE,
  CAMERA_STREAMS_PER_MINUTE,
  type CameraCallName,
  type CameraGrantRow,
  type CameraLiveInput,
  type CameraLiveQuality,
  type CameraMediaOp,
  CameraRow,
  type CameraSnapshotPiece,
  cameraGrantOpens,
  cameraMediaRouteAllowed,
  cameraRouteAllowed,
  type HomeCallInput,
  type HomeCallName,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { SAAR_CAMERAS } from '@whombat/home-api/v2/examples';
import { boxId, randomBase32 } from './fakeBoxIds';
import { createDemoCameraLive } from './fakeCameraLive';
import { illustration } from './fakeIllustration';

export function isCameraCall(call: HomeCallName): call is CameraCallName {
  return Object.hasOwn(CAMERA_CALL_SPECS, call);
}

/** Live view (2.40) is a call of its own: it answers later, once the camera took a picture. */
export function isCameraLiveCall(call: HomeCallName): call is 'cameras.live' {
  return call === 'cameras.live';
}

/** The cameras whose source sends live frames, and in which qualities: the doorbell only, as its stream is. */
const LIVE_VIEW: ReadonlyMap<string, readonly CameraLiveQuality[]> = new Map([
  ['porch/front-door', ['low', 'medium']],
]);
const liveViewOf = (c: Camera) => LIVE_VIEW.get(`${c.source}/${c.camera}`) ?? [];
type Request = { [C in CameraCallName]: { call: C; input: HomeCallInput<C> } }[CameraCallName];
type Person = { name: string; role: HomeRole };
type Camera = { source: string; camera: string };
const same = (a: Camera, b: Camera) => a.source === b.source && a.camera === b.camera;
const iso = (ms: number) => new Date(ms).toISOString();
/** One demo box. A session is the connection itself, never a way in or a person id. */
export function createDemoCameras(
  now: () => number,
  find: (id: string) => Person | undefined,
  live: { wait?: (ms: number) => Promise<void>; everyMs?: number } = {},
) {
  const rows = SAAR_CAMERAS.map((row) => CameraRow.parse(row));
  for (const row of rows) if (row.last) row.last.at = iso(now() - 120000);
  const grants = new Map<string, CameraGrantRow>();
  const holds = new WeakMap<object, { grant: string; first: Omit<CameraSnapshotPiece, 'index' | 'data'> }>();
  // The doorbell is the only camera with media, and offers just the low stream.
  let stream: { session: string; person: string; grant: string; until: number } | undefined;
  const asks = new Map<string, number[]>();
  let revision = 1;

  function remove(grant: string) {
    if (!grants.delete(grant)) return;
    if (stream?.grant === grant) stream = undefined;
    revision++;
  }
  // Also called at each change of role. Changing back must never restore access.
  function refresh(at = now()) {
    if (stream && stream.until <= at) stream = undefined;
    for (const grant of grants.values()) {
      const current = find(grant.person);
      if (
        !current ||
        Date.parse(grant.until) <= at ||
        (current.role !== grant.roleNow && current.role === grant.role)
      ) {
        remove(grant.grant);
        continue;
      }
      if (grant.roleNow !== current.role) {
        grant.roleNow = current.role;
        if (stream?.grant === grant.grant) stream = undefined;
        revision++;
      }
      grant.name = current.name;
    }
  }

  // The caller has already checked the role, negotiated minor and call-specific input.
  function answer(
    name: CameraCallName,
    data: unknown,
    session: object,
    person: string | null,
    route: HomeRoute,
  ) {
    const { call, input } = { call: name, input: data } as Request;
    const at = now();
    const refused = (why: string) => ({
      status: 'refused',
      why,
      ...(call.startsWith('cameras.access') && { revision }),
    });
    if (!cameraRouteAllowed(call, route)) return refused('route');
    const lookup = (camera: Camera) =>
      [...grants.values()].find((g) => g.person === person && same(g, camera));
    // Capture the grant before pruning, so a request that crossed its deadline hears why.
    const held = call === 'cameras.snapshot' && input.action === 'piece' ? holds.get(session) : undefined;
    const grant = held ? grants.get(held.grant) : 'source' in input ? lookup(input) : undefined;
    refresh(at);
    switch (call) {
      case 'cameras': {
        const cameras = input.after
          ? []
          : rows.map((row) => {
              const grant = lookup(row);
              const media = row.media.filter(
                (op) =>
                  grant &&
                  cameraGrantOpens(grant, at) &&
                  grant.ops.includes(op) &&
                  cameraMediaRouteAllowed(op, route),
              );
              const liveView = media.includes('stream') ? liveViewOf(row) : [];
              return {
                ...row,
                media,
                snapshot: media.includes('snapshot') ? row.snapshot : [],
                stream: media.includes('stream') ? row.stream : [],
                // Live view's qualities only with the stream grant, and only for a camera that sends frames.
                ...(liveView.length ? { liveView: [...liveView] } : {}),
              };
            });
        return { cameras, next: null };
      }
      case 'cameras.access': {
        const { after } = input;
        const all = [...grants.values()];
        const start = after ? all.findIndex((g) => g.grant === after) + 1 : 0;
        const page = all.slice(start, start + CAMERA_GRANTS_PAGE_MAX);
        return {
          status: 'grants',
          revision,
          grants: page,
          next: start + page.length < all.length ? page.at(-1)?.grant : null,
        };
      }
      case 'cameras.access.set': {
        if (input.revision !== revision) return refused('stale');
        const target = find(input.person);
        if (!target) return refused('unknown_person');
        const prior = [...grants.values()].find((g) => g.person === input.person && same(g, input));
        if (prior) remove(prior.grant);
        else if (grants.size >= CAMERA_GRANTS_MAX) return refused('too_many');
        else revision++;
        const grant: CameraGrantRow = {
          grant: boxId('cg'),
          person: input.person,
          name: target.name,
          role: target.role,
          roleNow: target.role,
          source: input.source,
          camera: input.camera,
          ops: input.ops,
          from: iso(at),
          until: iso(at + input.days * 86400000),
        };
        grants.set(grant.grant, grant);
        return { status: 'granted', revision, grant };
      }
      case 'cameras.access.revoke': {
        if (input.revision !== revision) return refused('stale');
        if (!grants.has(input.grant)) return refused('unknown_grant');
        remove(input.grant);
        return { status: 'revoked', revision };
      }
      case 'cameras.stream.close': {
        if (stream && stream.person === person && input.session === stream.session) stream = undefined;
        return { status: 'closed' };
      }
    }
    const op: CameraMediaOp = call === 'cameras.snapshot' ? 'snapshot' : 'stream';
    const piece = !('source' in input);
    if (piece) {
      if (
        !held ||
        held.first.snapshot !== input.snapshot ||
        input.index !== 1 ||
        Date.parse(held.first.holds) <= at
      )
        return refused('unknown_snapshot');
      holds.delete(session);
    }
    if (!grant || grant.person !== person || !grant.ops.includes(op)) return refused('no_grant');
    if (Date.parse(grant.until) <= at) return refused('expired');
    if (!cameraGrantOpens(grant, at)) return refused('role_changed');

    const camera = rows.find((row) => same(row, grant));
    if (!camera) return refused('unknown_camera');
    if (piece) return { ...held?.first, index: 1, data: illustration.tail };
    const { source, camera: id, quality } = input;
    if (!camera[op].some((q) => q === quality)) return refused('not_supported');
    if (!camera.live || !camera.connected) return refused('not_live');
    if (op === 'stream' && stream) return refused('busy');
    const budget = `${person}/${op}`;
    const recent = (asks.get(budget) ?? []).filter((t) => t > at - 60000);
    if (recent.length >= (op === 'snapshot' ? CAMERA_SNAPSHOTS_PER_MINUTE : CAMERA_STREAMS_PER_MINUTE))
      return refused('budget');
    asks.set(budget, [...recent, at]);
    const until = Date.parse(grant.until);
    if (call === 'cameras.stream.open') {
      stream = {
        session: boxId('cs'),
        person,
        grant: grant.grant,
        until: Math.min(at + input.seconds * 1000, until),
      };
      return {
        status: 'open',
        source,
        camera: id,
        quality,
        session: stream.session,
        until: iso(stream.until),
        url: `rtsps://10.100.0.20:7441/${randomBase32()}`,
      };
    }
    const first = {
      status: 'piece',
      snapshot: `sn_${randomBase32(22)}`,
      source,
      camera: id,
      quality: input.quality,
      contentType: 'image/jpeg',
      taken: iso(at),
      holds: iso(at + CAMERA_SNAPSHOT_HOLD_SECONDS * 1000),
      bytes: illustration.bytes,
      sha256: illustration.sha256,
      count: 2,
    } as const;
    holds.set(session, { grant: grant.grant, first });
    return { ...first, index: 0, data: illustration.head };
  }

  // Live view checks the person's stream grant and the camera again at every read, as Home does.
  const liveView = createDemoCameraLive({
    now,
    ...live,
    source: {
      grant(person, camera, at) {
        // Found before pruning, so a grant that just ran out says so.
        const grant = [...grants.values()].find(
          (g) => g.person === person && same(g, camera) && g.ops.includes('stream'),
        );
        refresh(at);
        if (!grant) return { opens: false, why: 'no_grant' };
        if (Date.parse(grant.until) <= at) return { opens: false, why: 'expired' };
        if (!grants.has(grant.grant)) return { opens: false, why: 'no_grant' };
        if (!cameraGrantOpens(grant, at)) return { opens: false, why: 'role_changed' };
        return { opens: true, until: Date.parse(grant.until) };
      },
      camera(camera) {
        const row = rows.find((r) => same(r, camera));
        return row && { live: row.live, connected: row.connected, liveView: liveViewOf(row) };
      },
    },
  });

  return {
    answer,
    refresh,
    /** `cameras.live` in this session: it answers once the camera took a picture, or after waiting for one. */
    live: (input: CameraLiveInput, session: object, person: string | null, route: HomeRoute) =>
      person
        ? liveView.answer(input, session, person, route)
        : Promise.resolve(
            input.action === 'close'
              ? ({ status: 'closed' } as const)
              : input.action === 'open'
                ? ({ status: 'refused', why: 'no_grant' } as const)
                : ({ status: 'ended', why: 'unknown_view' } as const),
          ),
    /** The made-up camera's faults (`DEMO_CAMERA_LIVE_FAULTS`), for tests and the harness. */
    liveFault: liveView.fault,
    end: (session: object) => {
      holds.delete(session);
      liveView.end(session);
    },
  };
}
