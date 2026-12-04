/**
 * Postgres integration tests for Whombat House alarm mode (milestone 7).
 *
 * Needs Postgres: exercises migration `0090_house_alarm`, `house_alarms` persistence and optimistic
 * revision checks through the commit pipeline, session protocol minor 55 gating (`house.alarm.get`,
 * `house.alarm.set`), `house_permissions` viewer visibility and `doors` / `alerts` enforcement,
 * `house.door` commit-then-act arming & disarming with open-sensor bypasses, signed audit log
 * entries (`events`), crash-surviving siren deadlines & restart recovery in every state, 24-hour
 * smoke detection in `disarmed`, breakthrough push alerts (bypassing DND) with camera-still hook,
 * and Dusty's `house_alarm_status` / `house_alarm_arm` MCP tools (never disarm).
 */
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type HouseActionResult,
  type HouseAlarmConfig,
  type HouseAlarmFiredAlert,
  HouseAlarmMachine,
  type HouseAlarmSettingsResponse,
  HouseAutomationEngine,
  type HouseCameraImage,
  type HouseCapabilityState,
  type HouseDevicesPageResponse,
  type HouseOverview,
  type HouseSettingsResponse,
  type HouseViewer,
  newId,
  type PushPayload,
  projectOverview,
} from '@whombat/core';
import { HOUSE_ALARM_MINOR, HOUSE_ALARM_MOVE_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { smartHomePrincipal } from '../automations/home-triggers';
import { sendMessage } from '../commands/messages';
import {
  accounts,
  dispatches,
  events,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseGroups,
  housePermissions,
  houseRooms,
  houseSources,
  houses,
  notifications,
  principals,
} from '../db/schema/index';
import { callTool, mcpToolList } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { agentTokenFor } from '../test/tokens';
import { houseAlarmSet } from './alarm-commands';
import { type HouseAlarmStillFollowUp, sendAlarmFiredNotifications } from './alarm-notify';
import { HouseAlarmManager } from './alarm-runtime';
import { alarmStillFollowUp } from './alarm-stills';
import { appleHomePrincipal } from './apple-home-principal';
import { houseDevicesSet, houseRemove, houseRoomsSet } from './commands';
import { houseAct, houseDoor } from './commands-actions';
import type { HouseEngine } from './engine';
import { attachHouseAtStartup, bindHouseService, closeHouseService } from './index';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

const B = { burrow: 'burrow-hq' };

const m = useManagedRuntime({ seed: true });

let ownerIdentity: Awaited<ReturnType<typeof m.enroll>>;
let houseId = '';
let sourceId = '';
let hallwayRoomId = '';
let kitchenRoomId = '';
let frontDoorDevId = '';
let frontDoorCapId = '';
let windowDevId = '';
let windowCapId = '';
let smokeDevId = '';
let smokeCapId = '';
let sirenDevId = '';
let sirenCapId = '';
let cameraDevId = '';
let cameraCapId = '';
let alarmDeviceId = '';
let alarmCapabilityId = '';
let memberDoorsId = '';
let memberNoDoorsId = '';

const sirenCalls: Array<{ deviceId: string; capabilityId: string; command: string }> = [];
const stillRequests: Array<{ roomId: string | null; cameraDeviceId: string; cameraCapabilityId: string }> =
  [];
const pushedPayloads: Array<{ principalIds: readonly string[]; payload: PushPayload }> = [];

async function okResult<T>(
  client: Awaited<ReturnType<typeof m.client>>,
  op: string,
  params: Record<string, unknown>,
): Promise<T> {
  const res = await client.request(op, params);
  if (res.t !== 'result') {
    throw new Error(`Expected result for ${op}, got ${res.t}: ${JSON.stringify(res)}`);
  }
  return res.output as T;
}

async function seedMember(
  name: string,
  handle: string,
  perms: { see: boolean; use: boolean; doors: boolean; alerts: boolean },
): Promise<string> {
  const now = m.t.services.clock();
  const accountId = newId('account');
  const principalId = newId('principal');
  await m.t.services.db.insert(accounts).values({
    id: accountId,
    email: `${handle}@example.com`,
    name,
    createdAt: now,
    emailVerifiedAt: now,
  });
  const keys = m.t.services.custody.newPrincipalKeys(principalId);
  await m.t.services.db.insert(principals).values({
    id: principalId,
    burrowId: TEST_BURROW_ID,
    kind: 'person',
    name,
    handle,
    publicKey: keys.publicKey,
    fingerprint: keys.fingerprint,
    secretKeyEnc: keys.secretKeyEnc,
    createdAt: new Date(now.getTime() + 10_000),
    accountId,
    initials: name.slice(0, 2).toUpperCase(),
    tone: 'sage',
    memberAccess: 'work',
  });
  await m.t.services.db.insert(housePermissions).values({
    houseId,
    principalId,
    permissions: { ...perms, cameras: false, technical: false },
    updatedAt: now,
  });
  return principalId;
}

async function createDustyTurn(askedById?: string): Promise<AgentAuth> {
  const authorId = askedById ?? IDS.mara;
  const posted = await m.t.commit(authorId, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Check or arm the house alarm',
  });
  if (posted.status !== 'ok') throw new Error(`Failed to post message: ${posted.status}`);
  const { dispatchId } = await agentTokenFor(m.t.services, TEST_BURROW_ID, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: posted.result.id,
  });
  if (askedById) {
    await m.t.services.db.update(dispatches).set({ askedById }).where(eq(dispatches.id, dispatchId));
  }
  return { dispatchId, agentId: IDS.dusty, burrowId: TEST_BURROW_ID };
}

