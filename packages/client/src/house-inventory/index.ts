/**
 * Whombat House inventory in the apps (shared by web and phone, DOM-free):
 * protocol availability check, typed refusal extraction, takeover grouping for House settings,
 * and TanStack Query cache invalidation.
 *
 * React hooks live in `@whombat/client/house-inventory/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import {
  HOUSE_ERROR_CODES,
  type HouseErrorCode,
  type HouseInventoryIntegrationView,
  type HouseInventoryTakeover,
} from '@whombat/core';
import { HOUSE_INVENTORY_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { ApiError, BlockedError, InvalidRequestError, NetworkError } from '../http/errors';
import { queryKeys } from '../query/keys';
import { OutcomeRedactedError } from '../session/types';

export const HOUSE_INVENTORY_TAKEOVER_GROUPS: readonly HouseInventoryTakeover[] = [
  'native',
  'server',
  'cloud',
  'none',
] as const;

export interface HouseInventoryAvailableInput {
  /** Negotiated session protocol version. */
  protocol: ProtocolVersion | null | undefined;
  /** True only for the box owner (members never see the Home Assistant inventory). */
  owner: boolean;
}

/** Whether the Home Assistant inventory section is available for this viewer on this box. */
export function houseInventoryAvailable(input: HouseInventoryAvailableInput): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_INVENTORY_MINOR);
}

/** Extracts the declared `HouseErrorCode` from an `ApiError` thrown by a House inventory op, or null. */
export function houseInventoryRefusal(err: unknown): HouseErrorCode | null {
  if (!(err instanceof ApiError)) return null;
  const directDetails = err.details as Record<string, unknown> | undefined;
  const bodyDetails = (err.body as { error?: { details?: Record<string, unknown> } } | undefined)?.error
    ?.details;
  const code = directDetails?.code ?? bodyDetails?.code;
  if (typeof code !== 'string') return null;
  return (HOUSE_ERROR_CODES as readonly string[]).includes(code) ? (code as HouseErrorCode) : null;
}

/**
 * A House write whose answer was lost (the session's `OutcomeUnknownError`, a closed session, an answer that couldn't
 * be read): it may have happened, so the screen says so and reads the state again instead of sending it again. A
 * refusal, or a request that never reached the Whombat, did not happen.
 */
export function houseOutcomeUnknown(err: unknown): boolean {
  if (
    err instanceof ApiError ||
    err instanceof NetworkError ||
    err instanceof InvalidRequestError ||
    err instanceof BlockedError
  )
    return false;
  if (err instanceof OutcomeRedactedError) return err.state !== 'rejected';
  return true;
}

export interface HouseInventoryTakeoverGroup {
  takeover: HouseInventoryTakeover;
  integrations: HouseInventoryIntegrationView[];
}

/**
 * Groups integrations in House settings display order (`native`, `server`, `cloud`, `none`),
 * omitting empty buckets while keeping each bucket's server sort order.
 */
export function groupInventoryIntegrations(
  integrations: readonly HouseInventoryIntegrationView[],
): HouseInventoryTakeoverGroup[] {
  const byTakeover = new Map<HouseInventoryTakeover, HouseInventoryIntegrationView[]>();
  for (const t of HOUSE_INVENTORY_TAKEOVER_GROUPS) byTakeover.set(t, []);
  for (const integ of integrations) {
    byTakeover.get(integ.takeover)?.push(integ);
  }
  const out: HouseInventoryTakeoverGroup[] = [];
  for (const takeover of HOUSE_INVENTORY_TAKEOVER_GROUPS) {
    const list = byTakeover.get(takeover) ?? [];
    if (list.length > 0) out.push({ takeover, integrations: list });
  }
  return out;
}

/** Invalidates cached Home Assistant inventory reads and on-demand related lookups. */
export function invalidateHouseInventory(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.inventory.read') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.inventory.related') });
}
