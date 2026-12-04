/**
 * Access and protocol checks for Whombat House.
 *
 * In milestone 1a only the box's owner uses House and apps below `HOUSE_MINOR` (42) receive no House.
 */
import type { HouseViewer } from '@whombat/core';
import {
  HOUSE_ALARM_MINOR,
  HOUSE_HA_AUTOMATIONS_MINOR,
  HOUSE_INVENTORY_MINOR,
  HOUSE_MINOR,
  HOUSE_MOVING_MINOR,
  HOUSE_NATIVE_MINOR,
  HOUSE_SETUP_PREVIEW_MINOR,
} from '@whombat/protocol/session';
import type { BurrowAccess } from '../auth/request';
import type { Db, Tx } from '../db/client';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import type { PrincipalRow } from '../read/principals';

const OWNER_ONLY_MESSAGE = 'House is for the owner of this Whombat only.';

export type HouseAccessSubject =
  | BurrowAccess
  | {
      burrow: { id: string };
      principal: Pick<PrincipalRow, 'id' | 'kind' | 'memberAccess' | 'system'>;
    };

/** True when the asking app knows House (or when called outside a versioned session). */
export function protocolKnowsHouse(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_MINOR;
}

/** True when the asking app knows native House integrations (`HOUSE_NATIVE_MINOR`). */
export function protocolKnowsHouseNative(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_NATIVE_MINOR;
}

/** True when the asking app knows House alarm settings ops (or outside a versioned session). */
export function protocolKnowsHouseAlarm(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_ALARM_MINOR;
}

/** True when the asking app knows the House inventory (`HOUSE_INVENTORY_MINOR`). */
export function protocolKnowsHouseInventory(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_INVENTORY_MINOR;
}

/** True when the asking app knows Home Assistant automation migration (`HOUSE_HA_AUTOMATIONS_MINOR`). */
export function protocolKnowsHouseHaAutomations(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_HA_AUTOMATIONS_MINOR;
}

/** True when the asking app knows House setup preview and Beaufort wind fields. */
export function protocolKnowsHousePreview(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_SETUP_PREVIEW_MINOR;
}

/** True when the asking app knows moving devices off Home Assistant (`HOUSE_MOVING_MINOR`). */
export function protocolKnowsHouseMoving(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_MOVING_MINOR;
}

/** Verifies the caller is the box owner (never a member, admin, older non-member row, or system signer). */
export async function requireHouseOwner(db: Db | Tx, access: HouseAccessSubject): Promise<void> {
  const viewer = await houseViewerFor(db, access);
  if (viewer?.role !== 'owner') throw ownerOnlyError(OWNER_ONLY_MESSAGE);
}

/**
 * Resolves a viewer for House reads, topic subscriptions, live frames, and `house.watch`
 * (owner only in milestone 1a; any other person row, including an older non-member row, gets null).
 */
export async function houseViewerFor(
  db: Db | Tx,
  access: HouseAccessSubject,
  protocolMinor?: number,
): Promise<HouseViewer | null> {
  if (!protocolKnowsHouse(protocolMinor)) return null;
  const p = access.principal;
  if (p.kind !== 'person' || p.memberAccess !== null || p.system !== null) return null;
  const owner = await thePerson(db, access.burrow.id);
  if (owner?.id !== p.id) return null;
  return { role: 'owner' };
}
