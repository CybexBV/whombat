/**
 * Whombat House without Home Assistant: one function says what still needs the house's Home Assistant, the owner's
 * list (`house.ha.needs`) shows it, and every way of removing Home Assistant runs it again inside the removal's commit
 * (`house.ha.remove`, `house.rooms.set`'s `removeSourceIds`, deleting the connection in Connections). Home Assistant's
 * own side comes from the saved read (`house_inventories`), so the check still works while Home Assistant is paused or
 * off; Whombat's own side is always read as it is now.
 *
 * Pausing (`house.ha.pause`) switches the source off (`enabled` false, `paused_at`), which stops House's bridge, older
 * connection automations that follow the connection, desk widgets and the connection's own controls, and keeps
 * `house.source_down` quiet; a fresh read is saved first. Removing keeps the devices that never moved, with their
 * history, on a kept source of their own instead of deleting them.
 */
import {
  computeHouseHaNeeds,
  decodeHaNeedsCursor,
  type HaNeeds,
  type HaNeedsImport,
  HOUSE_HA_NEEDS_MAX_LIMIT,
  type HouseHaNeedItem,
  type HouseHaNeedKind,
  type HouseHaNeedsResponse,
  type HouseHaPauseBody,
  type HouseHaPauseResponse,
  type HouseHaRemoveBody,
  type HouseHaRemoveResponse,
  type HouseInventoryDecisionRecord,
  HouseSourceId,
  type HouseTileRef,
  haDeviceDecisionOf,
  haNeedsEntitiesOf,
  houseHaBlockers,
  newId,
  pageHouseHaNeeds,
  safetyKindForCapability,
  utf8ByteLength,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { smartHomeTriggersFor } from '../automations/home-triggers';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  automations,
  automationVersions,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseHaAutomationImports,
  houseHistoryImports,
  houseInventories,
  houseInventoryDecisions,
  houseMoves,
  housePermissions,
  houseRoomScreens,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
  principals,
  screens,
  widgets,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { protocolKnowsHouseSwitchOff, requireHouseOwner } from './access';
import { houseEnergyPicksOnSources } from './energy-picks';
import { adoptedImportIds } from './ha-automations-adopt';
import { haEntitiesLeftBehind, haInventoryKey } from './ha-left-behind';
import { refreshHouseInventory } from './inventory-reads';
import { houseServiceFor } from './service';

type DbLike = Db | Tx;
type SourceRow = typeof houseSources.$inferSelect;

/** Open moves still hold their devices half-way between Home Assistant and Whombat. */
const OPEN_MOVE_STATES = ['prepared', 'switched', 'checked'] as const;
/** History still being copied from Home Assistant. */
const COPYING_STATES = ['pending', 'running'] as const;

// ---------------------------------------------------------------------------------------------------------------
// What the Home Assistant source still serves
// ---------------------------------------------------------------------------------------------------------------

/** What a reference provider gets: the Home Assistant source and what of House still runs on it. */
export interface HaNeedsScope {
  db: DbLike;
  burrowId: string;
  houseId: string;
  source: SourceRow;
  /** Devices still on the Home Assistant source (not gone), by id: their names. */
  haDevices: ReadonlyMap<string, string>;
  /** Capabilities still on the Home Assistant source, by id: their device and entity. */
  haCapabilities: ReadonlyMap<string, { deviceId: string; entityId: string | null }>;
  /** Capabilities on the Home Assistant source whose device (or its integration) the owner leaves behind. */
  droppedCapabilities: ReadonlySet<string>;
}

/**
 * Finds Whombat things that still use the Home Assistant source: each gives the items to list (kind `reference`). A
 * new kind of thing that can point at a Home Assistant device or the connection adds a provider here.
 */
export interface HaReferenceProvider {
  refKind: string;
  find(scope: HaNeedsScope): Promise<HouseHaNeedItem[]>;
}

const ID_TOKEN = /"((?:hdv|hcp)_[A-Za-z0-9_-]{1,80})"/g;

/** The Home Assistant device a stored definition names first (a device id, or a capability's device), else null. */
function firstHaDeviceNamed(value: unknown, scope: HaNeedsScope): string | null {
  const json = JSON.stringify(value ?? null);
  for (const match of json.matchAll(ID_TOKEN)) {
    const id = match[1] as string;
    if (scope.haDevices.has(id)) return id;
    const cap = scope.haCapabilities.get(id);
    if (cap) return cap.deviceId;
  }
  return null;
}

function reference(
  scope: HaNeedsScope,
  refKind: string,
  refId: string,
  name: string,
  deviceId: string | null,
): HouseHaNeedItem {
  const usesName = deviceId ? scope.haDevices.get(deviceId) : undefined;
  return {
    kind: 'reference',
    key: `${refKind}:${refId}`.slice(0, 320),
    name: (name || refKind).slice(0, 160),
    reason: 'uses_ha',
    todo: 'change',
    refKind,
    refId: refId.slice(0, 120),
    ...(usesName ? { usesName: usesName.slice(0, 160) } : {}),
    ...(deviceId ? { deviceId } : {}),
  };
}

/** Automations of any kind: house automations naming its devices, older ones following its connection. */
const automationsProvider: HaReferenceProvider = {
  refKind: 'house_automation',
  async find(scope) {
    const rows = await scope.db
      .select({ id: automations.id, name: automations.name, definition: automationVersions.definition })
      .from(automations)
      .innerJoin(
        automationVersions,
        and(
          eq(automationVersions.automationId, automations.id),
          eq(automationVersions.n, automations.currentVersion),
        ),
      )
      .where(and(eq(automations.burrowId, scope.burrowId), isNull(automations.deletedAt)));
    const out: HouseHaNeedItem[] = [];
    const connectionId = scope.source.connectionId;
    for (const row of rows) {
      const def = row.definition as { house?: unknown } & Record<string, unknown>;
      const device = def.house ? firstHaDeviceNamed(def.house, scope) : null;
      if (device) {
        out.push(reference(scope, 'house_automation', row.id, row.name, device));
        continue;
      }
      if (connectionId && JSON.stringify(def).includes(connectionId)) {
        out.push(reference(scope, 'connection_automation', row.id, row.name, null));
      }
    }
    return out;
  },
};

/** House sequences (scripts brought over or made in Whombat) naming its devices. */
const sequencesProvider: HaReferenceProvider = {
  refKind: 'house_sequence',
  async find(scope) {
    const rows = await scope.db
      .select({ id: houseSequences.id, definition: houseSequences.definition })
      .from(houseSequences)
      .where(eq(houseSequences.houseId, scope.houseId));
    const out: HouseHaNeedItem[] = [];
    for (const row of rows) {
      const device = firstHaDeviceNamed(row.definition.steps, scope);
      if (device) out.push(reference(scope, 'house_sequence', row.id, row.definition.name, device));
    }
    return out;
  },
};

/** Whombat scenes with a step on one of its devices. */
const scenesProvider: HaReferenceProvider = {
  refKind: 'scene',
  async find(scope) {
    const rows = await scope.db
      .select({ id: houseScenes.id, name: houseScenes.name, actions: houseScenes.actions })
      .from(houseScenes)
      .where(eq(houseScenes.houseId, scope.houseId));
    const out: HouseHaNeedItem[] = [];
    for (const row of rows) {
      const hit = row.actions.find(
        (a) => scope.haDevices.has(a.deviceId) || scope.haCapabilities.has(a.capabilityId),
      );
      if (hit) {
        const device = scope.haDevices.has(hit.deviceId)
          ? hit.deviceId
          : (scope.haCapabilities.get(hit.capabilityId)?.deviceId ?? null);
        out.push(reference(scope, 'scene', row.id, row.name, device));
      }
    }
    return out;
  },
};

/** People's For you tiles (their own and the owner's starting picks for a member) on its devices. */
const forYouProvider: HaReferenceProvider = {
  refKind: 'for_you',
  async find(scope) {
    const [own, starting] = await Promise.all([
      scope.db
        .select({ principalId: houseForYou.principalId, tiles: houseForYou.tiles, name: principals.name })
        .from(houseForYou)
        .innerJoin(principals, eq(principals.id, houseForYou.principalId))
        .where(eq(houseForYou.houseId, scope.houseId)),
      scope.db
        .select({
          principalId: housePermissions.principalId,
          tiles: housePermissions.defaultForYou,
          name: principals.name,
        })
        .from(housePermissions)
        .innerJoin(principals, eq(principals.id, housePermissions.principalId))
        .where(eq(housePermissions.houseId, scope.houseId)),
    ]);
    const deviceOf = (tiles: readonly HouseTileRef[]): string | null => {
      for (const t of tiles) {
        if ((t.kind === 'device' || t.kind === 'door') && scope.haDevices.has(t.deviceId)) return t.deviceId;
      }
      return null;
    };
    const out: HouseHaNeedItem[] = [];
    for (const row of own) {
      const device = deviceOf(row.tiles);
      if (device) out.push(reference(scope, 'for_you', row.principalId, row.name, device));
    }
    for (const row of starting) {
      const device = deviceOf(row.tiles);
      if (device) out.push(reference(scope, 'for_you', `start:${row.principalId}`, row.name, device));
    }
    return out;
  },
};

/** The alarm's sensors and sirens on its devices, and the smoke, CO and leak sensors it watches by itself there. */
const alarmProvider: HaReferenceProvider = {
  refKind: 'alarm_sensor',
  async find(scope) {
    const [alarm] = await scope.db
      .select({ config: houseAlarms.config })
      .from(houseAlarms)
      .where(eq(houseAlarms.houseId, scope.houseId));
    if (!alarm) return [];
    const cfg = alarm.config;
    const name = cfg.name || 'Alarm';
    const out: HouseHaNeedItem[] = [];
    const seen = new Set<string>();
    const add = (refKind: 'alarm_sensor' | 'alarm_siren', capabilityId: string) => {
      const cap = scope.haCapabilities.get(capabilityId);
      if (!cap || seen.has(capabilityId)) return;
      seen.add(capabilityId);
      out.push(reference(scope, refKind, capabilityId, name, cap.deviceId));
    };
    for (const s of cfg.sensors) add('alarm_sensor', s.capabilityId);
    for (const s of cfg.sirens) add('alarm_siren', s.capabilityId);
    for (const id of cfg.safetySensors.extraSensorIds) add('alarm_sensor', id);
    const { smoke, carbonMonoxide, waterLeak } = cfg.safetySensors;
    if (cfg.enabled && (smoke || carbonMonoxide || waterLeak) && scope.haCapabilities.size > 0) {
      const excluded = new Set<string>(cfg.safetySensors.excludedSensorIds);
      const caps = await scope.db
        .select({ id: houseCapabilities.id, kind: houseCapabilities.kind, meta: houseCapabilities.meta })
        .from(houseCapabilities)
        .where(
          and(eq(houseCapabilities.houseId, scope.houseId), eq(houseCapabilities.sourceId, scope.source.id)),
        );
      for (const c of caps) {
        if (excluded.has(c.id) || c.kind !== 'binary') continue;
        const kind = safetyKindForCapability({ kind: c.kind, deviceClass: c.meta.deviceClass });
        if (
          (kind === 'smoke' && smoke) ||
          (kind === 'carbon_monoxide' && carbonMonoxide) ||
          (kind === 'water_leak' && waterLeak)
        )
          add('alarm_sensor', c.id);
      }
    }
    return out;
  },
};

/** What the owner picked for Whombat's own Apple Home bridge. */
const appleHomeProvider: HaReferenceProvider = {
  refKind: 'apple_home_pick',
  async find(scope) {
    const [house] = await scope.db
      .select({ appleHome: houses.appleHome })
      .from(houses)
      .where(eq(houses.id, scope.houseId));
    const picks = house?.appleHome?.picks;
    if (!picks) return [];
    const ids = [...new Set([...picks.exposedDeviceIds, ...picks.doors.exposedDeviceIds])];
    return ids
      .filter((id) => scope.haDevices.has(id))
      .map((id) => reference(scope, 'apple_home_pick', id, 'Apple Home', id));
  },
};

/**
 * Room screens showing one of its cameras, and room screens with one of its doors picked (one item per screen, naming
 * the first such door). A screen's scenes are Whombat scenes, counted by the scenes provider; its calendar isn't Home
 * Assistant's.
 */
const roomScreenProvider: HaReferenceProvider = {
  refKind: 'room_screen_camera',
  async find(scope) {
    const rows = await scope.db
      .select({
        id: houseRoomScreens.id,
        name: houseRoomScreens.name,
        camera: houseRoomScreens.cameraDeviceId,
        picks: houseRoomScreens.picks,
      })
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.houseId, scope.houseId));
    const out: HouseHaNeedItem[] = [];
    for (const r of rows) {
      if (r.camera && scope.haDevices.has(r.camera)) {
        out.push(reference(scope, 'room_screen_camera', r.id, r.name, r.camera));
      }
      const door = (r.picks?.doors ?? []).find((id) => scope.haDevices.has(id));
      if (door) out.push(reference(scope, 'room_screen_door', r.id, r.name, door));
    }
    return out;
  },
};

