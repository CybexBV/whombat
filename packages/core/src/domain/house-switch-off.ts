/**
 * Whombat House without Home Assistant: what still needs the house's Home Assistant, pausing it, and removing it.
 *
 * Pure Zod shapes shared by the server, web app, and phone app. Nothing here is prose: the apps phrase every kind,
 * reason and thing to do from their EN and NL catalogs.
 */
import { z } from 'zod';
import { ConnectionId, HouseDeviceId, HouseId, HouseSourceId } from '../ids.js';
import { Count, Cursor, Timestamp } from './common.js';
import { HouseInventoryItemKey, HouseInventoryItemKind } from './house-inventory.js';

/** What one item on the list is. */
export const HOUSE_HA_NEED_KINDS = [
  'device',
  'automation',
  'script',
  'scene',
  'helper',
  'apple_home',
  'reference',
  'move',
  'history_import',
] as const;
export const HouseHaNeedKind = z.enum(HOUSE_HA_NEED_KINDS);
export type HouseHaNeedKind = z.infer<typeof HouseHaNeedKind>;

/**
 * Why it still needs Home Assistant:
 * - `on_ha`: Home Assistant still runs it (a device not moved, an automation not brought over);
 * - `kept_in_ha`: the owner chose to keep it in Home Assistant;
 * - `dropped_in_move`: readings a move left behind in Home Assistant;
 * - `not_adopted`: brought over but not turned on in Whombat;
 * - `both_on`: on in Whombat while Home Assistant's original is on too;
 * - `off_in_ha`: switched off in Home Assistant, still there;
 * - `uses_ha`: a Whombat thing that uses a Home Assistant device or the connection;
 * - `open`: a move not finished;
 * - `copying`: history still being copied over.
 */
export const HOUSE_HA_NEED_REASONS = [
  'on_ha',
  'kept_in_ha',
  'dropped_in_move',
  'not_adopted',
  'both_on',
  'off_in_ha',
  'uses_ha',
  'open',
  'copying',
] as const;
export const HouseHaNeedReason = z.enum(HOUSE_HA_NEED_REASONS);
export type HouseHaNeedReason = z.infer<typeof HouseHaNeedReason>;

/** What the owner does about it: move it, bring it over and turn it on, drop it, switch Home Assistant's off, … */
export const HOUSE_HA_NEED_TODOS = [
  'move',
  'adopt',
  'drop',
  'switch_off_in_ha',
  'decide',
  'change',
  'finish_move',
  'wait',
] as const;
export const HouseHaNeedTodo = z.enum(HOUSE_HA_NEED_TODOS);
export type HouseHaNeedTodo = z.infer<typeof HouseHaNeedTodo>;

/**
 * The Whombat things a reference can be. The set is open: a newer box may name another kind, and an app says a general
 * line for one it doesn't know.
 */
export const HOUSE_HA_REFERENCE_KINDS = [
  'house_automation',
  'house_sequence',
  'connection_automation',
  'scene',
  'for_you',
  'alarm_sensor',
  'alarm_siren',
  'apple_home_pick',
  'room_screen_camera',
  'room_screen_door',
  'desk_widget',
  'home_widget',
  'energy_prefs',
] as const;
export const HouseHaReferenceKind = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export type HouseHaReferenceKind = z.infer<typeof HouseHaReferenceKind>;

/** At most this many Home Assistant entity ids are named on one item (its `entityCount` has them all). */
export const HOUSE_HA_NEED_ENTITY_IDS_MAX = 20;

export const HouseHaNeedItem = z.object({
  kind: HouseHaNeedKind,
  /** Stable within its kind: the inventory key (`dev:<id>`, `ent:<id>`, an automation's), `<refKind>:<id>`, a move's id. */
  key: z.string().min(1).max(320),
  name: z.string().min(1).max(160),
  reason: HouseHaNeedReason,
  todo: HouseHaNeedTodo,
  /** For a reference: which Whombat thing it is. */
  refKind: HouseHaReferenceKind.optional(),
  /** For a reference: the Home Assistant device it uses (the first one), when it names one. */
  usesName: z.string().min(1).max(160).optional(),
  /** The Whombat thing behind it: an automation, scene, screen, move or person id. */
  refId: z.string().min(1).max(120).optional(),
  /** The House device behind it, when there is one. */
  deviceId: HouseDeviceId.nullable().optional(),
  roomName: z.string().min(1).max(120).nullable().optional(),
  /** Its Home Assistant entities that still need Home Assistant (at most 20); `entityCount` counts them all. */
  entityIds: z.array(z.string().min(1).max(256)).max(HOUSE_HA_NEED_ENTITY_IDS_MAX).optional(),
  entityCount: Count.optional(),
  /** Where the owner's “drop” or “keep” for it is recorded (`house.inventory.decide`); absent: it can't be dropped. */
  decide: z.object({ itemKind: HouseInventoryItemKind, itemKey: HouseInventoryItemKey }).optional(),
});
export type HouseHaNeedItem = z.infer<typeof HouseHaNeedItem>;

