/**
 * Integration tests for Stream S5 (Move all matched, KNX setpoint shift + UI-created KNX entities,
 * Nibe coil-address matching + owner confirmation, NibeGW guided handover + read-only relay configuration,
 * and backward-compatibility projection below `HOUSE_HEATING_MOVES_MINOR`).
 *
 * Needs Postgres: exercises durable move preparation, switch, check, confirm and rollback commits alongside
 * stored inventory snapshots and bridge-hidden rows in one database.
 */
import {
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  type HouseServiceInstanceInfo,
  type HouseServiceNativeDevice,
  newId,
} from '@whombat/core';
import { HOUSE_HEATING_MOVES_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  burrows,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseInventories,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { houseMovePrepare } from './commands-moving';
import { normalizeHaKnxUiEntityConfig } from './ha-inventory';
import { setHouseMoveGatesForTest } from './move-gates';
import {
  checkHouseMove,
  confirmHouseMove,
  getHouseMove,
  prepareHouseMove,
  readHouseMoveMatches,
  readHouseMovePreview,
  rollbackHouseMove,
  switchHouseMove,
} from './moving';
import { HouseServiceRpcError } from './native-engine';
import { configureHouseNativeInstance, readHouseNativeInstances } from './native-setup';
import { houseServiceFor } from './service';

const w = useAutomationWorld();
const db = () => w.services.db;

const meta = (m: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...m,
});

const detailsOf = (err: unknown) => (err as { extra?: { details?: Record<string, unknown> } }).extra?.details;
const codeOf = (err: unknown) => detailsOf(err)?.code as string | undefined;

async function ownerAccess() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(db(), IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  return { burrow, principal };
}

let haConnId = '';
let houseId = '';
let roomId = '';
let haSourceId = '';
let hueSourceA = '';
let hueSourceB = '';
let knxSourceId = '';
let nibeSourceId = '';

// Hue device IDs
let hueA1 = '';
let hueA2 = '';
let hueB1 = '';
let hueUnmatched = '';
let hueMoving = '';
let shellyOther = '';

// KNX device IDs
let knxShiftYaml = '';
let knxDirectYaml = '';
let knxUiPorch = '';
let knxUiShift = '';

// Nibe device ID
let nibeHaPump = '';

const HUE_A_NATIVE: HouseServiceNativeDevice[] = [
  {
    key: 'hue-a1',
    name: 'Living lamp 1',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Living',
    identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:01' },
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Light',
        readOnly: false,
        meta: meta({ supportsBrightness: true }),
      },
    ],
  },
  {
    key: 'hue-a2',
    name: 'Living lamp 2',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Living',
    identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:02' },
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Light',
        readOnly: false,
        meta: meta({ supportsBrightness: true }),
      },
    ],
  },
  {
    key: 'hue-moving',
    name: 'Desk lamp',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Study',
    identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:03' },
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Light',
        readOnly: false,
        meta: meta({ supportsBrightness: true }),
      },
    ],
  },
];

const HUE_B_NATIVE: HouseServiceNativeDevice[] = [
  {
    key: 'hue-b1',
    name: 'Garden spot',
    manufacturer: 'Signify',
    model: 'LCT015',
    suggestedRoom: 'Garden',
    identifiers: { zigbeeIeee: '00:17:88:01:00:bb:00:01' },
    capabilities: [
      {
        key: 'light',
        kind: 'light',
        name: 'Light',
        readOnly: false,
        meta: meta({ supportsBrightness: true }),
      },
    ],
  },
];

const KNX_NATIVE: HouseServiceNativeDevice[] = [
  {
    key: 'fn:shift-living',
    name: 'Living shift thermostat',
    manufacturer: null,
    model: null,
    suggestedRoom: 'Living',
    identifiers: { groupAddresses: ['3/1/1', '3/1/2', '3/1/6'] },
    capabilities: [
      {
        key: 'climate:3/1/6',
        kind: 'climate',
        name: 'Living shift thermostat',
        readOnly: false,
        meta: meta({ unit: '°C', min: 15, max: 28, step: 0.5 }),
        haUniqueIds: ['3/1/1_3/1/2_None_3/1/6'],
      },
    ],
  },
  {
    key: 'ga:1/4/1',
    name: 'Porch light',
    manufacturer: null,
    model: null,
    suggestedRoom: 'Porch',
    identifiers: { groupAddresses: ['1/4/1', '1/4/2'] },
    capabilities: [
      {
        key: 'light:1/4/1',
        kind: 'light',
        name: 'Porch light',
        readOnly: false,
        meta: meta(),
        haUniqueIds: ['1/4/1'],
      },
    ],
  },
  {
    key: 'fn:shift-study',
    name: 'Study shift thermostat',
    manufacturer: null,
    model: null,
    suggestedRoom: 'Study',
    identifiers: { groupAddresses: ['3/2/1', '3/2/2', '3/2/6'] },
    capabilities: [
      {
        key: 'climate:3/2/6',
        kind: 'climate',
        name: 'Study shift thermostat',
        readOnly: false,
        meta: meta({ unit: '°C', min: 15, max: 28, step: 0.5 }),
        haUniqueIds: ['3/2/1_3/2/2_None_3/2/6'],
      },
    ],
  },
  {
    key: 'fn:dual-hall',
    name: 'Hall thermostat',
    manufacturer: null,
    model: null,
    suggestedRoom: 'Hall',
    identifiers: { groupAddresses: ['3/3/1', '3/3/2', '3/3/3', '3/3/6'] },
    capabilities: [
      {
        key: 'climate:3/3/2',
        kind: 'climate',
        name: 'Hall thermostat',
        readOnly: false,
        meta: meta({ unit: '°C', min: 5, max: 35, step: 0.5 }),
        haUniqueIds: ['3/3/1_3/3/3_None_3/3/6', '3/3/1_3/3/3_3/3/2_3/3/6', '3/3/1_3/3/3_3/3/2_None'],
      },
    ],
  },
];

const NIBE_NATIVE: HouseServiceNativeDevice[] = [
  {
    key: 'nibe-f1145-10-100-1-50',
    name: 'Nibe F1145',
    manufacturer: 'Nibe',
    model: 'F1145',
    suggestedRoom: 'Utility',
    identifiers: { protocol: 'nibegw', gatewayHost: '10.100.1.50' },
    capabilities: [
      {
        key: 'reg:40004',
        kind: 'sensor',
        name: 'Outdoor temperature',
        readOnly: true,
        meta: meta({ deviceClass: 'temperature', unit: '°C' }),
        registerAddress: 40004,
      },
      {
        key: 'reg:40008',
        kind: 'sensor',
        name: 'Supply line temperature',
        readOnly: true,
        meta: meta({ deviceClass: 'temperature', unit: '°C' }),
        registerAddress: 40008,
      },
      {
        key: 'reg:43005',
        kind: 'sensor',
        name: 'Degree minutes',
        readOnly: true,
        meta: meta({ unit: 'DM' }),
        registerAddress: 43005,
      },
      {
        key: 'reg:47011',
        kind: 'button',
        name: 'Heating curve offset',
        readOnly: false,
        meta: meta({ min: -10, max: 10, step: 1 }),
        registerAddress: 47011,
      },
      {
        key: 'reg:47041',
        kind: 'button',
        name: 'Hot water comfort mode',
        readOnly: false,
        meta: meta({ min: 0, max: 2, step: 1 }),
        registerAddress: 47041,
      },
      {
        key: 'reg:47370',
        kind: 'button',
        name: 'Ventilation boost',
        readOnly: false,
        meta: meta({ min: 0, max: 4, step: 1 }),
        registerAddress: 47370,
      },
    ],
  },
];

