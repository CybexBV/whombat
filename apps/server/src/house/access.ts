/**
 * Access and protocol checks for Whombat House.
 *
 * Owners see House from `HOUSE_MINOR` (42); members see House from `HOUSE_MEMBERS_MINOR` (46) when the
 * owner granted them `see` in `house_permissions`. Management ops stay strictly owner-only (never admins). Apps below
 * `HOUSE_SCENES_MINOR` (48) receive no Whombat scenes, and apps below `HOUSE_PRESENCE_ALERTS_MINOR` (49) omit presence,
 * alerts, and camera stills; apps below `HOUSE_SETUP_PREVIEW_MINOR` (51) get no setup preview or Beaufort wind.
 * `houseViewerForPrincipal` resolves the same viewer outside a session, so Dusty's house tools and committed taps
 * follow each person's exact House permissions.
 */
import {
  EMPTY_HOUSE_PERMISSIONS,
  type HouseMemberPermissions,
  type HouseSnapshot,
  type HouseViewer,
  normalizeHousePermissions,
} from '@whombat/core';
import {
  HOUSE_ALARM_MINOR,
  HOUSE_ALARM_MOVE_MINOR,
  HOUSE_APPLE_HOME_MINOR,
  HOUSE_AUTOMATIONS_MINOR,
  HOUSE_ENERGY_PICKS_MINOR,
  HOUSE_HA_AUTOMATIONS_MINOR,
  HOUSE_HEATING_MOVES_MINOR,
  HOUSE_HISTORY_MINOR,
  HOUSE_INVENTORY_MINOR,
  HOUSE_MEMBER_SCENES_MINOR,
  HOUSE_MEMBERS_MINOR,
  HOUSE_MINOR,
  HOUSE_MOVING_MINOR,
  HOUSE_NATIVE_MINOR,
  HOUSE_PRESENCE_ALERTS_MINOR,
  HOUSE_PROTECT_MINOR,
  HOUSE_SCENES_MINOR,
  HOUSE_SETUP_FIRST_MINOR,
  HOUSE_SETUP_PREVIEW_MINOR,
  HOUSE_SWITCH_OFF_MINOR,
  HOUSE_WALL_SCREENS_MINOR,
} from '@whombat/protocol/session';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import type { Db, Tx } from '../db/client';
import { housePermissions, houses, principals } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { loadPrincipalRow, type PrincipalRow } from '../read/principals';

const OWNER_ONLY_MESSAGE = 'House is for the owner of this Whombat only.';

export type HouseAccessSubject =
  | BurrowAccess
  | {
      burrow: { id: string };
      principal: Pick<PrincipalRow, 'id' | 'kind' | 'memberAccess' | 'system'> & {
        memberRemovedAt?: Date | null;
      };
    };

/** True when the asking app knows House for the owner (or when called outside a versioned session). */
export function protocolKnowsHouse(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_MINOR;
}

/** True when the asking app knows House for members and the `house` backup category. */
export function protocolKnowsHouseMembers(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_MEMBERS_MINOR;
}

/** True when the asking app knows House for this principal (owner >= 42, member >= 44). */
export function protocolKnowsHouseFor(
  principal: Pick<PrincipalRow, 'memberAccess'>,
  protocolMinor?: number,
): boolean {
  return principal.memberAccess !== null
    ? protocolKnowsHouseMembers(protocolMinor)
    : protocolKnowsHouse(protocolMinor);
}

/** True when the asking app knows the House inventory (minor 47, owner only). */
export function protocolKnowsHouseInventory(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_INVENTORY_MINOR;
}

/** True when the asking app knows House without Home Assistant: its `house.ha.*` ops, a source's `paused` and `retired`. */
export function protocolKnowsHouseSwitchOff(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_SWITCH_OFF_MINOR;
}

/** True when the asking app knows Whombat scenes (or when called outside a versioned session). */
export function protocolKnowsHouseScenes(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_SCENES_MINOR;
}

/** True when the asking app knows scenes for this principal: an owner's from minor 48, a member's from minor 63. */
export function protocolKnowsHouseScenesFor(
  principal: Pick<PrincipalRow, 'memberAccess'>,
  protocolMinor?: number,
): boolean {
  if (principal.memberAccess === null) return protocolKnowsHouseScenes(protocolMinor);
  return protocolMinor === undefined || protocolMinor >= HOUSE_MEMBER_SCENES_MINOR;
}

