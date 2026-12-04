/**
 * Moving a device off Home Assistant (docs/decisions/house-moving.md), against a real Postgres: the move record through
 * a restart at each step, the switch that keeps the Whombat id and records Home Assistant's ids, the bridge's entities
 * left out of House (by entity and registry id), the older automation rewritten in the same commit and started by a
 * house state change, Move back that restores every row, the confirm that needs a passing check and hides for good, the
 * Home Assistant automation switched off intent first, refused moves (a stale plan, looser access, an automation on
 * the native copy, a device of a whole integration left behind), removal while a move holds a device, and the owner
 * rule.
 *
 * Needs Postgres: the move's tables (`house_moves`, `house_bridge_hidden`, `house_ha_automation_handoffs`) and the
 * origin columns come from migration 0085, and a switch writes devices, capabilities and automation versions together.
 */
import {
  AutomationDefinition,
  type AutomationDefinitionInput,
  classifyCapability,
  definitionHash,
  encodeNativeCapabilityId,
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  type HouseMoveDependants,
  type HouseMoveDevicePlan,
  matchDeviceCapabilities,
  newId,
  validateDefinition,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eventFacts } from '../automations/engine/event-facts';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  automations,
  automationVersions,
  burrows,
  catalogConnections,
  houseActions,
  houseBridgeHidden,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseGroups,
  houseHaAutomationHandoffs,
  houseHaAutomationImports,
  houseMoves,
  houseRooms,
  houseScenes,
  houseSources,
  houses,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { houseDetachNativeSource, houseDevicesSet } from './commands';
import {
  houseMoveCheck,
  houseMoveConfirm,
  houseMoveHaAutomationHandoffSet,
  houseMoveHaAutomationTurnOffRecord,
  houseMovePrepare,
  houseMoveRollback,
  houseMoveSwitch,
} from './commands-moving';
import { houseSyncSource } from './commands-sync';
import { houseTriggersFor, noteHouse } from './house-triggers';
import {
  checkHouseMove,
  readHouseMovePreview,
  rollbackHouseMove,
  switchHouseMove,
  switchOffHaAutomationForMove,
} from './moving';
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

const LAMP_ENTITY = 'light.living_lamp';
const POWER_ENTITY = 'sensor.living_lamp_power';
/** Home Assistant's entity registry ids for them: what stays when an entity is renamed there. */
const LAMP_REG = 'reg-living-lamp-light';
const POWER_REG = 'reg-living-lamp-power';
const HA_DEVICE = 'ha-device-lamp';
const NATIVE_KEY = 'hue-light-0017880100';
const NATIVE_DEVICE = {
  key: NATIVE_KEY,
  name: 'Hue color lamp 1',
  capabilities: [
    {
      key: 'light',
      kind: 'light' as const,
      name: 'Light',
      readOnly: false,
      meta: meta({ supportsBrightness: true }),
    },
    { key: 'rssi', kind: 'sensor' as const, name: 'Signal', readOnly: true, meta: meta({ unit: 'dBm' }) },
  ],
};

let haId = '';
let houseId = '';
let haSourceId = '';
let nativeSourceId = '';
let roomId = '';
let lampId = '';
let lightCapId = '';
let powerCapId = '';
/** The native integration's own row for the same lamp, added before the move (absorbed by the switch). */
let nativeDupId = '';
let nativeDupCapId = '';
let olderId = '';

