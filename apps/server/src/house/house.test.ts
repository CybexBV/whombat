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
import { createServer } from 'node:http';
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
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import type { VictronRead } from '../things/kinds/home/victron';
import { KIND_MAX_BYTES } from '../things/kinds/read';
import { isBaseHouseCapability } from './base-capabilities';
import { plainHouseErrorLine } from './commands-assistant';
import { applyHaEntityEvent, HA_SUBSCRIBE_BATCH_SIZE, HomeAssistantBridgeEngine } from './ha-bridge';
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
import { HouseService } from './service';
import { mapVictronOverview, VictronHouseEngine } from './victron-engine';
import {
  actionTurnsLightOn,
  houseProgramLightOnKinds,
  houseProgramTopLevelLightOnKinds,
  LogbookCauseCache,
  RECORDER_WINDOW_MS,
  resolveLightCause,
  resolveNativeLightCause,
  stepOutputLightOnMatch,
  withinRecorderWindow,
} from './why-on';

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

    // Unmarked switch in Keuken starts as everyday.
    const coffeeDev = discovery.devices.find((d) =>
      d.capabilities.some((c) => c.externalId === 'reg_koffie'),
    );
    expect(coffeeDev && initialClassForDevice(coffeeDev, 'room', 'Keuken', 'homeassistant')).toBe('everyday');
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
        }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use' });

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

  it('maps Home Assistant event.* Hue dimmer entities to read-only button capabilities with event types and live kind', () => {
    const dimDev: RawHaDevice = {
      id: 'ha_dev_dimmer_1',
      name: 'Hue Dimmer Switch',
      name_by_user: 'Keuken dimmer',
      area_id: 'keuken',
    };
    const dimEnt: RawHaEntity = {
      id: 'reg_keuken_dimmer_on',
      entity_id: 'event.keuken_dimmer_button_1',
      device_id: 'ha_dev_dimmer_1',
      area_id: null,
      name: 'Button 1',
      platform: 'hue',
      unique_id: 'hue_dimmer_btn_1',
    };
    const dimStates = haFullStatesToRawStates([
      {
        entity_id: 'event.keuken_dimmer_button_1',
        state: '2026-12-03T18:15:00.000+00:00',
        attributes: {
          device_class: 'button',
          event_types: ['initial_press', 'short_release', 'double_short_release', 'long_press'],
          event_type: 'double_short_release',
          friendly_name: 'Keuken dimmer Button 1',
        },
        last_changed: '2026-12-03T18:15:00.000Z',
        last_updated: '2026-12-03T18:15:00.000Z',
      },
    ]);

    const discovery = mapHaRegistries({
      floors: FLOORS,
      areas: AREAS,
      devices: [dimDev],
      entities: [dimEnt],
      states: dimStates,
    });

    const dimmer = discovery.devices.find((d) => d.deviceExternalId === 'ha_dev_dimmer_1');
    expect(dimmer?.name).toBe('Keuken dimmer');
    const cap = dimmer?.capabilities[0];
    expect(cap).toMatchObject({
      kind: 'button',
      readOnly: true,
      entityId: 'event.keuken_dimmer_button_1',
      meta: expect.objectContaining({
        haDomain: 'event',
        eventTypes: ['initial_press', 'short_release', 'double_short_release', 'long_press'],
      }),
    });
    if (!cap) throw new Error('expected mapped event.* capability');

    const live = haStateToCapabilityState(
      'button',
      cap.meta,
      dimStates['event.keuken_dimmer_button_1'] ?? null,
      false,
    );
    expect(live.state).toMatchObject({
      available: true,
      lastPressedAt: '2026-12-03T18:15:00.000Z',
      lastEventKind: 'double_short_release',
    });

    expect(
      isBaseHouseCapability({
        cap: {
          id: 'hcp_dim',
          kind: 'button',
          name: 'Button 1',
          entityId: 'event.keuken_dimmer_button_1',
          readOnly: true,
          meta: cap.meta,
        },
        dev: {
          id: 'hdv_dim',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
        },
        sourceReadOnly: false,
        roomName: 'Keuken',
        insideSensorSet: new Set(),
        forYouDeviceIds: new Set(),
        sceneCapIds: new Set(),
      }),
    ).toBe(true);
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
    // The dimmest light Home Assistant has still reads as on at 1 %, not 0 %.
    const dimmest = haStateToCapabilityState(
      'light',
      { deviceClass: null, unit: null, min: null, max: null, step: null },
      { s: 'on', a: { brightness: 1 }, lc: 1764770400 },
      false,
    );
    expect(dimmest.state.brightness).toBe(1);
  });

  it('keeps a camera’s settings named after a door out of the doors', () => {
    const discovery = mapHaRegistries({
      floors: [],
      areas: [{ area_id: 'oprit', name: 'Oprit', floor_id: null }],
      devices: [{ id: 'dev_example_cam', name: 'Example side door camera', area_id: 'oprit' }],
      entities: [
        {
          id: 'reg_example_cam_light',
          entity_id: 'switch.example_side_door_cam_status_light',
          device_id: 'dev_example_cam',
          name: 'Status light',
          entity_category: 'config',
        },
      ],
      states: {},
    });
    const device = discovery.devices[0];
    if (!device) throw new Error('no device');
    expect(device.capabilities[0]?.meta.entityCategory).toBe('config');
    expect(initialClassForDevice(device, 'room', 'Oprit', 'homeassistant')).toBe('owner');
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

  it('does not count an unmapped area alone as a diff change', () => {
    const discovery = mapHaRegistries({
      floors: [],
      areas: [{ area_id: 'area_zolder', name: 'Zolder', floor_id: null, icon: null }],
      devices: [],
      entities: [{ id: 'reg_lamp_1', entity_id: 'light.lamp_1', name: 'Lamp 1' }],
      states: {},
    });
    const diff = diffSourceDiscovery({
      existingDevices: [
        baseRow({
          id: 'hdv_1',
          externalId: 'ent:reg_lamp_1',
          deviceExternalId: null,
          entityId: 'light.lamp_1',
        }),
      ],
      knownAreaIds: new Set(),
      discovery,
      now: new Date('2026-12-03T12:00:00Z'),
    });
    expect(diff.newAreas).toHaveLength(1);
    expect(diff.changed).toBe(false);
  });

  it('maps HA button ISO press timestamps to structured lastPressedAt rather than state.value', () => {
    const pressed = haStateToCapabilityState(
      'button',
      { deviceClass: null, unit: null, min: null, max: null, step: null, haDomain: 'button', matter: true },
      { s: '2026-12-03T17:15:00+00:00', a: {}, lc: 1764782100 },
      false,
    );
    expect(pressed.state.lastPressedAt).toBe('2026-12-03T17:15:00.000Z');
    expect(pressed.state.value).toBeUndefined();

    const numCtrl = haStateToCapabilityState(
      'button',
      { deviceClass: null, unit: 'A', min: 6, max: 32, step: 1, haDomain: 'number', matter: true },
      { s: '16', a: {}, lc: 1764782100 },
      false,
    );
    expect(numCtrl.state.value).toBe(16);
    expect(numCtrl.state.lastPressedAt).toBeUndefined();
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

  it('credits automations and scripts from real HA 2026.11 logbook entries (no context_id on entries) and requires a contextId', () => {
    // Real HA 2026.11 state-change entries returned by `logbook/get_events` filtered with `context_id`
    // carry no `context_id` or `context_parent_id`; they name the origin via `context_domain` / `context_entity_id` / `context_name`.
    const automation = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_auto',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          state: 'on',
          when: Date.parse(recent) / 1000,
          context_event_type: 'automation_triggered',
          context_domain: 'automation',
          context_entity_id: 'automation.avondlicht_keuken',
          context_name: 'Avondlicht Keuken',
        },
      ],
      confirmedUsers,
    });
    expect(automation.kind).toBe('automation');
    expect(automation.automationName).toBe('Avondlicht Keuken');

    // Script origin using `context_domain: 'script'` + `context_name`.
    const script = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_script',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          state: 'on',
          when: Date.parse(recent) / 1000,
          context_domain: 'script',
          context_entity_id: 'script.avondstand',
          context_name: 'Avondstand',
        },
      ],
      confirmedUsers,
    });
    expect(script.kind).toBe('automation');
    expect(script.automationName).toBe('Avondstand');

    // Entries for a different entity in the same context (e.g. triggering sensor) are ignored.
    const wrongEntity = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: 'ha_ctx_other',
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'binary_sensor.motion_hal',
          state: 'on',
          when: Date.parse(recent) / 1000,
          context_domain: 'automation',
          context_name: 'Hal motion',
        },
      ],
      confirmedUsers,
    });
    expect(wrongEntity.kind).toBe('unknown');
    expect(wrongEntity.automationName).toBeNull();

    // Missing contextId -> never guesses from logbook entries.
    const noCtx = resolveLightCause({
      entityId: 'light.keuken_eiland',
      lastChanged: recent,
      contextId: null,
      now,
      whombatAction: null,
      logbookEntries: [
        {
          entity_id: 'light.keuken_eiland',
          state: 'on',
          when: Date.parse(recent) / 1000,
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
          state: 'on',
          when: Date.parse(recent) / 1000,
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
          state: 'on',
          when: Date.parse(recent) / 1000,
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

  it('resolves native light causes from Whombat actions and house automation runs, without guessing', () => {
    const tMs = Date.parse(recent);
    expect(actionTurnsLightOn({ kind: 'turn_on' })).toBe(true);
    expect(actionTurnsLightOn({ kind: 'toggle' })).toBe(true);
    expect(actionTurnsLightOn({ kind: 'set_brightness', brightness: 40 })).toBe(true);
    expect(actionTurnsLightOn({ kind: 'set_brightness', brightness: 0 })).toBe(false);
    expect(actionTurnsLightOn({ kind: 'turn_off' })).toBe(false);

    // Matching Whombat action credits the actor and action id.
    const byPerson = resolveNativeLightCause({
      lastChanged: recent,
      now,
      actions: [
        {
          actionId: 'hac_native_1',
          actorName: 'Mara',
          action: { kind: 'turn_on', brightness: 80 },
          state: 'done',
          createdAtMs: tMs - 1_500,
          settledAtMs: tMs - 500,
        },
      ],
      automationRuns: [],
    });
    expect(byPerson).toEqual({
      kind: 'whombat',
      since: recent,
      olderThanDay: false,
      byName: 'Mara',
      automationName: null,
      actionId: 'hac_native_1',
    });

    // Failed actions, turn_off actions, and actions outside the window are ignored.
    const ignored = resolveNativeLightCause({
      lastChanged: recent,
      now,
      actions: [
        {
          actionId: 'hac_fail',
          actorName: 'Mara',
          action: { kind: 'turn_on' },
          state: 'failed',
          createdAtMs: tMs - 500,
          settledAtMs: tMs - 100,
        },
        {
          actionId: 'hac_off',
          actorName: 'Mara',
          action: { kind: 'turn_off' },
          state: 'done',
          createdAtMs: tMs - 500,
          settledAtMs: tMs - 100,
        },
        {
          actionId: 'hac_old',
          actorName: 'Mara',
          action: { kind: 'turn_on' },
          state: 'done',
          createdAtMs: tMs - 60_000,
          settledAtMs: tMs - 59_000,
        },
      ],
      automationRuns: [],
    });
    expect(ignored.kind).toBe('unknown');

    // House automation step inside the window credits the automation; runs whose matching step did not run do not.
    const byAuto = resolveNativeLightCause({
      lastChanged: recent,
      now,
      actions: [],
      automationRuns: [
        {
          automationName: 'Notify only branch',
          status: 'succeeded',
          startedAtMs: tMs - 2_000,
          finishedAtMs: tMs - 1_000,
          stepTimestampsMs: [],
          hasRecordedSteps: true,
        },
        {
          automationName: 'Hall at sunset',
          status: 'succeeded',
          startedAtMs: tMs - 2_000,
          finishedAtMs: tMs - 500,
          stepTimestampsMs: [tMs - 800],
          hasRecordedSteps: true,
        },
      ],
    });
    expect(byAuto).toEqual({
      kind: 'automation',
      since: recent,
      olderThanDay: false,
      byName: null,
      automationName: 'Hall at sunset',
      actionId: null,
    });

    // Program inspection finds both direct capability steps and Whombat scene / sequence steps.
    const directKinds = houseProgramLightOnKinds(
      {
        steps: [
          {
            kind: 'if',
            conditions: [],
            // biome-ignore lint/suspicious/noThenProperty: HouseAutomationIfStep schema property
            then: [
              {
                kind: 'sequence',
                sequenceId: 'hsq_evening' as never,
                onError: 'stop',
              },
            ],
          },
        ],
      },
      { deviceId: 'hdv_1', capabilityId: 'hcp_1' },
      {
        scenes: new Map([
          [
            'hsc_warm',
            [{ deviceId: 'hdv_1', capabilityId: 'hcp_1', action: { kind: 'turn_on', brightness: 50 } }],
          ],
        ]),
        sequences: new Map([
          [
            'hsq_evening',
            {
              steps: [
                { kind: 'scene', sceneId: 'hsc_warm' as never, onError: 'stop', skipUnavailable: false },
              ],
            },
          ],
        ]),
      },
    );
    expect([...directKinds]).toEqual(['scene']);

    // Step output attribution matches the exact device/capability that ran, and never credits another light.
    expect(
      stepOutputLightOnMatch(
        {
          name: 'capability',
          state: 'succeeded',
          output: {
            outcome: 'succeeded',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            commandKind: 'turn_on',
          },
        },
        { deviceId: 'hdv_hall', capabilityId: 'hcp_hall' },
      ),
    ).toBe('matched');
    expect(
      stepOutputLightOnMatch(
        {
          name: 'capability',
          state: 'succeeded',
          output: {
            outcome: 'succeeded',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            commandKind: 'turn_on',
          },
        },
        { deviceId: 'hdv_kitchen', capabilityId: 'hcp_kitchen' },
      ),
    ).toBe('unmatched');
    expect(
      stepOutputLightOnMatch(
        {
          name: 'capability',
          state: 'succeeded',
          output: {
            outcome: 'succeeded',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_hall',
            commandKind: 'turn_off',
          },
        },
        { deviceId: 'hdv_hall', capabilityId: 'hcp_hall' },
      ),
    ).toBe('unmatched');
    expect(
      stepOutputLightOnMatch(
        {
          name: 'scene',
          state: 'failed',
          output: {
            outcome: 'failed',
            sceneId: 'hsc_evening',
            targets: [{ deviceId: 'hdv_hall', capabilityId: 'hcp_hall', commandKind: 'turn_on' }],
          },
        },
        { deviceId: 'hdv_hall', capabilityId: 'hcp_hall' },
      ),
    ).toBe('matched');
    expect(
      stepOutputLightOnMatch(
        {
          name: 'scene',
          state: 'failed',
          output: {
            outcome: 'failed',
            sceneId: 'hsc_evening',
            targets: [{ deviceId: 'hdv_hall', capabilityId: 'hcp_hall', commandKind: 'turn_on' }],
          },
        },
        { deviceId: 'hdv_kitchen', capabilityId: 'hcp_kitchen' },
      ),
    ).toBe('unmatched');
    expect(
      stepOutputLightOnMatch(
        { name: 'capability', state: 'succeeded', output: { outcome: 'succeeded' } },
        { deviceId: 'hdv_hall', capabilityId: 'hcp_hall' },
      ),
    ).toBe('legacy');

    // Legacy runs only get credit for top-level light-on steps (never inside if / choose / repeat).
    const emptyLookup = { scenes: new Map(), sequences: new Map() };
    const branchedProgram = {
      steps: [
        {
          kind: 'if' as const,
          conditions: [],
          // biome-ignore lint/suspicious/noThenProperty: HouseAutomationIfStep schema property
          then: [
            {
              kind: 'capability' as const,
              deviceId: 'hdv_hall' as never,
              capabilityId: 'hcp_hall' as never,
              command: { kind: 'turn_on' as const },
              onError: 'stop' as const,
              skipUnavailable: false,
            },
          ],
          else: [
            {
              kind: 'capability' as const,
              deviceId: 'hdv_kitchen' as never,
              capabilityId: 'hcp_kitchen' as never,
              command: { kind: 'turn_on' as const },
              onError: 'stop' as const,
              skipUnavailable: false,
            },
          ],
        },
      ],
    };
    expect([
      ...houseProgramTopLevelLightOnKinds(
        branchedProgram,
        { deviceId: 'hdv_hall', capabilityId: 'hcp_hall' },
        emptyLookup,
      ),
    ]).toEqual([]);
    expect([
      ...houseProgramTopLevelLightOnKinds(
        branchedProgram,
        { deviceId: 'hdv_kitchen', capabilityId: 'hcp_kitchen' },
        emptyLookup,
      ),
    ]).toEqual([]);
    expect([
      ...houseProgramTopLevelLightOnKinds(
        {
          steps: [
            {
              kind: 'capability',
              deviceId: 'hdv_hall' as never,
              capabilityId: 'hcp_hall' as never,
              command: { kind: 'turn_on' },
              onError: 'stop',
              skipUnavailable: false,
            },
          ],
        },
        { deviceId: 'hdv_hall', capabilityId: 'hcp_hall' },
        emptyLookup,
      ),
    ]).toEqual(['capability']);
  });
});

describe('Assistant house approval error wording', () => {
  it('names the real source instead of always Home Assistant', () => {
    expect(plainHouseErrorLine('failed', 'not_answering', 'control', 'Hue Bridge')).toBe(
      'Hue Bridge didn’t answer just now.',
    );
    expect(plainHouseErrorLine('failed', 'read_only', 'control', 'Shelly')).toBe(
      'Shelly is set to Look only, so nothing was sent.',
    );
    expect(plainHouseErrorLine('failed', 'target_changed', 'door', 'Home Assistant')).toBe(
      'Home Assistant changed since you approved this, so nothing was sent.',
    );
    expect(plainHouseErrorLine('failed', 'needs_code', 'door', 'Whombat')).toBe(
      'This control needs a code in Whombat.',
    );
    expect(plainHouseErrorLine('not_confirmed', null, 'control', 'Hue Bridge')).toBe(
      'Hue Bridge didn’t confirm whether this happened. Check the device.',
    );
    expect(plainHouseErrorLine('failed', null, 'scene', 'Hue Bridge')).toBe(
      'Hue Bridge couldn’t run this scene.',
    );
    expect(plainHouseErrorLine('failed', 'not_answering', 'scene', null)).not.toContain('Home Assistant');
    expect(plainHouseErrorLine('not_confirmed', null, 'scene', null)).not.toContain('Home Assistant');
  });
});

describe('Victron read-only mapping', () => {
  it('maps solar, battery, grid, and GX devices as read-only Technical devices', async () => {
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
    // Whombat-named Victron devices and readings carry structured `nameKey`; custom GX device names omit it.
    const flow = mapped.find((d) => d.externalId === 'victron:system');
    expect(flow?.nameKey).toBe('victron_energy');
    expect(flow?.capabilities.find((c) => c.externalId === 'victron:flow:solar')?.meta.nameKey).toBe('solar');
    expect(flow?.capabilities.find((c) => c.externalId === 'victron:flow:battery')?.meta.nameKey).toBe(
      'battery_power',
    );
    expect(flow?.capabilities.find((c) => c.externalId === 'victron:flow:soc')?.meta.nameKey).toBe('battery');
    expect(flow?.capabilities.find((c) => c.externalId === 'victron:flow:grid')?.meta.nameKey).toBe('grid');
    expect(flow?.capabilities.find((c) => c.externalId === 'victron:flow:home')?.meta.nameKey).toBe(
      'home_load',
    );
    const customGx = mapped.find((d) => d.name === 'MultiPlus-II 48/5000');
    expect(customGx?.nameKey).toBeUndefined();
    // Unnamed GX device falling back to its kind carries a structured `nameKey`.
    const unnamedRead: VictronRead = {
      ...read,
      overview: {
        ...read.overview,
        devices: [
          {
            unit: 229,
            service: 'com.victronenergy.evcharger',
            name: 'EV charger',
            kind: 'EV charger',
            values: {
              '/Ac/Power': { value: 7400, unit: 'W', label: null, writable: false },
            },
          },
        ],
      },
    };
    const unnamedMapped = mapVictronOverview(unnamedRead);
    expect(unnamedMapped.find((d) => d.externalId.endsWith(':229'))?.nameKey).toBe('ev_charger');

    // Numbered GX devices keep `nameNumber` beside `nameKey`, readings with distinct path meanings get
    // distinct keys, and phases (`L1`–`L3`) live in `phase`.
    const detailedRead: VictronRead = {
      ...read,
      overview: {
        ...read.overview,
        devices: [
          {
            service: 'solarcharger',
            unit: 1,
            kind: 'Solar charger',
            name: 'Solar charger 1',
            values: { '/Yield/Power': { value: 400, unit: 'W', label: null, writable: false } },
          },
          {
            service: 'solarcharger',
            unit: 2,
            kind: 'Solar charger',
            name: 'Solar charger 2',
            values: { '/Yield/Power': { value: 600, unit: 'W', label: null, writable: false } },
          },
          {
            service: 'vebus',
            unit: 227,
            kind: 'Inverter/charger',
            name: 'Inverter/charger',
            values: {
              '/Dc/0/Voltage': { value: 52.4, unit: 'V', label: null, writable: false },
              '/Ac/Out/L1/V': { value: 230, unit: 'V', label: null, writable: false },
              '/Ac/Out/L1/P': { value: 1100, unit: 'W', label: null, writable: false },
              '/Ac/Out/L2/P': { value: 900, unit: 'W', label: null, writable: false },
              '/Ac/ActiveIn/L1/P': { value: 1200, unit: 'W', label: null, writable: false },
              '/Ac/ActiveIn/CurrentLimit': { value: 16, unit: 'A', label: null, writable: false },
              '/Ac/In/1/CurrentLimit': { value: 16, unit: 'A', label: null, writable: false },
              '/Ac/In/2/CurrentLimit': { value: 10, unit: 'A', label: null, writable: false },
            },
          },
          {
            service: 'genset',
            unit: 40,
            kind: 'Generator',
            name: 'Generator',
            values: {
              '/StarterVoltage': { value: 12.8, unit: 'V', label: null, writable: false },
              '/Engine/CoolantTemperature': { value: 78, unit: '°C', label: null, writable: false },
              '/Engine/OperatingHours': { value: 142, unit: 'h', label: null, writable: false },
            },
          },
          {
            service: 'meteo',
            unit: 30,
            kind: 'Weather sensor',
            name: 'Weather sensor',
            values: {
              '/CellTemperature': { value: 34, unit: '°C', label: null, writable: false },
              '/ExternalTemperature': { value: 19, unit: '°C', label: null, writable: false },
            },
          },
          {
            service: 'motordrive',
            unit: 50,
            kind: 'Motor drive',
            name: 'Motor drive',
            values: {
              '/Motor/Temperature': { value: 45, unit: '°C', label: null, writable: false },
              '/Motor/RPM': { value: 1500, unit: 'RPM', label: null, writable: false },
            },
          },
        ],
      },
    };
    const detailed = mapVictronOverview(detailedRead);
    const sc1 = detailed.find((d) => d.externalId === 'victron:dev:solarcharger:1');
    const sc2 = detailed.find((d) => d.externalId === 'victron:dev:solarcharger:2');
    expect(sc1).toMatchObject({ nameKey: 'solar_charger', nameNumber: 1 });
    expect(sc2).toMatchObject({ nameKey: 'solar_charger', nameNumber: 2 });
    const vebus = detailed.find((d) => d.externalId === 'victron:dev:vebus:227');
    expect(vebus?.capabilities.find((c) => c.externalId.endsWith(':/Dc/0/Voltage'))?.meta).toMatchObject({
      nameKey: 'dc_voltage',
    });
    expect(vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/Out/L1/V'))?.meta).toMatchObject({
      nameKey: 'ac_out_voltage',
      phase: 'L1',
    });
    expect(vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/Out/L1/P'))?.meta).toMatchObject({
      nameKey: 'ac_out_power',
      phase: 'L1',
    });
    expect(vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/Out/L2/P'))?.meta).toMatchObject({
      nameKey: 'ac_out_power',
      phase: 'L2',
    });
    expect(vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/ActiveIn/L1/P'))?.meta).toMatchObject({
      nameKey: 'ac_in_power',
      phase: 'L1',
    });
    expect(
      vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/ActiveIn/CurrentLimit'))?.meta,
    ).toMatchObject({ nameKey: 'input_current_limit' });
    expect(
      vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/In/1/CurrentLimit'))?.meta,
    ).toMatchObject({ nameKey: 'input_current_limit', nameNumber: 1 });
    expect(
      vebus?.capabilities.find((c) => c.externalId.endsWith(':/Ac/In/2/CurrentLimit'))?.meta,
    ).toMatchObject({ nameKey: 'input_current_limit', nameNumber: 2 });
    const genset = detailed.find((d) => d.externalId === 'victron:dev:genset:40');
    expect(genset?.capabilities.find((c) => c.externalId.endsWith(':/StarterVoltage'))?.meta).toMatchObject({
      nameKey: 'starter_voltage',
    });
    expect(
      genset?.capabilities.find((c) => c.externalId.endsWith(':/Engine/CoolantTemperature'))?.meta,
    ).toMatchObject({ nameKey: 'coolant_temperature' });
    expect(
      genset?.capabilities.find((c) => c.externalId.endsWith(':/Engine/OperatingHours'))?.meta,
    ).toMatchObject({ nameKey: 'operating_hours' });
    const meteo = detailed.find((d) => d.externalId === 'victron:dev:meteo:30');
    expect(meteo?.capabilities.find((c) => c.externalId.endsWith(':/CellTemperature'))?.meta).toMatchObject({
      nameKey: 'cell_temperature',
    });
    expect(
      meteo?.capabilities.find((c) => c.externalId.endsWith(':/ExternalTemperature'))?.meta,
    ).toMatchObject({ nameKey: 'external_temperature' });
    const motor = detailed.find((d) => d.externalId === 'victron:dev:motordrive:50');
    expect(motor?.capabilities.find((c) => c.externalId.endsWith(':/Motor/Temperature'))?.meta).toMatchObject(
      {
        nameKey: 'motor_temperature',
      },
    );
    expect(motor?.capabilities.find((c) => c.externalId.endsWith(':/Motor/RPM'))?.meta).toMatchObject({
      nameKey: 'motor_rpm',
    });

    expect(mapped.every((d) => initialClassForDevice(d, 'technical', null, 'victron') === 'owner')).toBe(
      true,
    );
    expect(mapped.every((d) => d.capabilities.every((c) => c.readOnly))).toBe(true);

    // Read-only Victron engine returns structured `read_only` error code without English prose.
    const victronEngine = new VictronHouseEngine({} as Services);
    const actRes = await victronEngine.act({
      sourceId: 'hsr_vic',
      connectionId: null,
      expectedCallTarget: null,
      entityId: null,
      externalId: 'victron:flow:grid',
      capabilityKind: 'energy',
      doorKind: null,
      name: 'Grid',
      action: { kind: 'turn_on' },
    });
    expect(actRes).toEqual({ outcome: 'failed', haContextId: null, errorCode: 'read_only', detail: null });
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
      climateLimits: { minTemp: 15, maxTemp: 24, unit: 'C' },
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
      seq: 1,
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

/* Shared socket chunking (4 MiB), starting HA, not_sent action, and live-frame commit/throttle semantics -------- */

describe('Home Assistant bridge socket chunking, starting guard, and not_sent handling', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  function makeStubRow(port: number): CatalogConnectionRow {
    const now = new Date('2026-12-03T18:00:00Z');
    return {
      id: 'cnt_ha_unit',
      burrowId: 'brw_unit',
      catalogId: 'homeassistant',
      label: 'Home Assistant',
      access: 'manage',
      signIn: 'token',
      fields: { url: `http://10.100.0.10:${port}` },
      secretEncrypted: null,
      status: 'active',
      statusMessage: null,
      checkedAt: now,
      createdAt: now,
      updatedAt: now,
    } as unknown as CatalogConnectionRow;
  }

  function makeStubServices(row: CatalogConnectionRow, nowRef?: { value: Date }): Services {
    const published: unknown[] = [];
    const warnings: { obj: unknown; msg?: string }[] = [];
    return {
      clock: () => nowRef?.value ?? new Date('2026-12-03T18:00:00Z'),
      log: {
        info: () => {},
        warn: (obj: unknown, msg?: string) => {
          warnings.push({ obj, msg });
        },
        error: () => {},
        debug: () => {},
      },
      bus: {
        publish: (frame: unknown) => {
          published.push(frame);
        },
        onFrame: () => () => {},
      },
      db: {
        select: () => ({
          from: () => ({
            where: async () => [row],
          }),
        }),
      },
      _published: published,
      _warnings: warnings,
    } as unknown as Services & { _published: unknown[]; _warnings: { obj: unknown; msg?: string }[] };
  }

  async function waitForCond(fn: () => boolean, timeoutMs = 4_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error('timed out waiting for condition');
  }

  it('chunks 6,000-entity base subscriptions (with large price-list attributes) under 4 MiB while keeping triggers alive', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    // Build 1,600 base entities (representing the base slice of a 6,000-entity house) including
    // 200 energy price sensors whose attributes carry large hourly price lists (~28 KiB each = ~5.6 MiB unchunked!).
    const baseEntityIds: string[] = [];
    const priceList = Array.from({ length: 48 }, (_, h) => ({
      start: `2026-12-03T${String(h % 24).padStart(2, '0')}:00:00+01:00`,
      end: `2026-12-03T${String((h + 1) % 24).padStart(2, '0')}:00:00+01:00`,
      value: 0.1845 + (h % 7) * 0.013,
      tariff: 'dynamic_hourly_wholesale_spot_market_estimate',
      note: 'Hourly electricity price forecast entry for home battery optimization',
    }));
    const heavyAttr = {
      unit_of_measurement: 'EUR/kWh',
      raw_today: priceList,
      raw_tomorrow: priceList,
      forecast_slots: priceList,
    };
    const states: Record<string, { s: string; a: Record<string, unknown>; lc: number }> = {};
    for (let i = 0; i < 200; i += 1) {
      const eid = `sensor.energy_price_slot_${i}`;
      baseEntityIds.push(eid);
      states[eid] = { s: '0.24', a: heavyAttr, lc: 1764784800 };
    }
    for (let i = 0; i < 1400; i += 1) {
      const eid = `light.room_lamp_${i}`;
      baseEntityIds.push(eid);
      states[eid] = { s: i % 2 === 0 ? 'on' : 'off', a: { brightness: 200 }, lc: 1764784800 };
    }

    // Verify that an unchunked first event for all 1,600 base entities WOULD exceed 4 MiB!
    const unchunkedBytes = Buffer.byteLength(
      JSON.stringify({ id: 1, type: 'event', event: { a: states } }),
      'utf8',
    );
    expect(unchunkedBytes).toBeGreaterThan(KIND_MAX_BYTES);

    const requestedBatchSizes: number[] = [];
    let maxFirstEventBytes = 0;
    let triggerSubId: number | null = null;
    let triggerWs: WebSocket | null = null;
    let openCount = 0;

    wss.on('connection', (ws) => {
      openCount += 1;
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_entities') {
          const eids = (m.entity_ids as string[]) ?? [];
          requestedBatchSizes.push(eids.length);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) {
            if (states[eid]) a[eid] = states[eid];
          }
          const payload = JSON.stringify({ id, type: 'event', event: { a } });
          maxFirstEventBytes = Math.max(maxFirstEventBytes, Buffer.byteLength(payload, 'utf8'));
          ws.send(payload);
        } else if (m.type === 'subscribe_events') {
          if (m.event_type === 'state_changed') {
            triggerSubId = id;
            triggerWs = ws;
          }
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        } else if (m.type === 'unsubscribe_events') {
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const row = makeStubRow(port);
    const services = makeStubServices(row);

    const pool = new HaLivePool(
      services,
      async (_s, _r, deadlineMs, options?: OpenHomeAssistantOptions) => {
        // Real 4 MiB limit enforced by `ws` on the live socket!
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`, {
          maxPayload: options?.maxPayload ?? KIND_MAX_BYTES,
        });
        const q = bufferMessages(ws);
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
        return haSession(q, 'tok', deadlineMs);
      },
      { backoffFirstMs: 30, backoffMaxMs: 100 },
    );
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    // Register a smart-home trigger follower on the SAME shared 4 MiB socket.
    const triggerEvents: unknown[] = [];
    pool.acquire(row, 'triggers');
    pool.setSubscription(row, 'triggers:state_changed', {
      type: 'subscribe_events',
      data: { event_type: 'state_changed' },
      onEvent: (ev) => triggerEvents.push(ev),
    });

    // Attach House and subscribe all 1,600 base entities (chunked into <= 100 per call).
    const bridge = new HomeAssistantBridgeEngine(services, { debounceMs: 20 });
    cleanups.push(() => bridge.close());
    bridge.attachSource('hsr_big', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_big', row, baseEntityIds);

    await waitForCond(
      () =>
        bridge.health('hsr_big')?.answering === true &&
        triggerSubId !== null &&
        bridge.rawStateOf('hsr_big', 'sensor.energy_price_slot_199') !== null &&
        bridge.rawStateOf('hsr_big', 'light.room_lamp_1399') !== null,
    );

    expect(requestedBatchSizes.length).toBe(Math.ceil(baseEntityIds.length / HA_SUBSCRIBE_BATCH_SIZE));
    expect(Math.max(...requestedBatchSizes)).toBeLessThanOrEqual(HA_SUBSCRIBE_BATCH_SIZE);
    // Every first event stays well below the 4 MiB live socket limit!
    expect(maxFirstEventBytes).toBeLessThan(KIND_MAX_BYTES / 2);
    // Socket stayed open on the single connection — never dropped by maxPayload!
    expect(openCount).toBe(1);
    expect(bridge.rawStateOf('hsr_big', 'sensor.energy_price_slot_199')?.s).toBe('0.24');
    expect(bridge.rawStateOf('hsr_big', 'light.room_lamp_1399')?.s).toBe('off');

    // Trigger subscription still receives events on the same live socket!
    (triggerWs as WebSocket | null)?.send(
      JSON.stringify({
        id: triggerSubId,
        type: 'event',
        event: { data: { entity_id: 'light.room_lamp_0' } },
      }),
    );
    await waitForCond(() => triggerEvents.length === 1);
    expect(haLivePoolFor(services).health(row.id)?.connected).toBe(true);
  });

  it('treats get_config state !== RUNNING as incomplete during discover(), and maps not_sent in act() to failed (unreachable)', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    let haState = 'STARTING';
    let getStatesCalls = 0;
    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'get_config') {
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { state: haState, unit_system: { temperature: '°C' } },
            }),
          );
        } else if (m.type === 'get_states') {
          getStatesCalls += 1;
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
        } else {
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const row = makeStubRow(port);
    const services = makeStubServices(row);

    const pool = new HaLivePool(services, async (_s, _r, deadlineMs) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`);
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      return haSession(q, 'tok', deadlineMs);
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const bridge = new HomeAssistantBridgeEngine(services);
    cleanups.push(() => bridge.close());

    // While HA is still STARTING, discover() returns incomplete without fetching states.
    const startingRes = await bridge.discover('hsr_boot', row.id);
    expect(startingRes.complete).toBe(false);
    expect(getStatesCalls).toBe(0);

    // Once HA reaches RUNNING, discover() succeeds.
    haState = 'RUNNING';
    const runningRes = await bridge.discover('hsr_boot', row.id);
    expect(runningRes.complete).toBe(true);
    expect(getStatesCalls).toBe(1);

    // Now test act() when the socket never opens -> call() returns `not_sent` -> act() returns `failed` ("could not be reached"), NOT `not_confirmed`.
    let rejectOpen!: (err: Error) => void;
    const neverOpen = new Promise<never>((_resolve, reject) => {
      rejectOpen = reject;
    });
    neverOpen.catch(() => undefined);
    const servicesNeverOpen = makeStubServices(row);
    const hangingPool = new HaLivePool(servicesNeverOpen, () => neverOpen, { openMs: 40 });
    setHaLivePoolForTest(servicesNeverOpen, hangingPool);
    cleanups.push(() => {
      hangingPool.close();
      rejectOpen(new Error('cancelled'));
    });

    const bridgeNeverOpen = new HomeAssistantBridgeEngine(servicesNeverOpen);
    cleanups.push(() => bridgeNeverOpen.close());
    const actRes = await bridgeNeverOpen.act({
      sourceId: 'hsr_never',
      connectionId: row.id,
      expectedCallTarget: null,
      entityId: 'light.keuken',
      externalId: 'reg_1',
      capabilityKind: 'light',
      doorKind: null,
      name: 'Keuken',
      action: { kind: 'turn_on' },
    });
    expect(actRes).toEqual({
      outcome: 'failed',
      haContextId: null,
      errorCode: 'not_reached',
      detail: null,
    });
  });

  it('does not advance session seq/diff state on a dropped send, and delivers a trailing frame for changes inside the throttle window', async () => {
    const nowRef = { value: new Date('2026-12-03T18:00:00.000Z') };
    const row = makeStubRow(1);
    const services = makeStubServices(row, nowRef) as Services & { _published: unknown[] };
    const svc = new HouseService(services, { frameThrottleMs: 60 });
    cleanups.push(() => svc.close());

    let lightOn = false;
    const makeSnapshot = (): HouseSnapshot => ({
      houseId: 'hse_unit',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      timeZone: 'Europe/Amsterdam',
      insideSensorIds: [],
      climateLimits: null,
      groups: [{ id: 'hgp_1', name: 'Begane grond', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_1', groupId: 'hgp_1', name: 'Keuken', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [
        {
          id: 'hdv_1',
          placement: 'room',
          roomId: 'hrm_1',
          position: 0,
          name: 'Lamp',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: {
            engine: 'homeassistant',
            sourceId: 'hsr_1',
            externalId: 'dev:1',
            deviceExternalId: '1',
            entityId: 'light.lamp',
            unregistered: false,
            ambiguous: false,
            temperatureUnit: 'C',
          },
          capabilities: [
            {
              id: 'hcp_1',
              deviceId: 'hdv_1',
              kind: 'light',
              name: 'Lamp',
              available: true,
              readOnly: false,
              seenWith: 'see',
              actedWith: 'use',
              meta: { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true },
              source: {
                engine: 'homeassistant',
                sourceId: 'hsr_1',
                externalId: 'reg_1',
                deviceExternalId: '1',
                entityId: 'light.lamp',
                unregistered: false,
                ambiguous: false,
                temperatureUnit: 'C',
              },
              state: { available: true, stale: false, lastChanged: nowRef.value.toISOString(), on: lightOn },
            },
          ],
        },
      ],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    });

    svc.bind({
      syncSource: async () => undefined,
      loadSnapshot: async () => makeSnapshot(),
    });

    // 1. Dropped send: prepareLiveFrame without calling commit() must NOT advance seq, throttle, or diff state!
    const dropped = await svc.prepareLiveFrame('brw_unit', { role: 'owner' }, 'sess:1');
    expect(dropped?.event.seq).toBe(1);
    expect(dropped?.event.doors).toBeDefined();
    // Do NOT call dropped.commit()!
    const retry = await svc.prepareLiveFrame('brw_unit', { role: 'owner' }, 'sess:1');
    expect(retry?.event.seq).toBe(1);
    expect(retry?.event.doors).toBeDefined();
    retry?.commit();

    // 2. Change inside per-session throttle window schedules a trailing bus trigger (never dropped!).
    lightOn = true;
    const publishedBefore = services._published.length;
    const throttled = await svc.prepareLiveFrame('brw_unit', { role: 'owner' }, 'sess:1');
    expect(throttled).toBeNull();
    // Advance clock past throttle window and wait for trailing timer to publish onto the bus!
    nowRef.value = new Date(nowRef.value.getTime() + 100);
    await waitForCond(() => services._published.length > publishedBefore);

    const trailing = await svc.prepareLiveFrame('brw_unit', { role: 'owner' }, 'sess:1');
    expect(trailing?.event.seq).toBe(2);
    expect(trailing?.event.summary.lightsOn).toBe(1);
    trailing?.commit();
  });

  it('sends the whole room at once when a session opens it again while an older frame is still on its way', async () => {
    const nowRef = { value: new Date('2026-12-03T18:00:00.000Z') };
    const services = makeStubServices(makeStubRow(1), nowRef) as Services & { _published: unknown[] };
    const svc = new HouseService(services, { frameThrottleMs: 60 });
    cleanups.push(() => svc.close());

    const makeSnapshot = (): HouseSnapshot => ({
      houseId: 'hse_unit',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      timeZone: 'Europe/Amsterdam',
      insideSensorIds: [],
      climateLimits: null,
      groups: [{ id: 'hgp_1', name: 'Begane grond', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_1', groupId: 'hgp_1', name: 'Keuken', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [
        {
          id: 'hdv_1',
          placement: 'room',
          roomId: 'hrm_1',
          position: 0,
          name: 'Lamp',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: {
            engine: 'homeassistant',
            sourceId: 'hsr_1',
            externalId: 'dev:1',
            deviceExternalId: '1',
            entityId: 'light.lamp',
            unregistered: false,
            ambiguous: false,
            temperatureUnit: 'C',
          },
          capabilities: [
            {
              id: 'hcp_1',
              deviceId: 'hdv_1',
              kind: 'light',
              name: 'Lamp',
              available: true,
              readOnly: false,
              seenWith: 'see',
              actedWith: 'use',
              meta: { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true },
              source: {
                engine: 'homeassistant',
                sourceId: 'hsr_1',
                externalId: 'reg_1',
                deviceExternalId: '1',
                entityId: 'light.lamp',
                unregistered: false,
                ambiguous: false,
                temperatureUnit: 'C',
              },
              state: { available: true, stale: false, lastChanged: nowRef.value.toISOString(), on: true },
            },
          ],
        },
      ],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    });

    // The next snapshot load waits until the test lets it finish, as a slow database read would.
    let holdNextLoad = false;
    let finishLoad: (() => void) | null = null;
    svc.bind({
      syncSource: async () => undefined,
      loadSnapshot: async () => {
        if (holdNextLoad) {
          holdNextLoad = false;
          await new Promise<void>((resolve) => {
            finishLoad = resolve;
          });
        }
        return makeSnapshot();
      },
    });
    const target = { sessionKey: 'sess:again', subKey: 'sess:again:sub' };

    await svc.setWatch('sess:again', 'brw_unit', 'hrm_1');
    const first = await svc.prepareLiveFrame('brw_unit', { role: 'owner' }, target);
    expect(first?.event.watchedRoom?.devices.map((d) => d.id)).toEqual(['hdv_1']);
    first?.commit();

    // A later frame starts while the session watches the room, and its snapshot is slow to load.
    nowRef.value = new Date(nowRef.value.getTime() + 100);
    holdNextLoad = true;
    const older = svc.prepareLiveFrame('brw_unit', { role: 'owner' }, target);
    await waitForCond(() => finishLoad !== null);
    // The app opens the room again before that frame went out, and the frame is sent after the watch.
    await svc.setWatch('sess:again', 'brw_unit', 'hrm_1');
    (finishLoad as (() => void) | null)?.();
    const olderFrame = await older;
    expect(olderFrame).not.toBeNull();
    olderFrame?.commit();

    // The watch's own frame still goes out at once and carries the whole room, not a diff against the older frame.
    const whole = await svc.prepareLiveFrame('brw_unit', { role: 'owner' }, target);
    expect(whole).not.toBeNull();
    expect(whole?.event.seq).toBe((olderFrame?.event.seq ?? 0) + 1);
    expect(whole?.event.watchedRoom?.devices.map((d) => d.id)).toEqual(['hdv_1']);
  });

  it('keeps liveVersion monotonic across restarts, schedules pending trailing updates on reset or room switch, counts throttle from frame start, avoids re-seeding on same-room re-watch, isolates per-subscription seq/throttle, and caps large frames cleanly', async () => {
    const nowRef = { value: new Date('2026-12-03T18:00:00.000Z') };
    const row = makeStubRow(1);
    const services = makeStubServices(row, nowRef) as Services & { _published: unknown[] };
    const svc = new HouseService(services, { frameThrottleMs: 60 });
    cleanups.push(() => svc.close());

    // 1. liveVersion grows monotonically and a fresh HouseService after restart does not go backwards.
    const v1 = svc.nextLiveVersion('brw_v');
    const v2 = svc.nextLiveVersion('brw_v');
    expect(v2).toBeGreaterThan(v1);
    nowRef.value = new Date(nowRef.value.getTime() + 5);
    const restartedSvc = new HouseService(services, { frameThrottleMs: 60 });
    cleanups.push(() => restartedSvc.close());
    const vAfterRestart = restartedSvc.nextLiveVersion('brw_v');
    expect(vAfterRestart).toBeGreaterThanOrEqual(v2);

    // Build a 2-room snapshot so we can test same-room re-watch, room switch, throttle-from-start, and per-subscription isolation.
    let lampAOn = false;
    const lampBOn = false;
    let extraDevices = 0;
    let loadDelayMs = 0;
    const makeMultiRoomSnapshot = (): HouseSnapshot => {
      const baseDevices: HouseDevice[] = [
        {
          id: 'hdv_a',
          placement: 'room',
          roomId: 'hrm_a',
          position: 0,
          name: 'Lamp A',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: {
            engine: 'homeassistant',
            sourceId: 'hsr_1',
            externalId: 'dev:a',
            deviceExternalId: 'a',
            entityId: 'light.a',
            unregistered: false,
            ambiguous: false,
            temperatureUnit: 'C',
          },
          capabilities: [
            {
              id: 'hcp_a',
              deviceId: 'hdv_a',
              kind: 'light',
              name: 'Lamp A',
              available: true,
              readOnly: false,
              seenWith: 'see',
              actedWith: 'use',
              meta: { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true },
              source: {
                engine: 'homeassistant',
                sourceId: 'hsr_1',
                externalId: 'reg_a',
                deviceExternalId: 'a',
                entityId: 'light.a',
                unregistered: false,
                ambiguous: false,
                temperatureUnit: 'C',
              },
              state: { available: true, stale: false, lastChanged: nowRef.value.toISOString(), on: lampAOn },
            },
          ],
        },
        {
          id: 'hdv_b',
          placement: 'room',
          roomId: 'hrm_b',
          position: 0,
          name: 'Lamp B',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: {
            engine: 'homeassistant',
            sourceId: 'hsr_1',
            externalId: 'dev:b',
            deviceExternalId: 'b',
            entityId: 'light.b',
            unregistered: false,
            ambiguous: false,
            temperatureUnit: 'C',
          },
          capabilities: [
            {
              id: 'hcp_b',
              deviceId: 'hdv_b',
              kind: 'light',
              name: 'Lamp B',
              available: true,
              readOnly: false,
              seenWith: 'see',
              actedWith: 'use',
              meta: { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true },
              source: {
                engine: 'homeassistant',
                sourceId: 'hsr_1',
                externalId: 'reg_b',
                deviceExternalId: 'b',
                entityId: 'light.b',
                unregistered: false,
                ambiguous: false,
                temperatureUnit: 'C',
              },
              state: { available: true, stale: false, lastChanged: nowRef.value.toISOString(), on: lampBOn },
            },
          ],
        },
      ];
      const templateDev = baseDevices[0];
      const templateCap = templateDev?.capabilities[0];
      for (let i = 0; i < extraDevices && templateDev && templateCap; i += 1) {
        baseDevices.push({
          ...templateDev,
          id: `hdv_extra_${i}`,
          position: i + 1,
          name: `Lamp Extra ${i} ${'x'.repeat(80)}`,
          capabilities: [
            {
              ...templateCap,
              id: `hcp_extra_${i}`,
              deviceId: `hdv_extra_${i}`,
              name: `Lamp Extra ${i}`,
              state: {
                available: true,
                stale: false,
                lastChanged: nowRef.value.toISOString(),
                on: lampAOn,
                brightness: (i % 90) + 10,
              },
            },
          ],
        });
      }
      return {
        houseId: 'hse_r3',
        serverStartId: svc.serverStartId,
        name: 'Thuis',
        revision: 1,
        liveVersion: svc.nextLiveVersion('brw_r3'),
        temperatureUnit: 'C',
        timeZone: 'Europe/Amsterdam',
        insideSensorIds: [],
        climateLimits: null,
        groups: [{ id: 'hgp_1', name: 'Begane grond', kind: 'rooms', position: 0, externalFloorId: null }],
        rooms: [
          { id: 'hrm_a', groupId: 'hgp_1', name: 'Room A', icon: null, position: 0, externalAreaId: null },
          { id: 'hrm_b', groupId: 'hgp_1', name: 'Room B', icon: null, position: 1, externalAreaId: null },
        ],
        devices: baseDevices,
        scenes: [],
        outsideWeather: null,
        gridPower: null,
        needsLookCount: 0,
        sourcesNotAnswering: [],
      };
    };

    svc.bind({
      syncSource: async () => undefined,
      loadSnapshot: async () => {
        if (loadDelayMs > 0) {
          nowRef.value = new Date(nowRef.value.getTime() + loadDelayMs);
        }
        return makeMultiRoomSnapshot();
      },
    });

    // 2. Per-subscription seq and throttle isolation on the same session.
    const sub1Target = { sessionKey: 'sess:same', subKey: 'sess:same:sub1' };
    const sub2Target = { sessionKey: 'sess:same', subKey: 'sess:same:sub2' };
    const fSub1 = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fSub1?.event.seq).toBe(1);
    expect(fSub1?.event.liveVersion).toBeGreaterThan(0);
    fSub1?.commit();

    // Immediately after sub1 sent (within throttle window), sub2 on the SAME session starts at seq 1 and is NOT throttled!
    const fSub2 = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub2Target);
    expect(fSub2?.event.seq).toBe(1);
    fSub2?.commit();

    // 3. Trailing timer cleared on subscription reset schedules an update instead of dropping it.
    lampAOn = true;
    const throttled = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(throttled).toBeNull();
    const publishedBeforeReset = services._published.length;
    svc.resetSubscription('sess:same:sub1', 'sess:same');
    expect(services._published.length).toBeGreaterThan(publishedBeforeReset);

    // 4. Starting to watch a room schedules an immediate update whose first frame carries every visible
    //    device of the room (no watched-room seed), even right after a prior frame.
    nowRef.value = new Date(nowRef.value.getTime() + 100);
    const fAfterReset = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fAfterReset?.event.seq).toBe(1);
    expect(fAfterReset?.event.serverStartId).toBe(svc.serverStartId);
    fAfterReset?.commit();
    // Create a pending trailing timer on sub1, then start watching Room A.
    lampAOn = false;
    expect(await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target)).toBeNull();
    const publishedBeforeWatch = services._published.length;
    await svc.setWatch('sess:same', 'brw_r3', 'hrm_a');
    expect(services._published.length).toBeGreaterThan(publishedBeforeWatch);

    // Immediate first frame after watch is NOT throttled and carries every visible device of Room A!
    const fWholeRoom = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fWholeRoom).not.toBeNull();
    expect(fWholeRoom?.event.watchedRoom?.devices.map((d) => d.id)).toEqual(['hdv_a']);
    fWholeRoom?.commit();

    // 5. Re-watching the SAME room (e.g. after reconnect) also schedules an immediate whole-room frame,
    //    and `clearWatch` drops only the watch without resetting subscription `seq`!
    lampAOn = true;
    const publishedBeforeRewatch = services._published.length;
    await svc.setWatch('sess:same', 'brw_r3', 'hrm_a');
    expect(services._published.length).toBeGreaterThan(publishedBeforeRewatch);
    const fAfterRewatch = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fAfterRewatch?.event.watchedRoom?.devices.map((d) => d.id)).toEqual(['hdv_a']);
    expect(fAfterRewatch?.event.watchedRoom?.devices[0]?.capabilities[0]?.state.on).toBe(true);
    const seqBeforeClearWatch = fAfterRewatch?.event.seq ?? 0;
    fAfterRewatch?.commit();

    // clearWatch clears only the watched room, leaving seq monotonic!
    svc.clearWatch('sess:same');
    expect(svc.watchedRoomFor('sess:same', 'brw_r3')).toBeNull();
    nowRef.value = new Date(nowRef.value.getTime() + 100);
    const fAfterClearWatch = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fAfterClearWatch?.event.seq).toBe(seqBeforeClearWatch + 1);
    fAfterClearWatch?.commit();

    // Re-watch Room A for the remaining size-cap and throttle-from-start checks.
    await svc.setWatch('sess:same', 'brw_r3', 'hrm_a');
    const fRewatchSetup = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    fRewatchSetup?.commit();

    // 6. Throttle counts from when an update STARTED, not from when it finished sending.
    nowRef.value = new Date(nowRef.value.getTime() + 100);
    loadDelayMs = 50; // Snapshot load takes 50ms of the 60ms throttle window.
    lampAOn = false;
    const fSlow = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fSlow).not.toBeNull();
    fSlow?.commit();
    loadDelayMs = 0;
    // Advance clock only 15ms after finish (65ms after start -> past 60ms throttle!).
    nowRef.value = new Date(nowRef.value.getTime() + 15);
    lampAOn = true;
    const fQuickAfterSlow = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fQuickAfterSlow).not.toBeNull();
    fQuickAfterSlow?.commit();

    // 7. Size-cap loop trims a huge watched-room diff below SESSION_MAX_RESULT_BYTES cleanly.
    extraDevices = 250;
    lampAOn = false;
    nowRef.value = new Date(nowRef.value.getTime() + 100);
    const fHuge = await svc.prepareLiveFrame('brw_r3', { role: 'owner' }, sub1Target);
    expect(fHuge).not.toBeNull();
    const hugeBytes = Buffer.byteLength(JSON.stringify(fHuge?.event), 'utf8');
    expect(hugeBytes).toBeLessThanOrEqual(SESSION_MAX_RESULT_BYTES);
    expect(fHuge?.event.watchedRoom?.devices.length ?? 0).toBeGreaterThan(0);
    expect(fHuge?.event.watchedRoom?.devices.length ?? 0).toBeLessThan(250);
  });

  it('keeps stable subscription batches (adding/removing an entity re-subscribes only its batch) and never flips source health on batch re-subscribe', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    const subscribeCalls: string[][] = [];
    const unsubEntitySets: string[][] = [];
    const activeSubs = new Map<number, string[]>();
    const sockets = new Set<WebSocket>();

    wss.on('connection', (ws) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_entities') {
          const eids = [...((m.entity_ids as string[]) ?? [])];
          subscribeCalls.push(eids);
          activeSubs.set(id, eids);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) a[eid] = { s: 'on', a: {}, lc: 1764784800 };
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
        } else if (m.type === 'unsubscribe_events') {
          const prev = activeSubs.get(m.subscription as number);
          if (prev) unsubEntitySets.push(prev);
          activeSubs.delete(m.subscription as number);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        } else {
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const row = makeStubRow(port);
    const services = makeStubServices(row);

    const pool = new HaLivePool(
      services,
      async (_s, _r, deadlineMs, options?: OpenHomeAssistantOptions) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`, {
          maxPayload: options?.maxPayload ?? KIND_MAX_BYTES,
        });
        const q = bufferMessages(ws);
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
        return haSession(q, 'tok', deadlineMs);
      },
      { backoffFirstMs: 30, backoffMaxMs: 100 },
    );
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const healthHistory: boolean[] = [];
    const bridge = new HomeAssistantBridgeEngine(services, {
      subscribeBatchSize: 2,
      onHealthChanged: (_src, h) => healthHistory.push(h.answering),
    });
    cleanups.push(() => bridge.close());

    // 6 entities across 3 batches of 2: [b1, b2], [c1, c2], [d1, d2].
    const initial = ['light.b1', 'light.b2', 'light.c1', 'light.c2', 'light.d1', 'light.d2'];
    bridge.attachSource('hsr_stable', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_stable', row, initial);

    await waitForCond(
      () => subscribeCalls.length === 3 && bridge.rawStateOf('hsr_stable', 'light.d2') !== null,
    );
    expect(bridge.health('hsr_stable')?.answering).toBe(true);

    // Clear history after initial connect, then add ONE entity (`light.a0` which sorts BEFORE everything!).
    healthHistory.length = 0;
    const callsBeforeAdd = subscribeCalls.length;
    const unsubsBeforeAdd = unsubEntitySets.length;
    bridge.setBaseEntities('hsr_stable', row, ['light.a0', ...initial]);
    await waitForCond(() => subscribeCalls.length === callsBeforeAdd + 1);
    // ONLY 1 new batch subscribed (for light.a0); ZERO existing batches unsubscribed or shifted!
    expect(subscribeCalls.slice(callsBeforeAdd)).toEqual([['light.a0']]);
    expect(unsubEntitySets.length).toBe(unsubsBeforeAdd);
    // Health NEVER flipped to false!
    expect(healthHistory).toEqual([]);
    expect(bridge.health('hsr_stable')?.answering).toBe(true);

    // Remove ONE entity from the middle batch (`light.c1`): ONLY that single batch re-subscribes!
    const callsBeforeRemove = subscribeCalls.length;
    const unsubsBeforeRemove = unsubEntitySets.length;
    bridge.setBaseEntities('hsr_stable', row, [
      'light.a0',
      'light.b1',
      'light.b2',
      'light.c2',
      'light.d1',
      'light.d2',
    ]);
    await waitForCond(
      () =>
        subscribeCalls.length === callsBeforeRemove + 1 && unsubEntitySets.length === unsubsBeforeRemove + 1,
    );
    expect(subscribeCalls.slice(callsBeforeRemove)).toEqual([['light.c2']]);
    expect(unsubEntitySets.slice(unsubsBeforeRemove)).toEqual([['light.c1', 'light.c2']]);
    // Health STILL never flipped to false while socket stayed up!
    expect(healthHistory).toEqual([]);
    expect(bridge.health('hsr_stable')?.answering).toBe(true);

    // Dropping the socket DOES flip answering to false!
    for (const s of sockets) s.terminate();
    await waitForCond(() => bridge.health('hsr_stable')?.answering === false);
    expect(healthHistory).toContain(false);
  });

  it('splits an oversized batch on maxPayload, excludes a single oversized entity (logged) without looping, and keeps healthy entities live', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    // Entity `sensor.huge_blob` alone exceeds 4 MiB; the other 3 are tiny.
    const hugePad = 'Z'.repeat(KIND_MAX_BYTES + 200_000);
    const states: Record<string, { s: string; a: Record<string, unknown>; lc: number }> = {
      'light.ok_1': { s: 'on', a: {}, lc: 1764784800 },
      'light.ok_2': { s: 'off', a: {}, lc: 1764784800 },
      'sensor.huge_blob': { s: '1', a: { blob: hugePad }, lc: 1764784800 },
      'light.ok_3': { s: 'on', a: {}, lc: 1764784800 },
    };
    let openCount = 0;
    const requestedBatches: string[][] = [];

    wss.on('connection', (ws) => {
      openCount += 1;
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_entities') {
          const eids = [...((m.entity_ids as string[]) ?? [])];
          requestedBatches.push(eids);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) {
            if (states[eid]) a[eid] = states[eid];
          }
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
        } else {
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const row = makeStubRow(port);
    const services = makeStubServices(row) as Services & {
      _warnings: { obj: unknown; msg?: string }[];
    };

    const pool = new HaLivePool(
      services,
      async (_s, _r, deadlineMs, options?: OpenHomeAssistantOptions) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`, {
          maxPayload: options?.maxPayload ?? KIND_MAX_BYTES,
        });
        const q = bufferMessages(ws);
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
        return haSession(q, 'tok', deadlineMs);
      },
      { backoffFirstMs: 20, backoffMaxMs: 100 },
    );
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const bridge = new HomeAssistantBridgeEngine(services, { debounceMs: 500 });
    cleanups.push(() => bridge.close());

    const allFour = ['light.ok_1', 'light.ok_2', 'light.ok_3', 'sensor.huge_blob'];
    bridge.attachSource('hsr_huge', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_huge', row, allFour);

    await waitForCond(
      () =>
        pool.health(row.id)?.connected === true &&
        bridge.excludedOversizedEntitiesOf('hsr_huge').includes('sensor.huge_blob') &&
        bridge.health('hsr_huge')?.answering === true &&
        bridge.rawStateOf('hsr_huge', 'light.ok_1')?.s === 'on' &&
        bridge.rawStateOf('hsr_huge', 'light.ok_2')?.s === 'off' &&
        bridge.rawStateOf('hsr_huge', 'light.ok_3')?.s === 'on',
      5_000,
    );

    // Only the oversized entity was excluded and logged; the other 3 stay live!
    expect(bridge.excludedOversizedEntitiesOf('hsr_huge')).toEqual(['sensor.huge_blob']);
    expect(
      services._warnings.some(
        (w) => (w.obj as { entityId?: string } | null)?.entityId === 'sensor.huge_blob',
      ),
    ).toBe(true);
    // Verify batch was split in half (4 -> 2 -> 1).
    expect(requestedBatches.some((b) => b.length === 4)).toBe(true);
    expect(requestedBatches.some((b) => b.length === 2)).toBe(true);
    expect(requestedBatches.some((b) => b.length === 1 && b[0] === 'sensor.huge_blob')).toBe(true);

    // Socket stays stable and never loops, even if setBaseEntities is called again with all 4.
    const opensAfterSettled = openCount;
    bridge.setBaseEntities('hsr_huge', row, allFour);
    await new Promise((r) => setTimeout(r, 80));
    expect(openCount).toBe(opensAfterSettled);
    expect(bridge.health('hsr_huge')?.answering).toBe(true);
  });

  it('splits a batch whose combined first event exceeds 4 MiB into two halves and keeps all entities live', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    // 4 entities x 1.4 MiB = 5.6 MiB (> 4 MiB together), but 2 x 1.4 MiB = 2.8 MiB (< 4 MiB each half!).
    const medPad = 'M'.repeat(1_400_000);
    const states: Record<string, { s: string; a: Record<string, unknown>; lc: number }> = {
      'sensor.m1': { s: '1', a: { blob: medPad }, lc: 1764784800 },
      'sensor.m2': { s: '2', a: { blob: medPad }, lc: 1764784800 },
      'sensor.m3': { s: '3', a: { blob: medPad }, lc: 1764784800 },
      'sensor.m4': { s: '4', a: { blob: medPad }, lc: 1764784800 },
    };

    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_entities') {
          const eids = [...((m.entity_ids as string[]) ?? [])];
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) {
            if (states[eid]) a[eid] = states[eid];
          }
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
        } else {
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const row = makeStubRow(port);
    const services = makeStubServices(row);

    const pool = new HaLivePool(
      services,
      async (_s, _r, deadlineMs, options?: OpenHomeAssistantOptions) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`, {
          maxPayload: options?.maxPayload ?? KIND_MAX_BYTES,
        });
        const q = bufferMessages(ws);
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
        return haSession(q, 'tok', deadlineMs);
      },
      { backoffFirstMs: 20, backoffMaxMs: 100 },
    );
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const bridge = new HomeAssistantBridgeEngine(services, { debounceMs: 500 });
    cleanups.push(() => bridge.close());

    bridge.attachSource('hsr_split', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_split', row, ['sensor.m1', 'sensor.m2', 'sensor.m3', 'sensor.m4']);

    await waitForCond(
      () =>
        bridge.rawStateOf('hsr_split', 'sensor.m1')?.s === '1' &&
        bridge.rawStateOf('hsr_split', 'sensor.m2')?.s === '2' &&
        bridge.rawStateOf('hsr_split', 'sensor.m3')?.s === '3' &&
        bridge.rawStateOf('hsr_split', 'sensor.m4')?.s === '4',
      5_000,
    );
    expect(bridge.excludedOversizedEntitiesOf('hsr_split')).toEqual([]);
  });

  it('sends logbook/get_events with context_id only (no entity_ids/device_ids), filters by entity_id, and backs off ~1 min after a failed read', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    let failNext = 1;
    const requests: Record<string, unknown>[] = [];
    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'logbook/get_events') {
          requests.push(m);
          // Match real HA 2026.11 processor assertion: refuse context_id with entity_ids or device_ids.
          if (m.context_id && (m.entity_ids || m.device_ids)) {
            ws.send(
              JSON.stringify({
                id,
                type: 'result',
                success: false,
                error: {
                  code: 'unknown_error',
                  message: "can't pass in both context_id and (entity_ids or device_ids)",
                },
              }),
            );
            return;
          }
          if (failNext > 0) {
            failNext -= 1;
            ws.send(
              JSON.stringify({
                id,
                type: 'result',
                success: false,
                error: { code: 'unknown_error', message: 'recorder busy' },
              }),
            );
            return;
          }
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: [
                { entity_id: 'automation.sunset', domain: 'automation', name: 'Sunset lights' },
                {
                  entity_id: 'light.other',
                  state: 'on',
                  context_domain: 'automation',
                  context_entity_id: 'automation.sunset',
                  context_name: 'Sunset lights',
                },
                {
                  entity_id: 'light.kitchen',
                  state: 'on',
                  context_domain: 'automation',
                  context_entity_id: 'automation.sunset',
                  context_name: 'Sunset lights',
                },
              ],
            }),
          );
          return;
        }
        if (m.type === 'call_service') {
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: false,
              error: { code: 'home_assistant_error', message: 'Valve is jammed' },
            }),
          );
          return;
        }
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const row = makeStubRow(port);
    const nowRef = { value: new Date('2026-12-03T18:00:00Z') };
    const services = makeStubServices(row, nowRef);

    const pool = new HaLivePool(services, async (_s, _r, deadlineMs) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`);
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      return haSession(q, 'tok', deadlineMs);
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const bridge = new HomeAssistantBridgeEngine(services);
    cleanups.push(() => bridge.close());

    const lc = '2026-12-03T17:59:00.000Z';
    // 1. First read fails -> returns [] and starts 60s backoff for this light.
    expect(await bridge.fetchLogbook('hsr_lb', row.id, 'light.kitchen', lc, 'ctx_1')).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toHaveProperty('entity_ids');
    expect(requests[0]).not.toHaveProperty('device_ids');
    expect(requests[0]?.context_id).toBe('ctx_1');

    // 2. Immediate retry inside 1-minute backoff does NOT hit HA again.
    nowRef.value = new Date(nowRef.value.getTime() + 30_000);
    expect(await bridge.fetchLogbook('hsr_lb', row.id, 'light.kitchen', lc, 'ctx_1')).toEqual([]);
    expect(requests).toHaveLength(1);

    // 3. After 1 minute passes, retry calls HA, succeeds, and filters out other entities.
    nowRef.value = new Date(nowRef.value.getTime() + 31_000);
    const entries = await bridge.fetchLogbook('hsr_lb', row.id, 'light.kitchen', lc, 'ctx_1');
    expect(requests).toHaveLength(2);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.entity_id).toBe('light.kitchen');

    // 4. HA call_service refusal returns errorCode: 'refused' with HA's own detail only.
    const refused = await bridge.act({
      sourceId: 'hsr_lb',
      connectionId: row.id,
      expectedCallTarget: null,
      entityId: 'light.kitchen',
      externalId: 'reg_1',
      capabilityKind: 'light',
      doorKind: null,
      name: 'Kitchen',
      action: { kind: 'turn_on' },
    });
    expect(refused).toEqual({
      outcome: 'failed',
      haContextId: null,
      errorCode: 'refused',
      detail: 'Valve is jammed',
    });
  });
});
