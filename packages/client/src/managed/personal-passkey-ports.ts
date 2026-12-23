/**
 * Your passkey's calls at one box, the same for a Whombat (its session's ops) and a Home box (its Home API calls), so
 * making, linking and signing in read one way whichever kind of box answers. A Home box's refusals are said in a
 * passkey's words, the same as a Whombat's.
 */
import type { HomeCallInput, PasskeyAssertion as HomePasskeyAssertion, OwnWayIn } from '@whombat/home-api/v2';
import {
  isPersonalPasskeyRpId,
  type OwnerPasskeyRecord,
  type PasskeySummary,
  type PERSONAL_PASSKEY_RP_IDS,
  type PersonalPasskeyLinkItem,
  type PersonalPasskeyPlace,
} from '@whombat/protocol/session';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type PersonalPasskeyBegin, sessionOps } from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';
import {
  askPasskeyChange,
  givePasskeyTouch,
  type PasskeyTouchAsked,
  type PasskeyTouchDeps,
} from './passkey-change';
import { type canonicalAssertion, type canonicalRegistration, PasskeyError } from './passkeys';

/** A box's begin, a Whombat's or a Home box's: a Home box may have no own address yet (`host` null). */
export type PersonalBegin = Omit<PersonalPasskeyBegin, 'host'> & { host: string | null };

/** The key a touch names, for a Home box when it isn't the app's Home key: the app's Whombat key and its proof. */
export type TouchEndpoint = { peerId: string; proof: string };

/** Your passkey's calls at one box, whichever kind it is. */
export interface PersonalPort {
  /**
   * The touch a Whombat wants before a passkey new to it (Whombat passkeys.md PK-15): what it asks, null for nothing, and
   * giving it. Absent on a Home box, which asks for none.
   */
  first?: {
    ask(o: { deadlineMs?: number }): Promise<PasskeyTouchAsked | null>;
    give(asked: PasskeyTouchAsked, deps: Omit<PasskeyTouchDeps, 'session'>): Promise<void>;
  };
  begin(o: { deadlineMs?: number; rpId?: string }): Promise<PersonalBegin>;
  record(
    input: {
      nonce: string;
      items: PersonalPasskeyLinkItem[];
      response: ReturnType<typeof canonicalAssertion>;
    },
    o: { deadlineMs?: number; endpoint?: TouchEndpoint | undefined },
  ): Promise<{ record: unknown; places: readonly PersonalPasskeyPlace[] }>;
  link(
    input: {
      nonce: string;
      items: PersonalPasskeyLinkItem[];
      response: ReturnType<typeof canonicalAssertion>;
      record: OwnerPasskeyRecord;
      name: string;
      places: PersonalPasskeyPlace[];
    },
    o: { endpoint?: TouchEndpoint | undefined },
  ): Promise<{ passkey: PasskeySummary | null; way: OwnWayIn | null }>;
  register(input: {
    nonce: string;
    response: ReturnType<typeof canonicalRegistration>;
    record: OwnerPasskeyRecord;
    name: string;
    places: PersonalPasskeyPlace[];
  }): Promise<{ passkey: PasskeySummary | null; way: OwnWayIn | null }>;
}

export function whombatPort(session: ApplianceSession): PersonalPort {
  return {
    first: {
      ask: (o) =>
        askPasskeyChange(
          session,
          { do: 'add' },
          o.deadlineMs !== undefined ? { deadlineMs: o.deadlineMs } : undefined,
        ),
      give: (asked, deps) => givePasskeyTouch({ ...deps, session }, asked),
    },
    begin: (o) =>
      sessionOps.personalPasskeyBegin(session, {
        ...(o.deadlineMs !== undefined && { deadlineMs: o.deadlineMs }),
        ...(o.rpId && { rpId: o.rpId }),
      }),
    record: (input, o) =>
      sessionOps.personalPasskeyRecord(
        session,
        input,
        o.deadlineMs !== undefined ? { deadlineMs: o.deadlineMs } : undefined,
      ),
    link: async (input) => ({ passkey: await sessionOps.personalPasskeyLink(session, input), way: null }),
    register: async (input) => ({
      passkey: await sessionOps.personalPasskeyRegister(session, input),
      way: null,
    }),
  };
}

/** A Home box's refusal in a passkey's words, so the outcomes read the same as a Whombat's. */
function homePasskeyError(error: unknown): unknown {
  if (!(error instanceof HomeBoxV2Error)) return error;
  switch (error.code as string) {
    case 'unreachable':
    case 'tunnel':
      return new PasskeyError('unreachable', undefined, { cause: error });
    case 'already_joined':
      return new PasskeyError('exists', undefined, { cause: error });
    case 'full':
      return new PasskeyError('limit', undefined, { cause: error });
    case 'invalid_input':
    case 'expired':
      return new PasskeyError('invalid', undefined, { cause: error });
    case 'not_allowed':
    case 'only_owner':
      return new PasskeyError('not_allowed', undefined, { cause: error });
    case 'unsupported_version':
    case 'unknown_call':
      return new PasskeyError('unsupported', undefined, { cause: error });
    default:
      return new PasskeyError('failed', undefined, { cause: error });
  }
}

/** `p`, or not reached after `deadlineMs`. */
function within<T>(p: Promise<T>, deadlineMs: number | undefined): Promise<T> {
  if (deadlineMs === undefined) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PasskeyError('unreachable')), deadlineMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function homePort(home: Pick<HomeAppSession, 'call' | 'passkeyContext'>): PersonalPort {
  const call = async <T>(run: () => Promise<T>, deadlineMs?: number): Promise<T> => {
    try {
      return await within(run(), deadlineMs);
    } catch (error) {
      throw homePasskeyError(error);
    }
  };
  type RecordIn = HomeCallInput<'personalPasskey.record'>;
  type LinkIn = HomeCallInput<'personalPasskey.link'>;
  type RegisterIn = HomeCallInput<'personalPasskey.register'>;
  return {
    begin: (o) =>
      call(
        () =>
          home.call(
            'personalPasskey.begin',
            o.rpId && isPersonalPasskeyRpId(o.rpId)
              ? { rpId: o.rpId as (typeof PERSONAL_PASSKEY_RP_IDS)[number] }
              : {},
          ),
        o.deadlineMs,
      ),
    record: (input, o) =>
      call(
        () =>
          home.call('personalPasskey.record', {
            ...input,
            response: input.response as HomePasskeyAssertion,
            ...(o.endpoint && { endpoint: o.endpoint }),
          } as RecordIn),
        o.deadlineMs,
      ),
    link: async (input, o) => {
      const out = await call(() =>
        home.call('personalPasskey.link', {
          ...input,
          response: input.response as HomePasskeyAssertion,
          ...(o.endpoint && { endpoint: o.endpoint }),
        } as LinkIn),
      );
      return { passkey: null, way: out.way };
    },
    register: async (input) => {
      const out = await call(() =>
        home.call('personalPasskey.register', { ...input, response: input.response } as RegisterIn),
      );
      return { passkey: null, way: out.way };
    },
  };
}
