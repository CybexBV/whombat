/**
 * Climate by room (Home API 2.57) and watering by place (2.58) in the apps: how warm each room is and what it is set to,
 * which way each floor runs and where a changeover is in its one order, who moves each valve now, how the rehearsal
 * compares with what really happened, each place's water and each program's next start, and the line on Home's card. Pure
 * and shared by the web and the phone; the checks and the steps to real use are in `workflowsChecks.ts`.
 *
 * While effects are simulated every state says what Home would do. What the equipment itself reports (a temperature, the
 * water's mode) is said plainly, because it is true whoever moved it.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  CLIMATE_SETUP_LIMITS,
  type ClimateCircuitRow,
  type ClimateComfortRow,
  type ClimateCompareRow,
  type ClimateOwnerRow,
  deviceOfValue,
  type WaterPlanRow,
  type WaterZoneRow,
  type WorkflowsControlInput,
  WorkflowsControlInput as WorkflowsControlInputSchema,
  type WorkflowsOutput,
  type WorkflowsSummary,
  type WorkflowWriter,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_WORKFLOWS_READY_WORDS } from '../i18n/messages/homeWorkflowsReady';
import { fillWords } from './words';
import {
  type HomeWorkflowNames,
  type HomeWorkflowsAccess,
  type HomeWorkflowTone,
  homeWorkflowDay,
  homeWorkflowDuration,
  homeWorkflowItemLabel,
  homeWorkflowList,
  homeWorkflowMay,
  homeWorkflowPersonLabel,
  homeWorkflowReasonText,
  homeWorkflowsWords,
  homeWorkflowWhen,
} from './workflows';

export type {
  ClimateCircuitRow,
  ClimateComfortRow,
  ClimateCompareRow,
  ClimateOwnerRow,
  WaterPlanRow,
  WaterZoneRow,
  WorkflowReadyKind,
  WorkflowWriter,
} from '@whombat/home-api/v2';

export function homeWorkflowReadyWords(locale?: string | null) {
  return clientTree(locale, HOME_WORKFLOWS_READY_WORDS);
}
export type HomeWorkflowReadyWords = ReturnType<typeof homeWorkflowReadyWords>;

type Page<P extends WorkflowsOutput['part']> = Extract<WorkflowsOutput, { part: P }>;

/** Every row of one part, from the pages read. */
function rowsOf<P extends 'circuits' | 'comfort' | 'owners' | 'compare' | 'garden' | 'plan'>(
  pages: readonly WorkflowsOutput[] | null | undefined,
  part: P,
): readonly unknown[] {
  return (pages ?? []).flatMap((p) =>
    p.part === part ? ((p as unknown as Record<string, readonly unknown[]>)[part] ?? []) : [],
  );
}

const degrees = (value: number, o: HomeViewOptions) =>
  `${formatHomeNumber(value, Number.isInteger(value) ? 0 : 1, o.locale)} °C`;

/* Who moves what -------------------------------------------------------------------------------------------------- */

/** Who writes a value, in the person's words. */
export function homeWorkflowWriterText(who: WorkflowWriter | 'outside' | 'nobody', o: HomeViewOptions) {
  return homeWorkflowReadyWords(o.locale).owners.by[who];
}

/** A line with everyone who writes a value in it, inside a sentence (`Moved by your routines now`). */
export function homeWorkflowWritersText(
  line: string,
  writers: readonly WorkflowWriter[],
  o: HomeViewOptions,
): string {
  const locale = formatLocaleOf(o.locale);
  const who = writers.map((x) => {
    const text = homeWorkflowWriterText(x, o);
    return text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
  });
  return fillWords(line, { who: homeWorkflowList(who, o) });
}

export interface HomeClimateOwnerView {
  key: string;
  title: string;
  line: string;
  /** What to know about it: that it is fine while rehearsing, or that two really move it. */
  note: string | null;
  tone: HomeWorkflowTone;
  /** Two of them really move it, now: the owner's routines are where to keep one. */
  conflict: boolean;
}

