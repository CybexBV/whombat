/**
 * Access and protocol checks for Whombat House.
 *
 * Apps below `HOUSE_MINOR` (42) receive no House; apps below `HOUSE_PRESENCE_ALERTS_MINOR` (48) omit
 * presence, alerts, and camera stills. Owners hold every permission; active members hold only the
 * normalized `house_permissions` granted to them (requiring `see`).
 */
import {
  EMPTY_HOUSE_PERMISSIONS,
  type HouseMemberPermissions,
  type HouseViewer,
  normalizeHousePermissions,
} from '@whombat/core';
import { HOUSE_MINOR, HOUSE_PRESENCE_ALERTS_MINOR } from '@whombat/protocol/session';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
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

/** True when the asking app knows House presence, alerts and camera stills (provisional minor 48). */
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

/** Verifies the caller is the box owner (never a member, admin, older non-member row, or system signer). */
export async function requireHouseOwner(db: Db | Tx, access: HouseAccessSubject): Promise<void> {
  const viewer = await houseViewerFor(db, access);
  if (viewer?.role !== 'owner') throw ownerOnlyError(OWNER_ONLY_MESSAGE);
}

/**
 * Builds a room-screen `HouseViewer`: always carries `roomScreen: true` so People presence is never
 * projected onto a room screen. Part C passes a room screen's own permissions here.
 */
export function roomScreenHouseViewer(permissions?: HouseMemberPermissions): HouseViewer {
  if (!permissions) return { role: 'owner', roomScreen: true };
  return { role: 'member', permissions: normalizeHousePermissions(permissions), roomScreen: true };
}

/**
 * Resolves a viewer for House reads, topic subscriptions, live frames, and `house.watch`:
 * - box owner -> `{ role: 'owner' }`;
 * - active member with `see: true` in `house_permissions` -> `{ role: 'member', permissions }`;
 * - any other person row (extra non-member, removed member, member without `see`, system signer) -> `null`.
 * When `opts.roomScreen` is true, tags the viewer with `roomScreen: true` so People is always omitted.
 */
export async function houseViewerFor(
  db: Db | Tx,
  access: HouseAccessSubject,
  protocolMinor?: number,
  opts?: { roomScreen?: boolean },
): Promise<HouseViewer | null> {
  if (!protocolKnowsHouse(protocolMinor)) return null;
  const p = access.principal;
  if (p.kind !== 'person' || p.system !== null) return null;
  const screenFlag = opts?.roomScreen ? { roomScreen: true as const } : {};
  if (p.memberAccess === null) {
    const owner = await thePerson(db, access.burrow.id);
    if (owner?.id !== p.id) return null;
    return { role: 'owner', ...screenFlag };
  }
  const permissions = await memberHousePermissions(db, access.burrow.id, p.id);
  if (!permissions.see) return null;
  return { role: 'member', permissions, ...screenFlag };
}
