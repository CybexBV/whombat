/**
 * The dashboard's Automation activity and Temporary changes widgets, shared by the web and the phone (Home API 2.38):
 *
 * - Activity lists the automations' latest runs from `rules` (each automation's last run, newest first), with the line
 *   the Automations tab says for it. A run opens what it did, from the automation's own runs (`rules.runs`).
 * - Temporary changes lists what holds something away from its automations now: a light or blind Home reports as held
 *   (`targets`, from 2.13), and the climate, water and charging workflows' overrides, holds and pauses (`workflows`,
 *   from 2.33, which only rehearse). Resume and Extend show only where Home says they are allowed for this person and
 *   the read is current; Home checks again before anything is sent.
 *
 * Nothing here is invented: an older Home box, an empty list and a failed read each say so.
 */
import {
  HOME_TARGETS_MINOR,
  type HoldEnd,
  type LogicalTarget,
  type RuleDetail,
  type RuleRow,
  type RuleRun,
  type TargetRequest,
  type TargetsPage,
  targetRequestFits,
  targetView,
  type WorkflowHoldRow,
  type WorkflowKind,
  type WorkflowsOutput,
  type WorkflowsSummary,
} from '@whombat/home-api/v2';
import { newControlRequest } from '../homeBox/control';
import {
  type HomeRuleSentView,
  type HomeRulesOptions,
  type HomeRunMark,
  homeRulePageView,
  homeRunLine,
  homeRunTime,
} from '../homeBox/rules';
import { type HomeViewOptions, homeDayKey } from '../homeBox/when';
import { dashRoutinesWords } from '../i18n/messages/dashRoutines';
import { fillWords } from './words';
import {
  type HomeWorkflowsAccess,
  homeWorkflowDuration,
  homeWorkflowHeld,
  homeWorkflowItemLabel,
  homeWorkflowNamesOf,
  homeWorkflowsWords,
  homeWorkflowWhen,
} from './workflows';
import {
  type HomeWorkflowControlOffer,
  type HomeWorkflowControlView,
  homeWorkflowControlView,
} from './workflowsControls';

export { dashRoutinesWords } from '../i18n/messages/dashRoutines';

/* Automation activity ------------------------------------------------------------------------------------------- */

/** The most runs the card lists: the mock's four. */
export const DASH_ACTIVITY_MAX = 4;

/** What started a run, as the row's icon says it (never the only sign of how it went). */
export type DashRunGlyph =
  | 'sunrise'
  | 'sunset'
  | 'clock'
  | 'repeat'
  | 'start'
  | 'reading'
  | 'mode'
  | 'people'
  | 'alert'
  | 'program';

export interface DashRunRow {
  key: string;
  rule: string;
  run: string;
  name: string;
  glyph: DashRunGlyph;
  /** Beside the row, in mono: “17:45”, “Yesterday 16:41”. */
  time: string;
  /** Under the name: the run's line without its time (“Ran: the sun came round to 201°.”). */
  line: string;
  mark: HomeRunMark;
  /** Partly and failed runs take the warning colour, with their words. */
  warn: boolean;
}

export interface DashActivityView {
  rows: DashRunRow[];
  /** Every run listed was today: the head says “Today”. */
  today: boolean;
}

function runGlyph(run: NonNullable<RuleRow['lastRun']>): DashRunGlyph {
  const because = run.because;
  if (because.by === 'program') return 'program';
  const when = because.when;
  switch (when.on) {
    case 'sun':
      return when.event === 'sunrise' ? 'sunrise' : 'sunset';
    case 'time':
      return 'clock';
    case 'every':
      return 'repeat';
    case 'start':
      return 'start';
    case 'value':
      return 'reading';
    case 'mode':
      return 'mode';
    case 'presence':
      return 'people';
    case 'alert_answer':
      return 'alert';
  }
}

/** The automations' latest runs, newest first: one per automation, those that never ran left out. */
export function dashActivityView(
  rules: readonly RuleRow[],
  o: HomeRulesOptions,
  max: number = DASH_ACTIVITY_MAX,
): DashActivityView {
  const ran = rules
    .filter((r): r is RuleRow & { lastRun: NonNullable<RuleRow['lastRun']> } => r.lastRun !== null)
    .sort((a, b) => Date.parse(b.lastRun.at) - Date.parse(a.lastRun.at))
    .slice(0, Math.max(0, max));
  const now = o.now ?? new Date();
  const rows = ran.map((r) => {
    const line = homeRunLine(r.lastRun, { ...o, bare: true });
    return {
      key: `${r.rule}:${r.lastRun.run}`,
      rule: r.rule,
      run: r.lastRun.run,
      name: r.name,
      glyph: runGlyph(r.lastRun),
      time: homeRunTime(r.lastRun.at, o),
      line: line.text,
      mark: line.mark,
      warn: line.warn,
    };
  });
  const today = homeDayKey(now, o);
  return {
    rows,
    today: ran.length > 0 && ran.every((r) => homeDayKey(new Date(r.lastRun.at), o) === today),
  };
}

