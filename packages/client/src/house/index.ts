/**
 * Whombat House in the apps: paths, protocol gating, refusal parsing, and EN/NL formatting.
 * Pure, so web and mobile use the exact same rules. The hooks are in `@whombat/client/house/react`;
 * the sidebar/tab read is `@whombat/client/house/status` so the first shell download stays light.
 */
import type { HouseClimateRangeReason, HouseErrorCode } from '@whombat/core/contracts';
import {
  HOUSE_MEMBERS_MINOR,
  HOUSE_MINOR,
  HOUSE_SETUP_FIRST_MINOR,
  HOUSE_SETUP_PREVIEW_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { ApiError } from '../http/errors';

export * from './alarm';
export * from './appleHome';
export * from './automations';
export * from './format';
export * from './members';
export * from './page';
export * from './people';
export * from './scenes';
export * from './setting';
export * from './sheet';

/** House's main page address on the web. */
export const HOUSE_PATH = '/house';
/** Setting up House before one exists. */
export const HOUSE_SETUP_PATH = '/house/setup';
/** Delay before an unanswered tap shows as pending (ms). */
export const HOUSE_PENDING_DELAY_MS = 300;

/** What decides whether House can show for this viewer. */
export interface HouseShownInput {
  /** The negotiated session protocol: House needs `HOUSE_MINOR` for the owner, `HOUSE_MEMBERS_MINOR` for a member. */
  protocol: ProtocolVersion | null | undefined;
  /** The viewer is the box's owner; anyone else is a member, who sees House once the owner shares it. */
  owner: boolean;
  /** `house.status`'s `exists`; undefined or null while unknown. */
  exists?: boolean | null | undefined;
}

/** Whether the box can have House at all for this viewer: owner on a box that speaks House (setting it up). */
export function houseAvailable(input: Pick<HouseShownInput, 'protocol' | 'owner'>): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_MINOR);
}

/**
 * Whether this viewer may ask the box about House: the owner on a box that speaks House, a member on one that shares
 * House with members. A member sees it only once the owner gives them See (`house.status` says so).
 */
export function houseReadable(input: Pick<HouseShownInput, 'protocol' | 'owner'>): boolean {
  return protocolAtLeast(input.protocol, input.owner ? HOUSE_MINOR : HOUSE_MEMBERS_MINOR);
}

/** Whether the box supports read-only setup preview (`house.preview`). */
export function houseSetupPreviewAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_SETUP_PREVIEW_MINOR);
}

/** Whether the box supports native-first House setup (`house.preview` native sources and optional catalog imports). */
export function houseSetupFirstAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_SETUP_FIRST_MINOR);
}

/** Whether the House place shows in navigation: the box speaks House to this viewer and a house exists for them. */
export function houseShown(input: HouseShownInput): boolean {
  return houseReadable(input) && input.exists === true;
}

/** Structured refusal extracted from a failed House API call (`error.details`). */
export interface HouseRefusal {
  code: HouseErrorCode | (string & {});
  reason?: HouseClimateRangeReason | undefined;
  revision?: number | undefined;
  /** The automation a refusal is about, when it names one. */
  automationName?: string | undefined;
  /** The device a refusal points to, when it names one (the device a part belongs to). */
  deviceName?: string | undefined;
  status: number;
}

/** Extracts a structured House refusal from an `ApiError`; returns null for network or unexpected errors. */
export function houseRefusal(error: unknown): HouseRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const details = (error.details ?? null) as Record<string, unknown> | null;
  const code =
    details && typeof details.code === 'string'
      ? details.code
      : error.code === 'unknown'
        ? null
        : String(error.code);
  if (!code) return null;
  const out: HouseRefusal = { code, status: error.status };
  if (details && (details.reason === 'device_range' || details.reason === 'member_limits')) {
    out.reason = details.reason;
  }
  if (details && typeof details.revision === 'number' && Number.isInteger(details.revision)) {
    out.revision = details.revision;
  }
  if (details && typeof details.name === 'string' && details.name) out.automationName = details.name;
  if (details && typeof details.deviceName === 'string' && details.deviceName)
    out.deviceName = details.deviceName;
  return out;
}

/**
 * Whether a House call's answer was lost rather than refused: the connection dropped, or the box failed or timed out
 * without saying why. The change may have happened all the same, so the apps say to check the device instead of
 * giving a reason the box never gave.
 */
export function houseAnswerLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.status === 408 || error.status === 0) return true;
  if (error.status < 500) return false;
  // A failed or timed-out call carries the transport's own code (also copied into `details`); House's reasons differ.
  const details = (error.details ?? null) as Record<string, unknown> | null;
  const code = details && typeof details.code === 'string' ? details.code : null;
  return code === null || TRANSPORT_CODES.has(code);
}

