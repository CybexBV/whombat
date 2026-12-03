/**
 * Access and protocol checks for Whombat House.
 *
 * In milestone 1a only the box's owner uses House over session/REST, apps below `HOUSE_MINOR` (42)
 * receive no House, and apps below `HOUSE_SCENES_MINOR` (47) receive no Whombat scenes.
 * `houseViewerForPrincipal` also resolves active members from `house_permissions` so Dusty's house tools
 * and member taps follow each person's exact House permissions.
 */
import { type HouseViewer, normalizeHousePermissions } from '@whombat/core';
import { HOUSE_MINOR, HOUSE_SCENES_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import type { Db, Tx } from '../db/client';
import { housePermissions, houses } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { loadPrincipalRow, type PrincipalRow } from '../read/principals';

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
 * Resolves a House viewer for any person principal in `burrowId`:
 * - the box owner gets `{ role: 'owner' }`;
 * - an active member with `house_permissions.permissions.see === true` gets `{ role: 'member', ... }`;
 * - everyone else (members without House access, removed members, non-member history rows, agents, system) gets null.
 */
export async function houseViewerForPrincipal(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<HouseViewer | null> {
  const owner = await thePerson(db, burrowId);
  if (owner?.id === principalId) return { role: 'owner' };

  const principal = await loadPrincipalRow(db, principalId);
  if (
    !principal ||
    principal.burrowId !== burrowId ||
    principal.kind !== 'person' ||
    principal.memberAccess === null ||
    principal.memberRemovedAt !== null ||
    principal.system !== null
  ) {
    return null;
  }

  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;

  const [perm] = await db
    .select({ permissions: housePermissions.permissions })
    .from(housePermissions)
    .where(and(eq(housePermissions.houseId, house.id), eq(housePermissions.principalId, principal.id)));
  if (!perm) return null;
  const permissions = normalizeHousePermissions(perm.permissions);
  if (!permissions.see) return null;

  return { role: 'member', permissions };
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
