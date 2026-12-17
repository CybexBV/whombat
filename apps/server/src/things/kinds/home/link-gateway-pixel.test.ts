import {
  type LinkGatewayAdb,
  type LinkGatewayDiagnostics,
  type LinkGatewayStatus,
  type ThingPagePanel,
  ThingPageTab,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ConnectionViewer } from '../../../connections/store';
import type { CatalogConnectionRow } from '../../../connections/types';
import { localizeTreeUncached } from '../../../i18n/phrases';
import { LINK_GATEWAY_BROWSER_TEXT } from '../../../link-gateway/browser';
import { linkGatewayHistory, linkGatewayRestart } from '../../../link-gateway/history';
import { exampleStatus } from '../../../link-gateway/testing';
import { forAssistant } from '../../../managed/acting-assistant';
import type { Services } from '../../../services';
import type { RawPoint } from '../../series';
import { slotProblems } from '../slots';
import type { KindView } from '../types';
import { linkGatewayView } from './link-gateway';
import { adbOwner } from './link-gateway-adb';
import { androidReading, chargeChart, PIXEL_TAB, restartPanel } from './link-gateway-pixel';

const NOW = new Date('2026-12-17T12:00:00Z');
const who = (access: 'write' | 'read' = 'write') =>
  ({
    row: { access, label: 'Link Gateway', catalogId: 'link_gateway', fields: {} },
  }) as unknown as { row: CatalogConnectionRow };

/** A Pixel 9 Pro XL whose last USB check found nothing wrong, taken at the report's uptime. */
function diagnostics(): LinkGatewayDiagnostics {
  return {
    complete: true,
    gateway: {
      installed: true,
      version_code: 210,
      enabled_state: 'default',
      stopped: false,
      suspended: false,
      permissions: {
        all_required_granted: true,
        granted_count: 6,
        denied_count: 0,
        details: (
          [
            'read_phone_state',
            'read_phone_numbers',
            'call_phone',
            'send_sms',
            'receive_sms',
            'post_notifications',
          ] as const
        ).map((name) => ({ name, required: true, state: 'granted' as const })),
      },
      battery_restrictions: { mode: 'unrestricted', auto_revoke_unused: false },
      services: { recovery_running: true, active_count: 2, foreground_count: 1, restarting_count: 0 },
      crashes: { recent_exit_count: 0, crash_count: 0, anr_count: 0, lmk_count: 0, last_exit_reason: 'none' },
      android_errors: { app_crashes: 0, tombstones: 0 },
    },
    boot: { uptime_s: 86400, boot_completed: true, user_unlocked: true, keyguard_locked: true },
    update: {
      status: 'idle',
      auto_update_disabled: true,
      android_release: '17',
      security_patch: '2026-12-05',
    },
    network: {
      wifi: { enabled: true, state: 'connected', rssi_dbm: -54, link_speed_mbps: 866, band: '5ghz' },
      dns: { private_dns_mode: 'opportunistic', private_dns_validated: true },
      mobile: {
        airplane_mode: false,
        mobile_data_enabled: true,
        sim_state: 'ready',
        voice_service: 'in',
        data_connection: 'connected',
      },
      connectivity: { default_transport: 'wifi', validated: true, captive_portal: false, vpn_active: false },
      usb: { connected: true, tethering_mode: 'unknown', tether_active: true },
    },
    system: {
      cpu: { cores: 8, usage_percent: 12, load_1m_centi: 85 },
      battery: { health: 'good', capacity_percent: 98, cycles: 312 },
    },
    hardware: {
      thermal: { status: 'none', skin_deci_c: 295, cpu_deci_c: 382, usb_port_deci_c: 270 },
      modem_present: true,
      sim_slots_present: 1,
      sim_slots_ready: 1,
      audio_hal_ok: true,
      sensors_ok: true,
      sensor_count: 21,
      usb_contaminant: false,
      wakefulness: 'asleep',
      verified_boot: 'orange',
      bootloader_locked: false,
      storage_wear_percent: 10,
    },
    recovery: { status: 'healthy', can_start: false, recommended_action: 'none' },
  };
}

const checked = (
  d: LinkGatewayDiagnostics = diagnostics(),
  adb: Partial<LinkGatewayAdb> = {},
): LinkGatewayAdb => ({
  enabled: true,
  state: 'ready',
  version: '0.21.0',
  running: true,
  idle: true,
  session: 'closed',
  remaining_s: 0,
  recovery: { enabled: false, state: 'paused', attempts: 0 },
  diagnostics: d,
  ...adb,
});

function status(adb: LinkGatewayAdb | undefined = checked()): LinkGatewayStatus {
  const s = exampleStatus();
  return adb ? { ...s, adb } : s;
}