/** Desk screens with a widget of the Home Assistant connection (the person's own and the ones Dusty made alike). */
const deskWidgetsProvider: HaReferenceProvider = {
  refKind: 'desk_widget',
  async find(scope) {
    const connectionId = scope.source.connectionId;
    if (!connectionId) return [];
    // Widgets Dusty made from the connection (on Home or on its page), and the screens that place them or the
    // connection itself.
    const [screenRows, widgetRows] = await Promise.all([
      scope.db
        .select({ id: screens.id, name: screens.name, layout: screens.layout })
        .from(screens)
        .where(eq(screens.burrowId, scope.burrowId)),
      scope.db
        .select({ id: widgets.id, title: widgets.title })
        .from(widgets)
        .where(
          and(
            eq(widgets.burrowId, scope.burrowId),
            or(
              sql`${widgets.source}->>'connectionId' = ${connectionId}`,
              eq(widgets.thingId, `connection:${connectionId}`),
            ),
          ),
        ),
    ]);
    const refs = [`"connection:${connectionId}"`, ...widgetRows.map((w) => `"widget:${w.id}"`)];
    const placing = screenRows.filter((r) => {
      const layout = JSON.stringify(r.layout ?? null);
      return refs.some((ref) => layout.includes(ref));
    });
    return [
      ...widgetRows.map((w) => reference(scope, 'home_widget', w.id, w.title, null)),
      ...placing.map((r) => reference(scope, 'desk_widget', r.id, r.name, null)),
    ];
  },
};