async function rows(deviceIds: string[]) {
  const devs = await db()
    .select()
    .from(houseDevices)
    .where(eq(houseDevices.houseId, houseId))
    .then((r) => r.filter((d) => deviceIds.includes(d.id)));
  const caps = await db()
    .select()
    .from(houseCapabilities)
    .where(eq(houseCapabilities.houseId, houseId))
    .then((r) => r.filter((c) => deviceIds.includes(c.deviceId)));
  // What Move back must put back exactly; only the time of the last write differs.
  const strip = <T extends { updatedAt: Date }>({ updatedAt: _u, ...rest }: T) => rest;
  return {
    devices: devs.map(strip).sort((a, b) => a.id.localeCompare(b.id)),
    capabilities: caps.map(strip).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** An older automation, as published before the move: a `home_state` trigger and a `run_action` step on the lamp. */
async function olderAutomation(def: AutomationDefinitionInput): Promise<string> {
  const id = await w.publish({
    version: 1,
    conversationId: IDS.incidents,
    triggers: [{ kind: 'manual' }],
    steps: [{ id: 'tell', kind: 'post_message', text: 'Hello' }],
  });
  const [row] = await db().select().from(automations).where(eq(automations.id, id));
  const n = (row?.currentVersion ?? 0) + 1;
  const definition = AutomationDefinition.parse(def);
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

const lampAutomation = (): AutomationDefinitionInput => ({
  version: 1,
  conversationId: IDS.incidents,
  triggers: [
    {
      kind: 'home_state',
      connectionId: haId,
      entity: LAMP_ENTITY,
      entityName: 'Living room lamp',
      to: 'on',
      forMinutes: 5,
    },
  ],
  steps: [
    {
      id: 'off',
      kind: 'run_action',
      thing: `connection:${haId}`,
      thingName: 'Home Assistant',
      action: 'turn_off',
      target: LAMP_ENTITY,
      targetName: 'Living room lamp',
      otherwise: 'skip',
    },
  ],
});

async function plan(): Promise<HouseMoveDevicePlan> {
  const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, lampId));
  const match = matchDeviceCapabilities(
    NATIVE_KEY,
    caps.map((c) => ({
      id: c.id,
      externalId: c.externalId,
      entityId: c.entityId,
      name: c.name,
      kind: c.kind,
      meta: c.meta,
    })),
    NATIVE_DEVICE.capabilities.map((c) => ({ key: c.key, name: c.name, kind: c.kind, meta: c.meta })),
  );
  return {
    deviceId: lampId,
    deviceName: 'Living room lamp',
    haDeviceId: HA_DEVICE,
    haExternalId: HA_DEVICE,
    haEntityIds: [LAMP_ENTITY, POWER_ENTITY],
    nativeSourceId,
    nativeIntegration: 'hue',
    nativeDeviceKey: NATIVE_KEY,
    nativeDeviceName: NATIVE_DEVICE.name,
    proofs: [{ kind: 'mac', value: '00:17:88:01:00:aa:bb:cc' }],
    matchedCapabilities: match.matched,
    unmatchedHaCapabilities: match.unmatchedHa,
    unmatchedNativeCapabilities: match.unmatchedNative,
    exposedToAppleHome: false,
  };
}

const dependants = (haAutomations: { id: string; name: string }[] = []): HouseMoveDependants => ({
  haAccessDenied: false,
  haAutomations,
  haScripts: [],
  haScenes: [],
  haGroups: [],
  haAreas: [],
  appleHomeBridges: [],
  whombatScenes: [],
  whombatForYouCount: 0,
  whombatScreens: [],
  whombatAutomations: [],
});

async function prepare(haAutomations: { id: string; name: string }[] = []) {
  const { move } = await w.ok(IDS.mara, houseMovePrepare, {
    scope: 'device',
    haSourceId,
    nativeSourceId,
    nativeIntegration: 'hue',
    sharing: 'shared',
    devices: [await plan()],
    dependants: dependants(haAutomations),
  });
  return move.id;
}

async function moveRow(moveId: string) {
  const [row] = await db().select().from(houseMoves).where(eq(houseMoves.id, moveId));
  if (!row) throw new Error(`no move ${moveId}`);
  return row;
}

const codeOf = (err: unknown) => (err as { extra?: { details?: { code?: string } } }).extra?.details?.code;
const detailsOf = (err: unknown) => (err as { extra?: { details?: Record<string, unknown> } }).extra?.details;

const SUNSET = { id: 'automation.lamp_at_sunset', name: 'Lamp at sunset' };
const NIGHT = { id: 'automation.lamp_off_at_night', name: 'Lamp off at night' };

/** The brought-over replacement of a Home Assistant automation, turned on: what a move checks before switching off. */
async function replacementOn(entityId: string): Promise<void> {
  await db()
    .insert(houseHaAutomationImports)
    .values({
      id: newId('automation'),
      houseId,
      sourceId: haSourceId,
      burrowId: w.burrowId,
      itemKind: 'automation',
      haEntityId: entityId,
      haSourceId: entityId.slice('automation.'.length),
      name: entityId,
      enabled: true,
      revision: 1,
      changes: [],
      haEnabledLastSeen: true,
      importedAt: w.now(),
      updatedAt: w.now(),
    });
}

/** A check of the lamp through Whombat: answering or not. */
const lampCheck = (answering: boolean) => ({
  checkedAt: w.now().toISOString(),
  nativeAnswering: answering,
  devices: [
    {
      deviceId: lampId,
      name: 'Living room lamp',
      available: answering,
      liveCapabilities: answering ? 2 : 0,
      totalCapabilities: 2,
      lastChanged: null,
    },
  ],
});

/** Removing a device from House, as the owner does in Settings. */
const removeDevice = (deviceId: string) => w.ok(IDS.mara, houseDevicesSet, { deviceId, remove: true });

/** The owner's access, for the server functions the routes call. */
async function ownerAccess() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(db(), IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  return { burrow, principal };
}

/** What the bridge reports for one Home Assistant device: its entities, as `[registry id, entity id, kind]`. */
async function bridgeReports(
  devices: {
    externalId: string;
    name: string;
    entities: [string, string, 'light' | 'sensor' | 'switch'][];
  }[],
) {
  const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
  await w.ok(signer, houseSyncSource, {
    sourceId: haSourceId,
    discovery: {
      complete: true,
      groups: [],
      rooms: [],
      people: [],
      temperatureUnit: 'C',
      devices: devices.map((d) => ({
        externalId: d.externalId,
        deviceExternalId: d.externalId,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        name: d.name,
        externalAreaId: null,
        defaultPlacement: 'unplaced' as const,
        capabilities: d.entities.map(([externalId, entityId, kind], position) => ({
          externalId,
          deviceExternalId: d.externalId,
          entityId,
          unregistered: false,
          ambiguous: false,
          kind,
          name: entityId,
          readOnly: kind === 'sensor',
          meta: meta(),
          position,
        })),
      })),
    },
  });
  const rows = await db().select().from(houseDevices).where(eq(houseDevices.sourceId, haSourceId));
  return rows.filter((d) => d.goneAt === null);
}

beforeAll(async () => {
  const now = w.now();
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
  lampId = newId('houseDevice');
  lightCapId = newId('houseCapability');
  powerCapId = newId('houseCapability');
  nativeDupId = newId('houseDevice');
  nativeDupCapId = newId('houseCapability');
  const at = { createdAt: now, updatedAt: now };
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
        nativeInstanceId: 'inst-hue-1',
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
    .values({ id: roomId, houseId, groupId, name: 'Living room', ...at });
  await db()
    .insert(houseDevices)
    .values([
      {
        id: lampId,
        houseId,
        sourceId: haSourceId,
        engine: 'homeassistant',
        placement: 'room',
        roomId,
        name: 'Living room lamp',
        deviceClass: 'everyday',
        externalId: HA_DEVICE,
        deviceExternalId: HA_DEVICE,
        haConnections: [['mac', '00:17:88:01:00:aa:bb:cc']],
        ...at,
      },
      {
        id: nativeDupId,
        houseId,
        sourceId: nativeSourceId,
        engine: 'native',
        placement: 'unplaced',
        name: NATIVE_DEVICE.name,
        externalId: NATIVE_KEY,
        deviceExternalId: NATIVE_KEY,
        ...at,
      },
    ]);
  await db()
    .insert(houseCapabilities)
    .values([
      {
        id: lightCapId,
        houseId,
        deviceId: lampId,
        sourceId: haSourceId,
        kind: 'light',
        name: 'Living room lamp',
        externalId: LAMP_REG,
        deviceExternalId: HA_DEVICE,
        entityId: LAMP_ENTITY,
        meta: meta({ supportsBrightness: true, haDomain: 'light' }),
        position: 0,
        ...at,
      },
      {
        id: powerCapId,
        houseId,
        deviceId: lampId,
        sourceId: haSourceId,
        kind: 'sensor',
        name: 'Power',
        externalId: POWER_REG,
        deviceExternalId: HA_DEVICE,
        entityId: POWER_ENTITY,
        readOnly: true,
        meta: meta({ deviceClass: 'power', unit: 'W', haDomain: 'sensor' }),
        position: 1,
        ...at,
      },
      {
        id: nativeDupCapId,
        houseId,
        deviceId: nativeDupId,
        sourceId: nativeSourceId,
        kind: 'light',
        name: 'Light',
        externalId: encodeNativeCapabilityId(NATIVE_KEY, 'light'),
        deviceExternalId: NATIVE_KEY,
        meta: meta(),
        position: 0,
        ...at,
      },
    ]);
  olderId = await olderAutomation(lampAutomation());
});

describe('a move is the owner’s', () => {
  it('refuses anyone else', async () => {
    const input = {
      scope: 'device' as const,
      haSourceId,
      nativeSourceId,
      nativeIntegration: 'hue' as const,
      sharing: 'shared' as const,
      devices: [await plan()],
      dependants: dependants(),
    };
    await expect(w.ok(IDS.dusty, houseMovePrepare, input)).rejects.toThrow();
    expect(await db().select().from(houseMoves).where(eq(houseMoves.houseId, houseId))).toHaveLength(0);
  });
});

describe('moving the living room lamp', () => {
  let moveId = '';
  let before: Awaited<ReturnType<typeof rows>>;
  let olderBefore: AutomationDefinition;

  it('prepares a record that survives a restart, and changes nothing yet', async () => {
    before = await rows([lampId, nativeDupId]);
    const [v] = await db()
      .select()
      .from(automationVersions)
      .innerJoin(automations, eq(automations.id, automationVersions.automationId))
      .where(
        and(
          eq(automationVersions.automationId, olderId),
          eq(automationVersions.n, automations.currentVersion),
        ),
      );
    if (!v) throw new Error('no live version');
    olderBefore = v.automation_versions.definition;
    moveId = await prepare([SUNSET]);
    await w.restart();
    const row = await moveRow(moveId);
    expect(row.state).toBe('prepared');
    expect(row.deviceIds).toEqual([lampId]);
    expect(await rows([lampId, nativeDupId])).toEqual(before);
    // A second move of the same lamp waits for this one.
    await expect(prepare()).rejects.toSatisfy((err) => codeOf(err) === 'move_already_in_progress');
  });

  it('keeps the lamp and its native copy in House while the move is unfinished', async () => {
    for (const deviceId of [lampId, nativeDupId])
      await expect(removeDevice(deviceId)).rejects.toSatisfy((err) => codeOf(err) === 'move_in_progress');
    expect(await rows([lampId, nativeDupId])).toEqual(before);
  });

  it('refuses to switch while an automation was made on the native integration’s own copy of the lamp', async () => {
    const onCopy = await olderAutomation({
      version: 1,
      conversationId: IDS.incidents,
      triggers: [
        {
          kind: 'house',
          deviceName: NATIVE_DEVICE.name,
          trigger: { kind: 'state', deviceId: nativeDupId, capabilityId: nativeDupCapId, to: 'on' },
        },
      ],
      steps: [{ id: 'tell', kind: 'post_message', text: 'The lamp is on.' }],
    });
    const err = await w
      .ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_DEVICE] })
      .catch((e: unknown) => e);
    expect(codeOf(err)).toBe('automation_cannot_rewrite');
    expect(detailsOf(err)).toMatchObject({ automationId: onCopy, refusalCode: 'names_native_copy' });
    expect(await rows([lampId, nativeDupId])).toEqual(before);
    await db().update(automations).set({ deletedAt: w.now() }).where(eq(automations.id, onCopy));
  });

  it('refuses to switch unless the native integration answers a fresh read now', async () => {
    // No house service runs here: only what it had cached would be there.
    await expect(switchHouseMove(w.services, await ownerAccess(), moveId)).rejects.toSatisfy(
      (err) => codeOf(err) === 'native_source_not_answering',
    );
    expect((await moveRow(moveId)).state).toBe('prepared');
  });

  it('refuses to switch when the native integration doesn’t report the lamp now', async () => {
    await expect(w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [] })).rejects.toSatisfy(
      (err) => codeOf(err) === 'native_device_missing',
    );
    expect((await moveRow(moveId)).state).toBe('prepared');
  });

  it('refuses to switch while an older automation names a reading the native lamp doesn’t have', async () => {
    const blocker = await olderAutomation({
      version: 1,
      conversationId: IDS.incidents,
      triggers: [{ kind: 'home_state', connectionId: haId, entity: POWER_ENTITY, to: '0' }],
      steps: [{ id: 'tell', kind: 'post_message', text: 'The lamp uses no power.' }],
    });
    await expect(
      w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_DEVICE] }),
    ).rejects.toSatisfy((err) => codeOf(err) === 'automation_cannot_rewrite');
    expect((await moveRow(moveId)).state).toBe('prepared');
    expect(await rows([lampId, nativeDupId])).toEqual(before);
    await db().update(automations).set({ deletedAt: w.now() }).where(eq(automations.id, blocker));
  });

  it('switches: same Whombat id and name, Home Assistant’s ids recorded, the bridge left out, the automation rewritten', async () => {
    const [olderRow] = await db().select().from(automations).where(eq(automations.id, olderId));
    w.advance(1_000);
    const { move } = await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_DEVICE] });
    expect(move.state).toBe('switched');
    expect(move.rewrittenAutomationIds).toEqual([olderId]);
    await w.restart();
    expect((await moveRow(moveId)).state).toBe('switched');

    const [lamp] = await db().select().from(houseDevices).where(eq(houseDevices.id, lampId));
    expect(lamp).toMatchObject({
      sourceId: nativeSourceId,
      engine: 'native',
      externalId: NATIVE_KEY,
      entityId: null,
      roomId,
      name: 'Living room lamp',
      ownerSetName: true,
      deviceClass: 'everyday',
      originHaSourceId: haSourceId,
      originHaDeviceId: HA_DEVICE,
      originHaExternalId: HA_DEVICE,
    });
    expect([...(lamp?.originHaEntityIds ?? [])].sort()).toEqual([LAMP_ENTITY, POWER_ENTITY]);
    // The native integration's own row for the lamp is folded in: House shows the lamp once.
    expect(await db().select().from(houseDevices).where(eq(houseDevices.id, nativeDupId))).toHaveLength(0);

    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, lampId));
    const light = caps.find((c) => c.id === lightCapId);
    expect(light).toMatchObject({
      sourceId: nativeSourceId,
      externalId: encodeNativeCapabilityId(NATIVE_KEY, 'light'),
      entityId: null,
      originHaEntityId: LAMP_ENTITY,
    });
    expect(caps.find((c) => c.id === powerCapId)).toBeUndefined();
    expect(caps.find((c) => c.externalId === encodeNativeCapabilityId(NATIVE_KEY, 'rssi'))).toBeDefined();

    // Each moved entity by its entity id and registry id, and the Home Assistant device's own grouping (used once the
    // move is confirmed).
    const hidden = await db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, moveId));
    expect(
      hidden
        .filter((h) => h.haEntityId)
        .map((h) => [h.haEntityId, h.haExternalId])
        .sort(),
    ).toEqual([
      [LAMP_ENTITY, LAMP_REG],
      [POWER_ENTITY, POWER_REG],
    ]);
    expect(hidden.filter((h) => !h.haEntityId).map((h) => h.haExternalId)).toEqual([HA_DEVICE]);
    expect(hidden.every((h) => !h.permanent)).toBe(true);

    // The older automation: a new version, published by whoever published the one before, naming the house device.
    const [after] = await db().select().from(automations).where(eq(automations.id, olderId));
    expect(after?.currentVersion).toBe((olderRow?.currentVersion ?? 0) + 1);
    const [v] = await db()
      .select()
      .from(automationVersions)
      .where(
        and(
          eq(automationVersions.automationId, olderId),
          eq(automationVersions.n, after?.currentVersion ?? 0),
        ),
      );
    expect(v?.publishedById).toBe(IDS.mara);
    const def = v?.definition as AutomationDefinition;
    expect(validateDefinition(def).ok).toBe(true);
    expect(def.triggers).toEqual([
      expect.objectContaining({
        kind: 'house',
        trigger: expect.objectContaining({
          deviceId: lampId,
          capabilityId: lightCapId,
          to: 'on',
          forSeconds: 300,
        }),
      }),
    ]);
    expect(def.steps).toEqual([
      expect.objectContaining({
        kind: 'house',
        step: expect.objectContaining({
          deviceId: lampId,
          capabilityId: lightCapId,
          command: { kind: 'turn_off' },
        }),
      }),
    ]);
  });

  it('leaves the bridge’s entities for the lamp out of House when Home Assistant reports them again, renamed or new', async () => {
    // The lamp's entity was renamed in Home Assistant since (the same registry id under a new entity id), and Home
    // Assistant added an entity to the lamp: neither brings a second lamp, which would also stand in Move back's way.
    const live = await bridgeReports([
      {
        externalId: HA_DEVICE,
        name: 'Living room lamp',
        entities: [
          [LAMP_REG, 'light.living_room_lamp', 'light'],
          [POWER_REG, POWER_ENTITY, 'sensor'],
          ['reg-living-lamp-energy', 'sensor.living_lamp_energy', 'sensor'],
        ],
      },
    ]);
    expect(live).toHaveLength(0);
  });

  it('starts the rewritten automation on a house state change, and its step switches the lamp through House', async () => {
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    const change = {
      houseId,
      deviceId: lampId,
      capabilityId: lightCapId,
      name: 'Living room lamp',
      changedAt: null,
    };
    // Only the smart home signer notes these.
    await expect(
      w.ok(IDS.mara, noteHouse, { changes: [{ ...change, from: 'off', to: 'on' }] }),
    ).rejects.toThrow();
    // Another house's capability is never signed here.
    const other = await w.ok(signer, noteHouse, {
      changes: [{ ...change, capabilityId: 'hcp_notinthishouse', from: 'off', to: 'on' }],
    });
    expect(other.signed).toBe(0);

    w.advance(1_000);
    expect((await w.ok(signer, noteHouse, { changes: [{ ...change, from: 'off', to: 'on' }] })).signed).toBe(
      1,
    );
    await w.settle();
    // It holds its state for five minutes first.
    expect(await w.runs(olderId)).toHaveLength(0);
    const now = vi
      .spyOn(houseTriggersFor(w.services), 'current')
      .mockReturnValue({ state: 'on', changedAt: null });
    try {
      w.advance(5 * 60_000 + 1_000);
      await w.settle();
    } finally {
      now.mockRestore();
    }
    const runs = await w.runs(olderId);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger.kind).toBe('house');
    // The step went through House's own action, as the publisher (no house service runs here, so it isn't confirmed).
    const acts = await db().select().from(houseActions).where(eq(houseActions.capabilityId, lightCapId));
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({
      op: 'house.act',
      actorId: IDS.mara,
      deviceId: lampId,
      action: { kind: 'turn_off' },
    });
    const step = runs[0]?.steps.find((s) => s.stepId === 'off');
    expect(step?.state).toBe('skipped');
  });

  it('checks, then moves back: every row as it was, the automation as it was, the bridge shown again', async () => {
    const checked = await w.ok(IDS.mara, houseMoveCheck, { moveId, checkResult: lampCheck(false) });
    expect(checked.move.state).toBe('checked');
    await w.restart();

    const { move } = await w.ok(IDS.mara, houseMoveRollback, { moveId });
    expect(move.state).toBe('rolled_back');
    expect(await rows([lampId, nativeDupId])).toEqual(before);
    expect(
      await db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, moveId)),
    ).toHaveLength(0);
    const [row] = await db().select().from(automations).where(eq(automations.id, olderId));
    const [v] = await db()
      .select()
      .from(automationVersions)
      .where(
        and(eq(automationVersions.automationId, olderId), eq(automationVersions.n, row?.currentVersion ?? 0)),
      );
    expect(v?.definitionHash).toBe(definitionHash(olderBefore));
    expect(v?.publishedById).toBe(IDS.mara);
    // Nothing to move back twice.
    await expect(w.ok(IDS.mara, houseMoveRollback, { moveId })).rejects.toSatisfy(
      (err) => codeOf(err) === 'move_invalid_state',
    );
  });
});

