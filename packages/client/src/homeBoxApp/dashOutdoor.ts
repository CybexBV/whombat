/**
 * A Home dashboard's outdoor widgets, as both apps draw them: the weather forecast the Home box shares with its
 * dashboards (Home API 2.38), garden watering from the water workflow (2.33) and the alarm's status (2.34). Pure: the
 * cards read through `dashOutdoorReact.ts`.
 *
 * Nothing here claims more than the box said. A forecast shows only its own hours, with its source and age, and says
 * when it is out of date; watering and the alarm are rehearsals, and every view says so. Controls are exactly those the
 * workflow and the alarm offer the person now.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type {
  AlarmBlocker,
  AlarmStatus,
  AlarmStatusOutput,
  DashboardView,
  HomeApiVersion,
  HomeRole,
  HomeRoute,
  WaterHistoryRow,
  WaterQueueRow,
  WaterRunRow,
  WorkflowsOutput,
  WorkflowsSummary,
} from '@whombat/home-api/v2';
import { HOME_SOURCES_SETUP_MINOR } from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { type DashOutdoorWords, dashOutdoorWords } from '../i18n/messages/dashOutdoor';
import { type HomeAlarmAccess, homeAlarmFresh, homeAlarmView, homeAlarmWords } from './alarm';
import { homeAlarmLiveWords } from './alarmLive';
import type { HomeAppApi } from './api';
import { fillWords } from './words';
import {
  type HomeWorkflowsAccess,
  homeWorkflowHeld,
  homeWorkflowItemKey,
  homeWorkflowItemLabel,
  homeWorkflowItemsOf,
  homeWorkflowNamesOf,
  homeWorkflowReasonText,
  homeWorkflowsWords,
  homeWorkflowWhen,
} from './workflows';
import { type HomeWorkflowControlView, homeWorkflowFamilyControls } from './workflowsControls';

export { type DashOutdoorWords, dashOutdoorWords };

/** Who asks, how and in which session, as the open Home box tells it. */
export interface DashOutdoorPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person; null while none is open. */
  person: string | null;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/* Weather ------------------------------------------------------------------------------------------------------- */

export type DashForecast = NonNullable<DashboardView['forecast']>;
export type DashSky = DashForecast['hours'][number]['sky'];

/** A forecast older than this says it may be out of date. */
export const DASH_FORECAST_STALE_MS = 3 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

export interface DashForecastHour {
  key: string;
  /** “Now” for the hour under way, else its time in the home's clock. */
  label: string;
  sky: DashSky;
  temperature: string;
  rain: string;
  /** Rain this likely or more is drawn as likely. */
  wet: boolean;
  spoken: string;
}

export type DashWeatherView =
  | { state: 'older' | 'none' | 'past'; text: string; source: string | null }
  | {
      state: 'shown';
      source: string;
      sky: DashSky;
      /** `8 °C` */
      temperature: string;
      /** `Partly cloudy · 5° to 8° until 23:00` */
      line: string;
      hours: readonly DashForecastHour[];
      /** `Rain likely around 21:00 · Updated 17:55` */
      foot: string;
      stale: boolean;
    };

/** Rain this likely (percent) is “likely”. */
export const DASH_RAIN_LIKELY = 50;

function whole(n: number, o: HomeViewOptions): string {
  // Intl writes the minus sign the locale uses; −0 reads as 0.
  return new Intl.NumberFormat(formatLocaleOf(o.locale), { maximumFractionDigits: 0 }).format(
    Math.round(n) || 0,
  );
}