/**
 * Who moves each valve now. While climate rehearses it only watches along, so sharing a valve with the home's present
 * owner is not a problem yet and says so; two others that both move it, or one beside the thermostat itself, is.
 */
export function homeClimateOwners(
  pages: readonly WorkflowsOutput[] | null | undefined,
  simulated: boolean,
  o: HomeViewOptions,
): HomeClimateOwnerView[] {
  const w = homeWorkflowReadyWords(o.locale).owners;
  return (rowsOf(pages, 'owners') as readonly ClimateOwnerRow[]).map((r) => {
    const acting = r.writers.filter((x) => !simulated || x !== 'climate');
    const conflict = simulated ? acting.length > 1 || (acting.length > 0 && r.outside) : r.conflict;
    const who = r.sends ?? (r.outside ? 'outside' : 'nobody');
    const line = [fillWords(w.sends, { who: homeWorkflowWriterText(who, o) })];
    if (simulated && r.writers.includes('climate') && r.sends !== 'climate') line.push(w.wouldToo);
    return {
      key: r.valueId,
      title: r.room && !r.device.includes(r.room) ? `${r.device} · ${r.room}` : r.device,
      line: line.join(' '),
      note: conflict ? w.conflict : simulated && r.conflict ? w.wouldLater : null,
      tone: conflict ? 'warn' : 'calm',
      conflict,
    };
  });
}

/* Compared with what happened ------------------------------------------------------------------------------------- */

export interface HomeClimateCompareView {
  key: string;
  title: string;
  /** “Same 95 % of the time since 10 December”, or that it is too early. */
  line: string;
  last: string | null;
  /** How long Home couldn't tell, when that is worth knowing. */
  unknown: string | null;
  tone: HomeWorkflowTone;
}

/** The least that says anything: an hour in which Home could tell. */
const COMPARE_MIN_MINUTES = 60;

/**
 * How often the rehearsal would have done what really happened, per valve. `switches`: equipment that is on or off
 * rather than open or closed (a heat pump, a pump).
 */
export function homeClimateCompare(
  pages: readonly WorkflowsOutput[] | null | undefined,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
  switches: ReadonlySet<string> = new Set(),
): HomeClimateCompareView[] {
  const w = homeWorkflowReadyWords(o.locale).compare;
  return (rowsOf(pages, 'compare') as readonly ClimateCompareRow[]).map((r) => {
    const told = r.sameMinutes + r.differentMinutes;
    // Rounded down, so a hundred percent means it never differed.
    const share = told > 0 ? Math.floor((r.sameMinutes / told) * 100) : 0;
    const early = told < COMPARE_MIN_MINUTES;
    const word = (on: boolean) => (switches.has(r.equipment) ? (on ? w.on : w.off) : on ? w.open : w.closed);
    return {
      key: r.equipment,
      title: homeWorkflowItemLabel({ item: 'equipment', id: r.equipment }, 'climate', names, o),
      line: early
        ? w.early
        : fillWords(w.line, {
            percent: `${formatHomeNumber(share, 0, o.locale)} %`,
            date: homeWorkflowDay(r.since, now, o),
          }),
      last: r.last
        ? fillWords(w.last, {
            time: homeWorkflowWhen(r.last.at, now, o),
            a: word(r.last.home),
            b: word(r.last.equipment),
          })
        : null,
      unknown:
        !early && r.unknownMinutes > told / 4
          ? fillWords(w.unknown, { time: homeWorkflowDuration(r.unknownMinutes * 60, o) })
          : null,
      tone: early ? 'calm' : share >= 90 ? 'good' : 'warn',
    };
  });
}

/* Rooms ----------------------------------------------------------------------------------------------------------- */