describe('confirming a move', () => {
  it('needs a check that found the lamp answering through Whombat, then hides the bridge’s entities for good', async () => {
    const moveId = await prepare([SUNSET, NIGHT]);
    w.advance(1_000);
    await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_DEVICE] });
    await expect(w.ok(IDS.mara, houseMoveConfirm, { moveId })).rejects.toSatisfy(
      (err) => codeOf(err) === 'move_invalid_state',
    );
    // A check from before the switch says nothing about Whombat running the lamp.
    await expect(
      w.ok(IDS.mara, houseMoveCheck, {
        moveId,
        checkResult: { ...lampCheck(true), checkedAt: new Date(w.now().getTime() - 60_000).toISOString() },
      }),
    ).rejects.toSatisfy((err) => codeOf(err) === 'move_check_failed');
    await w.ok(IDS.mara, houseMoveCheck, { moveId, checkResult: lampCheck(false) });
    await expect(w.ok(IDS.mara, houseMoveConfirm, { moveId })).rejects.toSatisfy(
      (err) => codeOf(err) === 'move_check_failed',
    );
    // Through Whombat only the lamp's new signal reading answers, not the light it moved: that isn't working yet.
    const svc = houseServiceFor(w.services);
    let lightAnswers = false;
    const health = vi
      .spyOn(svc.native, 'health')
      .mockReturnValue({ answering: true } as unknown as ReturnType<typeof svc.native.health>);
    const states = vi.spyOn(svc.native, 'stateOf').mockImplementation(
      (_source, lookup) =>
        ({
          state: {
            available: lookup.externalId.endsWith(':rssi') || lightAnswers,
            lastChanged: null,
          },
        }) as unknown as ReturnType<typeof svc.native.stateOf>,
    );
    try {
      const partly = await checkHouseMove(w.services, await ownerAccess(), moveId);
      expect(partly.move.checkResult?.devices[0]).toMatchObject({ available: false, liveCapabilities: 0 });
      await expect(w.ok(IDS.mara, houseMoveConfirm, { moveId })).rejects.toSatisfy(
        (err) => codeOf(err) === 'move_check_failed',
      );
      lightAnswers = true;
      const all = await checkHouseMove(w.services, await ownerAccess(), moveId);
      expect(all.move.checkResult?.devices[0]).toMatchObject({ available: true, totalCapabilities: 1 });
    } finally {
      health.mockRestore();
      states.mockRestore();
    }
    const { move } = await w.ok(IDS.mara, houseMoveConfirm, { moveId });
    expect(move.state).toBe('confirmed');
    expect(move.canRollback).toBe(false);
    await w.restart();
    expect((await moveRow(moveId)).state).toBe('confirmed');
    const hidden = await db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, moveId));
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((h) => h.permanent)).toBe(true);
    await expect(w.ok(IDS.mara, houseMoveRollback, { moveId })).rejects.toSatisfy(
      (err) => codeOf(err) === 'move_already_confirmed',
    );
    const [lamp] = await db().select().from(houseDevices).where(eq(houseDevices.id, lampId));
    expect(lamp?.engine).toBe('native');
  });

  it('leaves out what Home Assistant adds to the moved lamp later, and only that device', async () => {
    const live = await bridgeReports([
      {
        externalId: HA_DEVICE,
        name: 'Living room lamp',
        entities: [
          [LAMP_REG, LAMP_ENTITY, 'light'],
          [POWER_REG, POWER_ENTITY, 'sensor'],
          ['reg-living-lamp-energy', 'sensor.living_lamp_energy', 'sensor'],
        ],
      },
      {
        externalId: 'ha-device-plug',
        name: 'Desk plug',
        entities: [['reg-desk-plug', 'switch.desk_plug', 'switch']],
      },
    ]);
    expect(live.map((d) => d.externalId)).toEqual(['ha-device-plug']);
  });

  it('switches Home Assistant’s automation off only once its replacement is on, and records how', async () => {
    const [move] = await db()
      .select()
      .from(houseMoves)
      .where(and(eq(houseMoves.houseId, houseId), eq(houseMoves.state, 'confirmed')));
    if (!move) throw new Error('no confirmed move');
    const entity = 'automation.lamp_at_sunset';
    const handoff = async () =>
      (
        await db()
          .select()
          .from(houseHaAutomationHandoffs)
          .where(
            and(
              eq(houseHaAutomationHandoffs.moveId, move.id),
              eq(houseHaAutomationHandoffs.haAutomationEntityId, entity),
            ),
          )
      )[0];
    expect((await handoff())?.status).toBe('waiting_replacement');
    const record = {
      moveId: move.id,
      haAutomationEntityId: entity,
      status: 'manual_done' as const,
      haContextId: null,
      turnedOffAt: w.now().toISOString(),
    };
    await expect(w.ok(IDS.mara, houseMoveHaAutomationTurnOffRecord, record)).rejects.toSatisfy(
      (err) => codeOf(err) === 'replacement_not_ready',
    );
    // The other builder's hook: the Whombat replacement is on.
    await replacementOn(entity);
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    await w.ok(signer, houseMoveHaAutomationHandoffSet, {
      haAutomationEntityId: entity,
      replacementAutomationId: olderId,
      replacementOn: true,
    });
    expect((await handoff())?.status).toBe('offer_turn_off');
    await w.ok(IDS.mara, houseMoveHaAutomationTurnOffRecord, record);
    expect((await handoff())?.status).toBe('manual_done');
    // Its replacement switched off later doesn't bring the Home Assistant one back.
    await w.ok(signer, houseMoveHaAutomationHandoffSet, {
      haAutomationEntityId: entity,
      replacementAutomationId: olderId,
      replacementOn: false,
    });
    expect((await handoff())?.status).toBe('manual_done');
  });

  it('switches Home Assistant’s automation off intent first, and never before its replacement is on', async () => {
    const [move] = await db()
      .select()
      .from(houseMoves)
      .where(and(eq(houseMoves.houseId, houseId), eq(houseMoves.state, 'confirmed')));
    if (!move) throw new Error('no confirmed move');
    const status = async () =>
      (
        await db()
          .select()
          .from(houseHaAutomationHandoffs)
          .where(
            and(
              eq(houseHaAutomationHandoffs.moveId, move.id),
              eq(houseHaAutomationHandoffs.haAutomationEntityId, NIGHT.id),
            ),
          )
      )[0]?.status;
    const switchOff = () =>
      switchOffHaAutomationForMove(w.services, {
        burrowId: w.burrowId,
        actorId: IDS.mara,
        houseId,
        move,
        entityId: NIGHT.id,
      });
    await expect(switchOff()).rejects.toSatisfy((err) => codeOf(err) === 'replacement_not_ready');
    expect(await status()).toBe('waiting_replacement');
    // Only the call an intent started settles it.
    await expect(
      w.ok(IDS.mara, houseMoveHaAutomationTurnOffRecord, {
        moveId: move.id,
        haAutomationEntityId: NIGHT.id,
        status: 'turned_off',
        haContextId: null,
        turnedOffAt: w.now().toISOString(),
      }),
    ).rejects.toSatisfy((err) => codeOf(err) === 'move_invalid_state');
    await replacementOn(NIGHT.id);
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    await w.ok(signer, houseMoveHaAutomationHandoffSet, {
      haAutomationEntityId: NIGHT.id,
      replacementAutomationId: olderId,
      replacementOn: true,
    });
    // Home Assistant is set to Look only here, so the owner switches it off by hand.
    await db().update(catalogConnections).set({ access: 'read' }).where(eq(catalogConnections.id, haId));
    try {
      const res = await switchOff();
      expect(res).toMatchObject({ outcome: 'manual_required', haOutcome: 'ha_read_only' });
      expect(await status()).toBe('manual_required');
    } finally {
      await db().update(catalogConnections).set({ access: 'manage' }).where(eq(catalogConnections.id, haId));
    }
  });

  it('lets the moved lamp be removed once confirmed, and shows Home Assistant’s copy again', async () => {
    const [move] = await db()
      .select()
      .from(houseMoves)
      .where(and(eq(houseMoves.houseId, houseId), eq(houseMoves.state, 'confirmed')));
    if (!move) throw new Error('no confirmed move');
    expect((await removeDevice(lampId)).removed).toBe(true);
    expect(await db().select().from(houseDevices).where(eq(houseDevices.id, lampId))).toHaveLength(0);
    expect(
      await db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, move.id)),
    ).toHaveLength(0);
    const live = await bridgeReports([
      { externalId: HA_DEVICE, name: 'Living room lamp', entities: [[LAMP_REG, LAMP_ENTITY, 'light']] },
    ]);
    expect(live.map((d) => d.externalId)).toContain(HA_DEVICE);
  });
});

