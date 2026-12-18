/**
 * Remote help (Whombat remote-help.md RH-01…RH-13; app docs/decisions/remote-help.md AP-4440…): the person lets Whombat
 * support into this Whombat for a while, sees who is connected and what they did, and stops it. Shared by the web and
 * the phone, which bring only their UI, their `PasskeyPlatform` and the no-passkey dialog:
 *
 * - `remoteHelpApi(session)`: the `remoteHelp.*` ops as one object (or the fake world's, `createFakeRemoteHelp`).
 * - `turnOnRemoteHelp`: the confirmation (RH-04). The Whombat begins it for this exact choice; with a passkey the
 *   challenge is **recomputed before anything is signed** (`passkeyRemoteHelpChallenge` of the nonce, this device's
 *   key, the level and the duration) and a mismatch signs nothing; without a passkey the person confirms in a dialog.
 * - `remoteHelpCard`, `remoteHelpVisitRows`: what the card shows (off, on, not available) and “What support did”.
 * - `remoteHelpErrorText`: a refusal in the brief's words.
 */
import {
  fillRemoteHelpWords,
  formatHelpCode,
  REMOTE_HELP_DURATIONS,
  REMOTE_HELP_LEVELS,
  type RemoteHelpDuration,
  type RemoteHelpLevel,
  remoteHelpRefusalText,
  remoteHelpStateLine,
  remoteHelpStepText,
  remoteHelpWords,
} from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { daysAgo, formatClock, formatDate } from '@whombat/core/text';
import {
  HOSTED_APP_RP_ID,
  passkeyRemoteHelpChallengeBase64url,
  personalPasskeyRpIdFor,
  type RemoteHelpStep,
  type RemoteHelpVisit,
  remoteHelpTranscriptName,
  type RemoteHelpState as SessionRemoteHelpState,
} from '@whombat/protocol/session';
import { NeedsNewerAppError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { REMOTE_HELP_CLIENT_WORDS } from '../i18n/messages/remoteHelp';
import { OperationError, type RemoteHelpConfirmBegin, sessionOps } from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';
import {
  canonicalAssertion,
  operationReason,
  type PasskeyAssertionJSON,
  PasskeyCancelled,
  PasskeyError,
  type PasskeyPlatform,
  type PasskeyRequestOptionsJSON,
} from './passkeys';

// What the screens use of the contract (contracts 0.120: `@whombat/core/domain`, `@whombat/protocol/session`).
export {
  REMOTE_HELP_WORDS,
  type RemoteHelpDuration,
  type RemoteHelpLevel,
  remoteHelpConfirmText,
  remoteHelpWords,
} from '@whombat/core/domain';
export type { RemoteHelpStep, RemoteHelpVisit } from '@whombat/protocol/session';

/**
 * Remote help's state as the card reads it: a Whombat's (`remoteHelp.get`), or a Whombat Home's
 * (`homeRemoteHelpApi`), which also says whether its own Link is on (`link`): support reaches a Home box only through it.
 */
export type RemoteHelpState = SessionRemoteHelpState & { link?: boolean };

/** What the owner picks: how much, for how long. */
export interface RemoteHelpChoice {
  level: RemoteHelpLevel;
  duration: RemoteHelpDuration;
}

/** The card's first choice (the sketch's): Look, for 1 day. */
export const REMOTE_HELP_DEFAULT_CHOICE: RemoteHelpChoice = { level: 'look', duration: 'day' };

/** How often the card asks again while remote help is on or someone is connected (RH-07: steps come as they happen). */
export const REMOTE_HELP_POLL_MS = 10_000;

/** The app's own words around the brief's, only where the brief says nothing; in a locale (English when none). */
export function remoteHelpText(locale?: string | null) {
  const { ran: _ran, ...w } = clientTree(locale, REMOTE_HELP_CLIENT_WORDS);
  return {
    ...w,
    visitCount: (n: number) => w.visitCount(n),
    stepCount: (n: number) => w.stepCount(n),
    today: (clock: string) => interpolate(w.today, { clock }),
    yesterday: (clock: string) => interpolate(w.yesterday, { clock }),
    allSteps: (n: number) => interpolate(w.allSteps, { n }),
    earlierVisits: (n: number) => w.earlierVisits(n),
  };
}

/** The viewer's time zone unless one is given (core's helpers say UTC without one). */
function zone(timeZone?: string): string {
  return timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/* The ops ---------------------------------------------------------------------------------------------------------- */

/** A visit's command line: as text for the modal, and the file to save. */
export interface RemoteHelpTranscript {
  name: string;
  text: string;
  bytes: Uint8Array;
}

/** The `remoteHelp.*` ops as one object: the session's, or a fixture world's (`createFakeRemoteHelp`). */
export interface RemoteHelpApi {
  get(): Promise<RemoteHelpState>;
  confirmBegin(choice: RemoteHelpChoice): Promise<RemoteHelpConfirmBegin>;
  start(input: RemoteHelpChoice & { passkey?: PasskeyAssertionJSON }): Promise<RemoteHelpState>;
  stop(): Promise<RemoteHelpState>;
  /** The newest visits first. */
  visits(input?: { before?: string; limit?: number }): Promise<RemoteHelpVisit[]>;
  transcript(visitId: string, options?: { signal?: AbortSignal }): Promise<RemoteHelpTranscript>;
  /**
   * Whether the viewer has a passkey that confirms it here (the hint under the button): a box passkey on the box's own
   * address, a hosted one anywhere else; null when it can't tell.
   */
  hasPasskey(): Promise<boolean | null>;
}

/**
 * The ops over this session. `boxHost`: the box's own host when this is a page at it, where the box's own passkeys
 * confirm (the hosted app's can't run there).
 */
export function remoteHelpApi(
  session: ApplianceSession,
  where: { boxHost?: string | null } = {},
): RemoteHelpApi {
  return {
    get: () => sessionOps.remoteHelpGet(session),
    confirmBegin: (choice) => sessionOps.remoteHelpConfirmBegin(session, choice),
    start: (input) => sessionOps.remoteHelpStart(session, input),
    stop: () => sessionOps.remoteHelpStop(session),
    visits: async (input) => (await sessionOps.remoteHelpVisits(session, input ?? {})).visits,
    async transcript(visitId, options) {
      const file = await sessionOps.remoteHelpTranscript(session, visitId, options ?? {});
      return remoteHelpTranscriptOf(visitId, file.bytes, file.name);
    },
    async hasPasskey() {
      const s = session.state();
      const me = s.status === 'open' ? s.info.account?.id : null;
      if (!me) return null;
      try {
        // A shared passkey names its domain explicitly. Older keys name the box host or omit the hosted domain.
        const domain = where.boxHost ? personalPasskeyRpIdFor(where.boxHost) : HOSTED_APP_RP_ID;
        const here = (rpId: string | undefined) =>
          rpId === domain || (where.boxHost ? rpId === where.boxHost : !rpId);
        return (await sessionOps.passkeysList(session)).passkeys.some(
          (p) => p.accountId === me && here(p.rpId),
        );
      } catch {
        return null;
      }
    },
  };
}

// Terminal sequences: CSI (`ESC [ … final`), OSC (`ESC ] … BEL|ST`), other two-character escapes, then any other control.
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it takes out
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it takes out
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it takes out
const ESC = /\u001b[@-_]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it takes out
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * A command line's record as the modal shows it: what's left of terminal control sequences (the runtime takes them out
 * already, RH-07) taken out again, carriage returns as new lines, nothing but text, new lines and tabs.
 */
export function cleanTranscript(text: string): string {
  return text.replace(CSI, '').replace(OSC, '').replace(ESC, '').replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/** The transcript's text and the file a download saves (`whombat-remote-help-<visit>.txt` unless the box names it). */
export function remoteHelpTranscriptOf(
  visitId: string,
  bytes: Uint8Array,
  name?: string | null,
): RemoteHelpTranscript {
  return {
    name: name || remoteHelpTranscriptName(visitId),
    text: cleanTranscript(new TextDecoder('utf-8', { fatal: false }).decode(bytes)),
    bytes,
  };
}

/* Turning it on (RH-04) ------------------------------------------------------------------------------------------- */

export type RemoteHelpProblemCode =
  /** The Whombat's challenge isn't the one this device computes for the choice: nothing was signed. */
  | 'challenge_mismatch'
  /** The owner has a passkey and this device can't use passkeys. */
  | 'passkey_here';

export class RemoteHelpError extends Error {
  override name = 'RemoteHelpError';
  constructor(
    readonly code: RemoteHelpProblemCode,
    message: string = code,
  ) {
    super(message);
  }
}

/**
 * The Whombat's options for the authenticator, refused unless their challenge is exactly
 * `passkeyRemoteHelpChallenge({nonce, endpoint, level, duration})` for this device and this choice: the assertion then
 * confirms that and nothing else. Always user verification.
 */
export function remoteHelpPasskeyOptions(
  begin: RemoteHelpConfirmBegin,
  endpoint: string,
  choice: RemoteHelpChoice,
): PasskeyRequestOptionsJSON {
  const options = begin.options;
  if (!options || !begin.nonce)
    throw new RemoteHelpError('challenge_mismatch', 'The Whombat sent no nonce for its passkey request.');
  let expected: string;
  try {
    expected = passkeyRemoteHelpChallengeBase64url({ nonce: begin.nonce, endpoint, ...choice });
  } catch {
    throw new RemoteHelpError('challenge_mismatch', 'The passkey request can’t be checked.');
  }
  if (options.challenge !== expected)
    throw new RemoteHelpError('challenge_mismatch', 'The challenge isn’t this choice on this device.');
  return { ...(options as PasskeyRequestOptionsJSON), userVerification: 'required' };
}

export interface TurnOnRemoteHelpDeps {
  api: Pick<RemoteHelpApi, 'confirmBegin' | 'start'>;
  /** This device's passkeys; null where it can't use them. */
  platform: PasskeyPlatform | null;
  /** This device's key (its session PeerId), which the challenge names. */
  endpoint: string;
  /** An owner without a passkey confirms in a dialog (“Turn on remote help?”): true goes on. */
  confirm(choice: RemoteHelpChoice): Promise<boolean>;
  signal?: AbortSignal;
}

export type TurnOnRemoteHelpOutcome = { kind: 'on'; state: RemoteHelpState } | { kind: 'cancelled' };

/**
 * Turns remote help on (or changes its level or time, RH-04): `confirmBegin` for the choice, then the passkey (checked
 * challenge, `get` on the platform) or the dialog, then `start`. A dismissed prompt or dialog is `cancelled` and changes
 * nothing. Throws `RemoteHelpError`, `PasskeyError` and the ops' `OperationError` (`remoteHelpErrorText` words them).
 */
export async function turnOnRemoteHelp(
  deps: TurnOnRemoteHelpDeps,
  choice: RemoteHelpChoice,
): Promise<TurnOnRemoteHelpOutcome> {
  const begin = await deps.api.confirmBegin(choice);
  if (!begin.options) {
    if (!(await deps.confirm(choice))) return { kind: 'cancelled' };
    return { kind: 'on', state: await deps.api.start(choice) };
  }
  const options = remoteHelpPasskeyOptions(begin, deps.endpoint, choice);
  if (!deps.platform) throw new RemoteHelpError('passkey_here');
  let raw: unknown;
  try {
    raw = await deps.platform.get(options, deps.signal ? { signal: deps.signal } : {});
  } catch (error) {
    if (error instanceof PasskeyCancelled) return { kind: 'cancelled' };
    throw error;
  }
  return { kind: 'on', state: await deps.api.start({ ...choice, passkey: canonicalAssertion(raw) }) };
}

/** Which kind of box refused (`details.box`): a Whombat Home's adapter says `home`. */
function remoteHelpRefusalBox(error: OperationError): RemoteHelpBox {
  return (error.details as { box?: unknown } | null | undefined)?.box === 'home' ? 'home' : 'whombat';
}

/** A failure of the card's actions in words; null for a dismissed prompt (said nowhere). */
export function remoteHelpErrorText(error: unknown, locale?: string | null): string | null {
  if (error instanceof PasskeyCancelled) return null;
  const W = remoteHelpWords(locale);
  const T = remoteHelpText(locale);
  if (error instanceof RemoteHelpError)
    return error.code === 'passkey_here' ? T.passkeyHere : W.refusals.passkey_failed;
  if (error instanceof PasskeyError) return W.refusals.passkey_failed;
  if (error instanceof OperationError) {
    const reason = operationReason(error);
    // An owner with a passkey who sent none: the same words as one that didn't verify.
    if (reason === 'passkey_required') return W.refusals.passkey_failed;
    // A Whombat Home's own words: its own Link is off, or it has no remote help.
    if (reason === 'link_off') return T.home.linkOff;
    if (reason === 'remote_help_unavailable' && remoteHelpRefusalBox(error) === 'home')
      return T.home.notAvailable;
    return remoteHelpRefusalText(reason, locale) ?? T.failed;
  }
  if (error instanceof NeedsNewerAppError) return T.loadError;
  return T.failed;
}

/* What the card shows -------------------------------------------------------------------------------------------- */

/** Which kind of box the card is for: a Whombat, or a Whombat Home (its own words, and its own Link). */
export type RemoteHelpBox = 'whombat' | 'home';

export interface RemoteHelpCardInput {
  /** `remoteHelp.get`; null until it answers. */
  state: RemoteHelpState | null;
  /** A Whombat unless it says so. */
  box?: RemoteHelpBox;
  /** The viewer has a passkey here (`RemoteHelpApi.hasPasskey`); null while unknown (no hint). */
  hasPasskey: boolean | null;
  now: Date;
  timeZone?: string;
  locale?: string | null;
}

export interface RemoteHelpOption<T extends string> {
  value: T;
  label: string;
}

export type RemoteHelpCard =
  | { kind: 'loading' }
  /** An older runtime, or a box that can't (no support key pinned, RH-10). */
  | { kind: 'unavailable'; text: string }
  | {
      kind: 'off';
      intro: string;
      howMuch: string;
      levels: (RemoteHelpOption<RemoteHelpLevel> & { text: string })[];
      howLong: string;
      /** Forever only where the box allows it (RH-03). */
      durations: RemoteHelpOption<RemoteHelpDuration>[];
      button: string;
      /** “You’ll confirm with your passkey.” when the owner has one. */
      hint: string | null;
      /**
       * A Whombat Home whose own Link is off: “Turn on its own Link first: …”. Support can't reach it, so the card
       * offers no choices and no Turn on.
       */
      linkOff: string | null;
    }
  | {
      kind: 'on';
      /** `On · Look and fix · until tomorrow 14:00`. */
      line: string;
      level: RemoteHelpLevel;
      stop: string;
      helpCode: { label: string; code: string; hint: string } | null;
      /** “{who} is connected now” (“Support is connected now”), one per connection. */
      connected: { key: string; text: string }[];
      /** A Whombat Home whose own Link is off: support can't reach it until it is on again. */
      linkOff: string | null;
    };

/** The durations an owner may pick on this Whombat. */
export function remoteHelpDurations(state: Pick<RemoteHelpState, 'foreverAllowed'>): RemoteHelpDuration[] {
  return REMOTE_HELP_DURATIONS.filter((d) => d !== 'forever' || state.foreverAllowed);
}

/** A choice this Whombat takes: Forever falls back to 1 day where it isn't allowed. */
export function remoteHelpChoice(
  choice: RemoteHelpChoice,
  state: Pick<RemoteHelpState, 'foreverAllowed'> | null,
): RemoteHelpChoice {
  return choice.duration === 'forever' && !state?.foreverAllowed ? { ...choice, duration: 'day' } : choice;
}

export function remoteHelpCard(input: RemoteHelpCardInput): RemoteHelpCard {
  const s = input.state;
  if (!s) return { kind: 'loading' };
  const W = remoteHelpWords(input.locale);
  const home = input.box === 'home' ? remoteHelpText(input.locale).home : null;
  const linkOff = home && s.link === false ? home.linkOff : null;
  const g = s.grant;
  if (g)
    return {
      kind: 'on',
      line: remoteHelpStateLine({
        level: g.level,
        until: g.until,
        now: input.now,
        timeZone: zone(input.timeZone),
        locale: input.locale,
      }),
      level: g.level,
      stop: W.stop,
      helpCode: g.helpCode
        ? { label: W.helpCode, code: formatHelpCode(g.helpCode), hint: W.helpCodeHint }
        : null,
      connected: s.connected.map((c) => ({
        key: c.visitId,
        text: fillRemoteHelpWords(W.connected, { who: c.who }),
      })),
      linkOff,
    };
  if (!s.available) return { kind: 'unavailable', text: home?.notAvailable ?? W.notAvailable };
  return {
    kind: 'off',
    intro: home?.intro ?? W.off,
    howMuch: W.howMuch,
    levels: REMOTE_HELP_LEVELS.map((value) => ({
      value,
      label: W.levels[value].label,
      text: home?.levels[value] ?? W.levels[value].hint,
    })),
    howLong: W.forHowLong,
    durations: remoteHelpDurations(s).map((value) => ({ value, label: W.durations[value] })),
    button: W.turnOn,
    hint: input.hasPasskey ? W.passkeyHint : null,
    linkOff,
  };
}

/** How long until the card asks again: while it's on or someone is connected; null when it's off. */
export function remoteHelpPollMs(state: RemoteHelpState | null | undefined): number | null {
  return state && (state.grant || state.connected.length > 0) ? REMOTE_HELP_POLL_MS : null;
}

/* What support did (RH-07) --------------------------------------------------------------------------------------- */

export interface RemoteHelpStepRow {
  key: string;
  /** `14:02` today, `20 Oct 14:02` another day. */
  time: string;
  at: string;
  /** The step's words; for a command, `Ran` and the line in `code`. */
  text: string;
  /** A Fix command line, shown in code style after `text`. */
  code: string | null;
  /** The visit whose command line “Show” opens, on the first command step of a visit with a record. */
  transcript: string | null;
  /** A quiet line: “Earlier steps aren’t shown.” */
  muted: boolean;
}

/** A step's time: the clock today, the date and the clock before. */
export function remoteHelpStepTime(at: string, now: Date, timeZone?: string, locale?: string | null): string {
  const tz = zone(timeZone);
  const clock = formatClock(at, tz);
  return daysAgo(at, now, tz) <= 0 ? clock : `${formatDate(at, tz, { now }, locale)} ${clock}`;
}

function stepRow(
  visit: RemoteHelpVisit,
  step: RemoteHelpStep,
  i: number,
  now: Date,
  timeZone: string | undefined,
  locale: string | null | undefined,
): RemoteHelpStepRow {
  const exec = step.kind === 'exec' && step.line;
  return {
    key: `${visit.id}:${i}`,
    time: remoteHelpStepTime(step.at, now, timeZone, locale),
    at: step.at,
    // “Ran”, then the line in code style.
    text: exec
      ? clientTree(locale, REMOTE_HELP_CLIENT_WORDS).ran
      : remoteHelpStepText(step, visit.who, locale),
    code: exec ? (step.line as string) : null,
    transcript: null,
    muted: false,
  };
}

/** How much of What support did shows before Show all: the newest visits, and each visit's last steps. */
export const REMOTE_HELP_FOLD = { visits: 3, steps: 3 } as const;

/** One visit in What support did: who, how much, when, and its steps (oldest first). */
export interface RemoteHelpVisitGroup {
  key: string;
  visitId: string;
  /** “Whombat support”. */
  who: string;
  level: RemoteHelpLevel;
  /** “Look and fix · 12 steps”. */
  line: string;
  /** “Today 14:02”, “Yesterday 09:15”, “20 Oct 14:02”: when it started. */
  when: string;
  /** Still going (no end yet). */
  ongoing: boolean;
  /** The steps the box kept, oldest first, after “Earlier steps aren’t shown.” where it left older ones out. */
  steps: RemoteHelpStepRow[];
  /** How many steps it had in all that the box says: the kept ones. */
  stepCount: number;
  /** The visit whose command line can be opened, or null where none was kept. */
  transcript: string | null;
}

function visitWhen(
  at: string,
  now: Date,
  timeZone: string | undefined,
  T: ReturnType<typeof remoteHelpText>,
  locale: string | null | undefined,
): string {
  const tz = zone(timeZone);
  const clock = formatClock(at, tz);
  const days = daysAgo(at, now, tz);
  if (days <= 0) return T.today(clock);
  if (days === 1) return T.yesterday(clock);
  return `${formatDate(at, tz, { now }, locale)} ${clock}`;
}

/**
 * What support did, one group per visit (newest first), so a long history folds: each visit says who came, how much
 * they could do, when, and how many steps, over its own steps. The steps are `remoteHelpVisitRows`' without “Show” on a
 * step (the visit carries its command line itself) and with only their clock (the visit says the day).
 */
export function remoteHelpVisitGroups(
  visits: readonly RemoteHelpVisit[],
  options: { now: Date; timeZone?: string; locale?: string | null },
): RemoteHelpVisitGroup[] {
  const tz = zone(options.timeZone);
  const T = remoteHelpText(options.locale);
  const W = remoteHelpWords(options.locale);
  const earlier = T.earlier;
  return visits.map((visit) => {
    // The visit's header says the day, so a step says only its clock.
    const steps = visit.steps.map((step, i) => ({
      ...stepRow(visit, step, i, options.now, options.timeZone, options.locale),
      time: formatClock(step.at, tz),
    }));
    if (visit.truncated)
      steps.unshift({
        key: `${visit.id}:earlier`,
        time: '',
        at: visit.startedAt,
        text: earlier,
        code: null,
        transcript: null,
        muted: true,
      });
    return {
      key: visit.id,
      visitId: visit.id,
      who: visit.who,
      level: visit.level,
      line: [W.levels[visit.level].label, T.stepCount(visit.steps.length)].join(' · '),
      when: visitWhen(visit.startedAt, options.now, options.timeZone, T, options.locale),
      ongoing: visit.endedAt === null,
      steps,
      stepCount: visit.steps.length,
      transcript: visit.transcriptBytes > 0 ? visit.id : null,
    };
  });
}
