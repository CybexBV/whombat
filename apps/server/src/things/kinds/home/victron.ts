/**
 * A Victron system's page (docs/decisions/victron.md): where the power goes now, the controls people use, every device
 * the GX has, and the rarer ESS limits on a tab of their own. Its Summary is in slots: Controls as Live, the power
 * flow as Inventory, then the power and the battery's charge over the page's range from the health pass's points.
 *
 * One read is one Modbus TCP session to the GX: its device list (scanned the first time, about 8 seconds, then kept),
 * the overview and the controls. The page keeps a read 10 seconds and asks again every 15 while it is open; the
 * health pass reads every 5 minutes and keeps the battery's charge and the power figures as points.
 */
import type { ThingPagePanel, ThingPageRow } from '@whombat/core';
import type { CatalogConnectionRow } from '../../../connections/types';
import type { Services } from '../../../services';
import { type Control, EVCS_EARTH, EVCS_WELDED, listControls } from '../../../victron/controls';
import { EVCS_STATUS } from '../../../victron/evcs';
import type { DeviceReading, GxOverview, VictronAlarm } from '../../../victron/overview';
import { readOverview } from '../../../victron/overview';
import type { VictronValue } from '../../../victron/read';
import { devicesOn, noteMissing, withScanTime } from '../../../victron/scan';
import { VictronError, withModbus } from '../../../victron/session';
import { readPoints } from '../../points';
import type { KindCheck, KindNotice } from '../../quiet/types';
import { drawable, lastValue, onRange, type PageRange, RANGE_MS, type RawPoint } from '../../series';
import { clip, line, plural } from '../../words';
import { cachedRead, latestRead } from '../read';
import type { KindModule } from '../registry';
import { countLine, inventory, liveControls, slotPanels } from '../slots';
import type { ChartPanel, KindView } from '../types';
import { itemLines, lineId, subjectName } from './lines';
import type { ButtonCtx } from './shapes';
import {
  describeSet,
  essLimitsPanel,
  liveControlsPanel,
  VICTRON_SET,
  victronSet,
  watts,
} from './victron-controls';

export const VICTRON_CHECKS: readonly KindCheck[] = [
  // The GX raises an alarm when something is wrong now (low battery, overload, high temperature).
  {
    check: 'victron.alarm',
    name: 'Alarms on your Victron devices',
    nature: 'problem',
    perItem: true,
    startsOn: true,
  },
  // A warning (or a pre-alarm) is the device's own early word: the person turns it on when they want it.
  {
    check: 'victron.warning',
    name: 'Warnings on your Victron devices',
    nature: 'problem',
    perItem: true,
    startsOn: false,
  },
  // A device the GX knew that doesn't answer: Whombat can't read or change it any more.
  {
    check: 'victron.device_missing',
    name: 'Victron devices that stop answering',
    nature: 'problem',
    perItem: true,
    startsOn: true,
  },
];

/** The points the health pass keeps, and the page's charts read. */
export const VICTRON_POINTS = {
  soc: 'soc',
  solar: 'solar_w',
  grid: 'grid_w',
  home: 'home_w',
  battery: 'battery_w',
} as const;

/** One read of the GX. */
export interface VictronRead {
  overview: GxOverview;
  controls: Control[];
  readAt: Date;
}

/** How long a page keeps a read, and how often an open page asks again. */
const PAGE_TTL_MS = 10_000;
const REFRESH_S = 15;

const keyOf = (row: Pick<CatalogConnectionRow, 'id'>) => `victron:${row.id}`;

