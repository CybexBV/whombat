/**
 * Postgres integration tests for Whombat-owned energy meter picks (`houses.energy_picks`):
 * seeding once from Home Assistant's `energy_prefs`, keeping the exact same energy totals before
 * and after a P1 meter moves from Home Assistant to native HomeWizard and while Home Assistant is
 * paused, owner picks winning over Home Assistant preferences and name guesses, resetting back to
 * suggestions, candidates pagination/validation/access control, and the source-usage helper for
 * switching Home Assistant off.
 *
 * Needs Postgres: the `houses.energy_picks` jsonb column (migration `0105_house_energy_picks`),
 * real move switches (`houseMovePrepare` / `houseMoveSwitch`), energy rollups over
 * `house_history_hourly`, and the encrypted session routes.
 */
import {
  type HouseCapabilityMeta,
  type HouseEnergyCandidatesResponse,
  type HouseEnergyPicksResponse,
  type HouseEnergyResponse,
  type HouseHaEnergyPrefs,
  type HouseMoveDependants,
  type HouseMoveDevicePlan,
  localDateKeyInZone,
  matchDeviceCapabilities,
  newId,
  parseCalendarDate,
  zonedMidnightUtcMs,
} from '@whombat/core';
import { HOUSE_ENERGY_PICKS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  accounts,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHistoryHourly,
  houseHistoryImports,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID, TEST_TZ } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { houseMovePrepare, houseMoveSwitch } from './commands-moving';
import { houseSyncSource } from './commands-sync';
import { houseEnergyPicksOnSources } from './energy-picks';
import { closeHistoryImportWorkers, houseHistoryImportEnqueue } from './history-import';
import { bindHouseService, closeHouseService } from './index';
import { HouseService, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

function localDayStartMs(dateKey: string): number {
  const ymd = parseCalendarDate(dateKey);
  if (!ymd) throw new Error(`bad date ${dateKey}`);
  return zonedMidnightUtcMs(ymd, TEST_TZ);
}

/** A fixed full day two days back in the house's time zone, so every bucket falls cleanly inside it. */
const DAY_KEY = localDateKeyInZone(new Date(Date.now() - 2 * DAY), TEST_TZ);
const DAY_START_MS = localDayStartMs(DAY_KEY);

const meta = (m: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...m,
});

const ENERGY_META = meta({ deviceClass: 'energy', stateClass: 'total_increasing', unit: 'kWh' });
const POWER_META = meta({ deviceClass: 'power', stateClass: 'measurement', unit: 'W' });

const P1_MAC = '5c:2f:af:10:20:30';
const P1_SERIAL = '5c2faf102030';
const P1_NATIVE_KEY = `homewizard:${P1_SERIAL}`;
const P1_HA_DEVICE = 'ha_dev_p1';

const p1UniqueId = (field: string) => `HWE-P1_${P1_SERIAL}_${field}`;

const P1_NATIVE_CAPABILITIES = [
  {
    key: 'total_power_import_t1_kwh',
    kind: 'sensor' as const,
    name: 'Tariff 1 import',
    readOnly: true,
    meta: ENERGY_META,
    haUniqueIds: [p1UniqueId('total_power_import_t1_kwh')],
  },
  {
    key: 'total_power_import_t2_kwh',
    kind: 'sensor' as const,
    name: 'Tariff 2 import',
    readOnly: true,
    meta: ENERGY_META,
    haUniqueIds: [p1UniqueId('total_power_import_t2_kwh')],
  },
  {
    key: 'total_power_import_kwh',
    kind: 'sensor' as const,
    name: 'Total import',
    readOnly: true,
    meta: ENERGY_META,
    haUniqueIds: [p1UniqueId('total_power_import_kwh')],
  },
  {
    key: 'total_power_export_t1_kwh',
    kind: 'sensor' as const,
    name: 'Tariff 1 export',
    readOnly: true,
    meta: ENERGY_META,
    haUniqueIds: [p1UniqueId('total_power_export_t1_kwh')],
  },
  {
    key: 'total_power_export_t2_kwh',
    kind: 'sensor' as const,
    name: 'Tariff 2 export',
    readOnly: true,
    meta: ENERGY_META,
    haUniqueIds: [p1UniqueId('total_power_export_t2_kwh')],
  },
  {
    key: 'active_power_w',
    kind: 'sensor' as const,
    name: 'Active power',
    readOnly: true,
    meta: POWER_META,
    haUniqueIds: [p1UniqueId('active_power_w')],
  },
];

const INITIAL_HA_PREFS: HouseHaEnergyPrefs = {
  // Explicitly pick tariff 1 + 2 (1.5 + 2.5 = 4.0 kWh) instead of the differently-valued total
  // counter (9.0 kWh), so name-guessing would produce a visibly different grid total.
  gridIn: ['sensor.p1_energy_import_t1', 'sensor.p1_energy_import_t2'],
  gridOut: ['sensor.p1_energy_export_t1', 'sensor.p1_energy_export_t2'],
  solar: ['sensor.pv_energy'],
  batteryIn: [],
  batteryOut: [],
  devices: ['sensor.wasmachine_energy'],
};

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;

