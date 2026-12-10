/**
 * Whombat's own Home API 2 calls over an `ApplianceSession` (docs/decisions/home.md):
 * `boxes`, `boxes.add`, `join.find`, `unlink`, `tunnel.open`, `tunnel.send`, `tunnel.close`, `backups`, `backups.delete`,
 * and the move from Home Assistant's `ha.candidates` and `ha.handOver`, which a Whombat answers its owner from session
 * minor 129 without any link to the Home box.
 *
 * Pure: browser, React Native, and Node safe.
 */
import {
  HOME_API,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  homeAnswerOutput,
  type LinkedBox,
} from '@whombat/home-api/v2';
import {
  HOME_HA_OWN_WHOMBATS_MINOR,
  HOME_V2_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { sessionOps } from '../../session/managed-ops';
import type { ApplianceSession, CallOptions } from '../../session/types';
import type { WhombatPoolSnapshot } from '../../unified/types';
import type { WhombatLinks } from './boxes';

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
  | 'ha.handOver';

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

/** One of the person's Whombats as the app holds it: its session (null while it holds none) and whether they own it. */
export interface HaWhombatSource {
  device: string;
  name: string;
  owner: boolean;
  session: ApplianceSession | null;
  /** The app is still opening its session with it, and the person may own it: it may be asked in a moment. */
  connecting?: boolean;
}

/**
 * Whether the move from Home Assistant asks this Whombat: the person's own, while the app holds an open session to it
 * that answers the move's calls. Nobody else's Whombat is asked, and an older one isn't either.
 */
export function answersHaHandOver(w: HaWhombatSource): w is HaWhombatSource & { session: ApplianceSession } {
  const state = w.session?.state();
  return w.owner && state?.status === 'open' && whombatSpeaksHaHandOver(state.info.protocol);
}

/** The person's Whombats the move from Home Assistant asks (`answersHaHandOver`), each with its calls. */
export function haHandOverWhombats(
  whombats: readonly HaWhombatSource[],
  lang?: () => string | null | undefined,
): { device: string; name: string; api: WhombatHomeApi }[] {
  return whombats
    .filter(answersHaHandOver)
    .map((w) => ({ device: w.device, name: w.name, api: whombatHomeApi(w.session, lang) }));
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

/** Asks a Whombat to stop carrying a Home box (for its owner); true once it doesn't, also when it already didn't. */
export async function unlinkHomeBox(api: WhombatHomeApi, box: string): Promise<boolean> {
  try {
    await api.call('unlink', { box });
    return true;
  } catch (e) {
    return e instanceof HomeBoxV2Error && e.code === 'not_linked';
  }
}

/** Maps a person's multi-Whombat session pool snapshots into `WhombatLinks[]` for `homeBoxEntries`. */
export function whombatLinksFromPool(
  snapshots: readonly (Pick<WhombatPoolSnapshot, 'device' | 'name' | 'status' | 'viewerRole'> & {
    readonly homeBoxes?: readonly LinkedBox[] | null;
  })[],
): WhombatLinks[] {
  return snapshots.map((s) => ({
    device: s.device,
    name: s.name,
    online: s.status === 'open',
    boxes: s.viewerRole === 'owner' ? (s.homeBoxes ?? null) : null,
  }));
}