function percent(n: number, o: HomeViewOptions): string {
  return new Intl.NumberFormat(formatLocaleOf(o.locale), {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(Math.round(n) / 100);
}

/**
 * The forecast as the card draws it at `now`: `undefined` is a Home box older than 2.38, `null` one without a forecast
 * to share. Hours already over are left out. `minor`: from 2.60 the owner switches it on in Settings.
 */
export function dashWeatherView(
  forecast: DashForecast | null | undefined,
  now: number,
  o: HomeViewOptions,
  minor: number | null = null,
): DashWeatherView {
  const w = dashOutdoorWords(o.locale).weather;
  if (forecast === undefined) return { state: 'older', text: w.older, source: null };
  if (forecast === null) {
    const text = minor !== null && minor >= HOME_SOURCES_SETUP_MINOR ? w.noneYet : w.none;
    return { state: 'none', text, source: null };
  }
  const hours = [...forecast.hours]
    .filter((h) => Number.isFinite(Date.parse(h.at)) && Date.parse(h.at) + HOUR_MS > now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const first = hours[0];
  const last = hours.at(-1);
  if (!first || !last) return { state: 'past', text: w.past, source: forecast.source };
  const temps = hours.map((h) => h.temperature);
  const line = [
    w.sky[first.sky],
    fillWords(w.range, {
      low: whole(Math.min(...temps), o),
      high: whole(Math.max(...temps), o),
      time: homeClock(last.at, o),
    }),
  ].join(' · ');
  const wet = hours.find((h) => h.rain >= DASH_RAIN_LIKELY);
  const updated = Date.parse(forecast.updated);
  const stale = !Number.isFinite(updated) || now - updated > DASH_FORECAST_STALE_MS;
  const age = fillWords(stale ? w.stale : w.updated, { time: homeClock(forecast.updated, o) });
  const foot = [wet ? fillWords(w.rainAt, { time: homeClock(wet.at, o) }) : w.dry, age].join(' · ');
  return {
    state: 'shown',
    source: forecast.source,
    sky: first.sky,
    temperature: `${whole(first.temperature, o)} °C`,
    line,
    hours: hours.map((h) => {
      const label = Date.parse(h.at) <= now ? w.now : homeClock(h.at, o);
      const temperature = `${whole(h.temperature, o)}°`;
      const rain = percent(h.rain, o);
      return {
        key: h.at,
        label,
        sky: h.sky,
        temperature,
        rain,
        wet: h.rain >= DASH_RAIN_LIKELY,
        spoken: [label, w.sky[h.sky], temperature, fillWords(w.rainSpoken, { chance: rain })].join(', '),
      };
    }),
    foot,
    stale,
  };
}

/* Garden watering ----------------------------------------------------------------------------------------------- */

export interface DashGardenZone {
  key: string;
  label: string;
  /** What it does now and what the person holds of it. */
  detail: string;
  watering: boolean;
  /** A rehearsal run of the shortest length, when the person may start one. */
  run: { view: HomeWorkflowControlView; length: number; spoken: string } | null;
}

export type DashGardenView =
  | { state: 'older' | 'loading' | 'failed'; text: string }
  | {
      state: 'none' | 'off' | 'invalid' | 'unreadable' | 'shown';
      /** `Watering now`, `Waiting to water`, `Not watering`; for a setup that isn't running, what stops it. */
      headline: string;
      line: string | null;
      zones: readonly DashGardenZone[];
      /** Stop all watering, when the person may (anyone may, while water is set up). */
      stop: HomeWorkflowControlView | null;
      /** Rehearsal only: always shown once water answers. */
      foot: string;
      revision: number;
    };

/** The water parts the card reads besides the summary. */
export const DASH_GARDEN_PARTS = ['runs', 'queue', 'history'] as const;

/** Garden watering as the card draws it, from the water summary and the runs, queue and history read. */
export function dashGardenView(input: {
  access: HomeWorkflowsAccess;
  summary: WorkflowsSummary | null;
  pages: readonly WorkflowsOutput[];
  loading: boolean;
  failed: boolean;
  now: number;
  o: HomeViewOptions;
}): DashGardenView {
  const { access, summary, now, o } = input;
  const w = dashOutdoorWords(o.locale).garden;
  if (access.view !== 'shown') return { state: 'older', text: w.older };
  if (summary?.kind !== 'water') {
    if (input.failed) return { state: 'failed', text: w.failed };
    return { state: 'loading', text: dashOutdoorWords(o.locale).loading };
  }
  const pages = input.pages.filter((p) => p.kind === 'water');
  const runs = pages.flatMap((p) => (p.part === 'runs' ? p.runs : [])) as WaterRunRow[];
  const queue = pages.flatMap((p) => (p.part === 'queue' ? p.queue : [])) as WaterQueueRow[];
  const history = pages
    .flatMap((p) => (p.part === 'history' ? p.history : []))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) as WaterHistoryRow[];

  const held = homeWorkflowHeld(summary, now);
  const names = homeWorkflowNamesOf({ held });
  const items = homeWorkflowItemsOf([summary, ...pages]);
  for (const it of held?.items ?? []) items.set(homeWorkflowItemKey(it.ref), it.ref);
  const state = summary.setup;
  const controls = homeWorkflowFamilyControls(access, state, items, names, o, { held, pages });
  const stop = controls.family.find((c) => c.stop) ?? null;
  const watering = new Set(runs.map((r) => r.zone));
  const label = (zone: string) => homeWorkflowItemLabel({ item: 'zone', id: zone }, 'water', names, o);

  const zones = controls.zones.map((z): DashGardenZone => {
    const view = z.controls.find((c) => c.offer.action === 'water.run') ?? null;
    const length = view?.lengths[0];
    return {
      key: homeWorkflowItemKey(z.ref),
      label: z.label,
      detail: z.detail,
      watering: z.ref.id !== null && watering.has(z.ref.id),
      run:
        view && length
          ? {
              view,
              length: length.value,
              spoken: fillWords(w.simulateSpoken, { length: length.label, zone: z.label }),
            }
          : null,
    };
  });

  const ww = homeWorkflowsWords(o.locale);
  let headline: string = w.idle;
  let line: string | null = null;
  if (runs.length) {
    headline = w.watering;
    const first = runs[0] as WaterRunRow;
    line = [
      [...new Set(runs.map((r) => label(r.zone)))].join(', '),
      runs.length === 1 ? ww.run.phase[first.phase] : null,
    ]
      .filter(Boolean)
      .join(' · ');
  } else if (queue.length) {
    headline = w.waiting;
    line = w.queued(queue.length, { count: String(queue.length) });
  } else {
    const last = history[0];
    if (last) {
      const outcome = ww.history.outcome[last.outcome];
      const time = homeWorkflowWhen(last.at, now, o);
      line = last.reason
        ? fillWords(w.lastBecause, { outcome, time, reason: homeWorkflowReasonText(last.reason, o) })
        : fillWords(w.last, { outcome, time });
    } else if (state === 'on') line = w.nothingYet;
  }
  if (state !== 'on') {
    headline =
      state === 'none' ? w.none : state === 'off' ? w.off : state === 'invalid' ? w.invalid : w.unreadable;
    line = null;
  }
  return {
    state: state === 'on' ? 'shown' : state,
    headline,
    line,
    zones,
    stop,
    foot: w.footer,
    revision: summary.revision,
  };
}

/* Alarm --------------------------------------------------------------------------------------------------------- */

export interface DashAlarmRow {
  key: string;
  name: string;
  problem: string;
  /** `warn` for something open, `bad` for something the alarm can't vouch for. */
  tone: 'warn' | 'bad';
  icon: 'zone' | 'lock' | 'gate';
}

export type DashAlarmView =
  | { state: 'older' | 'none' | 'loading' | 'failed'; text: string }
  | {
      state: 'shown';
      partitions: readonly { id: string; name: string }[];
      partition: string;
      phase: AlarmStatus['partitions'][number]['phase'];
      /** `Disarmed` */
      headline: string;
      /** What keeps it from arming, or that nothing does; while armed, how it is. */
      line: string;
      rows: readonly DashAlarmRow[];
      fault: string | null;
      /** Fresh enough that Home's answer stands now. */
      fresh: boolean;
      checked: string;
      foot: string;
    };

const WARN_PROBLEMS: ReadonlySet<AlarmBlocker['problem']> = new Set(['open', 'not_secured']);

/** The alarm as the card draws it, for one partition (the first that can't arm when none is chosen). */
export function dashAlarmCardView(input: {
  access: HomeAlarmAccess;
  status: AlarmStatusOutput | null;
  loading: boolean;
  failed: boolean;
  partition: string | null;
  now: number;
  o: HomeViewOptions;
}): DashAlarmView {
  const { access, status, now, o } = input;
  const words: DashOutdoorWords = dashOutdoorWords(o.locale);
  const w = words.alarm;
  if (access.view !== 'shown') return { state: 'older', text: w.older };
  if (!status) {
    if (input.failed) return { state: 'failed', text: w.failed };
    return { state: 'loading', text: words.loading };
  }
  if (status.status !== 'alarm' || !status.partitions.length) return { state: 'none', text: w.none };
  const s = status;
  const view = homeAlarmView(s, access, now, o);
  const chosen =
    s.partitions.find((p) => p.id === input.partition) ??
    s.partitions.find((p) => p.blocking.length > 0) ??
    (s.partitions[0] as AlarmStatus['partitions'][number]);
  const p = view.partitions.find((x) => x.id === chosen.id);
  const zones = new Map(s.zones.map((z) => [z.id, z]));
  const doors = new Map(s.access.map((a) => [a.id, a]));
  const rows = chosen.blocking.map((b): DashAlarmRow => {
    const door = b.kind === 'access' ? doors.get(b.id) : undefined;
    return {
      key: `${b.kind}:${b.id}`,
      name:
        b.kind === 'home'
          ? homeAlarmWords(o.locale).blockers[b.id]
          : ((b.kind === 'zone' ? zones.get(b.id)?.name : door?.name) ?? b.id),
      problem: w.problem[b.problem],
      tone: WARN_PROBLEMS.has(b.problem) ? 'warn' : 'bad',
      icon: b.kind === 'zone' ? 'zone' : (door?.kind ?? 'lock'),
    };
  });
  const fresh = homeAlarmFresh(s, now);
  const line = chosen.phase === 'disarmed' ? (rows.length ? w.check : w.clear) : (p?.detail ?? '');
  return {
    state: 'shown',
    partitions: s.partitions.map((x) => ({ id: x.id, name: x.name })),
    partition: chosen.id,
    phase: chosen.phase,
    headline: p?.phaseText ?? chosen.phase,
    line,
    rows,
    fault: view.fault,
    fresh,
    checked: fillWords(fresh ? w.checked : w.stale, { time: homeClock(s.checked, o) }),
    foot: s.operation === 'live' ? homeAlarmLiveWords(o.locale).lead.live : w.footer,
  };
}
