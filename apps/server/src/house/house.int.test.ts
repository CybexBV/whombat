/**
 * Postgres integration tests for Whombat House (milestone 1a, step 1).
 *
 * Needs Postgres: exercises migration `0080_house`, the commit pipeline and burrow advisory lock,
 * session command receipts (`command_receipts`), `house_actions` commit-then-act, continuation fresh-row
 * re-checks, start-up sweep, signed audit events (`events`), chunked 6,000-entity setup & sync,
 * serialized syncs, connection lifecycle outages, shared snapshot live frames, and ephemeral `house`
 * realtime frames staying out of `session_events`.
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
import { SESSION_MAX_RESULT_BYTES } from '@whombat/protocol';
import { HOUSE_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { emitConnectionLifecycle } from '../connections/lifecycle';
import {
  accounts,
  catalogConnections,
  events,
  houseActions,
  houseCapabilities,
  houseDevices,
  houseSources,
  houses,
  principals,
  sessionEvents,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import {
  bufferMessages,
  HA_REGISTRY_MAX_BYTES,
  haSession,
  type OpenHomeAssistantOptions,
} from '../things/kinds/ha-socket';
import { houseActionErrorCodeOf } from '../things/kinds/home/ha-plan';
import type { VictronRead } from '../things/kinds/home/victron';
import { KIND_MAX_BYTES } from '../things/kinds/read';
import {
  houseAct,
  houseDevicesSet,
  houseSetup,
  houseSyncSource,
  validateHouseActionTarget,
} from './commands';
import {
  mapHaRegistries,
  type RawHaArea,
  type RawHaDevice,
  type RawHaEntity,
  type RawHaExtendedEntity,
  type RawHaFullState,
} from './ha-mapper';
import {
  bindHouseService,
  closeHouseService,
  hasHouseSyncRetryScheduled,
  recoverPendingHouseActions,
  saveHouseExcludedEntities,
  setHouseSyncRetryTimingForTest,
  syncHouseSource,
} from './index';
import { HouseService, setHouseServiceForTest } from './service';
import { loadHouseSnapshot } from './snapshot';
import { HOUSE_SESSION_HANDLERS } from './watch';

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

async function waitFor(pred: () => boolean, ms = 3_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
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
  let failGetStatesCount = 0;
  let failLogbookCount = 0;
  let haState = 'RUNNING';
  const logbookByContext = new Map<string, Record<string, unknown>[]>();
  const logbookRequests: { context_id?: string; entity_ids?: string[]; device_ids?: string[] }[] = [];
  let logbookCalls = 0;
  let getStatesCalls = 0;
  let getEntriesCalls = 0;
  let blockGetStates: (() => void) | null = null;
  let getStatesPausedPromise: Promise<void> | null = null;

  const floors = [{ floor_id: 'begane_grond', name: 'Begane grond', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'keuken', name: 'Keuken', floor_id: 'begane_grond', icon: 'mdi:silverware-fork-knife' },
    { area_id: 'woonkamer', name: 'Woonkamer', floor_id: 'begane_grond', icon: 'mdi:sofa' },
    { area_id: 'hal', name: 'Hal', floor_id: 'begane_grond', icon: 'mdi:door' },
  ];
  const devices: RawHaDevice[] = [
    { id: 'ha_dev_keuken', name: 'Keukeneiland', area_id: 'keuken' },
    { id: 'ha_dev_lock', name: 'Voordeur Slot', area_id: 'hal' },
    { id: 'ha_dev_thermostat', name: 'Thermostaat', area_id: 'woonkamer' },
  ];
  /** Short entity registry list entries (no device_class, original_device_class, capabilities, or unit). */
  const entities: RawHaEntity[] = [
    {
      id: 'reg_keuken_lamp',
      entity_id: 'light.keuken_eiland',
      device_id: 'ha_dev_keuken',
      area_id: null,
      name: 'Keukenlamp',
      platform: 'hue',
      unique_id: 'hue_keuken_lamp',
    },
    {
      id: 'reg_keuken_temp',
      entity_id: 'sensor.keuken_temperatuur',
      device_id: 'ha_dev_keuken',
      area_id: null,
      name: 'Temperatuur',
      platform: 'hue',
      unique_id: 'hue_keuken_temp',
    },
    {
      id: 'reg_voordeur',
      entity_id: 'lock.voordeur',
      device_id: 'ha_dev_lock',
      area_id: null,
      name: 'Voordeur',
      platform: 'nuki',
      unique_id: 'nuki_voordeur',
    },
    {
      id: 'reg_koffie',
      entity_id: 'switch.koffiezetapparaat',
      device_id: null,
      area_id: 'keuken',
      name: 'Koffiezetapparaat',
      platform: 'shelly',
      unique_id: 'shelly_koffie',
    },
    {
      id: 'reg_thermostat',
      entity_id: 'climate.woonkamer',
      device_id: 'ha_dev_thermostat',
      area_id: null,
      name: 'Thermostaat',
      platform: 'tado',
      unique_id: 'tado_woonkamer',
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
    {
      id: 'reg_weather_thuis',
      entity_id: 'weather.thuis',
      device_id: null,
      area_id: null,
      name: 'Thuis',
      platform: 'met',
      unique_id: 'met_thuis',
    },
  ];
  /** Extended registry entries returned by `config/entity_registry/get_entries`. */
  const extendedEntities: Record<string, RawHaExtendedEntity> = {
    'sensor.keuken_temperatuur': {
      id: 'reg_keuken_temp',
      entity_id: 'sensor.keuken_temperatuur',
      original_device_class: 'temperature',
      capabilities: { state_class: 'measurement' },
    },
  };

  /** Live states (also served by `get_states` in HA's full-state shape, including a YAML state-only entity). */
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
    'climate.woonkamer': {
      s: 'heat',
      a: {
        friendly_name: 'Thermostaat',
        current_temperature: 20.0,
        temperature: 20.5,
        min_temp: 7,
        max_temp: 30,
        target_temp_step: 0.5,
        hvac_modes: ['off', 'heat'],
        hvac_action: 'heating',
      },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_climate' },
    },
    // YAML entity with no unique_id / no registry entry: comes ONLY from `get_states`!
    'light.tuinhuis_yaml': {
      s: 'off',
      a: { friendly_name: 'Tuinhuis lamp', supported_color_modes: ['onoff'] },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_yaml' },
    },
    'weather.thuis': {
      s: 'sunny',
      a: { friendly_name: 'Thuis', temperature: 11.4, temperature_unit: '°C' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_weather' },
    },
    'person.sam': {
      s: 'home',
      a: { friendly_name: 'Sam', user_id: 'ha_u_sam' },
      lc: 1764770000,
      c: { id: 'ha_ctx_init_person' },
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

  function pushEntityUpdate(
    entityId: string,
    patch: { s: string; a?: Record<string, unknown>; lc?: number; lu?: number; c?: { id: string } },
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
      if (sub.ws.readyState !== WebSocket.OPEN) continue;
      if (sub.type === 'subscribe_entities' && sub.entityIds.includes(entityId)) {
        sub.ws.send(
          JSON.stringify({
            id: sub.id,
            type: 'event',
            event: {
              c: {
                [entityId]: {
                  '+': {
                    s: next.s,
                    a: next.a,
                    lc: next.lc,
                    ...(patch.lu !== undefined ? { lu: patch.lu } : {}),
                    c: next.c,
                  },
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
        case 'config/entity_registry/get_entries': {
          getEntriesCalls += 1;
          const requested = (m.entity_ids as string[]) ?? [];
          const result: Record<string, RawHaExtendedEntity | null> = {};
          for (const eid of requested) {
            const base = entities.find((e) => e.entity_id === eid);
            if (!base) {
              result[eid] = null;
            } else {
              result[eid] = { ...base, ...(extendedEntities[eid] ?? {}) };
            }
          }
          ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
          return;
        }
        case 'get_states': {
          getStatesCalls += 1;
          const sendStates = () => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (failGetStatesCount > 0) {
              failGetStatesCount -= 1;
              ws.send(
                JSON.stringify({
                  id,
                  type: 'result',
                  success: false,
                  error: { code: 'timeout', message: 'busy' },
                }),
              );
              return;
            }
            ws.send(JSON.stringify({ id, type: 'result', success: true, result: buildFullStates() }));
          };
          if (getStatesPausedPromise) {
            void getStatesPausedPromise.then(sendStates);
          } else {
            sendStates();
          }
          return;
        }
        case 'get_config':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { state: haState, unit_system: { temperature: '°C' } },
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
        case 'logbook/get_events': {
          logbookCalls += 1;
          const ctxFilter = typeof m.context_id === 'string' ? m.context_id : undefined;
          const reqEntities = Array.isArray(m.entity_ids) ? (m.entity_ids as string[]) : undefined;
          const reqDevices = Array.isArray(m.device_ids) ? (m.device_ids as string[]) : undefined;
          logbookRequests.push({ context_id: ctxFilter, entity_ids: reqEntities, device_ids: reqDevices });
          // Match real Home Assistant 2026.11 processor: refuse `context_id` together with `entity_ids` or `device_ids`.
          if (ctxFilter && (reqEntities || reqDevices)) {
            ws.send(
              JSON.stringify({
                id,
                type: 'result',
                success: false,
                error: {
                  code: 'unknown_error',
                  message: "can't pass in both context_id and (entity_ids or device_ids)",
                },
              }),
            );
            return;
          }
          if (failLogbookCount > 0) {
            failLogbookCount -= 1;
            ws.send(
              JSON.stringify({
                id,
                type: 'result',
                success: false,
                error: { code: 'unknown_error', message: 'recorder busy' },
              }),
            );
            return;
          }
          const matched = ctxFilter ? (logbookByContext.get(ctxFilter) ?? []) : [];
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: matched }));
          return;
        }
        case 'ping':
          ws.send(JSON.stringify({ id, type: 'pong' }));
          return;
        default:
          // Home Assistant answers a command it doesn't know (here: its energy setup) rather than staying silent.
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: false,
              error: { code: 'unknown_command', message: 'Unknown command.' },
            }),
          );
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
    areas,
    entities,
    extendedEntities,
    states,
    unsubscribed,
    get getStatesCalls() {
      return getStatesCalls;
    },
    get getEntriesCalls() {
      return getEntriesCalls;
    },
    get logbookCalls() {
      return logbookCalls;
    },
    logbookRequests,
    setHaState(next: string) {
      haState = next;
    },
    setFailGetStates(n: number) {
      failGetStatesCount = n;
    },
    setFailLogbook(n: number) {
      failLogbookCount = n;
    },
    setLogbookForContext(contextId: string, entries: Record<string, unknown>[]) {
      logbookByContext.set(contextId, entries);
    },
    pauseGetStates() {
      getStatesPausedPromise = new Promise<void>((resolve) => {
        blockGetStates = () => {
          getStatesPausedPromise = null;
          blockGetStates = null;
          resolve();
        };
      });
    },
    resumeGetStates() {
      blockGetStates?.();
    },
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
      blockGetStates?.();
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
const openedPayloads: (number | undefined)[] = [];

beforeAll(async () => {
  fakeHa = await startFakeHaServer();
  mara = await m.enroll(IDS.mara);

  // Inject shared HaLivePool talking to our in-process fake Home Assistant WebSocket.
  const pool = new HaLivePool(
    m.t.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      openedPayloads.push(options?.maxPayload);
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
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);

  const houseSvc = new HouseService(m.t.services, {
    debounceMs: 40,
    victronReader: async (_s, _row, now) => fakeVictronRead(now),
  });
  setHouseServiceForTest(m.t.services, houseSvc);
  bindHouseService(m.t.services);
  setHouseSyncRetryTimingForTest(m.t.services, { firstMs: 30, maxMs: 80 });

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
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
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

type LiveWatchedRoom = {
  room: { id: string };
  devices: { id: string; capabilities: { state: { on?: boolean; brightness?: number } }[] }[];
};

/** The watched room a live `house.update` frame carries: `undefined` when it carries none, `null` when it says none. */
function watchedRoomOf(msg: { t: string; event?: unknown }): LiveWatchedRoom | null | undefined {
  if (msg.t !== 'event' || (msg.event as { type?: string }).type !== 'house.update') return undefined;
  return (msg.event as { watchedRoom?: LiveWatchedRoom | null }).watchedRoom;
}

describe('Whombat House end-to-end (step 1a, owner on Home Assistant bridge + Victron)', () => {
  let keukenRoomId = '';
  let woonkamerRoomId = '';
  let lightDeviceId = '';
  let lightCapId = '';
  let lockDeviceId = '';
  let lockCapId = '';
  let coffeeDeviceId = '';
  let coffeeCapId = '';
  let thermostatDeviceId = '';
  let thermostatCapId = '';
  let yamlDeviceId = '';
  let houseId = '';
  let haSourceId = '';
  let victronSourceId = '';

  it('sets up House using real HA payloads (get_entries + get_states + weather + unregistered YAML) and hides House from older apps', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_MINOR - 1 });

    const before = await okResult<HouseStatusResponse>(owner, 'house.status', { params: B });
    expect(before.exists).toBe(false);

    // Setup preview reads available sources and floors/areas before creating the house, asking about no switch (each
    // starts everyday), detaching temporary engine state and hiding itself from sessions below HOUSE_SETUP_PREVIEW_MINOR.
    const minor42 = await m.client(mara, { minor: HOUSE_MINOR });
    const previewOld = await minor42.request('house.preview', { params: B });
    expect(previewOld.t).toBe('error');
    const preview = await okResult<{
      sources: { connectionId: string; engine: string; selected: boolean; roomCount: number }[];
      groups: { externalFloorId: string | null; name: string }[];
      rooms: { externalAreaId: string; name: string }[];
      needsWord: { connectionId: string; externalId: string; name: string; what: string }[];
    }>(owner, 'house.preview', { params: B });
    expect(preview.sources.map((s) => s.engine).sort()).toEqual(['homeassistant', 'victron']);
    expect(preview.rooms.map((r) => r.name)).toEqual(expect.arrayContaining(['Keuken', 'Woonkamer', 'Hal']));
    expect(preview.needsWord).toEqual([]);
    const svcBefore = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
    expect(svcBefore.ha.sourcesByConnectionId(haConnId)).toEqual([]);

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
    victronSourceId = setup.sources.find((s) => s.engine === 'victron')?.id ?? '';
    keukenRoomId = setup.rooms.find((r) => r.name === 'Keuken')?.id ?? '';
    woonkamerRoomId = setup.rooms.find((r) => r.name === 'Woonkamer')?.id ?? '';

    // Discovery used a 32 MiB read socket (`get_entries` + `get_states`), and live socket uses 4 MiB.
    expect(fakeHa.getEntriesCalls).toBeGreaterThanOrEqual(1);
    expect(fakeHa.getStatesCalls).toBeGreaterThanOrEqual(1);
    expect(openedPayloads).toContain(HA_REGISTRY_MAX_BYTES);
    expect(openedPayloads).toContain(KIND_MAX_BYTES);

    // Wait for the live shared socket to connect and subscribe so base states are live.
    const svc = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
    await waitFor(() => svc.ha.health(haSourceId)?.answering === true);

    // Weather entity was persisted on `house_sources` so it survives a restart.
    const [haSrcRow] = await m.t.services.db
      .select()
      .from(houseSources)
      .where(eq(houseSources.id, haSourceId));
    expect(haSrcRow?.weatherEntityId).toBe('weather.thuis');
    expect(svc.ha.weatherEntityIdOf(haSourceId)).toBe('weather.thuis');

    // Unregistered YAML entity (`light.tuinhuis_yaml`) came from `get_states` and sits in Unplaced.
    const [yamlDev] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), eq(houseDevices.entityId, 'light.tuinhuis_yaml')));
    expect(yamlDev).toBeDefined();
    expect(yamlDev?.unregistered).toBe(true);
    expect(yamlDev?.externalId).toBe('raw:light.tuinhuis_yaml');
    yamlDeviceId = yamlDev?.id ?? '';

    // Refused duplicate setup must leave zero dangling runtime entries behind.
    const dupSetup = await owner.request('house.setup', {
      params: B,
      body: { name: 'Dup', connectionIds: [haConnId] },
    });
    expect(dupSetup.t).toBe('error');
    expect(svc.ha.sourcesByConnectionId(haConnId)).toEqual([haSourceId]);

    // Older app (below HOUSE_MINOR) gets no House.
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

    // Overview carries groups, rooms, doors, Technical (Victron) + gridPower + temperature from get_entries/get_states.
    const overview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(overview.houseId).toBe(houseId);
    expect(overview.temperatureUnit).toBe('C');
    expect(overview.doors?.length).toBeGreaterThanOrEqual(1);
    expect(overview.technical?.length).toBeGreaterThanOrEqual(1);
    expect(overview.summary.gridPower?.watts).toBe(-950);
    expect(overview.summary.gridPower?.direction).toBe('export');
    const keukenSummary = overview.groups.flatMap((g) => g.rooms).find((r) => r.id === keukenRoomId);
    expect(keukenSummary?.temperature).toBe(20.5);

    const room = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
    });
    const island = room.devices.find((d) => d.name === 'Keukeneiland');
    expect(island).toBeDefined();
    lightDeviceId = island?.id ?? '';
    lightCapId = island?.capabilities.find((c) => c.kind === 'light')?.id ?? '';
    const coffee = room.devices.find((d) => d.name === 'Koffiezetapparaat');
    coffeeDeviceId = coffee?.id ?? '';
    coffeeCapId = coffee?.capabilities[0]?.id ?? '';
    const doorSummary = overview.doors?.find((d) => d.name === 'Voordeur');
    lockDeviceId = doorSummary?.deviceId ?? '';
    lockCapId = doorSummary?.capabilityId ?? '';
    const woonkamer = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: woonkamerRoomId },
    });
    const thermostat = woonkamer.devices.find((d) => d.name === 'Thermostaat');
    thermostatDeviceId = thermostat?.id ?? '';
    thermostatCapId = thermostat?.capabilities.find((c) => c.kind === 'climate')?.id ?? '';
    expect(lightCapId).toBeTruthy();
    expect(lockCapId).toBeTruthy();
    expect(thermostatCapId).toBeTruthy();

    const detail = await okResult<HouseDeviceDetail>(owner, 'house.device', {
      params: { ...B, deviceId: lightDeviceId },
      query: { limit: 10 },
    });
    expect(detail.device.id).toBe(lightDeviceId);
    expect(detail.totalReadings).toBeGreaterThanOrEqual(2);
  });

  it('commits a tap behind a short burrow lock, resolves why it is on, and never caches failed logbook reads', async () => {
    const owner = await m.client(mara);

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
      body: { deviceId: lightDeviceId, capabilityId: lightCapId, action: { kind: 'turn_on' } },
    });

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
    expect(evRow?.text).toBeNull();

    // Push light state with matching context id, THEN an attribute-only brightness update (`lu` only):
    // "why it's on" must KEEP the `last_changed` context and still credit Mara!
    const lcSec = Math.floor(m.t.services.clock().getTime() / 1000) - 30;
    fakeHa.pushEntityUpdate('light.keuken_eiland', {
      s: 'on',
      lc: lcSec,
      c: { id: sent?.contextId ?? '' },
    });
    fakeHa.pushEntityUpdate('light.keuken_eiland', {
      s: 'on',
      a: { brightness: 180 },
      lc: lcSec,
      lu: lcSec + 10,
      c: { id: 'ha_ctx_dim_later' },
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

    // Now simulate an automation turning the light on with a new context id:
    // Real HA 2026.11 refuses `context_id` together with `entity_ids`/`device_ids`, sends `context_name`
    // (never `context_entity_id_name`), and returns all entries in the context so House filters by `entity_id`.
    // First logbook read fails -> cause is 'unknown' and House waits ~1 min before asking again for that light;
    // After the backoff window passes, the read succeeds -> cause becomes 'automation'!
    const autoLc = lcSec + 20;
    const autoCtx = 'ha_ctx_sunset_auto';
    fakeHa.pushEntityUpdate('light.keuken_eiland', {
      s: 'on',
      lc: autoLc,
      c: { id: autoCtx },
    });
    fakeHa.setFailLogbook(1);
    fakeHa.setLogbookForContext(autoCtx, [
      {
        entity_id: 'automation.lights_on_at_sunset',
        domain: 'automation',
        name: 'Lights on at sunset',
        when: autoLc,
      },
      {
        entity_id: 'light.other_room',
        state: 'on',
        when: autoLc,
        context_domain: 'automation',
        context_entity_id: 'automation.lights_on_at_sunset',
        context_name: 'Wrong other entity',
      },
      {
        entity_id: 'light.keuken_eiland',
        state: 'on',
        when: autoLc,
        context_event_type: 'automation_triggered',
        context_domain: 'automation',
        context_entity_id: 'automation.lights_on_at_sunset',
        context_name: 'Lights on at sunset',
      },
    ]);
    const prevClock = m.t.services.clock;
    let fakeNowMs = prevClock().getTime();
    m.t.services.clock = () => new Date(fakeNowMs);
    try {
      const callsBeforeFail = fakeHa.logbookCalls;
      const roomFail = await okResult<HouseRoomDetail>(owner, 'house.room', {
        params: { ...B, roomId: keukenRoomId },
      });
      expect(
        roomFail.devices.find((d) => d.id === lightDeviceId)?.capabilities.find((c) => c.id === lightCapId)
          ?.state.cause?.kind,
      ).toBe('unknown');
      expect(fakeHa.logbookCalls).toBe(callsBeforeFail + 1);
      expect(fakeHa.logbookRequests.at(-1)?.context_id).toBe(autoCtx);
      expect(fakeHa.logbookRequests.at(-1)?.entity_ids).toBeUndefined();
      expect(fakeHa.logbookRequests.at(-1)?.device_ids).toBeUndefined();

      // Immediate retry inside the ~1 min backoff does NOT call Home Assistant again.
      fakeNowMs += 20_000;
      const roomBackedOff = await okResult<HouseRoomDetail>(owner, 'house.room', {
        params: { ...B, roomId: keukenRoomId },
      });
      expect(
        roomBackedOff.devices
          .find((d) => d.id === lightDeviceId)
          ?.capabilities.find((c) => c.id === lightCapId)?.state.cause?.kind,
      ).toBe('unknown');
      expect(fakeHa.logbookCalls).toBe(callsBeforeFail + 1);

      // After 1 minute elapses, the next read asks Home Assistant again and resolves 'automation'!
      fakeNowMs += 45_000;
      const roomRetry = await okResult<HouseRoomDetail>(owner, 'house.room', {
        params: { ...B, roomId: keukenRoomId },
      });
      const retryCause = roomRetry.devices
        .find((d) => d.id === lightDeviceId)
        ?.capabilities.find((c) => c.id === lightCapId)?.state.cause;
      expect(retryCause?.kind).toBe('automation');
      expect(retryCause?.automationName).toBe('Lights on at sunset');
      expect(fakeHa.logbookCalls).toBe(callsBeforeFail + 2);

      // Also verify a script context (`context_domain: 'script'`) resolves cleanly via `context_name`.
      const scriptLc = lcSec + 25;
      const scriptCtx = 'ha_ctx_evening_script';
      fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'on', lc: scriptLc, c: { id: scriptCtx } });
      fakeHa.setLogbookForContext(scriptCtx, [
        {
          entity_id: 'light.keuken_eiland',
          state: 'on',
          when: scriptLc,
          context_domain: 'script',
          context_entity_id: 'script.evening_lights',
          context_name: 'Evening lights',
        },
      ]);
      const roomScript = await okResult<HouseRoomDetail>(owner, 'house.room', {
        params: { ...B, roomId: keukenRoomId },
      });
      const scriptCause = roomScript.devices
        .find((d) => d.id === lightDeviceId)
        ?.capabilities.find((c) => c.id === lightCapId)?.state.cause;
      expect(scriptCause?.kind).toBe('automation');
      expect(scriptCause?.automationName).toBe('Evening lights');
      expect(fakeHa.logbookRequests.at(-1)?.context_id).toBe(scriptCtx);
      expect(fakeHa.logbookRequests.at(-1)?.entity_ids).toBeUndefined();
    } finally {
      m.t.services.clock = prevClock;
    }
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
    expect(Object.keys(second).sort()).toEqual(['actionId', 'detail', 'errorCode', 'outcome']);
    expect(fakeHa.serviceCalls.length).toBe(callsBefore + 1);
  });

  it('separates house.door from house.act, writes plain audit text for door actions, and re-checks fresh rows in the continuation', async () => {
    const owner = await m.client(mara);

    const wrongAct = await owner.request('house.act', {
      params: B,
      body: { deviceId: lockDeviceId, capabilityId: lockCapId, action: { kind: 'turn_on' } },
    });
    expect(wrongAct.t).toBe('error');
    if (wrongAct.t === 'error') expect(wrongAct.code).toBe('bad_request');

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

    // Deterministic test of continuation fresh-row re-checks: commit `house.act`, mutate the capability
    // to missing AND device to ambiguous in Postgres BEFORE the `complete` continuation runs, then run
    // the continuation and verify it refuses without calling HA and settles `outcome: 'failed'`.
    const callsBeforeCont = fakeHa.serviceCalls.length;
    const completions: (() => Promise<string[]>)[] = [];
    const preparedResult = await m.t.services.db.transaction(async (tx) => {
      return houseAct.apply(
        tx,
        {
          tx,
          services: m.t.services,
          burrowId: TEST_BURROW_ID,
          burrow: { id: TEST_BURROW_ID } as never,
          actor: { id: IDS.mara, kind: 'person' } as never,
          onBehalfOf: null,
          now: m.t.services.clock(),
          complete: (fn: () => Promise<string[]>) => {
            completions.push(fn);
          },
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
        } as unknown as Parameters<typeof houseAct.apply>[1],
        { deviceId: lightDeviceId, capabilityId: lightCapId, action: { kind: 'turn_on' } },
      );
    });
    expect(completions).toHaveLength(1);

    try {
      await m.t.services.db
        .update(houseCapabilities)
        .set({ missingSince: m.t.services.clock() })
        .where(eq(houseCapabilities.id, lightCapId));

      await completions[0]?.();
      expect(preparedResult.outcome).toBe('failed');
      expect(preparedResult.errorCode).toBe('unavailable');
      expect(preparedResult.detail).toBeNull();
      expect(fakeHa.serviceCalls.length).toBe(callsBeforeCont);

      const [settledRow] = await m.t.services.db
        .select()
        .from(houseActions)
        .where(eq(houseActions.id, preparedResult.actionId));
      expect(settledRow?.state).toBe('failed');
      expect(settledRow?.errorCode).toBe('unavailable');
      expect(settledRow?.errorDetail).toBeNull();
    } finally {
      await m.t.services.db
        .update(houseCapabilities)
        .set({ missingSince: null })
        .where(eq(houseCapabilities.id, lightCapId));
    }
  });

  it('refreshes capability meta/matter on re-read, keeps ids across entity rename, rewrites externalId on entityId fallback, serializes syncs, and retries incomplete reads without marking live socket down', async () => {
    const svc = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));

    // 1. Incomplete read (get_states fails once) commits nothing, NEVER marks live socket down, and retries!
    fakeHa.setFailGetStates(1);
    const statesBefore = fakeHa.getStatesCalls;
    const incompleteResult = await syncHouseSource(m.t.services, haSourceId);
    expect(incompleteResult).toBe(false);
    expect(svc.ha.health(haSourceId)?.answering).toBe(true);
    // Automatic backoff retry runs and completes!
    await waitFor(() => fakeHa.getStatesCalls >= statesBefore + 2);
    expect(svc.ha.health(haSourceId)?.answering).toBe(true);

    // 1b. HA still starting (`get_config.state !== 'RUNNING'`): nothing committed, retried with backoff until RUNNING.
    const statesBeforeStart = fakeHa.getStatesCalls;
    fakeHa.setHaState('STARTING');
    const startingRes = await syncHouseSource(m.t.services, haSourceId);
    expect(startingRes).toBe(false);
    expect(fakeHa.getStatesCalls).toBe(statesBeforeStart);
    expect(hasHouseSyncRetryScheduled(m.t.services, haSourceId)).toBe(true);
    fakeHa.setHaState('RUNNING');
    await waitFor(() => fakeHa.getStatesCalls > statesBeforeStart);

    // 2. Entity rename (`light.keuken_eiland` -> `light.keuken_eiland_v2`), capability metadata refresh
    // (`switch.koffiezetapparaat` gets `device_class: 'outlet'` and `entity_category: 'config'` -> `matter: false`),
    // and YAML entity `light.tuinhuis_yaml` gains a registry id (`reg_tuinhuis_yaml`).
    const lampEnt = fakeHa.entities.find((e) => e.id === 'reg_keuken_lamp');
    const lampState = fakeHa.states['light.keuken_eiland'];
    if (!lampEnt || !lampState) throw new Error('expected kitchen lamp fixture');
    lampEnt.entity_id = 'light.keuken_eiland_v2';
    fakeHa.states['light.keuken_eiland_v2'] = lampState;
    delete fakeHa.states['light.keuken_eiland'];

    const coffeeEnt = fakeHa.entities.find((e) => e.id === 'reg_koffie');
    if (!coffeeEnt) throw new Error('expected coffee fixture');
    coffeeEnt.entity_category = 'config';
    fakeHa.extendedEntities['switch.koffiezetapparaat'] = {
      id: 'reg_koffie',
      entity_id: 'switch.koffiezetapparaat',
      device_class: 'outlet',
    };

    fakeHa.entities.push({
      id: 'reg_tuinhuis_yaml',
      entity_id: 'light.tuinhuis_yaml',
      device_id: null,
      area_id: null,
      name: 'Tuinhuis lamp',
      platform: 'template',
      unique_id: 'tuinhuis_1',
    });

    // 3. Serialize overlapping sync requests: pause the first `get_states`, queue a second sync, mutate
    // a name before the second pass runs -> only one runs at a time and the newer result wins!
    fakeHa.pauseGetStates();
    const sync1 = syncHouseSource(m.t.services, haSourceId);
    const sync2 = syncHouseSource(m.t.services, haSourceId);
    // While sync1 is paused, rename coffee display name for the second pass:
    coffeeEnt.name = 'Koffiezetapparaat Pro';
    fakeHa.resumeGetStates();
    await Promise.all([sync1, sync2]);

    // Renamed light kept the EXACT same deviceId and capabilityId!
    const [renamedCap] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, lightCapId));
    expect(renamedCap?.deviceId).toBe(lightDeviceId);
    expect(renamedCap?.entityId).toBe('light.keuken_eiland_v2');

    // Coffee capability refreshed its `meta.deviceClass`, `meta.matter`, and latest `name`!
    const [refreshedCoffee] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, coffeeCapId));
    expect(refreshedCoffee?.meta.deviceClass).toBe('outlet');
    expect(refreshedCoffee?.meta.matter).toBe(false);
    expect(refreshedCoffee?.name).toBe('Koffiezetapparaat Pro');

    // YAML device matched by entity_id fallback kept its deviceId and rewrote its externalId + unregistered!
    const [upgradedYaml] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.id, yamlDeviceId));
    expect(upgradedYaml?.externalId).toBe('ent:reg_tuinhuis_yaml');
    expect(upgradedYaml?.unregistered).toBe(false);

    // 4. Moving an entity between device buckets (area override `dev:ha_dev_keuken` -> `ent:reg_keuken_lamp`),
    // back to `dev:ha_dev_keuken`, then renaming on top: commits every time with zero unique-index violations,
    // preserving the capability's exact `id` and `pairedContactId`!
    const sentinelContactId = 'hcp_paired_contact_keep';
    await m.t.services.db
      .update(houseCapabilities)
      .set({ pairedContactId: sentinelContactId })
      .where(eq(houseCapabilities.id, lightCapId));

    // Move one way: give `light.keuken_eiland` an explicit area different from `ha_dev_keuken` ('keuken') -> `ent:reg_keuken_lamp`.
    lampEnt.area_id = 'woonkamer';
    await syncHouseSource(m.t.services, haSourceId);
    const [capMovedOut] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, lightCapId));
    expect(capMovedOut?.id).toBe(lightCapId);
    expect(capMovedOut?.deviceId).not.toBe(lightDeviceId);
    expect(capMovedOut?.pairedContactId).toBe(sentinelContactId);
    expect(capMovedOut?.missingSince).toBeNull();

    // Move back: clear entity area override so it rejoins `dev:ha_dev_keuken`.
    lampEnt.area_id = null;
    await syncHouseSource(m.t.services, haSourceId);
    const [capMovedBack] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, lightCapId));
    expect(capMovedBack?.id).toBe(lightCapId);
    expect(capMovedBack?.deviceId).toBe(lightDeviceId);
    expect(capMovedBack?.pairedContactId).toBe(sentinelContactId);
    expect(capMovedBack?.missingSince).toBeNull();

    // Rename on top after moving back: still keeps exact capability id, deviceId, and pairedContactId!
    lampEnt.entity_id = 'light.keuken_eiland_after_move';
    fakeHa.states['light.keuken_eiland_after_move'] = fakeHa.states['light.keuken_eiland_v2'] ?? lampState;
    delete fakeHa.states['light.keuken_eiland_v2'];
    await syncHouseSource(m.t.services, haSourceId);
    const [capAfterRename] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, lightCapId));
    expect(capAfterRename?.id).toBe(lightCapId);
    expect(capAfterRename?.deviceId).toBe(lightDeviceId);
    expect(capAfterRename?.entityId).toBe('light.keuken_eiland_after_move');
    expect(capAfterRename?.pairedContactId).toBe(sentinelContactId);

    // Restore original entity_id, pairedContactId, and name for subsequent tests.
    await m.t.services.db
      .update(houseCapabilities)
      .set({ pairedContactId: null })
      .where(eq(houseCapabilities.id, lightCapId));
    lampEnt.entity_id = 'light.keuken_eiland';
    const renamedState = fakeHa.states['light.keuken_eiland_after_move'];
    if (renamedState) fakeHa.states['light.keuken_eiland'] = renamedState;
    delete fakeHa.states['light.keuken_eiland_after_move'];
    coffeeEnt.entity_category = null;
    coffeeEnt.name = 'Koffiezetapparaat';
    delete fakeHa.extendedEntities['switch.koffiezetapparaat'];
    await syncHouseSource(m.t.services, haSourceId);
  });

  it('handles °F house on °C source, keeps stored climate limit units across switches, rounds before checking member limits, gives owners full device range, and keeps room keyset paging stable', async () => {
    const owner = await m.client(mara);

    // 1. Switch house to °F with house climate limits 65–71°F and device climate limits 65–71°F.
    const settings0 = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    const roomGroups = settings0.groups.filter((g) => g.kind === 'rooms');
    const toF = await okResult<HouseRoomsSetResponse>(owner, 'house.rooms.set', {
      params: B,
      body: {
        revision: settings0.revision,
        temperatureUnit: 'F',
        climateLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
        groups: roomGroups.map((g, i) => ({
          id: g.id,
          name: g.name,
          position: i,
          externalFloorId: g.externalFloorId,
        })),
        rooms: settings0.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    expect(toF.temperatureUnit).toBe('F');
    expect(toF.climateLimits).toEqual({ minTemp: 65, maxTemp: 71, unit: 'F' });

    await okResult(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: thermostatDeviceId, climateLimits: { minTemp: 65, maxTemp: 71, unit: 'F' } },
    });

    // Reading shown in °F (20.0°C current -> 68°F, 20.5°C target -> 68.9°F).
    // Owner's `climateLimits` on the device is the device's own converted range (7–30°C -> 44.6–86°F), NOT member limits!
    const roomF = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: woonkamerRoomId },
    });
    expect(roomF.liveVersion).toBeGreaterThan(0);
    const thermCapF = roomF.devices
      .find((d) => d.id === thermostatDeviceId)
      ?.capabilities.find((c) => c.id === thermostatCapId);
    expect(thermCapF?.state.temperature).toBe(68);
    expect(thermCapF?.state.targetTemp).toBe(68.9);
    expect(thermCapF?.climateLimits).toEqual({ minTemp: 44.6, maxTemp: 86, unit: 'F' });

    // Owner sets 70°F -> converted to 21.1°C and snapped to thermostat's 0.5°C step (21°C) on HA!
    const callsBeforeTemp = fakeHa.serviceCalls.length;
    const ownerSet = await okResult<HouseActionResult>(owner, 'house.act', {
      params: B,
      body: {
        deviceId: thermostatDeviceId,
        capabilityId: thermostatCapId,
        action: { kind: 'set_temperature', temperature: 70 },
      },
    });
    expect(ownerSet.outcome).toBe('done');
    expect(fakeHa.serviceCalls.length).toBe(callsBeforeTemp + 1);
    expect(fakeHa.serviceCalls.at(-1)?.service).toBe('set_temperature');
    expect(fakeHa.serviceCalls.at(-1)?.service_data).toEqual({
      entity_id: 'climate.woonkamer',
      temperature: 21,
    });

    // Member with 65–73°F on a °C source with 0.5° steps asking 73°F sends 22.5°C, never 23.0°C!
    await okResult(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: thermostatDeviceId, climateLimits: { minTemp: 65, maxTemp: 73, unit: 'F' } },
    });
    const svcForTemp = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
    const memberCallRes = await svcForTemp.ha.act({
      sourceId: haSourceId,
      connectionId: haConnId,
      expectedCallTarget: null,
      entityId: 'climate.woonkamer',
      externalId: 'reg_thermostaat',
      capabilityKind: 'climate',
      doorKind: null,
      name: 'Thermostaat',
      action: { kind: 'set_temperature', temperature: 73 },
      deviceClimateLimits: { minTemp: 65, maxTemp: 73, unit: 'F' },
      houseClimateLimits: null,
      isOwner: false,
      houseTempUnit: 'F',
      sourceTempUnit: 'C',
    });
    expect(memberCallRes.outcome).toBe('done');
    expect(fakeHa.serviceCalls.at(-1)?.service_data).toEqual({
      entity_id: 'climate.woonkamer',
      temperature: 22.5,
    });
    // Restore device limits to 65–71°F for the round-trip unit switch test below.
    await okResult(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: thermostatDeviceId, climateLimits: { minTemp: 65, maxTemp: 71, unit: 'F' } },
    });

    // Member with `use` permission on °F house / °C source: 68°F inside 65–71°F allowed; 75°F outside forbidden!
    const memberViewer = {
      role: 'member' as const,
      permissions: {
        see: true,
        use: true,
        doors: false,
        cameras: false,
        alerts: false,
        technical: false,
      },
    };
    await expect(
      validateHouseActionTarget(m.t.services.db, {
        burrowId: TEST_BURROW_ID,
        actorId: IDS.mara,
        viewer: memberViewer,
        op: 'house.act',
        deviceId: thermostatDeviceId,
        capabilityId: thermostatCapId,
        action: { kind: 'set_temperature', temperature: 68 },
      }),
    ).resolves.toBeDefined();
    await expect(
      validateHouseActionTarget(m.t.services.db, {
        burrowId: TEST_BURROW_ID,
        actorId: IDS.mara,
        viewer: memberViewer,
        op: 'house.act',
        deviceId: thermostatDeviceId,
        capabilityId: thermostatCapId,
        action: { kind: 'set_temperature', temperature: 75 },
      }).catch((e) => {
        throw new Error(houseActionErrorCodeOf(e));
      }),
    ).rejects.toThrow('out_of_range');

    // 2. Switch house unit from °F to °C WITHOUT passing `climateLimits` ->
    //    limits KEEP their original stored `{ minTemp: 65, maxTemp: 71, unit: 'F' }` (nothing rewritten!),
    //    AND member checks in °C convert 65–71°F (~18.3–21.7°C) on the fly!
    const settingsBeforeC = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    const roomGroupsC = settingsBeforeC.groups.filter((g) => g.kind === 'rooms');
    const toC = await okResult<HouseRoomsSetResponse>(owner, 'house.rooms.set', {
      params: B,
      body: {
        revision: settingsBeforeC.revision,
        temperatureUnit: 'C',
        groups: roomGroupsC.map((g, i) => ({
          id: g.id,
          name: g.name,
          position: i,
          externalFloorId: g.externalFloorId,
        })),
        rooms: settingsBeforeC.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    expect(toC.temperatureUnit).toBe('C');
    expect(toC.climateLimits).toEqual({ minTemp: 65, maxTemp: 71, unit: 'F' });

    const [thermRowAfterC] = await m.t.services.db
      .select({ climateLimits: houseDevices.climateLimits })
      .from(houseDevices)
      .where(eq(houseDevices.id, thermostatDeviceId));
    expect(thermRowAfterC?.climateLimits).toEqual({ minTemp: 65, maxTemp: 71, unit: 'F' });

    // Member in °C: 20°C is inside 65–71°F (~18.3–21.7°C), while 23°C is outside!
    await expect(
      validateHouseActionTarget(m.t.services.db, {
        burrowId: TEST_BURROW_ID,
        actorId: IDS.mara,
        viewer: memberViewer,
        op: 'house.act',
        deviceId: thermostatDeviceId,
        capabilityId: thermostatCapId,
        action: { kind: 'set_temperature', temperature: 20 },
      }),
    ).resolves.toBeDefined();
    await expect(
      validateHouseActionTarget(m.t.services.db, {
        burrowId: TEST_BURROW_ID,
        actorId: IDS.mara,
        viewer: memberViewer,
        op: 'house.act',
        deviceId: thermostatDeviceId,
        capabilityId: thermostatCapId,
        action: { kind: 'set_temperature', temperature: 23 },
      }).catch((e) => {
        throw new Error(houseActionErrorCodeOf(e));
      }),
    ).rejects.toThrow('out_of_range');

    // Switch back to °F and back to °C -> limits STILL remain exact 65–71°F with zero rounding drift!
    const settingsBeforeF2 = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    const toF2 = await okResult<HouseRoomsSetResponse>(owner, 'house.rooms.set', {
      params: B,
      body: {
        revision: settingsBeforeF2.revision,
        temperatureUnit: 'F',
        groups: settingsBeforeF2.groups
          .filter((g) => g.kind === 'rooms')
          .map((g, i) => ({
            id: g.id,
            name: g.name,
            position: i,
            externalFloorId: g.externalFloorId,
          })),
        rooms: settingsBeforeF2.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    expect(toF2.climateLimits).toEqual({ minTemp: 65, maxTemp: 71, unit: 'F' });

    // Clear test limits and return house to °C so subsequent tests start clean.
    const settingsReset = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    await okResult(owner, 'house.rooms.set', {
      params: B,
      body: {
        revision: settingsReset.revision,
        temperatureUnit: 'C',
        climateLimits: null,
        groups: settingsReset.groups
          .filter((g) => g.kind === 'rooms')
          .map((g, i) => ({ id: g.id, name: g.name, position: i, externalFloorId: g.externalFloorId })),
        rooms: settingsReset.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    await m.t.services.pipeline.commit(
      houseDevicesSet,
      { deviceId: thermostatDeviceId, climateLimits: null },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );

    // 3. Keyset room paging stays stable when lights switch on between reading page 1 and page 2!
    fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'off' });
    const p1 = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
      query: { limit: 1 },
    });
    expect(p1.devices).toHaveLength(1);
    expect(p1.nextCursor).toBeTruthy();

    // Switch light on between reading page 1 and page 2: must NEVER skip or repeat any device!
    fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'on' });
    const p2 = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
      query: { limit: 1, cursor: p1.nextCursor ?? undefined },
    });
    expect(p2.devices).toHaveLength(1);
    expect(p2.devices[0]?.id).not.toBe(p1.devices[0]?.id);
    expect(new Set([p1.devices[0]?.id, p2.devices[0]?.id])).toEqual(new Set([lightDeviceId, coffeeDeviceId]));
  });

  it('supports settings, device classification, For you tiles, people mapping, and enforces revision conflict on rooms.set without leaving runtimes behind', async () => {
    const owner = await m.client(mara);

    const settings = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    expect(settings.temperatureUnit).toBe('C');
    expect(settings.peopleMapping.some((p) => p.haUserId === 'ha_u_sam')).toBe(true);

    // The switches, buttons and covers to fine-tune: an unmarked one is in it as everyday, and nothing waits.
    const toMark = await okResult<HouseDevicesPageResponse>(owner, 'house.devices', {
      params: B,
      query: { filter: 'to_mark', limit: 10 },
    });
    expect(toMark.devices.find((d) => d.id === coffeeDeviceId)).toMatchObject({
      deviceClass: 'everyday',
      needsClass: false,
    });
    expect(settings.counts.toMark).toBe(0);

    // Doors and gates, and Technical, as House settings lists them: what shows there, and what could.
    const list = async (filter: string) =>
      (
        await okResult<HouseDevicesPageResponse>(owner, 'house.devices', {
          params: B,
          query: { filter, limit: 60 },
        })
      ).devices;
    expect(settings.counts.doors).toBeGreaterThan(0);
    expect(settings.counts.technical).toBeGreaterThan(0);
    const doors = await list('doors');
    expect(doors.find((d) => d.id === lockDeviceId)).toMatchObject({ door: true, doorChoice: false });
    expect(doors.some((d) => d.id === coffeeDeviceId)).toBe(false);
    // An unmarked switch is everyday, so the owner may make it a door. Marking never widens: one kept to the owner
    // isn't offered as a door.
    const markCoffee = (deviceClass: 'everyday' | 'door' | 'owner') =>
      okResult(owner, 'house.devices.set', { params: B, body: { deviceId: coffeeDeviceId, deviceClass } });
    expect((await list('door_choices')).find((d) => d.id === coffeeDeviceId)?.doorChoice).toBe(true);
    await markCoffee('owner');
    expect((await list('door_choices')).some((d) => d.id === coffeeDeviceId)).toBe(false);
    await markCoffee('everyday');
    expect((await list('door_choices')).find((d) => d.id === coffeeDeviceId)?.doorChoice).toBe(true);
    await markCoffee('door');
    expect((await list('doors')).find((d) => d.id === coffeeDeviceId)).toMatchObject({
      door: true,
      doorChoice: true,
    });
    expect((await list('door_choices')).some((d) => d.id === coffeeDeviceId)).toBe(false);
    const technical = await list('technical');
    expect(technical.length).toBe(settings.counts.technical);
    expect(technical.every((d) => d.placement === 'technical')).toBe(true);
    const techOverview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect((techOverview.technical ?? []).map((d) => d.deviceId)).toEqual(technical.map((d) => d.id));
    // The owner orders Technical by its devices' positions; the list and the House page follow them.
    expect(technical.length).toBeGreaterThanOrEqual(2);
    const reversed = [...technical].reverse();
    for (const [position, d] of reversed.entries()) {
      await okResult(owner, 'house.devices.set', { params: B, body: { deviceId: d.id, position } });
    }
    const reordered = await list('technical');
    expect(reordered.map((d) => d.id)).toEqual(reversed.map((d) => d.id));
    expect(reordered.map((d) => d.position)).toEqual(reversed.map((_, i) => i));
    const reorderedOverview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect((reorderedOverview.technical ?? []).map((d) => d.deviceId)).toEqual(reversed.map((d) => d.id));
    const techChoices = await list('technical_choices');
    expect(techChoices.some((d) => d.id === lightDeviceId)).toBe(true);
    expect(techChoices.some((d) => d.placement === 'technical')).toBe(false);
    // Added to Technical without a place, a device goes last; put back in its room, it keeps its old place there.
    const light = techChoices.find((d) => d.id === lightDeviceId);
    await okResult(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: lightDeviceId, placement: 'technical', roomId: null },
    });
    expect((await list('technical')).map((d) => d.id)).toEqual([...reversed.map((d) => d.id), lightDeviceId]);
    await okResult(owner, 'house.devices.set', {
      params: B,
      body: {
        deviceId: lightDeviceId,
        placement: 'room',
        roomId: light?.roomId ?? null,
        position: light?.position,
      },
    });
    // A switched-off source's devices leave the lists and their counts, as they leave the House page.
    const technicalSourceId = technical[0]?.sourceId ?? '';
    const fromSource = technical.filter((d) => d.sourceId === technicalSourceId).length;
    await m.t.services.db
      .update(houseSources)
      .set({ enabled: false })
      .where(eq(houseSources.id, technicalSourceId));
    try {
      expect((await list('technical')).some((d) => d.sourceId === technicalSourceId)).toBe(false);
      const off = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
      expect(off.counts.technical).toBe(technical.length - fromSource);
    } finally {
      await m.t.services.db
        .update(houseSources)
        .set({ enabled: true })
        .where(eq(houseSources.id, technicalSourceId));
    }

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

    const tilesRes = await okResult<{ tiles: { kind: string }[] }>(owner, 'house.forYou.set', {
      params: B,
      body: { tiles: [{ kind: 'room', roomId: keukenRoomId }] },
    });
    expect(tilesRes.tiles).toHaveLength(1);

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

    // Stale rooms.set with addConnectionIds must fail 409 stale AND leave zero dangling runtimes behind!
    const staleAttempt = await owner.request('house.rooms.set', {
      params: B,
      body: {
        revision: fresh.revision,
        groups: roomGroups.map((g, i) => ({ id: g.id, name: g.name, position: i })),
        rooms: fresh.rooms.map((r, i) => ({ id: r.id, groupId: r.groupId, name: r.name, position: i })),
        addConnectionIds: [haConnId],
      },
    });
    expect(staleAttempt.t).toBe('error');
    if (staleAttempt.t === 'error') {
      expect(staleAttempt.code).toBe('conflict');
      expect((staleAttempt.details as { code?: string } | undefined)?.code).toBe('stale');
    }
    const svc = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
    expect(svc.ha.sourcesByConnectionId(haConnId)).toEqual([haSourceId]);
  });

  it('shares one snapshot load across multiple sessions, sends compact live frames, drops unwatched live states, and cleans up mid-watch closes', async () => {
    const ownerA = await m.client(mara);
    const ownerB = await m.client(mara);
    const houseTopic = topics.house(TEST_BURROW_ID);
    const svc = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));

    // Count `loadHouseSnapshot` invocations via svc.bind wrapper.
    let snapshotLoads = 0;
    svc.bind({
      syncSource: async (sid) => {
        await syncHouseSource(m.t.services, sid);
      },
      loadSnapshot: async (services, burrowId, opts) => {
        snapshotLoads += 1;
        return loadHouseSnapshot(services, burrowId, opts);
      },
    });

    try {
      ownerA.send({ t: 'subscribe', sub: 'house-live-a', topics: [houseTopic] });
      ownerB.send({ t: 'subscribe', sub: 'house-live-b', topics: [houseTopic] });
      await ownerA.waitFor((msg) => msg.t === 'subscribed' && msg.sub === 'house-live-a');
      await ownerB.waitFor((msg) => msg.t === 'subscribed' && msg.sub === 'house-live-b');

      // Ensure light starts off before `house.watch` starts watching Keuken.
      fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'off' });
      await waitFor(() => svc.ha.rawStateOf(haSourceId, 'light.keuken_eiland')?.s === 'off');

      // Owner A opens Keuken: no watched-room seed — `house.watch` immediately schedules a frame carrying
      // EVERY visible device of the room (`lightDeviceId` and `coffeeDeviceId`), while subscribing non-base
      // `switch.koffiezetapparaat`.
      const seenBeforeWatch = ownerA.received.length;
      const watchRes = await okResult<{ ok: boolean; roomId: string | null }>(ownerA, 'house.watch', {
        roomId: keukenRoomId,
      });
      expect(watchRes).toEqual({ ok: true, roomId: keukenRoomId });
      await waitFor(() => svc.ha.rawStateOf(haSourceId, 'switch.koffiezetapparaat') !== null);
      // The light change above can start a frame before the watch does (its throttle timer runs out first on a
      // busy machine), and that frame may arrive after the watch's answer. The watch's own frame is the first one
      // that carries the room; any frame before it was made before the watch and carries no room at all.
      const watchFrame = await ownerA.waitFor(
        (msg) =>
          ownerA.received.indexOf(msg) >= seenBeforeWatch &&
          msg.t === 'event' &&
          msg.topic === houseTopic &&
          watchedRoomOf(msg) != null,
      );
      for (const msg of ownerA.received.slice(seenBeforeWatch, ownerA.received.indexOf(watchFrame))) {
        if (msg.t === 'event' && msg.topic === houseTopic) expect(watchedRoomOf(msg)).toBeUndefined();
      }
      {
        const wr = watchedRoomOf(watchFrame);
        expect(wr?.room.id).toBe(keukenRoomId);
        expect(new Set(wr?.devices.map((d) => d.id))).toEqual(new Set([lightDeviceId, coffeeDeviceId]));
      }
      await okResult<HouseRoomDetail>(ownerA, 'house.room', { params: { ...B, roomId: keukenRoomId } });

      // Wait past any earlier throttle window from setup, then push a real state change (`off` -> `on`, brightness 180).
      const prevClock = m.t.services.clock;
      let virtualMs = prevClock().getTime() + 2_500;
      m.t.services.clock = () => new Date(virtualMs);
      try {
        // Re-watch once so ownerA's baseline reflects switch.koffiezetapparaat's initial state cleanly. The re-watch
        // sends the whole room again; a frame the coffee machine's first state started may arrive before it.
        const seenBeforeSyncWatch = ownerA.received.length;
        await okResult<{ ok: boolean; roomId: string | null }>(ownerA, 'house.watch', {
          roomId: keukenRoomId,
        });
        const wholeRoom = [lightDeviceId, coffeeDeviceId].sort().join();
        await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBeforeSyncWatch &&
            msg.t === 'event' &&
            msg.topic === houseTopic &&
            (watchedRoomOf(msg)?.devices.map((d) => d.id) ?? []).sort().join() === wholeRoom,
        );
        virtualMs += 2_500;

        const loadsBefore = snapshotLoads;
        const seenBefore1 = ownerA.received.length;
        const seenBeforeB1 = ownerB.received.length;
        // Push 1 state change -> BOTH ownerA and ownerB receive `house.update`, with ONLY ONE snapshot load!
        // Subsequent frames carry ONLY the changed device (`lightDeviceId`, not the unchanged coffee machine).
        fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'on', a: { brightness: 180 } });
        const [frameA1, frameB1] = await Promise.all([
          ownerA.waitFor(
            (msg) =>
              ownerA.received.indexOf(msg) >= seenBefore1 &&
              msg.t === 'event' &&
              msg.topic === houseTopic &&
              (msg.event as { type?: string }).type === 'house.update',
          ),
          ownerB.waitFor(
            (msg) =>
              ownerB.received.indexOf(msg) >= seenBeforeB1 &&
              msg.t === 'event' &&
              msg.topic === houseTopic &&
              (msg.event as { type?: string }).type === 'house.update',
          ),
        ]);
        expect(snapshotLoads - loadsBefore).toBe(1);
        expect(frameA1.t).toBe('event');
        expect(frameB1.t).toBe('event');
        let seqAfter1 = 0;
        if (frameA1.t === 'event') {
          expect(frameA1.ephemeral).toBe(true);
          expect('cursor' in frameA1 ? frameA1.cursor : undefined).toBeUndefined();
          const ev = frameA1.event as Record<string, unknown>;
          seqAfter1 = Number(ev.seq ?? 0);
          expect(seqAfter1).toBeGreaterThanOrEqual(1);
          expect(ev.houseId).toBe(houseId);
          expect(ev.serverStartId).toBe(svc.serverStartId);
          const wr = ev.watchedRoom as { room: { id: string }; devices: { id: string }[] } | null;
          expect(wr?.room.id).toBe(keukenRoomId);
          expect(wr?.devices.map((d) => d.id)).toEqual([lightDeviceId]);
        }

        // Advance clock 2.5s so both burrow and session throttles allow an immediate frame, push a change
        // to `switch.koffiezetapparaat` (which sits on page 2 when paged with limit=1), and verify next seq + compact diff!
        virtualMs += 2_500;
        const seenBefore2 = ownerA.received.length;
        fakeHa.pushEntityUpdate('switch.koffiezetapparaat', { s: 'on' });
        const frameA2 = await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBefore2 &&
            msg.t === 'event' &&
            msg.topic === houseTopic &&
            (msg.event as { type?: string }).type === 'house.update',
        );
        if (frameA2.t === 'event') {
          const ev2 = frameA2.event as Record<string, unknown>;
          expect(ev2.seq).toBe(seqAfter1 + 1);
          expect('doors' in ev2).toBe(false);
          expect('technical' in ev2).toBe(false);
          expect('sourcesNotAnswering' in ev2).toBe(false);
          const wr = ev2.watchedRoom as { devices: { id: string }[] } | undefined;
          expect(wr?.devices.map((d) => d.id)).toEqual([coffeeDeviceId]);
        }

        // Adding another topic while keeping `house:<burrowId>` keeps `seq` monotonic (does NOT reset to 1!)
        // AND schedules an immediate follow-up update so changes during the re-subscribe window are never lost.
        virtualMs += 2_500;
        const burrowTopic = topics.burrow(TEST_BURROW_ID);
        const seenBeforeResub = ownerA.received.length;
        ownerA.send({ t: 'subscribe', sub: 'house-live-a', topics: [houseTopic, burrowTopic] });
        await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBeforeResub &&
            msg.t === 'subscribed' &&
            msg.sub === 'house-live-a',
        );
        const frameAfterResub = await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBeforeResub &&
            msg.t === 'event' &&
            msg.topic === houseTopic &&
            (msg.event as { type?: string }).type === 'house.update',
        );
        let seqAfterResub = seqAfter1 + 1;
        if (frameAfterResub.t === 'event') {
          seqAfterResub = Number((frameAfterResub.event as { seq?: number }).seq ?? 0);
          expect(seqAfterResub).toBe(seqAfter1 + 2);
        }
        virtualMs += 2_500;
        const seenBefore3 = ownerA.received.length;
        fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'off' });
        const frameA3 = await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBefore3 &&
            msg.t === 'event' &&
            msg.topic === houseTopic &&
            (msg.event as { type?: string }).type === 'house.update',
        );
        if (frameA3.t === 'event') {
          expect((frameA3.event as { seq?: number }).seq).toBe(seqAfterResub + 1);
          expect((frameA3.event as { liveVersion?: number }).liveVersion).toBeGreaterThan(0);
        }

        // Dropping `house:<burrowId>` and adding it back starts per-subscription `seq` at 1!
        const seenBeforeDrop = ownerA.received.length;
        ownerA.send({ t: 'subscribe', sub: 'house-live-a', topics: [burrowTopic] });
        await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBeforeDrop &&
            msg.t === 'subscribed' &&
            msg.sub === 'house-live-a',
        );
        const seenBeforeReadd = ownerA.received.length;
        ownerA.send({ t: 'subscribe', sub: 'house-live-a', topics: [houseTopic] });
        await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBeforeReadd &&
            msg.t === 'subscribed' &&
            msg.sub === 'house-live-a',
        );
        virtualMs += 2_500;
        const seenBefore4 = ownerA.received.length;
        fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'on' });
        const frameA4 = await ownerA.waitFor(
          (msg) =>
            ownerA.received.indexOf(msg) >= seenBefore4 &&
            msg.t === 'event' &&
            msg.topic === houseTopic &&
            (msg.event as { type?: string }).type === 'house.update',
        );
        if (frameA4.t === 'event') {
          expect((frameA4.event as { seq?: number }).seq).toBe(1);
        }

        // Dropped send via SessionEventLog (`send` returns `false`): session seq and diff state do NOT advance!
        const droppedEvents: unknown[] = [];
        let dropAttempts = 0;
        let acceptSend = false;
        const dropSub = await m.runtime.events.subscribe(
          {
            accountId: mara.accountId,
            generation: 0,
            protocolMinor: HOUSE_MINOR,
            sessionKey: 'session:drop_send_test:',
            send: (ev) => {
              dropAttempts += 1;
              if (!acceptSend) return false;
              droppedEvents.push(ev.event);
              return true;
            },
            overflow: () => undefined,
          },
          { id: 'drop-test', topics: [houseTopic], after: null },
        );
        expect(dropSub.denied).toEqual([]);
        expect(dropSub.snapshotRequired).toBeNull();
        try {
          virtualMs += 2_500;
          svc.scheduleUpdate(TEST_BURROW_ID);
          await waitFor(() => dropAttempts >= 1);
          await m.runtime.events.flushed();
          expect(droppedEvents).toHaveLength(0);

          // Now accept the next send -> MUST still carry `seq: 1` (never jumped to 2 on the dropped send)!
          acceptSend = true;
          virtualMs += 2_500;
          svc.scheduleUpdate(TEST_BURROW_ID);
          await waitFor(() => droppedEvents.length >= 1);
          await m.runtime.events.flushed();
          expect(droppedEvents).toHaveLength(1);
          expect((droppedEvents[0] as { seq?: number }).seq).toBe(1);
        } finally {
          dropSub.close();
          svc.clearSession('session:drop_send_test:');
        }
      } finally {
        m.t.services.clock = prevClock;
      }

      // Confirm ZERO rows for the house topic ever entered `session_events`.
      const persisted = await m.t.services.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.topic, houseTopic));
      expect(persisted).toHaveLength(0);

      // Clear watch -> room subscription unsubscribed AND non-base `switch.koffiezetapparaat` dropped from live state!
      const unsubsBefore = fakeHa.unsubscribed.length;
      await okResult(ownerA, 'house.watch', { roomId: null });
      await fakeHa.waitUnsubscribed(unsubsBefore);
      expect(svc.ha.rawStateOf(haSourceId, 'switch.koffiezetapparaat')).toBeNull();

      // Session closing while `house.watch` runs leaves zero subscription behind.
      const closingScope = { claimBegin: null, presenceKey: 'session:closing_race:', closed: false };
      let closedMidWatch = false;
      const watchMidClosePromise = HOUSE_SESSION_HANDLERS['house.watch'](
        {
          services: m.t.services,
          session: closingScope,
          principal: {
            kind: 'enrolled',
            account: { id: mara.accountId },
            endpoint: { id: mara.endpointId },
            protocolMinor: HOUSE_MINOR,
          },
        } as unknown as Parameters<(typeof HOUSE_SESSION_HANDLERS)['house.watch']>[0],
        { roomId: keukenRoomId },
      );
      // Close the session immediately while `house.watch` is awaiting its DB lookups!
      closingScope.closed = true;
      svc.clearSession(closingScope.presenceKey);
      closedMidWatch = true;
      const resClosed = await watchMidClosePromise;
      expect(closedMidWatch).toBe(true);
      expect(resClosed).toEqual({ ok: true, roomId: null });
      expect(svc.watchedRoomFor(closingScope.presenceKey, TEST_BURROW_ID)).toBeNull();
    } finally {
      bindHouseService(m.t.services);
      // Close both sessions, so a failed attempt leaves no watched room behind for its retry or the next test.
      ownerA.close();
      ownerB.close();
      await Promise.all([ownerA.closed, ownerB.closed]);
    }
  });

  it('turns only pre-start open pending actions into not_confirmed on start-up sweep without touching post-start actions', async () => {
    const startedAt = m.t.services.clock();
    const beforeStartId = newId('houseAction');
    const afterStartId = newId('houseAction');
    await m.t.services.db.insert(houseActions).values([
      {
        id: beforeStartId,
        houseId,
        burrowId: TEST_BURROW_ID,
        requestId: 'req_crashed_before_start',
        op: 'house.act',
        actorId: IDS.mara,
        deviceId: lightDeviceId,
        capabilityId: lightCapId,
        action: { kind: 'turn_on' },
        sourceId: haSourceId,
        callTarget: null,
        state: 'pending',
        haContextId: null,
        errorCode: null,
        errorDetail: null,
        createdAt: new Date(startedAt.getTime() - 10_000),
        settledAt: null,
      },
      {
        id: afterStartId,
        houseId,
        burrowId: TEST_BURROW_ID,
        requestId: 'req_created_after_start',
        op: 'house.act',
        actorId: IDS.mara,
        deviceId: lightDeviceId,
        capabilityId: lightCapId,
        action: { kind: 'turn_on' },
        sourceId: haSourceId,
        callTarget: null,
        state: 'pending',
        haContextId: null,
        errorCode: null,
        errorDetail: null,
        createdAt: new Date(startedAt.getTime() + 10_000),
        settledAt: null,
      },
    ]);

    const callsBefore = fakeHa.serviceCalls.length;
    const recovered = await recoverPendingHouseActions(m.t.services, startedAt);
    expect(recovered).toBe(1);
    expect(fakeHa.serviceCalls.length).toBe(callsBefore);

    const [beforeRow] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, beforeStartId));
    expect(beforeRow?.state).toBe('not_confirmed');
    expect(beforeRow?.errorCode).toBe('restarted');
    expect(beforeRow?.errorDetail).toBeNull();
    expect(beforeRow?.settledAt).not.toBeNull();

    const [afterRow] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, afterStartId));
    expect(afterRow?.state).toBe('pending');
    expect(afterRow?.settledAt).toBeNull();

    // Clean up post-start test row.
    await m.t.services.db.delete(houseActions).where(eq(houseActions.id, afterStartId));
  });

  it('rejects a second non-member person row from house subscribe/frames/watch, validates int4 position and bad cursors before snapshot load, keeps owner-renamed Victron names, and avoids bumping revision on unchanged unmapped areas', async () => {
    const owner = await m.client(mara);

    // 1. One owner check: an older/extra non-member person row (`kind: 'person', memberAccess: null`,
    //    not `thePerson`) is rejected from `house:` topic subscription, live frames, and `house.watch`.
    const extraAccountId = newId('account');
    const extraPrincipalId = newId('principal');
    const now = m.t.services.clock();
    await m.t.services.db.insert(accounts).values({
      id: extraAccountId,
      email: 'guest-nonmember@example.com',
      name: 'Extra Person',
      createdAt: now,
      emailVerifiedAt: now,
    });
    await m.t.services.db.insert(principals).values({
      id: extraPrincipalId,
      burrowId: TEST_BURROW_ID,
      kind: 'person',
      name: 'Extra Person',
      handle: 'extra-person',
      publicKey: 'ed25519:extra_non_member_key',
      fingerprint: 'fp_extra_non_member',
      secretKeyEnc: 'enc:extra_non_member_test_secret',
      createdAt: new Date(now.getTime() + 60_000),
      accountId: extraAccountId,
      initials: 'EP',
      tone: 'sage',
      memberAccess: null,
    });
    const extraIdentity = await m.enroll(extraPrincipalId);
    const nonMember = await m.client(extraIdentity);
    const houseTopic = topics.house(TEST_BURROW_ID);

    try {
      // Topic subscription denied for non-owner person row!
      nonMember.send({ t: 'subscribe', sub: 'house-nonmember', topics: [houseTopic] });
      const subReply = await nonMember.waitFor(
        (msg) => msg.t === 'subscribed' && msg.sub === 'house-nonmember',
      );
      expect(subReply.t).toBe('subscribed');
      if (subReply.t === 'subscribed') {
        expect(subReply.denied).toEqual([{ topic: houseTopic, reason: 'forbidden' }]);
      }

      // `house.watch` refused for non-owner person row!
      const watchRes = await nonMember.request('house.watch', { roomId: keukenRoomId });
      expect(watchRes.t).toBe('error');

      // Even if a live frame is triggered, the non-owner person receives zero house events.
      const svcNow = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
      svcNow.emitReset(TEST_BURROW_ID, 999, houseId);
      await m.runtime.events.flushed();
      expect(nonMember.received.some((msg) => msg.t === 'event' && msg.topic === houseTopic)).toBe(false);
    } finally {
      nonMember.close();
      await m.t.services.db.delete(principals).where(eq(principals.id, extraPrincipalId));
      await m.t.services.db.delete(accounts).where(eq(accounts.id, extraAccountId));
    }

    // 2. Position bounded to int4: `2_147_483_648` returns 400 validation_failed, never DB error!
    const badPosDev = await owner.request('house.devices.set', {
      params: B,
      body: { deviceId: lightDeviceId, position: 2_147_483_648 },
    });
    expect(badPosDev.t).toBe('error');
    if (badPosDev.t === 'error') expect(badPosDev.code).toBe('validation_failed');

    const settingsForPos = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    const badPosRooms = await owner.request('house.rooms.set', {
      params: B,
      body: {
        revision: settingsForPos.revision,
        groups: settingsForPos.groups
          .filter((g) => g.kind === 'rooms')
          .map((g, i) => ({
            id: g.id,
            name: g.name,
            position: i === 0 ? 2_147_483_648 : i,
            externalFloorId: g.externalFloorId,
          })),
        rooms: settingsForPos.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
      },
    });
    expect(badPosRooms.t).toBe('error');
    if (badPosRooms.t === 'error') expect(badPosRooms.code).toBe('validation_failed');

    // 3. Bad cursors rejected before loading the snapshot with declared `details.code: 'invalid_cursor'`.
    const badRoomCursor = await owner.request('house.room', {
      params: { ...B, roomId: keukenRoomId },
      query: { cursor: 'not-a-valid-cursor' },
    });
    expect(badRoomCursor.t).toBe('error');
    if (badRoomCursor.t === 'error') {
      expect(badRoomCursor.code).toBe('bad_request');
      expect((badRoomCursor.details as { code?: string } | undefined)?.code).toBe('invalid_cursor');
    }

    const badDeviceCursor = await owner.request('house.device', {
      params: { ...B, deviceId: lightDeviceId },
      query: { cursor: 'abc' },
    });
    expect(badDeviceCursor.t).toBe('error');
    if (badDeviceCursor.t === 'error') {
      expect(badDeviceCursor.code).toBe('bad_request');
      expect((badDeviceCursor.details as { code?: string } | undefined)?.code).toBe('invalid_cursor');
    }

    const badDevicesCursor = await owner.request('house.devices', {
      params: B,
      query: { filter: 'all', cursor: '-5' },
    });
    expect(badDevicesCursor.t).toBe('error');
    if (badDevicesCursor.t === 'error') {
      expect(badDevicesCursor.code).toBe('bad_request');
      expect((badDevicesCursor.details as { code?: string } | undefined)?.code).toBe('invalid_cursor');
    }

    // 4. Victron `nameKey`, saving unchanged name does NOT pin `ownerSetName`, and owner rename wins across syncs.
    const [vicFlow] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), eq(houseDevices.externalId, 'victron:system')));
    expect(vicFlow).toBeDefined();
    expect(vicFlow?.nameKey).toBe('victron_energy');
    expect(vicFlow?.ownerSetName).toBe(false);
    const vicFlowId = vicFlow?.id ?? '';

    // Saving the UNCHANGED name leaves `ownerSetName: false` and preserves `nameKey`!
    await okResult(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: vicFlowId, name: vicFlow?.name ?? 'Victron energy', hidden: false },
    });
    const [afterUnchangedName] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.id, vicFlowId));
    expect(afterUnchangedName?.ownerSetName).toBe(false);
    expect(afterUnchangedName?.nameKey).toBe('victron_energy');

    await okResult(owner, 'house.devices.set', {
      params: B,
      body: { deviceId: vicFlowId, name: 'My Garage Power' },
    });
    const [afterRename] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.id, vicFlowId));
    expect(afterRename?.name).toBe('My Garage Power');
    expect(afterRename?.ownerSetName).toBe(true);
    expect(afterRename?.nameKey).toBeNull();

    // Subsequent Victron sync keeps the owner's custom name and null `nameKey`!
    await syncHouseSource(m.t.services, victronSourceId);
    const [afterSyncRename] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.id, vicFlowId));
    expect(afterSyncRename?.name).toBe('My Garage Power');
    expect(afterSyncRename?.ownerSetName).toBe(true);
    expect(afterSyncRename?.nameKey).toBeNull();

    // 5. Unmapped area already stored and nothing else changed bumps NO revision and emits NO `house.reset`.
    fakeHa.areas.push({
      area_id: 'area_zolder_unmapped',
      name: 'Zolder',
      floor_id: null,
      icon: null,
    });
    // First sync discovers the new unmapped area and stores it on `house_sources.discoveredAreas`.
    await syncHouseSource(m.t.services, haSourceId);
    const [houseAfterFirst] = await m.t.services.db.select().from(houses).where(eq(houses.id, houseId));
    const revAfterFirst = houseAfterFirst?.revision ?? 0;

    // Subscribe owner to capture any `house.reset` during the second sync.
    const seenBeforeNoop = owner.received.length;
    owner.send({ t: 'subscribe', sub: 'house-unmapped-check', topics: [houseTopic] });
    await owner.waitFor(
      (msg) =>
        owner.received.indexOf(msg) >= seenBeforeNoop &&
        msg.t === 'subscribed' &&
        msg.sub === 'house-unmapped-check',
    );
    const seenBeforeSync2 = owner.received.length;
    // Second sync with the same unmapped area and nothing else new: NO revision bump, NO `house.reset`!
    await syncHouseSource(m.t.services, haSourceId);
    await m.runtime.events.flushed();
    const [houseAfterSecond] = await m.t.services.db.select().from(houses).where(eq(houses.id, houseId));
    expect(houseAfterSecond?.revision).toBe(revAfterFirst);
    const resetsAfterSync2 = owner.received
      .slice(seenBeforeSync2)
      .filter(
        (msg) =>
          msg.t === 'event' &&
          msg.topic === houseTopic &&
          (msg.event as { type?: string }).type === 'house.reset',
      );
    expect(resetsAfterSync2).toHaveLength(0);
    // Clean up extra unmapped area.
    fakeHa.areas.pop();
  });

  it('verifies round-4 live frames (watch-return, missing-room watch seq, superseded subscribe, cached owner check + DB error skip), declared refusal codes, numbered Victron devices, and persisted exclusions in settings', async () => {
    const owner = await m.client(mara);
    const houseTopic = topics.house(TEST_BURROW_ID);
    const svc = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));

    // 1. Pre-commit refusals carry declared `details.code`.
    const dupSetup = await owner.request('house.setup', {
      params: B,
      body: { name: 'Dup House', connectionIds: [] },
    });
    expect(dupSetup.t).toBe('error');
    if (dupSetup.t === 'error') {
      expect((dupSetup.details as { code?: string } | undefined)?.code).toBe('already_exists');
    }
    const missingRoomPlace = await owner.request('house.devices.set', {
      params: B,
      body: { deviceId: lightDeviceId, placement: 'room', roomId: null },
    });
    expect(missingRoomPlace.t).toBe('error');
    if (missingRoomPlace.t === 'error') {
      expect((missingRoomPlace.details as { code?: string } | undefined)?.code).toBe('room_required');
    }
    const wrongRemoveCode = await owner.request('house.remove', {
      params: B,
      body: { name: 'Not The Name' },
    });
    expect(wrongRemoveCode.t).toBe('error');
    if (wrongRemoveCode.t === 'error') {
      expect((wrongRemoveCode.details as { code?: string } | undefined)?.code).toBe('name_mismatch');
    }

    // 2. Numbered GX device ("Solar charger 1") keeps `nameKey` + `nameNumber` through Postgres sync & settings,
    //    and saving an unchanged name preserves both while changing the name clears both.
    const { smartHomePrincipal } = await import('../automations/home-triggers');
    const smartActor = await smartHomePrincipal.ensure(m.t.services, TEST_BURROW_ID);
    const { mapVictronOverview } = await import('./victron-engine');
    const numberedDevices = mapVictronOverview({
      ...fakeVictronRead(m.t.services.clock()),
      overview: {
        ...fakeVictronRead(m.t.services.clock()).overview,
        devices: [
          ...fakeVictronRead(m.t.services.clock()).overview.devices,
          {
            unit: 1,
            service: 'com.victronenergy.solarcharger',
            name: 'Solar charger 1',
            kind: 'Solar charger',
            values: { '/Yield/Power': { value: 450, unit: 'W', label: null, writable: false } },
          },
        ],
      },
    });
    await m.t.services.pipeline.commit(
      houseSyncSource,
      {
        sourceId: victronSourceId,
        discovery: {
          complete: true,
          groups: [],
          rooms: [],
          devices: numberedDevices,
          people: [],
          temperatureUnit: 'C',
        },
      },
      { burrowId: TEST_BURROW_ID, actorId: smartActor },
    );
    const [scRow] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.houseId, houseId),
          eq(houseDevices.externalId, 'victron:dev:com.victronenergy.solarcharger:1'),
        ),
      );
    expect(scRow?.nameKey).toBe('solar_charger');
    expect(scRow?.nameNumber).toBe(1);
    expect(scRow?.ownerSetName).toBe(false);

    // Saving unchanged name keeps `nameKey` and `nameNumber`.
    const unchangedRes = await okResult<{ device: { nameKey: string | null; nameNumber?: number | null } }>(
      owner,
      'house.devices.set',
      { params: B, body: { deviceId: scRow?.id ?? '', name: 'Solar charger 1' } },
    );
    expect(unchangedRes.device.nameKey).toBe('solar_charger');
    expect(unchangedRes.device.nameNumber).toBe(1);

    // Overview carries `serverStartId` matching `svc.serverStartId` and the numbered technical device.
    const ovCheck = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(ovCheck.serverStartId).toBe(svc.serverStartId);
    expect(ovCheck.technical?.find((t) => t.deviceId === scRow?.id)).toMatchObject({
      nameKey: 'solar_charger',
      nameNumber: 1,
    });

    // 3. Leaving a room and returning while devices changed immediately delivers the whole room with new state,
    //    AND watching a deleted/missing room clears only the watch without resetting `seq`!
    const prevClock = m.t.services.clock;
    const baseRealMs = Date.now();
    let offsetMs = 5_000;
    m.t.services.clock = () => new Date(prevClock().getTime() + offsetMs + (Date.now() - baseRealMs));
    try {
      const seen0 = owner.received.length;
      owner.send({ t: 'subscribe', sub: 'r4-live', topics: [houseTopic] });
      await owner.waitFor(
        (msg) => owner.received.indexOf(msg) >= seen0 && msg.t === 'subscribed' && msg.sub === 'r4-live',
      );

      // Start watching Keuken -> receives a frame carrying the room. On a busy machine a frame the subscribe or an
      // earlier change started can arrive first; it carries no room, and every frame counts on from seq 1.
      type R4Msg = (typeof owner.received)[number];
      const isR4Update = (msg: R4Msg): msg is Extract<R4Msg, { t: 'event' }> =>
        msg.t === 'event' &&
        msg.sub === 'r4-live' &&
        (msg.event as { type?: string }).type === 'house.update';
      const seen1 = owner.received.length;
      await okResult(owner, 'house.watch', { roomId: keukenRoomId });
      await owner.waitFor(
        (msg) =>
          owner.received.indexOf(msg) >= seen1 &&
          isR4Update(msg) &&
          watchedRoomOf(msg)?.room.id === keukenRoomId,
      );

      // Leave Keuken, change the light while away, return to Keuken -> immediate frame carries new light state!
      await okResult(owner, 'house.watch', { roomId: null });
      fakeHa.pushEntityUpdate('light.keuken_eiland', { s: 'on', a: { brightness: 255 } });
      // Wait for this change itself: the light is already on from earlier steps, only its brightness is new.
      await waitFor(() => svc.ha.rawStateOf(haSourceId, 'light.keuken_eiland')?.a.brightness === 255);

      offsetMs += 2_500;
      const seenReturn = owner.received.length;
      await okResult(owner, 'house.watch', { roomId: keukenRoomId });
      // The change while away can send its own frame before the watch does; that frame carries no room.
      const fReturn = await owner.waitFor(
        (msg) =>
          owner.received.indexOf(msg) >= seenReturn &&
          isR4Update(msg) &&
          watchedRoomOf(msg)?.room.id === keukenRoomId,
      );
      // Leaving and returning keeps counting on from seq 1, one by one, with no reset and no gap.
      const r4Seqs = owner.received
        .slice(seen0, owner.received.indexOf(fReturn) + 1)
        .filter(isR4Update)
        .map((msg) => Number((msg.event as { seq?: number }).seq ?? 0));
      expect(r4Seqs).toEqual(r4Seqs.map((_, i) => i + 1));
      const seqAfterReturn = r4Seqs.at(-1) ?? 0;
      const lightDev = watchedRoomOf(fReturn)?.devices.find((d) => d.id === lightDeviceId);
      expect(lightDev?.capabilities[0]?.state.on).toBe(true);
      expect(lightDev?.capabilities[0]?.state.brightness).toBe(100);

      // Watch a deleted/missing room id -> `watch.ts` clears ONLY the watch, NOT the session's `seq`!
      await okResult(owner, 'house.watch', { roomId: 'hrm_missing00000' });
      offsetMs += 2_500;
      const seenAfterMissing = owner.received.length;
      svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
      const fAfterMissing = await owner.waitFor(
        (msg) =>
          owner.received.indexOf(msg) >= seenAfterMissing &&
          msg.t === 'event' &&
          msg.sub === 'r4-live' &&
          (msg.event as { type?: string }).type === 'house.update',
      );
      let seqAfterMissing = 0;
      if (fAfterMissing.t === 'event') {
        seqAfterMissing = Number((fAfterMissing.event as { seq?: number }).seq ?? 0);
        expect(seqAfterMissing).toBe(seqAfterReturn + 1);
      }

      // 4. Superseded subscribe (`replacing: true`) does NOT wipe the newer subscription's House `seq`,
      //    and re-subscribing while keeping `house:` schedules an update without losing changes!
      offsetMs += 2_500;
      const seenBeforeBurst = owner.received.length;
      const burrowTopic = topics.burrow(TEST_BURROW_ID);
      // Fire two subscribes back-to-back on the SAME sub id so the first is superseded by the second.
      owner.send({ t: 'subscribe', sub: 'r4-live', topics: [houseTopic] });
      owner.send({ t: 'subscribe', sub: 'r4-live', topics: [houseTopic, burrowTopic] });
      await owner.waitFor(
        (msg) =>
          owner.received.indexOf(msg) >= seenBeforeBurst && msg.t === 'subscribed' && msg.sub === 'r4-live',
      );
      // The kept-house re-subscribe schedules an update whose seq MUST stay monotonic (never reset to 1!).
      const fAfterBurst = await owner.waitFor(
        (msg) =>
          owner.received.indexOf(msg) >= seenBeforeBurst &&
          msg.t === 'event' &&
          msg.sub === 'r4-live' &&
          (msg.event as { type?: string }).type === 'house.update',
      );
      if (fAfterBurst.t === 'event') {
        expect(Number((fAfterBurst.event as { seq?: number }).seq ?? 0)).toBeGreaterThan(seqAfterMissing);
      }

      // Direct superseded-close test on `SessionEventLog`: closing an older registration with
      // `{ replacing: true }` after a replacement registered keeps the newer registration's sequence.
      const supersededSeqs: number[] = [];
      const supSub1 = await m.runtime.events.subscribe(
        {
          accountId: mara.accountId,
          generation: 0,
          protocolMinor: HOUSE_MINOR,
          sessionKey: 'session:r4_superseded:',
          send: (ev) => {
            if (ev.event.type === 'house.update') supersededSeqs.push(ev.event.seq);
            return true;
          },
          overflow: () => undefined,
        },
        { id: 'sup-sub', topics: [houseTopic], after: null },
      );
      offsetMs += 2_500;
      svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
      await waitFor(() => supersededSeqs.length === 1);
      expect(supersededSeqs[0]).toBe(1);
      const supSub2 = await m.runtime.events.subscribe(
        {
          accountId: mara.accountId,
          generation: 0,
          protocolMinor: HOUSE_MINOR,
          sessionKey: 'session:r4_superseded:',
          send: (ev) => {
            if (ev.event.type === 'house.update') supersededSeqs.push(ev.event.seq);
            return true;
          },
          overflow: () => undefined,
        },
        { id: 'sup-sub', topics: [houseTopic], after: null, previousHouseTopics: new Set([houseTopic]) },
      );
      // Old registration closes with `{ replacing: true }` AFTER the replacement is registered.
      supSub1.close({ replacing: true });
      offsetMs += 2_500;
      svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
      await waitFor(() => supersededSeqs.length >= 2);
      expect(supersededSeqs[supersededSeqs.length - 1]).toBeGreaterThan(1);
      supSub2.close();
      svc.clearSession('session:r4_superseded:');

      // 5. Cached owner check (resolved once per subscription, re-checked only when people change) AND
      //    ephemeral House frame DB error skips the frame instead of answering `snapshot_required` (overflow).
      offsetMs += 2_500;
      let overflowCalls = 0;
      const receivedEvents: unknown[] = [];
      const errSub = await m.runtime.events.subscribe(
        {
          accountId: mara.accountId,
          generation: 0,
          protocolMinor: HOUSE_MINOR,
          sessionKey: 'session:r4_err_skip:',
          send: (ev) => {
            receivedEvents.push(ev.event);
            return true;
          },
          overflow: () => {
            overflowCalls += 1;
          },
        },
        { id: 'err-skip-sub', topics: [houseTopic], after: null },
      );
      try {
        // Let the initial subscribe update finish before counting DB selects on steady-state frames.
        await m.runtime.events.flushed();
        receivedEvents.length = 0;
        // Count DB selects during two steady-state `house.reset` deliveries -> must be ZERO (cached per sub)!
        let selectCalls = 0;
        const origSelect = m.t.services.db.select.bind(m.t.services.db);
        (m.t.services.db as { select: typeof origSelect }).select = ((
          ...args: Parameters<typeof origSelect>
        ) => {
          selectCalls += 1;
          return origSelect(...args);
        }) as typeof origSelect;
        try {
          svc.emitReset(TEST_BURROW_ID, 50, houseId);
          svc.emitReset(TEST_BURROW_ID, 51, houseId);
          await m.runtime.events.flushed();
          expect(selectCalls).toBe(0);
          expect(receivedEvents).toHaveLength(2);

          // A people-change event (`person.updated`) invalidates the cached viewer so the next frame re-checks once.
          m.t.services.bus.publish({
            topic: topics.burrow(TEST_BURROW_ID),
            event: {
              type: 'person.updated',
              person: {
                id: IDS.mara,
                name: 'Mara',
                handle: 'mara',
                initials: 'M',
                tone: 'sage',
                isOwner: true,
              },
            } as never,
            eventId: null,
            at: m.t.services.clock().toISOString(),
            outboxId: 0,
          });
          await m.runtime.events.flushed();
          const selectsBeforeRecheck = selectCalls;
          svc.emitReset(TEST_BURROW_ID, 52, houseId);
          await m.runtime.events.flushed();
          expect(selectCalls).toBeGreaterThan(selectsBeforeRecheck);
          const selectsAfterRecheck = selectCalls;
          // And the subsequent frame hits the fresh cache again with ZERO DB selects!
          svc.emitReset(TEST_BURROW_ID, 53, houseId);
          await m.runtime.events.flushed();
          expect(selectCalls).toBe(selectsAfterRecheck);
        } finally {
          (m.t.services.db as { select: typeof origSelect }).select = origSelect;
        }

        // Inject a one-shot failure into loadSnapshot so prepareLiveFrame rejects during ephemeral delivery.
        const countBeforeErr = receivedEvents.length;
        let failOnce = true;
        svc.bind({
          syncSource: async (sid) => {
            await syncHouseSource(m.t.services, sid);
          },
          loadSnapshot: async (services, burrowId, opts) => {
            if (failOnce) {
              failOnce = false;
              throw new Error('simulated transient DB error');
            }
            return loadHouseSnapshot(services, burrowId, opts);
          },
        });
        offsetMs += 2_500;
        svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
        await m.runtime.events.flushed();
        expect(overflowCalls).toBe(0);

        // Next frame delivers cleanly on the SAME still-open subscription!
        offsetMs += 2_500;
        svc.scheduleUpdate(TEST_BURROW_ID, { immediate: true });
        await waitFor(() => receivedEvents.length > countBeforeErr);
        expect(overflowCalls).toBe(0);
      } finally {
        errSub.close();
        svc.clearSession('session:r4_err_skip:');
        bindHouseService(m.t.services);
      }
    } finally {
      m.t.services.clock = prevClock;
    }

    // 6. Excluded entities persisted through commit pipeline show in owner's `house.settings` and survive restart.
    const excludedAt = new Date('2026-12-03T17:30:00.000Z');
    await saveHouseExcludedEntities(m.t.services, haSourceId, [
      { entityId: 'sensor.keuken_temperatuur', excludedAt },
    ]);
    // Re-attach through refreshBurrow (as on restart) -> bridge seeds persisted exclusion and settings lists it!
    svc.ha.detachSource(haSourceId);
    await svc.refreshBurrow(TEST_BURROW_ID);
    expect(svc.ha.excludedOversizedEntitiesOf(haSourceId)).toEqual(['sensor.keuken_temperatuur']);

    const settingsWithExcl = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    expect(settingsWithExcl.excludedEntities).toEqual([
      {
        sourceId: haSourceId,
        entityId: 'sensor.keuken_temperatuur',
        excludedAt: excludedAt.toISOString(),
        deviceId: lightDeviceId,
        name: 'Temperatuur',
      },
    ]);

    // Clear exclusions so later tests start clean.
    await saveHouseExcludedEntities(m.t.services, haSourceId, []);
    svc.ha.retryExclusions(haSourceId);
    await waitFor(() => svc.ha.excludedOversizedEntitiesOf(haSourceId).length === 0);

    // 7. A brand-new `house:` subscription schedules and delivers an initial `house.update` frame on its own,
    //    and two quick re-subscribes where the first drops `house:` never let the superseded subscribe clear
    //    the newer subscription's House state.
    const freshSub = await m.client(mara);
    const freshEvents: number[] = [];
    freshSub.send({ t: 'subscribe', sub: 'brand-new-house', topics: [houseTopic] });
    await freshSub.waitFor((msg) => msg.t === 'subscribed' && msg.sub === 'brand-new-house');
    const firstFrame = await freshSub.waitFor(
      (msg) =>
        msg.t === 'event' &&
        msg.sub === 'brand-new-house' &&
        (msg.event as { type?: string }).type === 'house.update',
    );
    if (firstFrame.t === 'event') {
      freshEvents.push(Number((firstFrame.event as { seq?: number }).seq ?? 0));
    }
    expect(freshEvents[0]).toBe(1);

    // Fire two rapid re-subscribes on the same sub id: first drops `house:`, second keeps `house:`.
    // The second wins and keeps seq > 1 (superseded first subscribe does NOT clear House state).
    const beforeRapidIdx = freshSub.received.length;
    freshSub.send({ t: 'subscribe', sub: 'brand-new-house', topics: [topics.burrow(TEST_BURROW_ID)] });
    freshSub.send({
      t: 'subscribe',
      sub: 'brand-new-house',
      topics: [topics.burrow(TEST_BURROW_ID), houseTopic],
    });
    await freshSub.waitFor(
      (msg) =>
        freshSub.received.indexOf(msg) >= beforeRapidIdx &&
        msg.t === 'subscribed' &&
        msg.sub === 'brand-new-house',
    );
    const afterRapidFrame = await freshSub.waitFor(
      (msg) =>
        freshSub.received.indexOf(msg) >= beforeRapidIdx &&
        msg.t === 'event' &&
        msg.sub === 'brand-new-house' &&
        (msg.event as { type?: string }).type === 'house.update',
    );
    expect(afterRapidFrame.t).toBe('event');
    const afterRapidSeq = afterRapidFrame.t === 'event' ? (afterRapidFrame.event as { seq?: number }).seq : 0;
    expect(Number(afterRapidSeq ?? 0)).toBeGreaterThan(freshEvents[0] ?? 0);
    freshSub.send({ t: 'unsubscribe', sub: 'brand-new-house' });
    await freshSub.close();

    // 8. Cached owner check never stores an answer computed before a people-change event arrived mid-lookup.
    let releaseSlowSelect!: () => void;
    const slowSelectGate = new Promise<void>((r) => {
      releaseSlowSelect = r;
    });
    let interceptedOnce = false;
    const prevSelect = m.t.services.db.select.bind(m.t.services.db);
    (m.t.services.db as { select: typeof prevSelect }).select = ((...args: Parameters<typeof prevSelect>) => {
      const builder = prevSelect(...args);
      if (!interceptedOnce) {
        interceptedOnce = true;
        const origFrom = builder.from.bind(builder);
        builder.from = ((...fArgs: Parameters<typeof origFrom>) => {
          const query = origFrom(...fArgs);
          const origWhere = query.where.bind(query);
          query.where = ((...wArgs: Parameters<typeof origWhere>) => {
            const res = origWhere(...wArgs);
            return Object.assign(
              slowSelectGate.then(() => res),
              res,
            ) as typeof res;
          }) as typeof query.where;
          return query;
        }) as typeof builder.from;
      }
      return builder;
    }) as typeof m.t.services.db.select;

    const raceSubPromise = m.runtime.events.subscribe(
      {
        accountId: mara.accountId,
        generation: 0,
        protocolMinor: HOUSE_MINOR,
        sessionKey: 'session:r4_viewer_race:',
        send: () => true,
        overflow: () => undefined,
      },
      { id: 'race-sub', topics: [houseTopic], after: null },
    );
    await waitFor(() => interceptedOnce);
    // People change arrives WHILE `houseViewerFor` is awaiting DB during subscribe!
    m.t.services.bus.publish({
      topic: topics.burrow(TEST_BURROW_ID),
      event: {
        type: 'person.updated',
        person: {
          id: IDS.mara,
          burrowId: TEST_BURROW_ID,
          kind: 'person',
          name: 'Mara',
          handle: 'mara',
          avatar: null,
          role: 'owner',
          createdAt: new Date().toISOString(),
        } as never,
      },
      eventId: null,
      at: new Date().toISOString(),
      outboxId: 0,
    });
    (m.t.services.db as { select: typeof prevSelect }).select = prevSelect;
    releaseSlowSelect();
    const raceSub = await raceSubPromise;
    try {
      let recheckSelects = 0;
      const origSel2 = m.t.services.db.select.bind(m.t.services.db);
      (m.t.services.db as { select: typeof origSel2 }).select = ((...args: Parameters<typeof origSel2>) => {
        recheckSelects += 1;
        return origSel2(...args);
      }) as typeof m.t.services.db.select;
      try {
        // Because a people change arrived mid-lookup, the pre-change viewer was NOT cached -> next frame re-checks!
        svc.emitReset(TEST_BURROW_ID, 60, houseId);
        await m.runtime.events.flushed();
        expect(recheckSelects).toBeGreaterThan(0);
      } finally {
        (m.t.services.db as { select: typeof origSel2 }).select = origSel2;
      }
    } finally {
      raceSub.close();
      svc.clearSession('session:r4_viewer_race:');
    }
  });

  it('marks removed/switched-off Victron and HA connections not answering, drops HA socket cleanly, and removes the house only on exact name', async () => {
    const owner = await m.client(mara);

    // 1. Switch off Victron AND Home Assistant connections (`status: 'needs_reauth'`) + emit lifecycle ->
    //    both appear in sourcesNotAnswering and Victron grid power is marked stale; restoring HA reconnects it.
    await m.t.services.db
      .update(catalogConnections)
      .set({ status: 'needs_reauth' })
      .where(eq(catalogConnections.id, victronConnId));
    await emitConnectionLifecycle(m.t.services, { type: 'credential', connectionId: victronConnId });

    const overviewVicDown = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(overviewVicDown.sourcesNotAnswering.some((s) => s.sourceId === victronSourceId)).toBe(true);
    expect(overviewVicDown.summary.gridPower?.stale).toBe(true);

    // 1b. Pending sync retry is cancelled when HA connection is switched off, and re-enabling starts a sync!
    fakeHa.setFailGetStates(20);
    await syncHouseSource(m.t.services, haSourceId);
    expect(hasHouseSyncRetryScheduled(m.t.services, haSourceId)).toBe(true);

    await m.t.services.db
      .update(catalogConnections)
      .set({ status: 'needs_reauth' })
      .where(eq(catalogConnections.id, haConnId));
    await emitConnectionLifecycle(m.t.services, { type: 'credential', connectionId: haConnId });
    await waitFor(() => !hasHouseSyncRetryScheduled(m.t.services, haSourceId));
    const overviewHaDown = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(overviewHaDown.sourcesNotAnswering.some((s) => s.sourceId === haSourceId)).toBe(true);

    // Wait > 2 retry intervals: ZERO further sync attempts while the connection is off!
    const statesWhileOff = fakeHa.getStatesCalls;
    await new Promise((r) => setTimeout(r, 150));
    expect(fakeHa.getStatesCalls).toBe(statesWhileOff);
    expect(hasHouseSyncRetryScheduled(m.t.services, haSourceId)).toBe(false);

    // Also verify deleting a connection (ON DELETE SET NULL + 'removed' lifecycle) keeps Victron not answering.
    await m.t.services.db.delete(catalogConnections).where(eq(catalogConnections.id, victronConnId));
    await emitConnectionLifecycle(m.t.services, { type: 'removed', connectionId: victronConnId });
    const overviewVicRemoved = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(overviewVicRemoved.sourcesNotAnswering.some((s) => s.sourceId === victronSourceId)).toBe(true);

    // Restore HA connection back to active -> automatically starts a sync AND reconnects!
    fakeHa.setFailGetStates(0);
    const statesBeforeReenable = fakeHa.getStatesCalls;
    await m.t.services.db
      .update(catalogConnections)
      .set({ status: 'active' })
      .where(eq(catalogConnections.id, haConnId));
    await emitConnectionLifecycle(m.t.services, { type: 'credential', connectionId: haConnId });
    const svcNow = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
    await waitFor(
      () => svcNow.ha.health(haSourceId)?.answering === true && fakeHa.getStatesCalls > statesBeforeReenable,
    );

    // 2. Drop fake HA WebSocket -> HA appears in sourcesNotAnswering, readings stale, actions refused.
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

    const roomWhileDown = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: keukenRoomId },
    });
    expect(roomWhileDown.room.stale).toBe(true);
    expect(roomWhileDown.devices.find((d) => d.id === lightDeviceId)?.capabilities[0]?.state.stale).toBe(
      true,
    );

    const refused = await owner.request('house.act', {
      params: B,
      body: { deviceId: lightDeviceId, capabilityId: lightCapId, action: { kind: 'toggle' } },
    });
    expect(refused.t).toBe('error');
    if (refused.t === 'error') expect(refused.code).toBe('conflict');

    // 3. Simulated restart: new HouseService restores weatherEntityId from DB without needing discover().
    const restarted = new HouseService(m.t.services, {
      debounceMs: 40,
      victronReader: async (_s, _row, now) => fakeVictronRead(now),
    });
    setHouseServiceForTest(m.t.services, restarted);
    bindHouseService(m.t.services);
    fakeHa.restore();
    await restarted.refreshBurrow(TEST_BURROW_ID);
    expect(restarted.ha.weatherEntityIdOf(haSourceId)).toBe('weather.thuis');

    // 4. house.remove refuses wrong name and succeeds on exact name ("Ons Thuis").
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

  it('sets up and syncs a realistic 6,000-entity house rapidly on real Postgres with chunked writes and compact live frames', async () => {
    // Build a realistic 6,000-entity Home Assistant discovery (1,586-entity heat pump + 25 rooms with
    // devices carrying primary controls + config/diagnostic entities).
    const floors = [
      { floor_id: 'f_bg', name: 'Begane grond', level: 0 },
      { floor_id: 'f_ev', name: 'Eerste verdieping', level: 1 },
      { floor_id: 'f_zd', name: 'Zolder', level: 2 },
      { floor_id: 'f_bt', name: 'Buiten', level: -1 },
    ];
    const areas = Array.from({ length: 25 }, (_, i) => ({
      area_id: `area_${i}`,
      name: `Kamer ${i + 1}`,
      floor_id: floors[i % floors.length]?.floor_id ?? 'f_bg',
      icon: null,
    }));
    const devices: RawHaDevice[] = [{ id: 'ha_hp', name: 'Warmtepomp', area_id: null }];
    const entities: RawHaEntity[] = [];
    const extended: Record<string, RawHaExtendedEntity> = {};
    const fullStates: RawHaFullState[] = [];

    // 1,586 entities on the heat pump.
    for (let i = 0; i < 1586; i += 1) {
      const isCfg = i >= 5 && i < 105;
      const eid = `${isCfg ? 'number' : 'sensor'}.hp_reg_${i}`;
      entities.push({
        id: `reg_hp_${i}`,
        entity_id: eid,
        device_id: 'ha_hp',
        area_id: null,
        name: `Register ${i}`,
        entity_category: i < 5 ? null : isCfg ? 'config' : 'diagnostic',
        platform: 'modbus',
        unique_id: `hp_${i}`,
      });
      if (!isCfg) {
        extended[eid] = {
          id: `reg_hp_${i}`,
          entity_id: eid,
          original_device_class: i === 0 ? 'power' : i === 1 ? 'energy' : 'temperature',
        };
      }
      fullStates.push({
        entity_id: eid,
        state: isCfg ? '35' : String(20 + (i % 15)),
        attributes: isCfg
          ? { min: 15, max: 60, step: 1 }
          : { unit_of_measurement: i === 0 ? 'W' : i === 1 ? 'kWh' : '°C' },
      });
    }

    // 4,416 entities across 25 rooms (368 devices × 12 entities each = 4,416; total = 6,002 entities!).
    for (let r = 0; r < 25; r += 1) {
      const devCount = r === 0 ? 32 : 14;
      for (let d = 0; d < devCount; d += 1) {
        const haDevId = `ha_dev_r${r}_d${d}`;
        devices.push({ id: haDevId, name: `Kamer ${r + 1} Apparaat ${d + 1}`, area_id: `area_${r}` });
        const dom = d % 4 === 0 ? 'light' : d % 4 === 1 ? 'climate' : d % 4 === 2 ? 'cover' : 'switch';
        const pEid = `${dom}.r${r}_d${d}_p`;
        entities.push({
          id: `reg_r${r}_d${d}_p`,
          entity_id: pEid,
          device_id: haDevId,
          area_id: null,
          name: `Primary ${d + 1}`,
          platform: 'zigbee',
          unique_id: `u_r${r}_d${d}_p`,
        });
        if (dom === 'switch') {
          extended[pEid] = { id: `reg_r${r}_d${d}_p`, entity_id: pEid, original_device_class: 'outlet' };
        }
        fullStates.push({
          entity_id: pEid,
          state: dom === 'light' ? 'off' : dom === 'climate' ? 'heat' : dom === 'cover' ? 'closed' : 'off',
          attributes:
            dom === 'climate'
              ? { temperature: 20.5, current_temperature: 20.0, min_temp: 10, max_temp: 28 }
              : dom === 'cover'
                ? { supported_features: 15 }
                : {},
        });
        // 5 config settings + 6 diagnostic sensors.
        for (let c = 0; c < 5; c += 1) {
          const eid = `select.r${r}_d${d}_cfg${c}`;
          entities.push({
            id: `reg_r${r}_d${d}_cfg${c}`,
            entity_id: eid,
            device_id: haDevId,
            area_id: null,
            name: `Config ${c}`,
            entity_category: 'config',
            platform: 'zigbee',
            unique_id: `u_r${r}_d${d}_cfg${c}`,
          });
          fullStates.push({ entity_id: eid, state: 'auto', attributes: { options: ['auto', 'manual'] } });
        }
        for (let s = 0; s < 6; s += 1) {
          const eid = `sensor.r${r}_d${d}_s${s}`;
          entities.push({
            id: `reg_r${r}_d${d}_s${s}`,
            entity_id: eid,
            device_id: haDevId,
            area_id: null,
            name: `Sensor ${s}`,
            entity_category: s === 0 && d === 0 ? null : 'diagnostic',
            platform: 'zigbee',
            unique_id: `u_r${r}_d${d}_s${s}`,
          });
          extended[eid] = {
            id: `reg_r${r}_d${d}_s${s}`,
            entity_id: eid,
            original_device_class: s === 0 ? 'temperature' : 'voltage',
          };
          fullStates.push({
            entity_id: eid,
            state: s === 0 ? '20.5' : '230',
            attributes: { unit_of_measurement: s === 0 ? '°C' : 'V' },
          });
        }
      }
    }

    const { haFullStatesToRawStates } = await import('./ha-mapper');
    const discovery = mapHaRegistries({
      floors,
      areas,
      devices,
      entities,
      extendedEntities: extended,
      states: haFullStatesToRawStates(fullStates),
      temperatureUnit: '°C',
    });
    const totalCaps = discovery.devices.reduce((acc, d) => acc + d.capabilities.length, 0);
    expect(totalCaps).toBeGreaterThanOrEqual(6000);

    const bigSourceId = newId('houseSource');
    const tSetupStart = performance.now();
    const setupCommit = await m.t.services.pipeline.commit(
      houseSetup,
      {
        name: 'Groot Huis',
        sources: [
          {
            sourceId: bigSourceId,
            connectionId: haConnId,
            engine: 'homeassistant',
            name: 'Home Assistant',
            readOnly: false,
            discovery,
          },
        ],
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    const setupMs = Math.round(performance.now() - tSetupStart);
    expect(setupCommit.status).toBe('ok');

    // Now run a bulk 6,000-entity sync where EVERY (~6,000) capability changes (unit / options differ)
    // and measure time inside the burrow lock (chunked `UPDATE ... FROM (VALUES ...)`).
    const firstEnt = entities[0];
    const roomEnt = entities[1586];
    if (firstEnt) firstEnt.name = 'Warmtepomp vermogen';
    if (roomEnt) roomEnt.entity_id = 'light.r0_d0_p_renamed';
    for (const st of fullStates) {
      if (st.entity_id === 'light.r0_d0_p') st.entity_id = 'light.r0_d0_p_renamed';
      const attrs = (st.attributes ?? {}) as Record<string, unknown>;
      if (typeof attrs.unit_of_measurement === 'string') {
        attrs.unit_of_measurement = `${attrs.unit_of_measurement}!`;
      } else {
        attrs.code_format = 'number';
      }
      st.attributes = attrs;
    }
    const discoveryBulk = mapHaRegistries({
      floors,
      areas,
      devices,
      entities,
      extendedEntities: extended,
      states: haFullStatesToRawStates(fullStates),
      temperatureUnit: '°C',
    });
    const { smartHomePrincipal } = await import('../automations/home-triggers');
    const smartHomeActor = await smartHomePrincipal.ensure(m.t.services, TEST_BURROW_ID);

    const tBulkSyncStart = performance.now();
    const bulkCommit = await m.t.services.pipeline.commit(
      houseSyncSource,
      { sourceId: bigSourceId, discovery: discoveryBulk },
      { burrowId: TEST_BURROW_ID, actorId: smartHomeActor },
    );
    const bulkSyncMs = Math.round(performance.now() - tBulkSyncStart);
    expect(bulkCommit.status).toBe('ok');
    if (bulkCommit.status === 'ok') expect(bulkCommit.result.changed).toBe(true);

    // Second sync with zero changes must touch zero capability rows (`changed: false`, `updatedAt` unchanged).
    const [sampleBefore] = await m.t.services.db
      .select({ id: houseCapabilities.id, updatedAt: houseCapabilities.updatedAt })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.sourceId, bigSourceId))
      .limit(1);
    const tNoopStart = performance.now();
    const noopCommit = await m.t.services.pipeline.commit(
      houseSyncSource,
      { sourceId: bigSourceId, discovery: discoveryBulk },
      { burrowId: TEST_BURROW_ID, actorId: smartHomeActor },
    );
    const noopSyncMs = Math.round(performance.now() - tNoopStart);
    expect(noopCommit.status).toBe('ok');
    if (noopCommit.status === 'ok') expect(noopCommit.result.changed).toBe(false);
    const [sampleAfter] = await m.t.services.db
      .select({ updatedAt: houseCapabilities.updatedAt })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, sampleBefore?.id ?? ''));
    expect(sampleAfter?.updatedAt.getTime()).toBe(sampleBefore?.updatedAt.getTime());

    // Log measured timings for the report and verify bulk batched update stays fast inside the burrow lock.
    console.info(
      `[house-6k-benchmark] entities=${totalCaps} devices=${discovery.devices.length} setupMs=${setupMs} bulkChangeSyncMs=${bulkSyncMs} noopSyncMs=${noopSyncMs}`,
    );
    expect(setupMs).toBeLessThan(15_000);
    expect(bulkSyncMs).toBeLessThan(15_000);
    expect(noopSyncMs).toBeLessThan(5_000);

    // Also check overview, room, and live frame byte sizes on this real Postgres 6,000-entity house!
    const owner = await m.client(mara);
    const bigOverview = await okResult<HouseOverview>(owner, 'house.overview', { params: B });
    expect(Buffer.byteLength(JSON.stringify(bigOverview), 'utf8')).toBeLessThan(SESSION_MAX_RESULT_BYTES);
    const firstRoomId = bigOverview.groups[0]?.rooms[0]?.id ?? '';
    const bigRoom = await okResult<HouseRoomDetail>(owner, 'house.room', {
      params: { ...B, roomId: firstRoomId },
    });
    expect(Buffer.byteLength(JSON.stringify(bigRoom), 'utf8')).toBeLessThan(SESSION_MAX_RESULT_BYTES);

    const svc = await import('./service').then((mod) => mod.houseServiceFor(m.t.services));
    const liveFrame = await svc.projectLiveFrame(TEST_BURROW_ID, { role: 'owner' }, 'bench:session');
    expect(liveFrame).not.toBeNull();
    expect(Buffer.byteLength(JSON.stringify(liveFrame), 'utf8')).toBeLessThan(SESSION_MAX_RESULT_BYTES);
  }, 30_000);
});