/** How many of one kind Home Assistant has, how many are done (moved or dropped), how many still need it. */
export const HouseHaNeedTally = z.object({
  total: Count,
  moved: Count,
  dropped: Count,
  needed: Count,
});
export type HouseHaNeedTally = z.infer<typeof HouseHaNeedTally>;

export const HouseHaNeedsTotals = z.object({
  /** Every Home Assistant entity the household uses through House, counted one by one. */
  entities: HouseHaNeedTally,
  /** The devices (or standalone entities) those still needing Home Assistant belong to. */
  devices: Count,
  automations: HouseHaNeedTally,
  scripts: HouseHaNeedTally,
  scenes: HouseHaNeedTally,
  helpers: HouseHaNeedTally,
  appleHome: HouseHaNeedTally,
  references: Count,
  moves: Count,
  historyImports: Count,
  /** Items still needing Home Assistant, all kinds together. */
  needed: Count,
});
export type HouseHaNeedsTotals = z.infer<typeof HouseHaNeedsTotals>;

export const HOUSE_HA_NEEDS_DEFAULT_LIMIT = 40;
export const HOUSE_HA_NEEDS_MAX_LIMIT = 100;
/** Byte budget of one `house.ha.needs` reply, well below the session's 64 KiB result limit. */
export const HOUSE_HA_NEEDS_MAX_BYTES = 48 * 1024;

export const HouseHaNeedsResponse = z.object({
  houseId: HouseId,
  sourceId: HouseSourceId,
  name: z.string().min(1).max(120),
  connectionId: ConnectionId.nullable(),
  /** The owner paused Home Assistant: House, older automations and screens don't use it. */
  paused: z.boolean(),
  pausedAt: Timestamp.nullable(),
  /** When the saved Home Assistant read this list counts from was taken; null: none yet. */
  readAt: Timestamp.nullable(),
  /** Nothing needs Home Assistant any more (and a read is saved): removing it is safe. */
  ready: z.boolean(),
  totals: HouseHaNeedsTotals,
  items: z.array(HouseHaNeedItem),
  nextCursor: Cursor.nullable(),
  /** Items matching the asked kind, every page together. */
  total: Count,
});
export type HouseHaNeedsResponse = z.infer<typeof HouseHaNeedsResponse>;

export const HouseHaPauseBody = z.object({
  sourceId: HouseSourceId,
  paused: z.boolean(),
});
export type HouseHaPauseBody = z.infer<typeof HouseHaPauseBody>;

export const HouseHaPauseResponse = z.object({
  sourceId: HouseSourceId,
  paused: z.boolean(),
  pausedAt: Timestamp.nullable(),
  /** The saved Home Assistant read the removal check will use (taken just before pausing when Home Assistant answered). */
  readAt: Timestamp.nullable(),
});
export type HouseHaPauseResponse = z.infer<typeof HouseHaPauseResponse>;

export const HouseHaRemoveBody = z.object({ sourceId: HouseSourceId });
export type HouseHaRemoveBody = z.infer<typeof HouseHaRemoveBody>;

export const HouseHaRemoveResponse = z.object({
  removedSourceId: HouseSourceId,
  /** Devices that never moved, kept with their history (hidden from rooms) instead of deleted. */
  retiredDevices: Count,
  /** Where they are kept; null when none were. */
  keptSourceId: HouseSourceId.nullable(),
});
export type HouseHaRemoveResponse = z.infer<typeof HouseHaRemoveResponse>;

/** One thing a refused removal names (the first few; the count says how many there are). */
export const HouseHaBlocker = z.object({
  kind: HouseHaNeedKind,
  name: z.string().min(1).max(160),
  refKind: HouseHaReferenceKind.optional(),
});
export type HouseHaBlocker = z.infer<typeof HouseHaBlocker>;

export const HOUSE_HA_BLOCKERS_NAMED = 10;
