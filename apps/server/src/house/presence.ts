/**
 * Whombat House presence:
 * - Each household person turns sharing on in their own Settings and their phone reports only
 *   `'home'` or `'away'` with `seenAt` (never coordinates).
 * - Only people with House access (`see`) appear in People and may read People; room screens never do.
 * - Find My and Home Assistant `person.*` entities never feed this table.
 */
import {
  HOUSE_PRESENCE_MAX_FUTURE_SKEW_MS,
  type HousePresenceResponse,
  HousePresenceSetBody,
  type HousePresenceSetResponse,
  type HousePresenceSnapshotEntry,
  type HouseViewer,
  normalizeHousePermissions,
  projectMyPresence,
  projectPeoplePresence,
  viewerHasHouse,
} from '@whombat/core';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { housePermissions, housePresence, houses, principals } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import type { Services } from '../services';
import { houseViewerFor, protocolKnowsHousePresenceAlerts } from './access';
import { houseServiceFor } from './service';

/**
 * Loads presence entries for everyone in the household who has House access:
 * the box owner plus active members granted `see: true` in `house_permissions`.
 */
export async function loadHousePeoplePresence(
  db: Db | Tx,
  burrowId: string,
  houseId: string,
): Promise<HousePresenceSnapshotEntry[]> {
  const [owner, memberRows, presenceRows] = await Promise.all([
    thePerson(db, burrowId),
    db
      .select({
        id: principals.id,
        name: principals.name,
        shortName: principals.shortName,
        permissions: housePermissions.permissions,
      })
      .from(housePermissions)
      .innerJoin(principals, eq(principals.id, housePermissions.principalId))
      .where(
        and(
          eq(housePermissions.houseId, houseId),
          eq(principals.burrowId, burrowId),
          eq(principals.kind, 'person'),
          isNull(principals.system),
          isNotNull(principals.memberAccess),
          isNull(principals.memberRemovedAt),
        ),
      ),
    db.select().from(housePresence).where(eq(housePresence.houseId, houseId)),
  ]);

  const presenceByPrincipal = new Map(presenceRows.map((r) => [r.principalId, r]));
  const orderedPeople: { id: string; name: string; shortName: string | null }[] = [];
  const seen = new Set<string>();

  if (owner) {
    orderedPeople.push({ id: owner.id, name: owner.name, shortName: owner.shortName });
    seen.add(owner.id);
  }

  const membersSorted = memberRows
    .filter((m) => !seen.has(m.id) && normalizeHousePermissions(m.permissions).see)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const m of membersSorted) {
    orderedPeople.push({ id: m.id, name: m.name, shortName: m.shortName });
    seen.add(m.id);
  }

  return orderedPeople.map((person) => {
    const row = presenceByPrincipal.get(person.id);
    return {
      principalId: person.id,
      name: person.name,
      shortName: person.shortName,
      sharing: row?.sharing ?? false,
      reportedState: row?.reportedState ?? null,
      reportedAt: row?.reportedAt?.toISOString() ?? null,
      stateChangedAt: row?.stateChangedAt?.toISOString() ?? null,
      backgroundAllowed: row?.backgroundAllowed ?? true,
    };
  });
}

/**
 * `house.presence`: returns the house's geofence circle (so the phone evaluates Home/Away locally),
 * the caller's own presence state, and the People list. Refused for viewers without `see` and for
 * room screens.
 */
export async function readHousePresence(
  services: Services,
  access: BurrowAccess,
  opts: {
    protocolMinor?: number;
    viewer?: HouseViewer;
    roomScreen?: boolean;
  } = {},
): Promise<HousePresenceResponse> {
  if (opts.roomScreen) throw notFound('House');
  if (!protocolKnowsHousePresenceAlerts(opts.protocolMinor)) throw notFound('House');
  const viewer = opts.viewer ?? (await houseViewerFor(services.db, access, opts.protocolMinor));
  if (!viewer || !viewerHasHouse(viewer)) throw notFound('House');

  const [house] = await services.db
    .select({ id: houses.id, spot: houses.spot })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');

  const now = services.clock();
  const entries = await loadHousePeoplePresence(services.db, access.burrow.id, house.id);
  const myEntry = entries.find((e) => e.principalId === access.principal.id) ?? null;
  const people = projectPeoplePresence(entries, viewer, { now, roomScreen: false }) ?? [];

  return {
    houseId: house.id,
    spot: house.spot ?? null,
    me: projectMyPresence(myEntry, now),
    people,
  };
}

