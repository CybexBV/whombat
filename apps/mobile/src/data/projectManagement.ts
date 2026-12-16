/**
 * Steering a project on the phone (docs/decisions/projects-place.md): how it is doing and why, the goal it works
 * toward, what an idea on the roadmap waits for, and the morning briefing. All written from the box's data, never by a
 * model. Pure: no React Native imports, unit-tested; the screens are `screens/projects/`.
 */
import type {
  ManageProjectBody,
  ProjectBoard,
  ProjectGoal,
  ProjectHealth,
  ProjectMorning,
} from '@whombat/core';
import { dayKey, formatDate, formatShortWeekday } from '@whombat/core/text';
import { mobileTranslator } from '../i18n/translate';
import { listWords } from './codeProjects';
import { hourLabel } from './projectBoard';

/* How it is doing -------------------------------------------------------------------------------------------------- */

/** The mark's colour: on track, held up by something, behind, or nothing to say. */
export type HealthTone = 'ok' | 'warn' | 'bad' | 'calm';

export interface HealthView {
  tone: HealthTone;
  /** “Blocked”. */
  label: string;
  /** “A decision waits for you.” */
  reason: string;
  spoken: string;
}

const HEALTH_TONES: Record<ProjectHealth['status'], HealthTone> = {
  progressing: 'ok',
  blocked: 'warn',
  behind: 'bad',
  quiet: 'calm',
  unknown: 'calm',
};

/** The box's verdict on a project in two parts: a word for where it stands and a sentence that says why. */
export function healthView(health: ProjectHealth, assistant: string, locale?: string | null): HealthView {
  const { t } = mobileTranslator(locale);
  const label = t(`codeProjects.health.${health.status}`);
  const reason = t(`codeProjects.health.why.${health.reason}`, { assistant });
  return { tone: HEALTH_TONES[health.status] ?? 'calm', label, reason, spoken: `${label}. ${reason}` };
}

