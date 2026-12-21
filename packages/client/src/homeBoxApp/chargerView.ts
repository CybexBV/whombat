/**
 * A car charger as the apps draw it, whoever made it: what leads, the drawing, the facts, the choice of how Home
 * charges and the modal's tabs. Pure, so the web and the phone say and show the same. What the home doesn't measure
 * is left out here; nothing is filled in with a zero or a guess, and nothing is said about the car's own battery,
 * which Home can't read.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { Energy } from '@whombat/home-api';
import {
  CHARGER_CHARGES_MAX,
  HOME_CHARGER_MINOR,
  type HomeApiVersion,
  type HomeCallOutput,
  type HomeCharger,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_CHARGER_WORDS } from '../i18n/messages/homeCharger';
import { CHARGER_TRICKLE_WATTS, type ChargerScene, type SceneLamp } from './chargerScene';
import { homeEnergyCost, homeShiftDay } from './energy';
import { fillWords } from './words';

export type { HomeCharger } from '@whombat/home-api/v2';
export type ChargerMode = HomeCharger['control']['modes'][number];
export type ChargerGoal = NonNullable<HomeCharger['control']['goal']>;
export type ChargerPlan = NonNullable<HomeCharger['plan']>;
export type ChargerHistory = HomeCallOutput<'charger.history'>;
type Charge = NonNullable<HomeCharger['last']>;

/** Whether this Home box answers the charger's own calls. An older one keeps the charger's tiles and its switch. */
export function homeChargerSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return api?.major === 2 && api.minor >= HOME_CHARGER_MINOR;
}

export function homeChargerWords(locale?: string | null) {
  return clientTree(locale, HOME_CHARGER_WORDS);
}

export interface ChargerPriceNow {
  /** Euro per kWh. */
  perKwh: number;
  basis: 'contract' | 'market';
}

/** What the card shows beside the charger's own answer. Each stays out while it isn't known. */
export interface ChargerAround {
  /** The Home energy answer, for the sun that is left over and the home battery's level. */
  energy?: Energy['now'] | null;
  price?: ChargerPriceNow | null;
  /** This month's history, read when no car is connected. */
  month?: ChargerHistory | null;
}

export type ChargerStage =
  | 'charging'
  | 'plan'
  | 'sun'
  | 'ready'
  | 'full'
  | 'nocar'
  | 'problem'
  | 'away'
  | 'unknown';

/** A figure with its unit apart, as the card sets them: `11.0` and `kW`. */
export interface ChargerFigure {
  figure: string;
  unit: string | null;
}

export interface ChargerFact extends ChargerFigure {
  key: string;
  label: string;
  /** Grey: from before the charger went silent. */
  old: boolean;
}

export interface ChargerLead extends ChargerFigure {
  label: string;
  /** Words where a figure would stand. */
  word: boolean;
  old: boolean;
  line: string;
}

export interface ChargerChip {
  text: string;
  tone: 'go' | 'bad' | 'plain';
  icon: 'bolt' | 'clock' | 'sun' | 'plug' | 'check' | 'warning' | 'offline' | null;
}

export interface ChargerChoice {
  /** Over the group: how it charges, or what a car that plugs in will do. */
  title: string;
  /** The heading is drawn. While a car is there the card leaves it to a screen reader. */
  titled: boolean;
  /** Only what this home can do now, in order. Empty when Home offers no choice, or only one thing (`only`). */
  modes: { mode: ChargerMode; label: string }[];
  /** The one thing there is, in words: nothing to choose between. */
  only: { label: string; says: string } | null;
  mode: ChargerMode | null;
  /** Shown, but not to be changed now: the charger is out of reach or stopped with a fault. */
  held: boolean;
  /** Said instead of the choice. */
  blocked: string | null;
  /** Why the choice doesn't show at the charger yet. */
  wait: string | null;
}

