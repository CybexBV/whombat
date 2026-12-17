import { describe, expect, it } from 'vitest';
import type { RawPoint } from '../things/series';
import {
  linkGatewayHistory,
  linkGatewayPoints,
  linkGatewayPointWindows,
  linkGatewayRestart,
} from './history';
import { exampleStatus } from './testing';

const now = new Date('2026-12-17T12:00:00Z');
const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);

function samples(key: string, values: (number | null)[], step = 5) {
  return new Map([[key, values.map((value, i) => ({ at: at((values.length - i - 1) * step), value }))]]);
}

function phone() {
  const example = exampleStatus();
  const report = example.phone.report;
  if (!report) throw new Error('Missing example report');
  report.uptime_s = 596;
  const diagnostics = {
    complete: true,
    boot: { uptime_s: 600, user_unlocked: true, keyguard_locked: true },
    system: { cpu: { usage_percent: 8 }, battery: { cycles: 300, capacity_percent: 94 } },
    hardware: { thermal: { cpu_deci_c: 401, usb_port_deci_c: 284 } },
  };
  const status = {
    ...example,
    adb: {
      enabled: true,
      state: 'ready' as const,
      session: 'closed' as const,
      remaining_s: 0,
      diagnostics,
    },
  };
  return { status, report, diagnostics };
}

describe('Link Gateway health points', () => {
  it('keeps only the fixed numeric readings and preserves the existing battery series', () => {
    const { status, report } = phone();
    report.last_action = { action: 'update_check', id: '0123456789abcdef', state: 'done', age_s: 80 };
    const points = linkGatewayPoints(status);
    expect(points).toStrictEqual({
      battery_pct: 79,
      battery_temp_c: 26.4,
      battery_cycles: 312,
      battery_charging_pct: 0,
      battery_fault_pct: 0,
      battery_wear_pct: 6,
      battery_drain_level: null,
      memory_available_mb: 6210,
      storage_free_mb: 181003,
      cpu_pct: 8,
      cpu_temp_c: 40.1,
      usb_temp_c: 28.4,
      usb_ready_pct: 100,
      usb_mbps: 5000,
      pixel_uptime_s: 596,
    });
    expect(Object.keys(linkGatewayPointWindows('1h')).sort()).toEqual(Object.keys(points).sort());
    delete report.battery.cycles;
    report.battery.charge = 'charging';
    report.battery.health = 'overheat';
    expect(linkGatewayPoints(status)).toMatchObject({
      battery_cycles: 300,
      battery_charging_pct: 100,
      battery_fault_pct: 100,
    });
  });

  it('keeps above-design battery capacity as zero wear', () => {
    const { status, diagnostics } = phone();
    diagnostics.system.battery.capacity_percent = 103;
    expect(linkGatewayPoints(status).battery_wear_pct).toBe(0);
  });

  it('leaves gaps for unknown and invalid readings without discarding real zeroes', () => {
    const { status, report, diagnostics } = phone();
    report.battery.percent = 0;
    report.battery.charge = 'unknown';
    report.battery.health = 'unknown';
    report.battery.temp_deci_c = 0;
    report.battery.cycles = 0;
    report.storage.free_mb = 0;
    report.memory = { total_mb: 0, available_mb: 0 };
    diagnostics.system.battery.capacity_percent = 0;
    delete status.usb.speed_mbps;
    expect(linkGatewayPoints(status)).toMatchObject({
      battery_pct: 0,
      battery_temp_c: 0,
      battery_charging_pct: null,
      battery_fault_pct: null,
      battery_cycles: 0,
      battery_wear_pct: null,
      battery_drain_level: null,
      memory_available_mb: null,
      storage_free_mb: 0,
      usb_mbps: null,
    });
    report.battery.charge = 'unplugged';
    expect(linkGatewayPoints(status).battery_drain_level).toBe(0);
    delete report.battery.cycles;
    diagnostics.boot.uptime_s = 86400;
    expect(linkGatewayPoints(status)).toMatchObject({
      cpu_pct: null,
      battery_cycles: null,
      battery_wear_pct: null,
      usb_temp_c: null,
    });
  });

  it('uses the box USB observation independently when the phone cannot answer', () => {
    const { status } = phone();
    status.phone.age_s = 46;
    expect(linkGatewayPoints(status)).toMatchObject({ battery_pct: null, usb_ready_pct: 100, cpu_pct: null });
    status.phone = { state: 'absent' };
    status.usb = { state: 'absent' };
    expect(linkGatewayPoints(status)).toStrictEqual({ ...linkGatewayPoints(null), usb_ready_pct: 0 });
    status.lease = { state: 'none' };
    expect(Object.values(linkGatewayPoints(status)).every((v) => v === null)).toBe(true);
  });
});

