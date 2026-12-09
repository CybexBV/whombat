/**
 * Whombat's own Home API 2 calls over an `ApplianceSession` (docs/decisions/home.md):
 * `boxes`, `boxes.add`, `join.find`, `unlink`, `tunnel.open`, `tunnel.send`, `tunnel.close`, `backups`, `backups.delete`,
 * and from session minor 125 the move from Home Assistant's `ha.candidates` and `ha.handOver`.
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
  HOME_HA_HANDOVER_MINOR,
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
 * Whether a Whombat at `protocol` answers the move from Home Assistant's own calls (`ha.candidates`, `ha.handOver`,
 * session minor 125): the app asks an older one neither.
 */
export function whombatSpeaksHaHandOver(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOME_HA_HANDOVER_MINOR);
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
