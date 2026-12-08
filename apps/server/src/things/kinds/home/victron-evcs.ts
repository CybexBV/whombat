/**
 * A Victron EV Charging Station on its own (docs/decisions/victron.md): what it does now, this session and in total, and
 * its controls — charging on or off, its mode, the current and autostart. One read is one Modbus TCP session to the
 * station; a button is a write session of its own that checks the value against the station's limits, writes it and
 * reads it back. A fault at the station (an earth leakage, welded contacts, too hot) is worth a look from the start.
 *
 * Its own web page adds, without a sign-in (VIC-20): the firmware it found online, its Wi-Fi signal and how long it has
 * run. The health pass keeps the signal and the charging power as points and the sessions it saw (`evcs-sessions.ts`);
 * the page shows them over time and per month. A firmware update, a weak signal and a restart start off.
 */
import type { ThingControl, ThingPagePanel, ThingPageRow } from '@whombat/core';
import type { CatalogConnectionRow } from '../../../connections/types';
import { badRequest } from '../../../lib/errors';
import type { Services } from '../../../services';
import { chargerUnsafe, EV_STOPPING_NOTE, EVCS_EARTH, EVCS_WELDED } from '../../../victron/controls';
import {
  EVCS_FAULTS,
  EVCS_MODES,
  EVCS_SETTINGS,
  type EvcsChange,
  type EvcsReading,
  type EvcsSetting,
  type EvcsValue,
  OTHER_STATION,
  readEvcs,
  STATION_MANUAL_TEXT,
  setEvcs,
  stationNow,
} from '../../../victron/evcs';
import {
  keepEvcsSession,
  readEvcsSessions,
  type StoredSession,
  sessionMonths,
} from '../../../victron/evcs-sessions';
import { type EvcsWeb, evcsPageUrl, readEvcsWeb } from '../../../victron/evcs-web';
import { type SessionOptions, VictronError, withModbus } from '../../../victron/session';
import { evcsPhrase, pastTense } from '../../../victron/words';
import { readPoints } from '../../points';
import type { KindCheck, KindNotice } from '../../quiet/types';
import { drawable, lastValue, onRange, type PageRange, RANGE_MS, type RawPoint } from '../../series';
import { cap, clip, clock, dayMonth, line, plural, span, thousands, when } from '../../words';
import { cachedRead, forgetConnectionReads, latestRead } from '../read';
import type { KindAction, KindActionInput, KindActionWords, KindModule } from '../registry';
import { countLine, inventory, liveControls, slotPanels } from '../slots';
import type { ChartPanel, KindView } from '../types';
import { type ButtonCtx, button, type ThingPageButton } from './shapes';
import { victronApiError, watts } from './victron-controls';

export const EVCS_CHECKS: readonly KindCheck[] = [
  // A fault stops charging and may be a safety matter (earth leakage, welded contacts).
  {
    check: 'victron_evcs.fault',
    name: 'Faults at the charging station',
    nature: 'problem',
    perItem: false,
    startsOn: true,
  },
  // Information: the person installs it on the station's own page.
  {
    check: 'victron_evcs.firmware',
    name: 'Firmware updates',
    nature: 'fyi',
    perItem: false,
    startsOn: false,
  },
  // A weak signal can be why it stops answering; not answering is `conn.answers`, which starts on.
  { check: 'victron_evcs.wifi', name: 'A weak Wi-Fi signal', nature: 'fyi', perItem: false, startsOn: false },
  // A power cut, an update or a hang it came out of: worth knowing when it keeps happening.
  { check: 'victron_evcs.restart', name: 'Restarts', nature: 'fyi', perItem: false, startsOn: false },
];

/** The checks that read the station's web page: a pass without it didn't see them. */
const WEB_CHECKS = ['victron_evcs.firmware', 'victron_evcs.wifi', 'victron_evcs.restart'];

/** The points the health pass keeps. */
export const EVCS_POINTS = { power: 'ev_w', session: 'session_kwh', wifi: 'wifi_dbm' } as const;

