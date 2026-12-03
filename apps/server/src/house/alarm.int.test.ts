/**
 * Postgres integration tests for Whombat House alarm mode (milestone 7).
 *
 * Needs Postgres: exercises migration `0089_house_alarm`, `house_alarms` persistence and optimistic
 * revision checks through the commit pipeline, session protocol minor 52 gating (`house.alarm.get`,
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
  type HouseAlarmSettingsResponse,
  type HouseOverview,
  type HouseViewer,
  newId,
  type PushPayload,
  projectOverview,
} from '@whombat/core';
import { HOUSE_ALARM_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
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
import { houseAct, houseDoor } from './commands-actions';
import { bindHouseService, closeHouseService } from './index';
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
  svc.alarm.setTestHooks({
    sirenExecutor: async (req) => {
      sirenCalls.push({ deviceId: req.deviceId, capabilityId: req.capabilityId, command: req.command.kind });
      return { outcome: 'done' };
    },
  });
  svc.alarm.setStillFetcher(async (req) => {
    stillRequests.push({
      roomId: req.roomId,
      cameraDeviceId: req.cameraDeviceId,
      cameraCapabilityId: req.cameraCapabilityId,
    });
    return { mimeType: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff]) };
  });
});

afterAll(() => {
  closeHouseService(m.t.services);
});

describe('Whombat House alarm mode (Postgres integration)', () => {
  it('gates house.alarm.get/set at minor 52, validates sensors/sirens/recipients, enforces owner-only, and persists via commit pipeline', async () => {
    // Older app (minor 51) gets not_found for house.alarm.get.
    const olderOwner = await m.client(ownerIdentity, { minor: HOUSE_ALARM_MINOR - 1 });
    const oldRes = await olderOwner.request('house.alarm.get', { params: B });
    expect(oldRes.t).toBe('error');
    olderOwner.close();

    // Owner on minor 52 reads initial unconfigured alarm settings and candidate pickers.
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
      safetySensors: { smoke: true, carbonMonoxide: true, waterLeak: false, extraSensorIds: [] },
    };

    // Rejects unknown sensor, non-siren capability, and recipient without alerts permission.
    const badSensor = await owner.request('house.alarm.set', {
      params: B,
      body: {
        revision: 0,
        config: {
          ...validConfig,
          sensors: [
            {
              deviceId: frontDoorDevId,
              capabilityId: newId('houseCapability'),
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

    // Camera still hook was called for Hallway's paired camera!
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

  it('enforces member doors permissions and Dusty arm-only / never-disarm rules', async () => {
    // 1. Member WITHOUT doors cannot arm or disarm.
    await expect(
      m.t.services.pipeline.commit(
        houseDoor,
        {
          deviceId: alarmDeviceId,
          capabilityId: alarmCapabilityId,
          action: { kind: 'door', command: 'arm_home' },
        },
        { burrowId: TEST_BURROW_ID, actorId: memberNoDoorsId },
      ),
    ).rejects.toThrow();

    // 2. Member WITH doors can arm and disarm directly.
    const memberArm = await m.t.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'arm_home' },
      },
      { burrowId: TEST_BURROW_ID, actorId: memberDoorsId },
    );
    expect(memberArm.status).toBe('ok');
    if (memberArm.status === 'ok') expect(memberArm.result.outcome).toBe('done');

    const memberDisarm = await m.t.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmDeviceId,
        capabilityId: alarmCapabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
      { burrowId: TEST_BURROW_ID, actorId: memberDoorsId },
    );
    expect(memberDisarm.status).toBe('ok');
    if (memberDisarm.status === 'ok') expect(memberDisarm.result.outcome).toBe('done');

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

    // 5. Dusty in memberWithDoors's turn: tools ARE served and Dusty can arm on their behalf.
    const doorsTurn = await createDustyTurn(memberDoorsId);
    const doorsTools = (await mcpToolList(m.t.services, doorsTurn.agentId, doorsTurn.dispatchId)).map(
      (t) => t.name,
    );
    expect(doorsTools).toContain('house_alarm_status');
    expect(doorsTools).toContain('house_alarm_arm');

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