/** One session: the device list (a first scan takes its own, longer deadline), the overview and the controls. */
export async function loadVictron(
  services: Services,
  row: CatalogConnectionRow,
  now: Date,
): Promise<VictronRead> {
  return withScanTime(services, row, (scan) =>
    withModbus(
      services,
      row,
      { effect: 'things.read', writes: false, deadlineMs: scan ? 90_000 : 20_000 },
      async (link) => {
        const list = await devicesOn(services, row, link, { scan });
        const overview = await readOverview(link, list);
        // A device that stopped answering makes the list again soon, to find it if it moved to another unit id.
        const gone = overview.devices.filter((d) => d.missing);
        if (gone.length) noteMissing(services, row, gone);
        const controls = await listControls(link, list);
        return { overview, controls, readAt: now };
      },
    ),
  );
}

/* Words ------------------------------------------------------------------------------------------------------------- */

/** A device's value in a few words: “52.4 V”, “Float”, “87 %”. */
export function valueWords(v: VictronValue | undefined): string | null {
  if (!v || v.value === null || v.value === '') return null;
  if (v.label) return v.label;
  if (typeof v.value === 'string') return v.value;
  const n = Math.abs(v.value) >= 100 ? Math.round(v.value) : Math.round(v.value * 10) / 10;
  return v.unit ? `${n} ${v.unit}` : String(n);
}

/** Paths a device's line leaves out: names, ids, alarms, and the state, which has its own column. */
const NOT_A_VALUE =
  /^\/(CustomName|Serial|Model|Alarms\/.*|State|StatusCode|Status|Position|FluidType|TemperatureType|Type)$/;

/** A device's key values for its line: at most three. */
export function deviceValues(d: DeviceReading): string {
  const out: string[] = [];
  for (const [path, v] of Object.entries(d.values)) {
    if (NOT_A_VALUE.test(path)) continue;
    const w = valueWords(v);
    if (w) out.push(w);
    if (out.length === 3) break;
  }
  return out.join(' · ');
}

/** A device's state in words, when it says one. */
function deviceState(d: DeviceReading): string | null {
  return d.values['/State']?.label ?? d.values['/StatusCode']?.label ?? d.values['/Status']?.label ?? null;
}

/* Worth a look ---------------------------------------------------------------------------------------------------- */

const deviceSubject = (a: { service: string; unit: number }, name: string) => ({
  id: `device:${a.service}/${a.unit}`.slice(0, 160),
  name: subjectName(name),
});

const alarmId = (a: VictronAlarm) => `${a.service}/${a.unit}${a.path}`;

function alarmLines(alarms: readonly VictronAlarm[], level: 'alarm' | 'warning'): KindNotice[] {
  const check = level === 'alarm' ? 'victron.alarm' : 'victron.warning';
  const tone = level === 'alarm' ? 'bad' : 'warn';
  return itemLines(
    alarms.filter((a) => a.level === level),
    alarmId,
    (a) => {
      const title = clip(`${a.device}: ${a.name}`, 120);
      return {
        id: lineId(level, alarmId(a).replace(/[^a-z0-9]+/gi, '-')),
        tone,
        icon: a.service === 'battery' ? 'battery' : 'power',
        title,
        detail: clip(
          welded(a)
            ? `${a.device} reports welded contacts: they may be stuck closed, so its cable may still carry power. Don’t use it and call your installer.`
            : earthFault(a)
              ? `${a.device} reports an earth fault: its earth connection failed or current is leaking away, which can make it unsafe to touch. Don’t use it and call your installer.`
              : level === 'alarm'
                ? `The GX raises an alarm on ${a.device}. Whombat can read its values and tell you what to do.`
                : `${a.device} warns about it. Nothing has stopped yet.`,
          200,
        ),
        link: {
          kind: 'ask',
          label: 'Look into it',
          question: clip(`Why does my Victron ${a.device} say “${a.name}”?`, 300),
        },
        nature: 'problem',
        check,
        subject: deviceSubject(a, a.device),
        ignore: { lifts: 'fixed', words: 'Until it’s healthy again.' },
        episode: a.path,
        ...(title.length > 40
          ? { badge: level === 'alarm' ? 'A device raises an alarm' : 'A device warns' }
          : {}),
      };
    },
    (more, subject, episode) => ({
      id: `${level}-more`,
      tone,
      icon: 'power',
      title: level === 'alarm' ? `${more.length} more alarms` : `${more.length} more warnings`,
      detail: clip(more.map((a) => `${a.device}: ${a.name}`).join(' · '), 200),
      link: { kind: 'ask', label: 'Look into it', question: 'What do the alarms on my Victron system mean?' },
      nature: 'problem',
      check,
      subject,
      episode,
      ignore: { lifts: 'newer', words: 'Until the list changes.' },
      badge: level === 'alarm' ? 'Devices raise alarms' : 'Devices warn',
    }),
  );
}