async function insertHaDevice(input: {
  name: string;
  haDeviceId: string | null;
  haIdentifiers?: [string, string][];
  haConnections?: [string, string][];
  caps: {
    kind: HouseCapabilityKind;
    name: string;
    entityId: string;
    uniqueId: string;
    platform: string;
    readOnly: boolean;
    meta?: Partial<HouseCapabilityMeta>;
  }[];
}): Promise<string> {
  const deviceId = newId('houseDevice');
  const at = { createdAt: w.now(), updatedAt: w.now() };
  await db()
    .insert(houseDevices)
    .values({
      id: deviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name: input.name,
      deviceClass: 'everyday',
      externalId: input.haDeviceId ?? `ent:reg-${deviceId}`,
      deviceExternalId: input.haDeviceId,
      haIdentifiers: input.haIdentifiers ?? [],
      haConnections: input.haConnections ?? [],
      ...at,
    });
  for (const [position, c] of input.caps.entries()) {
    await db()
      .insert(houseCapabilities)
      .values({
        id: newId('houseCapability'),
        houseId,
        deviceId,
        sourceId: haSourceId,
        kind: c.kind,
        name: c.name,
        externalId: `reg-${deviceId}-${position}`,
        deviceExternalId: input.haDeviceId,
        entityId: c.entityId,
        readOnly: c.readOnly,
        meta: meta({
          haDomain: c.entityId.split('.')[0],
          haUniqueId: c.uniqueId,
          haPlatform: c.platform,
          ...c.meta,
        }),
        position,
        ...at,
      });
  }
  return deviceId;
}

