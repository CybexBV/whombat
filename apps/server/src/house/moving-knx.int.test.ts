/**
 * Taking KNX over from Home Assistant (docs/decisions/house-moving.md), against a real Postgres: Home Assistant's KNX
 * entities have no device there, so each pairs with a native capability by its unique id. Two entities on one native
 * device move as its main device and a part, the native integration's own copy is absorbed, the native sync keeps the
 * part apart, an older automation is rewritten, and Move back puts every row back. What stays with Home Assistant is
 * counted and named; a climate control that would stay, or two entities naming one capability, stop the move.
 *
 * Needs Postgres: the switch moves devices, capabilities, hidden bridge rows and automation versions in one commit.
 */
import {
  AutomationDefinition,
  definitionHash,
  encodeNativeCapabilityId,
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  type HouseServiceNativeDevice,
  newId,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  automations,
  automationVersions,
  burrows,
  houseBridgeHidden,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { houseDevicesSet } from './commands';
import { houseMoveConfirm, houseMovePrepare, houseMoveRollback, houseMoveSwitch } from './commands-moving';
import { houseSyncSource } from './commands-sync';
import { setHouseMoveGatesForTest } from './move-gates';
import { checkHouseMove, readHouseMovePreview } from './moving';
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

const THERMOSTAT = 'fn:thermostat';
const HALL = 'ga:1/2/3';
const nativeCap = (key: string, kind: HouseCapabilityKind, haUniqueIds: string[] = []) => ({
  key,
  kind,
  name: key,
  readOnly: kind === 'sensor' || kind === 'binary',
  meta: meta(),
  ...(haUniqueIds.length ? { haUniqueIds } : {}),
});
const NATIVE: HouseServiceNativeDevice[] = [
  {
    key: HALL,
    name: 'Example hall',
    manufacturer: null,
    model: null,
    suggestedRoom: null,
    identifiers: { groupAddresses: ['1/2/3', '1/2/4'] },
    capabilities: [nativeCap('light:1/2/3', 'light', ['1/2/3'])],
  },
  {
    key: THERMOSTAT,
    name: 'Example thermostat',
    manufacturer: null,
    model: null,
    suggestedRoom: null,
    identifiers: { groupAddresses: ['3/1/1', '3/1/2', '3/1/3', '3/1/5', '3/1/9'] },
    capabilities: [
      nativeCap('climate:3/1/2', 'climate', ['3/1/1_3/1/3_3/1/2_None']),
      nativeCap('sensor:3/1/9', 'sensor', ['3/1/9']),
      nativeCap('binary:3/1/5', 'binary'),
    ],
  },
];
/** What the switch gets from the native integration now. */
const NOW = NATIVE.map((d) => ({ key: d.key, name: d.name, capabilities: d.capabilities }));

let haId = '';
let houseId = '';
let haSourceId = '';
let knxSourceId = '';
const ids: Record<string, string> = {};
let nativeCopyId = '';
let olderId = '';
let roomId = '';

/** A Home Assistant KNX entity without a device: a House device of its own, keyed by its registry id. */
async function entity(key: string, kind: HouseCapabilityKind, uniqueId: string, name: string) {
  const deviceId = newId('houseDevice');
  const capId = newId('houseCapability');
  const at = { createdAt: w.now(), updatedAt: w.now() };
  const domain = kind === 'binary' ? 'binary_sensor' : kind;
  await db()
    .insert(houseDevices)
    .values({
      id: deviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name,
      deviceClass: 'everyday',
      externalId: `ent:reg-${key}`,
      deviceExternalId: null,
      ...at,
    });
  await db()
    .insert(houseCapabilities)
    .values({
      id: capId,
      houseId,
      deviceId,
      sourceId: haSourceId,
      kind,
      name,
      externalId: `reg-${key}`,
      deviceExternalId: null,
      entityId: `${domain}.example_${key}`,
      readOnly: kind === 'sensor',
      meta: meta({ haDomain: domain, haUniqueId: uniqueId, haPlatform: 'knx' }),
      position: 0,
      ...at,
    });
  ids[key] = deviceId;
  return deviceId;
}

const codeOf = (err: unknown) => (err as { extra?: { details?: { code?: string } } }).extra?.details?.code;

async function ownerAccess() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(db(), IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  return { burrow, principal };
}

async function preview() {
  const cached = vi.spyOn(houseServiceFor(w.services).native, 'getCachedDevices').mockReturnValue(NATIVE);
  try {
    return await readHouseMovePreview(w.services, await ownerAccess(), {
      scope: 'integration',
      haSourceId,
      nativeSourceId: knxSourceId,
    });
  } finally {
    cached.mockRestore();
  }
}

async function prepare() {
  const p = await preview();
  const { move } = await w.ok(IDS.mara, houseMovePrepare, {
    scope: 'integration',
    haSourceId,
    nativeSourceId: knxSourceId,
    nativeIntegration: 'knx',
    sharing: 'takeover',
    devices: p.devices,
    dependants: p.dependants,
  });
  return move.id;
}

/** Every House row of the house, without the time of its last write: what Move back must put back exactly. */
async function everything() {
  const strip = <T extends { updatedAt: Date }>({ updatedAt: _u, ...rest }: T) => rest;
  const devs = await db().select().from(houseDevices).where(eq(houseDevices.houseId, houseId));
  const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId));
  return {
    devices: devs.map(strip).sort((a, b) => a.id.localeCompare(b.id)),
    capabilities: caps.map(strip).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

const device = async (id: string) => {
  const [row] = await db().select().from(houseDevices).where(eq(houseDevices.id, id));
  const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, id));
  return { row, caps: caps.sort((a, b) => a.position - b.position) };
};

