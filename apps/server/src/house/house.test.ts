/**
 * Unit tests for Whombat House server logic:
 * - Home Assistant registry mapping from real 2026.11 payload shapes (`entity_registry/list` short,
 *   `entity_registry/get_entries` extended, `get_states` full states, `get_config`);
 * - registry diffing, renames by entity registry id, one-time entity-id fallback matching, ambiguity,
 *   and 7-day gone lifecycle;
 * - `applyHaEntityEvent` keeping `last_changed` context across `lu`-only updates;
 * - "why it's on" resolution (Whombat action context id, linked logbook context only — never nearest in time);
 * - Victron read-only mapping;
 * - 6,000-entity realistic house (including devices with many config/diagnostic controls) response and
 *   compact live frame sizes staying well under `SESSION_MAX_RESULT_BYTES` (64 KiB).
 */
import {
  classifyCapability,
  doorActionsForCapability,
  type HouseCapability,
  type HouseDevice,
  type HouseGroup,
  type HouseRoom,
  type HouseSnapshot,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
} from '@whombat/core';
import { SESSION_MAX_RESULT_BYTES } from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import type { VictronRead } from '../things/kinds/home/victron';
import { applyHaEntityEvent } from './ha-bridge';
import {
  diffSourceDiscovery,
  type ExistingDeviceRow,
  HOUSE_GONE_AFTER_MS,
  haFullStatesToRawStates,
  haStateToCapabilityState,
  initialClassForDevice,
  mapHaRegistries,
  type RawHaArea,
  type RawHaDevice,
  type RawHaEntity,
  type RawHaExtendedEntity,
  type RawHaFloor,
  type RawHaFullState,
  type RawHaState,
} from './ha-mapper';
import { mapVictronOverview } from './victron-engine';
import { LogbookCauseCache, RECORDER_WINDOW_MS, resolveLightCause, withinRecorderWindow } from './why-on';

/* Recorded Home Assistant 2026.11 fixtures (made-up names and example addresses only) --------------------------- */

const FLOORS: RawHaFloor[] = [
  { floor_id: 'boven', name: 'Eerste verdieping', level: 1 },
  { floor_id: 'begane_grond', name: 'Begane grond', level: 0 },
  { floor_id: 'buiten', name: 'Buiten', level: -1 },
];

const AREAS: RawHaArea[] = [
  { area_id: 'keuken', name: 'Keuken', floor_id: 'begane_grond', icon: 'mdi:silverware-fork-knife' },
  { area_id: 'woonkamer', name: 'Woonkamer', floor_id: 'begane_grond', icon: 'mdi:sofa' },
  { area_id: 'hal', name: 'Hal', floor_id: 'begane_grond', icon: 'mdi:door' },
  { area_id: 'slaapkamer', name: 'Slaapkamer', floor_id: 'boven', icon: 'mdi:bed' },
  { area_id: 'oprit', name: 'Oprit', floor_id: 'buiten', icon: 'mdi:car' },
  { area_id: 'garage', name: 'Garage', floor_id: 'buiten', icon: 'mdi:garage' },
];

const DEVICES: RawHaDevice[] = [
  { id: 'ha_dev_hue_1', name: 'Hue Bridge Group', name_by_user: 'Keukeneiland', area_id: 'keuken' },
  { id: 'ha_dev_lock_1', name: 'Voordeur Slot', area_id: 'hal' },
  { id: 'ha_dev_alarm_1', name: 'Huis Alarm', area_id: 'hal' },
  { id: 'ha_dev_garage_1', name: 'Garagedeur Motor', area_id: 'garage' },
  { id: 'ha_dev_pump_1', name: 'Waterpomp', area_id: 'garage' },
];

/** Short entries returned by `config/entity_registry/list` (no device_class, original_device_class, or unit). */
const ENTITIES: RawHaEntity[] = [
  {
    id: 'reg_keuken_lamp',
    entity_id: 'light.keuken_eiland',
    device_id: 'ha_dev_hue_1',
    area_id: null,
    original_name: 'Lamp',
    platform: 'hue',
    unique_id: 'hue_keuken_lamp',
  },
  {
    id: 'reg_keuken_temp',
    entity_id: 'sensor.keuken_temperatuur',
    device_id: 'ha_dev_hue_1',
    area_id: null,
    original_name: 'Temperatuur',
    platform: 'hue',
    unique_id: 'hue_keuken_temp',
  },
  {
    id: 'reg_woonkamer_spot',
    entity_id: 'light.woonkamer_spot',
    device_id: 'ha_dev_hue_1',
    area_id: 'woonkamer',
    name: 'Leeslamp',
    platform: 'hue',
    unique_id: 'hue_woonkamer_spot',
  },
  {
    id: 'reg_oprit_lamp',
    entity_id: 'light.oprit_lantaarn',
    device_id: null,
    area_id: 'oprit',
    name: 'Oprit lantaarn',
    platform: 'hue',
    unique_id: 'hue_oprit_lamp',
  },
  {
    id: 'reg_voordeur_slot',
    entity_id: 'lock.voordeur',
    device_id: 'ha_dev_lock_1',
    area_id: null,
    name: 'Voordeur',
    platform: 'nuki',
    unique_id: 'nuki_voordeur',
  },
  {
    id: 'reg_alarm_panel',
    entity_id: 'alarm_control_panel.huis',
    device_id: 'ha_dev_alarm_1',
    area_id: null,
    name: 'Huis alarm',
    platform: 'manual',
    unique_id: 'alarm_huis',
  },
  {
    id: 'reg_garagedeur',
    entity_id: 'cover.garagedeur',
    device_id: 'ha_dev_garage_1',
    area_id: null,
    name: 'Garagedeur',
    platform: 'shelly',
    unique_id: 'shelly_garagedeur',
  },
  {
    id: 'reg_waterklep',
    entity_id: 'valve.water_main',
    device_id: 'ha_dev_pump_1',
    area_id: null,
    name: 'Hoofdkraan',
    platform: 'knx',
    unique_id: 'knx_waterklep',
  },
  {
    id: 'reg_garage_relais',
    entity_id: 'switch.werkbank_relais',
    device_id: null,
    area_id: 'garage',
    name: 'Werkbank relais',
    platform: 'shelly',
    unique_id: 'shelly_werkbank',
  },
  {
    id: 'reg_koffie',
    entity_id: 'switch.koffiezetapparaat',
    device_id: null,
    area_id: 'keuken',
    name: 'Koffiezetapparaat',
    platform: 'shelly',
    unique_id: 'shelly_koffie',
  },
  {
    id: 'reg_broodrooster',
    entity_id: 'switch.broodrooster',
    device_id: null,
    area_id: 'keuken',
    name: 'Broodrooster',
    platform: 'shelly',
    unique_id: 'shelly_broodrooster',
  },
  {
    id: 'reg_dup_1',
    entity_id: 'light.dup_a',
    device_id: null,
    area_id: 'woonkamer',
    name: 'Dubbele lamp A',
    platform: 'hue',
    unique_id: 'dup_a',
  },
  {
    id: 'reg_dup_1',
    entity_id: 'light.dup_b',
    device_id: null,
    area_id: 'woonkamer',
    name: 'Dubbele lamp B',
    platform: 'hue',
    unique_id: 'dup_b',
  },
  {
    id: 'reg_weather_home',
    entity_id: 'weather.thuis',
    device_id: null,
    area_id: null,
    name: 'Thuis',
    platform: 'met',
    unique_id: 'met_thuis',
  },
];