beforeAll(async () => {
  ownerIdentity = await m.enroll(IDS.mara);
  bindHouseService(m.t.services);

  // Capture control pushes so we can verify breakthrough urgency and recipient filtering.
  const prevControl = m.t.services.push.control;
  m.t.services.push.control = async (principalIds, payload, options) => {
    pushedPayloads.push({ principalIds, payload });
    if (prevControl) await prevControl(principalIds, payload, options);
  };

  // Seed one house with native sensors, siren, and room camera directly for fast deterministic tests.
  const now = m.t.services.clock();
  houseId = newId('house');
  sourceId = newId('houseSource');
  const groupId = newId('houseGroup');
  hallwayRoomId = newId('houseRoom');
  kitchenRoomId = newId('houseRoom');
  frontDoorDevId = newId('houseDevice');
  frontDoorCapId = newId('houseCapability');
  windowDevId = newId('houseDevice');
  windowCapId = newId('houseCapability');
  smokeDevId = newId('houseDevice');
  smokeCapId = newId('houseCapability');
  sirenDevId = newId('houseDevice');
  sirenCapId = newId('houseCapability');
  cameraDevId = newId('houseDevice');
  cameraCapId = newId('houseCapability');

  await m.t.services.db.insert(houses).values({
    id: houseId,
    burrowId: TEST_BURROW_ID,
    name: 'Test House',
    revision: 1,
    temperatureUnit: 'C',
    insideSensorIds: [],
    climateLimits: null,
    createdAt: now,
    updatedAt: now,
  });

  await m.t.services.db.insert(houseGroups).values({
    id: groupId,
    houseId,
    name: 'Ground floor',
    kind: 'rooms',
    position: 0,
    externalFloorId: null,
    createdAt: now,
    updatedAt: now,
  });

  await m.t.services.db.insert(houseRooms).values([
    {
      id: hallwayRoomId,
      houseId,
      groupId,
      name: 'Hallway',
      icon: null,
      position: 0,
      externalAreaId: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: kitchenRoomId,
      houseId,
      groupId,
      name: 'Kitchen',
      icon: null,
      position: 1,
      externalAreaId: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  await m.t.services.db.insert(houseSources).values({
    id: sourceId,
    houseId,
    burrowId: TEST_BURROW_ID,
    engine: 'native',
    connectionId: null,
    name: 'Whombat native',
    readOnly: false,
    enabled: true,
    temperatureUnit: 'C',
    weatherEntityId: null,
    discoveredAreas: [],
    createdAt: now,
    updatedAt: now,
  });

  await m.t.services.db.insert(houseDevices).values([
    {
      id: frontDoorDevId,
      houseId,
      sourceId,
      engine: 'native',
      externalId: 'dev_front_door',
      name: 'Front door',
      placement: 'room',
      roomId: hallwayRoomId,
      position: 0,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: windowDevId,
      houseId,
      sourceId,
      engine: 'native',
      externalId: 'dev_kitchen_window',
      name: 'Kitchen window',
      placement: 'room',
      roomId: kitchenRoomId,
      position: 1,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: smokeDevId,
      houseId,
      sourceId,
      engine: 'native',
      externalId: 'dev_smoke',
      name: 'Kitchen smoke detector',
      placement: 'room',
      roomId: kitchenRoomId,
      position: 2,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: sirenDevId,
      houseId,
      sourceId,
      engine: 'native',
      externalId: 'dev_siren',
      name: 'Hallway siren',
      placement: 'room',
      roomId: hallwayRoomId,
      position: 3,
      deviceClass: 'owner',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: cameraDevId,
      houseId,
      sourceId,
      engine: 'native',
      externalId: 'dev_hall_camera',
      name: 'Hallway camera',
      placement: 'room',
      roomId: hallwayRoomId,
      position: 4,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  await m.t.services.db.insert(houseCapabilities).values([
    {
      id: frontDoorCapId,
      houseId,
      deviceId: frontDoorDevId,
      sourceId,
      externalId: 'cap_front_door',
      entityId: 'binary_sensor.front_door',
      kind: 'binary',
      name: 'Front door contact',
      readOnly: true,
      meta: {
        deviceClass: 'door',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: windowCapId,
      houseId,
      deviceId: windowDevId,
      sourceId,
      externalId: 'cap_kitchen_window',
      entityId: 'binary_sensor.kitchen_window',
      kind: 'binary',
      name: 'Kitchen window contact',
      readOnly: true,
      meta: {
        deviceClass: 'window',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: smokeCapId,
      houseId,
      deviceId: smokeDevId,
      sourceId,
      externalId: 'cap_smoke',
      entityId: 'binary_sensor.kitchen_smoke',
      kind: 'binary',
      name: 'Kitchen smoke',
      readOnly: true,
      meta: {
        deviceClass: 'smoke',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: sirenCapId,
      houseId,
      deviceId: sirenDevId,
      sourceId,
      externalId: 'cap_siren',
      entityId: 'siren.hallway',
      kind: 'switch',
      name: 'Hallway siren',
      readOnly: false,
      meta: {
        deviceClass: 'siren',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: cameraCapId,
      houseId,
      deviceId: cameraDevId,
      sourceId,
      externalId: 'cap_hall_camera',
      entityId: 'camera.hallway',
      kind: 'camera',
      name: 'Hallway camera',
      readOnly: true,
      meta: {
        deviceClass: 'camera',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
      createdAt: now,
      updatedAt: now,
    },
  ]);

  memberDoorsId = await seedMember('Bram', 'bram', { see: true, use: true, doors: true, alerts: true });
  memberNoDoorsId = await seedMember('Nora', 'nora', { see: true, use: true, doors: false, alerts: false });

  const svc = houseServiceFor(m.t.services);
  // These hand-made native sources have no house service behind them, and the tests hand every reading in themselves
  // (`pushSensorState`): the server runs no native engine for them, so a reload never reads them as not reporting.
  const engineFor = svc.engineFor.bind(svc);
  vi.spyOn(svc, 'engineFor').mockImplementation((kind) => (kind === 'native' ? null : engineFor(kind)));
  svc.alarm.setTestHooks({
    sirenExecutor: async (req) => {
      sirenCalls.push({ deviceId: req.deviceId, capabilityId: req.capabilityId, command: req.command.kind });
      return { outcome: 'done' };
    },
  });
  svc.alarm.setStillFollowUp(async (req) => {
    stillRequests.push({
      roomId: req.roomId,
      cameraDeviceId: req.cameraDeviceId,
      cameraCapabilityId: req.cameraCapabilityId,
    });
  });
});

afterAll(() => {
  closeHouseService(m.t.services);
});

describe('Whombat House alarm mode (Postgres integration)', () => {
  it('gates house.alarm.get/set at its minor, validates sensors/sirens/recipients, enforces owner-only, and persists via commit pipeline', async () => {
    // An older app gets not_found for house.alarm.get.
    const olderOwner = await m.client(ownerIdentity, { minor: HOUSE_ALARM_MINOR - 1 });
    const oldRes = await olderOwner.request('house.alarm.get', { params: B });
    expect(oldRes.t).toBe('error');
    olderOwner.close();

    // Owner on the alarm's minor reads initial unconfigured alarm settings and candidate pickers.
    const owner = await m.client(ownerIdentity, { minor: HOUSE_ALARM_MINOR });
    const initial = await okResult<HouseAlarmSettingsResponse>(owner, 'house.alarm.get', { params: B });
    expect(initial.houseId).toBe(houseId);
    expect(initial.revision).toBe(0);
    expect(initial.config.enabled).toBe(false);
    expect(initial.sensorOptions.map((s) => s.capabilityId)).toEqual(
      expect.arrayContaining([frontDoorCapId, windowCapId, smokeCapId]),
    );
    expect(initial.sirenOptions.map((s) => s.capabilityId)).toContain(sirenCapId);
    expect(initial.recipientOptions.filter((r) => r.hasAlerts).map((r) => r.principalId)).toEqual(
      expect.arrayContaining([IDS.mara, memberDoorsId]),
    );
    expect(initial.recipientOptions.find((r) => r.principalId === memberNoDoorsId)?.hasAlerts).toBe(false);

    const validConfig: HouseAlarmConfig = {
      enabled: true,
      name: 'House alarm',
      sensors: [
        {
          deviceId: frontDoorDevId,
          capabilityId: frontDoorCapId,
          modes: ['armed_home', 'armed_away', 'armed_night'],
          instant: false,
        },
        {
          deviceId: windowDevId,
          capabilityId: windowCapId,
          modes: ['armed_home', 'armed_away', 'armed_night'],
          instant: true,
        },
      ],
      exitDelaySeconds: { armed_home: 0, armed_away: 0, armed_night: 0 },
      entryDelaySeconds: { armed_home: 1, armed_away: 1, armed_night: 1 },
      triggerDurationSeconds: 300,
      disarmAfterTrigger: false,
      sirens: [{ deviceId: sirenDevId, capabilityId: sirenCapId, durationSeconds: 300 }],
      notifyPrincipalIds: null,
      safetySensors: {
        smoke: true,
        carbonMonoxide: true,
        waterLeak: false,
        extraSensorIds: [],
        excludedSensorIds: [],
      },
    };

    // Rejects a sensor that isn't a binary sensor, a non-siren capability, and a recipient without alerts
    // permission. (One that no longer exists is dropped quietly instead: see review round 3.)
    const badSensor = await owner.request('house.alarm.set', {
      params: B,
      body: {
        revision: 0,
        config: {
          ...validConfig,
          sensors: [
            {
              deviceId: sirenDevId,
              capabilityId: sirenCapId,
              modes: ['armed_away'],
              instant: false,
            },
          ],
        },
      },
    });
    expect(badSensor.t).toBe('error');

    const badSiren = await owner.request('house.alarm.set', {
      params: B,
      body: {
        revision: 0,
        config: {
          ...validConfig,
          sirens: [{ deviceId: frontDoorDevId, capabilityId: frontDoorCapId, durationSeconds: 120 }],
        },
      },
    });
    expect(badSiren.t).toBe('error');

    const badRecipient = await owner.request('house.alarm.set', {
      params: B,
      body: {
        revision: 0,
        config: { ...validConfig, notifyPrincipalIds: [memberNoDoorsId] },
      },
    });
    expect(badRecipient.t).toBe('error');

    // Member cannot change alarm settings (owner only).
    await expect(
      m.t.services.pipeline.commit(
        houseAlarmSet,
        { revision: 0, config: validConfig },
        { burrowId: TEST_BURROW_ID, actorId: memberDoorsId },
      ),
    ).rejects.toThrow();

    // Owner saves alarm config cleanly -> revision 1 and built-in deviceId/capabilityId created.
    const saved = await okResult<HouseAlarmSettingsResponse>(owner, 'house.alarm.set', {
      params: B,
      body: {
        revision: 0,
        config: validConfig,
      },
    });
    expect(saved.revision).toBe(1);
    expect(saved.config.enabled).toBe(true);
    expect(saved.deviceId).toBeTruthy();
    expect(saved.capabilityId).toBeTruthy();
    alarmDeviceId = saved.deviceId ?? '';
    alarmCapabilityId = saved.capabilityId ?? '';

    // Stale revision rejected.
    const stale = await owner.request('house.alarm.set', {
      params: B,
      body: {
        revision: 0,
        config: validConfig,
      },
    });
    expect(stale.t).toBe('error');

    // Built-in alarm appears in house.overview.doors for owner & members with doors, hidden without doors.
    const overview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    const alarmTile = overview.doors?.find((d) => d.isWhombatAlarm);
    expect(alarmTile).toBeDefined();
    expect(alarmTile?.deviceId).toBe(alarmDeviceId);
    expect(alarmTile?.capabilityId).toBe(alarmCapabilityId);
    expect(alarmTile?.doorKind).toBe('alarm');
    expect(alarmTile?.actions).toEqual([
      { kind: 'arm_home', asksFirst: false },
      { kind: 'arm_away', asksFirst: false },
      { kind: 'arm_night', asksFirst: false },
      { kind: 'disarm', asksFirst: true },
    ]);

    // House settings lists and counts it under Doors and gates, always shown.
    const settingsDoors = await okResult<HouseDevicesPageResponse>(owner, 'house.devices', {
      params: B,
      query: { filter: 'doors', limit: 60 },
    });
    expect(settingsDoors.devices.find((d) => d.id === alarmDeviceId)).toMatchObject({
      door: true,
      doorChoice: false,
      primaryKinds: ['alarm'],
    });
    const settingsCounts = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    expect(settingsCounts.counts.doors).toBe(settingsDoors.total);

    const snapshot = await loadHouseSnapshot(m.t.services, TEST_BURROW_ID);
    expect(snapshot).not.toBeNull();
    if (snapshot) {
      const doorsViewer: HouseViewer = {
        role: 'member',
        permissions: { see: true, use: true, doors: true, cameras: false, alerts: true, technical: false },
      };
      const noDoorsViewer: HouseViewer = {
        role: 'member',
        permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
      };
      expect(projectOverview(snapshot, doorsViewer, [])?.doors?.some((d) => d.isWhombatAlarm)).toBe(true);
      expect(projectOverview(snapshot, noDoorsViewer, [])?.doors).toBeNull();
    }

    // With their source switched off, the sensors and siren the alarm uses stay in the lists as not reporting, so the
    // editor keeps them; a sensor it doesn't use isn't offered.
    await m.t.services.db.update(houseSources).set({ enabled: false }).where(eq(houseSources.id, sourceId));
    try {
      const off = await okResult<HouseAlarmSettingsResponse>(owner, 'house.alarm.get', { params: B });
      const offered = new Map(off.sensorOptions.map((o) => [o.capabilityId, o.available]));
      expect(offered.get(frontDoorCapId)).toBe(false);
      expect(offered.get(windowCapId)).toBe(false);
      expect(offered.has(smokeCapId)).toBe(false);
      expect(off.sirenOptions.find((o) => o.capabilityId === sirenCapId)?.available).toBe(false);
    } finally {
      await m.t.services.db.update(houseSources).set({ enabled: true }).where(eq(houseSources.id, sourceId));
    }

    owner.close();
  });

  it('handles arming with open-sensor bypass, entry delay -> triggered -> sirens + breakthrough push + still hook, audit log, and disarm', async () => {
    const owner = await m.client(ownerIdentity, { minor: HOUSE_ALARM_MINOR });
    const svc = houseServiceFor(m.t.services);
    sirenCalls.length = 0;
    stillRequests.length = 0;
    pushedPayloads.length = 0;

    // Enable Do Not Disturb for owner to verify fired alarm pushes STILL break through!
    await m.t.services.db
      .update(accounts)
      .set({
        preferences: {
          theme: 'system',
          timeZone: null,
          notifications: {
            ...DEFAULT_NOTIFICATION_PREFERENCES,
            dndUntil: new Date(m.t.services.clock().getTime() + 60 * 60 * 1000).toISOString(),
          },
        },
      })
      .where(eq(accounts.id, ownerIdentity.accountId));

    // house.act is refused for the alarm capability (must use house.door).
    await expect(
      m.t.services.pipeline.commit(
        houseAct,
        { deviceId: alarmDeviceId, capabilityId: alarmCapabilityId, action: { kind: 'turn_on' } },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      ),
    ).rejects.toThrow();

    // Mark kitchen window open, front door & smoke closed before arming.
    await svc.alarm.startBurrow(TEST_BURROW_ID);
    await svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      contactOpen: false,
    });
    await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      contactOpen: true,
    });
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      on: false,
    });

    // Arm away through house.door -> succeeds and reports Kitchen window as bypassed!
    const armRes = await okResult<HouseActionResult>(owner, 'house.door', {
      params: B,
      body: {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'arm_away' },
      },
    });
    expect(armRes.outcome).toBe('done');
    expect(armRes.bypassedSensors?.map((b) => b.name)).toEqual(['Kitchen window contact']);

    // Signed audit log contains house.door_acted for arming.
    const auditAfterArm = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.door_acted')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(auditAfterArm).toHaveLength(1);

    // Close kitchen window -> bypass clears; open front door -> enters 1s pending -> fires!
    await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      contactOpen: false,
    });
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.bypassedSensors).toEqual([]);

    await svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      contactOpen: true,
    });
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('pending');

    // Wait for the 1s entry delay to fire and flush async alarm host effects & background pushes.
    const waitDeadline = Date.now() + 5_000;
    while (svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state !== 'triggered' && Date.now() < waitDeadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
    await svc.alarm.flushBurrow(TEST_BURROW_ID);
    await m.t.services.background.settle();

    // Siren turned on & crash-surviving deadline persisted in Postgres.
    expect(sirenCalls.some((c) => c.deviceId === sirenDevId && c.command === 'turn_on')).toBe(true);
    const [rowTriggered] = await m.t.services.db
      .select()
      .from(houseAlarms)
      .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
    expect(rowTriggered?.state).toBe('triggered');
    expect(rowTriggered?.sirenDeadlines).toHaveLength(1);

    // The still follow-up was handed Hallway's paired camera.
    expect(stillRequests).toEqual([
      { roomId: hallwayRoomId, cameraDeviceId: cameraDevId, cameraCapabilityId: cameraCapId },
    ]);

    // Breakthrough push reached owner (despite DND!) AND memberWithDoors, NEVER memberNoDoors!
    const urgentRecipients = pushedPayloads
      .filter((p) => p.payload.urgent === true)
      .flatMap((p) => [...p.principalIds]);
    expect(urgentRecipients).toContain(IDS.mara);
    expect(urgentRecipients).toContain(memberDoorsId);
    expect(urgentRecipients).not.toContain(memberNoDoorsId);

    // Notification text carries the sensor name and room name.
    const alarmNotifs = await m.t.services.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.burrowId, TEST_BURROW_ID), eq(notifications.principalId, IDS.mara)))
      .orderBy(desc(notifications.createdAt))
      .limit(5);
    const firedNotif = alarmNotifs.find((n) => n.text.includes('Front door contact'));
    expect(firedNotif).toBeDefined();
    expect(firedNotif?.text).toContain('Hallway');

    // Owner disarms -> silences siren immediately and clears persisted deadlines.
    const disarmRes = await okResult<HouseActionResult>(owner, 'house.door', {
      params: B,
      body: {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
    });
    expect(disarmRes.outcome).toBe('done');
    expect(sirenCalls.some((c) => c.deviceId === sirenDevId && c.command === 'turn_off')).toBe(true);

    const [rowDisarmed] = await m.t.services.db
      .select()
      .from(houseAlarms)
      .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
    expect(rowDisarmed?.state).toBe('disarmed');
    expect(rowDisarmed?.sirenDeadlines).toEqual([]);

    owner.close();
  });

  it('fires 24-hour smoke sensor even when disarmed, and recovers stored deadlines and overdue sirens on restart', async () => {
    const svc = houseServiceFor(m.t.services);
    sirenCalls.length = 0;

    // 1. Smoke in disarmed fires immediately!
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      on: true,
    });
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.trigger?.safetyKind).toBe('smoke');
    expect(sirenCalls.some((c) => c.command === 'turn_on')).toBe(true);

    // Clear smoke and disarm before testing restart recovery.
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, {
      available: true,
      stale: false,
      lastChanged: null,
      on: false,
    });
    await m.t.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );

    // 2. Restart recovery: armed_away stays armed_away.
    const now = m.t.services.clock();
    await m.t.services.db
      .update(houseAlarms)
      .set({
        state: 'armed_away',
        targetMode: null,
        previousArmedMode: 'armed_away',
        deadlineAt: null,
        sirenDeadlines: [],
        updatedAt: now,
      })
      .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
    svc.alarm.stopBurrow(TEST_BURROW_ID);
    const repArmed = await svc.alarm.startBurrow(TEST_BURROW_ID);
    expect(repArmed?.state).toBe('armed_away');

    // 3. Restart recovery with overdue siren deadline + overdue triggered deadline -> shuts off overdue siren first and returns to armed_away!
    sirenCalls.length = 0;
    const past = new Date(now.getTime() - 60_000);
    await m.t.services.db
      .update(houseAlarms)
      .set({
        state: 'triggered',
        previousArmedMode: 'armed_away',
        deadlineAt: past,
        sirenDeadlines: [
          {
            id: 'hdl_overdue_siren',
            kind: 'siren',
            deviceId: sirenDevId,
            capabilityId: sirenCapId,
            automationId: 'house_alarm',
            runId: 'hrun_overdue',
            startedAt: past.getTime() - 300_000,
            deadlineAt: past.getTime(),
            shutoffCommand: { kind: 'turn_off' },
          },
        ],
        updatedAt: now,
      })
      .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));

    svc.alarm.stopBurrow(TEST_BURROW_ID);
    const repOverdue = await svc.alarm.startBurrow(TEST_BURROW_ID);
    expect(repOverdue?.state).toBe('armed_away');
    expect(repOverdue?.settledOverdue).toBe(true);
    expect(sirenCalls.some((c) => c.deviceId === sirenDevId && c.command === 'turn_off')).toBe(true);

    // Return to disarmed for permissions tests.
    await m.t.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
  });

  it('lets members with doors arm and disarm by the members rules, and Dusty arm-only / never-disarm', async () => {
    const door = (actorId: string, command: 'arm_home' | 'disarm') =>
      m.t.services.pipeline.commit(
        houseDoor,
        {
          deviceId: alarmDeviceId,
          capabilityId: alarmCapabilityId,
          action: { kind: 'door', command },
        },
        { burrowId: TEST_BURROW_ID, actorId },
      );
    const alarmState = () => houseServiceFor(m.t.services).alarm.runtimeStateFor(TEST_BURROW_ID)?.state;

    // 1. A member without doors is refused either way.
    for (const command of ['arm_home', 'disarm'] as const) {
      await expect(door(memberNoDoorsId, command)).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(alarmState()).toBe('disarmed');

    // 2. A member with doors arms and disarms in the app, like the owner.
    await door(memberDoorsId, 'arm_home');
    expect(alarmState()).toBe('armed_home');
    await door(memberDoorsId, 'disarm');
    expect(alarmState()).toBe('disarmed');

    // 3. Dusty in owner's turn: sees house_alarm_status and house_alarm_arm (NO disarm tool), arms without approval card.
    const ownerTurn = await createDustyTurn();
    const ownerTools = (await mcpToolList(m.t.services, ownerTurn.agentId, ownerTurn.dispatchId)).map(
      (t) => t.name,
    );
    expect(ownerTools).toContain('house_alarm_status');
    expect(ownerTools).toContain('house_alarm_arm');
    expect(ownerTools.some((t) => t.includes('disarm'))).toBe(false);

    const dustyArm = await callTool(m.t.services, ownerTurn, 'house_alarm_arm', { mode: 'arm_night' });
    expect(dustyArm.isError).not.toBe(true);
    expect(dustyArm.structuredContent).toMatchObject({ status: 'ok', outcome: 'done', state: 'armed_night' });

    const dustyStatus = await callTool(m.t.services, ownerTurn, 'house_alarm_status', {});
    expect(dustyStatus.isError).not.toBe(true);
    expect(dustyStatus.structuredContent).toMatchObject({ status: 'ok', state: 'armed_night' });

    // 4. Dusty in memberNoDoors's turn: neither tool is served and calling house_alarm_arm is refused!
    const noDoorsTurn = await createDustyTurn(memberNoDoorsId);
    const noDoorsTools = (await mcpToolList(m.t.services, noDoorsTurn.agentId, noDoorsTurn.dispatchId)).map(
      (t) => t.name,
    );
    expect(noDoorsTools).not.toContain('house_alarm_status');
    expect(noDoorsTools).not.toContain('house_alarm_arm');

    const refusedCall = await callTool(m.t.services, noDoorsTurn, 'house_alarm_arm', { mode: 'arm_home' });
    expect(refusedCall.isError).toBe(true);

    // 5. Dusty in memberWithDoors's turn: served and arms for them, as house.door lets them.
    const doorsTurn = await createDustyTurn(memberDoorsId);
    const doorsTools = (await mcpToolList(m.t.services, doorsTurn.agentId, doorsTurn.dispatchId)).map(
      (t) => t.name,
    );
    expect(doorsTools).toContain('house_alarm_arm');
    expect(doorsTools.some((t) => t.includes('disarm'))).toBe(false);
    const memberArm = await callTool(m.t.services, doorsTurn, 'house_alarm_arm', { mode: 'arm_home' });
    expect(memberArm.isError).not.toBe(true);
    expect(memberArm.structuredContent).toMatchObject({ status: 'ok', outcome: 'done', state: 'armed_home' });

    // 6. Dusty can NEVER disarm even if invoking houseDoor directly on the commit pipeline!
    await expect(
      m.t.services.pipeline.commit(
        houseDoor,
        {
          deviceId: alarmDeviceId,
          capabilityId: alarmCapabilityId,
          action: { kind: 'door', command: 'disarm' },
        },
        { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara, text: 'Mara' } },
      ),
    ).rejects.toThrow();

    // Cleanly disarm as owner.
    await m.t.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
  });
});