/** At or below this the signal is weak: Wi-Fi drops out there. */
export const WEAK_WIFI_DBM = -80;
/** A restart is worth a line for this long. */
const RESTART_SHOWN_MS = 24 * 3600_000;
/** How far back the page lists sessions: a year of months. */
const SESSIONS_SHOWN_MS = 366 * 86_400_000;

const SET = 'set';
const WHAT = 'the charging station';
const SESSION: Pick<SessionOptions, 'what' | 'unitId'> = { what: 'The charging station', unitId: 1 };
const PAGE_TTL_MS = 10_000;

const keyOf = (row: Pick<CatalogConnectionRow, 'id'>) => `victron-evcs:${row.id}`;

export interface EvcsRead {
  reading: EvcsReading;
  /** What its web page said; null when it didn't answer there (absent: not asked). */
  web?: EvcsWeb | null;
  readAt: Date;
}

export async function loadEvcs(services: Services, row: CatalogConnectionRow, now: Date): Promise<EvcsRead> {
  const [reading, web] = await Promise.all([
    withModbus(services, row, { ...SESSION, effect: 'things.read', writes: false }, (link) => readEvcs(link)),
    readEvcsWeb(services, row.baseUrl),
  ]);
  return { reading, web, readAt: now };
}

const MODE_WORDS: Readonly<Record<string, string>> = {
  manual: 'Manual',
  auto: 'Auto',
  scheduled: 'Scheduled',
};

/** “2.4 kWh”, “1,835 kWh”. */
const kwh = (n: number) => `${n >= 100 ? thousands(Math.round(n)) : Math.round(n * 10) / 10} kWh`;

/** The lowest current the station takes. */
const minOf = (r: EvcsReading) => r.minCurrent ?? 6;

/** A setting's value in the page's words. */
export function evcsValueWords(setting: EvcsSetting, v: EvcsValue | null): string {
  if (v === null) return 'Not known';
  if (setting === 'mode') return MODE_WORDS[String(v)] ?? String(v);
  if (setting === 'current') return `${v} A`;
  return v ? 'On' : 'Off';
}

/* Worth a look ------------------------------------------------------------------------------------------------------ */

export function evcsNotices(r: EvcsReading): KindNotice[] {
  if (!EVCS_FAULTS.has(r.status)) return [];
  const title = clip(`The charging station reports: ${r.statusText}`, 120);
  return [
    {
      id: 'fault',
      tone: 'bad',
      icon: 'plug',
      title,
      // Welded contacts may not open, and an earth fault can make it unsafe to touch: only an installer should look.
      detail:
        r.status === EVCS_WELDED
          ? 'Its power contacts may be stuck closed, so it may not have stopped and its cable may still carry power. Don’t use it and call your installer.'
          : EVCS_EARTH.has(r.status)
            ? 'It found a fault in its earth connection or current leaking away, which can make it unsafe to touch. Don’t use it and call your installer.'
            : 'It stopped charging because of a fault. Check the cable and the car, and call an installer if it stays.',
      link: {
        kind: 'ask',
        label: 'Look into it',
        question: clip(`My Victron charging station says “${r.statusText}”. What should I do?`, 300),
      },
      nature: 'problem',
      check: 'victron_evcs.fault',
      ignore: { lifts: 'fixed', words: 'Until it’s healthy again.' },
      episode: String(r.status),
      ...(title.length > 40 ? { badge: 'A fault at the station' } : {}),
    },
  ];
}

/** When the station last started, from how long it has run (null: it didn't say). */
export function evcsBootAt(web: EvcsWeb | null | undefined, readAt: Date): Date | null {
  return web?.uptimeS == null ? null : new Date(readAt.getTime() - web.uptimeS * 1000);
}

/**
 * What its web page tells (VIC-20): firmware ready to install, a weak Wi-Fi signal, a restart in the last day. Each
 * check starts off. None while it updates: it restarts and its signal drops as part of that.
 */