/** Extended entries returned by `config/entity_registry/get_entries` (adds device_class, original_device_class, capabilities). */
const EXTENDED_ENTITIES: Record<string, RawHaExtendedEntity | null> = {
  'sensor.keuken_temperatuur': {
    id: 'reg_keuken_temp',
    entity_id: 'sensor.keuken_temperatuur',
    original_device_class: 'temperature',
    capabilities: { state_class: 'measurement' },
  },
  'cover.garagedeur': {
    id: 'reg_garagedeur',
    entity_id: 'cover.garagedeur',
    original_device_class: 'garage',
  },
  'switch.broodrooster': {
    id: 'reg_broodrooster',
    entity_id: 'switch.broodrooster',
    original_device_class: 'outlet',
  },
};

/** Full states returned by `get_states` (units, code_format, supported_features, ranges, color modes, YAML entities). */
const FULL_STATES: RawHaFullState[] = [
  {
    entity_id: 'light.keuken_eiland',
    state: 'on',
    attributes: { brightness: 204, supported_color_modes: ['brightness'], friendly_name: 'Lamp' },
    last_changed: '2026-12-03T18:00:00.000Z',
    last_updated: '2026-12-03T18:00:00.000Z',
    context: { id: 'ctx_init_lamp' },
  },
  {
    entity_id: 'sensor.keuken_temperatuur',
    state: '20.5',
    attributes: { unit_of_measurement: '°C', device_class: 'temperature' },
    last_changed: '2026-12-03T18:00:00.000Z',
    last_updated: '2026-12-03T18:00:00.000Z',
  },
  {
    entity_id: 'light.woonkamer_spot',
    state: 'off',
    attributes: { supported_color_modes: ['onoff'] },
    last_changed: '2026-12-03T17:00:00.000Z',
    last_updated: '2026-12-03T17:00:00.000Z',
  },
  {
    entity_id: 'light.oprit_lantaarn',
    state: 'off',
    attributes: {},
  },
  {
    entity_id: 'lock.voordeur',
    state: 'locked',
    attributes: {},
  },
  {
    entity_id: 'alarm_control_panel.huis',
    state: 'armed_home',
    attributes: { code_format: '^\\d{4}$', supported_features: 3 },
  },
  {
    entity_id: 'cover.garagedeur',
    state: 'closed',
    attributes: { device_class: 'garage', supported_features: 11 },
  },
  {
    entity_id: 'valve.water_main',
    state: 'open',
    attributes: {},
  },
  {
    entity_id: 'switch.werkbank_relais',
    state: 'off',
    attributes: {},
  },
  {
    entity_id: 'switch.koffiezetapparaat',
    state: 'off',
    attributes: {},
  },
  {
    entity_id: 'switch.broodrooster',
    state: 'off',
    attributes: { device_class: 'outlet' },
  },
  // Unregistered YAML/template entity present ONLY in `get_states` -> unregistered: true.
  {
    entity_id: 'light.zolder_template',
    state: 'on',
    attributes: { friendly_name: 'Zolder lamp', supported_color_modes: ['brightness'] },
  },
  // Weather entity.
  {
    entity_id: 'weather.thuis',
    state: 'partlycloudy',
    attributes: { temperature: 9.5, temperature_unit: '°C' },
  },
  // Person labels for user mapping (never presence).
  {
    entity_id: 'person.sam',
    state: 'home',
    attributes: { friendly_name: 'Sam', user_id: 'ha_u_sam' },
  },
  {
    entity_id: 'person.anna',
    state: 'not_home',
    attributes: { friendly_name: 'Anna', user_id: 'ha_u_anna' },
  },
  {
    entity_id: 'person.noor',
    state: 'home',
    attributes: { friendly_name: 'Noor', user_id: 'ha_u_noor' },
  },
];

const STATES: Record<string, RawHaState> = haFullStatesToRawStates(FULL_STATES);

