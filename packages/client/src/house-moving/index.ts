/**
 * Moving a device off Home Assistant in the apps (`house.move.*`, minor 57; shared by web and phone,
 * DOM-free): whether the owner's app offers it, the typed refusal a move op answered with, the steps of a move with
 * their state for the move sheet, what can move grouped for the source's page, what waits on the owner, cache
 * invalidation, and every code phrased in the viewer's language.
 *
 * React hooks live in `@whombat/client/house-moving/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import {
  HOUSE_ERROR_CODES,
  type HouseErrorCode,
  type HouseHaAutomationHandoff,
  type HouseIntegrationSharing,
  type HouseMoveAutomationRefusalCode,
  type HouseMoveBlock,
  type HouseMoveEntities,
  type HouseMoveIntegrationId,
  type HouseMoveMatchItem,
  type HouseMoveMatchProof,
  type HouseMoveRecord,
  type HouseMoveState,
  type HouseMoveStayingEntity,
  type HouseMoveStayingReason,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import {
  HOUSE_HEATING_MOVES_MINOR,
  HOUSE_MOVING_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { formatHouseError } from '../house/format';
import { houseHaAutomationsText } from '../house-ha-automations/index';
import { houseOutcomeUnknown } from '../house-inventory/index';
import { integrationName } from '../houseNative/index';
import { ApiError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { HOUSE_MOVING_WORDS } from '../i18n/messages/houseMoving';
import { queryKeys } from '../query/keys';

export interface HouseMovingAvailableInput {
  /** Negotiated session protocol version. */
  protocol: ProtocolVersion | null | undefined;
  /** True only for the box owner: members never move devices. */
  owner: boolean;
}

/** Whether “Move to Whombat” is offered to this viewer on this box. */
export function houseMovingAvailable(input: HouseMovingAvailableInput): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_MOVING_MINOR);
}

/** Whether Move all matched, Nibe handover and native configure are supported by this box. */
export function houseHeatingMovesAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_HEATING_MOVES_MINOR);
}

/** The declared `HouseErrorCode` a move op refused with, or null (the sheet phrases it in the viewer's language). */
export function houseMoveRefusal(err: unknown): HouseErrorCode | null {
  if (!(err instanceof ApiError)) return null;
  const directDetails = err.details as Record<string, unknown> | undefined;
  const bodyDetails = (err.body as { error?: { details?: Record<string, unknown> } } | undefined)?.error
    ?.details;
  const code = directDetails?.code ?? bodyDetails?.code;
  if (typeof code !== 'string') return null;
  return (HOUSE_ERROR_CODES as readonly string[]).includes(code) ? (code as HouseErrorCode) : null;
}

/**
 * The order the sheet shows why parts stay: what the person made or named in Home Assistant first, then the
 * thermostats that stay whole, right before the parts that stay with their device (often a thermostat's own reading),
 * and Home Assistant's readings about its own connection last.
 */
export const HOUSE_MOVE_STAYING_ORDER: readonly HouseMoveStayingReason[] = [
  'made_in_ha_ui',
  'own_unique_id',
  'not_in_project',
  'read_differently',
  'unclear',
  'setpoint_shift',
  'setpoint_differs',
  'with_its_device',
  'ha_connection',
];

/**
 * The parts that stay with Home Assistant when an integration's parts move one by one (KNX), grouped by why, in a fixed
 * order (`HOUSE_MOVE_STAYING_ORDER`), each group by name: the sheet says each reason once
 * (`houseMoving.entities.why.<reason>`) and lists its parts.
 */
export function houseMoveStayingGroups(
  entities: Pick<HouseMoveEntities, 'staying'>,
): { reason: HouseMoveStayingReason; entities: HouseMoveStayingEntity[] }[] {
  return HOUSE_MOVE_STAYING_ORDER.map((reason) => ({
    reason,
    entities: entities.staying
      .filter((e) => e.reason === reason)
      .sort((a, b) => a.name.localeCompare(b.name) || a.capabilityId.localeCompare(b.capabilityId)),
  })).filter((g) => g.entities.length > 0);
}

