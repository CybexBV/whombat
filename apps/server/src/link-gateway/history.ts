/** Numeric observations for the connection health pass. No phone text, identifiers or action records. */
import {
  LINK_GATEWAY_REPORT,
  type LinkGatewayDiagnostics,
  type LinkGatewayReport,
  type LinkGatewayStatus,
} from '@whombat/core';
import { z } from 'zod';
import { HEALTH_POINT_MS } from '../things/points';
import { onRange, type PageRange, RANGE_MS, type RawPoint } from '../things/series';

type Points = ReadonlyMap<string, readonly RawPoint[]>;

const DAY = RANGE_MS['24h'];
const MAX_GAP = HEALTH_POINT_MS * 1.5;
const MAX_AGE_S = LINK_GATEWAY_REPORT.pollEveryS + LINK_GATEWAY_REPORT.freshS;

function currentReport(status: LinkGatewayStatus | null) {
  if (
    status?.lease.state !== 'active' ||
    status.lease.expires_in_s <= 0 ||
    status.usb.state !== 'ready' ||
    status.phone.state !== 'ready' ||
    status.phone.age_s === undefined ||
    status.phone.age_s > MAX_AGE_S
  )
    return null;
  return status.phone.report ?? null;
}

// The USB service may still have the last Android check from before a restart. Compare both
// clocks before using it, especially before saying user storage was unlocked since this boot.
function currentDiagnostics(status: LinkGatewayStatus | null, report: LinkGatewayReport | null) {
  const adb = status?.adb;
  const d = adb?.diagnostics;
  const uptime = d?.boot?.uptime_s;
  if (!report || !adb?.enabled || adb.state !== 'ready' || uptime === undefined) return null;
  return Math.abs(uptime - report.uptime_s) <= MAX_AGE_S ? d : null;
}

// A manual check can expire before the next health pass. Keep just these readings
// with its signed change, in the same time series as the regular samples.
export const AndroidPoints = z.strictObject({
  cpu_pct: z.number().min(0).max(100).nullable(),
  cpu_temp_c: z.number().min(-50).max(150).nullable(),
  usb_temp_c: z.number().min(-50).max(150).nullable(),
  battery_wear_pct: z.number().min(0).max(100).nullable(),
});
export type AndroidPoints = z.infer<typeof AndroidPoints>;

/** Android can measure more than the manufacturer's design capacity on a new battery. */
export function retainedCapacity(diagnostics: LinkGatewayDiagnostics | null | undefined) {
  const capacity = diagnostics?.system?.battery?.capacity_percent;
  return capacity !== undefined && capacity > 0 && capacity <= 150 ? Math.min(100, capacity) : null;
}

export function androidPoints(diagnostics: LinkGatewayDiagnostics | null | undefined): AndroidPoints {
  const thermal = diagnostics?.hardware?.thermal;
  // A phone's charge level or cycle count alone cannot establish loss of capacity.
  const retainedCapacityPct = retainedCapacity(diagnostics);
  return {
    battery_wear_pct: retainedCapacityPct !== null ? 100 - retainedCapacityPct : null,
    cpu_pct: diagnostics?.system?.cpu?.usage_percent ?? null,
    cpu_temp_c: thermal?.cpu_deci_c === undefined ? null : thermal.cpu_deci_c / 10,
    usb_temp_c: thermal?.usb_port_deci_c === undefined ? null : thermal.usb_port_deci_c / 10,
  };
}

export function linkGatewayPoints(status: LinkGatewayStatus | null) {
  const r = currentReport(status);
  const b = r?.battery;
  const diagnostics = currentDiagnostics(status, r);
  // The box can still tell whether USB has an address when Gateway isn't answering.
  const usb = status?.lease.state === 'active' && status.lease.expires_in_s > 0 ? status.usb : null;
  return {
    battery_pct: b?.percent ?? null,
    battery_temp_c: b ? b.temp_deci_c / 10 : null,
    battery_cycles: b?.cycles ?? diagnostics?.system?.battery?.cycles ?? null,
    battery_charging_pct: !b || b.charge === 'unknown' ? null : b.charge === 'charging' ? 100 : 0,
    battery_fault_pct: !b || b.health === 'unknown' ? null : b.health === 'good' ? 0 : 100,
    ...androidPoints(diagnostics),
    memory_available_mb: r && r.memory.total_mb > 0 ? r.memory.available_mb : null,
    storage_free_mb: r && r.storage.total_mb > 0 ? r.storage.free_mb : null,
    usb_ready_pct: !usb ? null : usb.state === 'ready' ? 100 : 0,
    usb_mbps: usb?.state === 'ready' ? (usb.speed_mbps ?? null) : null,
    // These are used only before hourly averaging. A held charge isn't discharge.
    battery_drain_level: b?.charge === 'unplugged' ? b.percent : null,
    pixel_uptime_s: r?.uptime_s ?? null,
  };
}

const CHARTS = [
  'battery_pct',
  'battery_temp_c',
  'battery_cycles',
  'battery_charging_pct',
  'battery_fault_pct',
  'battery_wear_pct',
  'cpu_pct',
  'cpu_temp_c',
  'usb_temp_c',
  'memory_available_mb',
  'storage_free_mb',
  'usb_ready_pct',
  'usb_mbps',
] as const satisfies readonly (keyof ReturnType<typeof linkGatewayPoints>)[];
type Chart = (typeof CHARTS)[number];

/** For readPointsOver. The checks for a restart, drain and USB drops need the fine readings only. */
export function linkGatewayPointWindows(range: PageRange): Record<string, number> {
  const window = RANGE_MS[range];
  return {
    ...Object.fromEntries(CHARTS.map((key) => [key, window])),
    usb_ready_pct: Math.max(DAY, window),
    battery_drain_level: RANGE_MS['6h'],
    pixel_uptime_s: DAY + MAX_GAP,
  };
}

