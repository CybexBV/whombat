/**
 * Access and protocol checks for Whombat House.
 *
 * In milestone 1a only the box's owner uses House and apps below `HOUSE_MINOR` (37) receive no House.
 */
import type { HouseViewer } from '@whombat/core';
import { HOUSE_MINOR } from '@whombat/protocol/session';
import type { BurrowAccess } from '../auth/request';
import type { Db, Tx } from '../db/client';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';

const OWNER_ONLY_MESSAGE = 'House is for the owner of this Whombat only.';

/** True when the asking app knows House (or when called outside a versioned session). */
export function protocolKnowsHouse(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_MINOR;
}

/** Verifies the caller is the box owner (never a member, admin, or system signer). */
export async function requireHouseOwner(db: Db | Tx, access: BurrowAccess): Promise<void> {
  const p = access.principal;
  if (p.kind !== 'person' || p.memberAccess !== null || p.system !== null) {
    throw ownerOnlyError(OWNER_ONLY_MESSAGE);
  }
  const owner = await thePerson(db, access.burrow.id);
  if (owner?.id !== p.id) throw ownerOnlyError(OWNER_ONLY_MESSAGE);
}

/** Resolves a viewer for House reads in step 1a (owner only; members get null until step 1b). */
export async function houseViewerFor(
  db: Db | Tx,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseViewer | null> {
  if (!protocolKnowsHouse(protocolMinor)) return null;
  const p = access.principal;
  if (p.kind !== 'person' || p.memberAccess !== null || p.system !== null) return null;
  const owner = await thePerson(db, access.burrow.id);
  if (owner?.id !== p.id) return null;
  return { role: 'owner' };
}
