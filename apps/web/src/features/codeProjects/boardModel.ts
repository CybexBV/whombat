/**
 * The Projects place's roadmap, briefing and notes as the web shows them: pure, so they test without a screen.
 *
 * - The roadmap's lanes join the board's ordered entries to the project's ideas; an idea the board doesn't list yet goes
 *   to Later. A move names its place in the destination lane counted after the entry left where it was.
 * - Notes changed by someone else while the person edits are merged field by field: a field only one side changed takes
 *   that side's words; a field both changed keeps the person's words and is marked so they can look.
 * - The briefing's rows and where to start come from the numbers alone.
 */
import type {
  CodeProjectIdea,
  CodeProjectMemory,
  CodeProjectSummary,
  ProjectBoard,
  ProjectBriefing,
  ProjectQueue,
  ProjectShipment,
} from '@whombat/core';
import { dayIn } from './model';

export const LANES = ['now', 'next', 'later', 'aside'] as const;
export type Lane = (typeof LANES)[number];

/** The most entries a board holds, and the highest place a move may name. */
export const BOARD_MAX = 40;

/** Something an idea waits for: another idea of the project or work at it, and whether it is done. */
export type IdeaDependency = NonNullable<ProjectBoard['items'][number]['dependencies']>[number];

/** An idea on the roadmap: its lane, whether it is approved and queued, and its place among the board's entries. */
export interface RoadmapIdea {
  idea: CodeProjectIdea;
  lane: Lane;
  queued: boolean;
  /** Its place among the board's entries in its lane (null: the board doesn't list it yet). */
  at: number | null;
  /** What it waits for; undefined on a Whombat that doesn't say. */
  dependencies?: readonly IdeaDependency[];
}

export type RoadmapLanes = Record<Lane, RoadmapIdea[]>;

/** The ideas in their lanes, in the board's order; an idea the board doesn't list yet goes to the end of Later. */
export function roadmapLanes(
  board: Pick<ProjectBoard, 'items'>,
  ideas: readonly CodeProjectIdea[],
): RoadmapLanes {
  const lanes: RoadmapLanes = { now: [], next: [], later: [], aside: [] };
  const byId = new Map(ideas.map((idea) => [idea.projectId as string, idea]));
  const seen = new Set<string>();
  const counts: Record<Lane, number> = { now: 0, next: 0, later: 0, aside: 0 };
  for (const item of board.items) {
    const at = counts[item.lane]++;
    const idea = byId.get(item.projectId);
    if (!idea || seen.has(item.projectId)) continue;
    seen.add(item.projectId);
    lanes[item.lane].push({
      idea,
      lane: item.lane,
      queued: item.queued,
      at,
      ...(item.dependencies ? { dependencies: item.dependencies } : {}),
    });
  }
  for (const idea of ideas) {
    if (seen.has(idea.projectId)) continue;
    lanes.later.push({ idea, lane: 'later', queued: false, at: null });
  }
  return lanes;
}

/** How many of the board's entries are in a lane, leaving one entry out (the one that moves). */
function laneSize(board: Pick<ProjectBoard, 'items'>, lane: Lane, leaving: string): number {
  return board.items.filter((i) => i.lane === lane && i.projectId !== leaving).length;
}

const clampIndex = (n: number) => Math.max(0, Math.min(BOARD_MAX, n));

/**
 * Where a move up or down within its lane lands: the place, counted after the entry left, that puts it before the one
 * shown above it or after the one shown below it. Null when there is nothing to pass.
 */
export function reorderIndex(
  row: RoadmapIdea,
  laneRows: readonly RoadmapIdea[],
  dir: 'up' | 'down',
): number | null {
  const i = laneRows.indexOf(row);
  if (i < 0 || row.at === null) return null;
  const other = laneRows[dir === 'up' ? i - 1 : i + 1];
  if (!other || other.at === null) return null;
  // Up: the one above keeps its place once this one leaves from below it. Down: the one below moves up a place, so
  // landing on its old place puts this one right after it.
  return clampIndex(other.at);
}

/** The end of another lane: where a move to that lane lands. */
export function endIndex(board: Pick<ProjectBoard, 'items'>, lane: Lane, projectId: string): number {
  return clampIndex(laneSize(board, lane, projectId));
}

/* Notes ------------------------------------------------------------------------------------------------------------ */

