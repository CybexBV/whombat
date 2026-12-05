/**
 * Whombat House energy meter picks (`houses.energy_picks`, session minor `HOUSE_ENERGY_PICKS_MINOR`):
 * - Seeded once from Home Assistant's `energy_prefs` mapped to Whombat capability ids (so roles survive device moves
 *   and Home Assistant pauses/removal).
 * - Owner-only reads (`house.energy.picks`, `house.energy.candidates`) and commit-pipeline write
 *   (`house.energy.picks.set`: save custom picks or reset to suggestions).
 * - `houseEnergyPicksOnSources`: helper for the Home Assistant switch-off check reporting energy picks that point at
 *   capabilities still on a given source.
 */
import {
  allEnergyPickIds,
  classifyCapabilityStatKind,
  type EnergyCapabilityCandidate,
  type EnergyPickSourceRef,
  energyPickRoleOf,
  energyPicksFromClassified,
  energyPicksOnSource,
  type HaEnergyMappableCapability,
  type HaEnergyPrefsSource,
  HOUSE_HISTORY_MAX_BYTES,
  type HouseEnergyCandidate,
  type HouseEnergyCandidatesFilter,
  type HouseEnergyCandidatesResponse,
  type HouseEnergyPicksResponse,
  HouseEnergyPicksSetBody,
  type HouseEnergyPicksSetting,
  haPrefsMapFromSources,
  mapHaEnergyPrefsToPicks,
  normalizeHouseEnergyPicks,
  parseHouseEnergyPicksSetting,
  sameHouseEnergyPicks,
  selectEnergyCapabilities,
  suggestEnergyPicks,
} from '@whombat/core';
import { utf8ByteLength } from '@whombat/core/text/utf8';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { houseCapabilities, houseDevices, houseRooms, houseSources, houses } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { ApiError, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { protocolKnowsHouseEnergyPicks, requireHouseOwner } from './access';
import { viewerForActor } from './commands-actions';

type SourceRow = typeof houseSources.$inferSelect;
type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;
type RoomRow = typeof houseRooms.$inferSelect;

const OWNER_ONLY_MESSAGE = 'House is for the owner of this Whombat only.';

function parseOffsetCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d{1,6}$/.test(cursor)) {
    throw new ApiError('bad_request', 'Invalid cursor.', { details: { code: 'invalid_cursor' } });
  }
  return Number.parseInt(cursor, 10);
}

function toHaEnergyPrefsSources(sources: readonly SourceRow[]): HaEnergyPrefsSource[] {
  return sources
    .filter((s) => s.engine === 'homeassistant')
    .map((s) => ({
      sourceId: s.id,
      enabled: s.enabled,
      energyPrefs: s.energyPrefs ?? null,
    }));
}

function toMappableCapabilities(
  sources: readonly SourceRow[],
  devices: readonly DeviceRow[],
  capabilities: readonly CapabilityRow[],
): HaEnergyMappableCapability[] {
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const out: HaEnergyMappableCapability[] = [];
  for (const cap of capabilities) {
    const dev = deviceById.get(cap.deviceId);
    const src = dev ? sourceById.get(dev.sourceId) : undefined;
    if (!dev || !src) continue;
    const stat = classifyCapabilityStatKind({
      kind: cap.kind,
      meta: cap.meta,
      sourceTempUnit: src.temperatureUnit,
    });
    if (!stat) continue;
    out.push({
      capabilityId: cap.id,
      sourceId: dev.sourceId,
      entityId: cap.entityId,
      originHaSourceId: dev.originHaSourceId ?? null,
      originHaEntityId: cap.originHaEntityId ?? null,
      statKind: stat.statKind,
      canonicalUnit: stat.canonicalUnit,
    });
  }
  return out;
}

/**
 * Inside an open commit transaction: seeds `houses.energy_picks` once from Home Assistant's `energy_prefs` mapped to
 * Whombat capability ids while `houses.energy_picks` is still null. Never overwrites existing picks.
 */
