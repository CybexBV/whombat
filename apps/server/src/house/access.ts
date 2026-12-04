/**
 * Access and protocol checks for Whombat House.
 *
 * In milestone 1a only the box's owner uses House and apps below `HOUSE_MINOR` (42) receive no House.
 */
import type { HouseViewer } from '@whombat/core';
import {
  HOUSE_HISTORY_MINOR,
  HOUSE_INVENTORY_MINOR,
  HOUSE_MINOR,
  HOUSE_NATIVE_MINOR,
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

/** True when the asking app knows the House inventory (provisional minor 45). */
export function protocolKnowsHouseInventory(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_INVENTORY_MINOR;
}

/** True when the asking app knows native House integrations (`HOUSE_NATIVE_MINOR`, 46). */
export function protocolKnowsHouseNative(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_NATIVE_MINOR;
}

/** True when the asking app knows House history and energy (`HOUSE_HISTORY_MINOR`, provisional minor 53). */
export function protocolKnowsHouseHistory(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_HISTORY_MINOR;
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