export function evcsWebNotices(
  r: Pick<EvcsReading, 'firmware'>,
  web: EvcsWeb | null | undefined,
  ctx: { readAt: Date; now: Date; timeZone: string; pageUrl: string | null },
): KindNotice[] {
  if (!web || web.updating) return [];
  const out: KindNotice[] = [];
  if (web.available)
    out.push({
      id: 'firmware',
      tone: 'info',
      icon: 'update',
      title: clip(`Firmware ${web.available} is ready for the charging station`, 120),
      detail: clip(
        `It runs ${web.firmware ?? r.firmware}. To install it, open the station’s page, sign in and press Update. It doesn’t charge while it updates.`,
        200,
      ),
      ...(ctx.pageUrl ? { link: { kind: 'url' as const, label: 'Open its page', url: ctx.pageUrl } } : {}),
      nature: 'fyi',
      check: 'victron_evcs.firmware',
      ignore: { lifts: 'newer', words: 'Until there’s newer firmware.' },
      episode: web.available,
      badge: 'Firmware update ready',
    });
  if (web.wifiDbm !== null && web.wifiDbm <= WEAK_WIFI_DBM)
    out.push({
      id: 'wifi',
      tone: 'info',
      icon: 'network',
      title: 'The charging station’s Wi-Fi signal is weak',
      detail: `Its signal is ${web.wifiDbm} dBm. A weak signal can make it stop answering: move the access point closer or connect it with a cable.`,
      nature: 'fyi',
      check: 'victron_evcs.wifi',
      ignore: { lifts: 'fixed', words: 'Until the signal is better.' },
      confirm: 2,
      badge: 'Weak Wi-Fi signal',
    });
  const boot = evcsBootAt(web, ctx.readAt);
  if (boot && ctx.now.getTime() - boot.getTime() < RESTART_SHOWN_MS)
    out.push({
      id: 'restart',
      tone: 'info',
      icon: 'power',
      title: 'The charging station started again',
      detail: `Running again since ${clock(boot, ctx.timeZone)} on ${dayMonth(boot, ctx.timeZone)}. A power cut, an update or a hang can cause it; if it keeps happening, check its power and Wi-Fi.`,
      nature: 'fyi',
      check: 'victron_evcs.restart',
      ignore: { lifts: 'newer', words: 'Until it restarts again.' },
      // The start is worked out from the uptime, so it moves by a few seconds from read to read.
      episode: new Date(Math.round(boot.getTime() / 600_000) * 600_000).toISOString(),
    });
  return out;
}

/** The signal in a word: what people call good, fair or weak. */
export function wifiWord(dbm: number): string {
  if (dbm > -67) return 'Good';
  if (dbm > WEAK_WIFI_DBM) return 'Fair';
  return 'Weak';
}

/** The station itself: its firmware, Wi-Fi, how long it has run and its serial. */
export function stationPanel(read: EvcsRead, now: Date, timeZone: string): ThingPagePanel {
  const r = read.reading;
  const web = read.web;
  const boot = evcsBootAt(web, read.readAt);
  const firmware = web?.updating
    ? `${r.firmware} · Updating now`
    : web?.available
      ? `${r.firmware} · ${web.available} is ready`
      : r.firmware;
  return {
    kind: 'facts',
    id: 'station',
    place: 'side',
    title: 'The station',
    items: [
      ...(r.model ? [{ label: 'Model', value: clip(r.model, 200) }] : []),
      { label: 'Firmware', value: clip(firmware, 200) },
      ...(web?.wifiDbm != null
        ? [{ label: 'Wi-Fi', value: `${wifiWord(web.wifiDbm)} · ${web.wifiDbm} dBm` }]
        : []),
      ...(boot ? [{ label: 'Running since', value: clip(when(boot, now, timeZone), 200) }] : []),
      // Its page didn't answer (port 80 not allowed, or an older firmware): firmware ready and Wi-Fi aren't known.
      ...(web === null ? [{ label: 'Its web page', value: 'Not answering' }] : []),
      ...(r.serial ? [{ label: 'Serial', value: clip(r.serial, 200), mono: true }] : []),
    ],
  };
}

