/**
 * The owner's handover rehearsal (docs/design-handoff/home-handover/, docs/decisions/home.md): which routine controls
 * each group of equipment now, the week's comparison between the previous routine, Home and an independent expected
 * result, why a group is paused, and the owner's pause, recheck, handback and the separate check of its result. The
 * room's residents get only their room's line (`handoverRoomView`), read on its own, never from the owner's report.
 *
 * Home API 2.13 has no call for any of this. Only a made-up rehearsal (`fakeHandover.ts`) supplies one, so the apps
 * offer these pages only where the app was handed such a source: never because of a version, a role, the move from
 * Home Assistant, a device list or the house's targets. Every report is a dry run, and nothing here can start a real
 * transfer: there is no step for one. The phases and reasons are those of Home's own rehearsal journal (whombat-home
 * `services/core/src/handover.ts`): approval, stop, settle, refresh, record and enable leave nobody's control
 * confirmed, and only a fresh owner decision for the group handed back last starts a return.
 *
 * Pure, so the web and the phone show the same: they draw what `handoverView` says and offer only what
 * `handoverOffered` allows.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import { formatHomeNumber } from '../homeBox/format';
import { homeList } from '../homeBox/views';
import { HOME_HANDOVER_WORDS } from '../i18n/messages/homeHandover';
import { clientTree, type ReadTree } from '../i18n/tree';
import type { HomeConnectionState } from './connection';

export type HandoverWords = ReadTree<typeof HOME_HANDOVER_WORDS.tree>;

/** The handover words in a locale. */
export function homeHandoverWords(locale?: string | null): HandoverWords {
  return clientTree(locale, HOME_HANDOVER_WORDS);
}

/** The groups in the order the rehearsal takes them over; handback goes the other way. */
export const HANDOVER_GROUPS = ['lights', 'blinds', 'energy-climate'] as const;
export type HandoverGroupKey = (typeof HANDOVER_GROUPS)[number];

/** A transfer's phase in Home's rehearsal journal. */
export const HANDOVER_PHASES = [
  'original',
  'rehearsed',
  'approved',
  'stopped',
  'settled',
  'refreshed',
  'recorded',
  'enabled',
  'active',
  'interrupted',
] as const;
export type HandoverPhase = (typeof HANDOVER_PHASES)[number];

/** Between approval and the independent check nobody's control is confirmed: both routines stay off. */
const UNDER_WAY: ReadonlySet<HandoverPhase> = new Set([
  'approved',
  'stopped',
  'settled',
  'refreshed',
  'recorded',
  'enabled',
]);

/** Why Home's rehearsal journal paused a group. */
export const HANDOVER_REASONS = [
  'restart',
  'cancelled',
  'inventory changed',
  'refresh state and choices',
  'authority or time uncertain',
  'pause or restore',
  'check controls and protections',
  'incomplete group',
  'missing target',
  'unknown target',
  'unknown or competing writer',
  'writer not confirmed',
  'unsettled command',
  'uncertain delivery',
  'cannot keep manual choice',
  'missing manual choice',
] as const;
export type HandoverReason = (typeof HANDOVER_REASONS)[number];

/** What the owner reads about a paused group: the reason in plain words. */
export type HandoverProblem = keyof HandoverWords['problem'];

/** The plain reason for a paused group. A restart reads differently on the way back. */
export function handoverProblem(reason: HandoverReason, returning: boolean): HandoverProblem {
  switch (reason) {
    case 'restart':
      return returning ? 'returning' : 'interrupted';
    case 'cancelled':
      return 'paused';
    case 'inventory changed':
    case 'refresh state and choices':
      return 'changed';
    case 'authority or time uncertain':
      return 'permission';
    case 'pause or restore':
      return 'restore';
    case 'check controls and protections':
      return 'protection';
    case 'incomplete group':
    case 'missing target':
    case 'unknown target':
    case 'unknown or competing writer':
    case 'writer not confirmed':
      return 'outside';
    case 'cannot keep manual choice':
    case 'missing manual choice':
      return 'hold';
    default:
      return 'uncertain';
  }
}

