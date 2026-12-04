/**
 * Postgres integration tests for House history, energy and the Home Assistant statistics import.
 *
 * Needs Postgres: the history tables and their merging upserts (migration `0094_house_history`), a recorder restart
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
import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  accounts,
  houseCapabilities,
  houseDevices,
  houseHistoryForget,
  houseHistoryHourly,
  houseHistoryImports,
  houseHistoryShort,
  housePermissions,
  houseSources,
  principals,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID, TEST_TZ } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import type { HouseEngine } from './engine';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity, RawHaFullState } from './ha-mapper';
import {
  closeHistoryImportWorkers,
  reopenHistoryImportWorkers,
  resumePendingHistoryImports,
  setHistoryImportOptionsForTest,
  waitForHistoryImportsForTest,
} from './history-import';
import { HISTORY_DELETE_BATCH, HouseHistoryRecorder, houseHistoryRecorderFor } from './history-recorder';
import {
  type CounterBaselineRow,
  counterBaselinesStatement,
  hourlyWithLiveRows,
  newestCounterBaseline,
} from './history-sql';
import { bindHouseService, closeHouseService, syncHouseSource } from './index';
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
  /** When it arrived (to see the pause between pages). */
  at: number;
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
  /** Home Assistant's energy setup (`energy/get_prefs`); null: none set up. */
  let energyPrefs: unknown = null;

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
    // A diagnostic, and a reading Home Assistant keeps no statistics for: House keeps no history of either.
    { ...sensor('sensor.thermo_batterij', 'ha_dev_thermo', 'Batterij'), entity_category: 'diagnostic' },
    sensor('sensor.p1_spanning', 'ha_dev_p1', 'Spanning'),
  ];
  const classes: Record<string, { dc: string; sc: string | null; unit: string; value: string }> = {
    'sensor.woonkamer_temperatuur': { dc: 'temperature', sc: 'measurement', unit: '°C', value: '20.5' },
    'sensor.woonkamer_vochtigheid': { dc: 'humidity', sc: 'measurement', unit: '%', value: '48' },
    'sensor.p1_energy_import': { dc: 'energy', sc: 'total_increasing', unit: 'kWh', value: '1000.0' },
    'sensor.p1_energy_export': { dc: 'energy', sc: 'total_increasing', unit: 'kWh', value: '200.0' },
    'sensor.p1_power': { dc: 'power', sc: 'measurement', unit: 'W', value: '450' },
    'sensor.pv_energy': { dc: 'energy', sc: 'total_increasing', unit: 'kWh', value: '3000.0' },
    'sensor.wasmachine_energy': { dc: 'energy', sc: 'total_increasing', unit: 'Wh', value: '52000' },
    'sensor.thermo_batterij': { dc: 'battery', sc: 'measurement', unit: '%', value: '80' },
    'sensor.p1_spanning': { dc: 'voltage', sc: null, unit: 'V', value: '230' },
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
      capabilities: cls.sc ? { state_class: cls.sc } : {},
    };
    states[eid] = {
      s: cls.value,
      a: {
        friendly_name: String(e.name),
        device_class: cls.dc,
        ...(cls.sc ? { state_class: cls.sc } : {}),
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
    // An old smart meter with six counters, each counting its own amount an hour.
    'sensor.oude_meter_energie_tarief_1': totalStatistic('kWh', 'energy', 0.11, 100),
    'sensor.oude_meter_energy_tariff_2': totalStatistic('kWh', 'energy', 0.12, 200),
    'sensor.oude_meter_teruglevering_tarief_1': totalStatistic('kWh', 'energy', 0.13, 300),
    'sensor.oude_meter_teruglevering_tarief_2': totalStatistic('kWh', 'energy', 0.14, 400),
    'sensor.oude_meter_energie_totaal': totalStatistic('kWh', 'energy', 0.23, 500),
    'sensor.oude_meter_teruglevering_totaal': totalStatistic('kWh', 'energy', 0.27, 600),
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
    statsRequests.push({
      at: Date.now(),
      statisticIds: ids,
      period,
      startMs,
      endMs,
      types: [...types],
      units,
    });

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
        case 'energy/get_prefs':
          if (!energyPrefs) return refuse('not_found', 'No prefs');
          return reply(energyPrefs);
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
    setEnergyPrefs(v: unknown) {
      energyPrefs = v;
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
  setHistoryImportOptionsForTest(m.t.services, { pageSpanMs: 3 * DAY, pagePauseMs: 0, retryFirstMs: 20 });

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

  /** A capability's hours as House reads them: the stored ones, and an hour not written yet made from its 5-minute rows. */
  const capRows = async (capabilityId: string, from: number, to: number) => {
    const rows = await m.t.services.db.execute<Record<string, unknown>>(sql`
      SELECT (extract(epoch FROM r.bucket_start) * 1000)::float8 AS start_ms, r.stat_kind, r.unit, r.mean, r.min,
             r.max, r.sum, r.state, r.change, r.samples, r.covered_ms, r.origin
        FROM ${hourlyWithLiveRows([capabilityId], new Date(from), new Date(to), new Date(from))} r
       ORDER BY r.bucket_start`);
    const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return [...rows].map((r) => ({
      bucketStart: new Date(Number(r.start_ms)),
      statKind: String(r.stat_kind),
      unit: String(r.unit),
      mean: num(r.mean),
      min: num(r.min),
      max: num(r.max),
      sum: num(r.sum),
      state: num(r.state),
      change: num(r.change),
      samples: Number(r.samples),
      coveredMs: Number(r.covered_ms),
      origin: String(r.origin),
    }));
  };

  /** Only the hourly rows written to the database. */
  const storedRows = (capabilityId: string, from: number, to: number) =>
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
    // The hour that isn't over has 5-minute rows only; its hourly row is written once it is.
    expect(await storedRows(importCap, NOW_HOUR_MS, NOW_HOUR_MS + HOUR)).toHaveLength(0);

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

  it('keeps history only of what Home Assistant keeps statistics for, and a history-only reading sends no live update', async () => {
    const svc = houseServiceFor(m.t.services);
    const batteryCap = caps['sensor.thermo_batterij'] ?? '';
    const voltageCap = caps['sensor.p1_spanning'] ?? '';
    const humidityCap = caps['sensor.woonkamer_vochtigheid'] ?? '';
    expect(batteryCap).not.toBe('');
    expect(voltageCap).not.toBe('');

    // An engine with a reading for all three: only the humidity, which has a state class, keeps history.
    const withReadings = new Set([
      'sensor.thermo_batterij',
      'sensor.p1_spanning',
      'sensor.woonkamer_vochtigheid',
    ]);
    const engine = {
      stateOf: (_sourceId: string, cap: { entityId: string | null }) =>
        cap.entityId && withReadings.has(cap.entityId)
          ? { state: { available: true, stale: false, value: 7 } }
          : null,
    } as unknown as HouseEngine;
    const rec = new HouseHistoryRecorder(m.t.services);
    try {
      rec.recordSourceStates(haSourceId, engine);
      await waitFor(() => rec.pendingCount > 0);
      await rec.flush();
    } finally {
      await rec.close();
    }
    const shortOf = (capabilityId: string) =>
      m.t.services.db
        .select()
        .from(houseHistoryShort)
        .where(eq(houseHistoryShort.capabilityId, capabilityId));
    expect(await shortOf(batteryCap)).toHaveLength(0);
    expect(await shortOf(voltageCap)).toHaveLength(0);
    expect((await shortOf(humidityCap)).length).toBeGreaterThan(0);

    // The washer's meter is followed for its history only (nobody has the kitchen open): its change is recorded and
    // sends nobody a live update; the living room's temperature, which House shows, does.
    const recorder = houseHistoryRecorderFor(m.t.services);
    const seen: string[] = [];
    const record = recorder.recordSourceStates.bind(recorder);
    recorder.recordSourceStates = (sourceId, eng, changedIds) => {
      seen.push(...(changedIds ?? []));
      record(sourceId, eng, changedIds);
    };
    let updates = 0;
    const schedule = svc.scheduleUpdate.bind(svc);
    svc.scheduleUpdate = (burrowId: string) => {
      updates += 1;
      schedule(burrowId);
    };
    try {
      fakeHa.pushEntityUpdate('sensor.wasmachine_energy', '52260');
      await waitFor(() => seen.includes('sensor.wasmachine_energy'));
      expect(updates).toBe(0);
      fakeHa.pushEntityUpdate('sensor.woonkamer_temperatuur', '21.5');
      await waitFor(() => seen.includes('sensor.woonkamer_temperatuur'));
      expect(updates).toBeGreaterThan(0);
    } finally {
      recorder.recordSourceStates = record;
      svc.scheduleUpdate = schedule;
    }
  });

  it('still sends a live update for a history-only reading in a room someone has open', async () => {
    const svc = houseServiceFor(m.t.services);
    const plugCap = caps['sensor.wasmachine_energy'] ?? '';
    const [capRow] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, plugCap));
    const [dev] = await m.t.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.id, capRow?.deviceId ?? ''));
    expect(dev?.roomId).toBeTruthy();
    // Someone opens the kitchen after House worked out which readings are history-only.
    await svc.setWatch('history-session', TEST_BURROW_ID, dev?.roomId ?? null);
    const recorder = houseHistoryRecorderFor(m.t.services);
    const seen: string[] = [];
    const record = recorder.recordSourceStates.bind(recorder);
    recorder.recordSourceStates = (sourceId, eng, changedIds) => {
      seen.push(...(changedIds ?? []));
      record(sourceId, eng, changedIds);
    };
    let updates = 0;
    const schedule = svc.scheduleUpdate.bind(svc);
    svc.scheduleUpdate = (burrowId: string) => {
      updates += 1;
      schedule(burrowId);
    };
    try {
      updates = 0;
      fakeHa.pushEntityUpdate('sensor.wasmachine_energy', '52400');
      // The update is scheduled in the same callback that records the reading.
      await waitFor(() => seen.includes('sensor.wasmachine_energy'));
      expect(updates).toBeGreaterThan(0);
    } finally {
      recorder.recordSourceStates = record;
      svc.scheduleUpdate = schedule;
      await svc.setWatch('history-session', TEST_BURROW_ID, null);
    }
  });

  it('weights an hour by how long each value held, merges flushes, writes a busy sensor once per bucket and prunes old 5-minute rows', async () => {
    const rec = new HouseHistoryRecorder(m.t.services);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const powerCap = caps['sensor.p1_power'] ?? '';
    const temp = (value: number, atMs: number) =>
      rec.recordSample({ capabilityId: tempCap, statKind: 'measurement', unit: '°C', value, atMs });
    try {
      // 20 °C for 45 minutes, then 24 °C for 15: the hour's mean is 21, not the readings' 22. Two flushes merge.
      const h = NOW_HOUR_MS - 30 * HOUR;
      temp(20, h);
      temp(24, h + 45 * MIN);
      await rec.flush();
      temp(24, h + 60 * MIN);
      await rec.flush();

      // The hour is over, so its row was written with the flush.
      const [hour] = await storedRows(tempCap, h, h + HOUR);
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
          capabilityId: powerCap,
          statKind: 'measurement',
          unit: 'W',
          value: s % 2 === 0 ? 400 : 600,
          atMs: p + s * 1000,
        });
      }
      expect(rec.pendingCount).toBe(12);
      // Twelve 5-minute rows and the hour's row.
      expect(await rec.flush()).toBe(13);
      const [busy] = await storedRows(powerCap, p, p + HOUR);
      expect(busy?.samples).toBe(3600);
      expect(busy?.mean).toBeCloseTo(500, 0);
      expect(busy?.min).toBe(400);
      expect(busy?.max).toBe(600);

      // Five-minute rows are kept ten days; hourly rows for good.
      const old = NOW_HOUR_MS - 11 * DAY;
      const oldRec = new HouseHistoryRecorder(m.t.services);
      for (const at of [old, old + 10 * MIN]) {
        oldRec.recordSample({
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
      expect(await storedRows(tempCap, old - HOUR, old + HOUR)).toHaveLength(1);
    } finally {
      await rec.close();
    }
  });

  it('records nothing in read-only mode, waits a minute after the database refused a flush, and prunes in batches', async () => {
    const svc = houseServiceFor(m.t.services);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const sample = (value: number, atMs: number) => ({
      capabilityId: tempCap,
      statKind: 'measurement' as const,
      unit: '°C',
      value,
      atMs,
    });

    // Read-only: nothing could ever be written, so nothing is held either.
    const readOnly = new HouseHistoryRecorder({ ...m.t.services, schemaAccess: 'read-only' });
    readOnly.recordSample(sample(19, NOW_HOUR_MS - 70 * HOUR));
    readOnly.recordSourceStates(haSourceId, svc.ha);
    expect(readOnly.pendingCount).toBe(0);
    expect(await readOnly.tick()).toBe(0);
    await readOnly.close();

    // The database refuses a flush: the readings stay, and no flush tries again before the next minute.
    const rec = new HouseHistoryRecorder(m.t.services, { flushIntervalMs: 60_000 });
    const pipeline = m.t.services.pipeline;
    const transact = pipeline.transactAccount;
    let attempts = 0;
    pipeline.transactAccount = (async () => {
      attempts += 1;
      throw new Error('database refused');
    }) as typeof transact;
    try {
      rec.recordSample(sample(19, NOW_HOUR_MS - 70 * HOUR));
      await expect(rec.flush()).rejects.toThrow('database refused');
      expect(await rec.flush()).toBe(0);
      expect(await rec.flush()).toBe(0);
      expect(attempts).toBe(1);
    } finally {
      pipeline.transactAccount = transact;
    }
    expect(rec.pendingCount).toBe(1);
    expect(await rec.flush({ force: true })).toBeGreaterThan(0);
    await rec.close();

    // More old 5-minute rows than one batch: the prune counts them as it deletes, a batch at a time.
    const oldStart = NOW_HOUR_MS - 40 * DAY;
    const count = HISTORY_DELETE_BATCH + 500;
    const rows = Array.from({ length: count }, (_, i) => ({
      ...sample(18, 0),
      bucketStart: new Date(oldStart + i * 5 * MIN),
      mean: 18,
      min: 18,
      max: 18,
      sum: null,
      state: 18,
      change: null,
      samples: 1,
      coveredMs: 5 * MIN,
      updatedAt: new Date(),
    }));
    for (let i = 0; i < rows.length; i += 1000) {
      await m.t.services.db
        .insert(houseHistoryShort)
        .values(rows.slice(i, i + 1000).map(({ atMs: _at, value: _v, ...r }) => r));
    }
    expect(await houseHistoryRecorderFor(m.t.services).pruneShortHistory()).toBeGreaterThanOrEqual(count);
    const left = await m.t.services.db
      .select()
      .from(houseHistoryShort)
      .where(lt(houseHistoryShort.bucketStart, new Date(NOW_HOUR_MS - 10 * DAY)));
    expect(left).toHaveLength(0);
  });

  it('reads each counter’s newest state back from the end of its history, however long that history is', async () => {
    const db = m.t.services.db;
    const id = (name: string) => `hcp_baseline_${name}`;
    const ids = ['long', 'short_newer', 'tie', 'short_measured', 'no_state', 'nothing'].map(id);
    const newest = NOW_HOUR_MS - 10 * HOUR;
    const hour = (
      capabilityId: string,
      at: number,
      extra: Partial<typeof houseHistoryHourly.$inferInsert> = {},
    ) => ({
      capabilityId,
      bucketStart: new Date(at),
      statKind: 'total' as const,
      unit: 'kWh',
      sum: at / HOUR,
      state: 1000 + at / HOUR,
      change: 1,
      samples: 12,
      coveredMs: HOUR,
      origin: 'whombat' as const,
      updatedAt: new Date(),
      ...extra,
    });
    const fiveMinutes = (
      capabilityId: string,
      at: number,
      extra: Partial<typeof houseHistoryShort.$inferInsert> = {},
    ) => ({
      capabilityId,
      bucketStart: new Date(at),
      statKind: 'total' as const,
      unit: 'kWh',
      sum: 7,
      state: 2000,
      change: 0.1,
      samples: 1,
      coveredMs: 5 * MIN,
      updatedAt: new Date(),
      ...extra,
    });
    // Three thousand hours of the first counter, and an imported hour after them that must not count.
    const long = Array.from({ length: 3000 }, (_, i) => hour(id('long'), newest - i * HOUR));
    try {
      for (let i = 0; i < long.length; i += 1000)
        await db.insert(houseHistoryHourly).values(long.slice(i, i + 1000));
      await db
        .insert(houseHistoryHourly)
        .values([
          hour(id('long'), newest + HOUR, { origin: 'ha_import', state: 99_999 }),
          hour(id('short_newer'), newest),
          hour(id('tie'), newest),
          hour(id('short_measured'), newest),
          hour(id('no_state'), newest, { state: null }),
        ]);
      await db
        .insert(houseHistoryShort)
        .values([
          fiveMinutes(id('short_newer'), newest + HOUR + 5 * MIN),
          fiveMinutes(id('tie'), newest, { state: 3000, sum: 9 }),
          fiveMinutes(id('short_measured'), newest + HOUR, { statKind: 'measurement', unit: 'W' }),
        ]);
      await db.execute(sql`ANALYZE house_history_hourly`);
      await db.execute(sql`ANALYZE house_history_short`);

      // The same newest rows as reading every stored row and keeping each capability's newest.
      const rows = [...(await db.execute<CounterBaselineRow>(counterBaselinesStatement(ids)))];
      const byId = new Map(rows.map((r) => [r.capability_id, r]));
      expect(rows).toHaveLength(ids.length);
      for (const [table, prefix, origin] of [
        ['house_history_hourly', 'hourly', sql`AND origin = 'whombat'`],
        ['house_history_short', 'short', sql``],
      ] as const) {
        const every = await db.execute<{
          capability_id: string;
          ms: number;
          stat_kind: string;
          state: number | null;
          sum: number | null;
        }>(sql`
          SELECT DISTINCT ON (capability_id) capability_id, (extract(epoch FROM bucket_start) * 1000)::float8 AS ms,
                 stat_kind, state, sum
            FROM ${sql.raw(table)}
           WHERE capability_id IN (${sql.join(
             ids.map((x) => sql`${x}`),
             sql`, `,
           )}) ${origin}
           ORDER BY capability_id, bucket_start DESC`);
        const expected = new Map([...every].map((r) => [r.capability_id, r]));
        for (const capId of ids) {
          const got = byId.get(capId);
          const want = expected.get(capId);
          expect(got?.[`${prefix}_ms`] ?? null).toBe(want?.ms ?? null);
          expect(got?.[`${prefix}_kind`] ?? null).toBe(want?.stat_kind ?? null);
          expect(got?.[`${prefix}_state`] ?? null).toBe(want?.state ?? null);
          expect(got?.[`${prefix}_sum`] ?? null).toBe(want?.sum ?? null);
        }
      }
      expect(byId.get(id('long'))?.hourly_state).toBe(1000 + newest / HOUR);
      expect(byId.get(id('nothing'))?.hourly_ms).toBeNull();

      // Each counter's rows are read from the end of the key index: a couple of rows, not its three thousand hours.
      const [plan] = await db.execute<{ 'QUERY PLAN': unknown }>(
        sql`EXPLAIN (ANALYZE, FORMAT JSON) ${counterBaselinesStatement(ids)}`,
      );
      let hourlyRowsRead = 0;
      const walk = (node: Record<string, unknown>) => {
        if (node['Relation Name'] === 'house_history_hourly') {
          const loops = Number(node['Actual Loops'] ?? 1);
          hourlyRowsRead +=
            (Number(node['Actual Rows'] ?? 0) + Number(node['Rows Removed by Filter'] ?? 0)) * loops;
        }
        for (const child of (node.Plans as Record<string, unknown>[] | undefined) ?? []) walk(child);
      };
      const raw = plan?.['QUERY PLAN'];
      const tree = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { Plan: Record<string, unknown> }[];
      walk(tree[0]?.Plan ?? {});
      expect(hourlyRowsRead).toBeGreaterThan(0);
      expect(hourlyRowsRead).toBeLessThanOrEqual(3 * ids.length);

      // What a start takes as each counter's baseline: the newest row, the 5-minute one on a tie, never an
      // imported hour or a row of another kind.
      const baseline = (name: string) => {
        const row = byId.get(id(name));
        return row ? newestCounterBaseline(row) : undefined;
      };
      expect(baseline('long')).toEqual({ state: 1000 + newest / HOUR, sum: newest / HOUR });
      expect(baseline('short_newer')).toEqual({ state: 2000, sum: 7 });
      expect(baseline('tie')).toEqual({ state: 3000, sum: 9 });
      expect(baseline('short_measured')).toEqual({ state: 1000 + newest / HOUR, sum: newest / HOUR });
      expect(baseline('no_state')).toBeNull();
      expect(baseline('nothing')).toBeNull();
    } finally {
      await db.delete(houseHistoryHourly).where(inArray(houseHistoryHourly.capabilityId, ids));
      await db.delete(houseHistoryShort).where(inArray(houseHistoryShort.capabilityId, ids));
    }
  });

  it('pages a capability’s history under the reply limit, rolls days up in the house’s time zone and hides it from older apps', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_HISTORY_MINOR - 1 });
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';

    // A thousand stored hours, long ago.
    const start = NOW_HOUR_MS - 9600 * HOUR;
    const rows = Array.from({ length: 1000 }, (_, i) => ({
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

  it('shows 24 hours, 30 days and a year up to now, with figures over the whole range', async () => {
    const owner = await m.client(mara);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';

    // Sixty quiet hours a week back, and a warm hour two hours ago: more than a page of 50, the warm hour on the
    // last page.
    const quiet = Array.from({ length: 60 }, (_, i) => NOW_HOUR_MS - (170 - i) * HOUR);
    await m.t.services.db.insert(houseHistoryHourly).values(
      [...quiet, NOW_HOUR_MS - 2 * HOUR].map((at, i) => ({
        capabilityId: tempCap,
        bucketStart: new Date(at),
        statKind: 'measurement' as const,
        unit: '°C',
        mean: i === quiet.length ? 30 : 20,
        min: 20,
        max: i === quiet.length ? 35 : 21,
        sum: null,
        state: 20,
        change: null,
        samples: 12,
        coveredMs: HOUR,
        origin: 'whombat' as const,
        updatedAt: new Date(),
      })),
    );
    const rec = new HouseHistoryRecorder(m.t.services);
    const nowMs = Date.now();
    try {
      rec.recordSample({
        capabilityId: tempCap,
        statKind: 'measurement',
        unit: '°C',
        value: 21.5,
        atMs: nowMs,
      });
      await rec.flush();
    } finally {
      await rec.close();
    }

    const readAll = async (range: string) => {
      const pages: HouseCapabilityHistoryResponse[] = [];
      let cursor: string | null = null;
      do {
        const page: HouseCapabilityHistoryResponse = await okResult<HouseCapabilityHistoryResponse>(
          owner,
          'house.history',
          {
            params: { ...B, capabilityId: tempCap },
            query: { range, limit: 50, ...(cursor ? { cursor } : {}) },
          },
        );
        pages.push(page);
        cursor = page.nextCursor;
      } while (cursor && pages.length < 30);
      return { first: pages[0], points: pages.flatMap((p) => p.points), pages: pages.length };
    };

    const day = await readAll('24h');
    expect(day.first?.resolution).toBe('5m');
    expect(day.points.at(-1)?.start).toBe(new Date(Math.floor(nowMs / (5 * MIN)) * 5 * MIN).toISOString());

    const month = await readAll('30d');
    expect(month.first?.resolution).toBe('1h');
    expect(month.pages).toBeGreaterThan(1);
    expect(month.points.at(-1)?.start).toBe(new Date(Math.floor(nowMs / HOUR) * HOUR).toISOString());
    // The first page's figures are the whole range's: the warm hour is on the last page.
    expect(month.first?.points.some((p) => p.max === 35)).toBe(false);
    expect(month.first?.summary.max).toBe(35);
    expect(month.first?.summary.pointCount).toBe(month.points.length);

    const year = await readAll('1y');
    expect(year.first?.resolution).toBe('1d');
    expect(year.points.at(-1)?.start).toBe(
      new Date(localDay(localDateKeyInZone(new Date(nowMs), TEST_TZ)).startMs).toISOString(),
    );
    expect(year.first?.summary.max).toBe(35);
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

  /** A device with capabilities of its own on the Home Assistant source, made for one test and removed after it. */
  async function addTestDevice(
    name: string,
    capabilities: { name: string; externalId: string; kind: string; meta: Record<string, unknown> }[],
  ): Promise<{ deviceId: string; capIds: string[] }> {
    const now = new Date();
    const deviceId = newId('houseDevice');
    await m.t.services.db.insert(houseDevices).values({
      id: deviceId,
      houseId,
      sourceId: haSourceId,
      engine: 'homeassistant',
      placement: 'technical',
      name,
      externalId: `test:${deviceId}`,
      createdAt: now,
      updatedAt: now,
    });
    const capIds: string[] = [];
    for (const [i, c] of capabilities.entries()) {
      const id = newId('houseCapability');
      capIds.push(id);
      await m.t.services.db.insert(houseCapabilities).values({
        id,
        houseId,
        deviceId,
        sourceId: haSourceId,
        kind: c.kind as typeof houseCapabilities.$inferInsert.kind,
        name: c.name,
        externalId: c.externalId,
        meta: c.meta as typeof houseCapabilities.$inferInsert.meta,
        position: i,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { deviceId, capIds };
  }

  /** Removes a test device; housekeeping then deletes its history. */
  async function removeTestDevice(deviceId: string, capIds: readonly string[]): Promise<void> {
    await m.t.services.db.delete(houseDevices).where(eq(houseDevices.id, deviceId));
    await houseHistoryRecorderFor(m.t.services).forgetRemovedHistory();
    const left = await m.t.services.db
      .select({ id: houseHistoryHourly.capabilityId })
      .from(houseHistoryHourly)
      .where(inArray(houseHistoryHourly.capabilityId, [...capIds]));
    expect(left).toHaveLength(0);
  }

  it('counts a Victron power reading by the time it covered, not as a whole hour', async () => {
    const owner = await m.client(mara);
    const { deviceId, capIds } = await addTestDevice('Batterij', [
      {
        name: 'Vermogen',
        externalId: 'victron:flow:battery',
        kind: 'sensor',
        meta: { deviceClass: 'power', unit: 'W', stateClass: 'measurement' },
      },
    ]);
    const capId = capIds[0] ?? '';
    // Six days back at two in the afternoon: 2 kW charging from 14:10 to 14:20, nothing recorded for the rest.
    const eKey = localDateKeyInZone(new Date(NOW_HOUR_MS - 6 * DAY), TEST_TZ);
    const e = localDay(eKey);
    let two = e.startMs;
    while (wallHourOf(two) !== 14) two += HOUR;
    await m.t.services.db.insert(houseHistoryHourly).values({
      capabilityId: capId,
      bucketStart: new Date(two),
      statKind: 'measurement',
      unit: 'W',
      mean: 2000,
      min: 2000,
      max: 2000,
      sum: null,
      state: 2000,
      change: null,
      samples: 2,
      coveredMs: 10 * MIN,
      origin: 'whombat',
      updatedAt: new Date(),
    });
    try {
      const day = await okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: eKey },
      });
      // 2 kW for ten minutes is a third of a kilowatt-hour (figures come rounded to watt-hours), not the hour's 2.
      expect(day.totals.batteryInKwh).toBeCloseTo(0.333, 6);
      expect(day.buckets.find((b) => b.labelKey.endsWith('T14'))?.batteryInKwh).toBeCloseTo(0.333, 6);
    } finally {
      await removeTestDevice(deviceId, capIds);
    }
  });

  it('seeds Whombat’s energy picks once from Home Assistant’s energy setup, keeps them when cleared, and guesses after reset', async () => {
    const owner = await m.client(mara);
    const dayD = () =>
      okResult<HouseEnergyResponse>(owner, 'house.energy', {
        params: B,
        query: { period: 'day', date: D_KEY },
      });
    const storedPrefs = async () => {
      const [src] = await m.t.services.db
        .select({ energyPrefs: houseSources.energyPrefs })
        .from(houseSources)
        .where(eq(houseSources.id, haSourceId));
      return src?.energyPrefs ?? null;
    };

    // Home Assistant's setup has the grid's import and the sun, and no export: the export meter isn't the grid's.
    fakeHa.setEnergyPrefs({
      energy_sources: [
        { type: 'grid', flow_from: [{ stat_energy_from: 'sensor.p1_energy_import' }], flow_to: [] },
        { type: 'solar', stat_energy_from: 'sensor.pv_energy' },
      ],
      device_consumption: [],
    });
    try {
      await syncHouseSource(m.t.services, haSourceId);
      expect((await storedPrefs())?.gridIn).toEqual(['sensor.p1_energy_import']);
      const withPrefs = await dayD();
      expect(withPrefs.totals.gridInKwh).toBeCloseTo(D_GRID_IN, 6);
      expect(withPrefs.totals.solarKwh).toBeCloseTo(3.2, 6);
      expect(withPrefs.totals.gridOutKwh).toBeNull();
      // It names no devices, so the washer is still found by its name.
      expect(withPrefs.devices.find((d) => d.deviceId === devices.Wasmachine)?.energyKwh).toBeCloseTo(0.2, 6);

      // Clearing Home Assistant's energy setup keeps Whombat's seeded picks until the owner resets them.
      fakeHa.setEnergyPrefs(null);
      await syncHouseSource(m.t.services, haSourceId);
      expect(await storedPrefs()).toBeNull();
      const keptAfterClear = await dayD();
      expect(keptAfterClear.totals.gridOutKwh).toBeNull();
    } finally {
      fakeHa.setEnergyPrefs(null);
      await syncHouseSource(m.t.services, haSourceId);
      await okResult(owner, 'house.energy.picks.set', { params: B, body: { reset: true } });
    }
    expect(await storedPrefs()).toBeNull();
    expectDayD(await dayD(), true);
  });

  it('keeps history and energy for whoever House is open to: the owner, and members by their House permissions', async () => {
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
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
    const historyOf = (capabilityId: string) =>
      member.request('house.history', { params: { ...B, capabilityId }, query: {} });
    const energyOfD = () =>
      member.request('house.energy', { params: B, query: { period: 'day', date: D_KEY } });
    try {
      // Without `see` House answers "not found", and so does its history.
      await setPermissions(none);
      for (const ans of [await historyOf(tempCap), await energyOfD()]) {
        expect(ans.t).toBe('error');
        if (ans.t === 'error') expect(ans.code).toBe('not_found');
      }

      // With `see` a member reads the history of what House shows them, and the devices' energy, but not the house's
      // own flows (the grid, the sun, the battery), which are Technical's.
      await setPermissions({ ...none, see: true });
      const seen = await historyOf(tempCap);
      expect(seen.t).toBe('result');
      if (seen.t === 'result') {
        expect((seen.output as HouseCapabilityHistoryResponse).points.length).toBeGreaterThan(0);
      }
      const seeDay = await energyOfD();
      expect(seeDay.t).toBe('result');
      if (seeDay.t === 'result') expectDayD(seeDay.output as HouseEnergyResponse, false);
      // A capability that isn't there answers like one they may not see.
      const missing = await historyOf(newId('houseCapability'));
      expect(missing.t).toBe('error');
      if (missing.t === 'error') expect(missing.code).toBe('not_found');

      // Technical adds the house's flows.
      await setPermissions({ ...none, see: true, technical: true });
      const techDay = await energyOfD();
      expect(techDay.t).toBe('result');
      if (techDay.t === 'result') expectDayD(techDay.output as HouseEnergyResponse, true);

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
    // Newest page first, back to where Home Assistant's history starts.
    expect([...importPages].sort((a, b) => b - a)).toEqual(importPages);
    // Where it starts is found by reading: one monthly read after the first empty page, not one back to 2000 first.
    const meterReads = fakeHa.statsRequests
      .slice(requestsBefore)
      .filter((r) => r.statisticIds.includes('sensor.p1_energy_import'));
    expect(meterReads[0]?.period).toBe('hour');
    const probes = meterReads.filter((r) => r.period === 'month');
    expect(probes).toHaveLength(1);
    expect(probes[0]?.startMs).toBe(Date.parse('2000-01-01T00:00:00.000Z'));
    expect(probes[0]?.endMs).toBe(Math.min(...importPages) + HOUR);
    expect(meterReads.at(-1)?.period).toBe('month');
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

    // It moved twenty minutes into the hour five hours ago; its old entity's id isn't on the device any more, and
    // the device has one counter, so that one is the match.
    const moveHour = NOW_HOUR_MS - 5 * HOUR;
    const job = await houseServiceFor(m.t.services).onDeviceMoved({
      deviceId: devices.Wasmachine ?? '',
      haEntityIds: ['sensor.old_wasmachine_energy'],
      movedAt: new Date(moveHour + 20 * MIN),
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
    // Every hour before the move's, and the part of the move's hour before the move.
    expect(done.importedHours).toBe(HA_HOURS - 5 - own + 1);
    expect(done.mappings[0]?.moveHourDone).toBe(true);

    const prevRows = await capRows(plugCap, PREV.startMs, PREV.endMs);
    expect(prevRows.every((r) => r.origin === 'ha_import' && r.unit === 'kWh')).toBe(true);
    expect(prevRows.every((r) => r.change !== null && Math.abs(r.change - 0.25) < 1e-9)).toBe(true);
    const [moved] = await capRows(plugCap, moveHour, moveHour + HOUR);
    expect(moved?.origin).toBe('ha_import');
    expect(moved?.change).toBeCloseTo(0.25, 9);
    expect(moved?.coveredMs).toBe(20 * MIN);
    // After the move the device's history is its own: nothing came from Home Assistant.
    const after = await capRows(plugCap, moveHour + HOUR, NOW_HOUR_MS);
    expect(after.filter((r) => r.origin === 'ha_import')).toHaveLength(0);
  });

  it('moves a meter with six counters: only the pairs the move recorded, and the part of the move’s hour before it', async () => {
    const svc = houseServiceFor(m.t.services);
    const [p1] = await m.t.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.id, caps['sensor.p1_energy_import'] ?? ''));
    if (!p1) throw new Error('no p1 capability');
    const names = [
      'Energie tarief 1',
      'Energie tarief 2',
      'Teruglevering tarief 1',
      'Teruglevering tarief 2',
      'Energie totaal',
      'Teruglevering totaal',
    ];
    const { deviceId, capIds } = await addTestDevice(
      'Nieuwe meter',
      names.map((name, i) => ({ name, externalId: `test:meter:${i}`, kind: p1.kind, meta: { ...p1.meta } })),
    );
    const [tariff1, tariff2, back1, back2, total, backTotal] = capIds as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    // It moved 25 minutes into the hour six hours ago and counted 0.4 kWh on tariff 1 in the rest of that hour.
    const moveHour = NOW_HOUR_MS - 6 * HOUR;
    const movedAt = moveHour + 25 * MIN;
    const rec = new HouseHistoryRecorder(m.t.services);
    try {
      for (const [value, atMs] of [
        [500, movedAt + MIN],
        [500.4, movedAt + 30 * MIN],
      ] as const) {
        rec.recordSample({ capabilityId: tariff1, statKind: 'total', unit: 'kWh', value, atMs });
      }
      await rec.flush();
    } finally {
      await rec.close();
    }

    try {
      // The move paired two counters; the four it couldn't pair would each fit four counters, so none is guessed (the
      // first says it counts energy, which all four left do).
      const job = await svc.onDeviceMoved({
        deviceId,
        pairs: [
          { haEntityId: 'sensor.oude_meter_energie_tarief_1', capabilityId: tariff1 },
          { haEntityId: 'sensor.oude_meter_teruglevering_tarief_1', capabilityId: back1 },
        ],
        haEntityIds: [
          'sensor.oude_meter_energy_tariff_2',
          'sensor.oude_meter_teruglevering_tarief_2',
          'sensor.oude_meter_energie_totaal',
          'sensor.oude_meter_teruglevering_totaal',
        ],
        movedAt: new Date(movedAt),
      });
      const jobId = job?.id ?? '';
      await waitFor(async () => (await jobRow(jobId)).state === 'done', 10_000);
      const done = await jobRow(jobId);
      expect(Object.fromEntries(done.mappings.map((mp) => [mp.capabilityId, mp.haEntityId]))).toEqual({
        [tariff1]: 'sensor.oude_meter_energie_tarief_1',
        [back1]: 'sensor.oude_meter_teruglevering_tarief_1',
      });
      for (const capId of [tariff2, back2, total, backTotal]) {
        expect(await capRows(capId, HA_FIRST_HOUR_MS, NOW_HOUR_MS + HOUR)).toHaveLength(0);
      }

      // The hours before the move are Home Assistant's, each counter its own.
      const [before] = await capRows(tariff1, moveHour - HOUR, moveHour);
      expect(before?.origin).toBe('ha_import');
      expect(before?.change).toBeCloseTo(0.11, 9);
      const [backBefore] = await capRows(back1, moveHour - HOUR, moveHour);
      expect(backBefore?.change).toBeCloseTo(0.13, 9);

      // The move's hour: what Home Assistant counted before the move added to what Whombat counted after it.
      const [moved] = await capRows(tariff1, moveHour, moveHour + HOUR);
      expect(moved?.origin).toBe('whombat');
      expect(moved?.change).toBeCloseTo(0.4 + 0.11, 9);
      const [backMoved] = await capRows(back1, moveHour, moveHour + HOUR);
      expect(backMoved?.origin).toBe('ha_import');
      expect(backMoved?.change).toBeCloseTo(0.13, 9);
      expect(backMoved?.coveredMs).toBe(25 * MIN);

      // A later flush of that hour keeps the part before the move.
      const again = new HouseHistoryRecorder(m.t.services);
      try {
        again.recordSample({
          capabilityId: tariff1,
          statKind: 'total',
          unit: 'kWh',
          value: 500.4,
          atMs: movedAt + 34 * MIN,
        });
        await again.flush();
      } finally {
        await again.close();
      }
      const [still] = await capRows(tariff1, moveHour, moveHour + HOUR);
      expect(still?.change).toBeCloseTo(0.4 + 0.11, 9);

      // Nothing after the move's hour came from Home Assistant.
      for (const capId of [tariff1, back1]) {
        const after = await capRows(capId, moveHour + HOUR, NOW_HOUR_MS + HOUR);
        expect(after.filter((r) => r.origin === 'ha_import')).toHaveLength(0);
      }
    } finally {
      await removeTestDevice(deviceId, capIds);
    }
  });

  it('waits for Home Assistant to write the move’s hour, while other imports go on', async () => {
    const owner = await m.client(mara);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    // A move just now: its hour isn't over, so Home Assistant hasn't written it yet.
    const job = await houseServiceFor(m.t.services).onDeviceMoved({
      deviceId: devices.Thermometer ?? '',
      pairs: [{ haEntityId: 'sensor.woonkamer_temperatuur', capabilityId: tempCap }],
      movedAt: new Date(),
    });
    const jobId = job?.id ?? '';
    try {
      await waitFor(async () => (await jobRow(jobId)).notBefore !== null, 10_000);
      const waiting = await jobRow(jobId);
      expect(waiting.state).toBe('pending');
      expect(waiting.notBefore?.getTime()).toBe(NOW_HOUR_MS + HOUR + 10 * MIN);
      expect(waiting.mappings.every((mp) => mp.done && !mp.moveHourDone)).toBe(true);

      // Another device's import on the same Home Assistant runs meanwhile.
      const meter = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
        params: B,
        body: { deviceId: devices['Slimme meter'] },
      });
      await waitFor(async () => (await jobRow(meter.id)).state === 'done', 10_000);
      expect((await jobRow(jobId)).state).toBe('pending');
    } finally {
      await m.t.services.db.delete(houseHistoryImports).where(eq(houseHistoryImports.id, jobId));
    }
  });

  it('gives a move its own import while the owner’s import of the same device waits', async () => {
    const owner = await m.client(mara);
    const svc = houseServiceFor(m.t.services);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const jobIds: string[] = [];
    // It moved a quarter past the hour three hours ago, its thermometer paired with its old sensor.
    const moveHour = NOW_HOUR_MS - 3 * HOUR;
    const move = {
      deviceId: devices.Thermometer ?? '',
      pairs: [{ haEntityId: 'sensor.woonkamer_temperatuur', capabilityId: tempCap }],
      movedAt: new Date(moveHour + 15 * MIN),
    };
    closeHistoryImportWorkers(m.t.services);
    try {
      const ownerJob = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
        params: B,
        body: { deviceId: devices.Thermometer },
      });
      jobIds.push(ownerJob.id);
      expect(ownerJob.state).toBe('pending');

      const moved = await svc.onDeviceMoved(move);
      const movedId = moved?.id ?? '';
      jobIds.push(movedId);
      expect(movedId).not.toBe('');
      expect(movedId).not.toBe(ownerJob.id);
      const waiting = await jobRow(movedId);
      expect(waiting.moveAt?.getTime()).toBe(move.movedAt.getTime());
      expect(waiting.mappings.map((mp) => mp.capabilityId)).toEqual([tempCap]);
      // The same move told twice is still one job.
      expect((await svc.onDeviceMoved(move))?.id).toBe(movedId);

      await resumePendingHistoryImports(m.t.services);
      await waitFor(async () => (await jobRow(movedId)).state === 'done', 10_000);
      await waitFor(async () => (await jobRow(ownerJob.id)).state === 'done', 10_000);
      expect((await jobRow(movedId)).mappings[0]?.moveHourDone).toBe(true);
    } finally {
      reopenHistoryImportWorkers(m.t.services);
      await m.t.services.db.delete(houseHistoryImports).where(inArray(houseHistoryImports.id, jobIds));
    }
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
    // With a pause between pages, as on a real box, so a long import never keeps Home Assistant busy.
    setHistoryImportOptionsForTest(m.t.services, { pagePauseMs: 40 });
    const requestsBefore = fakeHa.statsRequests.length;
    try {
      const again = await okResult<HouseHistoryImportJobView>(owner, 'house.history.import', {
        params: B,
        body: { deviceId: devices.Omvormer },
      });
      expect(again.id).toBe(first.id);
      await waitFor(async () => (await jobRow(first.id)).state === 'done');
    } finally {
      setHistoryImportOptionsForTest(m.t.services, { pagePauseMs: 0 });
    }
    expect((await jobRow(first.id)).importedHours).toBe(HA_HOURS - own);
    const pageTimes = fakeHa.statsRequests
      .slice(requestsBefore)
      .filter((r) => r.period === 'hour' && r.statisticIds.includes('sensor.pv_energy'))
      .map((r) => r.at);
    expect(pageTimes.length).toBeGreaterThan(1);
    for (let i = 1; i < pageTimes.length; i++) {
      expect((pageTimes[i] ?? 0) - (pageTimes[i - 1] ?? 0)).toBeGreaterThanOrEqual(35);
    }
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

  it('lists imports in replies of at most 48 KiB', async () => {
    const owner = await m.client(mara);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    const now = new Date();
    // Thirty finished jobs of a hundred sensors each, every sensor with its reason: far more than one reply holds.
    const ids = Array.from({ length: 30 }, () => newId('houseHistoryImport'));
    await m.t.services.db.insert(houseHistoryImports).values(
      ids.map((id, i) => ({
        id,
        houseId,
        burrowId: TEST_BURROW_ID,
        sourceId: haSourceId,
        deviceId: devices.Thermometer ?? '',
        state: 'done' as const,
        mappings: Array.from({ length: 100 }, (_, k) => ({
          capabilityId: tempCap,
          haEntityId: `sensor.example_${k}`,
          statKind: 'measurement' as const,
          targetUnit: '°C',
          haUnit: null,
          rangeStart: null,
          rangeEnd: null,
          cursorAt: null,
          importedHours: 0,
          skippedOverlapHours: 0,
          done: true,
          error: 'not_found' as const,
        })),
        importedHours: 0,
        skippedOverlapHours: 0,
        attempts: 0,
        errorCode: null,
        errorDetail: null,
        startedAt: now,
        completedAt: now,
        createdAt: new Date(now.getTime() - i * 1000),
        updatedAt: now,
      })),
    );
    try {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: { imports: HouseHistoryImportJobView[]; nextCursor: string | null } = await okResult(
          owner,
          'house.history.imports',
          { params: B, query: { limit: 50, ...(cursor ? { cursor } : {}) } },
        );
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(48 * 1024);
        seen.push(...page.imports.map((j) => j.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < 30);
      expect(pages).toBeGreaterThan(1);
      for (const id of ids) expect(seen).toContain(id);
      expect(new Set(seen).size).toBe(seen.length);
    } finally {
      await m.t.services.db.delete(houseHistoryImports).where(inArray(houseHistoryImports.id, ids));
    }
  });

  it('clears the history of hundreds of removed readings in one housekeeping run', async () => {
    const db = m.t.services.db;
    const ids = Array.from({ length: 450 }, (_, i) => `hcp_forget_${String(i).padStart(4, '0')}`);
    const at = new Date(NOW_HOUR_MS - 48 * HOUR);
    const row = (capabilityId: string) => ({
      capabilityId,
      bucketStart: at,
      statKind: 'measurement' as const,
      unit: '°C',
      mean: 20,
      min: 20,
      max: 20,
      sum: null,
      state: 20,
      change: null,
      samples: 1,
      coveredMs: 5 * MIN,
      updatedAt: new Date(),
    });
    const left = async () => {
      const [h] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(houseHistoryHourly)
        .where(inArray(houseHistoryHourly.capabilityId, ids));
      const [s] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(houseHistoryShort)
        .where(inArray(houseHistoryShort.capabilityId, ids));
      const [f] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(houseHistoryForget)
        .where(inArray(houseHistoryForget.capabilityId, ids));
      return { history: (h?.n ?? 0) + (s?.n ?? 0), marks: f?.n ?? 0 };
    };
    try {
      await db
        .insert(houseHistoryHourly)
        .values(ids.map((id) => ({ ...row(id), origin: 'whombat' as const })));
      await db.insert(houseHistoryShort).values(ids.map(row));
      // Removed two hours ago, past the hour a mark waits after its history is gone.
      await db
        .insert(houseHistoryForget)
        .values(ids.map((capabilityId) => ({ capabilityId, markedAt: new Date(Date.now() - 2 * HOUR) })));
      expect(await left()).toEqual({ history: 900, marks: 450 });

      const deleted = await houseHistoryRecorderFor(m.t.services).forgetRemovedHistory();
      expect(deleted).toBeGreaterThanOrEqual(900);
      expect(await left()).toEqual({ history: 0, marks: 0 });
    } finally {
      await db.delete(houseHistoryHourly).where(inArray(houseHistoryHourly.capabilityId, ids));
      await db.delete(houseHistoryShort).where(inArray(houseHistoryShort.capabilityId, ids));
      await db.delete(houseHistoryForget).where(inArray(houseHistoryForget.capabilityId, ids));
    }
  });

  it('removes the house without deleting its history in the commit, and housekeeping deletes it in batches', async () => {
    const owner = await m.client(mara);
    const tempCap = caps['sensor.woonkamer_temperatuur'] ?? '';
    // Twelve thousand more hours, about a year and a half.
    const start = NOW_HOUR_MS - 30_000 * HOUR;
    for (let i = 0; i < 12_000; i += 1000) {
      await m.t.services.db.insert(houseHistoryHourly).values(
        Array.from({ length: 1000 }, (_, k) => ({
          capabilityId: tempCap,
          bucketStart: new Date(start + (i + k) * HOUR),
          statKind: 'measurement' as const,
          unit: '°C',
          mean: 20,
          min: 20,
          max: 20,
          sum: null,
          state: 20,
          change: null,
          samples: 12,
          coveredMs: HOUR,
          origin: 'whombat' as const,
          updatedAt: new Date(),
        })),
      );
    }
    const houseCapIds = (
      await m.t.services.db
        .select({ id: houseCapabilities.id })
        .from(houseCapabilities)
        .where(eq(houseCapabilities.houseId, houseId))
    ).map((c) => c.id);
    const historyOfHouse = async () => {
      const [h] = await m.t.services.db
        .select({ n: sql<number>`count(*)::int` })
        .from(houseHistoryHourly)
        .where(inArray(houseHistoryHourly.capabilityId, houseCapIds));
      const [s] = await m.t.services.db
        .select({ n: sql<number>`count(*)::int` })
        .from(houseHistoryShort)
        .where(inArray(houseHistoryShort.capabilityId, houseCapIds));
      return (h?.n ?? 0) + (s?.n ?? 0);
    };
    expect(await historyOfHouse()).toBeGreaterThan(12_000);

    await okResult(owner, 'house.remove', { params: B, body: { name: 'Thuis' } });

    // The removal only marked its capabilities: their history is still there, waiting for housekeeping.
    expect(await historyOfHouse()).toBeGreaterThan(12_000);
    const marked = await m.t.services.db
      .select({ id: houseHistoryForget.capabilityId })
      .from(houseHistoryForget)
      .where(inArray(houseHistoryForget.capabilityId, Object.values(caps)));
    expect(marked).toHaveLength(Object.values(caps).length);

    const recorder = houseHistoryRecorderFor(m.t.services);
    let deleted = 0;
    for (let run = 0; run < 5; run++) {
      const n = await recorder.forgetRemovedHistory();
      deleted += n;
      if (n === 0) break;
    }
    expect(deleted).toBeGreaterThan(12_000);
    expect(await historyOfHouse()).toBe(0);
  });
});