function missingLines(devices: readonly DeviceReading[]): KindNotice[] {
  return itemLines(
    devices.filter((d) => d.missing),
    (d) => `${d.service}/${d.unit}`,
    (d) => {
      const title = clip(`${d.name} isn’t answering`, 120);
      return {
        id: lineId('missing', `${d.service}-${d.unit}`),
        tone: 'warn',
        icon: 'device',
        title,
        detail:
          'The GX knew it, but it doesn’t answer any more. Check its cable and that it has power. Took it away? Ask your assistant to look for devices again.',
        link: {
          kind: 'ask',
          label: 'Look into it',
          question: clip(`Why doesn’t my Victron ${d.name} answer?`, 300),
        },
        nature: 'problem',
        check: 'victron.device_missing',
        subject: deviceSubject(d, d.name),
        ignore: { lifts: 'fixed', words: 'Until it answers again.' },
        confirm: 2,
        ...(title.length > 40 ? { badge: 'A device isn’t answering' } : {}),
      };
    },
    (more, subject, episode) => ({
      id: 'missing-more',
      tone: 'warn',
      icon: 'device',
      title: `${more.length} more devices aren’t answering`,
      detail: clip(more.map((d) => d.name).join(' · '), 200),
      nature: 'problem',
      check: 'victron.device_missing',
      subject,
      episode,
      ignore: { lifts: 'newer', words: 'Until the list changes.' },
      confirm: 2,
      badge: 'Devices aren’t answering',
    }),
  );
}

/** Worth a look: alarms first, then devices that don't answer, then warnings. */
export function victronNotices(o: GxOverview): KindNotice[] {
  return [...alarmLines(o.alarms, 'alarm'), ...missingLines(o.devices), ...alarmLines(o.alarms, 'warning')];
}

/* The Summary ----------------------------------------------------------------------------------------------------- */

/** Where the power goes now, a line each; the generator only while it runs. */
export function powerLines(o: GxOverview) {
  const f = o.flow;
  const items = [];
  if (f.soc !== null || f.battery !== null)
    items.push(
      countLine({
        id: 'battery',
        figureKey: 'battery',
        icon: 'battery',
        title: 'Battery',
        value: f.soc !== null ? `${Math.round(f.soc)} %` : '—',
        note:
          f.battery === null || Math.abs(f.battery) < 5
            ? 'Resting'
            : f.battery > 0
              ? `Charging · ${watts(f.battery)}`
              : `Discharging · ${watts(-f.battery)}`,
      }),
    );
  if (f.solar !== null)
    items.push(
      countLine({ id: 'solar', figureKey: 'solar', icon: 'power', title: 'Solar', value: watts(f.solar) }),
    );
  if (f.home !== null)
    items.push(
      countLine({ id: 'home', figureKey: 'home', icon: 'plug', title: 'House', value: watts(f.home) }),
    );
  if (f.grid !== null)
    items.push(
      countLine({
        id: 'grid',
        figureKey: 'grid',
        icon: 'network',
        title: 'Grid',
        value: watts(Math.abs(f.grid)),
        note: Math.abs(f.grid) < 5 ? 'Nothing in or out' : f.grid > 0 ? 'From the grid' : 'Fed into the grid',
      }),
    );
  if (f.generator !== null && f.generator > 5)
    items.push(
      countLine({
        id: 'generator',
        figureKey: 'generator',
        icon: 'power',
        title: 'Generator',
        value: watts(f.generator),
        note: 'Running',
      }),
    );
  return items;
}

