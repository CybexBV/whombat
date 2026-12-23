/**
 * Whombat's own Home API 2 calls over an `ApplianceSession` (docs/decisions/home.md):
 * `boxes`, `boxes.add`, `join.find`, `unlink`, `tunnel.open`, `tunnel.send`, `tunnel.close`, `backups`, `backups.delete`,
 * and the move from Home Assistant's `ha.candidates` and `ha.handOver`, which a Whombat answers its owner from session
 * minor 129 without any link to the Home box; from session minor 138 also Home Assistant's folder for Bring in, read
 * over the Whombat's own SSH key (`homeBox.haFiles`, an export stream of a zip).
 *
 * Pure: browser, React Native, and Node safe.
 */
import {
  type HaFilesProblem,
  HOME_API,
  HOME_IMPORT_ZIP_MAX_BYTES,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  homeAnswerOutput,
} from '@whombat/home-api/v2';
import {
  HOME_CONNECTOR_HELP_MINOR,
  HOME_HA_FOLDER_MINOR,
  HOME_HA_OWN_WHOMBATS_MINOR,
  HOME_V2_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { sessionOps } from '../../session/managed-ops';
import type { ApplianceSession, CallOptions } from '../../session/types';

/** The Home API 2 calls answered by a Whombat itself (never forwarded to a Home box for a person). */
export type WhombatHomeCallName =
  | 'boxes'
  | 'boxes.add'
  | 'join.find'
  | 'unlink'
  | 'tunnel.open'
  | 'tunnel.send'
  | 'tunnel.close'
  | 'backups'
  | 'backups.delete'
  | 'ha.candidates'
  | 'ha.handOver'
  | 'bring.candidates'
  | 'bring.begin'
  | 'bring.handOver';

/** A refusal of a Home API 2 call (`not_linked`, `not_allowed`, `tunnel`, …). */
export class HomeBoxV2Error extends Error {
  readonly error: HomeError;
  constructor(error: HomeError) {
    super(`Home box: ${error.code}`);
    this.name = 'HomeBoxV2Error';
    this.error = error;
  }
  get code(): HomeError['code'] {
    return this.error.code;
  }
}

/** Whether a Whombat at `protocol` speaks Home API 2 (session minor 120). */
export function whombatSpeaksHomeV2(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_V2_MINOR);
}

/**
 * Whether a Whombat at `protocol` answers the move from Home Assistant's own calls (`ha.candidates`, `ha.handOver`)
 * for its owner without a link to the Home box (session minor 129): the app asks an older one neither, as those answered
 * only for a Home box they linked.
 */
export function whombatSpeaksHaHandOver(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_HA_OWN_WHOMBATS_MINOR);
}

/**
 * Whether a Whombat at `protocol` reads a Home Assistant's folder over its own SSH key for Bring in (session minor 138):
 * `ha.candidates` says for which, and `homeBox.haFiles` streams it as a zip.
 */
export function whombatReadsHaFolder(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_HA_FOLDER_MINOR);
}

/**
 * Whether a Whombat at `protocol` names what it is connected to for Home (`bring.*`, Home API 2.62) and answers help on a
 * connector's own page: both came with session minor 145, so an older one is asked neither.
 */
export function whombatSpeaksBring(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_CONNECTOR_HELP_MINOR);
}

/** Why a Whombat couldn't hand over Home Assistant's folder: its own words (`HaFilesProblem`), or more. */
export type HomeHaFolderProblem = HaFilesProblem | 'no_server' | 'slow' | 'too_big' | 'failed';

const FOLDER_PROBLEMS: readonly string[] = [
  'unreachable',
  'refused',
  'host_key',
  'no_folder',
  'no_server',
  'slow',
];

export class HomeHaFolderError extends Error {
  readonly problem: HomeHaFolderProblem;
  override readonly cause: unknown;
  constructor(problem: HomeHaFolderProblem, cause?: unknown) {
    super(`Home Assistant's folder: ${problem}`);
    this.name = 'HomeHaFolderError';
    this.problem = problem;
    this.cause = cause;
  }
}

/**
 * Home Assistant's folder as a zip, read by the Whombat over its own SSH key (`homeBox.haFiles`), for the app to hand to
 * the Home box's Bring in. Throws `HomeHaFolderError`.
 */
export async function readHaFolderZip(
  session: ApplianceSession,
  connection: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let stream: Awaited<ReturnType<ApplianceSession['openResource']>>;
  try {
    stream = await session.openResource(
      { kind: 'export', op: 'homeBox.haFiles', input: { connection } },
      signal ? { signal } : {},
    );
  } catch (err) {
    const details = (err as { details?: { code?: unknown; problem?: unknown } } | null)?.details;
    const problem =
      details?.code === 'ha_files' &&
      typeof details.problem === 'string' &&
      FOLDER_PROBLEMS.includes(details.problem)
        ? (details.problem as HomeHaFolderProblem)
        : 'failed';
    throw new HomeHaFolderError(problem, err);
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of stream.chunks) {
      total += chunk.byteLength;
      if (total > HOME_IMPORT_ZIP_MAX_BYTES) {
        stream.cancel();
        throw new HomeHaFolderError('too_big');
      }
      parts.push(chunk);
    }
  } catch (err) {
    if (err instanceof HomeHaFolderError) throw err;
    throw new HomeHaFolderError('failed', err);
  }
  // Less than an empty zip: not a zip at all.
  if (total < 22) throw new HomeHaFolderError('failed');
  const zip = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    zip.set(part, at);
    at += part.byteLength;
  }
  return zip;
}