export async function seedHouseEnergyPicksTx(
  tx: Tx,
  houseId: string,
  now: Date,
): Promise<{ seeded: boolean; setting: HouseEnergyPicksSetting | null }> {
  const [house] = await tx
    .select({ id: houses.id, energyPicks: houses.energyPicks })
    .from(houses)
    .where(eq(houses.id, houseId));
  if (!house) return { seeded: false, setting: null };

  const existing = parseHouseEnergyPicksSetting(house.energyPicks);
  if (existing) return { seeded: false, setting: existing };

  const sourceRows = await tx.select().from(houseSources).where(eq(houseSources.houseId, houseId));
  const haSources = toHaEnergyPrefsSources(sourceRows);
  if (!haSources.some((s) => s.energyPrefs !== null)) return { seeded: false, setting: null };

  const [deviceRows, capRows] = await Promise.all([
    tx
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), isNull(houseDevices.goneAt))),
    tx.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId)),
  ]);

  const mapped = mapHaEnergyPrefsToPicks(haSources, toMappableCapabilities(sourceRows, deviceRows, capRows));
  if (!mapped) return { seeded: false, setting: null };

  const setting: HouseEnergyPicksSetting = { picks: mapped, origin: 'ha_seed' };
  await tx.update(houses).set({ energyPicks: setting, updatedAt: now }).where(eq(houses.id, houseId));
  return { seeded: true, setting };
}

// ---------------------------------------------------------------------------------------------------------------
// Commit-Pipeline Commands
// ---------------------------------------------------------------------------------------------------------------

/** Internal system command that seeds `houses.energy_picks` once when read on an existing box with HA `energy_prefs`. */
export const houseEnergyPicksSeed = defineCommand({
  name: 'house.energy.picks_seed',
  schema: z.object({}),
  async apply(tx, ctx): Promise<{ seeded: boolean; setting: HouseEnergyPicksSetting | null }> {
    const actorRow = await loadPrincipalRow(tx, ctx.actor.id);
    if (!smartHomePrincipal.is(actorRow)) {
      throw new ApiError('forbidden', 'Only Whombat’s smart home signer seeds energy picks.', {
        details: { code: 'not_allowed' },
      });
    }
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { seeded: false, setting: null };

    const res = await seedHouseEnergyPicksTx(tx, house.id, ctx.now);
    if (res.seeded && res.setting) {
      await ctx.emit({
        type: 'house.energy_picks_seeded',
        kind: 'System',
        text: null,
        where: 'House',
        payload: {
          houseId: house.id,
          gridIn: res.setting.picks.gridIn.length,
          gridOut: res.setting.picks.gridOut.length,
          solar: res.setting.picks.solar.length,
          batteryIn: res.setting.picks.batteryIn.length,
          batteryOut: res.setting.picks.batteryOut.length,
          devices: res.setting.picks.devices.length,
        },
      });
    }
    return res;
  },
});

/** Owner write command: saves custom energy meter picks or resets back to suggestions. */
export const houseEnergyPicksSet = defineCommand({
  name: 'house.energy.picks_set',
  schema: HouseEnergyPicksSetBody,
  async apply(tx, ctx, input): Promise<{ changed: boolean; setting: HouseEnergyPicksSetting | null }> {
    const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
    if (viewer?.role !== 'owner') throw ownerOnlyError(OWNER_ONLY_MESSAGE);

    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const current = parseHouseEnergyPicksSetting(house.energyPicks);
    const [sourceRows, deviceRows, capRows] = await Promise.all([
      tx.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
      tx
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.houseId, house.id), isNull(houseDevices.goneAt))),
      tx.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    ]);

    const mappable = toMappableCapabilities(sourceRows, deviceRows, capRows);
    let nextSetting: HouseEnergyPicksSetting | null;

    if (input.reset) {
      const fromHa = mapHaEnergyPrefsToPicks(toHaEnergyPrefsSources(sourceRows), mappable);
      nextSetting = fromHa ? { picks: fromHa, origin: 'ha_seed' } : null;
    } else if (input.picks) {
      const normalized = normalizeHouseEnergyPicks(input.picks);
      const validKwhIds = new Set(
        mappable
          .filter((c) => c.statKind === 'total' && c.canonicalUnit === 'kWh')
          .map((c) => c.capabilityId),
      );
      for (const id of allEnergyPickIds(normalized)) {
        if (!validKwhIds.has(id)) {
          throw new ApiError(
            'bad_request',
            'One of the chosen energy meters is not a kWh counter in this house.',
            {
              details: { code: 'invalid_target' },
            },
          );
        }
      }
      nextSetting = { picks: normalized, origin: 'owner' };
    } else {
      throw new ApiError('bad_request', 'Provide picks or reset.');
    }

    const unchanged =
      current === null && nextSetting === null
        ? house.energyPicks === null
        : current !== null &&
          nextSetting !== null &&
          current.origin === nextSetting.origin &&
          sameHouseEnergyPicks(current.picks, nextSetting.picks);

    if (unchanged) return { changed: false, setting: current };

    await tx
      .update(houses)
      .set({ energyPicks: nextSetting, updatedAt: ctx.now })
      .where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.energy_picks_set',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId: house.id,
        reset: Boolean(input.reset),
        origin: nextSetting?.origin ?? 'suggested',
        gridIn: nextSetting?.picks.gridIn.length ?? 0,
        gridOut: nextSetting?.picks.gridOut.length ?? 0,
        solar: nextSetting?.picks.solar.length ?? 0,
        batteryIn: nextSetting?.picks.batteryIn.length ?? 0,
        batteryOut: nextSetting?.picks.batteryOut.length ?? 0,
        devices: nextSetting?.picks.devices.length ?? 0,
      },
    });

    return { changed: true, setting: nextSetting };
  },
});