describe('Whombat House alarm mode: review fixes (Postgres integration)', () => {
  const doorAction = (command: 'arm_home' | 'arm_away' | 'arm_night' | 'disarm') => ({
    deviceId: alarmDeviceId,
    capabilityId: alarmCapabilityId,
    action: { kind: 'door' as const, command },
  });
  const asOwner = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
  const reading = (open: boolean): HouseCapabilityState => ({
    available: true,
    stale: false,
    lastChanged: null,
    contactOpen: open,
    on: open,
  });

  const commandName = (command: string | { name: string }) =>
    typeof command === 'string' ? command : command.name;

  async function alarmRow() {
    const [row] = await m.t.services.db
      .select()
      .from(houseAlarms)
      .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
    if (!row) throw new Error('no alarm row');
    return row;
  }

  async function saveConfig(change: (config: HouseAlarmConfig) => HouseAlarmConfig) {
    const row = await alarmRow();
    const res = await m.t.services.pipeline.commit(
      houseAlarmSet,
      { revision: row.revision, config: change(row.config) },
      asOwner,
    );
    expect(res.status).toBe('ok');
  }

  /** Disarms as the owner and lets every save land. */
  async function backToDisarmed() {
    const svc = houseServiceFor(m.t.services);
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(false));
    if (svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state !== 'disarmed') {
      await m.t.services.pipeline.commit(houseDoor, doorAction('disarm'), asOwner);
    }
    await svc.alarm.flushBurrow(TEST_BURROW_ID);
  }

  async function seedSiren(name: string, onSourceId: string) {
    const now = m.t.services.clock();
    const devId = newId('houseDevice');
    const capId = newId('houseCapability');
    await m.t.services.db.insert(houseDevices).values({
      id: devId,
      houseId,
      sourceId: onSourceId,
      engine: 'native',
      externalId: `dev_${capId}`,
      name,
      placement: 'room',
      roomId: hallwayRoomId,
      position: 9,
      deviceClass: 'owner',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    });
    await m.t.services.db.insert(houseCapabilities).values({
      id: capId,
      houseId,
      deviceId: devId,
      sourceId: onSourceId,
      externalId: `cap_${capId}`,
      entityId: `siren.${capId}`,
      kind: 'switch',
      name,
      readOnly: false,
      meta: {
        deviceClass: 'siren',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
      createdAt: now,
      updatedAt: now,
    });
    return { devId, capId };
  }

  it('lets automation signers only arm it through house.door, and Apple Home neither arm nor disarm it', async () => {
    const svc = houseServiceFor(m.t.services);
    const smartHomeId = await smartHomePrincipal.ensure(m.t.services, TEST_BURROW_ID);
    const appleHomeId = await appleHomePrincipal.ensure(m.t.services, TEST_BURROW_ID);
    const automationId = newId('principal');
    const keys = m.t.services.custody.newPrincipalKeys(automationId);
    await m.t.services.db.insert(principals).values({
      id: automationId,
      burrowId: TEST_BURROW_ID,
      kind: 'system',
      system: 'automation',
      name: 'Bedtime',
      handle: 'bedtime-automation',
      publicKey: keys.publicKey,
      fingerprint: keys.fingerprint,
      secretKeyEnc: keys.secretKeyEnc,
      createdAt: m.t.services.clock(),
    });
    const as = (actorId: string) => ({ burrowId: TEST_BURROW_ID, actorId });
    const refused = { code: 'forbidden', extra: { details: { code: 'not_allowed' } } };

    // A house automation turns it off only through the server's engine, never through this op.
    for (const actorId of [smartHomeId, automationId]) {
      const armed = await m.t.services.pipeline.commit(houseDoor, doorAction('arm_night'), as(actorId));
      expect(armed.status).toBe('ok');
      if (armed.status === 'ok') expect(armed.result.outcome).toBe('done');
      expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('armed_night');
      expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.changedBy?.kind).toBe('automation');
      await expect(
        m.t.services.pipeline.commit(houseDoor, doorAction('disarm'), as(actorId)),
      ).rejects.toMatchObject(refused);
      expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('armed_night');
      await m.t.services.pipeline.commit(houseDoor, doorAction('disarm'), asOwner);
    }

    // Apple Home never works Whombat's own alarm, either way.
    for (const command of ['arm_away', 'disarm'] as const) {
      await expect(
        m.t.services.pipeline.commit(houseDoor, doorAction(command), as(appleHomeId)),
      ).rejects.toMatchObject(refused);
    }
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('disarmed');
  });

  it('refuses turning the alarm off in settings until it is disarmed', async () => {
    await m.t.services.pipeline.commit(houseDoor, doorAction('arm_home'), asOwner);
    const row = await alarmRow();
    await expect(
      m.t.services.pipeline.commit(
        houseAlarmSet,
        { revision: row.revision, config: { ...row.config, enabled: false } },
        asOwner,
      ),
    ).rejects.toMatchObject({ code: 'conflict', extra: { details: { code: 'alarm_not_disarmed' } } });
    expect((await alarmRow()).config.enabled).toBe(true);
    expect(houseServiceFor(m.t.services).alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('armed_home');

    // Disarmed first, it may be turned off; then back on for the tests after this one.
    await m.t.services.pipeline.commit(houseDoor, doorAction('disarm'), asOwner);
    await saveConfig((c) => ({ ...c, enabled: false }));
    expect((await alarmRow()).config.enabled).toBe(false);
    await saveConfig((c) => ({ ...c, enabled: true }));
  });

  it('stores the newest state when a door closes and a window opens in one batch', async () => {
    const svc = houseServiceFor(m.t.services);
    await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(false));
    await svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, reading(true));
    await m.t.services.pipeline.commit(houseDoor, doorAction('arm_away'), asOwner);
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.bypassedSensors.map((b) => b.capabilityId)).toEqual([
      frontDoorCapId,
    ]);

    // Hold the older save (the door rejoining while armed away) until the newer one has landed, or a short while:
    // saved side by side, the older "armed away" would land last and overwrite "triggered".
    const pipeline = m.t.services.pipeline;
    const commit = pipeline.commit.bind(pipeline);
    let held = false;
    let newerSaved: () => void = () => undefined;
    const newer = new Promise<void>((resolve) => {
      newerSaved = resolve;
    });
    const spy = vi.spyOn(pipeline, 'commit').mockImplementation((async (
      ...args: Parameters<typeof commit>
    ) => {
      if (commandName(args[0]) !== 'house.alarm.persist_state') return commit(...args);
      const savedState = (args[1] as { runtime: { state: string } }).runtime.state;
      if (savedState === 'armed_away' && !held) {
        held = true;
        await Promise.race([newer, new Promise((resolve) => setTimeout(resolve, 150))]);
        return commit(...args);
      }
      const res = await commit(...args);
      if (savedState === 'triggered') newerSaved();
      return res;
    }) as typeof pipeline.commit);
    try {
      await Promise.all([
        svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, reading(false)),
        svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(true)),
      ]);
      await svc.alarm.flushBurrow(TEST_BURROW_ID);
    } finally {
      spy.mockRestore();
    }
    expect(held).toBe(true);
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
    expect((await alarmRow()).state).toBe('triggered');

    await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(false));
    await backToDisarmed();
  });

  it('never switches a siren on whose deadline could not be saved, and still sounds the others', async () => {
    const svc = houseServiceFor(m.t.services);
    const second = await seedSiren('Landing siren', sourceId);
    await saveConfig((c) => ({
      ...c,
      sirens: [
        { deviceId: sirenDevId, capabilityId: sirenCapId, durationSeconds: 300 },
        { deviceId: second.devId, capabilityId: second.capId, durationSeconds: 300 },
      ],
    }));

    const pipeline = m.t.services.pipeline;
    const commit = pipeline.commit.bind(pipeline);
    let failed = false;
    const spy = vi.spyOn(pipeline, 'commit').mockImplementation((async (
      ...args: Parameters<typeof commit>
    ) => {
      if (commandName(args[0]) === 'house.alarm.persist_deadlines' && !failed) {
        failed = true;
        throw new Error('database unreachable');
      }
      return commit(...args);
    }) as typeof pipeline.commit);
    sirenCalls.length = 0;
    try {
      await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
      await svc.alarm.flushBurrow(TEST_BURROW_ID);
    } finally {
      spy.mockRestore();
    }

    expect(failed).toBe(true);
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
    const switchedOn = sirenCalls.filter((c) => c.command === 'turn_on').map((c) => c.capabilityId);
    expect(switchedOn).toEqual([second.capId]);
    expect((await alarmRow()).sirenDeadlines.map((d) => d.capabilityId)).toEqual([second.capId]);

    await backToDisarmed();
    await saveConfig((c) => ({
      ...c,
      sirens: [{ deviceId: sirenDevId, capabilityId: sirenCapId, durationSeconds: 300 }],
    }));
  });

  it('keeps a siren on its way off when the owner starts a trial run while its deadline is being saved', async () => {
    const svc = houseServiceFor(m.t.services);
    const pipeline = m.t.services.pipeline;
    const commit = pipeline.commit.bind(pipeline);
    // The trial's settings reach the running alarm while the siren's deadline is still being written.
    let trialReached!: () => void;
    const reached = new Promise<void>((r) => {
      trialReached = r;
    });
    const updateConfig = HouseAlarmMachine.prototype.updateConfig;
    const configSpy = vi.spyOn(HouseAlarmMachine.prototype, 'updateConfig').mockImplementation(function (
      this: HouseAlarmMachine,
      next: HouseAlarmConfig,
    ) {
      updateConfig.call(this, next);
      if (next.trial) trialReached();
    });
    let saving: Promise<void> | undefined;
    const spy = vi.spyOn(pipeline, 'commit').mockImplementation((async (
      ...args: Parameters<typeof commit>
    ) => {
      if (commandName(args[0]) === 'house.alarm.persist_deadlines' && !saving) {
        saving = saveConfig((c) => ({ ...c, trial: true }));
        await reached;
      }
      return commit(...args);
    }) as typeof pipeline.commit);
    sirenCalls.length = 0;
    try {
      await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
      await svc.alarm.flushBurrow(TEST_BURROW_ID);
      await saving;
    } finally {
      spy.mockRestore();
      configSpy.mockRestore();
    }

    expect(saving).toBeDefined();
    expect((await alarmRow()).config.trial).toBe(true);
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
    expect(sirenCalls.filter((c) => c.command === 'turn_on')).toEqual([]);
    expect((await alarmRow()).sirenDeadlines).toEqual([]);

    await backToDisarmed();
    await saveConfig((c) => ({ ...c, trial: false }));
  });

  it('judges readings at startup against the sensors stored as active', async () => {
    const svc = houseServiceFor(m.t.services);
    svc.alarm.stopBurrow(TEST_BURROW_ID);

    // A runtime of its own whose engine hands out the readings this test sets.
    const live = new Map<string, HouseCapabilityState>();
    const engine = {
      kind: 'native',
      readOnly: false,
      stateOf: (_sourceId: string, lookup: { externalId: string }) => {
        const state = live.get(lookup.externalId);
        return state ? { state, contextId: null } : null;
      },
    } as unknown as HouseEngine;
    const manager = new HouseAlarmManager(m.t.services, {
      engineFor: (kind) => (kind === 'native' ? engine : null),
      onStateUpdated: () => undefined,
      sirenExecutor: async () => ({ outcome: 'done' }),
    });
    const restart = async (stored: Partial<typeof houseAlarms.$inferInsert>) => {
      await manager.flushBurrow(TEST_BURROW_ID);
      manager.stopBurrow(TEST_BURROW_ID);
      await m.t.services.db
        .update(houseAlarms)
        .set({ state: 'disarmed', previousArmedMode: null, deadlineAt: null, sirenDeadlines: [], ...stored })
        .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
      return manager.startBurrow(TEST_BURROW_ID);
    };

    try {
      // Smoke was active before the restart and still is: no second alarm.
      live.set('cap_smoke', reading(true));
      expect((await restart({ activeSensorIds: [smokeCapId] }))?.state).toBe('disarmed');

      // Armed away, and the front door opened while Whombat was down: that is an entry.
      live.set('cap_front_door', reading(true));
      const armed = await restart({
        state: 'armed_away',
        previousArmedMode: 'armed_away',
        activeSensorIds: [smokeCapId],
      });
      expect(armed?.state).toBe('pending');
      expect(manager.runtimeStateFor(TEST_BURROW_ID)?.trigger?.capabilityId).toBe(frontDoorCapId);

      // No readings at load (the bridge connects later): the first reading is judged against what was stored.
      live.clear();
      expect((await restart({ activeSensorIds: [smokeCapId] }))?.state).toBe('disarmed');
      live.set('cap_smoke', reading(true));
      await manager.onSourceStateChanged(TEST_BURROW_ID, sourceId);
      expect(manager.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('disarmed');

      live.clear();
      await restart({ activeSensorIds: [] });
      live.set('cap_smoke', reading(true));
      await manager.onSourceStateChanged(TEST_BURROW_ID, sourceId);
      expect(manager.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
      await manager.flushBurrow(TEST_BURROW_ID);
      expect((await alarmRow()).activeSensorIds).toEqual([smokeCapId]);
    } finally {
      await manager.flushBurrow(TEST_BURROW_ID);
      manager.close();
      await m.t.services.db
        .update(houseAlarms)
        .set({
          state: 'disarmed',
          previousArmedMode: null,
          deadlineAt: null,
          sirenDeadlines: [],
          activeSensorIds: [],
        })
        .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
      await svc.alarm.startBurrow(TEST_BURROW_ID);
    }
  });

  it('sends the fired-alarm push first and only hands the camera to the still follow-up, without waiting', async () => {
    const firedAt = m.t.services.clock().getTime();
    const alert: HouseAlarmFiredAlert = {
      houseId: houseId as HouseAlarmFiredAlert['houseId'],
      alarmName: 'House alarm',
      previousState: 'armed_away',
      trigger: {
        deviceId: frontDoorDevId as HouseAlarmFiredAlert['trigger']['deviceId'],
        capabilityId: frontDoorCapId as HouseAlarmFiredAlert['trigger']['capabilityId'],
        sensorName: 'Front door contact',
        roomId: hallwayRoomId as HouseAlarmFiredAlert['trigger']['roomId'],
        roomName: 'Hallway',
        safetyKind: null,
        triggeredAt: new Date(firedAt).toISOString(),
        cameraDeviceId: cameraDevId as HouseAlarmFiredAlert['trigger']['deviceId'],
        cameraCapabilityId: cameraCapId as HouseAlarmFiredAlert['trigger']['capabilityId'],
      },
      firedAt,
      notifyPrincipalIds: null,
    };
    const dedupKey = `house-alarm:${houseId}:${alert.trigger.triggeredAt}`;

    // No follow-up hook: nothing is asked of the camera.
    const plain = await sendAlarmFiredNotifications(m.t.services, TEST_BURROW_ID, alert);
    expect(plain.stillFollowUp).toBe(false);

    // A follow-up that never finishes: the send doesn't wait for it, and it gets what it needs to follow the alert.
    let handed: Parameters<HouseAlarmStillFollowUp>[0] | null = null;
    let alreadyNotified: Promise<number> | null = null;
    const later = {
      ...alert,
      trigger: { ...alert.trigger, triggeredAt: new Date(firedAt + 1).toISOString() },
    };
    const laterKey = `house-alarm:${houseId}:${later.trigger.triggeredAt}`;
    const result = await sendAlarmFiredNotifications(m.t.services, TEST_BURROW_ID, later, (req) => {
      handed = req;
      alreadyNotified = (async () =>
        (
          await m.t.services.db
            .select({ id: notifications.id })
            .from(notifications)
            .where(and(eq(notifications.principalId, IDS.mara), eq(notifications.dedupKey, laterKey)))
        ).length)();
      return new Promise(() => undefined);
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(result.recipientIds).toContain(IDS.mara);
    expect(result.stillFollowUp).toBe(true);
    expect(handed).toMatchObject({
      cameraDeviceId: cameraDevId,
      cameraCapabilityId: cameraCapId,
      roomId: hallwayRoomId,
      dedupKey: laterKey,
      group: `house-alarm:${houseId}`,
    });
    expect((handed as Parameters<HouseAlarmStillFollowUp>[0] | null)?.recipientIds).toContain(IDS.mara);
    expect(await alreadyNotified).toBe(1);
    expect(dedupKey).not.toBe(laterKey);
  });

  it('runs a trial beside the old alarm: it tells about a fire but sounds no siren, and older apps keep it', async () => {
    const svc = houseServiceFor(m.t.services);
    const owner = await m.client(ownerIdentity, { minor: HOUSE_ALARM_MOVE_MINOR });
    const current = await okResult<HouseAlarmSettingsResponse>(owner, 'house.alarm.get', { params: B });
    expect(current.config.trial).toBe(false);
    expect(current.config.haPanels).toEqual([]);
    const trialOn = await okResult<HouseAlarmSettingsResponse>(owner, 'house.alarm.set', {
      params: B,
      body: { revision: current.revision, config: { ...current.config, trial: true } },
    });
    expect(trialOn.config.trial).toBe(true);
    const [logged] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.alarm_configured')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(logged?.payload).toMatchObject({ trial: true });

    // An app from before the trial run sees none, and its save keeps it.
    const older = await m.client(ownerIdentity, { minor: HOUSE_ALARM_MOVE_MINOR - 1 });
    const seenByOlder = await okResult<HouseAlarmSettingsResponse>(older, 'house.alarm.get', { params: B });
    expect('trial' in seenByOlder.config).toBe(false);
    expect('haPanels' in seenByOlder.config).toBe(false);
    await okResult<HouseAlarmSettingsResponse>(older, 'house.alarm.set', {
      params: B,
      body: { revision: seenByOlder.revision, config: seenByOlder.config },
    });
    expect((await alarmRow()).config.trial).toBe(true);
    older.close();

    // Smoke: the alarm fires and tells, but no siren is switched on.
    sirenCalls.length = 0;
    pushedPayloads.length = 0;
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
    await svc.alarm.flushBurrow(TEST_BURROW_ID);
    await m.t.services.background.settle();
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
    expect(sirenCalls.filter((c) => c.command === 'turn_on')).toEqual([]);
    expect(pushedPayloads.some((p) => p.payload.urgent === true && p.principalIds.includes(IDS.mara))).toBe(
      true,
    );

    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(false));
    await m.t.services.pipeline.commit(houseDoor, doorAction('disarm'), asOwner);
    await saveConfig((config) => ({ ...config, trial: false }));
    expect((await alarmRow()).config.trial).toBe(false);
    owner.close();
  });

  it('follows a fired alarm with the camera’s still, only for the people who may see that camera', async () => {
    const reads: Array<{ capabilityId: string; role: string | undefined }> = [];
    let cameraAnswers = true;
    const followUp = alarmStillFollowUp(m.t.services, async (_services, _access, capabilityId, opts = {}) => {
      reads.push({ capabilityId, role: opts.viewer?.role });
      if (!cameraAnswers) throw new Error('camera offline');
      return {
        capabilityId: capabilityId as HouseCameraImage['capabilityId'],
        deviceId: cameraDevId as HouseCameraImage['deviceId'],
        contentType: 'image/jpeg',
        data: 'AAAA',
        etag: 'still-1',
        takenAt: new Date(m.t.services.clock().getTime()).toISOString(),
      };
    });
    const firedAt = m.t.services.clock().getTime() + 5;
    const request = (dedupKey: string): Parameters<HouseAlarmStillFollowUp>[0] => ({
      burrowId: TEST_BURROW_ID,
      houseId,
      roomId: hallwayRoomId,
      cameraDeviceId: cameraDevId,
      cameraCapabilityId: cameraCapId,
      // The member with doors may not see cameras: no still for them.
      recipientIds: [IDS.mara, memberDoorsId],
      dedupKey,
      group: `house-alarm:${houseId}`,
      firedAt,
      alarmName: 'House alarm',
      alertTextOf: new Map([[IDS.mara, 'Front door contact opened in Hallway.']]),
    });
    const stillsFor = (dedupKey: string) =>
      m.t.services.db
        .select()
        .from(notifications)
        .where(
          and(eq(notifications.burrowId, TEST_BURROW_ID), eq(notifications.dedupKey, `${dedupKey}:still`)),
        );

    const key = `house-alarm:${houseId}:still-test`;
    await followUp(request(key));
    expect(reads.map((r) => r.role)).toEqual(['owner']);
    expect(reads[0]?.capabilityId).toBe(cameraCapId);
    const sent = await stillsFor(key);
    expect(sent.map((n) => n.principalId)).toEqual([IDS.mara]);
    expect(sent[0]?.text).toContain('Hallway camera');
    expect(sent[0]?.text).toContain('Front door contact');
    expect(sent[0]?.link).toMatchObject({ type: 'house', roomId: hallwayRoomId });

    // A camera that doesn't answer sends nothing.
    cameraAnswers = false;
    const quietKey = `house-alarm:${houseId}:still-quiet`;
    await followUp(request(quietKey));
    expect(await stillsFor(quietKey)).toEqual([]);
  });

  it('switches sirens off before their source is removed, and forgets their deadlines', async () => {
    const svc = houseServiceFor(m.t.services);
    const now = m.t.services.clock();
    const garageSourceId = newId('houseSource');
    await m.t.services.db.insert(houseSources).values({
      id: garageSourceId,
      houseId,
      burrowId: TEST_BURROW_ID,
      engine: 'native',
      connectionId: null,
      name: 'Garage hub',
      readOnly: false,
      enabled: true,
      temperatureUnit: 'C',
      weatherEntityId: null,
      discoveredAreas: [],
      createdAt: now,
      updatedAt: now,
    });
    const garage = await seedSiren('Garage siren', garageSourceId);
    await saveConfig((c) => ({
      ...c,
      sirens: [
        { deviceId: sirenDevId, capabilityId: sirenCapId, durationSeconds: 300 },
        { deviceId: garage.devId, capabilityId: garage.capId, durationSeconds: 300 },
      ],
    }));
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
    await svc.alarm.flushBurrow(TEST_BURROW_ID);
    expect((await alarmRow()).sirenDeadlines.map((d) => d.capabilityId).sort()).toEqual(
      [sirenCapId, garage.capId].sort(),
    );

    const [house] = await m.t.services.db.select().from(houses).where(eq(houses.id, houseId));
    const groups = await m.t.services.db.select().from(houseGroups).where(eq(houseGroups.houseId, houseId));
    const rooms = await m.t.services.db.select().from(houseRooms).where(eq(houseRooms.houseId, houseId));
    sirenCalls.length = 0;
    const removed = await m.t.services.pipeline.commit(
      houseRoomsSet,
      {
        revision: house?.revision ?? 1,
        groups: groups
          .filter((g) => g.kind === 'rooms')
          .map((g) => ({ id: g.id, name: g.name, position: g.position })),
        rooms: rooms.map((r) => ({ id: r.id, groupId: r.groupId, name: r.name, position: r.position })),
        removeSourceIds: [garageSourceId],
      },
      asOwner,
    );
    expect(removed.status).toBe('ok');
    await svc.alarm.flushBurrow(TEST_BURROW_ID);

    // Only the garage siren is switched off by the removal; it is recorded with it.
    expect(sirenCalls).toEqual([{ deviceId: garage.devId, capabilityId: garage.capId, command: 'turn_off' }]);
    const [silenced] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.alarm_sirens_silenced')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(silenced?.payload).toMatchObject({
      removed: 'sources',
      sirens: [{ capabilityId: garage.capId, outcome: 'done' }],
    });
    expect((await alarmRow()).sirenDeadlines.map((d) => d.capabilityId)).toEqual([sirenCapId]);

    await backToDisarmed();
    await saveConfig((c) => ({
      ...c,
      sirens: [{ deviceId: sirenDevId, capabilityId: sirenCapId, durationSeconds: 300 }],
    }));
  });

  async function seedSensor(name: string, deviceClass: string, roomId: string, onSourceId: string) {
    const now = m.t.services.clock();
    const devId = newId('houseDevice');
    const capId = newId('houseCapability');
    await m.t.services.db.insert(houseDevices).values({
      id: devId,
      houseId,
      sourceId: onSourceId,
      engine: 'native',
      externalId: `dev_${capId}`,
      name,
      placement: 'room',
      roomId,
      position: 9,
      deviceClass: 'owner',
      ownerSetClass: false,
      hidden: false,
      ambiguous: false,
      createdAt: now,
      updatedAt: now,
    });
    await m.t.services.db.insert(houseCapabilities).values({
      id: capId,
      houseId,
      deviceId: devId,
      sourceId: onSourceId,
      externalId: `cap_${capId}`,
      entityId: `binary_sensor.${capId}`,
      kind: 'binary',
      name,
      readOnly: true,
      meta: { deviceClass, unit: null, min: null, max: null, step: null, doorKind: null, needsCode: false },
      createdAt: now,
      updatedAt: now,
    });
    return { devId, capId };
  }

  describe('review round 2', () => {
    const NOT_REPORTING: HouseCapabilityState = { available: false, stale: true, lastChanged: null };

    async function alarmAlertsFor(principalId: string) {
      const rows = await m.t.services.db
        .select({ dedupKey: notifications.dedupKey })
        .from(notifications)
        .where(eq(notifications.principalId, principalId));
      return rows.filter((r) => r.dedupKey?.startsWith(`house-alarm:${houseId}:`)).length;
    }

    it('takes a sensor a sync adds, a new name and room, and keeps watching a hidden one, without a restart', async () => {
      const svc = houseServiceFor(m.t.services);
      const attic = await seedSensor('Attic smoke detector', 'smoke', kitchenRoomId, sourceId);
      // What a sync does once it wrote the new sensor.
      await svc.refreshBurrow(TEST_BURROW_ID);
      await svc.alarm.pushSensorState(TEST_BURROW_ID, attic.devId, attic.capId, reading(true));
      expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.trigger).toMatchObject({
        capabilityId: attic.capId,
        sensorName: 'Attic smoke detector',
        roomName: 'Kitchen',
        safetyKind: 'smoke',
      });
      await svc.alarm.pushSensorState(TEST_BURROW_ID, attic.devId, attic.capId, reading(false));
      await backToDisarmed();

      // A sync renames the front door contact; the owner moves its device to the kitchen and hides it.
      await m.t.services.db
        .update(houseCapabilities)
        .set({ name: 'Porch door contact' })
        .where(eq(houseCapabilities.id, frontDoorCapId));
      const edited = await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: frontDoorDevId, roomId: kitchenRoomId, hidden: true },
        asOwner,
      );
      expect(edited.status).toBe('ok');
      try {
        await svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, reading(false));
        await m.t.services.pipeline.commit(houseDoor, doorAction('arm_home'), asOwner);
        await svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, reading(true));
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('pending');
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.trigger).toMatchObject({
          sensorName: 'Porch door contact',
          roomName: 'Kitchen',
        });
      } finally {
        await m.t.services.db
          .update(houseCapabilities)
          .set({ name: 'Front door contact' })
          .where(eq(houseCapabilities.id, frontDoorCapId));
        await m.t.services.pipeline.commit(
          houseDevicesSet,
          { deviceId: frontDoorDevId, roomId: hallwayRoomId, hidden: false },
          asOwner,
        );
        await svc.alarm.pushSensorState(TEST_BURROW_ID, frontDoorDevId, frontDoorCapId, reading(false));
        await backToDisarmed();
      }
    });

    it('reports a fire during a break-in alarm and sounds the sirens again after their five minutes', async () => {
      const svc = houseServiceFor(m.t.services);
      const alertsBefore = await alarmAlertsFor(IDS.mara);
      sirenCalls.length = 0;
      // The window reports closed (a sensor that hasn't reported since the alarm started is left out at arming).
      await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(false));
      try {
        await m.t.services.pipeline.commit(houseDoor, doorAction('arm_home'), asOwner);
        await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(true));
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
        const switchedOn = () =>
          sirenCalls.filter((c) => c.capabilityId === sirenCapId && c.command === 'turn_on');
        expect(switchedOn()).toHaveLength(1);

        // Six minutes on, the sirens' own five minutes are over; then the smoke detector goes off.
        const later = m.t.services.clock().getTime() + 6 * 60_000;
        const clock = vi.spyOn(m.t.services, 'clock').mockImplementation(() => new Date(later));
        try {
          await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
          await svc.alarm.flushBurrow(TEST_BURROW_ID);
        } finally {
          clock.mockRestore();
        }
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.trigger?.safetyKind).toBe('smoke');
        expect(switchedOn()).toHaveLength(2);
        expect(await alarmAlertsFor(IDS.mara)).toBe(alertsBefore + 2);
      } finally {
        await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(false));
        await backToDisarmed();
      }
    });

    it('never fires for a moisture sensor the owner left out, and checks what is left out', async () => {
      const svc = houseServiceFor(m.t.services);
      const rain = await seedSensor('Garden rain sensor', 'moisture', hallwayRoomId, sourceId);
      const sink = await seedSensor('Sink leak sensor', 'moisture', kitchenRoomId, sourceId);
      const row = await alarmRow();
      await expect(
        m.t.services.pipeline.commit(
          houseAlarmSet,
          {
            revision: row.revision,
            config: {
              ...row.config,
              safetySensors: { ...row.config.safetySensors, excludedSensorIds: [sirenCapId] },
            },
          },
          asOwner,
        ),
      ).rejects.toMatchObject({ extra: { details: { code: 'invalid_sensor' } } });

      await saveConfig((c) => ({
        ...c,
        safetySensors: { ...c.safetySensors, waterLeak: true, excludedSensorIds: [rain.capId] },
      }));
      try {
        await svc.alarm.pushSensorState(TEST_BURROW_ID, rain.devId, rain.capId, reading(true));
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('disarmed');
        await svc.alarm.pushSensorState(TEST_BURROW_ID, sink.devId, sink.capId, reading(true));
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.trigger).toMatchObject({
          capabilityId: sink.capId,
          safetyKind: 'water_leak',
        });
      } finally {
        await svc.alarm.pushSensorState(TEST_BURROW_ID, sink.devId, sink.capId, reading(false));
        await backToDisarmed();
        await saveConfig((c) => ({
          ...c,
          safetySensors: { ...c.safetySensors, waterLeak: false, excludedSensorIds: [] },
        }));
      }
    });

    it('keeps the sirens on when the settings are saved while the triggered state is still being stored', async () => {
      const svc = houseServiceFor(m.t.services);
      const pipeline = m.t.services.pipeline;
      const commit = pipeline.commit.bind(pipeline);
      let held = false;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const spy = vi.spyOn(pipeline, 'commit').mockImplementation((async (
        ...args: Parameters<typeof commit>
      ) => {
        const isTriggeredSave =
          commandName(args[0]) === 'house.alarm.persist_state' &&
          (args[1] as { runtime: { state: string } }).runtime.state === 'triggered';
        if (isTriggeredSave && !held) {
          held = true;
          await gate;
        }
        return commit(...args);
      }) as typeof pipeline.commit);
      // Tells when the settings' reload handed the engine the alarm's state.
      const sync = HouseAutomationEngine.prototype.syncCapabilities;
      let synced: () => void = () => undefined;
      const syncedOnce = new Promise<void>((resolve) => {
        synced = resolve;
      });
      const syncSpy = vi
        .spyOn(HouseAutomationEngine.prototype, 'syncCapabilities')
        .mockImplementation(function (this: HouseAutomationEngine, ...args: Parameters<typeof sync>) {
          sync.apply(this, args);
          synced();
        });
      sirenCalls.length = 0;
      try {
        const firing = svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
        await vi.waitFor(() => expect(held).toBe(true));
        expect((await alarmRow()).state).not.toBe('triggered');
        const saving = saveConfig((c) => ({ ...c, name: 'Home alarm' }));
        await syncedOnce;
        release();
        await Promise.all([firing, saving]);
        await svc.alarm.flushBurrow(TEST_BURROW_ID);
      } finally {
        release();
        spy.mockRestore();
        syncSpy.mockRestore();
      }
      expect(sirenCalls.filter((c) => c.command === 'turn_off')).toEqual([]);
      expect(sirenCalls).toContainEqual({
        deviceId: sirenDevId,
        capabilityId: sirenCapId,
        command: 'turn_on',
      });
      expect((await alarmRow()).sirenDeadlines.map((d) => d.capabilityId)).toEqual([sirenCapId]);

      await backToDisarmed();
      await saveConfig((c) => ({ ...c, name: 'House alarm' }));
    });

    it('names sensors that are not reporting when arming, also one on a source that is switched off', async () => {
      const svc = houseServiceFor(m.t.services);
      const now = m.t.services.clock();
      const shedSourceId = newId('houseSource');
      await m.t.services.db.insert(houseSources).values({
        id: shedSourceId,
        houseId,
        burrowId: TEST_BURROW_ID,
        engine: 'native',
        connectionId: null,
        name: 'Shed hub',
        readOnly: false,
        enabled: false,
        temperatureUnit: 'C',
        weatherEntityId: null,
        discoveredAreas: [],
        createdAt: now,
        updatedAt: now,
      });
      const shed = await seedSensor('Shed door', 'door', hallwayRoomId, shedSourceId);
      await saveConfig((c) => ({
        ...c,
        sensors: [
          ...c.sensors,
          { deviceId: shed.devId, capabilityId: shed.capId, modes: ['armed_home'], instant: false },
        ],
      }));
      // The shed door last said closed, before its hub was switched off; that reading can't be trusted now.
      await svc.alarm.pushSensorState(TEST_BURROW_ID, shed.devId, shed.capId, reading(false));
      await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, NOT_REPORTING);
      try {
        const armed = await m.t.services.pipeline.commit(houseDoor, doorAction('arm_home'), asOwner);
        expect(armed.status).toBe('ok');
        if (armed.status !== 'ok') return;
        expect(armed.result.bypassedSensors?.map((b) => [b.name, b.reason]).sort()).toEqual([
          ['Kitchen window contact', 'offline'],
          ['Shed door', 'offline'],
        ]);
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('armed_home');
      } finally {
        await svc.alarm.pushSensorState(TEST_BURROW_ID, windowDevId, windowCapId, reading(false));
        await backToDisarmed();
        await saveConfig((c) => ({ ...c, sensors: c.sensors.filter((x) => x.capabilityId !== shed.capId) }));
      }
    });

    it('sends a fired-alarm alert that failed once more, and logs it without names', async () => {
      const svc = houseServiceFor(m.t.services);
      svc.alarm.stopBurrow(TEST_BURROW_ID);
      let failuresLeft = 1;
      const sent: string[] = [];
      const manager = new HouseAlarmManager(m.t.services, {
        engineFor: () => null,
        onStateUpdated: () => undefined,
        sirenExecutor: async () => ({ outcome: 'done' }),
        alertRetryMs: 5,
        sendAlert: async (_services, _burrowId, alert) => {
          if (failuresLeft > 0) {
            failuresLeft--;
            throw Object.assign(new Error(`could not insert for ${alert.trigger.sensorName}`), {
              code: '57P01',
            });
          }
          sent.push(alert.trigger.sensorName);
          return { recipientIds: [], stillFollowUp: false };
        },
      });
      const warn = vi.spyOn(m.t.services.log, 'warn');
      const logged = (msg: string) => warn.mock.calls.filter((c) => c[1] === msg);
      try {
        await manager.startBurrow(TEST_BURROW_ID);
        await manager.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
        await manager.flushBurrow(TEST_BURROW_ID);
        expect(sent).toEqual(['Kitchen smoke']);
        expect(logged('house alarm alert failed, sending it once more')).toHaveLength(1);
        expect(JSON.stringify(logged('house alarm alert failed, sending it once more'))).not.toContain(
          'Kitchen smoke',
        );

        // Failing twice: given up, and said so.
        failuresLeft = 2;
        await manager.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(false));
        await manager.applyDoorCommand(TEST_BURROW_ID, 'disarm', {
          kind: 'person',
          principalId: IDS.mara,
          name: null,
        });
        await manager.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
        await manager.flushBurrow(TEST_BURROW_ID);
        expect(sent).toEqual(['Kitchen smoke']);
        expect(logged('house alarm alert not sent')).toHaveLength(1);
        expect(logged('house alarm alert not sent')[0]?.[0]).toMatchObject({
          houseId,
          attempt: 2,
          err: 'Error:57P01',
        });
      } finally {
        warn.mockRestore();
        await manager.flushBurrow(TEST_BURROW_ID);
        manager.close();
        await m.t.services.db
          .update(houseAlarms)
          .set({
            state: 'disarmed',
            previousArmedMode: null,
            deadlineAt: null,
            sirenDeadlines: [],
            activeSensorIds: [],
          })
          .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
        await svc.alarm.startBurrow(TEST_BURROW_ID);
      }
    });

    it('tries again by itself when the alarm fails to load, and at its first reading', async () => {
      const svc = houseServiceFor(m.t.services);
      svc.alarm.stopBurrow(TEST_BURROW_ID);
      const scheduled: Array<{ ms: number; fn: () => void; cancelled: boolean }> = [];
      let loadFails = true;
      const manager = new HouseAlarmManager(m.t.services, {
        engineFor: () => {
          if (loadFails) throw new Error('bridge not ready');
          return null;
        },
        onStateUpdated: () => undefined,
        sirenExecutor: async () => ({ outcome: 'done' }),
        sendAlert: async () => ({ recipientIds: [], stillFollowUp: false }),
        timers: {
          setTimeout: (fn, ms) => {
            const entry = { ms, fn, cancelled: false };
            scheduled.push(entry);
            return {
              cancel: () => {
                entry.cancelled = true;
              },
            };
          },
        },
      });
      try {
        expect(await manager.startBurrow(TEST_BURROW_ID)).toBeNull();
        expect(manager.loadFailedFor(TEST_BURROW_ID)).toBe(true);
        expect(scheduled.map((t) => t.ms)).toEqual([5_000]);

        // The timer's try fails too: the next wait is longer.
        scheduled[0]?.fn();
        await vi.waitFor(() => expect(scheduled.map((t) => t.ms)).toEqual([5_000, 10_000]));

        // The bridge is ready. A reading during the wait starts nothing; once the wait is over (the timer runs
        // late), the house's next reading starts the alarm and is judged by it.
        loadFails = false;
        await manager.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(false));
        expect(manager.loadFailedFor(TEST_BURROW_ID)).toBe(true);
        const later = new Date(m.t.services.clock().getTime() + 11_000);
        const clock = vi.spyOn(m.t.services, 'clock').mockImplementation(() => later);
        try {
          await manager.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
        } finally {
          clock.mockRestore();
        }
        expect(manager.loadFailedFor(TEST_BURROW_ID)).toBe(false);
        expect(scheduled[1]?.cancelled).toBe(true);
        expect(manager.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');
      } finally {
        await manager.flushBurrow(TEST_BURROW_ID);
        manager.close();
        await m.t.services.db
          .update(houseAlarms)
          .set({
            state: 'disarmed',
            previousArmedMode: null,
            deadlineAt: null,
            sirenDeadlines: [],
            activeSensorIds: [],
          })
          .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
        await svc.alarm.startBurrow(TEST_BURROW_ID);
        await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(false));
      }
    });
  });

  describe('review round 3', () => {
    it('starts the alarm of a house whose refresh fails at startup', async () => {
      const svc = houseServiceFor(m.t.services);
      svc.alarm.stopBurrow(TEST_BURROW_ID);
      const refresh = vi.spyOn(svc, 'refreshBurrow').mockRejectedValueOnce(new Error('bridge down'));
      try {
        await attachHouseAtStartup(m.t.services, TEST_BURROW_ID);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('disarmed');
      } finally {
        refresh.mockRestore();
        if (!svc.alarm.runtimeStateFor(TEST_BURROW_ID)) await svc.alarm.startBurrow(TEST_BURROW_ID);
      }
    });

    it('starts an alarm that isn’t running when the house refreshes, and keeps trying when that read fails', async () => {
      const svc = houseServiceFor(m.t.services);
      svc.alarm.stopBurrow(TEST_BURROW_ID);
      const select = vi.spyOn(m.t.services.db, 'select').mockImplementationOnce(() => {
        throw new Error('database hiccup');
      });
      try {
        await svc.alarm.reloadBurrow(TEST_BURROW_ID);
        expect(select).toHaveBeenCalled();
        // The failed start waits to try again, instead of leaving the alarm off until the next restart.
        expect(svc.alarm.loadFailedFor(TEST_BURROW_ID)).toBe(true);
      } finally {
        select.mockRestore();
      }
      await svc.alarm.reloadBurrow(TEST_BURROW_ID);
      expect(svc.alarm.loadFailedFor(TEST_BURROW_ID)).toBe(false);
      expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('disarmed');
    });

    it('lets a newer reload win over an older one that is still reading', async () => {
      const svc = houseServiceFor(m.t.services);
      const before = await alarmRow();
      const db = m.t.services.db;
      const realSelect = db.select.bind(db);
      let alarmReads = 0;
      let releaseFirst!: () => void;
      const firstHeld = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      // The first reload reads the old settings, then waits before it applies them.
      const select = vi.spyOn(db, 'select').mockImplementation(((...args: Parameters<typeof db.select>) => {
        const builder = realSelect(...args);
        return {
          from: (table: typeof houseAlarms) => {
            const query = builder.from(table);
            if (table !== houseAlarms) return query;
            return {
              where: async (cond: Parameters<typeof query.where>[0]) => {
                const rows = await query.where(cond);
                alarmReads += 1;
                if (alarmReads === 1) await firstHeld;
                return rows;
              },
            };
          },
        };
      }) as never);
      try {
        const older = svc.alarm.reloadBurrow(TEST_BURROW_ID);
        await vi.waitFor(() => expect(alarmReads).toBe(1));
        await db
          .update(houseAlarms)
          .set({ config: { ...before.config, name: 'Night watch' } })
          .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
        const newer = svc.alarm.reloadBurrow(TEST_BURROW_ID);
        // Time for a reload that doesn't wait its turn to read and apply the new settings first.
        await Promise.race([newer, new Promise((resolve) => setTimeout(resolve, 300))]);
        releaseFirst();
        await Promise.all([older, newer]);
        expect(svc.alarm.configFor(TEST_BURROW_ID)?.name).toBe('Night watch');
      } finally {
        releaseFirst();
        select.mockRestore();
        await db
          .update(houseAlarms)
          .set({ config: before.config })
          .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
        await svc.alarm.reloadBurrow(TEST_BURROW_ID);
      }
    });

    it('saves the settings when a chosen or left-out sensor or a siren was removed since', async () => {
      const shed = await seedSensor('Shed door', 'door', kitchenRoomId, sourceId);
      const rain = await seedSensor('Garden rain sensor', 'moisture', kitchenRoomId, sourceId);
      const pump = await seedSensor('Sump pump float', 'opening', kitchenRoomId, sourceId);
      await saveConfig((config) => ({
        ...config,
        sensors: [
          ...config.sensors,
          { deviceId: shed.devId, capabilityId: shed.capId, modes: ['armed_away'], instant: false },
        ],
        safetySensors: {
          ...config.safetySensors,
          extraSensorIds: [...config.safetySensors.extraSensorIds, pump.capId],
          excludedSensorIds: [...config.safetySensors.excludedSensorIds, rain.capId],
        },
      }));
      const stale = (await alarmRow()).config;
      const goneSiren = {
        deviceId: newId('houseDevice'),
        capabilityId: newId('houseCapability'),
        durationSeconds: 60,
      };

      // A sync takes the three devices away; the settings screen still holds them (and a siren long gone).
      for (const gone of [shed, rain, pump]) {
        await m.t.services.db.delete(houseCapabilities).where(eq(houseCapabilities.id, gone.capId));
        await m.t.services.db.delete(houseDevices).where(eq(houseDevices.id, gone.devId));
      }
      await saveConfig(() => ({ ...stale, name: 'Alarm', sirens: [...stale.sirens, goneSiren] }));

      const saved = (await alarmRow()).config;
      const goneIds = [shed.capId, rain.capId, pump.capId, goneSiren.capabilityId];
      expect(
        [
          ...saved.sensors.map((s) => s.capabilityId),
          ...saved.sirens.map((s) => s.capabilityId),
          ...saved.safetySensors.extraSensorIds,
          ...saved.safetySensors.excludedSensorIds,
        ].filter((id) => goneIds.includes(id)),
      ).toEqual([]);
      expect(saved.sensors).toHaveLength(stale.sensors.length - 1);
      expect(saved.sirens).toEqual(stale.sirens);
    });
  });

  // Last: it removes the test house.
  it('switches the sirens off before the house is removed and records it', async () => {
    const svc = houseServiceFor(m.t.services);
    // House removal is refused while native devices exist; these stand in for bridged ones.
    await m.t.services.db
      .update(houseDevices)
      .set({ engine: 'homeassistant' })
      .where(eq(houseDevices.houseId, houseId));
    await svc.alarm.pushSensorState(TEST_BURROW_ID, smokeDevId, smokeCapId, reading(true));
    await svc.alarm.flushBurrow(TEST_BURROW_ID);
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)?.state).toBe('triggered');

    sirenCalls.length = 0;
    const removed = await m.t.services.pipeline.commit(houseRemove, { name: 'Test House' }, asOwner);
    expect(removed.status).toBe('ok');
    expect(sirenCalls).toContainEqual({
      deviceId: sirenDevId,
      capabilityId: sirenCapId,
      command: 'turn_off',
    });

    const [silenced] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.alarm_sirens_silenced')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    // Every siren in the house is switched off, also one the alarm no longer lists.
    expect(silenced?.payload).toMatchObject({
      removed: 'house',
      sirens: expect.arrayContaining([
        expect.objectContaining({ capabilityId: sirenCapId, outcome: 'done' }),
      ]),
    });
    const left = await m.t.services.db
      .select()
      .from(houseAlarms)
      .where(eq(houseAlarms.burrowId, TEST_BURROW_ID));
    expect(left).toEqual([]);
    expect(svc.alarm.runtimeStateFor(TEST_BURROW_ID)).toBeNull();
  });
});