export interface HomeClimateRoomView {
  key: string;
  zone: string;
  name: string;
  temperature: string;
  /** False without a fresh reading: the figure is words then. */
  known: boolean;
  /** “Heats to 20.5 °C”, or both ways. */
  target: string;
  /** What it does (or would do), and why it waits. */
  state: string;
  tone: HomeWorkflowTone;
  /** Where its temperature comes from, and the energy manager's part. */
  from: string;
  /** How the person changes it: here for a while, or on the room's own thermostat (its device). */
  change: { by: 'here' } | { by: 'thermostat'; device: string } | null;
  row: ClimateComfortRow;
}

/** One room a row, as people know it: how warm it is, what it goes to, and what happens about it. */
export function homeClimateRooms(
  pages: readonly WorkflowsOutput[] | null | undefined,
  access: HomeWorkflowsAccess,
  names: HomeWorkflowNames,
  simulated: boolean,
  now: number,
  o: HomeViewOptions,
): HomeClimateRoomView[] {
  const w = homeWorkflowReadyWords(o.locale).rooms;
  const may = homeWorkflowMay(access, 'climate.target', false) !== null;
  return (rowsOf(pages, 'comfort') as readonly ClimateComfortRow[]).map((r) => {
    const why = r.why
      ? ((w.why as Readonly<Record<string, string>>)[r.why] ?? homeWorkflowReasonText(r.why, o))
      : null;
    const does = (simulated ? w.would : w.does)[r.does];
    const from = [
      r.from === 'schedule'
        ? r.until
          ? fillWords(w.from.scheduleUntil, { time: homeWorkflowWhen(r.until, now, o) })
          : w.from.schedule
        : r.from === 'person'
          ? r.until
            ? fillWords(w.from.personUntil, { time: homeWorkflowWhen(r.until, now, o) })
            : w.from.person
          : r.from === 'fixed'
            ? null
            : w.from[r.from],
      r.energyC !== 0
        ? fillWords(w.energy, {
            c: `${r.energyC > 0 ? '+' : '−'}${formatHomeNumber(Math.abs(r.energyC), 1, o.locale)}`,
          })
        : null,
    ];
    const byThermostat = r.from === 'thermostat' || r.from === 'remembered';
    return {
      key: r.zone,
      zone: r.zone,
      name: r.name ?? r.room ?? homeWorkflowItemLabel({ item: 'zone', id: r.zone }, 'climate', names, o),
      temperature: r.temperatureC === null ? w.none : degrees(r.temperatureC, o),
      known: r.temperatureC !== null,
      target:
        r.heatToC !== null && r.coolToC !== null
          ? fillWords(w.both, { heat: degrees(r.heatToC, o), cool: degrees(r.coolToC, o) })
          : r.heatToC !== null
            ? fillWords(w.heatsTo, { t: degrees(r.heatToC, o) })
            : r.coolToC !== null
              ? fillWords(w.coolsTo, { t: degrees(r.coolToC, o) })
              : w.noTarget,
      state: why
        ? `${does}: ${why.charAt(0).toLocaleLowerCase(formatLocaleOf(o.locale))}${why.slice(1)}`
        : does,
      tone:
        r.does === 'waits' || r.does === 'protects'
          ? 'warn'
          : r.does === 'heats' || r.does === 'cools'
            ? 'good'
            : 'calm',
      from: from.filter(Boolean).join(' · '),
      change: byThermostat
        ? r.setpoint
          ? { by: 'thermostat', device: deviceOfValue(r.setpoint) }
          : null
        : may && (r.heatToC !== null || r.coolToC !== null)
          ? { by: 'here' }
          : null,
      row: r,
    };
  });
}

/** Warmer and cooler, half a degree at a time. */
export const HOME_CLIMATE_STEP_C = 0.5;

const COMFORT = CLIMATE_SETUP_LIMITS.comfortC;
const half = (n: number) => Math.round(n * 2) / 2;

