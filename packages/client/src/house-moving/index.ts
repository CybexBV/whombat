/**
 * Moving a device off Home Assistant in the apps (`house.move.*`, minor 57; shared by web and phone,
 * DOM-free): whether the owner's app offers it, the typed refusal a move op answered with, the steps of a move with
 * their state for the move sheet, and cache invalidation.
 *
 * React hooks live in `@whombat/client/house-moving/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import {
  HOUSE_ERROR_CODES,
  HOUSE_MOVE_STAYING_REASONS,
  type HouseErrorCode,
  type HouseMoveEntities,
  type HouseMoveRecord,
  type HouseMoveState,
  type HouseMoveStayingEntity,
  type HouseMoveStayingReason,
} from '@whombat/core';
import { HOUSE_MOVING_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { ApiError } from '../http/errors';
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
 * The parts that stay with Home Assistant when an integration's parts move one by one (KNX), grouped by why, in a fixed
 * order, each group by name: the sheet says each reason once (`houseMoving.entities.why.<reason>`) and lists its parts.
 */
export function houseMoveStayingGroups(
  entities: Pick<HouseMoveEntities, 'staying'>,
): { reason: HouseMoveStayingReason; entities: HouseMoveStayingEntity[] }[] {
  return HOUSE_MOVE_STAYING_REASONS.map((reason) => ({
    reason,
    entities: entities.staying
      .filter((e) => e.reason === reason)
      .sort((a, b) => a.name.localeCompare(b.name) || a.capabilityId.localeCompare(b.capabilityId)),
  })).filter((g) => g.entities.length > 0);
}

/** A step of a move on the sheet: prepare, switch, check, confirm. */
export type HouseMoveStepKey = 'prepare' | 'switch' | 'check' | 'confirm';
export type HouseMoveStepState = 'done' | 'current' | 'waiting' | 'undone';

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
 * that was moved back shows its steps undone.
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
  return ORDER.map((key, i) => ({
    key,
    at: at[key],
    state:
      move.state === 'rolled_back'
        ? 'undone'
        : i <= through
          ? 'done'
          : i === through + 1
            ? 'current'
            : 'waiting',
  }));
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