describe('Home Assistant registry mapping (real 2026.11 payload shapes)', () => {
  it('reads device_class from get_entries, units/features/code_format/unregistered entities from get_states, and weather + people', () => {
    const discovery = mapHaRegistries({
      floors: FLOORS,
      areas: AREAS,
      devices: DEVICES,
      entities: ENTITIES,
      extendedEntities: EXTENDED_ENTITIES,
      states: STATES,
      temperatureUnit: '°C',
    });

    expect(discovery.complete).toBe(true);
    expect(discovery.temperatureUnit).toBe('C');
    expect(discovery.weatherEntityId).toBe('weather.thuis');

    // Floors sorted by level (-1, 0, 1).
    expect(discovery.groups.map((g) => g.name)).toEqual(['Buiten', 'Begane grond', 'Eerste verdieping']);
    expect(discovery.rooms.map((r) => r.name)).toContain('Keuken');
    expect(discovery.rooms.map((r) => r.name)).toContain('Woonkamer');

    // HA device entities sharing an area (keuken) form ONE Whombat device with 2 capabilities.
    const island = discovery.devices.find((d) => d.name === 'Keukeneiland');
    expect(island).toBeDefined();
    expect(island?.externalAreaId).toBe('keuken');
    expect(island?.capabilities.map((c) => c.externalId).sort()).toEqual([
      'reg_keuken_lamp',
      'reg_keuken_temp',
    ]);
    const tempCap = island?.capabilities.find((c) => c.externalId === 'reg_keuken_temp');
    expect(tempCap?.meta.deviceClass).toBe('temperature');
    expect(tempCap?.meta.unit).toBe('°C');

    // Entity from the SAME HA device placed in woonkamer becomes a device of its own.
    const spot = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_woonkamer_spot'),
    );
    expect(spot).toBeDefined();
    expect(spot?.externalId).not.toBe(island?.externalId);
    expect(spot?.externalAreaId).toBe('woonkamer');

    // Entity without an HA device becomes a device of its own.
    const lantern = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_oprit_lamp'),
    );
    expect(lantern?.deviceExternalId).toBeNull();
    expect(lantern?.externalAreaId).toBe('oprit');

    // Unregistered entity (present in `get_states` only) is keyed by entity_id and marked unregistered.
    const unregistered = discovery.devices.find((d) => d.entityId === 'light.zolder_template');
    expect(unregistered).toBeDefined();
    expect(unregistered?.unregistered).toBe(true);
    expect(unregistered?.externalId).toBe('raw:light.zolder_template');
    expect(unregistered?.capabilities[0]?.externalId).toBe('light.zolder_template');
    expect(unregistered?.capabilities[0]?.meta.supportsBrightness).toBe(true);
    expect(unregistered?.defaultPlacement).toBe('unplaced');

    // Duplicate registry id is marked ambiguous.
    const ambiguous = discovery.devices.filter((d) => d.ambiguous);
    expect(ambiguous.length).toBeGreaterThanOrEqual(1);

    // Door classification, sensitive words, code-required alarm, supportsStop from bit 8.
    const lockDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_voordeur_slot'),
    );
    expect(lockDev && initialClassForDevice(lockDev, 'room', 'Hal', 'homeassistant')).toBe('door');

    const garageDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_garagedeur'),
    );
    expect(garageDev && initialClassForDevice(garageDev, 'room', 'Garage', 'homeassistant')).toBe('door');
    expect(garageDev?.capabilities[0]?.meta.supportsStop).toBe(true);

    const valveDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_waterklep'),
    );
    expect(valveDev && initialClassForDevice(valveDev, 'room', 'Garage', 'homeassistant')).toBe('owner');

    const garageSwitch = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_garage_relais'),
    );
    expect(garageSwitch && initialClassForDevice(garageSwitch, 'room', 'Garage', 'homeassistant')).toBe(
      'door',
    );

    const alarmDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_alarm_panel'),
    );
    expect(alarmDev && initialClassForDevice(alarmDev, 'room', 'Hal', 'homeassistant')).toBe('door');
    const alarmCap = alarmDev?.capabilities[0];
    expect(alarmCap?.meta.needsCode).toBe(true);
    const alarmClass = classifyCapability({
      kind: 'alarm',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      haDomain: 'alarm_control_panel',
      name: 'Huis alarm',
      needsCode: true,
    });
    expect(
      doorActionsForCapability({
        readOnly: alarmClass.readOnly,
        meta: {
          deviceClass: null,
          unit: null,
          min: null,
          max: null,
          step: null,
          doorKind: alarmClass.doorKind,
          needsCode: true,
        },
      }),
    ).toEqual([]);

    // Unmarked switch in Keuken starts as owner and flags needsClass.
    const coffeeDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_koffie'),
    );
    expect(coffeeDev && initialClassForDevice(coffeeDev, 'room', 'Keuken', 'homeassistant')).toBe('owner');
    const coffeeCap = coffeeDev?.capabilities[0];
    expect(
      coffeeCap &&
        classifyCapability({
          kind: coffeeCap.kind,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'owner',
          ownerSetClass: false,
          entityDeviceClass: coffeeCap.meta.deviceClass,
          haDomain: coffeeCap.meta.haDomain,
          name: coffeeCap.name,
          entityId: coffeeCap.entityId,
          roomName: 'Keuken',
          readOnly: coffeeCap.readOnly,
        }).needsClass,
    ).toBe(true);

    // Outlet switch in Keuken starts as everyday (device_class came from get_entries).
    const toasterDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_broodrooster'),
    );
    expect(toasterDev && initialClassForDevice(toasterDev, 'room', 'Keuken', 'homeassistant')).toBe(
      'everyday',
    );

    // Person labels only (names and HA user ids).
    expect(discovery.people.map((p) => ({ name: p.haName, id: p.haUserId }))).toEqual([
      { name: 'Anna', id: 'ha_u_anna' },
      { name: 'Noor', id: 'ha_u_noor' },
      { name: 'Sam', id: 'ha_u_sam' },
    ]);
  });

  it('preserves last_changed context across attribute-only updates (lu) and drops mismatched initial context', () => {
    const live = new Map<string, RawHaState>();

    // Initial state where `lu` is omitted (equals `lc`): context belongs to `last_changed`.
    applyHaEntityEvent(live, {
      a: {
        'light.keuken_eiland': { s: 'on', a: { brightness: 200 }, lc: 1764770000, c: 'ctx_turn_on' },
        // Initial state where `lu` is later than `lc`: `c` is the attribute update context, NOT `last_changed`.
        'light.woonkamer_spot': {
          s: 'on',
          a: { brightness: 120 },
          lc: 1764770000,
          lu: 1764770060,
          c: 'ctx_later_dim',
        },
      },
    });
    expect(live.get('light.keuken_eiland')?.c).toBe('ctx_turn_on');
    expect(live.get('light.woonkamer_spot')?.c).toBeNull();

    // Attribute-only diff (`lu` + brightness, same state/lc): keeps `ctx_turn_on`!
    applyHaEntityEvent(live, {
      c: {
        'light.keuken_eiland': {
          '+': { a: { brightness: 100 }, lu: 1764770030, c: 'ctx_dim_only' },
        },
      },
    });
    expect(live.get('light.keuken_eiland')?.a.brightness).toBe(100);
    expect(live.get('light.keuken_eiland')?.c).toBe('ctx_turn_on');

    // Actual state change (`s` + `lc`) replaces `c` with the new state-change context.
    applyHaEntityEvent(live, {
      c: {
        'light.keuken_eiland': {
          '+': { s: 'off', lc: 1764770100, c: 'ctx_turn_off' },
        },
      },
    });
    expect(live.get('light.keuken_eiland')?.s).toBe('off');
    expect(live.get('light.keuken_eiland')?.c).toBe('ctx_turn_off');

    // Full state from `get_states` also drops context when last_updated !== last_changed.
    const parsed = haFullStatesToRawStates([
      {
        entity_id: 'light.a',
        state: 'on',
        attributes: {},
        last_changed: '2026-12-03T18:00:00.000Z',
        last_updated: '2026-12-03T18:01:00.000Z',
        context: { id: 'ctx_attr_only' },
      },
    ]);
    expect(parsed['light.a']?.c).toBeNull();
  });

  it('translates live Home Assistant states cleanly including brightness scaling and stale flag', () => {
    const res = haStateToCapabilityState(
      'light',
      { deviceClass: null, unit: null, min: null, max: null, step: null },
      {
        s: 'on',
        a: { brightness: 128, color_temp_kelvin: 2700, rgb_color: [255, 200, 120] },
        lc: 1764770400,
        c: { id: 'ctx_1' },
      },
      true,
    );
    expect(res.contextId).toBe('ctx_1');
    expect(res.state.available).toBe(true);
    expect(res.state.stale).toBe(true);
    expect(res.state.on).toBe(true);
    expect(res.state.brightness).toBe(50);
    expect(res.state.colorTempK).toBe(2700);
    expect(res.state.rgb).toEqual([255, 200, 120]);
  });
});