/** The charging power and the Wi-Fi signal over the page's range, from the health pass's points. */
export function evcsCharts(
  points: ReadonlyMap<string, RawPoint[]>,
  range: PageRange,
  now: Date,
): ChartPanel[] {
  const out: ChartPanel[] = [];
  const power = onRange([points.get(EVCS_POINTS.power) ?? []], range, now);
  const watts0 = power.values[0] ?? [];
  if (drawable(watts0)) {
    const last = lastValue(watts0);
    out.push({
      kind: 'chart',
      id: 'power',
      place: 'main',
      title: 'Charging power',
      timestamps: power.timestamps,
      series: [
        {
          key: 'power',
          label: 'Power',
          unit: 'W',
          values: watts0,
          color: 'orange',
          fill: true,
          ...(last !== null ? { latest: watts(last) } : {}),
        },
      ],
      axis: { min: 0, unit: 'W' },
    });
  }
  const wifi = onRange([points.get(EVCS_POINTS.wifi) ?? []], range, now);
  const dbm = wifi.values[0] ?? [];
  if (drawable(dbm)) {
    const last = lastValue(dbm);
    const rounded = last === null ? null : Math.round(last);
    out.push({
      kind: 'chart',
      id: 'wifi',
      place: 'main',
      title: 'Wi-Fi signal',
      meta: 'Higher is better; below −80 dBm it drops out',
      timestamps: wifi.timestamps,
      series: [
        {
          key: 'wifi',
          label: 'Signal',
          unit: 'dBm',
          values: dbm,
          color: 'blue',
          ...(rounded !== null ? { latest: `${rounded} dBm` } : {}),
        },
      ],
      ...(rounded !== null ? { figure: { value: `${rounded} dBm`, rest: wifiWord(rounded) } } : {}),
      line: { value: WEAK_WIFI_DBM, label: 'Weak' },
      axis: { unit: 'dBm' },
    });
  }
  return out;
}

/** When a session started, as a person reads it: “Today 17:05”, “8 Dec, 17:05”. */
function startedWords(at: Date, now: Date, timeZone: string): string {
  const w = when(at, now, timeZone);
  return /^\d/.test(w) ? `${w}, ${clock(at, timeZone)}` : w;
}