/** Readings every 5 minutes for the last two hours; null where nothing was read. */
function points(values: Record<string, (number | null)[]>): Map<string, RawPoint[]> {
  return new Map(
    Object.entries(values).map(([key, vs]) => [
      key,
      vs.map((value, i) => ({ at: new Date(NOW.getTime() - (vs.length - 1 - i) * 300_000), value })),
    ]),
  );
}
const steady = (v: number | null, n = 24) => Array.from({ length: n }, () => v);
const history = () =>
  linkGatewayHistory(
    points({
      battery_pct: steady(79),
      battery_temp_c: steady(26.4),
      battery_charging_pct: [...steady(100, 6), ...steady(0, 18)],
      battery_fault_pct: steady(0),
      cpu_pct: [...steady(null, 20), 12, 12, 12, 12],
      cpu_temp_c: [...steady(null, 20), 38, 39, 38, 38.2],
      usb_temp_c: steady(null),
      memory_available_mb: steady(6210),
      usb_ready_pct: steady(100),
      usb_mbps: steady(5000),
    }),
    NOW,
  );

/** Two hours of the usual readings, with free storage, charge cycles and wear as given. */
const slow = (extra: Record<string, (number | null)[]>) =>
  linkGatewayHistory(
    points({
      battery_pct: steady(79),
      battery_temp_c: steady(26.4),
      cpu_pct: steady(12),
      memory_available_mb: steady(6210),
      ...extra,
    }),
    NOW,
  );
/** 41.5 GB free, then an update's download took 1.2 GB. */
const filling = [...steady(42_496, 12), ...steady(41_267, 12)];

const tabOf = (view: KindView) => view.tabs.find((t) => t.key === PIXEL_TAB);
const tabPanel = (view: KindView, id: string) => tabOf(view)?.panels.find((p) => p.id === id);
const items = (p: ThingPagePanel | undefined) => (p?.kind === 'list' ? p.items : []);
/** The USB panel's Start, on the Pixel tab. */
const startOf = (view: KindView) =>
  items(tabPanel(view, 'adb'))
    .find((i) => i.id === 'start')
    ?.actions?.find((x) => x.action === 'adb_start');
const facts = (p: ThingPagePanel | undefined) =>
  Object.fromEntries(p?.kind === 'facts' ? p.items.map((i) => [i.label, i.value]) : []);
const owner = (s: LinkGatewayStatus, extra: Parameters<typeof linkGatewayView>[5] = {}) =>
  linkGatewayView(s, who(), NOW, null, true, { history: history(), ...extra });

describe('only the owner sees the Pixel’s management', () => {
  const viewer = (memberAccess: string | null) =>
    ({
      accountId: 'acc_1',
      burrowId: 'bur_1',
      principal: { id: 'prn_1', kind: 'person', memberAccess, burrowId: 'bur_1', accountId: 'acc_1' },
    }) as unknown as ConnectionViewer;
  const services = {} as Services;

  it('refuses a member and the assistant before reading anything', async () => {
    expect(await adbOwner(services, viewer('look'))).toBe(false);
    expect(await adbOwner(services, undefined)).toBe(false);
    expect(await forAssistant('agt_1', () => adbOwner(services, viewer(null)))).toBe(false);
  });

  it('gives everyone else the battery’s charge and nothing of Android’s readings', () => {
    const restart = {
      bootAt: new Date(NOW.getTime() - 600_000),
      observed: true,
      checks: {
        calls: 'ready',
        sms: 'ready',
        audio: 'ready',
        root: 'ready',
        tether: 'ready',
        firstUnlock: 'needed',
      },
      ready: false,
    } as const;
    const view = linkGatewayView(status(), who(), NOW, null, false, { history: history(), restart });
    expect(view.tabs).toEqual([]);
    expect(view.panels.map((p) => p.id)).not.toContain('adb');
    expect(view.panels.map((p) => p.id)).not.toContain('restart');
    const chart = view.panels.find((p) => p.id === 'charge');
    expect(chart?.kind === 'chart' && chart.series.map((x) => x.key)).toEqual(['charge']);
    // No Android reading reaches the page in any words.
    const text = JSON.stringify(view);
    for (const leak of ['Processor', 'Permissions', 'Health check', '0.21.0', '-54 dBm', 'Hardware'])
      expect(text).not.toContain(leak);
  });

  it('gives the owner a Pixel tab that keeps to the page’s shapes', () => {
    const view = owner(status());
    expect(slotProblems(view)).toEqual([]);
    const tab = tabOf(view);
    if (!tab) throw new Error('no Pixel tab');
    ThingPageTab.parse(tab);
    expect(tab.panels.map((p) => p.id)).toEqual([
      'temperature',
      'processor',
      'memory',
      'health',
      'adb',
      'updates',
      'battery-wear',
      'gateway-android',
      'network',
      'hardware',
    ]);
    // Every line of Android's readings is hidden on a locked desk screen.
    for (const p of tab.panels) if (p.kind === 'list') expect(p.items.every((i) => i.private)).toBe(true);
    // The USB panel stays off the Summary while nothing there needs it.
    expect(view.panels.map((p) => p.id)).not.toContain('adb');
  });
});

