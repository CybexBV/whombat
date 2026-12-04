/**
 * Whombat House without Home Assistant after confirmed moves, against a real Postgres. A house has two Home Assistant
 * sources. On the first, every device moved: a hall motion sensor whose battery reading the move left behind in Home
 * Assistant. On the second, a landing lamp moved and an attic thermometer didn't. The left-behind reading still needs
 * Home Assistant (and keeps the inventory from calling the sensor moved) until the owner drops it; removing a source
 * keeps every moved device's history imports with that device, and only an unmoved device's on a kept source.
 *
 * Needs Postgres: the check reads the moves' plans after their rollback snapshots are gone, and the removal moves
 * history imports between sources inside one commit while the old source's rows would cascade away. Home Assistant
 * itself is never asked: the live socket pool is a stand-in that never connects.
 */
import {
  type HouseCapabilityMeta,
  type HouseInventoryStoredSnapshot,
  type HouseMoveDependants,
  type HouseMoveDevicePlan,
  newId,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BurrowAccess } from '../auth/request';
import {
  burrows,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHistoryImports,
  houseInventories,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { HaLivePool, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { houseInventoryDecide } from './commands-inventory';
import { readHouseInventory } from './inventory-reads';
import { houseHaRemove, readHouseHaNeeds, setHaReadBeforePauseForTest } from './switch-off';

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

let houseId = '';
let downstairsId = '';
let upstairsId = '';
let nativeSourceId = '';
let roomId = '';
const motion = { id: '', cap: '', doneImport: '', failedImport: '' };
const landing = { id: '', cap: '', import: '' };
const attic = { id: '', cap: '', import: '' };
let access: BurrowAccess;

const noDependants: HouseMoveDependants = {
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

const emptySnapshot = (): HouseInventoryStoredSnapshot => ({
  haVersion: '2026.11.3',
  readWithAdminToken: false,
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
});

/** A device the move took to Hue, with the Home Assistant entities it had and the ones it left behind. */
function planFor(
  device: { id: string; cap: string },
  name: string,
  haDeviceId: string,
  matched: { entityId: string; kind: 'binary' | 'light' },
  leftBehind: { capabilityId: string; entityId: string; name: string }[],
): HouseMoveDevicePlan {
  return {
    deviceId: device.id,
    deviceName: name,
    haDeviceId,
    haExternalId: haDeviceId,
    haEntityIds: [matched.entityId, ...leftBehind.map((l) => l.entityId)],
    nativeSourceId,
    nativeIntegration: 'hue',
    nativeDeviceKey: `hue-${haDeviceId}`,
    nativeDeviceName: name,
    proofs: [],
    matchedCapabilities: [
      {
        haCapabilityId: device.cap,
        haExternalId: matched.entityId,
        haEntityId: matched.entityId,
        haName: name,
        nativeCapabilityKey: `hue-${haDeviceId}:${matched.kind}`,
        nativeExternalId: `hue-${haDeviceId}:${matched.kind}`,
        nativeName: name,
        kind: matched.kind,
        deviceClass: null,
        unit: null,
      },
    ],
    unmatchedHaCapabilities: leftBehind.map((l) => ({
      capabilityId: l.capabilityId,
      entityId: l.entityId,
      name: l.name,
      kind: 'sensor' as const,
      deviceClass: 'battery',
      unit: '%',
    })),
    unmatchedNativeCapabilities: [],
    exposedToAppleHome: false,
  };
}

const devicesOf = async (sourceId: string) => {
  const page = await readHouseInventory(w.services, access, { sourceId, section: 'devices' });
  if (page.page.section !== 'devices') throw new Error('not the devices section');
  return page.page.devices;
};

beforeAll(async () => {
  setHaLivePoolForTest(
    w.services,
    new HaLivePool(
      w.services,
      async () => {
        throw new Error('no Home Assistant in this test');
      },
      { backoffFirstMs: 3_600_000, backoffMaxMs: 3_600_000 },
    ),
  );
  setHaReadBeforePauseForTest(async () => undefined);

  const now = w.now();
  const at = { createdAt: now, updatedAt: now };
  const connection = (label: string, host: string) =>
    insertConnection(w.services, {
      catalogId: 'homeassistant',
      burrowId: w.burrowId,
      connectedById: IDS.mara,
      label,
      handle: `homeassistant-${host}`,
      fields: { url: `http://${host}.example.com:8123` },
      secret: 'test-token',
    });
  const downstairsConn = await connection('Home Assistant', 'downstairs');
  const upstairsConn = await connection('Upstairs Home Assistant', 'upstairs');
  houseId = newId('house');
  downstairsId = newId('houseSource');
  upstairsId = newId('houseSource');
  nativeSourceId = newId('houseSource');
  roomId = newId('houseRoom');
  for (const d of [motion, landing, attic]) {
    d.id = newId('houseDevice');
    d.cap = newId('houseCapability');
  }
  await db()
    .insert(houses)
    .values({ id: houseId, burrowId: w.burrowId, name: 'Home', ...at });
  const haSource = (id: string, connectionId: string, name: string) => ({
    id,
    houseId,
    burrowId: w.burrowId,
    engine: 'homeassistant' as const,
    connectionId,
    name,
    ...at,
  });
  await db()
    .insert(houseSources)
    .values([
      haSource(downstairsId, downstairsConn, 'Home Assistant'),
      haSource(upstairsId, upstairsConn, 'Upstairs Home Assistant'),
      {
        id: nativeSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-hue-hall',
        nativeIntegration: 'hue',
        name: 'Hue',
        ...at,
      },
    ]);
  const groupId = newId('houseGroup');
  await db()
    .insert(houseGroups)
    .values({ id: groupId, houseId, name: 'Rooms', ...at });
  await db()
    .insert(houseRooms)
    .values({ id: roomId, houseId, groupId, name: 'Hall', ...at });

  const moved = (
    d: { id: string },
    name: string,
    sourceId: string,
    haDeviceId: string,
    entityIds: string[],
  ) => ({
    id: d.id,
    houseId,
    sourceId: nativeSourceId,
    engine: 'native' as const,
    placement: 'room' as const,
    roomId,
    name,
    deviceClass: 'everyday' as const,
    externalId: `hue-${haDeviceId}`,
    deviceExternalId: `hue-${haDeviceId}`,
    originHaSourceId: sourceId,
    originHaDeviceId: haDeviceId,
    originHaEntityIds: entityIds,
    ...at,
  });
  await db()
    .insert(houseDevices)
    .values([
      moved(motion, 'Hall motion', downstairsId, 'ha-device-motion', [
        'binary_sensor.hall_motion',
        'sensor.hall_motion_battery',
      ]),
      moved(landing, 'Landing lamp', upstairsId, 'ha-device-landing', ['light.landing']),
      {
        id: attic.id,
        houseId,
        sourceId: upstairsId,
        engine: 'homeassistant',
        placement: 'room',
        roomId,
        name: 'Attic thermometer',
        deviceClass: 'everyday',
        externalId: 'ha-device-attic',
        deviceExternalId: 'ha-device-attic',
        ...at,
      },
    ]);
  await db()
    .insert(houseCapabilities)
    .values([
      {
        id: motion.cap,
        houseId,
        deviceId: motion.id,
        sourceId: nativeSourceId,
        kind: 'binary',
        name: 'Motion',
        externalId: 'hue-ha-device-motion:binary',
        deviceExternalId: 'hue-ha-device-motion',
        entityId: null,
        originHaEntityId: 'binary_sensor.hall_motion',
        readOnly: true,
        meta: meta({ deviceClass: 'motion' }),
        position: 0,
        ...at,
      },
      {
        id: landing.cap,
        houseId,
        deviceId: landing.id,
        sourceId: nativeSourceId,
        kind: 'light',
        name: 'Light',
        externalId: 'hue-ha-device-landing:light',
        deviceExternalId: 'hue-ha-device-landing',
        entityId: null,
        originHaEntityId: 'light.landing',
        meta: meta(),
        position: 0,
        ...at,
      },
      {
        id: attic.cap,
        houseId,
        deviceId: attic.id,
        sourceId: upstairsId,
        kind: 'sensor',
        name: 'Temperature',
        externalId: 'sensor.attic_temperature',
        deviceExternalId: 'ha-device-attic',
        entityId: 'sensor.attic_temperature',
        readOnly: true,
        meta: meta({ deviceClass: 'temperature', unit: '°C', haDomain: 'sensor' }),
        position: 0,
        ...at,
      },
    ]);

  // The moves went through and were confirmed: their rollback snapshots are gone, their plans stay.
  const confirmedMove = (haSourceId: string, plan: HouseMoveDevicePlan) => ({
    id: newId('houseMove'),
    houseId,
    burrowId: w.burrowId,
    scope: 'device' as const,
    state: 'confirmed' as const,
    haSourceId,
    nativeSourceId,
    nativeIntegration: 'hue' as const,
    sharing: 'takeover' as const,
    deviceIds: [plan.deviceId],
    plan: [plan],
    dependants: noDependants,
    rollbackSnapshot: null,
    createdById: IDS.mara,
    switchedAt: now,
    checkedAt: now,
    confirmedAt: now,
    ...at,
  });
  await db()
    .insert(houseMoves)
    .values([
      confirmedMove(
        downstairsId,
        planFor(
          motion,
          'Hall motion',
          'ha-device-motion',
          { entityId: 'binary_sensor.hall_motion', kind: 'binary' },
          [
            {
              capabilityId: newId('houseCapability'),
              entityId: 'sensor.hall_motion_battery',
              name: 'Battery',
            },
          ],
        ),
      ),
      confirmedMove(
        upstairsId,
        planFor(
          landing,
          'Landing lamp',
          'ha-device-landing',
          { entityId: 'light.landing', kind: 'light' },
          [],
        ),
      ),
    ]);

  // History each move brought along from Home Assistant, and the attic's own; one import gave up for good.
  const historyImport = (sourceId: string, deviceId: string, state: 'done' | 'failed') => {
    const id = newId('houseHistoryImport');
    return {
      id,
      row: {
        id,
        houseId,
        burrowId: w.burrowId,
        sourceId,
        deviceId,
        state,
        moveAt: deviceId === attic.id ? null : now,
        completedAt: now,
        ...at,
      },
    };
  };
  const motionDone = historyImport(downstairsId, motion.id, 'done');
  const motionFailed = historyImport(downstairsId, motion.id, 'failed');
  const landingDone = historyImport(upstairsId, landing.id, 'done');
  const atticDone = historyImport(upstairsId, attic.id, 'done');
  motion.doneImport = motionDone.id;
  motion.failedImport = motionFailed.id;
  landing.import = landingDone.id;
  attic.import = atticDone.id;
  await db()
    .insert(houseHistoryImports)
    .values([motionDone.row, motionFailed.row, landingDone.row, atticDone.row]);

  // The saved reads: downstairs Home Assistant still has the hall sensor with its battery.
  const downstairs = emptySnapshot();
  downstairs.integrations = [
    {
      key: 'entry:hue-downstairs',
      entryId: 'hue-downstairs',
      domain: 'hue',
      title: 'Hue Bridge',
      state: 'loaded',
      source: 'user',
      disabled: false,
      custom: false,
      iotClass: 'local_push',
      takeover: 'native',
      nativeIntegration: 'hue',
      serverKind: null,
      zigbee2mqtt: false,
      entityCount: 2,
      devices: [
        {
          key: 'dev:ha-device-motion',
          haDeviceId: 'ha-device-motion',
          primaryEntityId: 'binary_sensor.hall_motion',
          name: 'Hall motion',
          manufacturer: 'Signify',
          model: 'Motion sensor',
          areaId: null,
          areaName: 'Hall',
          labels: [],
          entityIds: ['binary_sensor.hall_motion', 'sensor.hall_motion_battery'],
          entityCount: 2,
          disabled: false,
          identifiers: [],
          connections: [],
          serialNumber: null,
        },
      ],
    },
  ];
  await db()
    .insert(houseInventories)
    .values([
      {
        houseId,
        sourceId: downstairsId,
        burrowId: w.burrowId,
        snapshot: downstairs,
        readAt: now,
        updatedAt: now,
      },
      {
        houseId,
        sourceId: upstairsId,
        burrowId: w.burrowId,
        snapshot: emptySnapshot(),
        readAt: now,
        updatedAt: now,
      },
    ]);

  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(db(), IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  access = { burrow, principal };
});

afterAll(() => {
  setHaReadBeforePauseForTest(null);
});

describe('Home Assistant after confirmed moves', () => {
  it('still needs Home Assistant for a reading a confirmed move left behind, until the owner drops it', async () => {
    const list = await readHouseHaNeeds(w.services, access, { sourceId: downstairsId });
    expect(list.ready).toBe(false);
    expect(list.items).toEqual([
      expect.objectContaining({
        kind: 'device',
        key: 'dev:ha-device-motion',
        name: 'Hall motion',
        reason: 'dropped_in_move',
        todo: 'drop',
        deviceId: motion.id,
        entityIds: ['sensor.hall_motion_battery'],
      }),
    ]);
    expect(list.totals.entities).toEqual({ total: 2, moved: 1, dropped: 0, needed: 1 });
    // The inventory agrees: the sensor isn't moved while its battery reading is still Home Assistant's.
    expect((await devicesOf(downstairsId)).find((d) => d.key === 'dev:ha-device-motion')).toMatchObject({
      moved: false,
      status: 'blocking',
    });

    await w.ok(IDS.mara, houseInventoryDecide, {
      sourceId: downstairsId,
      itemKind: 'device',
      itemKey: 'dev:ha-device-motion',
      decision: 'drop',
    });
    const after = await readHouseHaNeeds(w.services, access, { sourceId: downstairsId });
    expect(after.items).toEqual([]);
    expect(after.ready).toBe(true);
    expect(after.totals.entities).toEqual({ total: 2, moved: 1, dropped: 1, needed: 0 });
    expect((await devicesOf(downstairsId)).find((d) => d.key === 'dev:ha-device-motion')).toMatchObject({
      moved: true,
      status: 'moved',
    });
  });

  it('removes a source whose devices all moved without a kept source, their history imports going along', async () => {
    const removed = await w.ok(IDS.mara, houseHaRemove, { sourceId: downstairsId });
    expect(removed).toMatchObject({ removedSourceId: downstairsId, retiredDevices: 0, keptSourceId: null });
    expect(await db().select().from(houseSources).where(eq(houseSources.id, downstairsId))).toEqual([]);

    const [dev] = await db().select().from(houseDevices).where(eq(houseDevices.id, motion.id));
    expect(dev).toMatchObject({ sourceId: nativeSourceId, hidden: false, goneAt: null });
    expect(
      await db().select().from(houseCapabilities).where(eq(houseCapabilities.id, motion.cap)),
    ).toHaveLength(1);
    const imports = await db()
      .select()
      .from(houseHistoryImports)
      .where(eq(houseHistoryImports.deviceId, motion.id));
    expect(imports.find((i) => i.id === motion.doneImport)).toMatchObject({
      sourceId: nativeSourceId,
      state: 'done',
    });
    expect(imports.find((i) => i.id === motion.failedImport)).toMatchObject({
      sourceId: nativeSourceId,
      state: 'failed',
    });
  });

  it('keeps only the unmoved device’s history on a kept source when some devices moved', async () => {
    await w.ok(IDS.mara, houseInventoryDecide, {
      sourceId: upstairsId,
      itemKind: 'device',
      itemKey: 'dev:ha-device-attic',
      decision: 'drop',
    });
    expect((await readHouseHaNeeds(w.services, access, { sourceId: upstairsId })).ready).toBe(true);

    const removed = await w.ok(IDS.mara, houseHaRemove, { sourceId: upstairsId });
    expect(removed).toMatchObject({ removedSourceId: upstairsId, retiredDevices: 1 });
    const keptId = removed.keptSourceId as string;
    expect(keptId).toBeTruthy();

    const devs = await db().select().from(houseDevices).where(eq(houseDevices.houseId, houseId));
    expect(devs.find((d) => d.id === landing.id)).toMatchObject({ sourceId: nativeSourceId, hidden: false });
    expect(devs.find((d) => d.id === attic.id)).toMatchObject({ sourceId: keptId, hidden: true });
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId));
    expect(caps.find((c) => c.id === landing.cap)).toMatchObject({ sourceId: nativeSourceId });
    expect(caps.find((c) => c.id === attic.cap)).toMatchObject({ sourceId: keptId });

    const imports = await db()
      .select()
      .from(houseHistoryImports)
      .where(eq(houseHistoryImports.houseId, houseId));
    expect(imports.find((i) => i.id === landing.import)).toMatchObject({
      sourceId: nativeSourceId,
      state: 'done',
    });
    expect(imports.find((i) => i.id === attic.import)).toMatchObject({ sourceId: keptId, state: 'done' });
    // Nothing of the first removal went missing either.
    expect(imports).toHaveLength(4);
  });
});