// readPointsOver gives oldest first and allows 2,000 rows per key for the 30 days kept.
function readings(points: Points, key: keyof ReturnType<typeof linkGatewayPoints>, now: Date, span: number) {
  const end = now.getTime();
  return (points.get(key) ?? []).slice(-2000).filter((p) => {
    const t = p.at.getTime();
    return t >= end - span && t <= end;
  });
}

/** Percent points per hour over the current uninterrupted discharge, after a measurable fall. */
function drainPctPerHour(levels: readonly RawPoint[], now: Date): number | null {
  const end = levels.at(-1);
  if (!end || end.value === null || !Number.isFinite(end.value) || now.getTime() - end.at.getTime() > MAX_GAP)
    return null;
  let start = end;
  for (let i = levels.length - 2; i >= 0; i--) {
    const p = levels[i];
    if (!p || p.value === null || !Number.isFinite(p.value) || start.value === null || p.value < start.value)
      break;
    const gap = start.at.getTime() - p.at.getTime();
    if (gap <= 0 || gap > MAX_GAP) break;
    start = p;
  }
  const elapsed = end.at.getTime() - start.at.getTime();
  if (elapsed < RANGE_MS['1h'] / 2 || start.value === null || start.value - end.value < 2) return null;
  return ((start.value - end.value) * RANGE_MS['1h']) / elapsed;
}

/** Losses of USB network readiness seen between consecutive checks, not guesses about the cable. */
function usbDrops(points: readonly RawPoint[]): number | null {
  let count: number | null = null;
  let last: RawPoint | undefined;
  for (const p of points) {
    if (p.value !== 0 && p.value !== 100) {
      last = undefined;
      continue;
    }
    if (last && p.at > last.at && p.at.getTime() - last.at.getTime() <= MAX_GAP) {
      count ??= 0;
      if (last.value === 100 && p.value === 0) count++;
    }
    last = p;
  }
  return count;
}

// The chart averages its readings. Keep the actual endpoints for the last figure and elapsed time,
// even when two readings fall in one grid interval or on opposite sides of its boundary.
function endpoints(samples: readonly RawPoint[]) {
  const measured = samples.filter((p) => p.value !== null && Number.isFinite(p.value));
  const first = measured[0];
  const last = measured.at(-1);
  if (!first || !last || first.value === null || last.value === null) return null;
  return { first: first.value, last: last.value, elapsedMs: last.at.getTime() - first.at.getTime() };
}

export function linkGatewayHistory(points: Points, now: Date, range: PageRange = '24h') {
  const samples = Object.fromEntries(
    CHARTS.map((key) => [key, readings(points, key, now, RANGE_MS[range])]),
  ) as Record<Chart, RawPoint[]>;
  const { timestamps, values } = onRange(
    CHARTS.map((key) => samples[key]),
    range,
    now,
  );
  return {
    storage: endpoints(samples.storage_free_mb),
    wear: endpoints(samples.battery_wear_pct),
    cycles: endpoints(samples.battery_cycles),
    timestamps,
    values: Object.fromEntries(CHARTS.map((key, index) => [key, values[index]])) as Record<
      Chart,
      (number | null)[]
    >,
    drainPctPerHour: drainPctPerHour(readings(points, 'battery_drain_level', now, RANGE_MS['6h']), now),
    usbDrops: usbDrops(readings(points, 'usb_ready_pct', now, DAY)),
  };
}

export type LinkGatewayHistory = ReturnType<typeof linkGatewayHistory>;

function route(link: LinkGatewayReport['link'], state: LinkGatewayReport['link']['calls']) {
  if (state !== 'ready' || link.server === 'connected') return state;
  return link.server === 'unknown' ? 'unknown' : 'not_ready';
}

/**
 * The latest boot within a day. Distinguish an observed restart from first seeing an already
 * running phone. First unlock is Android's user-unlocked reading, never the state of the screen.
 */
export function linkGatewayRestart(points: Points, status: LinkGatewayStatus | null, now: Date) {
  const r = currentReport(status);
  const age = status?.phone.age_s;
  if (!r || age === undefined || (r.uptime_s + age) * 1000 > DAY) return null;

  const bootAt = new Date(now.getTime() - (r.uptime_s + age) * 1000);
  const uptime = readings(points, 'pixel_uptime_s', now, DAY + MAX_GAP);
  // A new boot can follow a gap long enough for uptime to exceed the old reading.
  const observed = uptime.some(
    (p) =>
      p.value !== null &&
      Number.isFinite(p.value) &&
      (p.value > r.uptime_s || p.at.getTime() < bootAt.getTime() - MAX_AGE_S * 1000),
  );
  const firstUnlocked = currentDiagnostics(status, r)?.boot?.user_unlocked;
  const { link, tether, gateway } = r;
  const checks = {
    calls: route(link, link.calls),
    sms: firstUnlocked === false && link.sms !== 'off' ? 'not_ready' : route(link, link.sms),
    audio: link.audio,
    root: gateway.root ? 'ready' : 'not_ready',
    tether: tether.usb === 'on' ? 'ready' : tether.usb === 'unknown' ? 'unknown' : 'not_ready',
    firstUnlock: firstUnlocked === undefined ? 'unknown' : firstUnlocked ? 'ready' : 'needed',
  } as const;
  return { bootAt, observed, checks, ready: Object.values(checks).every((state) => state === 'ready') };
}

export type LinkGatewayRestart = NonNullable<ReturnType<typeof linkGatewayRestart>>;