export interface ChargerSource extends ChargerFigure {
  key: 'sun' | 'battery' | 'grid';
  paint: 'chart2' | 'chart3' | 'chart1';
  label: string;
  /** Without a price beside it, for the shares' key. */
  name: string;
  watts: number;
  /** Power for the car comes from here now. */
  on: boolean;
}

export type ChargerTab = 'charge' | 'plan' | 'history';

export interface ChargerView {
  stage: ChargerStage;
  device: string;
  name: string;
  room: string | null;
  open: string;
  chip: ChargerChip;
  lead: ChargerLead;
  /** The card shows the first three, the modal four. */
  facts: ChargerFact[];
  scene: ChargerScene;
  choice: ChargerChoice;
  /** Rows beside the drawing in the modal, for what this home measures. Empty where they say nothing. */
  sources: ChargerSource[];
  tabs: { tab: ChargerTab; label: string }[];
  /** Where the modal opens. */
  tab: ChargerTab;
  note: { tone: 'bad' | 'info'; text: string } | null;
  problem: { title: string; steps: string[] } | null;
}

/* Words with numbers ---------------------------------------------------------------------------------------------- */

export const chargerKw = (watts: number, locale?: string | null): ChargerFigure => ({
  figure: formatHomeNumber(watts / 1000, 1, locale),
  unit: 'kW',
});
export const chargerKwh = (kWh: number, locale?: string | null): ChargerFigure => ({
  figure: formatHomeNumber(kWh, 1, locale),
  unit: 'kWh',
});
/** A goal as it was set: `24 kWh`, not `24.0`. */
export const chargerGoalKwh = (kWh: number, locale?: string | null): ChargerFigure => ({
  figure: formatHomeNumber(kWh, Number.isInteger(kWh) ? 0 : 1, locale),
  unit: 'kWh',
});
export const chargerAmps = (n: number, locale?: string | null): string =>
  `${formatHomeNumber(n, Number.isInteger(n) ? 0 : 1, locale)}\u00a0A`;
/** One line of text: the unit never leaves its figure. */
export const chargerText = ({ figure, unit }: ChargerFigure): string =>
  unit ? `${figure}\u00a0${unit}` : figure;

/** A price or cost as the app writes it. */
export const chargerEuro = homeEnergyCost;

const capital = (text: string) => text.replace(/^./, (c) => c.toLocaleUpperCase());

/** The day a moment fell on: Today, Yesterday, the weekday or the date. */
export function chargerDay(iso: string, o: HomeViewOptions): string {
  const w = homeChargerWords(o.locale).history;
  const now = o.now ?? new Date();
  const day = homeDayKey(new Date(iso), o);
  const today = homeDayKey(now, o);
  if (day === today) return w.today;
  if (day === homeShiftDay(today, -1)) return w.yesterday;
  return capital(homeSince(iso, o));
}

function duration(ms: number, locale?: string | null): string {
  const w = homeChargerWords(locale).fact;
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return fillWords(w.minutes, { m: String(minutes) });
  return fillWords(w.hours, {
    h: String(Math.floor(minutes / 60)),
    m: String(minutes % 60).padStart(2, '0'),
  });
}

/** The share of the sun in an energy, as a whole percent. Null when its origin wasn't measured or it is nothing. */
export function chargerSunShare(from: { sun: number; battery: number; grid: number } | null): number | null {
  if (!from) return null;
  const sum = from.sun + from.battery + from.grid;
  return sum > 0.05 ? Math.round((from.sun / sum) * 100) : null;
}

/* What it does now ------------------------------------------------------------------------------------------------ */

const isToday = (iso: string, o: HomeViewOptions) =>
  homeDayKey(new Date(iso), o) === homeDayKey(o.now ?? new Date(), o);

/** Everything asked for is in the car: nothing is left to charge. */
export const chargerPlanDone = (plan: ChargerPlan): boolean =>
  plan.done >= plan.goal.kWh - 0.05 || (plan.fits && plan.hours.length === 0);

const goalReached = (c: HomeCharger): boolean =>
  c.control.mode === 'cheapest' && c.plan !== null && chargerPlanDone(c.plan);