/** A Home Assistant device in the living room, with its capabilities as `[registry id, entity id, kind, meta]`. */
async function haDevice(
  name: string,
  haDevice: string,
  caps: [string, string, 'switch' | 'sensor' | 'binary', HouseCapabilityMeta][],
  extra: Partial<typeof houseDevices.$inferInsert> = {},
) {
  const id = newId('houseDevice');
  const at = { createdAt: w.now(), updatedAt: w.now() };
  await db()
    .insert(houseDevices)
    .values({
      id,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'room',
      roomId,
      name,
      deviceClass: 'everyday',
      externalId: haDevice,
      deviceExternalId: haDevice,
      ...extra,
      ...at,
    });
  const capIds: string[] = [];
  for (const [i, [externalId, entityId, kind, m]] of caps.entries()) {
    const capId = newId('houseCapability');
    capIds.push(capId);
    await db()
      .insert(houseCapabilities)
      .values({
        id: capId,
        houseId,
        deviceId: id,
        sourceId: extra.sourceId ?? haSourceId,
        kind,
        name: entityId,
        externalId,
        deviceExternalId: haDevice,
        entityId,
        readOnly: kind !== 'switch',
        meta: m,
        position: i,
        ...at,
      });
  }
  return { id, capIds };
}

describe('moving a relay House only guessed the class of', () => {
  const RELAY_KEY = 'shellyplus1pm-a8032ab12345';
  const relayNative = (
    extra: {
      key: string;
      kind: HouseCapabilityKind;
      name: string;
      readOnly: boolean;
      meta: HouseCapabilityMeta;
    }[] = [],
  ) => ({
    key: RELAY_KEY,
    name: 'Shelly Plus 1PM',
    capabilities: [
      {
        key: 'switch:0',
        kind: 'switch' as const,
        name: 'Switch 0',
        readOnly: false,
        meta: meta({ deviceClass: 'outlet' }),
      },
      {
        key: 'power:0',
        kind: 'sensor' as const,
        name: 'Power',
        readOnly: true,
        meta: meta({ deviceClass: 'power', unit: 'W' }),
      },
      ...extra,
    ],
  });
  let shellySourceId = '';
  let relay = { id: '', capIds: [] as string[] };
  let moveId = '';

  beforeAll(async () => {
    shellySourceId = newId('houseSource');
    await db().insert(houseSources).values({
      id: shellySourceId,
      houseId,
      burrowId: w.burrowId,
      engine: 'native',
      nativeInstanceId: 'inst-shelly-1',
      nativeIntegration: 'shelly',
      name: 'Shelly',
      createdAt: w.now(),
      updatedAt: w.now(),
    });
    relay = await haDevice(
      'Shed relay',
      'ha-device-shed-relay',
      [
        ['reg-shed-relay', 'switch.shed_relay', 'switch', meta({ haDomain: 'switch' })],
        [
          'reg-shed-relay-power',
          'sensor.shed_relay_power',
          'sensor',
          meta({ deviceClass: 'power', unit: 'W', haDomain: 'sensor' }),
        ],
      ],
      { haConnections: [['mac', 'a8:03:2a:b1:23:45']] },
    );
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, relay.id));
    const match = matchDeviceCapabilities(
      RELAY_KEY,
      caps.map((c) => ({
        id: c.id,
        externalId: c.externalId,
        entityId: c.entityId,
        name: c.name,
        kind: c.kind,
        meta: c.meta,
      })),
      relayNative().capabilities.map((c) => ({ key: c.key, name: c.name, kind: c.kind, meta: c.meta })),
    );
    expect(match.matched).toHaveLength(2);
    const { move } = await w.ok(IDS.mara, houseMovePrepare, {
      scope: 'device',
      haSourceId,
      nativeSourceId: shellySourceId,
      nativeIntegration: 'shelly',
      sharing: 'shared',
      devices: [
        {
          deviceId: relay.id,
          deviceName: 'Shed relay',
          haDeviceId: 'ha-device-shed-relay',
          haExternalId: 'ha-device-shed-relay',
          haEntityIds: ['switch.shed_relay', 'sensor.shed_relay_power'],
          nativeSourceId: shellySourceId,
          nativeIntegration: 'shelly',
          nativeDeviceKey: RELAY_KEY,
          nativeDeviceName: 'Shelly Plus 1PM',
          proofs: [{ kind: 'mac', value: 'a8:03:2a:b1:23:45' }],
          matchedCapabilities: match.matched,
          unmatchedHaCapabilities: match.unmatchedHa,
          unmatchedNativeCapabilities: match.unmatchedNative,
          exposedToAppleHome: false,
        },
      ],
      dependants: dependants(),
    });
    moveId = move.id;
  });

  it('refuses to switch on a plan made for other capabilities than the devices have now', async () => {
    const second = {
      key: 'switch:1',
      kind: 'switch' as const,
      name: 'Switch 1',
      readOnly: false,
      meta: meta(),
    };
    const stale = (err: unknown, reason: string) =>
      codeOf(err) === 'move_plan_stale' && detailsOf(err)?.reason === reason;
    await expect(
      w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [relayNative([second])] }),
    ).rejects.toSatisfy((err) => stale(err, 'native_capabilities_changed'));
    // Home Assistant's device got another entity since the plan.
    const at = { createdAt: w.now(), updatedAt: w.now() };
    const extraCap = newId('houseCapability');
    await db()
      .insert(houseCapabilities)
      .values({
        id: extraCap,
        houseId,
        deviceId: relay.id,
        sourceId: haSourceId,
        kind: 'sensor',
        name: 'Temperature',
        externalId: 'reg-shed-relay-temperature',
        deviceExternalId: 'ha-device-shed-relay',
        entityId: 'sensor.shed_relay_temperature',
        readOnly: true,
        meta: meta({ deviceClass: 'temperature', unit: '°C' }),
        position: 2,
        ...at,
      });
    await expect(
      w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [relayNative()] }),
    ).rejects.toSatisfy((err) => stale(err, 'ha_capabilities_changed'));
    await db().delete(houseCapabilities).where(eq(houseCapabilities.id, extraCap));
    expect((await moveRow(moveId)).state).toBe('prepared');
  });

  it('keeps the unmarked relay everyday after the move, also when the native integration reads it again', async () => {
    await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [relayNative()] });
    const [dev] = await db().select().from(houseDevices).where(eq(houseDevices.id, relay.id));
    expect(dev).toMatchObject({ engine: 'native', deviceClass: 'everyday', ownerSetClass: false });
    const switchCap = async () =>
      (
        await db()
          .select()
          .from(houseCapabilities)
          .where(eq(houseCapabilities.id, relay.capIds[0] ?? ''))
      )[0];
    const classified = async () => {
      const cap = await switchCap();
      if (!dev || !cap) throw new Error('no relay');
      return classifyCapability({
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
        deviceName: dev.name,
        roomName: 'Living room',
        readOnly: cap.readOnly,
        needsCode: cap.meta.needsCode,
      });
    };
    expect((await switchCap())?.meta.needsClass).toBeUndefined();
    expect(await classified()).toMatchObject({ actedWith: 'use', doorKind: null });

    // The native integration's next read says “outlet” again, and nothing about the owner's mark.
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    await w.ok(signer, houseSyncSource, {
      sourceId: shellySourceId,
      discovery: {
        complete: true,
        groups: [],
        rooms: [],
        people: [],
        temperatureUnit: 'C',
        devices: [
          {
            externalId: RELAY_KEY,
            deviceExternalId: RELAY_KEY,
            entityId: null,
            unregistered: false,
            ambiguous: false,
            name: 'Shelly Plus 1PM',
            externalAreaId: null,
            defaultPlacement: 'unplaced',
            capabilities: relayNative().capabilities.map((c, position) => ({
              externalId: encodeNativeCapabilityId(RELAY_KEY, c.key),
              deviceExternalId: RELAY_KEY,
              entityId: null,
              unregistered: false,
              ambiguous: false,
              kind: c.kind,
              name: c.name,
              readOnly: c.readOnly,
              meta: c.meta,
              position,
            })),
          },
        ],
      },
    });
    expect((await switchCap())?.meta).toMatchObject({ deviceClass: 'outlet' });
    expect((await switchCap())?.meta.needsClass).toBeUndefined();
    expect(await classified()).toMatchObject({ actedWith: 'use', doorKind: null });
  });

  it('keeps the Shelly integration while the relay is moving onto it', async () => {
    await expect(w.ok(IDS.mara, houseDetachNativeSource, { instanceId: 'inst-shelly-1' })).rejects.toSatisfy(
      (err) => codeOf(err) === 'move_in_progress',
    );
    expect(await db().select().from(houseSources).where(eq(houseSources.id, shellySourceId))).toHaveLength(1);
    expect(await db().select().from(houseDevices).where(eq(houseDevices.id, relay.id))).toHaveLength(1);
  });

  it('moves back keeping the name and class the owner gave the relay meanwhile', async () => {
    await w.ok(IDS.mara, houseDevicesSet, { deviceId: relay.id, name: 'Garden relay', deviceClass: 'owner' });
    const { move } = await w.ok(IDS.mara, houseMoveRollback, { moveId });
    expect(move.state).toBe('rolled_back');
    const [dev] = await db().select().from(houseDevices).where(eq(houseDevices.id, relay.id));
    expect(dev).toMatchObject({
      engine: 'homeassistant',
      sourceId: haSourceId,
      name: 'Garden relay',
      ownerSetName: true,
      deviceClass: 'owner',
      ownerSetClass: true,
    });
  });
});

