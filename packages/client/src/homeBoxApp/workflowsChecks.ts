/**
 * The checks on the real equipment and the steps to real use in the apps (Home API 2.57 climate, 2.58 water): what was
 * checked and what still has to be, one check walked through a step at a time, and what stands between a rehearsal and
 * real equipment, by who can clear it. Pure and shared by the web and the phone.
 *
 * - **Home moves nothing for a check.** A step says what the person does at the equipment; nothing here sends it.
 * - **A missing release is said as that.** It is nobody's to clear, so it is never in a list of things to do and no
 *   switch to real equipment is offered while it is missing, whatever the other answers say.
 */
import {
  type HomeRole,
  WORKFLOW_LIVE_BLOCKERS,
  type WorkflowCheckRow,
  type WorkflowCheckSession,
  type WorkflowCheckStep,
  type WorkflowChecksRefusal,
  type WorkflowItemRef,
  type WorkflowLiveBlocker,
  type WorkflowLiveRefusal,
  type WorkflowReadyKind,
  type WorkflowsChecksInput,
  WorkflowsChecksInput as WorkflowsChecksInputSchema,
  type WorkflowsChecksOutput,
  type WorkflowsLiveInput,
  WorkflowsLiveInput as WorkflowsLiveInputSchema,
  type WorkflowsLiveOutput,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import type { HomeViewOptions } from '../homeBox/when';
import { fillWords } from './words';
import {
  type HomeWorkflowNames,
  type HomeWorkflowsAccess,
  type HomeWorkflowTone,
  homeWorkflowDay,
  homeWorkflowDuration,
  homeWorkflowItemKey,
  homeWorkflowItemLabel,
  homeWorkflowReading,
  homeWorkflowsWords,
  homeWorkflowWord,
} from './workflows';
import { homeWorkflowReadyWords } from './workflowsReady';
import { homeWorkflowNumber } from './workflowsSetup';

export type {
  WorkflowCheckRow,
  WorkflowCheckSession,
  WorkflowChecksRefusal,
  WorkflowLiveBlocker,
  WorkflowLiveRefusal,
} from '@whombat/home-api/v2';

type ChecksPage = Extract<WorkflowsChecksOutput, { status: 'checks' }>;
export type HomeWorkflowLiveState = Extract<WorkflowsLiveOutput, { status: 'live_state' }>;
type CheckWords = ReturnType<typeof homeWorkflowReadyWords>['checks'];

/** The role a sensor has in the setup, by its value: how a row tells two sensors of one room apart. */
export type HomeWorkflowSensorRoles = ReadonlyMap<string, string>;
export const HOME_WORKFLOW_NO_ROLES: HomeWorkflowSensorRoles = new Map();

/** Every check has words in both languages; one from a newer Home box says its own. */
export function homeWorkflowCheckName(check: string, o: HomeViewOptions): string {
  const names = homeWorkflowReadyWords(o.locale).checks.name as Readonly<Record<string, string>>;
  return Object.hasOwn(names, check) ? (names[check] as string) : homeWorkflowWord(check);
}

function stepText(w: CheckWords, check: string, step: string): string {
  const steps = w.steps as Readonly<Record<string, Readonly<Record<string, string>>>>;
  return steps[check]?.[step] ?? homeWorkflowWord(step);
}

/** An item by name; a pump has its supply's, so it says that it is the pump. */
function itemText(
  ref: WorkflowItemRef,
  kind: WorkflowReadyKind,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
): string {
  if (ref.item !== 'pump') return homeWorkflowItemLabel(ref, kind, names, o);
  const supply = homeWorkflowItemLabel({ item: 'supply', id: ref.id }, kind, names, o);
  return `${homeWorkflowsWords(o.locale).item.kinds.pump} · ${supply}`;
}

function sensorText(
  valueId: string,
  among: readonly string[],
  roles: HomeWorkflowSensorRoles,
  o: HomeViewOptions,
): string {
  const role = roles.get(valueId);
  const words = homeWorkflowsWords(o.locale).input.roles as Readonly<Record<string, string>>;
  const text = role ? words[role] : undefined;
  const same = among.filter((v) => roles.get(v) === role);
  if (text && same.length <= 1) return text;
  const n = String(same.indexOf(valueId) + 1);
  return text ? `${text} ${n}` : fillWords(homeWorkflowReadyWords(o.locale).checks.sensor, { n });
}

/* The list -------------------------------------------------------------------------------------------------------- */

export interface HomeWorkflowCheckRowView {
  key: string;
  title: string;
  state: WorkflowCheckRow['state'];
  detail: string;
  tone: HomeWorkflowTone;
  /** The button's words, and what a screen reader hears; null when the person can't make it now. */
  action: { label: string; spoken: string } | null;
  row: WorkflowCheckRow;
}
export interface HomeWorkflowChecksView {
  /** “3 of 14 done”; null while nothing needs checking. */
  progress: string | null;
  /** Something to begin with, while nothing was checked yet. */
  first: string | null;
  groups: readonly { key: string; title: string; rows: readonly HomeWorkflowCheckRowView[] }[];
  /** The bench's checks by name, each once: made outside a home. */
  bench: readonly string[];
  /** Why the person can't start one now. */
  why: string | null;
  open: string | null;
  revision: number;
}

const mayCheck = (access: HomeWorkflowsAccess) =>
  access.view === 'shown' && access.connected && access.local && access.role !== 'member';

/** What was checked and what wasn't, by item, with what the person may start. */
export function homeWorkflowChecksView(
  pages: readonly ChecksPage[] | null,
  kind: WorkflowReadyKind,
  access: HomeWorkflowsAccess,
  names: HomeWorkflowNames,
  roles: HomeWorkflowSensorRoles,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowChecksView | null {
  const first = pages?.[0];
  if (!pages || !first) return null;
  const w = homeWorkflowReadyWords(o.locale).checks;
  const may = mayCheck(access);
  const rows = pages.flatMap((p) => p.checks);
  const groups = new Map<string, { title: string; rows: HomeWorkflowCheckRowView[] }>();
  const bench: string[] = [];
  for (const r of rows) {
    const name = homeWorkflowCheckName(r.check, o);
    if (r.where === 'bench') {
      if (!bench.includes(name)) bench.push(name);
      continue;
    }
    const key = homeWorkflowItemKey(r.item);
    const item = itemText(r.item, kind, names, o);
    const group = groups.get(key) ?? { title: item, rows: [] };
    const sensors = rows.flatMap((x) =>
      x.check === r.check && homeWorkflowItemKey(x.item) === key && x.valueId ? [x.valueId] : [],
    );
    const sensor = r.valueId ? sensorText(r.valueId, sensors, roles, o) : null;
    const title = sensor ? `${name} · ${sensor}` : name;
    const label = r.state === 'open' ? w.resume : r.state === 'missing' ? w.start : w.again;
    group.rows.push({
      key: `${r.check}|${key}|${r.valueId ?? ''}`,
      title,
      state: r.state,
      detail: r.at
        ? fillWords(w.on, { state: w.state[r.state], date: homeWorkflowDay(r.at, now, o) })
        : w.state[r.state],
      tone:
        r.state === 'passed'
          ? 'good'
          : r.state === 'failed'
            ? 'alert'
            : r.state === 'changed'
              ? 'warn'
              : 'calm',
      // One at a time: while one is under way only that one goes on.
      action:
        may && (first.open === null || r.state === 'open')
          ? { label, spoken: fillWords(w.of, { action: label, check: title, item }) }
          : null,
      row: r,
    });
    groups.set(key, group);
  }
  return {
    progress: first.counts.home
      ? fillWords(w.progress, { done: String(first.counts.homePassed), all: String(first.counts.home) })
      : null,
    first: may && first.counts.homePassed === 0 && first.open === null && groups.size ? w.first : null,
    groups: [...groups].map(([key, g]) => ({ key, ...g })),
    bench,
    why:
      may || access.view !== 'shown' || !access.connected
        ? null
        : access.role === 'member'
          ? w.member
          : w.route,
    open: first.open,
    revision: first.revision,
  };
}

/* One check, step by step ----------------------------------------------------------------------------------------- */

export interface HomeWorkflowCheckSheetView {
  title: string;
  item: string;
  /** Under way: the one step that is now. Null once every step was made. */
  now: {
    step: string;
    kind: WorkflowCheckStep['kind'];
    place: string;
    text: string;
    /** What the person measures in, for a `measure` step. */
    unit: '°C' | '%' | 'L' | 'W' | 's';
  } | null;
  /** The steps made so far, with what was seen or said. */
  made: readonly { key: string; text: string; detail: string; tone: HomeWorkflowTone }[];
  /** What Home reads now for it. */
  reads: string | null;
  facts: readonly { key: string; text: string; tone: HomeWorkflowTone }[];
  /** Who moved it, when that matters. */
  moved: string | null;
  mayPass: boolean;
  /** Its hour is over: it can only be started again. */
  expired: boolean;
}

const MEASURE_UNITS = ['°C', '%', 'L', 'W', 's'] as const;
type MeasureUnit = (typeof MEASURE_UNITS)[number];

/** The person measures in the unit the sensor reads in, and a temperature where there is no sensor to follow. */
function unitOf(session: WorkflowCheckSession, step: string): MeasureUnit {
  if (step !== 'beside') return '°C';
  const reading = session.readings[0]?.reading;
  const unit = reading?.kind === 'number' ? reading.unit : null;
  return MEASURE_UNITS.find((u) => u === unit) ?? '°C';
}

const figure = (value: number, unit: string | null, o: HomeViewOptions) => {
  // Seconds a check counts matter one by one, until there are very many.
  if (unit === 's' && value >= 600) return homeWorkflowDuration(value, o);
  const text = formatHomeNumber(value, Number.isInteger(value) ? 0 : 1, o.locale);
  return unit ? `${text} ${unit}` : text;
};

/** The sheet of one check: the step that is now, what was made, and what Home reads and worked out. */
export function homeWorkflowCheckSheet(
  session: WorkflowCheckSession,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowCheckSheetView {
  const w = homeWorkflowReadyWords(o.locale).checks;
  const at = session.steps.findIndex((s) => s.state === 'now');
  const step = at < 0 ? null : session.steps[at];
  const reading = session.readings.find((r) => r.reading !== null)?.reading ?? null;
  return {
    title: homeWorkflowCheckName(session.check, o),
    item: itemText(session.item, session.kind, names, o),
    now: step
      ? {
          step: step.step,
          kind: step.kind,
          place: fillWords(w.step, { n: String(at + 1), all: String(session.steps.length) }),
          text: stepText(w, session.check, step.step),
          unit: unitOf(session, step.step),
        }
      : null,
    made: session.steps
      .filter((s) => s.state === 'made' || s.state === 'missed')
      .map((s) => ({
        key: s.step,
        text: stepText(w, session.check, s.step),
        detail:
          s.state === 'missed'
            ? w.missed
            : s.yes !== null
              ? w.told[s.yes ? 'yes' : 'no']
              : s.measured
                ? fillWords(w.measured, { value: figure(s.measured.value, s.measured.unit, o) })
                : s.kind === 'watch'
                  ? w.seen
                  : w.stepDone,
        tone: s.state === 'missed' || s.yes === false ? 'warn' : 'good',
      })),
    reads: session.readings.length
      ? fillWords(w.readsNow, { reading: reading ? homeWorkflowReading(reading, o) : w.noReading })
      : null,
    facts: session.facts.flatMap((f) =>
      f.value === null
        ? []
        : [
            {
              key: f.fact,
              text: fillWords(w.facts[f.fact], { value: figure(f.value, f.unit, o) }),
              tone: f.ok === false ? ('warn' as const) : ('calm' as const),
            },
          ],
    ),
    moved: session.moved === 'by_hand' ? null : w.moved[session.moved],
    mayPass: session.mayPass,
    expired: now >= Date.parse(session.expires),
  };
}

/** Starting a check at the revision seen; null when the row isn't one a home makes. */
export function homeWorkflowCheckBegin(
  kind: WorkflowReadyKind,
  row: WorkflowCheckRow,
  revision: number,
  request: string,
): WorkflowsChecksInput | null {
  if (row.where !== 'home') return null;
  return checksInput({
    action: 'begin',
    kind,
    revision,
    check: row.check,
    item: row.item,
    valueId: row.valueId,
    request,
  });
}

/** What the person says of the step that is now: that it's done, yes or no, or what their own meter reads. */
export type HomeWorkflowCheckSaid =
  | { as: 'done' }
  | { as: 'answer'; yes: boolean }
  | { as: 'measured'; typed: string };

/** The step to send; null for a step only Home can see, or a figure that isn't one. */
export function homeWorkflowCheckStepInput(
  session: WorkflowCheckSession,
  said: HomeWorkflowCheckSaid,
  request: string,
): WorkflowsChecksInput | null {
  const step = session.steps.find((s) => s.state === 'now');
  const fits = { do: 'done', answer: 'answer', measure: 'measured', watch: null } as const;
  if (!step || fits[step.kind] !== said.as) return null;
  const value = said.as === 'measured' ? homeWorkflowNumber(said.typed) : null;
  if (said.as === 'measured' && value === null) return null;
  return checksInput({
    action: 'step',
    kind: session.kind,
    session: session.session,
    step: step.step,
    made:
      said.as === 'measured'
        ? { as: 'measured', measured: { value, unit: unitOf(session, step.step) } }
        : said,
    request,
  });
}

/** Keeping the result. A pass is only asked when Home saw every step. */
export function homeWorkflowCheckFinishInput(
  session: WorkflowCheckSession,
  verdict: 'passed' | 'failed',
  more: { witness: string; note: string },
  request: string,
): WorkflowsChecksInput | null {
  if (verdict === 'passed' && !session.mayPass) return null;
  return checksInput({
    action: 'finish',
    kind: session.kind,
    session: session.session,
    verdict,
    witness: more.witness.trim() || null,
    note: more.note.trim() || null,
    request,
  });
}

function checksInput(raw: unknown): WorkflowsChecksInput | null {
  const read = WorkflowsChecksInputSchema.safeParse(raw);
  return read.success ? read.data : null;
}

export function homeWorkflowChecksRefusalText(why: WorkflowChecksRefusal, o: HomeViewOptions): string {
  return homeWorkflowReadyWords(o.locale).checks.refused[why];
}

/* Real equipment -------------------------------------------------------------------------------------------------- */

export interface HomeWorkflowBlockerView {
  key: string;
  text: string;
}
export interface HomeWorkflowLiveView {
  /** “Rehearsing”, “In use since 3 May”. */
  now: string;
  tone: HomeWorkflowTone;
  live: boolean;
  /** Said while the release is missing: that no one in a home can change it. Null on a released box. */
  release: string | null;
  /** What this home needs besides, by who clears it; never the release. */
  title: string | null;
  groups: readonly {
    by: 'owner' | 'at_equipment';
    title: string;
    rows: readonly HomeWorkflowBlockerView[];
  }[];
  more: string | null;
  /** Everything that doesn't close by itself, for the owner to accept by name; only on a released box. */
  accept: readonly { key: string; ref: WorkflowItemRef; label: string }[];
  /** Whether the switch to real equipment is drawn at all. */
  canGoLive: boolean;
  canGoBack: boolean;
  /** Who may switch it, when that isn't this person here. */
  who: string | null;
  digest: string | null;
  revision: number;
}

const RELEASE: ReadonlySet<string> = new Set(WORKFLOW_LIVE_BLOCKERS.slice(0, 2));

/** What stands between a rehearsal and real equipment, as the page draws it. */
export function homeWorkflowLiveView(
  pages: readonly HomeWorkflowLiveState[] | null,
  access: HomeWorkflowsAccess,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowLiveView | null {
  const state = pages?.[0];
  if (!pages || !state) return null;
  const w = homeWorkflowReadyWords(o.locale).live;
  const released = state.release.outstanding.length === 0;
  const blockers = pages.flatMap((p) => p.blockers).filter((b) => !RELEASE.has(b.blocker));
  const about = (b: WorkflowLiveBlocker) =>
    b.item ? itemText(b.item, state.kind, names, o) : homeWorkflowsWords(o.locale).item.system[state.kind];
  const text = (b: WorkflowLiveBlocker): string => {
    switch (b.blocker) {
      case 'check_missing':
      case 'check_failed':
      case 'check_changed':
        return fillWords(w.blocker[b.blocker], {
          check: homeWorkflowCheckName(b.check ?? '', o),
          item: about(b),
        });
      case 'box_check':
        return b.item ? fillWords(w.blocker.box_check_at, { item: about(b) }) : w.blocker.box_check;
      case 'not_set_up':
      case 'switched_off':
        return w.blocker[b.blocker];
      case 'other_writer':
      case 'no_own_protection':
      case 'no_device_limit':
        return fillWords(w.blocker[b.blocker], { item: about(b) });
      default:
        return w.release;
    }
  };
  const limits = blockers.filter((b) => b.blocker === 'no_device_limit' && b.item !== null);
  const local = access.view === 'shown' && access.local && access.connected;
  const role: HomeRole = access.view === 'shown' ? access.role : 'member';
  const live = state.now === 'live';
  // The Home box says whether it would; the app also never offers it past a missing release.
  const canGoLive =
    state.canGoLive && released && local && role === 'owner' && !live && state.digest !== null;
  // What the owner accepts by name is not in the way twice.
  const listed = canGoLive ? blockers.filter((b) => b.blocker !== 'no_device_limit') : blockers;
  const groups = (['owner', 'at_equipment'] as const).flatMap((by) => {
    const rows = listed
      .filter((b) => b.by === by)
      .map((b, i) => ({
        key: `${b.blocker}|${b.item ? homeWorkflowItemKey(b.item) : ''}|${b.check ?? ''}|${i}`,
        text: text(b),
      }));
    return rows.length ? [{ by, title: w.by[by], rows }] : [];
  });
  const read = pages.reduce((n, p) => n + p.blockers.length, 0);
  const left = Math.max(0, state.total - read);
  return {
    now:
      live && state.since
        ? fillWords(w.now.live, { date: homeWorkflowDay(state.since, now, o) })
        : w.now[state.now === 'off' ? 'off' : 'rehearsal'],
    tone: live ? 'good' : 'calm',
    live,
    release: released ? null : w.release,
    title: groups.length ? (released ? w.inWay : w.inWayLater) : null,
    groups,
    more: left ? w.more(left, { count: String(left) }) : null,
    accept: canGoLive
      ? limits.flatMap((b) =>
          b.item
            ? [
                {
                  key: homeWorkflowItemKey(b.item),
                  ref: b.item,
                  label: fillWords(w.accept, { item: about(b) }),
                },
              ]
            : [],
        )
      : [],
    canGoLive,
    canGoBack: live && local && role !== 'member',
    who: released && !live && !canGoLive && !groups.length ? w.ownerOnly : null,
    digest: state.digest,
    revision: state.revision,
  };
}

/** Going live, for the setup looked at, with every limit accepted by name; null while one isn't. */
export function homeWorkflowGoLiveInput(
  kind: WorkflowReadyKind,
  view: HomeWorkflowLiveView,
  accepted: ReadonlySet<string>,
  request: string,
): WorkflowsLiveInput | null {
  if (!view.canGoLive || !view.accept.every((a) => accepted.has(a.key))) return null;
  const read = WorkflowsLiveInputSchema.safeParse({
    action: 'go_live',
    kind,
    revision: view.revision,
    digest: view.digest,
    accept: view.accept.map((a) => a.ref),
    request,
  });
  return read.success ? read.data : null;
}

export function homeWorkflowRehearseInput(
  kind: WorkflowReadyKind,
  revision: number,
  request: string,
): WorkflowsLiveInput {
  return { action: 'rehearse', kind, revision, request };
}

export function homeWorkflowLiveRefusalText(why: WorkflowLiveRefusal, o: HomeViewOptions): string {
  return homeWorkflowReadyWords(o.locale).live.refused[why];
}