/**
 * `house.presence.set`: updates ONLY the calling person's own presence sharing, background location
 * permission flag, or Home/Away state. Strict schema refuses any coordinate fields.
 */
export const housePresenceSet = defineCommand({
  name: 'house.presence.set',
  schema: HousePresenceSetBody,
  async apply(tx, ctx, input): Promise<HousePresenceSetResponse> {
    const [actorRow] = await tx
      .select({
        id: principals.id,
        kind: principals.kind,
        memberAccess: principals.memberAccess,
        system: principals.system,
      })
      .from(principals)
      .where(and(eq(principals.id, ctx.actor.id), eq(principals.burrowId, ctx.burrow.id)));
    if (!actorRow) throw notFound('House');
    const viewer = await houseViewerFor(tx, {
      burrow: { id: ctx.burrow.id },
      principal: actorRow,
    });
    if (!viewer || !viewerHasHouse(viewer)) {
      throw notFound('House');
    }

    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const [existing] = await tx
      .select()
      .from(housePresence)
      .where(and(eq(housePresence.houseId, house.id), eq(housePresence.principalId, ctx.actor.id)));

    const nextSharing = input.sharing ?? existing?.sharing ?? false;
    const nextBackgroundAllowed =
      input.backgroundAllowed !== undefined ? input.backgroundAllowed : (existing?.backgroundAllowed ?? true);

    let nextState = existing?.reportedState ?? null;
    let nextReportedAt = existing?.reportedAt ?? null;
    let nextStateChangedAt = existing?.stateChangedAt ?? null;

    if (!nextSharing) {
      if (input.state !== undefined) {
        throw new ApiError('bad_request', 'Turn on presence sharing before reporting Home or Away.', {
          details: { code: 'not_sharing' },
        });
      }
      nextState = null;
      nextReportedAt = null;
      nextStateChangedAt = null;
    } else if (input.state !== undefined) {
      const seenDate = input.seenAt ? new Date(input.seenAt) : null;
      if (!seenDate || Number.isNaN(seenDate.getTime())) {
        throw new ApiError('bad_request', 'Invalid presence timestamp.', {
          details: { code: 'invalid_timestamp' },
        });
      }
      if (seenDate.getTime() > ctx.now.getTime() + HOUSE_PRESENCE_MAX_FUTURE_SKEW_MS) {
        throw new ApiError('bad_request', 'Presence timestamp is in the future.', {
          details: { code: 'invalid_timestamp' },
        });
      }
      const prevMs = existing?.reportedAt?.getTime() ?? null;
      if (prevMs === null || seenDate.getTime() >= prevMs) {
        if (nextState !== input.state || !nextStateChangedAt) {
          nextStateChangedAt = seenDate;
        }
        nextState = input.state;
        nextReportedAt = seenDate;
      }
    }

    await tx
      .insert(housePresence)
      .values({
        houseId: house.id,
        principalId: ctx.actor.id,
        sharing: nextSharing,
        reportedState: nextState,
        reportedAt: nextReportedAt,
        stateChangedAt: nextStateChangedAt,
        backgroundAllowed: nextBackgroundAllowed,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [housePresence.houseId, housePresence.principalId],
        set: {
          sharing: nextSharing,
          reportedState: nextState,
          reportedAt: nextReportedAt,
          stateChangedAt: nextStateChangedAt,
          backgroundAllowed: nextBackgroundAllowed,
          updatedAt: ctx.now,
        },
      });

    await ctx.emit({
      type: 'house.presence_updated',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId: house.id,
        sharing: nextSharing,
        state: nextState,
        backgroundAllowed: nextBackgroundAllowed,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => {
      houseServiceFor(services).scheduleUpdate(burrowId);
    });

    return {
      me: projectMyPresence(
        {
          sharing: nextSharing,
          reportedState: nextState,
          reportedAt: nextReportedAt?.toISOString() ?? null,
          stateChangedAt: nextStateChangedAt?.toISOString() ?? null,
          backgroundAllowed: nextBackgroundAllowed,
        },
        ctx.now,
      ),
    };
  },
});