/** What a room would go to, `by` degrees warmer: heating and cooling move together. Null past the Home box's bounds. */
export function homeClimateTarget(
  row: ClimateComfortRow,
  by: number,
): { heatC: number | null; coolC: number | null } | null {
  const move = (t: number | null) => (t === null ? null : half(t) + by);
  const heatC = move(row.heatToC);
  const coolC = move(row.coolToC);
  if (heatC === null && coolC === null) return null;
  const inside = (t: number | null) => t === null || (t >= COMFORT.min && t <= COMFORT.max);
  return inside(heatC) && inside(coolC) ? { heatC, coolC } : null;
}

/** For how long: an hour, two, four, or until the schedule goes on. */
export function homeClimateTargetLengths(
  row: ClimateComfortRow,
  now: number,
  o: HomeViewOptions,
): { value: number; label: string }[] {
  const w = homeWorkflowReadyWords(o.locale).rooms;
  const all = [60, 120, 240].map((m) => ({ value: m, label: homeWorkflowDuration(m * 60, o) }));
  if (row.from === 'schedule' && row.until) {
    const left = Math.ceil((Date.parse(row.until) - now) / 60_000);
    if (left >= 15 && left <= 1_440 && !all.some((l) => l.value === left))
      all.push({ value: left, label: fillWords(w.untilNext, { time: homeWorkflowWhen(row.until, now, o) }) });
  }
  return all;
}

/** The change to send for a room: warmer or cooler for a while, or back to what its setup says (null). */
export function homeClimateTargetInput(
  row: ClimateComfortRow,
  change: { by: number; minutes: number } | null,
  request: string,
): WorkflowsControlInput | null {
  const to = change ? homeClimateTarget(row, change.by) : { heatC: null, coolC: null };
  if (!to) return null;
  const read = WorkflowsControlInputSchema.safeParse({
    action: 'climate.target',
    request,
    zone: row.zone,
    ...to,
    minutes: change?.minutes ?? null,
  });
  return read.success ? read.data : null;
}

/* Heating or cooling ---------------------------------------------------------------------------------------------- */

/** The one order of a changeover, as the six steps a person sees. */
export const HOME_CLIMATE_CHANGE_STEPS = [
  'stopping_source',
  'run_on',
  'closing_valves',
  'settling',
  'switching',
  'confirming',
] as const;

export interface HomeClimateCircuitView {
  key: string;
  name: string;
  /** What the water does now by its own reading, or that it is changing. */
  title: string;
  tone: HomeWorkflowTone;
  /** Since when, who decides, how warm the water is. */
  lines: readonly string[];
  /** The six steps with where it is, while it changes over. */
  steps: readonly { key: string; text: string; state: 'done' | 'now' | 'ahead' }[] | null;
  /** Why it waits, in a sentence. */
  waits: string | null;
  /** What the person may choose; empty when they may not. */
  choices: readonly { want: 'heating' | 'cooling' | null; label: string; chosen: boolean }[];
  /** Why there is nothing to choose, when it can change over. */
  noChoice: string | null;
  row: ClimateCircuitRow;
}