export const MEMORY_FIELDS = ['purpose', 'audience', 'priorities', 'decisions', 'ruledOut'] as const;
export type MemoryField = (typeof MEMORY_FIELDS)[number];

export interface MemoryMerge {
  memory: CodeProjectMemory;
  /** Fields both the person and someone else changed: the person's words are kept, theirs shown beside them. */
  conflicts: MemoryField[];
}

/**
 * The person's edits on top of what someone else saved meanwhile. `base` is what the person started from, `mine` what
 * they have now and `theirs` what is saved now.
 */
export function mergeMemory(
  base: CodeProjectMemory,
  mine: CodeProjectMemory,
  theirs: CodeProjectMemory,
): MemoryMerge {
  const memory = { ...theirs };
  const conflicts: MemoryField[] = [];
  for (const f of MEMORY_FIELDS) {
    if (mine[f] === base[f]) continue;
    memory[f] = mine[f];
    if (theirs[f] !== base[f] && theirs[f] !== mine[f]) conflicts.push(f);
  }
  return { memory, conflicts };
}

export function sameMemory(a: CodeProjectMemory, b: CodeProjectMemory): boolean {
  return MEMORY_FIELDS.every((f) => a[f] === b[f]);
}

/* The queue -------------------------------------------------------------------------------------------------------- */

/** When the queue may start work: the same hour twice is all day, an earlier end runs past midnight. */
export function queueWindow(
  q: Pick<ProjectQueue, 'startHour' | 'endHour'>,
): 'allDay' | 'sameDay' | 'overnight' {
  if (q.startHour === q.endHour) return 'allDay';
  return q.startHour < q.endHour ? 'sameDay' : 'overnight';
}

/** A whole hour as Whombat writes times (“09:00”). */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/* Shipping history ------------------------------------------------------------------------------------------------- */

export interface ShippedDay {
  /** The calendar day in the person's time zone (`2026-12-15`). */
  day: string;
  items: ProjectShipment[];
}

/** What shipped, newest first, grouped by the day it happened in the person's time zone. */
export function shippedByDay(history: readonly ProjectShipment[], timeZone: string): ShippedDay[] {
  const sorted = [...history].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const out: ShippedDay[] = [];
  for (const item of sorted) {
    const ms = Date.parse(item.at);
    if (Number.isNaN(ms)) continue;
    const day = dayIn(ms, timeZone);
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(item);
    else out.push({ day, items: [item] });
  }
  return out;
}

/* The briefing ----------------------------------------------------------------------------------------------------- */

export interface BriefingRow {
  codeProjectId: string;
  name: string;
  landed: number;
  beta: number;
  finished: number;
  failed: number;
  title: string | null;
}

/** The projects that changed since the last visit, failures first, then the busiest; projects no longer listed left out. */
export function briefingRows(
  briefing: Pick<ProjectBriefing, 'updates'>,
  projects: readonly Pick<CodeProjectSummary, 'project'>[],
): BriefingRow[] {
  const names = new Map(projects.map((p) => [p.project.id as string, p.project.name]));
  const total = (r: BriefingRow) => r.landed + r.beta + r.finished + r.failed;
  return briefing.updates
    .flatMap((u): BriefingRow[] => {
      const name = names.get(u.codeProjectId);
      if (!name) return [];
      const row = { ...u, codeProjectId: u.codeProjectId as string, name };
      return total(row) > 0 ? [row] : [];
    })
    .sort((a, b) => Number(b.failed > 0) - Number(a.failed > 0) || total(b) - total(a));
}

export type BriefingStart =
  | { kind: 'decide'; codeProjectId: string; name: string; n: number }
  | { kind: 'failed'; codeProjectId: string; name: string; n: number }
  | { kind: 'beta'; codeProjectId: string; name: string }
  | { kind: 'shipped'; codeProjectId: string; name: string };

/**
 * Where to start: the project where most decisions wait, else where something failed, else where something reached Beta
 * to try, else where the most shipped; null when nothing asks for a look.
 */
