/**
 * Whombat House without Home Assistant, against a real Postgres: a house with a Home Assistant source, one device moved
 * to Whombat and three not, a hand-made automation, a scene, an alarm sensor, a For you tile and an older automation
 * on the connection. The list names each; pausing keeps `house.source_down` quiet and stops House's bridge and the
 * older automation's following; removing (in House or by deleting the connection) refuses naming what still needs it;
 * once those are cleared it goes, and the devices that never moved are kept, hidden, with their history readable and
 * nothing cascading away.
 *
 * Needs Postgres: the check reads House's devices, capabilities, moves, inventory and the Whombat things that point at
 * them, and the removal moves rows between sources inside one commit. Home Assistant itself is never asked: the live
 * socket pool is a stand-in that never connects, and the read before pausing is a stand-in too.
 */
import {
  AutomationDefinition,
  type AutomationDefinitionInput,
  definitionHash,
  type HouseCapabilityMeta,
  type HouseInventoryStoredSnapshot,
  newId,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BurrowAccess } from '../auth/request';
import { deleteAutomation } from '../automations/commands';
import { smartHomeTriggersFor } from '../automations/home-triggers';
import { removeConnection } from '../connections/commands';
import {
  accounts,
  applianceEndpoints,
  automations,
  automationVersions,
  burrows,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHistoryForget,
  houseHistoryHourly,
  houseInventories,
  houseRoomScreens,
  houseRooms,
  houseScenes,
  houseSources,
  houses,
  principals,
  screens,
  widgets,
} from '../db/schema/index';
import { localId } from '../managed/audit';
import { testIdentity } from '../managed/testing';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { HaLivePool, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { houseAlarmSet } from './alarm-commands';
import { houseForYouSet } from './commands';
import { houseInventoryDecide } from './commands-inventory';
import { houseEnergyPicksSet } from './energy-picks';
import { readHouseCapabilityHistory } from './history-reads';
import { readHouseSettings } from './reads';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';
import {
  computeHaNeedsFor,
  houseHaRemove,
  readHouseHaNeeds,
  setHaReadBeforePauseForTest,
  setHouseHaPaused,
} from './switch-off';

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

let haId = '';
let houseId = '';
let haSourceId = '';
let nativeSourceId = '';
let roomId = '';
const porch = { id: '', cap: '' };
const door = { id: '', cap: '' };
const shed = { id: '', cap: '' };
const kitchen = { id: '', cap: '' };
let handMade = '';
let older = '';
let sceneId = '';
let access: BurrowAccess;

const codeOf = (err: unknown) => (err as { extra?: { details?: { code?: string } } }).extra?.details?.code;
const detailsOf = (err: unknown) => (err as { extra?: { details?: Record<string, unknown> } }).extra?.details;

/** Publishes `def` as an automation's live version (as the moving tests do for older ones). */
async function automationWith(def: Record<string, unknown>, name: string): Promise<string> {
  const id = await w.publish(
    {
      version: 1,
      conversationId: IDS.incidents,
      triggers: [{ kind: 'manual' }],
      steps: [{ id: 'tell', kind: 'post_message', text: 'Hello' }],
    },
    { name },
  );
  const [row] = await db().select().from(automations).where(eq(automations.id, id));
  const n = (row?.currentVersion ?? 0) + 1;
  const definition = def as AutomationDefinition;
  await db()
    .insert(automationVersions)
    .values({
      automationId: id,
      n,
      definition,
      definitionHash: definitionHash(definition),
      publishedById: IDS.mara,
      publishedAt: w.now(),
    });
  await db().update(automations).set({ currentVersion: n }).where(eq(automations.id, id));
  return id;
}

/** A room screen in the hall, as enrolling one makes it (its own display endpoint and signing principal). */
async function roomScreenWith(name: string, opts: { doors?: string[]; camera?: string | null } = {}) {
  const now = w.now();
  const accountId = newId('account');
  const principalId = newId('principal');
  const endpointId = localId('ep');
  const identity = testIdentity();
  await db()
    .insert(accounts)
    .values({ id: accountId, email: `${accountId}@example.com`, name });
  await db().insert(applianceEndpoints).values({
    id: endpointId,
    peerId: identity.peerId,
    publicKey: identity.publicKey,
    accountId,
    label: name,
    platform: 'web',
    enrolledVia: 'screen',
  });
  await db()
    .insert(principals)
    .values({
      id: principalId,
      burrowId: w.burrowId,
      kind: 'system',
      system: 'room_screen',
      name,
      handle: `room-screen-${principalId.slice(-6).toLowerCase()}`,
      ...w.services.custody.newPrincipalKeys(principalId, {}),
      createdAt: now,
    });
  const id = newId('houseRoomScreen');
  await db()
    .insert(houseRoomScreens)
    .values({
      id,
      houseId,
      burrowId: w.burrowId,
      roomId,
      endpointId,
      principalId,
      name,
      cameraDeviceId: opts.camera ?? null,
      picks: { doors: opts.doors ?? [], scenes: [], calendar: null },
      createdAt: now,
      updatedAt: now,
    });
  return {
    id,
    async remove() {
      await db().delete(houseRoomScreens).where(eq(houseRoomScreens.id, id));
      await db().delete(principals).where(eq(principals.id, principalId));
      await db().delete(accounts).where(eq(accounts.id, accountId));
    },
  };
}

const needs = async () => {
  const [source] = await db().select().from(houseSources).where(eq(houseSources.id, haSourceId));
  if (!source) throw new Error('no Home Assistant source');
  return computeHaNeedsFor(db(), { burrowId: w.burrowId, houseId, source });
};

beforeAll(async () => {
  // Home Assistant is never reached: the pool's opener always fails, and slowly retries.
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
  haId = await insertConnection(w.services, {
    catalogId: 'homeassistant',
    burrowId: w.burrowId,
    connectedById: IDS.mara,
    label: 'Home Assistant',
    fields: { url: 'http://homeassistant.example.com:8123' },
    secret: 'test-token',
  });
  houseId = newId('house');
  haSourceId = newId('houseSource');
  nativeSourceId = newId('houseSource');
  roomId = newId('houseRoom');
  for (const d of [porch, door, shed, kitchen]) {
    d.id = newId('houseDevice');
    d.cap = newId('houseCapability');
  }
  await db()
    .insert(houses)
    .values({ id: houseId, burrowId: w.burrowId, name: 'Home', ...at });
  await db()
    .insert(houseSources)
    .values([
      {
        id: haSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'homeassistant',
        connectionId: haId,
        name: 'Home Assistant',
        ...at,
      },
      {
        id: nativeSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-hue-kitchen',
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

  const haDevice = (d: { id: string }, name: string, external: string, deviceClass: 'everyday' | 'door') => ({
    id: d.id,
    houseId,
    sourceId: haSourceId,
    engine: 'homeassistant' as const,
    placement: 'room' as const,
    roomId,
    name,
    deviceClass,
    externalId: external,
    deviceExternalId: external,
    ...at,
  });
  await db()
    .insert(houseDevices)
    .values([
      haDevice(porch, 'Porch light', 'ha-device-porch', 'everyday'),
      haDevice(door, 'Front door', 'ha-device-door', 'door'),
      haDevice(shed, 'Shed thermometer', 'ha-device-shed', 'everyday'),
      // Moved to Whombat: the native device took over Home Assistant's kitchen lamp.
      {
        id: kitchen.id,
        houseId,
        sourceId: nativeSourceId,
        engine: 'native',
        placement: 'room',
        roomId,
        name: 'Kitchen lamp',
        deviceClass: 'everyday',
        externalId: 'hue-light-kitchen',
        deviceExternalId: 'hue-light-kitchen',
        originHaSourceId: haSourceId,
        originHaDeviceId: 'ha-device-kitchen',
        originHaEntityIds: ['light.kitchen'],
        ...at,
      },
    ]);
  await db()
    .insert(houseCapabilities)
    .values([
      {
        id: porch.cap,
        houseId,
        deviceId: porch.id,
        sourceId: haSourceId,
        kind: 'light',
        name: 'Porch light',
        externalId: 'light.porch',
        deviceExternalId: 'ha-device-porch',
        entityId: 'light.porch',
        meta: meta({ haDomain: 'light' }),
        position: 0,
        ...at,
      },
      {
        id: door.cap,
        houseId,
        deviceId: door.id,
        sourceId: haSourceId,
        kind: 'binary',
        name: 'Front door',
        externalId: 'binary_sensor.front_door',
        deviceExternalId: 'ha-device-door',
        entityId: 'binary_sensor.front_door',
        readOnly: true,
        meta: meta({ deviceClass: 'door', haDomain: 'binary_sensor' }),
        position: 0,
        ...at,
      },
      {
        id: shed.cap,
        houseId,
        deviceId: shed.id,
        sourceId: haSourceId,
        kind: 'sensor',
        name: 'Temperature',
        externalId: 'sensor.shed_temperature',
        deviceExternalId: 'ha-device-shed',
        entityId: 'sensor.shed_temperature',
        readOnly: true,
        meta: meta({ deviceClass: 'temperature', unit: '°C', haDomain: 'sensor' }),
        position: 0,
        ...at,
      },
      {
        id: kitchen.cap,
        houseId,
        deviceId: kitchen.id,
        sourceId: nativeSourceId,
        kind: 'light',
        name: 'Light',
        externalId: 'hue-light-kitchen:light',
        deviceExternalId: 'hue-light-kitchen',
        entityId: null,
        originHaEntityId: 'light.kitchen',
        meta: meta(),
        position: 0,
        ...at,
      },
    ]);
  // A day of the shed's temperature, recorded while Home Assistant served it.
  await db()
    .insert(houseHistoryHourly)
    .values(
      Array.from({ length: 24 }, (_, i) => ({
        capabilityId: shed.cap,
        bucketStart: new Date(Date.parse('2026-12-01T00:00:00.000Z') + i * 3_600_000),
        statKind: 'measurement' as const,
        unit: '°C',
        mean: 8 + (i % 4),
        min: 7,
        max: 12,
        sum: null,
        state: 8,
        change: null,
        samples: 12,
        coveredMs: 3_600_000,
        origin: 'whombat' as const,
        updatedAt: now,
      })),
    );
  // The saved read the check counts Home Assistant's side from.
  const snapshot: HouseInventoryStoredSnapshot = {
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
  };
  await db()
    .insert(houseInventories)
    .values({ houseId, sourceId: haSourceId, burrowId: w.burrowId, snapshot, readAt: now, updatedAt: now });

  // What Whombat has that still uses Home Assistant.
  handMade = await automationWith(
    {
      version: 1,
      conversationId: IDS.incidents,
      triggers: [],
      steps: [],
      house: {
        revision: 2,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        steps: [
          { kind: 'capability', deviceId: porch.id, capabilityId: porch.cap, command: { kind: 'turn_on' } },
        ],
      },
    },
    'Porch on at sunset',
  );
  const olderDef: AutomationDefinitionInput = {
    version: 1,
    conversationId: IDS.incidents,
    triggers: [
      { kind: 'home_state', connectionId: haId, entity: 'light.porch', entityName: 'Porch light', to: 'on' },
    ],
    steps: [{ id: 'tell', kind: 'post_message', text: 'The porch light is on.' }],
  };
  older = await automationWith(AutomationDefinition.parse(olderDef), 'Tell me about the porch');
  sceneId = newId('houseScene');
  await db()
    .insert(houseScenes)
    .values({
      id: sceneId,
      houseId,
      name: 'Evening',
      actions: [{ deviceId: porch.id, capabilityId: porch.cap, command: { kind: 'turn_on' } }] as never,
      ...at,
    });
  await w.ok(IDS.mara, houseAlarmSet, {
    config: {
      enabled: true,
      name: 'Alarm',
      sensors: [{ deviceId: door.id, capabilityId: door.cap, modes: ['armed_away'], instant: false }],
    },
  } as never);
  await w.ok(IDS.mara, houseForYouSet, { tiles: [{ kind: 'device', deviceId: porch.id }] });

  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(db(), IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  access = { burrow, principal };
});

afterAll(() => {
  setHaReadBeforePauseForTest(null);
});

describe('what still needs Home Assistant', () => {
  it('names every device, automation, scene, alarm sensor and tile that still uses it', async () => {
    const list = await readHouseHaNeeds(w.services, access, { sourceId: haSourceId });
    expect(list).toMatchObject({ sourceId: haSourceId, paused: false, ready: false });
    expect(list.readAt).not.toBeNull();
    // The kitchen lamp moved; the porch light, the front door and the shed thermometer didn't.
    expect(list.totals.entities).toEqual({ total: 4, moved: 1, dropped: 0, needed: 3 });
    const names = list.items.map((i) => `${i.kind}:${i.refKind ?? ''}:${i.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        'device::Porch light',
        'device::Front door',
        'device::Shed thermometer',
        'reference:house_automation:Porch on at sunset',
        'reference:connection_automation:Tell me about the porch',
        'reference:scene:Evening',
        'reference:alarm_sensor:Alarm',
        'reference:for_you:Mara Okafor',
      ]),
    );
    expect(list.items.find((i) => i.refKind === 'scene')).toMatchObject({
      usesName: 'Porch light',
      todo: 'change',
    });
    expect(names.some((n) => n.includes('Kitchen lamp'))).toBe(false);
  });

  it('counts a widget Dusty made from the connection, and the screen that places it', async () => {
    const now = w.now();
    const widgetId = newId('widget');
    await db()
      .insert(widgets)
      .values({
        id: widgetId,
        burrowId: w.burrowId,
        ownerId: IDS.mara,
        title: 'Porch power',
        source: {
          kind: 'connection_tool',
          connectionId: haId,
          tool: 'request',
          args: { method: 'GET', path: '/api/states/sensor.porch_power' },
          values: [{ key: 'w', label: 'Power', unit: 'W', path: '/state' }],
        },
        series: [{ key: 'w', label: 'Power', unit: 'W', color: 1 }],
        createdAt: now,
      });
    const screenId = 'scr_hallscreen01';
    await db()
      .insert(screens)
      .values({
        id: screenId,
        burrowId: w.burrowId,
        kind: 'device',
        name: 'Hall screen',
        popups: 'none',
        layout: { pages: [{ widgets: [{ type: 'widget', ref: `widget:${widgetId}`, opts: {} }] }] },
        createdAt: now,
        updatedAt: now,
      });
    try {
      const list = await readHouseHaNeeds(w.services, access, { sourceId: haSourceId });
      const shown = list.items.filter((i) => i.refKind === 'home_widget' || i.refKind === 'desk_widget');
      expect(shown).toHaveLength(2);
      expect(shown).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            refKind: 'home_widget',
            refId: widgetId,
            name: 'Porch power',
            todo: 'change',
          }),
          expect.objectContaining({
            refKind: 'desk_widget',
            refId: screenId,
            name: 'Hall screen',
            todo: 'change',
          }),
        ]),
      );
    } finally {
      await db().delete(screens).where(eq(screens.id, screenId));
      await db().delete(widgets).where(eq(widgets.id, widgetId));
    }
  });

  it('lists an energy meter picked on Home Assistant until the owner changes it in Energy or leaves its device behind', async () => {
    const now = w.now();
    const meter = { id: newId('houseDevice'), cap: newId('houseCapability') };
    await db().insert(houseDevices).values({
      id: meter.id,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name: 'Grid meter',
      deviceClass: 'everyday',
      externalId: 'ha-device-grid',
      deviceExternalId: 'ha-device-grid',
      createdAt: now,
      updatedAt: now,
    });
    await db()
      .insert(houseCapabilities)
      .values({
        id: meter.cap,
        houseId,
        deviceId: meter.id,
        sourceId: haSourceId,
        kind: 'energy',
        name: 'Import',
        externalId: 'sensor.grid_import',
        deviceExternalId: 'ha-device-grid',
        entityId: 'sensor.grid_import',
        readOnly: true,
        meta: meta({
          deviceClass: 'energy',
          unit: 'kWh',
          stateClass: 'total_increasing',
          haDomain: 'sensor',
        }),
        position: 0,
        createdAt: now,
        updatedAt: now,
      });
    const picked = {
      gridIn: [meter.cap],
      gridOut: [],
      solar: [],
      batteryIn: [],
      batteryOut: [],
      devices: [],
    };
    const energyItems = async () =>
      (await readHouseHaNeeds(w.services, access, { sourceId: haSourceId })).items.filter(
        (i) => i.refKind === 'energy_prefs',
      );
    try {
      await w.ok(IDS.mara, houseEnergyPicksSet, { picks: picked });
      expect(await energyItems()).toEqual([
        expect.objectContaining({
          refId: meter.cap,
          name: 'Grid meter · Import',
          todo: 'change',
          deviceId: meter.id,
        }),
      ]);
      // Changed in Energy, it lets Home Assistant go.
      await w.ok(IDS.mara, houseEnergyPicksSet, { picks: { ...picked, gridIn: [] } });
      expect(await energyItems()).toEqual([]);
      // Picked again, leaving the meter's device behind lets it go too.
      await w.ok(IDS.mara, houseEnergyPicksSet, { picks: picked });
      expect(await energyItems()).toHaveLength(1);
      await w.ok(IDS.mara, houseInventoryDecide, {
        sourceId: haSourceId,
        itemKind: 'device',
        itemKey: 'dev:ha-device-grid',
        decision: 'drop',
      });
      expect(await energyItems()).toEqual([]);
    } finally {
      await w.ok(IDS.mara, houseInventoryDecide, {
        sourceId: haSourceId,
        itemKind: 'device',
        itemKey: 'dev:ha-device-grid',
        decision: null,
      });
      await db().update(houses).set({ energyPicks: null }).where(eq(houses.id, houseId));
      await db().delete(houseDevices).where(eq(houseDevices.id, meter.id));
    }
  });

  it('counts a room screen with a door picked on Home Assistant until the pick changes', async () => {
    const screen = await roomScreenWith('Hall screen', { doors: [kitchen.id, door.id] });
    const doorItems = async () =>
      (await readHouseHaNeeds(w.services, access, { sourceId: haSourceId })).items.filter(
        (i) => i.refKind === 'room_screen_door',
      );
    try {
      // The kitchen lamp is Whombat's own; the front door is still on Home Assistant.
      expect(await doorItems()).toEqual([
        expect.objectContaining({
          key: `room_screen_door:${screen.id}`,
          refId: screen.id,
          name: 'Hall screen',
          usesName: 'Front door',
          deviceId: door.id,
          todo: 'change',
        }),
      ]);
      await db()
        .update(houseRoomScreens)
        .set({ picks: { doors: [kitchen.id], scenes: [], calendar: null } })
        .where(eq(houseRoomScreens.id, screen.id));
      expect(await doorItems()).toEqual([]);
    } finally {
      await screen.remove();
    }
  });

  it('pauses the whole connection: no source down, House’s bridge and the older automation stop', async () => {
    const svc = houseServiceFor(w.services);
    const triggers = smartHomeTriggersFor(w.services);
    await triggers.tick();
    expect(triggers.followedConnectionIds()).toContain(haId);
    // Home Assistant isn't answering: House would say so.
    svc.ha.setTestHealth(haSourceId, haId, 'Home Assistant', false, new Date(w.now().getTime() - 600_000));
    const before = await loadHouseSnapshot(w.services, w.burrowId);
    expect(before?.sourcesNotAnswering.map((s) => s.sourceId)).toContain(haSourceId);

    const revision = async () =>
      (await db().select({ revision: houses.revision }).from(houses).where(eq(houses.id, houseId)))[0]
        ?.revision ?? 0;
    const revisionBefore = await revision();
    const paused = await setHouseHaPaused(w.services, access, { sourceId: haSourceId, paused: true });
    expect(paused).toMatchObject({ sourceId: haSourceId, paused: true });
    // Apps that have the house open read it again.
    expect(await revision()).toBeGreaterThan(revisionBefore);
    expect(paused.readAt).not.toBeNull();
    expect(svc.ha.health(haSourceId)).toBeNull();
    await triggers.tick();
    expect(triggers.followedConnectionIds()).not.toContain(haId);
    const after = await loadHouseSnapshot(w.services, w.burrowId);
    expect(after?.sourcesNotAnswering.map((s) => s.sourceId)).not.toContain(haSourceId);

    // The list still counts from the saved read while paused.
    const list = await readHouseHaNeeds(w.services, access, { sourceId: haSourceId });
    expect(list).toMatchObject({ paused: true });
    expect(list.totals.entities.needed).toBe(3);

    // Resuming switches it back on.
    await setHouseHaPaused(w.services, access, { sourceId: haSourceId, paused: false });
    const [row] = await db().select().from(houseSources).where(eq(houseSources.id, haSourceId));
    expect(row).toMatchObject({ enabled: true, pausedAt: null });
    await triggers.tick();
    expect(triggers.followedConnectionIds()).toContain(haId);
    await setHouseHaPaused(w.services, access, { sourceId: haSourceId, paused: true });
  });

  it('refuses removing it, in House or with the connection, naming what still needs it', async () => {
    const refused = await w.ok(IDS.mara, houseHaRemove, { sourceId: haSourceId }).catch((err) => err);
    expect(codeOf(refused)).toBe('ha_still_needed');
    const details = detailsOf(refused) as { count: number; blockers: { name: string }[] };
    expect(details.count).toBe((await needs()).items.length);
    expect(details.blockers.map((b) => b.name)).toEqual(expect.arrayContaining(['Porch light', 'Evening']));

    const viaConnection = await w.ok(IDS.mara, removeConnection, { connectionId: haId }).catch((err) => err);
    expect(codeOf(viaConnection)).toBe('ha_still_needed');
    expect(await db().select().from(houseSources).where(eq(houseSources.id, haSourceId))).toHaveLength(1);
  });

  it('removes it once nothing needs it, keeping the unmoved devices and their history', async () => {
    // The owner changes what used Home Assistant and drops the devices that stay behind.
    await w.ok(IDS.mara, deleteAutomation, { automationId: handMade });
    await w.ok(IDS.mara, deleteAutomation, { automationId: older });
    await db().delete(houseScenes).where(eq(houseScenes.id, sceneId));
    await w.ok(IDS.mara, houseAlarmSet, { config: { enabled: true, name: 'Alarm', sensors: [] } } as never);
    await w.ok(IDS.mara, houseForYouSet, { tiles: [] });
    for (const key of ['dev:ha-device-porch', 'dev:ha-device-door', 'dev:ha-device-shed']) {
      await w.ok(IDS.mara, houseInventoryDecide, {
        sourceId: haSourceId,
        itemKind: 'device',
        itemKey: key,
        decision: 'drop',
      });
    }
    // A room screen with the front door picked still holds Home Assistant up, by itself.
    const screen = await roomScreenWith('Hall screen', { doors: [door.id] });
    const held = await readHouseHaNeeds(w.services, access, { sourceId: haSourceId });
    expect(held.items.map((i) => `${i.refKind}:${i.refId}`)).toEqual([`room_screen_door:${screen.id}`]);
    const refused = await w.ok(IDS.mara, houseHaRemove, { sourceId: haSourceId }).catch((err) => err);
    expect(codeOf(refused)).toBe('ha_still_needed');
    expect(detailsOf(refused)?.blockers).toEqual([
      { kind: 'reference', name: 'Hall screen', refKind: 'room_screen_door' },
    ]);
    await db()
      .update(houseRoomScreens)
      .set({ picks: { doors: [], scenes: [], calendar: null } })
      .where(eq(houseRoomScreens.id, screen.id));

    const list = await readHouseHaNeeds(w.services, access, { sourceId: haSourceId });
    expect(list.items).toEqual([]);
    expect(list.ready).toBe(true);
    expect(list.totals.entities).toEqual({ total: 4, moved: 1, dropped: 3, needed: 0 });

    const removed = await w.ok(IDS.mara, houseHaRemove, { sourceId: haSourceId });
    expect(removed).toMatchObject({ removedSourceId: haSourceId, retiredDevices: 3 });
    const keptId = removed.keptSourceId as string;
    expect(keptId).toBeTruthy();

    expect(await db().select().from(houseSources).where(eq(houseSources.id, haSourceId))).toEqual([]);
    const [kept] = await db().select().from(houseSources).where(eq(houseSources.id, keptId));
    expect(kept).toMatchObject({ engine: 'homeassistant', enabled: false, connectionId: null });
    expect(kept?.retiredAt).not.toBeNull();

    // Nothing cascaded away: the devices, their capabilities and their history are all there, hidden from rooms.
    const devs = await db().select().from(houseDevices).where(eq(houseDevices.houseId, houseId));
    for (const d of [porch, door, shed]) {
      expect(devs.find((x) => x.id === d.id)).toMatchObject({ sourceId: keptId, hidden: true });
    }
    expect(devs.find((x) => x.id === kitchen.id)).toMatchObject({ sourceId: nativeSourceId, hidden: false });
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId));
    expect(caps.map((c) => c.id).sort()).toEqual([porch.cap, door.cap, shed.cap, kitchen.cap].sort());
    expect(
      await db().select().from(houseHistoryHourly).where(eq(houseHistoryHourly.capabilityId, shed.cap)),
    ).toHaveLength(24);
    expect(
      await db().select().from(houseHistoryForget).where(eq(houseHistoryForget.capabilityId, shed.cap)),
    ).toEqual([]);
    const history = await readHouseCapabilityHistory(w.services, access, shed.cap, {
      range: 'custom',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
      resolution: '1h',
      limit: 100,
    } as never);
    expect(history.points.length).toBeGreaterThan(0);

    // House settings show them as kept, counted, and an app from before this doesn't see them at all.
    const settings = await readHouseSettings(w.services, access);
    expect(settings.sources.find((s) => s.id === keptId)).toMatchObject({ retired: true, deviceCount: 3 });
    const before74 = await readHouseSettings(w.services, access, 73);
    expect(before74.sources.map((s) => s.id)).not.toContain(keptId);

    // The connection goes on its own now; the kept devices stay.
    await w.ok(IDS.mara, removeConnection, { connectionId: haId });
    expect(
      await db()
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.houseId, houseId), eq(houseDevices.sourceId, keptId))),
    ).toHaveLength(3);
  });
});