describe('the health check', () => {
  it('says nothing needs a look only after a fresh, complete check that found nothing', () => {
    const fine = items(tabPanel(owner(status()), 'health'));
    expect(fine.map((i) => [i.title, i.tone])).toEqual([['Nothing needs a look', 'ok']]);
    // Incomplete, without Android's verdict, or from before a restart: never “fine”.
    for (const d of [
      { ...diagnostics(), complete: false },
      { ...diagnostics(), recovery: undefined },
      { ...diagnostics(), boot: { uptime_s: 900_000 } },
    ]) {
      const lines = items(tabPanel(owner(status(checked(d))), 'health'));
      expect(lines.some((i) => i.tone === 'ok')).toBe(false);
    }
    const before = tabPanel(
      owner(status(checked({ ...diagnostics(), boot: { uptime_s: 900_000 } }))),
      'health',
    );
    expect(before?.kind === 'list' && before.meta).toMatch(/before/);
  });

  it('puts what is wrong first, with the ways out on its head', () => {
    const d = diagnostics();
    d.gateway = {
      ...d.gateway,
      permissions: { all_required_granted: false, missing_required: ['send_sms', 'receive_sms'] },
    };
    d.recovery = {
      status: 'needs_recovery',
      can_start: true,
      recommended_action: 'start_gateway',
      reasons: ['android_errors', 'service_stopped', 'missing_permissions', 'update_pending_reboot'],
    };
    const view = owner(status(checked(d, { running: false })));
    const health = tabPanel(view, 'health');
    const lines = items(health);
    expect(lines.map((i) => [i.id, i.tone])).toEqual([
      ['finding-service_stopped', 'bad'],
      ['finding-missing_permissions', 'bad'],
      ['finding-update_pending_reboot', 'warn'],
      // Earlier errors are said, not raised.
      ['finding-android_errors', undefined],
    ]);
    expect(lines.every((i) => !i.actions)).toBe(true);
    expect(lines[1]?.detail).toBe('Send texts · Receive texts');
    const head = health?.kind === 'list' ? (health.buttons ?? []) : [];
    expect(head.map((b) => b.action)).toEqual(['adb_check', 'phone_reboot']);
    expect(head[1]).toMatchObject({ confirm: { button: 'Restart' } });
    // Restart the Pixel sits once: on the update's line when that offers it.
    const due = diagnostics();
    due.update = { ...due.update, status: 'needs_reboot', reboot_required: true };
    due.recovery = {
      status: 'degraded',
      can_start: false,
      recommended_action: 'reboot_for_update',
      reasons: ['update_pending_reboot'],
    };
    const both = owner(status(checked(due)));
    const dueHealth = tabPanel(both, 'health');
    expect(dueHealth?.kind === 'list' && dueHealth.buttons?.map((b) => b.action)).toEqual(['adb_check']);
    expect(items(tabPanel(both, 'updates'))[0]?.actions?.[0]?.action).toBe('phone_reboot');
    // Start stays on the USB panel's own line.
    expect(startOf(view)).toMatchObject({ action: 'adb_start', allowed: true });
  });

  it('keeps start waiting during a call and while the backup runs', () => {
    const d = diagnostics();
    d.recovery = {
      status: 'needs_recovery',
      can_start: false,
      recommended_action: 'wait_for_call',
      reasons: ['service_stopped'],
    };
    const busy = status(checked(d, { running: false }));
    if (busy.phone.report) busy.phone.report.link.line = 'call';
    expect(startOf(owner(busy))).toMatchObject({ allowed: false });
    const backup = status(checked(d, { running: false }));
    backup.failover = { ...backup.failover, state: 'active' };
    expect(startOf(owner(backup))?.reason).toMatch(/internet/);
  });
});

describe('the Pixel tab without everything', () => {
  it('reports the detected hardware without inferring function or missing SIM readings', () => {
    const d: LinkGatewayDiagnostics = { complete: false };
    d.hardware = { sim_slots_present: 2, audio_hal_ok: true, sensor_count: 21, sensors_ok: true };
    const view = owner(status(checked(d)));
    expect(facts(tabPanel(view, 'hardware'))).toEqual({
      'SIM slots': 'Unknown',
      'Audio service': 'Detected',
      'Sensors detected': '21',
    });
  });

  it('leaves out what Android didn’t read rather than calling it fine', () => {
    const view = owner(status(checked({ complete: false })));
    const ids = tabOf(view)?.panels.map((p) => p.id);
    expect(ids).not.toContain('hardware');
    expect(ids).not.toContain('gateway-android');
    expect(facts(tabPanel(view, 'network'))).toEqual({
      'USB to this Whombat': 'Connected · 5000 Mbps',
      'USB drops': 'None in 24 hours',
    });
  });

  it('works with checks off, an older box without ADB, and Link Gateway silent', () => {
    const off = owner(status({ enabled: false, state: 'off', session: 'closed', remaining_s: 0 }));
    expect(tabOf(off)?.panels.map((p) => p.id)).toEqual([
      'temperature',
      'processor',
      'memory',
      'adb',
      'updates',
      'network',
    ]);
    expect(items(tabPanel(off, 'adb'))[0]?.actions?.map((a) => a.action)).toEqual(['adb_enable']);
    const { adb: _adb, ...older } = status();
    expect(tabOf(owner(older))?.panels.map((p) => p.id)).toContain('network');
    expect(tabOf(owner(older))?.panels.map((p) => p.id)).not.toContain('adb');
    const silent = {
      ...status(checked(diagnostics(), { running: false })),
      phone: { state: 'unreachable' as const },
    };
    const view = owner(silent);
    // Its USB panel comes to the Summary, with Start in reach.
    const summary = view.panels.find((p) => p.id === 'adb');
    expect(items(summary).some((i) => i.actions?.some((a) => a.action === 'adb_start' && a.allowed))).toBe(
      true,
    );
    expect(tabPanel(view, 'health')?.kind).toBe('list');
  });

  it('draws only measured trends, with gaps where nothing was read', () => {
    const h = history();
    const view = owner(status(), { history: h });
    const cpu = tabPanel(view, 'processor');
    if (cpu?.kind !== 'chart') throw new Error('no processor chart');
    expect(cpu.series[0]?.values.filter((v) => v === null).length).toBeGreaterThan(0);
    expect(cpu.figure).toMatchObject({ value: '12 %', rest: 'of 8 cores' });
    const temp = tabPanel(view, 'temperature');
    expect(temp?.kind === 'chart' && temp.series.map((x) => x.key)).toEqual(['battery', 'cpu']);
    const charge = chargeChart(h);
    expect(charge?.foot?.map((f) => f.label)).toEqual(['Charging']);
    // Single checks hours apart are no line: their latest reading is a fact instead.
    const scattered = linkGatewayHistory(
      points({
        cpu_pct: [30, ...steady(null, 24), 14, ...steady(null, 3)],
        memory_available_mb: steady(7000, 29),
      }),
      NOW,
    );
    const sparse = owner(status(), { history: scattered });
    expect(tabPanel(sparse, 'processor')).toBeUndefined();
    expect(facts(tabPanel(sparse, 'hardware'))['Processor in use']).toBe('12 %');
    expect(facts(tabPanel(view, 'hardware'))['Processor in use']).toBeUndefined();
    const empty = linkGatewayHistory(new Map(), NOW);
    expect(chargeChart(empty)).toBeNull();
    expect(owner(status(), { history: empty }).tabs[0]?.panels.some((p) => p.kind === 'chart')).toBe(false);
  });
});