const TRANSPORT_CODES: ReadonlySet<string> = new Set(['unavailable', 'timeout', 'internal', 'unknown']);

/** True when a `house.rooms.set` call was refused because settings changed elsewhere first. */
export function isHouseStaleRefusal(error: unknown): boolean {
  return houseRefusal(error)?.code === 'stale';
}

const HOUSE_SOURCE_CATALOG_IDS: ReadonlySet<string> = new Set(['homeassistant', 'victron', 'unifi_protect']);

/** True when a connection's catalog kind can feed House (Home Assistant, Victron or Protect). */
export function isHouseSourceCatalogId(catalogId: string | null | undefined): boolean {
  return typeof catalogId === 'string' && HOUSE_SOURCE_CATALOG_IDS.has(catalogId);
}

const HA_CONTROLS_KEPT_DOMAINS: ReadonlySet<string> = new Set([
  'scene',
  'script',
  'button',
  'input_button',
  'media_player',
  'camera',
  'alarm_control_panel',
]);

const HA_CONTROLS_KEPT_ICONS: ReadonlySet<string> = new Set([
  'scene',
  'script',
  'button',
  'media',
  'camera',
  'alarm',
]);

function haControlKeptOutsideHouse(item: { id: string; icon?: string }): boolean {
  const dot = item.id.indexOf('.');
  if (dot > 0) {
    return HA_CONTROLS_KEPT_DOMAINS.has(item.id.slice(0, dot));
  }
  return typeof item.icon === 'string' && HA_CONTROLS_KEPT_ICONS.has(item.icon);
}

function haHomeNowItemKeptOutsideHouse(item: { id: string }): boolean {
  return item.id.startsWith('person.') || item.id.startsWith('alarm_control_panel.');
}

interface FilterableHaPanel {
  kind: string;
  id: string;
  pinned?: boolean;
  hint?: string;
  meta?: string;
  groups?: readonly { id: string; title: string; items: readonly { id: string; icon?: string }[] }[];
  items?: readonly { id: string }[];
}

/**
 * True for Home Assistant connection page panels (Controls, Home now, Rooms) that House partially or
 * fully covers once a house exists (identified structurally by kind/id, never by translated titles).
 */
export function isHaHouseReplacedPanel(panel: { kind: string; id: string }): boolean {
  return panel.kind === 'controls' || panel.id === 'home-now' || panel.id === 'rooms';
}

/**
 * Filters only the parts of Home Assistant's panels that House already covers once a house exists:
 * - Drops `rooms` completely.
 * - On `home-now`, keeps `person.*` (people lines) and `alarm_control_panel.*` rows, dropping lights/doors/locks.
 * - On `controls`, keeps pinned HA favourites (`pinned: true`, or unhinted groups from older boxes) and any
 *   scenes, scripts, buttons, media players, cameras, or alarms, dropping lights/switches/covers/climate/locks.
 */
export function filterHaHousePanels<T extends { kind: string; id: string }>(
  panels: readonly T[],
): { panels: T[]; replaced: boolean } {
  const kept: T[] = [];
  let replaced = false;
  for (const panel of panels) {
    // Only Home now's list and the Controls panel are trimmed; read their rows through the shape they share.
    const p = panel as T & FilterableHaPanel;
    if (p.id === 'rooms') {
      replaced = true;
      continue;
    }
    if (p.id === 'home-now') {
      const items = p.items;
      if (!items) {
        replaced = true;
        continue;
      }
      const nextItems = items.filter(haHomeNowItemKeptOutsideHouse);
      if (nextItems.length < items.length || items.length === 0) replaced = true;
      if (nextItems.length > 0) {
        const next = { ...p, items: nextItems };
        if (nextItems.length < items.length && 'meta' in next) {
          delete next.meta;
        }
        kept.push(next);
      }
      continue;
    }
    if (p.kind === 'controls') {
      const groups = p.groups;
      if (!groups || groups.length === 0) {
        replaced = true;
        continue;
      }
      const isFavourites = p.pinned === true || (p.pinned === undefined && p.hint === undefined);
      if (isFavourites) {
        kept.push(p);
        continue;
      }
      let droppedAny = false;
      const nextGroups: (typeof groups)[number][] = [];
      for (const g of groups) {
        const nextItems = g.items.filter(haControlKeptOutsideHouse);
        if (nextItems.length < g.items.length) droppedAny = true;
        if (nextItems.length > 0) nextGroups.push({ ...g, items: nextItems });
      }
      if (droppedAny || nextGroups.length === 0) replaced = true;
      if (nextGroups.length > 0) {
        kept.push({ ...p, groups: nextGroups });
      }
      continue;
    }
    kept.push(p);
  }
  return { panels: kept, replaced };
}