export type HandoverValue =
  | { kind: 'switch'; on: boolean }
  | { kind: 'percent'; value: number }
  | { kind: 'celsius'; value: number };

export type HandoverGlyph = 'lamp' | 'blinds' | 'car' | 'thermometer' | 'settings';

/** Home's own routine that would take a device over. */
export type HandoverController = 'lights' | 'shade' | 'energy' | 'floorHeating';

/** One device in a group: who switches it today (`original`, the other system's routine) and who would. */
export interface HandoverDevice {
  target: string;
  name: string;
  glyph: HandoverGlyph;
  original: string;
  candidate: HandoverController;
}

/** Why Home's result differed from the previous routine's at those hours. */
export type HandoverWhy = keyof HandoverWords['why'];

/** The same outcome for the same reason at one or more hours of the week. */
export interface HandoverDifference {
  target: string;
  /** Hours after the week's start, in Home's UTC report. */
  hours: number[];
  previous: HandoverValue;
  home: HandoverValue;
  expected: HandoverValue;
  why: HandoverWhy;
  /** Whether the difference had its safety check. */
  safe: boolean;
}

/** What starts the previous routine, as a resident would recognise it. */
export type HandoverPath =
  | { kind: 'chain'; trigger: string; script: string; scene: string; timerOff: boolean }
  | { kind: 'schedule' }
  | { kind: 'linked' };

export interface HandoverGroup {
  key: HandoverGroupKey;
  /** The other system's routines that control the group today. */
  original: string[];
  devices: HandoverDevice[];
  path: HandoverPath;
  /** `outdated`: the equipment changed since the week was compared; `gap`: part of the week is missing. */
  comparison: 'complete' | 'gap' | 'outdated';
  differences: HandoverDifference[];
  /** Whether the rehearsal practised handing this group back successfully. */
  returnChecked: boolean;
  phase: HandoverPhase;
  returning: boolean;
  /** The controller on record. Never proof of control: only `active` and `original` are verified. */
  recorded: 'original' | 'candidate' | null;
  reason: HandoverReason | null;
  /** A recheck found both routines off, earlier requests settled and the manual choices keepable. */
  ready: boolean;
  /** The independent check confirmed the original routines are back. */
  returned: boolean;
}

/** The owner's rehearsal report. Always a dry run. */
export interface HandoverReport {
  dryRun: true;
  revision: number;
  /** The equipment the comparison and every review are bound to. */
  inventory: string;
  /** The compared week: its first hour (UTC), its length and the checks per control. */
  week: { start: string; days: number; checks: number };
  groups: HandoverGroup[];
}

/** What reading the rehearsal says: its report, none proposed, or Home refusing this person. */
export type HandoverRead =
  | { kind: 'report'; report: HandoverReport }
  | { kind: 'none' }
  | { kind: 'refused' };

/** What the owner can ask the rehearsal to do. There is no step for a real transfer. */
export type HandoverStep = 'pause' | 'check' | 'handback' | 'verify';

export interface HandoverStepInput {
  step: HandoverStep;
  group: HandoverGroupKey;
  /** The report the request was made from: any newer revision or other equipment refuses it. */
  revision: number;
  inventory: string;
}

export type HandoverStepResult =
  | { ok: true; report: HandoverReport; unresolved?: boolean }
  | { ok: false; problem: 'stale' | 'out of order'; report: HandoverReport }
  | { ok: false; problem: 'refused' };

/** A room's line for the people who may see the room: only whether its light routines run. */
export interface HandoverRoomNotice {
  room: string;
  /** The room's light the line is about, as Home names it. */
  device: string;
  state: 'running' | 'paused' | 'unknown';
}

/**
 * A handover rehearsal the app was handed. Only fixtures make one: Home API 2.13 has no call for it, so a live Home box
 * never has a rehearsal and its apps never show these pages.
 */
export interface HomeHandoverRehearsal {
  /** The owner's report; `refused` for anyone else. Rejects when Home didn't answer. */
  read(): Promise<HandoverRead>;
  step(input: HandoverStepInput): Promise<HandoverStepResult>;
  /** A room's own line, without the owner's report; null when the room's routines aren't part of a handover. */
  room(room: string): Promise<HandoverRoomNotice | null>;
}