/** The power and the battery's charge over the page's range, from the health pass's points. */
export function victronCharts(
  points: ReadonlyMap<string, RawPoint[]>,
  range: PageRange,
  now: Date,
): ChartPanel[] {
  const out: ChartPanel[] = [];
  const keys = [VICTRON_POINTS.solar, VICTRON_POINTS.home, VICTRON_POINTS.grid];
  const power = onRange(
    keys.map((k) => points.get(k) ?? []),
    range,
    now,
  );
  const [solar = [], home = [], grid = []] = power.values;
  if (drawable(solar) || drawable(home) || drawable(grid)) {
    const series: ChartPanel['series'] = [];
    const add = (
      key: string,
      label: string,
      values: (number | null)[],
      color: 'orange' | 'blue' | 'violet',
    ) => {
      if (!values.some((v) => v !== null)) return;
      const last = lastValue(values);
      series.push({
        key,
        label,
        unit: 'W',
        values,
        color,
        ...(last !== null ? { latest: watts(last) } : {}),
      });
    };
    add('solar', 'Solar', solar, 'orange');
    add('home', 'House', home, 'blue');
    add('grid', 'Grid', grid, 'violet');
    out.push({
      kind: 'chart',
      id: 'power',
      place: 'main',
      title: 'Power',
      meta: 'Grid above zero is drawn from it, below zero fed in',
      timestamps: power.timestamps,
      series,
      axis: { unit: 'W' },
    });
  }
  const soc = onRange([points.get(VICTRON_POINTS.soc) ?? []], range, now);
  const socValues = soc.values[0] ?? [];
  if (drawable(socValues)) {
    const last = lastValue(socValues);
    out.push({
      kind: 'chart',
      id: 'battery',
      place: 'main',
      title: 'Battery charge',
      timestamps: soc.timestamps,
      series: [
        {
          key: 'soc',
          label: 'Charge',
          unit: '%',
          values: socValues,
          color: 'green',
          fill: true,
          ...(last !== null ? { latest: `${Math.round(last)} %` } : {}),
        },
      ],
      ...(last !== null ? { figure: { value: `${Math.round(last)} %` } } : {}),
      axis: { min: 0, max: 100, unit: '%' },
    });
  }
  return out;
}

/** The Devices tab: every device with its kind, unit and key values. */
export function devicesPanel(o: GxOverview): ThingPagePanel {
  const alarmsOf = new Map<string, VictronAlarm[]>();
  for (const a of o.alarms)
    alarmsOf.set(`${a.service}/${a.unit}`, [...(alarmsOf.get(`${a.service}/${a.unit}`) ?? []), a]);
  const rows: ThingPageRow[] = o.devices.slice(0, 300).map((d) => {
    const alarms = alarmsOf.get(`${d.service}/${d.unit}`) ?? [];
    const worst = alarms.some((a) => a.level === 'alarm') ? 'bad' : alarms.length ? 'warn' : null;
    const state = deviceState(d);
    return {
      id: clip(`${d.service}-${d.unit}`, 200),
      cells: {
        name: { text: clip(d.name, 200), ...(d.name !== d.kind ? { note: clip(d.kind, 80) } : {}) },
        unit: { text: String(d.unit), mono: true },
        values: { text: d.missing ? '' : clip(deviceValues(d), 200) },
        state: d.missing
          ? { text: 'Not answering', tone: 'warn', dot: 'warn' }
          : {
              text: clip(state ?? (worst ? '' : 'Answering'), 200),
              dot: worst ?? 'ok',
              ...(alarms.length ? { note: clip(alarms.map((a) => a.name).join(', '), 80) } : {}),
            },
      },
    };
  });
  return {
    kind: 'table',
    id: 'devices',
    title: 'Devices',
    meta: plural(o.devices.length, 'device'),
    columns: [
      { key: 'name', label: 'Device' },
      { key: 'unit', label: 'Unit', numeric: true },
      { key: 'values', label: 'Now' },
      { key: 'state', label: 'State' },
    ],
    rows,
    empty: 'The GX lists no devices.',
  };
}

