/**
 * Postgres integration tests for Whombat House Milestone 3, Part B:
 * presence, house alerts & What Whombat watches + member pushes, and camera stills.
 *
 * Needs Postgres: exercises migration `0085_house_presence_alerts` (`houses.spot`,
 * `house_capabilities.cold_watch`, `house_presence`, `house_alert_events`), the commit pipeline
 * (`house.rooms.set`, `house.devices.set`, `house.presence.set`, `house.sync_alerts`,
 * `things.setWatch`, `things.quiet`), `house_permissions` member projections, real `ControlPush`
 * delivery + `push.resolve` revocation, and `house.image` over the session export stream across
 * Home Assistant, UniFi Protect, and native engines.
 */
import { createServer } from 'node:http';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  HOUSE_PRESENCE_STALE_MS,
  type HouseCameraImage,
  type HouseOverview,
  type HousePresenceResponse,
  type HousePresenceSetResponse,
  type HouseSettingsResponse,
  houseThingId,
  newId,
  type Preferences,
  WEEKDAY_KEYS,
} from '@whombat/core';
import { EXPORT_READ_OPS, HOUSE_PRESENCE_ALERTS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  accounts,
  burrows,
  houseAlertEvents,
  houseCapabilities,
  houseDevices,
  housePermissions,
  housePresence,
  houseSources,
  principals,
} from '../db/schema/index';
import { pushKind } from '../domain/push-preview';
import { memberPushTarget } from '../managed/member-guard';
import { resolvePushRef } from '../managed/push';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import type { ProtectSnapshot } from '../things/kinds/home/protect';
import { syncHouseAlertsPass } from './alerts';
import type { HouseEngine } from './engine';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity, RawHaFullState } from './ha-mapper';
import { bindHouseService, closeHouseService } from './index';
import { housePresenceSet, readHousePresence } from './presence';
import { readHouseDevice, readHouseOverview, readHouseRoom } from './reads';
import { HouseService, setHouseServiceForTest } from './service';
import { loadHouseSnapshot } from './snapshot';
import { clearHouseStillCache, HOUSE_STILL_TTL_MS, readHouseCameraImage } from './stills';

const B = { burrow: 'burrow-hq' };

function makePng(width: number, height: number, r = 20, g = 140, b = 220): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