/**
 * Whether the session's state ends the person's access to the report: Home refused them, removed them or changed their
 * role. The page then drops the report and any open review at once. A dropped connection only makes actions unavailable.
 */
export function handoverAccessEnded(state: HomeConnectionState | null): boolean {
  if (!state) return false;
  return (
    state.phase === 'refused' ||
    (state.phase === 'closed' && (state.why === 'removed' || state.why === 'role_changed'))
  );
}

/* Checking what came in ------------------------------------------------------------------------------------------- */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function isValue(v: unknown): v is HandoverValue {
  if (!isObject(v)) return false;
  if (v.kind === 'switch') return typeof v.on === 'boolean';
  return (
    (v.kind === 'percent' || v.kind === 'celsius') && typeof v.value === 'number' && Number.isFinite(v.value)
  );
}

const WHYS: ReadonlySet<string> = new Set(Object.keys(HOME_HANDOVER_WORDS.tree.why));
const GLYPHS: ReadonlySet<string> = new Set(['lamp', 'blinds', 'car', 'thermometer', 'settings']);
const CONTROLLERS: ReadonlySet<string> = new Set(['lights', 'shade', 'energy', 'floorHeating']);

function isGroup(v: unknown, key: HandoverGroupKey): v is HandoverGroup {
  if (!isObject(v) || v.key !== key) return false;
  if (!Array.isArray(v.original) || !v.original.length || !v.original.every(isText)) return false;
  if (!Array.isArray(v.devices) || !v.devices.length) return false;
  const targets = new Set<string>();
  for (const d of v.devices) {
    if (!isObject(d) || !isText(d.target) || !isText(d.name) || !isText(d.original)) return false;
    if (!GLYPHS.has(String(d.glyph)) || !CONTROLLERS.has(String(d.candidate))) return false;
    targets.add(d.target);
  }
  if (!Array.isArray(v.differences)) return false;
  for (const d of v.differences) {
    if (!isObject(d) || !targets.has(String(d.target)) || !WHYS.has(String(d.why))) return false;
    if (!Array.isArray(d.hours) || !d.hours.length || !d.hours.every(isCount)) return false;
    if (!isValue(d.previous) || !isValue(d.home) || !isValue(d.expected) || typeof d.safe !== 'boolean')
      return false;
  }
  const path = v.path;
  if (!isObject(path)) return false;
  if (path.kind === 'chain') {
    if (
      !isText(path.trigger) ||
      !isText(path.script) ||
      !isText(path.scene) ||
      typeof path.timerOff !== 'boolean'
    )
      return false;
  } else if (path.kind !== 'schedule' && path.kind !== 'linked') return false;
  return (
    ['complete', 'gap', 'outdated'].includes(String(v.comparison)) &&
    typeof v.returnChecked === 'boolean' &&
    (HANDOVER_PHASES as readonly string[]).includes(String(v.phase)) &&
    typeof v.returning === 'boolean' &&
    (v.recorded === null || v.recorded === 'original' || v.recorded === 'candidate') &&
    (v.reason === null || (HANDOVER_REASONS as readonly string[]).includes(String(v.reason))) &&
    (v.phase === 'interrupted') === (v.reason !== null) &&
    typeof v.ready === 'boolean' &&
    typeof v.returned === 'boolean'
  );
}

/**
 * The report when it is whole and a dry run, else null. A report that isn't a dry run, has groups missing or out of
 * order, or names a phase, a reason or a device the apps don't know is never drawn: no part of it is trusted.
 */
export function parseHandoverReport(raw: unknown): HandoverReport | null {
  if (!isObject(raw) || raw.dryRun !== true || !isCount(raw.revision) || !isText(raw.inventory)) return null;
  const week = raw.week;
  if (!isObject(week) || typeof week.start !== 'string' || !Number.isFinite(Date.parse(week.start)))
    return null;
  if (!isCount(week.days) || !week.days || !isCount(week.checks)) return null;
  const groups = raw.groups;
  if (!Array.isArray(groups) || groups.length !== HANDOVER_GROUPS.length) return null;
  if (!HANDOVER_GROUPS.every((key, i) => isGroup(groups[i], key))) return null;
  return raw as unknown as HandoverReport;
}

