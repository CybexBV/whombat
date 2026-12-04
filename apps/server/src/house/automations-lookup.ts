/**
 * What house automations are checked and placed against: the burrow's house devices and capabilities as the pure
 * allowlist and placement rules see them, the native mappings the house service needs, helpers, sequences, presence and
 * the server engine's own kept timers.
 */
import {
  type AutomationDefinition,
  alarmRuntimeToCapabilityState,
  checkHouseAutomationAllowed,
  classifyCapability,
  decideHouseAutomationPlacement,
  decodeNativeCapabilityId,
  effectivePresenceStatus,
  HOUSE_ALLOWLIST_REFUSAL_CODES,
  type HouseAllowlistLookup,
  type HouseAllowlistRefusalCode,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationProgram,
  type HouseAutomationRunnerKind,
  type HouseAutomationSpot,
  type HouseCapabilityState,
  type HouseClimateLimits,
  type HouseHelperDefinition,
  type HouseHelperState,
  type HousePlacementLookup,
  type HousePlacementReasonCode,
  type HousePresenceState,
  type HouseSceneDefinition,
  type HouseSequenceDefinition,
  type HouseServiceCapabilityMapping,
  type HouseTempUnit,
  houseSceneToDefinition,
} from '@whombat/core';
import { eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  burrows,
  catalogConnections,
  houseAlarms,
  houseAutomationState,
  houseCapabilities,
  houseDevices,
  houseHelpers,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
} from '../db/schema/index';
import { placeOfBurrow } from '../place/store';
import type { Services } from '../services';
import { alarmRuntimeOfRow } from './alarm-runtime';
import { loadHousePeoplePresence } from './presence';
import { houseServiceFor } from './service';

export interface ResolvedHouseCapability {
  info: HouseAutomationCapabilityInfo;
  sourceId: string;
  connectionId: string | null;
  nativeInstanceId: string | null;
  externalId: string;
  entityId: string | null;
  liveState: HouseCapabilityState | null;
  /** Whombat's own alarm: the server's alarm runs what an automation asks of it, not a source's engine. */
  ownAlarm?: true;
  /** Read-only only because its connection is set to Look only: the owner can change that in Settings. */
  lookOnly?: true;
}

export interface HouseAutomationCatalog {
  houseId: string;
  burrowId: string;
  houseClimateLimits: HouseClimateLimits | null;
  houseTempUnit: HouseTempUnit;
  presence: Record<string, HousePresenceState>;
  /** When presence (or the engines' other kept state) last changed: a newer copy of presence never loses to this one. */
  presenceVersion: number;
  alarmFiringStartedAtMs: number | null;
  scheduleAnchors: Record<string, number>;
  lastActiveAtMs: number | null;
  capabilities: Map<string, ResolvedHouseCapability>;
  nativeMappings: HouseServiceCapabilityMapping[];
  helpers: Map<string, { definition: HouseHelperDefinition; state: HouseHelperState }>;
  sequences: Map<string, HouseSequenceDefinition>;
  scenes: Map<string, HouseSceneDefinition>;
  lookup: HouseAllowlistLookup & HousePlacementLookup;
}

/**
 * The house's spot for sun times: the box's own place and time zone, so the person sets it once for Whombat and the
 * house follows. Null until the box has a place.
 */
export async function houseSpotOf(db: Db | Tx, burrowId: string): Promise<HouseAutomationSpot | null> {
  const [b] = await db
    .select({ place: burrows.place, timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  if (!b) return null;
  const place = placeOfBurrow(b);
  return place ? { lat: place.lat, lon: place.lon, timeZone: b.timeZone } : null;
}

/** The burrow's IANA time zone (always available even before a geographic place is set). */
export async function houseTimeZoneOf(db: Db | Tx, burrowId: string): Promise<string> {
  const [b] = await db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId));
  return b?.timeZone || 'UTC';
}