export interface DashRunDetailView {
  /** “17:45 · Ran: the sun came round to 201°.” */
  head: string;
  warn: boolean;
  /** The automation's own sentence, as the Home box writes it. */
  says: string;
  /** What the run sent, one value at a time, and how each went; its phone messages too. */
  sent: HomeRuleSentView[];
}

/**
 * One run of an automation as its sheet shows it, from the automation and its kept runs; null when the run isn't
 * among them any more (runs are kept 90 days, and the automation's page reads its newest).
 */
export function dashRunDetailView(
  detail: RuleDetail,
  runs: readonly RuleRun[],
  run: string,
  o: HomeRulesOptions,
): DashRunDetailView | null {
  const page = homeRulePageView(detail, { ...o, runs: runs.filter((r) => r.run === run) });
  const found = page.runs.find((r) => r.run === run);
  if (!found) return null;
  return { head: `${found.time} · ${found.said}`, warn: found.warn, says: detail.says, sent: found.sent };
}

/* Temporary changes --------------------------------------------------------------------------------------------- */

/** What Extend asks to add: the mock's one hour. Home approves the end in its review. */
export const DASH_HOLD_EXTEND_SECONDS = 3600;

export type DashHoldGlyph =
  | 'light'
  | 'blind'
  | 'climate'
  | 'charging'
  | 'plug'
  | 'ventilation'
  | 'water'
  | 'other';

/** Resume or Extend of a light or blind Home holds: the request Home reviews, without its id (a new one each press). */
export interface DashTargetChoice {
  source: 'target';
  kind: 'resume' | 'extend';
  request: Omit<TargetRequest, 'request'>;
}

/** Ending a workflow's override, hold or pause, as the workflows page offers it to this person. */
export interface DashWorkflowChoice {
  source: 'workflow';
  family: WorkflowKind;
  revision: number;
  offer: HomeWorkflowControlOffer;
  control: HomeWorkflowControlView;
}

export type DashHoldChoice = DashTargetChoice | DashWorkflowChoice;

export interface DashHoldRow {
  key: string;
  name: string;
  glyph: DashHoldGlyph;
  /** A light that is on: the lit colour. */
  lit: boolean;
  /** “On · Kept by you”, “Climate · Override”. */
  line: string;
  /** “Until 22:00”, “While this visit lasts”. */
  until: string;
  /** “Automatic control resumes in 4 h”; null without a known end. */
  resumes: string | null;
  /** When it ends (ms at Home's clock), for the order; null without a known end. */
  ends: number | null;
  resume: DashHoldChoice | null;
  extend: DashHoldChoice | null;
  /** A workflow's: it only rehearses. */
  rehearsal: boolean;
}

/** Every page of the person's targets, as read, with when this app received each (its own clock). */
export interface DashTargetPages {
  pages: readonly { page: TargetsPage; receivedAt: number }[];
}

/** Home's clock now: each page's own time plus what passed since it arrived, never this device's clock itself. */
export function dashHomeNow(targets: DashTargetPages, localNow: number): number {
  let now = Number.NEGATIVE_INFINITY;
  for (const { page, receivedAt } of targets.pages)
    now = Math.max(now, Date.parse(page.at) + Math.max(0, localNow - receivedAt));
  return Number.isFinite(now) ? now : localNow;
}

const TARGET_GLYPH: Record<LogicalTarget['kind'], DashHoldGlyph> = {
  light: 'light',
  blind: 'blind',
  climate: 'climate',
  charging: 'charging',
  plug: 'plug',
  ventilation: 'ventilation',
  sensor: 'other',
  unknown: 'other',
};

function endWords(
  end: HoldEnd,
  now: number,
  o: HomeViewOptions,
): Pick<DashHoldRow, 'until' | 'resumes' | 'ends'> {
  const w = dashRoutinesWords(o.locale).holds;
  if ('at' in end) {
    const at = Date.parse(end.at);
    const left = Math.max(60, Math.round((at - now) / 60_000) * 60);
    return {
      until: fillWords(w.until, { time: homeWorkflowWhen(end.at, now, o) }),
      resumes: fillWords(w.resumesIn, { time: homeWorkflowDuration(left, o) }),
      ends: at,
    };
  }
  return { until: end.kind === 'session' ? w.untilSession : w.untilUnknown, resumes: null, ends: null };
}

/** Whether every page of the read is still current at Home's clock. */
function targetsCurrent(minor: number, targets: DashTargetPages, now: number): boolean {
  return (
    targets.pages.length > 0 &&
    targets.pages.every(({ page }) => targetView(minor, page, now).view === 'targets')
  );
}

/**
 * What Home holds of the person's lights and blinds now: each held target with its end, and Resume and Extend only
 * where Home allows them and the request fits the current read. An ended hold isn't listed.
 */