/**
 * Whombat's energy picks (what the owner chose in Energy, or what Whombat picked for them) on meters still on Home
 * Assistant: each is changed in Energy. A meter on a device the owner leaves behind doesn't hold Home Assistant up.
 */
const energyProvider: HaReferenceProvider = {
  refKind: 'energy_prefs',
  async find(scope) {
    const picks = await houseEnergyPicksOnSources(scope.db, scope.houseId, scope.source.id);
    const out: HouseHaNeedItem[] = [];
    const seen = new Set<string>();
    for (const pick of picks) {
      if (seen.has(pick.capabilityId) || scope.droppedCapabilities.has(pick.capabilityId)) continue;
      seen.add(pick.capabilityId);
      const name =
        pick.capabilityName && pick.capabilityName !== pick.deviceName
          ? `${pick.deviceName} · ${pick.capabilityName}`
          : pick.deviceName;
      out.push(reference(scope, 'energy_prefs', pick.capabilityId, name, pick.deviceId));
    }
    return out;
  },
};

const HA_REFERENCE_PROVIDERS: HaReferenceProvider[] = [
  automationsProvider,
  sequencesProvider,
  scenesProvider,
  forYouProvider,
  alarmProvider,
  appleHomeProvider,
  roomScreenProvider,
  deskWidgetsProvider,
  energyProvider,
];

