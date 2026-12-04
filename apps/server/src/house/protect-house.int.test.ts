/**
 * End-to-end Postgres integration tests for UniFi Protect inside Whombat House:
 * - Live Protect contact state changes (via WebSocket event stream and after reconnect reconciliation)
 *   trip an armed Whombat alarm and start a House automation.
 * - Doorbell rings fire a House automation once per Protect event id (deduped across add/update).
 * - Smart detections fire a House automation once per `(eventId, kind)`.
 * - Leak sensors (`mountType === 'leak'`) show in House, read the leak flag (never `opened`), and drive
 *   `house.leak` alerts.
 * - Home Assistant's `unifiprotect` devices move onto the Protect engine through the 4-step moving flow
 *   (`prepare`, `switch`, `check`, `confirm`, plus `rollback`), preserving Whombat device/capability ids,
 *   room placement, For you pins, and `origin_ha_*` history metadata, while gating Protect offers and
 *   `smart_detection` `nameKey` behind `HOUSE_PROTECT_MINOR`.
 *
 * Needs Postgres: exercises real `house_sources`, `house_devices`, `house_capabilities`, `house_alarms`,
 * `house_automations`, `house_moves`, `house_bridge_hidden`, `house_for_you`, and `automation_runs` writes
 * through the server's commit pipeline.
 */
import type { AutomationDefinitionInput } from '@whombat/core';
import { HOUSE_PROTECT_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BurrowAccess } from '../auth/request';
import {
  automationRuns,
  houseAlarms,
  houseBridgeHidden,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseGroups,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import type { ProtectSnapshot } from '../things/kinds/home/protect';
import {
  emitProtectStreamConnected,
  emitProtectStreamEvent,
  parseProtectStreamEvent,
} from '../things/kinds/home/protect-events';
import { houseAlarmSet } from './alarm-commands';
import { syncHouseAlertsPass } from './alerts';
import { HouseAutomationsService } from './automations-service';
import { houseDoor } from './commands-actions';
import { bindHouseService, closeHouseService, syncHouseSource } from './index';
import {
  checkHouseMove,
  confirmHouseMove,
  listHouseMoves,
  prepareHouseMove,
  readHouseMoveMatches,
  readHouseMovePreview,
  rollbackHouseMove,
  setHouseMoveGatesForTest,
  switchHouseMove,
} from './moving';
import { readHouseDevice } from './reads';
import { HouseService, setHouseServiceForTest } from './service';
import { loadHouseSnapshot } from './snapshot';

const w = useAutomationWorld();
const db = () => w.services.db;

const HOUSE_ID = 'hse_protect_int';
const GROUP_ID = 'hgp_protect_int';
const HALL_ROOM_ID = 'hrm_protect_hall';
const PROTECT_SRC_ID = 'hsr_protect_int';
const HA_SRC_ID = 'hsr_ha_protect_int';
const CAM_MAC = '74:ac:b9:11:22:33';
const NVR_ID = 'nvr_protect_01';
const CAM_ID = 'cam_front_door_01';
const DOOR_SENS_ID = '65b1234500a1b2c3d4e5f601';
const LEAK_SENS_ID = '65b1234500a1b2c3d4e5f602';
const LIGHT_ID = 'light_driveway_01';

let protectConnId = '';
let haConnId = '';
let ownerAccess: BurrowAccess;
let houseSvc: HouseService;
let automationsSvc: HouseAutomationsService;

let protectSnap: ProtectSnapshot;

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value == null) throw new Error(`Expected ${label}`);
  return value;
}

function mustEvent(msg: unknown) {
  const parsed = parseProtectStreamEvent(msg);
  if (!parsed) throw new Error(`Expected Protect stream event for ${JSON.stringify(msg)}`);
  return parsed;
}

function houseDef(program: unknown): AutomationDefinitionInput {
  return {
    version: 1,
    conversationId: IDS.general,
    triggers: [],
    steps: [],
    house: program,
  } as unknown as AutomationDefinitionInput;
}

async function runCountOf(automationId: string): Promise<number> {
  const rows = await db()
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(eq(automationRuns.automationId, automationId));
  return rows.length;
}

