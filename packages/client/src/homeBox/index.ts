/**
 * Whombat Home in the apps (docs/decisions/home.md): the one request (`homeBox.call`) as a typed call, the refusals as
 * one error, who sees Settings → This Whombat → Whombat Home, the letters as the six boxes take them, and what the
 * page says about a paired Home box. Pure: the web and the phone read the same words and views. Nothing here is kept
 * anywhere but in memory: unpairing leaves nothing of Home on a device.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type BoxHandle,
  type BoxStatus,
  type Compare,
  type CompareDay,
  type CompareState,
  type DeviceKind,
  type DevicePage,
  type DeviceRow,
  type DevicesList,
  type Difference,
  type Energy,
  type Floor,
  type History,
  HOME_API,
  type HomeBoxSettings,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type HomeLiveMessage,
  homeAnswerOutput,
  type Maker,
  normalizeLetters,
  type Overview,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  type PairedBox,
  type PairLetters,
  type PauseState,
  type Reading,
  type RoomCard,
  type RoomFact,
  type RoomGroup,
  type RoomPage,
  type SameWhen,
  type Source,
  shortFingerprint,
  type Unit,
  type Value,
  type ValueGroup,
} from '@whombat/home-api';
import { HOME_BOX_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { sinceText } from '../managed/updates';
import { sessionOps } from '../session/managed-ops';
import type { ApplianceSession, ChunkSource, UploadStreamOptions } from '../session/types';
import { sendHomeImportZip } from './importUpload';

export type {
  HomeBackups,
  HomeSources,
  ImportFrom,
  ImportPreview,
  Mapping,
  RecoveryState,
  ShadowCheck,
  ShadowWeek,
  SourceSettings,
} from '@whombat/home-api';
export { formatLetters, MAKERS, PAIR_LETTERS_LENGTH, snapToRange } from '@whombat/home-api';
export * from './control';
export {
  formatCompareState,
  formatHomeBytes,
  formatHomeKind,
  formatHomeKwh,
  formatHomeMaker,
  formatHomeNumber,
  formatHomeReading,
  formatHomeStateWord,
  formatHomeWatts,
  formatRoomGroup,
  formatValueGroup,
  homeHeaderLine,
} from './format';
export * from './setup';
export * from './rules';
export * from './views';
export type {
  BoxHandle,
  BoxStatus,
  Compare,
  CompareDay,
  CompareState,
  DeviceKind,
  DevicePage,
  DeviceRow,
  DevicesList,
  Difference,
  Energy,
  Floor,
  History,
  HomeBoxSettings,
  HomeError,
  HomeLiveMessage,
  Maker,
  Overview,
  PairedBox,
  PairLetters,
  PauseState,
  Reading,
  RoomCard,
  RoomFact,
  RoomGroup,
  RoomPage,
  SameWhen,
  Source,
  Unit,
  Value,
  ValueGroup,
};

/** The Home API's calls through this Whombat's session: the output checked against the call's own schema. */
export interface HomeBoxApi {
  call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>>;
  /**
   * Bring in from a zip: sends the zip of Home Assistant's configuration to this Whombat and answers with the upload's
   * id for `import.preview`. Missing where nothing can take one.
   */
  uploadImport?(
    input: { burrow: string; file: ChunkSource },
    options?: UploadStreamOptions,
  ): Promise<{ upload: string }>;
}

/** A refusal of a Home call (`not_paired`, `wrong_letters`, …): an answer, said in plain words by `homeBoxErrorText`. */
export class HomeBoxError extends Error {
  readonly error: HomeError;
  constructor(error: HomeError) {
    super(`Home box: ${error.code}`);
    this.name = 'HomeBoxError';
    this.error = error;
  }
  get code(): HomeError['code'] {
    return this.error.code;
  }
}

/** The refusal's code, or null for anything else (the session dropped, a box that doesn't have the request). */
export function homeBoxErrorCode(error: unknown): HomeError['code'] | null {
  return error instanceof HomeBoxError ? error.code : null;
}

/** The language a Home box answers in: Dutch for Dutch, English otherwise. */
export function homeLang(locale: string | null | undefined): 'en' | 'nl' {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('nl') ? 'nl' : 'en';
}

/** The Home calls over a box's session, in the language `lang` gives when each is asked. */
export function homeBoxApi(session: ApplianceSession, lang: () => string | null | undefined): HomeBoxApi {
  return {
    async call(call, input) {
      const answer = await sessionOps.homeBoxCall(session, {
        api: HOME_API,
        lang: homeLang(lang()),
        call,
        input: input ?? {},
      });
      return homeBoxOutput(call, answer);
    },
    uploadImport: (input, options) => sendHomeImportZip(session, input, options),
  };
}

/** A Home answer's output, checked against the call's own schema; its refusal thrown as a `HomeBoxError`. */
export function homeBoxOutput<N extends HomeCallName>(
  call: N,
  answer: { ok: true; output: unknown } | { ok: false; error: unknown },
): HomeCallOutput<N> {
  if (!answer.ok) throw new HomeBoxError(answer.error as HomeError);
  return homeAnswerOutput(call, answer.output);
}

/**
 * Settings → This Whombat → Whombat Home: the owner's, paired or not, on a box that speaks Whombat Home (session minor
 * 104). Members never see it: only owners pair and unpair.
 */
export function homeBoxSettingsShown(input: {
  protocol: ProtocolVersion | null | undefined;
  owner: boolean;
}): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOME_BOX_MINOR);
}

/** Whether this Whombat speaks Whombat Home (session minor 104): only then do the apps ask whether a Home box is paired. */
export function homeBoxSpoken(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_BOX_MINOR);
}

