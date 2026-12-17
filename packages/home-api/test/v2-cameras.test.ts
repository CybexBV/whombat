import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HOME_LINK_FRAME_MAX_BYTES, HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../src/sizes.js';
import {
  CAMERA_CALL_EXAMPLES,
  CAMERA_GRANTS,
  CAMERA_PEOPLE,
  CAMERA_REFS,
  CAMERA_STREAM_URL,
  CAMERAS_REFUSED,
  FRONT_DOOR_PIECES,
  FRONT_DOOR_RING_SOURCE,
  FRONT_DOOR_SNAPSHOT,
  SAAR_CAMERAS,
  WORKSHOP_EXAMPLES,
} from '../src/v2/examples.js';
import {
  AppFrame,
  answerForMinor,
  askerRefusal,
  CAMERA_ACCESS_REFUSALS,
  CAMERA_CALL_NAMES,
  CAMERA_CALL_ROUTES,
  CAMERA_GRANT_MAX_DAYS,
  CAMERA_SNAPSHOT_HOLD_SECONDS,
  CAMERA_SNAPSHOT_MAX_BYTES,
  CAMERA_SNAPSHOT_PIECE_BYTES,
  CAMERA_SNAPSHOT_PIECES_MAX,
  CAMERA_SNAPSHOT_REFUSALS,
  CAMERA_STREAM_REFUSALS,
  CAMERAS_PAGE_MAX,
  CameraAccessOutput,
  CameraAccessRevokeOutput,
  CameraAccessSetInput,
  CameraAccessSetOutput,
  CameraGrantRow,
  CameraRow,
  CameraSnapshotOutput,
  CameraSnapshotPiece,
  CameraStreamCloseOutput,
  CameraStreamOpenOutput,
  CameraStreamUrl,
  CamerasOutput,
  cameraAccessRefusal,
  cameraFieldsHold,
  cameraGrantOpens,
  cameraMediaRefusal,
  cameraMediaRouteAllowed,
  cameraRouteAllowed,
  cameraSnapshotNext,
  cameraSnapshotPieceBytes,
  cameraSnapshotPieceCount,
  cameraSnapshotPieceFollows,
  camerasAnswerFor,
  camerasView,
  EventSourceRow,
  eventSourceShownAt,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CAMERAS_MINOR,
  HOME_INCIDENT_ALERTS_MINOR,
  type HomeAsker,
  HomeLiveMessage,
  isCameraStreamUrl,
  liveForMinor,
  type CameraSnapshotPiece as Piece,
  RulesWorkshopOutput,
  readCall,
  withoutCameraSources,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member'): HomeAsker => ({ who: 'person', role });
const screen: HomeAsker = { who: 'screen', jobs: ['screens'] };
const agent: HomeAsker = { who: 'agent', role: 'owner', jobs: ['agents', 'screens'] };
const at = (iso: string) => Date.parse(iso);

/** A snapshot of `bytes` invented bytes, starting as a JPEG does, in its pieces as the Home box sends them. */
function pieces(bytes: number): Piece[] {
  const image = Buffer.alloc(bytes, 7);
  image[0] = 0xff;
  image[1] = 0xd8;
  const sha256 = createHash('sha256').update(image).digest('hex');
  const count = cameraSnapshotPieceCount(bytes);
  return Array.from({ length: count }, (_, index) =>
    CameraSnapshotPiece.parse({
      ...FRONT_DOOR_PIECES[0],
      bytes,
      sha256,
      count,
      index,
      data: image
        .subarray(index * CAMERA_SNAPSHOT_PIECE_BYTES, (index + 1) * CAMERA_SNAPSHOT_PIECE_BYTES)
        .toString('base64'),
    }),
  );
}

describe('Home API 2.31: cameras', () => {
  it('is minor 31, and below it every camera call is unknown', () => {
    expect(HOME_CAMERAS_MINOR).toBe(31);
    expect(HOME_CAMERAS_MINOR).toBe(HOME_INCIDENT_ALERTS_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_CAMERAS_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_CAMERAS_MINOR).sort()).toEqual(
      [...CAMERA_CALL_NAMES].sort(),
    );
    for (const call of CAMERA_CALL_NAMES) {
      const { input } = CAMERA_CALL_EXAMPLES[call];
      expect(readCall('home_box', call, input, 30, HOME_API.minor), call).toEqual({
        ok: false,
        error: { code: 'unknown_call', call },
      });
      // An older Home box doesn't know them either, whatever the app's minor.
      expect(readCall('home_box', call, input, HOME_API.minor, 30).ok, call).toBe(false);
      expect(readCall('home_box', call, input, 31, 31).ok, call).toBe(true);
      expect(readCall('whombat', call, input, 31, 31).ok, call).toBe(false);
    }
  });

  it('lets everyone list cameras, a screen only with its job, and never an assistant', () => {
    for (const role of ['owner', 'admin', 'member'] as const)
      expect(askerRefusal('cameras', person(role))).toBeNull();
    expect(askerRefusal('cameras', screen)).toBeNull();
    expect(askerRefusal('cameras', { who: 'screen', jobs: [] })).toEqual({ code: 'job_off', job: 'screens' });
    expect(askerRefusal('cameras', agent)).toEqual({ code: 'not_allowed', need: 'member' });
  });

  it('keeps media to people and grants to the owner, never a screen or an assistant', () => {
    for (const call of ['cameras.snapshot', 'cameras.stream.open', 'cameras.stream.close'] as const) {
      expect(askerRefusal(call, person('member')), call).toBeNull();
      expect(askerRefusal(call, screen), call).toEqual({ code: 'not_allowed', need: 'member' });
      expect(askerRefusal(call, agent), call).toEqual({ code: 'not_allowed', need: 'member' });
    }
    for (const call of ['cameras.access', 'cameras.access.set', 'cameras.access.revoke'] as const) {
      expect(askerRefusal(call, person('owner')), call).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(call, person(role)), call).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(call, screen), call).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(call, agent), call).toEqual({ code: 'not_allowed', need: 'owner' });
    }
    for (const call of CAMERA_CALL_NAMES) {
      expect(HOME_CALLS[call].agents, call).toBe(false);
      expect(HOME_CALLS[call].screens, call).toBe(call === 'cameras');
      expect(HOME_CALLS[call].whombatOwner, call).toBe(false);
    }
  });

  it('never sends media through a Whombat, and a stream only on the home network', () => {
    expect(CAMERA_CALL_ROUTES['cameras.snapshot']).toEqual(['home_network', 'own_link']);
    expect(CAMERA_CALL_ROUTES['cameras.stream.open']).toEqual(['home_network']);
    for (const route of ['home_network', 'own_link', 'whombat'] as const) {
      expect(cameraRouteAllowed('cameras', route)).toBe(true);
      // Closing only takes access away.
      expect(cameraRouteAllowed('cameras.stream.close', route)).toBe(true);
    }
    expect(cameraRouteAllowed('cameras.snapshot', 'whombat')).toBe(false);
    expect(cameraRouteAllowed('cameras.stream.open', 'own_link')).toBe(false);
    expect(cameraRouteAllowed('cameras.stream.open', 'whombat')).toBe(false);
    for (const call of ['cameras.access', 'cameras.access.set', 'cameras.access.revoke'] as const) {
      expect(cameraRouteAllowed(call, 'whombat'), call).toBe(false);
      expect(cameraRouteAllowed(call, 'own_link'), call).toBe(true);
    }
    expect(cameraMediaRouteAllowed('snapshot', 'own_link')).toBe(true);
    expect(cameraMediaRouteAllowed('stream', 'own_link')).toBe(false);
    expect(camerasView(30, { role: 'owner', route: 'home_network' })).toEqual({ view: 'older' });
    expect(camerasView(31, { role: 'owner', route: 'home_network' })).toEqual({
      view: 'shown',
      snapshot: true,
      stream: true,
      grants: true,
    });
    expect(camerasView(31, { role: 'admin', route: 'home_network' })).toMatchObject({ grants: false });
    expect(camerasView(31, { role: 'owner', route: 'whombat' })).toEqual({
      view: 'shown',
      snapshot: false,
      stream: false,
      grants: false,
    });
  });

  it('gives a screen event state only, copied field by field, and an assistant nothing', () => {
    const answer = CamerasOutput.parse(CAMERA_CALL_EXAMPLES.cameras.output);
    expect(camerasAnswerFor(person('member'), answer)).toBe(answer);
    expect(camerasAnswerFor(agent, answer)).toEqual({ cameras: [], next: null });
    const later = {
      ...answer,
      cameras: answer.cameras.map((c) => ({
        ...c,
        url: CAMERA_STREAM_URL,
        grant: CAMERA_REFS.saarFrontDoor,
      })),
    };
    const shown = camerasAnswerFor(screen, later);
    expect(CamerasOutput.safeParse(shown).success).toBe(true);
    for (const row of shown.cameras) {
      expect(row.media).toEqual([]);
      expect(row.snapshot).toEqual([]);
      expect(row.stream).toEqual([]);
      expect(Object.keys(row).sort()).toEqual(Object.keys(CameraRow.parse(SAAR_CAMERAS[1])).sort());
    }
    expect(shown.cameras[0]?.active).toEqual(['person']);
    expect(shown.cameras[0]?.last).toEqual(SAAR_CAMERAS[0].last);
    const text = JSON.stringify(shown);
    for (const secret of ['rtsps', CAMERA_REFS.saarFrontDoor, CAMERA_REFS.snapshot])
      expect(text).not.toContain(secret);
  });

  it('lists a camera strictly: no vendor id, no address, qualities only with a grant', () => {
    const [front, gate] = SAAR_CAMERAS;
    expect(CameraRow.safeParse(front).success).toBe(true);
    for (const extra of [
      { id: '65a1b2c3d4e5f60718293a4b' },
      { url: CAMERA_STREAM_URL },
      { host: '10.100.0.20' },
      { grant: CAMERA_REFS.saarFrontDoor },
      { zones: ['path'] },
    ])
      expect(CameraRow.safeParse({ ...front, ...extra }).success, JSON.stringify(extra)).toBe(false);
    expect(CameraRow.safeParse({ ...gate, snapshot: ['standard'] }).success).toBe(false);
    expect(CameraRow.safeParse({ ...front, stream: [] }).success).toBe(false);
    expect(CameraRow.safeParse({ ...front, media: ['snapshot', 'snapshot'] }).success).toBe(false);
    expect(CameraRow.safeParse({ ...front, active: ['face'] }).success).toBe(false);
    expect(CameraRow.safeParse({ ...front, source: 'Porch' }).success).toBe(false);
    expect(CameraRow.safeParse({ ...front, last: { kind: 'doorbell', at: 1_766_004_000_000 } }).success).toBe(
      false,
    );
    expect(CamerasOutput.safeParse({ cameras: [front, front], next: null }).success).toBe(false);
    const many = Array.from({ length: CAMERAS_PAGE_MAX + 1 }, (_, i) => ({ ...gate, camera: `gate-${i}` }));
    expect(CamerasOutput.safeParse({ cameras: many, next: null }).success).toBe(false);
    expect(CamerasOutput.safeParse({ cameras: many.slice(0, CAMERAS_PAGE_MAX), next: 'p2' }).success).toBe(
      true,
    );
  });

  it('sends a snapshot in pieces that join to the announced bytes and digest', () => {
    const [first, second] = FRONT_DOOR_PIECES.map((p) => CameraSnapshotPiece.parse(p)) as [Piece, Piece];
    expect(cameraSnapshotPieceCount(FRONT_DOOR_SNAPSHOT.bytes)).toBe(2);
    expect(cameraSnapshotNext(first, 1, at(first.taken))).toEqual({
      action: 'piece',
      snapshot: CAMERA_REFS.snapshot,
      index: 1,
    });
    expect(cameraSnapshotPieceFollows(first, second, 1)).toBe(true);
    expect(cameraSnapshotNext(first, 2, at(first.taken))).toBeNull();
    const image = Buffer.concat([first, second].map((p) => Buffer.from(p.data, 'base64')));
    expect(image.length).toBe(first.bytes);
    expect(createHash('sha256').update(image).digest('hex')).toBe(first.sha256);
    expect([image[0], image[1], image.at(-2), image.at(-1)]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    // The rest is asked only while it is held.
    expect(cameraSnapshotNext(first, 1, at(first.holds))).toBeNull();
    // A piece of another snapshot, or out of place, spoils the picture.
    expect(cameraSnapshotPieceFollows(first, { ...second, sha256: 'a'.repeat(64) }, 1)).toBe(false);
    expect(cameraSnapshotPieceFollows(first, { ...second, snapshot: 'sn_AAAAAAAAAAAAAAAAAAAAAA' }, 1)).toBe(
      false,
    );
    expect(cameraSnapshotPieceFollows(first, first, 1)).toBe(false);
  });

  it('refuses a piece that is short, long, not a JPEG, miscounted or held too long', () => {
    const [first, second] = FRONT_DOOR_PIECES;
    expect(CameraSnapshotPiece.safeParse({ ...first, data: first.data.slice(4) }).success).toBe(false);
    expect(CameraSnapshotPiece.safeParse({ ...second, data: `AAAA${second.data}` }).success).toBe(false);
    expect(CameraSnapshotPiece.safeParse({ ...first, data: `iVBO${first.data.slice(4)}` }).success).toBe(
      false,
    );
    expect(CameraSnapshotPiece.safeParse({ ...first, count: 3 }).success).toBe(false);
    expect(CameraSnapshotPiece.safeParse({ ...second, index: 2 }).success).toBe(false);
    expect(CameraSnapshotPiece.safeParse({ ...first, contentType: 'image/png' }).success).toBe(false);
    expect(CameraSnapshotPiece.safeParse({ ...first, bytes: CAMERA_SNAPSHOT_MAX_BYTES + 1 }).success).toBe(
      false,
    );
    expect(CameraSnapshotPiece.safeParse({ ...first, sha256: 'A'.repeat(64) }).success).toBe(false);
    const late = new Date(at(first.taken) + (CAMERA_SNAPSHOT_HOLD_SECONDS + 1) * 1000).toISOString();
    expect(CameraSnapshotPiece.safeParse({ ...first, holds: late }).success).toBe(false);
    expect(CameraSnapshotPiece.safeParse({ ...first, holds: '2026-12-17T21:39:59+01:00' }).success).toBe(
      false,
    );
    expect(CameraSnapshotPiece.safeParse({ ...first, path: '/snapshots/front.jpg' }).success).toBe(false);
  });

  it('carries the largest snapshot in 64 answers, each inside one message and one app frame', () => {
    expect(CAMERA_SNAPSHOT_PIECES_MAX).toBe(64);
    const all = pieces(CAMERA_SNAPSHOT_MAX_BYTES);
    expect(all).toHaveLength(CAMERA_SNAPSHOT_PIECES_MAX);
    const odd = pieces(CAMERA_SNAPSHOT_PIECE_BYTES * 3 + 5);
    expect(odd.map((p) => cameraSnapshotPieceBytes(p.bytes, p.index))).toEqual([
      CAMERA_SNAPSHOT_PIECE_BYTES,
      CAMERA_SNAPSHOT_PIECE_BYTES,
      CAMERA_SNAPSHOT_PIECE_BYTES,
      5,
    ]);
    for (const piece of [...all, ...odd]) {
      expect(CameraSnapshotOutput.safeParse(piece).success).toBe(true);
      const answer = homeJsonBytes({ ok: true, api: HOME_API, output: piece });
      expect(answer).toBeLessThanOrEqual(HOME_MESSAGE_MAX_BYTES);
      const frame = AppFrame.parse({ t: 'result', id: 'call-00000009', result: { ok: true, output: piece } });
      expect(homeJsonBytes(frame)).toBeLessThanOrEqual(HOME_LINK_FRAME_MAX_BYTES);
      // Far inside the app socket's message (256 KiB).
      expect(homeJsonBytes(frame)).toBeLessThan(262_144 / 4);
    }
    expect(cameraSnapshotPieceBytes(CAMERA_SNAPSHOT_MAX_BYTES, CAMERA_SNAPSHOT_PIECES_MAX)).toBe(0);
  });

  it('opens a stream only at a console’s address on the home network', () => {
    expect(isCameraStreamUrl(CAMERA_STREAM_URL)).toBe(true);
    expect(isCameraStreamUrl('rtsps://192.168.4.2:7441/Hm4qWz8RtYp2LsXc')).toBe(true);
    for (const url of [
      'rtsps://203.0.113.7:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://127.0.0.1:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://172.32.0.1:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://192.169.0.1:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://10.100.0.256:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://console.example.com:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://10.100.0.20:554/Hm4qWz8RtYp2LsXc',
      'rtsp://10.100.0.20:7441/Hm4qWz8RtYp2LsXc',
      'https://10.100.0.20:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://10.100.0.20:7441/short',
      'rtsps://user:pass@10.100.0.20:7441/Hm4qWz8RtYp2LsXc',
      'rtsps://10.100.0.20:7441/Hm4qWz8RtYp2LsXc?token=abc',
    ])
      expect(CameraStreamUrl.safeParse(url).success, url).toBe(false);
    const open = CAMERA_CALL_EXAMPLES['cameras.stream.open'].output;
    expect(CameraStreamOpenOutput.safeParse(open).success).toBe(true);
    expect(CameraStreamOpenOutput.safeParse({ ...open, url: undefined }).success).toBe(false);
    expect(CameraStreamOpenOutput.safeParse({ ...open, grant: CAMERA_REFS.saarFrontDoor }).success).toBe(
      false,
    );
    expect(CameraStreamOpenOutput.safeParse({ status: 'refused', why: 'busy' }).success).toBe(true);
    expect(CameraStreamOpenOutput.safeParse({ status: 'refused', why: 'unknown_snapshot' }).success).toBe(
      false,
    );
    // Closing answers the same whether the session was theirs, someone else's or long gone.
    expect(CameraStreamCloseOutput.safeParse({ status: 'closed' }).success).toBe(true);
    expect(CameraStreamCloseOutput.safeParse({ status: 'closed', was: 'open' }).success).toBe(false);
    expect(CameraStreamCloseOutput.safeParse({ status: 'refused', why: 'unknown_session' }).success).toBe(
      false,
    );
  });

  it('records the grantee’s role, voids a grant on any role change, and ends it within 90 days', () => {
    const [saar, daan] = CAMERA_GRANTS.map((g) => CameraGrantRow.parse(g)) as [
      CameraGrantRow,
      CameraGrantRow,
    ];
    const now = at('2026-12-17T21:40:00+01:00');
    expect(cameraGrantOpens(saar, now)).toBe(true);
    expect(cameraGrantOpens(daan, now)).toBe(false);
    expect(cameraGrantOpens({ ...daan, roleNow: 'admin' }, now)).toBe(true);
    expect(cameraGrantOpens(saar, at(saar.until))).toBe(false);
    const from = at(saar.from);
    const days = (n: number) => new Date(from + n * 86_400_000).toISOString();
    expect(CameraGrantRow.safeParse({ ...saar, until: days(CAMERA_GRANT_MAX_DAYS) }).success).toBe(true);
    expect(CameraGrantRow.safeParse({ ...saar, until: days(CAMERA_GRANT_MAX_DAYS + 1) }).success).toBe(false);
    expect(CameraGrantRow.safeParse({ ...saar, until: saar.from }).success).toBe(false);
    expect(CameraGrantRow.safeParse({ ...saar, by: CAMERA_PEOPLE.noor }).success).toBe(false);
    expect(CameraGrantRow.safeParse({ ...saar, ops: [] }).success).toBe(false);
    // The owner names a person; the role is the Home box's own.
    const set = CAMERA_CALL_EXAMPLES['cameras.access.set'];
    expect(CameraAccessSetInput.safeParse({ ...set.input, role: 'member' }).success).toBe(false);
    for (const days of [0, 1.5, CAMERA_GRANT_MAX_DAYS + 1])
      expect(CameraAccessSetInput.safeParse({ ...set.input, days }).success, String(days)).toBe(false);
    expect(CameraAccessSetInput.safeParse({ ...set.input, ops: ['stream', 'stream'] }).success).toBe(false);
    const granted = set.output;
    expect(CameraAccessSetOutput.safeParse(granted).success).toBe(true);
    expect(
      CameraAccessSetOutput.safeParse({ ...granted, grant: { ...granted.grant, roleNow: 'admin' } }).success,
    ).toBe(false);
  });

  it('changes grants only at the revision seen, with each call’s own refusals', () => {
    const list = CAMERA_CALL_EXAMPLES['cameras.access'].output;
    expect(CameraAccessOutput.safeParse(list).success).toBe(true);
    const [saar] = CAMERA_GRANTS;
    expect(
      CameraAccessOutput.safeParse({ ...list, grants: [saar, { ...saar, grant: CAMERA_REFS.saarRenewed }] })
        .success,
    ).toBe(false);
    expect(CameraAccessOutput.safeParse({ status: 'refused', why: 'route', revision: 7 }).success).toBe(true);
    expect(CameraAccessOutput.safeParse({ status: 'refused', why: 'stale', revision: 7 }).success).toBe(
      false,
    );
    for (const why of ['route', 'stale', 'unknown_person', 'too_many'])
      expect(CameraAccessSetOutput.safeParse({ status: 'refused', why, revision: 7 }).success, why).toBe(
        true,
      );
    expect(
      CameraAccessSetOutput.safeParse({ status: 'refused', why: 'unknown_grant', revision: 7 }).success,
    ).toBe(false);
    expect(CameraAccessSetOutput.safeParse({ status: 'refused', why: 'stale' }).success).toBe(false);
    for (const why of ['route', 'stale', 'unknown_grant'])
      expect(CameraAccessRevokeOutput.safeParse({ status: 'refused', why, revision: 8 }).success, why).toBe(
        true,
      );
    expect(
      CameraAccessRevokeOutput.safeParse({ status: 'refused', why: 'too_many', revision: 8 }).success,
    ).toBe(false);
    expect([...CAMERA_ACCESS_REFUSALS].sort()).toEqual(
      ['route', 'stale', 'too_many', 'unknown_grant', 'unknown_person'].sort(),
    );
  });

  it('says the camera runtime’s reasons in the contract’s words, and never more', () => {
    expect(cameraMediaRefusal('privilege_changed')).toBe('role_changed');
    expect(cameraMediaRefusal('drivers_unavailable')).toBe('not_live');
    expect(cameraMediaRefusal('source_not_live')).toBe('not_live');
    expect(cameraMediaRefusal('shared_screen')).toBe('no_grant');
    expect(cameraMediaRefusal('person_gone')).toBe('no_grant');
    for (const why of [
      'too_large',
      'not_an_image',
      'refused',
      'failed',
      'toString',
      '__proto__',
      'ECONNRESET',
    ])
      expect(cameraMediaRefusal(why), why).toBe('failed');
    for (const why of CAMERA_STREAM_REFUSALS) {
      expect(CAMERA_SNAPSHOT_REFUSALS).toContain(cameraMediaRefusal(why));
      expect(CAMERA_STREAM_REFUSALS).toContain(cameraMediaRefusal(why));
    }
    expect(cameraAccessRefusal('conflict')).toBe('stale');
    expect(cameraAccessRefusal('person_gone')).toBe('unknown_person');
    expect(cameraAccessRefusal('not_found')).toBe('unknown_grant');
    expect(cameraAccessRefusal('not_allowed')).toBe('route');
    expect(cameraAccessRefusal('hasOwnProperty')).toBe('stale');
  });

  it('refuses inputs it can’t take before anything else', () => {
    for (const { call, input } of CAMERAS_REFUSED) {
      const read = readCall('home_box', call, input, HOME_API.minor, HOME_API.minor);
      expect(read.ok, `${call} ${JSON.stringify(input).slice(0, 80)}`).toBe(false);
      if (!read.ok) expect(read.error.code).toBe('invalid_input');
    }
  });

  it('carries no credential, address or vendor id in any answer but the asker’s own stream', () => {
    const { 'cameras.stream.open': stream, ...rest } = CAMERA_CALL_EXAMPLES;
    const text = JSON.stringify(rest);
    for (const word of ['password', 'apiKey', 'token', 'secret', 'rtsps', '10.100.', 'certificate'])
      expect(text, word).not.toContain(word);
    expect(JSON.stringify(stream.output)).toContain('rtsps://');
  });
});