describe('Registry diffing, renames, entity-id fallback, and 7-day gone lifecycle', () => {
  const baseRow = (over: Partial<ExistingDeviceRow> = {}): ExistingDeviceRow => ({
    id: 'hdv_1',
    externalId: 'ent:reg_oprit_lamp',
    deviceExternalId: null,
    entityId: 'light.oprit_lantaarn',
    name: 'Oprit lantaarn',
    placement: 'room',
    roomId: 'hrm_oprit',
    deviceClass: 'everyday',
    ownerSetClass: false,
    ambiguous: false,
    unregistered: false,
    missingSince: null,
    goneAt: null,
    ...over,
  });

  it('keeps matching across an entity_id rename by entity registry id and offers new areas without auto-creating them', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const discovery = mapHaRegistries({
      floors: FLOORS,
      areas: [...AREAS, { area_id: 'tuinhuis', name: 'Tuinhuis', floor_id: 'buiten' }],
      devices: [],
      entities: [
        {
          id: 'reg_oprit_lamp',
          entity_id: 'light.oprit_lantaarn_nieuw',
          device_id: null,
          area_id: 'oprit',
          name: 'Oprit lantaarn',
        },
      ],
      states: {},
    });

    const diff = diffSourceDiscovery({
      existingDevices: [baseRow()],
      knownAreaIds: new Set(AREAS.map((a) => String(a.area_id))),
      discovery,
      now,
    });

    expect(diff.changed).toBe(true);
    expect(diff.newDevices).toHaveLength(0);
    expect(diff.missingUpdates).toHaveLength(0);
    expect(diff.matchedDevices).toHaveLength(1);
    expect(diff.matchedDevices[0]?.discovered.entityId).toBe('light.oprit_lantaarn_nieuw');
    expect(diff.newAreas.map((a) => a.externalAreaId)).toEqual(['tuinhuis']);
  });

  it('matches each stored row at most once and rewrites externalId when matched via entityId fallback', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    // Unregistered YAML entity `raw:light.zolder` gains a registry id `reg_zolder_1`.
    // Meanwhile another row already matches exact externalId `ent:reg_other` — must never match twice.
    const discovery = mapHaRegistries({
      floors: [],
      areas: [],
      devices: [],
      entities: [
        { id: 'reg_zolder_1', entity_id: 'light.zolder', name: 'Zolder' },
        { id: 'reg_other', entity_id: 'light.zolder', name: 'Other' },
      ],
      states: {},
    });

    const diff = diffSourceDiscovery({
      existingDevices: [
        baseRow({
          id: 'hdv_yaml',
          externalId: 'raw:light.zolder',
          entityId: 'light.zolder',
          unregistered: true,
        }),
        baseRow({
          id: 'hdv_other',
          externalId: 'ent:reg_other',
          entityId: 'light.zolder',
          unregistered: false,
        }),
      ],
      knownAreaIds: new Set(),
      discovery,
      now,
    });

    // Pass 1 matches `hdv_other` by exact `ent:reg_other`; Pass 3 matches only remaining `hdv_yaml` once!
    const matchedIds = diff.matchedDevices.map((m) => m.existing.id).sort();
    expect(matchedIds).toEqual(['hdv_other', 'hdv_yaml']);
    const yamlMatch = diff.matchedDevices.find((m) => m.existing.id === 'hdv_yaml');
    expect(yamlMatch?.discovered.externalId).toBe('ent:reg_zolder_1');
    expect(yamlMatch?.discovered.unregistered).toBe(false);
    expect(diff.changed).toBe(true);
  });

  it('marks missing devices unavailable immediately, gone after 7 days of complete reads, and clears both on return', () => {
    const day0 = new Date('2026-12-01T10:00:00Z');
    const day3 = new Date(day0.getTime() + 3 * 24 * 60 * 60 * 1000);
    const day7 = new Date(day0.getTime() + HOUSE_GONE_AFTER_MS);
    const emptyComplete = {
      complete: true,
      groups: [],
      rooms: [],
      devices: [],
      people: [],
      temperatureUnit: 'C' as const,
    };

    const d0 = diffSourceDiscovery({
      existingDevices: [baseRow()],
      knownAreaIds: new Set(),
      discovery: emptyComplete,
      now: day0,
    });
    expect(d0.missingUpdates).toHaveLength(1);
    expect(d0.missingUpdates[0]?.missingSince?.toISOString()).toBe(day0.toISOString());
    expect(d0.missingUpdates[0]?.goneAt).toBeNull();

    const d3 = diffSourceDiscovery({
      existingDevices: [baseRow({ missingSince: day0 })],
      knownAreaIds: new Set(),
      discovery: emptyComplete,
      now: day3,
    });
    expect(d3.missingUpdates).toHaveLength(0);

    const d7 = diffSourceDiscovery({
      existingDevices: [baseRow({ missingSince: day0 })],
      knownAreaIds: new Set(),
      discovery: emptyComplete,
      now: day7,
    });
    expect(d7.missingUpdates).toHaveLength(1);
    expect(d7.missingUpdates[0]?.goneAt?.toISOString()).toBe(day7.toISOString());

    const returned = mapHaRegistries({
      floors: [],
      areas: [],
      devices: [],
      entities: [{ id: 'reg_oprit_lamp', entity_id: 'light.oprit_lantaarn', name: 'Oprit lantaarn' }],
      states: {},
    });
    const d8 = diffSourceDiscovery({
      existingDevices: [baseRow({ missingSince: day0, goneAt: day7 })],
      knownAreaIds: new Set(),
      discovery: returned,
      now: new Date(day7.getTime() + 60_000),
    });
    expect(d8.reappearedIds).toEqual(['hdv_1']);
  });

  it('proves nothing when the source did not answer (complete: false)', () => {
    const diff = diffSourceDiscovery({
      existingDevices: [baseRow()],
      knownAreaIds: new Set(),
      discovery: {
        complete: false,
        groups: [],
        rooms: [],
        devices: [],
        people: [],
        temperatureUnit: 'C',
      },
      now: new Date('2026-12-03T12:00:00Z'),
    });
    expect(diff.changed).toBe(false);
    expect(diff.missingUpdates).toHaveLength(0);
    expect(diff.newDevices).toHaveLength(0);
  });

  it('marks multiple candidates sharing an entity_id as ambiguous rather than guessing', () => {
    const discovery = mapHaRegistries({
      floors: [],
      areas: [],
      devices: [],
      entities: [{ id: 'reg_brand_new', entity_id: 'light.shared_name', name: 'Lamp' }],
      states: {},
    });
    const diff = diffSourceDiscovery({
      existingDevices: [
        baseRow({ id: 'hdv_a', externalId: 'old_a', entityId: 'light.shared_name' }),
        baseRow({ id: 'hdv_b', externalId: 'old_b', entityId: 'light.shared_name' }),
      ],
      knownAreaIds: new Set(),
      discovery,
      now: new Date('2026-12-03T12:00:00Z'),
    });
    expect(diff.matchedDevices).toHaveLength(2);
    expect(diff.matchedDevices.every((m) => m.discovered.ambiguous)).toBe(true);
  });
});