/** What a view needs besides the read: who may press, and the charts over the range. */
export interface VictronViewCtx {
  buttons: ButtonCtx;
  charts?: ChartPanel[];
}

/** An EV charger's welded contacts: they may not open. */
const welded = (a: VictronAlarm) =>
  a.service === 'evcharger' && a.path === '/Status' && a.name === EVCS_STATUS[EVCS_WELDED];
/** An EV charger's earth fault (its earth connection failing, or current leaking away): unsafe to touch or use. */
const earthFault = (a: VictronAlarm) =>
  a.service === 'evcharger' && a.path === '/Status' && [...EVCS_EARTH].some((s) => a.name === EVCS_STATUS[s]);

/**
 * The verdict, shown while nothing watched needs a look: the battery and the sun in one sentence, or an alarm the GX
 * raises (its check may be off), welded contacts with what to do.
 */
function verdictOf(o: GxOverview): string {
  const alarm =
    o.alarms.find(welded) ?? o.alarms.find(earthFault) ?? o.alarms.find((a) => a.level === 'alarm');
  if (alarm)
    return welded(alarm)
      ? `${alarm.device} reports welded contacts. Don’t use it and call your installer.`
      : earthFault(alarm)
        ? `${alarm.device} reports an earth fault. Don’t use it and call your installer.`
        : `${alarm.device} raises an alarm: ${alarm.name.toLowerCase()}.`;
  // The system's own state says a VE.Bus fault even when no device's registers do.
  if (o.system['/SystemState/State']?.value === 2)
    return 'Your Victron system reports a fault: VE.Bus fault condition.';
  const f = o.flow;
  const parts = [
    f.soc !== null ? `the battery is at ${Math.round(f.soc)} %` : null,
    f.solar !== null && f.solar >= 5 ? `solar gives ${watts(f.solar)}` : null,
  ].filter(Boolean);
  return parts.length
    ? `Your Victron system is fine: ${parts.join(' and ')}.`
    : 'Your Victron system is fine.';
}

export function victronView(r: VictronRead, ctx: VictronViewCtx): KindView {
  const o = r.overview;
  const live = liveControlsPanel(r.controls, { buttons: ctx.buttons, devices: o.devices });
  const ess = essLimitsPanel(r.controls, { buttons: ctx.buttons, devices: o.devices });
  const notices = victronNotices(o);
  const alarmNow = o.alarms.find((a) => a.level === 'alarm');
  const state = o.flow.state;
  return {
    ...slotPanels({
      live: live ? liveControls(live) : null,
      inventory: inventory({
        id: 'power-now',
        title: 'Power now',
        ...(state || o.flow.source
          ? { meta: clip([state, o.flow.source].filter(Boolean).join(' · '), 120) }
          : {}),
        items: powerLines(o),
        empty: 'The GX doesn’t report its power figures.',
      }),
      more: ctx.charts ?? [],
    }),
    notices,
    tabs: [
      { key: 'devices', label: 'Devices', count: o.devices.length, panels: [devicesPanel(o)] },
      ...(ess ? [{ key: 'ess', label: 'ESS', panels: [ess] }] : []),
    ],
    facts: [
      ...(o.flow.soc !== null ? [line(`Battery **${Math.round(o.flow.soc)} %**`)] : []),
      ...(state ? [line(`**${clip(state, 60)}**`)] : []),
    ],
    // An alarm is the badge even with its check off, so the page never says “Running fine” over it.
    ...(alarmNow
      ? { status: { status: 'ok' as const, badge: clip(`${alarmNow.device}: ${alarmNow.name}`, 40) } }
      : notices.length
        ? {}
        : { status: { status: 'ok' as const, badge: clip(state ?? 'Answering', 40) } }),
    verdict: verdictOf(o),
    actions: [],
    readAt: r.readAt,
    refreshS: REFRESH_S,
    suggestions: ['Where does my power go today?', 'Explain my ESS settings'],
  };
}