export function briefingStart(
  rows: readonly BriefingRow[],
  projects: readonly Pick<CodeProjectSummary, 'project' | 'needsYou'>[],
): BriefingStart | null {
  const deciding = [...projects].filter((p) => p.needsYou > 0).sort((a, b) => b.needsYou - a.needsYou)[0];
  if (deciding)
    return {
      kind: 'decide',
      codeProjectId: deciding.project.id,
      name: deciding.project.name,
      n: deciding.needsYou,
    };
  const failed = [...rows].filter((r) => r.failed > 0).sort((a, b) => b.failed - a.failed)[0];
  if (failed)
    return { kind: 'failed', codeProjectId: failed.codeProjectId, name: failed.name, n: failed.failed };
  const beta = [...rows].filter((r) => r.beta > 0).sort((a, b) => b.beta - a.beta)[0];
  if (beta) return { kind: 'beta', codeProjectId: beta.codeProjectId, name: beta.name };
  const shipped = [...rows]
    .filter((r) => r.landed + r.finished > 0)
    .sort((a, b) => b.landed + b.finished - (a.landed + a.finished))[0];
  if (shipped) return { kind: 'shipped', codeProjectId: shipped.codeProjectId, name: shipped.name };
  return null;
}

/* Dependencies ----------------------------------------------------------------------------------------------------- */

/** The most an idea may wait for. */
export const DEPENDENCIES_MAX = 10;

/** What still holds an idea back: everything it waits for that isn't done (gone counts: it can't finish). */
export function openDependencies(row: Pick<RoadmapIdea, 'dependencies'>): IdeaDependency[] {
  return (row.dependencies ?? []).filter((d) => d.state !== 'done');
}

/** Go only once everything an idea waits for is done. */
export function readyToGo(row: Pick<RoadmapIdea, 'dependencies'>): boolean {
  return openDependencies(row).length === 0;
}

export interface DependencyChoice {
  projectId: string;
  title: string | null;
  /** It waits for this one now. */
  chosen: boolean;
  /** Choosing it would make the two wait for each other, directly or through others. */
  cycle: boolean;
}

/**
 * What an idea can wait for: the board's options (the project's other ideas and its work at the moment) without the idea
 * itself, with those it already waits for first and kept even when no longer offered, so they can be taken off. An
 * option that already waits for this idea, directly or through others, is marked: choosing it would make a loop.
 */
export function dependencyChoices(
  board: Pick<ProjectBoard, 'items' | 'dependencyOptions'>,
  projectId: string,
): DependencyChoice[] {
  const waitsFor = new Map<string, string[]>(
    board.items.map((i) => [i.projectId as string, (i.dependencies ?? []).map((d) => d.projectId as string)]),
  );
  const leadsBack = (from: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const at = stack.pop() as string;
      if (at === projectId) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(waitsFor.get(at) ?? []));
    }
    return false;
  };
  const own = board.items.find((i) => i.projectId === projectId)?.dependencies ?? [];
  const chosen = new Set(own.map((d) => d.projectId as string));
  const out: DependencyChoice[] = own.map((d) => ({
    projectId: d.projectId,
    title: d.title,
    chosen: true,
    cycle: false,
  }));
  for (const option of board.dependencyOptions ?? []) {
    if (option.projectId === projectId || chosen.has(option.projectId)) continue;
    out.push({
      projectId: option.projectId,
      title: option.title,
      chosen: false,
      cycle: leadsBack(option.projectId),
    });
  }
  return out;
}

/** Whether two lists name the same things, in any order. */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

/* The goal --------------------------------------------------------------------------------------------------------- */

/** Days from one calendar day (`2026-12-16`) to another: negative when the second is earlier. */
export function daysBetween(from: string, to: string): number | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

export type GoalDue =
  | { kind: 'none' }
  | { kind: 'ahead'; days: number }
  | { kind: 'today' }
  | { kind: 'past'; days: number };

/** Where a goal's date stands from the project's today (its own calendar day, in the person's time zone). */
export function goalDue(due: string | null, today: string): GoalDue {
  if (!due) return { kind: 'none' };
  const days = daysBetween(today, due);
  if (days === null) return { kind: 'none' };
  if (days === 0) return { kind: 'today' };
  return days > 0 ? { kind: 'ahead', days } : { kind: 'past', days: -days };
}

/** A calendar day in the page's language (“20 Dec”, and its year when it isn't this one). */
export function dayLabel(day: string, today: string, locale: string): string {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms)) return day;
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (day.slice(0, 4) !== today.slice(0, 4)) options.year = 'numeric';
  try {
    return new Intl.DateTimeFormat(locale, options).format(ms).replace(/\.$/, '');
  } catch {
    return day;
  }
}

/** A press the board refused because someone changed it meanwhile. */
export function isConflict(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  return e?.code === 'conflict' || e?.status === 409;
}