describe('moving a device with parts the native integration doesn’t have', () => {
  let shellySourceId = '';
  const GATE_KEY = 'shellyplus1-a8032ab16789';
  const SHED_KEY = 'shellyplus1-a8032ab1abcd';
  const powerOnly = [
    {
      key: 'power:0',
      kind: 'sensor' as const,
      name: 'Power',
      readOnly: true,
      meta: meta({ deviceClass: 'power', unit: 'W' }),
    },
  ];
  const socketOnly = [
    {
      key: 'switch:0',
      kind: 'switch' as const,
      name: 'Switch 0',
      readOnly: false,
      meta: meta({ deviceClass: 'outlet' }),
    },
  ];

  beforeAll(async () => {
    shellySourceId = newId('houseSource');
    await db().insert(houseSources).values({
      id: shellySourceId,
      houseId,
      burrowId: w.burrowId,
      engine: 'native',
      nativeInstanceId: 'inst-shelly-2',
      nativeIntegration: 'shelly',
      name: 'Shelly',
      createdAt: w.now(),
      updatedAt: w.now(),
    });
  });

  /** A prepared move of one Home Assistant device onto the Shelly integration, as the sheet makes it. */
  async function prepareShelly(
    dev: { id: string },
    name: string,
    key: string,
    mac: string,
    native: typeof powerOnly | typeof socketOnly,
  ) {
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, dev.id));
    const match = matchDeviceCapabilities(
      key,
      caps.map((c) => ({
        id: c.id,
        externalId: c.externalId,
        entityId: c.entityId,
        name: c.name,
        kind: c.kind,
        meta: c.meta,
      })),
      native.map((c) => ({ key: c.key, name: c.name, kind: c.kind, meta: c.meta })),
    );
    const { move } = await w.ok(IDS.mara, houseMovePrepare, {
      scope: 'device',
      haSourceId,
      nativeSourceId: shellySourceId,
      nativeIntegration: 'shelly',
      sharing: 'shared',
      devices: [
        {
          deviceId: dev.id,
          deviceName: name,
          haDeviceId: `ha-device-${key}`,
          haExternalId: `ha-device-${key}`,
          haEntityIds: caps.flatMap((c) => (c.entityId ? [c.entityId] : [])),
          nativeSourceId: shellySourceId,
          nativeIntegration: 'shelly',
          nativeDeviceKey: key,
          nativeDeviceName: 'Shelly Plus 1',
          proofs: [{ kind: 'mac', value: mac }],
          matchedCapabilities: match.matched,
          unmatchedHaCapabilities: match.unmatchedHa,
          unmatchedNativeCapabilities: match.unmatchedNative,
          exposedToAppleHome: false,
        },
      ],
      dependants: dependants(),
    });
    const nativeDevices = [{ key, name: 'Shelly Plus 1', capabilities: native }];
    return {
      moveId: move.id,
      match,
      switchIt: () => w.ok(IDS.mara, houseMoveSwitch, { moveId: move.id, nativeDevices }),
    };
  }

  it('refuses to switch while a gate’s control has no native partner, and names it', async () => {
    const gate = await haDevice(
      'Garden gate',
      `ha-device-${GATE_KEY}`,
      [
        ['reg-garden-gate', 'switch.garden_gate', 'switch', meta({ haDomain: 'switch', doorKind: 'pulse' })],
        [
          'reg-garden-gate-power',
          'sensor.garden_gate_power',
          'sensor',
          meta({ deviceClass: 'power', unit: 'W', haDomain: 'sensor' }),
        ],
      ],
      { haConnections: [['mac', 'a8:03:2a:b1:67:89']] },
    );
    const { moveId, match, switchIt } = await prepareShelly(
      gate,
      'Garden gate',
      GATE_KEY,
      'a8:03:2a:b1:67:89',
      powerOnly,
    );
    expect(match.unmatchedHa.map((c) => c.capabilityId)).toEqual([gate.capIds[0]]);
    const err = await switchIt().catch((e: unknown) => e);
    expect(codeOf(err)).toBe('move_unmatched_control');
    expect(detailsOf(err)).toMatchObject({ deviceId: gate.id, capabilityId: gate.capIds[0] });
    expect((await moveRow(moveId)).state).toBe('prepared');
    expect(
      await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, gate.id)),
    ).toHaveLength(2);
  });

  it('moves a device whose door contact has no native partner only once nothing uses the contact, and drops it', async () => {
    const shed = await haDevice(
      'Shed',
      `ha-device-${SHED_KEY}`,
      [
        ['reg-shed-socket', 'switch.shed_socket', 'switch', meta({ haDomain: 'switch' })],
        [
          'reg-shed-door',
          'binary_sensor.shed_door',
          'binary',
          meta({ deviceClass: 'door', haDomain: 'binary_sensor' }),
        ],
      ],
      { haConnections: [['mac', 'a8:03:2a:b1:ab:cd']] },
    );
    const [socketCap, doorCap] = shed.capIds as [string, string];
    // A leftover reading doesn't stop the plan: it stays unmatched.
    const { moveId, match, switchIt } = await prepareShelly(
      shed,
      'Shed',
      SHED_KEY,
      'a8:03:2a:b1:ab:cd',
      socketOnly,
    );
    expect(match.unmatchedHa.map((c) => c.capabilityId)).toEqual([doorCap]);

    // Someone's For you shows the shed door.
    const tiles = [{ kind: 'door' as const, deviceId: shed.id, capabilityId: doorCap }];
    await db()
      .insert(houseForYou)
      .values({ houseId, principalId: IDS.mara, tiles, updatedAt: w.now() })
      .onConflictDoUpdate({ target: [houseForYou.houseId, houseForYou.principalId], set: { tiles } });
    const onTile = await switchIt().catch((e: unknown) => e);
    expect(codeOf(onTile)).toBe('unmatched_capability_in_use');
    expect(detailsOf(onTile)).toMatchObject({ deviceId: shed.id, capabilityId: doorCap });
    await db()
      .update(houseForYou)
      .set({ tiles: [] })
      .where(and(eq(houseForYou.houseId, houseId), eq(houseForYou.principalId, IDS.mara)));

    // A Whombat automation starts on the shed door.
    const onDoor = await olderAutomation({
      version: 1,
      conversationId: IDS.incidents,
      triggers: [
        {
          kind: 'house',
          deviceName: 'Shed',
          trigger: { kind: 'state', deviceId: shed.id, capabilityId: doorCap, to: 'open' },
        },
      ],
      steps: [{ id: 'tell', kind: 'post_message', text: 'The shed is open.' }],
    });
    const named = await switchIt().catch((e: unknown) => e);
    expect(codeOf(named)).toBe('automation_cannot_rewrite');
    expect(detailsOf(named)).toMatchObject({ automationId: onDoor, refusalCode: 'unmatched_entity' });
    expect((await moveRow(moveId)).state).toBe('prepared');
    await db().update(automations).set({ deletedAt: w.now() }).where(eq(automations.id, onDoor));

    const { move } = await switchIt();
    expect(move.state).toBe('switched');
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, shed.id));
    expect(caps.map((c) => c.id)).toEqual([socketCap]);
  });
});

