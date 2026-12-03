/**
 * Moving a device off Home Assistant (docs/decisions/house-moving.md), against a real Postgres: the move record through
 * a restart at each step, the switch that keeps the Whombat id and records Home Assistant's ids, the bridge's entities
 * left out of House, the older automation rewritten in the same commit and started by a house state change, Move back
 * that restores every row, the confirm that hides for good, refused moves and the owner rule.
 *
 * Needs Postgres: the move's tables (`house_moves`, `house_bridge_hidden`, `house_ha_automation_handoffs`) and the
 * origin columns come from migration 0088, and a switch writes devices, capabilities and automation versions together.
 */
import {
  AutomationDefinition,
  type AutomationDefinitionInput,
  definitionHash,
  encodeNativeCapabilityId,
  type HouseCapabilityMeta,
  type HouseMoveDependants,
  type HouseMoveDevicePlan,
  matchDeviceCapabilities,
  newId,
  validateDefinition,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  automations,
  automationVersions,
  houseActions,
  houseBridgeHidden,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHaAutomationHandoffs,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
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
        externalId: LAMP_ENTITY,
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
        externalId: POWER_ENTITY,
        deviceExternalId: HA_DEVICE,
        entityId: POWER_ENTITY,
        readOnly: true,
        meta: meta({ deviceClass: 'power', unit: 'W', haDomain: 'sensor' }),
        position: 1,
        ...at,
      },
      {
        id: newId('houseCapability'),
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
    moveId = await prepare([{ id: 'automation.lamp_at_sunset', name: 'Lamp at sunset' }]);
    await w.restart();
    const row = await moveRow(moveId);
    expect(row.state).toBe('prepared');
    expect(row.deviceIds).toEqual([lampId]);
    expect(await rows([lampId, nativeDupId])).toEqual(before);
    // A second move of the same lamp waits for this one.
    await expect(prepare()).rejects.toSatisfy((err) => codeOf(err) === 'move_already_in_progress');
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

    const hidden = await db().select().from(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, moveId));
    expect(hidden.map((h) => h.haEntityId).sort()).toEqual([LAMP_ENTITY, POWER_ENTITY]);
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

  it('leaves the bridge’s entities for the lamp out of House when Home Assistant reports them again', async () => {
    const signer = await smartHomePrincipal.ensure(w.services, w.burrowId);
    const cap = (externalId: string, kind: 'light' | 'sensor') => ({
      externalId,
      deviceExternalId: HA_DEVICE,
      entityId: externalId,
      unregistered: false,
      ambiguous: false,
      kind,
      name: externalId,
      readOnly: kind === 'sensor',
      meta: meta(),
      position: 0,
    });
    await w.ok(signer, houseSyncSource, {
      sourceId: haSourceId,
      discovery: {
        complete: true,
        groups: [],
        rooms: [],
        people: [],
        temperatureUnit: 'C',
        devices: [
          {
            externalId: HA_DEVICE,
            deviceExternalId: HA_DEVICE,
            entityId: null,
            unregistered: false,
            ambiguous: false,
            name: 'Living room lamp',
            externalAreaId: null,
            defaultPlacement: 'unplaced',
            capabilities: [cap(LAMP_ENTITY, 'light'), cap(POWER_ENTITY, 'sensor')],
          },
        ],
      },
    });
    const bridged = await db().select().from(houseDevices).where(eq(houseDevices.sourceId, haSourceId));
    expect(bridged.filter((d) => d.goneAt === null)).toHaveLength(0);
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
    const checked = await w.ok(IDS.mara, houseMoveCheck, {
      moveId,
      checkResult: {
        checkedAt: w.now().toISOString(),
        nativeAnswering: false,
        devices: [
          {
            deviceId: lampId,
            name: 'Living room lamp',
            available: false,
            liveCapabilities: 0,
            totalCapabilities: 2,
            lastChanged: null,
          },
        ],
      },
    });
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
  it('hides the bridge’s entities for good, and can’t be moved back after', async () => {
    const moveId = await prepare([{ id: 'automation.lamp_at_sunset', name: 'Lamp at sunset' }]);
    w.advance(1_000);
    await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_DEVICE] });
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
});
