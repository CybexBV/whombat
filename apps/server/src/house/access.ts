/**
 * Access and protocol checks for Whombat House.
 *
 * Owners see House from `HOUSE_MINOR` (42); members see House from `HOUSE_MEMBERS_MINOR` (43) when the
 * owner granted them `see` in `house_permissions`. Management ops stay strictly owner-only (never admins). Apps below
 * `HOUSE_SCENES_MINOR` (45) receive no Whombat scenes. `houseViewerForPrincipal` resolves the same viewer outside a
 * session, so Dusty's house tools and committed taps follow each person's exact House permissions.
 */
import { type HouseViewer, normalizeHousePermissions } from '@whombat/core';
import {
  HOUSE_INVENTORY_MINOR,
  HOUSE_MEMBERS_MINOR,
  HOUSE_MINOR,
  HOUSE_SCENES_MINOR,
} from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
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

/** True when the asking app knows House for this principal (owner >= 42, member >= 43). */
export function protocolKnowsHouseFor(
  principal: Pick<PrincipalRow, 'memberAccess'>,
  protocolMinor?: number,
): boolean {
  return principal.memberAccess !== null
    ? protocolKnowsHouseMembers(protocolMinor)
    : protocolKnowsHouse(protocolMinor);
}

/** True when the asking app knows the House inventory (minor 44, owner only). */
export function protocolKnowsHouseInventory(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_INVENTORY_MINOR;
}

/** True when the asking app knows Whombat scenes (or when called outside a versioned session). */
export function protocolKnowsHouseScenes(protocolMinor?: number): boolean {
  return protocolMinor === undefined || protocolMinor >= HOUSE_SCENES_MINOR;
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
 * Resolves a viewer for House reads, topic subscriptions, live frames, actions, For you, and `house.watch`:
 * - owner: `{ role: 'owner' }` at minor >= 42;
 * - active member with `see: true` in `house_permissions`: `{ role: 'member', permissions }` at minor >= 43;
 * - removed members, members without `see`, older non-member rows, system signers, or older apps: `null`.
 */
export async function houseViewerFor(
  db: Db | Tx,
  access: HouseAccessSubject,
  protocolMinor?: number,
): Promise<HouseViewer | null> {
  const p = access.principal;
  if (p.kind !== 'person' || p.system !== null) return null;

  if (p.memberAccess === null) {
    if (!protocolKnowsHouse(protocolMinor)) return null;
    const owner = await thePerson(db, access.burrow.id);
    if (owner?.id !== p.id) return null;
    return { role: 'owner' };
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
  return { role: 'member', permissions };
}