/** A step of a move on the sheet: prepare, switch, check, confirm. */
export type HouseMoveStepKey = 'prepare' | 'switch' | 'check' | 'confirm';
export type HouseMoveStepState = 'done' | 'current' | 'waiting' | 'undone' | 'cancelled';

export interface HouseMoveStepView {
  key: HouseMoveStepKey;
  state: HouseMoveStepState;
  /** When the step happened (ISO), when it did. */
  at: string | null;
}

const ORDER: readonly HouseMoveStepKey[] = ['prepare', 'switch', 'check', 'confirm'];
const DONE_THROUGH: Record<HouseMoveState, number> = {
  prepared: 0,
  switched: 1,
  checked: 2,
  confirmed: 3,
  rolled_back: -1,
};

/**
 * The four steps of a move with their state: the ones behind it done, the next one current, the rest waiting. A move
 * that was moved back shows its steps undone; one cancelled before it switched kept its plan and did nothing else.
 */
export function houseMoveSteps(
  move: Pick<HouseMoveRecord, 'state' | 'createdAt' | 'switchedAt' | 'checkedAt' | 'confirmedAt'>,
): HouseMoveStepView[] {
  const through = DONE_THROUGH[move.state];
  const at: Record<HouseMoveStepKey, string | null> = {
    prepare: move.createdAt,
    switch: move.switchedAt,
    check: move.checkedAt,
    confirm: move.confirmedAt,
  };
  const cancelled = houseMoveCancelled(move);
  return ORDER.map((key, i) => ({
    key,
    at: at[key],
    state: cancelled
      ? key === 'prepare'
        ? 'done'
        : 'cancelled'
      : move.state === 'rolled_back'
        ? 'undone'
        : i <= through
          ? 'done'
          : i === through + 1
            ? 'current'
            : 'waiting',
  }));
}

/** A move cancelled before it switched: nothing moved, so nothing was moved back. */
export function houseMoveCancelled(move: Pick<HouseMoveRecord, 'state' | 'switchedAt'>): boolean {
  return move.state === 'rolled_back' && !move.switchedAt;
}

/** A move's state in words: “Cancelled” for one that never switched, not “Moved back”. */
export function houseMoveStateWord(
  move: Pick<HouseMoveRecord, 'state' | 'switchedAt'>,
  locale?: string | null,
): string {
  const states = houseMovingWords(locale).move.states;
  return houseMoveCancelled(move) ? states.cancelled : states[move.state];
}

/** What the owner may do with a move now: the next step, and whether Move back is still there. */
export function houseMoveNext(move: Pick<HouseMoveRecord, 'state' | 'canRollback'>): {
  next: Exclude<HouseMoveStepKey, 'prepare'> | null;
  moveBack: boolean;
} {
  const next =
    move.state === 'prepared'
      ? 'switch'
      : move.state === 'switched'
        ? 'check'
        : move.state === 'checked'
          ? 'confirm'
          : null;
  return { next, moveBack: move.canRollback };
}

/** Invalidates the moves and what a move changes: House's own reads and the Home Assistant inventory. */
export function invalidateHouseMoves(qc: QueryClient): void {
  for (const scope of [
    'house.move.list',
    'house.move.get',
    'house.move.matches',
    'house.move.preview',
    'house.inventory.read',
    'house.device',
  ])
    void qc.invalidateQueries({ queryKey: queryKeys.scope(scope) });
}

type Words = ReturnType<typeof movingWords>;

function movingWords(locale?: string | null) {
  return clientTree(locale, HOUSE_MOVING_WORDS);
}

function listText(locale: string | null | undefined, items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  const and = (locale ?? '').toLowerCase().startsWith('nl') ? 'en' : 'and';
  return `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}`;
}

/** The details a move op refused with (`capabilityName`, `refusalCode`, …), or an empty object. */
function refusalDetails(err: unknown): Record<string, unknown> {
  if (!(err instanceof ApiError)) return {};
  const direct = err.details as Record<string, unknown> | undefined;
  const body = (err.body as { error?: { details?: Record<string, unknown> } } | undefined)?.error?.details;
  return direct ?? body ?? {};
}

