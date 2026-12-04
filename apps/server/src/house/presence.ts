/**
 * Whombat House presence:
 * - Each household person turns sharing on in their own Settings and their phone reports only
 *   `'home'` or `'away'` with `seenAt` (never coordinates).
 * - Only people with House access (`see`) appear in People and may read People; room screens never do.
 * - Find My and Home Assistant `person.*` entities never feed this table.
 */
import {
  effectivePresenceStatus,
  HOUSE_PRESENCE_MAX_FUTURE_SKEW_MS,
  type HousePresenceResponse,
  HousePresenceSetBody,
  type HousePresenceSetResponse,
  type HousePresenceSnapshotEntry,
  type HousePresenceState,
  type HouseViewer,
  normalizeHousePermissions,
  projectMyPresence,
  projectPeoplePresence,
  viewerHasHouse,
} from '@whombat/core';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand, type TxSession } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  houseAutomationState,
  housePermissions,
  housePresence,
  housePresenceKeys,
  houses,
  principals,
} from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { houseViewerFor, protocolKnowsHousePresenceAlerts } from './access';
import { houseAutomationsAfterCommit } from './automations-notify';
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
  if (opts.roomScreen || opts.viewer?.roomScreen) throw notFound('House');
  if (!protocolKnowsHousePresenceAlerts(opts.protocolMinor)) throw notFound('House');
  const viewer = opts.viewer ?? (await houseViewerFor(services.db, access, opts.protocolMinor));
  if (!viewer || viewer.roomScreen || !viewerHasHouse(viewer)) throw notFound('House');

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
 * Updates one person's state in `house_automation_state.presence` and notifies both engines after commit.
 * Other entries (including owner overrides for people who do not share phone presence) are left untouched.
 */
export async function setAutomationPresenceInTx(
  tx: Tx,
  session: TxSession,
  houseId: string,
  personId: string,
  state: HousePresenceState,
  now: Date,
): Promise<boolean> {
  const [existing] = await tx
    .select({ presence: houseAutomationState.presence })
    .from(houseAutomationState)
    .where(eq(houseAutomationState.houseId, houseId))
    .for('update');
  const current = existing?.presence ?? {};
  if (current[personId] === state) return false;
  const presence = { ...current, [personId]: state };
  await tx
    .insert(houseAutomationState)
    .values({ houseId, burrowId: session.burrowId, presence, updatedAt: now })
    .onConflictDoUpdate({ target: houseAutomationState.houseId, set: { presence, updatedAt: now } });
  houseAutomationsAfterCommit(session, null, {
    presence: { personId, state, version: now.getTime() },
  });
  return true;
}

/**
 * Removes one person from `house_automation_state.presence` (when sharing turns off, House access is revoked,
 * or a member is removed) so they cannot block `everyone_away` or keep stale holds alive.
 */
export async function removeAutomationPresenceInTx(
  tx: Tx,
  session: TxSession,
  houseId: string,
  personId: string,
  now: Date,
): Promise<boolean> {
  const [existing] = await tx
    .select({ presence: houseAutomationState.presence })
    .from(houseAutomationState)
    .where(eq(houseAutomationState.houseId, houseId))
    .for('update');
  const current = existing?.presence ?? {};
  if (!(personId in current)) return false;
  const next = { ...current };
  delete next[personId];
  await tx
    .update(houseAutomationState)
    .set({ presence: next, updatedAt: now })
    .where(eq(houseAutomationState.houseId, houseId));
  houseAutomationsAfterCommit(session, null, {
    presenceRemoved: { personIds: [personId], all: next, version: now.getTime() },
  });
  return true;
}

/** Keeps automation presence and presence-only keys aligned with a member's House `see` permission. */
export async function syncMemberAutomationPresenceInTx(
  tx: Tx,
  session: TxSession,
  houseId: string,
  personId: string,
  hasSee: boolean,
  now: Date,
): Promise<void> {
  if (!hasSee) {
    await dropPresenceKeys(tx, houseId, personId);
    await removeAutomationPresenceInTx(tx, session, houseId, personId, now);
    return;
  }
  const [row] = await tx
    .select()
    .from(housePresence)
    .where(and(eq(housePresence.houseId, houseId), eq(housePresence.principalId, personId)));
  if (!row?.sharing) return;
  const eff = effectivePresenceStatus(
    {
      sharing: row.sharing,
      reportedState: row.reportedState,
      reportedAt: row.reportedAt?.toISOString() ?? null,
      backgroundAllowed: row.backgroundAllowed,
    },
    now,
  );
  if (eff.status !== 'not_sharing') {
    await setAutomationPresenceInTx(tx, session, houseId, personId, eff.status, now);
  }
}