describe('a house state change in a moved automation’s words', () => {
  it('gives templates Home Assistant’s word for a door contact, and conditions House’s', async () => {
    const door = await haDevice('Back door', 'back-door-native', [
      ['back-door-native:contact', '', 'binary', meta({ deviceClass: 'door', haDomain: 'binary_sensor' })],
    ]);
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    const facts = await eventFacts(db(), {
      type: 'house.state_changed',
      actorId: signer,
      payload: {
        houseId,
        deviceId: door.id,
        capabilityId: door.capIds[0],
        name: 'Back door',
        from: 'closed',
        to: 'open',
        changedAt: null,
      },
    } as never);
    expect(facts?.scope).toMatchObject({ from: 'closed', to: 'open', haFrom: 'off', haTo: 'on' });
  });
});

describe('a moved trigger on the washer’s power', () => {
  it('starts its run when the power goes to 0, after many ordinary readings', async () => {
    const washer = await haDevice('Washer', 'washer-native', [
      ['washer-native:power', '', 'sensor', meta({ deviceClass: 'power', unit: 'W' })],
    ]);
    // It runs natively already: what a moved device looks like to the trigger.
    await db()
      .update(houseDevices)
      .set({ sourceId: nativeSourceId, engine: 'native', entityId: null })
      .where(eq(houseDevices.id, washer.id));
    await db()
      .update(houseCapabilities)
      .set({ sourceId: nativeSourceId, entityId: null })
      .where(eq(houseCapabilities.deviceId, washer.id));
    const powerId = washer.capIds[0] ?? '';
    const automationId = await olderAutomation({
      version: 1,
      conversationId: IDS.incidents,
      triggers: [
        {
          kind: 'house',
          deviceName: 'Washer',
          trigger: { kind: 'state', deviceId: washer.id, capabilityId: powerId, to: '0' },
        },
      ],
      steps: [{ id: 'tell', kind: 'post_message', text: 'The washer is done.' }],
    });
    let reading: number | string = 1800;
    const engine = {
      health: () => ({ answering: true }),
      stateOf: () => ({ state: { available: true, value: reading, lastChanged: null } }),
    };
    const svc = houseServiceFor(w.services);
    const stub = vi
      .spyOn(svc, 'engineFor')
      .mockReturnValue(engine as unknown as ReturnType<typeof svc.engineFor>);
    const triggers = houseTriggersFor(w.services);
    try {
      await triggers.refresh();
      // A wash: far more readings than a flapping device may sign, none of them news to the trigger.
      for (let i = 0; i < 40; i++) {
        reading = 1800 - i * 40;
        w.advance(1_000);
        triggers.stateChanged(w.burrowId);
      }
      await triggers.settled();
      await w.settle();
      expect(await w.runs(automationId)).toHaveLength(0);
      // Its native integration says 0.0: the same 0 the trigger waits for.
      reading = '0.0';
      w.advance(1_000);
      triggers.stateChanged(w.burrowId);
      await triggers.settled();
      await w.settle();
    } finally {
      stub.mockRestore();
    }
    const runs = await w.runs(automationId);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.trigger.kind).toBe('house');
  });
});