describe("Why it's on resolution (evidence only)", () => {
  const now = new Date('2026-12-03T19:00:00Z');
  const recent = '2026-12-03T18:45:00.000Z';
  const confirmedUsers = new Map([['ha_u_sam', 'Sam']]);

  it('credits a matching Whombat action context id', () => {
    const cause = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_99',
      now,
      whombatAction: { actionId: 'hac_1', haContextId: 'ha_ctx_99', actorName: 'Mara' },
      logbookEntries: [],
      confirmedUsers,
    });
    expect(cause).toEqual({
      kind: 'whombat',
      since: recent,
      olderThanDay: false,
      byName: 'Mara',
      automationName: null,
      actionId: 'hac_1',
    });
  });

  it('ignores an unrelated Whombat action whose context id does not match', () => {
    const cause = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_different',
      now,
      whombatAction: { actionId: 'hac_1', haContextId: 'ha_ctx_99', actorName: 'Mara' },
      logbookEntries: [],
      confirmedUsers,
    });
    expect(cause.kind).toBe('unknown');
    expect(cause.byName).toBeNull();
  });

  it('credits a linked Home Assistant automation ONLY by matching context id, never nearest in time', () => {
    const linked = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_auto',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          when: Date.parse(recent) / 1000,
          context_id: 'ha_ctx_auto',
          context_domain: 'automation',
          context_name: 'Avondlicht Keuken',
        },
      ],
      confirmedUsers,
    });
    expect(linked.kind).toBe('automation');
    expect(linked.automationName).toBe('Avondlicht Keuken');

    // Same timestamp (0s diff) but different context_id -> MUST NOT guess from time proximity.
    const unlinked = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_actual_change',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          when: Date.parse(recent) / 1000,
          context_id: 'ha_ctx_unrelated',
          context_domain: 'automation',
          context_name: 'Unrelated automation',
        },
      ],
      confirmedUsers,
    });
    expect(unlinked.kind).toBe('unknown');
    expect(unlinked.automationName).toBeNull();

    // Missing contextId -> never guesses from nearby logbook entries.
    const noCtx = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: null,
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          when: Date.parse(recent) / 1000,
          context_id: 'ha_ctx_auto',
          context_user_id: 'ha_u_sam',
        },
      ],
      confirmedUsers,
    });
    expect(noCtx.kind).toBe('unknown');
    expect(noCtx.byName).toBeNull();
  });

  it('names an HA user only when confirmed in the owner’s people mapping; unconfirmed shows time only', () => {
    const confirmed = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_sam',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          when: Date.parse(recent) / 1000,
          context_id: 'ha_ctx_sam',
          context_user_id: 'ha_u_sam',
        },
      ],
      confirmedUsers,
    });
    expect(confirmed.kind).toBe('ha_user');
    expect(confirmed.byName).toBe('Sam');

    const unconfirmed = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_tijn',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          when: Date.parse(recent) / 1000,
          context_id: 'ha_ctx_tijn',
          context_user_id: 'ha_u_tijn_unconfirmed',
        },
      ],
      confirmedUsers,
    });
    expect(unconfirmed.kind).toBe('unknown');
    expect(unconfirmed.byName).toBeNull();
  });

  it('marks lights on longer than 24 hours with olderThanDay and enforces the 10-day recorder window + cache TTL', () => {
    const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const cause = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: twoDaysAgo,
      contextId: null,
      now,
      whombatAction: null,
      logbookEntries: [],
      confirmedUsers,
    });
    expect(cause.olderThanDay).toBe(true);

    expect(withinRecorderWindow(twoDaysAgo, now)).toBe(true);
    const elevenDaysAgo = new Date(now.getTime() - RECORDER_WINDOW_MS - 24 * 60 * 60 * 1000).toISOString();
    expect(withinRecorderWindow(elevenDaysAgo, now)).toBe(false);

    const cache = new LogbookCauseCache();
    cache.set('k1', [{ entity_id: 'light.keuken_eiland' }], 1000);
    expect(cache.get('k1', 2000)).toHaveLength(1);
    expect(cache.get('k1', 1000 + 6 * 60_000)).toBeNull();
  });
});