/* The goal --------------------------------------------------------------------------------------------------------- */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `YYYY-MM-DD` names a day that exists (no 31 February). */
function realDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dayNumber(isoDate: string): number {
  const m = ISO_DATE.exec(isoDate);
  if (!m) return Number.NaN;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/** Today on the box's clock, as `YYYY-MM-DD`. */
export function todayIn(now: Date, timeZone: string): string {
  return dayKey(now, timeZone);
}

/** `days` after a `YYYY-MM-DD` day. */
export function addDays(isoDate: string, days: number): string {
  const n = dayNumber(isoDate) + days;
  const d = new Date(n * 86_400_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** Days from `today` (the box's calendar day) to the date: 0 today, 1 tomorrow, negative once it has passed. */
export function daysUntil(due: string, today: string): number {
  return dayNumber(due) - dayNumber(today);
}

// A plain date at noon UTC, read in UTC: the same calendar day whatever the phone's zone.
const noon = (date: string) => `${date}T12:00:00Z`;

/** A plain date shown the way the app shows days: `Fri 30 Jan`, the year only when it isn't this one. */
export function dueDay(due: string, today: string, locale?: string | null): string {
  const at = noon(due);
  return `${formatShortWeekday(at, 'UTC', locale)} ${formatDate(at, 'UTC', { now: noon(today) }, locale)}`;
}

export interface GoalView {
  outcome: string;
  /** What counts as done; null when the person didn't say. */
  success: string | null;
  /** “By Fri 30 Jan”; null without a date. */
  due: string | null;
  /** “In 9 days”, “3 days late”; null without a date or once achieved. */
  dueNote: string | null;
  late: boolean;
  achieved: boolean;
  spoken: string;
}

/** The goal as its card says it, on `today`, the box's calendar day. */
export function goalView(goal: ProjectGoal, today: string, locale?: string | null): GoalView {
  const { t } = mobileTranslator(locale);
  const success = goal.success.trim() || null;
  const due = goal.due ? t('codeProjects.goal.due', { date: dueDay(goal.due, today, locale) }) : null;
  let dueNote: string | null = null;
  let late = false;
  if (goal.due && !goal.achieved) {
    const days = daysUntil(goal.due, today);
    late = days < 0;
    dueNote =
      days < 0
        ? t('codeProjects.goal.late', { count: -days })
        : days === 0
          ? t('codeProjects.goal.today')
          : days === 1
            ? t('codeProjects.goal.tomorrow')
            : t('codeProjects.goal.inDays', { count: days });
  }
  const spoken = [
    goal.achieved
      ? t('codeProjects.goal.reachedSpoken', { outcome: goal.outcome })
      : t('codeProjects.goal.spoken', { outcome: goal.outcome }),
    success ? t('codeProjects.goal.doneWhenSpoken', { success }) : null,
    [due, dueNote].filter(Boolean).join(', ') || null,
  ]
    .filter(Boolean)
    .join('. ');
  return { outcome: goal.outcome, success, due, dueNote, late, achieved: goal.achieved, spoken };
}

export interface GoalLineView {
  text: string;
  late: boolean;
  achieved: boolean;
}

/** The goal in one line on a project's card on `today`: “Goal: … · by 30 Jan”, or reached. */
export function goalLine(goal: ProjectGoal, today: string, locale?: string | null): GoalLineView {
  const { t } = mobileTranslator(locale);
  if (goal.achieved)
    return {
      text: t('codeProjects.goal.lineReached', { outcome: goal.outcome }),
      late: false,
      achieved: true,
    };
  const late = !!goal.due && daysUntil(goal.due, today) < 0;
  const text = goal.due
    ? t(late ? 'codeProjects.goal.lineLate' : 'codeProjects.goal.lineBy', {
        outcome: goal.outcome,
        date: formatDate(noon(goal.due), 'UTC', { now: noon(today) }, locale),
      })
    : t('codeProjects.goal.line', { outcome: goal.outcome });
  return { text, late, achieved: false };
}

/** The goal being written: the words as typed and the date, or none. */
export interface GoalDraft {
  outcome: string;
  success: string;
  due: string | null;
}

export function goalDraft(goal: ProjectGoal | null): GoalDraft {
  return { outcome: goal?.outcome ?? '', success: goal?.success ?? '', due: goal?.due ?? null };
}

/** The goal to send, keeping whether it was achieved; null while the outcome is empty (it can't be saved). */
export function goalFromDraft(draft: GoalDraft, achieved: boolean): ProjectGoal | null {
  const outcome = draft.outcome.trim();
  if (!outcome) return null;
  return {
    outcome: outcome.slice(0, 240),
    success: draft.success.trim().slice(0, 600),
    due: draft.due,
    achieved,
  };
}

/** A date as the phone's date field shows it, day first: `30-01-2027`. */
export function dueInputText(due: string | null): string {
  const m = due ? ISO_DATE.exec(due) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

/**
 * What the person typed in the date field: day first (`30-1-2027`, with `-`, `/` or `.`) or `2027-01-30`. Empty is no
 * date (null); a date that doesn't exist is undefined, so the person can correct it before saving.
 */
export function parseDueInput(text: string): string | null | undefined {
  const s = text.trim();
  if (!s) return null;
  const iso = ISO_DATE.exec(s);
  if (iso) return realDate(Number(iso[1]), Number(iso[2]), Number(iso[3])) ?? undefined;
  const dayFirst = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (dayFirst) return realDate(Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1])) ?? undefined;
  return undefined;
}

/* What an idea waits for ------------------------------------------------------------------------------------------- */

export type BoardItem = ProjectBoard['items'][number];
export type Dependency = NonNullable<BoardItem['dependencies']>[number];

/** A project waits for at most this many others. */
export const DEPENDENCIES_MAX = 10;

/** What it still waits for: everything not done, gone work included. */
export function waitingFor(deps: readonly Dependency[] | undefined): Dependency[] {
  return (deps ?? []).filter((d) => d.state !== 'done');
}

/** A dependency's name in a sentence: its title in quotes, or that it is gone. */
export function dependencyName(dep: Dependency, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  const title = dep.title?.trim();
  if (dep.state === 'unavailable')
    return title ? t('codeProjects.deps.goneNamed', { title }) : t('codeProjects.deps.gone');
  return title ? `“${title}”` : t('codeProjects.deps.untitled');
}

/** “Waits for “A” and “B””, at most two by name; null when it waits for nothing any more. */
export function waitsWords(deps: readonly Dependency[] | undefined, locale?: string | null): string | null {
  const { t } = mobileTranslator(locale);
  const waiting = waitingFor(deps);
  if (!waiting.length) return null;
  const named = waiting.slice(0, 2).map((d) => dependencyName(d, locale));
  const rest = waiting.length - named.length;
  const names = listWords(
    rest > 0 ? [...named, t('codeProjects.deps.more', { count: rest })] : named,
    locale,
  );
  return t('codeProjects.deps.waits', { names });
}

/** What the project's other items wait for, by id: the board's own graph. */
function edges(board: ProjectBoard): Map<string, string[]> {
  return new Map(
    board.items.map((it) => [it.projectId as string, (it.dependencies ?? []).map((d) => d.projectId)]),
  );
}

/** Whether making `projectId` wait for `candidate` closes a loop: the candidate already waits for it, at any depth. */
export function wouldLoop(board: ProjectBoard, projectId: string, candidate: string): boolean {
  return reaches(edges(board), projectId, candidate);
}

function reaches(graph: Map<string, string[]>, projectId: string, candidate: string): boolean {
  const seen = new Set<string>();
  const queue = [candidate];
  while (queue.length) {
    const at = queue.shift() as string;
    if (at === projectId) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    queue.push(...(graph.get(at) ?? []));
  }
  return false;
}

export interface DependencyChoice {
  projectId: string;
  title: string;
  chosen: boolean;
  /** Choosing it would make the two wait for each other; it can only be taken off. */
  loops: boolean;
  /** Where it stands, for one it already waits for; null for one it doesn't. */
  state: Dependency['state'] | null;
}

/**
 * What an idea can wait for: the box's choices (ideas of the same project and work at hand), never itself, each marked
 * when choosing it would close a loop. Something it waits for that the box no longer offers stays, so it can be taken
 * off.
 */
export function dependencyChoices(
  board: ProjectBoard,
  projectId: string,
  chosen: readonly string[],
  locale?: string | null,
): DependencyChoice[] {
  const { t } = mobileTranslator(locale);
  const current = board.items.find((it) => it.projectId === projectId)?.dependencies ?? [];
  const state = new Map(current.map((d) => [d.projectId as string, d.state]));
  const picked = new Set(chosen);
  const graph = edges(board);
  const offered = (board.dependencyOptions ?? []).filter((o) => o.projectId !== projectId);
  const ids = new Set(offered.map((o) => o.projectId as string));
  const kept = current
    .filter((d) => !ids.has(d.projectId) && d.projectId !== projectId)
    .map((d) => ({
      projectId: d.projectId as string,
      title:
        d.title?.trim() ||
        t(d.state === 'unavailable' ? 'codeProjects.deps.gone' : 'codeProjects.deps.untitled'),
    }));
  return [...offered.map((o) => ({ projectId: o.projectId as string, title: o.title })), ...kept].map(
    (o) => ({
      ...o,
      chosen: picked.has(o.projectId),
      loops: reaches(graph, projectId, o.projectId),
      state: state.get(o.projectId) ?? null,
    }),
  );
}

/** What the idea waits for now, as ids. */
export function dependsOn(board: ProjectBoard, projectId: string): string[] {
  return (board.items.find((it) => it.projectId === projectId)?.dependencies ?? []).map((d) => d.projectId);
}

export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** Change what an idea waits for. The box takes back an approval for the queue when this changes. */
export function dependenciesBody(
  board: ProjectBoard,
  projectId: string,
  ids: readonly string[],
): ManageProjectBody {
  return {
    revision: board.revision,
    action: 'dependencies',
    projectId: projectId as Extract<ManageProjectBody, { action: 'dependencies' }>['projectId'],
    dependsOn: ids.slice(0, DEPENDENCIES_MAX) as Extract<
      ManageProjectBody,
      { action: 'dependencies' }
    >['dependsOn'],
  };
}

/* The morning briefing --------------------------------------------------------------------------------------------- */

export interface MorningWords {
  head: string;
  how: string;
}

/** Whether a briefing comes each morning, when, and what it holds. */
export function morningWords(morning: ProjectMorning, locale?: string | null): MorningWords {
  const { t } = mobileTranslator(locale);
  if (!morning.enabled) return { head: t('codeProjects.morning.off'), how: t('codeProjects.morning.offHow') };
  return {
    head: t('codeProjects.morning.on', { time: hourLabel(morning.hour) }),
    how: t('codeProjects.morning.how'),
  };
}