beforeAll(async () => {
  const at = { createdAt: w.now(), updatedAt: w.now() };
  haConnId = await insertConnection(w.services, {
    catalogId: 'homeassistant',
    burrowId: w.burrowId,
    connectedById: IDS.mara,
    label: 'Home Assistant',
    fields: { url: 'http://homeassistant.example.com:8123' },
    secret: 'test-token',
    status: 'needs_reauth',
  });
  houseId = newId('house');
  haSourceId = newId('houseSource');
  hueSourceA = newId('houseSource');
  hueSourceB = newId('houseSource');
  knxSourceId = newId('houseSource');
  nibeSourceId = newId('houseSource');

  await db()
    .insert(houses)
    .values({ id: houseId, burrowId: w.burrowId, name: 'Home', ...at });
  const groupId = newId('houseGroup');
  roomId = newId('houseRoom');
  await db()
    .insert(houseGroups)
    .values({ id: groupId, houseId, name: 'Rooms', ...at });
  await db()
    .insert(houseRooms)
    .values({ id: roomId, houseId, groupId, name: 'Living', ...at });

  await db()
    .insert(houseSources)
    .values([
      {
        id: haSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'homeassistant',
        connectionId: haConnId,
        name: 'Home Assistant',
        ...at,
      },
      {
        id: hueSourceA,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-hue-a',
        nativeIntegration: 'hue',
        name: 'Hue Bridge A',
        ...at,
      },
      {
        id: hueSourceB,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-hue-b',
        nativeIntegration: 'hue',
        name: 'Hue Bridge B',
        ...at,
      },
      {
        id: knxSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-knx-1',
        nativeIntegration: 'knx',
        name: 'KNX',
        ...at,
      },
      {
        id: nibeSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-nibe-1',
        nativeIntegration: 'nibe',
        name: 'Nibe F1145',
        ...at,
      },
    ]);

  // Hue HA devices
  hueA1 = await insertHaDevice({
    name: 'Living lamp 1',
    haDeviceId: 'ha-hue-a1',
    haIdentifiers: [['hue', 'a1']],
    haConnections: [['zigbee', '00:17:88:01:00:aa:00:01']],
    caps: [
      {
        kind: 'light',
        name: 'Light',
        entityId: 'light.living_lamp_1',
        uniqueId: 'a1-light',
        platform: 'hue',
        readOnly: false,
      },
    ],
  });
  hueA2 = await insertHaDevice({
    name: 'Living lamp 2',
    haDeviceId: 'ha-hue-a2',
    haIdentifiers: [['hue', 'a2']],
    haConnections: [['zigbee', '00:17:88:01:00:aa:00:02']],
    caps: [
      {
        kind: 'light',
        name: 'Light',
        entityId: 'light.living_lamp_2',
        uniqueId: 'a2-light',
        platform: 'hue',
        readOnly: false,
      },
    ],
  });
  hueMoving = await insertHaDevice({
    name: 'Desk lamp',
    haDeviceId: 'ha-hue-moving',
    haIdentifiers: [['hue', 'moving']],
    haConnections: [['zigbee', '00:17:88:01:00:aa:00:03']],
    caps: [
      {
        kind: 'light',
        name: 'Light',
        entityId: 'light.desk_lamp',
        uniqueId: 'moving-light',
        platform: 'hue',
        readOnly: false,
      },
    ],
  });
  hueB1 = await insertHaDevice({
    name: 'Garden spot',
    haDeviceId: 'ha-hue-b1',
    haIdentifiers: [['hue', 'b1']],
    haConnections: [['zigbee', '00:17:88:01:00:bb:00:01']],
    caps: [
      {
        kind: 'light',
        name: 'Light',
        entityId: 'light.garden_spot',
        uniqueId: 'b1-light',
        platform: 'hue',
        readOnly: false,
      },
    ],
  });
  hueUnmatched = await insertHaDevice({
    name: 'Attic lamp',
    haDeviceId: 'ha-hue-unmatched',
    haIdentifiers: [['hue', 'attic']],
    haConnections: [['zigbee', '00:17:88:01:00:ff:00:99']],
    caps: [
      {
        kind: 'light',
        name: 'Light',
        entityId: 'light.attic_lamp',
        uniqueId: 'attic-light',
        platform: 'hue',
        readOnly: false,
      },
    ],
  });
  shellyOther = await insertHaDevice({
    name: 'Hall plug',
    haDeviceId: 'ha-shelly-1',
    haIdentifiers: [['shelly', 'aabbcc112233']],
    caps: [
      {
        kind: 'switch',
        name: 'Switch',
        entityId: 'switch.hall_plug',
        uniqueId: 'shelly-1',
        platform: 'shelly',
        readOnly: false,
      },
    ],
  });

  // KNX HA entities (YAML setpoint shift + UI-made light + UI-made setpoint shift thermostat)
  knxShiftYaml = await insertHaDevice({
    name: 'Living shift thermostat',
    haDeviceId: null,
    caps: [
      {
        kind: 'climate',
        name: 'Living shift thermostat',
        entityId: 'climate.living_shift',
        uniqueId: '3/1/1_3/1/2_None_3/1/6',
        platform: 'knx',
        readOnly: false,
        meta: { unit: '°C', step: 0.5 },
      },
    ],
  });
  knxDirectYaml = await insertHaDevice({
    name: 'Hall thermostat',
    haDeviceId: null,
    caps: [
      {
        kind: 'climate',
        name: 'Hall thermostat',
        entityId: 'climate.hall_direct',
        uniqueId: '3/3/1_3/3/3_3/3/2_None',
        platform: 'knx',
        readOnly: false,
        meta: { unit: '°C', min: 15, max: 24, step: 0.5 },
      },
    ],
  });
  knxUiPorch = await insertHaDevice({
    name: 'Porch light',
    haDeviceId: null,
    caps: [
      {
        kind: 'light',
        name: 'Porch light',
        entityId: 'light.porch_ui',
        uniqueId: 'knx_es_01JD3XAMPLE000000000000001',
        platform: 'knx',
        readOnly: false,
      },
    ],
  });
  knxUiShift = await insertHaDevice({
    name: 'Study shift thermostat',
    haDeviceId: null,
    caps: [
      {
        kind: 'climate',
        name: 'Study shift thermostat',
        entityId: 'climate.study_shift_ui',
        uniqueId: 'knx_es_01JD3XAMPLE000000000000002',
        platform: 'knx',
        readOnly: false,
        meta: { unit: '°C', step: 0.5 },
      },
    ],
  });

  // Nibe HA device (no hardware serial/MAC — coil addresses on unique_ids only)
  nibeHaPump = await insertHaDevice({
    name: 'Heat pump',
    haDeviceId: 'ha-nibe-pump-1',
    haIdentifiers: [['nibe_heatpump', 'entry-nibe-1']],
    caps: [
      {
        kind: 'sensor',
        name: 'Outdoor temp',
        entityId: 'sensor.nibe_outdoor_temp',
        uniqueId: 'nibe_entry_1-40004',
        platform: 'nibe_heatpump',
        readOnly: true,
        meta: { deviceClass: 'temperature', unit: '°C' },
      },
      {
        kind: 'sensor',
        name: 'Supply temp',
        entityId: 'sensor.nibe_supply_temp',
        uniqueId: 'nibe_entry_1-40008',
        platform: 'nibe_heatpump',
        readOnly: true,
        meta: { deviceClass: 'temperature', unit: '°C' },
      },
      {
        kind: 'sensor',
        name: 'Gradminuten',
        entityId: 'sensor.nibe_degree_minutes',
        uniqueId: 'nibe_entry_1-43005',
        platform: 'nibe_heatpump',
        readOnly: true,
        meta: { unit: 'GM' },
      },
      {
        kind: 'button',
        name: 'Curve offset',
        entityId: 'number.nibe_curve_offset',
        uniqueId: 'nibe_entry_1-47011',
        platform: 'nibe_heatpump',
        readOnly: false,
      },
      {
        kind: 'button',
        name: 'Hot water mode',
        entityId: 'select.nibe_hot_water_mode',
        uniqueId: 'nibe_entry_1-47041',
        platform: 'nibe_heatpump',
        readOnly: false,
      },
      {
        kind: 'button',
        name: 'Ventilation boost',
        entityId: 'select.nibe_vent_boost',
        uniqueId: 'nibe_entry_1-47370',
        platform: 'nibe_heatpump',
        readOnly: false,
      },
    ],
  });

  // Stored HA inventory snapshot with UI-created KNX entity configs normalized from `knx/get_entity_config` replies.
  const porchUi = normalizeHaKnxUiEntityConfig({
    platform: 'light',
    data: {
      entity: { name: 'Porch light' },
      knx: { ga_switch: { write: '1/4/1', state: '1/4/2', passive: [] } },
    },
  });
  const studyUi = normalizeHaKnxUiEntityConfig({
    platform: 'climate',
    data: {
      entity: { name: 'Study shift thermostat' },
      knx: {
        ga_temperature_current: { state: '3/2/1', passive: [] },
        target_temperature: {
          ga_temperature_target: { state: '3/2/2' },
          ga_setpoint_shift: { write: '3/2/6', state: '3/2/6', dpt: '6.010' },
          temperature_step: 0.2,
          setpoint_shift_min: -4,
          setpoint_shift_max: 4,
          min_temp: 16,
          max_temp: 25,
        },
      },
    },
  });
  expect(porchUi).not.toBeNull();
  expect(studyUi).not.toBeNull();

  await db()
    .insert(houseInventories)
    .values({
      houseId,
      sourceId: haSourceId,
      burrowId: w.burrowId,
      readAt: w.now(),
      snapshot: {
        haVersion: '2026.2.0',
        readWithAdminToken: true,
        missingParts: [],
        integrations: [],
        automations: [],
        scripts: [],
        scenes: [],
        helpers: [],
        notifications: [],
        appleHomeBridges: [],
        areaNames: {},
        areaFloorIds: {},
        areaLabels: {},
        entityNames: {},
        entityAreaIds: {},
        entityLabels: {},
        knxUiEntities: {
          ...(porchUi ? { 'light.porch_ui': porchUi } : {}),
          ...(studyUi ? { 'climate.study_shift_ui': studyUi } : {}),
        },
      },
      updatedAt: w.now(),
    });

  // Active move already holding `hueMoving` so Move all matched lists it as staying (`moving`).
  await w.ok(IDS.mara, houseMovePrepare, {
    scope: 'device',
    haSourceId,
    nativeSourceId: hueSourceA,
    nativeIntegration: 'hue',
    sharing: 'shared',
    devices: [
      {
        deviceId: hueMoving,
        deviceName: 'Desk lamp',
        haDeviceId: 'ha-hue-moving',
        haExternalId: 'ha-hue-moving',
        haEntityIds: ['light.desk_lamp'],
        nativeSourceId: hueSourceA,
        nativeIntegration: 'hue',
        nativeDeviceKey: 'hue-moving',
        nativeDeviceName: 'Desk lamp',
        proofs: [{ kind: 'zigbee_ieee', value: '00:17:88:01:00:aa:00:03' }],
        matchedCapabilities: [],
        unmatchedHaCapabilities: [],
        unmatchedNativeCapabilities: [],
        exposedToAppleHome: false,
      },
    ],
    dependants: {
      haAccessDenied: false,
      haAutomations: [],
      haScripts: [],
      haScenes: [],
      haGroups: [],
      haAreas: [],
      appleHomeBridges: [],
      whombatScenes: [],
      whombatForYouCount: 0,
      whombatScreens: [],
      whombatAutomations: [],
    },
  });

  setHouseMoveGatesForTest(w.services, { houseAutomationsReady: true, appleHomeBridgeReady: true });
});