describe('the slow trends', () => {
  it('draws free storage with how much it changed, on two full rows beside the other trends', () => {
    const view = owner(status(), { history: slow({ storage_free_mb: filling }) });
    expect(slotProblems(view)).toEqual([]);
    const tab = tabOf(view);
    if (!tab) throw new Error('no Pixel tab');
    ThingPageTab.parse(tab);
    const charts = tab.panels.filter((p) => p.kind === 'chart');
    expect(charts.map((p) => [p.id, p.span])).toEqual([
      ['temperature', 2],
      ['processor', 1],
      ['memory', 1],
      ['storage', 2],
    ]);
    const storage = tabPanel(view, 'storage');
    if (storage?.kind !== 'chart') throw new Error('no storage chart');
    expect(storage.series.map((x) => [x.unit, x.values.at(-1)])).toEqual([['GB', 40.3]]);
    expect(storage.figure).toMatchObject({ value: '40.3 GB' });
    expect(storage.foot).toEqual([{ label: 'Last 2 h', value: '1.2 GB less' }]);
    // Only GB on its axis, starting at nothing.
    expect(storage.axis).toEqual({ min: 0, unit: 'GB' });
    const steadyStorage = tabPanel(
      owner(status(), { history: slow({ storage_free_mb: steady(41_267) }) }),
      'storage',
    );
    expect(steadyStorage?.kind === 'chart' && steadyStorage.foot).toEqual([
      { label: 'Last 2 h', value: 'No change' },
    ]);
  });

  it('leaves out storage it didn’t read, and a change it can’t measure', () => {
    // Single readings hours apart are no line.
    const scattered = owner(status(), {
      history: slow({ storage_free_mb: [41_000, ...steady(null, 12), 40_000, ...steady(null, 10)] }),
    });
    expect(tabPanel(scattered, 'storage')).toBeUndefined();
    // A quarter of an hour of readings shows the level but no change.
    const brief = owner(status(), {
      history: slow({ storage_free_mb: [...steady(null, 20), ...steady(41_000, 4)] }),
    });
    const chart = tabPanel(brief, 'storage');
    expect(chart?.kind === 'chart' && chart.foot).toBeUndefined();
    // Without the processor's line, three cards share one row.
    const three = owner(status(), {
      history: linkGatewayHistory(
        points({ battery_temp_c: steady(26.4), memory_available_mb: steady(6210), storage_free_mb: filling }),
        NOW,
      ),
    });
    expect(
      tabOf(three)
        ?.panels.filter((p) => p.kind === 'chart')
        .map((p) => [p.id, p.span]),
    ).toEqual([
      ['temperature', 1],
      ['memory', 1],
      ['storage', 1],
    ]);
  });

  /** The Battery wear panel's lines as title, figure and change. */
  const wear = (view: KindView) =>
    items(tabPanel(view, 'battery-wear')).map((i) => [i.title, i.right, i.detail]);

  it('says the battery’s capacity and charge cycles over the range, as measured', () => {
    const view = owner(status(), {
      history: slow({
        battery_wear_pct: [...steady(3, 12), ...steady(4, 12)],
        battery_cycles: [...steady(306, 6), ...steady(312, 18)],
      }),
    });
    expect(wear(view)).toEqual([
      ['Battery capacity', '96 % of new', '1 % less in the last 2 h.'],
      ['Charge cycles', '312', '6 more in the last 2 h.'],
    ]);
    expect(items(tabPanel(view, 'battery-wear')).every((i) => i.private && !i.tone)).toBe(true);
    // Capacity is said once: the Hardware facts keep the battery's health only.
    expect(facts(tabPanel(view, 'hardware'))['Battery capacity']).toBeUndefined();
    expect(facts(tabPanel(view, 'hardware'))['Battery health']).toBe('Good');
    const same = owner(status(), {
      history: slow({ battery_wear_pct: steady(4), battery_cycles: steady(312) }),
    });
    expect(wear(same).map(([, , change]) => change)).toEqual([
      'No change in the last 2 h.',
      'No change in the last 2 h.',
    ]);
    // A count that went back isn't wear: its last reading stays, without a change.
    const reset = owner(status(), {
      history: slow({ battery_cycles: [...steady(312, 12), ...steady(5, 12)] }),
    });
    expect(wear(reset)).toContainEqual(['Charge cycles', '5', undefined]);
    // A quarter of an hour of readings says the level, not a change.
    const brief = owner(status(), {
      history: slow({ battery_cycles: [...steady(null, 20), ...steady(312, 4)] }),
    });
    expect(wear(brief)).toContainEqual(['Charge cycles', '312', undefined]);
  });

  it('uses the first and last readings when one chart interval spans the entire change', () => {
    const history = linkGatewayHistory(
      points({ battery_cycles: [...steady(306, 23), 312], battery_wear_pct: [...steady(2, 23), 4] }),
      NOW,
      '7d',
    );
    expect(wear(owner(status(), { history }))).toEqual([
      ['Battery capacity', '96 % of new', '2 % less in the last 2 h.'],
      ['Charge cycles', '312', '6 more in the last 2 h.'],
    ]);
    // Readings five minutes apart on either side of a two-hour boundary.
    const short = linkGatewayHistory(points({ battery_cycles: [311, 312, ...steady(null, 23)] }), NOW, '7d');
    expect(wear(owner(status(), { history: short }))).toContainEqual(['Charge cycles', '312', undefined]);
  });

  it('formats Dutch decimal figures while leaving the owner data untouched', () => {
    const view = owner(status(), { history: slow({ storage_free_mb: filling }) });
    const data = {
      catalogId: 'link_gateway',
      pixel: { pairing: 'a'.repeat(64), adb: checked() },
      tabs: view.tabs,
    };
    const nl = localizeTreeUncached(data, 'nl-NL');
    expect(nl.pixel).toBe(data.pixel);
    const storage = nl.tabs.find((t) => t.key === PIXEL_TAB)?.panels.find((p) => p.id === 'storage');
    expect(storage?.kind === 'chart' && storage.figure?.value).toBe('40,3 GB');
  });

  it('never works out capacity from the charge or the cycles', () => {
    const d = diagnostics();
    d.system = { cpu: d.system?.cpu, battery: { health: 'good', cycles: 312 } };
    const view = owner(status(checked(d)), { history: slow({ battery_cycles: steady(312) }) });
    expect(wear(view).map(([title]) => title)).toEqual(['Charge cycles']);
    // Without wear readings kept, Android's own last reading still says it.
    expect(wear(owner(status()))).toEqual([['Battery capacity', '98 % of new', undefined]]);
    // Nothing measured, no panel.
    const unread = diagnostics();
    unread.system = { cpu: unread.system?.cpu, battery: { health: 'good' } };
    expect(tabPanel(owner(status(checked(unread))), 'battery-wear')).toBeUndefined();
  });

  it('keeps the measured trends with checks off, for the owner only', () => {
    const off = status({ enabled: false, state: 'off', session: 'closed', remaining_s: 0 });
    const history = slow({
      battery_cycles: [...steady(310, 12), ...steady(311, 12)],
      storage_free_mb: filling,
    });
    const view = owner(off, { history });
    expect(wear(view)).toEqual([['Charge cycles', '311', '1 more in the last 2 h.']]);
    expect(tabPanel(view, 'storage')?.kind).toBe('chart');
    const member = linkGatewayView(off, who(), NOW, null, false, { history });
    const text = JSON.stringify(member);
    for (const leak of ['Free storage', 'Battery wear', 'in the last']) expect(text).not.toContain(leak);
  });
});