/** The run of hours that is on or comes next, while the plan has one. */
function nextHours(plan: ChargerPlan | null, now: Date): { start: string; end: string; on: boolean } | null {
  const run = plan?.hours.find((h) => Date.parse(h.end) > now.getTime());
  return run ? { ...run, on: Date.parse(run.start) <= now.getTime() } : null;
}

export function chargerStage(c: HomeCharger, now: Date): ChargerStage {
  if (!c.reachable) return 'away';
  switch (c.phase) {
    case 'problem':
    case 'full':
    case 'charging':
    case 'unknown':
      return c.phase;
    case 'no_car':
      return 'nocar';
    default:
      if (goalReached(c)) return 'full';
      if (c.control.mode === 'cheapest') {
        const next = nextHours(c.plan, now);
        return next && !next.on ? 'plan' : 'ready';
      }
      return c.control.mode === 'sun' ||
        (c.control.mode === null && (c.program === 'sun' || c.state === 'waiting_for_sun'))
        ? 'sun'
        : 'ready';
  }
}

/** What the sun leaves over now: power that would go back to the grid. */
function spareSun(c: HomeCharger, around: ChargerAround): number | null {
  const now = around.energy;
  if (!c.has.sun || !now) return null;
  return Math.max(0, Math.min(now.sun, -now.grid));
}

const PROBLEMS = {
  ground_test_error: 'leak',
  residual_current_detected: 'leak',
  welded_contacts_test_error: 'welded',
  cp_input_test_error: 'signal',
  undervoltage_detected: 'low',
  overvoltage_detected: 'high',
  overheating_detected: 'hot',
} as const;

type ProblemKind = (typeof PROBLEMS)[keyof typeof PROBLEMS] | 'fault';

const problemKind = (c: HomeCharger): ProblemKind =>
  Object.hasOwn(PROBLEMS, c.state) ? PROBLEMS[c.state as keyof typeof PROBLEMS] : 'fault';