describe('Home API 2.31: camera rows in the workshop', () => {
  const sourcesPage = {
    ...WORKSHOP_EXAMPLES.sources.output,
    sources: [...WORKSHOP_EXAMPLES.sources.output.sources, FRONT_DOOR_RING_SOURCE],
    next: 'p2',
  };

  it('lists a camera row with choices of kind, area or zone only', () => {
    expect(EventSourceRow.safeParse(FRONT_DOOR_RING_SOURCE).success).toBe(true);
    expect(RulesWorkshopOutput.safeParse(sourcesPage).success).toBe(true);
    const field = FRONT_DOOR_RING_SOURCE.fields[0];
    const withField = (f: unknown) =>
      EventSourceRow.safeParse({ ...FRONT_DOOR_RING_SOURCE, fields: [{ ...field, field: f }] }).success;
    expect(withField({ type: 'choice', field: 'area', name: 'Where', options: ['zone', 'line'] })).toBe(true);
    expect(withField({ type: 'choice', field: 'zone', name: 'Zone', options: ['path', 'drive'] })).toBe(true);
    expect(withField({ type: 'choice', field: 'kind', name: 'What', options: ['doorbell', 'face'] })).toBe(
      false,
    );
    expect(withField({ type: 'choice', field: 'area', name: 'Where', options: ['view', 'room'] })).toBe(
      false,
    );
    expect(withField({ type: 'choice', field: 'colour', name: 'Colour', options: ['red', 'blue'] })).toBe(
      false,
    );
    expect(withField({ type: 'number', field: 'kind', name: 'Score', min: 0, max: 1, unit: '%' })).toBe(
      false,
    );
    expect(withField({ type: 'switch', field: 'zone', name: 'In a zone' })).toBe(false);
    expect(EventSourceRow.safeParse({ ...FRONT_DOOR_RING_SOURCE, methods: ['POST'] }).success).toBe(false);
    expect(EventSourceRow.safeParse({ ...FRONT_DOOR_RING_SOURCE, camera: 'front-door' }).success).toBe(false);
    expect(
      cameraFieldsHold([
        { type: 'choice', field: 'kind', options: ['person'] },
        { type: 'choice', field: 'kind', options: ['doorbell'] },
      ]),
    ).toBe(false);
  });

  it('hides camera rows from an app below 2.31, which can’t change who hears one', () => {
    const older = answerForMinor('rules.workshop', RulesWorkshopOutput.parse(sourcesPage), 30);
    expect(older.status).toBe('sources');
    if (older.status !== 'sources') return;
    expect(older.sources.map((s) => s.kind)).toEqual(['webhook', 'mqtt', 'calendar']);
    expect(older.next).toBe('p2');
    // What it hears is what 2.30 could read: no kind it doesn't know.
    expect(older.sources.every((s) => ['webhook', 'mqtt', 'calendar'].includes(s.kind))).toBe(true);
    for (const minor of [21, 29]) {
      const oldest = answerForMinor('rules.workshop', RulesWorkshopOutput.parse(sourcesPage), minor);
      expect(
        oldest.status === 'sources' && oldest.sources.some((s) => s.kind === 'camera'),
        String(minor),
      ).toBe(false);
    }
    const current = answerForMinor('rules.workshop', RulesWorkshopOutput.parse(sourcesPage), 31);
    expect(current.status === 'sources' && current.sources.at(-1)?.kind).toBe('camera');
    expect(eventSourceShownAt('camera', 30)).toBe(false);
    expect(eventSourceShownAt('camera', 31)).toBe(true);
    expect(eventSourceShownAt('webhook', 21)).toBe(true);
    // Other answers and other workshop pages are as they were.
    const templates = WORKSHOP_EXAMPLES.templates.output;
    expect(withoutCameraSources('rules.workshop', RulesWorkshopOutput.parse(templates))).toEqual(
      RulesWorkshopOutput.parse(templates),
    );
    const listed = CamerasOutput.parse(CAMERA_CALL_EXAMPLES.cameras.output);
    expect(withoutCameraSources('cameras', listed)).toBe(listed);
  });

  it('leaves live messages alone: cameras add none', () => {
    const message = HomeLiveMessage.parse({ kind: 'changed', what: ['rules'] });
    expect(liveForMinor(message, 30)).toEqual(liveForMinor(message, 31));
  });
});
