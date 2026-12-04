/**
 * History and energy for a made-up house (`@whombat/client/house-history/fake`): the House fixture world answers
 * `house.history`, `house.energy`, `house.history.import` and `house.history.imports` with it when asked to, so the
 * history card, the Energy section and the import status show something in fixture mode and tests. Every figure is
 * made up and repeats day by day; nothing here is a real reading.
 */
import {
  buildEnergyPeriodSpec,
  classifyCapabilityStatKind,
  type HouseCapabilityHistoryResponse,
  type HouseEnergyResponse,
  type HouseHistoryImportJobView,
  type HouseHistoryPoint,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';

/** A reading the fake can draw a history for: what it is, its unit and its value now. */
export interface HistoryFakeReading {
  deviceId: string;
  capabilityId: string;
  name: string;
  kind: string;
  unit: string | null;
  deviceClass: string | null;
  value: number | null;
  /** Comes from Home Assistant, so the owner may bring its history over. */
  fromHomeAssistant: boolean;
}

/** A device the Energy section lists by what it used. */
export interface HistoryFakeEnergyDevice {
  deviceId: string;
  capabilityId: string;
  name: string;
  roomId: string | null;
  roomName: string | null;
  /** What it uses on a typical day, in kWh: its share of the home's day (all of them together less than the home). */
  kwhPerDay: number;
}

export interface HouseHistoryFakeOptions {
  houseId: string;
  sourceId: string;
  timeZone?: string;
  /** The readings the house has now, looked up by capability id. */
  reading(capabilityId: string): HistoryFakeReading | null;
  /** Every reading of a device, for an import of the whole device. */
  readingsOf(deviceId: string): HistoryFakeReading[];
  energyDevices: HistoryFakeEnergyDevice[];
  now?: () => number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** What the made-up home uses on a day, in kWh. */
const DAILY_USE_KWH = 14.2;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function refuse(status: number, code: string, message: string): Response {
  return json({ error: { code, message, details: { code } } }, status);
}

/** A steady wave through the day around `base`, the same every day: warmer in the afternoon, cooler at night. */
function dayWave(atMs: number, base: number, timeZone: string): number {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(atMs)),
  );
  const amp = Math.max(Math.abs(base) * 0.08, 0.6);
  return base + amp * Math.sin(((hour - 9) / 24) * 2 * Math.PI);
}

/** The sun's share of an hour, 0 at night and 1 at midday. */
function sunAt(hour: number): number {
  return hour < 7 || hour > 19 ? 0 : Math.sin(((hour - 7) / 12) * Math.PI);
}