function leadOf(c: HomeCharger, stage: ChargerStage, around: ChargerAround, o: HomeViewOptions): ChargerLead {
  const w = homeChargerWords(o.locale).lead;
  const now = o.now ?? new Date();
  const t = (iso: string) => homeClock(iso, o);
  const fill = (text: string, vars: Record<string, string>) => fillWords(text, vars);
  const say = (label: string, value: ChargerFigure | string, line: string, old = false): ChargerLead =>
    typeof value === 'string'
      ? { label, figure: value, unit: null, word: true, old, line }
      : { label, ...value, word: false, old, line };
  const since = c.since ?? c.charge?.started ?? null;
  const plan = c.control.mode === 'cheapest' ? c.plan : null;
  const next = nextHours(plan, now);

  switch (stage) {
    case 'charging': {
      const only =
        c.sources && c.sources.battery + c.sources.grid <= CHARGER_TRICKLE_WATTS && c.sources.sun > 0;
      const sinceLine = since ? fill(w.since, { when: homeSince(since, o) }) : w.nowLine;
      const last = plan?.hours.at(-1);
      const line =
        plan && next?.on && last && plan.fits
          ? fill(w.byAbout, { kwh: chargerText(chargerGoalKwh(plan.goal.kWh, o.locale)), time: t(last.end) })
          : plan && !next?.on && !goalReached(c)
            ? fill(c.has.sun ? w.sunFirst : w.cheapHours, { time: t(plan.readyBy) })
            : only
              ? w.sunOnly
              : sinceLine;
      const power = c.watts === null ? { figure: '—', unit: null } : chargerKw(c.watts, o.locale);
      return say(w.chargingAt, power, line);
    }
    case 'plan': {
      if (!plan || !next) return say(w.connected, w.idle, w.choose);
      return say(
        w.startsAt,
        { figure: t(next.start), unit: null },
        fill(plan.fits ? w.cheapHours : w.latest, { time: t(plan.readyBy) }),
      );
    }
    case 'sun': {
      const spare = spareSun(c, around);
      return spare === null
        ? say(w.connected, w.waitingSun, w.enoughSun)
        : say(w.spare, chargerKw(spare, o.locale), w.enoughSun);
    }
    case 'full': {
      const line = goalReached(c) && c.phase !== 'full' ? w.goal : null;
      const done = fill(w.fullSince, { when: since ? homeSince(since, o) : t(c.asOf) });
      return c.charge
        ? say(w.charged, chargerKwh(c.charge.kWh, o.locale), line ?? done)
        : say(w.connected, w.full, line ?? done);
    }
    case 'nocar':
      return c.last
        ? say(
            w.last,
            chargerKwh(c.last.kWh, o.locale),
            c.last.ended
              ? fill(w.span, {
                  day: chargerDay(c.last.started, o),
                  from: t(c.last.started),
                  to: t(c.last.ended),
                })
              : chargerDay(c.last.started, o),
          )
        : say(w.now, w.noCar, w.nothingYet);
    case 'problem': {
      const label = c.since
        ? isToday(c.since, o)
          ? fill(w.stoppedAt, { time: t(c.since) })
          : fill(w.stoppedOn, { day: homeSince(c.since, o) })
        : w.stopped;
      const wrong = problemKind(c);
      return say(
        label,
        homeChargerWords(o.locale).problem[wrong].title,
        // These pass by themselves, so nobody has to run to the car.
        wrong === 'low' || wrong === 'high' || wrong === 'hot' ? w.problemWait : w.problem,
      );
    }
    case 'away': {
      const label = isToday(c.asOf, o)
        ? fill(w.asOfTime, { time: t(c.asOf) })
        : fill(w.asOfDay, { day: homeSince(c.asOf, o) });
      return c.watts === null
        ? say(label, w.noReading, w.away, true)
        : say(label, chargerKw(c.watts, o.locale), w.away, true);
    }
    case 'unknown':
      return say(w.now, w.noReading, w.unknown);
    default: {
      const line =
        c.control.mode === 'cheapest'
          ? next?.on
            ? w.soon
            : c.plan
              ? w.noHours
              : w.noPrices
          : c.control.mode === 'now'
            ? w.soon
            : c.control.mode === 'off'
              ? w.choose
              : c.state === 'waiting_for_rfid'
                ? w.card
                : c.state === 'low_soc'
                  ? w.lowHome
                  : c.program === 'schedule'
                    ? w.ownSchedule
                    : w.ownStart;
      return say(w.connected, w.idle, line);
    }
  }
}