/**
 * What stops a move, in words, and what the owner can do about it (null when there's nothing to do). `integration` is
 * the name of the integration the move goes to, for a block about it.
 */
export function houseMoveBlockText(
  block: Pick<
    HouseMoveBlock,
    'code' | 'deviceName' | 'automationName' | 'capabilityName' | 'refusalCode' | 'entityId'
  >,
  locale?: string | null,
  opts?: { integration?: string | null },
): { text: string; reason: string | null; fix: string | null } {
  const w = movingWords(locale);
  const vars = {
    device: block.deviceName ?? '',
    automation: block.automationName ?? '',
    part: block.capabilityName ?? block.entityId ?? block.deviceName ?? '',
    integration: opts?.integration || w.theIntegration,
  };
  const fix = Object.hasOwn(w.fixes, block.code) ? w.fixes[block.code as keyof Words['fixes']] : null;
  return {
    text: interpolate(w.blocks[block.code], vars),
    reason: block.refusalCode ? w.rewrite[block.refusalCode] : null,
    fix: fix ? interpolate(fix, vars) : null,
  };
}

/** Why an older Whombat automation can't be updated by the move. */
export function houseMoveRewriteText(code: HouseMoveAutomationRefusalCode, locale?: string | null): string {
  return movingWords(locale).rewrite[code];
}

/** The first block a refused “Get it ready” named (`details.blocks`), or null. */
function refusalBlock(w: Words, err: unknown): HouseMoveBlock | null {
  const blocks = refusalDetails(err).blocks;
  const first: unknown = Array.isArray(blocks) ? blocks[0] : null;
  if (!first || typeof first !== 'object') return null;
  const code = (first as { code?: unknown }).code;
  return typeof code === 'string' && Object.hasOwn(w.blocks, code) ? (first as HouseMoveBlock) : null;
}

/** What to do after a refusal: the move's own next step, else the matching fix when it needs no name. */
function nextStep(w: Words, code: HouseErrorCode): string | null {
  if (Object.hasOwn(w.next, code)) return w.next[code as keyof Words['next']];
  const fix = Object.hasOwn(w.fixes, code) ? w.fixes[code as keyof Words['fixes']] : null;
  return fix && !/\{\w+\}/.test(fix) ? fix : null;
}

/**
 * A refused move op in words, with what to do next: what stops it (the first block a refused “Get it ready” named),
 * else the move's own words, then House's, else “That didn't work”.
 */
export function houseMoveRefusalText(err: unknown, locale?: string | null): string {
  const w = movingWords(locale);
  const block = refusalBlock(w, err);
  if (block) {
    const t = houseMoveBlockText(block, locale);
    return [t.text, t.reason, t.fix].filter(Boolean).join(' ');
  }
  const code = houseMoveRefusal(err);
  if (!code) return formatHouseError(null, locale);
  const details = refusalDetails(err);
  if (code === 'ha_not_answering_for_device' && details.nibeGatewayStillOnWhombat === true) {
    const target = typeof details.previousTarget === 'string' ? details.previousTarget.trim() : '';
    return target ? interpolate(w.move.moveBackGateway, { target }) : w.move.moveBackGatewayUnknown;
  }
  const own = Object.hasOwn(w.errors, code) ? w.errors[code as keyof Words['errors']] : null;
  const text = own ?? formatHouseError(code, locale);
  const refusal = details.refusalCode;
  const reason =
    typeof refusal === 'string' && Object.hasOwn(w.rewrite, refusal)
      ? w.rewrite[refusal as HouseMoveAutomationRefusalCode]
      : null;
  return [text, reason, nextStep(w, code)].filter(Boolean).join(' ');
}

/**
 * A refused “Switch it off” for a Home Assistant automation a move holds, in words: the hand-off's own words first,
 * then the move's, then the Home Assistant automations' (read-only, no access, …).
 */
export function houseMoveHandoffRefusalText(err: unknown, locale?: string | null): string {
  const w = movingWords(locale);
  const code = houseMoveRefusal(err);
  if (code && Object.hasOwn(w.handoff.errors, code))
    return w.handoff.errors[code as keyof Words['handoff']['errors']];
  if (code && Object.hasOwn(w.errors, code)) return houseMoveRefusalText(err, locale);
  return houseHaAutomationsText(locale).refusalText(err);
}