/** Each floor or set of radiators: which way it runs, and where it is when it changes over. */
export function homeClimateCircuits(
  pages: readonly WorkflowsOutput[] | null | undefined,
  access: HomeWorkflowsAccess,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeClimateCircuitView[] {
  const w = homeWorkflowReadyWords(o.locale).circuits;
  const may = homeWorkflowMay(access, 'climate.changeover', false) !== null;
  return (rowsOf(pages, 'circuits') as readonly ClimateCircuitRow[]).map((r) => {
    const name = r.name ?? homeWorkflowItemLabel({ item: 'circuit', id: r.circuit }, 'climate', names, o);
    const at = (HOME_CLIMATE_CHANGE_STEPS as readonly string[]).indexOf(r.phase);
    const want = r.want ? w.mode[r.want] : null;
    const changing = at >= 0 && want !== null;
    const lines: string[] = [];
    if (!r.changes && r.now) lines.push(w.fixed[r.now]);
    // Why it waits says it already when the mode itself is what can't be told.
    if (!changing && r.waits !== 'mode_unknown') lines.push(w.nowLine[r.now ?? 'unknown']);
    if (r.phase === 'steady' && r.phaseSince && r.now)
      lines.push(fillWords(w.since, { date: homeWorkflowDay(r.phaseSince, now, o) }));
    if (r.changes) {
      const by = r.chosen ? homeWorkflowPersonLabel(r.chosen.by, names, o) : '';
      if (r.decidedBy === 'person')
        lines.push(
          r.chosen?.until
            ? fillWords(w.by.personUntil, { name: by, time: homeWorkflowWhen(r.chosen.until, now, o) })
            : fillWords(w.by.person, { name: by }),
        );
      else if (r.decidedBy !== 'fixed') lines.push(w.by[r.decidedBy]);
    }
    const facts = [
      r.supplyC !== null ? fillWords(w.supply, { t: degrees(r.supplyC, o) }) : null,
      r.outdoorMeanC !== null ? fillWords(w.outdoor, { t: degrees(r.outdoorMeanC, o) }) : null,
      r.open > 0 ? w.open(r.open, { count: String(r.open) }) : null,
    ].filter((x): x is string => x !== null);
    if (facts.length) lines.push(facts.join(' · '));
    if (r.changes && r.notBefore && r.waits !== 'too_soon' && Date.parse(r.notBefore) > now)
      lines.push(fillWords(w.notBefore, { time: homeWorkflowWhen(r.notBefore, now, o) }));
    const waits =
      r.waits === null
        ? null
        : r.waits === 'too_soon'
          ? r.notBefore
            ? fillWords(w.waits.too_soon, { time: homeWorkflowWhen(r.notBefore, now, o) })
            : w.waits.too_soon_none
          : w.waits[r.waits];
    const elsewhere = r.changes && r.decidedBy === 'reading';
    const choosing = r.changes && !elsewhere && may;
    return {
      key: r.circuit,
      name,
      title: changing
        ? fillWords(r.simulated ? w.wouldChange : w.changing, { mode: want })
        : r.phase === 'held'
          ? want && r.want !== r.now
            ? fillWords(w.held, { mode: want })
            : w.heldNow
          : w.now[r.now ?? 'unknown'],
      tone: r.phase === 'held' || r.now === null ? 'warn' : changing ? 'calm' : 'good',
      lines,
      steps: changing
        ? HOME_CLIMATE_CHANGE_STEPS.map((step, i) => ({
            key: step,
            text: w.phase[step],
            state: i < at ? 'done' : i === at ? 'now' : 'ahead',
          }))
        : null,
      waits,
      choices: choosing
        ? [
            {
              want: 'heating',
              label: w.choose.heating,
              chosen: r.decidedBy === 'person' && r.want === 'heating',
            },
            {
              want: 'cooling',
              label: w.choose.cooling,
              chosen: r.decidedBy === 'person' && r.want === 'cooling',
            },
            { want: null, label: w.choose.auto, chosen: r.decidedBy !== 'person' },
          ]
        : [],
      noChoice: !r.changes
        ? null
        : elsewhere
          ? w.elsewhere
          : !choosing && access.view === 'shown' && access.role !== 'member' && access.connected
            ? w.away
            : null,
      row: r,
    };
  });
}

/** Heating, cooling, or back to automatic (null) for one circuit, until somebody changes it. */
export function homeClimateChangeoverInput(
  circuit: string,
  want: 'heating' | 'cooling' | null,
  revision: number,
  request: string,
): WorkflowsControlInput | null {
  const read = WorkflowsControlInputSchema.safeParse({
    action: 'climate.changeover',
    revision,
    request,
    circuit,
    want,
    hours: null,
  });
  return read.success ? read.data : null;
}

/* The garden ------------------------------------------------------------------------------------------------------ */

export interface HomeWaterZoneView {
  key: string;
  zone: string;
  name: string;
  state: string;
  tone: HomeWorkflowTone;
  /** “6 min of 40 min today”. */
  today: string;
  last: string | null;
  /** How it closes with Home gone; amber when it doesn't. */
  limit: { text: string; tone: HomeWorkflowTone };
  row: WaterZoneRow;
}

/** Each place that gets water: what it does (or would do), its day so far, and how it closes without Home. */
export function homeWaterGarden(
  pages: readonly WorkflowsOutput[] | null | undefined,
  now: number,
  o: HomeViewOptions,
): HomeWaterZoneView[] {
  const w = homeWorkflowReadyWords(o.locale).garden;
  const noMinutes = fillWords(homeWorkflowsWords(o.locale).duration.min, { n: '0' });
  return (rowsOf(pages, 'garden') as readonly WaterZoneRow[]).map((r) => {
    const words = r.simulated ? w.would : w.state;
    return {
      key: r.zone,
      zone: r.zone,
      name: r.name,
      state:
        r.state === 'watering' && r.leftS !== null
          ? fillWords(words.wateringLeft, { time: homeWorkflowDuration(r.leftS, o) })
          : words[r.state],
      tone:
        r.state === 'fault'
          ? 'alert'
          : r.state === 'held' || r.state === 'stopping'
            ? 'warn'
            : r.state === 'watering' || r.state === 'opening'
              ? 'good'
              : 'calm',
      today: fillWords(w.today, {
        // None yet is said in the limit's own minutes, not as no seconds.
        time: r.todayS === 0 ? noMinutes : homeWorkflowDuration(r.todayS, o),
        limit: homeWorkflowDuration(r.dayLimitS, o),
      }),
      last: r.last
        ? fillWords(w.last, {
            when: homeWorkflowWhen(r.last.at, now, o),
            time: homeWorkflowDuration(r.last.ranS, o),
          })
        : null,
      limit: {
        text: w.limit[r.ownLimit],
        tone: r.ownLimit === 'none' || r.ownLimit === 'changed' ? 'warn' : 'calm',
      },
      row: r,
    };
  });
}

/** A time ahead as people say it: `today 21:00`, `tomorrow 05:30`, another day with its date. */
export function homeWaterAhead(iso: string, now: number, o: HomeViewOptions): string {
  const w = homeWorkflowReadyWords(o.locale).plan;
  const at = new Date(iso);
  const day = homeDayKey(at, o);
  if (day === homeDayKey(new Date(now), o)) return fillWords(w.today, { time: homeClock(at, o) });
  if (day === homeDayKey(new Date(now + 86_400_000), o))
    return fillWords(w.tomorrow, { time: homeClock(at, o) });
  return homeWorkflowWhen(iso, now, o);
}

export interface HomeWaterPlanView {
  key: string;
  name: string;
  line: string;
  tone: HomeWorkflowTone;
  /** Whether a decision is still to be taken again: a skip by the weather. */
  later: boolean;
  row: WaterPlanRow;
}

const DECIDED_AGAIN = new Set(['rain', 'rain_amount', 'rain_unknown', 'frost', 'inputs_unusable']);

/** Each program's next start, soonest first and the switched-off ones last, or why it would skip. */
export function homeWaterPlan(
  pages: readonly WorkflowsOutput[] | null | undefined,
  simulated: boolean,
  now: number,
  o: HomeViewOptions,
): HomeWaterPlanView[] {
  const w = homeWorkflowReadyWords(o.locale).plan;
  const rows = [...(rowsOf(pages, 'plan') as readonly WaterPlanRow[])];
  const when = (r: WaterPlanRow) =>
    !r.enabled ? Number.POSITIVE_INFINITY : r.next ? Date.parse(r.next) : Number.MAX_SAFE_INTEGER;
  rows.sort((a, b) => (when(a) === when(b) ? 0 : when(a) < when(b) ? -1 : 1));
  return rows.map((r) => {
    const starts = r.next
      ? fillWords(simulated ? w.wouldNext : w.next, {
          when: homeWaterAhead(r.next, now, o),
          time: homeWorkflowDuration(r.totalS, o),
        })
      : w.none;
    const skip = !r.why
      ? null
      : r.why === 'rain_amount'
        ? r.rainMm !== null
          ? fillWords(w.skips.rain_amount, { mm: formatHomeNumber(r.rainMm, 1, o.locale) })
          : w.skips.rain_amount_none
        : r.why === 'season'
          ? fillWords(w.skips.season, { date: r.next ? homeWorkflowDay(r.next, now, o) : '—' })
          : ((w.skips as Readonly<Record<string, string>>)[r.why] ?? homeWorkflowReasonText(r.why, o));
    return {
      key: r.program,
      name: r.name,
      line: !r.enabled
        ? w.off
        : r.why === 'season' && skip
          ? skip
          : skip && r.next
            ? `${homeWaterAhead(r.next, now, o)} · ${skip}`
            : starts,
      tone: !r.enabled ? 'calm' : r.why === 'fault' || r.why === 'held' ? 'warn' : 'calm',
      later: r.enabled && r.why !== null && DECIDED_AGAIN.has(r.why),
      row: r,
    };
  });
}

/* A pause while water runs ------------------------------------------------------------------------------------------ */

/**
 * Whether pausing Home now should first ask about the water: only when a real run is under way, since a pause holds back
 * Home's own stop too. A rehearsal runs nothing, so it never asks.
 */
export function homeWaterPauseAsks(
  summary: Pick<WorkflowsSummary, 'kind' | 'live' | 'counts'> | null | undefined,
): boolean {
  return summary?.kind === 'water' && summary.live.effects === 'real' && summary.counts.running > 0;
}

/* Home's card ----------------------------------------------------------------------------------------------------- */

/** One line about a family on Home's card, from the parts read for it; null when there is nothing to say. */
export function homeWorkflowCardLine(
  pages: readonly WorkflowsOutput[] | null | undefined,
  simulated: boolean,
  now: number,
  o: HomeViewOptions,
): string | null {
  const w = homeWorkflowReadyWords(o.locale);
  const circuits = rowsOf(pages, 'circuits') as readonly ClimateCircuitRow[];
  const changing = circuits.find((r) => (HOME_CLIMATE_CHANGE_STEPS as readonly string[]).includes(r.phase));
  if (changing?.want)
    return fillWords(changing.simulated ? w.card.wouldChange : w.card.changing, {
      mode: w.circuits.mode[changing.want],
    });
  const rooms = rowsOf(pages, 'comfort').length;
  const mode = circuits.find((r) => r.now !== null)?.now ?? null;
  if (mode && rooms) return w.card[mode](rooms, { count: String(rooms) });
  const watering = (rowsOf(pages, 'garden') as readonly WaterZoneRow[]).find(
    (r) => r.state === 'watering' && r.leftS !== null,
  );
  if (watering)
    return fillWords(watering.simulated ? w.card.wouldWater : w.card.watering, {
      zone: watering.name,
      time: homeWorkflowDuration(watering.leftS ?? 0, o),
    });
  const next = (rowsOf(pages, 'plan') as readonly WaterPlanRow[])
    .filter((r) => r.enabled && r.next && r.would === 'runs')
    .sort((a, b) => Date.parse(a.next ?? '') - Date.parse(b.next ?? ''))[0];
  if (next?.next)
    return fillWords(simulated ? w.card.water.would : w.card.water.next, {
      when: homeWaterAhead(next.next, now, o),
    });
  return null;
}

/** The parts Home's card reads for a family from 2.57 and 2.58. */
export const HOME_WORKFLOW_CARD_PARTS = {
  climate: ['circuits', 'comfort'],
  water: ['garden', 'plan'],
} as const satisfies Record<
  'climate' | 'water',
  readonly Page<'circuits' | 'comfort' | 'garden' | 'plan'>['part'][]
>;