/* What the owner may do ------------------------------------------------------------------------------------------- */

/** What the owner's page offers: Check again, Review handback, Check result and Pause rehearsal. */
export type HandoverAction = 'check' | 'review' | 'result' | 'pause';

/** The step an offered action asks of the rehearsal (Review handback's confirmation is `handback`). */
export const HANDOVER_STEP_OF: Readonly<Record<HandoverAction, HandoverStep>> = {
  check: 'check',
  review: 'handback',
  result: 'verify',
  pause: 'pause',
};

/** The group handed back next: the last one that isn't with its original routines; -1 when none is. */
export function handoverLast(report: HandoverReport): number {
  for (let i = report.groups.length - 1; i >= 0; i--) if (report.groups[i]?.phase !== 'original') return i;
  return -1;
}

export function handoverUnderWay(g: Pick<HandoverGroup, 'phase'>): boolean {
  return UNDER_WAY.has(g.phase);
}

/**
 * Whether the page offers an action for a group now. Pause while Home rehearses, runs or takes a group over; Check
 * again and Review handback only for the group handed back next (groups go back in reverse order), Review only once a
 * recheck found everything settled; Check result only while a return waits for its independent confirmation.
 */
export function handoverOffered(
  report: HandoverReport,
  key: HandoverGroupKey,
  action: HandoverAction,
): boolean {
  const i = report.groups.findIndex((g) => g.key === key);
  const g = report.groups[i];
  if (!g) return false;
  const last = i === handoverLast(report);
  switch (action) {
    case 'pause':
      return g.phase === 'rehearsed' || g.phase === 'active' || (handoverUnderWay(g) && !g.returning);
    case 'check':
      return last && g.phase === 'interrupted' && !g.ready;
    case 'review':
      return last && (g.phase === 'active' || (g.phase === 'interrupted' && g.ready));
    case 'result':
      return handoverUnderWay(g) && g.returning;
    default:
      return false;
  }
}

/** The actions a group offers now, in the order the page shows them. */
export function handoverActions(report: HandoverReport, key: HandoverGroupKey): HandoverAction[] {
  return (['check', 'review', 'result', 'pause'] as const).filter((a) => handoverOffered(report, key, a));
}

/** The group the page opens on: the one handed back next, else the first. */
export function handoverDefaultGroup(report: HandoverReport): HandoverGroupKey {
  return report.groups[Math.max(0, handoverLast(report))]?.key ?? HANDOVER_GROUPS[0];
}

/** How long an opened handback review stays good for. */
export const HANDOVER_REVIEW_MS = 120_000;

/**
 * An opened handback review: single-use, bound to the group, the direction, the report's revision and its equipment.
 * Any change to the report, a closed review or its expiry makes it unusable; nothing is sent then.
 */
export interface HandoverReview {
  group: HandoverGroupKey;
  direction: 'back';
  revision: number;
  inventory: string;
  openedAt: number;
}

export function handoverReview(
  report: HandoverReport,
  group: HandoverGroupKey,
  now: number,
): HandoverReview | null {
  if (!handoverOffered(report, group, 'review')) return null;
  return { group, direction: 'back', revision: report.revision, inventory: report.inventory, openedAt: now };
}

/** Whether a review may still be confirmed against the report the page holds now. */
export function handoverReviewValid(review: HandoverReview, report: HandoverReport, now: number): boolean {
  return (
    review.direction === 'back' &&
    review.revision === report.revision &&
    review.inventory === report.inventory &&
    now >= review.openedAt &&
    now - review.openedAt < HANDOVER_REVIEW_MS &&
    handoverOffered(report, review.group, 'review')
  );
}

/* What the owner's page shows -------------------------------------------------------------------------------------- */

const GROUP_WORD: Record<HandoverGroupKey, keyof HandoverWords['group']> = {
  lights: 'lights',
  blinds: 'blinds',
  'energy-climate': 'energyClimate',
};