let haConnId = '';
let houseId = '';
let haSourceId = '';
let nativeSourceId = '';
let roomId = '';
let p1DeviceId = '';
let pvDeviceId = '';
let washerDeviceId = '';
let dishwasherDeviceId = '';

const capIds = {
  p1ImportT1: '',
  p1ImportT2: '',
  p1ImportTotal: '',
  p1ExportT1: '',
  p1ExportT2: '',
  p1Power: '',
  pvEnergy: '',
  washerEnergy: '',
  dishwasherEnergy: '',
};

async function okResult<T>(
  client: Awaited<ReturnType<typeof m.client>>,
  op: string,
  input: unknown,
): Promise<T> {
  const ans = await client.request(op, input);
  if (ans.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  return ans.output as T;
}

function errorCodeOf(ans: { t: string; code?: string; details?: unknown }): string | undefined {
  return (ans.details as Record<string, unknown> | undefined)?.code as string | undefined;
}

async function addMember(handle: string): Promise<{ principalId: string }> {
  const accountId = newId('account');
  const principalId = newId('principal');
  const now = new Date();
  await m.t.services.db.insert(accounts).values({
    id: accountId,
    email: `${handle}@example.com`,
    name: 'Sam Member',
    createdAt: now,
    emailVerifiedAt: now,
  });
  await m.t.services.db.insert(principals).values({
    id: principalId,
    burrowId: TEST_BURROW_ID,
    kind: 'person',
    name: 'Sam Member',
    handle,
    publicKey: `ed25519:${handle}_key`,
    fingerprint: `fp_${handle}`,
    secretKeyEnc: `enc:${handle}_secret`,
    createdAt: now,
    accountId,
    initials: 'SM',
    tone: 'sage',
    memberAccess: 'talk',
  });
  return { principalId };
}

beforeAll(async () => {
  mara = await m.enroll(IDS.mara);
  setHouseServiceForTest(m.t.services, new HouseService(m.t.services, { debounceMs: 20 }));
  bindHouseService(m.t.services);
  closeHistoryImportWorkers(m.t.services);

  const db = m.t.services.db;
  const now = new Date();
  const at = { createdAt: now, updatedAt: now };

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    connectedById: IDS.mara,
    label: 'Home Assistant',
    fields: { url: 'http://homeassistant.example.com:8123' },
    secret: 'test-token',
  });

  houseId = newId('house');
  haSourceId = newId('houseSource');
  nativeSourceId = newId('houseSource');
  const groupId = newId('houseGroup');
  roomId = newId('houseRoom');
  p1DeviceId = newId('houseDevice');
  pvDeviceId = newId('houseDevice');
  washerDeviceId = newId('houseDevice');
  dishwasherDeviceId = newId('houseDevice');

  for (const key of Object.keys(capIds) as (keyof typeof capIds)[]) {
    capIds[key] = newId('houseCapability');
  }

  await db.insert(houses).values({ id: houseId, burrowId: TEST_BURROW_ID, name: 'Home', ...at });
  await db.insert(houseSources).values([
    {
      id: haSourceId,
      houseId,
      burrowId: TEST_BURROW_ID,
      engine: 'homeassistant',
      connectionId: haConnId,
      name: 'Home Assistant',
      energyPrefs: INITIAL_HA_PREFS,
      ...at,
    },
    {
      id: nativeSourceId,
      houseId,
      burrowId: TEST_BURROW_ID,
      engine: 'native',
      nativeInstanceId: 'inst-homewizard-1',
      nativeIntegration: 'homewizard',
      name: 'HomeWizard',
      ...at,
    },
  ]);
  await db.insert(houseGroups).values({ id: groupId, houseId, name: 'Rooms', ...at });
  await db.insert(houseRooms).values({ id: roomId, houseId, groupId, name: 'Utility room', ...at });

  await db.insert(houseDevices).values([
    {
      id: p1DeviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name: 'Slimme meter',
      deviceClass: 'everyday',
      externalId: P1_HA_DEVICE,
      deviceExternalId: P1_HA_DEVICE,
      haConnections: [['mac', P1_MAC]],
      ...at,
    },
    {
      id: pvDeviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name: 'Omvormer',
      deviceClass: 'everyday',
      externalId: 'ha_dev_pv',
      deviceExternalId: 'ha_dev_pv',
      ...at,
    },
    {
      id: washerDeviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name: 'Wasmachine',
      deviceClass: 'everyday',
      externalId: 'ha_dev_washer',
      deviceExternalId: 'ha_dev_washer',
      ...at,
    },
    {
      id: dishwasherDeviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name: 'Vaatwasser',
      deviceClass: 'everyday',
      externalId: 'ha_dev_dishwasher',
      deviceExternalId: 'ha_dev_dishwasher',
      ...at,
    },
  ]);

  const haCap = (
    id: string,
    deviceId: string,
    deviceExternalId: string,
    entityId: string,
    name: string,
    capMeta: HouseCapabilityMeta,
    position: number,
  ) => ({
    id,
    houseId,
    deviceId,
    sourceId: haSourceId,
    kind: 'sensor' as const,
    name,
    externalId: `reg_${entityId}`,
    deviceExternalId,
    entityId,
    readOnly: true,
    meta: capMeta,
    position,
    ...at,
  });

  await db
    .insert(houseCapabilities)
    .values([
      haCap(
        capIds.p1ImportT1,
        p1DeviceId,
        P1_HA_DEVICE,
        'sensor.p1_energy_import_t1',
        'Tariff 1 import',
        { ...ENERGY_META, haUniqueId: p1UniqueId('total_power_import_t1_kwh') },
        0,
      ),
      haCap(
        capIds.p1ImportT2,
        p1DeviceId,
        P1_HA_DEVICE,
        'sensor.p1_energy_import_t2',
        'Tariff 2 import',
        { ...ENERGY_META, haUniqueId: p1UniqueId('total_power_import_t2_kwh') },
        1,
      ),
      haCap(
        capIds.p1ImportTotal,
        p1DeviceId,
        P1_HA_DEVICE,
        'sensor.p1_energy_import_total',
        'Total import',
        { ...ENERGY_META, haUniqueId: p1UniqueId('total_power_import_kwh') },
        2,
      ),
      haCap(
        capIds.p1ExportT1,
        p1DeviceId,
        P1_HA_DEVICE,
        'sensor.p1_energy_export_t1',
        'Tariff 1 export',
        { ...ENERGY_META, haUniqueId: p1UniqueId('total_power_export_t1_kwh') },
        3,
      ),
      haCap(
        capIds.p1ExportT2,
        p1DeviceId,
        P1_HA_DEVICE,
        'sensor.p1_energy_export_t2',
        'Tariff 2 export',
        { ...ENERGY_META, haUniqueId: p1UniqueId('total_power_export_t2_kwh') },
        4,
      ),
      haCap(
        capIds.p1Power,
        p1DeviceId,
        P1_HA_DEVICE,
        'sensor.p1_power',
        'Active power',
        { ...POWER_META, haUniqueId: p1UniqueId('active_power_w') },
        5,
      ),
      haCap(capIds.pvEnergy, pvDeviceId, 'ha_dev_pv', 'sensor.pv_energy', 'Solar yield', ENERGY_META, 0),
      haCap(
        capIds.washerEnergy,
        washerDeviceId,
        'ha_dev_washer',
        'sensor.wasmachine_energy',
        'Energy',
        ENERGY_META,
        0,
      ),
      haCap(
        capIds.dishwasherEnergy,
        dishwasherDeviceId,
        'ha_dev_dishwasher',
        'sensor.vaatwasser_energy',
        'Energy',
        ENERGY_META,
        0,
      ),
    ]);

  // Seed one hourly bucket on DAY_KEY per meter with distinct values so any change in picked meters
  // changes the day's totals visibly.
  const noon = new Date(DAY_START_MS + 12 * HOUR);
  const hourly = (capabilityId: string, change: number) => ({
    capabilityId,
    bucketStart: noon,
    statKind: 'total' as const,
    unit: 'kWh',
    mean: null,
    min: null,
    max: null,
    sum: change,
    state: 100 + change,
    change,
    samples: 12,
    coveredMs: HOUR,
    origin: 'whombat' as const,
    updatedAt: now,
  });

  await db
    .insert(houseHistoryHourly)
    .values([
      hourly(capIds.p1ImportT1, 1.5),
      hourly(capIds.p1ImportT2, 2.5),
      hourly(capIds.p1ImportTotal, 9.0),
      hourly(capIds.p1ExportT1, 0.6),
      hourly(capIds.p1ExportT2, 0.4),
      hourly(capIds.pvEnergy, 3.2),
      hourly(capIds.washerEnergy, 0.5),
      hourly(capIds.dishwasherEnergy, 0.8),
    ]);
});

