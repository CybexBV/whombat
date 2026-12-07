/**
 * The person's own calls to a Home box (docs/decisions/home.md), in the shapes the apps' Home screens already read.
 *
 * `homeAppApi` makes Home API 2's calls in the person's sealed session. `homeSessionApi` gives the Home screens the
 * same `HomeBoxApi` they had when a Whombat answered for one Home box: the home's calls go into the sealed session
 * unchanged (their shapes are 1.2's), `box.status` comes from what the app knows of its session, and the backups a
 * Whombat keeps come from the Whombat with that job. Nothing here reads the session's bytes; the Whombat that carries
 * them can't either.
 */
import type {
  BoxStatus,
  HomeCallInput as HomeCallInput1,
  HomeCallName as HomeCallName1,
  HomeCallOutput as HomeCallOutput1,
} from '@whombat/home-api';
import {
  HOME_CALLS,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type HomeRole,
} from '@whombat/home-api/v2';
import { type HomeBoxApi, HomeBoxError } from '../homeBox/index';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error, type WhombatHomeApi } from '../homeBox/v2/whombat';
import { sinceText } from '../managed/updates';
import { fillWords, homeBoxAppWords } from './words';

/** Home API 2's calls in the person's sealed session. */
export interface HomeAppApi {
  call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>>;
}

const unreachable = (now: () => Date): HomeError => ({ code: 'unreachable', since: now().toISOString() });

/** The calls of the session the app has now; while there is none, every call is `unreachable`. */
export function homeAppApi(
  session: () => HomeAppSession | null,
  now: () => Date = () => new Date(),
): HomeAppApi {
  return {
    async call(call, input) {
      const open = session();
      if (open?.state().state !== 'open') throw new HomeBoxV2Error(unreachable(now));
      return open.call(call, input);
    },
  };
}

export interface HomeSessionApiOptions {
  /** The person's calls to the Home box (`homeAppApi`). */
  app: HomeAppApi;
  /** What the Home screens read as `box.status`: the Home box, and whether the session is up. */
  status: () => BoxStatus;
  /** A Whombat of the person's that keeps this Home box's sealed backups, or null when none does. */
  backups?: () => { api: WhombatHomeApi; box: string } | null;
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
    async call<N extends HomeCallName1>(call: N, input: HomeCallInput1<N>): Promise<HomeCallOutput1<N>> {
      try {
        if (call === 'box.status') return options.status() as HomeCallOutput1<N>;
        if (call === 'backups' || call === 'backups.delete') {
          const keeper = options.backups?.() ?? null;
          if (!keeper) {
            if (call === 'backups') return { backups: [], place: false } as unknown as HomeCallOutput1<N>;
            return refuse(call);
          }
          if (call === 'backups')
            return (await keeper.api.call('backups', { box: keeper.box })) as unknown as HomeCallOutput1<N>;
          const name = (input as { name: string }).name;
          return (await keeper.api.call('backups.delete', {
            box: keeper.box,
            name,
          })) as unknown as HomeCallOutput1<N>;
        }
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

/** Who may do a thing, as the refusal names them: “Only the owner can do this.” */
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
      return fillWords(w.notAllowed, { role: homeRoleThe(e.need, options.locale) });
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