/** The thermostat with Home Assistant's entity for its third part, which the first move gave the thermostat. */
const WITH_WINDOW = NATIVE.map((d) =>
  d.key !== THERMOSTAT
    ? d
    : {
        ...d,
        capabilities: d.capabilities.map((c) =>
          c.key === 'binary:3/1/5' ? { ...c, haUniqueIds: ['3/1/5'] } : c,
        ),
      },
);
const nowOf = (devs: HouseServiceNativeDevice[]) =>
  devs.map((d) => ({ key: d.key, name: d.name, capabilities: d.capabilities }));

async function previewWith(devs: HouseServiceNativeDevice[]) {
  const cached = vi.spyOn(houseServiceFor(w.services).native, 'getCachedDevices').mockReturnValue(devs);
  try {
    return await readHouseMovePreview(w.services, await ownerAccess(), {
      scope: 'integration',
      haSourceId,
      nativeSourceId: knxSourceId,
    });
  } finally {
    cached.mockRestore();
  }
}

/** The native integration reports these devices whole, as its sync does. */
async function syncNative(devs: HouseServiceNativeDevice[]) {
  const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
  await w.ok(signer, houseSyncSource, {
    sourceId: knxSourceId,
    discovery: {
      complete: true,
      groups: [],
      rooms: [],
      people: [],
      temperatureUnit: 'C',
      devices: devs.map((d) => ({
        externalId: d.key,
        deviceExternalId: d.key,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        name: d.name,
        externalAreaId: null,
        defaultPlacement: 'unplaced' as const,
        capabilities: d.capabilities.map((c, position) => ({
          externalId: encodeNativeCapabilityId(d.key, c.key),
          deviceExternalId: d.key,
          entityId: null,
          unregistered: false,
          ambiguous: false,
          kind: c.kind,
          name: c.name,
          readOnly: c.readOnly,
          meta: c.meta,
          position,
        })),
      })),
    },
  });
}