function mockNativeDevices() {
  const svc = houseServiceFor(w.services);
  return vi.spyOn(svc.native, 'getCachedDevices').mockImplementation((instId: string) => {
    if (instId === 'inst-hue-a') return HUE_A_NATIVE;
    if (instId === 'inst-hue-b') return HUE_B_NATIVE;
    if (instId === 'inst-knx-1') return KNX_NATIVE;
    if (instId === 'inst-nibe-1') return NIBE_NATIVE;
    return [];
  });
}

describe('Move all matched for one shared integration', () => {
  it('previews matched devices on one bridge and lists staying devices with reasons', async () => {
    const cached = mockNativeDevices();
    try {
      const access = await ownerAccess();
      const preview = await readHouseMovePreview(
        w.services,
        access,
        { scope: 'matched', haSourceId, nativeSourceId: hueSourceA },
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(preview.scope).toBe('matched');
      expect(preview.blocks).toEqual([]);
      expect(preview.canProceed).toBe(true);
      expect(preview.devices.map((d) => d.deviceId).sort()).toEqual([hueA1, hueA2].sort());
      expect(preview.stayingDevices).toEqual([
        { deviceId: hueUnmatched, deviceName: 'Attic lamp', reason: 'unmatched' },
        { deviceId: hueMoving, deviceName: 'Desk lamp', reason: 'moving' },
        { deviceId: hueB1, deviceName: 'Garden spot', reason: 'other_source' },
      ]);
      // Other integration (Shelly) is untouched and not listed in Hue's staying devices.
      expect(preview.stayingDevices?.some((d) => d.deviceId === shellyOther)).toBe(false);

      // Older clients below HOUSE_HEATING_MOVES_MINOR cannot request `scope: 'matched'`.
      await expect(
        readHouseMovePreview(
          w.services,
          access,
          { scope: 'matched', haSourceId, nativeSourceId: hueSourceA },
          HOUSE_HEATING_MOVES_MINOR - 1,
        ),
      ).rejects.toSatisfy((err: unknown) => codeOf(err) === 'invalid_target');
    } finally {
      cached.mockRestore();
    }
  });

  it('prepares, switches, checks, rolls back, and confirms a Move all matched batch', async () => {
    const svc = houseServiceFor(w.services);
    const cached = mockNativeDevices();
    const connected = vi.spyOn(svc.native, 'connected', 'get').mockReturnValue(true);
    const fetch = vi.spyOn(svc.native, 'fetchInstanceDevices').mockImplementation(async (instId: string) => ({
      instanceId: instId,
      integration: 'hue' as const,
      title: 'Hue Bridge A',
      enabled: true,
      answering: true,
      downSince: null,
      reason: null,
      devices: (instId === 'inst-hue-a' ? HUE_A_NATIVE : []).map((d) => ({ ...d, states: {} })),
    }));
    const health = vi
      .spyOn(svc.native, 'health')
      .mockReturnValue({ answering: true } as unknown as ReturnType<typeof svc.native.health>);
    const stateOf = vi.spyOn(svc.native, 'stateOf').mockReturnValue({
      state: { available: true, stale: false, lastChanged: w.now().toISOString() },
      contextId: null,
    });

    try {
      const access = await ownerAccess();
      const { move: prepared } = await prepareHouseMove(
        w.services,
        access,
        { scope: 'matched', haSourceId, nativeSourceId: hueSourceA },
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(prepared.scope).toBe('matched');
      expect(prepared.deviceIds.sort()).toEqual([hueA1, hueA2].sort());

      const { move: switched } = await switchHouseMove(
        w.services,
        access,
        prepared.id,
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(switched.state).toBe('switched');

      const { move: checked } = await checkHouseMove(
        w.services,
        access,
        prepared.id,
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(checked.state).toBe('checked');
      expect(checked.checkResult?.devices).toHaveLength(2);
      expect(checked.checkResult?.devices[0]).toMatchObject({
        available: true,
        liveSettings: 1,
        totalSettings: 1,
        liveReadings: 0,
        totalReadings: 0,
      });

      // Older clients reading a `matched` move see `scope: 'integration'` and no new split check fields.
      const { move: olderView } = await getHouseMove(
        w.services,
        access,
        prepared.id,
        HOUSE_HEATING_MOVES_MINOR - 1,
      );
      expect(olderView.scope).toBe('integration');
      expect(olderView.checkResult?.devices[0]?.liveSettings).toBeUndefined();

      // Roll back restores both lamps to Home Assistant.
      const { move: rolledBack } = await rollbackHouseMove(
        w.services,
        access,
        prepared.id,
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(rolledBack.state).toBe('rolled_back');
      const [restoredA1] = await db().select().from(houseDevices).where(eq(houseDevices.id, hueA1));
      expect(restoredA1?.engine).toBe('homeassistant');

      // Re-prepare, switch, check and confirm.
      const { move: second } = await prepareHouseMove(
        w.services,
        access,
        { scope: 'matched', haSourceId, nativeSourceId: hueSourceA },
        HOUSE_HEATING_MOVES_MINOR,
      );
      await switchHouseMove(w.services, access, second.id, HOUSE_HEATING_MOVES_MINOR);
      await checkHouseMove(w.services, access, second.id, HOUSE_HEATING_MOVES_MINOR);
      const { move: confirmed } = await confirmHouseMove(
        w.services,
        access,
        second.id,
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(confirmed.state).toBe('confirmed');
      const [movedA2] = await db().select().from(houseDevices).where(eq(houseDevices.id, hueA2));
      expect(movedA2?.engine).toBe('native');
      expect(movedA2?.sourceId).toBe(hueSourceA);
    } finally {
      cached.mockRestore();
      connected.mockRestore();
      fetch.mockRestore();
      health.mockRestore();
      stateOf.mockRestore();
    }
  });

  it('keeps problematic matched devices in stayingDevices (needs_attention) while moving the rest', async () => {
    // Add five matched Hue devices on Bridge A: one clean, one exposed to Apple Home (bridge gate off),
    // one whose access would loosen (owner -> everyday), one with an ambiguous capability match, and one with
    // an unmatched guarded control (`move_unmatched_control` / used-by block).
    const cleanDevId = newId('houseDevice');
    const appleDevId = newId('houseDevice');
    const looserDevId = newId('houseDevice');
    const ambigDevId = newId('houseDevice');
    const usedByDevId = newId('houseDevice');
    const at = { createdAt: w.now(), updatedAt: w.now() };
    await db()
      .insert(houseDevices)
      .values([
        {
          id: cleanDevId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          externalId: 'ha-hue-clean-batch',
          deviceExternalId: 'ha-hue-clean-batch',
          entityId: 'light.clean_batch',
          name: 'Clean lamp',
          roomId,
          haIdentifiers: [['hue', 'clean-batch-id']],
          haConnections: [['zigbee', '00:17:88:01:00:aa:00:51']],
          ...at,
        },
        {
          id: appleDevId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          externalId: 'ha-hue-apple-batch',
          deviceExternalId: 'ha-hue-apple-batch',
          entityId: 'light.apple_batch',
          name: 'Apple Home lamp',
          roomId,
          haIdentifiers: [['hue', 'apple-batch-id']],
          haConnections: [['zigbee', '00:17:88:01:00:aa:00:52']],
          ...at,
        },
        {
          id: looserDevId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          externalId: 'ha-hue-looser-batch',
          deviceExternalId: 'ha-hue-looser-batch',
          entityId: 'lock.looser_batch',
          name: 'Garden lock',
          roomId,
          haIdentifiers: [['hue', 'looser-batch-id']],
          haConnections: [['zigbee', '00:17:88:01:00:aa:00:53']],
          ...at,
        },
        {
          id: ambigDevId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          externalId: 'ha-hue-ambig-batch',
          deviceExternalId: 'ha-hue-ambig-batch',
          entityId: 'light.ambig_a',
          name: 'Dual lamp',
          roomId,
          haIdentifiers: [['hue', 'ambig-batch-id']],
          haConnections: [['zigbee', '00:17:88:01:00:aa:00:54']],
          ...at,
        },
        {
          id: usedByDevId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          externalId: 'ha-hue-usedby-batch',
          deviceExternalId: 'ha-hue-usedby-batch',
          entityId: 'light.usedby_batch',
          name: 'Guard lamp',
          roomId,
          haIdentifiers: [['hue', 'usedby-batch-id']],
          haConnections: [['zigbee', '00:17:88:01:00:aa:00:55']],
          ...at,
        },
      ]);
    await db()
      .insert(houseCapabilities)
      .values([
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: cleanDevId,
          externalId: 'light.clean_batch',
          entityId: 'light.clean_batch',
          kind: 'light',
          name: 'Light',
          readOnly: false,
          position: 0,
          meta: meta({ haDomain: 'light', haPlatform: 'hue', haUniqueId: 'hue-clean-1' }),
          ...at,
        },
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: appleDevId,
          externalId: 'light.apple_batch',
          entityId: 'light.apple_batch',
          kind: 'light',
          name: 'Light',
          readOnly: false,
          position: 0,
          meta: meta({ haDomain: 'light', haPlatform: 'hue', haUniqueId: 'hue-apple-1' }),
          ...at,
        },
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: looserDevId,
          externalId: 'lock.looser_batch',
          entityId: 'lock.looser_batch',
          kind: 'lock',
          name: 'Lock',
          readOnly: true,
          position: 0,
          meta: meta({ haDomain: 'lock', haPlatform: 'hue', haUniqueId: 'hue-looser-1' }),
          ...at,
        },
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: ambigDevId,
          externalId: 'light.ambig_a',
          entityId: 'light.ambig_a',
          kind: 'light',
          name: 'Light A',
          readOnly: false,
          position: 0,
          meta: meta({ haDomain: 'light', haPlatform: 'hue', haUniqueId: 'hue-ambig-a' }),
          ...at,
        },
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: ambigDevId,
          externalId: 'light.ambig_b',
          entityId: 'light.ambig_b',
          kind: 'light',
          name: 'Light B',
          readOnly: false,
          position: 1,
          meta: meta({ haDomain: 'light', haPlatform: 'hue', haUniqueId: 'hue-ambig-b' }),
          ...at,
        },
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: usedByDevId,
          externalId: 'light.usedby_batch',
          entityId: 'light.usedby_batch',
          kind: 'light',
          name: 'Light',
          readOnly: false,
          position: 0,
          meta: meta({ haDomain: 'light', haPlatform: 'hue', haUniqueId: 'hue-usedby-1' }),
          ...at,
        },
        {
          id: newId('houseCapability'),
          houseId,
          sourceId: haSourceId,
          deviceId: usedByDevId,
          externalId: 'lock.usedby_extra',
          entityId: 'lock.usedby_extra',
          kind: 'lock',
          name: 'Extra lock',
          readOnly: false,
          position: 1,
          meta: meta({ haDomain: 'lock', haPlatform: 'hue', haUniqueId: 'hue-usedby-lock' }),
          ...at,
        },
      ]);

    const [invBefore] = await db()
      .select()
      .from(houseInventories)
      .where(eq(houseInventories.sourceId, haSourceId));
    if (!invBefore?.snapshot) throw new Error('expected inventory snapshot');
    await db()
      .update(houseInventories)
      .set({
        snapshot: {
          ...invBefore.snapshot,
          appleHomeBridges: [
            {
              key: 'hk-1',
              entryId: 'hk-1',
              title: 'HomeKit Bridge',
              mode: 'bridge',
              state: 'loaded',
              disabled: false,
              filterReadable: true,
              exposedEntityCount: 1,
              exposedDeviceCount: 1,
              sampleEntities: ['light.apple_batch'],
              filter: {
                includeEntities: ['light.apple_batch'],
                excludeEntities: [],
                includeDomains: [],
                excludeDomains: [],
                includeEntityGlobs: [],
                excludeEntityGlobs: [],
              },
            },
          ],
        },
      })
      .where(eq(houseInventories.sourceId, haSourceId));

    const svc = houseServiceFor(w.services);
    const health = vi
      .spyOn(svc.native, 'health')
      .mockReturnValue({ answering: true } as unknown as ReturnType<typeof svc.native.health>);
    const cached = vi.spyOn(svc.native, 'getCachedDevices').mockImplementation((instId: string) => {
      if (instId !== 'inst-hue-a') return [];
      return [
        {
          key: 'hue-clean-batch',
          name: 'Clean lamp',
          manufacturer: 'Signify',
          model: 'LWA001',
          suggestedRoom: 'Living',
          identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:51' },
          capabilities: [{ key: 'light', kind: 'light', name: 'Light', readOnly: false, meta: meta() }],
        },
        {
          key: 'hue-apple-batch',
          name: 'Apple Home lamp',
          manufacturer: 'Signify',
          model: 'LWA001',
          suggestedRoom: 'Living',
          identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:52' },
          capabilities: [{ key: 'light', kind: 'light', name: 'Light', readOnly: false, meta: meta() }],
        },
        {
          key: 'hue-looser-batch',
          name: 'Garden lock',
          manufacturer: 'Signify',
          model: 'LWA001',
          suggestedRoom: 'Living',
          identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:53' },
          capabilities: [{ key: 'lock', kind: 'lock', name: 'Lock', readOnly: false, meta: meta() }],
        },
        {
          key: 'hue-ambig-batch',
          name: 'Dual lamp',
          manufacturer: 'Signify',
          model: 'LWA001',
          suggestedRoom: 'Living',
          identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:54' },
          capabilities: [
            { key: 'light_1', kind: 'light', name: 'Light 1', readOnly: false, meta: meta() },
            { key: 'light_2', kind: 'light', name: 'Light 2', readOnly: false, meta: meta() },
          ],
        },
        {
          key: 'hue-usedby-batch',
          name: 'Guard lamp',
          manufacturer: 'Signify',
          model: 'LWA001',
          suggestedRoom: 'Living',
          identifiers: { zigbeeIeee: '00:17:88:01:00:aa:00:55' },
          capabilities: [{ key: 'light', kind: 'light', name: 'Light', readOnly: false, meta: meta() }],
        },
      ];
    });
    setHouseMoveGatesForTest(w.services, { houseAutomationsReady: true, appleHomeBridgeReady: false });

    try {
      const access = await ownerAccess();
      const preview = await readHouseMovePreview(
        w.services,
        access,
        { scope: 'matched', haSourceId, nativeSourceId: hueSourceA },
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(preview.blocks).toEqual([]);
      expect(preview.canProceed).toBe(true);
      expect(preview.devices.map((d) => d.deviceId)).toEqual([cleanDevId]);
      expect(preview.stayingDevices).toEqual(
        expect.arrayContaining([
          { deviceId: appleDevId, deviceName: 'Apple Home lamp', reason: 'needs_attention' },
          { deviceId: looserDevId, deviceName: 'Garden lock', reason: 'needs_attention' },
          { deviceId: ambigDevId, deviceName: 'Dual lamp', reason: 'needs_attention' },
          { deviceId: usedByDevId, deviceName: 'Guard lamp', reason: 'needs_attention' },
        ]),
      );
    } finally {
      health.mockRestore();
      cached.mockRestore();
      setHouseMoveGatesForTest(w.services, { houseAutomationsReady: true, appleHomeBridgeReady: true });
      await db()
        .update(houseInventories)
        .set({ snapshot: invBefore.snapshot })
        .where(eq(houseInventories.sourceId, haSourceId));
      for (const did of [cleanDevId, appleDevId, looserDevId, ambigDevId, usedByDevId]) {
        await db().delete(houseCapabilities).where(eq(houseCapabilities.deviceId, did));
        await db().delete(houseDevices).where(eq(houseDevices.id, did));
      }
    }
  });
});

describe('KNX setpoint shift and UI-made KNX entities', () => {
  it('pairs setpoint-shift thermostats and UI-created KNX entities by group address and forwards shift config on switch', async () => {
    const svc = houseServiceFor(w.services);
    const cached = mockNativeDevices();
    const connected = vi.spyOn(svc.native, 'connected', 'get').mockReturnValue(true);
    const fetch = vi.spyOn(svc.native, 'fetchInstanceDevices').mockImplementation(async (instId: string) => ({
      instanceId: instId,
      integration: 'knx' as const,
      title: 'KNX',
      enabled: true,
      answering: true,
      downSince: null,
      reason: null,
      devices: (instId === 'inst-knx-1' ? KNX_NATIVE : []).map((d) => ({ ...d, states: {} })),
    }));
    const configure = vi.spyOn(svc.native, 'configureInstance').mockResolvedValue({
      instance: {
        id: 'inst-knx-1',
        integration: 'knx',
        title: 'KNX',
        uniqueKey: 'knx:1',
        enabled: true,
        answering: true,
        downSince: null,
        reason: null,
        deviceCount: 3,
      },
    });

    try {
      const access = await ownerAccess();
      const preview = await readHouseMovePreview(
        w.services,
        access,
        { scope: 'integration', haSourceId, nativeSourceId: knxSourceId },
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(preview.canProceed).toBe(true);
      expect(preview.devices.map((d) => d.deviceId).sort()).toEqual(
        [knxShiftYaml, knxDirectYaml, knxUiPorch, knxUiShift].sort(),
      );
      expect(preview.entities).toEqual({ total: 4, moving: 4, staying: [] });

      const { move: prepared } = await prepareHouseMove(
        w.services,
        access,
        { scope: 'integration', haSourceId, nativeSourceId: knxSourceId },
        HOUSE_HEATING_MOVES_MINOR,
      );

      // Fail closed: if configureInstance fails, the switch refuses and the move stays prepared.
      configure.mockRejectedValueOnce(new Error('socket dropped'));
      await expect(
        switchHouseMove(w.services, access, prepared.id, HOUSE_HEATING_MOVES_MINOR),
      ).rejects.toSatisfy((err: unknown) => codeOf(err) === 'native_source_not_answering');
      const { move: stillPrepared } = await getHouseMove(
        w.services,
        access,
        prepared.id,
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(stillPrepared.state).toBe('prepared');

      // When configureInstance succeeds, each climate carries its exact matched mode (_None -> setpoint vs _<shift> -> shift),
      // HA's KNX temperature_step / meta.step in shift mode (no step in setpoint mode), and HA's min_temp/max_temp bounds.
      await switchHouseMove(w.services, access, prepared.id, HOUSE_HEATING_MOVES_MINOR);
      expect(configure).toHaveBeenLastCalledWith('inst-knx-1', {
        kind: 'knx_setpoint_shifts',
        overrides: expect.arrayContaining([
          expect.objectContaining({
            capabilityKey: 'climate:3/2/6',
            mode: 'shift',
            step: 0.2,
            min: -4,
            max: 4,
            minTemp: 16,
            maxTemp: 25,
          }),
          expect.objectContaining({
            capabilityKey: 'climate:3/3/2',
            mode: 'setpoint',
            minTemp: 15,
            maxTemp: 24,
          }),
        ]),
      });
      // YAML `_None_<shift>` thermostat with `meta.step: 0.5` gets step 0.5; setpoint-mode thermostat sends no step.
      const lastCall = configure.mock.calls.at(-1)?.[1];
      const overrides = lastCall?.kind === 'knx_setpoint_shifts' ? lastCall.overrides : [];
      expect(overrides.find((o) => o.capabilityKey === 'climate:3/1/6')).toEqual({
        capabilityKey: 'climate:3/1/6',
        mode: 'shift',
        step: 0.5,
      });
      expect(overrides.find((o) => o.capabilityKey === 'climate:3/3/2')).toEqual({
        capabilityKey: 'climate:3/3/2',
        mode: 'setpoint',
        minTemp: 15,
        maxTemp: 24,
      });

      // Clean up the KNX move row so later tests start fresh.
      await db().delete(houseMoves).where(eq(houseMoves.id, prepared.id));
    } finally {
      cached.mockRestore();
      connected.mockRestore();
      fetch.mockRestore();
      configure.mockRestore();
    }
  });
});

describe('Nibe coil matching, owner confirmation, guided handover and relay config', () => {
  it('matches Nibe by coil address, gates on owner confirmation and live read, checks readings + settings, and projects older clients', async () => {
    const svc = houseServiceFor(w.services);
    const cached = mockNativeDevices();
    const localAddr = vi.spyOn(svc.native, 'localAddress', 'get').mockReturnValue('10.100.1.20');
    const connected = vi.spyOn(svc.native, 'connected', 'get').mockReturnValue(true);
    const fetch = vi.spyOn(svc.native, 'fetchInstanceDevices').mockImplementation(async (instId: string) => ({
      instanceId: instId,
      integration: 'nibe' as const,
      title: 'Nibe F1145',
      enabled: true,
      answering: true,
      downSince: null,
      reason: null,
      devices: (instId === 'inst-nibe-1' ? NIBE_NATIVE : []).map((d) => ({ ...d, states: {} })),
    }));
    const status = vi.spyOn(svc.native, 'status').mockResolvedValue({
      ready: true,
      paused: false,
      storeVersion: 1,
      storeFloor: 1,
      integrations: [],
      instances: [
        {
          id: 'inst-nibe-1',
          integration: 'nibe',
          title: 'Nibe F1145',
          uniqueKey: 'nibe:nibegw:10.100.1.50',
          enabled: true,
          answering: true,
          downSince: null,
          reason: null,
          deviceCount: 1,
          protocol: 'nibegw',
          gatewayHost: '10.100.1.50',
          relay: null,
        },
      ],
    });

    try {
      const access = await ownerAccess();

      // 1. Matches reports single Nibe pump with owner_confirm + coil_address proofs.
      const matchRes = await readHouseMoveMatches(
        w.services,
        access,
        { haSourceId, nativeSourceId: nibeSourceId },
        HOUSE_HEATING_MOVES_MINOR,
      );
      const nibeItem = matchRes.matches.find((m) => m.deviceId === nibeHaPump);
      expect(nibeItem).toMatchObject({
        status: 'matched',
        nativeIntegration: 'nibe',
        sharing: 'takeover',
        scope: 'integration',
        requiresOwnerConfirm: true,
      });
      expect(nibeItem?.proofs.map((p) => p.kind)).toEqual(
        expect.arrayContaining(['owner_confirm', 'coil_address']),
      );

      // Older clients get compatible proofs and no `requiresOwnerConfirm`.
      const olderMatchRes = await readHouseMoveMatches(
        w.services,
        access,
        { haSourceId, nativeSourceId: nibeSourceId },
        HOUSE_HEATING_MOVES_MINOR - 1,
      );
      const olderNibe = olderMatchRes.matches.find((m) => m.deviceId === nibeHaPump);
      expect(olderNibe?.requiresOwnerConfirm).toBeUndefined();
      expect(olderNibe?.proofs.every((p) => p.kind === 'integration_uid')).toBe(true);

      // 2. Preview BEFORE gateway points at Whombat and BEFORE owner confirms:
      //    all 6 coils pair cleanly (zero ambiguous_capability_match despite 3 button settings & GM vs DM unit).
      const healthDown = vi
        .spyOn(svc.native, 'health')
        .mockReturnValue({ answering: false } as unknown as ReturnType<typeof svc.native.health>);
      const stateNone = vi.spyOn(svc.native, 'stateOf').mockReturnValue(null);
      try {
        const before = await readHouseMovePreview(
          w.services,
          access,
          { scope: 'integration', haSourceId, nativeSourceId: nibeSourceId },
          HOUSE_HEATING_MOVES_MINOR,
        );
        expect(before.canProceed).toBe(false);
        expect(before.devices[0]?.matchedCapabilities).toHaveLength(6);
        expect(before.blocks.map((b) => b.code)).toContain('owner_confirmation_required');
        expect(before.blocks.map((b) => b.code)).toContain('native_source_not_answering');
        expect(before.blocks.map((b) => b.code)).not.toContain('ambiguous_capability_match');
        expect(before.ownerConfirm).toMatchObject({
          deviceId: nibeHaPump,
          matchedCoilCount: 6,
          confirmed: false,
        });
        expect(before.handover).toMatchObject({
          gatewayHost: '10.100.1.50',
          boxAddress: '10.100.1.20',
          listenPort: 9999,
          readPort: 9999,
          writePort: 10000,
          previousTarget: null,
          relayReadOnly: true,
          liveReadVerified: false,
          totalReadings: 3,
          checkedReadings: 0,
          totalSettings: 3,
          checkedSettings: 0,
        });
      } finally {
        healthDown.mockRestore();
        stateNone.mockRestore();
      }

      // 3. After owner notes HA's address, points NibeGW at Whombat (live read), and confirms pairing:
      const healthUp = vi
        .spyOn(svc.native, 'health')
        .mockReturnValue({ answering: true } as unknown as ReturnType<typeof svc.native.health>);
      const stateLive = vi.spyOn(svc.native, 'stateOf').mockReturnValue({
        state: { available: true, stale: false, value: 4.5, lastChanged: w.now().toISOString() },
        contextId: null,
      });
      try {
        // Bare `confirmedDeviceMatch: true` without naming the pump is NOT enough; older clients see projected error code.
        const bareFlag = await readHouseMovePreview(
          w.services,
          access,
          {
            scope: 'integration',
            haSourceId,
            nativeSourceId: nibeSourceId,
            confirmedDeviceMatch: true,
            gatewayPreviousTarget: '10.100.1.10',
          },
          HOUSE_HEATING_MOVES_MINOR,
        );
        expect(bareFlag.canProceed).toBe(false);
        expect(bareFlag.blocks.map((b) => b.code)).toContain('owner_confirmation_required');

        await expect(
          prepareHouseMove(
            w.services,
            access,
            { scope: 'integration', haSourceId, nativeSourceId: nibeSourceId },
            HOUSE_HEATING_MOVES_MINOR - 1,
          ),
        ).rejects.toSatisfy((err: unknown) => {
          const details = detailsOf(err) as { code?: string; blocks?: { code: string }[] } | undefined;
          return (
            details?.code === 'no_device_match' &&
            Boolean(details.blocks?.every((b) => b.code !== 'owner_confirmation_required'))
          );
        });

        const ready = await readHouseMovePreview(
          w.services,
          access,
          {
            scope: 'integration',
            haSourceId,
            nativeSourceId: nibeSourceId,
            confirmedHaDeviceId: nibeHaPump,
            confirmedNativeDeviceKey: 'nibe-f1145-10-100-1-50',
            gatewayPreviousTarget: '10.100.1.10',
          },
          HOUSE_HEATING_MOVES_MINOR,
        );
        expect(ready.canProceed).toBe(true);
        expect(ready.blocks).toEqual([]);
        expect(ready.ownerConfirm?.confirmed).toBe(true);
        expect(ready.handover).toMatchObject({
          previousTarget: '10.100.1.10',
          liveReadVerified: true,
          checkedReadings: 3,
          totalReadings: 3,
          checkedSettings: 3,
          totalSettings: 3,
        });

        const { move: prepared } = await prepareHouseMove(
          w.services,
          access,
          {
            scope: 'integration',
            haSourceId,
            nativeSourceId: nibeSourceId,
            confirmedHaDeviceId: nibeHaPump,
            confirmedNativeDeviceKey: 'nibe-f1145-10-100-1-50',
            gatewayPreviousTarget: '10.100.1.10',
          },
          HOUSE_HEATING_MOVES_MINOR,
        );
        expect(prepared.handover?.previousTarget).toBe('10.100.1.10');

        await switchHouseMove(w.services, access, prepared.id, HOUSE_HEATING_MOVES_MINOR);
        const { move: checked } = await checkHouseMove(
          w.services,
          access,
          prepared.id,
          HOUSE_HEATING_MOVES_MINOR,
        );
        expect(checked.checkResult?.devices[0]).toMatchObject({
          available: true,
          liveReadings: 3,
          totalReadings: 3,
          liveSettings: 3,
          totalSettings: 3,
        });
        expect(checked.handover).toMatchObject({
          previousTarget: '10.100.1.10',
          checkedReadings: 3,
          totalReadings: 3,
          checkedSettings: 3,
          totalSettings: 3,
          liveReadVerified: true,
        });

        // Move back is refused while Whombat is still receiving NibeGW frames (naming the noted previous target).
        await expect(
          rollbackHouseMove(w.services, access, prepared.id, HOUSE_HEATING_MOVES_MINOR),
        ).rejects.toSatisfy((err: unknown) => {
          const details = detailsOf(err) as
            | {
                code?: string;
                nibeGatewayStillOnWhombat?: boolean;
                previousTarget?: string;
              }
            | undefined;
          return (
            details?.code === 'ha_not_answering_for_device' &&
            details.nibeGatewayStillOnWhombat === true &&
            details.previousTarget === '10.100.1.10'
          );
        });

        const { move: confirmed } = await confirmHouseMove(
          w.services,
          access,
          prepared.id,
          HOUSE_HEATING_MOVES_MINOR,
        );
        expect(confirmed.state).toBe('confirmed');
      } finally {
        healthUp.mockRestore();
        stateLive.mockRestore();
      }
    } finally {
      cached.mockRestore();
      localAddr.mockRestore();
      connected.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
    }
  });

  it('configures NibeGW side-by-side read-only relay via house.native.configure and maps invalid target errors', async () => {
    const svc = houseServiceFor(w.services);
    const isCfg = vi.spyOn(svc.native, 'isConfigured', 'get').mockReturnValue(true);
    const updatedInfo: HouseServiceInstanceInfo = {
      id: 'inst-nibe-1',
      integration: 'nibe',
      title: 'Nibe F1145',
      uniqueKey: 'nibe:nibegw:10.100.1.50',
      enabled: true,
      answering: true,
      downSince: null,
      reason: null,
      deviceCount: 1,
      protocol: 'nibegw',
      gatewayHost: '10.100.1.50',
      relay: { targetHost: '10.100.1.10', targetPort: 9999, readOnly: true },
    };
    const cfgSpy = vi.spyOn(svc.native, 'configureInstance').mockResolvedValue({ instance: updatedInfo });
    const statusSpy = vi.spyOn(svc.native, 'status').mockResolvedValue({
      ready: true,
      paused: false,
      storeVersion: 1,
      storeFloor: 1,
      integrations: [],
      instances: [updatedInfo],
    });
    const gate = vi.spyOn(w.services.newerAutomations, 'houseServiceReady').mockResolvedValue(true);

    try {
      const access = await ownerAccess();
      const res = await configureHouseNativeInstance(
        w.services,
        access,
        {
          instanceId: 'inst-nibe-1',
          patch: {
            kind: 'nibe_relay',
            relay: { targetHost: '10.100.1.10', targetPort: 9999, readOnly: true },
          },
        },
        HOUSE_HEATING_MOVES_MINOR,
      );
      expect(res.instance).toMatchObject({
        id: 'inst-nibe-1',
        protocol: 'nibegw',
        gatewayHost: '10.100.1.50',
        relay: { targetHost: '10.100.1.10', targetPort: 9999, readOnly: true },
        sourceId: nibeSourceId,
      });

      // readHouseNativeInstances omits protocol/gatewayHost/relay for older clients.
      const newerList = await readHouseNativeInstances(w.services, access, HOUSE_HEATING_MOVES_MINOR);
      expect(newerList.instances[0]?.relay).toEqual({
        targetHost: '10.100.1.10',
        targetPort: 9999,
        readOnly: true,
      });
      const olderList = await readHouseNativeInstances(w.services, access, HOUSE_HEATING_MOVES_MINOR - 1);
      expect(olderList.instances[0]?.relay).toBeUndefined();
      expect(olderList.instances[0]?.protocol).toBeUndefined();

      // Older clients get 404 on native.configure.
      await expect(
        configureHouseNativeInstance(
          w.services,
          access,
          { instanceId: 'inst-nibe-1', patch: { kind: 'nibe_relay', relay: null } },
          HOUSE_HEATING_MOVES_MINOR - 1,
        ),
      ).rejects.toThrow();

      // Non-IPv4 relay hostname is rejected with `invalid_relay_target` without reaching the house service.
      await expect(
        configureHouseNativeInstance(
          w.services,
          access,
          {
            instanceId: 'inst-nibe-1',
            patch: {
              kind: 'nibe_relay',
              relay: { targetHost: 'homeassistant.local', targetPort: 9999, readOnly: true },
            },
          },
          HOUSE_HEATING_MOVES_MINOR,
        ),
      ).rejects.toSatisfy((err: unknown) => codeOf(err) === 'invalid_relay_target');

      // Loop target error maps cleanly to `invalid_relay_target`.
      cfgSpy.mockRejectedValueOnce(
        new HouseServiceRpcError('bad_request', 'Relay target cannot be the gateway.'),
      );
      await expect(
        configureHouseNativeInstance(
          w.services,
          access,
          {
            instanceId: 'inst-nibe-1',
            patch: {
              kind: 'nibe_relay',
              relay: { targetHost: '10.100.1.50', targetPort: 9999, readOnly: true },
            },
          },
          HOUSE_HEATING_MOVES_MINOR,
        ),
      ).rejects.toSatisfy((err: unknown) => codeOf(err) === 'invalid_relay_target');
    } finally {
      isCfg.mockRestore();
      cfgSpy.mockRestore();
      statusSpy.mockRestore();
      gate.mockRestore();
    }
  });
});