describe('automatic recovery', () => {
  const recovery = (view: KindView) => items(tabPanel(view, 'adb')).find((i) => i.id === 'recovery');

  it('asks before turning on and turns off without asking', () => {
    const on = recovery(owner(status()))?.actions?.[0];
    expect(on).toMatchObject({ action: 'adb_recovery_on', allowed: true, confirm: { button: 'Turn on' } });
    const running = checked(diagnostics(), {
      recovery: { enabled: true, state: 'recovered', attempts: 1, last_attempt_s: 300 },
    });
    const line = recovery(owner(status(running)));
    expect(line).toMatchObject({ right: 'Started again', tone: 'ok' });
    expect(line?.detail).toContain('Tried once, last 5 min ago.');
    expect(line?.actions?.[0]).toMatchObject({ action: 'adb_recovery_off', allowed: true });
    expect(line?.actions?.[0]?.confirm).toBeUndefined();
  });

  it('waits for Android to accept the key, and Look only changes nothing', () => {
    const waiting = checked(undefined, { state: 'unauthorized', diagnostics: undefined });
    expect(recovery(owner(status(waiting)))?.actions?.[0]).toMatchObject({ allowed: false });
    const look = linkGatewayView(status(), who('read'), NOW, null, true, { history: history() });
    const presses = tabOf(look)?.panels.flatMap((p) =>
      p.kind === 'list' ? [...(p.buttons ?? []), ...p.items.flatMap((i) => i.actions ?? [])] : [],
    );
    expect(presses?.length).toBeGreaterThan(0);
    expect(presses?.every((b) => !b.allowed && b.reason)).toBe(true);
  });

  it('says whose session is open', () => {
    const open = checked(diagnostics(), { session: 'connected', remaining_s: 420 });
    const view = owner(status(open), { browser: true });
    const session = items(view.panels.find((p) => p.id === 'adb')).find((i) => i.id === 'session');
    expect(session?.detail).toBe('Browser connected · 420 s left');
    expect(session?.actions?.[0]).toMatchObject({ action: 'adb_close', allowed: true });
    expect(view.refreshS).toBe(5);
  });
});