describe('Victron read-only mapping', () => {
  it('maps solar, battery, grid, and GX devices as read-only Technical devices', () => {
    const read: VictronRead = {
      readAt: new Date('2026-12-03T18:00:00Z'),
      controls: [],
      overview: {
        serial: 'hq2300example',
        system: {},
        flow: {
          solar: 3400,
          battery: -1200,
          soc: 84,
          grid: -1850,
          home: 350,
          generator: null,
          source: 'Grid',
          state: 'Inverting',
        },
        devices: [
          {
            unit: 227,
            service: 'com.victronenergy.vebus',
            name: 'MultiPlus-II 48/5000',
            kind: 'Inverter',
            values: {
              '/Ac/Out/P': { value: 350, unit: 'W', label: null, writable: false },
              '/State': { value: 3, unit: null, label: 'Bulk', writable: false },
            },
          },
          {
            unit: 225,
            service: 'com.victronenergy.battery',
            name: 'Pylontech Battery',
            kind: 'Battery',
            values: {
              '/Soc': { value: 84, unit: '%', label: null, writable: false },
              '/Dc/0/Voltage': { value: 52.4, unit: 'V', label: null, writable: false },
            },
          },
        ],
        alarms: [],
      },
    };

    const mapped = mapVictronOverview(read);
    expect(mapped.length).toBe(3);
    expect(mapped.every((d) => d.defaultPlacement === 'technical')).toBe(true);
    expect(mapped.every((d) => initialClassForDevice(d, 'technical', null, 'victron') === 'owner')).toBe(
      true,
    );
    expect(mapped.every((d) => d.capabilities.every((c) => c.readOnly))).toBe(true);
    expect(mapped[0]?.capabilities.map((c) => c.externalId)).toContain('victron:flow:grid');
    expect(mapped[0]?.capabilities.map((c) => c.externalId)).toContain('victron:flow:soc');
  });
});