describe('moving a whole integration', () => {
  let zigbeeSourceId = '';
  let bridgeId = '';
  let hallwayId = '';
  const HALLWAY_KEY = '00:15:8d:00:01:23:45:67';
  const occupancy = {
    key: 'occupancy',
    kind: 'binary' as const,
    name: 'Occupancy',
    readOnly: true,
    meta: meta({ deviceClass: 'motion' }),
  };

  it('is blocked while a device of it in Home Assistant has no match, and names that device', async () => {
    zigbeeSourceId = newId('houseSource');
    bridgeId = newId('houseSource');
    const at = { createdAt: w.now(), updatedAt: w.now() };
    await db()
      .insert(houseSources)
      .values([
        {
          id: zigbeeSourceId,
          houseId,
          burrowId: w.burrowId,
          engine: 'native',
          nativeInstanceId: 'inst-zigbee-1',
          nativeIntegration: 'zigbee',
          name: 'Zigbee',
          ...at,
        },
        // A second Home Assistant without a connection: the preview asks it nothing over the network.
        { id: bridgeId, houseId, burrowId: w.burrowId, engine: 'homeassistant', name: 'Upstairs', ...at },
      ]);
    for (const [name, ieee] of [
      ['Hallway motion', '00158d0001234567'],
      ['Landing motion', '00158d00019999aa'],
    ] as const) {
      const made = await haDevice(
        name,
        `ha-device-${ieee}`,
        [[`reg-${ieee}`, `binary_sensor.${ieee}`, 'binary', meta({ deviceClass: 'motion' })]],
        { sourceId: bridgeId, haIdentifiers: [['mqtt', `zigbee2mqtt_0x${ieee}`]] },
      );
      if (name === 'Hallway motion') hallwayId = made.id;
    }
    const cached = vi.spyOn(houseServiceFor(w.services).native, 'getCachedDevices').mockReturnValue([
      {
        key: HALLWAY_KEY,
        name: 'Hallway Motion',
        manufacturer: null,
        model: null,
        suggestedRoom: null,
        capabilities: [occupancy],
      },
    ]);
    try {
      const preview = await readHouseMovePreview(w.services, await ownerAccess(), {
        scope: 'integration',
        haSourceId: bridgeId,
        nativeSourceId: zigbeeSourceId,
      });
      // The sheet says before the move that going back needs Home Assistant running the network again.
      expect(preview.moveBack).toBe('needs_home_assistant');
      expect(preview.blocks).toContainEqual(
        expect.objectContaining({ code: 'integration_device_unmatched', deviceName: 'Landing motion' }),
      );
      expect(preview.blocks).not.toContainEqual(expect.objectContaining({ deviceName: 'Hallway motion' }));
    } finally {
      cached.mockRestore();
    }
  });

  it('moves back only once Home Assistant answers for its devices again', async () => {
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, hallwayId));
    const match = matchDeviceCapabilities(
      HALLWAY_KEY,
      caps.map((c) => ({
        id: c.id,
        externalId: c.externalId,
        entityId: c.entityId,
        name: c.name,
        kind: c.kind,
        meta: c.meta,
      })),
      [occupancy],
    );
    const { move } = await w.ok(IDS.mara, houseMovePrepare, {
      scope: 'integration',
      haSourceId: bridgeId,
      nativeSourceId: zigbeeSourceId,
      nativeIntegration: 'zigbee',
      sharing: 'takeover',
      devices: [
        {
          deviceId: hallwayId,
          deviceName: 'Hallway motion',
          haDeviceId: 'ha-device-00158d0001234567',
          haExternalId: 'ha-device-00158d0001234567',
          haEntityIds: ['binary_sensor.00158d0001234567'],
          nativeSourceId: zigbeeSourceId,
          nativeIntegration: 'zigbee',
          nativeDeviceKey: HALLWAY_KEY,
          nativeDeviceName: 'Hallway Motion',
          proofs: [{ kind: 'zigbee_ieee', value: '00158d0001234567' }],
          matchedCapabilities: match.matched,
          unmatchedHaCapabilities: match.unmatchedHa,
          unmatchedNativeCapabilities: match.unmatchedNative,
          exposedToAppleHome: false,
        },
      ],
      dependants: dependants(),
    });
    await w.ok(IDS.mara, houseMoveSwitch, {
      moveId: move.id,
      nativeDevices: [{ key: HALLWAY_KEY, name: 'Hallway Motion', capabilities: [occupancy] }],
    });
    // This Home Assistant can't be asked (no connection): nothing says it runs the Zigbee network again.
    await expect(rollbackHouseMove(w.services, await ownerAccess(), move.id)).rejects.toSatisfy(
      (err) => codeOf(err) === 'ha_not_answering_for_device',
    );
    await expect(w.ok(IDS.mara, houseMoveRollback, { moveId: move.id })).rejects.toSatisfy(
      (err) => codeOf(err) === 'ha_not_answering_for_device',
    );
    expect((await moveRow(move.id)).state).toBe('switched');
    const back = await w.ok(IDS.mara, houseMoveRollback, {
      moveId: move.id,
      haAnsweringDeviceIds: [hallwayId],
    });
    expect(back.move.state).toBe('rolled_back');
  });

  it('lists Whombat scenes that use a moving device in the move preview', async () => {
    const at = w.now();
    const sceneId = 'hsc_move_preview_hall';
    const otherSceneId = 'hsc_move_preview_other';
    await db()
      .insert(houseScenes)
      .values([
        {
          id: sceneId,
          houseId,
          roomId,
          name: 'Hall evening',
          icon: null,
          position: 0,
          actions: [
            { deviceId: hallwayId, capabilityId: lightCapId, action: { kind: 'turn_on', brightness: 65 } },
          ],
          createdAt: at,
          updatedAt: at,
        },
        {
          id: otherSceneId,
          houseId,
          roomId,
          name: 'Other lamp',
          icon: null,
          position: 1,
          actions: [{ deviceId: 'hdv_other', capabilityId: 'hcp_other', action: { kind: 'turn_off' } }],
          createdAt: at,
          updatedAt: at,
        },
      ]);
    const cached = vi.spyOn(houseServiceFor(w.services).native, 'getCachedDevices').mockReturnValue([
      {
        key: HALLWAY_KEY,
        name: 'Hallway Motion',
        manufacturer: null,
        model: null,
        suggestedRoom: null,
        capabilities: [occupancy],
      },
    ]);
    try {
      const preview = await readHouseMovePreview(w.services, await ownerAccess(), {
        scope: 'integration',
        haSourceId: bridgeId,
        nativeSourceId: zigbeeSourceId,
      });
      expect(preview.dependants.whombatScenes).toEqual([{ id: sceneId, name: 'Hall evening' }]);
    } finally {
      cached.mockRestore();
      await db().delete(houseScenes).where(eq(houseScenes.id, sceneId));
      await db().delete(houseScenes).where(eq(houseScenes.id, otherSceneId));
    }
  });
});