/** What the page says when the GX didn't answer. */
export function victronUnavailableView(message: string): KindView {
  return {
    ...slotPanels({
      more: [
        {
          kind: 'text',
          id: 'not-answering',
          title: 'The GX isn’t answering',
          body: clip(message, 1000),
        },
      ],
    }),
    notices: [],
    tabs: [],
    facts: [],
    actions: [],
    readAt: null,
    suggestions: [],
    problem: clip(message, 200),
  };
}

const problemText = (err: unknown) =>
  err instanceof VictronError ? err.message : 'Whombat couldn’t reach the GX just now.';

/** The GX's own screen in a browser (Remote Console), at the connection's host. */
function openOf(row: Pick<CatalogConnectionRow, 'baseUrl'>): KindView['open'] {
  try {
    // An IPv6 address's hostname already has its brackets.
    const host = new URL(row.baseUrl).hostname;
    return host ? { label: 'Open Remote Console', url: `http://${host}/` } : undefined;
  } catch {
    return undefined;
  }
}

const POINT_KEYS = Object.values(VICTRON_POINTS);

export const VICTRON_KIND: KindModule = {
  checks: VICTRON_CHECKS,
  asksFirst: 'every change asks first',
  actions: { [VICTRON_SET]: victronSet },
  describe: async (_ctx, action, input) => (action === VICTRON_SET ? describeSet(input) : null),
  prefetch: (services, row, now) =>
    latestRead(services, keyOf(row), row, () => loadVictron(services, row, now)),
  page: async ({ services, row, now, range }) => {
    const [read, points] = await Promise.all([
      latestRead(services, keyOf(row), row, () => loadVictron(services, row, now), { ttlMs: PAGE_TTL_MS }),
      readPoints(services.db, row.id, POINT_KEYS, now, RANGE_MS[range]).catch(() => null),
    ]);
    const open = openOf(row);
    if (!read.ok)
      return {
        ...victronUnavailableView(problemText(read.error)),
        refreshing: read.refreshing,
        ...(open ? { open } : {}),
      };
    return {
      ...victronView(read.value, {
        buttons: { row },
        charts: points ? victronCharts(points, range, now) : [],
      }),
      refreshing: read.refreshing,
      ...(open ? { open } : {}),
    };
  },
  seen: async (services, row, now) => {
    const r = await cachedRead(services, keyOf(row), row, () => loadVictron(services, row, now));
    const f = r.overview.flow;
    return {
      glance: {
        facts: [
          { label: 'Battery', value: f.soc !== null ? `${Math.round(f.soc)} %` : '—' },
          { label: 'Solar', value: f.solar !== null ? watts(f.solar) : '—' },
          {
            label: 'Grid',
            value: f.grid !== null ? watts(Math.abs(f.grid)) : '—',
            ...(f.grid !== null && f.grid < -5 ? { note: 'Fed in' } : {}),
          },
        ],
        line: clip(f.state ?? 'Answering', 120),
      },
      points: {
        [VICTRON_POINTS.soc]: f.soc,
        [VICTRON_POINTS.solar]: f.solar,
        [VICTRON_POINTS.grid]: f.grid,
        [VICTRON_POINTS.home]: f.home,
        [VICTRON_POINTS.battery]: f.battery,
      },
      notices: victronNotices(r.overview),
    };
  },
  unanswered: async () => 'Check that the GX is on and its Modbus TCP server is turned on.',
};
