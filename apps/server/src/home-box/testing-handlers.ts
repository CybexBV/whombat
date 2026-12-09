import { randomBytes } from 'node:crypto';
import {
  type AppFrame,
  HOME_RELAY_PREFACE_MAX,
  type HomeRole,
  type JoinId,
  type LinkJob,
  type OwnLinkPending,
  type PeerIdString,
  type PersonId,
  readHomeRelayPreface,
  shortFingerprint,
  type WayInId,
} from '@whombat/home-api/v2';
import { type ByteStream, fingerprint } from '@whombat/secure-channel';

type AppCallResult = Extract<AppFrame, { t: 'result' }>['result'];

export interface FakeWayState {
  way: WayInId;
  kind: 'whombat' | 'phone' | 'browser';
  name: string;
  key: PeerIdString;
  jobs: LinkJob[];
  since: string;
}

export interface FakePersonState {
  person: PersonId;
  name: string;
  role: HomeRole;
  since: string;
  ways: FakeWayState[];
}

export interface FakeWaitingJoinState {
  join: JoinId;
  name: string;
  joiner: { kind: 'phone' | 'browser'; device: string; key: PeerIdString };
  link: { key: PeerIdString; device: string } | null;
  until: string;
  notify?: (outcome: { approved: false }) => void;
}

export interface FakeInviteState {
  invite: string;
  person: PersonId;
  kind: 'whombat' | 'app';
  code: string;
  made: string;
  until: string;
  used: boolean;
}

export interface FakeOwnLinkState {
  on: boolean;
  state: 'off' | 'connected';
  since: string | null;
}

/** The own Link as the Home box answers it: its state, and while on, the account code it still waits on. */
export interface FakeOwnLinkAnswer extends FakeOwnLinkState {
  pending?: OwnLinkPending | null;
}

export interface FakeBoxCallContext {
  readonly peerId: PeerIdString;
  readonly people: Map<PersonId, FakePersonState>;
  readonly waitingJoins: Map<JoinId, FakeWaitingJoinState>;
  readonly invites: Map<string, FakeInviteState>;
  readonly getOwnLink: () => FakeOwnLinkAnswer;
  readonly setOwnLink: (next: FakeOwnLinkState) => Promise<void>;
  readonly randomId: (prefix: 'hi') => string;
  readonly meOutputOf: (person: FakePersonState, currentWay: WayInId) => Record<string, unknown>;
  readonly personRowOf: (person: FakePersonState, forOwner: boolean) => Record<string, unknown>;
  readonly approveJoin: (joinId: JoinId, role: 'admin' | 'member') => { person: PersonId } | null;
  readonly removePerson: (personId: PersonId) => Promise<boolean>;
  readonly removeWay: (personId: PersonId, wayId: WayInId) => Promise<boolean>;
  readonly updateLinkJobs: (whombatKey: PeerIdString, jobs: readonly LinkJob[]) => Promise<void>;
}