/**
 * A step op whose answer was lost: it may have happened, so the screen says so and reads the move again instead of
 * sending it again (switch, confirm and Move back are never resent). A refusal, or a request that never reached the
 * Whombat, did not happen.
 */
export function houseMoveOutcomeUnknown(err: unknown): boolean {
  return houseOutcomeUnknown(err);
}

/** How a move proved two devices are one (“its network address and its serial number”). */
export function houseMoveProofText(
  proofs: readonly Pick<HouseMoveMatchProof, 'kind'>[],
  locale?: string | null,
) {
  const w = movingWords(locale);
  const kinds = [...new Set(proofs.map((p) => p.kind))];
  return kinds.length > 0
    ? interpolate(w.preview.proof, {
        proofs: listText(
          locale,
          kinds.map((k) => w.preview.proofs[k]),
        ),
      })
    : null;
}

/** A move's title: its one device by name, else how many. */
export function houseMoveTitle(
  move: Pick<HouseMoveRecord, 'devices' | 'deviceIds'>,
  locale?: string | null,
): string {
  const w = movingWords(locale);
  const [only] = move.devices;
  if (move.devices.length === 1 && only) return interpolate(w.move.title, { name: only.deviceName });
  return w.move.titleMany(Math.max(move.devices.length, move.deviceIds.length));
}

/** The move's devices by name (“Leeslamp and Bank”), for a row's line. */
export function houseMoveNames(move: Pick<HouseMoveRecord, 'devices'>, locale?: string | null): string {
  return listText(
    locale,
    move.devices.map((d) => d.deviceName),
  );
}

/** One integration's devices the owner can move from one Home Assistant source, for the source's page. */
export interface HouseMoveGroup {
  nativeSourceId: string;
  integration: HouseMoveIntegrationId;
  name: string;
  sharing: HouseIntegrationSharing;
  /** `integration`: the whole network moves at once (“Move all”); `device`: each device moves by itself. */
  scope: 'device' | 'integration';
  devices: HouseMoveMatchItem[];
}

export interface HouseMoveSourceView {
  /** What can move now, by integration (shared ones device by device, take-over ones whole). */
  groups: HouseMoveGroup[];
  /** Devices with more than one possible match: never guessed. */
  ambiguous: HouseMoveMatchItem[];
  /** Devices with no match in Whombat at all. */
  unmatchedCount: number;
  /** Devices that can move, not counting the ones a move holds now. */
  movableCount: number;
}

/**
 * What a Home Assistant source can move, from `house.move.matches`: clear matches grouped by the integration they
 * move to (devices a move holds now are left out, the move shows them), ambiguous ones apart, and a count of the rest.
 */
export function houseMoveSourceView(matches: readonly HouseMoveMatchItem[]): HouseMoveSourceView {
  const groups = new Map<string, HouseMoveGroup>();
  const ambiguous: HouseMoveMatchItem[] = [];
  let unmatchedCount = 0;
  let movableCount = 0;
  for (const m of matches) {
    if (m.status === 'ambiguous') {
      ambiguous.push(m);
      continue;
    }
    if (m.status !== 'matched' || !m.nativeSourceId || !m.nativeIntegration) {
      unmatchedCount += 1;
      continue;
    }
    if (m.activeMoveId) continue;
    movableCount += 1;
    const key = m.nativeSourceId;
    const group: HouseMoveGroup = groups.get(key) ?? {
      nativeSourceId: m.nativeSourceId,
      integration: m.nativeIntegration,
      name: integrationName(m.nativeIntegration),
      sharing: m.sharing ?? 'shared',
      scope: m.scope === 'integration' || m.sharing === 'takeover' ? 'integration' : 'device',
      devices: [],
    };
    group.devices.push(m);
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const g of sorted) g.devices.sort((a, b) => a.deviceName.localeCompare(b.deviceName));
  return { groups: sorted, ambiguous, unmatchedCount, movableCount };
}