describe('Link Gateway history', () => {
  it('keeps chart readings on the page grid and skips missing, invalid and future points', () => {
    const points = samples('battery_pct', [0, null, 3, 5]);
    points.set('memory_available_mb', [
      { at: at(0), value: Number.NaN },
      { at: at(-5), value: 123 },
    ]);
    const { timestamps, values } = linkGatewayHistory(points, now, '1h');
    expect(timestamps).toHaveLength(12);
    expect(values.battery_pct.slice(-4)).toEqual([0, null, 3, 5]);
    expect(values.memory_available_mb.every((v) => v === null)).toBe(true);
    expect(linkGatewayHistory(points, now, '24h').values.battery_pct.slice(-2)).toEqual([0, 4]);
    expect(linkGatewayHistory(points, now, '30d').timestamps).toHaveLength(120);
  });

  it('estimates only the current uninterrupted discharge, independent of the chart range', () => {
    const drain = (levels: (number | null)[], step = 5) =>
      linkGatewayHistory(samples('battery_drain_level', levels, step), now, '30d').drainPctPerHour;
    expect(drain([80, 80, 79, 78, 78, 77, 77])).toBe(6);
    expect(drain([80, 80, 79, 79, 79, 79, 79])).toBeNull();
    expect(drain([80, 80, 79, null, 78, 77, 77])).toBeNull();
    expect(drain([80, 80, 79, 80, 78, 77, 77])).toBeNull();
    expect(drain([80, 80, 79, 78, 78, 77, 77], 10)).toBeNull();
    expect(drain([80, 80, 79, 78, 78, 77, Number.NaN])).toBeNull();
  });

  it('counts observed losses in the last day once each, never across gaps or on rolled averages', () => {
    const drops = (values: (number | null)[], step = 5) =>
      linkGatewayHistory(samples('usb_ready_pct', values, step), now, '1h').usbDrops;
    expect(drops([100, 0, 0, 100, null, 0, 100, 0])).toBe(2);
    expect(drops([100, 100])).toBe(0);
    expect(drops([100, null, 0])).toBeNull();
    expect(drops([100, 0], 10)).toBeNull();
    expect(drops([100, 50, 0])).toBeNull();
    expect(drops([])).toBeNull();
    expect(linkGatewayPointWindows('1h').usb_ready_pct).toBe(86_400_000);
  });
});

describe('readiness after a Pixel restart', () => {
  const prior = samples('pixel_uptime_s', [86400, null, 0, 300, 596]);

  it('separates first sighting from a confirmed restart and accounts for the report age', () => {
    const { status } = phone();
    expect(linkGatewayRestart(prior, status, now)).toMatchObject({
      observed: true,
      ready: true,
      bootAt: at(10),
    });
    expect(linkGatewayRestart(samples('pixel_uptime_s', [0, 300, 596]), status, now)?.observed).toBe(false);
    const gap = new Map<string, RawPoint[]>([['pixel_uptime_s', [{ at: at(15), value: 120 }]]]);
    expect(linkGatewayRestart(gap, status, now)?.observed).toBe(true);
    expect(linkGatewayRestart(new Map(), status, now)?.observed).toBe(false);
  });

  it('checks Android user storage independently of screen lock and refuses stale evidence', () => {
    const { status, diagnostics } = phone();
    const restart = () => linkGatewayRestart(prior, status, now);
    expect(restart()?.checks.firstUnlock).toBe('ready');
    diagnostics.boot.user_unlocked = false;
    expect(restart()).toMatchObject({ ready: false, checks: { firstUnlock: 'needed', sms: 'not_ready' } });
    diagnostics.boot.uptime_s = 86400;
    expect(restart()).toMatchObject({ ready: false, checks: { firstUnlock: 'unknown' } });
    status.phone.age_s = 91;
    expect(restart()).toBeNull();
    expect(linkGatewayRestart(prior, exampleStatus(), now)).toBeNull();
    expect(linkGatewayRestart(prior, null, now)).toBeNull();
  });

  it('checks the actual Link connection, routes, audio permission, helper and tether', () => {
    const { status, report } = phone();
    report.link.server = 'offline';
    report.link.audio = 'needs_permission';
    report.gateway.root = false;
    report.tether.usb = 'failed';
    expect(linkGatewayRestart(prior, status, now)).toMatchObject({
      ready: false,
      checks: {
        calls: 'not_ready',
        sms: 'not_ready',
        audio: 'needs_permission',
        root: 'not_ready',
        tether: 'not_ready',
        firstUnlock: 'ready',
      },
    });
    report.link.server = 'unknown';
    report.link.sms = 'off';
    expect(linkGatewayRestart(prior, status, now)?.checks).toMatchObject({ calls: 'unknown', sms: 'off' });
  });
});
