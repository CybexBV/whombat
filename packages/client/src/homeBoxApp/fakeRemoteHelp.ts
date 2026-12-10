/**
 * Remote help on a made-up Whombat Home (Home API 2.7): Whombat's own remote help fake (`createFakeRemoteHelp`) behind
 * the Home box's `remoteHelp.*` calls, for the fixture world's Home box, the managed fake world's (HOM-85) and tests.
 * Like a Home image it needs a help code and offers no Forever; turning it on needs the box's own Link (`link_off`),
 * a passkey's challenge names the Home box, and a command line comes in slices. Support's side is driven from outside.
 */
import {
  HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES,
  type HomeError,
  type HomeRemoteHelpProblem,
} from '@whombat/home-api/v2';
import type { RemoteHelpState } from '@whombat/protocol/session';
import { createFakeRemoteHelp, type FakeRemoteHelp } from '../managed/remote-help-fake';

/** The person asking, and their passkeys on the Home box (credential id, RP ID). */
export interface FakeHomeRemoteHelpCaller {
  person: string;
  name: string;
  passkeys: readonly { credential: string; rpId?: string | undefined }[];
}

export type FakeHomeRemoteHelpAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeHomeRemoteHelp {
  /** One of remote help's calls (its input as `readCall` gave it); undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    caller: FakeHomeRemoteHelpCaller,
  ): FakeHomeRemoteHelpAnswer | undefined;
  /** Support connects, works and leaves. */
  readonly support: Pick<FakeRemoteHelp, 'visit' | 'step' | 'leave'>;
}

/** The RP ID a begin without one asks under, as `personalPasskey.begin`'s. */
const DEFAULT_RP_ID = 'app.whombat.com';

const PROBLEMS: ReadonlySet<string> = new Set<HomeRemoteHelpProblem>([
  'passkey_required',
  'passkey_failed',
  'forever_not_allowed',
  'remote_help_unavailable',
  'remote_help_busy',
  'link_off',
]);

/** The longest slice that ends on a character boundary. */
function sliceEnd(bytes: Uint8Array, from: number): number {
  let end = Math.min(from + HOME_REMOTE_HELP_TRANSCRIPT_SLICE_BYTES, bytes.length);
  // A byte 10xxxxxx continues the character before it: end before that character instead.
  while (end > from && end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return end;
}

export function createFakeHomeRemoteHelp(options: {
  /** The Home box's PeerId, which a passkey's challenge names. */
  box: string;
  /** Whether its own Link is on now. */
  link: () => boolean;
  now?: () => number;
  /** Something changed that owners hear (`changed` with `remote_help`). */
  onChange?: () => void;
}): FakeHomeRemoteHelp {
  const fake = createFakeRemoteHelp({
    initial: {
      environment: 'prod',
      available: true,
      grant: null,
      visits: [],
      transcripts: {},
      connected: [],
    },
    ...(options.now && { now: options.now }),
    ...(options.onChange && { onChange: () => options.onChange?.() }),
  });
  /** The RP ID each person's last begin asked under: `start` checks the passkeys held under it. */
  const begunUnder = new Map<string, string>();
  /** The caller as Whombat's fake sees it, with their passkeys under the RP ID they ask with (Whombat's own by default). */
  const caller = (c: FakeHomeRemoteHelpCaller, rpId = begunUnder.get(c.person) ?? DEFAULT_RP_ID) => ({
    accountId: c.person,
    name: c.name,
    endpoint: options.box,
    passkeys: c.passkeys.filter((p) => p.rpId === rpId).map((p) => p.credential),
  });
  const state = (body: unknown) => {
    const s = body as RemoteHelpState;
    return {
      ...s,
      grant: s.grant && {
        ...s.grant,
        grantedBy: { person: s.grant.grantedBy.accountId, name: s.grant.grantedBy.name },
      },
      link: options.link(),
    };
  };
  /** Whombat's refusal (`details.code`) as the Home box says it. */
  const refused = (body: unknown): FakeHomeRemoteHelpAnswer => {
    const code = (body as { error?: { details?: { code?: unknown } } }).error?.details?.code;
    return {
      ok: false,
      error:
        typeof code === 'string' && PROBLEMS.has(code)
          ? { code: 'remote_help', problem: code as HomeRemoteHelpProblem }
          : { code: 'invalid_input', paths: [] },
    };
  };
  return {
    answer(call, input, who) {
      switch (call) {
        case 'remoteHelp':
          return { ok: true, output: state(fake.call('remoteHelp.get', {}, caller(who)).body) };
        case 'remoteHelp.confirmBegin': {
          const { rpId: asked, ...choice } = input;
          const rpId = typeof asked === 'string' ? asked : DEFAULT_RP_ID;
          begunUnder.set(who.person, rpId);
          const r = fake.call('remoteHelp.confirmBegin', choice, caller(who, rpId));
          if (r.status !== 200) return refused(r.body);
          const begin = r.body as { nonce: string | null; options: Record<string, unknown> | null };
          return {
            ok: true,
            output: begin.options ? { ...begin, options: { ...begin.options, rpId } } : begin,
          };
        }
        case 'remoteHelp.start': {
          // Support reaches a Home box only through its own Link: a grant nobody can use isn't started.
          if (!options.link()) return { ok: false, error: { code: 'remote_help', problem: 'link_off' } };
          const r = fake.call('remoteHelp.start', input, caller(who));
          return r.status === 200 ? { ok: true, output: state(r.body) } : refused(r.body);
        }
        case 'remoteHelp.stop':
          return { ok: true, output: state(fake.call('remoteHelp.stop', {}, caller(who)).body) };
        case 'remoteHelp.visits': {
          const r = fake.call('remoteHelp.visits', input, caller(who));
          // A copy, as over the wire: the fake changes its visits in place, and an answer kept in a cache must not
          // change with them (the card would see the same answer again and keep showing a visit that ended).
          return r.status === 200 ? { ok: true, output: structuredClone(r.body) } : refused(r.body);
        }
        case 'remoteHelp.transcript': {
          const bytes = fake.transcript(String(input.visitId));
          if (!bytes) return { ok: false, error: { code: 'not_found', what: 'visit' } };
          const from = Math.min(typeof input.from === 'number' ? input.from : 0, bytes.length);
          const end = sliceEnd(bytes, from);
          return {
            ok: true,
            output: {
              text: new TextDecoder().decode(bytes.subarray(from, end)),
              from,
              next: end < bytes.length ? end : null,
              size: bytes.length,
            },
          };
        }
        default:
          return undefined;
      }
    },
    support: {
      visit: (input) => fake.visit(input),
      step: (step, visitId) => fake.step(step, visitId),
      leave: (visitId) => fake.leave(visitId),
    },
  };
}