async function startFakeHaServer() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const subs = new Map<number, { id: number; entityIds: string[]; ws: WebSocket }>();

  const floors = [{ floor_id: 'ground', name: 'Ground floor', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground', icon: 'mdi:silverware-fork-knife' },
    { area_id: 'hall', name: 'Hallway', floor_id: 'ground', icon: 'mdi:door' },
  ];
  const devices: RawHaDevice[] = [
    { id: 'ha_dev_kitchen', name: 'Kitchen Sink', area_id: 'kitchen' },
    { id: 'ha_dev_freezer', name: 'Garage Freezer', area_id: 'kitchen' },
    { id: 'ha_dev_hall', name: 'Hallway Safety', area_id: 'hall' },
    { id: 'ha_dev_door', name: 'Front Door', area_id: 'hall' },
    { id: 'ha_dev_cam_k', name: 'Kitchen Camera', area_id: 'kitchen' },
    { id: 'ha_dev_cam_t', name: 'Utility Camera', area_id: 'hall' },
  ];
  const entities: RawHaEntity[] = [
    {
      id: 'reg_leak',
      entity_id: 'binary_sensor.kitchen_leak',
      device_id: 'ha_dev_kitchen',
      area_id: null,
      name: 'Sink leak',
      platform: 'zigbee',
      unique_id: 'zig_leak',
    },
    {
      id: 'reg_light',
      entity_id: 'light.kitchen_lamp',
      device_id: 'ha_dev_kitchen',
      area_id: null,
      name: 'Kitchen lamp',
      platform: 'hue',
      unique_id: 'hue_k_lamp',
    },
    {
      id: 'reg_freezer_temp',
      entity_id: 'sensor.freezer_temp',
      device_id: 'ha_dev_freezer',
      area_id: null,
      name: 'Freezer temperature',
      platform: 'zigbee',
      unique_id: 'zig_freezer_temp',
    },
    {
      id: 'reg_smoke',
      entity_id: 'binary_sensor.hall_smoke',
      device_id: 'ha_dev_hall',
      area_id: null,
      name: 'Hall smoke',
      platform: 'nest',
      unique_id: 'nest_smoke',
    },
    {
      id: 'reg_door_contact',
      entity_id: 'binary_sensor.front_door',
      device_id: 'ha_dev_door',
      area_id: null,
      name: 'Front door',
      platform: 'zigbee',
      unique_id: 'zig_front_door',
    },
    {
      id: 'reg_cam_k',
      entity_id: 'camera.kitchen_cam',
      device_id: 'ha_dev_cam_k',
      area_id: null,
      name: 'Kitchen Camera',
      platform: 'generic',
      unique_id: 'cam_kitchen',
    },
    {
      id: 'reg_cam_t',
      entity_id: 'camera.tech_cam',
      device_id: 'ha_dev_cam_t',
      area_id: null,
      name: 'Utility Camera',
      platform: 'generic',
      unique_id: 'cam_tech',
    },
    {
      id: 'reg_person_sam',
      entity_id: 'person.sam',
      device_id: null,
      area_id: null,
      name: 'Sam',
      platform: 'person',
      unique_id: 'person_sam',
    },
  ];
  const extendedEntities: Record<string, RawHaExtendedEntity> = {
    'binary_sensor.kitchen_leak': {
      id: 'reg_leak',
      entity_id: 'binary_sensor.kitchen_leak',
      original_device_class: 'moisture',
    },
    'sensor.freezer_temp': {
      id: 'reg_freezer_temp',
      entity_id: 'sensor.freezer_temp',
      original_device_class: 'temperature',
      capabilities: { state_class: 'measurement' },
    },
    'binary_sensor.hall_smoke': {
      id: 'reg_smoke',
      entity_id: 'binary_sensor.hall_smoke',
      original_device_class: 'smoke',
    },
    'binary_sensor.front_door': {
      id: 'reg_door_contact',
      entity_id: 'binary_sensor.front_door',
      original_device_class: 'door',
    },
  };

  const baseSec = Math.floor(Date.now() / 1000) - 3_600;
  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number; c: { id: string } }> = {
    'binary_sensor.kitchen_leak': {
      s: 'off',
      a: { friendly_name: 'Sink leak', device_class: 'moisture' },
      lc: baseSec,
      c: { id: 'c1' },
    },
    'light.kitchen_lamp': {
      s: 'off',
      a: { friendly_name: 'Kitchen lamp', supported_color_modes: ['onoff'] },
      lc: baseSec,
      c: { id: 'c2' },
    },
    'sensor.freezer_temp': {
      s: '-18.0',
      a: { friendly_name: 'Freezer temperature', device_class: 'temperature', unit_of_measurement: '°C' },
      lc: baseSec,
      c: { id: 'c3' },
    },
    'binary_sensor.hall_smoke': {
      s: 'off',
      a: { friendly_name: 'Hall smoke', device_class: 'smoke' },
      lc: baseSec,
      c: { id: 'c4' },
    },
    'binary_sensor.front_door': {
      s: 'off',
      a: { friendly_name: 'Front door', device_class: 'door' },
      lc: baseSec,
      c: { id: 'c5' },
    },
    'camera.kitchen_cam': {
      s: 'idle',
      a: { friendly_name: 'Kitchen Camera' },
      lc: baseSec,
      c: { id: 'c6' },
    },
    'camera.tech_cam': {
      s: 'idle',
      a: { friendly_name: 'Utility Camera' },
      lc: baseSec,
      c: { id: 'c7' },
    },
    'person.sam': {
      s: 'home',
      a: { friendly_name: 'Sam', user_id: 'ha_sam' },
      lc: baseSec,
      c: { id: 'c8' },
    },
  };

  function buildFullStates(): RawHaFullState[] {
    return Object.entries(states).map(([entity_id, st]) => {
      const iso = new Date(st.lc * 1000).toISOString();
      return {
        entity_id,
        state: st.s,
        attributes: st.a,
        last_changed: iso,
        last_updated: iso,
        context: st.c,
      };
    });
  }

  function pushEntityUpdate(entityId: string, patch: { s: string; lc?: number }) {
    const prev = states[entityId];
    if (!prev) return;
    const next = {
      ...prev,
      s: patch.s,
      lc: patch.lc ?? Math.floor(Date.now() / 1000),
    };
    states[entityId] = next;
    for (const sub of subs.values()) {
      if (sub.ws.readyState !== WebSocket.OPEN) continue;
      if (sub.entityIds.includes(entityId)) {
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
        case 'config/entity_registry/get_entries': {
          const requested = (m.entity_ids as string[]) ?? [];
          const result: Record<string, RawHaExtendedEntity | null> = {};
          for (const eid of requested) {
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
          const entityIds = (m.entity_ids as string[]) ?? [];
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
        case 'unsubscribe_events':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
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
    pushEntityUpdate,
    async close() {
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function fakeProtectSnapshot(now: Date): ProtectSnapshot {
  return {
    readAt: now,
    version: '4.1.0',
    nvrName: 'Protect NVR',
    nvrUnread: false,
    arm: null,
    profiles: 0,
    cameras: [
      {
        id: 'cam_driveway',
        name: 'Driveway Camera',
        state: 'CONNECTED',
        doorbell: false,
      },
    ],
    sensors: [],
    lights: [],
  };
}

const m = useManagedRuntime({ seed: true });
let fakeHa: Awaited<ReturnType<typeof startFakeHaServer>>;
let mara: Awaited<ReturnType<typeof m.enroll>>;
let houseSvc: HouseService;

let haConnId = '';
let protectConnId = '';
let houseId = '';
let kitchenRoomId = '';
let hallRoomId = '';
let freezerDeviceId = '';
let freezerCapId = '';
let lightDeviceId = '';
let lightCapId = '';
let haCamCapId = '';
let techCamDeviceId = '';
let techCamCapId = '';
let protectCamDeviceId = '';
let protectCamCapId = '';
let nativeCamCapId = '';

const haStillCalls: string[] = [];
const protectStillCalls: string[] = [];
const nativeStillCalls: string[] = [];

const LARGE_PNG = makePng(600, 400, 30, 120, 210);
const PROTECT_PNG = makePng(320, 240, 200, 80, 40);
const NATIVE_PNG = makePng(320, 240, 40, 190, 90);

interface MemberFixture {
  principalId: string;
  accountId: string;
  identity: Awaited<ReturnType<typeof m.enroll>>;
}

let noor: MemberFixture; // NL, see + alerts + cameras, NO doors, NO technical
let bram: MemberFixture; // EN, see only (NO alerts, NO cameras)
let outsider: MemberFixture; // EN, active member with NO house_permissions row

function makePrefs(
  locale: string,
  notifications: Partial<typeof DEFAULT_NOTIFICATION_PREFERENCES> = {},
): Preferences {
  return {
    theme: 'system',
    timeZone: null,
    locale,
    notifications: { ...DEFAULT_NOTIFICATION_PREFERENCES, ...notifications },
  };
}

async function createMember(
  name: string,
  handle: string,
  preferences: Preferences,
  pushHandle: string,
): Promise<MemberFixture> {
  const accountId = newId('account');
  const principalId = newId('principal');
  const now = m.t.services.clock();
  await m.t.services.db.insert(accounts).values({
    id: accountId,
    email: `${handle}@example.com`,
    name,
    preferences,
    createdAt: now,
    emailVerifiedAt: now,
  });
  const keys = m.t.services.custody.newPrincipalKeys(principalId);
  await m.t.services.db.insert(principals).values({
    id: principalId,
    burrowId: TEST_BURROW_ID,
    kind: 'person',
    name,
    shortName: name.split(' ')[0] ?? name,
    handle,
    publicKey: keys.publicKey,
    fingerprint: keys.fingerprint,
    secretKeyEnc: keys.secretKeyEnc,
    createdAt: now,
    accountId,
    initials: name.slice(0, 2).toUpperCase(),
    tone: 'sage',
    memberAccess: 'ask',
    invitedById: IDS.mara,
  });
  const identity = await m.enroll(principalId);
  const client = await m.client(identity);
  const reg = await client.request('push.handles.set', { handle: pushHandle });
  expect(reg.t).toBe('result');
  client.close();
  return { principalId, accountId, identity };
}

async function accessFor(principalId: string) {
  const [burrow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [principal] = await m.t.services.db.select().from(principals).where(eq(principals.id, principalId));
  if (!burrow || !principal) throw new Error(`Missing burrow or principal ${principalId}`);
  return { burrow, principal };
}

async function okResult<T>(
  client: Awaited<ReturnType<typeof m.client>>,
  op: string,
  input: unknown,
): Promise<T> {
  const ans = await client.request(op, input);
  if (ans.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  return ans.output as T;
}

beforeAll(async () => {
  fakeHa = await startFakeHaServer();
  mara = await m.enroll(IDS.mara);

  const ownerClient = await m.client(mara);
  expect(await ownerClient.request('push.handles.set', { handle: 'push-handle-mara-house' })).toMatchObject({
    t: 'result',
  });
  ownerClient.close();

  const pool = new HaLivePool(
    m.t.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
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
    },
    { backoffFirstMs: 25, backoffMaxMs: 80, subRetryFirstMs: 20, subRetryMaxMs: 50 },
  );
  setHaLivePoolForTest(m.t.services, pool);

  houseSvc = new HouseService(m.t.services, {
    debounceMs: 30,
    haStillFetcher: async (_services, _row, entityId) => {
      haStillCalls.push(entityId);
      return { bytes: LARGE_PNG, contentType: 'image/png' };
    },
    protectReader: async (_services, _row, now) => fakeProtectSnapshot(now),
    protectStillFetcher: async (_services, _row, cameraId) => {
      protectStillCalls.push(cameraId);
      return { bytes: PROTECT_PNG, contentType: 'image/png' };
    },
  });

  // Register a native integration engine implementing `still()`.
  const nativeEngine: HouseEngine = {
    kind: 'native',
    readOnly: true,
    async discover() {
      return { complete: true, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    },
    health(sourceId) {
      return {
        sourceId,
        engine: 'native',
        connectionId: null,
        name: 'Native Bell',
        answering: true,
        downSince: null,
      };
    },
    stateOf() {
      return {
        state: { available: true, stale: false, value: 'idle', lastChanged: null },
        contextId: null,
      };
    },
    async still(_sourceId, target) {
      nativeStillCalls.push(target.externalId);
      return { bytes: NATIVE_PNG, contentType: 'image/png' };
    },
    async act() {
      return { outcome: 'failed', haContextId: null, errorCode: 'unsupported', detail: 'Read-only camera' };
    },
  };
  houseSvc.registerEngine(nativeEngine);
  setHouseServiceForTest(m.t.services, houseSvc);
  bindHouseService(m.t.services);

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Home Assistant',
    fields: { url: `http://10.100.0.10:${fakeHa.port}` },
    secret: 'fake-token',
  });
  protectConnId = await insertConnection(m.t.services, {
    catalogId: 'unifi_protect',
    burrowId: TEST_BURROW_ID,
    label: 'UniFi Protect',
    fields: { url: 'https://10.100.0.25' },
    secret: 'fake-protect-key',
  });

  noor = await createMember('Noor Bakker', 'noor', makePrefs('nl'), 'push-handle-noor-house');
  bram = await createMember('Bram Visser', 'bram', makePrefs('en'), 'push-handle-bram-house');
  outsider = await createMember('Sam Outsider', 'outsider', makePrefs('en'), 'push-handle-outsider-house');

  // Set up House with Home Assistant + UniFi Protect.
  const owner = await m.client(mara);
  const setup = await okResult<{ houseId: string }>(owner, 'house.setup', {
    params: B,
    body: {
      name: 'Our House',
      connectionIds: [haConnId, protectConnId],
    },
  });
  houseId = setup.houseId;

  const settings = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
  kitchenRoomId = settings.rooms.find((r) => r.name === 'Kitchen')?.id as string;
  hallRoomId = settings.rooms.find((r) => r.name === 'Hallway')?.id as string;
  expect(kitchenRoomId).toBeTruthy();
  expect(hallRoomId).toBeTruthy();
  expect(settings.houseThingId).toBe(houseThingId(houseId));

  // Locate capabilities from DB and place Utility Camera in Technical & Protect Camera in Hallway.
  const caps = await m.t.services.db
    .select()
    .from(houseCapabilities)
    .where(eq(houseCapabilities.houseId, houseId));
  const devs = await m.t.services.db.select().from(houseDevices).where(eq(houseDevices.houseId, houseId));

  const freezerCapRow = caps.find((c) => c.entityId === 'sensor.freezer_temp');
  const lightCapRow = caps.find((c) => c.entityId === 'light.kitchen_lamp');
  freezerCapId = freezerCapRow?.id as string;
  freezerDeviceId = freezerCapRow?.deviceId as string;
  lightCapId = lightCapRow?.id as string;
  lightDeviceId = lightCapRow?.deviceId as string;
  haCamCapId = caps.find((c) => c.entityId === 'camera.kitchen_cam')?.id as string;
  techCamCapId = caps.find((c) => c.entityId === 'camera.tech_cam')?.id as string;
  techCamDeviceId = devs.find((d) => d.id === caps.find((c) => c.id === techCamCapId)?.deviceId)
    ?.id as string;
  protectCamCapId = caps.find((c) => c.externalId === 'protect:camera:cam_driveway')?.id as string;
  protectCamDeviceId = devs.find((d) => d.id === caps.find((c) => c.id === protectCamCapId)?.deviceId)
    ?.id as string;

  expect(freezerCapId).toBeTruthy();
  expect(haCamCapId).toBeTruthy();
  expect(techCamCapId).toBeTruthy();
  expect(protectCamCapId).toBeTruthy();

  await okResult(owner, 'house.devices.set', {
    params: B,
    body: { deviceId: techCamDeviceId, placement: 'technical' },
  });
  await okResult(owner, 'house.devices.set', {
    params: B,
    body: { deviceId: protectCamDeviceId, placement: 'room', roomId: hallRoomId },
  });

  // Insert one native integration source + camera device/capability to test the native engine still path.
  const nativeSourceId = newId('houseSource');
  const nativeDevId = newId('houseDevice');
  nativeCamCapId = newId('houseCapability');
  const now = m.t.services.clock();
  await m.t.services.db.insert(houseSources).values({
    id: nativeSourceId,
    houseId,
    burrowId: TEST_BURROW_ID,
    engine: 'native',
    connectionId: null,
    name: 'Native Bell',
    readOnly: true,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  });
  await m.t.services.db.insert(houseDevices).values({
    id: nativeDevId,
    houseId,
    sourceId: nativeSourceId,
    engine: 'native',
    placement: 'room',
    roomId: hallRoomId,
    position: 9,
    name: 'Native Doorbell',
    externalId: 'native:cam:bell1',
    deviceClass: 'everyday',
    createdAt: now,
    updatedAt: now,
  });
  await m.t.services.db.insert(houseCapabilities).values({
    id: nativeCamCapId,
    deviceId: nativeDevId,
    houseId,
    sourceId: nativeSourceId,
    kind: 'camera',
    name: 'Native Doorbell',
    externalId: 'native:cam:bell1',
    readOnly: true,
    meta: { deviceClass: 'doorbell', unit: null, min: null, max: null, step: null, matter: true },
    position: 0,
    createdAt: now,
    updatedAt: now,
  });

  // Grant House permissions to Noor (see + alerts + cameras, NO doors, NO technical) and Bram (see only).
  await m.t.services.db.insert(housePermissions).values([
    {
      houseId,
      principalId: noor.principalId,
      permissions: {
        see: true,
        use: true,
        doors: false,
        cameras: true,
        alerts: true,
        technical: false,
      },
      updatedAt: now,
    },
    {
      houseId,
      principalId: bram.principalId,
      permissions: {
        see: true,
        use: true,
        doors: false,
        cameras: false,
        alerts: false,
        technical: false,
      },
      updatedAt: now,
    },
  ]);

  owner.close();
});

afterAll(async () => {
  clearHouseStillCache(m.t.services);
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
  await fakeHa?.close();
});

describe('Whombat House Milestone 3 Part B: presence, alerts & pushes, camera stills', () => {
  it('manages house spot separately from burrow weather place, reports only Home/Away, enforces staleness and room-screen hiding, and rejects coordinates', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_PRESENCE_ALERTS_MINOR - 1 });
    try {
      // Seed burrow weather place first so we prove house.rooms.set spot does NOT overwrite it.
      const weatherPlace = { name: 'Utrecht', lat: 52.0907, lon: 5.1214, country: 'NL' };
      await m.t.services.db
        .update(burrows)
        .set({ place: weatherPlace })
        .where(eq(burrows.id, TEST_BURROW_ID));

      const beforeSettings = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
      expect(beforeSettings.spot).toBeNull();

      // Owner sets house spot and radius in House settings.
      await okResult(owner, 'house.rooms.set', {
        params: B,
        body: {
          revision: beforeSettings.revision,
          groups: beforeSettings.groups
            .filter((g) => g.kind === 'rooms')
            .map((g) => ({
              id: g.id,
              name: g.name,
              position: g.position,
            })),
          rooms: beforeSettings.rooms.map((r) => ({
            id: r.id,
            groupId: r.groupId,
            name: r.name,
            icon: r.icon ?? null,
            position: r.position,
          })),
          spot: { lat: 52.3702, lon: 4.8952, radiusM: 150, label: 'Prinsengracht' },
        },
      });

      const afterSettings = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
      expect(afterSettings.spot).toEqual({ lat: 52.3702, lon: 4.8952, radiusM: 150, label: 'Prinsengracht' });
      const [burrowRow] = await m.t.services.db
        .select({ place: burrows.place })
        .from(burrows)
        .where(eq(burrows.id, TEST_BURROW_ID));
      expect(burrowRow?.place).toEqual(weatherPlace);

      // Older app (< 48) omits spot/houseThingId/people/alerts and gets not_found on new endpoints.
      const olderSettings = await okResult<HouseSettingsResponse>(older, 'house.settings', { params: B });
      expect(olderSettings.spot).toBeUndefined();
      expect(olderSettings.houseThingId).toBeUndefined();
      const olderOverview = await okResult<HouseOverview>(older, 'house.overview', { params: B });
      expect(olderOverview.people).toBeUndefined();
      expect(olderOverview.alerts).toBeUndefined();
      expect(await older.request('house.presence', { params: B })).toMatchObject({
        t: 'error',
        code: 'not_found',
      });

      // HA `person.sam` never feeds `house_presence`!
      const presenceRowsBefore = await m.t.services.db
        .select()
        .from(housePresence)
        .where(eq(housePresence.houseId, houseId));
      expect(presenceRowsBefore).toHaveLength(0);

      // Reporting state while sharing is off is refused with `not_sharing`.
      const nowIso = m.t.services.clock().toISOString();
      const notSharingErr = await owner.request('house.presence.set', {
        params: B,
        body: { state: 'home', seenAt: nowIso },
      });
      expect(notSharingErr).toMatchObject({
        t: 'error',
        details: { code: 'not_sharing' },
      });

      // Coordinates in house.presence.set are strictly rejected by schema validation.
      const coordsErr = await owner.request('house.presence.set', {
        params: B,
        body: { sharing: true, state: 'home', seenAt: nowIso, lat: 52.37, lon: 4.89 },
      });
      expect(coordsErr).toMatchObject({ t: 'error', code: 'validation_failed' });

      // Future timestamp (> 5 min skew) is rejected with `invalid_timestamp`.
      const futureIso = new Date(m.t.services.clock().getTime() + 10 * 60_000).toISOString();
      const futureErr = await owner.request('house.presence.set', {
        params: B,
        body: { sharing: true, state: 'home', seenAt: futureIso },
      });
      expect(futureErr).toMatchObject({
        t: 'error',
        details: { code: 'invalid_timestamp' },
      });

      // Owner turns sharing on and reports Home.
      const setRes = await okResult<HousePresenceSetResponse>(owner, 'house.presence.set', {
        params: B,
        body: { sharing: true, state: 'home', seenAt: nowIso },
      });
      expect(setRes.me).toMatchObject({ sharing: true, status: 'home', unknownReason: null });

      // Older out-of-order report does NOT overwrite newer state.
      const earlierIso = new Date(Date.parse(nowIso) - 60_000).toISOString();
      const outOfOrder = await okResult<HousePresenceSetResponse>(owner, 'house.presence.set', {
        params: B,
        body: { state: 'away', seenAt: earlierIso },
      });
      expect(outOfOrder.me.status).toBe('home');

      // Member Noor (has `see`) turns sharing on and reports Away through commit pipeline.
      const noorRes = await m.t.services.pipeline.commit(
        housePresenceSet,
        { sharing: true, state: 'away', seenAt: nowIso },
        { burrowId: TEST_BURROW_ID, actorId: noor.principalId },
      );
      expect(noorRes.status).toBe('ok');

      // Member Bram (has `see`, has NOT enabled sharing) reads People: sees Mara Home, Noor Away, Bram Not sharing.
      const bramAccess = await accessFor(bram.principalId);
      const bramPresence = await readHousePresence(m.t.services, bramAccess, {
        protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
      });
      expect(bramPresence.spot?.label).toBe('Prinsengracht');
      expect(bramPresence.me.status).toBe('not_sharing');
      const byId = new Map(bramPresence.people.map((p) => [p.principalId, p]));
      expect(byId.get(IDS.mara)?.status).toBe('home');
      expect(byId.get(noor.principalId)?.status).toBe('away');
      expect(byId.get(bram.principalId)?.status).toBe('not_sharing');
      expect(byId.has(outsider.principalId)).toBe(false);

      // Member without `see` (outsider) is refused (`not_found`), and room screens NEVER see People.
      const outsiderAccess = await accessFor(outsider.principalId);
      await expect(
        readHousePresence(m.t.services, outsiderAccess, { protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR }),
      ).rejects.toThrow();
      await expect(
        readHousePresence(m.t.services, bramAccess, {
          protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
          roomScreen: true,
        }),
      ).rejects.toThrow();
      const roomScreenOverview = await readHouseOverview(
        m.t.services,
        await accessFor(IDS.mara),
        HOUSE_PRESENCE_ALERTS_MINOR,
        { roomScreen: true },
      );
      expect(roomScreenOverview.people).toBeUndefined();

      // Background location denied turns state to unknown (`background_denied`).
      const bgDenied = await okResult<HousePresenceSetResponse>(owner, 'house.presence.set', {
        params: B,
        body: { backgroundAllowed: false },
      });
      expect(bgDenied.me).toMatchObject({
        sharing: true,
        backgroundAllowed: false,
        status: 'unknown',
        unknownReason: 'background_denied',
      });
      await okResult<HousePresenceSetResponse>(owner, 'house.presence.set', {
        params: B,
        body: { backgroundAllowed: true },
      });

      // 12 hours + 1 second without a fresh report makes state Unknown (`stale`).
      const realClock = m.t.services.clock;
      try {
        m.t.services.clock = () => new Date(Date.parse(nowIso) + HOUSE_PRESENCE_STALE_MS + 1_000);
        const stalePresence = await okResult<HousePresenceResponse>(owner, 'house.presence', { params: B });
        expect(stalePresence.me).toMatchObject({ status: 'unknown', unknownReason: 'stale' });
        expect(stalePresence.people.find((p) => p.principalId === noor.principalId)?.status).toBe('unknown');
      } finally {
        m.t.services.clock = realClock;
      }

      // Turning sharing off clears state back to not_sharing.
      const offRes = await okResult<HousePresenceSetResponse>(owner, 'house.presence.set', {
        params: B,
        body: { sharing: false },
      });
      expect(offRes.me).toMatchObject({ sharing: false, status: 'not_sharing', seenAt: null });
    } finally {
      owner.close();
      older.close();
    }
  });

  it('registers calm watch checks, evaluates coldWatch & alerts, filters by permissions/watch/quiet, sends EN/NL pushes with room links, bypasses quiet hours for leaks, clears on resolve, and revokes push.resolve when alerts is removed', async () => {
    const owner = await m.client(mara);
    try {
      // 1. What Whombat watches lists all 9 house checks: 5 ON, 4 OFF.
      const thingId = houseThingId(houseId);
      const watchList = await okResult<{
        checks: Array<{ check: string; on: boolean }>;
      }>(owner, 'things.watch', { params: { burrow: 'burrow-hq', thing: thingId } });
      expect(watchList.checks).toHaveLength(9);
      const onIds = watchList.checks.filter((c) => c.on).map((c) => c.check);
      const offIds = watchList.checks.filter((c) => !c.on).map((c) => c.check);
      expect(onIds.sort()).toEqual([
        'house.carbon_monoxide',
        'house.cold_warm',
        'house.leak',
        'house.smoke',
        'house.source_down',
      ]);
      expect(offIds.sort()).toEqual([
        'house.device_offline',
        'house.door_open',
        'house.low_battery',
        'house.warning',
      ]);

      // 2. Non-temperature capability cannot be marked with coldWatch.
      const badCold = await owner.request('house.devices.set', {
        params: B,
        body: {
          deviceId: lightDeviceId,
          coldWatch: { capabilityId: lightCapId, watch: { kind: 'freezer', maxTemp: -12, unit: 'C' } },
        },
      });
      expect(badCold).toMatchObject({
        t: 'error',
        details: { code: 'not_temperature_sensor' },
      });

      // Mark freezer temperature sensor as a freezer watch (limit -12 °C).
      await okResult(owner, 'house.devices.set', {
        params: B,
        body: {
          deviceId: freezerDeviceId,
          coldWatch: { capabilityId: freezerCapId, watch: { kind: 'freezer', maxTemp: -12, unit: 'C' } },
        },
      });

      // 3. Trigger warm freezer (-5 °C) and open front door (open for 30 min).
      const thirtyMinAgoSec = Math.floor(Date.now() / 1000) - 30 * 60;
      fakeHa.pushEntityUpdate('sensor.freezer_temp', { s: '-5.0' });
      fakeHa.pushEntityUpdate('binary_sensor.front_door', { s: 'on', lc: thirtyMinAgoSec });

      // Wait briefly for HA live state event to land in memory.
      await new Promise((r) => setTimeout(r, 80));

      // `house.cold_warm` starts ON; `house.door_open` starts OFF so it is suppressed!
      const maraAccess = await accessFor(IDS.mara);
      const noorAccess = await accessFor(noor.principalId);
      const bramAccess = await accessFor(bram.principalId);

      const ownerOv1 = await readHouseOverview(m.t.services, maraAccess, HOUSE_PRESENCE_ALERTS_MINOR);
      expect(ownerOv1.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);
      expect(ownerOv1.summary.needsLookCount).toBe(1);

      // Member Noor (has `alerts`, no `doors`) sees cold_warm; member Bram (no `alerts`) gets null.
      const noorOv1 = await readHouseOverview(m.t.services, noorAccess, HOUSE_PRESENCE_ALERTS_MINOR);
      expect(noorOv1.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);
      const bramOv1 = await readHouseOverview(m.t.services, bramAccess, HOUSE_PRESENCE_ALERTS_MINOR);
      expect(bramOv1.alerts).toBeNull();
      expect(bramOv1.summary.needsLookCount).toBeNull();

      // Pin the freezer device in For You so we also verify tile alert notes on overview tiles.
      await okResult(owner, 'house.forYou.set', {
        params: B,
        body: { tiles: [{ kind: 'device', deviceId: freezerDeviceId }] },
      });
      const ownerOvTile = await readHouseOverview(m.t.services, maraAccess, HOUSE_PRESENCE_ALERTS_MINOR);
      expect(
        ownerOvTile.forYou.some(
          (t) =>
            t.kind === 'device' && t.deviceId === freezerDeviceId && t.alert?.check === 'house.cold_warm',
        ),
      ).toBe(true);

      // Room and device views carry alert notes for viewers with `alerts`, and omit them for viewers without.
      const kitchenOwner = await readHouseRoom(
        m.t.services,
        maraAccess,
        kitchenRoomId,
        {},
        HOUSE_PRESENCE_ALERTS_MINOR,
      );
      expect(kitchenOwner.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);
      const freezerDevice = kitchenOwner.devices.find((d) =>
        d.capabilities.some((c) => c.id === freezerCapId),
      );
      expect(freezerDevice).toBeDefined();
      const kitchenBram = await readHouseRoom(
        m.t.services,
        bramAccess,
        kitchenRoomId,
        {},
        HOUSE_PRESENCE_ALERTS_MINOR,
      );
      expect(kitchenBram.alerts).toBeNull();
      const freezerDetailOwner = await readHouseDevice(
        m.t.services,
        maraAccess,
        freezerDevice?.id as string,
        {},
        HOUSE_PRESENCE_ALERTS_MINOR,
      );
      expect(freezerDetailOwner.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);

      // 4. Enable `house.door_open` in What Whombat watches -> owner sees door_open, Noor (doors: false) does NOT.
      await okResult(owner, 'things.setWatch', {
        params: { burrow: 'burrow-hq', thing: thingId },
        body: { check: 'house.door_open', watched: true },
      });
      const ownerOv2 = await readHouseOverview(m.t.services, maraAccess, HOUSE_PRESENCE_ALERTS_MINOR);
      expect(ownerOv2.alerts?.map((a) => a.check)).toEqual(['house.cold_warm', 'house.door_open']);
      const noorOv2 = await readHouseOverview(m.t.services, noorAccess, HOUSE_PRESENCE_ALERTS_MINOR);
      expect(noorOv2.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);

      // 5. Put owner into quiet hours covering the full day (00:00..00:00) so routine cold_warm is held back
      //    for owner, while Noor (no quiet hours, Dutch locale) receives the Dutch push!
      await m.t.services.db
        .update(accounts)
        .set({
          preferences: makePrefs('en', {
            previews: true,
            schedule: { enabled: true, start: '00:00', end: '00:00', days: [...WEEKDAY_KEYS] },
          }),
        })
        .where(eq(accounts.id, mara.accountId));

      const runAlertsPass = async () => {
        const snap = await loadHouseSnapshot(m.t.services, TEST_BURROW_ID);
        if (!snap) throw new Error('Expected house snapshot');
        return syncHouseAlertsPass(m.t.services, TEST_BURROW_ID, snap);
      };

      const pushesBefore = m.manager.pushes.length;
      await runAlertsPass();
      await m.t.services.background.settle();
      const round1Pushes = m.manager.pushes.slice(pushesBefore);

      // Control always receives `kind: 'generic'` for house_alert pushes (zero changes in Control!).
      expect(pushKind('house_alert')).toBe('generic');
      expect(round1Pushes.every((p) => p.kind === 'generic')).toBe(true);

      // Owner was in quiet hours so routine cold_warm & door_open were skipped; Bram has alerts: false so never pushed.
      const maraPushes1 = round1Pushes.filter((p) => p.handles.includes('push-handle-mara-house'));
      const bramPushes1 = round1Pushes.filter((p) => p.handles.includes('push-handle-bram-house'));
      const noorPushes1 = round1Pushes.filter((p) => p.handles.includes('push-handle-noor-house'));
      expect(maraPushes1).toHaveLength(0);
      expect(bramPushes1).toHaveLength(0);
      // Noor gets ONLY cold_warm (not door_open because doors: false), in Dutch!
      expect(noorPushes1).toHaveLength(1);
      expect(noorPushes1[0]?.preview?.title.toLowerCase()).toContain('garage freezer');
      expect(noorPushes1[0]?.preview?.body.toLowerCase()).toContain('boven');

      // 6. Now trigger an urgent LEAK in Kitchen! Leak bypasses owner's quiet hours and pushes to BOTH owner (EN) and Noor (NL)!
      fakeHa.pushEntityUpdate('binary_sensor.kitchen_leak', { s: 'on' });
      await new Promise((r) => setTimeout(r, 80));

      const pushesBeforeLeak = m.manager.pushes.length;
      await runAlertsPass();
      await m.t.services.background.settle();
      const leakPushes = m.manager.pushes.slice(pushesBeforeLeak);

      const maraLeakPush = leakPushes.find((p) => p.handles.includes('push-handle-mara-house'));
      const noorLeakPush = leakPushes.find((p) => p.handles.includes('push-handle-noor-house'));
      const bramLeakPush = leakPushes.find((p) => p.handles.includes('push-handle-bram-house'));
      expect(maraLeakPush).toBeDefined();
      expect(noorLeakPush).toBeDefined();
      expect(bramLeakPush).toBeUndefined();
      expect(maraLeakPush?.kind).toBe('generic');
      expect(maraLeakPush?.preview?.title.toLowerCase()).toContain('leak');
      expect(noorLeakPush?.preview?.title.toLowerCase()).toContain('lek');

      // 7. Verify `push.resolve` for owner AND `memberPushTarget` for Noor resolve to the Kitchen room link!
      const ownerResolved = await okResult<{ burrow: string; link: { type: string; roomId?: string } }>(
        owner,
        'push.resolve',
        { ref: maraLeakPush?.ref },
      );
      expect(ownerResolved).toEqual({
        burrow: 'burrow-hq',
        link: { type: 'house', roomId: kitchenRoomId },
      });

      // Older app (< 48) tapping a house_alert push gets an ExternalLink fallback so it never crashes.
      const olderOwner = await m.client(mara, { minor: HOUSE_PRESENCE_ALERTS_MINOR - 1 });
      const olderResolved = await okResult<{ burrow: string; link: { type: string; url?: string } }>(
        olderOwner,
        'push.resolve',
        { ref: maraLeakPush?.ref },
      );
      expect(olderResolved.link.type).toBe('external');
      expect(olderResolved.link.url).toContain(kitchenRoomId);
      olderOwner.close();

      // Member Noor taps her push over her real member session -> resolves to Kitchen HouseLink!
      const noorClient = await m.client(noor.identity);
      const noorSessionResolved = await okResult<{ burrow: string; link: { type: string; roomId?: string } }>(
        noorClient,
        'push.resolve',
        { ref: noorLeakPush?.ref },
      );
      expect(noorSessionResolved).toEqual({
        burrow: 'burrow-hq',
        link: { type: 'house', roomId: kitchenRoomId },
      });

      const noorResolved = await resolvePushRef(m.t.services, noor.accountId, noorLeakPush?.ref as string);
      expect(noorResolved).toEqual({
        burrow: 'burrow-hq',
        link: { type: 'house', roomId: kitchenRoomId },
      });
      await expect(
        memberPushTarget(
          m.t.services,
          { principalId: noor.principalId, burrowId: TEST_BURROW_ID, access: 'ask', admin: false },
          noorResolved as NonNullable<typeof noorResolved>,
        ),
      ).resolves.toEqual(noorResolved);

      // Revoke Noor's `alerts` permission -> tapping the SAME push ref is IMMEDIATELY refused!
      await m.t.services.db
        .update(housePermissions)
        .set({
          permissions: {
            see: true,
            use: true,
            doors: false,
            cameras: true,
            alerts: false,
            technical: false,
          },
        })
        .where(eq(housePermissions.principalId, noor.principalId));

      expect(await noorClient.request('push.resolve', { ref: noorLeakPush?.ref })).toMatchObject({
        t: 'error',
        code: 'not_found',
      });
      noorClient.close();

      await expect(
        memberPushTarget(
          m.t.services,
          { principalId: noor.principalId, burrowId: TEST_BURROW_ID, access: 'ask', admin: false },
          noorResolved as NonNullable<typeof noorResolved>,
        ),
      ).rejects.toThrow();
      await expect(
        resolvePushRef(m.t.services, noor.accountId, noorLeakPush?.ref as string),
      ).rejects.toThrow();

      // Restore Noor's `alerts` permission for the rest of the test.
      await m.t.services.db
        .update(housePermissions)
        .set({
          permissions: {
            see: true,
            use: true,
            doors: false,
            cameras: true,
            alerts: true,
            technical: false,
          },
        })
        .where(eq(housePermissions.principalId, noor.principalId));

      // 8. Resolving the leak marks the alert event resolved and sends a `clear: true` push with the same collapseKey!
      fakeHa.pushEntityUpdate('binary_sensor.kitchen_leak', { s: 'off' });
      await new Promise((r) => setTimeout(r, 80));

      const pushesBeforeClear = m.manager.pushes.length;
      await runAlertsPass();
      await m.t.services.background.settle();
      const clearPushes = m.manager.pushes.slice(pushesBeforeClear);
      const maraClear = clearPushes.find(
        (p) => p.clear === true && p.handles.includes('push-handle-mara-house'),
      );
      expect(maraClear).toBeDefined();
      expect(maraClear?.collapseKey).toBe(maraLeakPush?.collapseKey);

      const [leakEventRow] = await m.t.services.db
        .select()
        .from(houseAlertEvents)
        .where(eq(houseAlertEvents.checkId, 'house.leak'));
      expect(leakEventRow?.resolvedAt).not.toBeNull();

      // 9. Quieting (`things.quiet`) the warm freezer suppresses it from overview alerts!
      await okResult(owner, 'things.quiet', {
        params: { burrow: 'burrow-hq', thing: thingId },
        body: {
          notice: { check: 'house.cold_warm', subject: `cap:${freezerCapId}` },
          how: 'ignore',
        },
      });
      const ownerOvAfterQuiet = await readHouseOverview(
        m.t.services,
        maraAccess,
        HOUSE_PRESENCE_ALERTS_MINOR,
      );
      expect(ownerOvAfterQuiet.alerts?.some((a) => a.check === 'house.cold_warm')).toBe(false);

      // 10. Verify `previews: false` suppresses preview text on house_alert push.
      await m.t.services.db
        .update(accounts)
        .set({ preferences: makePrefs('en', { previews: false }) })
        .where(eq(accounts.id, mara.accountId));
      fakeHa.pushEntityUpdate('binary_sensor.hall_smoke', { s: 'on' });
      await new Promise((r) => setTimeout(r, 80));
      const pushesBeforeNoPreview = m.manager.pushes.length;
      await runAlertsPass();
      await m.t.services.background.settle();
      const smokePush = m.manager.pushes
        .slice(pushesBeforeNoPreview)
        .find((p) => p.handles.includes('push-handle-mara-house'));
      expect(smokePush).toBeDefined();
      expect(smokePush?.preview).toBeUndefined();
    } finally {
      // Reset owner preferences cleanly.
      await m.t.services.db
        .update(accounts)
        .set({ preferences: makePrefs('en', { previews: true }) })
        .where(eq(accounts.id, mara.accountId));
      owner.close();
    }
  });

  it('serves sized, briefly cached camera stills from Home Assistant, Protect, and native engines over the session export stream while enforcing cameras/technical permissions and keeping openDownload closed to members', async () => {
    expect(EXPORT_READ_OPS).toContain('house.image');
    clearHouseStillCache(m.t.services);
    haStillCalls.length = 0;
    protectStillCalls.length = 0;
    nativeStillCalls.length = 0;

    const owner = await m.client(mara);
    const olderOwner = await m.client(mara, { minor: HOUSE_PRESENCE_ALERTS_MINOR - 1 });
    const memberClient = await m.client(noor.identity);
    try {
      // 1. Home Assistant camera still over the real session export stream (`open { kind: 'export', op: 'house.image' }`).
      const s1 = await owner.open({
        kind: 'export',
        op: 'house.image',
        input: { params: { burrow: 'burrow-hq', capabilityId: haCamCapId }, query: { size: 480 } },
      });
      expect(s1.answer).toMatchObject({ t: 'opened', meta: { kind: 'export' } });
      const raw1 = await owner.readStream(s1.stream);
      const img1 = JSON.parse(new TextDecoder().decode(raw1.bytes)) as HouseCameraImage;
      expect(img1.contentType).toBe('image/png');
      const decoded1 = PNG.sync.read(Buffer.from(img1.data, 'base64'));
      // 600×400 input downscaled to fit within 480px!
      expect(decoded1.width).toBe(480);
      expect(decoded1.height).toBe(320);
      expect(haStillCalls).toEqual(['camera.kitchen_cam']);

      // Second read within 5s hits the cache (no second HA fetch!).
      const maraAccess = await accessFor(IDS.mara);
      const img1Cached = await readHouseCameraImage(m.t.services, maraAccess, haCamCapId, {
        size: 480,
        protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
      });
      expect(img1Cached.data).toBe(img1.data);
      expect(haStillCalls).toHaveLength(1);

      // After 5s TTL expires, next read re-fetches from HA.
      const realClock = m.t.services.clock;
      try {
        m.t.services.clock = () => new Date(realClock().getTime() + HOUSE_STILL_TTL_MS + 500);
        await readHouseCameraImage(m.t.services, maraAccess, haCamCapId, {
          size: 480,
          protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
        });
        expect(haStillCalls).toHaveLength(2);
      } finally {
        m.t.services.clock = realClock;
      }

      // 2. UniFi Protect camera still via ProtectHouseEngine.
      const sProtect = await owner.open({
        kind: 'export',
        op: 'house.image',
        input: { params: { burrow: 'burrow-hq', capabilityId: protectCamCapId } },
      });
      expect(sProtect.answer).toMatchObject({ t: 'opened', meta: { kind: 'export' } });
      const rawProtect = await owner.readStream(sProtect.stream);
      const imgProtect = JSON.parse(new TextDecoder().decode(rawProtect.bytes)) as HouseCameraImage;
      expect(imgProtect.contentType).toBe('image/png');
      expect(PNG.sync.read(Buffer.from(imgProtect.data, 'base64')).width).toBe(320);
      expect(protectStillCalls).toEqual(['cam_driveway']);

      // 3. Native integration camera still via registered native engine.
      const sNative = await owner.open({
        kind: 'export',
        op: 'house.image',
        input: { params: { burrow: 'burrow-hq', capabilityId: nativeCamCapId } },
      });
      expect(sNative.answer).toMatchObject({ t: 'opened', meta: { kind: 'export' } });
      const rawNative = await owner.readStream(sNative.stream);
      const imgNative = JSON.parse(new TextDecoder().decode(rawNative.bytes)) as HouseCameraImage;
      expect(imgNative.contentType).toBe('image/png');
      expect(nativeStillCalls).toEqual(['native:cam:bell1']);

      // 4. Permissions & visibility checked BEFORE touching cache or engine:
      //    - Noor (`cameras: true, technical: false`) can read Kitchen & Protect cameras, NOT Technical camera!
      const noorAccess = await accessFor(noor.principalId);
      const bramAccess = await accessFor(bram.principalId);
      const noorCam = await readHouseCameraImage(m.t.services, noorAccess, haCamCapId, {
        protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
      });
      expect(noorCam.contentType).toBe('image/png');
      await expect(
        readHouseCameraImage(m.t.services, noorAccess, techCamCapId, {
          protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
        }),
      ).rejects.toThrow();

      //    - Bram (`cameras: false`) is refused with not_found even though Kitchen camera is cached!
      const callsBeforeBram = haStillCalls.length;
      await expect(
        readHouseCameraImage(m.t.services, bramAccess, haCamCapId, {
          protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
        }),
      ).rejects.toThrow();
      expect(haStillCalls.length).toBe(callsBeforeBram);

      //    - Non-camera capability (light) and older app (< 48) are refused with not_found.
      await expect(
        readHouseCameraImage(m.t.services, maraAccess, lightCapId, {
          protocolMinor: HOUSE_PRESENCE_ALERTS_MINOR,
        }),
      ).rejects.toThrow();
      const olderExport = await olderOwner.open({
        kind: 'export',
        op: 'house.image',
        input: { params: { burrow: 'burrow-hq', capabilityId: haCamCapId } },
      });
      expect(olderExport.answer).toMatchObject({
        t: 'error',
        code: 'stream_refused',
        details: { code: 'not_found' },
      });

      // 5. `openDownload` stays strictly closed to members for `thing-image` (only attachments allowed).
      const memberThingImg = await memberClient.open({
        kind: 'download',
        resource: {
          type: 'thing-image',
          burrow: 'burrow-hq',
          thing: 'con_fake',
          ref: 'camera_still_01.signature_0123456789',
        },
      });
      expect(memberThingImg.answer).toMatchObject({
        t: 'error',
        code: 'stream_refused',
      });
    } finally {
      owner.close();
      olderOwner.close();
      memberClient.close();
    }
  });
});
