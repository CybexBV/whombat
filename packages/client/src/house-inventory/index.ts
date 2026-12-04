/**
 * Whombat House inventory in the apps (shared by web and phone, DOM-free):
 * protocol availability check, typed refusal extraction, takeover grouping for House settings,
 * and TanStack Query cache invalidation.
 *
 * React hooks live in `@whombat/client/house-inventory/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import { type BrandMarkName, isBrandMark } from '@whombat/brand';
import {
  HOUSE_ERROR_CODES,
  type HouseErrorCode,
  type HouseInventoryDecision,
  type HouseInventoryIntegrationView,
  type HouseInventoryMissingPart,
  type HouseInventoryStatus,
  type HouseInventoryStatusCounts,
  type HouseInventoryStatusFilter,
  type HouseInventorySummary,
  type HouseInventoryTakeover,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { HOUSE_INVENTORY_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { ApiError, BlockedError, InvalidRequestError, NetworkError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { HOUSE_INVENTORY_WORDS } from '../i18n/messages/houseInventory';
import { integrationMark } from '../houseNative/index';
import { queryKeys } from '../query/keys';
import { OutcomeRedactedError } from '../session/types';

/** The inventory's words in `locale` (English when none is given). */
export function houseInventoryWords(locale?: string | null) {
  return clientTree(locale, HOUSE_INVENTORY_WORDS);
}

/** The status filters in the order the inventory offers them. */
export const HOUSE_INVENTORY_FILTER_ORDER: readonly HouseInventoryStatusFilter[] = [
  'all',
  'blocking',
  'decided',
  'moved',
] as const;

/** The Home Assistant source's inventory row: “34 integrations · 236 devices”, or that it hasn't been read yet. */
export function formatInventoryRowLine(
  summary: HouseInventorySummary | null | undefined,
  locale?: string | null,
): string {
  const w = houseInventoryWords(locale);
  if (!summary) return w.notRead;
  return interpolate(w.rowLine, {
    integrations: w.integrations(summary.integrations.total),
    devices: w.devices(summary.devices.total),
  });
}

/** Counts in one line, leaving out what is zero: “3 run by Whombat · 5 decided · 26 still to decide”. */
export function formatInventoryCounts(counts: HouseInventoryStatusCounts, locale?: string | null): string {
  const w = houseInventoryWords(locale).summary;
  const parts: string[] = [];
  if (counts.moved > 0) parts.push(w.moved(counts.moved));
  if (counts.decided > 0) parts.push(w.decided(counts.decided));
  if (counts.blocking > 0) parts.push(w.blocking(counts.blocking));
  return parts.join(' · ');
}

/** What the parts an admin token would add are, in one phrase: “what automations do and what Apple Home sees”. */
export function formatInventoryMissing(
  parts: readonly HouseInventoryMissingPart[],
  locale?: string | null,
): string {
  const w = houseInventoryWords(locale).parts;
  const names = [...new Set(parts)].map((p) => w[p]);
  if (names.length <= 1) return names[0] ?? '';
  const and = locale?.toLowerCase().startsWith('nl') ? 'en' : 'and';
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;
}

/** Where a part stands, in the owner's words; a device that follows its integration's decision says so. */
export function formatInventoryStatus(
  item: {
    status: HouseInventoryStatus;
    decision: HouseInventoryDecision | null;
    decisionInherited?: boolean;
  },
  locale?: string | null,
): string {
  const w = houseInventoryWords(locale).status;
  const word =
    item.status === 'moved'
      ? w.moved
      : item.status === 'decided' && item.decision
        ? w[item.decision]
        : w.blocking;
  return item.status === 'decided' && item.decisionInherited
    ? interpolate(w.fromIntegration, { status: word })
    : word;
}

/** An integration's line: its devices, and whether it was added by hand or doesn't work in Home Assistant. */
export function formatInventoryIntegrationLine(
  integ: Pick<HouseInventoryIntegrationView, 'deviceCount' | 'entityCount' | 'custom' | 'disabled' | 'state'>,
  locale?: string | null,
): string {
  const w = houseInventoryWords(locale);
  const parts = [integ.deviceCount > 0 ? w.devices(integ.deviceCount) : w.entities(integ.entityCount)];
  if (integ.custom) parts.push(w.integration.custom);
  if (integ.disabled) parts.push(w.integration.off);
  else if (integ.state && integ.state !== 'loaded') parts.push(w.integration.notWorking);
  return parts.join(' · ');
}

/** Home Assistant's name for an integration where the maker's mark goes by another one. */
const MARK_OF_HA_DOMAIN: Readonly<Record<string, BrandMarkName>> = {
  unifiprotect: 'unifi_protect',
  unifi: 'unifi_network',
  zwave_js: 'zwave',
  zha: 'zigbee',
  nibe_heatpump: 'nibe',
  motion_blinds: 'motionblinds',
  pi_hole: 'pihole',
  proxmoxve: 'proxmox',
  synology_dsm: 'synology',
  victron_remote_monitoring: 'victron',
  victron_ble: 'victron',
};

/**
 * The maker's mark for an integration's row, when the brand set has it: what Whombat moves it to, the connection that
 * covers it, or Home Assistant's own name for it. None for one whose maker has no mark there (Zigbee2MQTT among them:
 * the Zigbee mark is another maker's).
 */
export function inventoryIntegrationMark(
  integ: Pick<HouseInventoryIntegrationView, 'domain' | 'nativeIntegration' | 'serverKind' | 'zigbee2mqtt'>,
): BrandMarkName | null {
  if (integ.zigbee2mqtt) return null;
  if (integ.serverKind === 'victron') return 'victron';
  if (integ.serverKind === 'unifi_protect') return 'unifi_protect';
  const named = MARK_OF_HA_DOMAIN[integ.domain];
  if (named) return named;
  if (isBrandMark(integ.domain)) return integ.domain;
  return integ.nativeIntegration ? integrationMark(integ.nativeIntegration) : null;
}

/** The choices the decide dialog offers: both when undecided, else the other one and deciding later. */
export function inventoryDecisionChoices(
  decision: HouseInventoryDecision | null,
): readonly (HouseInventoryDecision | null)[] {
  if (decision === 'keep_in_ha') return ['drop', null];
  if (decision === 'drop') return ['keep_in_ha', null];
  return ['keep_in_ha', 'drop'];
}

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

/** The inventory's own refusals, worded for the owner. */
export const HOUSE_INVENTORY_ERROR_CODES = [
  'admin_token_rejected',
  'admin_token_not_admin',
  'source_unavailable',
  'no_ha_source',
  'invalid_target',
] as const satisfies readonly HouseErrorCode[];

/**
 * A refusal of an inventory op in the owner's words, or null when it isn't one of the inventory's own (the caller
 * then uses House's general words).
 */
export function formatInventoryError(code: string | null | undefined, locale?: string | null): string | null {
  const words = houseInventoryWords(locale).error;
  return (HOUSE_INVENTORY_ERROR_CODES as readonly string[]).includes(code ?? '')
    ? words[code as (typeof HOUSE_INVENTORY_ERROR_CODES)[number]]
    : null;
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