/** Handles default Home API 2 app calls on `startFakeHomeBoxV2` when `onAppCall` is not overridden. */
export async function answerFakeHomeBoxCall(
  ctx: FakeBoxCallContext,
  live: { person: FakePersonState; way: FakeWayState },
  call: string,
  input: unknown,
): Promise<AppCallResult> {
  switch (call) {
    case 'me':
      return { ok: true, output: ctx.meOutputOf(live.person, live.way.way) };
    case 'me.rename':
      live.person.name = (input as { name: string }).name;
      return { ok: true, output: ctx.meOutputOf(live.person, live.way.way) };
    case 'me.ways.remove': {
      const { way } = input as { way: WayInId };
      if (live.person.ways.length <= 1) {
        return {
          ok: false,
          error:
            live.person.role === 'owner' ? { code: 'only_owner' } : { code: 'invalid_input', paths: ['way'] },
        };
      }
      return (await ctx.removeWay(live.person.person, way))
        ? { ok: true, output: { removed: true } }
        : { ok: false, error: { code: 'not_found', what: 'way' } };
    }
    case 'me.leave': {
      if (live.person.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
      await ctx.removePerson(live.person.person);
      return { ok: true, output: { left: true } };
    }
    case 'people': {
      const isOwner = live.person.role === 'owner';
      return {
        ok: true,
        output: {
          you: live.person.person,
          people: [...ctx.people.values()].map((p) => ctx.personRowOf(p, isOwner)),
        },
      };
    }
    case 'people.role': {
      const { person: pid, role } = input as { person: PersonId; role: 'admin' | 'member' };
      const target = ctx.people.get(pid);
      if (!target) return { ok: false, error: { code: 'not_found', what: 'person' } };
      if (target.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
      target.role = role;
      return { ok: true, output: ctx.personRowOf(target, true) };
    }
    case 'people.remove': {
      const { person: pid } = input as { person: PersonId };
      const target = ctx.people.get(pid);
      if (!target) return { ok: false, error: { code: 'not_found', what: 'person' } };
      if (target.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
      await ctx.removePerson(pid);
      return { ok: true, output: { removed: true } };
    }
    case 'people.ways.remove': {
      const { person: pid, way } = input as { person: PersonId; way: WayInId };
      const target = ctx.people.get(pid);
      if (!target) return { ok: false, error: { code: 'not_found', what: 'person' } };
      if (target.role === 'owner' && target.ways.length <= 1) {
        return { ok: false, error: { code: 'only_owner' } };
      }
      return (await ctx.removeWay(pid, way))
        ? { ok: true, output: { removed: true } }
        : { ok: false, error: { code: 'not_found', what: 'way' } };
    }
    case 'people.jobs': {
      const { way, jobs } = input as { way: WayInId; jobs: LinkJob[] };
      let foundWay: FakeWayState | null = null;
      for (const p of ctx.people.values()) {
        const w = p.ways.find((x) => x.way === way && x.kind === 'whombat');
        if (w) {
          foundWay = w;
          break;
        }
      }
      if (!foundWay) return { ok: false, error: { code: 'not_found', what: 'way' } };
      foundWay.jobs = [...jobs];
      await ctx.updateLinkJobs(foundWay.key, jobs);
      return { ok: true, output: { way, jobs: [...jobs] } };
    }
    case 'joins':
      return {
        ok: true,
        output: {
          joins: [...ctx.waitingJoins.values()].map((j) => ({
            join: j.join,
            name: j.name,
            kind: j.joiner.kind,
            link: j.link !== null,
            fingerprint: shortFingerprint(fingerprint(j.joiner.key) as never),
            at: new Date().toISOString(),
            until: j.until,
          })),
        },
      };
    case 'joins.approve': {
      const { join, role, name } = input as { join: JoinId; role: 'admin' | 'member'; name?: string };
      const pending = ctx.waitingJoins.get(join);
      if (!pending) return { ok: false, error: { code: 'not_found', what: 'join' } };
      if (name) pending.name = name;
      const approved = ctx.approveJoin(join, role);
      const created = approved ? ctx.people.get(approved.person) : null;
      return created
        ? { ok: true, output: ctx.personRowOf(created, true) }
        : { ok: false, error: { code: 'not_found', what: 'join' } };
    }
    case 'joins.refuse': {
      const { join } = input as { join: JoinId };
      const pending = ctx.waitingJoins.get(join);
      if (!pending) return { ok: false, error: { code: 'not_found', what: 'join' } };
      ctx.waitingJoins.delete(join);
      pending.notify?.({ approved: false });
      return { ok: true, output: { refused: true } };
    }
    case 'invites':
      return {
        ok: true,
        output: {
          invites: [...ctx.invites.values()]
            .filter((inv) => !inv.used)
            .map((inv) => ({
              invite: inv.invite,
              person: inv.person,
              personName: ctx.people.get(inv.person)?.name ?? 'Member',
              kind: inv.kind,
              made: inv.made,
              until: inv.until,
            })),
        },
      };
    case 'invites.make': {
      const {
        person: pid,
        kind,
        days,
      } = input as { person: PersonId; kind: 'whombat' | 'app'; days: number };
      const target = ctx.people.get(pid);
      if (!target) return { ok: false, error: { code: 'not_found', what: 'person' } };
      const code = randomBytes(16).toString('base64url');
      const nowMs = Date.now();
      const made = new Date(nowMs).toISOString();
      const until = new Date(nowMs + days * 86_400_000).toISOString();
      const inviteId = ctx.randomId('hi');
      ctx.invites.set(code, { invite: inviteId, person: pid, kind, code, made, until, used: false });
      return {
        ok: true,
        output: {
          invite: { invite: inviteId, person: pid, personName: target.name, kind, made, until },
          link: { box: ctx.peerId, code },
        },
      };
    }
    case 'invites.cancel': {
      const { invite } = input as { invite: string };
      let foundCode: string | null = null;
      for (const [code, inv] of ctx.invites) {
        if (inv.invite === invite) {
          foundCode = code;
          break;
        }
      }
      if (!foundCode) return { ok: false, error: { code: 'not_found', what: 'invite' } };
      ctx.invites.delete(foundCode);
      return { ok: true, output: { cancelled: true } };
    }
    case 'ownLink':
      return { ok: true, output: ctx.getOwnLink() };
    case 'ownLink.set': {
      const { on } = input as { on: boolean };
      const cur = ctx.getOwnLink();
      const next: FakeOwnLinkState = on
        ? { on: true, state: 'connected', since: cur.since ?? new Date().toISOString() }
        : { on: false, state: 'off', since: null };
      await ctx.setOwnLink(next);
      // Answer the own Link as it is after the change, so a code its start got shows at once.
      return { ok: true, output: ctx.getOwnLink() };
    }
    default:
      return { ok: false, error: { code: 'unknown_call', call } };
  }
}

/**
 * Reads the `whombat-home/2 <channel>\n` preface (max 32 bytes) from a spliced own-Link stream and hands the
 * remaining bytes seamlessly to the matching channel handler.
 */
export async function routeOwnLinkStream(
  stream: ByteStream,
  isClosing: () => boolean,
  handlers: {
    letters: (s: ByteStream) => Promise<void>;
    link: (s: ByteStream) => Promise<void>;
    app: (s: ByteStream) => Promise<void>;
  },
): Promise<void> {
  let buf: Buffer = Buffer.alloc(0);
  let channel: 'letters' | 'link' | 'app' | null = null;
  let remainder: Uint8Array | null = null;
  try {
    while (!isClosing()) {
      const chunk = await stream.read();
      if (chunk === null) {
        await stream.close().catch(() => {});
        return;
      }
      if (chunk.byteLength === 0) continue;
      buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, Buffer.from(chunk)]);
      const nl = buf.indexOf(0x0a);
      if (nl < 0) {
        if (buf.length > HOME_RELAY_PREFACE_MAX) {
          stream.abort(new Error('Own Link channel preface too long'));
          return;
        }
        continue;
      }
      if (nl + 1 > HOME_RELAY_PREFACE_MAX) {
        stream.abort(new Error('Own Link channel preface too long'));
        return;
      }
      const parsed = readHomeRelayPreface(buf.subarray(0, nl + 1).toString('utf8'));
      if (!parsed) {
        stream.abort(new Error('Invalid Own Link channel preface'));
        return;
      }
      channel = parsed;
      if (nl + 1 < buf.length) remainder = new Uint8Array(buf.subarray(nl + 1));
      break;
    }
  } catch {
    stream.abort(new Error('Own Link channel preface read failed'));
    return;
  }
  if (!channel) return;
  let pending: Uint8Array | null = remainder;
  const prefixed: ByteStream = {
    read() {
      if (pending !== null) {
        const out = pending;
        pending = null;
        return Promise.resolve(out);
      }
      return stream.read();
    },
    write: (c) => stream.write(c),
    drained: () => stream.drained(),
    close: () => stream.close(),
    abort: (e) => stream.abort(e),
  };
  await handlers[channel](prefixed);
}
