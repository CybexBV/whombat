/**
 * Postgres integration tests for House history, energy and the Home Assistant statistics import.
 *
 * Needs Postgres: the history tables and their merging upserts (migration `0090_house_history`), a recorder restart
 * that reads its counters back from the stored rows, daily and energy roll-ups grouped by Postgres in the house's time
 * zone, the members' guard and House permissions over the encrypted session, and the import's checkpoints committed
 * with each page so a stop midway carries on where it was.
 */
import { createServer } from 'node:http';
import {
  type HouseCapabilityHistoryResponse,
  type HouseEnergyResponse,
  type HouseHistoryImportJobView,
  type HouseMemberPermissions,
  localDateKeyInZone,
  newId,
  parseCalendarDate,
  zonedMidnightUtcMs,
} from '@whombat/core';
import { SESSION_MAX_RESULT_BYTES } from '@whombat/protocol';
import { HOUSE_HISTORY_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, gte, lt } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  accounts,
  houseCapabilities,
  houseDevices,
  houseHistoryHourly,
  houseHistoryImports,
  houseHistoryShort,
  housePermissions,
  principals,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID, TEST_TZ } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity, RawHaFullState } from './ha-mapper';
import {
  closeHistoryImportWorkers,
  resumePendingHistoryImports,
  setHistoryImportOptionsForTest,
  waitForHistoryImportsForTest,
} from './history-import';
import { HouseHistoryRecorder, houseHistoryRecorderFor } from './history-recorder';
import { bindHouseService, closeHouseService } from './index';
import { HouseService, houseServiceFor, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const NOW_HOUR_MS = Math.floor(Date.now() / HOUR) * HOUR;
/** Home Assistant's recorded hours: the ten days before the current hour. */
const HA_HOURS = 240;
const HA_FIRST_HOUR_MS = NOW_HOUR_MS - HA_HOURS * HOUR;

async function waitFor(pred: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

function localDay(dateKey: string): { startMs: number; endMs: number } {
  const ymd = parseCalendarDate(dateKey);
  if (!ymd) throw new Error(`bad date ${dateKey}`);
  const startMs = zonedMidnightUtcMs(ymd, TEST_TZ);
  const nextKey = localDateKeyInZone(new Date(startMs + 36 * HOUR), TEST_TZ);
  const next = parseCalendarDate(nextKey);
  if (!next) throw new Error(`bad date ${nextKey}`);
  return { startMs, endMs: zonedMidnightUtcMs(next, TEST_TZ) };
}

/** Day D: three days back, fully inside Home Assistant's ten days; the day before it has only Home Assistant's hours. */
const D_KEY = localDateKeyInZone(new Date(NOW_HOUR_MS - 3 * DAY), TEST_TZ);
const D = localDay(D_KEY);
const PREV_KEY = localDateKeyInZone(new Date(D.startMs - 12 * HOUR), TEST_TZ);
const PREV = localDay(PREV_KEY);
const D_HOURS = (D.endMs - D.startMs) / HOUR;
/** Day D's grid import: 0.1 kWh at every quarter hour after the first (a day of 23 or 25 hours counts its own). */
const D_GRID_IN = (4 * D_HOURS - 1) * 0.1;
const D_HOME = D_GRID_IN + 3.2 - 0.8;
const wallHourFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: TEST_TZ,
  hour: 'numeric',
  hourCycle: 'h23',
});
const wallHourOf = (ms: number) => Number(wallHourFormat.format(new Date(ms)));

// ---------------------------------------------------------------------------------------------------------------
// A fake Home Assistant: registries, live states and recorded long-term statistics
// ---------------------------------------------------------------------------------------------------------------

type StatRow = { mean?: number; min?: number; max?: number; sum?: number; state?: number; change?: number };

interface FakeStatistic {
  /** The `recorder/list_statistic_ids` entry. */
  meta: Record<string, unknown>;
  /** The unit the rows are kept in. */
  unit: string;
  unitClass: string | null;
  row: (hourIndex: number) => StatRow;
}

function totalStatistic(
  unit: string,
  unitClass: string | null,
  perHour: number,
  startState: number,
): FakeStatistic {
  return {
    meta: {
      display_unit_of_measurement: unit,
      has_mean: false,
      has_sum: true,
      name: null,
      source: 'recorder',
      statistics_unit_of_measurement: unit,
      unit_class: unitClass,
    },
    unit,
    unitClass,
    row: (i) => ({ sum: perHour * (i + 1), state: startState + perHour * (i + 1), change: perHour }),
  };
}

/** What Home Assistant does with `units`: converts a statistic with a unit class into the unit asked for. */
function convertForFake(value: number, from: string, to: string): number {
  if (from === to) return value;
  if (from === 'Wh' && to === 'kWh') return value / 1000;
  if (from === 'kWh' && to === 'Wh') return value * 1000;
  if (from === '°F' && to === '°C') return ((value - 32) * 5) / 9;
  if (from === '°C' && to === '°F') return (value * 9) / 5 + 32;
  throw new Error(`fake Home Assistant cannot convert ${from} to ${to}`);
}

interface StatsRequest {
  statisticIds: string[];
  period: string;
  startMs: number;
  endMs: number;
  types: string[];
  units: Record<string, string> | null;
}