afterAll(() => {
  closeHistoryImportWorkers(m.t.services);
  closeHouseService(m.t.services);
});

describe('Whombat-owned energy meter picks', () => {
  it('seeds once from Home Assistant energy_prefs and keeps identical totals across a P1 move and while Home Assistant is paused', async () => {
    const db = m.t.services.db;
    const owner = await m.client(mara);
    const readDay = () =>
      okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: DAY_KEY },
      });

    // First energy read seeds houses.energy_picks from Home Assistant's energy_prefs.
    const beforeMove = await readDay();
    expect(beforeMove.totals.gridInKwh).toBeCloseTo(4.0, 6);
    expect(beforeMove.totals.gridOutKwh).toBeCloseTo(1.0, 6);
    expect(beforeMove.totals.solarKwh).toBeCloseTo(3.2, 6);
    expect(beforeMove.totals.homeKwh).toBeCloseTo(6.2, 6);
    expect(beforeMove.devices.map((d) => [d.deviceId, d.energyKwh])).toEqual([[washerDeviceId, 0.5]]);

    const [seededHouse] = await db
      .select({ energyPicks: houses.energyPicks })
      .from(houses)
      .where(eq(houses.id, houseId));
    expect(seededHouse?.energyPicks?.origin).toBe('ha_seed');
    expect(seededHouse?.energyPicks?.picks).toEqual({
      gridIn: [capIds.p1ImportT1, capIds.p1ImportT2],
      gridOut: [capIds.p1ExportT1, capIds.p1ExportT2],
      solar: [capIds.pvEnergy],
      batteryIn: [],
      batteryOut: [],
      devices: [capIds.washerEnergy],
    });

    // Helper for the Home Assistant switch-off check: before the move, all 6 picked meters are on HA.
    const onHaBefore = await houseEnergyPicksOnSources(db, houseId, haSourceId);
    expect(onHaBefore.map((r) => [r.capabilityId, r.role])).toEqual(
      expect.arrayContaining([
        [capIds.p1ImportT1, 'grid_in'],
        [capIds.p1ImportT2, 'grid_in'],
        [capIds.p1ExportT1, 'grid_out'],
        [capIds.p1ExportT2, 'grid_out'],
        [capIds.pvEnergy, 'solar'],
        [capIds.washerEnergy, 'device'],
      ]),
    );
    expect(onHaBefore).toHaveLength(6);

    // Move Slimme meter from Home Assistant to native HomeWizard.
    const p1Caps = await db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.deviceId, p1DeviceId));
    const match = matchDeviceCapabilities(
      P1_NATIVE_KEY,
      p1Caps.map((c) => ({
        id: c.id,
        externalId: c.externalId,
        entityId: c.entityId,
        name: c.name,
        kind: c.kind,
        meta: c.meta,
      })),
      P1_NATIVE_CAPABILITIES.map((c) => ({
        key: c.key,
        name: c.name,
        kind: c.kind,
        meta: c.meta,
        haUniqueIds: c.haUniqueIds,
      })),
    );
    expect(match.unmatchedHa).toEqual([]);

    const plan: HouseMoveDevicePlan = {
      deviceId: p1DeviceId,
      deviceName: 'Slimme meter',
      haDeviceId: P1_HA_DEVICE,
      haExternalId: P1_HA_DEVICE,
      haEntityIds: p1Caps.map((c) => c.entityId).filter((e): e is string => Boolean(e)),
      nativeSourceId,
      nativeIntegration: 'homewizard',
      nativeDeviceKey: P1_NATIVE_KEY,
      nativeDeviceName: 'HomeWizard P1',
      proofs: [{ kind: 'mac', value: P1_MAC }],
      matchedCapabilities: match.matched,
      unmatchedHaCapabilities: match.unmatchedHa,
      unmatchedNativeCapabilities: match.unmatchedNative,
      exposedToAppleHome: false,
    };
    const emptyDependants: HouseMoveDependants = {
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
    };
    const prep = await m.t.services.pipeline.commit(
      houseMovePrepare,
      {
        scope: 'device',
        haSourceId,
        nativeSourceId,
        nativeIntegration: 'homewizard',
        sharing: 'shared',
        devices: [plan],
        dependants: emptyDependants,
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(prep.status).toBe('ok');
    if (prep.status !== 'ok') throw new Error('prepare failed');

    const switched = await m.t.services.pipeline.commit(
      houseMoveSwitch,
      {
        moveId: prep.result.move.id,
        nativeDevices: [
          {
            key: P1_NATIVE_KEY,
            name: 'HomeWizard P1',
            capabilities: P1_NATIVE_CAPABILITIES,
          },
        ],
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(switched.status).toBe('ok');

    // After the move, energy totals and devices are identical.
    const afterMove = await readDay();
    expect(afterMove.totals).toEqual(beforeMove.totals);
    expect(afterMove.devices).toEqual(beforeMove.devices);

    // Switch-off helper now sees only the two unmoved HA meters on haSourceId, and the four P1
    // meters on nativeSourceId.
    const onHaAfter = await houseEnergyPicksOnSources(db, houseId, haSourceId);
    expect(onHaAfter.map((r) => r.capabilityId).sort()).toEqual(
      [capIds.pvEnergy, capIds.washerEnergy].sort(),
    );
    const onNativeAfter = await houseEnergyPicksOnSources(db, houseId, nativeSourceId);
    expect(onNativeAfter.map((r) => r.capabilityId).sort()).toEqual(
      [capIds.p1ImportT1, capIds.p1ImportT2, capIds.p1ExportT1, capIds.p1ExportT2].sort(),
    );

    // While Home Assistant is paused (disabled), the energy totals stay identical too.
    await db.update(houseSources).set({ enabled: false }).where(eq(houseSources.id, haSourceId));
    try {
      const whileHaPaused = await readDay();
      expect(whileHaPaused.totals).toEqual(beforeMove.totals);
      expect(whileHaPaused.devices).toEqual(beforeMove.devices);
    } finally {
      await db.update(houseSources).set({ enabled: true }).where(eq(houseSources.id, haSourceId));
    }
  });

  it('never overwrites seeded picks when Home Assistant changes energy_prefs later, and lets owner picks win', async () => {
    const db = m.t.services.db;
    const owner = await m.client(mara);
    const signer = await smartHomePrincipal.ensure(m.t.services, TEST_BURROW_ID);

    // Home Assistant later changes its own energy_prefs (different grid meter, no solar).
    const changedHaPrefs: HouseHaEnergyPrefs = {
      gridIn: ['sensor.p1_energy_import_total'],
      gridOut: [],
      solar: [],
      batteryIn: [],
      batteryOut: [],
      devices: ['sensor.vaatwasser_energy'],
    };
    const syncRes = await m.t.services.pipeline.commit(
      houseSyncSource,
      {
        sourceId: haSourceId,
        discovery: {
          complete: true,
          groups: [],
          rooms: [],
          devices: [
            {
              externalId: 'ha_dev_pv',
              deviceExternalId: 'ha_dev_pv',
              entityId: null,
              unregistered: false,
              ambiguous: false,
              name: 'Omvormer',
              externalAreaId: null,
              defaultPlacement: 'room',
              capabilities: [
                {
                  externalId: 'reg_sensor.pv_energy',
                  deviceExternalId: 'ha_dev_pv',
                  entityId: 'sensor.pv_energy',
                  unregistered: false,
                  ambiguous: false,
                  kind: 'sensor',
                  name: 'Solar yield',
                  readOnly: true,
                  meta: ENERGY_META,
                  position: 0,
                },
              ],
            },
            {
              externalId: 'ha_dev_washer',
              deviceExternalId: 'ha_dev_washer',
              entityId: null,
              unregistered: false,
              ambiguous: false,
              name: 'Wasmachine',
              externalAreaId: null,
              defaultPlacement: 'room',
              capabilities: [
                {
                  externalId: 'reg_sensor.wasmachine_energy',
                  deviceExternalId: 'ha_dev_washer',
                  entityId: 'sensor.wasmachine_energy',
                  unregistered: false,
                  ambiguous: false,
                  kind: 'sensor',
                  name: 'Energy',
                  readOnly: true,
                  meta: ENERGY_META,
                  position: 0,
                },
              ],
            },
            {
              externalId: 'ha_dev_dishwasher',
              deviceExternalId: 'ha_dev_dishwasher',
              entityId: null,
              unregistered: false,
              ambiguous: false,
              name: 'Vaatwasser',
              externalAreaId: null,
              defaultPlacement: 'room',
              capabilities: [
                {
                  externalId: 'reg_sensor.vaatwasser_energy',
                  deviceExternalId: 'ha_dev_dishwasher',
                  entityId: 'sensor.vaatwasser_energy',
                  unregistered: false,
                  ambiguous: false,
                  kind: 'sensor',
                  name: 'Energy',
                  readOnly: true,
                  meta: ENERGY_META,
                  position: 0,
                },
              ],
            },
          ],
          people: [],
          temperatureUnit: 'C',
          energyPrefs: changedHaPrefs,
        },
      },
      { burrowId: TEST_BURROW_ID, actorId: signer },
    );
    expect(syncRes.status).toBe('ok');

    // Whombat's seeded picks stayed intact — totals still use tariff 1 + 2 and solar.
    const picksAfterSync = await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks', {
      params: B,
    });
    expect(picksAfterSync.source).toBe('ha_seed');
    expect(picksAfterSync.picks.gridIn).toEqual([capIds.p1ImportT1, capIds.p1ImportT2]);
    expect(picksAfterSync.picks.solar).toEqual([capIds.pvEnergy]);

    // Owner picks win over Home Assistant's prefs and name guesses.
    const ownerSaved = await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks.set', {
      params: B,
      body: {
        picks: {
          gridIn: [capIds.p1ImportTotal],
          gridOut: [capIds.p1ExportT1, capIds.p1ExportT2],
          solar: [capIds.pvEnergy],
          batteryIn: [],
          batteryOut: [],
          devices: [capIds.washerEnergy, capIds.dishwasherEnergy],
        },
      },
    });
    expect(ownerSaved.source).toBe('owner');
    expect(ownerSaved.candidateCount).toBe(8);

    const energyWithOwner = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
      params: B,
      query: { period: 'day', date: DAY_KEY },
    });
    expect(energyWithOwner.totals.gridInKwh).toBeCloseTo(9.0, 6);
    expect(energyWithOwner.totals.gridOutKwh).toBeCloseTo(1.0, 6);
    expect(energyWithOwner.totals.solarKwh).toBeCloseTo(3.2, 6);
    expect(energyWithOwner.devices.map((d) => d.deviceId).sort()).toEqual(
      [washerDeviceId, dishwasherDeviceId].sort(),
    );

    // Resetting while Home Assistant has energy_prefs re-seeds from them, including moved originHaEntityId.
    await db
      .update(houseSources)
      .set({ energyPrefs: INITIAL_HA_PREFS })
      .where(eq(houseSources.id, haSourceId));
    const resetToHa = await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks.set', {
      params: B,
      body: { reset: true },
    });
    expect(resetToHa.source).toBe('ha_seed');
    expect(resetToHa.hasHaSuggestions).toBe(true);
    expect(resetToHa.picks.gridIn).toEqual([capIds.p1ImportT1, capIds.p1ImportT2]);

    // Resetting when Home Assistant has no energy_prefs clears stored picks and falls back to suggestions.
    await db.update(houseSources).set({ energyPrefs: null }).where(eq(houseSources.id, haSourceId));
    const resetSuggested = await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks.set', {
      params: B,
      body: { reset: true },
    });
    expect(resetSuggested.source).toBe('suggested');
    expect(resetSuggested.hasHaSuggestions).toBe(false);

    // Enqueueing a history import while energy_prefs exist seeds houses.energy_picks once inside the same commit.
    await db
      .update(houseSources)
      .set({ energyPrefs: INITIAL_HA_PREFS })
      .where(eq(houseSources.id, haSourceId));
    const enq = await m.t.services.pipeline.commit(
      houseHistoryImportEnqueue,
      {
        sourceId: haSourceId,
        deviceId: pvDeviceId,
        mappings: [
          {
            capabilityId: capIds.pvEnergy,
            haEntityId: 'sensor.pv_energy',
            statKind: 'total',
            targetUnit: 'kWh',
            haUnit: 'kWh',
            rangeStart: null,
            rangeEnd: null,
            cursorAt: null,
            importedHours: 0,
            skippedOverlapHours: 0,
            done: false,
            error: null,
          },
        ],
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(enq.status).toBe('ok');
    const [afterImport] = await db
      .select({ energyPicks: houses.energyPicks })
      .from(houses)
      .where(eq(houses.id, houseId));
    expect(afterImport?.energyPicks?.origin).toBe('ha_seed');
    expect(afterImport?.energyPicks?.picks.gridIn).toEqual([capIds.p1ImportT1, capIds.p1ImportT2]);
    await db.delete(houseHistoryImports).where(eq(houseHistoryImports.houseId, houseId));
  });

  it('lists cumulative energy candidates with search, filter and paging, rejects invalid meters, and restricts access to owner on a supported app', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_ENERGY_PICKS_MINOR - 1 });
    const { principalId } = await addMember('sam-energy-picks');
    const member = await m.client(await m.enroll(principalId));

    // Only cumulative energy sensors (8) appear; active power (W) is excluded.
    const firstPage = await okResult<HouseEnergyCandidatesResponse>(owner, 'house.energy.candidates', {
      params: B,
      query: { limit: 3 },
    });
    expect(firstPage.total).toBe(8);
    expect(firstPage.candidates).toHaveLength(3);
    expect(firstPage.nextCursor).not.toBeNull();

    const allIds = new Set(firstPage.candidates.map((i) => i.capabilityId));
    let cursor = firstPage.nextCursor;
    while (cursor) {
      const page = await okResult<HouseEnergyCandidatesResponse>(owner, 'house.energy.candidates', {
        params: B,
        query: { limit: 3, cursor },
      });
      for (const item of page.candidates) allIds.add(item.capabilityId);
      cursor = page.nextCursor;
    }
    expect(allIds.size).toBe(8);
    expect(allIds.has(capIds.p1Power)).toBe(false);

    const searched = await okResult<HouseEnergyCandidatesResponse>(owner, 'house.energy.candidates', {
      params: B,
      query: { q: 'vaatwasser' },
    });
    expect(searched.candidates.map((i) => i.capabilityId)).toEqual([capIds.dishwasherEnergy]);

    const pickedOnly = await okResult<HouseEnergyCandidatesResponse>(owner, 'house.energy.candidates', {
      params: B,
      query: { filter: 'picked' },
    });
    expect(pickedOnly.total).toBe(6);

    // Rejects a power (W) capability or unknown id.
    const badPower = await owner.request('house.energy.picks.set', {
      params: B,
      body: {
        picks: {
          gridIn: [capIds.p1Power],
          gridOut: [],
          solar: [],
          batteryIn: [],
          batteryOut: [],
          devices: [],
        },
      },
    });
    expect(badPower.t).toBe('error');
    if (badPower.t === 'error') expect(errorCodeOf(badPower)).toBe('invalid_target');

    // Household members cannot view or change energy picks.
    for (const [op, input] of [
      ['house.energy.picks', { params: B }],
      ['house.energy.candidates', { params: B, query: {} }],
      ['house.energy.picks.set', { params: B, body: { reset: true } }],
    ] as const) {
      const memberAns = await member.request(op, input);
      expect(memberAns.t).toBe('error');
      if (memberAns.t === 'error') expect(memberAns.code).toBe('unknown_op');

      const olderAns = await older.request(op, input);
      expect(olderAns.t).toBe('error');
      if (olderAns.t === 'error') expect(olderAns.code).toBe('not_found');
    }
  });

  it('keeps a second source’s solar and EV charger figures after seeding, avoids pointless seed commits, falls back when seeding fails, and reports HA dependencies even when unseeded', async () => {
    const db = m.t.services.db;
    const owner = await m.client(mara);
    const now = new Date();
    const at = { createdAt: now, updatedAt: now };
    const noon = new Date(DAY_START_MS + 12 * HOUR);

    // Add a Victron source with a solar yield meter and a native EV charger (not moved off HA).
    const victronSourceId = newId('houseSource');
    const victronPvDeviceId = newId('houseDevice');
    const victronPvCapId = newId('houseCapability');
    const evDeviceId = newId('houseDevice');
    const evCapId = newId('houseCapability');

    await db.insert(houseSources).values({
      id: victronSourceId,
      houseId,
      burrowId: TEST_BURROW_ID,
      engine: 'victron',
      name: 'Victron GX',
      ...at,
    });
    await db.insert(houseDevices).values([
      {
        id: victronPvDeviceId,
        houseId,
        sourceId: victronSourceId,
        engine: 'victron',
        placement: 'technical',
        roomId: null,
        name: 'Victron GX',
        deviceClass: 'everyday',
        externalId: 'victron_pv_1',
        deviceExternalId: 'victron_pv_1',
        ...at,
      },
      {
        id: evDeviceId,
        houseId,
        sourceId: nativeSourceId,
        engine: 'native',
        placement: 'room',
        roomId,
        name: 'Laadpaal',
        deviceClass: 'everyday',
        externalId: 'native_ev_1',
        deviceExternalId: 'native_ev_1',
        ...at,
      },
    ]);
    await db.insert(houseCapabilities).values([
      {
        id: victronPvCapId,
        houseId,
        deviceId: victronPvDeviceId,
        sourceId: victronSourceId,
        kind: 'sensor',
        name: 'Solar yield total',
        externalId: 'victron:pv_yield',
        deviceExternalId: 'victron_pv_1',
        entityId: null,
        readOnly: true,
        meta: ENERGY_META,
        position: 0,
        ...at,
      },
      {
        id: evCapId,
        houseId,
        deviceId: evDeviceId,
        sourceId: nativeSourceId,
        kind: 'sensor',
        name: 'Verbruik',
        externalId: 'native_ev_1:energy',
        deviceExternalId: 'native_ev_1',
        entityId: null,
        readOnly: true,
        meta: ENERGY_META,
        position: 0,
        ...at,
      },
    ]);
    await db.insert(houseHistoryHourly).values([
      {
        capabilityId: victronPvCapId,
        bucketStart: noon,
        statKind: 'total',
        unit: 'kWh',
        mean: null,
        min: null,
        max: null,
        sum: 2.4,
        state: 502.4,
        change: 2.4,
        samples: 12,
        coveredMs: HOUR,
        origin: 'whombat',
        updatedAt: now,
      },
      {
        capabilityId: evCapId,
        bucketStart: noon,
        statKind: 'total',
        unit: 'kWh',
        mean: null,
        min: null,
        max: null,
        sum: 4.5,
        state: 204.5,
        change: 4.5,
        samples: 12,
        coveredMs: HOUR,
        origin: 'whombat',
        updatedAt: now,
      },
    ]);

    try {
      // 1. Mixed house: HA's energy setup picks P1 tariff 1+2 and washer (not HA's pv), while Victron provides
      //    solar (2.4 kWh) and native provides the EV charger (4.5 kWh).
      const mixedHaPrefs: HouseHaEnergyPrefs = {
        gridIn: ['sensor.p1_energy_import_t1', 'sensor.p1_energy_import_t2'],
        gridOut: ['sensor.p1_energy_export_t1', 'sensor.p1_energy_export_t2'],
        solar: [],
        batteryIn: [],
        batteryOut: [],
        devices: ['sensor.wasmachine_energy'],
      };
      await db.update(houses).set({ energyPicks: null }).where(eq(houses.id, houseId));
      await db.update(houseSources).set({ energyPrefs: mixedHaPrefs }).where(eq(houseSources.id, haSourceId));

      // First read while seeding fails -> falls back to HA's settings for that read and preserves Victron solar + EV.
      const failSpy = vi.spyOn(m.t.services.pipeline, 'commit').mockRejectedValueOnce(new Error('lock busy'));
      const beforeSeed = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: DAY_KEY },
      });
      failSpy.mockRestore();
      expect(beforeSeed.totals.gridInKwh).toBeCloseTo(4.0, 6);
      expect(beforeSeed.totals.solarKwh).toBeCloseTo(2.4, 6);
      expect(beforeSeed.devices.map((d) => [d.deviceId, d.energyKwh])).toEqual(
        expect.arrayContaining([
          [washerDeviceId, 0.5],
          [evDeviceId, 4.5],
        ]),
      );
      expect(beforeSeed.devices).toHaveLength(2);

      // Next read seeds houses.energy_picks (`ha_seed`): Victron solar and native EV stay identical.
      const afterSeed = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: DAY_KEY },
      });
      const [seededRow] = await db
        .select({ energyPicks: houses.energyPicks })
        .from(houses)
        .where(eq(houses.id, houseId));
      expect(seededRow?.energyPicks?.origin).toBe('ha_seed');
      expect(afterSeed.totals).toEqual(beforeSeed.totals);
      expect(afterSeed.devices).toEqual(beforeSeed.devices);

      // Picker and reset agree with the mixed-house read too.
      const picksView = await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks', { params: B });
      expect(picksView.picks.solar).toEqual([victronPvCapId]);
      expect([...picksView.picks.devices].sort()).toEqual([capIds.washerEnergy, evCapId].sort());
      expect(picksView.suggested).toEqual(picksView.picks);

      await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks.set', {
        params: B,
        body: {
          picks: {
            gridIn: [capIds.p1ImportTotal],
            gridOut: [],
            solar: [],
            batteryIn: [],
            batteryOut: [],
            devices: [],
          },
        },
      });
      const resetMixed = await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks.set', {
        params: B,
        body: { reset: true },
      });
      expect(resetMixed.source).toBe('ha_seed');
      expect(resetMixed.picks).toEqual(picksView.picks);

      // 2. When HA's energy_prefs map to nothing in this house, reads never invoke pipeline.commit.
      await db.update(houses).set({ energyPicks: null }).where(eq(houses.id, houseId));
      await db
        .update(houseSources)
        .set({
          energyPrefs: {
            gridIn: ['sensor.nonexistent_meter'],
            gridOut: [],
            solar: [],
            batteryIn: [],
            batteryOut: [],
            devices: [],
          },
        })
        .where(eq(houseSources.id, haSourceId));
      const noCommitSpy = vi.spyOn(m.t.services.pipeline, 'commit');
      try {
        await okResult<HouseEnergyResponse>(owner, 'house.energy', {
          params: B,
          query: { period: 'day', date: DAY_KEY },
        });
        await okResult<HouseEnergyPicksResponse>(owner, 'house.energy.picks', { params: B });
        expect(noCommitSpy).not.toHaveBeenCalled();
      } finally {
        noCommitSpy.mockRestore();
      }

      // 3. Switch-off helper (`houseEnergyPicksOnSources`) works when nothing is stored AND includes guessed
      //    device meters (both with HA's energy_prefs listing no devices and with pure name guesses).
      const prefsNoDevices: HouseHaEnergyPrefs = {
        gridIn: ['sensor.p1_energy_import_t1', 'sensor.p1_energy_import_t2'],
        gridOut: [],
        solar: ['sensor.pv_energy'],
        batteryIn: [],
        batteryOut: [],
        devices: [],
      };
      await db
        .update(houseSources)
        .set({ energyPrefs: prefsNoDevices })
        .where(eq(houseSources.id, haSourceId));
      const unseededWithPrefs = await houseEnergyPicksOnSources(db, houseId, haSourceId);
      expect(unseededWithPrefs.map((r) => [r.capabilityId, r.role])).toEqual(
        expect.arrayContaining([
          [capIds.pvEnergy, 'solar'],
          [capIds.washerEnergy, 'device'],
          [capIds.dishwasherEnergy, 'device'],
        ]),
      );
      expect(unseededWithPrefs).toHaveLength(3);

      // Seeded with devices: [] -> still includes the guessed HA device meters alongside seeded picks.
      await okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: DAY_KEY },
      });
      const seededNoDevices = await houseEnergyPicksOnSources(db, houseId, haSourceId);
      expect(seededNoDevices.map((r) => [r.capabilityId, r.role])).toEqual(
        expect.arrayContaining([
          [capIds.pvEnergy, 'solar'],
          [capIds.washerEnergy, 'device'],
          [capIds.dishwasherEnergy, 'device'],
        ]),
      );
      expect(seededNoDevices).toHaveLength(3);

      // Unseeded and no HA energy_prefs -> pure name guesses still flag HA meters.
      await db.update(houses).set({ energyPicks: null }).where(eq(houses.id, houseId));
      await db.update(houseSources).set({ energyPrefs: null }).where(eq(houseSources.id, haSourceId));
      const pureGuessed = await houseEnergyPicksOnSources(db, houseId, haSourceId);
      expect(pureGuessed.map((r) => [r.capabilityId, r.role])).toEqual(
        expect.arrayContaining([
          [capIds.pvEnergy, 'solar'],
          [capIds.washerEnergy, 'device'],
          [capIds.dishwasherEnergy, 'device'],
        ]),
      );
      expect(pureGuessed).toHaveLength(3);
    } finally {
      await db.delete(houseHistoryHourly).where(eq(houseHistoryHourly.capabilityId, victronPvCapId));
      await db.delete(houseHistoryHourly).where(eq(houseHistoryHourly.capabilityId, evCapId));
      await db.delete(houseCapabilities).where(eq(houseCapabilities.id, victronPvCapId));
      await db.delete(houseCapabilities).where(eq(houseCapabilities.id, evCapId));
      await db.delete(houseDevices).where(eq(houseDevices.id, victronPvDeviceId));
      await db.delete(houseDevices).where(eq(houseDevices.id, evDeviceId));
      await db.delete(houseSources).where(eq(houseSources.id, victronSourceId));
      await db
        .update(houseSources)
        .set({ energyPrefs: INITIAL_HA_PREFS })
        .where(eq(houseSources.id, haSourceId));
    }
  });
});