export const HOUSE_ENERGY_PICKS_COMMANDS = [houseEnergyPicksSeed, houseEnergyPicksSet];

/**
 * Ensures `houses.energy_picks` has been seeded once if `energy_prefs` on a Home Assistant source maps to at least one
 * capability in this house. Fast-exits with zero writes when picks already exist, no HA prefs map to anything in the
 * rows already loaded, or the box is read-only. Falls back to `null` (so the read uses Home Assistant's settings) if
 * the seed commit fails.
 */
export async function ensureHouseEnergyPicksSeeded(
  services: Services,
  burrowId: string,
  house: Pick<typeof houses.$inferSelect, 'id' | 'energyPicks'>,
  sourceRows: readonly SourceRow[],
  deviceRows: readonly DeviceRow[],
  capRows: readonly CapabilityRow[],
): Promise<HouseEnergyPicksSetting | null> {
  const existing = parseHouseEnergyPicksSetting(house.energyPicks);
  if (existing) return existing;
  if (services.schemaAccess === 'read-only') return null;

  const haSources = toHaEnergyPrefsSources(sourceRows);
  if (!haSources.some((s) => s.energyPrefs !== null)) return null;

  const mapped = mapHaEnergyPrefsToPicks(haSources, toMappableCapabilities(sourceRows, deviceRows, capRows));
  if (!mapped) return null;

  try {
    const actorId = await smartHomePrincipal.ensure(services, burrowId);
    const res = await services.pipeline.commit(houseEnergyPicksSeed, {}, { burrowId, actorId });
    return res.status === 'ok' ? res.result.setting : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Owner Picker Reads & Writes
// ---------------------------------------------------------------------------------------------------------------

type PickerEnergyCandidate = EnergyCapabilityCandidate & {
  sourceName: string;
  engine: SourceRow['engine'];
  sourceEnabled: boolean;
};

interface LoadedEnergyPickerState {
  houseId: string;
  setting: HouseEnergyPicksSetting | null;
  candidates: PickerEnergyCandidate[];
  suggested: ReturnType<typeof suggestEnergyPicks>;
  effectivePicks: HouseEnergyPicksResponse['picks'];
}

function buildEnergyCandidates(
  sourceRows: readonly SourceRow[],
  roomRows: readonly RoomRow[],
  deviceRows: readonly DeviceRow[],
  capRows: readonly CapabilityRow[],
  pickedIds: ReadonlySet<string>,
): PickerEnergyCandidate[] {
  const sourceById = new Map(sourceRows.map((s) => [s.id, s]));
  const roomById = new Map<string, RoomRow>(roomRows.map((r) => [r.id, r]));
  const deviceById = new Map(deviceRows.map((d) => [d.id, d]));

  const candidates: PickerEnergyCandidate[] = [];
  for (const cap of capRows) {
    const dev = deviceById.get(cap.deviceId);
    const src = dev ? sourceById.get(dev.sourceId) : undefined;
    if (!dev || !src) continue;
    // Show enabled sources plus any capability currently picked on a paused source so the owner can see or replace it.
    if (!src.enabled && !pickedIds.has(cap.id)) continue;
    const stat = classifyCapabilityStatKind({
      kind: cap.kind,
      meta: cap.meta,
      sourceTempUnit: src.temperatureUnit,
    });
    if (stat?.statKind !== 'total' || stat.canonicalUnit !== 'kWh') continue;
    const room = dev.roomId ? (roomById.get(dev.roomId) ?? null) : null;
    candidates.push({
      capabilityId: cap.id,
      deviceId: dev.id,
      sourceId: dev.sourceId,
      deviceName: dev.name,
      deviceNameKey: dev.ownerSetName ? null : (dev.nameKey ?? null),
      deviceNameNumber: dev.ownerSetName ? null : (dev.nameNumber ?? null),
      devicePlacement: dev.placement,
      roomId: dev.roomId,
      roomName: room?.name ?? null,
      capName: cap.name,
      capNameKey: cap.meta.nameKey ?? null,
      capPhase: cap.meta.phase ?? null,
      externalId: cap.externalId,
      entityId: cap.entityId,
      originHaSourceId: dev.originHaSourceId ?? null,
      originHaEntityId: cap.originHaEntityId ?? null,
      deviceClass: cap.meta.deviceClass,
      statKind: stat.statKind,
      canonicalUnit: stat.canonicalUnit,
      visibleToViewer: true,
      sourceName: src.name,
      engine: src.engine,
      sourceEnabled: src.enabled,
    });
  }
  return candidates;
}

async function loadEnergyPickerState(services: Services, burrowId: string): Promise<LoadedEnergyPickerState> {
  const [house] = await services.db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');

  const [sourceRows, roomRows, deviceRows, capRows] = await Promise.all([
    services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    services.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), isNull(houseDevices.goneAt))),
    services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
  ]);

  const setting = await ensureHouseEnergyPicksSeeded(
    services,
    burrowId,
    house,
    sourceRows,
    deviceRows,
    capRows,
  );
  const pickedIds = new Set(setting ? allEnergyPickIds(setting.picks) : []);
  const candidates = buildEnergyCandidates(sourceRows, roomRows, deviceRows, capRows, pickedIds);

  const haSources = toHaEnergyPrefsSources(sourceRows);
  const prefsBySource = haPrefsMapFromSources(haSources);
  const suggested = suggestEnergyPicks(candidates, haSources);
  const effectivePicks = setting
    ? energyPicksFromClassified(selectEnergyCapabilities(candidates, prefsBySource, setting))
    : suggested.picks;

  return { houseId: house.id, setting, candidates, suggested, effectivePicks };
}