/** Moves not finished and history still copying from this Home Assistant. */
async function openWork(scope: HaNeedsScope): Promise<HouseHaNeedItem[]> {
  const [moves, imports] = await Promise.all([
    scope.db
      .select({ id: houseMoves.id, plan: houseMoves.plan, deviceIds: houseMoves.deviceIds })
      .from(houseMoves)
      .where(
        and(
          eq(houseMoves.houseId, scope.houseId),
          eq(houseMoves.haSourceId, scope.source.id),
          inArray(houseMoves.state, [...OPEN_MOVE_STATES]),
        ),
      ),
    scope.db
      .select({ id: houseHistoryImports.id, deviceId: houseHistoryImports.deviceId, name: houseDevices.name })
      .from(houseHistoryImports)
      .innerJoin(houseDevices, eq(houseDevices.id, houseHistoryImports.deviceId))
      .where(
        and(
          eq(houseHistoryImports.houseId, scope.houseId),
          eq(houseHistoryImports.sourceId, scope.source.id),
          inArray(houseHistoryImports.state, [...COPYING_STATES]),
        ),
      ),
  ]);
  const out: HouseHaNeedItem[] = [];
  for (const m of moves) {
    const first = m.plan[0];
    out.push({
      kind: 'move',
      key: m.id,
      name: (first?.deviceName ?? first?.nativeDeviceName ?? 'Move').slice(0, 160),
      reason: 'open',
      todo: 'finish_move',
      refId: m.id,
      deviceId: (m.deviceIds[0] as string | undefined) ?? null,
    });
  }
  for (const imp of imports) {
    out.push({
      kind: 'history_import',
      key: imp.id,
      name: imp.name.slice(0, 160),
      reason: 'copying',
      todo: 'wait',
      refId: imp.id,
      deviceId: imp.deviceId,
    });
  }
  return out;
}

export interface HaNeedsResult extends HaNeeds {
  readAt: Date | null;
}

