import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import {
  PROTECT_cameras,
  PROTECT_info,
  PROTECT_lights,
  PROTECT_nvr,
  PROTECT_profiles,
  PROTECT_sensors,
} from '../things/kinds/home/fixtures/protect';
import { type ProtectSnapshot, parseProtect } from '../things/kinds/home/protect';
import { parseProtectStreamEvent } from '../things/kinds/home/protect-events';
import type { HouseEngineEvent } from './engine';
import {
  mapProtectMoveDevices,
  mapProtectSnapshot,
  normalizeProtectSmartKind,
  ProtectHouseEngine,
} from './protect-engine';

const NOW = new Date('2026-10-21T20:00:00.000Z');
const CONN_ID = 'con_protect_unit_01';
const SOURCE_ID = 'hsr_protect_unit_01';

function fakeServices(conn: CatalogConnectionRow, nowRef: { current: Date }): Services {
  const db = {
    select: () => ({
      from: () => ({
        where: async () => [conn],
      }),
    }),
  };
  return {
    db,
    clock: () => nowRef.current,
  } as unknown as Services;
}

function fakeConn(): CatalogConnectionRow {
  return {
    id: CONN_ID,
    burrowId: 'bur_unit_01',
    catalogId: 'unifi_protect',
    label: 'UniFi Protect',
    baseUrl: 'https://10.100.0.10/proxy/protect/integration',
    status: 'active',
    credentialVersion: 1,
    updatedAt: NOW,
  } as unknown as CatalogConnectionRow;
}

describe('parseProtect & parseProtectStreamEvent', () => {
  it('parses NVR id, MACs, smart detect flags, leak flags, motion, and enabled-only sensor stats', () => {
    const snap = parseProtect(
      {
        info: PROTECT_info,
        cameras: [
          {
            ...PROTECT_cameras[0],
            isMotionDetected: true,
            lastMotion: 1792612800000,
            lastRing: 1792612700000,
          },
          {
            id: 'cam_basic',
            name: 'Basic Cam',
            state: 'CONNECTED',
            type: 'UVC G3 Flex',
            featureFlags: { smartDetectTypes: [], smartDetectAudioTypes: [] },
          },
        ],
        nvr: PROTECT_nvr,
        profiles: PROTECT_profiles,
        sensors: [
          ...PROTECT_sensors,
          {
            id: 'sens_leak_1',
            name: 'Laundry Leak',
            state: 'CONNECTED',
            mac: 'F4E2C6000099',
            mountType: 'leak',
            isOpened: true,
            leakDetectedAt: 1792612900000,
            batteryStatus: { percentage: 87, isLow: false },
            temperatureSettings: { isEnabled: true },
            humiditySettings: { isEnabled: false },
            stats: {
              temperature: { value: 21.5 },
              humidity: { value: 0 },
              light: { value: 0 },
            },
          },
          {
            id: 'sens_leak_dry',
            name: 'Basement Leak',
            state: 'CONNECTED',
            mountType: 'leak',
            isOpened: true,
            leakDetectedAt: null,
            batteryStatus: { percentage: 95, isLow: false },
          },
          {
            id: 'sens_door_probe',
            name: 'Utility Door',
            state: 'CONNECTED',
            mountType: 'door',
            isOpened: false,
            leakSettings: { isExternalEnabled: true },
            leakDetectedAt: null,
            batteryStatus: { percentage: 90, isLow: false },
          },
          {
            id: 'sens_door_no_probe',
            name: 'Patio Door',
            state: 'CONNECTED',
            mountType: 'door',
            isOpened: false,
            leakSettings: { isExternalEnabled: false },
            leakDetectedAt: 1792612900000,
            batteryStatus: { percentage: 90, isLow: false },
          },
        ],
        lights: PROTECT_lights,
      },
      NOW,
    );

    expect(snap.nvrId).toBe(PROTECT_nvr.id);
    expect(snap.cameras[0]).toMatchObject({
      id: PROTECT_cameras[0]?.id,
      doorbell: true,
      mac: '24A43C3DFEB9',
      motionDetected: true,
      smartDetectTypes: ['person', 'vehicle', 'package', 'alrmSmoke'],
    });
    expect(snap.cameras[0]?.lastRingAt).toEqual(new Date(1792612700000));
    expect(snap.cameras[1]?.smartDetectTypes).toEqual([]);

    const wet = snap.sensors?.find((s) => s.id === 'sens_leak_1');
    expect(wet).toMatchObject({
      mac: 'F4E2C6000099',
      mountType: 'leak',
      leakDetected: true,
      temperatureC: 21.5,
    });
    expect(wet?.humidityPct).toBeUndefined();
    expect(wet?.illuminanceLux).toBeUndefined();

    const dry = snap.sensors?.find((s) => s.id === 'sens_leak_dry');
    expect(dry).toMatchObject({
      mountType: 'leak',
      opened: true,
      leakDetected: false,
    });

    // External leak probe on non-leak-mount sensor appears only when `leakSettings.isExternalEnabled` is true.
    const doorProbe = snap.sensors?.find((s) => s.id === 'sens_door_probe');
    expect(doorProbe?.leakDetected).toBe(false);
    const doorNoProbe = snap.sensors?.find((s) => s.id === 'sens_door_no_probe');
    expect(doorNoProbe?.leakDetected).toBeUndefined();

    expect(snap.lights?.[0]).toMatchObject({
      id: PROTECT_lights[0]?.id,
      on: true,
      motionDetected: false,
    });
  });

  it('parses live Protect event-stream messages and ignores non-event device frames', () => {
    expect(
      parseProtectStreamEvent({
        type: 'add',
        item: {
          id: 'evt_ring_1',
          modelKey: 'event',
          type: 'ring',
          start: 1792612800000,
          end: null,
          device: 'cam_1',
        },
      }),
    ).toMatchObject({
      kind: 'event',
      action: 'add',
      eventId: 'evt_ring_1',
      eventType: 'ring',
      deviceId: 'cam_1',
      end: null,
    });

    expect(
      parseProtectStreamEvent({
        type: 'add',
        item: {
          id: 'evt_door_1',
          modelKey: 'event',
          type: 'sensorOpened',
          start: 1792612800000,
          end: 1792612800000,
          device: 'sens_1',
        },
      }),
    ).toMatchObject({
      kind: 'event',
      eventType: 'sensorOpened',
      deviceId: 'sens_1',
    });

    expect(
      parseProtectStreamEvent({
        type: 'update',
        item: {
          id: 'sens_1',
          modelKey: 'sensor',
          state: 'CONNECTED',
          isOpened: true,
          leakDetectedAt: null,
        },
      }),
    ).toBeNull();

    expect(parseProtectStreamEvent({ type: 'remove', item: { id: 'evt_1', type: 'ring' } })).toBeNull();
    expect(normalizeProtectSmartKind('alrmSmoke')).toBe('smoke');
    expect(normalizeProtectSmartKind('licensePlate')).toBe('license_plate');
    expect(normalizeProtectSmartKind('alrmGlassBreak')).toBe('glass');
  });
});