/** A move still holding its devices: not yet confirmed or moved back. */
export function houseMoveActive(move: Pick<HouseMoveRecord, 'state'>): boolean {
  return move.state === 'prepared' || move.state === 'switched' || move.state === 'checked';
}

/** Something a move waits for the owner to do. */
export type HouseMoveAsk =
  | { kind: 'check' | 'confirm'; moveId: string; name: string }
  | {
      kind: 'switch_off' | 'manual' | 'turning_off';
      moveId: string;
      name: string;
      handoff: HouseHaAutomationHandoff;
    };

/**
 * What the house's moves wait for the owner to do, for “Needs a word from you”: a switched move to check, a checked
 * one to say works, and a Home Assistant automation to switch off now that Whombat's copy runs it (or to say it's off
 * when Whombat couldn't do it there, or when Home Assistant never said whether it did). A move that is only prepared
 * waits for nobody.
 */
export function houseMoveAsks(
  moves: readonly Pick<HouseMoveRecord, 'id' | 'state' | 'devices' | 'deviceIds' | 'haAutomationHandoffs'>[],
  locale?: string | null,
): HouseMoveAsk[] {
  const out: HouseMoveAsk[] = [];
  for (const move of moves) {
    if (!houseMoveActive(move) && move.state !== 'confirmed') continue;
    const name = houseMoveNames(move, locale) || houseMoveTitle(move, locale);
    if (move.state === 'switched') out.push({ kind: 'check', moveId: move.id, name });
    if (move.state === 'checked') out.push({ kind: 'confirm', moveId: move.id, name });
    for (const h of move.haAutomationHandoffs) {
      if (h.status === 'offer_turn_off')
        out.push({ kind: 'switch_off', moveId: move.id, name: h.haAutomationName, handoff: h });
      else if (h.status === 'manual_required')
        out.push({ kind: 'manual', moveId: move.id, name: h.haAutomationName, handoff: h });
      else if (h.status === 'turning_off')
        out.push({ kind: 'turning_off', moveId: move.id, name: h.haAutomationName, handoff: h });
    }
  }
  return out;
}

/** One ask in words. */
export function houseMoveAskText(ask: HouseMoveAsk, locale?: string | null): string {
  const w = movingWords(locale).needsWord;
  const template =
    ask.kind === 'check'
      ? w.check
      : ask.kind === 'confirm'
        ? w.confirm
        : ask.kind === 'switch_off'
          ? w.switchOff
          : ask.kind === 'turning_off'
            ? w.turningOff
            : w.manual;
  return interpolate(template, { name: ask.name });
}

/**
 * A checked device's line: whether it answers, and when only some of what it does works, how much (`Partly answers · 1
 * of 2 controls`). A device that answers with nothing working doesn't answer.
 */
export function houseMoveAnswersLine(
  device: {
    available: boolean;
    liveCapabilities: number;
    totalCapabilities: number;
    liveReadings?: number;
    totalReadings?: number;
    liveSettings?: number;
    totalSettings?: number;
  },
  locale?: string | null,
): { text: string; answers: boolean } {
  const w = houseMovingWords(locale).move;
  const { liveCapabilities: live, totalCapabilities: total } = device;
  if (!device.available || (live === 0 && total > 0)) return { text: w.silent, answers: false };
  if (live >= total) {
    if (
      device.totalReadings !== undefined &&
      device.totalSettings !== undefined &&
      device.totalReadings > 0 &&
      device.totalSettings > 0
    ) {
      return {
        text: interpolate(w.answersSplit, {
          readings: device.liveReadings ?? device.totalReadings,
          totalReadings: device.totalReadings,
          settings: device.liveSettings ?? device.totalSettings,
          totalSettings: device.totalSettings,
        }),
        answers: true,
      };
    }
    return { text: w.answers, answers: true };
  }
  return { text: interpolate(w.answersPartly, { live, total }), answers: true };
}

/** The moving screens' words in a locale, with the counts and names filled in by the screens. */
export function houseMovingWords(locale?: string | null) {
  return movingWords(locale);
}

export * from './takeover';