const GROUP_GLYPH: Record<HandoverGroupKey, HandoverGlyph | 'zap'> = {
  lights: 'lamp',
  blinds: 'blinds',
  'energy-climate': 'zap',
};

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export function handoverGroupName(w: HandoverWords, key: HandoverGroupKey): string {
  return w.group[GROUP_WORD[key]];
}

function originals(g: HandoverGroup, locale: string): string {
  return homeList(g.original, locale);
}

/** Who controls a group now, as the group picker says it. Only `active` and `original` are verified. */
function currentOf(w: HandoverWords, g: HandoverGroup, locale: string): string {
  if (g.phase === 'original' || g.phase === 'rehearsed') return originals(g, locale);
  if (g.phase === 'active') return w.controller.home;
  if (g.phase === 'interrupted') return w.controller.paused;
  return w.controller.unconfirmed;
}

function recordedOf(w: HandoverWords, g: HandoverGroup, locale: string): string {
  if (g.recorded === 'candidate') return w.controller.home;
  if (g.recorded === 'original') return originals(g, locale);
  return w.controller.unconfirmed;
}

/** What blocks a proposal before anything starts: a missing part of the week, an unchecked difference, no return. */
export type HandoverBlocker = keyof HandoverWords['blocker'];

export function handoverBlocker(g: HandoverGroup): HandoverBlocker | null {
  if (g.phase !== 'original') return null;
  if (g.comparison === 'gap') return 'gap';
  if (g.differences.some((d) => !d.safe)) return 'unsafe';
  if (!g.returnChecked) return 'proof';
  return null;
}

export function handoverValue(w: HandoverWords, v: HandoverValue, locale: string): string {
  if (v.kind === 'switch') return v.on ? w.value.on : w.value.off;
  const n = formatHomeNumber(v.value, 0, locale);
  return v.kind === 'percent' ? `${n}%` : `${n} °C`;
}

export interface HandoverPickerItem {
  key: HandoverGroupKey;
  name: string;
  current: string;
  glyph: HandoverGlyph | 'zap';
  selected: boolean;
}

export interface HandoverStatusView {
  kind: 'paused' | 'waiting' | 'returned' | 'ok';
  kicker: string;
  title: string;
  detail: string;
  /** “On record · …” while the controller isn't confirmed. */
  onRecord: string | null;
  /** “Hand back Energy and climate first.” when another group goes back before this one. */
  order: string | null;
  /** What keeps working (or what has to pass first) while both routines are off. */
  quiet: string | null;
}

export interface HandoverRouteRow {
  target: string;
  glyph: HandoverGlyph;
  name: string;
  from: string;
  to: string;
}

export interface HandoverDifferenceView {
  target: string;
  name: string;
  times: string[];
  /** The times with their UTC mark, as one line. */
  when: string;
  previous: string;
  home: string;
  expected: string;
  why: string;
}

export type HandoverComparisonView =
  | { kind: 'outdated' | 'gap'; title: string; text: string }
  | {
      kind: 'week';
      title: string;
      week: string;
      differences: HandoverDifferenceView[];
      verdict: { tone: 'sage' | 'amber'; text: string };
    };

export interface HandoverView {
  picker: HandoverPickerItem[];
  group: HandoverGroupKey;
  groupName: string;
  status: HandoverStatusView;
  actions: HandoverAction[];
  equipment: { title: string; reverse: boolean; rows: HandoverRouteRow[]; path: string; dashboard: string };
  comparison: HandoverComparisonView;
  /** What a screen reader hears after a change of group or state: “Lights · Paused”. */
  summary: string;
}

function pathText(w: HandoverWords, path: HandoverPath): string {
  if (path.kind === 'schedule') return w.path.schedule;
  if (path.kind === 'linked') return w.path.linked;
  const chain = fill(w.path.chain, { trigger: path.trigger, script: path.script, scene: path.scene });
  return path.timerOff ? `${chain} ${w.path.timerOff}` : chain;
}

