/**
 * Postgres integration tests for Whombat House (milestone 1a, step 1).
 *
 * Needs Postgres: exercises migration `0077_house`, the commit pipeline and burrow advisory lock,
 * session command receipts (`command_receipts`), `house_actions` commit-then-act and start-up sweep,
 * signed audit events (`events`), and ephemeral `house` realtime frames staying out of `session_events`.
 */
import { createServer } from 'node:http';
import {
  type HouseActionResult,
  type HouseDeviceDetail,
  type HouseDevicesPageResponse,
  type HouseOverview,
  type HouseRoomDetail,
  type HouseRoomsSetResponse,
  type HouseSettingsResponse,
  type HouseStatusResponse,
  newId,
  topics,
} from '@whombat/core';
import { HOUSE_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { events, houseActions, sessionEvents } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession } from '../things/kinds/ha-socket';
import type { VictronRead } from '../things/kinds/home/victron';
import { bindHouseService, recoverPendingHouseActions } from './index';
import { HouseService, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };

interface FakeHaSub {
  id: number;
  type: string;
  entityIds: string[];
  ws: WebSocket;
}

interface FakeServiceCall {
  domain: string;
  service: string;
  service_data: Record<string, unknown>;
  contextId: string;
}

async function startFakeHaServer() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const subs = new Map<number, FakeHaSub>();
  const unsubscribed: number[] = [];
  const unsubWaiters: (() => void)[] = [];
  const serviceCalls: FakeServiceCall[] = [];
  let ctxSeq = 1;
  let acceptConnections = true;

  const floors = [{ floor_id: 'begane_grond', name: 'Begane grond', level: 0 }];
  const areas = [
    { area_id: 'keuken', name: 'Keuken', floor_id: 'begane_grond', icon: 'mdi:silverware-fork-knife' },
    { area_id: 'woonkamer', name: 'Woonkamer', floor_id: 'begane_grond', icon: 'mdi:sofa' },
    { area_id: 'hal', name: 'Hal', floor_id: 'begane_grond', icon: 'mdi:door' },
  ];
  const devices = [
    { id: 'ha_dev_keuken', name: 'Keukeneiland', area_id: 'keuken' },
    { id: 'ha_dev_lock', name: 'Voordeur Slot', area_id: 'hal' },
  ];
  const entities = [
    {
      id: 'reg_keuken_lamp',
      entity_id: 'light.keuken_eiland',
      device_id: 'ha_dev_keuken',
      area_id: null,
      name: 'Keukenlamp',
    },
    {
      id: 'reg_keuken_temp',
      entity_id: 'sensor.keuken_temperatuur',
      device_id: 'ha_dev_keuken',
      area_id: null,
      original_device_class: 'temperature',
      unit_of_measurement: '°C',
      name: 'Temperatuur',
    },
    {
      id: 'reg_voordeur',
      entity_id: 'lock.voordeur',
      device_id: 'ha_dev_lock',
      area_id: null,
      name: 'Voordeur',
    },
    {
      id: 'reg_koffie',
      entity_id: 'switch.koffiezetapparaat',
      device_id: null,
      area_id: 'keuken',
      name: 'Koffiezetapparaat',
    },
    {
      id: 'reg_person_sam',
      entity_id: 'person.sam',
      device_id: null,
      area_id: null,
      name: 'Sam',
    },
  ];

  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number; c: { id: string } }> = {
    'light.keuken_eiland': {
      s: 'off',
      a: { friendly_name: 'Keukenlamp', supported_color_modes: ['brightness'] },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_light' },
    },
    'sensor.keuken_temperatuur': {
      s: '20.5',
      a: { friendly_name: 'Temperatuur', device_class: 'temperature', unit_of_measurement: '°C' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_temp' },
    },
    'lock.voordeur': {
      s: 'locked',
      a: { friendly_name: 'Voordeur' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_lock' },
    },
    'switch.koffiezetapparaat': {
      s: 'off',
      a: { friendly_name: 'Koffiezetapparaat' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_switch' },
    },
    'person.sam': {
      s: 'home',
      a: { friendly_name: 'Sam', user_id: 'ha_u_sam' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_person' },
    },
  };

  function pushEntityUpdate(
    entityId: string,
    patch: { s: string; a?: Record<string, unknown>; lc?: number; c?: { id: string } },
  ) {
    const prev = states[entityId] ?? {
      s: 'unknown',
      a: {},
      lc: Math.floor(Date.now() / 1000),
      c: { id: 'c' },
    };
    const next = {
      s: patch.s,
      a: { ...prev.a, ...(patch.a ?? {}) },
      lc: patch.lc ?? Math.floor(Date.now() / 1000),
      c: patch.c ?? prev.c,
    };
    states[entityId] = next;
    for (const sub of subs.values()) {
      if (sub.type === 'subscribe_entities' && sub.entityIds.includes(entityId)) {
        sub.ws.send(
          JSON.stringify({
            id: sub.id,
            type: 'event',
            event: {
              c: {
                [entityId]: {
                  '+': { s: next.s, a: next.a, lc: next.lc, c: next.c },
                },
              },
            },
          }),
        );
      }
    }
  }

  wss.on('connection', (ws) => {
    if (!acceptConnections) {
      ws.close(1013, 'down');
      return;
    }
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as Record<string, unknown>;
      if (m.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
        return;
      }
      const id = m.id as number;
      switch (m.type) {
        case 'config/floor_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: floors }));
          return;
        case 'config/area_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: areas }));
          return;
        case 'config/device_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: devices }));
          return;
        case 'config/entity_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: entities }));
          return;
        case 'get_config':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { unit_system: { temperature: '°C' } },
            }),
          );
          return;
        case 'subscribe_entities': {
          const entityIds = (m.entity_ids as string[]) ?? [];
          subs.set(id, { id, type: 'subscribe_entities', entityIds, ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of entityIds) {
            if (states[eid]) a[eid] = states[eid];
          }
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        case 'subscribe_events': {
          subs.set(id, { id, type: 'subscribe_events', entityIds: [], ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        }
        case 'unsubscribe_events': {
          const subId = m.subscription as number;
          subs.delete(subId);
          unsubscribed.push(subId);
          while (unsubWaiters.length) unsubWaiters.pop()?.();
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        }
        case 'call_service': {
          const contextId = `ha_ctx_call_${ctxSeq++}`;
          const domain = String(m.domain);
          const service = String(m.service);
          const service_data = (m.service_data ?? {}) as Record<string, unknown>;
          serviceCalls.push({ domain, service, service_data, contextId });
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { context: { id: contextId } },
            }),
          );
          return;
        }
        case 'logbook/get_events':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
          return;
        case 'ping':
          ws.send(JSON.stringify({ id, type: 'pong' }));
          return;
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    subs,
    unsubscribed,
    waitUnsubscribed(prevCount: number) {
      if (unsubscribed.length > prevCount) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for unsubscribe_events')), 2_000);
        unsubWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    serviceCalls,
    pushEntityUpdate,
    dropAll() {
      acceptConnections = false;
      for (const ws of wss.clients) ws.terminate();
      subs.clear();
    },
    restore() {
      acceptConnections = true;
    },
    async close() {
      acceptConnections = false;
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function fakeVictronRead(now: Date): VictronRead {
  return {
    readAt: now,
    controls: [],
    overview: {
      serial: 'hq2300example',
      system: {},
      flow: {
        solar: 2600,
        battery: 400,
        soc: 78,
        grid: -950,
        home: 1250,
        generator: null,
        source: 'Grid',
        state: 'Float',
      },
      devices: [
        {
          unit: 225,
          service: 'com.victronenergy.battery',
          name: 'Accu',
          kind: 'Battery',
          values: {
            '/Soc': { value: 78, unit: '%', label: null, writable: false },
          },
        },
      ],
      alarms: [],
    },
  };
}

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;
let fakeHa: Awaited<ReturnType<typeof startFakeHaServer>>;
let haConnId = '';
let victronConnId = '';

beforeAll(async () => {
  fakeHa = await startFakeHaServer();
  mara = await m.enroll(IDS.mara);

  // Inject shared HaLivePool talking to our in-process fake Home Assistant WebSocket.
  const pool = new HaLivePool(m.t.services, async (_services, _row, deadlineMs) => {
    const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`);
    const q = bufferMessages(ws);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('fake ha open timeout')), deadlineMs);
      ws.once('open', () => {
        clearTimeout(t);
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(t);
        reject(err);
      });
    });
    return haSession(q, 'fake-token', deadlineMs);
  });
  setHaLivePoolForTest(m.t.services, pool);

  // Inject HouseService with fast debounce and fake read-only Victron reader, then bind hooks.
  const houseSvc = new HouseService(m.t.services, {
    debounceMs: 50,
    victronReader: async (_s, _row, now) => fakeVictronRead(now),
  });
  setHouseServiceForTest(m.t.services, houseSvc);
  bindHouseService(m.t.services);

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Home Assistant',
    fields: { url: `http://10.100.0.10:${fakeHa.port}` },
    secret: 'fake-token',
  });
  victronConnId = await insertConnection(m.t.services, {
    catalogId: 'victron',
    burrowId: TEST_BURROW_ID,
    label: 'Victron GX',
    signIn: 'none',
    fields: { url: 'http://10.100.0.20:502' },
  });
});

afterAll(async () => {
  await fakeHa?.close();
});

async function okResult<T>(
  client: Awaited<ReturnType<typeof m.client>>,
  op: string,
  input: unknown,
  options?: { id?: string },
): Promise<T> {
  const ans = await client.request(op, input, options);
  if (ans.t !== 'result') {
    throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  }
  return ans.output as T;
}

describe('Whombat House end-to-end (step 1a, owner on Home Assistant bridge + Victron)', () => {
  let keukenRoomId = '';
  let lightDeviceId = '';
  let lightCapId = '';
  let lockDeviceId = '';
  let lockCapId = '';
  let coffeeDeviceId = '';
  let houseId = '';
  let haSourceId = '';

  it('returns exists: false before setup, sets up House with HA + Victron, and hides House from older apps (< minor 37)', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_MINOR - 1 });

    // Before setup: exists is false.
    const before = await okResult<HouseStatusResponse>(owner, 'house.status', { params: B });
    expect(before.exists).toBe(false);

    // Setup House with both Home Assistant and Victron read-only sources.
    const setup = await okResult<{
      houseId: string;
      name: string;
      revision: number;
      sources: { id: string; engine: string }[];
      rooms: { id: string; name: string }[];
    }>(owner, 'house.setup', {
      params: B,
      body: { name: 'Thuis', connectionIds: [haConnId, victronConnId] },
    });
    expect(setup.name).toBe('Thuis');
    expect(setup.revision).toBe(1);
    expect(setup.sources.map((s) => s.engine).sort()).toEqual(['homeassistant', 'victron']);
    expect(setup.rooms.map((r) => r.name)).toEqual(expect.arrayContaining(['Keuken', 'Woonkamer', 'Hal']));
    houseId = setup.houseId;
    haSourceId = setup.sources.find((s) => s.engine === 'homeassistant')?.id ?? '';
    keukenRoomId = setup.rooms.find((r) => r.name === 'Keuken')?.id ?? '';

    // Owner on minor >= 37 sees House.
    const status = await okResult<HouseStatusResponse>(owner, 'house.status', { params: B });
    expect(status.exists).toBe(true);
    if (status.exists) {
      expect(status.name).toBe('Thuis');
      expect(status.permissions.use).toBe(true);
      expect(status.permissions.doors).toBe(true);
      expect(status.permissions.technical).toBe(true);
    }

    // Older app (minor 36) gets no House: status says exists: false, overview refuses not_found, house topic denied.
    const olderStatus = await okResult<HouseStatusResponse>(older, 'house.status', { params: B });
    expect(olderStatus.exists).toBe(false);
    const olderOverview = await older.request('house.overview', { params: B });
    expect(olderOverview.t).toBe('error');
    if (olderOverview.t === 'error') expect(olderOverview.code).toBe('not_found');

    older.send({ t: 'subscribe', sub: 'house-old', topics: [topics.house(TEST_BURROW_ID)] });
    const subResp = await older.waitFor((msg) => msg.t === 'subscribed');
    if (subResp.t === 'subscribed') {
      expect(subResp.denied).toEqual([{ topic: topics.house(TEST_BURROW_ID), reason: 'not_found' }]);
    }

    // Overview carries groups, rooms, doors, Technical (Victron) + gridPower.
    const overview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(overview.houseId).toBe(houseId);
    expect(overview.doors?.length).toBeGreaterThanOrEqual(1);
    expect(overview.technical?.length).toBeGreaterThanOrEqual(1);
    expect(overview.summary.gridPower?.watts).toBe(-950);
    expect(overview.summary.gridPower?.direction).toBe('export');

    // Open Keuken room sheet and discover ids.
    const room = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
    });
    const island = room.devices.find((d) => d.name === 'Keukeneiland');
    expect(island).toBeDefined();
    lightDeviceId = island?.id ?? '';
    lightCapId = island?.capabilities.find((c) => c.kind === 'light')?.id ?? '';
    const coffee = room.devices.find((d) => d.name === 'Koffiezetapparaat');
    coffeeDeviceId = coffee?.id ?? '';
    const doorSummary = overview.doors?.find((d) => d.name === 'Voordeur');
    lockDeviceId = doorSummary?.deviceId ?? '';
    lockCapId = doorSummary?.capabilityId ?? '';
    expect(lightCapId).toBeTruthy();
    expect(lockCapId).toBeTruthy();

    // More detail (`house.device`) returns paged readings cleanly.
    const detail = await okResult<HouseDeviceDetail>(owner, 'house.device', {
      params: { ...B, deviceId: lightDeviceId },
      query: { limit: 10 },
    });
    expect(detail.device.id).toBe(lightDeviceId);
    expect(detail.totalReadings).toBeGreaterThanOrEqual(2);
  });

  it('commits a tap behind a short burrow lock, calls fake HA outside the lock, writes no audit text, and resolves why it is on', async () => {
    const owner = await m.client(mara);

    // Hold the burrow write lock briefly using a controlled promise (no blind sleep).
    let lockAcquired!: () => void;
    const locked = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });
    let releaseLock!: () => void;
    const hold = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    const lockHolder = m.t.services.pipeline.transact(TEST_BURROW_ID, async () => {
      lockAcquired();
      await hold;
    });
    await locked;

    const callsBefore = fakeHa.serviceCalls.length;
    const tapPromise = okResult<HouseActionResult>(owner, 'house.act', {
      params: B,
      body: {
        deviceId: lightDeviceId,
        capabilityId: lightCapId,
        action: { kind: 'turn_on' },
      },
    });

    // Release the short burrow lock so the tap commits and immediately calls HA outside the lock.
    releaseLock();
    await lockHolder;

    const tapRes = await tapPromise;
    expect(tapRes.outcome).toBe('done');
    expect(tapRes.actionId).toMatch(/^hac_/);
    expect(fakeHa.serviceCalls.length).toBe(callsBefore + 1);
    const sent = fakeHa.serviceCalls.at(-1);
    expect(sent?.domain).toBe('light');
    expect(sent?.service).toBe('turn_on');
    expect(sent?.service_data).toEqual({ entity_id: 'light.keuken_eiland' });

    // Action row settled with HA context id, and signed event carries text: null (not in chat or Done recently).
    const [actionRow] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, tapRes.actionId));
    expect(actionRow?.state).toBe('done');
    expect(actionRow?.haContextId).toBe(sent?.contextId);

    const [evRow] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.acted')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(evRow).toBeDefined();
    expect(evRow?.text).toBeNull();

    // Push light state update from fake HA carrying that exact context id -> room sheet shows "why it's on".
    fakeHa.pushEntityUpdate('light.keuken_eiland', {
      s: 'on',
      lc: Math.floor(m.t.services.clock().getTime() / 1000) - 30,
      c: { id: sent?.contextId ?? '' },
    });
    const roomAfter = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
    });
    const lightCap = roomAfter.devices
      .find((d) => d.id === lightDeviceId)
      ?.capabilities.find((c) => c.id === lightCapId);
    expect(lightCap?.state.on).toBe(true);
    expect(lightCap?.state.cause?.kind).toBe('whombat');
    expect(lightCap?.state.cause?.actionId).toBe(tapRes.actionId);
    expect(lightCap?.state.cause?.byName).toBe('Mara');
  });

  it('answers a repeated house.act with the same request id from its receipt without calling HA a second time', async () => {
    const owner = await m.client(mara);
    const callsBefore = fakeHa.serviceCalls.length;
    const reqId = 'req_house_act_idempotent_1';

    const first = await okResult<HouseActionResult>(
      owner,
      'house.act',
      {
        params: B,
        body: { deviceId: lightDeviceId, capabilityId: lightCapId, action: { kind: 'turn_off' } },
      },
      { id: reqId },
    );
    const second = await okResult<HouseActionResult>(
      owner,
      'house.act',
      {
        params: B,
        body: { deviceId: lightDeviceId, capabilityId: lightCapId, action: { kind: 'turn_off' } },
      },
      { id: reqId },
    );

    expect(first.outcome).toBe('done');
    expect(second).toEqual(first);
    // Receipt holds only { actionId, outcome, error? } and never device state.
    expect(Object.keys(second).sort()).toEqual(['actionId', 'error', 'outcome']);
    // Fake HA received only ONE call_service despite two identical requests!
    expect(fakeHa.serviceCalls.length).toBe(callsBefore + 1);
  });

  it('separates house.door from house.act and writes plain audit text for door actions', async () => {
    const owner = await m.client(mara);

    // house.act refuses a door capability.
    const wrongAct = await owner.request('house.act', {
      params: B,
      body: { deviceId: lockDeviceId, capabilityId: lockCapId, action: { kind: 'turn_on' } },
    });
    expect(wrongAct.t).toBe('error');
    if (wrongAct.t === 'error') expect(wrongAct.code).toBe('bad_request');

    // house.door refuses a non-door light capability.
    const wrongDoor = await owner.request('house.door', {
      params: B,
      body: {
        deviceId: lightDeviceId,
        capabilityId: lightCapId,
        action: { kind: 'door', command: 'unlock' },
      },
    });
    expect(wrongDoor.t).toBe('error');
    if (wrongDoor.t === 'error') expect(wrongDoor.code).toBe('bad_request');

    // house.door on Voordeur calls lock.unlock and emits a signed audit event WITH plain text.
    const callsBefore = fakeHa.serviceCalls.length;
    const res = await okResult<HouseActionResult>(owner, 'house.door', {
      params: B,
      body: { deviceId: lockDeviceId, capabilityId: lockCapId, action: { kind: 'door', command: 'unlock' } },
    });
    expect(res.outcome).toBe('done');
    expect(fakeHa.serviceCalls.length).toBe(callsBefore + 1);
    expect(fakeHa.serviceCalls.at(-1)?.domain).toBe('lock');
    expect(fakeHa.serviceCalls.at(-1)?.service).toBe('unlock');

    const [doorEv] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.door_acted')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(doorEv?.text).toBeTruthy();
    expect(doorEv?.where).toBe('House');
  });

  it('supports settings, device classification, For you tiles, people mapping, and enforces revision conflict on rooms.set', async () => {
    const owner = await m.client(mara);

    const settings = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    expect(settings.revision).toBe(1);
    expect(settings.counts.toMark).toBeGreaterThanOrEqual(1);
    expect(settings.peopleMapping.some((p) => p.haUserId === 'ha_u_sam')).toBe(true);

    // Paged device listing filtered to `to_mark` finds Koffiezetapparaat.
    const toMark = await okResult<HouseDevicesPageResponse>(owner, 'house.devices', {
      params: B,
      query: { filter: 'to_mark', limit: 10 },
    });
    expect(toMark.devices.some((d) => d.id === coffeeDeviceId)).toBe(true);

    // Mark Koffiezetapparaat as everyday via devices.set.
    const updatedDev = await okResult<{ device: { id: string; deviceClass: string }; removed: boolean }>(
      owner,
      'house.devices.set',
      {
        params: B,
        body: { deviceId: coffeeDeviceId, deviceClass: 'everyday' },
      },
    );
    expect(updatedDev.removed).toBe(false);
    expect(updatedDev.device.deviceClass).toBe('everyday');

    // Pin a For you tile.
    const tilesRes = await okResult<{ tiles: { kind: string }[] }>(owner, 'house.forYou.set', {
      params: B,
      body: { tiles: [{ kind: 'room', roomId: keukenRoomId }] },
    });
    expect(tilesRes.tiles).toHaveLength(1);

    // Confirm HA user mapping (Sam -> Mara).
    const samRow = settings.peopleMapping.find((p) => p.haUserId === 'ha_u_sam');
    expect(samRow).toBeDefined();
    if (samRow) {
      const peopleRes = await okResult<{ mappings: { id: string; confirmed: boolean }[] }>(
        owner,
        'house.people.set',
        {
          params: B,
          body: { mappings: [{ id: samRow.id, principalId: IDS.mara, confirmed: true }] },
        },
      );
      expect(peopleRes.mappings.find((p) => p.id === samRow.id)?.confirmed).toBe(true);
    }

    // Read fresh revision after devices.set, update rooms once, then retry with stale revision -> 409 stale.
    const fresh = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    const roomGroups = fresh.groups.filter((g) => g.kind === 'rooms');
    const saved = await okResult<HouseRoomsSetResponse>(owner, 'house.rooms.set', {
      params: B,
      body: {
        revision: fresh.revision,
        name: 'Ons Thuis',
        groups: roomGroups.map((g, i) => ({
          id: g.id,
          name: g.name,
          position: i,
          externalFloorId: g.externalFloorId,
        })),
        rooms: fresh.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    expect(saved.revision).toBe(fresh.revision + 1);
    expect(saved.name).toBe('Ons Thuis');

    const staleAttempt = await owner.request('house.rooms.set', {
      params: B,
      body: {
        revision: fresh.revision, // stale!
        groups: roomGroups.map((g, i) => ({ id: g.id, name: g.name, position: i })),
        rooms: fresh.rooms.map((r, i) => ({ id: r.id, groupId: r.groupId, name: r.name, position: i })),
      },
    });
    expect(staleAttempt.t).toBe('error');
    if (staleAttempt.t === 'error') {
      expect(staleAttempt.code).toBe('conflict');
      expect((staleAttempt.details as { code?: string } | undefined)?.code).toBe('stale');
    }
  });

  it('delivers ephemeral house.update frames for a watched room without writing rows to session_events', async () => {
    const owner = await m.client(mara);
    const houseTopic = topics.house(TEST_BURROW_ID);

    owner.send({ t: 'subscribe', sub: 'house-live', topics: [houseTopic] });
    const subAck = await owner.waitFor((msg) => msg.t === 'subscribed' && msg.sub === 'house-live');
    expect(subAck.t).toBe('subscribed');

    // Tell the server this session has Keuken open.
    const watchRes = await okResult<{ ok: boolean; roomId: string | null }>(owner, 'house.watch', {
      roomId: keukenRoomId,
    });
    expect(watchRes).toEqual({ ok: true, roomId: keukenRoomId });

    // Push a state change on Keuken's light and verify an ephemeral `house.update` arrives carrying watchedRoom.
    fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'on', a: { brightness: 180 } });
    const frame = await owner.waitFor(
      (msg) =>
        msg.t === 'event' &&
        msg.topic === houseTopic &&
        (msg.event as { type?: string }).type === 'house.update',
    );
    expect(frame.t).toBe('event');
    if (frame.t === 'event') {
      expect(frame.ephemeral).toBe(true);
      expect('cursor' in frame ? frame.cursor : undefined).toBeUndefined();
      const ev = frame.event as { type: string; watchedRoom: { room: { id: string } } | null };
      expect(ev.watchedRoom?.room.id).toBe(keukenRoomId);
    }

    // Confirm ZERO rows for the house topic ever entered `session_events`.
    const persisted = await m.t.services.db
      .select()
      .from(sessionEvents)
      .where(eq(sessionEvents.topic, houseTopic));
    expect(persisted).toHaveLength(0);

    // Clear watch -> room subscription unsubscribed cleanly.
    const unsubsBefore = fakeHa.unsubscribed.length;
    await okResult(owner, 'house.watch', { roomId: null });
    await fakeHa.waitUnsubscribed(unsubsBefore);
    expect(fakeHa.unsubscribed.length).toBeGreaterThan(unsubsBefore);
  });

  it('turns open pending actions into not_confirmed on start-up sweep without resending', async () => {
    const pendingId = newId('houseAction');
    await m.t.services.db.insert(houseActions).values({
      id: pendingId,
      houseId,
      burrowId: TEST_BURROW_ID,
      requestId: 'req_crashed_before_settle',
      op: 'house.act',
      actorId: IDS.mara,
      deviceId: lightDeviceId,
      capabilityId: lightCapId,
      action: { kind: 'turn_on' },
      sourceId: haSourceId,
      callTarget: null,
      state: 'pending',
      haContextId: null,
      error: null,
      createdAt: m.t.services.clock(),
      settledAt: null,
    });

    const callsBefore = fakeHa.serviceCalls.length;
    const recovered = await recoverPendingHouseActions(m.t.services);
    expect(recovered).toBe(1);
    expect(fakeHa.serviceCalls.length).toBe(callsBefore);

    const [row] = await m.t.services.db.select().from(houseActions).where(eq(houseActions.id, pendingId));
    expect(row?.state).toBe('not_confirmed');
    expect(row?.settledAt).not.toBeNull();
  });

  it('reports sourcesNotAnswering, marks readings stale, refuses actions while HA is down, and removes the house only on exact name', async () => {
    const owner = await m.client(mara);

    // Drop fake HA WebSocket and wait on the shared pool's health event (no polling sleep).
    const disconnected = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for HA disconnect')), 2_000);
      const off = haLivePoolFor(m.t.services).onHealth(haConnId, (h) => {
        if (!h.connected) {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    });
    fakeHa.dropAll();
    await disconnected;

    const overview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(overview.sourcesNotAnswering.some((s) => s.sourceId === haSourceId)).toBe(true);
    expect(overview.sourcesNotAnswering.find((s) => s.sourceId === haSourceId)?.since).toBeTruthy();

    // Readings from the non-answering source are marked stale.
    const roomWhileDown = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
    });
    expect(roomWhileDown.room.stale).toBe(true);
    expect(roomWhileDown.devices.find((d) => d.id === lightDeviceId)?.capabilities[0]?.state.stale).toBe(
      true,
    );

    // While HA is not answering, actions on HA devices are refused.
    const refused = await owner.request('house.act', {
      params: B,
      body: { deviceId: lightDeviceId, capabilityId: lightCapId, action: { kind: 'toggle' } },
    });
    expect(refused.t).toBe('error');
    if (refused.t === 'error') expect(refused.code).toBe('conflict');

    // house.remove refuses wrong name and succeeds on exact name ("Ons Thuis").
    const wrongRemove = await owner.request('house.remove', {
      params: B,
      body: { name: 'Wrong Name' },
    });
    expect(wrongRemove.t).toBe('error');
    if (wrongRemove.t === 'error') expect(wrongRemove.code).toBe('bad_request');

    const removed = await okResult<{ removed: true }>(owner, 'house.remove', {
      params: B,
      body: { name: 'Ons Thuis' },
    });
    expect(removed).toEqual({ removed: true });

    const after = await okResult<HouseStatusResponse>(owner, 'house.status', { params: B });
    expect(after.exists).toBe(false);
  });
});
