import { ThingPageNotice, ThingPagePanel, ThingPageTab } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../../connections/types';
import { localizePhrase } from '../../../i18n/phrases';
import {
  type Control,
  DVCC_NOTE,
  EXTERNAL_TEXT,
  FEED_IN_NOTE,
  GRID_STATE_NOTES,
  INVERTER_LIMIT_NOTE,
  RELAY_ONE_TEXT,
} from '../../../victron/controls';
import { alarmsOf, type DeviceReading, type GxOverview } from '../../../victron/overview';
import type { VictronValue } from '../../../victron/read';
import { slotProblems } from '../slots';
import { VICTRON_CHECKS, type VictronRead, victronCharts, victronNotices, victronView } from './victron';
import {
  alreadyText,
  controlTarget,
  controlTile,
  describeSet,
  essLimitsPanel,
  liveControlsPanel,
  parseTarget,
  planSet,
  pressTarget,
  setResult,
} from './victron-controls';

const NOW = new Date('2026-12-02T12:00:00Z');
const ROW = {
  access: 'manage',
  label: 'Victron Energy',
  catalogId: 'victron',
  fields: {},
} as unknown as CatalogConnectionRow;
const LOOK = { ...ROW, access: 'read' } as CatalogConnectionRow;

const v = (
  value: VictronValue['value'],
  unit: string | null = null,
  label: string | null = null,
): VictronValue => ({
  value,
  unit,
  label,
  writable: false,
});

const device = (
  d: Partial<DeviceReading> & Pick<DeviceReading, 'unit' | 'service' | 'name'>,
): DeviceReading => ({
  kind: d.name,
  values: {},
  ...d,
});

const overview = (over: Partial<GxOverview> = {}): GxOverview => ({
  serial: 'c0619ab00000',
  system: {},
  flow: {
    grid: 420,
    home: 1650,
    solar: 2300,
    battery: 1070,
    generator: 0,
    soc: 87.4,
    source: 'Grid',
    state: 'Float charging',
  },
  devices: [
    device({
      unit: 227,
      service: 'vebus',
      name: 'Inverter/charger',
      values: {
        '/Mode': v(3, null, 'On'),
        '/State': v(9, null, 'Inverting'),
        '/Dc/0/Voltage': v(52.43, 'V'),
      },
    }),
    device({
      unit: 225,
      service: 'battery',
      name: 'Battery',
      values: { '/Soc': v(87.4, '%'), '/Dc/0/Voltage': v(52.4, 'V'), '/CustomName': v('') },
    }),
    device({ unit: 40, service: 'evcharger', name: 'EV charger', values: {} }),
    device({
      unit: 1,
      service: 'generator',
      name: 'Generator start/stop',
      values: { '/State': v(0, null, 'Stopped') },
    }),
    device({ unit: 30, service: 'tank', name: 'Tank', values: {}, missing: true }),
  ],
  alarms: [
    {
      unit: 225,
      service: 'battery',
      device: 'Battery',
      path: '/Alarms/LowVoltage',
      name: 'Low voltage',
      level: 'alarm',
    },
    {
      unit: 227,
      service: 'vebus',
      device: 'Inverter/charger',
      path: '/Alarms/HighTemperature',
      name: 'High temperature',
      level: 'warning',
    },
  ],
  ...over,
});

const control = (c: Partial<Control> & Pick<Control, 'control' | 'unit' | 'service'>): Control => ({
  device: 'Inverter/charger',
  path: '/Mode',
  value: null,
  ...c,
});

const CONTROLS: Control[] = [
  control({
    control: 'mode',
    unit: 227,
    service: 'vebus',
    value: 'on',
    values: ['on', 'off', 'charger_only', 'inverter_only'],
  }),
  control({
    control: 'input_limit',
    unit: 227,
    service: 'vebus',
    value: 16,
    min: 0,
    max: 1000,
    step: 0.1,
    unit_label: 'A',
  }),
  control({
    control: 'ess_mode',
    unit: 100,
    service: 'settings',
    device: 'ESS',
    value: 'optimized_batterylife',
    values: ['optimized_batterylife', 'optimized', 'keep_charged'],
  }),
  control({
    control: 'minimum_soc',
    unit: 100,
    service: 'settings',
    device: 'ESS',
    value: 20,
    min: 0,
    max: 100,
    step: 1,
    unit_label: '%',
  }),
  control({
    control: 'max_feed_in',
    unit: 100,
    service: 'settings',
    device: 'ESS',
    value: 'none',
    min: 0,
    max: 1_000_000,
    none: true,
    unit_label: 'W',
  }),
  control({
    control: 'max_charge_current',
    unit: 100,
    service: 'settings',
    device: 'ESS',
    value: 70,
    min: 0,
    max: 10_000,
    none: true,
    unit_label: 'A',
  }),
  control({
    control: 'dynamic_ess',
    unit: 100,
    service: 'settings',
    device: 'ESS',
    value: 'off',
    values: ['off', 'auto'],
  }),
  control({ control: 'feed_in_dc', unit: 100, service: 'settings', device: 'ESS', value: true }),
  control({ control: 'relay', unit: 100, service: 'system', device: 'Relay 1', which: 1, value: false }),
  control({
    control: 'generator',
    unit: 1,
    service: 'generator',
    device: 'Generator start/stop',
    value: false,
  }),
  control({ control: 'ev_charging', unit: 40, service: 'evcharger', device: 'EV charger', value: true }),
  control({
    control: 'ev_current',
    unit: 40,
    service: 'evcharger',
    device: 'EV charger',
    value: 16,
    min: 0,
    max: 32,
    step: 1,
    unit_label: 'A',
  }),
];