/**
 * Deletes the presence-only keys of a person's phones for this house (sharing stopped, House taken away, removed): a
 * locked phone can't report there any more.
 */
export async function dropPresenceKeys(tx: Tx, houseId: string, principalId: string): Promise<void> {
  await tx
    .delete(housePresenceKeys)
    .where(and(eq(housePresenceKeys.houseId, houseId), eq(housePresenceKeys.principalId, principalId)));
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
        memberRemovedAt: principals.memberRemovedAt,
        system: principals.system,
      })
      .from(principals)
      .where(and(eq(principals.id, ctx.actor.id), eq(principals.burrowId, ctx.burrow.id)));
    if (actorRow?.kind !== 'person' || actorRow.system !== null || actorRow.memberRemovedAt) {
      throw notFound('House');
    }

    const viewer = await houseViewerFor(tx, {
      burrow: { id: ctx.burrow.id },
      principal: actorRow,
    });
    const hasSee = Boolean(viewer && viewerHasHouse(viewer));
    const turningOffOnly = input.sharing === false && input.state === undefined;

    if (!hasSee && !turningOffOnly) {
      throw notFound('House');
    }

    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) {
      if (turningOffOnly) return { me: projectMyPresence(null, ctx.now) };
      throw notFound('House');
    }

    const [existing] = await tx
      .select()
      .from(housePresence)
      .where(and(eq(housePresence.houseId, house.id), eq(housePresence.principalId, ctx.actor.id)));

    const prevSharing = existing?.sharing ?? false;

    // A person whose `see` permission was revoked can always turn sharing off and clear their row.
    if (!hasSee && turningOffOnly) {
      await dropPresenceKeys(tx, house.id, ctx.actor.id);
      if (existing) {
        await tx
          .delete(housePresence)
          .where(and(eq(housePresence.houseId, house.id), eq(housePresence.principalId, ctx.actor.id)));
      }
      if (prevSharing) {
        await removeAutomationPresenceInTx(tx, ctx, house.id, ctx.actor.id, ctx.now);
        await ctx.emit({
          type: 'house.presence_updated',
          kind: 'System',
          text: null,
          where: 'House',
          payload: { houseId: house.id, sharing: false },
        });
        const services = ctx.services;
        const burrowId = ctx.burrow.id;
        ctx.after(async () => {
          houseServiceFor(services).scheduleUpdate(burrowId);
        });
      }
      return { me: projectMyPresence(null, ctx.now) };
    }

    const nextSharing = input.sharing ?? prevSharing;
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
      // Sharing off: the phones' presence-only keys for this house go with it.
      await dropPresenceKeys(tx, house.id, ctx.actor.id);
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

    if (!nextSharing) {
      if (prevSharing) {
        await removeAutomationPresenceInTx(tx, ctx, house.id, ctx.actor.id, ctx.now);
      }
    } else {
      const eff = effectivePresenceStatus(
        {
          sharing: nextSharing,
          reportedState: nextState,
          reportedAt: nextReportedAt?.toISOString() ?? null,
          backgroundAllowed: nextBackgroundAllowed,
        },
        ctx.now,
      );
      if (eff.status !== 'not_sharing') {
        await setAutomationPresenceInTx(tx, ctx, house.id, ctx.actor.id, eff.status, ctx.now);
      }
    }

    // Privacy: never record individual Home/Away reports as signed events (they would form a permanent
    // presence timeline in events and backups). Record only when sharing is switched on or off.
    if (nextSharing !== prevSharing) {
      await ctx.emit({
        type: 'house.presence_updated',
        kind: 'System',
        text: null,
        where: 'House',
        payload: {
          houseId: house.id,
          sharing: nextSharing,
        },
      });
    }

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