/** All of it checks out through Whombat. */
async function checkAll(moveId: string) {
  const svc = houseServiceFor(w.services);
  const health = vi
    .spyOn(svc.native, 'health')
    .mockReturnValue({ answering: true } as unknown as ReturnType<typeof svc.native.health>);
  const states = vi
    .spyOn(svc.native, 'stateOf')
    .mockReturnValue({ state: { available: true, lastChanged: null } } as unknown as ReturnType<
      typeof svc.native.stateOf
    >);
  try {
    return await checkHouseMove(w.services, await ownerAccess(), moveId);
  } finally {
    health.mockRestore();
    states.mockRestore();
  }
}

beforeAll(async () => {
  const at = { createdAt: w.now(), updatedAt: w.now() };
  haId = await insertConnection(w.services, {
    catalogId: 'homeassistant',
    burrowId: w.burrowId,
    connectedById: IDS.mara,
    label: 'Home Assistant',
    fields: { url: 'http://homeassistant.example.com:8123' },
    secret: 'test-token',
    // Waiting for a new sign-in: the preview asks this Home Assistant nothing over the network.
    status: 'needs_reauth',
  });
  houseId = newId('house');
  haSourceId = newId('houseSource');
  knxSourceId = newId('houseSource');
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
    .values({ id: roomId, houseId, groupId, name: 'Hall', ...at });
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
        id: knxSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-knx-1',
        nativeIntegration: 'knx',
        name: 'KNX',
        ...at,
      },
    ]);
  await entity('hall', 'light', '1/2/3', 'Example hall');
  await entity('climate', 'climate', '3/1/1_3/1/3_3/1/2_None', 'Example thermostat');
  await entity('humidity', 'sensor', '3/1/9', 'Example humidity');
  await entity('ui', 'light', 'knx_es_01JD3XAMPLE000000000000000', 'Example porch');

  // The KNX integration added the thermostat to House on its own before the move.
  nativeCopyId = newId('houseDevice');
  await db()
    .insert(houseDevices)
    .values({
      id: nativeCopyId,
      houseId,
      sourceId: knxSourceId,
      engine: 'native',
      placement: 'unplaced',
      name: 'Example thermostat',
      externalId: THERMOSTAT,
      deviceExternalId: THERMOSTAT,
      ...at,
    });
  await db()
    .insert(houseCapabilities)
    .values(
      (NATIVE[1]?.capabilities ?? []).map((c, position) => ({
        id: newId('houseCapability'),
        houseId,
        deviceId: nativeCopyId,
        sourceId: knxSourceId,
        kind: c.kind,
        name: c.name,
        externalId: encodeNativeCapabilityId(THERMOSTAT, c.key),
        deviceExternalId: THERMOSTAT,
        readOnly: c.readOnly,
        meta: c.meta,
        position,
        ...at,
      })),
    );

  // An older Whombat automation on the hall light, made before the move.
  olderId = await w.publish({
    version: 1,
    conversationId: IDS.incidents,
    triggers: [{ kind: 'manual' }],
    steps: [{ id: 'tell', kind: 'post_message', text: 'Hello' }],
  });
  const definition = AutomationDefinition.parse({
    version: 1,
    conversationId: IDS.incidents,
    triggers: [{ kind: 'home_state', connectionId: haId, entity: 'light.example_hall', to: 'on' }],
    steps: [
      {
        id: 'off',
        kind: 'run_action',
        thing: `connection:${haId}`,
        thingName: 'Home Assistant',
        action: 'turn_off',
        target: 'light.example_hall',
        targetName: 'Example hall',
        otherwise: 'skip',
      },
    ],
  });
  await db()
    .insert(automationVersions)
    .values({
      automationId: olderId,
      n: 2,
      definition,
      definitionHash: definitionHash(definition),
      publishedById: IDS.mara,
      publishedAt: w.now(),
    });
  await db().update(automations).set({ currentVersion: 2 }).where(eq(automations.id, olderId));
  setHouseMoveGatesForTest(w.services, { houseAutomationsReady: true });
});