/** The key of a capability in `HouseAutomationCatalog.capabilities`. */
export function capKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}\0${capabilityId}`;
}

/** Loads a burrow's house capabilities, helpers, sequences, presence and live states; null without a house. */
export async function loadHouseAutomationCatalog(
  db: Db | Tx,
  services: Services,
  burrowId: string,
): Promise<HouseAutomationCatalog | null> {
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;

  const [
    sources,
    roomRows,
    deviceRows,
    capRows,
    helperRows,
    sequenceRows,
    sceneRows,
    stateRows,
    alarmRows,
    peoplePresence,
  ] = await Promise.all([
    db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id)),
    db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    db.select().from(houseHelpers).where(eq(houseHelpers.houseId, house.id)),
    db.select().from(houseSequences).where(eq(houseSequences.houseId, house.id)),
    db.select().from(houseScenes).where(eq(houseScenes.houseId, house.id)),
    db.select().from(houseAutomationState).where(eq(houseAutomationState.houseId, house.id)),
    db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id)),
    loadHousePeoplePresence(db, burrowId, house.id),
  ]);

  // A connection set to Look only changes nothing: its devices are only read, so no automation counts on acting there.
  const connectionIds = sources.flatMap((s) => (s.connectionId ? [s.connectionId] : []));
  const lookOnly = new Set(
    connectionIds.length === 0
      ? []
      : (
          await db
            .select({ id: catalogConnections.id, access: catalogConnections.access })
            .from(catalogConnections)
            .where(inArray(catalogConnections.id, connectionIds))
        )
          .filter((c) => c.access === 'read')
          .map((c) => c.id),
  );
  const svc = houseServiceFor(services);
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const roomById = new Map(roomRows.map((r) => [r.id, r]));
  const deviceById = new Map(deviceRows.map((d) => [d.id, d]));
  const capabilities = new Map<string, ResolvedHouseCapability>();
  const nativeMappings: HouseServiceCapabilityMapping[] = [];
  // While Whombat's alarm runs as a trial, the Home Assistant panels it stands in for are on trial with it: the old
  // alarm sounds its own sirens, so its firing never lets an automation here sound one as well.
  const alarmConfig = alarmRows[0]?.config;
  const trialPanels = new Set(
    alarmConfig?.enabled && alarmConfig.trial
      ? (alarmConfig.haPanels ?? []).map((p) => `${p.sourceId}\0${p.entityId}`)
      : [],
  );

  for (const cap of capRows) {
    const dev = deviceById.get(cap.deviceId);
    if (!dev || dev.goneAt !== null) continue;
    const src = sourceById.get(dev.sourceId);
    if (!src?.enabled) continue;

    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    const engine = svc.engineFor(dev.engine);
    const live = engine?.stateOf(src.id, {
      externalId: cap.externalId,
      entityId: cap.entityId,
      kind: cap.kind,
      meta: cap.meta,
    });

    const viaLookOnly = src.connectionId !== null && lookOnly.has(src.connectionId);
    const classification = classifyCapability({
      kind: cap.kind,
      engine: dev.engine,
      placement: dev.placement,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      entityDeviceClass: cap.meta.deviceClass,
      doorKind: cap.meta.doorKind,
      haDomain: cap.meta.haDomain,
      name: cap.name,
      entityId: cap.entityId,
      roomName,
      readOnly: cap.readOnly || src.readOnly || viaLookOnly,
      needsCode: cap.meta.needsCode,
      entityCategory: cap.meta.entityCategory,
    });

    const meta = {
      ...cap.meta,
      doorKind: classification.doorKind,
      isContact: classification.isContact,
      pairedContactId: cap.pairedContactId ?? cap.meta.pairedContactId ?? null,
      ...(cap.kind === 'alarm' && trialPanels.has(`${src.id}\0${cap.entityId?.toLowerCase()}`)
        ? { alarmTrial: true }
        : {}),
    };

    const metaExtra = cap.meta as Record<string, unknown>;
    const wateringMaxRunSeconds =
      typeof metaExtra.wateringMaxRunSeconds === 'number' && metaExtra.wateringMaxRunSeconds > 0
        ? Math.floor(metaExtra.wateringMaxRunSeconds)
        : undefined;
    const isWateringValve =
      cap.kind === 'valve' &&
      (metaExtra.isWateringValve === true ||
        cap.meta.deviceClass?.toLowerCase() === 'watering' ||
        cap.meta.deviceClass?.toLowerCase() === 'irrigation');
    const isSiren =
      metaExtra.isSiren === true ||
      cap.meta.haDomain?.toLowerCase() === 'siren' ||
      cap.meta.deviceClass?.toLowerCase() === 'siren';

    const info: HouseAutomationCapabilityInfo = {
      deviceId: dev.id,
      capabilityId: cap.id,
      deviceName: dev.name,
      capabilityName: cap.name,
      roomName,
      entityId: cap.entityId,
      engine: dev.engine,
      placement: dev.placement,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      available: !cap.ambiguous && cap.missingSince === null && dev.missingSince === null,
      readOnly: classification.readOnly,
      kind: cap.kind,
      seenWith: classification.seenWith,
      actedWith: classification.actedWith,
      meta,
      ...(isWateringValve ? { isWateringValve: true } : {}),
      ...(wateringMaxRunSeconds !== undefined ? { wateringMaxRunSeconds } : {}),
      ...(metaExtra.deviceEnforcesTimeLimit === true ? { deviceEnforcesTimeLimit: true } : {}),
      ...(isSiren ? { isSiren: true } : {}),
      deviceClimateLimits: dev.climateLimits ?? null,
      sourceTempUnit: src.temperatureUnit,
    };

    const resolved: ResolvedHouseCapability = {
      info,
      sourceId: src.id,
      connectionId: src.connectionId,
      nativeInstanceId: src.nativeInstanceId,
      externalId: cap.externalId,
      entityId: cap.entityId,
      liveState: live?.state ?? null,
      ...(viaLookOnly && !cap.readOnly && !src.readOnly ? { lookOnly: true as const } : {}),
    };
    capabilities.set(capKey(dev.id, cap.id), resolved);

    if (dev.engine === 'native' && src.nativeInstanceId) {
      const decoded = decodeNativeCapabilityId(cap.externalId);
      if (decoded) {
        nativeMappings.push({
          instanceId: src.nativeInstanceId,
          deviceKey: decoded.deviceKey,
          capabilityKey: decoded.capabilityKey,
          info,
        });
      }
    }
  }

  const ownAlarm = alarmRows[0]
    ? ownAlarmCapability(alarmRows[0], svc.alarm.runtimeStateFor(burrowId))
    : null;
  if (ownAlarm) capabilities.set(capKey(ownAlarm.info.deviceId, ownAlarm.info.capabilityId), ownAlarm);

  const helpers = new Map(helperRows.map((h) => [h.id, { definition: h.definition, state: h.state }]));
  const sequences = new Map(sequenceRows.map((s) => [s.id, s.definition]));
  const scenes = new Map(sceneRows.map((s) => [s.id, houseSceneToDefinition(s)]));
  const st = stateRows[0];
  const presence: Record<string, HousePresenceState> = { ...(st?.presence ?? {}) };
  const now = services.clock();
  for (const entry of peoplePresence) {
    if (!entry.sharing || entry.principalId in presence) continue;
    const eff = effectivePresenceStatus(entry, now).status;
    if (eff !== 'not_sharing') presence[entry.principalId] = eff;
  }

  const lookup: HouseAllowlistLookup & HousePlacementLookup = {
    getCapability: (deviceId, capabilityId) => capabilities.get(capKey(deviceId, capabilityId))?.info,
    getScene: (sceneId) => scenes.get(sceneId),
    getSequence: (sequenceId) => sequences.get(sequenceId),
    getHelper: (helperId) => helpers.get(helperId)?.definition,
    houseClimateLimits: house.climateLimits ?? null,
    houseTempUnit: house.temperatureUnit,
    houseServiceAvailable: svc.native.isConfigured,
  };

  return {
    houseId: house.id,
    burrowId: house.burrowId,
    houseClimateLimits: house.climateLimits ?? null,
    houseTempUnit: house.temperatureUnit,
    presence,
    presenceVersion: st?.updatedAt.getTime() ?? 0,
    alarmFiringStartedAtMs: st?.alarmFiringStartedAtMs ?? null,
    scheduleAnchors: st?.scheduleAnchors ?? {},
    lastActiveAtMs: st?.lastActiveAtMs ?? null,
    capabilities,
    nativeMappings,
    helpers,
    sequences,
    scenes,
    lookup,
  };
}

/**
 * Whombat's own alarm as automations see it, while it is switched on: the same built-in capability people see. The
 * server runs it (`isWhombatAlarm` places an automation that uses it there), with the running alarm's state or, before
 * it runs, the stored one.
 */
function ownAlarmCapability(
  row: typeof houseAlarms.$inferSelect,
  running: ReturnType<typeof alarmRuntimeOfRow> | null,
): ResolvedHouseCapability | null {
  if (!row.config.enabled) return null;
  return {
    info: {
      deviceId: row.deviceId,
      capabilityId: row.capabilityId,
      deviceName: row.config.name,
      capabilityName: row.config.name,
      roomName: null,
      entityId: null,
      engine: 'native',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: true,
      available: true,
      readOnly: false,
      kind: 'alarm',
      seenWith: 'doors',
      actedWith: 'doors',
      meta: {
        deviceClass: 'alarm',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: 'alarm',
        needsCode: false,
        supportsArmNight: true,
        isWhombatAlarm: true,
        ...(row.config.trial ? { alarmTrial: true } : {}),
      },
      deviceClimateLimits: null,
    },
    sourceId: row.sourceId,
    connectionId: null,
    nativeInstanceId: null,
    externalId: 'whombat:alarm',
    entityId: null,
    liveState: alarmRuntimeToCapabilityState(running ?? alarmRuntimeOfRow(row)),
    ownAlarm: true,
  };
}

/** Plain-English explanation of an allowlist refusal code for save/draft/plan feedback. */
export function allowlistRefusalText(code: HouseAllowlistRefusalCode): string {
  switch (code) {
    case 'capability_not_found':
      return 'That house device or capability does not exist in this House.';
    case 'read_only_capability':
      return 'That capability is read-only and cannot be acted on by an automation.';
    case 'owner_only_capability':
      return 'That device is owner-only or unplaced, so automations cannot act on it.';
    case 'door_not_allowed':
      return 'Doors, gates, and garages cannot be opened or closed by an automation.';
    case 'unlock_not_allowed':
      return 'Automations can lock locks, never unlock them.';
    case 'disarm_not_allowed':
      return 'Automations can arm the alarm, never disarm it.';
    case 'needs_code':
      return 'A lock or alarm that requires a code cannot be controlled by an automation.';
    case 'switch_unmarked':
      return 'That switch must be marked as an everyday device in House settings before an automation can switch it.';
    case 'cover_unmarked':
      return 'That cover must be marked as an everyday blind or shade in House settings before an automation can move it.';
    case 'button_not_allowed':
      return 'Buttons cannot be pressed by an automation because their effect cannot be verified.';
    case 'ha_scene_or_script_not_allowed':
      return 'Home Assistant scenes and scripts cannot be called from an automation; name the Whombat devices instead.';
    case 'valve_not_watering':
      return 'Only valves marked as watering valves can be opened by an automation.';
    case 'watering_limit_not_set':
      return 'Set a watering time limit on that valve before an automation can open it.';
    case 'watering_duration_required':
      return 'Opening a watering valve requires a run duration.';
    case 'watering_duration_exceeds_limit':
      return 'That watering duration is longer than the valve’s allowed maximum.';
    case 'siren_requires_alarm_trigger':
      return 'A siren can only sound in an automation triggered exclusively by the alarm firing.';
    case 'siren_duration_exceeds_limit':
      return 'A siren can run for at most 5 minutes.';
    case 'climate_mode_not_allowed':
      return 'That thermostat mode is not allowed in an automation.';
    case 'climate_out_of_limits':
    case 'climate_out_of_range':
      return 'That target temperature is outside the allowed limits.';
    case 'scene_not_found':
      return 'That house scene does not exist.';
    case 'sequence_not_found':
      return 'That house sequence does not exist.';
    case 'sequence_cycle':
      return 'House sequences cannot call themselves in a loop.';
    case 'sequence_depth_exceeded':
      return 'House sequences cannot be nested more than 5 levels deep.';
    case 'expanded_steps_exceeded':
      return 'That house automation expands to more than 500 steps.';
    case 'helper_not_found':
      return 'That house helper does not exist.';
    case 'helper_action_mismatch':
      return 'That helper operation does not match the helper’s kind.';
    case 'helper_out_of_range':
      return 'That value is outside the helper’s allowed range.';
    default:
      return `That house action is not allowed (${code}).`;
  }
}

export type PlacedHouseProgram =
  | { ok: true; runner: HouseAutomationRunnerKind; reasons: HousePlacementReasonCode[] }
  | { ok: false; problem: string; code: string };

/**
 * A refusal by the house's safety rules (a device made read-only, marked a door or owner-only, a limit gone), which
 * switches a running automation off. Something missing for now (a device being set up again) doesn't.
 */
export function refusedBySafetyRules(placed: PlacedHouseProgram): boolean {
  return (
    !placed.ok &&
    (HOUSE_ALLOWLIST_REFUSAL_CODES as readonly string[]).includes(placed.code) &&
    !placed.code.endsWith('_not_found')
  );
}

/** Whether a program may run in this house (the allowlist) and which engine runs it (placement). */
export function placeHouseProgram(
  program: HouseAutomationProgram,
  catalog: HouseAutomationCatalog,
): PlacedHouseProgram {
  const allowed = checkHouseAutomationAllowed(program, catalog.lookup);
  if (!allowed.allowed) return { ok: false, problem: allowlistRefusalText(allowed.code), code: allowed.code };
  // Its server-only parts are foreign steps of the program: the program alone says where it runs.
  const placement = decideHouseAutomationPlacement({ program, lookup: catalog.lookup, serverFeatures: {} });
  if (!placement.ok)
    return { ok: false, problem: placementRefusalText(placement.code), code: placement.code };
  return { ok: true, runner: placement.runner, reasons: placement.reasons };
}

function placementRefusalText(code: string): string {
  switch (code) {
    case 'unknown_capability':
      return 'That house device or capability does not exist in this House.';
    case 'unknown_scene':
      return 'That house scene does not exist.';
    case 'unknown_sequence':
      return 'That house sequence does not exist.';
    case 'sequence_cycle':
      return 'House sequences cannot call themselves in a loop.';
    case 'sequence_depth_exceeded':
      return 'House sequences cannot be nested more than 5 levels deep.';
    case 'expanded_steps_exceeded':
      return 'That house automation expands to more than 500 steps.';
    default:
      return `That house automation can’t be placed (${code}).`;
  }
}

export interface CheckedHouseAutomation {
  ok: true;
  houseId: string;
  runner: HouseAutomationRunnerKind;
  reasons: HousePlacementReasonCode[];
}

/** A house automation's definition checked at save, draft or publish time: allowed here, and where it would run. */
export async function checkHouseAutomationDefinition(
  db: Db | Tx,
  services: Services,
  burrowId: string,
  def: AutomationDefinition,
): Promise<CheckedHouseAutomation | { ok: false; problems: string[] }> {
  if (!def.house) return { ok: false, problems: ['house: a house automation needs its program.'] };
  const catalog = await loadHouseAutomationCatalog(db, services, burrowId);
  if (!catalog) return { ok: false, problems: ['Set up House first, then make a house automation.'] };
  const placed = placeHouseProgram(def.house, catalog);
  if (!placed.ok) return { ok: false, problems: [placed.problem] };
  return { ok: true, houseId: catalog.houseId, runner: placed.runner, reasons: placed.reasons };
}