/** True when the asking app knows House presence, alerts and camera stills (minor 49). */
export function protocolKnowsHousePresenceAlerts(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_PRESENCE_ALERTS_MINOR;
}

/** Reads a member's normalized House permissions in `burrowId`, or `EMPTY_HOUSE_PERMISSIONS` if none/revoked. */
export async function memberHousePermissions(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<HouseMemberPermissions> {
  const [row] = await db
    .select({ permissions: housePermissions.permissions })
    .from(housePermissions)
    .innerJoin(houses, eq(houses.id, housePermissions.houseId))
    .innerJoin(principals, eq(principals.id, housePermissions.principalId))
    .where(
      and(
        eq(houses.burrowId, burrowId),
        eq(housePermissions.principalId, principalId),
        eq(principals.burrowId, burrowId),
        eq(principals.kind, 'person'),
        isNull(principals.system),
        isNotNull(principals.memberAccess),
        isNull(principals.memberRemovedAt),
      ),
    );
  if (!row) return { ...EMPTY_HOUSE_PERMISSIONS };
  return normalizeHousePermissions(row.permissions);
}

/** True when the asking app knows House setup preview and Beaufort wind fields (minor 51). */
export function protocolKnowsHousePreview(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_SETUP_PREVIEW_MINOR;
}

/** True when the asking app knows native-first House setup preview (`HOUSE_SETUP_FIRST_MINOR`). */
export function protocolKnowsHouseSetupFirst(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_SETUP_FIRST_MINOR;
}

/** True when the asking app knows native House integrations (`HOUSE_NATIVE_MINOR`). */
export function protocolKnowsHouseNative(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_NATIVE_MINOR;
}

/** True when the asking app knows House alarm settings ops (`HOUSE_ALARM_MINOR`). */
export function protocolKnowsHouseAlarm(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_ALARM_MINOR;
}

/**
 * True when the asking app knows the alarm's trial run and the Home Assistant panels it stands in for
 * (`HOUSE_ALARM_MOVE_MINOR`).
 */
export function protocolKnowsHouseAlarmMove(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_ALARM_MOVE_MINOR;
}

/** True when the asking app knows Home Assistant automation migration (`HOUSE_HA_AUTOMATIONS_MINOR`). */
export function protocolKnowsHouseHaAutomations(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_HA_AUTOMATIONS_MINOR;
}

/** True when the asking app knows moving devices off Home Assistant (`HOUSE_MOVING_MINOR`). */
export function protocolKnowsHouseMoving(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_MOVING_MINOR;
}

/** True when the asking app knows Move all matched, Nibe handover/relay and native configure (`HOUSE_HEATING_MOVES_MINOR`). */
export function protocolKnowsHouseHeatingMoves(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_HEATING_MOVES_MINOR;
}

/** True when the asking app knows UniFi Protect moving and capabilities (`HOUSE_PROTECT_MINOR`). */
export function protocolKnowsHouseProtect(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_PROTECT_MINOR;
}

/**
 * Strips capability/device `nameKey` values added at `HOUSE_PROTECT_MINOR` (`smart_detection`)
 * when serving an older app session so its Zod schema never fails decoding.
 */
export function snapshotForProtocol(snapshot: HouseSnapshot, protocolMinor?: number): HouseSnapshot {
  if (protocolKnowsHouseProtect(protocolMinor)) return snapshot;
  let changed = false;
  const devices = snapshot.devices.map((dev) => {
    let devChanged = false;
    const capabilities = dev.capabilities.map((cap) => {
      if (cap.meta.nameKey !== 'smart_detection') return cap;
      devChanged = true;
      changed = true;
      const { nameKey: _drop, ...metaRest } = cap.meta;
      return { ...cap, meta: metaRest };
    });
    if (dev.nameKey === 'smart_detection') {
      devChanged = true;
      changed = true;
      const { nameKey: _drop, ...devRest } = dev;
      return { ...devRest, capabilities };
    }
    return devChanged ? { ...dev, capabilities } : dev;
  });
  return changed ? { ...snapshot, devices } : snapshot;
}

/** True when the asking app knows Whombat's Apple Home bridge (`HOUSE_APPLE_HOME_MINOR`). */
export function protocolKnowsAppleHome(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_APPLE_HOME_MINOR;
}

/** True when the asking app knows House history and energy (`HOUSE_HISTORY_MINOR`). */
export function protocolKnowsHouseHistory(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_HISTORY_MINOR;
}

/** True when the asking app knows Whombat House energy meter picks (`HOUSE_ENERGY_PICKS_MINOR`). */
export function protocolKnowsHouseEnergyPicks(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_ENERGY_PICKS_MINOR;
}

/**
 * The viewer of House history and energy reads: House's own (`houseViewerFor`), so history never shows anyone more
 * than House does, and members see it when House's members part lets them see House. Null below `HOUSE_HISTORY_MINOR`.
 */
export async function houseHistoryViewerFor(
  db: Db | Tx,
  access: HouseAccessSubject,
  protocolMinor?: number,
): Promise<HouseViewer | null> {
  if (!protocolKnowsHouseHistory(protocolMinor)) return null;
  return houseViewerFor(db, access);
}

/** True when the asking app knows house automations (`HOUSE_AUTOMATIONS_MINOR`). */
export function protocolKnowsHouseAutomations(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_AUTOMATIONS_MINOR;
}

/** True when the asking app knows what the owner puts on a room screen: doors, whole-house scenes, a calendar. */
export function protocolKnowsWallScreens(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_WALL_SCREENS_MINOR;
}

/** Verifies the caller is the box owner (never a member, admin, older non-member row, or system signer). */
export async function requireHouseOwner(db: Db | Tx, access: HouseAccessSubject): Promise<void> {
  const viewer = await houseViewerFor(db, access);
  if (viewer?.role !== 'owner') throw ownerOnlyError(OWNER_ONLY_MESSAGE);
}

/**
 * Resolves a House viewer for any person principal in `burrowId`, outside a versioned session (Dusty's house tools,
 * committed taps and scenes): the same rules as `houseViewerFor`, so a member's House permissions are read in one place.
 */
export async function houseViewerForPrincipal(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<HouseViewer | null> {
  const principal = await loadPrincipalRow(db, principalId);
  if (!principal || principal.burrowId !== burrowId) return null;
  return houseViewerFor(db, { burrow: { id: burrowId }, principal });
}

/**
 * Builds a room-screen `HouseViewer`: always carries `roomScreen: true` so People presence is never
 * projected onto a room screen. Room screens pass their own permissions here.
 */
export function roomScreenHouseViewer(permissions?: HouseMemberPermissions): HouseViewer {
  if (!permissions) return { role: 'owner', roomScreen: true };
  return { role: 'member', permissions: normalizeHousePermissions(permissions), roomScreen: true };
}

/**
 * Resolves a viewer for House reads, topic subscriptions, live frames, actions, For you, and `house.watch`:
 * - owner: `{ role: 'owner' }` at minor >= 42;
 * - active member with `see: true` in `house_permissions`: `{ role: 'member', permissions }` at minor >= 44;
 * - removed members, members without `see`, older non-member rows, system signers, or older apps: `null`.
 * When `opts.roomScreen` is true, tags the viewer with `roomScreen: true` so People is always omitted.
 */
export async function houseViewerFor(
  db: Db | Tx,
  access: HouseAccessSubject,
  protocolMinor?: number,
  opts?: { roomScreen?: boolean },
): Promise<HouseViewer | null> {
  const p = access.principal;
  if (p.kind !== 'person' || p.system !== null) return null;
  const screenFlag = opts?.roomScreen ? { roomScreen: true as const } : {};
  if (p.memberAccess === null) {
    if (!protocolKnowsHouse(protocolMinor)) return null;
    const owner = await thePerson(db, access.burrow.id);
    if (owner?.id !== p.id) return null;
    return { role: 'owner', ...screenFlag };
  }

  if (!protocolKnowsHouseMembers(protocolMinor)) return null;
  if (p.memberRemovedAt != null) return null;

  const [row] = await db
    .select({
      permissions: housePermissions.permissions,
      memberAccess: principals.memberAccess,
      memberRemovedAt: principals.memberRemovedAt,
    })
    .from(houses)
    .innerJoin(
      housePermissions,
      and(eq(housePermissions.houseId, houses.id), eq(housePermissions.principalId, p.id)),
    )
    .innerJoin(principals, eq(principals.id, housePermissions.principalId))
    .where(and(eq(houses.burrowId, access.burrow.id), eq(principals.burrowId, access.burrow.id)));

  if (!row || row.memberAccess === null || row.memberRemovedAt !== null) return null;
  const permissions = normalizeHousePermissions(row.permissions);
  if (!permissions.see) return null;
  return { role: 'member', permissions, ...screenFlag };
}