/** The figures under the drawing, most telling first. A home without a reading for one gets the next. */
function factsOf(
  c: HomeCharger,
  stage: ChargerStage,
  around: ChargerAround,
  o: HomeViewOptions,
): ChargerFact[] {
  const w = homeChargerWords(o.locale).fact;
  const loc = o.locale;
  const old = stage === 'away';
  type Slot = ChargerFact | null;
  const fact = (key: string, label: string, value: ChargerFigure | string): ChargerFact =>
    typeof value === 'string'
      ? { key, label, figure: value, unit: null, old }
      : { key, label, ...value, old };
  const euro = (key: string, label: string, value: number | null): Slot =>
    value === null ? null : fact(key, label, homeEnergyCost(value, loc));
  const share = (from: Charge['from']): Slot => {
    const percent = c.has.sun ? chargerSunShare(from) : null;
    return percent === null ? null : fact('sun', w.sun, { figure: String(percent), unit: '%' });
  };
  const plan = c.control.mode === 'cheapest' ? c.plan : null;
  const { charge } = c;

  const added = charge ? fact('added', w.added, chargerKwh(charge.kWh, loc)) : null;
  const needs = plan ? fact('needs', w.needs, chargerKwh(Math.max(0, plan.goal.kWh - plan.done), loc)) : null;
  const price: Slot = around.price
    ? {
        ...fact('price', around.price.basis === 'market' ? w.market : w.price, {
          figure: homeEnergyCost(around.price.perKwh, loc),
          unit: '/kWh',
        }),
      }
    : null;
  const limit =
    c.limitAmps === null || c.limitAmps <= 0
      ? null
      : fact('limit', w.limit, fillWords(w.upTo, { amps: chargerAmps(c.limitAmps, loc) }));
  const last = c.last ? fact('last', w.last, chargerKwh(c.last.kWh, loc)) : null;

  let slots: Slot[];
  switch (stage) {
    case 'plan': {
      const end = plan?.hours.at(-1)?.end;
      slots = [
        needs,
        euro('about', w.about, plan?.cost ?? null),
        end ? fact('doneBy', w.doneBy, homeClock(end, o)) : null,
        price,
        limit,
        last,
      ];
      break;
    }
    case 'nocar': {
      const month = around.month;
      const single = month && chargerMonthWhole(month, o);
      slots = [
        fact('month', w.month, month ? chargerKwh(month.total.kWh, loc) : '—'),
        c.has.prices ? euro('cost', w.cost, month?.total.cost ?? null) : null,
        single ? fact('charges', w.charges, String(month.charges.length)) : null,
        share(month?.total.from ?? null),
        price,
      ];
      break;
    }
    case 'charging':
    case 'full':
    case 'problem':
    case 'away':
      slots = [
        // Done, the charge itself leads.
        stage === 'full' ? null : added,
        c.has.prices ? euro('cost', w.cost, charge?.cost ?? null) : null,
        share(charge?.from ?? null),
        charge ? timeFact() : null,
        charge ? null : needs,
        old ? null : limit,
        last,
        old ? null : price,
      ];
      break;
    default: {
      const some = charge && charge.kWh > 0.05 ? added : null;
      const home =
        c.has.battery && around.energy?.battery
          ? fact('battery', w.battery, {
              figure: formatHomeNumber(around.energy.battery.percent, 0, loc),
              unit: '%',
            })
          : null;
      slots = [some, needs, last, price, limit, home];
    }
  }
  return slots.filter((s): s is ChargerFact => s !== null).slice(0, 4);

  /** How long it took, for a charge without a pause; else when it began, since the pauses aren't charging time. */
  function timeFact(): Slot {
    if (!charge) return null;
    const between = charge.steps.watts.slice(1, -1);
    if (between.some((s) => s === null || s <= CHARGER_TRICKLE_WATTS))
      return isToday(charge.started, o)
        ? fact('started', w.started, homeClock(charge.started, o))
        : fact('started', w.started, capital(homeSince(charge.started, o)));
    const end = charge.ended
      ? Date.parse(charge.ended)
      : stage === 'charging'
        ? (o.now ?? new Date()).getTime()
        : stage === 'away'
          ? Date.parse(c.asOf)
          : Date.parse(c.since ?? c.asOf);
    const spent = end - Date.parse(charge.started);
    return spent >= 0 ? fact('time', w.time, duration(spent, loc)) : null;
  }
}

/** Whether every charge of the month is known one by one, and so can be counted. */
export function chargerMonthWhole(h: ChargerHistory, o: HomeViewOptions): boolean {
  const before = homeDayKey(new Date(Date.parse(h.chargesFrom) - 1), o);
  return before < `${h.month}-01` && h.charges.length < CHARGER_CHARGES_MAX;
}

/* The drawing ----------------------------------------------------------------------------------------------------- */