describe('after a restart', () => {
  const base = { bootAt: new Date(NOW.getTime() - 2 * 3600_000), observed: true };
  const all = {
    calls: 'ready',
    sms: 'ready',
    audio: 'ready',
    root: 'ready',
    tether: 'ready',
    firstUnlock: 'ready',
  } as const;

  it('says one line when everything came back', () => {
    const p = restartPanel({ ...base, checks: all, ready: true }, status(), who(), NOW);
    expect(p.kind === 'list' && p.meta).toBe('Restarted 2 h ago');
    expect(items(p).map((i) => [i.id, i.tone])).toEqual([['back', 'ok']]);
  });

  it('asks for the first unlock and never calls an unknown ready', () => {
    const locked = restartPanel(
      { ...base, checks: { ...all, sms: 'not_ready', firstUnlock: 'needed' }, ready: false },
      status(),
      who(),
      NOW,
    );
    expect(items(locked).map((i) => [i.id, i.tone])).toEqual([
      ['firstunlock', 'bad'],
      ['ready', 'ok'],
    ]);
    expect(items(locked)[1]?.detail).toBe('Calls · Microphone · Helper (Use root) · Internet over USB');
    const unknown = restartPanel(
      {
        ...base,
        observed: false,
        checks: { ...all, firstUnlock: 'unknown', tether: 'not_ready' },
        ready: false,
      },
      status(),
      who(),
      NOW,
    );
    expect(unknown.kind === 'list' && unknown.meta).toBe('Started 2 h ago');
    expect(items(unknown).map((i) => [i.id, i.tone])).toEqual([
      ['tether', 'warn'],
      ['firstunlock', undefined],
      ['ready', 'ok'],
    ]);
    expect(unknown.kind === 'list' && unknown.buttons?.map((b) => b.action)).toEqual(['tether_repair']);
    expect(items(unknown).every((i) => !i.actions)).toBe(true);
  });

  it('is on the owner’s Summary within a day of the restart', () => {
    const s = status();
    const report = s.phone.report;
    if (!report || !s.adb?.diagnostics?.boot) throw new Error('no report');
    report.uptime_s = 600;
    s.adb.diagnostics.boot.uptime_s = 600;
    s.adb.diagnostics.boot.user_unlocked = false;
    const restart = linkGatewayRestart(new Map(), s, NOW);
    const view = owner(s, { restart });
    const p = view.panels.find((x) => x.id === 'restart');
    expect(items(p)[0]?.title).toBe('Unlock the Pixel once');
    expect(slotProblems(view)).toEqual([]);
  });
});