const read = (over: Partial<VictronRead> = {}): VictronRead => ({
  overview: overview(),
  controls: CONTROLS,
  readAt: NOW,
  ...over,
});

const tiles = (panel: ReturnType<typeof liveControlsPanel>) => panel?.groups.flatMap((g) => g.items) ?? [];

describe('the Victron page', () => {
  it('is in slots: Controls as Live, where the power goes as Inventory', () => {
    const view = victronView(read(), { buttons: { row: ROW } });
    expect(slotProblems(view)).toEqual([]);
    for (const p of view.panels) ThingPagePanel.parse(p);
    for (const t of view.tabs) ThingPageTab.parse(t);
    for (const n of view.notices) ThingPageNotice.parse(n);
    const inv = view.panels.find((p) => p.id === 'power-now');
    expect(inv?.kind === 'list' && inv.meta).toBe('Float charging · Grid');
    const lines = inv?.kind === 'list' ? inv.items.map((i) => [i.id, i.figure?.value, i.figure?.note]) : [];
    expect(lines).toEqual([
      ['battery', '87 %', 'Charging · 1.1 kW'],
      ['solar', '2.3 kW', undefined],
      ['home', '1.7 kW', undefined],
      ['grid', '420 W', 'From the grid'],
    ]);
    expect(view.tabs.map((t) => t.key)).toEqual(['devices', 'ess']);
  });

  it('says an alarm at the top even with its check off, welded contacts with what to do', () => {
    const welded = {
      unit: 40,
      service: 'evcharger',
      device: 'Garage',
      path: '/Status',
      name: 'Welded contacts',
      level: 'alarm' as const,
    };
    const view = victronView(read({ overview: overview({ alarms: [welded] }) }), { buttons: { row: ROW } });
    expect(view.verdict).toMatch(/^Garage reports welded contacts\. Don’t use it/);
    expect(view.status).toEqual({ status: 'ok', badge: 'Garage: Welded contacts' });
    expect(view.notices.find((n) => n.title.includes('Welded'))?.detail).toMatch(/call your installer/);
    expect(localizePhrase(view.verdict ?? '', 'nl')).toMatch(/Gebruik hem niet/);
    // An earth fault can make it unsafe to touch: the same, never “look into it” alone.
    const earth = { ...welded, name: 'Earth leakage' };
    const leak = victronView(read({ overview: overview({ alarms: [earth] }) }), { buttons: { row: ROW } });
    expect(leak.verdict).toMatch(/^Garage reports an earth fault\. Don’t use it/);
    expect(leak.notices.find((n) => n.title.includes('Earth'))?.detail).toMatch(/call your installer/);
    expect(localizePhrase(leak.verdict ?? '', 'nl')).toMatch(/aardfout\. Gebruik hem niet/);
    expect(victronView(read(), { buttons: { row: ROW } }).verdict).toBe(
      'Battery raises an alarm: low voltage.',
    );
    // The system's own fault state is said even when no device's registers raise an alarm.
    const fault = overview({
      alarms: [],
      system: { '/SystemState/State': v(2, null, 'VE.Bus Fault condition') },
    });
    expect(victronView(read({ overview: fault }), { buttons: { row: ROW } }).verdict).toMatch(
      /reports a fault/,
    );
    // A VE.Bus error and a device in its Fault state are alarms, their registers' alarms clear.
    const vebus = {
      unit: 227,
      service: 'vebus',
      name: 'Inverter/charger',
      kind: 'Inverter/charger',
      values: {
        '/VebusError': v(5, null, 'VE.Bus Error 5: Overvoltage on AC-out'),
        '/State': v(2, null, 'Fault'),
      },
    };
    expect(alarmsOf(vebus).map((a) => [a.path, a.level])).toEqual([
      ['/VebusError', 'alarm'],
      ['/State', 'alarm'],
    ]);
    // A generator that failed (its start/stop or a genset in Error) is an alarm too.
    const failed = (service: string, path: string) =>
      alarmsOf({
        unit: 1,
        service,
        name: 'Generator',
        kind: 'Generator',
        values: { [path]: v(10, null, 'Error') },
      });
    expect(failed('generator', '/State').map((a) => a.name)).toEqual(['Error']);
    // A GX digital input wired to a smoke detector says its alarm on /Alarm, named by its type.
    const smoke = alarmsOf({
      unit: 100,
      service: 'digitalinput',
      name: 'Hallway',
      kind: 'Digital input',
      values: { '/Alarm': v(2, null, 'Alarm'), '/Type': v(6, null, 'Smoke alarm') },
    });
    expect(smoke.map((a) => [a.name, a.level])).toEqual([['Smoke alarm', 'alarm']]);
    expect(
      alarmsOf({
        unit: 100,
        service: 'digitalinput',
        name: 'Hallway',
        kind: 'Digital input',
        values: { '/Alarm': v(0, null, 'No alarm'), '/Type': v(6, null, 'Smoke alarm') },
      }),
    ).toEqual([]);
    expect(failed('genset', '/StatusCode').map((a) => a.name)).toEqual(['Error']);
    expect(
      victronView(read({ overview: overview({ alarms: [] }) }), { buttons: { row: ROW } }).verdict,
    ).toMatch(/is fine/);
  });

  it('shows the generator only while it runs, and power fed in', () => {
    const o = overview({ flow: { ...overview().flow, generator: 3200, grid: -800, battery: -500 } });
    const view = victronView(read({ overview: o }), { buttons: { row: ROW } });
    const inv = view.panels.find((p) => p.id === 'power-now');
    const items = inv?.kind === 'list' ? inv.items : [];
    expect(items.find((i) => i.id === 'generator')?.figure?.value).toBe('3.2 kW');
    expect(items.find((i) => i.id === 'grid')?.figure).toMatchObject({
      value: '800 W',
      note: 'Fed into the grid',
    });
    expect(items.find((i) => i.id === 'battery')?.figure?.note).toBe('Discharging · 500 W');
  });

  it('lists every device with its unit, a few values, and the one that doesn’t answer', () => {
    const tab = victronView(read(), { buttons: { row: ROW } }).tabs[0];
    const table = tab?.panels[0];
    if (table?.kind !== 'table') throw new Error('no table');
    const vebus = table.rows.find((r) => r.id === 'vebus-227');
    expect(vebus?.cells.unit?.text).toBe('227');
    expect(vebus?.cells.values?.text).toBe('On · 52.4 V');
    expect(vebus?.cells.state).toMatchObject({ text: 'Inverting', dot: 'warn', note: 'High temperature' });
    expect(table.rows.find((r) => r.id === 'tank-30')?.cells.state?.text).toBe('Not answering');
  });

  it('raises alarms, warnings and missing devices as their own checks', () => {
    const notices = victronNotices(overview());
    expect(notices.map((n) => [n.check, n.tone, n.subject?.id])).toEqual([
      ['victron.alarm', 'bad', 'device:battery/225'],
      ['victron.device_missing', 'warn', 'device:tank/30'],
      ['victron.warning', 'warn', 'device:vebus/227'],
    ]);
    expect(notices[0]?.title).toContain('Low voltage');
  });

  it('watches alarms and devices that stop answering from the start, warnings only when turned on', () => {
    expect(Object.fromEntries(VICTRON_CHECKS.map((c) => [c.check, c.startsOn]))).toEqual({
      'victron.alarm': true,
      'victron.warning': false,
      'victron.device_missing': true,
    });
  });

  it('draws the power and the battery’s charge from the kept points', () => {
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000);
    const points = new Map([
      [
        'solar_w',
        [
          { at: at(120), value: 1800 },
          { at: at(30), value: 2300 },
        ],
      ],
      [
        'grid_w',
        [
          { at: at(120), value: -200 },
          { at: at(30), value: 420 },
        ],
      ],
      [
        'soc',
        [
          { at: at(120), value: 70 },
          { at: at(30), value: 87 },
        ],
      ],
    ]);
    const charts = victronCharts(points, '24h', NOW);
    expect(charts.map((c) => [c.id, c.series.map((s) => s.key)])).toEqual([
      ['power', ['solar', 'grid']],
      ['battery', ['soc']],
    ]);
    for (const c of charts) ThingPagePanel.parse(c);
    expect(victronCharts(new Map(), '24h', NOW)).toEqual([]);
  });
});