/** The charging time, short: “2 h 10 min”, “45 min”. */
export function chargedFor(s: number): string {
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** The kWh per month over the last year and the last sessions (VIC-20); none until a session was seen. */
export function sessionPanels(
  sessions: readonly StoredSession[],
  now: Date,
  timeZone: string,
): ThingPagePanel[] {
  // A session the station counted nothing in (a car plugged in and out) isn't one to list.
  const real = sessions.filter((s) => s.energyKwh >= 0.01);
  if (!real.length) return [];
  const months = sessionMonths(real, now, timeZone);
  const thisMonth = months[months.length - 1];
  const rows: ThingPageRow[] = real.slice(0, 20).map((s) => ({
    id: s.startedAt.toISOString(),
    cells: {
      started: { text: clip(startedWords(s.startedAt, now, timeZone), 200) },
      charged: { text: chargedFor(s.chargingS) },
      energy: { text: kwh(s.energyKwh) },
      state: s.endedAt ? { text: 'Done', dot: 'off' } : { text: 'Going on', dot: 'ok' },
    },
  }));
  return [
    {
      kind: 'chart',
      id: 'months',
      place: 'main',
      title: 'Charged per month',
      meta: 'From the sessions Whombat saw',
      timestamps: months.map((m) => m.at.toISOString()),
      labels: months.map((m) => m.label),
      style: 'bars',
      series: [
        { key: 'kwh', label: 'Energy', unit: 'kWh', values: months.map((m) => m.kwh), color: 'green' },
      ],
      ...(thisMonth
        ? {
            figure: {
              value: kwh(thisMonth.kwh),
              rest: `this month · ${plural(thisMonth.sessions, 'session')}`,
            },
          }
        : {}),
      axis: { min: 0, unit: 'kWh' },
    },
    {
      kind: 'table',
      id: 'sessions',
      place: 'main',
      title: 'Charging sessions',
      meta: real.length > 20 ? 'The last 20' : plural(real.length, 'session'),
      columns: [
        { key: 'started', label: 'Started' },
        { key: 'charged', label: 'Charged for', numeric: true },
        { key: 'energy', label: 'Energy', numeric: true },
        { key: 'state', label: 'State' },
      ],
      rows,
    },
  ];
}

/* The page ---------------------------------------------------------------------------------------------------------- */

export function evcsControls(r: EvcsReading, buttons: ButtonCtx): ThingControl[] {
  // Each press is bound to the station the page shows (its serial): another one at the address since is left alone.
  const btn = (spec: Omit<ThingPageButton, 'allowed' | 'reason'>) =>
    button(buttons, { ...spec, target: `${spec.target}~${r.serial}` });
  const min = minOf(r);
  const max = Math.max(min, r.maxCurrent);
  const controls: ThingControl[] = [
    {
      id: 'charging',
      label: 'Charging',
      icon: 'plug',
      // Switched off, it lowers its current and opens its contactor a moment later: until then it still draws power.
      state: r.charging ? 'On' : r.power > 0 ? 'Stopping' : 'Off',
      on: r.charging,
      toggle: btn({
        action: SET,
        target: 'charging',
        value: !r.charging,
        label: r.charging ? 'Stop' : 'Start',
      }),
    },
    {
      id: 'mode',
      label: 'Mode',
      icon: 'switch',
      state: evcsValueWords('mode', r.mode),
      buttons: EVCS_MODES.filter((m) => m !== r.mode).map((m) =>
        btn({ action: SET, target: 'mode', value: m, label: MODE_WORDS[m] ?? m }),
      ),
    },
    // The current is the manual mode's (Auto and Scheduled set their own), and a station that doesn't say its lowest
    // current now can't be given one: the tile says why.
    r.mode !== 'manual' || r.minUnknown
      ? {
          id: 'current',
          label: 'Charging current',
          icon: 'plug',
          state: clip(
            `${r.setCurrent} A · ${r.mode !== 'manual' ? 'Only in Manual mode' : 'Lowest current not known'}`,
            60,
          ),
        }
      : {
          id: 'current',
          label: 'Charging current',
          icon: 'plug',
          state: clip(`${r.setCurrent} A · up to ${r.maxCurrent} A`, 60),
          stepper: {
            value: Math.min(max, Math.max(min, r.setCurrent)),
            min,
            max,
            step: 1,
            unit: 'A',
            button: btn({ action: SET, target: 'current', label: 'Set current' }),
          },
        },
    {
      id: 'autostart',
      label: 'Start by itself',
      icon: 'switch',
      state: r.autostart ? 'On' : 'Off',
      on: r.autostart,
      toggle: btn({
        action: SET,
        target: 'autostart',
        value: !r.autostart,
        label: r.autostart ? 'Turn off' : 'Turn on',
      }),
    },
  ];
  // Welded contacts may not open, and a station that didn't say its serial can't be held to: nothing is offered to
  // change, and each tile says why.
  const why =
    r.status === EVCS_WELDED
      ? 'Welded contacts: call your installer'
      : EVCS_EARTH.has(r.status)
        ? 'Earth fault: call your installer'
        : !r.serial
          ? 'Look again in a moment'
          : null;
  if (!why) return controls;
  return controls.map(({ toggle: _t, buttons: _b, stepper: _s, ...c }) => ({
    ...c,
    state: clip(`${c.state} · ${why}`, 60),
  }));
}

/** What a view needs besides the read: the reader's clock and zone, the charts over the range and the sessions. */
export interface EvcsViewCtx {
  now: Date;
  timeZone: string;
  charts?: ChartPanel[];
  sessions?: readonly StoredSession[];
  pageUrl?: string | null;
}

export function evcsView(read: EvcsRead, buttons: ButtonCtx, ctx?: EvcsViewCtx): KindView {
  const r = read.reading;
  const notices = [
    ...evcsNotices(r),
    ...(ctx
      ? evcsWebNotices(r, read.web, {
          readAt: read.readAt,
          now: ctx.now,
          timeZone: ctx.timeZone,
          pageUrl: ctx.pageUrl ?? null,
        })
      : []),
  ];
  const name = r.name || r.model || 'Charging station';
  return {
    ...slotPanels({
      live: liveControls({
        id: 'controls',
        title: 'Controls',
        groups: [{ id: 'station', title: clip(name, 60), items: evcsControls(r, buttons) }],
      }),
      inventory: inventory({
        id: 'charging-now',
        title: 'Charging now',
        meta: clip(r.statusText, 120),
        items: [
          countLine({
            id: 'power',
            figureKey: 'power',
            icon: 'power',
            title: 'Power',
            value: watts(r.power),
          }),
          countLine({
            id: 'session',
            figureKey: 'session',
            icon: 'battery',
            title: 'This session',
            value: kwh(r.sessionEnergy),
            ...(r.sessionTime > 0 ? { note: span(r.sessionTime * 1000) } : {}),
          }),
          countLine({
            id: 'total',
            figureKey: 'total',
            icon: 'plug',
            title: 'In total',
            value: kwh(r.totalEnergy),
          }),
        ],
      }),
      more: ctx
        ? [
            ...(ctx.charts ?? []),
            ...sessionPanels(ctx.sessions ?? [], ctx.now, ctx.timeZone),
            stationPanel(read, ctx.now, ctx.timeZone),
          ]
        : [],
    }),
    notices,
    tabs: [],
    facts: [
      ...(r.model ? [line(`${clip(r.model, 40)} **${clip(r.firmware, 20)}**`)] : []),
      line(`**${clip(r.statusText, 60)}**`),
      ...(read.web?.available && !read.web.updating
        ? [line(`Firmware ${clip(read.web.available, 20)} is ready`)]
        : []),
    ],
    // Its state is the badge, a fault too: with the fault check off the page doesn't say “Running fine” over it.
    status: { status: 'ok' as const, badge: clip(r.statusText, 40) },
    // A fault is said whether or not its notice is watched; welded contacts with what to do.
    verdict:
      r.status === EVCS_WELDED
        ? 'The charging station reports welded contacts. Don’t use it and call your installer.'
        : EVCS_EARTH.has(r.status)
          ? 'The charging station reports an earth fault. Don’t use it and call your installer.'
          : EVCS_FAULTS.has(r.status)
            ? `The charging station reports a fault: ${r.statusText.toLowerCase()}.`
            : r.charging && r.power > 0
              ? `Charging the car at ${watts(r.power)}: ${kwh(r.sessionEnergy)} so far.`
              : `The charging station is fine: ${r.statusText.toLowerCase()}.`,
    actions: [],
    readAt: read.readAt,
    refreshS: 15,
    suggestions: ['How much did I charge this week?', 'When does the car charge?'],
  };
}

export function evcsUnavailableView(message: string): KindView {
  return {
    ...slotPanels({
      more: [
        {
          kind: 'text',
          id: 'not-answering',
          title: 'The charging station isn’t answering',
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

/* The action -------------------------------------------------------------------------------------------------------- */

/** The setting a press means and its value, checked against the station's limits in plain words. */
/** An Undo's target names the station it was made on: `current~HQ2207ABCDE`. */
function evcsTarget(target: unknown): { setting: string; station?: string } | null {
  if (typeof target !== 'string') return null;
  const at = target.indexOf('~');
  return at < 0 ? { setting: target } : { setting: target.slice(0, at), station: target.slice(at + 1) };
}

export function planEvcs(
  r: EvcsReading,
  target: unknown,
  value: unknown,
): { setting: EvcsSetting; value: EvcsValue } {
  const t = evcsTarget(target);
  if (!t || !(EVCS_SETTINGS as readonly string[]).includes(t.setting)) throw badRequest('Say which setting.');
  const setting = t.setting as EvcsSetting;
  if (setting === 'mode') {
    if (typeof value !== 'string' || !(EVCS_MODES as readonly string[]).includes(value))
      throw badRequest('Choose manual, auto or scheduled.');
    return { setting, value: value as EvcsValue };
  }
  if (setting === 'current') {
    // Auto and Scheduled set their own current: only Manual mode's can be changed.
    if (r.mode !== 'manual') throw new VictronError('refused', STATION_MANUAL_TEXT);
    const n = typeof value === 'number' ? value : Number.NaN;
    if (!Number.isInteger(n) || n < minOf(r) || n > r.maxCurrent)
      throw badRequest(`Choose a current from ${minOf(r)} to ${r.maxCurrent} A.`);
    return { setting, value: n };
  }
  if (typeof value !== 'boolean') throw badRequest('It is on or off.');
  return { setting, value };
}

export function evcsResult(change: EvcsChange) {
  const phrase = evcsPhrase(change.setting, change.value) ?? `change the ${change.setting}`;
  const title = clip(pastTense(phrase), 200);
  const detail = change.before === null ? undefined : evcsValueWords(change.setting, change.before);
  if (!change.taken)
    return {
      message: clip(
        `Whombat asked ${WHAT} to ${phrase}, but it hasn’t shown the change yet. Look again in a moment.`,
        300,
      ),
      // Done recently keeps what was asked, not a change the station never showed.
      title: clip(`Asked ${WHAT} to ${phrase}`, 200),
      uncertain: true as const,
      ...(detail ? { detail } : {}),
    };
  // Undo puts it back only on this station (known by its serial), while it still shows what the change left.
  const undo =
    change.serial !== '' &&
    change.undoable &&
    change.before !== null &&
    change.after !== null &&
    change.before !== change.after
      ? {
          target: `${change.setting}~${change.serial}`,
          value: change.before,
          expect: change.after,
        }
      : undefined;
  const stopping = change.setting === 'charging' && change.value === false ? ` ${EV_STOPPING_NOTE}` : '';
  return { message: `${title}.${stopping}`, title, ...(detail ? { detail } : {}), ...(undo ? { undo } : {}) };
}

const evcsSet: KindAction = async ({ services, row }, { target, value, expect }) => {
  if (value === undefined) throw badRequest('Say what to set it to.');
  try {
    return await withModbus(
      services,
      row,
      { ...SESSION, effect: 'things.action', writes: true },
      async (link) => {
        const before = await readEvcs(link);
        // Welded contacts may still carry power, an earth fault can make it unsafe: never “already off”, nothing changed.
        const unsafe = chargerUnsafe(before.status);
        if (unsafe) throw new VictronError('refused', unsafe);
        const plan = planEvcs(before, target, value);
        // A press from a page that showed another station is left alone, “already so” too.
        const station = evcsTarget(target)?.station;
        if (station !== undefined && station !== before.serial)
          throw new VictronError('refused', OTHER_STATION);
        // Already so only as the station says it just now: it may have been changed from its own app meanwhile.
        const now = await stationNow(link, plan.setting);
        if (expect === undefined && now === plan.value)
          return {
            // Off but still drawing for a moment: a second Stop says it is stopping, not that it stopped.
            message: `It is already ${evcsValueWords(plan.setting, plan.value).toLowerCase()}.${
              plan.setting === 'charging' && plan.value === false && before.power > 0
                ? ` ${EV_STOPPING_NOTE}`
                : ''
            }`,
            title: clip(pastTense(evcsPhrase(plan.setting, plan.value) ?? 'change it'), 200),
            unchanged: true,
          };
        return evcsResult(
          await setEvcs(link, plan.setting, plan.value, {
            ...(expect !== undefined ? { expect } : {}),
            ...(station !== undefined ? { station } : {}),
          }),
        );
      },
    );
  } catch (err) {
    throw victronApiError(err, WHAT);
  } finally {
    forgetConnectionReads(services, row.id);
  }
};

export function describeEvcs(input: KindActionInput): KindActionWords | null {
  const t = evcsTarget(input.target);
  if (!t || input.value === undefined) return null;
  const phrase = evcsPhrase(t.setting, input.value);
  return phrase ? { title: clip(cap(phrase), 120), lines: [] } : null;
}

const problemText = (err: unknown) =>
  err instanceof VictronError ? err.message : 'Whombat couldn’t reach the charging station just now.';

const POINT_KEYS = Object.values(EVCS_POINTS);

/** The station's firmware for the change log, by the name people know it by. */
export function evcsTracked(r: EvcsReading) {
  return { firmware: { [clip(r.name || r.model || 'Charging station', 160)]: r.firmware } };
}

export const EVCS_KIND: KindModule = {
  checks: EVCS_CHECKS,
  asksFirst: 'every change asks first',
  actions: { [SET]: evcsSet },
  describe: async (_ctx, action, input) => (action === SET ? describeEvcs(input) : null),
  prefetch: (services, row, now) => latestRead(services, keyOf(row), row, () => loadEvcs(services, row, now)),
  page: async ({ services, row, now, range, timeZone }) => {
    const [read, points, sessions] = await Promise.all([
      latestRead(services, keyOf(row), row, () => loadEvcs(services, row, now), { ttlMs: PAGE_TTL_MS }),
      readPoints(services.db, row.id, POINT_KEYS, now, RANGE_MS[range]).catch(() => null),
      readEvcsSessions(services.db, row.id, new Date(now.getTime() - SESSIONS_SHOWN_MS)).catch(() => []),
    ]);
    const pageUrl = evcsPageUrl(row.baseUrl);
    const open = pageUrl ? { open: { label: 'Open its page', url: pageUrl } } : {};
    if (!read.ok)
      return { ...evcsUnavailableView(problemText(read.error)), refreshing: read.refreshing, ...open };
    return {
      ...evcsView(
        read.value,
        { row },
        {
          now,
          timeZone,
          charts: points ? evcsCharts(points, range, now) : [],
          sessions,
          pageUrl,
        },
      ),
      refreshing: read.refreshing,
      ...open,
    };
  },
  seen: async (services, row, now, timeZone) => {
    const read = await cachedRead(services, keyOf(row), row, () => loadEvcs(services, row, now));
    const r = read.reading;
    const web = read.web ?? null;
    return {
      glance: {
        facts: [
          { label: 'Status', value: clip(r.statusText, 40) },
          { label: 'Power', value: watts(r.power) },
          { label: 'Session', value: kwh(r.sessionEnergy) },
        ],
        line: clip(r.statusText, 120),
      },
      points: {
        [EVCS_POINTS.power]: r.power,
        [EVCS_POINTS.session]: r.sessionEnergy,
        // Only while it says one: a gap, not a line at 0, when its page didn't answer.
        ...(web?.wifiDbm != null ? { [EVCS_POINTS.wifi]: web.wifiDbm } : {}),
      },
      notices: [
        ...evcsNotices(r),
        ...evcsWebNotices(r, web, { readAt: read.readAt, now, timeZone, pageUrl: evcsPageUrl(row.baseUrl) }),
      ],
      // Its page didn't answer: what it said before stands, and an Ignore of those lines doesn't end.
      ...(web ? {} : { skipped: WEB_CHECKS }),
      tracked: evcsTracked(r),
      keep: (tx) => keepEvcsSession(tx, row.id, r, read.readAt),
    };
  },
  unanswered: async () => 'Check that the charging station is on and its Modbus TCP server is turned on.',
};