describe('the Pixel tab in Dutch', () => {
  /** Names, versions, numbers and units say the same in both languages. */
  const SAME = new Set([
    'Android',
    'Link Gateway',
    'USB',
    'Pixel',
    'Wi-Fi',
    'SIM',
    'Modem',
    'Processor',
    'Internet',
    'Updates',
    'Hardware',
    'Bluetooth',
    'App',
    'Warm',
    'Link',
    'Type',
    'Roaming',
    'Bootloader',
  ]);
  const named = (s: string) =>
    SAME.has(s) ||
    !/[a-z]{3,}/i.test(
      s.replace(
        /\b(Mbps|dBm|dB|SINR|GHz|GB|MB|NCM|RNDIS|VPN|Ethernet|Example Mobile|Android|Link Gateway|USB|Wi-Fi|SIM)\b/g,
        '',
      ),
    );
  const WORDS = new Set([
    'title',
    'detail',
    'label',
    'value',
    'right',
    'meta',
    'body',
    'reason',
    'rest',
    'button',
  ]);
  /** The whole text, or any sentence or listed part of three words or more, said in English in the Dutch. */
  const stillEnglish = (en: string, nl: string) =>
    en === nl
      ? !named(en)
      : en
          .split(/(?<=[.!?])\s+| · /)
          .some((part) => part.split(' ').length >= 3 && nl.includes(part) && !named(part));
  function english(
    en: unknown,
    nl: unknown,
    field: string | null = null,
    where = '',
    sends = false,
  ): string[] {
    if (typeof en === 'string')
      return field && WORDS.has(field) && !(field === 'value' && sends) && stillEnglish(en, String(nl))
        ? [`${where}: ${en}`]
        : [];
    if (Array.isArray(en))
      return en.flatMap((v, i) =>
        english(v, (nl as unknown[] | undefined)?.[i], field, `${where}[${i}]`, sends),
      );
    if (!en || typeof en !== 'object') return [];
    const o = en as Record<string, unknown>;
    const d = (nl ?? {}) as Record<string, unknown>;
    const sending = sends || typeof o.allowed === 'boolean';
    return Object.keys(o).flatMap((k) => english(o[k], d[k], k, `${where}.${k}`, sending));
  }
  const say = (view: unknown) =>
    english(view, localizeTreeUncached({ ...(view as object), catalogId: 'link_gateway' }, 'nl-NL'));

  it('says every reading, finding and button in Dutch', () => {
    const bad = diagnostics();
    bad.gateway = {
      ...bad.gateway,
      enabled_state: 'disabled_user',
      permissions: {
        all_required_granted: false,
        missing_required: [
          'read_phone_state',
          'read_phone_numbers',
          'call_phone',
          'send_sms',
          'receive_sms',
          'post_notifications',
        ],
      },
      battery_restrictions: {
        mode: 'optimized',
        hibernated: true,
        auto_revoke_unused: true,
        power_save_mode: true,
        data_saver_enabled: true,
      },
      services: {
        recovery_running: false,
        restarting_count: 1,
        failed_system_services: ['phone', 'isms', 'telecom', 'audio', 'connectivity', 'wifi', 'usb'],
      },
      crashes: { recent_exit_count: 3, crash_count: 2, anr_count: 1, last_exit_reason: 'low_memory' },
      android_errors: { system_server_crashes: 1, kernel_panics: 1 },
    };
    bad.update = {
      status: 'downloading',
      progress_percent: 45,
      reboot_required: true,
      auto_update_disabled: false,
    };
    bad.network = {
      wifi: { state: 'scanning' },
      dns: { private_dns_mode: 'strict', private_dns_validated: false },
      mobile: {
        airplane_mode: true,
        mobile_data_enabled: false,
        sim_state: 'pin_required',
        voice_service: 'emergency',
      },
      connectivity: {
        default_transport: 'cellular',
        validated: false,
        captive_portal: true,
        vpn_active: true,
      },
      usb: { tether_active: false },
    };
    bad.hardware = {
      thermal: { status: 'severe', skin_deci_c: 455, modem_deci_c: 410 },
      modem_present: false,
      sim_slots_present: 0,
      audio_hal_ok: false,
      mic_muted: true,
      sensors_ok: false,
      usb_contaminant: true,
      wakefulness: 'dreaming',
      stay_on: true,
      verified_boot: 'red',
      bootloader_locked: true,
    };
    bad.system = {
      battery: { health: 'overheat', capacity_percent: 81 },
      cpu: { cores: 1, usage_percent: 90 },
    };
    bad.recovery = {
      status: 'needs_recovery',
      can_start: false,
      recommended_action: 'investigate',
      reasons: [
        'not_installed',
        'package_disabled',
        'package_stopped',
        'package_suspended',
        'service_stopped',
        'service_restarting',
        'user_locked',
        'boot_incomplete',
        'recent_reboot',
        'recent_crash',
        'missing_permissions',
        'battery_restricted',
        'call_active',
        'call_state_unknown',
        'update_pending_reboot',
        'no_network',
        'no_mobile_service',
        'usb_tether_off',
        'low_storage',
        'low_battery',
        'thermal_throttling',
        'system_service_failed',
        'android_errors',
        'usb_contaminant',
        'diagnostics_incomplete',
      ],
    };
    const recoveries = (
      ['watching', 'checking', 'starting', 'verifying', 'recovered', 'attention', 'paused'] as const
    ).map((state) =>
      checked(bad, { running: false, recovery: { enabled: true, state, attempts: 2, last_attempt_s: 90 } }),
    );
    const views = [
      owner(status()),
      owner(status(checked(bad, { running: false }))),
      ...recoveries.map((adb) => owner(status(adb))),
      owner(status({ enabled: false, state: 'off', session: 'closed', remaining_s: 0 })),
      owner(
        status(
          checked(undefined, {
            state: 'unauthorized',
            diagnostics: undefined,
            fingerprint: 'AB:CD:EF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC',
          }),
        ),
      ),
      owner(status(checked(diagnostics(), { session: 'waiting', remaining_s: 50 })), { browser: true }),
      owner({ ...status(checked(diagnostics(), { running: false })), phone: { state: 'unreachable' } }),
    ];
    expect(
      views.flatMap((view) => {
        const { status: _status, ...en } = view;
        return say(en);
      }),
    ).toEqual([]);
    const restarts = [
      {
        calls: 'not_ready',
        sms: 'not_ready',
        audio: 'needs_permission',
        root: 'not_ready',
        tether: 'not_ready',
        firstUnlock: 'unknown',
      },
      { calls: 'off', sms: 'off', audio: 'unknown', root: 'ready', tether: 'unknown', firstUnlock: 'needed' },
      {
        calls: 'unknown',
        sms: 'unknown',
        audio: 'ready',
        root: 'ready',
        tether: 'ready',
        firstUnlock: 'ready',
      },
    ] as const;
    for (const checks of restarts)
      for (const s of [status(), status({ enabled: false, state: 'off', session: 'closed', remaining_s: 0 })])
        expect(
          say(restartPanel({ bootAt: NOW, observed: false, checks, ready: false }, s, who(), NOW)),
        ).toEqual([]);
    expect(
      say(
        restartPanel(
          {
            bootAt: new Date(NOW.getTime() - 4 * 3600_000),
            observed: true,
            checks: restarts[2],
            ready: true,
          },
          status(),
          who(),
          NOW,
        ),
      ),
    ).toEqual([]);
    const h = history();
    const charge = chargeChart({
      ...h,
      drainPctPerHour: 2.14,
      values: { ...h.values, battery_fault_pct: steady(50) },
    });
    expect(say(charge)).toEqual([]);
    expect(say({ panels: tabOf(owner(status(), { history: { ...h, usbDrops: 2 } }))?.panels })).toEqual([]);
    // The slow trends, each way they can change.
    const slowCases: Record<string, (number | null)[]>[] = [
      {
        storage_free_mb: filling,
        battery_wear_pct: [...steady(3, 12), ...steady(4, 12)],
        battery_cycles: [...steady(306, 6), ...steady(312, 18)],
      },
      {
        storage_free_mb: [...filling].reverse(),
        battery_wear_pct: [...steady(5, 12), ...steady(4, 12)],
        battery_cycles: steady(312),
      },
      { storage_free_mb: steady(41_267), battery_wear_pct: steady(4) },
    ];
    for (const extra of slowCases)
      expect(say({ panels: tabOf(owner(status(), { history: slow(extra) }))?.panels })).toEqual([]);
  });

  it('says the owner’s action history and the browser’s refusals in Dutch', () => {
    const messages = [
      'Requested remote control of the Pixel',
      'Asked to start Link Gateway automatically if it stops',
      'Asked to stop automatic recovery of Link Gateway',
      'Connect this browser to the Pixel within 30 seconds.',
      'Whombat will try to start Link Gateway if it stops.',
      'Automatic recovery is off.',
      ...Object.values(LINK_GATEWAY_BROWSER_TEXT),
    ];
    for (const message of messages)
      expect(localizeTreeUncached({ message }, 'nl-NL').message).not.toBe(message);
  });
});