describe('taking KNX over entity by entity', () => {
  it('pairs each entity by its unique id and names the one that stays', async () => {
    const p = await preview();
    const plans = new Map(p.devices.map((d) => [d.deviceId, d]));
    expect([...plans.keys()].sort()).toEqual([ids.hall, ids.climate, ids.humidity].sort());
    expect(plans.get(ids.hall ?? '')).toMatchObject({
      nativeDeviceKey: HALL,
      proofs: [{ kind: 'integration_uid', value: 'knx:1/2/3' }],
    });
    // The thermostat keeps the native key and takes what nobody pairs with; its reading is a part and takes nothing.
    expect(plans.get(ids.climate ?? '')?.unmatchedNativeCapabilities.map((c) => c.capabilityKey)).toEqual([
      'binary:3/1/5',
    ]);
    expect(plans.get(ids.humidity ?? '')).toMatchObject({
      nativeDeviceKey: THERMOSTAT,
      unmatchedNativeCapabilities: [],
    });
    expect(p.entities).toMatchObject({ total: 4, moving: 3 });
    expect(p.entities?.staying).toEqual([
      expect.objectContaining({ deviceId: ids.ui, reason: 'made_in_ha_ui', name: 'Example porch' }),
    ]);
    const codes = p.blocks.map((b) => b.code);
    for (const code of [
      'integration_device_unmatched',
      'move_unmatched_control',
      'ambiguous_capability_match',
      'ambiguous_device_match',
      'no_devices_to_move',
    ])
      expect(codes).not.toContain(code);
  });

  it('switches the entities onto the native devices, the reading as a part, and moves them back exactly', async () => {
    const before = await everything();
    const moveId = await prepare();
    const switched = await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: NOW });
    expect(switched.move.rewrittenAutomationIds).toEqual([olderId]);

    const hall = await device(ids.hall ?? '');
    expect(hall.row).toMatchObject({ engine: 'native', sourceId: knxSourceId, externalId: HALL });
    expect(hall.caps.map((c) => c.externalId)).toEqual([encodeNativeCapabilityId(HALL, 'light:1/2/3')]);
    const main = await device(ids.climate ?? '');
    expect(main.row).toMatchObject({ externalId: THERMOSTAT, deviceExternalId: THERMOSTAT });
    expect(main.caps.map((c) => c.kind).sort()).toEqual(['binary', 'climate']);
    const part = await device(ids.humidity ?? '');
    expect(part.row).toMatchObject({
      engine: 'native',
      externalId: encodeNativeCapabilityId(THERMOSTAT, 'sensor:3/1/9'),
      deviceExternalId: THERMOSTAT,
      originHaEntityIds: ['sensor.example_humidity'],
    });
    expect(part.caps.map((c) => c.externalId)).toEqual([
      encodeNativeCapabilityId(THERMOSTAT, 'sensor:3/1/9'),
    ]);
    // The native integration's own copy became the thermostat; the porch light stays with Home Assistant.
    expect((await device(nativeCopyId)).row).toBeUndefined();
    expect((await device(ids.ui ?? '')).row?.engine).toBe('homeassistant');
    const hidden = await db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, moveId));
    expect(hidden.map((h) => h.haEntityId).filter(Boolean)).toEqual(
      expect.arrayContaining(['light.example_hall', 'climate.example_climate', 'sensor.example_humidity']),
    );

    // The native sync reports the thermostat whole: the part keeps its reading, nothing new appears.
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    await w.ok(signer, houseSyncSource, {
      sourceId: knxSourceId,
      discovery: {
        complete: true,
        groups: [],
        rooms: [],
        people: [],
        temperatureUnit: 'C',
        devices: NATIVE.map((d) => ({
          externalId: d.key,
          deviceExternalId: d.key,
          entityId: null,
          unregistered: false,
          ambiguous: false,
          name: d.name,
          externalAreaId: null,
          defaultPlacement: 'unplaced' as const,
          capabilities: d.capabilities.map((c, position) => ({
            externalId: encodeNativeCapabilityId(d.key, c.key),
            deviceExternalId: d.key,
            entityId: null,
            unregistered: false,
            ambiguous: false,
            kind: c.kind,
            name: c.name,
            readOnly: c.readOnly,
            meta: c.meta,
            position,
          })),
        })),
      },
    });
    expect((await device(ids.humidity ?? '')).caps.map((c) => c.kind)).toEqual(['sensor']);
    expect((await device(ids.climate ?? '')).caps.map((c) => c.kind).sort()).toEqual(['binary', 'climate']);
    const nativeRows = await db().select().from(houseDevices).where(eq(houseDevices.sourceId, knxSourceId));
    expect(nativeRows.filter((d) => d.goneAt === null && d.missingSince === null)).toHaveLength(3);

    const checked = await checkAll(moveId);
    expect(checked.move.checkResult?.devices.every((d) => d.available)).toBe(true);

    const back = await w.ok(IDS.mara, houseMoveRollback, {
      moveId,
      haAnsweringDeviceIds: [ids.hall, ids.climate, ids.humidity].filter((x): x is string => Boolean(x)),
    });
    expect(back.move.state).toBe('rolled_back');
    expect(await everything()).toEqual(before);
    const [older] = await db().select().from(automations).where(eq(automations.id, olderId));
    const [live] = await db()
      .select()
      .from(automationVersions)
      .where(eq(automationVersions.automationId, olderId))
      .then((r) => r.filter((v) => v.n === older?.currentVersion));
    expect(JSON.stringify(live?.definition)).toContain('light.example_hall');
  });

  it('switches, checks and confirms', async () => {
    const moveId = await prepare();
    await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: NOW });
    await checkAll(moveId);
    const { move } = await w.ok(IDS.mara, houseMoveConfirm, { moveId });
    expect(move.state).toBe('confirmed');
    expect((await device(ids.humidity ?? '')).row?.externalId).toBe(
      encodeNativeCapabilityId(THERMOSTAT, 'sensor:3/1/9'),
    );
    const [row] = await db().select().from(houseMoves).where(eq(houseMoves.id, moveId));
    expect(row?.deviceIds.sort()).toEqual([ids.hall, ids.climate, ids.humidity].sort());
    // The reading is part of the thermostat: it goes with it, never alone.
    const err = await w
      .ok(IDS.mara, houseDevicesSet, { deviceId: ids.humidity ?? '', remove: true })
      .catch((e: unknown) => e);
    expect(codeOf(err)).toBe('device_is_part');
    expect((err as { extra?: { details?: Record<string, unknown> } }).extra?.details).toMatchObject({
      deviceId: ids.climate,
      deviceName: 'Example thermostat',
    });
  });

  it('never lets a second take-over touch what the first one moved', async () => {
    // Home Assistant has an entity for the thermostat's third part now, which the first move gave the thermostat.
    const windowId = await entity('window', 'binary', '3/1/5', 'Example window');
    const withWindow = NATIVE.map((d) =>
      d.key !== THERMOSTAT
        ? d
        : {
            ...d,
            capabilities: d.capabilities.map((c) =>
              c.key === 'binary:3/1/5' ? { ...c, haUniqueIds: ['3/1/5'] } : c,
            ),
          },
    );
    const before = await everything();
    const cached = vi
      .spyOn(houseServiceFor(w.services).native, 'getCachedDevices')
      .mockReturnValue(withWindow);
    const p = await readHouseMovePreview(w.services, await ownerAccess(), {
      scope: 'integration',
      haSourceId,
      nativeSourceId: knxSourceId,
    }).finally(() => cached.mockRestore());
    // The thermostat goes through Whombat already: the window's partner is part of it.
    expect(p.blocks).toContainEqual({
      code: 'device_already_moved',
      deviceId: ids.climate,
      deviceName: 'Example thermostat',
    });
    expect(p.canProceed).toBe(false);

    // A plan made anyway is refused at the switch, and nothing of the first move changes.
    const { move } = await w.ok(IDS.mara, houseMovePrepare, {
      scope: 'integration',
      haSourceId,
      nativeSourceId: knxSourceId,
      nativeIntegration: 'knx',
      sharing: 'takeover',
      devices: p.devices.filter((d) => d.deviceId === windowId),
      dependants: p.dependants,
    });
    const now = withWindow.map((d) => ({ key: d.key, name: d.name, capabilities: d.capabilities }));
    await expect(w.ok(IDS.mara, houseMoveSwitch, { moveId: move.id, nativeDevices: now })).rejects.toSatisfy(
      (err) => codeOf(err) === 'device_already_moved',
    );
    expect(await everything()).toEqual(before);
    await w.ok(IDS.mara, houseMoveRollback, { moveId: move.id });
    await db().delete(houseDevices).where(eq(houseDevices.id, windowId));
  });

  it('keeps the first move’s rows while the native integration misses them, and refuses with words', async () => {
    const windowId = await entity('window2', 'binary', '3/1/5', 'Example window');
    const gone = async (id: string, at: Date | null) =>
      db().update(houseDevices).set({ goneAt: at }).where(eq(houseDevices.id, id));
    const second = async () => {
      const p = await previewWith(WITH_WINDOW);
      const { move } = await w.ok(IDS.mara, houseMovePrepare, {
        scope: 'integration',
        haSourceId,
        nativeSourceId: knxSourceId,
        nativeIntegration: 'knx',
        sharing: 'takeover',
        devices: p.devices.filter((d) => d.deviceId === windowId),
        dependants: p.dependants,
      });
      const before = await everything();
      const err = await w
        .ok(IDS.mara, houseMoveSwitch, { moveId: move.id, nativeDevices: nowOf(WITH_WINDOW) })
        .catch((e: unknown) => e);
      expect(await everything()).toEqual(before);
      await w.ok(IDS.mara, houseMoveRollback, { moveId: move.id });
      return { blocks: p.blocks, code: codeOf(err) };
    };

    // The thermostat and its reading both missing a week: a second take-over waits, never a database error.
    await gone(ids.climate ?? '', w.now());
    await gone(ids.humidity ?? '', w.now());
    const both = await second();
    expect(both.blocks).toContainEqual(
      expect.objectContaining({ code: 'device_already_moved', deviceId: ids.climate }),
    );
    expect(both.code).toBe('device_already_moved');

    // Only the reading is left of the first move, and it is missing too: it keeps its reading.
    const main = await device(ids.climate ?? '');
    await db()
      .delete(houseDevices)
      .where(eq(houseDevices.id, ids.climate ?? ''));
    const part = await second();
    expect(part.blocks).toContainEqual(
      expect.objectContaining({ code: 'device_already_moved', deviceId: ids.humidity }),
    );
    expect(part.code).toBe('device_already_moved');
    expect((await device(ids.humidity ?? '')).caps.map((c) => c.kind)).toEqual(['sensor']);

    if (main.row) await db().insert(houseDevices).values(main.row);
    if (main.caps.length) await db().insert(houseCapabilities).values(main.caps);
    await gone(ids.climate ?? '', null);
    await gone(ids.humidity ?? '', null);
    await db().delete(houseDevices).where(eq(houseDevices.id, windowId));
  });

  it('removes a moved device with its parts, after which it can be taken over again', async () => {
    const hiddenOf = async (entityId: string) =>
      db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.haEntityId, entityId));
    expect(await hiddenOf('sensor.example_humidity')).not.toHaveLength(0);

    await w.ok(IDS.mara, houseDevicesSet, { deviceId: ids.climate ?? '', remove: true });
    expect((await device(ids.climate ?? '')).row).toBeUndefined();
    expect((await device(ids.humidity ?? '')).row).toBeUndefined();
    expect(await hiddenOf('sensor.example_humidity')).toHaveLength(0);

    // The native integration still has the thermostat: it comes back as its own device, whole.
    await syncNative(NATIVE);
    const [back] = await db().select().from(houseDevices).where(eq(houseDevices.externalId, THERMOSTAT));
    expect(back).toMatchObject({ sourceId: knxSourceId, originHaSourceId: null });
    expect((await device(back?.id ?? '')).caps.map((c) => c.kind).sort()).toEqual([
      'binary',
      'climate',
      'sensor',
    ]);

    // Home Assistant's entities show again, and the thermostat can be taken over once more.
    await entity('climate', 'climate', '3/1/1_3/1/3_3/1/2_None', 'Example thermostat');
    await entity('humidity', 'sensor', '3/1/9', 'Example humidity');
    const p = await previewWith(NATIVE);
    expect(p.blocks.filter((b) => b.code === 'device_already_moved')).toEqual([]);
    const { move } = await w.ok(IDS.mara, houseMovePrepare, {
      scope: 'integration',
      haSourceId,
      nativeSourceId: knxSourceId,
      nativeIntegration: 'knx',
      sharing: 'takeover',
      devices: p.devices.filter((d) => d.deviceId === ids.climate || d.deviceId === ids.humidity),
      dependants: p.dependants,
    });
    await w.ok(IDS.mara, houseMoveSwitch, { moveId: move.id, nativeDevices: NOW });
    expect((await device(ids.climate ?? '')).row).toMatchObject({ externalId: THERMOSTAT });
    await w.ok(IDS.mara, houseMoveRollback, {
      moveId: move.id,
      haAnsweringDeviceIds: [ids.climate ?? '', ids.humidity ?? ''],
    });
  });
});