const round = (n: number, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits;

export function createHouseHistoryFake(options: HouseHistoryFakeOptions) {
  const timeZone = options.timeZone ?? 'Europe/Amsterdam';
  const now = options.now ?? (() => Date.now());
  const imports: HouseHistoryImportJobView[] = [];
  let importSeq = 0;

  const hourIn = (atMs: number) =>
    Number(
      new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(
        new Date(atMs),
      ),
    );

  function history(capabilityId: string, url: URL): Response {
    const reading = options.reading(capabilityId);
    if (!reading || reading.value === null) return refuse(404, 'not_found', 'No history for this reading');
    const stat = classifyCapabilityStatKind({
      kind: reading.kind as never,
      meta: {
        deviceClass: reading.deviceClass,
        unit: reading.unit,
        nameKey: null,
        stateClass: null,
      } as never,
    });
    if (!stat) return refuse(404, 'not_found', 'No history for this reading');
    const range = url.searchParams.get('range') ?? '24h';
    const span = range === '7d' ? 7 * DAY : range === '30d' ? 30 * DAY : range === '1y' ? 365 * DAY : DAY;
    const resolution = range === '24h' ? '5m' : range === '1y' ? '1d' : '1h';
    const step = resolution === '5m' ? 5 * 60_000 : resolution === '1h' ? HOUR : DAY;
    const end = Math.floor(now() / step) * step + step;
    const start = end - span;
    const points: HouseCapabilityHistoryResponse['points'] = [];
    let sum = 1_200;
    for (let t = start; t < end; t += step) {
      const point: HouseHistoryPoint = {
        start: new Date(t).toISOString(),
        end: new Date(t + step).toISOString(),
        mean: null,
        min: null,
        max: null,
        sum: null,
        state: null,
        change: null,
        samples: resolution === '5m' ? 5 : 12,
        origin: t < now() - 60 * DAY ? 'ha_import' : 'whombat',
      };
      if (stat.statKind === 'measurement') {
        const mean = dayWave(t + step / 2, reading.value, timeZone);
        const spread = step >= DAY ? Math.max(Math.abs(reading.value) * 0.1, 1) : step >= HOUR ? 0.3 : 0.05;
        point.mean = round(mean);
        point.min = round(mean - spread);
        point.max = round(mean + spread);
        point.state = round(mean);
      } else {
        const perHour = Math.max(Math.abs(reading.value) / 24, 0.05);
        const hours = step / HOUR;
        const change = step >= DAY ? perHour * 24 : perHour * hours * (0.6 + sunAt(hourIn(t)) * 0.8);
        sum += change;
        point.change = round(change);
        point.sum = round(sum);
        point.state = round(sum);
      }
      points.push(point);
    }
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 200) || 200, 400);
    const cursor = url.searchParams.get('cursor');
    const from = cursor ? points.findIndex((p) => p.start === cursor) + 1 : 0;
    const page = points.slice(from, from + limit);
    const more = from + limit < points.length;
    const means = points.map((p) => p.mean).filter((v): v is number => v !== null);
    const changes = points.map((p) => p.change).filter((v): v is number => v !== null);
    const last = points[points.length - 1];
    const body: HouseCapabilityHistoryResponse = {
      houseId: options.houseId,
      deviceId: reading.deviceId,
      capabilityId,
      name: reading.name,
      statKind: stat.statKind,
      unit: reading.unit,
      resolution,
      rangeStart: new Date(start).toISOString(),
      rangeEnd: new Date(end).toISOString(),
      summary: {
        mean: means.length ? round(means.reduce((a, b) => a + b, 0) / means.length) : null,
        min: means.length ? round(Math.min(...points.map((p) => p.min ?? Number.POSITIVE_INFINITY))) : null,
        max: means.length ? round(Math.max(...points.map((p) => p.max ?? Number.NEGATIVE_INFINITY))) : null,
        totalChange: changes.length ? round(changes.reduce((a, b) => a + b, 0)) : null,
        latestState: last?.state ?? null,
        pointCount: points.length,
      },
      points: page,
      nextCursor: more ? (page[page.length - 1]?.start ?? null) : null,
    };
    return json(body);
  }

  function energy(url: URL): Response {
    const period = (url.searchParams.get('period') ?? 'day') as HouseEnergyResponse['period'];
    const spec = buildEnergyPeriodSpec(period, url.searchParams.get('date'), timeZone, new Date(now()));
    if (!spec) return refuse(400, 'invalid_range', 'Not a date');
    const nowMs = now();
    const buckets = spec.buckets.map((b) => {
      // Nothing yet for the part of the period still to come.
      if (b.startMs >= nowMs) {
        return {
          start: new Date(b.startMs).toISOString(),
          end: new Date(b.endMs).toISOString(),
          labelKey: b.labelKey,
          gridInKwh: null,
          gridOutKwh: null,
          solarKwh: null,
          batteryInKwh: null,
          batteryOutKwh: null,
        };
      }
      const hours = (b.endMs - b.startMs) / HOUR;
      let solar = 0;
      let use = 0;
      if (hours <= 1) {
        const h = hourIn(b.startMs);
        solar = 2.2 * sunAt(h);
        use = h < 7 ? 0.35 : h < 17 ? 0.5 : h < 22 ? 1.1 : 0.45;
      } else {
        solar = 9.4 * (hours / 24) * (period === 'year' ? 0.85 : 1);
        use = DAILY_USE_KWH * (hours / 24);
      }
      const batteryIn = Math.max(0, Math.min(solar - use, 1.2 * (hours <= 1 ? 1 : hours / 24)));
      const gridOut = Math.max(0, solar - use - batteryIn);
      const batteryOut =
        hours <= 1 ? (hourIn(b.startMs) >= 18 && hourIn(b.startMs) < 22 ? 0.4 : 0) : 1.1 * (hours / 24);
      const gridIn = Math.max(0, use - Math.min(solar, use) - batteryOut);
      return {
        start: new Date(b.startMs).toISOString(),
        end: new Date(b.endMs).toISOString(),
        labelKey: b.labelKey,
        gridInKwh: round(gridIn),
        gridOutKwh: round(gridOut),
        solarKwh: round(solar),
        batteryInKwh: round(batteryIn),
        batteryOutKwh: round(batteryOut),
      };
    });
    const total = (key: 'gridInKwh' | 'gridOutKwh' | 'solarKwh' | 'batteryInKwh' | 'batteryOutKwh') =>
      round(
        buckets.reduce((a, b) => a + (b[key] ?? 0), 0),
        2,
      );
    const gridIn = total('gridInKwh');
    const gridOut = total('gridOutKwh');
    const solar = total('solarKwh');
    const batteryIn = total('batteryInKwh');
    const batteryOut = total('batteryOutKwh');
    const home = round(gridIn + solar + batteryOut - gridOut - batteryIn, 2);
    // Each device takes its share of what the home used, so together they never come to more than the home.
    const typical = options.energyDevices.reduce((a, d) => a + d.kwhPerDay, 0);
    const scale = typical > DAILY_USE_KWH ? DAILY_USE_KWH / typical : 1;
    const devices = options.energyDevices
      .map((d) => {
        const share = (d.kwhPerDay * scale) / DAILY_USE_KWH;
        return {
          deviceId: d.deviceId,
          capabilityId: d.capabilityId,
          name: d.name,
          roomId: d.roomId,
          roomName: d.roomName,
          energyKwh: round(Math.max(0, home) * share, 2),
          sharePct: home > 0 ? Math.round(share * 100) : null,
        };
      })
      .sort((a, b) => b.energyKwh - a.energyKwh);
    const body: HouseEnergyResponse = {
      houseId: options.houseId,
      period: spec.period,
      date: spec.date,
      timeZone: spec.timeZone,
      rangeStart: new Date(spec.rangeStartMs).toISOString(),
      rangeEnd: new Date(spec.rangeEndMs).toISOString(),
      bucketResolution: spec.bucketResolution,
      hasHouseFlow: true,
      totals: {
        gridInKwh: gridIn,
        gridOutKwh: gridOut,
        solarKwh: solar,
        batteryInKwh: batteryIn,
        batteryOutKwh: batteryOut,
        homeKwh: home,
        selfSufficiencyPct:
          home > 0 ? Math.max(0, Math.min(100, Math.round(((home - gridIn) / home) * 100))) : null,
      },
      buckets,
      devices,
      totalDevices: devices.length,
      nextCursor: null,
    };
    return json(body);
  }

  /** An import of a device's Home Assistant history: it waits a moment, then brings a year of hours. */
  function startImport(body: { deviceId?: unknown }): Response {
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
    const sensors = options.readingsOf(deviceId).filter((r) => r.fromHomeAssistant && r.value !== null);
    if (sensors.length === 0) return refuse(404, 'not_found', 'Nothing to bring over');
    const at = new Date(now()).toISOString();
    const job: HouseHistoryImportJobView = {
      id: `hhi_fixture_${++importSeq}` as HouseHistoryImportJobView['id'],
      houseId: options.houseId as HouseHistoryImportJobView['houseId'],
      sourceId: options.sourceId as HouseHistoryImportJobView['sourceId'],
      deviceId: deviceId as HouseHistoryImportJobView['deviceId'],
      state: 'done',
      sensorCount: sensors.length,
      sensorsDone: sensors.length,
      importedHours: 8_760 * sensors.length,
      skippedOverlapHours: 0,
      errorCode: null,
      sensorErrors: [],
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    };
    imports.unshift(job);
    return json(job);
  }

  function listImports(url: URL): Response {
    const deviceId = url.searchParams.get('deviceId');
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 20) || 20, 50);
    const list = imports.filter((j) => !deviceId || j.deviceId === deviceId).slice(0, limit);
    return json({ imports: list, nextCursor: null });
  }

  /** One made-up import already done, so Sources has a status to show. */
  function seedImport(deviceId: string, sensorCount: number, daysAgo: number) {
    const at = new Date(now() - daysAgo * DAY).toISOString();
    imports.push({
      id: `hhi_fixture_seed_${deviceId}` as HouseHistoryImportJobView['id'],
      houseId: options.houseId as HouseHistoryImportJobView['houseId'],
      sourceId: options.sourceId as HouseHistoryImportJobView['sourceId'],
      deviceId: deviceId as HouseHistoryImportJobView['deviceId'],
      state: 'done',
      sensorCount,
      sensorsDone: sensorCount,
      importedHours: 8_760 * sensorCount,
      skippedOverlapHours: 24,
      errorCode: null,
      sensorErrors: [],
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    });
  }

  /** Answers the history routes, or null for anything else. */
  async function handle(
    method: string,
    path: string,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) {
    const h = api.house;
    if (method === 'GET') {
      const one = matchPath(h.history.path, path);
      if (one) return history(one.capabilityId ?? '', url);
      if (matchPath(h.energy.path, path)) return energy(url);
      if (matchPath(h['history.imports'].path, path)) return listImports(url);
    }
    if (method === 'POST' && matchPath(h['history.import'].path, path)) return startImport(await readBody());
    return null;
  }

  return { handle, seedImport };
}

export * from './fixturesEnergyPicks';