function toPicksResponse(state: LoadedEnergyPickerState): HouseEnergyPicksResponse {
  return {
    houseId: state.houseId,
    source: state.setting ? state.setting.origin : 'suggested',
    picks: state.effectivePicks,
    suggested: state.suggested.picks,
    hasHaSuggestions: state.suggested.fromHa,
    candidateCount: state.candidates.length,
  };
}

/** `house.energy.picks`: active picks, current suggestions, origin and candidate count (owner only). */
export async function readHouseEnergyPicks(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseEnergyPicksResponse> {
  if (!protocolKnowsHouseEnergyPicks(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const state = await loadEnergyPickerState(services, access.burrow.id);
  return toPicksResponse(state);
}

/** `house.energy.candidates`: paged `kWh` total meters the owner may assign to energy roles (under 48 KiB). */
export async function readHouseEnergyCandidates(
  services: Services,
  access: BurrowAccess,
  query: { filter: HouseEnergyCandidatesFilter; q?: string; cursor?: string; limit: number },
  protocolMinor?: number,
): Promise<HouseEnergyCandidatesResponse> {
  if (!protocolKnowsHouseEnergyPicks(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const offset = parseOffsetCursor(query.cursor);
  const state = await loadEnergyPickerState(services, access.burrow.id);

  const pickedSet = new Set(allEnergyPickIds(state.effectivePicks));
  const search = query.q?.trim().toLowerCase() ?? '';
  const filtered: HouseEnergyCandidate[] = [];
  for (const c of state.candidates) {
    if (query.filter === 'picked' && !pickedSet.has(c.capabilityId)) continue;
    if (search) {
      const hay = `${c.deviceName} ${c.capName} ${c.roomName ?? ''} ${c.sourceName}`.toLowerCase();
      if (!hay.includes(search)) continue;
    }
    filtered.push({
      capabilityId: c.capabilityId,
      deviceId: c.deviceId,
      deviceName: c.deviceName,
      ...(c.deviceNameKey !== undefined ? { deviceNameKey: c.deviceNameKey } : {}),
      ...(c.deviceNameNumber !== undefined ? { deviceNameNumber: c.deviceNameNumber } : {}),
      capName: c.capName,
      ...(c.capNameKey !== undefined ? { capNameKey: c.capNameKey } : {}),
      ...(c.capPhase !== undefined ? { capPhase: c.capPhase } : {}),
      roomId: c.roomId,
      roomName: c.roomName,
      sourceId: c.sourceId,
      sourceName: c.sourceName,
      engine: c.engine,
      sourceEnabled: c.sourceEnabled,
      suggestedRole: energyPickRoleOf(state.suggested.picks, c.capabilityId),
    });
  }

  filtered.sort(
    (a, b) =>
      a.deviceName.localeCompare(b.deviceName) ||
      a.capName.localeCompare(b.capName) ||
      a.capabilityId.localeCompare(b.capabilityId),
  );

  const slice = filtered.slice(offset, offset + query.limit);
  const page: HouseEnergyCandidate[] = [];
  let used = utf8ByteLength(JSON.stringify({ candidates: [], total: filtered.length, nextCursor: '999999' }));
  let truncated = false;
  for (const item of slice) {
    const bytes = utf8ByteLength(JSON.stringify(item)) + (page.length > 0 ? 1 : 0);
    if (page.length > 0 && used + bytes > HOUSE_HISTORY_MAX_BYTES) {
      truncated = true;
      break;
    }
    page.push(item);
    used += bytes;
  }
  const hasMore = truncated || offset + page.length < filtered.length;
  return {
    candidates: page,
    total: filtered.length,
    nextCursor: hasMore ? String(offset + page.length) : null,
  };
}

/** `house.energy.picks.set`: commits the owner's picks or resets to suggestions, returning the updated picks view. */
export async function setHouseEnergyPicks(
  services: Services,
  access: BurrowAccess,
  body: z.infer<typeof HouseEnergyPicksSetBody>,
  protocolMinor?: number,
): Promise<HouseEnergyPicksResponse> {
  if (!protocolKnowsHouseEnergyPicks(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const res = await services.pipeline.commit(houseEnergyPicksSet, body, {
    burrowId: access.burrow.id,
    actorId: access.principal.id,
  });
  if (res.status !== 'ok') throw new ApiError('conflict', res.message);
  return readHouseEnergyPicks(services, access, protocolMinor);
}

// ---------------------------------------------------------------------------------------------------------------
// Switch-Off Check Helper (Stream S1)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Reports every effective energy meter pick for `houseId` that belongs to `sourceIds` (the exact meters
 * `house.energy` would read: stored owner/seeded picks, Home Assistant's `energy_prefs` mapping when not yet stored,
 * or name guesses, including guessed device meters).
 */
export async function houseEnergyPicksOnSources(
  db: Db | Tx,
  houseId: string,
  sourceIds: string | readonly string[],
): Promise<EnergyPickSourceRef[]> {
  const targets = typeof sourceIds === 'string' ? [sourceIds] : [...sourceIds];
  if (targets.length === 0) return [];
  const [house] = await db
    .select({ energyPicks: houses.energyPicks })
    .from(houses)
    .where(eq(houses.id, houseId));
  if (!house) return [];

  const [sourceRows, roomRows, deviceRows, capRows] = await Promise.all([
    db.select().from(houseSources).where(eq(houseSources.houseId, houseId)),
    db.select().from(houseRooms).where(eq(houseRooms.houseId, houseId)),
    db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), isNull(houseDevices.goneAt))),
    db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId)),
  ]);

  const setting = parseHouseEnergyPicksSetting(house.energyPicks);
  const pickedIds = new Set(setting ? allEnergyPickIds(setting.picks) : []);
  const candidates = buildEnergyCandidates(sourceRows, roomRows, deviceRows, capRows, pickedIds);
  const prefsBySource = haPrefsMapFromSources(toHaEnergyPrefsSources(sourceRows));
  const effectivePicks = energyPicksFromClassified(
    selectEnergyCapabilities(candidates, prefsBySource, setting),
  );

  return energyPicksOnSource(
    effectivePicks,
    candidates.map((c) => ({
      id: c.capabilityId,
      deviceId: c.deviceId,
      sourceId: c.sourceId,
      name: c.capName,
      deviceName: c.deviceName,
    })),
    targets,
  );
}