describe('what stops a KNX take-over', () => {
  it('names a climate control that would stay and two entities that claim one capability', async () => {
    // New Home Assistant entities after the confirmed move: a thermostat Whombat doesn't find, two on one address.
    await entity('attic', 'climate', '9/1/1_9/1/3_9/1/2_None', 'Example attic');
    // Home Assistant sets this one's temperature through a setpoint shift, which Whombat doesn't do yet.
    await entity('study', 'climate', '3/1/1_3/1/3_3/1/2_3/1/6', 'Example study');
    await entity('door_a', 'switch', '6/0/1', 'Example door');
    await entity('door_b', 'switch', '6/0/1', 'Example door 2');
    const door: HouseServiceNativeDevice = {
      key: 'ga:6/0/1',
      name: 'Example door',
      manufacturer: null,
      model: null,
      suggestedRoom: null,
      identifiers: { groupAddresses: ['6/0/1'] },
      capabilities: [nativeCap('switch:6/0/1', 'switch', ['6/0/1'])],
    };
    const cached = vi
      .spyOn(houseServiceFor(w.services).native, 'getCachedDevices')
      .mockReturnValue([...NATIVE, door]);
    try {
      const p = await readHouseMovePreview(w.services, await ownerAccess(), {
        scope: 'integration',
        haSourceId,
        nativeSourceId: knxSourceId,
      });
      expect(p.blocks).toContainEqual(
        expect.objectContaining({ code: 'move_unmatched_control', deviceId: ids.attic }),
      );
      expect(p.blocks).toContainEqual(
        expect.objectContaining({ code: 'move_unmatched_control', deviceId: ids.study }),
      );
      expect(p.entities?.staying).toContainEqual(
        expect.objectContaining({ deviceId: ids.study, reason: 'setpoint_shift' }),
      );
      const unclear = p.blocks.filter((b) => b.code === 'ambiguous_capability_match').map((b) => b.deviceId);
      expect(unclear.sort()).toEqual([ids.door_a, ids.door_b].sort());
      // Even on a preview that can't go ahead, every entity moves or is named as staying.
      expect(p.entities?.total).toBe((p.entities?.moving ?? 0) + (p.entities?.staying.length ?? 0));
      expect(p.blocks.filter((b) => b.deviceId === ids.door_a).map((b) => b.code)).toEqual([
        'ambiguous_capability_match',
      ]);
      expect(p.canProceed).toBe(false);
    } finally {
      cached.mockRestore();
    }
  });
});