describe('mapProtectSnapshot & mapProtectMoveDevices', () => {
  it('exposes doorbell ring, motion, smart detection, leak sensors (without opened), and read-only floodlight', () => {
    const snap: ProtectSnapshot = {
      readAt: NOW,
      version: '7.3.70',
      nvrId: 'nvr_abc',
      cameras: [
        {
          id: 'cam_door',
          name: 'Front Doorbell',
          state: 'CONNECTED',
          doorbell: true,
          mac: '74:ac:b9:11:22:33',
          smartDetectTypes: ['person', 'package'],
          motionDetected: false,
        },
        {
          id: 'cam_plain',
          name: 'Garage Cam',
          state: 'CONNECTED',
          smartDetectTypes: [],
        },
      ],
      sensors: [
        {
          id: 'sens_leak',
          name: 'Boiler Leak',
          state: 'CONNECTED',
          mountType: 'leak',
          opened: true,
          leakDetected: false,
          lowBattery: false,
          mac: 'f4:e2:c6:00:00:02',
        },
      ],
      lights: [
        {
          id: 'light_drive',
          name: 'Driveway Floodlight',
          state: 'CONNECTED',
          on: true,
          motionDetected: false,
        },
      ],
      arm: null,
      profiles: 0,
    };

    const devices = mapProtectSnapshot(snap);
    const door = devices.find((d) => d.externalId === 'protect:camera:cam_door');
    expect(door?.capabilities.map((c) => [c.externalId, c.kind, c.readOnly, c.meta.deviceClass])).toEqual([
      ['protect:camera:cam_door', 'camera', true, 'doorbell'],
      ['protect:camera:cam_door:motion', 'binary', true, 'motion'],
      ['protect:camera:cam_door:ring', 'button', true, 'doorbell'],
      ['protect:camera:cam_door:detection', 'button', true, 'detection'],
    ]);

    const plain = devices.find((d) => d.externalId === 'protect:camera:cam_plain');
    expect(plain?.capabilities.map((c) => c.externalId)).toEqual([
      'protect:camera:cam_plain',
      'protect:camera:cam_plain:motion',
    ]);

    const leak = devices.find((d) => d.externalId === 'protect:sensor:sens_leak');
    expect(leak?.capabilities[0]).toMatchObject({
      externalId: 'protect:sensor:sens_leak:state',
      kind: 'binary',
      readOnly: true,
      meta: { deviceClass: 'moisture', nameKey: 'water_leak' },
    });

    const light = devices.find((d) => d.externalId === 'protect:light:light_drive');
    expect(light?.capabilities.map((c) => [c.externalId, c.kind, c.readOnly])).toEqual([
      ['protect:light:light_drive', 'light', true],
      ['protect:light:light_drive:motion', 'binary', true],
    ]);

    const moveDevices = mapProtectMoveDevices(snap);
    const moveDoor = moveDevices.find((d) => d.key === 'protect:camera:cam_door');
    expect(moveDoor?.identifiers).toEqual({
      macs: ['74:ac:b9:11:22:33'],
      uniqueIds: ['cam_door', 'nvr_abc_cam_door', '74acb9112233'],
    });
    expect(moveDoor?.capabilities.map((c) => c.key)).toEqual([
      'protect:camera:cam_door',
      'protect:camera:cam_door:motion',
      'protect:camera:cam_door:ring',
      'protect:camera:cam_door:detection',
    ]);
  });
});