async function startFakeHa() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const subs = new Map<number, { id: number; entityIds: string[]; ws: WebSocket }>();
  const statsRequests: StatsRequest[] = [];
  let listCalls = 0;
  let denyStatistics = false;
  let dropNextStatsCalls = 0;
  let droppedStatsCalls = 0;
  let statsInFlight = 0;
  let maxStatsInFlight = 0;

  const floors = [{ floor_id: 'begane_grond', name: 'Begane grond', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'woonkamer', name: 'Woonkamer', floor_id: 'begane_grond', icon: 'mdi:sofa' },
    { area_id: 'keuken', name: 'Keuken', floor_id: 'begane_grond', icon: 'mdi:silverware-fork-knife' },
  ];
  const devices: RawHaDevice[] = [
    { id: 'ha_dev_thermo', name: 'Thermometer', area_id: 'woonkamer' },
    { id: 'ha_dev_p1', name: 'Slimme meter', area_id: null },
    { id: 'ha_dev_pv', name: 'Omvormer', area_id: null },
    { id: 'ha_dev_plug', name: 'Wasmachine', area_id: 'keuken' },
  ];
  const sensor = (entityId: string, deviceId: string, name: string): RawHaEntity => ({
    id: `reg_${entityId}`,
    entity_id: entityId,
    device_id: deviceId,
    area_id: null,
    name,
    platform: 'example',
    unique_id: `uid_${entityId}`,
  });
  const entities: RawHaEntity[] = [
    sensor('sensor.woonkamer_temperatuur', 'ha_dev_thermo', 'Temperatuur'),
    sensor('sensor.woonkamer_vochtigheid', 'ha_dev_thermo', 'Luchtvochtigheid'),
    sensor('sensor.p1_energy_import', 'ha_dev_p1', 'Energie import'),
    sensor('sensor.p1_energy_export', 'ha_dev_p1', 'Energie export'),
    sensor('sensor.p1_power', 'ha_dev_p1', 'Vermogen'),
    sensor('sensor.pv_energy', 'ha_dev_pv', 'Opbrengst'),
    sensor('sensor.wasmachine_energy', 'ha_dev_plug', 'Energie'),
  ];
  const classes: Record<string, { dc: string; sc: string; unit: string; value: string }> = {
    'sensor.woonkamer_temperatuur': { dc: 'temperature', sc: 'measurement', unit: '°C', value: '20.5' },
    'sensor.woonkamer_vochtigheid': { dc: 'humidity', sc: 'measurement', unit: '%', value: '48' },
    'sensor.p1_energy_import': { dc: 'energy', sc: 'total_increasing', unit: 'kWh', value: '1000.0' },
    'sensor.p1_energy_export': { dc: 'energy', sc: 'total_increasing', unit: 'kWh', value: '200.0' },
    'sensor.p1_power': { dc: 'power', sc: 'measurement', unit: 'W', value: '450' },
    'sensor.pv_energy': { dc: 'energy', sc: 'total_increasing', unit: 'kWh', value: '3000.0' },
    'sensor.wasmachine_energy': { dc: 'energy', sc: 'total_increasing', unit: 'Wh', value: '52000' },
  };
  const extendedEntities: Record<string, RawHaExtendedEntity> = {};
  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number; c: { id: string } }> = {};
  for (const e of entities) {
    const eid = String(e.entity_id);
    const cls = classes[eid];
    if (!cls) continue;
    extendedEntities[eid] = {
      id: e.id,
      entity_id: eid,
      original_device_class: cls.dc,
      capabilities: { state_class: cls.sc },
    };
    states[eid] = {
      s: cls.value,
      a: {
        friendly_name: String(e.name),
        device_class: cls.dc,
        state_class: cls.sc,
        unit_of_measurement: cls.unit,
      },
      lc: Math.floor(Date.now() / 1000) - 60,
      c: { id: `ctx_${eid}` },
    };
  }

  const statistics: Record<string, FakeStatistic> = {
    'sensor.p1_energy_import': totalStatistic('kWh', 'energy', 1, 900),
    'sensor.p1_energy_export': totalStatistic('kWh', 'energy', 0.5, 300),
    'sensor.pv_energy': totalStatistic('kWh', 'energy', 0.3, 2500),
    // A statistic without a unit class (an older or external one): Home Assistant answers in its own unit.
    'sensor.old_wasmachine_energy': totalStatistic('Wh', null, 250, 40_000),
    // Older Home Assistant: `has_mean`.
    'sensor.p1_power': {
      meta: {
        display_unit_of_measurement: 'W',
        has_mean: true,
        has_sum: false,
        name: null,
        source: 'recorder',
        statistics_unit_of_measurement: 'W',
        unit_class: 'power',
      },
      unit: 'W',
      unitClass: 'power',
      row: () => ({ mean: 450, min: 120, max: 2200 }),
    },
    // Newer Home Assistant: `mean_type`, kept in Fahrenheit.
    'sensor.woonkamer_temperatuur': {
      meta: {
        display_unit_of_measurement: '°F',
        mean_type: 1,
        has_sum: false,
        name: null,
        source: 'recorder',
        statistics_unit_of_measurement: '°F',
        unit_class: 'temperature',
      },
      unit: '°F',
      unitClass: 'temperature',
      row: () => ({ mean: 68, min: 66.2, max: 69.8 }),
    },
  };

  function statsReply(m: Record<string, unknown>): Record<string, unknown[]> {
    const startMs = Date.parse(String(m.start_time));
    const endMs = typeof m.end_time === 'string' ? Date.parse(m.end_time) : Number.POSITIVE_INFINITY;
    const ids = Array.isArray(m.statistic_ids) ? (m.statistic_ids as string[]) : [];
    const period = String(m.period);
    const types = new Set(
      Array.isArray(m.types) ? (m.types as string[]) : ['change', 'max', 'mean', 'min', 'state', 'sum'],
    );
    const units = (m.units as Record<string, string> | undefined) ?? null;
    statsRequests.push({ statisticIds: ids, period, startMs, endMs, types: [...types], units });

    const result: Record<string, unknown[]> = {};
    for (const sid of ids) {
      const st = statistics[sid];
      if (!st) continue;
      const to = (st.unitClass && units?.[st.unitClass]) || st.unit;
      const pick = (r: StatRow): Record<string, number> => {
        const out: Record<string, number> = {};
        for (const k of ['mean', 'min', 'max', 'sum', 'state', 'change'] as const) {
          const v = r[k];
          if (types.has(k) && v !== undefined) out[k] = convertForFake(v, st.unit, to);
        }
        return out;
      };
      const rows: Record<string, unknown>[] = [];
      const months = new Set<number>();
      for (let i = 0; i < HA_HOURS; i++) {
        const s = HA_FIRST_HOUR_MS + i * HOUR;
        if (s < startMs || s >= endMs) continue;
        if (period === 'hour') {
          rows.push({ start: s, end: s + HOUR, ...pick(st.row(i)) });
        } else if (period === 'month') {
          const d = new Date(s);
          const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
          if (months.has(monthStart)) continue;
          months.add(monthStart);
          rows.push({
            start: monthStart,
            end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
            ...pick(st.row(i)),
          });
        }
      }
      // Home Assistant leaves out a statistic without rows in the period.
      if (rows.length > 0) result[sid] = rows;
    }
    return result;
  }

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

  function pushEntityUpdate(entityId: string, value: string) {
    const prev = states[entityId];
    if (!prev) throw new Error(`no state ${entityId}`);
    const next = { ...prev, s: value, lc: Math.floor(Date.now() / 1000) };
    states[entityId] = next;
    for (const sub of subs.values()) {
      if (sub.ws.readyState !== WebSocket.OPEN || !sub.entityIds.includes(entityId)) continue;
      sub.ws.send(
        JSON.stringify({
          id: sub.id,
          type: 'event',
          event: { c: { [entityId]: { '+': { s: next.s, a: next.a, lc: next.lc, c: next.c } } } },
        }),
      );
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
      const reply = (result: unknown) =>
        ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
      const refuse = (code: string, message: string) =>
        ws.send(JSON.stringify({ id, type: 'result', success: false, error: { code, message } }));
      switch (m.type) {
        case 'config/floor_registry/list':
          return reply(floors);
        case 'config/area_registry/list':
          return reply(areas);
        case 'config/device_registry/list':
          return reply(devices);
        case 'config/entity_registry/list':
          return reply(entities);
        case 'config/entity_registry/get_entries': {
          const result: Record<string, RawHaExtendedEntity | null> = {};
          for (const eid of (m.entity_ids as string[]) ?? []) {
            const base = entities.find((e) => e.entity_id === eid);
            result[eid] = base ? { ...base, ...(extendedEntities[eid] ?? {}) } : null;
          }
          return reply(result);
        }
        case 'get_states':
          return reply(buildFullStates());
        case 'get_config':
          return reply({ state: 'RUNNING', unit_system: { temperature: '°C' } });
        case 'subscribe_entities': {
          const entityIds = (m.entity_ids as string[]) ?? [];
          subs.set(id, { id, entityIds, ws });
          reply(null);
          const a: Record<string, unknown> = {};
          for (const eid of entityIds) if (states[eid]) a[eid] = states[eid];
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        case 'subscribe_events':
          return reply(null);
        case 'unsubscribe_events':
          subs.delete(m.subscription as number);
          return reply(null);
        case 'ping':
          ws.send(JSON.stringify({ id, type: 'pong' }));
          return;
        case 'recorder/list_statistic_ids':
          listCalls += 1;
          if (denyStatistics) return refuse('unauthorized', 'Unauthorized');
          return reply(Object.entries(statistics).map(([sid, st]) => ({ statistic_id: sid, ...st.meta })));
        case 'recorder/statistics_during_period': {
          if (dropNextStatsCalls > 0) {
            // Home Assistant goes away in the middle of a read.
            dropNextStatsCalls -= 1;
            droppedStatsCalls += 1;
            ws.terminate();
            return;
          }
          const result = statsReply(m);
          statsInFlight += 1;
          maxStatsInFlight = Math.max(maxStatsInFlight, statsInFlight);
          setTimeout(() => {
            statsInFlight -= 1;
            if (ws.readyState === WebSocket.OPEN) reply(result);
          }, 3);
          return;
        }
        default:
          return refuse('unknown_command', 'Unknown command.');
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    statsRequests,
    pushEntityUpdate,
    get listCalls() {
      return listCalls;
    },
    get droppedStatsCalls() {
      return droppedStatsCalls;
    },
    get maxStatsInFlight() {
      return maxStatsInFlight;
    },
    setDenyStatistics(v: boolean) {
      denyStatistics = v;
    },
    dropNextStatsCalls(n: number) {
      dropNextStatsCalls = n;
    },
    async close() {
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The runtime with House on the fake Home Assistant
// ---------------------------------------------------------------------------------------------------------------

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;
let fakeHa: Awaited<ReturnType<typeof startFakeHa>>;
let haConnId = '';

beforeAll(async () => {
  fakeHa = await startFakeHa();
  mara = await m.enroll(IDS.mara);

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
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);
  setHouseServiceForTest(m.t.services, new HouseService(m.t.services, { debounceMs: 20 }));
  bindHouseService(m.t.services);
  setHistoryImportOptionsForTest(m.t.services, { pageSpanMs: 3 * DAY, retryFirstMs: 20 });

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Home Assistant',
    fields: { url: `http://10.100.0.10:${fakeHa.port}` },
    secret: 'fake-token',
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
): Promise<T> {
  const ans = await client.request(op, input);
  if (ans.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  return ans.output as T;
}

function errorCodeOf(ans: { t: string; code?: string; details?: unknown }): string | undefined {
  return (ans.details as Record<string, unknown> | undefined)?.code as string | undefined;
}

async function addMember(handle: string): Promise<{ principalId: string; accountId: string }> {
  const accountId = newId('account');
  const principalId = newId('principal');
  const now = new Date();
  await m.t.services.db.insert(accounts).values({
    id: accountId,
    email: `${handle}@example.com`,
    name: 'Robin Member',
    createdAt: now,
    emailVerifiedAt: now,
  });
  await m.t.services.db.insert(principals).values({
    id: principalId,
    burrowId: TEST_BURROW_ID,
    kind: 'person',
    name: 'Robin Member',
    handle,
    publicKey: `ed25519:${handle}_key`,
    fingerprint: `fp_${handle}`,
    secretKeyEnc: `enc:${handle}_secret`,
    createdAt: now,
    accountId,
    initials: 'RM',
    tone: 'sage',
    memberAccess: 'talk',
  });
  return { principalId, accountId };
}

describe('House history, energy and the Home Assistant statistics import', () => {
  let houseId = '';
  let haSourceId = '';
  const caps: Record<string, string> = {};
  const devices: Record<string, string> = {};

  const capRows = (capabilityId: string, from: number, to: number) =>
    m.t.services.db
      .select()
      .from(houseHistoryHourly)
      .where(
        and(
          eq(houseHistoryHourly.capabilityId, capabilityId),
          gte(houseHistoryHourly.bucketStart, new Date(from)),
          lt(houseHistoryHourly.bucketStart, new Date(to)),
        ),
      )
      .orderBy(asc(houseHistoryHourly.bucketStart));

  it('sets up House on the fake Home Assistant and subscribes every reading with a number and a unit', async () => {
    const owner = await m.client(mara);
    const setup = await okResult<{ houseId: string; sources: { id: string; engine: string }[] }>(
      owner,
      'house.setup',
      { params: B, body: { name: 'Thuis', connectionIds: [haConnId] } },
    );
    houseId = setup.houseId;
    haSourceId = setup.sources.find((s) => s.engine === 'homeassistant')?.id ?? '';
    expect(haSourceId).not.toBe('');

    const rows = await m.t.services.db
      .select({
        id: houseCapabilities.id,
        entityId: houseCapabilities.entityId,
        deviceId: houseCapabilities.deviceId,
      })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, houseId));
    for (const r of rows) if (r.entityId) caps[r.entityId] = r.id;
    const devRows = await m.t.services.db
      .select({ id: houseDevices.id, name: houseDevices.name })
      .from(houseDevices)
      .where(eq(houseDevices.houseId, houseId));
    for (const d of devRows) devices[d.name] = d.id;
    for (const eid of [
      'sensor.woonkamer_temperatuur',
      'sensor.p1_energy_import',
      'sensor.p1_power',
      'sensor.pv_energy',
      'sensor.wasmachine_energy',
    ]) {
      expect(caps[eid], eid).toBeDefined();
    }
    for (const name of ['Thermometer', 'Slimme meter', 'Omvormer', 'Wasmachine']) {
      expect(devices[name], name).toBeDefined();
    }

    // Energy meters are in no room: they still get live states, so their history keeps going.
    const svc = houseServiceFor(m.t.services);
    await waitFor(() => svc.ha.health(haSourceId)?.answering === true);
    const p1 = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, caps['sensor.p1_energy_import'] ?? ''));
    const cap = p1[0];
    if (!cap) throw new Error('no p1 capability');
    await waitFor(
      () =>
        svc.ha.stateOf(haSourceId, {
          externalId: cap.externalId,
          entityId: cap.entityId,
          kind: cap.kind,
          meta: cap.meta,
        }) !== null,
    );
  });

  async function liveValue(entityId: string): Promise<unknown> {
    const [cap] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, caps[entityId] ?? ''));
    if (!cap) return null;
    return houseServiceFor(m.t.services).ha.stateOf(haSourceId, {
      externalId: cap.externalId,
      entityId: cap.entityId,
      kind: cap.kind,
      meta: cap.meta,
    })?.state;
  }

  async function pushAndSettle(entityId: string, value: string, read: (state: unknown) => boolean) {
    fakeHa.pushEntityUpdate(entityId, value);
    await waitFor(async () => read(await liveValue(entityId)));
  }

  it('records live readings into 5-minute and hourly rows, in canonical units, and a restart keeps counting', async () => {
    const svc = houseServiceFor(m.t.services);
    const recorder = houseHistoryRecorderFor(m.t.services);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const importCap = caps['sensor.p1_energy_import'] ?? '';
    const plugCap = caps['sensor.wasmachine_energy'] ?? '';

    // Every reading's first value is the baseline a counter counts from.
    recorder.recordSourceStates(haSourceId, svc.ha);
    await recorder.tick();

    const asJson = (s: unknown) => JSON.stringify(s);
    await pushAndSettle('sensor.woonkamer_temperatuur', '21.5', (s) => asJson(s).includes('21.5'));
    await pushAndSettle('sensor.p1_energy_import', '1000.5', (s) => asJson(s).includes('1000.5'));
    // The plug reports watt-hours; history keeps kilowatt-hours.
    await pushAndSettle(
      'sensor.wasmachine_energy',
      '52250',
      (s) => asJson(s).includes('0.25') || asJson(s).includes('52.25'),
    );
    await recorder.tick();
    await pushAndSettle('sensor.p1_energy_import', '1001.25', (s) => asJson(s).includes('1001.25'));
    await recorder.tick();

    const [newestTemp] = await m.t.services.db
      .select()
      .from(houseHistoryShort)
      .where(eq(houseHistoryShort.capabilityId, tempCap))
      .orderBy(asc(houseHistoryShort.bucketStart))
      .then((rows) => rows.slice(-1));
    expect(newestTemp?.unit).toBe('°C');
    expect(newestTemp?.statKind).toBe('measurement');
    expect(newestTemp?.state).toBe(21.5);
    expect(newestTemp?.max).toBe(21.5);

    const sumChange = async (capabilityId: string) => {
      const rows = await capRows(capabilityId, NOW_HOUR_MS - HOUR, NOW_HOUR_MS + 2 * HOUR);
      return rows.reduce((acc, r) => acc + (r.change ?? 0), 0);
    };
    expect(await sumChange(importCap)).toBeCloseTo(1.25, 6);
    const plugRows = await capRows(plugCap, NOW_HOUR_MS - HOUR, NOW_HOUR_MS + 2 * HOUR);
    expect(plugRows.at(-1)?.unit).toBe('kWh');
    expect(await sumChange(plugCap)).toBeCloseTo(0.25, 6);

    // A restart: the old recorder writes what it holds and stops; the meter moves while nobody records; the new
    // recorder reads its baseline back from the stored rows, so the kilowatt-hours in between still count.
    await recorder.close();
    await pushAndSettle('sensor.p1_energy_import', '1002', (s) => asJson(s).includes('1002'));
    const restarted = new HouseHistoryRecorder(m.t.services);
    try {
      restarted.recordSourceStates(haSourceId, svc.ha);
      await restarted.tick();
      expect(await sumChange(importCap)).toBeCloseTo(2, 6);
      const [newest] = (await capRows(importCap, NOW_HOUR_MS - HOUR, NOW_HOUR_MS + 2 * HOUR)).slice(-1);
      expect(newest?.state).toBe(1002);
    } finally {
      await restarted.close();
    }
  });

  it('weights an hour by how long each value held, merges flushes, writes a busy sensor once per bucket and prunes old 5-minute rows', async () => {
    const rec = new HouseHistoryRecorder(m.t.services);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const powerCap = caps['sensor.p1_power'] ?? '';
    const temp = (value: number, atMs: number) =>
      rec.recordSample({ houseId, capabilityId: tempCap, statKind: 'measurement', unit: '°C', value, atMs });
    try {
      // 20 °C for 45 minutes, then 24 °C for 15: the hour's mean is 21, not the readings' 22. Two flushes merge.
      const h = NOW_HOUR_MS - 30 * HOUR;
      temp(20, h);
      temp(24, h + 45 * MIN);
      await rec.flush();
      temp(24, h + 60 * MIN);
      await rec.flush();

      const [hour] = await capRows(tempCap, h, h + HOUR);
      expect(hour?.mean).toBeCloseTo(21, 9);
      expect(hour?.min).toBe(20);
      expect(hour?.max).toBe(24);
      expect(hour?.coveredMs).toBe(HOUR);
      expect(hour?.origin).toBe('whombat');
      const short = await m.t.services.db
        .select()
        .from(houseHistoryShort)
        .where(
          and(
            eq(houseHistoryShort.capabilityId, tempCap),
            gte(houseHistoryShort.bucketStart, new Date(h)),
            lt(houseHistoryShort.bucketStart, new Date(h + HOUR)),
          ),
        )
        .orderBy(asc(houseHistoryShort.bucketStart));
      expect(short).toHaveLength(12);
      expect(short[0]?.mean).toBe(20);
      expect(short[9]?.mean).toBe(24);
      expect(short.every((r) => r.coveredMs === 5 * MIN)).toBe(true);

      // A sensor that changes every second for an hour still makes twelve 5-minute rows and one hourly row.
      const p = NOW_HOUR_MS - 50 * HOUR;
      for (let s = 0; s < 3600; s++) {
        rec.recordSample({
          houseId,
          capabilityId: powerCap,
          statKind: 'measurement',
          unit: 'W',
          value: s % 2 === 0 ? 400 : 600,
          atMs: p + s * 1000,
        });
      }
      expect(rec.pendingCount).toBe(13);
      expect(await rec.flush()).toBe(13);
      const [busy] = await capRows(powerCap, p, p + HOUR);
      expect(busy?.samples).toBe(3600);
      expect(busy?.mean).toBeCloseTo(500, 0);
      expect(busy?.min).toBe(400);
      expect(busy?.max).toBe(600);

      // Five-minute rows are kept ten days; hourly rows for good.
      const old = NOW_HOUR_MS - 11 * DAY;
      const oldRec = new HouseHistoryRecorder(m.t.services);
      for (const at of [old, old + 10 * MIN]) {
        oldRec.recordSample({
          houseId,
          capabilityId: tempCap,
          statKind: 'measurement',
          unit: '°C',
          value: 18,
          atMs: at,
        });
      }
      await oldRec.close();
      const pruned = await rec.pruneShortHistory();
      expect(pruned).toBeGreaterThanOrEqual(2);
      const leftShort = await m.t.services.db
        .select()
        .from(houseHistoryShort)
        .where(lt(houseHistoryShort.bucketStart, new Date(NOW_HOUR_MS - 10 * DAY)));
      expect(leftShort).toHaveLength(0);
      expect(await capRows(tempCap, old - HOUR, old + HOUR)).toHaveLength(1);
    } finally {
      await rec.close();
    }
  });

  it('pages a capability’s history under the reply limit, rolls days up in the house’s time zone and hides it from older apps', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_HISTORY_MINOR - 1 });
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';

    // A thousand stored hours, long ago.
    const start = NOW_HOUR_MS - 9600 * HOUR;
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      houseId,
      capabilityId: tempCap,
      bucketStart: new Date(start + i * HOUR),
      statKind: 'measurement' as const,
      unit: '°C',
      mean: 20,
      min: 19,
      max: i === 500 ? 30 : 21,
      sum: null,
      state: 20,
      change: null,
      samples: 12,
      coveredMs: HOUR,
      origin: 'whombat' as const,
      updatedAt: new Date(),
    }));
    for (let i = 0; i < rows.length; i += 250) {
      await m.t.services.db.insert(houseHistoryHourly).values(rows.slice(i, i + 250));
    }
    const range = {
      range: 'custom',
      from: new Date(start).toISOString(),
      to: new Date(start + 1000 * HOUR).toISOString(),
    };

    const starts: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const ans = await owner.request('house.history', {
        params: { ...B, capabilityId: tempCap },
        query: { ...range, resolution: '1h', limit: 400, ...(cursor ? { cursor } : {}) },
      });
      if (ans.t !== 'result') throw new Error(JSON.stringify(ans));
      expect(Buffer.byteLength(JSON.stringify(ans.output))).toBeLessThan(SESSION_MAX_RESULT_BYTES);
      const page = ans.output as HouseCapabilityHistoryResponse;
      expect(page.resolution).toBe('1h');
      expect(page.unit).toBe('°C');
      if (pages === 0) {
        // A full page of 400 hours is too big for one reply: it stops early and says where to go on.
        expect(page.points.length).toBeLessThan(400);
        expect(page.nextCursor).not.toBeNull();
      }
      starts.push(...page.points.map((p) => p.start));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(starts).toHaveLength(1000);
    expect(new Set(starts).size).toBe(1000);
    expect([...starts].sort()).toEqual(starts);

    const daily = await okResult<HouseCapabilityHistoryResponse>(owner, 'house.history', {
      params: { ...B, capabilityId: tempCap },
      query: { ...range, resolution: '1d', limit: 400 },
    });
    expect(daily.resolution).toBe('1d');
    expect(daily.points.length).toBeGreaterThanOrEqual(42);
    expect(daily.points.length).toBeLessThanOrEqual(43);
    expect(daily.points.reduce((acc, p) => acc + p.samples, 0)).toBe(12_000);
    expect(Math.max(...daily.points.map((p) => p.max ?? 0))).toBe(30);
    expect(daily.points.every((p) => p.mean !== null && Math.abs(p.mean - 20) < 1e-9)).toBe(true);
    // A day starts at the house's own midnight.
    for (const p of daily.points) expect(wallHourOf(Date.parse(p.start))).toBe(0);

    // The last day holds the live readings at five minutes.
    const recent = await okResult<HouseCapabilityHistoryResponse>(owner, 'house.history', {
      params: { ...B, capabilityId: tempCap },
      query: { range: '24h' },
    });
    expect(recent.resolution).toBe('5m');
    expect(recent.points.at(-1)?.state).toBe(21.5);

    const bad = await owner.request('house.history', {
      params: { ...B, capabilityId: tempCap },
      query: { range: 'custom', from: range.to, to: range.from },
    });
    expect(bad.t).toBe('error');
    if (bad.t === 'error') expect(errorCodeOf(bad)).toBe('invalid_range');

    for (const [op, input] of [
      ['house.history', { params: { ...B, capabilityId: tempCap }, query: {} }],
      ['house.energy', { params: B, query: {} }],
      ['house.history.imports', { params: B, query: {} }],
    ] as const) {
      const ans = await older.request(op, input);
      expect(ans.t).toBe('error');
      if (ans.t === 'error') expect(ans.code).toBe('not_found');
    }
  });

  /** Day D's meters, every 15 minutes: grid 0.1 kWh per step all day, export 11–13, sun 10–14, the washer 18–20. */
  async function recordDayD(): Promise<void> {
    const rec = new HouseHistoryRecorder(m.t.services);
    try {
      const counters: Record<string, { value: number; step: (localHour: number) => number }> = {
        'sensor.p1_energy_import': { value: 1000, step: () => 0.1 },
        'sensor.p1_energy_export': { value: 200, step: (hr) => (hr >= 11 && hr < 13 ? 0.1 : 0) },
        'sensor.pv_energy': { value: 3000, step: (hr) => (hr >= 10 && hr < 14 ? 0.2 : 0) },
        'sensor.wasmachine_energy': { value: 52, step: (hr) => (hr >= 18 && hr < 20 ? 0.025 : 0) },
      };
      for (let t = D.startMs; t < D.endMs; t += 15 * MIN) {
        const localHour = wallHourOf(t);
        for (const [eid, c] of Object.entries(counters)) {
          if (t > D.startMs) c.value += c.step(localHour);
          rec.recordSample({
            houseId,
            capabilityId: caps[eid] ?? '',
            statKind: 'total',
            unit: 'kWh',
            value: c.value,
            atMs: t,
          });
        }
      }
      await rec.flush();
    } finally {
      await rec.close();
    }
  }

  function expectDayD(day: HouseEnergyResponse, flow: boolean) {
    expect(day.date).toBe(D_KEY);
    expect(day.timeZone).toBe(TEST_TZ);
    expect(day.bucketResolution).toBe('hour');
    expect(day.buckets).toHaveLength(D_HOURS);
    const washer = day.devices.find((d) => d.deviceId === devices.Wasmachine);
    expect(washer?.energyKwh).toBeCloseTo(0.2, 6);
    expect(day.hasHouseFlow).toBe(flow);
    if (!flow) {
      expect(day.totals.gridInKwh).toBeNull();
      expect(day.totals.solarKwh).toBeNull();
      expect(day.buckets.every((b) => b.gridInKwh === null)).toBe(true);
      return;
    }
    expect(day.totals.gridInKwh).toBeCloseTo(D_GRID_IN, 6);
    expect(day.totals.gridOutKwh).toBeCloseTo(0.8, 6);
    expect(day.totals.solarKwh).toBeCloseTo(3.2, 6);
    expect(day.totals.homeKwh).toBeCloseTo(D_HOME, 6);
    const noon = day.buckets.find((b) => b.labelKey.endsWith('T11'));
    expect(noon?.solarKwh).toBeCloseTo(0.8, 6);
    expect(noon?.gridOutKwh).toBeCloseTo(0.4, 6);
  }

  it('adds up the energy of a local day, week and month from the hourly rows', async () => {
    await recordDayD();
    const owner = await m.client(mara);

    const day = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
      params: B,
      query: { period: 'day', date: D_KEY },
    });
    expectDayD(day, true);

    const week = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
      params: B,
      query: { period: 'week', date: D_KEY },
    });
    expect(week.bucketResolution).toBe('day');
    expect(week.buckets).toHaveLength(7);
    const dInWeek = week.buckets.find((b) => b.labelKey === D_KEY);
    expect(dInWeek?.gridInKwh).toBeCloseTo(D_GRID_IN, 6);
    expect(dInWeek?.solarKwh).toBeCloseTo(3.2, 6);

    const month = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
      params: B,
      query: { period: 'month', date: D_KEY },
    });
    expect(month.bucketResolution).toBe('day');
    expect(month.buckets.find((b) => b.labelKey === D_KEY)?.gridOutKwh).toBeCloseTo(0.8, 6);

    const year = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
      params: B,
      query: { period: 'year', date: D_KEY },
    });
    expect(year.bucketResolution).toBe('month');
    expect(year.buckets).toHaveLength(12);
    expect(year.buckets.find((b) => b.labelKey === D_KEY.slice(0, 7))?.solarKwh).toBeGreaterThanOrEqual(3.2);
  });

  it('shows members the history of what House shows them, and the house’s grid and sun only with technical', async () => {
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const powerCap = caps['sensor.p1_power'] ?? '';
    const { principalId, accountId } = await addMember('robin-history');
    const member = await m.client(await m.enroll(principalId));
    const setPermissions = async (permissions: HouseMemberPermissions) => {
      await m.t.services.db
        .insert(housePermissions)
        .values({ houseId, principalId, permissions, defaultForYou: [], updatedAt: new Date() })
        .onConflictDoUpdate({
          target: [housePermissions.houseId, housePermissions.principalId],
          set: { permissions, updatedAt: new Date() },
        });
    };
    const none = { see: false, use: false, doors: false, cameras: false, alerts: false, technical: false };
    try {
      // Without `see` nothing of House exists for them.
      await setPermissions(none);
      for (const [op, input] of [
        ['house.history', { params: { ...B, capabilityId: tempCap }, query: {} }],
        ['house.energy', { params: B, query: { period: 'day', date: D_KEY } }],
      ] as const) {
        const ans = await member.request(op, input);
        expect(ans.t).toBe('error');
        if (ans.t === 'error') expect(ans.code).toBe('not_found');
      }

      // With `see`: the living room's thermometer, not the meter cupboard's power (in no room: the owner's).
      await setPermissions({ ...none, see: true });
      const temp = await okResult<HouseCapabilityHistoryResponse>(member, 'house.history', {
        params: { ...B, capabilityId: tempCap },
        query: { range: '24h' },
      });
      expect(temp.points.length).toBeGreaterThan(0);
      const power = await member.request('house.history', {
        params: { ...B, capabilityId: powerCap },
        query: {},
      });
      expect(power.t).toBe('error');
      if (power.t === 'error') expect(power.code).toBe('not_found');
      expectDayD(
        await okResult<HouseEnergyResponse>(member, 'house.energy', {
          params: B,
          query: { period: 'day', date: D_KEY },
        }),
        false,
      );

      // With `technical` too: the grid, the sun and the home's use.
      await setPermissions({ ...none, see: true, technical: true });
      expectDayD(
        await okResult<HouseEnergyResponse>(member, 'house.energy', {
          params: B,
          query: { period: 'day', date: D_KEY },
        }),
        true,
      );

      // Importing and listing imports are the owner's: members don't even have the ops.
      for (const [op, input] of [
        ['house.history.import', { params: B, body: { deviceId: devices.Thermometer } }],
        ['house.history.imports', { params: B, query: {} }],
      ] as const) {
        const ans = await member.request(op, input);
        expect(ans.t).toBe('error');
        if (ans.t === 'error') expect(ans.code).toBe('unknown_op');
      }
    } finally {
      member.close();
      await m.t.services.db.delete(principals).where(eq(principals.id, principalId));
      await m.t.services.db.delete(accounts).where(eq(accounts.id, accountId));
    }
  });

  /** Hours Whombat recorded itself inside Home Assistant's ten days: the import leaves them as they are. */
  async function ownHours(capabilityId: string): Promise<number> {
    const rows = await capRows(capabilityId, HA_FIRST_HOUR_MS, HA_FIRST_HOUR_MS + HA_HOURS * HOUR);
    return rows.filter((r) => r.origin === 'whombat').length;
  }

  async function jobRow(id: string) {
    const [row] = await m.t.services.db
      .select()
      .from(houseHistoryImports)
      .where(eq(houseHistoryImports.id, id));
    if (!row) throw new Error(`no import ${id}`);
    return row;
  }

  it('imports Home Assistant’s hours in pages, converted, keeping Whombat’s own hours, one job at a time, and carries on after a stop', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_HISTORY_MINOR - 1 });
    const importCap = caps['sensor.p1_energy_import'] ?? '';
    const exportCap = caps['sensor.p1_energy_export'] ?? '';
    const powerCap = caps['sensor.p1_power'] ?? '';
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const ownBefore = {
      import: await ownHours(importCap),
      export: await ownHours(exportCap),
      power: await ownHours(powerCap),
      temp: await ownHours(tempCap),
    };
    expect(ownBefore.import).toBe(D_HOURS);
    expect(ownBefore.power).toBeGreaterThanOrEqual(1);
    expect(ownBefore.temp).toBeGreaterThanOrEqual(1);

    const olderAsk = await older.request('house.history.import', {
      params: B,
      body: { deviceId: devices['Slimme meter'] },
    });
    expect(olderAsk.t).toBe('error');
    if (olderAsk.t === 'error') expect(olderAsk.code).toBe('not_found');

    // Stop the workers once the meter's first page with hours is written, as a restart would.
    let stoppedAt: { jobId: string; pageEndMs: number } | null = null;
    setHistoryImportOptionsForTest(m.t.services, {
      onAfterPage: ({ jobId, pageEndMs }) => {
        if (!stoppedAt && pageEndMs > HA_FIRST_HOUR_MS) {
          stoppedAt = { jobId, pageEndMs };
          closeHistoryImportWorkers(m.t.services);
        }
      },
    });
    const requestsBefore = fakeHa.statsRequests.length;
    const meterJob = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
      params: B,
      body: { deviceId: devices['Slimme meter'] },
    });
    expect(meterJob.sensorCount).toBe(3);
    await waitFor(() => stoppedAt !== null);
    await waitForHistoryImportsForTest(m.t.services, haSourceId);

    const stopped = await jobRow(meterJob.id);
    expect(stopped.state).toBe('running');
    expect(stopped.importedHours).toBeGreaterThan(0);
    expect(stopped.importedHours).toBeLessThan(HA_HOURS);

    // Asked while stopped: the thermometer waits behind the meter on the same Home Assistant.
    const thermoJob = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
      params: B,
      body: { deviceId: devices.Thermometer },
    });
    expect(thermoJob.state).toBe('pending');
    expect(thermoJob.sensorCount).toBe(2);

    // The start carries on from the checkpoints.
    setHistoryImportOptionsForTest(m.t.services, { onAfterPage: null });
    expect(await resumePendingHistoryImports(m.t.services)).toBe(1);
    await waitFor(async () => (await jobRow(thermoJob.id)).state === 'done', 10_000);
    expect((await jobRow(meterJob.id)).state).toBe('done');
    expect(fakeHa.maxStatsInFlight).toBe(1);

    // No hourly page was read twice: the meter carried on after the stop.
    const pagesFor = (sid: string) =>
      fakeHa.statsRequests
        .slice(requestsBefore)
        .filter((r) => r.period === 'hour' && r.statisticIds.includes(sid))
        .map((r) => r.startMs);
    const importPages = pagesFor('sensor.p1_energy_import');
    expect(new Set(importPages).size).toBe(importPages.length);
    expect([...importPages].sort((a, b) => a - b)).toEqual(importPages);
    // Every read asked for the units Whombat keeps.
    const unitsFor = (sid: string) =>
      fakeHa.statsRequests.slice(requestsBefore).find((r) => r.statisticIds.includes(sid))?.units;
    expect(unitsFor('sensor.p1_energy_import')).toEqual({ energy: 'kWh' });
    expect(unitsFor('sensor.p1_power')).toEqual({ power: 'W' });
    expect(unitsFor('sensor.woonkamer_temperatuur')).toEqual({ temperature: '°C' });

    const meterDone = await jobRow(meterJob.id);
    const byCap = new Map(meterDone.mappings.map((mp) => [mp.capabilityId, mp]));
    expect(byCap.get(importCap)?.skippedOverlapHours).toBe(ownBefore.import);
    expect(byCap.get(importCap)?.importedHours).toBe(HA_HOURS - ownBefore.import);
    expect(byCap.get(exportCap)?.importedHours).toBe(HA_HOURS - ownBefore.export);
    expect(byCap.get(powerCap)?.importedHours).toBe(HA_HOURS - ownBefore.power);
    expect(meterDone.importedHours).toBe(
      3 * HA_HOURS - ownBefore.import - ownBefore.export - ownBefore.power,
    );

    // Whombat's own hours of day D stayed its own; Home Assistant's day before came in.
    const dRows = await capRows(importCap, D.startMs, D.endMs);
    expect(dRows.every((r) => r.origin === 'whombat')).toBe(true);
    const prevRows = await capRows(importCap, PREV.startMs, PREV.endMs);
    expect(prevRows).toHaveLength((PREV.endMs - PREV.startMs) / HOUR);
    expect(prevRows.every((r) => r.origin === 'ha_import' && r.change === 1 && r.unit === 'kWh')).toBe(true);
    expect(prevRows.every((r) => r.samples === 0)).toBe(true);

    // Fahrenheit came in as Celsius; a sensor Home Assistant has no statistics for is named.
    const thermoDone = await jobRow(thermoJob.id);
    expect(thermoDone.importedHours).toBe(HA_HOURS - ownBefore.temp);
    const [importedTemp] = await capRows(tempCap, NOW_HOUR_MS - 100 * HOUR, NOW_HOUR_MS - 99 * HOUR);
    expect(importedTemp?.origin).toBe('ha_import');
    expect(importedTemp?.unit).toBe('°C');
    expect(importedTemp?.mean).toBeCloseTo(20, 9);
    expect(importedTemp?.min).toBeCloseTo(19, 9);
    expect(importedTemp?.max).toBeCloseTo(21, 9);
    const imports = await okResult<{ imports: HouseHistoryImportJobView[] }>(owner, 'house.history.imports', {
      params: B,
      query: { deviceId: devices.Thermometer },
    });
    expect(imports.imports[0]?.sensorErrors).toEqual([
      { capabilityId: caps['sensor.woonkamer_vochtigheid'], error: 'not_found' },
    ]);

    // A day of each: Home Assistant's day before, Whombat's day D.
    const daily = await okResult<HouseCapabilityHistoryResponse>(owner, 'house.history', {
      params: { ...B, capabilityId: importCap },
      query: {
        range: 'custom',
        from: new Date(PREV.startMs).toISOString(),
        to: new Date(D.endMs).toISOString(),
        resolution: '1d',
      },
    });
    expect(daily.points.map((p) => p.origin)).toEqual(['ha_import', 'whombat']);
    expect(daily.points[0]?.change).toBeCloseTo((PREV.endMs - PREV.startMs) / HOUR, 6);
    expect(daily.points[1]?.change).toBeCloseTo(D_GRID_IN, 6);
  });

  it('brings a moved device’s history from its old Home Assistant sensor, in kilowatt-hours, after Home Assistant went away once', async () => {
    const plugCap = caps['sensor.wasmachine_energy'] ?? '';
    const own = await ownHours(plugCap);
    fakeHa.dropNextStatsCalls(1);
    const dropsBefore = fakeHa.droppedStatsCalls;

    const job = await houseServiceFor(m.t.services).onDeviceMoved({
      deviceId: devices.Wasmachine ?? '',
      haEntityIds: ['sensor.old_wasmachine_energy'],
    });
    expect(job?.state).toBe('pending');
    const jobId = job?.id ?? '';
    await waitFor(async () => (await jobRow(jobId)).state === 'done', 10_000);
    expect(fakeHa.droppedStatsCalls).toBe(dropsBefore + 1);

    const done = await jobRow(jobId);
    expect(done.attempts).toBe(0);
    expect(done.errorCode).toBeNull();
    expect(done.mappings).toHaveLength(1);
    expect(done.mappings[0]?.haEntityId).toBe('sensor.old_wasmachine_energy');
    expect(done.mappings[0]?.haUnit).toBe('Wh');
    expect(done.importedHours).toBe(HA_HOURS - own);

    const prevRows = await capRows(plugCap, PREV.startMs, PREV.endMs);
    expect(prevRows.every((r) => r.origin === 'ha_import' && r.unit === 'kWh')).toBe(true);
    expect(prevRows.every((r) => r.change !== null && Math.abs(r.change - 0.25) < 1e-9)).toBe(true);
  });

  it('ends an import Home Assistant refuses, says why, and carries on when asked again', async () => {
    const owner = await m.client(mara);
    const pvCap = caps['sensor.pv_energy'] ?? '';
    const own = await ownHours(pvCap);
    fakeHa.setDenyStatistics(true);
    const first = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
      params: B,
      body: { deviceId: devices.Omvormer },
    });
    await waitFor(async () => (await jobRow(first.id)).state === 'failed');
    const listed = await okResult<{ imports: HouseHistoryImportJobView[] }>(owner, 'house.history.imports', {
      params: B,
      query: { deviceId: devices.Omvormer },
    });
    expect(listed.imports[0]?.id).toBe(first.id);
    expect(listed.imports[0]?.errorCode).toBe('access_denied');

    fakeHa.setDenyStatistics(false);
    const again = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
      params: B,
      body: { deviceId: devices.Omvormer },
    });
    expect(again.id).toBe(first.id);
    await waitFor(async () => (await jobRow(first.id)).state === 'done');
    expect((await jobRow(first.id)).importedHours).toBe(HA_HOURS - own);
  });

  it('counts the imported hours in the energy figures and keeps day D as Whombat recorded it', async () => {
    const owner = await m.client(mara);
    expectDayD(
      await okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: D_KEY },
      }),
      true,
    );
    const hours = (PREV.endMs - PREV.startMs) / HOUR;
    const prev = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
      params: B,
      query: { period: 'day', date: PREV_KEY },
    });
    expect(prev.totals.gridInKwh).toBeCloseTo(hours * 1, 6);
    expect(prev.totals.gridOutKwh).toBeCloseTo(hours * 0.5, 6);
    expect(prev.totals.solarKwh).toBeCloseTo(hours * 0.3, 6);
    expect(prev.devices.find((d) => d.deviceId === devices.Wasmachine)?.energyKwh).toBeCloseTo(
      hours * 0.25,
      6,
    );
  });
});