describe('the reading’s age', () => {
  it('keeps the previous check readable without offering actions or claiming the phone is healthy', () => {
    const d = diagnostics();
    const s = status({
      enabled: true,
      state: 'unknown',
      session: 'closed',
      remaining_s: 0,
      last_check: { age_s: 240, diagnostics: d },
    });
    const view = owner(s);
    const health = tabPanel(view, 'health');
    expect(health?.kind === 'list' && health.meta).toMatch(/4 min/);
    expect(items(health).some((i) => i.tone === 'ok')).toBe(false);
    expect(facts(tabPanel(view, 'gateway-android')).Permissions).toBe('6 of 6 granted');
    expect(tabPanel(view, 'hardware')).toBeDefined();
    expect(items(tabPanel(view, 'updates')).some((i) => i.id === 'auto')).toBe(true);
    expect(
      items(tabPanel(view, 'adb'))
        .flatMap((i) => i.actions ?? [])
        .some((b) => b.action === 'adb_check'),
    ).toBe(true);
    expect(startOf(view)).toBeUndefined();
    expect(linkGatewayView(s, who(), NOW, null, false).tabs).toEqual([]);

    d.update = { ...d.update, status: 'needs_reboot', reboot_required: true };
    d.recovery = {
      status: 'degraded',
      can_start: false,
      recommended_action: 'reboot_for_update',
      reasons: ['update_pending_reboot'],
    };
    const updated = owner(s);
    const prior = tabPanel(updated, 'health');
    expect(items(prior).map((i) => i.id)).toContain('finding-update_pending_reboot');
    expect(prior?.kind === 'list' && (prior.buttons ?? [])).toEqual([]);
    expect(items(tabPanel(updated, 'updates')).flatMap((i) => i.actions ?? [])).toEqual([]);
    expect(slotProblems(updated)).toEqual([]);
    ThingPageTab.parse(tabOf(updated));
  });

  it('dates a check by the Pixel’s own clock', () => {
    const s = status(checked({ ...diagnostics(), boot: { uptime_s: 86400 - 500 } }));
    expect(androidReading(s)?.ageS).toBe(504);
    expect(androidReading(status(checked(undefined, { state: 'busy' })))).toBeNull();
    const view = owner(s);
    const health = tabPanel(view, 'health');
    expect(health?.kind === 'list' && health.meta).toBe('Checked 8 min ago');
    expect(items(health).some((i) => i.tone === 'ok')).toBe(true);
    const old = owner(status(checked({ ...diagnostics(), boot: { uptime_s: 86400 - 3600 } })));
    expect(items(tabPanel(old, 'health')).some((i) => i.tone === 'ok')).toBe(false);
  });
});