/**
 * The Home place in the sidebar and phone Places: shown to everyone on the Whombat (owners and invited members alike),
 * and only while a Home box is paired on a Whombat that speaks Whombat Home (session minor 104).
 */
export function homePlaceShown(input: {
  protocol: ProtocolVersion | null | undefined;
  status: BoxStatus | null | undefined;
}): boolean {
  return protocolAtLeast(input.protocol, HOME_BOX_MINOR) && input.status?.paired === true;
}

const ALPHABET = new Set(PAIR_LETTERS_ALPHABET);

/**
 * What the six boxes take: capitals of the Home box's alphabet only (no I, L, O, S, U or Z, which it never shows), at
 * most six; spaces, dashes and lower case as typed or pasted are fine.
 */
export function homeLettersInput(typed: string): string {
  return [...typed.toUpperCase()]
    .filter((c) => ALPHABET.has(c))
    .join('')
    .slice(0, PAIR_LETTERS_LENGTH);
}

/** The six letters when all are typed, else null. */
export function homeLettersReady(value: string): PairLetters | null {
  return normalizeLetters(value);
}

/** The Home box page's words, in the page's language. */
export function homeBoxWords(locale?: string | null) {
  return clientTree(locale, HOME_BOX_WORDS);
}

export type HomeBoxWords = ReturnType<typeof homeBoxWords>;

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/** “9 December”, with the year when it isn't this one. */
function dayText(iso: string, now: Date, locale: string | null | undefined, timeZone?: string): string {
  const at = new Date(iso);
  const year = (d: Date) =>
    new Intl.DateTimeFormat('en', { year: 'numeric', ...(timeZone && { timeZone }) }).format(d);
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    day: 'numeric',
    month: 'long',
    ...(year(at) !== year(now) && { year: 'numeric' }),
    ...(timeZone && { timeZone }),
  }).format(at);
}

/** What the page shows of a paired Home box (the design's Settings → Whombat Home). */
export interface HomeBoxCardView {
  /** `Whombat Home 0.1.0 · paired 9 December by Mara Okafor`. */
  meta: string;
  connected: boolean;
  chip: { tone: 'ok' | 'warn'; label: string };
  /** Why it can't be reached and what to do; null while connected. */
  unreachable: string | null;
  /** Its key short (`NHZRP 4ZBFM 2NR2L`), the whole one a tap away. */
  key: { short: string; whole: string };
}

export function homeBoxCardView(
  box: PairedBox,
  options: { locale?: string | null; now?: Date; timeZone?: string } = {},
): HomeBoxCardView {
  const w = homeBoxWords(options.locale).page;
  const now = options.now ?? new Date();
  const date = dayText(box.pairedAt, now, options.locale, options.timeZone);
  const meta = box.homeBox.version
    ? fill(w.meta, { version: box.homeBox.version, date, name: box.pairedBy })
    : fill(w.metaNoVersion, { date, name: box.pairedBy });
  const connected = box.link.state === 'connected';
  return {
    meta,
    connected,
    chip: connected ? { tone: 'ok', label: w.connected } : { tone: 'warn', label: w.unreachable },
    unreachable: connected
      ? null
      : fill(w.unreachableLine, { when: sinceText(box.link.since, now, options.timeZone, options.locale) }),
    key: {
      short: shortFingerprint(box.homeBox.fingerprint),
      whole: box.homeBox.fingerprint.replaceAll('-', ' '),
    },
  };
}

/** A Home call's refusal, or any other failure, in plain words. */
export function homeBoxErrorText(
  error: unknown,
  options: { locale?: string | null; now?: Date; timeZone?: string } = {},
): string {
  const w = homeBoxWords(options.locale).errors;
  if (!(error instanceof HomeBoxError)) return w.failed;
  const e = error.error;
  const now = options.now ?? new Date();
  switch (e.code) {
    case 'no_box_waiting':
      return w.noBox;
    case 'wrong_letters':
      return w.wrongLetters;
    case 'too_many_tries':
      // A clock time (`14:41`), or the day when it isn't today.
      return fill(w.tooManyTries, { time: sinceText(e.until, now, options.timeZone, options.locale) });
    case 'already_paired':
      return w.alreadyPaired;
    case 'unsupported_version':
      return e.whoMustUpdate === 'whombat' ? w.whombatUpdate : w.homeBoxUpdate;
    case 'busy':
      return w.busy;
    case 'owners_only':
      return w.ownersOnly;
    case 'not_paired':
      return w.notPaired;
    case 'unreachable':
      return w.unreachable;
    case 'not_found':
      return e.what === 'backup' ? w.backupGone : w.notFound;
    case 'expired':
      return w.expired;
    case 'unknown_call':
      return w.unknownCall;
    case 'home_assistant':
      switch (e.problem) {
        case 'not_connected':
          return w.haNotConnected;
        case 'unreachable':
          return w.haUnreachable;
        case 'not_admin':
          return w.haNotAdmin;
        case 'no_knx':
          return w.haNoKnx;
        default:
          return w.haRefused;
      }
    case 'import_source':
      return (e.source === 'github' ? w.github : w.upload)[e.problem];
    case 'wrong_recovery_code':
      return w.wrongRecoveryCode;
    case 'too_big':
      return w.tooBig;
    case 'invalid_input':
      return w.invalidInput;
    default:
      return w.failed;
  }
}

/** Whether a refusal is about the letters typed (shown under the six boxes) rather than the dialog as a whole. */
export function homeBoxLettersProblem(error: unknown): boolean {
  const code = homeBoxErrorCode(error);
  return code === 'wrong_letters' || code === 'too_many_tries';
}

/** A waiting Home box as the dialog names it when more than one shows letters. */
export function homeBoxWaitingLabel(address: string, locale?: string | null): string {
  return fill(homeBoxWords(locale).pairDialog.boxAt, { address });
}