/** One of the person's Whombats as the app holds it: its session (null while it holds none) and whether they own it. */
export interface HaWhombatSource {
  device: string;
  name: string;
  owner: boolean;
  session: ApplianceSession | null;
  /** The app is still opening its session with it, and the person may own it: it may be asked in a moment. */
  connecting?: boolean;
  /**
   * Its PeerId as the app pinned it, where known: the same Whombat as the account's or the passkey's list names, also
   * while its session isn't open.
   */
  peer?: string | null;
  /** The app's last word is that the person is a member there: it is never asked, whatever its session says. */
  member?: boolean;
  /**
   * This app is let in there, whether its session is open or not: while it is away it is unreachable, never a Whombat
   * to connect again.
   */
  enrolled?: boolean;
}

/**
 * Whether a question or the move may ask this Whombat now or in a moment: the person's own, or one the app is still
 * opening that they may own. Never a member's, and never one that is only enrolled here (away, or whose it is unknown).
 */
export function mayAskWhombat(w: Pick<HaWhombatSource, 'owner' | 'connecting' | 'member'>): boolean {
  return !w.member && (w.owner || w.connecting === true);
}

/**
 * Whether the assistant's discovery hears of this Whombat from the app: one it may ask (`mayAskWhombat`), and one it
 * is let in at, also away or as a member, so discovery says so instead of offering to connect it again.
 */
export function assistantDiscoverable(
  w: Pick<HaWhombatSource, 'owner' | 'connecting' | 'member' | 'enrolled'>,
): boolean {
  return mayAskWhombat(w) || w.enrolled === true;
}

/**
 * Whether the move from Home Assistant asks this Whombat: the person's own, while the app holds an open session to it
 * that answers the move's calls. Nobody else's Whombat is asked, and an older one isn't either.
 */
export function answersHaHandOver(w: HaWhombatSource): w is HaWhombatSource & { session: ApplianceSession } {
  const state = w.session?.state();
  return w.owner && state?.status === 'open' && whombatSpeaksHaHandOver(state.info.protocol);
}

/**
 * The person's Whombats the move from Home Assistant asks (`answersHaHandOver`), each with its calls, and with `folder`
 * when it reads a Home Assistant's folder for Bring in (`whombatReadsHaFolder`).
 */
export function haHandOverWhombats(
  whombats: readonly HaWhombatSource[],
  lang?: () => string | null | undefined,
): {
  device: string;
  name: string;
  api: WhombatHomeApi;
  folder?: (connection: string, signal?: AbortSignal) => Promise<Uint8Array>;
}[] {
  return whombats.filter(answersHaHandOver).map((w) => {
    const session = w.session;
    const state = session.state();
    const reads = state.status === 'open' && whombatReadsHaFolder(state.info.protocol);
    return {
      device: w.device,
      name: w.name,
      api: whombatHomeApi(session, lang),
      ...(reads
        ? {
            folder: (connection: string, signal?: AbortSignal) =>
              readHaFolderZip(session, connection, signal),
          }
        : {}),
    };
  });
}

/** Language for Home calls: Dutch for Dutch locales, English otherwise. */
export function homeV2Lang(locale: string | null | undefined): 'en' | 'nl' {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('nl') ? 'nl' : 'en';
}

/** Typed client for Whombat's own Home API 2 calls over `homeBox.call`. */
export interface WhombatHomeApi {
  call<N extends WhombatHomeCallName>(
    call: N,
    input: HomeCallInput<N>,
    options?: CallOptions,
  ): Promise<HomeCallOutput<N>>;
}

/** Parses one Home API 2 answer against its call schema, throwing `HomeBoxV2Error` on refusal. */
export function parseHomeV2Output<N extends HomeCallName>(
  call: N,
  answer: { ok: true; output: unknown } | { ok: false; error: unknown },
): HomeCallOutput<N> {
  if (!answer.ok) throw new HomeBoxV2Error(answer.error as HomeError);
  return homeAnswerOutput(call, answer.output);
}

/** Creates a typed Home API 2 client for Whombat's own calls on `session`. */
export function whombatHomeApi(
  session: ApplianceSession,
  lang?: () => string | null | undefined,
): WhombatHomeApi {
  return {
    async call(call, input, options) {
      const answer = await sessionOps.homeBoxCall(
        session,
        {
          api: HOME_API,
          lang: homeV2Lang(lang?.()),
          call,
          input: input ?? {},
        },
        options,
      );
      return parseHomeV2Output(call, answer);
    },
  };
}
