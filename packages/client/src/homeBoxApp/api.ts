/**
 * The person's own calls to a Home box (docs/decisions/home.md), in the shapes the apps' Home screens already read.
 *
 * `homeAppApi` makes Home API 2's calls in the person's sealed session. `homeSessionApi` gives the Home screens the
 * same `HomeBoxApi` they had when a Whombat answered for one Home box: the home's calls go into the sealed session
 * unchanged (their shapes are 1.2's) and `box.status` comes from what the app knows of its session. No Whombat keeps a
 * home's backups, so its backups list is empty here; the home's own backups are its own Settings' business.
 */
import type {
  BoxStatus,
  HomeCallInput as HomeCallInput1,
  HomeCallName as HomeCallName1,
  HomeCallOutput as HomeCallOutput1,
} from '@whombat/home-api';
import {
  type AlarmProofSession,
  HOME_CALLS,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type HomeRole,
} from '@whombat/home-api/v2';
import { type HomeBoxApi, HomeBoxError } from '../homeBox/api';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { sinceText } from '../managed/updates';
import type { HomeConnection } from './connection';
import { fillWords, homeBoxAppWords } from './words';

/** Home API 2's calls in the person's sealed session. */
export interface HomeAppApi {
  /** A local review must end when this sealed session closes or is replaced. */
  reviewSession?(): (() => boolean) | null;
  /**
   * What this app itself knows of its open session, for checking that a passkey's touch is asked for exactly this
   * session (`alarmProofText`): never filled in from an answer. Null while closed or on a stand-in session.
   */
  proofSession?(): AlarmProofSession | null;
  /** A private view can follow changes in this open session without keeping its reads in the query cache. */
  onLive?: HomeAppSession['onLive'];
  call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>>;
  /** A call whose bytes follow it (Bring in's zip); absent where the session can't send them. */
  callWithBytes?<N extends HomeCallName>(
    call: N,
    input: HomeCallInput<N>,
    bytes: Uint8Array,
    onSent?: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<HomeCallOutput<N>>;
}

const unreachable = (now: () => Date): HomeError => ({ code: 'unreachable', since: now().toISOString() });

/** The calls that only read: they may wait for a session that is still being set up. */
const READS: ReadonlySet<string> = new Set(
  Object.entries(HOME_CALLS)
    .filter(([, spec]) => spec.changes === 'nothing')
    .map(([name]) => name),
);

export interface HomeAppApiOptions {
  /**
   * The session being set up now (an app start, a page refresh, a reconnect): resolves true once it opens and false
   * when it ends any other way; null while nothing is being set up.
   */
  opening?: () => Promise<boolean> | null;
}

/**
 * The calls of the session the app has now; while there is none, every call is `unreachable`. With `opening`, a read
 * made while the session is still being set up waits for it, so a page shows what it saved or that it is reading
 * instead of an error for a moment. A call that changes something never waits: a tap goes now or not at all.
 */
export function homeAppApi(
  session: () => HomeAppSession | null,
  now: () => Date = () => new Date(),
  options: HomeAppApiOptions = {},
): HomeAppApi {
  const openNow = () => {
    const open = session();
    return open?.state().state === 'open' ? open : null;
  };
  const ready = async (call: string): Promise<HomeAppSession> => {
    const open = openNow();
    if (open) return open;
    const opening = READS.has(call) ? (options.opening?.() ?? null) : null;
    const opened = opening && (await opening) ? openNow() : null;
    if (opened) return opened;
    throw new HomeBoxV2Error(unreachable(now));
  };
  return {
    reviewSession() {
      const current = session();
      const state = current?.state();
      if (!current || state?.state !== 'open') return null;
      return () => {
        const next = current.state();
        return (
          session() === current &&
          next.state === 'open' &&
          state.you.person === next.you.person &&
          state.you.role === next.you.role &&
          state.route === next.route &&
          state.way === next.way
        );
      };
    },
    proofSession() {
      const open = openNow();
      const state = open?.state();
      const keys = open?.passkeyContext?.();
      if (state?.state !== 'open' || !keys) return null;
      return {
        box: keys.homeBoxPeerId,
        app: keys.appPeerId,
        session: keys.nonce,
        person: state.you.person,
      };
    },
    onLive(listener) {
      return openNow()?.onLive(listener) ?? (() => {});
    },
    async call(call, input) {
      return (await ready(call)).call(call, input);
    },
    async callWithBytes(call, input, bytes, onSent, signal) {
      const open = openNow();
      if (!open) throw new HomeBoxV2Error(unreachable(now));
      if (!open.callWithBytes) throw new HomeBoxV2Error({ code: 'unknown_call', call });
      return open.callWithBytes(call, input, bytes, onSent, signal);
    },
  };
}

/**
 * Waits for `connection`'s session while it is being set up: true once it opens, false when it ends another way (a
 * refusal, no way to reach the Home box); null when it isn't being set up now.
 */
export function homeConnectionOpening(connection: HomeConnection): () => Promise<boolean> | null {
  return () => {
    if (connection.state().phase !== 'connecting') return null;
    return new Promise<boolean>((resolve) => {
      let off: (() => void) | null = null;
      let done = false;
      const check = () => {
        const phase = connection.state().phase;
        if (done || phase === 'connecting') return;
        done = true;
        off?.();
        resolve(phase === 'open');
      };
      off = connection.subscribe(check);
      if (done) off();
      else check();
    });
  };
}

/** The Home screens' calls over `connection`: reads made while its session is being set up wait for it. */
export function homeConnectionApi(connection: HomeConnection, now?: () => Date): HomeAppApi {
  return homeAppApi(() => connection.session(), now, { opening: homeConnectionOpening(connection) });
}

export interface HomeSessionApiOptions {
  /** The person's calls to the Home box (`homeAppApi`). */
  app: HomeAppApi;
  /** What the Home screens read as `box.status`: the Home box, and whether the session is up. */
  status: () => BoxStatus;
}

/** The calls only a 1.x Whombat answered for its one Home box; Home API 2 has none of them. */
const ONLY_1X = new Set<string>(['pair.begin', 'pair.prove', 'unpair', 'ha.states']);

/** A refusal in Home API 2's words, as the Home screens catch refusals. */
function asHomeBoxError(error: unknown): unknown {
  if (error instanceof HomeBoxV2Error) return new HomeBoxError(error.error as never);
  return error;
}

/**
 * The Home screens' `HomeBoxApi` over the person's sealed session. Their calls keep their names and shapes; a refusal
 * is a `HomeBoxError` carrying Home API 2's error, which `homeAppErrorText` words.
 */
export function homeSessionApi(options: HomeSessionApiOptions): HomeBoxApi {
  const refuse = (call: string): never => {
    throw new HomeBoxError({ code: 'unknown_call', call } as never);
  };
  return {
    ...(options.app.reviewSession ? { reviewSession: () => options.app.reviewSession?.() ?? null } : {}),
    async call<N extends HomeCallName1>(call: N, input: HomeCallInput1<N>): Promise<HomeCallOutput1<N>> {
      try {
        if (call === 'box.status') return options.status() as HomeCallOutput1<N>;
        if (call === 'backups') return { backups: [], place: false } as unknown as HomeCallOutput1<N>;
        if (call === 'backups.delete') return refuse(call);
        if (ONLY_1X.has(call) || !Object.hasOwn(HOME_CALLS, call)) return refuse(call);
        if (HOME_CALLS[call as HomeCallName].answeredBy !== 'home_box') return refuse(call);
        if (call === 'import.preview') {
          // Home API 2 reads Home Assistant through the Home box's own connection; GitHub and Whombat's upload are 1.x's.
          const from = (input as { from?: { kind?: string } }).from;
          if (from && from.kind !== 'home_assistant') return refuse(call);
          return (await options.app.call('import.preview', {
            from: { kind: 'home_assistant' },
          })) as unknown as HomeCallOutput1<N>;
        }
        return (await options.app.call(
          call as HomeCallName,
          input as never,
        )) as unknown as HomeCallOutput1<N>;
      } catch (error) {
        if (error instanceof HomeBoxError) throw error;
        throw asHomeBoxError(error);
      }
    },
  };
}

/** The Home API 2 error inside a refusal, whichever way it was thrown; null for anything else. */
export function homeAppError(error: unknown): HomeError | null {
  if (error instanceof HomeBoxV2Error) return error.error;
  if (error instanceof HomeBoxError) return error.error as unknown as HomeError;
  return null;
}

/** Who may do a thing, in a few words: “the owner”, “admins and the owner”. */
export function homeRoleThe(role: HomeRole, locale?: string | null): string {
  return homeBoxAppWords(locale).roles.the[role];
}

/** A Home API 2 refusal (or any failure) in plain words. */
export function homeAppErrorText(
  error: unknown,
  options: { locale?: string | null; now?: Date; timeZone?: string } = {},
): string {
  const w = homeBoxAppWords(options.locale).errors;
  const e = homeAppError(error);
  if (!e) return w.failed;
  const now = options.now ?? new Date();
  const time = (iso: string) => sinceText(iso, now, options.timeZone, options.locale);
  switch (e.code) {
    case 'unreachable':
      return w.unreachable;
    case 'no_box_waiting':
      return w.noBox;
    case 'wrong_letters':
      return w.wrongLetters;
    case 'too_many_tries':
      return fillWords(w.tooManyTries, { time: time(e.until) });
    case 'already_joined':
      return w.alreadyJoined;
    case 'waiting_approval':
      return fillWords(w.waitingApproval, { time: time(e.until) });
    case 'not_approved':
      return w.notApproved;
    case 'invite':
      return e.problem === 'expired'
        ? w.inviteExpired
        : e.problem === 'used'
          ? w.inviteUsed
          : e.problem === 'other_box'
            ? w.inviteOtherBox
            : w.inviteUnknown;
    case 'removed':
      return w.removed;
    case 'full':
      return e.what === 'people'
        ? w.fullPeople
        : e.what === 'ways'
          ? w.fullWays
          : e.what === 'invites'
            ? w.fullInvites
            : e.what === 'joins'
              ? w.fullJoins
              : w.fullBoxes;
    case 'only_owner':
      return w.onlyOwner;
    case 'not_allowed':
      // One sentence per role, so the verb agrees with who may: in Dutch “de eigenaar kan”, “beheerders … kunnen”.
      return w.notAllowed[e.need] ?? w.failed;
    case 'job_off':
      return w.jobOff;
    case 'not_linked':
      return w.notLinked;
    case 'tunnel':
      return w.tunnel;
    case 'expired':
      return w.expired;
    case 'busy':
      return w.busy;
    case 'unsupported_version':
      return e.whoMustUpdate === 'whombat'
        ? w.whombatUpdate
        : e.whoMustUpdate === 'home_box'
          ? w.homeBoxUpdate
          : w.appUpdate;
    case 'paused':
      return w.paused;
    case 'invalid_input':
      return w.invalidInput;
    case 'not_found':
      return w.notFound;
    default:
      return w.failed;
  }
}
