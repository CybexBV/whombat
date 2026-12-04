/**
 * Postgres integration tests for Whombat House milestone 1b (members):
 * - owner-only `house.permissions.set`, Dusty access shown in `house.settings`, refusal for admins/members/Dusty;
 * - every capability & permission row in the permission table (see, use, doors, cameras, alerts, technical);
 * - `"not found"` everywhere a member cannot see (reads, live frames, For you, actions, watch, subscribe);
 * - members' For you falling back to owner's `defaultForYou` until they save their own via `house.forYou.set`;
 * - revocation between commit and continuation refusing without touching HA;
 * - `house.changed` reaching only the affected member, dropping queued frames, and resetting their open views;
 * - older app gating: members below `HOUSE_MEMBERS_MINOR` get no House and no `house.changed`.
 *
 * Needs Postgres: exercises `house_permissions`, `house_for_you`, `house_actions`, `session_events`,
 * `member-guard`, commit-then-act continuation, and live `SessionEventLog` frame projection.
 */
import { createServer } from 'node:http';
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  type HouseActionResult,
  type HouseDeviceDetail,
  type HouseOverview,
  type HousePermissionsSetResponse,
  type HouseRoomDetail,
  type HouseSceneRunResult,
  type HouseSceneSetResponse,
  type HouseScenesPageResponse,
  type HouseSettingsResponse,
  type HouseStatusResponse,
  type RealtimeEvent,
  topics,
} from '@whombat/core';
import { HOUSE_MEMBER_SCENES_MINOR, HOUSE_MEMBERS_MINOR, HOUSE_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  accounts,
  events,
  houseActions,
  houseCapabilities,
  houseDevices,
  principals,
} from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import type { VictronRead } from '../things/kinds/home/victron';
import { houseAct, houseDoor } from './commands';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity, RawHaFullState } from './ha-mapper';
import { bindHouseService, closeHouseService } from './index';
import { HouseService, houseServiceFor, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };

interface FakeHaSub {
  id: number;
  entityIds: string[];
  ws: WebSocket;
}

interface FakeServiceCall {
  domain: string;
  service: string;
  service_data: Record<string, unknown>;
  contextId: string;
}

async function waitFor(pred: () => boolean, ms = 3_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function startFakeHaForMembers() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const subs = new Map<number, FakeHaSub>();
  const serviceCalls: FakeServiceCall[] = [];
  let ctxSeq = 1;

  const floors = [{ floor_id: 'main_floor', name: 'Downstairs', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'living', name: 'Living room', floor_id: 'main_floor', icon: 'mdi:sofa' },
    { area_id: 'hall', name: 'Hallway', floor_id: 'main_floor', icon: 'mdi:door' },
  ];
  const devices: RawHaDevice[] = [
    { id: 'dev_lamp', name: 'Living lamp', area_id: 'living' },
    { id: 'dev_fan', name: 'Living fan', area_id: 'living' },
    { id: 'dev_blind', name: 'Living blind', area_id: 'living' },
    { id: 'dev_misc_switch', name: 'Utility switch', area_id: 'living' },
    { id: 'dev_owner_switch', name: 'Server power switch', area_id: 'living' },
    { id: 'dev_thermo', name: 'Living thermostat', area_id: 'living' },
    { id: 'dev_lock', name: 'Front door lock', area_id: 'hall' },
    { id: 'dev_garage', name: 'Garage door', area_id: 'hall' },
    { id: 'dev_contact', name: 'Front door sensor', area_id: 'hall' },
    { id: 'dev_gate', name: 'Driveway gate', area_id: 'hall' },
    { id: 'dev_camera', name: 'Driveway camera', area_id: 'hall' },
    { id: 'dev_mixed', name: 'Porch combo', area_id: 'hall' },
    { id: 'dev_door_batt', name: 'Back lock', area_id: 'hall' },
    { id: 'dev_unplaced', name: 'Attic lamp', area_id: null },
  ];

  const entities: RawHaEntity[] = [
    {
      id: 'reg_lamp',
      entity_id: 'light.living_lamp',
      device_id: 'dev_lamp',
      area_id: null,
      name: 'Living lamp',
      platform: 'hue',
      unique_id: 'u_lamp',
    },
    {
      id: 'reg_fan',
      entity_id: 'fan.living_fan',
      device_id: 'dev_fan',
      area_id: null,
      name: 'Living fan',
      platform: 'esphome',
      unique_id: 'u_fan',
    },
    {
      id: 'reg_blind',
      entity_id: 'cover.living_blind',
      device_id: 'dev_blind',
      area_id: null,
      name: 'Living blind',
      platform: 'somfy',
      unique_id: 'u_blind',
    },
    {
      id: 'reg_misc_switch',
      entity_id: 'switch.utility_relay',
      device_id: 'dev_misc_switch',
      area_id: null,
      name: 'Utility relay',
      platform: 'shelly',
      unique_id: 'u_misc_switch',
    },
    {
      id: 'reg_owner_switch',
      entity_id: 'switch.server_rack',
      device_id: 'dev_owner_switch',
      area_id: null,
      name: 'Server rack',
      platform: 'shelly',
      unique_id: 'u_owner_switch',
    },
    {
      id: 'reg_thermo',
      entity_id: 'climate.living_thermostat',
      device_id: 'dev_thermo',
      area_id: null,
      name: 'Thermostat',
      platform: 'tado',
      unique_id: 'u_thermo',
    },
    {
      id: 'reg_lock',
      entity_id: 'lock.front_door',
      device_id: 'dev_lock',
      area_id: null,
      name: 'Front door',
      platform: 'nuki',
      unique_id: 'u_lock',
    },
    {
      id: 'reg_garage',
      entity_id: 'cover.garage_door',
      device_id: 'dev_garage',
      area_id: null,
      name: 'Garage door',
      platform: 'esphome',
      unique_id: 'u_garage',
    },
    {
      id: 'reg_contact',
      entity_id: 'binary_sensor.front_door_contact',
      device_id: 'dev_contact',
      area_id: null,
      name: 'Front door contact',
      platform: 'zigbee',
      unique_id: 'u_contact',
    },
    {
      id: 'reg_gate_btn',
      entity_id: 'button.driveway_gate',
      device_id: 'dev_gate',
      area_id: null,
      name: 'Driveway gate',
      platform: 'esphome',
      unique_id: 'u_gate_btn',
    },
    {
      id: 'reg_gate_contact',
      entity_id: 'binary_sensor.driveway_gate_contact',
      device_id: 'dev_gate',
      area_id: null,
      name: 'Driveway gate sensor',
      platform: 'esphome',
      unique_id: 'u_gate_contact',
    },
    {
      id: 'reg_camera',
      entity_id: 'camera.driveway',
      device_id: 'dev_camera',
      area_id: null,
      name: 'Driveway camera',
      platform: 'unifi',
      unique_id: 'u_camera',
    },
    {
      id: 'reg_mixed_lamp',
      entity_id: 'light.porch_lamp',
      device_id: 'dev_mixed',
      area_id: null,
      name: 'Porch lamp',
      platform: 'zigbee',
      unique_id: 'u_mixed_lamp',
    },
    {
      id: 'reg_mixed_lock',
      entity_id: 'lock.porch_lock',
      device_id: 'dev_mixed',
      area_id: null,
      name: 'Porch lock',
      platform: 'zigbee',
      unique_id: 'u_mixed_lock',
    },
    {
      id: 'reg_door_batt_lock',
      entity_id: 'lock.back_door',
      device_id: 'dev_door_batt',
      area_id: null,
      name: 'Back lock',
      platform: 'nuki',
      unique_id: 'u_door_batt_lock',
    },
    {
      id: 'reg_door_batt_sensor',
      entity_id: 'sensor.back_door_battery',
      device_id: 'dev_door_batt',
      area_id: null,
      name: 'Battery',
      platform: 'nuki',
      unique_id: 'u_door_batt_sensor',
    },
    {
      id: 'reg_unplaced',
      entity_id: 'light.attic_lamp',
      device_id: 'dev_unplaced',
      area_id: null,
      name: 'Attic lamp',
      platform: 'hue',
      unique_id: 'u_unplaced',
    },
  ];

  const extendedEntities: Record<string, Partial<RawHaExtendedEntity>> = {
    'cover.living_blind': { device_class: 'blind' },
    'cover.garage_door': { device_class: 'garage' },
    'binary_sensor.front_door_contact': { device_class: 'door' },
    'binary_sensor.driveway_gate_contact': { device_class: 'garage_door' },
    'sensor.back_door_battery': { device_class: 'battery' },
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number }> = {
    'light.living_lamp': {
      s: 'on',
      a: { friendly_name: 'Living lamp', brightness: 180, supported_color_modes: ['brightness'] },
      lc: nowSec,
    },
    'fan.living_fan': { s: 'off', a: { friendly_name: 'Living fan' }, lc: nowSec },
    'cover.living_blind': {
      s: 'open',
      a: {
        friendly_name: 'Living blind',
        device_class: 'blind',
        current_position: 100,
        supported_features: 15,
      },
      lc: nowSec,
    },
    'switch.utility_relay': { s: 'off', a: { friendly_name: 'Utility relay' }, lc: nowSec },
    'switch.server_rack': { s: 'on', a: { friendly_name: 'Server rack' }, lc: nowSec },
    'climate.living_thermostat': {
      s: 'heat',
      a: {
        friendly_name: 'Thermostat',
        current_temperature: 20.5,
        temperature: 20,
        min_temp: 10,
        max_temp: 30,
        target_temp_step: 0.5,
        hvac_modes: ['off', 'heat', 'cool'],
        hvac_action: 'heating',
      },
      lc: nowSec,
    },
    'lock.front_door': { s: 'locked', a: { friendly_name: 'Front door' }, lc: nowSec },
    'cover.garage_door': {
      s: 'closed',
      a: { friendly_name: 'Garage door', device_class: 'garage' },
      lc: nowSec,
    },
    'binary_sensor.front_door_contact': {
      s: 'off',
      a: { friendly_name: 'Front door contact', device_class: 'door' },
      lc: nowSec,
    },
    'button.driveway_gate': { s: '2026-11-01T10:00:00Z', a: { friendly_name: 'Driveway gate' }, lc: nowSec },
    'binary_sensor.driveway_gate_contact': {
      s: 'off',
      a: { friendly_name: 'Driveway gate sensor', device_class: 'garage_door' },
      lc: nowSec,
    },
    'camera.driveway': { s: 'idle', a: { friendly_name: 'Driveway camera' }, lc: nowSec },
    'light.porch_lamp': { s: 'off', a: { friendly_name: 'Porch lamp' }, lc: nowSec },
    'lock.porch_lock': { s: 'locked', a: { friendly_name: 'Porch lock' }, lc: nowSec },
    'lock.back_door': { s: 'locked', a: { friendly_name: 'Back lock' }, lc: nowSec },
    'sensor.back_door_battery': {
      s: '85',
      a: { friendly_name: 'Battery', device_class: 'battery', unit_of_measurement: '%' },
      lc: nowSec,
    },
    'light.attic_lamp': { s: 'off', a: { friendly_name: 'Attic lamp' }, lc: nowSec },
  };

  function buildFullStates(): RawHaFullState[] {
    return Object.entries(states).map(([entity_id, st]) => ({
      entity_id,
      state: st.s,
      attributes: st.a,
      last_changed: new Date(st.lc * 1000).toISOString(),
    }));
  }

  function pushState(entityId: string, nextState: string, attrs?: Record<string, unknown>) {
    const prev = states[entityId] ?? { s: 'unknown', a: {}, lc: nowSec };
    const next = {
      s: nextState,
      a: { ...prev.a, ...(attrs ?? {}) },
      lc: Math.floor(Date.now() / 1000),
    };
    states[entityId] = next;
    for (const sub of subs.values()) {
      if (sub.ws.readyState !== WebSocket.OPEN) continue;
      if (sub.entityIds.includes(entityId)) {
        sub.ws.send(
          JSON.stringify({
            id: sub.id,
            type: 'event',
            event: { c: { [entityId]: { '+': { s: next.s, a: next.a, lc: next.lc } } } },
          }),
        );
      }
    }
  }

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
        return;
      }
      const id = msg.id as number;
      switch (msg.type) {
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
        case 'config/entity_registry/get_entries': {
          const req = (msg.entity_ids as string[]) ?? [];
          const result: Record<string, RawHaExtendedEntity | null> = {};
          for (const eid of req) {
            const base = entities.find((e) => e.entity_id === eid);
            result[eid] = base ? { ...base, ...(extendedEntities[eid] ?? {}) } : null;
          }
          ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
          return;
        }
        case 'get_states':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: buildFullStates() }));
          return;
        case 'get_config':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { state: 'RUNNING', unit_system: { temperature: '°C' } },
            }),
          );
          return;
        case 'subscribe_entities': {
          const entityIds = (msg.entity_ids as string[]) ?? [];
          subs.set(id, { id, entityIds, ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of entityIds) {
            if (states[eid]) a[eid] = states[eid];
          }
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        case 'subscribe_events':
          subs.set(id, { id, entityIds: [], ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        case 'unsubscribe_events':
          subs.delete(msg.subscription as number);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        case 'call_service': {
          const contextId = `ha_ctx_${ctxSeq++}`;
          serviceCalls.push({
            domain: String(msg.domain),
            service: String(msg.service),
            service_data: (msg.service_data ?? {}) as Record<string, unknown>,
            contextId,
          });
          ws.send(
            JSON.stringify({ id, type: 'result', success: true, result: { context: { id: contextId } } }),
          );
          return;
        }
        case 'config/auth/list':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: [
                { id: 'ha_u_mara', name: 'Mara', is_owner: true, system_generated: false },
                { id: 'ha_u_noor', name: 'Noor', is_owner: false, system_generated: false },
              ],
            }),
          );
          return;
        default:
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    serviceCalls,
    pushState,
    subscribedEntities() {
      const all = new Set<string>();
      for (const s of subs.values()) {
        for (const eid of s.entityIds) all.add(eid);
      }
      return all;
    },
    async close() {
      for (const client of wss.clients) client.terminate();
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
        solar: 1400,
        battery: 300,
        soc: 82,
        grid: -450,
        home: 650,
        generator: null,
        source: 'Grid',
        state: 'Float',
      },
      devices: [
        {
          unit: 225,
          service: 'com.victronenergy.battery',
          name: 'Battery bank',
          kind: 'Battery',
          values: { '/Soc': { value: 82, unit: '%', label: null, writable: false } },
        },
      ],
      alarms: [],
    },
  };
}