function sceneOf(c: HomeCharger, stage: ChargerStage, o: HomeViewOptions): ChargerScene {
  const plan = c.control.mode === 'cheapest' ? c.plan : null;
  const start = nextHours(plan, o.now ?? new Date())?.start;
  const hour = () => {
    const [h = 0, m = 0] = homeClock(start ?? c.asOf, o)
      .split(':')
      .map(Number);
    return h + m / 60;
  };
  const lamps: Record<ChargerStage, SceneLamp> = {
    charging: { show: 'bolt' },
    full: { show: 'check' },
    sun: { show: 'sun' },
    problem: { show: 'warning' },
    plan: { show: 'clock', hour: stage === 'plan' ? hour() : 0 },
    ready: { show: 'off' },
    nocar: { show: 'off' },
    away: { show: 'off' },
    unknown: { show: 'off' },
  };
  const charging = stage === 'charging';
  return {
    car: stage === 'nocar' ? 'none' : stage === 'away' || stage === 'unknown' ? 'hidden' : 'here',
    cells:
      stage === 'full'
        ? { show: 'full' }
        : plan
          ? { show: 'goal', share: plan.done / plan.goal.kWh, filling: charging }
          : charging
            ? { show: 'running' }
            : { show: 'none' },
    lamp: lamps[stage],
    power:
      charging && (c.watts === null || c.watts > CHARGER_TRICKLE_WATTS)
        ? { watts: c.watts ?? 1_500, sources: c.watts === null ? null : c.sources }
        : null,
    faded: stage === 'away' || stage === 'unknown',
  };
}

/* The choice ------------------------------------------------------------------------------------------------------ */

function choiceOf(c: HomeCharger, stage: ChargerStage, locale?: string | null): ChargerChoice {
  const w = homeChargerWords(locale);
  const { blocked, modes, mode, wait } = c.control;
  const why =
    blocked === 'own_program' && c.program
      ? c.program === 'sun'
        ? w.blocked.programSun
        : w.blocked.programSchedule
      : blocked
        ? w.blocked[blocked]
        : null;
  const [one] = modes;
  return {
    title: stage === 'nocar' ? w.next : w.charge,
    titled: blocked === null && (stage === 'nocar' || modes.length === 1),
    modes: modes.length > 1 ? modes.map((m) => ({ mode: m, label: w.modes[m] })) : [],
    only: one && modes.length === 1 ? { label: w.modes[one], says: chargerModeSays(c, one, locale) } : null,
    mode,
    held: stage === 'away' || stage === 'problem',
    // Paused stops Home everywhere for a while; the charger's own buttons are the answer only to the other reasons.
    blocked: why && blocked !== 'paused' ? `${why} ${w.blocked.byHand}` : why,
    wait: wait && stage !== 'away' && stage !== 'problem' ? w.wait[wait] : null,
  };
}

/** What a mode does, under the group in the modal. */
export function chargerModeSays(
  c: Pick<HomeCharger, 'has' | 'phase'>,
  mode: ChargerMode,
  locale?: string | null,
): string {
  const w = homeChargerWords(locale).says;
  if (mode === 'cheapest') return c.has.sun ? w.cheapestSun : w.cheapest;
  if (mode === 'off') return c.phase === 'no_car' ? w.offNoCar : w.off;
  return w[mode];
}

/* The modal ------------------------------------------------------------------------------------------------------- */

const LIVE: ReadonlySet<ChargerStage> = new Set(['charging', 'plan', 'sun', 'ready']);

function sourcesOf(
  c: HomeCharger,
  stage: ChargerStage,
  around: ChargerAround,
  o: HomeViewOptions,
): ChargerSource[] {
  if (!LIVE.has(stage)) return [];
  const w = homeChargerWords(o.locale).source;
  const loc = o.locale;
  const unknown: ChargerFigure = { figure: '—', unit: null };
  const watts = (key: 'sun' | 'battery' | 'grid') => c.sources?.[key] ?? 0;
  const on = (key: 'sun' | 'battery' | 'grid') => watts(key) > CHARGER_TRICKLE_WATTS;
  const measured = (key: 'sun' | 'battery' | 'grid') =>
    c.sources ? chargerKw(c.sources[key], loc) : unknown;
  const rows: ChargerSource[] = [];
  if (c.has.sun) {
    const spare = spareSun(c, around);
    const idle = !on('sun') && spare !== null;
    rows.push({
      key: 'sun',
      paint: 'chart2',
      watts: watts('sun'),
      on: on('sun'),
      label: idle ? w.sunSpare : w.sun,
      name: w.sun,
      ...(idle ? chargerKw(spare, loc) : measured('sun')),
    });
  }
  if (c.has.battery) {
    const percent = around.energy?.battery?.percent ?? null;
    rows.push({
      key: 'battery',
      paint: 'chart3',
      watts: watts('battery'),
      on: on('battery'),
      label: w.battery,
      name: w.battery,
      ...(!on('battery') && percent !== null
        ? { figure: formatHomeNumber(percent, 0, loc), unit: '%' }
        : measured('battery')),
    });
  }
  if (c.has.grid) {
    const price = around.price ? homeEnergyCost(around.price.perKwh, loc) : null;
    rows.push({
      key: 'grid',
      paint: 'chart1',
      watts: watts('grid'),
      on: on('grid'),
      label: on('grid') && price ? fillWords(w.gridAt, { price }) : w.grid,
      name: w.grid,
      ...(!on('grid') && price ? { figure: price, unit: w.perKwh } : measured('grid')),
    });
  }
  return rows;
}