/** Everything the check counts, for one Home Assistant source: the saved read and today's Whombat. */
export async function computeHaNeedsFor(
  db: DbLike,
  input: { burrowId: string; houseId: string; source: SourceRow },
): Promise<HaNeedsResult> {
  const { houseId, source } = input;
  const [invRows, decisionRows, devRows, capRows, roomRows, importRows, leftBehind] = await Promise.all([
    db
      .select({ snapshot: houseInventories.snapshot, readAt: houseInventories.readAt })
      .from(houseInventories)
      .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, source.id))),
    db
      .select()
      .from(houseInventoryDecisions)
      .where(
        and(eq(houseInventoryDecisions.houseId, houseId), eq(houseInventoryDecisions.sourceId, source.id)),
      ),
    db
      .select({
        id: houseDevices.id,
        sourceId: houseDevices.sourceId,
        name: houseDevices.name,
        roomId: houseDevices.roomId,
        goneAt: houseDevices.goneAt,
        deviceExternalId: houseDevices.deviceExternalId,
        originHaSourceId: houseDevices.originHaSourceId,
        originHaDeviceId: houseDevices.originHaDeviceId,
      })
      .from(houseDevices)
      .where(eq(houseDevices.houseId, houseId)),
    db
      .select({
        id: houseCapabilities.id,
        deviceId: houseCapabilities.deviceId,
        sourceId: houseCapabilities.sourceId,
        entityId: houseCapabilities.entityId,
        deviceExternalId: houseCapabilities.deviceExternalId,
        originHaEntityId: houseCapabilities.originHaEntityId,
      })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, houseId)),
    db
      .select({ id: houseRooms.id, name: houseRooms.name })
      .from(houseRooms)
      .where(eq(houseRooms.houseId, houseId)),
    db
      .select()
      .from(houseHaAutomationImports)
      .where(
        and(eq(houseHaAutomationImports.houseId, houseId), eq(houseHaAutomationImports.sourceId, source.id)),
      ),
    haEntitiesLeftBehind(db, houseId, source.id),
  ]);

  const roomName = new Map(roomRows.map((r) => [r.id, r.name]));
  const devById = new Map(devRows.map((d) => [d.id, d]));
  const haDevices = new Map<string, string>();
  for (const d of devRows) if (d.sourceId === source.id && d.goneAt === null) haDevices.set(d.id, d.name);
  const haCapabilities = new Map<string, { deviceId: string; entityId: string | null }>();
  for (const c of capRows) {
    const dev = devById.get(c.deviceId);
    if (c.sourceId === source.id && dev && dev.goneAt === null) {
      haCapabilities.set(c.id, { deviceId: c.deviceId, entityId: c.entityId });
    }
  }
  // Entities, one by one: still served by Home Assistant, taken over by another engine, or left behind by a move.
  const entities = haNeedsEntitiesOf({
    sourceId: source.id,
    devices: devRows,
    capabilities: capRows,
    roomNames: roomName,
    leftBehind,
  });

  // What Whombat made of Home Assistant's automations, scripts, scenes and helpers.
  const adopted = await adoptedImportIds(
    db,
    importRows.map((r) => r.id),
  );
  const imports: HaNeedsImport[] = importRows.map((r) => ({
    itemKind: r.itemKind,
    haEntityId: r.haEntityId,
    id: r.id,
    name: r.name,
    adopted: adopted.has(r.id),
    on: r.enabled,
    haOff: !r.haEnabledLastSeen || r.haSwitchedOffAt !== null,
  }));

  const decisions: HouseInventoryDecisionRecord[] = decisionRows.map((d) => ({
    itemKind: d.itemKind,
    itemKey: d.itemKey,
    decision: d.decision,
    note: d.note,
    updatedAt: d.updatedAt.toISOString(),
  }));
  const inv = invRows[0];
  const deviceDecision = haDeviceDecisionOf(inv?.snapshot ?? null, decisions);
  const droppedCapabilities = new Set<string>();
  for (const c of capRows) {
    const dev = devById.get(c.deviceId);
    if (c.sourceId !== source.id || !dev || !c.entityId) continue;
    if (deviceDecision(haInventoryKey(c.deviceExternalId ?? dev.deviceExternalId, c.entityId)) === 'drop')
      droppedCapabilities.add(c.id);
  }

  const scope: HaNeedsScope = {
    db,
    burrowId: input.burrowId,
    houseId,
    source,
    haDevices,
    haCapabilities,
    droppedCapabilities,
  };
  const found = await Promise.all([...HA_REFERENCE_PROVIDERS.map((p) => p.find(scope)), openWork(scope)]);
  const needs = computeHouseHaNeeds({
    snapshot: inv?.snapshot ?? null,
    decisions,
    entities,
    imports,
    others: found.flat(),
  });
  return { ...needs, readAt: inv?.snapshot ? (inv.readAt ?? null) : null };
}

// ---------------------------------------------------------------------------------------------------------------
// Removing Home Assistant
// ---------------------------------------------------------------------------------------------------------------

/**
 * Refuses unless nothing needs this Home Assistant any more, counted inside the removal's commit from the saved read
 * and Whombat as it is now. Throws `ha_not_read` when no read was ever saved, `ha_still_needed` naming the first few
 * things otherwise.
 */
export async function assertHaNotNeeded(tx: Tx, burrowId: string, source: SourceRow): Promise<void> {
  const needs = await computeHaNeedsFor(tx, { burrowId, houseId: source.houseId, source });
  if (needs.readAt === null) {
    throw new ApiError(
      'conflict',
      'Read Home Assistant once while it answers, so Whombat knows what it still does.',
      { details: { code: 'ha_not_read' } },
    );
  }
  if (needs.items.length > 0) {
    const first = needs.items[0] as HouseHaNeedItem;
    throw new ApiError(
      'conflict',
      needs.items.length === 1
        ? `“${first.name}” still needs Home Assistant.`
        : `“${first.name}” and ${needs.items.length - 1} more still need Home Assistant.`,
      {
        details: {
          code: 'ha_still_needed',
          count: needs.items.length,
          blockers: houseHaBlockers(needs.items),
        },
      },
    );
  }
}

