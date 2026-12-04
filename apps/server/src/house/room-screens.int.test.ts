/**
 * Postgres integration tests for Whombat House room screens:
 * - 6-letter display enrollment as `room_screen` with dedicated `system: 'room_screen'` principal;
 * - always-showing room-scoped `screen.house.state` (ignoring `desk_screens.locked_view` and never unlocking);
 * - strict allowlist and read-only scoped `house:<burrowId>` subscription isolation;
 * - signed `screen.house.act` for lights, everyday blinds, and safe inspectable scenes (and refusal of doors/other rooms/unsafe scenes);
 * - optional owner-picked camera still from any engine (`screen.house.image`, a UniFi Protect still among them);
 * - owner-picked doors without a PIN (`screen.house.door`, asked first to open or unlock), whole-house scenes and one
 *   owner-picked calendar (time and title only);
 * - rename, room move, deleted-room unassigned state, backup credential exclusion, and immediate revocation on removal.
 */

import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import {
  fingerprintOf,
  generateKeypair,
  googleScopesFor,
  Handle,
  type HouseRoomDetail,
  type HouseRoomScreen,
  type HouseRoomScreenActResult,
  type HouseRoomScreenState,
  type HouseSetupResponse,
  newId,
  verifyEvent,
} from '@whombat/core';
import {
  HOUSE_ROOM_SCREENS_MINOR,
  HOUSE_WALL_SCREENS_MINOR,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { rowToSignedEvent } from '../audit/events';
import { readBackupBody } from '../backups/body';
import { makeBackupFile } from '../backups/make';
import { storeGoogleConnection } from '../connectors/store';
import type { FakeGoogleWorkspace } from '../connectors/workspace-fake';
import {
  accounts,
  applianceEndpoints,
  applianceState,
  burrows,
  commandReceipts,
  deskScreens,
  events,
  houseActions,
  houseCapabilities,
  housePermissions,
  houseRoomScreens,
  houseScenes,
  principals,
} from '../db/schema/index';
import { hashPin } from '../desk/pin';
import { localId } from '../managed/audit';
import { testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { FAKE_ACCESS_TOKEN, FAKE_REFRESH_TOKEN } from '../test/personal';
import { readImageRef, useImageFetcherForTests } from '../things/images';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import type { ProtectSnapshot } from '../things/kinds/home/protect';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity } from './ha-mapper';
import { bindHouseService, closeHouseService } from './index';
import { houseRoomScreenDoor } from './room-screen-door';
import {
  houseRoomScreenAct,
  houseRoomScreenRemove,
  houseRoomScreenUpdate,
  setRoomScreenIdGeneratorForTest,
} from './room-screens';
import { HouseService, setHouseServiceForTest } from './service';

const m = useManagedRuntime({ seed: true, env: { WHOMBAT_OUTBOUND_ALLOW_PRIVATE: 'true' } });
const B = { burrow: 'burrow-hq' };
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
/** Valid 1x1 PNG padded with an ancillary chunk to ~56 KiB (~75 KiB base64 JSON > 64 KiB control limit). */
function makeLargePng(padBytes = 56_000): Buffer {
  const iend = TINY_PNG.subarray(TINY_PNG.length - 12);
  const head = TINY_PNG.subarray(0, TINY_PNG.length - 12);
  const chunkLen = Buffer.alloc(4);
  chunkLen.writeUInt32BE(padBytes, 0);
  const chunkType = Buffer.from('tEXt', 'ascii');
  const chunkData = Buffer.alloc(padBytes, 0x41);
  const chunkCrc = Buffer.alloc(4);
  return Buffer.concat([head, chunkLen, chunkType, chunkData, chunkCrc, iend]);
}
const LARGE_PNG = makeLargePng();

interface MockHa {
  url: string;
  port: number;
  close(): Promise<void>;
  calls: Array<{ domain: string; service: string; data: Record<string, unknown> }>;
  watchedEntities(): Set<string>;
  pushState(entityId: string, state: string, attrs?: Record<string, unknown>, contextId?: string): void;
  /** Pauses the next `call_service` response until the returned release callback is invoked. */
  holdNextCall(): { arrived: Promise<void>; release(): void };
}

async function startMockHa(): Promise<MockHa> {
  const calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];
  const subs = new Map<WebSocket, Map<number, Set<string>>>();
  let nextCallGate: { resolveArrived: () => void; waitRelease: Promise<void> } | null = null;

  const floors = [{ floor_id: 'ground', name: 'Ground floor', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground', icon: null },
    { area_id: 'bedroom', name: 'Bedroom', floor_id: 'ground', icon: null },
    { area_id: 'hall', name: 'Hall', floor_id: 'ground', icon: null },
  ];
  const devices: RawHaDevice[] = [
    { id: 'dev_klight', name: 'Kitchen ceiling', area_id: 'kitchen' },
    { id: 'dev_kblind', name: 'Kitchen blind', area_id: 'kitchen' },
    { id: 'dev_klock', name: 'Back door lock', area_id: 'kitchen' },
    { id: 'dev_kgarage', name: 'Side garage door', area_id: 'kitchen' },
    { id: 'dev_kswitch', name: 'Coffee plug', area_id: 'kitchen' },
    { id: 'dev_ktherm', name: 'Kitchen thermostat', area_id: 'kitchen' },
    { id: 'dev_blight', name: 'Bedroom lamp', area_id: 'bedroom' },
    { id: 'dev_cam_front', name: 'Front door camera', area_id: 'hall' },
    { id: 'dev_cam_garden', name: 'Garden camera', area_id: 'hall' },
    { id: 'dev_hgate', name: 'Driveway gate', area_id: 'hall' },
  ];
  const entities: RawHaEntity[] = [
    {
      id: 'ent_klight',
      entity_id: 'light.kitchen_ceiling',
      device_id: 'dev_klight',
      area_id: null,
      name: 'Ceiling',
      platform: 'hue',
      unique_id: 'u_klight',
    },
    {
      id: 'ent_kblind',
      entity_id: 'cover.kitchen_blind',
      device_id: 'dev_kblind',
      area_id: null,
      name: 'Blind',
      platform: 'somfy',
      unique_id: 'u_kblind',
    },
    {
      id: 'ent_klock',
      entity_id: 'lock.back_door',
      device_id: 'dev_klock',
      area_id: null,
      name: 'Back door',
      platform: 'nuki',
      unique_id: 'u_klock',
    },
    {
      id: 'ent_kgarage',
      entity_id: 'cover.side_garage',
      device_id: 'dev_kgarage',
      area_id: null,
      name: 'Side garage',
      platform: 'myq',
      unique_id: 'u_kgarage',
    },
    {
      id: 'ent_kswitch',
      entity_id: 'switch.coffee_plug',
      device_id: 'dev_kswitch',
      area_id: null,
      name: 'Coffee plug',
      platform: 'shelly',
      unique_id: 'u_kswitch',
    },
    {
      id: 'ent_ktherm',
      entity_id: 'climate.kitchen',
      device_id: 'dev_ktherm',
      area_id: null,
      name: 'Thermostat',
      platform: 'tado',
      unique_id: 'u_ktherm',
    },
    {
      id: 'ent_ktemp',
      entity_id: 'sensor.kitchen_temp',
      device_id: 'dev_ktherm',
      area_id: null,
      name: 'Temperature',
      platform: 'tado',
      unique_id: 'u_ktemp',
    },
    {
      id: 'ent_blight',
      entity_id: 'light.bedroom_lamp',
      device_id: 'dev_blight',
      area_id: null,
      name: 'Bedroom lamp',
      platform: 'hue',
      unique_id: 'u_blight',
    },
    {
      id: 'ent_cam_front',
      entity_id: 'camera.front_door',
      device_id: 'dev_cam_front',
      area_id: null,
      name: 'Front door',
      platform: 'generic',
      unique_id: 'u_cam_front',
    },
    {
      id: 'ent_cam_garden',
      entity_id: 'camera.garden',
      device_id: 'dev_cam_garden',
      area_id: null,
      name: 'Garden',
      platform: 'generic',
      unique_id: 'u_cam_garden',
    },
    {
      id: 'ent_hgate',
      entity_id: 'cover.driveway_gate',
      device_id: 'dev_hgate',
      area_id: null,
      name: 'Driveway gate',
      platform: 'zwave',
      unique_id: 'u_hgate',
    },
    {
      id: 'ent_weather',
      entity_id: 'weather.home',
      device_id: null,
      area_id: null,
      name: 'Home',
      platform: 'met',
      unique_id: 'u_weather',
    },
  ];
  const extended: Record<string, RawHaExtendedEntity> = {
    'cover.kitchen_blind': {
      id: 'ent_kblind',
      entity_id: 'cover.kitchen_blind',
      original_device_class: 'blind',
    },
    'cover.side_garage': {
      id: 'ent_kgarage',
      entity_id: 'cover.side_garage',
      original_device_class: 'garage',
    },
    'sensor.kitchen_temp': {
      id: 'ent_ktemp',
      entity_id: 'sensor.kitchen_temp',
      original_device_class: 'temperature',
    },
    'cover.driveway_gate': {
      id: 'ent_hgate',
      entity_id: 'cover.driveway_gate',
      original_device_class: 'gate',
    },
  };

  let callSeq = 1;
  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number; c: { id: string } }> = {
    'light.kitchen_ceiling': {
      s: 'off',
      a: { friendly_name: 'Ceiling', supported_color_modes: ['brightness'] },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_kl' },
    },
    'cover.kitchen_blind': {
      s: 'open',
      a: {
        friendly_name: 'Blind',
        device_class: 'blind',
        current_position: 100,
        supported_features: 15,
      },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_kb' },
    },
    'lock.back_door': {
      s: 'locked',
      a: { friendly_name: 'Back door' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_lock' },
    },
    'cover.side_garage': {
      s: 'closed',
      a: { friendly_name: 'Side garage', device_class: 'garage', supported_features: 3 },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_garage' },
    },
    'switch.coffee_plug': {
      s: 'off',
      a: { friendly_name: 'Coffee plug' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_sw' },
    },
    'climate.kitchen': {
      s: 'heat',
      a: { friendly_name: 'Thermostat', current_temperature: 21, temperature: 20.5 },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_th' },
    },
    'sensor.kitchen_temp': {
      s: '21.0',
      a: { friendly_name: 'Temperature', device_class: 'temperature', unit_of_measurement: '°C' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_tmp' },
    },
    'light.bedroom_lamp': {
      s: 'on',
      a: { friendly_name: 'Bedroom lamp', supported_color_modes: ['onoff'] },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_bl' },
    },
    'camera.front_door': {
      s: 'idle',
      a: { friendly_name: 'Front door' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_cam1' },
    },
    'camera.garden': {
      s: 'idle',
      a: { friendly_name: 'Garden' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_cam2' },
    },
    'cover.driveway_gate': {
      s: 'closed',
      a: { friendly_name: 'Driveway gate', device_class: 'gate', supported_features: 3 },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_gate' },
    },
    'weather.home': {
      s: 'partlycloudy',
      a: { friendly_name: 'Home', temperature: 16, temperature_unit: '°C' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_w' },
    },
  };

  function broadcastChange(
    entityId: string,
    prev: { s: string; a: Record<string, unknown>; lc: number; c: { id: string } } | undefined,
  ) {
    const cur = states[entityId];
    if (!cur) return;
    for (const [ws, map] of subs) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      for (const [subId, set] of map) {
        if (!set.has(entityId)) continue;
        ws.send(
          JSON.stringify({
            id: subId,
            type: 'event',
            event: {
              c: {
                [entityId]: {
                  '+': { s: cur.s, a: cur.a, lc: cur.lc, c: cur.c.id },
                  ...(prev ? { '-': {} } : {}),
                },
              },
            },
          }),
        );
      }
    }
  }

  const httpServer = createServer((req, res) => {
    if (req.url?.startsWith('/api/camera_proxy/camera.front_door')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    if (req.url?.startsWith('/api/camera_proxy/camera.garden')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/api/websocket' });
  wss.on('connection', (ws) => {
    const wsSubs = new Map<number, Set<string>>();
    subs.set(ws, wsSubs);
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.5.0' }));
    ws.on('close', () => {
      subs.delete(ws);
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.5.0' }));
        return;
      }
      const id = msg.id as number;
      if (msg.type === 'get_config') {
        ws.send(
          JSON.stringify({
            id,
            type: 'result',
            success: true,
            result: { state: 'RUNNING', unit_system: { temperature: '°C' } },
          }),
        );
      } else if (msg.type === 'config/floor_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: floors }));
      } else if (msg.type === 'config/area_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: areas }));
      } else if (msg.type === 'config/device_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: devices }));
      } else if (msg.type === 'config/entity_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: entities }));
      } else if (msg.type === 'config/entity_registry/get_entries') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: extended }));
      } else if (msg.type === 'person/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: { storage: [], config: [] } }));
      } else if (msg.type === 'get_states') {
        const result = Object.entries(states).map(([entity_id, st]) => ({
          entity_id,
          state: st.s,
          attributes: st.a,
          last_changed: new Date(st.lc * 1000).toISOString(),
          last_updated: new Date(st.lc * 1000).toISOString(),
          context: { id: st.c.id, parent_id: null, user_id: null },
        }));
        ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
      } else if (msg.type === 'subscribe_entities') {
        const entityIds = (msg.entity_ids as string[] | undefined) ?? [];
        wsSubs.set(id, new Set(entityIds));
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        const initial: Record<string, { s: string; a: Record<string, unknown>; lc: number; c: string }> = {};
        for (const eid of entityIds) {
          const st = states[eid];
          if (st) initial[eid] = { s: st.s, a: st.a, lc: st.lc, c: st.c.id };
        }
        ws.send(JSON.stringify({ id, type: 'event', event: { a: initial } }));
      } else if (msg.type === 'unsubscribe_events') {
        wsSubs.delete(msg.subscription as number);
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      } else if (msg.type === 'call_service') {
        const domain = msg.domain as string;
        const service = msg.service as string;
        const data = (msg.service_data as Record<string, unknown>) ?? {};
        calls.push({ domain, service, data });
        const ctxId = `ha_ctx_call_${callSeq++}`;
        const eid = data.entity_id as string | undefined;
        const finishCall = () => {
          if (eid && states[eid]) {
            const prev = { ...states[eid] };
            const nowSec = Math.floor(Date.now() / 1000);
            if (domain === 'light') {
              if (service === 'turn_on') {
                const brightness =
                  typeof data.brightness_pct === 'number'
                    ? Math.round((data.brightness_pct / 100) * 255)
                    : 255;
                states[eid] = { s: 'on', a: { ...prev.a, brightness }, lc: nowSec, c: { id: ctxId } };
              } else if (service === 'turn_off') {
                states[eid] = { s: 'off', a: { ...prev.a }, lc: nowSec, c: { id: ctxId } };
              } else if (service === 'toggle') {
                states[eid] = {
                  s: prev.s === 'on' ? 'off' : 'on',
                  a: { ...prev.a },
                  lc: nowSec,
                  c: { id: ctxId },
                };
              }
            } else if (domain === 'cover') {
              if (service === 'close_cover') {
                states[eid] = {
                  s: 'closed',
                  a: { ...prev.a, current_position: 0 },
                  lc: nowSec,
                  c: { id: ctxId },
                };
              } else if (service === 'open_cover') {
                states[eid] = {
                  s: 'open',
                  a: { ...prev.a, current_position: 100 },
                  lc: nowSec,
                  c: { id: ctxId },
                };
              } else if (service === 'set_cover_position') {
                const pos = Number(data.position ?? 50);
                states[eid] = {
                  s: pos === 0 ? 'closed' : 'open',
                  a: { ...prev.a, current_position: pos },
                  lc: nowSec,
                  c: { id: ctxId },
                };
              }
            }
            broadcastChange(eid, prev);
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({ id, type: 'result', success: true, result: { context: { id: ctxId } } }),
            );
          }
        };
        const gate = nextCallGate;
        if (gate) {
          nextCallGate = null;
          gate.resolveArrived();
          void gate.waitRelease.then(finishCall);
        } else {
          finishCall();
        }
      } else {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      }
    });
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    calls,
    watchedEntities() {
      const all = new Set<string>();
      for (const map of subs.values()) {
        for (const set of map.values()) for (const eid of set) all.add(eid);
      }
      return all;
    },
    pushState(entityId, state, attrs = {}, contextId = `ha_ctx_push_${callSeq++}`) {
      const prev = states[entityId];
      states[entityId] = {
        s: state,
        a: { ...(prev?.a ?? {}), ...attrs },
        lc: Math.floor(Date.now() / 1000),
        c: { id: contextId },
      };
      broadcastChange(entityId, prev);
    },
    holdNextCall() {
      let resolveArrived!: () => void;
      let release!: () => void;
      const arrived = new Promise<void>((r) => {
        resolveArrived = r;
      });
      const waitRelease = new Promise<void>((r) => {
        release = r;
      });
      nextCallGate = { resolveArrived, waitRelease };
      return { arrived, release };
    },
    async close() {
      for (const ws of subs.keys()) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

async function waitFor<T>(
  fn: () => Promise<T | undefined | false> | T | undefined | false,
  timeoutMs = 4000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = await fn();
    if (val) return val;
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 25));
  }
}

function must<T>(v: T | null | undefined, label: string): T {
  if (v === null || v === undefined) throw new Error(`missing ${label}`);
  return v;
}

function ok<T>(res: unknown): T {
  const r = res as { t?: string; output?: unknown };
  expect(r.t, JSON.stringify(res)).toBe('result');
  return r.output as T;
}

let mockHa: MockHa;
let haConnId: string;
let ownerId: Awaited<ReturnType<typeof m.enroll>>;
let kitchenRoomId: string;
let bedroomRoomId: string;
let kitchenLightDevId: string;
let kitchenLightCapId: string;
let kitchenBlindDevId: string;
let kitchenBlindCapId: string;
let kitchenLockDevId: string;
let kitchenLockCapId: string;
let kitchenGarageDevId: string;
let kitchenGarageCapId: string;
let kitchenSwitchDevId: string;
let kitchenSwitchCapId: string;
let bedroomLightDevId: string;
let bedroomLightCapId: string;
let frontCamDevId: string;
let gardenCamDevId: string;
let houseId: string;
let cozySceneId: string;
let crossRoomSceneId: string;
let unsafeSwitchSceneId: string;
let opaqueSceneId: string;
let protectConnId: string;
let hallRoomId: string;
let gateDevId: string;
let gateCapId: string;
let porchCamDevId: string;
const protectStillCalls: string[] = [];

/** A UniFi Protect with one camera, so a room screen can show a still from an engine other than Home Assistant. */
function fakeProtectSnapshot(now: Date): ProtectSnapshot {
  return {
    readAt: now,
    version: '4.1.0',
    nvrName: 'Protect NVR',
    nvrUnread: false,
    arm: null,
    profiles: 0,
    cameras: [{ id: 'cam_porch', name: 'Porch camera', state: 'CONNECTED', doorbell: false }],
    sensors: [],
    lights: [],
  };
}

beforeAll(async () => {
  mockHa = await startMockHa();
  ownerId = await m.enroll(IDS.mara);
  await m.t.services.db
    .insert(applianceState)
    .values({ id: 1, claimConsumedAt: m.t.services.clock(), claimedByAccountId: ownerId.accountId })
    .onConflictDoUpdate({
      target: applianceState.id,
      set: { claimConsumedAt: m.t.services.clock(), claimedByAccountId: ownerId.accountId },
    });

  const pool = new HaLivePool(
    m.t.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(`ws://127.0.0.1:${mockHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('mock ha open timeout')), deadlineMs);
        ws.once('open', () => {
          clearTimeout(t);
          resolve();
        });
        ws.once('error', (err) => {
          clearTimeout(t);
          reject(err);
        });
      });
      return haSession(q, 'ha-room-screen-token', deadlineMs);
    },
    { backoffFirstMs: 25, backoffMaxMs: 80, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);
  useImageFetcherForTests(m.t.services, async (_s, _row, payload) => {
    if (payload.p === '/api/camera_proxy/camera.front_door') {
      return TINY_PNG;
    }
    if (payload.p === '/api/camera_proxy/camera.garden') {
      return LARGE_PNG;
    }
    return null;
  });
  const svc = new HouseService(m.t.services, {
    debounceMs: 10,
    frameThrottleMs: 10,
    haStillFetcher: async (_services, _row, entityId) => ({
      bytes: entityId === 'camera.garden' ? LARGE_PNG : TINY_PNG,
      contentType: 'image/png',
    }),
    protectReader: async (_services, _row, now) => fakeProtectSnapshot(now),
    protectStillFetcher: async (_services, _row, cameraId) => {
      protectStillCalls.push(cameraId);
      return { bytes: TINY_PNG, contentType: 'image/png' };
    },
  });
  setHouseServiceForTest(m.t.services, svc);
  bindHouseService(m.t.services);

  // Set desk_screens to the strictest locked view ("Only the time" + PIN) to prove room screens ignore it.
  const pinHash = await hashPin('123456');
  await m.t.services.db
    .insert(deskScreens)
    .values({
      id: 1,
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      pinHash,
      pinDigits: 6,
      lockedView: 'time',
      pairedAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: deskScreens.id,
      set: { lockedView: 'time', pinHash, updatedAt: new Date() },
    });

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Home Assistant',
    handle: 'homeassistant',
    fields: { url: mockHa.url },
    secret: 'ha-room-screen-token',
  });

  protectConnId = await insertConnection(m.t.services, {
    catalogId: 'unifi_protect',
    burrowId: TEST_BURROW_ID,
    label: 'UniFi Protect',
    fields: { url: 'https://10.100.0.25' },
    secret: 'fake-protect-key',
  });

  const owner = await m.client(ownerId);
  const setupRes = await owner.request('house.setup', {
    params: B,
    body: { name: 'Maple House', connectionIds: [haConnId, protectConnId] },
  });
  const setup = ok<HouseSetupResponse>(setupRes);
  houseId = setup.houseId;
  kitchenRoomId = must(
    setup.rooms.find((r) => r.name === 'Kitchen'),
    'Kitchen room',
  ).id;
  bedroomRoomId = must(
    setup.rooms.find((r) => r.name === 'Bedroom'),
    'Bedroom room',
  ).id;
  hallRoomId = must(
    setup.rooms.find((r) => r.name === 'Hall'),
    'Hall room',
  ).id;

  // Wait for HA live socket to seed initial states.
  const firstSourceId = must(
    setup.sources.find((src) => src.connectionId === haConnId),
    'HA source',
  ).id;
  await waitFor(() => svc.ha.rawStateOf(firstSourceId, 'light.kitchen_ceiling'));

  const devsRes = await owner.request('house.devices', {
    params: B,
    query: { limit: 60 },
  });
  const devs = ok<{ devices: Array<{ id: string; name: string; roomId: string | null }> }>(devsRes).devices;
  const findDev = (name: string) =>
    must(
      devs.find((d) => d.name === name),
      `device ${name}`,
    ).id;
  kitchenLightDevId = findDev('Kitchen ceiling');
  kitchenBlindDevId = findDev('Kitchen blind');
  kitchenLockDevId = findDev('Back door lock');
  kitchenGarageDevId = findDev('Side garage door');
  kitchenSwitchDevId = findDev('Coffee plug');
  bedroomLightDevId = findDev('Bedroom lamp');
  frontCamDevId = findDev('Front door camera');
  gardenCamDevId = findDev('Garden camera');
  gateDevId = findDev('Driveway gate');
  porchCamDevId = findDev('Porch camera');

  const capOf = async (deviceId: string) => {
    const d = await owner.request('house.device', {
      params: { ...B, deviceId },
    });
    return must(
      ok<{ device: { capabilities: Array<{ id: string }> } }>(d).device.capabilities[0],
      `capability for ${deviceId}`,
    ).id;
  };
  kitchenLightCapId = await capOf(kitchenLightDevId);
  kitchenBlindCapId = await capOf(kitchenBlindDevId);
  kitchenLockCapId = await capOf(kitchenLockDevId);
  kitchenGarageCapId = await capOf(kitchenGarageDevId);
  kitchenSwitchCapId = await capOf(kitchenSwitchDevId);
  bedroomLightCapId = await capOf(bedroomLightDevId);
  gateCapId = await capOf(gateDevId);

  const cozySceneRes = await owner.request('house.scene.set', {
    params: B,
    body: {
      name: 'Kitchen cozy',
      roomId: kitchenRoomId,
      actions: [
        {
          deviceId: kitchenLightDevId,
          capabilityId: kitchenLightCapId,
          action: { kind: 'turn_on', brightness: 50 },
        },
        {
          deviceId: kitchenBlindDevId,
          capabilityId: kitchenBlindCapId,
          action: { kind: 'set_cover', command: 'close' },
        },
      ],
    },
  });
  cozySceneId = ok<{ scene: { id: string } }>(cozySceneRes).scene.id;

  const crossSceneRes = await owner.request('house.scene.set', {
    params: B,
    body: {
      name: 'All lights off',
      roomId: null,
      actions: [
        { deviceId: kitchenLightDevId, capabilityId: kitchenLightCapId, action: { kind: 'turn_off' } },
        { deviceId: bedroomLightDevId, capabilityId: bedroomLightCapId, action: { kind: 'turn_off' } },
      ],
    },
  });
  crossRoomSceneId = ok<{ scene: { id: string } }>(crossSceneRes).scene.id;

  // Insert scenes that cannot run on a room screen (a switch step, and an opaque empty-actions scene) directly.
  unsafeSwitchSceneId = 'hsc_kitchen_unsafe_switch';
  opaqueSceneId = 'hsc_opaque_ha';
  const now = m.t.services.clock();
  await m.t.services.db.insert(houseScenes).values([
    {
      id: unsafeSwitchSceneId,
      houseId,
      roomId: kitchenRoomId,
      name: 'Morning coffee',
      icon: null,
      position: 5,
      actions: [
        { deviceId: kitchenLightDevId, capabilityId: kitchenLightCapId, action: { kind: 'turn_off' } },
        { deviceId: kitchenSwitchDevId, capabilityId: kitchenSwitchCapId, action: { kind: 'turn_on' } },
      ],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: opaqueSceneId,
      houseId,
      roomId: kitchenRoomId,
      name: 'Opaque external scene',
      icon: null,
      position: 6,
      actions: [],
      createdAt: now,
      updatedAt: now,
    },
  ]);

  await owner.close();
});

afterAll(async () => {
  useImageFetcherForTests(m.t.services, null);
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
  await mockHa.close();
});

async function enrollRoomScreen(
  owner: Awaited<ReturnType<typeof m.client>>,
  _seed: string,
  opts: { name: string; roomId: string; cameraDeviceId?: string | null },
) {
  const tabletId = testIdentity();
  const waiting = await m.client(tabletId);
  const reqRes = await waiting.request('enroll.display.request', {
    endpoint: { label: 'Safari on Wall iPad', platform: 'web' },
  });
  const req = ok<{ requestId: string; code: string }>(reqRes);

  const addRes = await owner.request('house.roomScreens.add', {
    code: req.code,
    name: opts.name,
    roomId: opts.roomId,
    ...(opts.cameraDeviceId !== undefined ? { cameraDeviceId: opts.cameraDeviceId } : {}),
  });
  const screen = ok<HouseRoomScreen>(addRes);

  const statusRes = await waiting.request('enroll.display.status', { requestId: req.requestId });
  expect(ok<unknown>(statusRes)).toEqual({
    state: 'added',
    screen: { id: screen.id, name: opts.name, kind: 'room', roomId: opts.roomId },
  });
  await waiting.close();
  return { tabletId, screen };
}

describe('Whombat House room screens (integration)', () => {
  it('enrolls with a dedicated principal, ignores desk lock, isolates ops/subscriptions, acts signed, serves optional camera, excludes backup credentials, and revokes on remove', async () => {
    const owner = await m.client(ownerId);

    // 1. Enroll kitchen room screen with optional Front door camera (note: no desk screen service attached!).
    expect(m.runtime.dispatcher.screens).toBeUndefined();
    const { tabletId, screen } = await enrollRoomScreen(owner, 'tablet-kitchen-1', {
      name: 'Kitchen tablet',
      roomId: kitchenRoomId,
      cameraDeviceId: frontCamDevId,
    });
    expect(screen.roomName).toBe('Kitchen');
    expect(screen.cameraDeviceId).toBe(frontCamDevId);
    expect(screen.cameraName).toBe('Front door camera');
    expect(screen.device).toBe('Wall iPad · Safari');

    // Room screen is listed under house.roomScreens.list, never under endpoints.list.
    const listRes = await owner.request('house.roomScreens.list', {});
    const listOut = ok<{ screens: HouseRoomScreen[]; canAdd: boolean; cameras: Array<{ deviceId: string }> }>(
      listRes,
    );
    expect(listOut.screens.map((s) => s.id)).toEqual([screen.id]);
    expect(listOut.canAdd).toBe(true);
    expect(listOut.cameras.map((c) => c.deviceId).sort()).toEqual(
      [frontCamDevId, gardenCamDevId, porchCamDevId].sort(),
    );

    const epListRes = await owner.request('endpoints.list', {});
    const epPeerIds = ok<{ endpoints: Array<{ peerId: string }> }>(epListRes).endpoints.map((e) => e.peerId);
    expect(epPeerIds).not.toContain(tabletId.peerId);

    // DB check: dedicated system principal created with system='room_screen' and revokedAt=null.
    const [screenDbRow] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, screen.id));
    const screenDb = must(screenDbRow, 'house_room_screens row');
    const [screenPrincipalRow] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.id, screenDb.principalId));
    const screenPrincipal = must(screenPrincipalRow, 'room screen principal');
    expect(screenPrincipal).toMatchObject({
      kind: 'system',
      system: 'room_screen',
      name: 'Kitchen tablet',
      shortName: 'Kitchen tablet',
      revokedAt: null,
    });
    const [screenEndpoint] = await m.t.services.db
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, screenDb.endpointId));
    expect(screenEndpoint?.enrolledVia).toBe('display');

    // 2. Reconnect as room screen: welcome carries screenKind: 'room' and principal: null.
    const roomClient = await m.client(tabletId);
    expect(roomClient.received[0]).toMatchObject({
      t: 'welcome',
      channel: 'app',
      principal: null,
      screenKind: 'room',
    });
    // The room screen speaks the box's own minor, which knows room screens.
    const welcomeMinor = (roomClient.received[0] as { version: { minor: number } }).version.minor;
    expect(welcomeMinor).toBe(SESSION_PROTOCOL.minor);
    expect(welcomeMinor).toBeGreaterThanOrEqual(HOUSE_ROOM_SCREENS_MINOR);

    // 3. Always showing: ignores desk_screens.locked_view='time', returns only Kitchen lights, blinds, safe scene, weather, camera.
    const stateRes = await roomClient.request('screen.house.state', { size: { width: 1024, height: 768 } });
    const state = ok<HouseRoomScreenState>(stateRes);
    expect(state.screen).toEqual({
      id: screen.id,
      name: 'Kitchen tablet',
      roomId: kitchenRoomId,
      roomName: 'Kitchen',
    });
    expect(state.devices.map((d) => d.id).sort()).toEqual([kitchenLightDevId, kitchenBlindDevId].sort());
    expect(state.scenes).toEqual([
      { id: cozySceneId, name: 'Kitchen cozy', roomId: kitchenRoomId, actionCount: 2 },
    ]);
    expect(state.room).toMatchObject({ id: kitchenRoomId, name: 'Kitchen', temperature: 21 });
    expect(state.weather?.temp).toBe(16);
    expect(state.camera?.deviceId).toBe(frontCamDevId);
    expect(state.camera?.imageRef).toBeTruthy();

    // 4. Op isolation: refuses desk screen ops (unlock/lock/state/image) and app/House ops.
    for (const op of [
      'screen.state',
      'screen.unlock',
      'screen.lock',
      'screen.image',
      'house.overview',
      'house.door',
      'house.watch',
      'burrows.list',
    ]) {
      const denied = await roomClient.request(op, {});
      expect(denied, op).toMatchObject({ t: 'error', code: 'unknown_op' });
    }

    // 5. Optional camera still: succeeds for picked camera, refuses other camera or forged ref.
    const cameraImageRef = must(state.camera?.imageRef, 'camera imageRef');
    const imgRes = await roomClient.request('screen.house.image', {
      deviceId: frontCamDevId,
      ref: cameraImageRef,
    });
    expect(ok<{ type: string; data: string }>(imgRes).type).toBe('image/png');

    const wrongCamRes = await roomClient.request('screen.house.image', {
      deviceId: gardenCamDevId,
      ref: cameraImageRef,
    });
    expect(wrongCamRes).toMatchObject({ t: 'error', code: 'not_found' });

    // 6. Scoped read-only `house:<burrowId>` subscription: denies burrow/me, delivers live light AND blind updates.
    roomClient.send({
      t: 'subscribe',
      sub: 's1',
      topics: [`house:${TEST_BURROW_ID}`, `burrow:${TEST_BURROW_ID}`, `me:${IDS.mara}`],
    });
    const subRes = await roomClient.waitFor((msg) => msg.t === 'subscribed' && msg.sub === 's1');
    expect(subRes.t).toBe('subscribed');
    if (subRes.t !== 'subscribed') throw new Error('expected subscribed');
    expect(subRes.denied.map((d) => d.topic).sort()).toEqual(
      [`burrow:${TEST_BURROW_ID}`, `me:${IDS.mara}`].sort(),
    );
    expect(subRes.denied.every((d) => d.reason === 'forbidden')).toBe(true);

    // Subscribing automatically watched Kitchen on HA so the blind entity is subscribed live!
    await waitFor(() => mockHa.watchedEntities().has('cover.kitchen_blind'));

    // Push a live blind position update AND a bedroom light update; room screen sees ONLY Kitchen blind.
    const beforeEvCount = roomClient.received.length;
    mockHa.pushState('cover.kitchen_blind', 'open', { current_position: 42 });
    mockHa.pushState('light.bedroom_lamp', 'off');

    const liveFrame = await waitFor(() => {
      for (let i = beforeEvCount; i < roomClient.received.length; i++) {
        const msg = roomClient.received[i] as {
          t?: string;
          event?: {
            type?: string;
            rooms?: Array<{ id: string }>;
            doors?: unknown;
            technical?: unknown;
            watchedRoom?: {
              devices: Array<{ id: string; capabilities: Array<{ state: { position?: number | null } }> }>;
            } | null;
          };
        };
        if (msg.t !== 'event' || msg.event?.type !== 'house.update') continue;
        const blind = msg.event.watchedRoom?.devices.find((d) => d.id === kitchenBlindDevId);
        if (blind?.capabilities[0]?.state.position === 42) return msg.event;
      }
      return undefined;
    });
    expect(liveFrame.rooms?.map((r) => r.id)).toEqual([kitchenRoomId]);
    expect(liveFrame.doors ?? null).toBeNull();
    expect(liveFrame.technical ?? null).toBeNull();
    expect(liveFrame.watchedRoom?.devices.some((d) => d.id === bedroomLightDevId)).toBe(false);

    // 7. Signed actions via `screen.house.act` (light + safe scene) and strict refusals.
    const actLightRes = await roomClient.request('screen.house.act', {
      kind: 'capability',
      deviceId: kitchenLightDevId,
      capabilityId: kitchenLightCapId,
      action: { kind: 'turn_on', brightness: 80 },
    });
    const actLight = ok<HouseRoomScreenActResult>(actLightRes);
    expect(actLight.outcome).toBe('done');
    expect(actLight.actionIds).toHaveLength(1);

    // Verify action record & Ed25519 signature of event signed by room screen's dedicated principal!
    const lightActionId = must(actLight.actionIds[0], 'light actionId');
    const [actionRow] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, lightActionId));
    expect(actionRow).toMatchObject({
      op: 'screen.house.act',
      actorId: screenPrincipal.id,
      state: 'done',
    });
    expect(actionRow?.haContextId).toBeTruthy();

    const [signedEvRow] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.actorId, screenPrincipal.id), eq(events.type, 'house.room_screen_acted')))
      .orderBy(desc(events.seq))
      .limit(1);
    const signedEv = must(signedEvRow, 'signed room screen event');
    expect(verifyEvent(rowToSignedEvent(signedEv), screenPrincipal.publicKey)).toEqual({ ok: true });

    // Owner's room detail attributes "Why it's on" to "Kitchen tablet", while room screen scrubs `cause`.
    const ownerRoomRes = await owner.request('house.room', {
      params: { ...B, roomId: kitchenRoomId },
    });
    const ownerRoom = ok<HouseRoomDetail>(ownerRoomRes);
    const ownerLight = ownerRoom.devices.find((d) => d.id === kitchenLightDevId);
    expect(ownerLight?.capabilities[0]?.state.cause).toMatchObject({
      kind: 'whombat',
      byName: 'Kitchen tablet',
      actionId: actLight.actionIds[0],
    });
    const rsAfter = ok<HouseRoomScreenState>(await roomClient.request('screen.house.state', {}));
    expect(
      rsAfter.devices.find((d) => d.id === kitchenLightDevId)?.capabilities[0]?.state.cause,
    ).toBeUndefined();

    // Safe scene runs both light and blind steps signed as room screen principal.
    const actSceneRes = await roomClient.request('screen.house.act', {
      kind: 'scene',
      sceneId: cozySceneId,
    });
    const actScene = ok<HouseRoomScreenActResult>(actSceneRes);
    expect(actScene).toMatchObject({ outcome: 'done' });
    expect(actScene.actionIds).toHaveLength(2);

    // Refusals: other room, lock, garage door, switch, unsafe switch scene, cross-room scene, opaque scene.
    for (const bad of [
      {
        kind: 'capability',
        deviceId: bedroomLightDevId,
        capabilityId: bedroomLightCapId,
        action: { kind: 'toggle' },
      },
      {
        kind: 'capability',
        deviceId: kitchenGarageDevId,
        capabilityId: kitchenGarageCapId,
        action: { kind: 'set_cover', command: 'open' },
      },
      {
        kind: 'capability',
        deviceId: kitchenSwitchDevId,
        capabilityId: kitchenSwitchCapId,
        action: { kind: 'toggle' },
      },
      { kind: 'scene', sceneId: unsafeSwitchSceneId },
      { kind: 'scene', sceneId: crossRoomSceneId },
      { kind: 'scene', sceneId: opaqueSceneId },
    ]) {
      const refused = await roomClient.request('screen.house.act', bad);
      expect(refused, JSON.stringify(bad)).toMatchObject({ t: 'error', code: 'forbidden' });
    }
    // Schema itself rejects door action on lock.
    const doorSchemaRefused = await roomClient.request('screen.house.act', {
      kind: 'capability',
      deviceId: kitchenLockDevId,
      capabilityId: kitchenLockCapId,
      action: { kind: 'door', command: 'unlock' },
    });
    expect(doorSchemaRefused).toMatchObject({ t: 'error', code: 'validation_failed' });

    // 8. Backup file NEVER contains any room screen credentials (endpointId, peerId, publicKey, principalId, secretKeyEnc, screenId).
    const [burrowRowRaw] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [maraRowRaw] = await m.t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    const burrowRow = must(burrowRowRaw, 'burrow row');
    const maraRow = must(maraRowRaw, 'mara row');
    const made = await makeBackupFile(m.t.services, {
      id: 'bkf_roomscreen_check',
      burrow: burrowRow,
      maker: maraRow,
      makerEmail: maraRow.email ?? 'mara@example.com',
      categories: ['settings', 'connections', 'agents', 'messages', 'vault'],
      password: 'test-backup-password-123',
      expected: 10,
      progress: () => {},
    });
    const dumped: string[] = [];
    try {
      await readBackupBody(made.path, 'test-backup-password-123', {
        manifest: (raw) => {
          dumped.push(raw.toString('utf8'));
        },
        record: (_kind, rec) => {
          dumped.push(JSON.stringify(rec));
        },
      });
    } finally {
      await rm(made.path, { force: true });
    }
    const allBackupText = dumped.join('\n');
    for (const secret of [
      screen.id,
      screenDb.endpointId,
      screenDb.principalId,
      tabletId.peerId,
      tabletId.publicKey,
      screenPrincipal.publicKey,
      screenPrincipal.secretKeyEnc,
    ]) {
      expect(allBackupText).not.toContain(secret);
    }

    // 9. Owner renames, moves to Bedroom, and clears camera: updates principal name, emits reset, shifts scope.
    const beforeResetCount = roomClient.received.length;
    const updRes = await owner.request('house.roomScreens.update', {
      screenId: screen.id,
      name: 'Bedroom wall',
      roomId: bedroomRoomId,
      cameraDeviceId: null,
    });
    expect(ok<HouseRoomScreen>(updRes)).toMatchObject({
      name: 'Bedroom wall',
      roomId: bedroomRoomId,
      roomName: 'Bedroom',
      cameraDeviceId: null,
      cameraName: null,
    });

    const [renamedPrincipal] = await m.t.services.db
      .select({ name: principals.name, shortName: principals.shortName })
      .from(principals)
      .where(eq(principals.id, screenPrincipal.id));
    expect(renamedPrincipal).toEqual({ name: 'Bedroom wall', shortName: 'Bedroom wall' });

    await waitFor(() =>
      roomClient.received
        .slice(beforeResetCount)
        .find((msg) => (msg as { t?: string; event?: { type?: string } }).event?.type === 'house.reset'),
    );

    const movedState = ok<HouseRoomScreenState>(await roomClient.request('screen.house.state', {}));
    expect(movedState.room?.id).toBe(bedroomRoomId);
    expect(movedState.devices.map((d) => d.id)).toEqual([bedroomLightDevId]);
    expect(movedState.camera).toBeNull();

    // Camera still is refused once cleared, kitchen light is now refused, bedroom light is now allowed!
    expect(
      await roomClient.request('screen.house.image', {
        deviceId: frontCamDevId,
        ref: cameraImageRef,
      }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
    expect(
      await roomClient.request('screen.house.act', {
        kind: 'capability',
        deviceId: kitchenLightDevId,
        capabilityId: kitchenLightCapId,
        action: { kind: 'toggle' },
      }),
    ).toMatchObject({ t: 'error', code: 'forbidden' });
    expect(
      await roomClient.request('screen.house.act', {
        kind: 'capability',
        deviceId: bedroomLightDevId,
        capabilityId: bedroomLightCapId,
        action: { kind: 'toggle' },
      }),
    ).toMatchObject({ t: 'result', output: { outcome: 'done' } });

    // 10. Remove room screen: immediately closes session, revokes endpoint AND principal, blocks pipeline commit.
    const remRes = await owner.request('house.roomScreens.remove', { screenId: screen.id });
    expect(remRes).toMatchObject({ t: 'result', output: { ok: true } });

    await waitFor(() => roomClient.received.find((msg) => (msg as { t?: string }).t === 'revoked'));

    const [revokedPrincipal] = await m.t.services.db
      .select({ revokedAt: principals.revokedAt })
      .from(principals)
      .where(eq(principals.id, screenPrincipal.id));
    expect(revokedPrincipal?.revokedAt).not.toBeNull();

    const [revokedEp] = await m.t.services.db
      .select({ revokedAt: applianceEndpoints.revokedAt })
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, screenDb.endpointId));
    expect(revokedEp?.revokedAt).not.toBeNull();

    // Revoked principal can no longer commit through the pipeline.
    await expect(
      m.t.services.pipeline.commit(
        houseRoomScreenAct,
        {
          kind: 'capability',
          deviceId: bedroomLightDevId,
          capabilityId: bedroomLightCapId,
          action: { kind: 'toggle' },
        },
        { burrowId: TEST_BURROW_ID, actorId: screenPrincipal.id },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    // Reconnecting with the revoked tablet key fails with `revoked`.
    await expect(m.client(tabletId)).rejects.toThrow();

    await roomClient.close();
    await owner.close();
  });

  it('refuses member management, enforces protocol minor gate, fails closed on orphan display keys, revokes via endpoints.revoke, settles mid-tap removal, and streams large camera images via export', async () => {
    const owner = await m.client(ownerId);

    // 1. Member viewer is refused on all `house.roomScreens.*` ops (both session allowlist and direct pipeline commit).
    const memberAccountId = localId('acc');
    const memberPrincipalId = newId('principal');
    const memberKp = generateKeypair();
    const memberIdentity = testIdentity();
    const memberEndpointId = localId('ep');
    const now = m.t.services.clock();
    await m.t.services.db.insert(accounts).values({
      id: memberAccountId,
      email: 'member-rs@member.whombat.local',
      name: 'Sam Member',
      createdAt: now,
    });
    await m.t.services.db.insert(principals).values({
      id: memberPrincipalId,
      burrowId: TEST_BURROW_ID,
      accountId: memberAccountId,
      kind: 'person',
      name: 'Sam Member',
      shortName: 'Sam',
      handle: 'sam-room-screen',
      publicKey: memberKp.publicKey,
      fingerprint: fingerprintOf(memberKp.publicKey),
      secretKeyEnc: m.t.services.custody.encrypt(memberPrincipalId, memberKp.secretKey),
      memberAccess: 'talk',
      createdAt: now,
    });
    await m.t.services.db.insert(housePermissions).values({
      houseId,
      principalId: memberPrincipalId,
      permissions: { see: true, use: true, doors: true, cameras: true, alerts: true, technical: true },
      defaultForYou: [],
      updatedAt: now,
    });
    await m.t.services.db.insert(applianceEndpoints).values({
      id: memberEndpointId,
      peerId: memberIdentity.peerId,
      publicKey: memberIdentity.publicKey,
      accountId: memberAccountId,
      label: 'Sam phone',
      platform: 'web',
      enrolledVia: 'invite',
    });

    const memberClient = await m.client(memberIdentity);
    for (const op of [
      'house.roomScreens.list',
      'house.roomScreens.add',
      'house.roomScreens.update',
      'house.roomScreens.remove',
    ]) {
      const denied = await memberClient.request(op, {});
      expect(denied, op).toMatchObject({ t: 'error', code: 'unknown_op' });
    }
    await expect(
      m.t.services.pipeline.commit(
        houseRoomScreenUpdate,
        { screenId: 'hrs_nonexistent01', name: 'Nope' },
        { burrowId: TEST_BURROW_ID, actorId: memberPrincipalId },
      ),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      m.t.services.pipeline.commit(
        houseRoomScreenRemove,
        { screenId: 'hrs_nonexistent01', byEndpointId: memberEndpointId },
        { burrowId: TEST_BURROW_ID, actorId: memberPrincipalId },
      ),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await memberClient.close();

    // 2. Enrolling a waiting display app below HOUSE_ROOM_SCREENS_MINOR is refused with `screen_update_required`
    //    and leaves no endpoint or principal behind.
    const oldTabletId = testIdentity();
    const oldWaiting = await m.client(oldTabletId, { minor: HOUSE_ROOM_SCREENS_MINOR - 1 });
    const oldReq = ok<{ requestId: string; code: string }>(
      await oldWaiting.request('enroll.display.request', {
        endpoint: { label: 'Old Wall Tablet', platform: 'web' },
      }),
    );
    const oldAddRes = await owner.request('house.roomScreens.add', {
      code: oldReq.code,
      name: 'Old tablet',
      roomId: kitchenRoomId,
    });
    expect(oldAddRes).toMatchObject({
      t: 'error',
      code: 'conflict',
      details: { code: 'screen_update_required' },
    });
    const [oldEp] = await m.t.services.db
      .select({ id: applianceEndpoints.id })
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.peerId, oldTabletId.peerId));
    expect(oldEp).toBeUndefined();
    await oldWaiting.close();

    // 3. Rollback / orphaned `display` endpoint check: a `display` endpoint with NEITHER a `house_room_screens` row
    //    NOR a `screens` row gets zero ops, zero subscriptions, and zero streams (fails closed).
    const orphanId = testIdentity();
    const orphanEpId = localId('ep');
    await m.t.services.db.insert(applianceEndpoints).values({
      id: orphanEpId,
      peerId: orphanId.peerId,
      publicKey: orphanId.publicKey,
      accountId: ownerId.accountId,
      label: 'Orphan Display',
      platform: 'web',
      enrolledVia: 'display',
    });
    const orphanClient = await m.client(orphanId);
    expect((orphanClient.received[0] as { screenKind?: unknown }).screenKind).toBeUndefined();
    for (const op of [
      'screen.house.state',
      'screen.house.act',
      'screen.house.image',
      'screen.state',
      'screen.unlock',
      'screen.image',
      'house.overview',
      'burrows.list',
      'endpoints.list',
    ]) {
      expect(await orphanClient.request(op, {}), op).toMatchObject({ t: 'error', code: 'unknown_op' });
    }
    orphanClient.send({
      t: 'subscribe',
      sub: 'orphan-sub',
      topics: [`house:${TEST_BURROW_ID}`, `burrow:${TEST_BURROW_ID}`],
    });
    const orphanSubErr = await orphanClient.waitFor(
      (msg) => msg.t === 'error' && (msg.details as { sub?: string } | undefined)?.sub === 'orphan-sub',
    );
    expect(orphanSubErr).toMatchObject({ t: 'error', code: 'forbidden' });
    const orphanExport = await orphanClient.open({
      kind: 'export',
      op: 'screen.house.image',
      input: { deviceId: frontCamDevId, ref: 'abcdefghijklmnop.signature' },
    });
    expect(orphanExport.answer).toMatchObject({ t: 'error', code: 'stream_refused' });
    await orphanClient.close();

    // 4. Removing a room screen through `endpoints.revoke` deletes `house_room_screens`, revokes principal, and closes session.
    const { tabletId: revokeViaEpTablet, screen: revokeViaEpScreen } = await enrollRoomScreen(
      owner,
      'tablet-ep-revoke',
      { name: 'Hallway tablet', roomId: kitchenRoomId },
    );
    const [revokeDbRow] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, revokeViaEpScreen.id));
    const revokeDb = must(revokeDbRow, 'room screen for endpoints.revoke');
    const epRevokeClient = await m.client(revokeViaEpTablet);

    const epRevokeRes = await owner.request('endpoints.revoke', { endpointId: revokeDb.endpointId });
    expect(epRevokeRes.t).toBe('result');
    await waitFor(() => epRevokeClient.received.find((msg) => (msg as { t?: string }).t === 'revoked'));
    const [afterEpRevokeScreen] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, revokeDb.id));
    expect(afterEpRevokeScreen).toBeUndefined();
    const [afterEpRevokePrincipal] = await m.t.services.db
      .select({ revokedAt: principals.revokedAt })
      .from(principals)
      .where(eq(principals.id, revokeDb.principalId));
    expect(afterEpRevokePrincipal?.revokedAt).not.toBeNull();
    await expect(m.client(revokeViaEpTablet)).rejects.toThrow();
    await epRevokeClient.close();
    // Reconnect owner after authz_changed from endpoint revocation.
    await owner.close();
    const owner2 = await m.client(ownerId);

    // 5. Large camera still (> 64 KiB) falls back to `too_large` / `use_export_stream` and streams via export!
    const { tabletId: liveTabletId, screen: liveScreen } = await enrollRoomScreen(owner2, 'tablet-live', {
      name: 'Garden view tablet',
      roomId: kitchenRoomId,
      cameraDeviceId: gardenCamDevId,
    });
    const [liveDbRow] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, liveScreen.id));
    const liveDb = must(liveDbRow, 'live room screen row');
    const liveClient = await m.client(liveTabletId);

    const liveState = ok<HouseRoomScreenState>(await liveClient.request('screen.house.state', {}));
    const largeRef = must(liveState.camera?.imageRef, 'large camera ref');
    const inlineTooLarge = await liveClient.request('screen.house.image', {
      deviceId: gardenCamDevId,
      ref: largeRef,
    });
    expect(inlineTooLarge).toMatchObject({
      t: 'error',
      code: 'too_large',
      details: { code: 'use_export_stream' },
    });
    const exportOpen = await liveClient.open({
      kind: 'export',
      op: 'screen.house.image',
      input: { deviceId: gardenCamDevId, ref: largeRef },
    });
    expect(exportOpen.answer).toMatchObject({
      t: 'opened',
      meta: { kind: 'export', contentType: 'application/json' },
    });
    const streamedBytes = (await liveClient.readStream(exportOpen.stream)).bytes;
    const streamedJson = JSON.parse(new TextDecoder().decode(streamedBytes)) as {
      type: string;
      data: string;
    };
    expect(streamedJson.type).toBe('image/png');
    expect(Buffer.from(streamedJson.data, 'base64')).toEqual(LARGE_PNG);

    // 6. Removing a room screen WHILE its `screen.house.act` is in flight still settles `house_actions` to `done` (never stuck `pending`)!
    const gate = mockHa.holdNextCall();
    const actInFlight = liveClient.request('screen.house.act', {
      kind: 'capability',
      deviceId: kitchenLightDevId,
      capabilityId: kitchenLightCapId,
      action: { kind: 'toggle' },
    });
    // Wait until HA has received the in-flight call_service (the commit transaction has already inserted `pending`!).
    await gate.arrived;
    const [pendingAction] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(and(eq(houseActions.actorId, liveDb.principalId), eq(houseActions.state, 'pending')))
      .orderBy(desc(houseActions.createdAt))
      .limit(1);
    const midTapAction = must(pendingAction, 'in-flight pending house_action');

    // Remove the room screen mid-tap (revoking both its endpoint and its dedicated principal!).
    const midRemoveRes = await owner2.request('house.roomScreens.remove', { screenId: liveScreen.id });
    expect(midRemoveRes).toMatchObject({ t: 'result', output: { ok: true } });
    await waitFor(() => liveClient.received.find((msg) => (msg as { t?: string }).t === 'revoked'));

    // Release HA's call_service response and wait for `house_actions` to settle via smart_home.
    // (The screen's session was already revoked, so do not block waiting for its RPC reply.)
    void actInFlight.catch(() => undefined);
    gate.release();

    const settledRow = await waitFor(async () => {
      const [row] = await m.t.services.db
        .select()
        .from(houseActions)
        .where(eq(houseActions.id, midTapAction.id));
      return row?.state !== 'pending' ? row : undefined;
    });
    expect(settledRow).toMatchObject({
      id: midTapAction.id,
      actorId: liveDb.principalId,
      state: 'done',
    });
    expect(settledRow.haContextId).toBeTruthy();

    await liveClient.close();
    await owner2.close();

    // 7. Room-screen principal handles always satisfy core's Handle pattern (even when screen ids contain `_` or `-`).
    // Reconnect owner after authz_changed from mid-tap room-screen removal.
    const owner3 = await m.client(ownerId);
    const weirdIds = ['hrs_abc_def-000001', 'hrs_1234567-000002'];
    let idx = 0;
    setRoomScreenIdGeneratorForTest(() => weirdIds[idx++] ?? newId('houseRoomScreen'));
    const createdHandles: string[] = [];
    const cleanupScreenIds: string[] = [];
    try {
      for (const name of ['Underscore tablet', 'Hyphen tablet']) {
        const enrolled = await enrollRoomScreen(owner3, name, { name, roomId: kitchenRoomId });
        cleanupScreenIds.push(enrolled.screen.id);
        const [rsRow] = await m.t.services.db
          .select({ principalId: houseRoomScreens.principalId })
          .from(houseRoomScreens)
          .where(eq(houseRoomScreens.id, enrolled.screen.id));
        const [pRow] = await m.t.services.db
          .select({ handle: principals.handle })
          .from(principals)
          .where(eq(principals.id, must(rsRow, 'weird-id room screen').principalId));
        const handle = must(pRow, 'weird-id room screen principal').handle;
        expect(() => Handle.parse(handle)).not.toThrow();
        expect(handle).toMatch(/^room-screen(?:-\d+)?$/);
        createdHandles.push(handle);
      }
      expect(new Set(createdHandles).size).toBe(2);
    } finally {
      setRoomScreenIdGeneratorForTest(null);
      await owner3.close();
      for (const sid of cleanupScreenIds) {
        const remover = await m.client(ownerId);
        await remover.request('house.roomScreens.remove', { screenId: sid });
        await remover.close();
      }
    }
  });

  it('puts a Protect still, picked doors without a PIN, whole-house scenes and a picked calendar on a room screen, and a removed screen can do none of it', async () => {
    const owner = await m.client(ownerId);
    const now = m.t.services.clock();
    const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();

    // The owner's Google account: a Family calendar with two events soon and one next week, and a private event in
    // the main calendar that must never reach the screen.
    const google = await storeGoogleConnection(m.t.services, {
      accountId: must(ownerId.accountId, 'owner account'),
      requested: ['calendar'],
      tokens: {
        accessToken: FAKE_ACCESS_TOKEN,
        refreshToken: FAKE_REFRESH_TOKEN,
        expiresAt: new Date(now.getTime() + 3_600_000),
        scopes: googleScopesFor(['calendar']),
      },
      user: { sub: 'sub-wall-screens', email: 'sam@example.com', name: 'Sam' },
    });
    const fakeGoogle = m.t.services.google.workspace as FakeGoogleWorkspace;
    const calendarState = fakeGoogle.stateFor(FAKE_ACCESS_TOKEN);
    const template = must(calendarState.events[0], 'seeded event');
    const event = (id: string, calendarId: string, summary: string, from: number, to: number) => ({
      ...template,
      id,
      calendarId,
      summary,
      description: 'Bring the blue folder',
      location: '1 Example Street',
      start: at(from),
      end: at(to),
      allDay: false,
      guests: [],
    });
    calendarState.calendarNames = { ...calendarState.calendarNames, family: 'Family' };
    calendarState.events.push(
      event('evt_wall_swim', 'family', 'Swimming lesson', 0.5, 1.5),
      event('evt_wall_piano', 'family', 'Piano', 2, 3),
      event('evt_wall_later', 'family', 'Holiday', 100, 101),
      event('evt_wall_private', 'primary', 'Doctor', 1, 2),
    );

    // 1. A screen in the hall with the Protect camera's still.
    const { tabletId, screen } = await enrollRoomScreen(owner, 'tablet-wall-hall', {
      name: 'Hall wall screen',
      roomId: hallRoomId,
      cameraDeviceId: porchCamDevId,
    });
    const [screenRow] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, screen.id));
    const screenPrincipalId = must(screenRow, 'hall screen row').principalId;
    const wall = await m.client(tabletId);

    const firstState = ok<HouseRoomScreenState>(await wall.request('screen.house.state', {}));
    expect(firstState.camera?.deviceId).toBe(porchCamDevId);
    expect(firstState.doors).toEqual([]);
    expect(firstState.pickedScenes).toEqual([]);
    expect(firstState.calendar).toBeNull();
    const still = ok<{ type: string; data: string }>(
      await wall.request('screen.house.image', {
        deviceId: porchCamDevId,
        ref: must(firstState.camera?.imageRef, 'Protect still ref'),
      }),
    );
    expect(still.type).toBe('image/png');
    expect(protectStillCalls).toContain('cam_porch');

    // 2. What the owner may pick: doors and gates from any room, scenes of lights and blinds only.
    const options = ok<{
      doors: Array<{ deviceId: string }>;
      scenes: Array<{ sceneId: string }>;
    }>(await owner.request('house.roomScreens.list', {}));
    expect(options.doors.map((d) => d.deviceId)).toEqual(
      expect.arrayContaining([gateDevId, kitchenLockDevId, kitchenGarageDevId]),
    );
    expect(options.doors.map((d) => d.deviceId)).not.toContain(kitchenLightDevId);
    expect(options.scenes.map((sc) => sc.sceneId)).toEqual(
      expect.arrayContaining([crossRoomSceneId, cozySceneId]),
    );
    expect(options.scenes.map((sc) => sc.sceneId)).not.toContain(unsafeSwitchSceneId);

    const calendars = ok<{
      accounts: Array<{
        connectionId: string;
        calendars: Array<{ id: string; name: string }>;
        problem: boolean;
      }>;
    }>(await owner.request('house.roomScreens.calendars', {}));
    const account = must(
      calendars.accounts.find((a) => a.connectionId === google.id),
      'Google account in the calendar list',
    );
    expect(account.problem).toBe(false);
    expect(account.calendars.map((cal) => cal.id)).toEqual(expect.arrayContaining(['primary', 'family']));

    // Not a door, a door in Technical, a scene with a switch, a calendar of nobody's: each refused.
    const notADoor = await owner.request('house.roomScreens.update', {
      screenId: screen.id,
      doorDeviceIds: [kitchenLightDevId],
    });
    expect(notADoor).toMatchObject({ t: 'error', details: { code: 'door_invalid' } });
    expect(
      await owner.request('house.devices.set', {
        params: B,
        body: { deviceId: kitchenLockDevId, placement: 'technical' },
      }),
    ).toMatchObject({ t: 'result' });
    const technicalDoor = await owner.request('house.roomScreens.update', {
      screenId: screen.id,
      doorDeviceIds: [kitchenLockDevId],
    });
    expect(technicalDoor).toMatchObject({ t: 'error', details: { code: 'door_invalid' } });
    expect(
      await owner.request('house.devices.set', {
        params: B,
        body: { deviceId: kitchenLockDevId, placement: 'room', roomId: kitchenRoomId },
      }),
    ).toMatchObject({ t: 'result' });
    const unsafeScene = await owner.request('house.roomScreens.update', {
      screenId: screen.id,
      sceneIds: [unsafeSwitchSceneId],
    });
    expect(unsafeScene).toMatchObject({ t: 'error', details: { code: 'scene_invalid' } });
    const strangerCalendar = await owner.request('house.roomScreens.update', {
      screenId: screen.id,
      calendar: { connectionId: 'con_not_the_owners', calendarId: 'family' },
    });
    expect(strangerCalendar).toMatchObject({ t: 'error', details: { code: 'calendar_invalid' } });

    // 3. The owner picks the gate, the whole-house scene and the Family calendar.
    const picked = ok<HouseRoomScreen>(
      await owner.request('house.roomScreens.update', {
        screenId: screen.id,
        doorDeviceIds: [gateDevId],
        sceneIds: [crossRoomSceneId],
        calendar: { connectionId: google.id, calendarId: 'family' },
      }),
    );
    expect(picked).toMatchObject({
      doorDeviceIds: [gateDevId],
      sceneIds: [crossRoomSceneId],
      calendar: { connectionId: google.id, calendarId: 'family', name: 'Family' },
    });

    const state = ok<HouseRoomScreenState>(await wall.request('screen.house.state', {}));
    expect(state.doors.map((d) => d.deviceId)).toEqual([gateDevId]);
    const gateDoor = must(state.doors[0], 'gate on the screen');
    expect(gateDoor.capabilityId).toBe(gateCapId);
    expect(gateDoor.actions.map((a) => a.kind)).toEqual(expect.arrayContaining(['open', 'close']));
    expect(state.pickedScenes.map((sc) => sc.id)).toEqual([crossRoomSceneId]);
    // Only the Family calendar's events of today and tomorrow, time and title only.
    expect(state.calendar?.name).toBe('Family');
    expect(state.calendar?.problem).toBeNull();
    expect(state.calendar?.events.map((e) => e.title)).toEqual(['Swimming lesson', 'Piano']);
    for (const e of state.calendar?.events ?? []) {
      expect(Object.keys(e).sort()).toEqual(['allDay', 'end', 'start', 'title']);
    }
    expect(JSON.stringify(state)).not.toContain('Doctor');
    expect(JSON.stringify(state)).not.toContain('Example Street');
    expect(JSON.stringify(state)).not.toContain('blue folder');

    // 4. The gate: opening asks first, then opens without a PIN, recorded with the screen as who did it.
    const unconfirmed = await wall.request('screen.house.door', {
      deviceId: gateDevId,
      capabilityId: gateCapId,
      command: 'open',
    });
    expect(unconfirmed).toMatchObject({ t: 'error', details: { code: 'confirm_first' } });

    const callsBefore = mockHa.calls.length;
    const openRequestId = 'req_wall_gate_open_1';
    const opened = ok<HouseRoomScreenActResult>(
      await wall.request(
        'screen.house.door',
        { deviceId: gateDevId, capabilityId: gateCapId, command: 'open', confirmed: true },
        { id: openRequestId },
      ),
    );
    expect(opened.outcome).toBe('done');
    expect(mockHa.calls.slice(callsBefore)).toEqual([
      {
        domain: 'cover',
        service: 'open_cover',
        data: expect.objectContaining({ entity_id: 'cover.driveway_gate' }),
      },
    ]);
    const [doorAction] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, must(opened.actionIds[0], 'door action id')));
    expect(doorAction).toMatchObject({ op: 'house.door', actorId: screenPrincipalId, state: 'done' });
    // Its receipt answers a resend of the same request without opening the gate again.
    const resent = ok<HouseRoomScreenActResult>(
      await wall.request(
        'screen.house.door',
        { deviceId: gateDevId, capabilityId: gateCapId, command: 'open', confirmed: true },
        { id: openRequestId },
      ),
    );
    expect(resent).toEqual(opened);
    expect(mockHa.calls.length).toBe(callsBefore + 1);
    const [receipt] = await m.t.services.db
      .select()
      .from(commandReceipts)
      .where(and(eq(commandReceipts.op, 'screen.house.door'), eq(commandReceipts.requestId, openRequestId)));
    expect(receipt?.state).toBe('completed');

    // Closing needs no question; a door that isn't picked, or a command it doesn't have, is refused.
    const closed = ok<HouseRoomScreenActResult>(
      await wall.request('screen.house.door', {
        deviceId: gateDevId,
        capabilityId: gateCapId,
        command: 'close',
      }),
    );
    expect(closed.outcome).toBe('done');
    const notPicked = await wall.request('screen.house.door', {
      deviceId: kitchenGarageDevId,
      capabilityId: kitchenGarageCapId,
      command: 'open',
      confirmed: true,
    });
    expect(notPicked).toMatchObject({ t: 'error', code: 'forbidden' });
    const lockOnGate = await wall.request('screen.house.door', {
      deviceId: gateDevId,
      capabilityId: gateCapId,
      command: 'unlock',
      confirmed: true,
    });
    expect(lockOnGate).toMatchObject({ t: 'error', code: 'forbidden' });
    // The owner's door op stays out of reach.
    expect(await wall.request('house.door', {})).toMatchObject({ t: 'error', code: 'unknown_op' });

    // 5. The whole-house scene runs from the hall, though its lights are in the kitchen and bedroom.
    const ranScene = ok<HouseRoomScreenActResult>(
      await wall.request('screen.house.act', { kind: 'scene', sceneId: crossRoomSceneId }),
    );
    expect(ranScene.outcome).toBe('done');
    expect(ranScene.actionIds).toHaveLength(2);

    // 6. Taking the gate off the screen ends it at once.
    await owner.request('house.roomScreens.update', { screenId: screen.id, doorDeviceIds: [] });
    const unpicked = await wall.request('screen.house.door', {
      deviceId: gateDevId,
      capabilityId: gateCapId,
      command: 'close',
    });
    expect(unpicked).toMatchObject({ t: 'error', code: 'forbidden' });
    await owner.request('house.roomScreens.update', { screenId: screen.id, doorDeviceIds: [gateDevId] });

    // 7. A removed screen can do none of it.
    expect(await owner.request('house.roomScreens.remove', { screenId: screen.id })).toMatchObject({
      t: 'result',
      output: { ok: true },
    });
    await waitFor(() => wall.received.find((msg) => (msg as { t?: string }).t === 'revoked'));
    await expect(
      m.t.services.pipeline.commit(
        houseRoomScreenDoor,
        { deviceId: gateDevId, capabilityId: gateCapId, command: 'close' },
        { burrowId: TEST_BURROW_ID, actorId: screenPrincipalId },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      m.t.services.pipeline.commit(
        houseRoomScreenAct,
        { kind: 'scene', sceneId: crossRoomSceneId },
        { burrowId: TEST_BURROW_ID, actorId: screenPrincipalId },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(m.client(tabletId)).rejects.toThrow();

    await wall.close();
    await owner.close();
  });

  it('gives apps from before the owner’s picks none of them, and lets them neither set nor work them', async () => {
    const owner = await m.client(ownerId);
    const older = HOUSE_WALL_SCREENS_MINOR - 1;
    const oldOwner = await m.client(ownerId, { minor: older });
    const { tabletId, screen } = await enrollRoomScreen(owner, 'tablet-older-kitchen', {
      name: 'Older kitchen screen',
      roomId: kitchenRoomId,
    });
    ok<HouseRoomScreen>(
      await owner.request('house.roomScreens.update', {
        screenId: screen.id,
        doorDeviceIds: [gateDevId],
        sceneIds: [crossRoomSceneId],
      }),
    );

    // The owner's older app: no calendars to pick and no picks to set, though it still renames the screen.
    expect(await oldOwner.request('house.roomScreens.calendars', {})).toMatchObject({
      t: 'error',
      details: { code: 'screen_update_required' },
    });
    expect(
      await oldOwner.request('house.roomScreens.update', { screenId: screen.id, doorDeviceIds: [] }),
    ).toMatchObject({ t: 'error', details: { code: 'screen_update_required' } });
    expect(
      await oldOwner.request('house.roomScreens.update', { screenId: screen.id, name: 'Kitchen wall' }),
    ).toMatchObject({ t: 'result' });
    const [kept] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, screen.id));
    expect(kept?.picks).toMatchObject({ doors: [gateDevId], scenes: [crossRoomSceneId] });

    // The screen's older app: its room only, and none of the picks work from it.
    const oldWall = await m.client(tabletId, { minor: older });
    const state = ok<Partial<HouseRoomScreenState>>(await oldWall.request('screen.house.state', {}));
    expect(state.doors ?? []).toEqual([]);
    expect(state.pickedScenes ?? []).toEqual([]);
    expect(state.calendar ?? null).toBeNull();
    expect(state.scenes?.map((sc) => sc.id)).toContain(cozySceneId);
    expect(state.scenes?.map((sc) => sc.id)).not.toContain(crossRoomSceneId);
    expect(
      await oldWall.request('screen.house.door', {
        deviceId: gateDevId,
        capabilityId: gateCapId,
        command: 'close',
      }),
    ).toMatchObject({ t: 'error', details: { code: 'screen_update_required' } });
    expect(
      await oldWall.request('screen.house.act', { kind: 'scene', sceneId: crossRoomSceneId }),
    ).toMatchObject({ t: 'error', code: 'forbidden' });
    expect(await oldWall.request('screen.house.act', { kind: 'scene', sceneId: cozySceneId })).toMatchObject({
      t: 'result',
    });

    // Its live frames carry no doors, though the gate is on the screen.
    oldWall.send({ t: 'subscribe', sub: 'older', topics: [`house:${TEST_BURROW_ID}`] });
    await oldWall.waitFor((msg) => msg.t === 'subscribed' && msg.sub === 'older');
    await waitFor(() => mockHa.watchedEntities().has('cover.kitchen_blind'));
    const before = oldWall.received.length;
    mockHa.pushState('cover.kitchen_blind', 'open', { current_position: 17 });
    const frames = await waitFor(() => {
      const got = oldWall.received.slice(before).flatMap((msg) => {
        const e = (msg as { t?: string; event?: { type?: string } & Record<string, unknown> }).event;
        return (msg as { t?: string }).t === 'event' && e?.type === 'house.update' ? [e] : [];
      });
      return got.some((e) => JSON.stringify(e.watchedRoom ?? null).includes('"position":17'))
        ? got
        : undefined;
    });
    expect(frames.every((e) => (e.doors ?? null) === null)).toBe(true);

    expect(await owner.request('house.roomScreens.remove', { screenId: screen.id })).toMatchObject({
      t: 'result',
    });
    await oldWall.close();
    await oldOwner.close();
    await owner.close();
  });

  it('shows the same camera of a doorbell with a package camera in its state and its picture', async () => {
    const owner = await m.client(ownerId);
    const [doorbell] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.deviceId, frontCamDevId), eq(houseCapabilities.kind, 'camera')));
    const main = must(doorbell, 'doorbell camera');
    // The package camera comes first by position and last by id: the screen shows the first by id everywhere.
    const packageCamId = 'hcp_zzzzzzzzpackage';
    expect(main.id < packageCamId).toBe(true);
    await m.t.services.db.insert(houseCapabilities).values({
      ...main,
      id: packageCamId,
      name: 'Package camera',
      externalId: 'camera.front_door_package',
      entityId: 'camera.front_door_package',
      originHaEntityId: null,
      position: main.position - 1,
    });
    try {
      const { tabletId, screen } = await enrollRoomScreen(owner, 'tablet-doorbell', {
        name: 'Doorbell screen',
        roomId: hallRoomId,
        cameraDeviceId: frontCamDevId,
      });
      const wall = await m.client(tabletId);
      const state = ok<HouseRoomScreenState>(await wall.request('screen.house.state', {}));
      const ref = must(state.camera?.imageRef, 'doorbell still ref');
      expect(readImageRef(m.t.services.custody, ref, m.t.services.clock())?.c).toBe(main.id);
      const still = ok<{ type: string }>(
        await wall.request('screen.house.image', { deviceId: frontCamDevId, ref }),
      );
      expect(still.type).toBe('image/png');

      // A camera waiting for the owner to place it again shows nothing.
      await m.t.services.db
        .update(houseCapabilities)
        .set({ ambiguous: true })
        .where(eq(houseCapabilities.id, main.id));
      expect(await wall.request('screen.house.image', { deviceId: frontCamDevId, ref })).toMatchObject({
        t: 'error',
        code: 'not_found',
      });
      await m.t.services.db
        .update(houseCapabilities)
        .set({ ambiguous: false })
        .where(eq(houseCapabilities.id, main.id));

      await owner.request('house.roomScreens.remove', { screenId: screen.id });
      await wall.close();
    } finally {
      await m.t.services.db.delete(houseCapabilities).where(eq(houseCapabilities.id, packageCamId));
    }
    await owner.close();
  });

  it('keeps an enrolled room screen unassigned when its room is deleted and revokes all room screens on house.remove', async () => {
    const owner = await m.client(ownerId);
    const { tabletId, screen } = await enrollRoomScreen(owner, 'tablet-temp-room', {
      name: 'Bedroom tablet',
      roomId: bedroomRoomId,
    });
    const [screenDbRow] = await m.t.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.id, screen.id));
    const screenDb = must(screenDbRow, 'temporary room screen row');

    const roomClient = await m.client(tabletId);

    // Delete Bedroom via house.rooms.set (keep Kitchen).
    const settingsRes = await owner.request('house.settings', { params: B });
    const settings = ok<{
      revision: number;
      groups: Array<{ id: string; name: string; kind: string; position: number }>;
      rooms: Array<{ id: string; groupId: string; name: string; icon: string | null; position: number }>;
    }>(settingsRes);
    const roomGroups = settings.groups.filter((g) => g.kind === 'rooms');
    const keptRooms = settings.rooms.filter((r) => r.id !== bedroomRoomId);
    const roomsSetRes = await owner.request('house.rooms.set', {
      params: B,
      body: {
        revision: settings.revision,
        groups: roomGroups.map((g) => ({ id: g.id, name: g.name, position: g.position })),
        rooms: keptRooms.map((r) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: r.position,
        })),
      },
    });
    expect(roomsSetRes.t).toBe('result');

    // Room screen stays enrolled, shows room: null with empty devices/scenes, and refuses actions with room_not_assigned.
    const orphanState = ok<HouseRoomScreenState>(await roomClient.request('screen.house.state', {}));
    expect(orphanState.room).toBeNull();
    expect(orphanState.screen.roomId).toBeNull();
    expect(orphanState.devices).toEqual([]);
    expect(orphanState.scenes).toEqual([]);

    const actUnassigned = await roomClient.request('screen.house.act', {
      kind: 'capability',
      deviceId: kitchenLightDevId,
      capabilityId: kitchenLightCapId,
      action: { kind: 'toggle' },
    });
    expect(actUnassigned).toMatchObject({
      t: 'error',
      code: 'conflict',
      details: { code: 'room_not_assigned' },
    });

    // Owner reassigns to Kitchen without re-pairing!
    const reassignRes = await owner.request('house.roomScreens.update', {
      screenId: screen.id,
      roomId: kitchenRoomId,
    });
    expect(reassignRes.t).toBe('result');
    const assignedState = ok<HouseRoomScreenState>(await roomClient.request('screen.house.state', {}));
    expect(assignedState.room?.id).toBe(kitchenRoomId);

    // Removing the entire house revokes the room screen's endpoint AND principal immediately.
    const rmHouseRes = await owner.request('house.remove', {
      params: B,
      body: { name: 'Maple House' },
    });
    expect(rmHouseRes.t).toBe('result');

    await waitFor(() => roomClient.received.find((msg) => (msg as { t?: string }).t === 'revoked'));
    const [revokedPrincipal] = await m.t.services.db
      .select({ revokedAt: principals.revokedAt })
      .from(principals)
      .where(eq(principals.id, screenDb.principalId));
    expect(revokedPrincipal?.revokedAt).not.toBeNull();

    const [revokedEp] = await m.t.services.db
      .select({ revokedAt: applianceEndpoints.revokedAt })
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, screenDb.endpointId));
    expect(revokedEp?.revokedAt).not.toBeNull();

    await roomClient.close();
    await owner.close();
  });
});