describe('the Victron controls', () => {
  it('gives the mode a button for each other choice, those that can cut power with a confirm', () => {
    const mode = tiles(liveControlsPanel(CONTROLS, { buttons: { row: ROW } })).find(
      (t) => t.id === 'mode@227/vebus',
    );
    expect(mode?.state).toBe('On');
    expect(mode?.buttons?.map((b) => [b.label, b.value, !!b.confirm, b.allowed])).toEqual([
      ['Off', 'off', true, true],
      ['Charger only', 'charger_only', true, true],
      ['Inverter only', 'inverter_only', true, true],
    ]);
  });

  it('asks first before Eco and before the generator’s autostart goes on or off', () => {
    const ctx = { buttons: { row: ROW } };
    const phoenix: Control = {
      control: 'mode',
      unit: 288,
      service: 'inverter',
      device: 'Inverter',
      path: '/Mode',
      value: 'on',
      values: ['on', 'off', 'eco'],
    };
    const eco = controlTile(phoenix, ctx).buttons?.find((b) => b.value === 'eco');
    expect(eco?.confirm?.body).toMatch(/lose power/);
    expect(localizePhrase(eco?.confirm?.body ?? '', 'nl')).toMatch(/zonder stroom/);
    const autostart: Control = {
      control: 'generator_autostart',
      unit: 100,
      service: 'generator',
      device: 'Generator',
      path: '/AutoStartEnabled',
      value: false,
    };
    const on = controlTile(autostart, ctx).toggle;
    expect(on?.confirm?.body).toMatch(/start right away/);
    expect(localizePhrase(on?.confirm?.body ?? '', 'nl')).toMatch(/meteen starten/);
    // Turning it off may end a run the GX started for a low battery.
    expect(controlTile({ ...autostart, value: true }, ctx).toggle?.confirm?.body).toMatch(/battery runs low/);
  });

  it('says before an inverter/charger’s input limit is set that a Quattro can take it on both inputs', () => {
    const limit = tiles(liveControlsPanel(CONTROLS, { buttons: { row: ROW } })).find(
      (t) => t.id === 'input_limit@227/vebus',
    );
    expect(limit?.stepper?.button.confirm?.body).toMatch(/both/);
    // The stepper's confirm opens whatever value it holds: 0 A's passthrough is said there too, in both languages.
    expect(limit?.stepper?.button.confirm?.body).toMatch(/At 0 A .*without a limit/);
    // The Dutch fits a confirm's body (300), so it isn't left in English.
    const nlBody = localizePhrase(limit?.stepper?.button.confirm?.body ?? '', 'nl');
    expect(nlBody).toMatch(/Bij 0 A/);
    expect(nlBody.length).toBeLessThanOrEqual(300);
    expect(localizePhrase(limit?.stepper?.button.confirm?.body ?? '', 'nl')).toMatch(/allebei/);
    expect(localizePhrase(limit?.stepper?.button.confirm?.title ?? '', 'nl')).toMatch(/veranderen/);
  });

  it('keeps the rarer ESS limits on their own tab, a lifted limit as a switch', () => {
    const live = tiles(liveControlsPanel(CONTROLS, { buttons: { row: ROW } })).map((t) => t.id);
    expect(live).toContain('minimum_soc@100/settings');
    expect(live).not.toContain('max_feed_in@100/settings');
    const ess = essLimitsPanel(CONTROLS, { buttons: { row: ROW } });
    const items = ess?.groups[0]?.items ?? [];
    expect(items.find((i) => i.id === 'max_feed_in@100/settings')).toMatchObject({
      on: false,
      state: 'No limit',
    });
    expect(items.find((i) => i.id === 'max_charge_current@100/settings')?.on).toBe(true);
    expect(items.find((i) => i.id === 'max_charge_current@100/settings-amount')?.stepper?.value).toBe(70);
    expect(items.find((i) => i.id === 'dynamic_ess@100/settings')?.toggle?.value).toBe('auto');
  });

  it('says a setpoint the GX only shows rounded is about that much', () => {
    const setpoint: Control = {
      control: 'grid_setpoint',
      unit: 100,
      service: 'settings',
      device: 'ESS',
      path: '/Settings/CGwacs/AcPowerSetPoint',
      value: 40000,
      min: -32_765,
      max: 32_765,
      step: 1,
      unit_label: 'W',
      rounded: true,
    };
    const ctx = { buttons: { row: ROW } };
    const shown = [
      ...tiles(liveControlsPanel([setpoint], ctx)),
      ...(essLimitsPanel([setpoint], ctx)?.groups.flatMap((g) => g.items) ?? []),
    ].filter((t) => t.id.startsWith('grid_setpoint@100/settings'));
    expect(shown.length).toBeGreaterThan(0);
    // The stepper starts at the nearest value Whombat sets, so its first − is a change it takes.
    for (const t of shown)
      expect([t.state?.startsWith('About 40 kW'), t.stepper?.value]).toEqual([true, 32_765]);
  });

  it('shows a control under external control without buttons, and says why', () => {
    const locked = CONTROLS.map((c) =>
      c.control === 'ess_mode' ? { ...c, value: 'external_control', locked: EXTERNAL_TEXT } : c,
    );
    const panel = liveControlsPanel(locked, { buttons: { row: ROW } });
    const ess = tiles(panel).find((t) => t.id === 'ess_mode@100/settings');
    expect(ess?.buttons).toBeUndefined();
    expect(ess?.state).toBe('External control · Set by external control');
    expect(panel?.hint).toBe(EXTERNAL_TEXT);
    // Another lock says its own reason on the tile, not external control.
    const relay = CONTROLS.find((c) => c.control === 'relay');
    if (relay) {
      const used = tiles(
        liveControlsPanel([{ ...relay, locked: RELAY_ONE_TEXT }], { buttons: { row: ROW } }),
      );
      expect(used[0]?.state).toContain('Left to the GX');
    }
  });

  it('draws every button disabled with the reason on Look only', () => {
    const all = tiles(liveControlsPanel(CONTROLS, { buttons: { row: LOOK } }));
    const buttons = all.flatMap((t) => [
      ...(t.buttons ?? []),
      ...(t.toggle ? [t.toggle] : []),
      ...(t.stepper ? [t.stepper.button] : []),
    ]);
    expect(buttons.length).toBeGreaterThan(5);
    expect(buttons.every((b) => !b.allowed && b.reason?.includes('Look only'))).toBe(true);
  });

  it('names a control as its target and reads it back', () => {
    const relay = CONTROLS.find((c) => c.control === 'relay') as Control;
    expect(controlTarget(relay)).toBe('relay@100/system#1');
    // A press is bound to the GX and device its tile was listed for: another one at that unit since is left alone.
    const bound = { ...relay, listedAs: { gx: 'c0619ab1d2e3', device: 'n1a2b3c4d' } };
    expect(parseTarget(pressTarget(bound))).toMatchObject({
      unit: 100,
      gx: 'c0619ab1d2e3',
      device: 'n1a2b3c4d',
    });
    const tile = liveControlsPanel([bound], { buttons: { row: ROW } })?.groups[0]?.items[0];
    expect(tile?.toggle?.target).toBe('relay@100/system#1~c0619ab1d2e3~n1a2b3c4d');
    expect(tile?.id).toBe('relay@100/system#1');
    expect(parseTarget('relay@100/system#1')).toEqual({
      control: 'relay',
      unit: 100,
      service: 'system',
      which: 1,
    });
    expect(parseTarget('relay')).toBeNull();
  });

  it('checks a press against the controls there now, in plain words', () => {
    expect(planSet(CONTROLS, 'mode@227/vebus', 'off').value).toBe('off');
    expect(planSet(CONTROLS, 'max_feed_in@100/settings', true).value).toBe(1000);
    expect(planSet(CONTROLS, 'max_charge_current@100/settings', false).value).toBe('none');
    expect(planSet(CONTROLS, 'dynamic_ess@100/settings', true).value).toBe('auto');
    expect(planSet(CONTROLS, 'ev_current@40/evcharger', 20).value).toBe(20);
    expect(() => planSet(CONTROLS, 'mode@227/vebus', 'eco')).toThrow('can’t be set to that');
    expect(() => planSet(CONTROLS, 'ev_current@40/evcharger', 40)).toThrow('from 0 to 32 A');
    expect(() => planSet(CONTROLS, 'mode@12/vebus', 'off')).toThrow('isn’t on your Victron system');
    expect(() => planSet(CONTROLS, 'nonsense', 'off')).toThrow('Say which control');
    const locked = CONTROLS.map((c) =>
      c.control === 'minimum_soc' ? { ...c, locked: 'Under external control.' } : c,
    );
    expect(() => planSet(locked, 'minimum_soc@100/settings', 30)).toThrow('Under external control.');
  });

  it('records a change with its Undo, and an unconfirmed one as uncertain', () => {
    const mode = CONTROLS[0] as Control;
    const done = setResult(
      { control: mode, before: 'on', value: 'off', after: 'off', taken: true, exact: true },
      'mode@227/vebus',
      { gx: 'c0619ab1d2e3' },
    );
    // Undo goes back only to this GX (and device, where its kind says one): its target names them.
    expect(done).toMatchObject({
      title: 'Turned the inverter/charger off',
      detail: 'On',
      undo: { target: 'mode@227/vebus~c0619ab1d2e3', value: 'on', expect: 'off' },
    });
    expect(parseTarget('ev_charging@40/evcharger~c0619ab1d2e3~HQ2245XMD2Q')).toEqual({
      control: 'ev_charging',
      unit: 40,
      service: 'evcharger',
      gx: 'c0619ab1d2e3',
      device: 'HQ2245XMD2Q',
    });
    expect(planSet(CONTROLS, 'mode@227/vebus~c0619ab1d2e3', 'on').control).toBe(mode);
    // Without a GX it can name, or for a value the GX only says rounded, there is no Undo.
    const change = {
      control: mode,
      before: 'on',
      value: 'off',
      after: 'off',
      taken: true,
      exact: true,
    } as const;
    expect('undo' in setResult(change, 'mode@227/vebus', null)).toBe(false);
    expect('undo' in setResult({ ...change, exact: false }, 't', { gx: 'c0619ab1d2e3' })).toBe(false);
    const unsure = setResult(
      { control: mode, before: 'on', value: 'off', after: 'on', taken: false, exact: true },
      'mode@227/vebus',
      { gx: 'c0619ab1d2e3' },
    );
    // An EV charger's change the GX shows is asked, not done: the GX shows it before the charger has it.
    const relayed = setResult(
      { control: mode, before: 'on', value: 'off', after: 'off', taken: false, relayed: true, exact: true },
      'mode@227/vebus',
      { gx: 'c0619ab1d2e3' },
    );
    expect(relayed).toMatchObject({ uncertain: true });
    expect(relayed.message).toMatch(/can’t say yet/);
    expect('undo' in relayed).toBe(false);
    // Done recently says what was asked, not a change the GX never showed.
    expect(unsure).toMatchObject({ uncertain: true, title: 'Asked the GX to turn the inverter/charger off' });
    expect('undo' in unsure).toBe(false);
    // A value the page doesn't offer (the EV charger's scheduled mode) is never put back to.
    const evMode: Control = {
      control: 'ev_mode',
      unit: 40,
      service: 'evcharger',
      device: 'EV charger',
      path: '/Mode',
      value: 'manual',
      values: ['manual', 'auto'],
    };
    expect(
      'undo' in
        setResult(
          {
            control: evMode,
            before: 'scheduled',
            value: 'manual',
            after: 'manual',
            taken: true,
            exact: true,
          },
          'ev_mode@40/evcharger',
          { gx: 'c0619ab1d2e3', device: 'HQ2101ABCDE' },
        ),
    ).toBe(false);
    const generator: Control = {
      control: 'generator',
      unit: 100,
      service: 'generator',
      device: 'Generator',
      path: '/ManualStart',
      value: false,
    };
    expect(
      'undo' in
        setResult(
          { control: generator, before: true, value: false, after: false, taken: true, exact: true },
          'generator@100/generator',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    // A stop with no manual run going never says the generator is off: its own conditions may run it.
    expect(alreadyText(generator, false)).not.toMatch(/already off/i);
    expect(alreadyText(generator, false)).toMatch(/no manual run/);
    expect(alreadyText({ ...generator, control: 'generator_autostart' }, true)).toMatch(/already on/);
    // Putting back off, charger only or standby, or a relay, would skip the warning its change asks first: no Undo.
    for (const before of ['off', 'charger_only', 'standby'] as const)
      expect(
        'undo' in
          setResult(
            { control: mode, before, value: 'on', after: 'on', taken: true, exact: true },
            'mode@227/vebus',
            { gx: 'c0619ab1d2e3' },
          ),
      ).toBe(false);
    // Nor back to Eco, which can cut a small load, or to the generator's autostart on, which may start it at once.
    const phoenix = { ...mode, unit: 288, service: 'inverter', device: 'Inverter' };
    expect(
      'undo' in
        setResult(
          { control: phoenix, before: 'eco', value: 'on', after: 'on', taken: true, exact: true },
          'mode@288/inverter',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    const autostart: Control = {
      control: 'generator_autostart',
      unit: 100,
      service: 'generator',
      device: 'Generator',
      path: '/AutoStartEnabled',
      value: false,
    };
    expect(
      'undo' in
        setResult(
          { control: autostart, before: true, value: false, after: false, taken: true, exact: true },
          'generator_autostart@100/generator',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    // Nor back to off, which may end a run the GX started for a low battery.
    expect(
      'undo' in
        setResult(
          {
            control: { ...autostart, value: true },
            before: false,
            value: true,
            after: true,
            taken: true,
            exact: true,
          },
          'generator_autostart@100/generator',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    // Nor back to inverter only, which leaves every load to the battery.
    expect(
      'undo' in
        setResult(
          { control: mode, before: 'inverter_only', value: 'on', after: 'on', taken: true, exact: true },
          'mode@227/vebus',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    // A VE.Bus input limit can reach both of a Quattro's inputs: its Undo would skip that warning.
    const limit: Control = {
      control: 'input_limit',
      unit: 227,
      service: 'vebus',
      device: 'Quattro',
      path: '/Ac/In/1/CurrentLimit',
      which: 1,
      value: 10,
    };
    expect(
      'undo' in
        setResult(
          { control: limit, before: 32, value: 10, after: 10, taken: true, exact: true },
          'input_limit@227/vebus',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    // Nor any other input limit: the supply may have changed since, and a higher limit put back trips its breaker.
    expect(
      'undo' in
        setResult(
          {
            control: { ...limit, unit: 289, service: 'multi', device: 'Multi RS' },
            before: 32,
            value: 10,
            after: 10,
            taken: true,
            exact: true,
          },
          'input_limit@289/multi',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    const relay: Control = {
      control: 'relay',
      unit: 100,
      service: 'system',
      device: 'GX',
      path: '/Relay/1/State',
      which: 2,
      value: true,
    };
    expect(
      'undo' in
        setResult(
          { control: relay, before: false, value: true, after: true, taken: true, exact: true },
          'relay@100/system',
          { gx: 'c0619ab1d2e3' },
        ),
    ).toBe(false);
    const solar = { ...mode, service: 'solarcharger', device: 'Solar charger' };
    expect(
      setResult(
        { control: solar, before: 'on', value: 'off', after: 'off', taken: true, exact: true },
        't',
        null,
      ).title,
    ).toBe('Turned the solar charger off');
  });

  it('words the approval card from the press alone', () => {
    // The unit tells two inverter/chargers apart, as the assistant's approval does.
    expect(describeSet({ target: 'mode@227/vebus', value: 'off' })).toEqual({
      title: 'Turn the inverter/charger off (unit 227)',
      lines: [expect.stringContaining('loses power')],
    });
    expect(describeSet({ target: 'relay@100/system#2', value: true })?.title).toBe('Switch relay 2 on');
    // 0 A on VE.Bus is passthrough, not a limit: its confirm says what that does, given as a number or as text.
    for (const value of [0, '0'])
      expect(describeSet({ target: 'input_limit@227/vebus#1', value })).toMatchObject({
        title: expect.stringContaining('passthrough'),
        lines: [expect.stringContaining('without a limit')],
      });
    // A value as the write takes it: “Off” and “true” say the same warnings as off and true.
    expect(describeSet({ target: 'mode@227/vebus', value: 'Off' })?.lines).toEqual([
      expect.stringContaining('loses power'),
    ]);
    expect(describeSet({ target: 'generator@100/generator', value: 'true' })?.lines).toEqual([
      expect.stringContaining('doesn’t end a manual run'),
    ]);
    // ESS's inverter limit is named as the setting it is, and says it doesn't hold in a power cut.
    expect(describeSet({ target: 'max_discharge_power@100/settings', value: 500 })).toMatchObject({
      title: expect.stringContaining('ESS’s inverter power limit'),
      lines: [expect.stringContaining('power cut')],
    });
    expect(describeSet({ target: 'max_discharge_power@100/settings', value: 'none' })?.lines).toEqual([]);
    // Finer than the GX takes: refused before the person is asked, as the assistant's own tool does.
    expect(describeSet({ target: 'input_limit@227/vebus#1', value: 12.35 })?.refused).toMatch(/0\.1 A/);
    expect(describeSet({ target: 'input_limit@227/vebus#1', value: '12.5' })?.refused).toBeUndefined();
    expect(describeSet({ target: 'nonsense', value: true })).toBeNull();
  });

  it('keeps the power-cut note whole in the page’s short answer, before the grid-state note', () => {
    const limit = control({
      control: 'max_discharge_power',
      unit: 100,
      service: 'settings',
      device: 'ESS',
      value: 3000,
      min: 0,
      max: 1_000_000,
      none: true,
      unit_label: 'W',
    });
    const done = setResult(
      {
        control: limit,
        before: 3000,
        value: 500,
        after: 500,
        taken: true,
        exact: true,
        note: `${INVERTER_LIMIT_NOTE} ${GRID_STATE_NOTES[259]}`,
      },
      'max_discharge_power@100/settings',
      { gx: 'c0619ab1d2e3' },
    );
    expect(done.message.length).toBeLessThanOrEqual(200);
    expect(done.message).toContain(INVERTER_LIMIT_NOTE);
    expect(done.message.endsWith('.')).toBe(true);
    // Changing a limit that is already set says it before, too.
    const panel = essLimitsPanel([limit, ...CONTROLS], { buttons: { row: ROW } });
    const items = panel?.groups[0]?.items ?? [];
    expect(
      items.find((i) => i.id === 'max_discharge_power@100/settings-amount')?.stepper?.button.confirm,
    ).toMatchObject({ body: INVERTER_LIMIT_NOTE });
    // DVCC's limit doesn't hold the solar chargers while ESS exports their excess: said before each change.
    const dvcc = items.find((i) => i.id === 'max_charge_current@100/settings-amount')?.stepper?.button
      .confirm;
    expect(dvcc).toMatchObject({ body: DVCC_NOTE });
    expect(localizePhrase(dvcc?.body ?? '', 'nl')).toMatch(/nooit voor de zonneladers/);
    const dvccDone = setResult(
      {
        control: CONTROLS.find((c) => c.control === 'max_charge_current') as Control,
        before: 70,
        value: 500,
        after: 500,
        taken: true,
        exact: true,
        note: DVCC_NOTE,
      },
      'max_charge_current@100/settings',
      { gx: 'c0619ab1d2e3' },
    );
    expect(dvccDone.message).toContain(DVCC_NOTE);
    // A feed-in limit is a target: said before its amount changes, and when one is set.
    const feedIn = { ...(CONTROLS.find((c) => c.control === 'max_feed_in') as Control), value: 1000 };
    const feedTiles = essLimitsPanel([feedIn], { buttons: { row: ROW } })?.groups[0]?.items ?? [];
    expect(
      feedTiles.find((i) => i.id === 'max_feed_in@100/settings-amount')?.stepper?.button.confirm,
    ).toMatchObject({
      body: FEED_IN_NOTE,
    });
    expect(localizePhrase(FEED_IN_NOTE, 'nl')).toMatch(/geen harde grens/);
  });

  it('asks before DC feed-in goes on, and offers no one-tap Undo that turns it back on', () => {
    const dc = CONTROLS.find((c) => c.control === 'feed_in_dc') as Control;
    const off = { ...dc, value: false };
    const confirm = controlTile(off, { buttons: { row: ROW } }).toggle?.confirm;
    expect(confirm?.body).toMatch(/no longer holds the solar chargers/);
    expect(localizePhrase(confirm?.body ?? '', 'nl')).toMatch(/zonneladers/);
    expect(controlTile(dc, { buttons: { row: ROW } }).toggle?.confirm).toBeUndefined();
    const turnedOff = setResult(
      { control: dc, before: true, value: false, after: false, taken: true, exact: true },
      'feed_in_dc@100/settings',
      { gx: 'c0619ab1d2e3' },
    );
    expect('undo' in turnedOff).toBe(false);
    const turnedOn = setResult(
      { control: off, before: false, value: true, after: true, taken: true, exact: true },
      'feed_in_dc@100/settings',
      { gx: 'c0619ab1d2e3' },
    );
    expect(turnedOn).toMatchObject({ undo: { value: false } });
  });

  it('says before an inverter limit is set from the page that it doesn’t hold in a power cut', () => {
    const limit = control({
      control: 'max_discharge_power',
      unit: 100,
      service: 'settings',
      device: 'ESS',
      value: 'none',
      min: 0,
      max: 1_000_000,
      none: true,
      unit_label: 'W',
    });
    const tile = controlTile(limit, { buttons: { row: ROW } });
    expect(tile.toggle?.confirm?.body).toMatch(/power cut/);
    expect(localizePhrase(tile.toggle?.confirm?.body ?? '', 'nl')).toMatch(/stroomstoring/);
    expect(localizePhrase(tile.toggle?.confirm?.body ?? '', 'nl')).not.toMatch(/Change it after/);
    // A feed-in limit has no such warning.
    expect(
      controlTile(CONTROLS.find((c) => c.control === 'max_feed_in') as Control, { buttons: { row: ROW } })
        .toggle?.confirm?.body,
    ).not.toMatch(/power cut/);
  });
});