const m = useManagedRuntime({ seed: true });
let fakeHa: Awaited<ReturnType<typeof startFakeHaForMembers>>;
let mara: Awaited<ReturnType<typeof m.enroll>>;
let owner: TestSessionClient;
let noorIdentity: ReturnType<typeof testIdentity>;
let noorClient: TestSessionClient;
let noorPrincipalId = '';
let samIdentity: ReturnType<typeof testIdentity>;
let samClient: TestSessionClient;
let samPrincipalId = '';

let haConnId = '';
let victronConnId = '';
let houseId = '';
let haSourceId = '';
let livingRoomId = '';
let hallRoomId = '';

// Device & capability ids populated during setup
const ids = {
  lamp: { dev: '', cap: '' },
  fan: { dev: '', cap: '' },
  blind: { dev: '', cap: '' },
  miscSwitch: { dev: '', cap: '' },
  ownerSwitch: { dev: '', cap: '' },
  thermo: { dev: '', cap: '' },
  lock: { dev: '', cap: '' },
  garage: { dev: '', cap: '' },
  contact: { dev: '', cap: '' },
  gate: { dev: '', btnCap: '', contactCap: '' },
  camera: { dev: '', cap: '' },
  mixed: { dev: '', lampCap: '', lockCap: '' },
  doorBatt: { dev: '', lockCap: '', battCap: '' },
  unplaced: { dev: '', cap: '' },
  victronDev: '',
};