/**
 * Removes a Home Assistant source whose check passed. Its devices that never moved (the owner dropped them, or they
 * are gone) are kept, hidden from rooms, on a kept source of their own with their capabilities and history, so the
 * history reader still opens them; the owner removes that later. A moved device's history imports go with the device
 * to its new source, so removing the source deletes nothing that belongs to a moved device. Returns the kept source's
 * id, or null when nothing stayed behind.
 */
export async function retireHaSource(
  ctx: ApplyContext,
  source: SourceRow,
): Promise<{ keptSourceId: string | null; retiredDevices: number }> {
  const tx = ctx.tx;
  const [devices, capabilities, imports] = await Promise.all([
    tx.select({ id: houseDevices.id }).from(houseDevices).where(eq(houseDevices.sourceId, source.id)),
    tx
      .select({ id: houseCapabilities.id })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.sourceId, source.id)),
    tx
      .select({ id: houseHistoryImports.id, deviceSourceId: houseDevices.sourceId })
      .from(houseHistoryImports)
      .innerJoin(houseDevices, eq(houseDevices.id, houseHistoryImports.deviceId))
      .where(eq(houseHistoryImports.sourceId, source.id)),
  ]);

  // Imports of devices that moved away follow their device (none is still copying: the check waits for those).
  for (const imp of imports) {
    if (imp.deviceSourceId === source.id) continue;
    await tx
      .update(houseHistoryImports)
      .set({ sourceId: imp.deviceSourceId, updatedAt: ctx.now })
      .where(eq(houseHistoryImports.id, imp.id));
  }

  let keptSourceId: string | null = null;
  if (devices.length > 0 || capabilities.length > 0) {
    keptSourceId = newId('houseSource');
    await tx.insert(houseSources).values({
      id: keptSourceId,
      houseId: source.houseId,
      burrowId: source.burrowId,
      engine: 'homeassistant',
      connectionId: null,
      name: source.name,
      readOnly: true,
      enabled: false,
      temperatureUnit: source.temperatureUnit,
      weatherEntityId: null,
      discoveredAreas: [],
      excludedEntities: [],
      energyPrefs: null,
      pausedAt: null,
      retiredAt: ctx.now,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    await tx
      .update(houseDevices)
      .set({
        sourceId: keptSourceId,
        hidden: true,
        missingSince: sql`coalesce(${houseDevices.missingSince}, ${ctx.now.toISOString()}::timestamptz)`,
        goneAt: sql`coalesce(${houseDevices.goneAt}, ${ctx.now.toISOString()}::timestamptz)`,
        updatedAt: ctx.now,
      })
      .where(eq(houseDevices.sourceId, source.id));
    await tx
      .update(houseCapabilities)
      .set({ sourceId: keptSourceId, updatedAt: ctx.now })
      .where(eq(houseCapabilities.sourceId, source.id));
    await tx
      .update(houseHistoryImports)
      .set({ sourceId: keptSourceId, updatedAt: ctx.now })
      .where(eq(houseHistoryImports.sourceId, source.id));
  }
  await tx.delete(houseSources).where(eq(houseSources.id, source.id));
  return { keptSourceId, retiredDevices: devices.length };
}

/** After a source was removed or paused: House lets go of it and older automations stop following its connection. */
function afterSourceChanged(ctx: ApplyContext, source: SourceRow, opts: { detach: boolean }): void {
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.after(async () => {
    const svc = houseServiceFor(services);
    if (opts.detach) svc.ha.detachSource(source.id);
    await svc.refreshBurrow(burrowId);
    // The house's own update runs now, so a “not answering” for this source ends at once.
    svc.scheduleUpdate(burrowId);
    const [house] = await services.db
      .select({ id: houses.id, revision: houses.revision })
      .from(houses)
      .where(eq(houses.burrowId, burrowId));
    if (house) svc.emitReset(burrowId, house.revision, house.id);
    await smartHomeTriggersFor(services).tick();
  });
}

/**
 * Removes a Home Assistant source through the full check, keeping its unmoved devices. A kept source (Home Assistant
 * already removed) goes as it is: its devices and their history with it, on the owner's word.
 */
export async function removeHaSourceChecked(
  ctx: ApplyContext,
  source: SourceRow,
  opts: { after?: boolean } = {},
): Promise<{ keptSourceId: string | null; retiredDevices: number }> {
  const after = opts.after ?? true;
  if (source.retiredAt) {
    await ctx.tx.delete(houseSources).where(eq(houseSources.id, source.id));
    if (after) afterSourceChanged(ctx, source, { detach: false });
    return { keptSourceId: null, retiredDevices: 0 };
  }
  await assertHaNotNeeded(ctx.tx, ctx.burrow.id, source);
  const out = await retireHaSource(ctx, source);
  await ctx.emit({
    type: 'house.ha_removed',
    kind: 'System',
    text: null,
    where: 'House',
    payload: {
      houseId: source.houseId,
      sourceId: source.id,
      keptSourceId: out.keptSourceId,
      retiredDevices: out.retiredDevices,
    },
  });
  if (after) afterSourceChanged(ctx, source, { detach: true });
  return out;
}

/**
 * Removing a Home Assistant connection takes the House source on it along, through the same check as removing it in
 * House; refused while anything still needs it.
 */
export async function removeHouseHaSourcesOfConnection(
  ctx: ApplyContext,
  connectionId: string,
): Promise<void> {
  const rows = await ctx.tx
    .select()
    .from(houseSources)
    .where(
      and(
        eq(houseSources.burrowId, ctx.burrow.id),
        eq(houseSources.connectionId, connectionId),
        eq(houseSources.engine, 'homeassistant'),
        isNull(houseSources.retiredAt),
      ),
    );
  for (const source of rows) {
    await removeHaSourceChecked(ctx, source);
    await bumpHouseRevision(ctx, source.houseId);
  }
}

async function bumpHouseRevision(ctx: ApplyContext, houseId: string): Promise<void> {
  await ctx.tx
    .update(houses)
    .set({ revision: sql`${houses.revision} + 1`, updatedAt: ctx.now })
    .where(eq(houses.id, houseId));
}

async function requireOwnerActor(ctx: ApplyContext): Promise<void> {
  const owner = await thePerson(ctx.tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id) {
    throw ownerOnlyError('Only the owner of this Whombat can do this with Home Assistant.');
  }
}

async function haSourceInTx(tx: Tx, burrowId: string, sourceId: string): Promise<SourceRow> {
  const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');
  const [src] = await tx
    .select()
    .from(houseSources)
    .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
  if (src?.engine !== 'homeassistant') throw notFound('Home Assistant source');
  return src;
}

export const houseHaRemove = defineCommand({
  name: 'house.ha.remove',
  schema: z.object({ sourceId: HouseSourceId }),
  async apply(tx, ctx, input): Promise<HouseHaRemoveResponse> {
    await requireOwnerActor(ctx);
    const source = await haSourceInTx(tx, ctx.burrow.id, input.sourceId);
    const out = await removeHaSourceChecked(ctx, source);
    await bumpHouseRevision(ctx, source.houseId);
    return { removedSourceId: source.id, retiredDevices: out.retiredDevices, keptSourceId: out.keptSourceId };
  },
});

/** Pauses or resumes a Home Assistant source: switched off and marked, or switched on again. */
export const houseHaSetPaused = defineCommand({
  name: 'house.ha.set_paused',
  schema: z.object({ sourceId: HouseSourceId, paused: z.boolean() }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(ctx);
    const source = await haSourceInTx(tx, ctx.burrow.id, input.sourceId);
    if (source.retiredAt) throw notFound('Home Assistant source');
    const pausedAt = input.paused ? (source.pausedAt ?? ctx.now) : null;
    await tx
      .update(houseSources)
      .set({ enabled: !input.paused, pausedAt, updatedAt: ctx.now })
      .where(eq(houseSources.id, source.id));
    await ctx.emit({
      type: input.paused ? 'house.ha_paused' : 'house.ha_resumed',
      kind: 'System',
      text: input.paused ? `Paused ${source.name} in House` : `Resumed ${source.name} in House`,
      where: 'House',
      payload: { houseId: source.houseId, sourceId: source.id },
    });
    await bumpHouseRevision(ctx, source.houseId);
    afterSourceChanged(ctx, source, { detach: input.paused });
    return { sourceId: source.id, paused: input.paused, pausedAt: pausedAt ? pausedAt.toISOString() : null };
  },
});

export const HOUSE_SWITCH_OFF_COMMANDS = [houseHaRemove, houseHaSetPaused];

// ---------------------------------------------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------------------------------------------

/** The house and its Home Assistant source (the asked one, else the first), paused or not, never a kept one. */
async function ownerHaSource(
  services: Services,
  access: BurrowAccess,
  sourceId: string | undefined,
): Promise<{ houseId: string; source: SourceRow }> {
  await requireHouseOwner(services.db, access);
  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  const rows = await services.db
    .select()
    .from(houseSources)
    .where(
      and(
        eq(houseSources.houseId, house.id),
        eq(houseSources.engine, 'homeassistant'),
        isNull(houseSources.retiredAt),
      ),
    );
  rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const source = sourceId ? rows.find((r) => r.id === sourceId) : rows[0];
  if (!source) {
    if (sourceId) throw notFound('Home Assistant source');
    throw new ApiError('bad_request', 'This house has no Home Assistant source.', {
      details: { code: 'no_ha_source' },
    });
  }
  return { houseId: house.id, source };
}

export async function readHouseHaNeeds(
  services: Services,
  access: BurrowAccess,
  query: { sourceId?: string; kind?: HouseHaNeedKind; cursor?: string; limit?: number },
  protocolMinor?: number,
): Promise<HouseHaNeedsResponse> {
  if (!protocolKnowsHouseSwitchOff(protocolMinor)) throw notFound('Home Assistant check');
  const offset = decodeHaNeedsCursor(query.cursor);
  if (offset === null) {
    throw new ApiError('bad_request', 'Invalid page cursor.', { details: { code: 'invalid_cursor' } });
  }
  const { houseId, source } = await ownerHaSource(services, access, query.sourceId);
  const needs = await computeHaNeedsFor(services.db, { burrowId: access.burrow.id, houseId, source });
  const head = {
    houseId,
    sourceId: source.id,
    name: source.name,
    connectionId: source.connectionId,
    paused: source.pausedAt !== null,
    pausedAt: source.pausedAt ? source.pausedAt.toISOString() : null,
    readAt: needs.readAt ? needs.readAt.toISOString() : null,
    ready: needs.readAt !== null && needs.items.length === 0,
    totals: needs.totals,
  };
  const page = pageHouseHaNeeds(needs.items, {
    kind: query.kind ?? null,
    offset,
    limit: Math.min(query.limit ?? HOUSE_HA_NEEDS_MAX_LIMIT, HOUSE_HA_NEEDS_MAX_LIMIT),
    envelopeBytes: utf8ByteLength(JSON.stringify(head)) + 64,
  });
  return { ...head, items: page.items, nextCursor: page.nextCursor, total: page.total };
}

/** How a pause saves its fresh read first; tests put a stand-in here. */
type ReadBeforePause = (
  services: Services,
  access: BurrowAccess,
  sourceId: string,
  protocolMinor?: number,
) => Promise<unknown>;

let readBeforePause: ReadBeforePause = (services, access, sourceId, protocolMinor) =>
  refreshHouseInventory(services, access, { sourceId }, protocolMinor);

/** Tests only: what a pause runs to save its read (null: the real Home Assistant read). */
export function setHaReadBeforePauseForTest(fn: ReadBeforePause | null): void {
  readBeforePause = fn ?? ((s, a, id, m) => refreshHouseInventory(s, a, { sourceId: id }, m));
}

export async function setHouseHaPaused(
  services: Services,
  access: BurrowAccess,
  body: HouseHaPauseBody,
  protocolMinor?: number,
): Promise<HouseHaPauseResponse> {
  if (!protocolKnowsHouseSwitchOff(protocolMinor)) throw notFound('Home Assistant check');
  const { houseId, source } = await ownerHaSource(services, access, body.sourceId);
  if (body.paused && source.pausedAt === null) {
    // The removal check counts from this read later, while Home Assistant is paused or off. When Home Assistant
    // doesn't answer now, the read saved before stands; with none saved, it can't be paused yet.
    try {
      await readBeforePause(services, access, source.id, protocolMinor);
    } catch (err) {
      const [saved] = await services.db
        .select({ readAt: houseInventories.readAt })
        .from(houseInventories)
        .where(
          and(
            eq(houseInventories.houseId, houseId),
            eq(houseInventories.sourceId, source.id),
            isNotNull(houseInventories.snapshot),
          ),
        );
      if (!saved) throw err;
    }
  }
  const res = ok(
    await services.pipeline.commit(
      houseHaSetPaused,
      { sourceId: source.id, paused: body.paused },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  const [inv] = await services.db
    .select({ readAt: houseInventories.readAt, snapshot: houseInventories.snapshot })
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, source.id)));
  return {
    sourceId: res.sourceId,
    paused: res.paused,
    pausedAt: res.pausedAt,
    readAt: inv?.snapshot && inv.readAt ? inv.readAt.toISOString() : null,
  };
}

export async function removeHouseHa(
  services: Services,
  access: BurrowAccess,
  body: HouseHaRemoveBody,
  protocolMinor?: number,
): Promise<HouseHaRemoveResponse> {
  if (!protocolKnowsHouseSwitchOff(protocolMinor)) throw notFound('Home Assistant check');
  await requireHouseOwner(services.db, access);
  return ok(
    await services.pipeline.commit(
      houseHaRemove,
      { sourceId: body.sourceId },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
}