/** An hour of the compared week as Home's UTC report shows it (“7 Jul, 13:00”). */
function hourOf(start: number, hour: number, locale: string): string {
  return new Date(start + hour * 3_600_000).toLocaleString(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The compared week (“6–13 July”), without `formatRange`, which the phone's engine lacks. */
function weekRange(start: number, days: number, locale: string): string {
  const from = new Date(start);
  const to = new Date(start + days * 86_400_000);
  const month = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long' });
  if (from.getUTCMonth() === to.getUTCMonth())
    return `${from.getUTCDate()}–${to.getUTCDate()} ${month.format(to)}`;
  return `${from.getUTCDate()} ${month.format(from)} – ${to.getUTCDate()} ${month.format(to)}`;
}

function comparisonOf(
  w: HandoverWords,
  report: HandoverReport,
  g: HandoverGroup,
  locale: string,
): HandoverComparisonView {
  if (g.comparison === 'outdated')
    return { kind: 'outdated', title: w.compare.changed, text: w.problem.changed };
  if (g.comparison === 'gap') return { kind: 'gap', title: w.compare.gap, text: w.blocker.gap };
  const start = Date.parse(report.week.start);
  const names = new Map(g.devices.map((d) => [d.target, d.name] as const));
  const count = g.differences.reduce((n, d) => n + d.hours.length, 0);
  const unsafe = g.differences.some((d) => !d.safe);
  return {
    kind: 'week',
    title: w.compare.count(count, { days: report.week.days }),
    week: fill(w.compare.week, {
      range: weekRange(start, report.week.days, locale),
      checks: report.week.checks,
    }),
    differences: g.differences.map((d) => {
      const times = d.hours.map((h) => hourOf(start, h, locale));
      return {
        target: d.target,
        name: names.get(d.target) ?? d.target,
        times,
        when: fill(w.compare.utc, { times: times.join(' · ') }),
        previous: handoverValue(w, d.previous, locale),
        home: handoverValue(w, d.home, locale),
        expected: handoverValue(w, d.expected, locale),
        why: w.why[d.why],
      };
    }),
    verdict: unsafe ? { tone: 'amber', text: w.blocker.unsafe } : { tone: 'sage', text: w.compare.matched },
  };
}

function statusOf(
  w: HandoverWords,
  report: HandoverReport,
  g: HandoverGroup,
  locale: string,
): HandoverStatusView {
  const index = report.groups.indexOf(g);
  const last = handoverLast(report);
  const lastGroup = report.groups[last];
  const order =
    lastGroup && last > index && g.phase !== 'original'
      ? fill(w.status.first, { group: handoverGroupName(w, lastGroup.key) })
      : null;
  const problem = g.reason ? handoverProblem(g.reason, g.returning) : null;
  const quiet = problem === 'protection' ? w.status.protection : w.physical;
  if (g.phase === 'interrupted')
    return {
      kind: 'paused',
      kicker: w.status.onHold,
      title: w.status.bothPaused,
      detail: g.ready ? w.status.ready : `${w.problem[problem ?? 'uncertain']} ${w.status.safe}`,
      onRecord: fill(w.status.onRecord, { name: recordedOf(w, g, locale) }),
      order,
      quiet,
    };
  if (handoverUnderWay(g))
    return {
      kind: 'waiting',
      kicker: w.status.waiting,
      title: w.status.unconfirmed,
      detail: w.status.pending,
      onRecord: fill(w.status.onRecord, { name: recordedOf(w, g, locale) }),
      order,
      quiet,
    };
  const blocker = handoverBlocker(g);
  const detail = g.returned
    ? `${w.status.returned} ${w.status.kept}`
    : g.phase === 'active'
      ? w.status.active
      : g.phase === 'rehearsed'
        ? w.status.rehearsed
        : blocker
          ? w.blocker[blocker]
          : w.status.original;
  return {
    kind: g.returned ? 'returned' : 'ok',
    kicker: g.returned ? w.status.confirmed : w.status.inControl,
    title: currentOf(w, g, locale),
    detail,
    onRecord: null,
    order,
    quiet: null,
  };
}

/** The owner's page for one group of the report, in the person's locale. */
export function handoverView(
  report: HandoverReport,
  selected: HandoverGroupKey,
  o: { locale?: string | null },
): HandoverView {
  const locale = formatLocaleOf(o.locale);
  const w = homeHandoverWords(o.locale);
  const g = report.groups.find((x) => x.key === selected) ?? report.groups[0];
  if (!g) throw new Error('A handover report always has its groups');
  const reverse = g.phase === 'active' || g.returned || g.ready || (g.returning && g.phase !== 'original');
  const status = statusOf(w, report, g, locale);
  const state = g.returned
    ? w.status.confirmed
    : g.phase === 'interrupted' && g.ready
      ? w.status.ready
      : currentOf(w, g, locale);
  return {
    picker: report.groups.map((x) => ({
      key: x.key,
      name: handoverGroupName(w, x.key),
      current: currentOf(w, x, locale),
      glyph: GROUP_GLYPH[x.key],
      selected: x === g,
    })),
    group: g.key,
    groupName: handoverGroupName(w, g.key),
    status,
    actions: handoverActions(report, g.key),
    equipment: {
      title: g.returned ? w.equipment.restored : reverse ? w.equipment.back : w.equipment.proposed,
      reverse,
      rows: g.devices.map((d) => {
        const home = w.controller[d.candidate];
        return {
          target: d.target,
          glyph: d.glyph,
          name: d.name,
          from: reverse ? home : d.original,
          to: reverse ? d.original : home,
        };
      }),
      path: pathText(w, g.path),
      dashboard: w.path.dashboard,
    },
    comparison: comparisonOf(w, report, g, locale),
    summary: fill(w.status.summary, { group: handoverGroupName(w, g.key), state }),
  };
}

export interface HandoverAskView {
  title: string;
  simulation: string;
  /** Each device with the routine that would restart for it. */
  rows: { target: string; glyph: HandoverGlyph; name: string; routine: string }[];
  only: string;
  kept: string;
}

/** The handback's confirmation: the simulation label, the routines that may restart and what stays. */
export function handoverAskView(
  report: HandoverReport,
  key: HandoverGroupKey,
  o: { locale?: string | null },
): HandoverAskView | null {
  const g = report.groups.find((x) => x.key === key);
  if (!g) return null;
  const w = homeHandoverWords(o.locale);
  const timer = g.path.kind === 'chain' && g.path.timerOff ? ` ${w.path.timerOff}` : '';
  return {
    title: fill(w.ask.title, { group: handoverGroupName(w, key) }),
    simulation: w.simulation,
    rows: g.devices.map((d) => ({ target: d.target, glyph: d.glyph, name: d.name, routine: d.original })),
    only: w.ask.only,
    kept: `${w.status.kept}${timer}`,
  };
}

/* The room's line ------------------------------------------------------------------------------------------------- */

export interface HandoverRoomView {
  state: 'paused' | 'unknown';
  device: string;
  title: string;
  detail: string;
  physical: string;
}

/**
 * The room's line for the people who may see the room. Ordinary stays ordinary: running routines add nothing to the
 * room. A paused or unknown state says only that, and what still works: no names of people, settings, causes, times
 * or owner actions.
 */
export function handoverRoomView(
  notice: HandoverRoomNotice | null,
  o: { locale?: string | null },
): HandoverRoomView | null {
  if (!notice || notice.state === 'running') return null;
  const w = homeHandoverWords(o.locale);
  const paused = notice.state === 'paused';
  return {
    state: notice.state,
    device: notice.device,
    title: paused ? w.room.paused : w.room.unknown,
    detail: paused ? w.room.pausedDetail : w.room.unknownDetail,
    physical: w.physical,
  };
}

/** The room's line after its Check again: nothing changed, or still no answer. Checking never resumes a routine. */
export function handoverRoomChecked(
  state: HandoverRoomNotice['state'] | 'failed',
  o: { locale?: string | null },
): string {
  const w = homeHandoverWords(o.locale);
  return state === 'unknown' || state === 'failed' ? w.room.noAnswer : w.room.checked;
}