async function ok<T>(client: TestSessionClient, op: string, input: unknown): Promise<T> {
  const res = await client.request(op, input);
  if (res.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(res)}`);
  return res.output as T;
}

async function expectError(client: TestSessionClient, op: string, input: unknown, expectedCode: string) {
  const res = await client.request(op, input);
  expect(res.t, `${op} expected error ${expectedCode}, got ${JSON.stringify(res)}`).toBe('error');
  if (res.t === 'error') {
    expect(res.code, `${op} error code`).toBe(expectedCode);
  }
}

async function joinMember(name: string, access: 'talk' | 'ask' | 'work') {
  const invited = await ok<{ secret: string }>(owner, 'members.invite', { name, access });
  const identity = testIdentity();
  const c = await m.client(identity);
  const joined = await ok<{ accountId: string }>(c, 'enroll.invite.accept', {
    secret: invited.secret,
    name,
    endpoint: { label: `${name}’s phone`, platform: 'web' },
  });
  const [person] = await m.t.services.db
    .select()
    .from(principals)
    .where(and(eq(principals.burrowId, TEST_BURROW_ID), eq(principals.accountId, joined.accountId)));
  if (!person) throw new Error(`member principal missing for ${name}`);
  return { identity, client: c, principalId: person.id, accountId: joined.accountId };
}

beforeAll(async () => {
  fakeHa = await startFakeHaForMembers();
  mara = await m.enroll(IDS.mara);
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(mara);

  const pool = new HaLivePool(
    m.t.services,
    async (_s, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('fake ha open timeout')), deadlineMs);
        ws.once('open', () => {
          clearTimeout(timer);
          resolve();
        });
        ws.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      return haSession(q, 'fake-token', deadlineMs);
    },
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);

  const houseSvc = new HouseService(m.t.services, {
    debounceMs: 30,
    frameThrottleMs: 20,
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

  // Invite Noor (regular member, Dusty access 'ask') and Sam (admin, Dusty access 'work').
  const noor = await joinMember('Noor', 'ask');
  noorIdentity = noor.identity;
  noorClient = noor.client;
  noorPrincipalId = noor.principalId;

  const sam = await joinMember('Sam', 'work');
  samIdentity = sam.identity;
  samClient = sam.client;
  samPrincipalId = sam.principalId;
  await ok(owner, 'members.setRole', { principalId: samPrincipalId, role: 'admin' });

  // Owner sets up House with HA + Victron.
  const setup = await ok<{
    houseId: string;
    sources: { id: string; engine: string }[];
    rooms: { id: string; name: string }[];
  }>(owner, 'house.setup', {
    params: B,
    body: { name: 'Maple House', connectionIds: [haConnId, victronConnId] },
  });
  houseId = setup.houseId;
  haSourceId = setup.sources.find((s) => s.engine === 'homeassistant')?.id ?? '';
  livingRoomId = setup.rooms.find((r) => r.name === 'Living room')?.id ?? '';
  hallRoomId = setup.rooms.find((r) => r.name === 'Hallway')?.id ?? '';
  await waitFor(() => houseSvc.ha.health(haSourceId)?.answering === true);

  // Locate every discovered device & capability by entity id.
  const caps = await m.t.services.db
    .select()
    .from(houseCapabilities)
    .where(eq(houseCapabilities.houseId, houseId));
  const devs = await m.t.services.db.select().from(houseDevices).where(eq(houseDevices.houseId, houseId));
  const capByEntity = (eid: string) => {
    const c = caps.find((x) => x.entityId === eid);
    if (!c) throw new Error(`missing capability for ${eid}`);
    return c;
  };

  ids.lamp = { dev: capByEntity('light.living_lamp').deviceId, cap: capByEntity('light.living_lamp').id };
  ids.fan = { dev: capByEntity('fan.living_fan').deviceId, cap: capByEntity('fan.living_fan').id };
  ids.blind = { dev: capByEntity('cover.living_blind').deviceId, cap: capByEntity('cover.living_blind').id };
  ids.miscSwitch = {
    dev: capByEntity('switch.utility_relay').deviceId,
    cap: capByEntity('switch.utility_relay').id,
  };
  ids.ownerSwitch = {
    dev: capByEntity('switch.server_rack').deviceId,
    cap: capByEntity('switch.server_rack').id,
  };
  ids.thermo = {
    dev: capByEntity('climate.living_thermostat').deviceId,
    cap: capByEntity('climate.living_thermostat').id,
  };
  ids.lock = { dev: capByEntity('lock.front_door').deviceId, cap: capByEntity('lock.front_door').id };
  ids.garage = { dev: capByEntity('cover.garage_door').deviceId, cap: capByEntity('cover.garage_door').id };
  ids.contact = {
    dev: capByEntity('binary_sensor.front_door_contact').deviceId,
    cap: capByEntity('binary_sensor.front_door_contact').id,
  };
  ids.gate = {
    dev: capByEntity('button.driveway_gate').deviceId,
    btnCap: capByEntity('button.driveway_gate').id,
    contactCap: capByEntity('binary_sensor.driveway_gate_contact').id,
  };
  ids.camera = { dev: capByEntity('camera.driveway').deviceId, cap: capByEntity('camera.driveway').id };
  ids.mixed = {
    dev: capByEntity('light.porch_lamp').deviceId,
    lampCap: capByEntity('light.porch_lamp').id,
    lockCap: capByEntity('lock.porch_lock').id,
  };
  ids.doorBatt = {
    dev: capByEntity('lock.back_door').deviceId,
    lockCap: capByEntity('lock.back_door').id,
    battCap: capByEntity('sensor.back_door_battery').id,
  };
  ids.unplaced = { dev: capByEntity('light.attic_lamp').deviceId, cap: capByEntity('light.attic_lamp').id };
  ids.victronDev = devs.find((d) => d.engine === 'victron')?.id ?? '';
  expect(ids.victronDev).toBeTruthy();

  // Owner configures:
  // 1. owner-only class on server rack switch;
  // 2. thermostat climate limits (17–22 °C) for members;
  // 3. gate button as door class + paired contact.
  await ok(owner, 'house.devices.set', {
    params: B,
    body: { deviceId: ids.ownerSwitch.dev, deviceClass: 'owner' },
  });
  await ok(owner, 'house.devices.set', {
    params: B,
    body: { deviceId: ids.thermo.dev, climateLimits: { minTemp: 17, maxTemp: 22, unit: 'C' } },
  });
  await ok(owner, 'house.devices.set', {
    params: B,
    body: {
      deviceId: ids.gate.dev,
      deviceClass: 'door',
      pairedContactId: ids.gate.contactCap,
    },
  });
});

afterAll(async () => {
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
  await fakeHa?.close();
});

describe('Whombat House members (milestone 1b)', () => {
  it('lists members with Dusty access in house.settings and restricts management strictly to the owner (never admins or Dusty)', async () => {
    const settings = await ok<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    expect(settings.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          principalId: noorPrincipalId,
          name: 'Noor',
          access: 'ask',
          role: 'member',
          permissions: EMPTY_HOUSE_PERMISSIONS,
          defaultForYou: [],
        }),
        expect.objectContaining({
          principalId: samPrincipalId,
          name: 'Sam',
          access: 'work',
          role: 'admin',
          permissions: EMPTY_HOUSE_PERMISSIONS,
          defaultForYou: [],
        }),
      ]),
    );

    // Neither a regular member nor an admin may call house.permissions.set or any other owner-only House op.
    const ownerOnlyCalls: [string, unknown][] = [
      ['house.settings', { params: B }],
      ['house.devices', { params: B, query: {} }],
      ['house.setup', { params: B, body: { name: 'X', connectionIds: [] } }],
      ['house.remove', { params: B, body: { name: 'Maple House' } }],
      ['house.rooms.set', { params: B, body: { revision: 1 } }],
      ['house.devices.set', { params: B, body: { deviceId: ids.lamp.dev, name: 'Hacked' } }],
      ['house.people.set', { params: B, body: { mappings: [] } }],
      [
        'house.permissions.set',
        { params: B, body: { principalId: noorPrincipalId, permissions: FULL_HOUSE_PERMISSIONS } },
      ],
    ];
    for (const [op, input] of ownerOnlyCalls) {
      await expectError(noorClient, op, input, 'unknown_op');
      await expectError(samClient, op, input, 'unknown_op');
    }

    // Dusty (the assistant) cannot call house.permissions.set either.
    const [maraAccount] = await m.t.services.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, mara.accountId))
      .limit(1);
    expect(maraAccount).toBeDefined();
    if (!maraAccount) throw new Error('expected Mara account');
    const dustyRes = await m.runtime.dispatcher.runForAssistant(
      maraAccount,
      IDS.dusty,
      'house.permissions.set',
      { params: B, body: { principalId: noorPrincipalId, permissions: FULL_HOUSE_PERMISSIONS } },
    );
    expect(dustyRes.type).toBe('error');
    if (dustyRes.type === 'error') expect(dustyRes.code).toBe('forbidden');

    // Every permission requires `see`: sending `see: false` with others `true` normalizes everything to `false`.
    const normalized = await ok<HousePermissionsSetResponse>(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { see: false, use: true, doors: true, cameras: true, alerts: true, technical: true },
      },
    });
    expect(normalized.member.permissions).toEqual(EMPTY_HOUSE_PERMISSIONS);

    const [audit] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.permissions_set')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(audit?.where).toBe('House');
    expect(audit?.aboutId).toBe(noorPrincipalId);
  });

  it('enforces every capability & permission row and answers "not found" everywhere a member cannot see', async () => {
    // 1. Without `see`: status is `{ exists: false }`, every other op & house: subscribe answers `not_found`.
    const noSeeStatus = await ok<HouseStatusResponse>(noorClient, 'house.status', { params: B });
    expect(noSeeStatus).toEqual({ exists: false });

    await expectError(noorClient, 'house.overview', { params: B }, 'not_found');
    await expectError(
      noorClient,
      'house.room',
      { params: { ...B, roomId: livingRoomId }, query: {} },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.device',
      { params: { ...B, deviceId: ids.lamp.dev }, query: {} },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: { deviceId: ids.lamp.dev, capabilityId: ids.lamp.cap, action: { kind: 'turn_off' } },
      },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.door',
      {
        params: B,
        body: {
          deviceId: ids.lock.dev,
          capabilityId: ids.lock.cap,
          action: { kind: 'door', command: 'unlock' },
        },
      },
      'not_found',
    );
    await expectError(noorClient, 'house.forYou.set', { params: B, body: { tiles: [] } }, 'not_found');
    await expectError(noorClient, 'house.watch', { roomId: livingRoomId }, 'not_found');
    // Clearing watch (`roomId: null`) stays harmless.
    expect(await ok(noorClient, 'house.watch', { roomId: null })).toEqual({ ok: true, roomId: null });
    // Another burrow slug answers `not_found` on `house.status`.
    await expectError(noorClient, 'house.status', { params: { burrow: 'other-burrow' } }, 'not_found');

    noorClient.send({ t: 'subscribe', sub: 'no-see-house', topics: [topics.house(TEST_BURROW_ID)] });
    const deniedSub = await noorClient.waitFor((x) => x.t === 'subscribed' && x.sub === 'no-see-house');
    expect(deniedSub.t === 'subscribed' && deniedSub.denied).toEqual([
      { topic: topics.house(TEST_BURROW_ID), reason: 'not_found' },
    ]);

    // 2. Grant `see` ONLY.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: { principalId: noorPrincipalId, permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true } },
    });

    const seeStatus = await ok<HouseStatusResponse>(noorClient, 'house.status', { params: B });
    expect(seeStatus).toMatchObject({
      exists: true,
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    });

    const seeOverview = await ok<HouseOverview>(noorClient, 'house.overview', { params: B });
    expect(seeOverview.doors).toBeNull();
    expect(seeOverview.technical).toBeNull();
    expect(seeOverview.summary.gridPower).toBeNull();
    expect(seeOverview.summary.needsLookCount).toBeNull();

    const living = await ok<HouseRoomDetail>(noorClient, 'house.room', {
      params: { ...B, roomId: livingRoomId },
      query: {},
    });
    const livingIds = living.devices.map((d) => d.id);
    // A switch nobody marked is everyday, so members see it like the lamp.
    expect(livingIds).toEqual(
      expect.arrayContaining([ids.lamp.dev, ids.fan.dev, ids.blind.dev, ids.thermo.dev, ids.miscSwitch.dev]),
    );
    // The owner-only switch and the unplaced lamp stay hidden from members.
    expect(livingIds).not.toContain(ids.ownerSwitch.dev);
    expect(livingIds).not.toContain(ids.unplaced.dev);
    // Every capability is read-only without `use`.
    expect(living.devices.find((d) => d.id === ids.lamp.dev)?.capabilities[0]?.canAct).toBe(false);

    const hall = await ok<HouseRoomDetail>(noorClient, 'house.room', {
      params: { ...B, roomId: hallRoomId },
      query: {},
    });
    const hallIds = hall.devices.map((d) => d.id);
    // Doors, door contacts, door+battery, cameras all hidden; mixed device shows ONLY its light!
    expect(hallIds).toEqual([ids.mixed.dev]);
    expect(hall.devices[0]?.capabilities.map((c) => c.id)).toEqual([ids.mixed.lampCap]);

    // Direct `house.device` on every hidden device answers `not_found`.
    for (const hiddenDev of [
      ids.lock.dev,
      ids.garage.dev,
      ids.contact.dev,
      ids.gate.dev,
      ids.camera.dev,
      ids.doorBatt.dev,
      ids.ownerSwitch.dev,
      ids.unplaced.dev,
      ids.victronDev,
    ]) {
      await expectError(
        noorClient,
        'house.device',
        { params: { ...B, deviceId: hiddenDev }, query: {} },
        'not_found',
      );
    }
    // Mixed device detail returns ONLY the lamp capability.
    const mixedDetail = await ok<HouseDeviceDetail>(noorClient, 'house.device', {
      params: { ...B, deviceId: ids.mixed.dev },
      query: {},
    });
    expect(mixedDetail.device.capabilities.map((c) => c.id)).toEqual([ids.mixed.lampCap]);

    // Actions on hidden devices/capabilities answer `not_found`; actions on visible everyday devices answer `forbidden` (no `use`).
    await expectError(
      noorClient,
      'house.door',
      {
        params: B,
        body: {
          deviceId: ids.lock.dev,
          capabilityId: ids.lock.cap,
          action: { kind: 'door', command: 'unlock' },
        },
      },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.door',
      {
        params: B,
        body: {
          deviceId: ids.mixed.dev,
          capabilityId: ids.mixed.lockCap,
          action: { kind: 'door', command: 'unlock' },
        },
      },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: {
          deviceId: ids.ownerSwitch.dev,
          capabilityId: ids.ownerSwitch.cap,
          action: { kind: 'turn_off' },
        },
      },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: { deviceId: ids.unplaced.dev, capabilityId: ids.unplaced.cap, action: { kind: 'turn_on' } },
      },
      'not_found',
    );
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: { deviceId: ids.lamp.dev, capabilityId: ids.lamp.cap, action: { kind: 'turn_off' } },
      },
      'forbidden',
    );

    // For you pins for invisible targets answer `not_found`.
    for (const tile of [
      { kind: 'door', deviceId: ids.lock.dev, capabilityId: ids.lock.cap },
      { kind: 'device', deviceId: ids.camera.dev },
      { kind: 'device', deviceId: ids.ownerSwitch.dev },
      { kind: 'device', deviceId: ids.unplaced.dev },
      { kind: 'technical' },
      { kind: 'room', roomId: 'hrm_missing00000' },
    ]) {
      await expectError(noorClient, 'house.forYou.set', { params: B, body: { tiles: [tile] } }, 'not_found');
    }

    // 3. Grant `see + use`: everyday controls work, an unmarked switch too; climate mode stays refused; climate limits enforced!
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
      },
    });

    // Watch Living room (as the app does when opening the room) so cover/fan live attributes are loaded.
    expect(await ok(noorClient, 'house.watch', { roomId: livingRoomId })).toEqual({
      ok: true,
      roomId: livingRoomId,
    });
    const svc = houseServiceFor(m.t.services);
    await waitFor(() => svc.ha.rawStateOf(haSourceId, 'cover.living_blind') !== null);

    const callsBefore = fakeHa.serviceCalls.length;
    const lampAct = await ok<HouseActionResult>(noorClient, 'house.act', {
      params: B,
      body: { deviceId: ids.lamp.dev, capabilityId: ids.lamp.cap, action: { kind: 'turn_off' } },
    });
    expect(lampAct.outcome).toBe('done');
    const fanAct = await ok<HouseActionResult>(noorClient, 'house.act', {
      params: B,
      body: { deviceId: ids.fan.dev, capabilityId: ids.fan.cap, action: { kind: 'turn_on' } },
    });
    expect(fanAct.outcome).toBe('done');
    const blindAct = await ok<HouseActionResult>(noorClient, 'house.act', {
      params: B,
      body: {
        deviceId: ids.blind.dev,
        capabilityId: ids.blind.cap,
        action: { kind: 'set_cover', position: 50 },
      },
    });
    expect(blindAct.outcome).toBe('done');
    const thermoOk = await ok<HouseActionResult>(noorClient, 'house.act', {
      params: B,
      body: {
        deviceId: ids.thermo.dev,
        capabilityId: ids.thermo.cap,
        action: { kind: 'set_temperature', temperature: 21 },
      },
    });
    expect(thermoOk.outcome).toBe('done');
    expect(fakeHa.serviceCalls.length).toBe(callsBefore + 4);

    // Thermostat outside owner's 17–22°C limits is refused; thermostat mode change is owner-only.
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: {
          deviceId: ids.thermo.dev,
          capabilityId: ids.thermo.cap,
          action: { kind: 'set_temperature', temperature: 25 },
        },
      },
      'forbidden',
    );
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: {
          deviceId: ids.thermo.dev,
          capabilityId: ids.thermo.cap,
          action: { kind: 'set_climate_mode', mode: 'off' },
        },
      },
      'forbidden',
    );
    // A switch nobody marked is everyday: a member with `use` switches it without asking.
    const unmarkedAct = await ok<HouseActionResult>(noorClient, 'house.act', {
      params: B,
      body: { deviceId: ids.miscSwitch.dev, capabilityId: ids.miscSwitch.cap, action: { kind: 'turn_on' } },
    });
    expect(unmarkedAct.outcome).toBe('done');
    // Once the owner marks it Only me, it answers `not_found`; marked everyday again, it works again.
    await ok(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: ids.miscSwitch.dev, deviceClass: 'owner' },
    });
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: {
          deviceId: ids.miscSwitch.dev,
          capabilityId: ids.miscSwitch.cap,
          action: { kind: 'turn_off' },
        },
      },
      'not_found',
    );
    await ok(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: ids.miscSwitch.dev, deviceClass: 'everyday' },
    });
    const classifiedAct = await ok<HouseActionResult>(noorClient, 'house.act', {
      params: B,
      body: { deviceId: ids.miscSwitch.dev, capabilityId: ids.miscSwitch.cap, action: { kind: 'turn_off' } },
    });
    expect(classifiedAct.outcome).toBe('done');

    // 4. Grant `see + doors`: locks, garage, contacts, pulse door, door+battery & mixed lock appear and act via `house.door`.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
      },
    });
    const doorsOverview = await ok<HouseOverview>(noorClient, 'house.overview', { params: B });
    expect(doorsOverview.doors?.map((d) => d.capabilityId)).toEqual(
      expect.arrayContaining([
        ids.lock.cap,
        ids.garage.cap,
        ids.gate.btnCap,
        ids.mixed.lockCap,
        ids.doorBatt.lockCap,
      ]),
    );
    expect(doorsOverview.technical).toBeNull();
    await expectError(
      noorClient,
      'house.device',
      { params: { ...B, deviceId: ids.camera.dev }, query: {} },
      'not_found',
    );

    const doorRes = await ok<HouseActionResult>(noorClient, 'house.door', {
      params: B,
      body: {
        deviceId: ids.lock.dev,
        capabilityId: ids.lock.cap,
        action: { kind: 'door', command: 'unlock' },
      },
    });
    expect(doorRes.outcome).toBe('done');
    await waitFor(() => svc.ha.rawStateOf(haSourceId, 'binary_sensor.driveway_gate_contact') !== null);
    const pulseRes = await ok<HouseActionResult>(noorClient, 'house.door', {
      params: B,
      body: {
        deviceId: ids.gate.dev,
        capabilityId: ids.gate.btnCap,
        action: { kind: 'door', command: 'open' },
      },
    });
    expect(pulseRes.outcome).toBe('done');
    // Cannot act on lock through house.act.
    await expectError(
      noorClient,
      'house.act',
      {
        params: B,
        body: { deviceId: ids.lock.dev, capabilityId: ids.lock.cap, action: { kind: 'turn_on' } },
      },
      'bad_request',
    );

    // 5. Grant `see + cameras`: camera visible, read-only.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, cameras: true },
      },
    });
    const camDetail = await ok<HouseDeviceDetail>(noorClient, 'house.device', {
      params: { ...B, deviceId: ids.camera.dev },
      query: {},
    });
    expect(camDetail.device.id).toBe(ids.camera.dev);
    expect(camDetail.device.capabilities[0]?.canAct).toBe(false);

    // 6. Grant `see + alerts`: needsLookCount is populated (number, not null).
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, alerts: true },
      },
    });
    const alertsOverview = await ok<HouseOverview>(noorClient, 'house.overview', { params: B });
    expect(typeof alertsOverview.summary.needsLookCount).toBe('number');
    expect(alertsOverview.summary.gridPower).toBeNull();

    // 7. Grant `see + technical`: Technical section, grid power, Victron device & technical For you tile work!
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, technical: true },
      },
    });
    const techOverview = await ok<HouseOverview>(noorClient, 'house.overview', { params: B });
    expect(techOverview.technical?.length).toBeGreaterThan(0);
    expect(techOverview.summary.gridPower).not.toBeNull();
    const vicDetail = await ok<HouseDeviceDetail>(noorClient, 'house.device', {
      params: { ...B, deviceId: ids.victronDev },
      query: {},
    });
    expect(vicDetail.device.id).toBe(ids.victronDev);
    const pinnedTech = await ok<{ tiles: { kind: string }[] }>(noorClient, 'house.forYou.set', {
      params: B,
      body: { tiles: [{ kind: 'technical' }] },
    });
    expect(pinnedTech.tiles.map((t) => t.kind)).toEqual(['technical']);
    await ok(noorClient, 'house.watch', { roomId: null });
  });

  it('starts a member’s For you from the owner’s defaultForYou until the member saves their own row', async () => {
    // Owner sets Sam's starting tiles (`defaultForYou`) including a room and a door while Sam has `see` only.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: samPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
        defaultForYou: [
          { kind: 'room', roomId: livingRoomId },
          { kind: 'door', deviceId: ids.lock.dev, capabilityId: ids.lock.cap },
        ],
      },
    });

    // Without `doors`, projection shows only the room from `defaultForYou`.
    const first = await ok<HouseOverview>(samClient, 'house.overview', { params: B });
    expect(first.forYou.map((t) => t.kind)).toEqual(['room']);

    // Once owner grants `doors` (without touching `defaultForYou`), both default tiles appear.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: samPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
      },
    });
    const second = await ok<HouseOverview>(samClient, 'house.overview', { params: B });
    expect(second.forYou.map((t) => t.kind)).toEqual(['room', 'door']);

    // Sam saves his own For you -> replaces fallback without changing the owner's or Noor's rows.
    await ok(samClient, 'house.forYou.set', {
      params: B,
      body: { tiles: [{ kind: 'device', deviceId: ids.lamp.dev }] },
    });
    const third = await ok<HouseOverview>(samClient, 'house.overview', { params: B });
    expect(third.forYou.map((t) => t.kind)).toEqual(['device']);

    // Sam explicitly clears his own For you (`[]`) -> stays empty, never falls back to `defaultForYou`.
    await ok(samClient, 'house.forYou.set', { params: B, body: { tiles: [] } });
    const cleared = await ok<HouseOverview>(samClient, 'house.overview', { params: B });
    expect(cleared.forYou).toEqual([]);
  });

  it('refuses an action in the continuation without calling HA when a member’s permission is revoked between commit and continuation', async () => {
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
      },
    });

    const commitWithoutComplete = async <C extends typeof houseAct | typeof houseDoor>(
      cmd: C,
      input: Parameters<C['apply']>[2],
    ) => {
      const completions: (() => Promise<string[]>)[] = [];
      const res = await m.t.services.db.transaction(async (tx) =>
        cmd.apply(
          tx,
          {
            tx,
            services: m.t.services,
            burrowId: TEST_BURROW_ID,
            burrow: { id: TEST_BURROW_ID } as never,
            actor: { id: noorPrincipalId, kind: 'person' } as never,
            onBehalfOf: null,
            now: m.t.services.clock(),
            complete: (fn: () => Promise<string[]>) => completions.push(fn),
            after: () => undefined,
            beforeCommit: () => undefined,
            background: () => undefined,
            emit: async () => '',
            publish: () => undefined,
            append: async () => '',
            eventIds: [],
            decision: null,
            requirement: 'none',
            approvalId: null,
          } as unknown as Parameters<C['apply']>[1],
          input as never,
        ),
      );
      expect(completions).toHaveLength(1);
      return { res, runContinuation: completions[0] as () => Promise<string[]> };
    };

    // Case 1: `use` revoked between commit and continuation of `house.act`.
    const calls1 = fakeHa.serviceCalls.length;
    const act1 = await commitWithoutComplete(houseAct, {
      deviceId: ids.lamp.dev,
      capabilityId: ids.lamp.cap,
      action: { kind: 'turn_on' },
    });
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: false, doors: true },
      },
    });
    await act1.runContinuation();
    expect(act1.res.outcome).toBe('failed');
    expect(act1.res.errorCode).toBe('not_allowed');
    expect(fakeHa.serviceCalls.length).toBe(calls1);
    const [row1] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, act1.res.actionId));
    expect(row1).toMatchObject({ state: 'failed', errorCode: 'not_allowed' });

    // Case 2: `doors` revoked between commit and continuation of `house.door`.
    const calls2 = fakeHa.serviceCalls.length;
    const door2 = await commitWithoutComplete(houseDoor, {
      deviceId: ids.lock.dev,
      capabilityId: ids.lock.cap,
      action: { kind: 'door', command: 'unlock' },
    });
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: false, doors: false },
      },
    });
    await door2.runContinuation();
    expect(door2.res.outcome).toBe('failed');
    expect(door2.res.errorCode).toBe('not_allowed');
    expect(fakeHa.serviceCalls.length).toBe(calls2);

    // Case 3: `see` revoked entirely between commit and continuation of `house.act`.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
      },
    });
    const calls3 = fakeHa.serviceCalls.length;
    const act3 = await commitWithoutComplete(houseAct, {
      deviceId: ids.lamp.dev,
      capabilityId: ids.lamp.cap,
      action: { kind: 'turn_off' },
    });
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: { principalId: noorPrincipalId, permissions: EMPTY_HOUSE_PERMISSIONS },
    });
    await act3.runContinuation();
    expect(act3.res.outcome).toBe('failed');
    expect(act3.res.errorCode).toBe('not_allowed');
    expect(fakeHa.serviceCalls.length).toBe(calls3);
  });

  it('delivers house.changed only to the changed member, drops queued frames, resets their open house views, and leaves others running', async () => {
    // Give both Noor and Sam House access (`see + doors`).
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
      },
    });
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: samPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
      },
    });

    const ownerEvents: { topic: string; event: RealtimeEvent }[] = [];
    const noorEvents: { topic: string; event: RealtimeEvent }[] = [];
    const samEvents: { topic: string; event: RealtimeEvent }[] = [];

    const drainInto = (client: TestSessionClient, bucket: { topic: string; event: RealtimeEvent }[]) => {
      for (const frame of client.received.splice(0)) {
        if (frame.t === 'event') {
          bucket.push({ topic: frame.topic, event: frame.event as RealtimeEvent });
        }
      }
    };

    const ownerSub = await m.client(mara);
    const noorSub = await m.client(noorIdentity);
    const samSub = await m.client(samIdentity);

    const houseTopic = topics.house(TEST_BURROW_ID);
    ownerSub.send({ t: 'subscribe', sub: 'o1', topics: [topics.me(IDS.mara), houseTopic] });
    noorSub.send({ t: 'subscribe', sub: 'n1', topics: [topics.me(noorPrincipalId), houseTopic] });
    samSub.send({ t: 'subscribe', sub: 's1', topics: [topics.me(samPrincipalId), houseTopic] });

    await ownerSub.waitFor((x) => x.t === 'subscribed' && x.sub === 'o1');
    const nAck = await noorSub.waitFor((x) => x.t === 'subscribed' && x.sub === 'n1');
    const sAck = await samSub.waitFor((x) => x.t === 'subscribed' && x.sub === 's1');
    expect(nAck.t === 'subscribed' && nAck.denied).toEqual([]);
    expect(sAck.t === 'subscribed' && sAck.denied).toEqual([]);

    // Noor watches Living room so we can also confirm her watch is cleared on `see` revocation.
    await ok(noorSub, 'house.watch', { roomId: livingRoomId });
    await waitFor(() => {
      drainInto(noorSub, noorEvents);
      return noorEvents.some((e) => e.event.type === 'house.update');
    });
    drainInto(ownerSub, ownerEvents);
    drainInto(samSub, samEvents);
    ownerEvents.length = 0;
    noorEvents.length = 0;
    samEvents.length = 0;

    // 1. Trigger a live update AND immediately revoke Noor's `doors` (keeping `see: true`):
    //    - Noor gets content-free `house.changed` on `me:noor` and targeted `house.reset` on `house:`;
    //    - Sam and Owner get NO `house.changed` and NO `house.reset`;
    //    - Next live update carries `doors: null` for Noor, while Sam still gets `doors`!
    const svc = houseServiceFor(m.t.services);
    svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: false },
      },
    });
    await m.runtime.events.flushed();

    await waitFor(() => {
      drainInto(noorSub, noorEvents);
      return (
        noorEvents.some((e) => e.topic === topics.me(noorPrincipalId) && e.event.type === 'house.changed') &&
        noorEvents.some((e) => e.topic === houseTopic && e.event.type === 'house.reset')
      );
    });
    drainInto(ownerSub, ownerEvents);
    drainInto(samSub, samEvents);

    const noorChanged = noorEvents.find((e) => e.event.type === 'house.changed');
    expect(noorChanged?.event).toEqual({ type: 'house.changed' });
    expect(ownerEvents.some((e) => e.event.type === 'house.changed' || e.event.type === 'house.reset')).toBe(
      false,
    );
    expect(samEvents.some((e) => e.event.type === 'house.changed' || e.event.type === 'house.reset')).toBe(
      false,
    );

    // Next live update projects doors: null for Noor and full doors for Sam!
    noorEvents.length = 0;
    samEvents.length = 0;
    fakeHa.pushState('light.living_lamp', 'off');
    await waitFor(() => {
      drainInto(noorSub, noorEvents);
      drainInto(samSub, samEvents);
      return (
        noorEvents.some((e) => e.event.type === 'house.update') &&
        samEvents.some((e) => e.event.type === 'house.update')
      );
    });
    const noorNextFrame = noorEvents.find((e) => e.event.type === 'house.update');
    expect(noorNextFrame?.event.type === 'house.update' && noorNextFrame.event.doors).toBeNull();
    // Sam's subscription kept running undisturbed!
    expect(samEvents.some((e) => e.event.type === 'house.update')).toBe(true);

    // 2. Now revoke Noor's `see` completely while a live update is published:
    //    - Noor gets `house.changed` + targeted `house.reset`;
    //    - Any subsequent live updates reach Sam & Owner, NEVER Noor!
    noorEvents.length = 0;
    samEvents.length = 0;
    ownerEvents.length = 0;

    svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: { principalId: noorPrincipalId, permissions: EMPTY_HOUSE_PERMISSIONS },
    });
    await m.runtime.events.flushed();

    await waitFor(() => {
      drainInto(noorSub, noorEvents);
      return (
        noorEvents.some((e) => e.event.type === 'house.changed') &&
        noorEvents.some((e) => e.event.type === 'house.reset')
      );
    });

    // Trigger another live change after revocation -> Sam & Owner receive it; Noor receives ZERO updates!
    noorEvents.length = 0;
    samEvents.length = 0;
    ownerEvents.length = 0;
    fakeHa.pushState('light.living_lamp', 'on');
    await waitFor(() => {
      drainInto(samSub, samEvents);
      drainInto(ownerSub, ownerEvents);
      return (
        samEvents.some((e) => e.event.type === 'house.update') &&
        ownerEvents.some((e) => e.event.type === 'house.update')
      );
    });
    await m.runtime.events.flushed();
    drainInto(noorSub, noorEvents);
    expect(noorEvents.filter((e) => e.event.type === 'house.update')).toEqual([]);
  });

  it('refreshes HA base subscriptions when see changes and delivers live frames without reconnecting when first granted see', async () => {
    // 1. Start with Noor having `see: false` and a non-base device (`fan.living_fan`) in `defaultForYou`.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: EMPTY_HOUSE_PERMISSIONS,
        defaultForYou: [{ kind: 'device', deviceId: ids.fan.dev }],
      },
    });
    // Wait until HA base subscriptions settle without `fan.living_fan` (Noor has no `see` yet,
    // and `fan.living_fan` is not a light/door/climate/temp/technical entity).
    await waitFor(() => !fakeHa.subscribedEntities().has('fan.living_fan'));

    // 2. Noor connects and subscribes to `me:` + `house:` while `see: false`: `house:` is denied.
    const houseTopic = topics.house(TEST_BURROW_ID);
    const noorLive = await m.client(noorIdentity);
    noorLive.send({
      t: 'subscribe',
      sub: 'n-first-see',
      topics: [topics.me(noorPrincipalId), houseTopic],
    });
    const firstAck = await noorLive.waitFor((x) => x.t === 'subscribed' && x.sub === 'n-first-see');
    expect(firstAck.t === 'subscribed' && firstAck.denied).toEqual([
      { topic: houseTopic, reason: 'not_found' },
    ]);
    const cursorAfterDenied = firstAck.t === 'subscribed' ? firstAck.cursor : undefined;
    noorLive.received.length = 0;

    // 3. Owner grants `see: true` WITHOUT resending `defaultForYou`:
    //    - HA base subscriptions refresh to watch `fan.living_fan`;
    //    - Noor receives `house.changed` on `me:`;
    //    - Re-subscribing on the same open connection grants `house:` and live HA updates arrive immediately!
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
      },
    });
    await m.runtime.events.flushed();

    // Pre-picked `defaultForYou` tile (`fan.living_fan`) is now watched in HA!
    await waitFor(() => fakeHa.subscribedEntities().has('fan.living_fan'));

    const changedMsg = await noorLive.waitFor(
      (x) =>
        x.t === 'event' &&
        x.topic === topics.me(noorPrincipalId) &&
        (x.event as RealtimeEvent).type === 'house.changed',
    );
    const resumeCursor =
      changedMsg.t === 'event' && 'cursor' in changedMsg ? changedMsg.cursor : cursorAfterDenied;

    // Re-subscribe on the same open connection (no reconnect): `house:` is now accepted.
    noorLive.send({
      t: 'subscribe',
      sub: 'n-first-see',
      topics: [topics.me(noorPrincipalId), houseTopic],
      after: resumeCursor,
    });
    const secondAck = await noorLive.waitFor((x) => x.t === 'subscribed' && x.sub === 'n-first-see');
    expect(secondAck.t === 'subscribed' && secondAck.denied).toEqual([]);

    // Push a state change on both `light.living_lamp` and `fan.living_fan` -> live `house.update` arrives!
    noorLive.received.length = 0;
    fakeHa.pushState('fan.living_fan', 'on');
    fakeHa.pushState('light.living_lamp', 'off');
    const frame = await noorLive.waitFor(
      (x) => x.t === 'event' && x.topic === houseTopic && (x.event as RealtimeEvent).type === 'house.update',
    );
    expect(frame.t === 'event' && (frame.event as RealtimeEvent).type).toBe('house.update');

    // Clean up Noor's defaultForYou so later tests start tidy.
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: EMPTY_HOUSE_PERMISSIONS,
        defaultForYou: [],
      },
    });
  });

  it('hides House and house.changed from a member on an app below HOUSE_MEMBERS_MINOR while keeping House working for an owner at HOUSE_MINOR', async () => {
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: { principalId: noorPrincipalId, permissions: FULL_HOUSE_PERMISSIONS },
    });

    const olderMember = await m.client(noorIdentity, { minor: HOUSE_MEMBERS_MINOR - 1 });
    const olderOwner = await m.client(mara, { minor: HOUSE_MINOR });

    // Owner at HOUSE_MINOR (42) still gets House.
    expect(await ok<HouseStatusResponse>(olderOwner, 'house.status', { params: B })).toMatchObject({
      exists: true,
      role: 'owner',
    });

    // Member at HOUSE_MEMBERS_MINOR - 1 (45) gets no House anywhere.
    expect(await ok<HouseStatusResponse>(olderMember, 'house.status', { params: B })).toEqual({
      exists: false,
    });
    await expectError(olderMember, 'house.overview', { params: B }, 'not_found');
    await expectError(
      olderMember,
      'house.room',
      { params: { ...B, roomId: livingRoomId }, query: {} },
      'not_found',
    );
    await expectError(
      olderMember,
      'house.device',
      { params: { ...B, deviceId: ids.lamp.dev }, query: {} },
      'not_found',
    );
    await expectError(
      olderMember,
      'house.act',
      {
        params: B,
        body: { deviceId: ids.lamp.dev, capabilityId: ids.lamp.cap, action: { kind: 'turn_off' } },
      },
      'not_found',
    );
    await expectError(olderMember, 'house.forYou.set', { params: B, body: { tiles: [] } }, 'not_found');
    await expectError(olderMember, 'house.watch', { roomId: livingRoomId }, 'not_found');

    // Subscribing to `house:` is denied as `not_found`, and `me:` receives ZERO `house.changed` frames.
    olderMember.send({
      t: 'subscribe',
      sub: 'old-m',
      topics: [topics.me(noorPrincipalId), topics.house(TEST_BURROW_ID)],
    });
    const subAck = await olderMember.waitFor((x) => x.t === 'subscribed' && x.sub === 'old-m');
    expect(subAck.t === 'subscribed' && subAck.denied).toEqual([
      { topic: topics.house(TEST_BURROW_ID), reason: 'not_found' },
    ]);

    // Trigger a permission change while olderMember follows `me:noor` and a current client also follows `me:noor`.
    const currentMember = await m.client(noorIdentity, { minor: HOUSE_MEMBERS_MINOR });
    currentMember.send({ t: 'subscribe', sub: 'new-m', topics: [topics.me(noorPrincipalId)] });
    await currentMember.waitFor((x) => x.t === 'subscribed' && x.sub === 'new-m');

    olderMember.received.length = 0;
    currentMember.received.length = 0;

    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
      },
    });
    await m.runtime.events.flushed();

    // Current app received `house.changed`; older app received ZERO `house.changed` events!
    await waitFor(() =>
      currentMember.received.some(
        (f) => f.t === 'event' && (f.event as { type?: string }).type === 'house.changed',
      ),
    );
    expect(
      olderMember.received.some(
        (f) => f.t === 'event' && (f.event as { type?: string }).type === 'house.changed',
      ),
    ).toBe(false);
  });

  it('never caches stale member permissions when lowered during a non-forced house.reset deliver or during subscribe', async () => {
    const houseTopic = topics.house(TEST_BURROW_ID);
    const svc = houseServiceFor(m.t.services);

    try {
      // Window 1: non-forced `house.reset` in `deliver` looks up old `{ see: true, doors: true }`,
      // and the owner lowers `doors` to `false` before `deliver` resumes.
      await ok(owner, 'house.permissions.set', {
        params: B,
        body: {
          principalId: noorPrincipalId,
          permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
        },
      });
      const noorDeliverRace = await m.client(noorIdentity);
      noorDeliverRace.send({
        t: 'subscribe',
        sub: 'race-deliver',
        topics: [topics.me(noorPrincipalId), houseTopic],
      });
      const ack1 = await noorDeliverRace.waitFor((x) => x.t === 'subscribed' && x.sub === 'race-deliver');
      expect(ack1.t === 'subscribed' && ack1.denied).toEqual([]);

      // Clear `sub.houseViewers` via a forced member reset (which skips the viewer lookup cache) so the
      // next non-forced `house.reset` must hit `houseViewerFor` inside `deliver`.
      await ok(owner, 'house.permissions.set', {
        params: B,
        body: {
          principalId: noorPrincipalId,
          permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
        },
      });
      await m.runtime.events.flushed();

      let deliverPaused!: () => void;
      const deliverLookupReady = new Promise<void>((resolve) => {
        deliverPaused = resolve;
      });
      let releaseDeliver!: () => void;
      const deliverGate = new Promise<void>((resolve) => {
        releaseDeliver = resolve;
      });
      let deliverHookHits = 0;
      m.runtime.events.setHouseViewerLookupHookForTest(async (info) => {
        if (
          info.phase === 'deliver' &&
          info.principalId === noorPrincipalId &&
          info.eventType === 'house.reset' &&
          deliverHookHits === 0
        ) {
          deliverHookHits += 1;
          deliverPaused();
          await deliverGate;
        }
      });

      // Trigger a non-forced `house.reset` (as `house.rooms.set` does) and wait until `deliver` has read
      // `{ see: true, doors: true }` and paused right before caching it.
      svc.emitReset(TEST_BURROW_ID, 99, houseId);
      await deliverLookupReady;

      // Lower Noor's permissions while `deliver` is paused.
      await ok(owner, 'house.permissions.set', {
        params: B,
        body: {
          principalId: noorPrincipalId,
          permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: false },
        },
      });
      releaseDeliver();
      m.runtime.events.setHouseViewerLookupHookForTest(null);
      await m.runtime.events.flushed();

      // The next live update must re-read fresh permissions (`doors: null`), never use the stale cached viewer.
      noorDeliverRace.received.length = 0;
      fakeHa.pushState('light.living_lamp', 'on');
      const frameAfterDeliverRace = await noorDeliverRace.waitFor(
        (x) =>
          x.t === 'event' && x.topic === houseTopic && (x.event as RealtimeEvent).type === 'house.update',
      );
      expect(deliverHookHits).toBe(1);
      expect(
        frameAfterDeliverRace.t === 'event' &&
          (frameAfterDeliverRace.event as RealtimeEvent).type === 'house.update' &&
          (frameAfterDeliverRace.event as Extract<RealtimeEvent, { type: 'house.update' }>).doors,
      ).toBeNull();

      // Window 2: `subscribe` looks up `{ see: true, doors: true }` before `this.subs.add(sub)`,
      // and the owner lowers `doors` to `false` before `subscribe` finishes registering the subscription.
      await ok(owner, 'house.permissions.set', {
        params: B,
        body: {
          principalId: noorPrincipalId,
          permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
        },
      });
      await m.runtime.events.flushed();

      let subPaused!: () => void;
      const subLookupReady = new Promise<void>((resolve) => {
        subPaused = resolve;
      });
      let releaseSub!: () => void;
      const subGate = new Promise<void>((resolve) => {
        releaseSub = resolve;
      });
      let subHookHits = 0;
      m.runtime.events.setHouseViewerLookupHookForTest(async (info) => {
        if (info.phase === 'subscribe' && info.principalId === noorPrincipalId && subHookHits === 0) {
          subHookHits += 1;
          subPaused();
          await subGate;
        }
      });

      const noorSubRace = await m.client(noorIdentity);
      noorSubRace.send({
        t: 'subscribe',
        sub: 'race-sub',
        topics: [topics.me(noorPrincipalId), houseTopic],
      });
      await subLookupReady;

      // Lower Noor's permissions while `subscribe` is paused before `this.subs.add(sub)`.
      await ok(owner, 'house.permissions.set', {
        params: B,
        body: {
          principalId: noorPrincipalId,
          permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: false },
        },
      });
      releaseSub();
      m.runtime.events.setHouseViewerLookupHookForTest(null);

      const ack2 = await noorSubRace.waitFor((x) => x.t === 'subscribed' && x.sub === 'race-sub');
      expect(ack2.t === 'subscribed' && ack2.denied).toEqual([]);
      await m.runtime.events.flushed();

      // The first live update on this newly registered subscription (the one a new subscription is sent, or the
      // lamp's) must see `doors: null`, never the stale viewer, and no later frame may show doors either.
      fakeHa.pushState('light.living_lamp', 'off');
      const isHouseUpdate = (x: (typeof noorSubRace.received)[number]) =>
        x.t === 'event' && x.topic === houseTopic && (x.event as RealtimeEvent).type === 'house.update';
      const frameAfterSubRace = await noorSubRace.waitFor(isHouseUpdate);
      expect(subHookHits).toBe(1);
      expect(
        frameAfterSubRace.t === 'event' &&
          (frameAfterSubRace.event as RealtimeEvent).type === 'house.update' &&
          (frameAfterSubRace.event as Extract<RealtimeEvent, { type: 'house.update' }>).doors,
      ).toBeNull();
      await m.runtime.events.flushed();
      for (const x of noorSubRace.received.filter(isHouseUpdate)) {
        const doors =
          x.t === 'event' ? (x.event as Extract<RealtimeEvent, { type: 'house.update' }>).doors : null;
        expect(doors ?? null).toBeNull();
      }
    } finally {
      m.runtime.events.setHouseViewerLookupHookForTest(null);
    }
  });
  it('lets a member list and run only the scenes they may use, from minor 63, and never change one', async () => {
    await ok(owner, 'house.permissions.set', {
      params: B,
      body: {
        principalId: noorPrincipalId,
        permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
      },
    });
    const lampScene = await ok<HouseSceneSetResponse>(owner, 'house.scene.set', {
      params: B,
      body: {
        name: 'Lamp on',
        roomId: livingRoomId,
        actions: [{ deviceId: ids.lamp.dev, capabilityId: ids.lamp.cap, action: { kind: 'turn_on' } }],
      },
    });
    // 25 °C is above the members' 22 °C limit, so this scene is the owner's alone.
    const warmScene = await ok<HouseSceneSetResponse>(owner, 'house.scene.set', {
      params: B,
      body: {
        name: 'Warm boost',
        roomId: livingRoomId,
        actions: [
          {
            deviceId: ids.thermo.dev,
            capabilityId: ids.thermo.cap,
            action: { kind: 'set_temperature', temperature: 25 },
          },
        ],
      },
    });
    const older = await m.client(noorIdentity, { minor: HOUSE_MEMBER_SCENES_MINOR - 1 });
    const current = await m.client(noorIdentity, { minor: HOUSE_MEMBER_SCENES_MINOR });
    try {
      await expectError(older, 'house.scenes', { params: B, query: {} }, 'not_found');
      await expectError(
        older,
        'house.scene.run',
        { params: B, body: { sceneId: lampScene.scene.id } },
        'not_found',
      );
      // A member pins a scene they may run; an older member app then gets no scenes it couldn't run: none in the
      // room, no scene tile on For you.
      await ok(current, 'house.forYou.set', {
        params: B,
        body: {
          tiles: [
            { kind: 'room', roomId: livingRoomId },
            { kind: 'scene', sceneId: lampScene.scene.id },
          ],
        },
      });
      const olderRoom = await ok<HouseRoomDetail>(older, 'house.room', {
        params: { ...B, roomId: livingRoomId },
        query: {},
      });
      expect(olderRoom.scenes ?? []).toEqual([]);
      const olderOverview = await ok<HouseOverview>(older, 'house.overview', { params: B });
      expect(olderOverview.forYou.map((t) => t.kind)).toEqual(['room']);
      const currentRoom = await ok<HouseRoomDetail>(current, 'house.room', {
        params: { ...B, roomId: livingRoomId },
        query: {},
      });
      expect(currentRoom.scenes?.map((sc) => sc.id)).toContain(lampScene.scene.id);
      const currentOverview = await ok<HouseOverview>(current, 'house.overview', { params: B });
      expect(currentOverview.forYou.map((t) => t.kind)).toEqual(['room', 'scene']);

      const listed = await ok<HouseScenesPageResponse>(current, 'house.scenes', { params: B, query: {} });
      const listedIds = listed.scenes.map((sc) => sc.id);
      expect(listedIds).toContain(lampScene.scene.id);
      expect(listedIds).not.toContain(warmScene.scene.id);
      const inRoom = await ok<HouseScenesPageResponse>(current, 'house.scenes', {
        params: B,
        query: { roomId: livingRoomId },
      });
      expect(inRoom.scenes.map((sc) => sc.id)).toContain(lampScene.scene.id);

      const callsBefore = fakeHa.serviceCalls.length;
      const ran = await ok<HouseSceneRunResult>(current, 'house.scene.run', {
        params: B,
        body: { sceneId: lampScene.scene.id },
      });
      expect(ran.sceneId).toBe(lampScene.scene.id);
      await waitFor(() =>
        fakeHa.serviceCalls.slice(callsBefore).some((c) => c.domain === 'light' && c.service === 'turn_on'),
      );
      const [row] = await m.t.services.db
        .select()
        .from(houseActions)
        .where(and(eq(houseActions.sceneId, lampScene.scene.id), eq(houseActions.actorId, noorPrincipalId)));
      expect(row?.op).toBe('house.scene.run');

      await expectError(
        current,
        'house.scene.run',
        { params: B, body: { sceneId: warmScene.scene.id } },
        'not_found',
      );
      await expectError(
        current,
        'house.scene.set',
        {
          params: B,
          body: {
            sceneId: lampScene.scene.id,
            name: 'Mine now',
            actions: [{ deviceId: ids.lamp.dev, capabilityId: ids.lamp.cap, action: { kind: 'turn_off' } }],
          },
        },
        'unknown_op',
      );
      await expectError(
        current,
        'house.scene.remove',
        { params: B, body: { sceneId: lampScene.scene.id } },
        'unknown_op',
      );

      // A scene they may not run can't be pinned.
      await expectError(
        current,
        'house.forYou.set',
        { params: B, body: { tiles: [{ kind: 'scene', sceneId: warmScene.scene.id }] } },
        'not_found',
      );

      // Without `use` the scene leaves their list, and running it answers “not found”.
      await ok(owner, 'house.permissions.set', {
        params: B,
        body: { principalId: noorPrincipalId, permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true } },
      });
      const seeOnly = await ok<HouseScenesPageResponse>(current, 'house.scenes', { params: B, query: {} });
      expect(seeOnly.scenes.map((sc) => sc.id)).not.toContain(lampScene.scene.id);
      await expectError(
        current,
        'house.scene.run',
        { params: B, body: { sceneId: lampScene.scene.id } },
        'not_found',
      );
    } finally {
      await older.close();
      await current.close();
      await ok(owner, 'house.scene.remove', { params: B, body: { sceneId: lampScene.scene.id } });
      await ok(owner, 'house.scene.remove', { params: B, body: { sceneId: warmScene.scene.id } });
    }
  });
});