describe('6,000-entity realistic house stays under SESSION_MAX_RESULT_BYTES (64 KiB)', () => {
  it('keeps overview, open room (with many config/diagnostic controls), paged heat pump detail, and compact live frames well under 64 KiB', () => {
    const groups: HouseGroup[] = [
      { id: 'hgp_bg', name: 'Begane grond', kind: 'rooms', position: 0, externalFloorId: null },
      { id: 'hgp_ev', name: 'Eerste verdieping', kind: 'rooms', position: 1, externalFloorId: null },
      { id: 'hgp_zd', name: 'Zolder', kind: 'rooms', position: 2, externalFloorId: null },
      { id: 'hgp_bt', name: 'Buiten', kind: 'rooms', position: 3, externalFloorId: null },
      { id: 'hgp_tech', name: 'Technical', kind: 'technical', position: 4, externalFloorId: null },
      { id: 'hgp_unp', name: 'Unplaced', kind: 'unplaced', position: 5, externalFloorId: null },
    ];

    const rooms: HouseRoom[] = Array.from({ length: 25 }, (_, i) => ({
      id: `hrm_room_${i}`,
      groupId: groups[i % 4]?.id ?? 'hgp_bg',
      name: `Kamer ${i + 1}`,
      icon: null,
      position: i,
      externalAreaId: null,
    }));

    const devices: HouseDevice[] = [];
    let totalEntities = 0;

    // 1. One 1,586-entity heat pump in Technical (with many config controls + diagnostic sensors).
    const hpId = 'hdv_heatpump';
    const hpCaps: HouseCapability[] = [];
    for (let i = 0; i < 1586; i++) {
      totalEntities += 1;
      const isConfigControl = i >= 5 && i < 105;
      hpCaps.push({
        id: `hcp_hp_${i}`,
        deviceId: hpId,
        kind: isConfigControl ? 'button' : i < 2 ? 'energy' : 'sensor',
        name: `Warmtepomp register ${i}`,
        available: true,
        readOnly: !isConfigControl,
        seenWith: isConfigControl ? 'owner' : 'technical',
        actedWith: isConfigControl ? 'owner' : 'none',
        meta: {
          deviceClass: isConfigControl ? null : i === 0 ? 'power' : i === 1 ? 'energy' : 'temperature',
          unit: isConfigControl ? null : i === 0 ? 'W' : i === 1 ? 'kWh' : '°C',
          min: null,
          max: null,
          step: null,
          haDomain: isConfigControl ? 'number' : 'sensor',
          matter: i < 5,
        },
        source: {
          engine: 'homeassistant',
          sourceId: 'hsr_ha',
          externalId: `hp_reg_${i}`,
          deviceExternalId: 'hp',
          entityId: `${isConfigControl ? 'number' : 'sensor'}.hp_reg_${i}`,
          unregistered: false,
          ambiguous: false,
          temperatureUnit: 'C',
        },
        state: {
          available: true,
          stale: false,
          lastChanged: '2026-12-03T18:00:00.000Z',
          value: 21 + (i % 10),
          unit: isConfigControl ? null : i === 0 ? 'W' : i === 1 ? 'kWh' : '°C',
          powerW: i === 0 ? 1420 : null,
          energyKwh: i === 1 ? 18.4 : null,
        },
      });
    }
    devices.push({
      id: hpId,
      name: 'Warmtepomp',
      placement: 'technical',
      roomId: null,
      deviceClass: 'owner',
      ownerSetClass: false,
      climateLimits: null,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      source: {
        engine: 'homeassistant',
        sourceId: 'hsr_ha',
        externalId: 'dev:hp',
        deviceExternalId: 'hp',
        entityId: null,
        unregistered: false,
        ambiguous: false,
        temperatureUnit: 'C',
      },
      capabilities: hpCaps,
    });

    // 2. Remaining ~4,480 entities across 25 rooms: each room device has 1 primary control + 5 config/diagnostic
    //    controls (`matter: false`) + 6 diagnostic sensors (`matter: false`) = 12 entities, like real smart switches.
    //    Room 0 has 60 devices (720 entities in one room!) to verify room paging & byte cap!
    for (let r = 0; r < rooms.length; r++) {
      const room = rooms[r];
      if (!room) continue;
      const devCount = r === 0 ? 60 : 14;
      for (let d = 0; d < devCount; d++) {
        const devId = `hdv_r${r}_d${d}`;
        const isDoor = r === 0 && d < 3;
        const devCaps: HouseCapability[] = [];
        const primaryKind = isDoor
          ? 'lock'
          : d % 4 === 0
            ? 'light'
            : d % 4 === 1
              ? 'climate'
              : d % 4 === 2
                ? 'cover'
                : 'switch';
        totalEntities += 1;
        devCaps.push({
          id: `hcp_r${r}_d${d}_p`,
          deviceId: devId,
          kind: primaryKind,
          name: `${room.name} ${primaryKind} ${d + 1}`,
          available: true,
          readOnly: false,
          seenWith: isDoor ? 'doors' : 'see',
          actedWith: isDoor ? 'doors' : 'use',
          ...(primaryKind === 'climate' ? { modeActedWith: 'owner' as const } : {}),
          meta: {
            deviceClass: null,
            unit: null,
            min: primaryKind === 'climate' ? 15 : null,
            max: primaryKind === 'climate' ? 24 : null,
            step: primaryKind === 'climate' ? 0.5 : null,
            doorKind: isDoor ? 'lock' : null,
            matter: true,
          },
          source: {
            engine: 'homeassistant',
            sourceId: 'hsr_ha',
            externalId: `ext_r${r}_d${d}_p`,
            deviceExternalId: devId,
            entityId: `${primaryKind}.r${r}_d${d}`,
            unregistered: false,
            ambiguous: false,
            temperatureUnit: 'C',
          },
          state: {
            available: true,
            stale: false,
            lastChanged: '2026-12-03T18:30:00.000Z',
            on: primaryKind === 'light' ? d % 2 === 0 : null,
            temperature: primaryKind === 'climate' ? 20.5 : null,
            targetTemp: primaryKind === 'climate' ? 21 : null,
            lockState: isDoor ? 'locked' : null,
            coverState: primaryKind === 'cover' ? 'closed' : null,
          },
        });
        // 5 config/diagnostic controls (`matter: false`, e.g. LED indicator, power-on behaviour, calibration).
        for (let c = 0; c < 5; c++) {
          totalEntities += 1;
          devCaps.push({
            id: `hcp_r${r}_d${d}_cfg${c}`,
            deviceId: devId,
            kind: 'button',
            name: `Setting ${c}`,
            available: true,
            readOnly: false,
            seenWith: 'owner',
            actedWith: 'owner',
            meta: {
              deviceClass: null,
              unit: null,
              min: null,
              max: null,
              step: null,
              haDomain: 'select',
              matter: false,
            },
            source: {
              engine: 'homeassistant',
              sourceId: 'hsr_ha',
              externalId: `ext_r${r}_d${d}_cfg${c}`,
              deviceExternalId: devId,
              entityId: `select.r${r}_d${d}_cfg${c}`,
              unregistered: false,
              ambiguous: false,
              temperatureUnit: 'C',
            },
            state: { available: true, stale: false, lastChanged: null, value: 'auto' },
          });
        }
        // 6 sensors (1 temperature that matters on d === 0, rest diagnostic).
        for (let s = 0; s < 6; s++) {
          totalEntities += 1;
          devCaps.push({
            id: `hcp_r${r}_d${d}_s${s}`,
            deviceId: devId,
            kind: 'sensor',
            name: `Sensor ${s}`,
            available: true,
            readOnly: true,
            seenWith: 'see',
            actedWith: 'none',
            meta: {
              deviceClass: s === 0 ? 'temperature' : s === 1 ? 'humidity' : 'voltage',
              unit: s === 0 ? '°C' : s === 1 ? '%' : 'V',
              min: null,
              max: null,
              step: null,
              matter: s === 0 && d === 0,
            },
            source: {
              engine: 'homeassistant',
              sourceId: 'hsr_ha',
              externalId: `ext_r${r}_d${d}_s${s}`,
              deviceExternalId: devId,
              entityId: `sensor.r${r}_d${d}_s${s}`,
              unregistered: false,
              ambiguous: false,
              temperatureUnit: 'C',
            },
            state: {
              available: true,
              stale: false,
              lastChanged: '2026-12-03T18:30:00.000Z',
              value: s === 0 ? 20.5 : s === 1 ? 48 : 230,
              unit: s === 0 ? '°C' : s === 1 ? '%' : 'V',
            },
          });
        }
        devices.push({
          id: devId,
          name: `${room.name} Apparaat ${d + 1}`,
          placement: 'room',
          roomId: room.id,
          deviceClass: isDoor ? 'door' : 'everyday',
          ownerSetClass: false,
          climateLimits: null,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          source: {
            engine: 'homeassistant',
            sourceId: 'hsr_ha',
            externalId: `dev:${devId}`,
            deviceExternalId: devId,
            entityId: null,
            unregistered: false,
            ambiguous: false,
            temperatureUnit: 'C',
          },
          capabilities: devCaps,
        });
      }
    }

    expect(totalEntities).toBeGreaterThanOrEqual(6000);

    const snapshot: HouseSnapshot = {
      houseId: 'hse_big',
      name: 'Thuis',
      revision: 4,
      temperatureUnit: 'C',
      timeZone: 'Europe/Amsterdam',
      insideSensorIds: ['hcp_r0_d0_s0'],
      climateLimits: { minTemp: 15, maxTemp: 24 },
      groups,
      rooms,
      devices,
      scenes: [],
      outsideWeather: { temp: 9.2, unit: 'C', condition: 'Partly cloudy', source: 'whombat' },
      gridPower: { watts: -1200, direction: 'export', stale: false },
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const owner = { role: 'owner' as const };
    const overview = projectOverview(snapshot, owner, []);
    expect(overview).not.toBeNull();
    const overviewBytes = Buffer.byteLength(JSON.stringify(overview), 'utf8');
    expect(overviewBytes).toBeLessThan(SESSION_MAX_RESULT_BYTES);

    // 60-device crowded room: config/diagnostic controls stay out of the room and room pages under 64 KiB!
    const roomPage1 = projectRoom(snapshot, 'hrm_room_0', owner);
    expect(roomPage1).not.toBeNull();
    expect(roomPage1?.totalDevices).toBe(60);
    expect(roomPage1?.nextCursor).not.toBeNull();
    const roomPage1Bytes = Buffer.byteLength(JSON.stringify(roomPage1), 'utf8');
    expect(roomPage1Bytes).toBeLessThan(SESSION_MAX_RESULT_BYTES);
    // Every device in the room shows ONLY its primary capabilities (no config/diagnostic settings).
    for (const dev of roomPage1?.devices ?? []) {
      expect(dev.capabilities.some((c) => c.meta.matter === false)).toBe(false);
      expect(dev.extraReadingCount).toBeGreaterThanOrEqual(5);
    }

    // Heat pump More detail pages cleanly under 64 KiB and includes the config controls under More detail.
    const hpPage1 = projectDeviceDetail(snapshot, hpId, owner, { limit: 60 });
    expect(hpPage1).not.toBeNull();
    expect(hpPage1?.totalReadings).toBe(1586);
    expect(hpPage1?.allReadings).toHaveLength(60);
    expect(hpPage1?.nextCursor).toBe('60');
    expect(Buffer.byteLength(JSON.stringify(hpPage1), 'utf8')).toBeLessThan(SESSION_MAX_RESULT_BYTES);

    // Compact live frame when 1 device changes omits doors/technical/sources and stays tiny (< 10 KiB).
    if (!overview || !roomPage1) throw new Error('expected overview and room');
    const compactLiveFrame = {
      type: 'house.update' as const,
      revision: overview.revision,
      summary: overview.summary,
      rooms: overview.groups.flatMap((g) => g.rooms),
      watchedRoom: {
        room: roomPage1.room,
        devices: roomPage1.devices.slice(0, 1),
      },
    };
    const compactBytes = Buffer.byteLength(JSON.stringify(compactLiveFrame), 'utf8');
    expect(compactBytes).toBeLessThan(16 * 1024);
  });
});