describe('UniFi Protect inside Whombat House', () => {
  beforeAll(async () => {
    const at = w.now();
    protectConnId = await insertConnection(w.services, {
      burrowId: w.burrowId,
      catalogId: 'unifi_protect',
      connectedById: IDS.mara,
      label: 'UniFi Protect',
      fields: { url: 'https://protect.example.com/proxy/protect/integration' },
      secret: 'test-protect-key',
    });
    haConnId = await insertConnection(w.services, {
      burrowId: w.burrowId,
      catalogId: 'homeassistant',
      connectedById: IDS.mara,
      label: 'Home Assistant',
      fields: { url: 'http://homeassistant.example.com:8123' },
      secret: 'test-ha-token',
    });

    const ownerPrincipal = await loadPrincipalRow(db(), IDS.mara);
    if (!ownerPrincipal) throw new Error('missing owner principal');
    ownerAccess = {
      burrow: { id: w.burrowId, slug: 'burrow-hq', name: 'Burrow HQ' },
      principal: ownerPrincipal,
    } as unknown as BurrowAccess;

    protectSnap = {
      readAt: at,
      version: '7.3.70',
      nvrId: NVR_ID,
      nvrName: 'UNVR Pro',
      arm: null,
      profiles: 0,
      cameras: [
        {
          id: CAM_ID,
          name: 'Front Doorbell',
          state: 'CONNECTED',
          doorbell: true,
          mac: CAM_MAC,
          smartDetectTypes: ['person', 'vehicle', 'package'],
          motionDetected: false,
          lastRingAt: new Date(at.getTime() - 3_600_000),
        },
      ],
      sensors: [
        {
          id: DOOR_SENS_ID,
          name: 'Side Door',
          state: 'CONNECTED',
          mountType: 'door',
          opened: false,
          lowBattery: false,
          motionDetected: false,
        },
        {
          id: LEAK_SENS_ID,
          name: 'Utility Leak',
          state: 'CONNECTED',
          mountType: 'leak',
          opened: true,
          leakDetected: false,
          lowBattery: false,
        },
      ],
      lights: [
        {
          id: LIGHT_ID,
          name: 'Driveway Floodlight',
          state: 'CONNECTED',
          on: false,
          motionDetected: false,
        },
      ],
    };

    houseSvc = new HouseService(w.services, {
      protectReader: async () => protectSnap,
      protectStillFetcher: async () => null,
    });
    setHouseServiceForTest(w.services, houseSvc);
    bindHouseService(w.services);
    setHouseMoveGatesForTest(w.services, { houseAutomationsReady: true, appleHomeBridgeReady: true });

    await db().insert(houses).values({
      id: HOUSE_ID,
      burrowId: w.burrowId,
      name: 'Home',
      createdAt: at,
      updatedAt: at,
    });
    await db().insert(houseGroups).values({
      id: GROUP_ID,
      houseId: HOUSE_ID,
      name: 'Ground floor',
      createdAt: at,
      updatedAt: at,
    });
    await db().insert(houseRooms).values({
      id: HALL_ROOM_ID,
      houseId: HOUSE_ID,
      groupId: GROUP_ID,
      name: 'Hallway',
      createdAt: at,
      updatedAt: at,
    });
    await db()
      .insert(houseSources)
      .values([
        {
          id: PROTECT_SRC_ID,
          houseId: HOUSE_ID,
          burrowId: w.burrowId,
          engine: 'protect',
          connectionId: protectConnId,
          name: 'UniFi Protect',
          readOnly: true,
          enabled: true,
          createdAt: at,
          updatedAt: at,
        },
        {
          id: HA_SRC_ID,
          houseId: HOUSE_ID,
          burrowId: w.burrowId,
          engine: 'homeassistant',
          connectionId: haConnId,
          name: 'Home Assistant',
          readOnly: false,
          enabled: true,
          createdAt: at,
          updatedAt: at,
        },
      ]);

    await syncHouseSource(w.services, PROTECT_SRC_ID);
    await houseSvc.refreshBurrow(w.burrowId);
    await houseSvc.protect.refresh(PROTECT_SRC_ID, protectConnId, { force: true });

    automationsSvc = new HouseAutomationsService(w.services, {
      firstSweep: 'period',
      sweepMs: 3_600_000,
    });
    automationsSvc.start();
  });

  afterAll(() => {
    automationsSvc?.close();
    closeHouseService(w.services);
  });

  it('trips an armed Whombat alarm and starts a House automation on Protect contact changes, live and after reconnect', async () => {
    const [doorDevRow] = await db()
      .select()
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.sourceId, PROTECT_SRC_ID),
          eq(houseDevices.externalId, `protect:sensor:${DOOR_SENS_ID}`),
        ),
      );
    const [doorCapRow] = await db()
      .select()
      .from(houseCapabilities)
      .where(
        and(
          eq(houseCapabilities.sourceId, PROTECT_SRC_ID),
          eq(houseCapabilities.externalId, `protect:sensor:${DOOR_SENS_ID}:state`),
        ),
      );
    const doorDev = must(doorDevRow, 'door device');
    const doorCap = must(doorCapRow, 'door capability');

    // Configure Whombat's own alarm with the Protect door sensor (instant trigger, 0s entry/exit delay).
    const alarmRes = await w.services.pipeline.commit(
      houseAlarmSet,
      {
        revision: 0,
        config: {
          enabled: true,
          name: 'House alarm',
          sensors: [
            {
              deviceId: doorDev.id,
              capabilityId: doorCap.id,
              modes: ['armed_away'],
              instant: true,
            },
          ],
          exitDelaySeconds: { armed_home: 0, armed_away: 0, armed_night: 0 },
          entryDelaySeconds: { armed_home: 0, armed_away: 0, armed_night: 0 },
          triggerDurationSeconds: 300,
          disarmAfterTrigger: false,
          sirens: [],
          notifyPrincipalIds: null,
          safetySensors: {
            smoke: false,
            carbonMonoxide: false,
            waterLeak: false,
            extraSensorIds: [],
            excludedSensorIds: [],
          },
        },
      },
      { burrowId: w.burrowId, actorId: IDS.mara },
    );
    expect(alarmRes.status).toBe('ok');
    await houseSvc.refreshBurrow(w.burrowId);

    const [alarmRowRaw] = await db().select().from(houseAlarms).where(eq(houseAlarms.houseId, HOUSE_ID));
    const alarmRow = must(alarmRowRaw, 'alarm row');

    // Arm the house via commit-then-act `house.door`.
    const armOut = await w.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmRow.deviceId,
        capabilityId: alarmRow.capabilityId,
        action: { kind: 'door', command: 'arm_away' },
      },
      { burrowId: w.burrowId, actorId: IDS.mara },
    );
    expect(armOut.status).toBe('ok');
    await vi.waitFor(async () => {
      const [row] = await db()
        .select({ state: houseAlarms.state })
        .from(houseAlarms)
        .where(eq(houseAlarms.houseId, HOUSE_ID));
      expect(row?.state).toBe('armed_away');
    });

    // Publish a House automation that triggers whenever the Protect door sensor becomes open.
    const contactAutoId = await w.publish(
      houseDef({
        revision: 1,
        triggers: [{ kind: 'state', deviceId: doorDev.id, capabilityId: doorCap.id, to: 'open' }],
        steps: [{ kind: 'notify', message: 'Side door opened.' }],
      }),
      { name: 'Side door opened' },
    );
    await automationsSvc.idle();

    // 1. Live WebSocket one-moment `sensorOpened` event (`end === start`) trips the armed alarm AND runs the House automation.
    const baselineReadAt = protectSnap.readAt;
    const liveOpenAt = new Date(baselineReadAt.getTime() + 10_000);
    w.advance(10_000);
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_side_door_open_1',
          modelKey: 'event',
          type: 'sensorOpened',
          start: liveOpenAt.getTime(),
          end: liveOpenAt.getTime(),
          device: DOOR_SENS_ID,
        },
      }),
    );

    await vi.waitFor(async () => {
      const [row] = await db()
        .select({ state: houseAlarms.state, triggerInfo: houseAlarms.triggerInfo })
        .from(houseAlarms)
        .where(eq(houseAlarms.houseId, HOUSE_ID));
      expect(row?.state).toBe('triggered');
      expect(row?.triggerInfo?.deviceId).toBe(doorDev.id);
    });

    await vi.waitFor(async () => {
      expect(await runCountOf(contactAutoId)).toBe(1);
    });

    // A cached poll whose `readAt` is BEFORE the live event (still reporting closed) must NOT roll back the open
    // door or cause the "door opened" automation to fire a second time when a fresh open poll follows.
    w.advance(5_000);
    protectSnap = {
      ...protectSnap,
      readAt: new Date(liveOpenAt.getTime() - 2_000),
      sensors: (protectSnap.sensors ?? []).map((s) => (s.id === DOOR_SENS_ID ? { ...s, opened: false } : s)),
    };
    await houseSvc.protect.refresh(PROTECT_SRC_ID, protectConnId, { force: true });
    expect(
      houseSvc.protect.stateOf(PROTECT_SRC_ID, { externalId: `protect:sensor:${DOOR_SENS_ID}:state` })?.state,
    ).toMatchObject({ on: true, contactOpen: true });

    w.advance(5_000);
    protectSnap = {
      ...protectSnap,
      readAt: w.now(),
      sensors: (protectSnap.sensors ?? []).map((s) => (s.id === DOOR_SENS_ID ? { ...s, opened: true } : s)),
    };
    await houseSvc.protect.refresh(PROTECT_SRC_ID, protectConnId, { force: true });
    await automationsSvc.idle();
    expect(await runCountOf(contactAutoId)).toBe(1);

    // 2. Disarm, close door, re-arm, then simulate a disconnect + missed open reconciled on reconnect.
    await w.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmRow.deviceId,
        capabilityId: alarmRow.capabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
      { burrowId: w.burrowId, actorId: IDS.mara },
    );
    w.advance(5_000);
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_side_door_close_1',
          modelKey: 'event',
          type: 'sensorClosed',
          start: w.now().getTime(),
          end: w.now().getTime(),
          device: DOOR_SENS_ID,
        },
      }),
    );
    await automationsSvc.idle();

    await w.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmRow.deviceId,
        capabilityId: alarmRow.capabilityId,
        action: { kind: 'door', command: 'arm_away' },
      },
      { burrowId: w.burrowId, actorId: IDS.mara },
    );
    await vi.waitFor(async () => {
      const [row] = await db()
        .select({ state: houseAlarms.state })
        .from(houseAlarms)
        .where(eq(houseAlarms.houseId, HOUSE_ID));
      expect(row?.state).toBe('armed_away');
    });

    // Door opened while WebSocket was down; snapshot reflects `opened: true` when reconnect fires.
    w.advance(10_000);
    protectSnap = {
      ...protectSnap,
      readAt: w.now(),
      sensors: (protectSnap.sensors ?? []).map((s) => (s.id === DOOR_SENS_ID ? { ...s, opened: true } : s)),
    };
    emitProtectStreamConnected(w.services, protectConnId, { reconnect: true });

    await vi.waitFor(async () => {
      const [row] = await db()
        .select({ state: houseAlarms.state })
        .from(houseAlarms)
        .where(eq(houseAlarms.houseId, HOUSE_ID));
      expect(row?.state).toBe('triggered');
    });

    await vi.waitFor(async () => {
      expect(await runCountOf(contactAutoId)).toBe(2);
    });

    // Clean up alarm back to disarmed for subsequent tests.
    await w.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarmRow.deviceId,
        capabilityId: alarmRow.capabilityId,
        action: { kind: 'door', command: 'disarm' },
      },
      { burrowId: w.burrowId, actorId: IDS.mara },
    );
  });

  it('fires a House automation once per Protect event id for doorbell rings and once per (eventId, kind) for smart detections', async () => {
    const [camDevRow] = await db()
      .select()
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.sourceId, PROTECT_SRC_ID),
          eq(houseDevices.externalId, `protect:camera:${CAM_ID}`),
        ),
      );
    const camDev = must(camDevRow, 'camera device');
    const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, camDev.id));
    const ringCap = must(
      caps.find((c) => c.externalId === `protect:camera:${CAM_ID}:ring`),
      'ring capability',
    );
    const detCap = must(
      caps.find((c) => c.externalId === `protect:camera:${CAM_ID}:detection`),
      'detection capability',
    );

    const ringAutoId = await w.publish(
      houseDef({
        revision: 1,
        triggers: [{ kind: 'event', deviceId: camDev.id, capabilityId: ringCap.id, eventKind: 'press' }],
        steps: [{ kind: 'notify', message: 'Someone rang the doorbell.' }],
      }),
      { name: 'Doorbell ring notice' },
    );
    const personAutoId = await w.publish(
      houseDef({
        revision: 1,
        triggers: [{ kind: 'event', deviceId: camDev.id, capabilityId: detCap.id, eventKind: 'person' }],
        steps: [{ kind: 'notify', message: 'Person at the front door.' }],
      }),
      { name: 'Person seen notice' },
    );
    const vehicleAutoId = await w.publish(
      houseDef({
        revision: 1,
        triggers: [{ kind: 'event', deviceId: camDev.id, capabilityId: detCap.id, eventKind: 'vehicle' }],
        steps: [{ kind: 'notify', message: 'Vehicle at the front door.' }],
      }),
      { name: 'Vehicle seen notice' },
    );
    await automationsSvc.idle();

    const nowMs = w.now().getTime();
    // Duplicate add + update for the same ring event id -> fires exactly once.
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_ring_dedupe_1',
          modelKey: 'event',
          type: 'ring',
          start: nowMs,
          end: null,
          device: CAM_ID,
        },
      }),
    );
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'update',
        item: {
          id: 'evt_ring_dedupe_1',
          modelKey: 'event',
          type: 'ring',
          start: nowMs,
          end: nowMs + 1000,
          device: CAM_ID,
        },
      }),
    );
    await automationsSvc.idle();
    await vi.waitFor(async () => {
      expect(await runCountOf(ringAutoId)).toBe(1);
    });

    // Smart detection add(['person']), then update(['person', 'vehicle']), then update(end) -> 1 person, 1 vehicle.
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_smart_dedupe_1',
          modelKey: 'event',
          type: 'smartDetectZone',
          start: nowMs,
          end: null,
          device: CAM_ID,
          smartDetectTypes: ['person'],
        },
      }),
    );
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'update',
        item: {
          id: 'evt_smart_dedupe_1',
          modelKey: 'event',
          type: 'smartDetectZone',
          start: nowMs,
          end: null,
          device: CAM_ID,
          smartDetectTypes: ['person', 'vehicle'],
        },
      }),
    );
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'update',
        item: {
          id: 'evt_smart_dedupe_1',
          modelKey: 'event',
          type: 'smartDetectZone',
          start: nowMs,
          end: nowMs + 2000,
          device: CAM_ID,
          smartDetectTypes: ['person', 'vehicle'],
        },
      }),
    );
    await automationsSvc.idle();
    await vi.waitFor(async () => {
      expect(await runCountOf(personAutoId)).toBe(1);
      expect(await runCountOf(vehicleAutoId)).toBe(1);
    });
  });

  it('shows leak sensors reading the leak flag (never opened) and opens house.leak when wet', async () => {
    const [leakCap] = await db()
      .select()
      .from(houseCapabilities)
      .where(
        and(
          eq(houseCapabilities.sourceId, PROTECT_SRC_ID),
          eq(houseCapabilities.externalId, `protect:sensor:${LEAK_SENS_ID}:state`),
        ),
      );
    expect(leakCap?.meta.deviceClass).toBe('moisture');
    expect(leakCap?.meta.nameKey).toBe('water_leak');

    // Sensor has `opened: true, leakDetected: false` -> dry, no leak alert.
    const snapDry = must(await loadHouseSnapshot(w.services, w.burrowId, { includeAlerts: false }));
    const dryRes = await syncHouseAlertsPass(w.services, w.burrowId, snapDry);
    expect(dryRes.openedCount).toBe(0);

    // Live one-moment leak event (`end === start`) still flips leak sensor wet -> opens `house.leak`.
    w.advance(5_000);
    emitProtectStreamEvent(
      w.services,
      protectConnId,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_leak_wet_1',
          modelKey: 'event',
          type: 'sensorWaterLeak',
          start: w.now().getTime(),
          end: w.now().getTime(),
          device: LEAK_SENS_ID,
        },
      }),
    );
    const snapWet = must(await loadHouseSnapshot(w.services, w.burrowId, { includeAlerts: false }));
    const wetRes = await syncHouseAlertsPass(w.services, w.burrowId, snapWet);
    expect(wetRes.openedCount).toBe(1);

    // Clearing via a subsequent dry poll resolves `house.leak`.
    w.advance(10_000);
    protectSnap = {
      ...protectSnap,
      readAt: w.now(),
      sensors: (protectSnap.sensors ?? []).map((s) =>
        s.id === LEAK_SENS_ID ? { ...s, leakDetected: false, leakDetectedAt: null } : s,
      ),
    };
    await houseSvc.protect.refresh(PROTECT_SRC_ID, protectConnId, { force: true });
    const snapCleared = must(await loadHouseSnapshot(w.services, w.burrowId, { includeAlerts: false }));
    const clearRes = await syncHouseAlertsPass(w.services, w.burrowId, snapCleared);
    expect(clearRes.resolvedCount).toBe(1);
  });

  it('moves Home Assistant Protect devices onto the Protect engine keeping ids, rooms, and pins, and gates older apps', async () => {
    const at = w.now();
    const haCamDevId = 'hdv_ha_prot_cam_01';
    const haCamCapId = 'hcp_ha_prot_cam_01';
    const haMotionCapId = 'hcp_ha_prot_mot_01';
    const haRebootCapId = 'hcp_ha_prot_btn_01';

    const haDoorDevId = 'hdv_ha_prot_door_01';
    const haDoorCapId = 'hcp_ha_prot_door_01';

    await db()
      .insert(houseDevices)
      .values([
        {
          id: haCamDevId,
          houseId: HOUSE_ID,
          sourceId: HA_SRC_ID,
          engine: 'homeassistant',
          placement: 'room',
          roomId: HALL_ROOM_ID,
          name: 'Front Doorbell',
          deviceClass: 'everyday',
          externalId: 'dev:ha_prot_cam_1',
          deviceExternalId: 'ha_prot_cam_1',
          haIdentifiers: [['unifiprotect', '74ACB9112233']],
          haConnections: [['mac', CAM_MAC]],
          createdAt: at,
          updatedAt: at,
        },
        {
          id: haDoorDevId,
          houseId: HOUSE_ID,
          sourceId: HA_SRC_ID,
          engine: 'homeassistant',
          placement: 'room',
          roomId: HALL_ROOM_ID,
          name: 'Side Door',
          deviceClass: 'door',
          externalId: 'dev:ha_prot_door_1',
          deviceExternalId: 'ha_prot_door_1',
          haIdentifiers: [['unifiprotect', `${NVR_ID}_${DOOR_SENS_ID}`]],
          createdAt: at,
          updatedAt: at,
        },
      ]);
    await db()
      .insert(houseCapabilities)
      .values([
        {
          id: haCamCapId,
          houseId: HOUSE_ID,
          deviceId: haCamDevId,
          sourceId: HA_SRC_ID,
          kind: 'camera',
          name: 'Front Doorbell',
          externalId: 'reg_ha_prot_cam',
          deviceExternalId: 'ha_prot_cam_1',
          entityId: 'camera.front_doorbell',
          readOnly: true,
          meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
          position: 0,
          createdAt: at,
          updatedAt: at,
        },
        {
          id: haMotionCapId,
          houseId: HOUSE_ID,
          deviceId: haCamDevId,
          sourceId: HA_SRC_ID,
          kind: 'binary',
          name: 'Front Doorbell Motion',
          externalId: 'reg_ha_prot_mot',
          deviceExternalId: 'ha_prot_cam_1',
          entityId: 'binary_sensor.front_doorbell_motion',
          readOnly: true,
          meta: { deviceClass: 'motion', unit: null, min: null, max: null, step: null },
          position: 1,
          createdAt: at,
          updatedAt: at,
        },
        {
          id: haRebootCapId,
          houseId: HOUSE_ID,
          deviceId: haCamDevId,
          sourceId: HA_SRC_ID,
          kind: 'button',
          name: 'Reboot',
          externalId: 'reg_ha_prot_reboot',
          deviceExternalId: 'ha_prot_cam_1',
          entityId: 'button.front_doorbell_reboot',
          readOnly: false,
          meta: { deviceClass: 'restart', unit: null, min: null, max: null, step: null },
          position: 2,
          createdAt: at,
          updatedAt: at,
        },
        {
          id: haDoorCapId,
          houseId: HOUSE_ID,
          deviceId: haDoorDevId,
          sourceId: HA_SRC_ID,
          kind: 'binary',
          name: 'Side Door',
          externalId: 'reg_ha_prot_door',
          deviceExternalId: 'ha_prot_door_1',
          entityId: 'binary_sensor.side_door',
          readOnly: true,
          meta: { deviceClass: 'door', isContact: true, unit: null, min: null, max: null, step: null },
          position: 0,
          createdAt: at,
          updatedAt: at,
        },
      ]);
    await db()
      .insert(houseForYou)
      .values({
        houseId: HOUSE_ID,
        principalId: IDS.mara,
        tiles: [{ kind: 'device', deviceId: haCamDevId }],
        updatedAt: at,
      });

    // Older session (< HOUSE_PROTECT_MINOR): omits Protect move offer and leaves Protect devices unmatched.
    const olderMatches = await readHouseMoveMatches(w.services, ownerAccess, {}, HOUSE_PROTECT_MINOR - 1);
    expect(olderMatches.matches.find((m) => m.deviceId === haCamDevId)?.status).toBe('unmatched');
    const olderDetail = await readHouseDevice(
      w.services,
      ownerAccess,
      haCamDevId,
      {},
      HOUSE_PROTECT_MINOR - 1,
    );
    expect(olderDetail.moveOffer).toBeUndefined();

    // Older session also strips `smart_detection` `nameKey` from Protect camera detail.
    const [protectCamBeforeRow] = await db()
      .select()
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.sourceId, PROTECT_SRC_ID),
          eq(houseDevices.externalId, `protect:camera:${CAM_ID}`),
        ),
      );
    const protectCamBefore = must(protectCamBeforeRow, 'protect camera');
    const olderProtDetail = await readHouseDevice(
      w.services,
      ownerAccess,
      protectCamBefore.id,
      {},
      HOUSE_PROTECT_MINOR - 1,
    );
    const olderDetCap = olderProtDetail.allReadings.find((c) => c.meta.deviceClass === 'detection');
    expect(olderDetCap?.nameKey).toBeUndefined();
    expect(olderDetCap?.meta.nameKey).toBeUndefined();

    // Current session (HOUSE_PROTECT_MINOR): sees strict match and moveOffer with `unifi_protect`.
    const currentDetail = await readHouseDevice(w.services, ownerAccess, haCamDevId, {}, HOUSE_PROTECT_MINOR);
    expect(currentDetail.moveOffer).toMatchObject({
      haSourceId: HA_SRC_ID,
      nativeSourceId: PROTECT_SRC_ID,
      nativeIntegration: 'unifi_protect',
      nativeDeviceKey: `protect:camera:${CAM_ID}`,
      sharing: 'shared',
      scope: 'device',
    });

    const preview = await readHouseMovePreview(
      w.services,
      ownerAccess,
      { scope: 'device', haSourceId: HA_SRC_ID, nativeSourceId: PROTECT_SRC_ID, deviceId: haCamDevId },
      HOUSE_PROTECT_MINOR,
    );
    expect(preview.canProceed).toBe(true);
    expect(preview.blocks).toEqual([]);
    expect(preview.nativeIntegration).toBe('unifi_protect');
    expect(
      preview.devices[0]?.matchedCapabilities.map((m) => [m.haCapabilityId, m.nativeExternalId]),
    ).toEqual([
      [haCamCapId, `protect:camera:${CAM_ID}`],
      [haMotionCapId, `protect:camera:${CAM_ID}:motion`],
    ]);
    expect(preview.devices[0]?.unmatchedHaCapabilities.map((u) => u.capabilityId)).toEqual([haRebootCapId]);

    // Step 1: Prepare
    const prepared = await prepareHouseMove(
      w.services,
      ownerAccess,
      { scope: 'device', haSourceId: HA_SRC_ID, nativeSourceId: PROTECT_SRC_ID, deviceId: haCamDevId },
      HOUSE_PROTECT_MINOR,
    );
    expect(prepared.move.state).toBe('prepared');
    expect(prepared.move.nativeIntegration).toBe('unifi_protect');

    // Older session filters Protect move out of `house.move.list`.
    const olderList = await listHouseMoves(w.services, ownerAccess, {}, HOUSE_PROTECT_MINOR - 1);
    expect(olderList.moves.some((m) => m.id === prepared.move.id)).toBe(false);

    // Step 2: Switch
    const switched = await switchHouseMove(w.services, ownerAccess, prepared.move.id, HOUSE_PROTECT_MINOR);
    expect(switched.move.state).toBe('switched');

    // Verify Whombat device id, room, pin, engine, exact Protect externalIds, origin_ha_*, and deduped copy.
    const [movedDev] = await db().select().from(houseDevices).where(eq(houseDevices.id, haCamDevId));
    expect(movedDev).toMatchObject({
      id: haCamDevId,
      sourceId: PROTECT_SRC_ID,
      engine: 'protect',
      roomId: HALL_ROOM_ID,
      placement: 'room',
      externalId: `protect:camera:${CAM_ID}`,
      deviceExternalId: `protect:camera:${CAM_ID}`,
      originHaSourceId: HA_SRC_ID,
      originHaDeviceId: 'ha_prot_cam_1',
    });
    expect(movedDev?.originHaEntityIds).toEqual(
      expect.arrayContaining(['camera.front_doorbell', 'binary_sensor.front_doorbell_motion']),
    );
    const movedCaps = await db()
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.deviceId, haCamDevId));
    expect(movedCaps.find((c) => c.id === haCamCapId)).toMatchObject({
      sourceId: PROTECT_SRC_ID,
      externalId: `protect:camera:${CAM_ID}`,
      originHaEntityId: 'camera.front_doorbell',
    });
    expect(movedCaps.find((c) => c.id === haMotionCapId)).toMatchObject({
      sourceId: PROTECT_SRC_ID,
      externalId: `protect:camera:${CAM_ID}:motion`,
      originHaEntityId: 'binary_sensor.front_doorbell_motion',
    });
    // Ring and detection were added onto the moved device.
    expect(movedCaps.some((c) => c.externalId === `protect:camera:${CAM_ID}:ring`)).toBe(true);
    expect(movedCaps.some((c) => c.externalId === `protect:camera:${CAM_ID}:detection`)).toBe(true);
    // Duplicate Protect camera row was absorbed (only one camera row remains).
    const allCamRows = await db()
      .select()
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.sourceId, PROTECT_SRC_ID),
          eq(houseDevices.externalId, `protect:camera:${CAM_ID}`),
        ),
      );
    expect(allCamRows).toHaveLength(1);
    expect(allCamRows[0]?.id).toBe(haCamDevId);
    // For you pin stays intact.
    const [pinRow] = await db()
      .select()
      .from(houseForYou)
      .where(and(eq(houseForYou.houseId, HOUSE_ID), eq(houseForYou.principalId, IDS.mara)));
    expect(pinRow?.tiles).toEqual([{ kind: 'device', deviceId: haCamDevId }]);

    // Step 3: Check
    const checked = await checkHouseMove(w.services, ownerAccess, prepared.move.id, HOUSE_PROTECT_MINOR);
    expect(checked.move.state).toBe('checked');
    expect(checked.move.checkResult?.nativeAnswering).toBe(true);
    expect(checked.move.checkResult?.devices[0]).toMatchObject({
      deviceId: haCamDevId,
      available: true,
      liveCapabilities: 2,
      totalCapabilities: 2,
    });

    // Step 4: Confirm
    const confirmed = await confirmHouseMove(w.services, ownerAccess, prepared.move.id, HOUSE_PROTECT_MINOR);
    expect(confirmed.move.state).toBe('confirmed');
    const hiddenRows = await db()
      .select()
      .from(houseBridgeHidden)
      .where(eq(houseBridgeHidden.moveId, prepared.move.id));
    expect(hiddenRows.length).toBeGreaterThan(0);
    expect(hiddenRows.every((h) => h.permanent)).toBe(true);

    // Rollback test on the second HA Protect device (`Side Door`, matched by `<nvrId>_<id>`).
    const prepDoor = await prepareHouseMove(
      w.services,
      ownerAccess,
      { scope: 'device', haSourceId: HA_SRC_ID, nativeSourceId: PROTECT_SRC_ID, deviceId: haDoorDevId },
      HOUSE_PROTECT_MINOR,
    );
    await switchHouseMove(w.services, ownerAccess, prepDoor.move.id, HOUSE_PROTECT_MINOR);
    const [switchedDoor] = await db().select().from(houseDevices).where(eq(houseDevices.id, haDoorDevId));
    expect(switchedDoor?.engine).toBe('protect');

    const rolledBack = await rollbackHouseMove(
      w.services,
      ownerAccess,
      prepDoor.move.id,
      HOUSE_PROTECT_MINOR,
    );
    expect(rolledBack.move.state).toBe('rolled_back');
    const [restoredDoor] = await db().select().from(houseDevices).where(eq(houseDevices.id, haDoorDevId));
    expect(restoredDoor).toMatchObject({
      id: haDoorDevId,
      sourceId: HA_SRC_ID,
      engine: 'homeassistant',
      roomId: HALL_ROOM_ID,
      originHaSourceId: null,
    });
    const [moveRow] = await db().select().from(houseMoves).where(eq(houseMoves.id, confirmed.move.id));
    expect(moveRow?.nativeIntegration).toBe('unifi_protect');
  });
});