export function dashTargetHolds(
  minor: number,
  targets: DashTargetPages,
  localNow: number,
  o: HomeViewOptions,
): DashHoldRow[] {
  if (minor < HOME_TARGETS_MINOR) return [];
  const w = dashRoutinesWords(o.locale).holds;
  const now = dashHomeNow(targets, localNow);
  const current = targetsCurrent(minor, targets, now);
  const rows: DashHoldRow[] = [];
  for (const { page } of targets.pages)
    for (const t of page.targets) {
      const hold = t.hold;
      if (!hold) continue;
      if ('at' in hold.end && Date.parse(hold.end.at) <= now) continue;
      const on = t.state.basis !== 'unknown' && t.state.reading.kind === 'on' ? t.state.reading.on : null;
      const state = on === null ? null : on ? w.state.on : w.state.off;
      const choice = (kind: 'resume' | 'extend'): DashTargetChoice | null => {
        if (!current) return null;
        const request: Omit<TargetRequest, 'request'> = {
          target: t.target,
          revision: t.revision,
          choice:
            kind === 'resume' ? { kind: 'resume' } : { kind: 'extend', seconds: DASH_HOLD_EXTEND_SECONDS },
        };
        // A preflight only, with a stand-in id: Home checks the real one at review and again when it is chosen.
        if (!targetRequestFits(t, { ...request, request: newControlRequest() }, now)) return null;
        return { source: 'target', kind, request };
      };
      rows.push({
        key: `target:${t.target}`,
        name: t.name,
        glyph: TARGET_GLYPH[t.kind],
        lit: t.kind === 'light' && on === true,
        line: [state, w.origin[hold.origin]].filter(Boolean).join(' · '),
        ...endWords(hold.end, now, o),
        resume: hold.resume ? choice('resume') : null,
        extend: hold.extend ? choice('extend') : null,
        rehearsal: false,
      });
    }
  return rows;
}

const FAMILY_GLYPH: Record<WorkflowKind, DashHoldGlyph> = {
  climate: 'climate',
  water: 'water',
  charging: 'charging',
};

/** The control that ends one workflow hold, by what it is and what it holds; null when none ends it. */
function endOffer(kind: WorkflowKind, r: WorkflowHoldRow): HomeWorkflowControlOffer | null {
  const id = r.item.id;
  if (kind === 'climate' && r.hold === 'override' && r.item.item === 'equipment' && id)
    return { action: 'climate.override', equipment: id, end: true };
  if (
    kind === 'charging' &&
    (r.hold === 'pause' || r.hold === 'charge_now') &&
    r.item.item === 'charger' &&
    id
  )
    return { action: 'charging.override', charger: id, op: 'end' };
  if (kind === 'water' && r.hold === 'owner_hold') {
    if (r.item.item === 'system') return { action: 'water.release', scope: { kind: 'system' } };
    if ((r.item.item === 'zone' || r.item.item === 'supply') && id)
      return { action: 'water.release', scope: { kind: r.item.item, id } };
  }
  return null;
}

/**
 * One workflow family's holds: its overrides, holds, pauses and changes by hand, with Resume where this person may end
 * it now (their role, or a member's grant on that item). Workflows have no Extend: a new length is a new override.
 */
export function dashWorkflowHolds(input: {
  kind: WorkflowKind;
  pages: readonly WorkflowsOutput[];
  summary: WorkflowsSummary | null;
  access: HomeWorkflowsAccess;
  now: number;
  o: HomeViewOptions;
}): DashHoldRow[] {
  const { kind, summary, access, now, o } = input;
  const w = dashRoutinesWords(o.locale).holds;
  const ww = homeWorkflowsWords(o.locale);
  const held = homeWorkflowHeld(summary, now);
  const names = homeWorkflowNamesOf({ held });
  const rows: DashHoldRow[] = [];
  for (const page of input.pages) {
    if (page.part !== 'holds' || page.kind !== kind) continue;
    for (const r of page.holds) {
      if (r.until && Date.parse(r.until) <= now) continue;
      const offer = endOffer(kind, r);
      const control = offer
        ? homeWorkflowControlView(offer, access, summary?.setup ?? null, names, o, held)
        : null;
      const end: HoldEnd = r.until ? { kind: 'deadline', at: r.until } : { kind: 'session' };
      rows.push({
        key: `${kind}:${r.item.item}:${r.item.id ?? ''}:${r.hold}`,
        name: homeWorkflowItemLabel(r.item, kind, names, o),
        glyph: FAMILY_GLYPH[kind],
        lit: false,
        line: `${w.family[kind]} · ${ww.hold.kinds[r.hold]}`,
        ...endWords(end, now, o),
        resume:
          offer && control
            ? { source: 'workflow', family: kind, revision: page.revision, offer, control }
            : null,
        extend: null,
        rehearsal: true,
      });
    }
  }
  return rows;
}

/** Every hold in one list: the soonest to end first, those without a known end after them. */
export function dashHoldsOrder(rows: readonly DashHoldRow[]): DashHoldRow[] {
  return [...rows].sort(
    (a, b) => (a.ends ?? Number.POSITIVE_INFINITY) - (b.ends ?? Number.POSITIVE_INFINITY),
  );
}