function mustEvent(msg: unknown) {
  const parsed = parseProtectStreamEvent(msg);
  if (!parsed) throw new Error('expected stream event');
  return parsed;
}

describe('ProtectHouseEngine live events, dedupe, and reconnect reconciliation', () => {
  it('dedupes rings and smart detections by event id, guards poll-vs-push races, and reconciles on reconnect', async () => {
    const nowRef = { current: new Date('2026-10-21T20:00:00.000Z') };
    const stateEvents: Array<{ sourceId: string; ids: string[] }> = [];
    const engineEvents: Array<{ sourceId: string; event: HouseEngineEvent }> = [];

    const baseCam = {
      id: 'cam_1',
      name: 'Front Door',
      state: 'CONNECTED',
      doorbell: true,
      motionDetected: false,
      lastRingAt: new Date('2026-10-21T19:00:00.000Z'),
    };
    const baseDoor = {
      id: 'sens_door',
      name: 'Back Door',
      state: 'CONNECTED',
      mountType: 'door',
      opened: false,
      lowBattery: false,
    };
    const baseLeak = {
      id: 'sens_leak',
      name: 'Utility Leak',
      state: 'CONNECTED',
      mountType: 'leak',
      opened: true,
      leakDetected: false,
      lowBattery: false,
    };

    let currentSnap: ProtectSnapshot = {
      readAt: nowRef.current,
      version: '7.3.70',
      cameras: [baseCam],
      sensors: [baseDoor, baseLeak],
      lights: [],
      arm: null,
      profiles: 0,
    };

    const slowPoll: { release: (() => void) | null; onEnter: (() => void) | null } = {
      release: null,
      onEnter: null,
    };
    let holdNextPoll = false;
    const engine = new ProtectHouseEngine(
      fakeServices(fakeConn(), nowRef),
      async () => {
        const snapAtStart = currentSnap;
        if (holdNextPoll) {
          holdNextPoll = false;
          const wait = new Promise<void>((resolve) => {
            slowPoll.release = resolve;
          });
          slowPoll.onEnter?.();
          await wait;
        }
        return snapAtStart;
      },
      async () => null,
      {
        onStateChanged: (sourceId, ids) => stateEvents.push({ sourceId, ids }),
        onEvent: (sourceId, event) => engineEvents.push({ sourceId, event }),
      },
    );

    engine.attachSource(SOURCE_ID, CONN_ID, 'UniFi Protect');
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });

    // Initial baseline lastRingAt must NOT fire a ring event, and leak sensor ignores `opened: true`.
    expect(engineEvents).toEqual([]);
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_leak:state' })?.state).toMatchObject({
      available: true,
      on: false,
    });
    expect(
      engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_leak:state' })?.state.contactOpen,
    ).toBeUndefined();

    // Repeat identical poll emits zero state changes.
    stateEvents.length = 0;
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    expect(stateEvents).toEqual([]);

    // Doorbell ring: duplicate add + update with same Protect eventId emits once.
    nowRef.current = new Date('2026-10-21T20:01:00.000Z');
    const ringAdd = mustEvent({
      type: 'add',
      item: {
        id: 'evt_ring_42',
        modelKey: 'event',
        type: 'ring',
        start: nowRef.current.getTime(),
        end: null,
        device: 'cam_1',
      },
    });
    const ringUpdate = mustEvent({
      type: 'update',
      item: {
        id: 'evt_ring_42',
        modelKey: 'event',
        type: 'ring',
        start: nowRef.current.getTime(),
        end: nowRef.current.getTime() + 1000,
        device: 'cam_1',
      },
    });
    engine.handleStreamEvent(CONN_ID, ringAdd);
    engine.handleStreamEvent(CONN_ID, ringUpdate);
    expect(engineEvents).toHaveLength(1);
    expect(engineEvents[0]?.event).toMatchObject({
      externalId: 'protect:camera:cam_1:ring',
      eventKind: 'press',
      contextId: 'evt_ring_42',
    });

    // Smart detection: add(['person']), then update(['person', 'vehicle']), then update(end) -> 1 person, 1 vehicle.
    engineEvents.length = 0;
    nowRef.current = new Date('2026-10-21T20:02:00.000Z');
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_smart_9',
          modelKey: 'event',
          type: 'smartDetectZone',
          start: nowRef.current.getTime(),
          end: null,
          device: 'cam_1',
          smartDetectTypes: ['person'],
        },
      }),
    );
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'update',
        item: {
          id: 'evt_smart_9',
          modelKey: 'event',
          type: 'smartDetectZone',
          start: nowRef.current.getTime(),
          end: null,
          device: 'cam_1',
          smartDetectTypes: ['person', 'vehicle'],
        },
      }),
    );
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'update',
        item: {
          id: 'evt_smart_9',
          modelKey: 'event',
          type: 'smartDetectZone',
          start: nowRef.current.getTime(),
          end: nowRef.current.getTime() + 3000,
          device: 'cam_1',
          smartDetectTypes: ['person', 'vehicle'],
        },
      }),
    );
    expect(engineEvents.map((e) => e.event.eventKind)).toEqual(['person', 'vehicle']);

    // Poll-vs-push race: an older in-flight poll with door closed must not roll back a live sensorOpened event.
    holdNextPoll = true;
    const pollEntered = new Promise<void>((resolve) => {
      slowPoll.onEnter = resolve;
    });
    const inFlightPoll = engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    await pollEntered;
    nowRef.current = new Date('2026-10-21T20:02:05.000Z');
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_door_open',
          modelKey: 'event',
          type: 'sensorOpened',
          start: nowRef.current.getTime(),
          end: null,
          device: 'sens_door',
        },
      }),
    );
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state.on).toBe(true);
    slowPoll.release?.();
    await inFlightPoll;
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state.on).toBe(true);

    // Reconnect reconciliation picks up a missed leak + door close + newer ring from fresh snapshot.
    stateEvents.length = 0;
    engineEvents.length = 0;
    nowRef.current = new Date('2026-10-21T20:05:00.000Z');
    currentSnap = {
      ...currentSnap,
      readAt: nowRef.current,
      cameras: [
        {
          ...baseCam,
          lastRingAt: new Date('2026-10-21T20:04:55.000Z'),
        },
      ],
      sensors: [
        {
          ...baseDoor,
          opened: false,
        },
        {
          ...baseLeak,
          leakDetected: true,
          leakDetectedAt: new Date('2026-10-21T20:04:50.000Z'),
        },
      ],
    };
    await engine.handleStreamConnected(CONN_ID);
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state.on).toBe(false);
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_leak:state' })?.state.on).toBe(true);
    expect(stateEvents.flatMap((e) => e.ids)).toEqual(
      expect.arrayContaining(['protect:sensor:sens_door:state', 'protect:sensor:sens_leak:state']),
    );
    expect(engineEvents).toHaveLength(1);
    expect(engineEvents[0]?.event).toMatchObject({
      externalId: 'protect:camera:cam_1:ring',
      eventKind: 'press',
    });

    // Read-only enforcement stays intact.
    expect(
      await engine.act({
        sourceId: SOURCE_ID,
        connectionId: CONN_ID,
        expectedCallTarget: null,
        entityId: null,
        externalId: 'protect:light:light_1',
        capabilityKind: 'light',
        doorKind: null,
        name: 'Floodlight',
        action: { kind: 'turn_on' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'read_only' });
  });

  it('guards cached/out-of-order polls, handles one-moment sensor events, drops unknown sensors, preserves omitted poll fields, and dedupes poll-then-live rings', async () => {
    const nowRef = { current: new Date('2026-10-21T21:00:00.000Z') };
    const stateEvents: { sourceId: string; ids: string[] }[] = [];
    const engineEvents: { sourceId: string; event: HouseEngineEvent }[] = [];

    const camNoMotionField = {
      id: 'cam_1',
      name: 'Front Doorbell',
      state: 'CONNECTED',
      doorbell: true,
      smartDetectTypes: ['person'],
      lastRingAt: new Date('2026-10-21T20:50:00.000Z'),
    };
    const doorSensor = {
      id: 'sens_door',
      name: 'Side Door',
      state: 'CONNECTED',
      mountType: 'door',
      opened: false,
      lowBattery: false,
    };
    const leakSensor = {
      id: 'sens_leak',
      name: 'Utility Leak',
      state: 'CONNECTED',
      mountType: 'leak',
      opened: true,
      leakDetected: false,
      lowBattery: false,
    };

    let nextSnap: ProtectSnapshot = {
      readAt: new Date('2026-10-21T21:00:00.000Z'),
      version: '7.3.70',
      cameras: [camNoMotionField],
      sensors: [doorSensor, leakSensor],
      lights: [],
      arm: null,
      profiles: 0,
    };

    const engine = new ProtectHouseEngine(
      fakeServices(fakeConn(), nowRef),
      async () => nextSnap,
      async () => null,
      {
        onStateChanged: (sourceId, ids) => stateEvents.push({ sourceId, ids }),
        onEvent: (sourceId, event) => engineEvents.push({ sourceId, event }),
      },
    );

    engine.attachSource(SOURCE_ID, CONN_ID, 'UniFi Protect');
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    stateEvents.length = 0;
    engineEvents.length = 0;

    // 1. One-moment `sensorOpened` with `end === start` still marks the door open.
    nowRef.current = new Date('2026-10-21T21:00:10.000Z');
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_one_moment_open',
          modelKey: 'event',
          type: 'sensorOpened',
          start: nowRef.current.getTime(),
          end: nowRef.current.getTime(),
          device: 'sens_door',
        },
      }),
    );
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state).toMatchObject({
      on: true,
      contactOpen: true,
    });

    // 2. Cached poll starting AFTER the live event but returning a snapshot with `readAt` BEFORE the live event
    //    must keep the door open and emit no rollback change.
    stateEvents.length = 0;
    nowRef.current = new Date('2026-10-21T21:00:20.000Z');
    nextSnap = {
      ...nextSnap,
      readAt: new Date('2026-10-21T21:00:05.000Z'),
      sensors: [{ ...doorSensor, opened: false }, leakSensor],
    };
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state).toMatchObject({
      on: true,
      contactOpen: true,
    });
    expect(stateEvents).toEqual([]);

    // 3. Out-of-order snapshot strictly older than `lastAppliedReadAt` is ignored completely.
    nowRef.current = new Date('2026-10-21T21:00:25.000Z');
    nextSnap = {
      ...nextSnap,
      readAt: new Date('2026-10-21T21:00:25.000Z'),
      sensors: [{ ...doorSensor, opened: true }, leakSensor],
    };
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    stateEvents.length = 0;
    nextSnap = {
      ...nextSnap,
      readAt: new Date('2026-10-21T21:00:15.000Z'),
      sensors: [{ ...doorSensor, opened: false }, leakSensor],
    };
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state.on).toBe(true);
    expect(stateEvents).toEqual([]);

    // 4. One-moment `sensorClosed` with `end === start` closes the door.
    nowRef.current = new Date('2026-10-21T21:00:30.000Z');
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_one_moment_close',
          modelKey: 'event',
          type: 'sensorClosed',
          start: nowRef.current.getTime(),
          end: nowRef.current.getTime(),
          device: 'sens_door',
        },
      }),
    );
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:state' })?.state).toMatchObject({
      on: false,
      contactOpen: false,
    });

    // 5. One-moment `sensorWaterLeak` with `end === start` still marks leak wet until a later poll clears it.
    nowRef.current = new Date('2026-10-21T21:00:35.000Z');
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_one_moment_leak',
          modelKey: 'event',
          type: 'sensorWaterLeak',
          start: nowRef.current.getTime(),
          end: nowRef.current.getTime(),
          device: 'sens_leak',
        },
      }),
    );
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_leak:state' })?.state.on).toBe(true);

    nowRef.current = new Date('2026-10-21T21:00:45.000Z');
    nextSnap = {
      ...nextSnap,
      readAt: nowRef.current,
      sensors: [
        { ...doorSensor, opened: false },
        { ...leakSensor, leakDetected: false },
      ],
    };
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_leak:state' })?.state.on).toBe(false);

    // 6. Unknown sensor live events (and leak events on a door sensor without a probe) are dropped.
    stateEvents.length = 0;
    nowRef.current = new Date('2026-10-21T21:00:50.000Z');
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_unknown_leak',
          modelKey: 'event',
          type: 'sensorWaterLeak',
          start: nowRef.current.getTime(),
          end: null,
          device: 'sens_unknown',
        },
      }),
    );
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_unknown_open',
          modelKey: 'event',
          type: 'sensorOpened',
          start: nowRef.current.getTime(),
          end: null,
          device: 'sens_unknown',
        },
      }),
    );
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_door_spurious_leak',
          modelKey: 'event',
          type: 'sensorWaterLeak',
          start: nowRef.current.getTime(),
          end: null,
          device: 'sens_door',
        },
      }),
    );
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_unknown:state' })).toBeNull();
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:sensor:sens_door:leak' })).toBeNull();
    expect(stateEvents).toEqual([]);

    // 7. When a poll omits camera `motionDetected` / `lastMotionAt`, live motion reading stays intact across polls.
    nowRef.current = new Date('2026-10-21T21:01:00.000Z');
    const motionStamp = nowRef.current.toISOString();
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_cam_motion_1',
          modelKey: 'event',
          type: 'motion',
          start: nowRef.current.getTime(),
          end: null,
          device: 'cam_1',
        },
      }),
    );
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:camera:cam_1:motion' })?.state).toMatchObject({
      on: true,
      lastChanged: motionStamp,
    });
    nowRef.current = new Date('2026-10-21T21:01:15.000Z');
    nextSnap = {
      ...nextSnap,
      readAt: nowRef.current,
      cameras: [camNoMotionField],
    };
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    expect(engine.stateOf(SOURCE_ID, { externalId: 'protect:camera:cam_1:motion' })?.state).toMatchObject({
      on: true,
      lastChanged: motionStamp,
    });

    // 8. Poll-first ring followed by live stream ring with the same (or older) `event.at` fires only once.
    engineEvents.length = 0;
    const pollRingAt = new Date('2026-10-21T21:02:00.000Z');
    nowRef.current = new Date('2026-10-21T21:02:05.000Z');
    nextSnap = {
      ...nextSnap,
      readAt: nowRef.current,
      cameras: [{ ...camNoMotionField, lastRingAt: pollRingAt }],
    };
    await engine.refresh(SOURCE_ID, CONN_ID, { force: true });
    expect(engineEvents).toHaveLength(1);

    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_ring_late_ws',
          modelKey: 'event',
          type: 'ring',
          start: pollRingAt.getTime(),
          end: null,
          device: 'cam_1',
        },
      }),
    );
    expect(engineEvents).toHaveLength(1);

    // A genuinely newer live ring still fires.
    engine.handleStreamEvent(
      CONN_ID,
      mustEvent({
        type: 'add',
        item: {
          id: 'evt_ring_new_ws',
          modelKey: 'event',
          type: 'ring',
          start: pollRingAt.getTime() + 5_000,
          end: null,
          device: 'cam_1',
        },
      }),
    );
    expect(engineEvents).toHaveLength(2);
  });
});