/**
 * Reconciles sharing household members whose effective presence became `unknown` (such as after 12 hours
 * without a report) or is not yet recorded in `house_automation_state.presence`. Signed by Whombat's
 * smart home principal and emits no signed events to keep presence private.
 */
export const housePresenceSyncAutomations = defineCommand({
  name: 'house.presence.sync_automations',
  schema: z.object({}).strict(),
  async apply(tx, ctx) {
    const actor = await loadPrincipalRow(tx, ctx.actor.id);
    if (!smartHomePrincipal.is(actor)) {
      throw new ApiError(
        'forbidden',
        'Only Whombat’s smart home signer updates House presence for automations.',
        {
          details: { code: 'not_allowed' },
        },
      );
    }
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { updated: 0 };

    const entries = await loadHousePeoplePresence(tx, ctx.burrow.id, house.id);
    const [existing] = await tx
      .select({ presence: houseAutomationState.presence })
      .from(houseAutomationState)
      .where(eq(houseAutomationState.houseId, house.id))
      .for('update');
    const current = existing?.presence ?? {};
    const next = { ...current };
    const updates: { personId: string; state: HousePresenceState }[] = [];

    for (const entry of entries) {
      if (!entry.sharing) continue;
      const eff = effectivePresenceStatus(entry, ctx.now).status;
      if (eff === 'not_sharing') continue;
      const stored = current[entry.principalId];
      if (stored !== eff && (eff === 'unknown' || stored === undefined)) {
        next[entry.principalId] = eff;
        updates.push({ personId: entry.principalId, state: eff });
      }
    }

    if (updates.length === 0) return { updated: 0 };
    await tx
      .insert(houseAutomationState)
      .values({ houseId: house.id, burrowId: ctx.burrow.id, presence: next, updatedAt: ctx.now })
      .onConflictDoUpdate({
        target: houseAutomationState.houseId,
        set: { presence: next, updatedAt: ctx.now },
      });
    houseAutomationsAfterCommit(ctx, null, {
      presenceUpdates: updates,
      presenceVersion: ctx.now.getTime(),
    });
    return { updated: updates.length };
  },
});

const presenceDigests = new WeakMap<Services, Map<string, string>>();

/**
 * Checks whether any household person's effective presence status has changed since the last tick
 * (such as flipping to `unknown` after 12 hours without a report), syncs automation presence through
 * the commit pipeline, and schedules a live House update.
 */
export async function checkHousePresenceTransitions(services: Services): Promise<number> {
  let map = presenceDigests.get(services);
  if (!map) {
    map = new Map();
    presenceDigests.set(services, map);
  }
  const allHouses = await services.db.select({ id: houses.id, burrowId: houses.burrowId }).from(houses);
  const now = services.clock();
  const svc = houseServiceFor(services);
  let changed = 0;

  const activeHouseIds = new Set(allHouses.map((h) => h.id));
  for (const id of map.keys()) {
    if (!activeHouseIds.has(id)) map.delete(id);
  }

  for (const h of allHouses) {
    const [entries, [autoState]] = await Promise.all([
      loadHousePeoplePresence(services.db, h.burrowId, h.id),
      services.db
        .select({ presence: houseAutomationState.presence })
        .from(houseAutomationState)
        .where(eq(houseAutomationState.houseId, h.id)),
    ]);
    const storedPresence = autoState?.presence ?? {};
    let needsAutomationSync = false;
    const digest = entries
      .map((e) => {
        const eff = effectivePresenceStatus(e, now);
        if (e.sharing && eff.status !== 'not_sharing') {
          const stored = storedPresence[e.principalId];
          if (stored !== eff.status && (eff.status === 'unknown' || stored === undefined)) {
            needsAutomationSync = true;
          }
        }
        return `${e.principalId}:${eff.status}:${eff.unknownReason ?? ''}`;
      })
      .join('|');
    if (needsAutomationSync) {
      const actorId = await smartHomePrincipal.ensure(services, h.burrowId);
      await services.pipeline.commit(housePresenceSyncAutomations, {}, { burrowId: h.burrowId, actorId });
    }
    const prev = map.get(h.id);
    map.set(h.id, digest);
    if (prev !== undefined && prev !== digest) {
      svc.scheduleUpdate(h.burrowId);
      changed += 1;
    }
  }
  return changed;
}
