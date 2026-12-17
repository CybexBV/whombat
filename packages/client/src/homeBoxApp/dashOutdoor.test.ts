/**
 * A dashboard's outdoor widgets: the forecast shows only hours still to come, with its source and age, and says when it
 * is out of date or missing; watering shows what the water workflow says (running, waiting, the last outcome) and only
 * the controls it offers the person; the alarm card names what keeps a partition from arming and always says it is a
 * rehearsal. Heron Row and the water examples are the contract's own invented homes.
 */
import {
  AlarmStatusOutput,
  type DashboardView,
  WorkflowsOutput,
  WorkflowsSummary,
} from '@whombat/home-api/v2';
import { HERON_LIEKE_STATUS, WATER_QUEUE, WATER_SUMMARY, WORKFLOW_REFS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { DASH_OUTDOOR_WORDS } from '../i18n/messages/dashOutdoor';
import { homeAlarmAccess } from './alarm';
import {
  DASH_FORECAST_STALE_MS,
  dashAlarmCardView,
  dashGardenView,
  dashOutdoorWords,
  dashWeatherView,
} from './dashOutdoor';
import { homeWorkflowsAccess } from './workflows';

const EN = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const NL = { locale: 'nl', timeZone: 'Europe/Amsterdam' };
const V38 = { major: 2, minor: 38 };
const V30 = { major: 2, minor: 30 };

/* Weather ------------------------------------------------------------------------------------------------------- */

type Forecast = NonNullable<DashboardView['forecast']>;
const NOW = Date.parse('2026-12-17T17:10:00Z'); // 18:10 in Amsterdam
const hour = (h: number) => new Date(Date.parse('2026-12-17T17:00:00Z') + h * 3_600_000).toISOString();
const FORECAST: Forecast = {
  source: 'KNMI',
  updated: '2026-12-17T16:55:00Z',
  hours: [
    { at: hour(2), temperature: 7.2, rain: 20, sky: 'cloudy' },
    { at: hour(-2), temperature: 9, rain: 0, sky: 'clear' },
    { at: hour(0), temperature: 8, rain: 5, sky: 'partly_cloudy' },
    { at: hour(1), temperature: 7, rain: 10, sky: 'partly_cloudy' },
    { at: hour(3), temperature: 6, rain: 70, sky: 'rain' },
    { at: hour(4), temperature: -0.4, rain: 65, sky: 'rain' },
  ],
};

describe('the weather forecast', () => {
  it('says when the Home box is too old to share one, and when it has none', () => {
    expect(dashWeatherView(undefined, NOW, EN).state).toBe('older');
    expect(dashWeatherView(null, NOW, EN).state).toBe('none');
  });

  it('shows the hours still to come in order, the one under way as now, with its source and age', () => {
    const v = dashWeatherView(FORECAST, NOW, EN);
    if (v.state !== 'shown') throw new Error(v.state);
    expect(v.source).toBe('KNMI');
    expect(v.hours.map((h) => h.label)).toEqual(['Now', '19:00', '20:00', '21:00', '22:00']);
    expect(v.temperature).toBe('8 °C');
    expect(v.sky).toBe('partly_cloudy');
    expect(v.line).toContain('Partly cloudy');
    expect(v.line).toContain('22:00');
    // A temperature just below zero reads as zero, never “-0”.
    expect(v.hours.at(-1)?.temperature).toBe('0°');
    expect(v.hours.map((h) => h.wet)).toEqual([false, false, false, true, true]);
    expect(v.foot).toContain('21:00');
    expect(v.foot).toContain('17:55');
    expect(v.stale).toBe(false);
    expect(v.hours[0]?.spoken).toContain('5%');
  });

  it('says no rain is expected when no hour is likely to be wet', () => {
    const dry = { ...FORECAST, hours: FORECAST.hours.map((h) => ({ ...h, rain: 10 })) };
    const v = dashWeatherView(dry, NOW, EN);
    expect(v.state === 'shown' && v.foot.startsWith(DASH_OUTDOOR_WORDS.tree.weather.dry)).toBe(true);
  });

  it('says an old forecast may be out of date, and that one whose hours are over has ended', () => {
    const late = dashWeatherView(FORECAST, Date.parse(FORECAST.updated) + DASH_FORECAST_STALE_MS + 1, EN);
    expect(late.state === 'shown' && late.stale).toBe(true);
    expect(dashWeatherView(FORECAST, Date.parse(hour(6)), EN).state).toBe('past');
  });

  it('negative temperatures use the minus sign the locale writes', () => {
    const cold = { ...FORECAST, hours: [{ at: hour(0), temperature: -3, rain: 0, sky: 'snow' as const }] };
    const v = dashWeatherView(cold, NOW, EN);
    expect(v.state === 'shown' && v.temperature).toBe(`${new Intl.NumberFormat('en').format(-3)} °C`);
  });

  it('speaks Dutch', () => {
    const v = dashWeatherView(FORECAST, NOW, NL);
    expect(v.state === 'shown' && v.hours[0]?.label).toBe('Nu');
    expect(v.state === 'shown' && v.line).toContain('Half bewolkt');
  });
});

/* Garden watering ----------------------------------------------------------------------------------------------- */

const SUMMARY = WorkflowsSummary.parse(WATER_SUMMARY);
const AT = Date.parse(SUMMARY.checked);
const RUNS = WorkflowsOutput.parse({
  part: 'runs',
  kind: 'water',
  revision: SUMMARY.revision,
  checked: SUMMARY.checked,
  runs: [{ run: WORKFLOW_REFS.lawnRun, zone: 'lawn', phase: 'running', stopReason: null, simulated: true }],
  next: null,
});
const QUEUE = WorkflowsOutput.parse(WATER_QUEUE);
const history = (outcome: 'skipped' | 'completed') =>
  WorkflowsOutput.parse({
    part: 'history',
    kind: 'water',
    revision: SUMMARY.revision,
    checked: SUMMARY.checked,
    history: [
      {
        at: new Date(AT - 3_600_000).toISOString(),
        run: null,
        zone: 'lawn',
        program: null,
        source: 'program',
        outcome,
        reason: 'rain',
        ranS: 0,
        simulated: true,
      },
    ],
    next: null,
  });

const water = (role: 'owner' | 'member', route: 'home_network' | 'whombat', version = V38) =>
  homeWorkflowsAccess(version, 'water', { role, route, connected: true });

function garden(over: Partial<Parameters<typeof dashGardenView>[0]> = {}) {
  return dashGardenView({
    access: water('owner', 'home_network'),
    summary: SUMMARY,
    pages: [RUNS, QUEUE],
    loading: false,
    failed: false,
    now: AT,
    o: EN,
    ...over,
  });
}

describe('garden watering', () => {
  it('says when the Home box doesn’t speak workflows, and while the first read is on its way or failed', () => {
    expect(garden({ access: water('owner', 'home_network', V30) }).state).toBe('older');
    expect(garden({ summary: null }).state).toBe('loading');
    expect(garden({ summary: null, failed: true }).state).toBe('failed');
  });

  it('shows a run under way with its zone, and offers that zone Stop, which stops all watering', () => {
    const v = garden();
    if (!('zones' in v)) throw new Error(v.state);
    expect(v.headline).toBe(DASH_OUTDOOR_WORDS.tree.garden.watering);
    expect(v.line).toContain('Lawn');
    expect(v.stop?.offer).toEqual({ action: 'water.stop_all' });
    expect(v.zones.find((z) => z.label === 'Lawn')?.watering).toBe(true);
    expect(v.foot).toBe(DASH_OUTDOOR_WORDS.tree.garden.footer);
  });

  it('offers the owner a short rehearsal run of an idle zone', () => {
    const v = garden();
    if (!('zones' in v)) throw new Error(v.state);
    const beds = v.zones.find((z) => z.label === 'Beds');
    expect(beds?.watering).toBe(false);
    expect(beds?.run?.view.offer).toEqual({ action: 'water.run', zone: 'beds' });
    expect(beds?.run?.length).toBe(300);
    expect(beds?.run?.spoken).toContain('Beds');
  });

  it('offers a member away from home only stopping all watering, never a run', () => {
    const v = garden({ access: water('member', 'whombat') });
    if (!('zones' in v)) throw new Error(v.state);
    expect(v.stop).not.toBeNull();
    expect(v.zones.every((z) => z.run === null)).toBe(true);
  });

  it('shows runs waiting, and when nothing waits, how the last one ended and why', () => {
    const waiting = garden({ pages: [QUEUE] });
    expect('zones' in waiting && waiting.headline).toBe(DASH_OUTDOOR_WORDS.tree.garden.waiting);
    const idle = garden({ pages: [history('skipped')] });
    if (!('zones' in idle)) throw new Error(idle.state);
    expect(idle.headline).toBe(DASH_OUTDOOR_WORDS.tree.garden.idle);
    expect(idle.line).toContain('Skipped');
  });

  it('says watering is off or not set up, and offers no run then', () => {
    const off = garden({ summary: { ...SUMMARY, setup: 'off' } });
    if (!('zones' in off)) throw new Error(off.state);
    expect(off.state).toBe('off');
    expect(off.headline).toBe(dashOutdoorWords('en').garden.off);
    expect(off.zones.every((z) => z.run === null)).toBe(true);
  });
});

/* Alarm --------------------------------------------------------------------------------------------------------- */

const ALARM = AlarmStatusOutput.parse(HERON_LIEKE_STATUS);
const CHECKED = Date.parse(HERON_LIEKE_STATUS.checked);
const owner = homeAlarmAccess(V38, { role: 'owner', route: 'home_network', connected: true });

function alarm(over: Partial<Parameters<typeof dashAlarmCardView>[0]> = {}) {
  return dashAlarmCardView({
    access: owner,
    status: ALARM,
    loading: false,
    failed: false,
    partition: null,
    now: CHECKED + 5_000,
    o: EN,
    ...over,
  });
}

describe('the alarm card', () => {
  it('says when the Home box is too old, has no alarm, or couldn’t be read', () => {
    expect(
      alarm({ access: homeAlarmAccess(V30, { role: 'owner', route: 'home_network', connected: true }) })
        .state,
    ).toBe('older');
    expect(alarm({ status: { status: 'none' } }).state).toBe('none');
    expect(alarm({ status: null, failed: true }).state).toBe('failed');
  });

  it('opens on the partition that can’t arm, naming what keeps it from arming', () => {
    const v = alarm();
    if (v.state !== 'shown') throw new Error(v.state);
    expect(v.partition).toBe('house');
    expect(v.partitions.map((p) => p.id)).toEqual(['house', 'shed']);
    expect(v.phase).toBe('disarmed');
    expect(v.line).toBe(DASH_OUTDOOR_WORDS.tree.alarm.check);
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]).toMatchObject({
      key: 'zone:living_window',
      problem: 'Open',
      tone: 'warn',
      icon: 'zone',
    });
    expect(v.foot).toBe(DASH_OUTDOOR_WORDS.tree.alarm.footer);
    expect(v.fresh).toBe(true);
  });

  it('shows another partition when chosen, and says when the answer is old', () => {
    const v = alarm({ partition: 'shed', now: CHECKED + 10 * 60_000 });
    if (v.state !== 'shown') throw new Error(v.state);
    expect(v.phase).toBe('armed');
    expect(v.rows).toEqual([]);
    expect(v.fresh).toBe(false);
    expect(v.checked).toContain('21:40');
  });
});