/** Hours can only be compared with a price for each: the market's, or a contract's. */
export const chargerHasHours = (c: Pick<HomeCharger, 'has'>): boolean =>
  c.has.prices === 'contract' || c.has.prices === 'market';

function tabsOf(c: HomeCharger, stage: ChargerStage, locale?: string | null) {
  const w = homeChargerWords(locale).tab;
  // Without a choice the plan is advice, and only where hours differ.
  const plan = stage !== 'problem' && (c.control.blocked === null || chargerHasHours(c));
  const nobody = stage === 'nocar' || stage === 'away' || stage === 'unknown';
  const tabs: { tab: ChargerTab; label: string }[] = [];
  if (!nobody) tabs.push({ tab: 'charge', label: stage === 'problem' ? w.problem : w.charge });
  if (nobody) tabs.push({ tab: 'history', label: w.history });
  if (plan) tabs.push({ tab: 'plan', label: w.plan });
  if (!nobody) tabs.push({ tab: 'history', label: w.history });
  const first: ChargerTab =
    plan && (stage === 'plan' || stage === 'sun' || stage === 'ready')
      ? 'plan'
      : nobody
        ? 'history'
        : 'charge';
  return { tabs, tab: first };
}

const CHIPS: Record<ChargerStage, [ChargerChip['tone'], ChargerChip['icon']]> = {
  charging: ['go', 'bolt'],
  plan: ['plain', 'clock'],
  sun: ['plain', 'sun'],
  ready: ['plain', 'plug'],
  full: ['go', 'check'],
  nocar: ['plain', null],
  problem: ['bad', 'warning'],
  away: ['plain', 'offline'],
  unknown: ['plain', null],
};

/** The charger as its card and the head of its modal draw it. `o.now` is Home's clock. */
export function chargerView(c: HomeCharger, around: ChargerAround, o: HomeViewOptions): ChargerView {
  const w = homeChargerWords(o.locale);
  const stage = chargerStage(c, o.now ?? new Date());
  const [tone, icon] = CHIPS[stage];
  const wrong = stage === 'problem' ? w.problem[problemKind(c)] : null;
  return {
    stage,
    device: c.device,
    name: c.name,
    room: c.room,
    open: `${fillWords(w.open, { name: c.name })}. ${w.chip[stage]}`,
    chip: { text: w.chip[stage], tone, icon },
    lead: leadOf(c, stage, around, o),
    facts: factsOf(c, stage, around, o),
    scene: sceneOf(c, stage, o),
    choice: choiceOf(c, stage, o.locale),
    sources: sourcesOf(c, stage, around, o),
    ...tabsOf(c, stage, o.locale),
    note: wrong
      ? { tone: 'bad', text: wrong.why }
      : stage === 'away'
        ? { tone: 'info', text: w.awayNote }
        : null,
    problem: wrong ? { title: w.problem.steps, steps: [wrong.step1, wrong.step2, wrong.step3] } : null,
  };
}

/** A date without its year, for a sentence: `10 November`. */
export function chargerDate(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
}
