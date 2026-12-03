/**
 * Access and protocol checks for Whombat House.
 *
 * In milestone 1a only the box's owner uses House and apps below `HOUSE_MINOR` (42) receive no House.
 */
import { type HouseViewer, normalizeHousePermissions } from '@whombat/core';
import { HOUSE_ALARM_MINOR, HOUSE_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import type { Db, Tx } from '../db/client';
import { housePermissions, houses, principals } from '../db/schema/index';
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

/** True when the asking app knows House alarm settings ops (or outside a versioned session). */
export function protocolKnowsHouseAlarm(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_ALARM_MINOR;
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

/**
 * Resolves a person's House viewer role and permissions from the owner check and `house_permissions`
 * (owner holds every permission; members with `memberAccess !== null` need a `house_permissions` row
 * with `see: true`; stray non-member person rows or system signers return null).
 */
export async function houseViewerWithPermissions(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<HouseViewer | null> {
  const [p] = await db
    .select({
      id: principals.id,
      kind: principals.kind,
      memberAccess: principals.memberAccess,
      system: principals.system,
    })
    .from(principals)
    .where(and(eq(principals.id, principalId), eq(principals.burrowId, burrowId)));
  if (p?.kind !== 'person' || p.system !== null) return null;

  const owner = await thePerson(db, burrowId);
  if (owner?.id === p.id && p.memberAccess === null) return { role: 'owner' };
  if (p.memberAccess === null) return null;

  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;

  const [permRow] = await db
    .select({ permissions: housePermissions.permissions })
    .from(housePermissions)
    .where(and(eq(housePermissions.houseId, house.id), eq(housePermissions.principalId, p.id)));
  if (!permRow) return null;

  const normalized = normalizeHousePermissions(permRow.permissions);
  if (!normalized.see) return null;
  return { role: 'member', permissions: normalized };
}

/** True when `principalId` holds `doors` permission for this burrow's house (owner or member with `see && doors`). */
export async function principalHasHouseDoors(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<boolean> {
  const viewer = await houseViewerWithPermissions(db, burrowId, principalId);
  if (!viewer) return false;
  return viewer.role === 'owner' || viewer.permissions.doors;
}
