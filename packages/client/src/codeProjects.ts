/**
 * The Projects place, the pure part both apps share (Whombat docs/decisions/projects-place.md): whether a Whombat has the
 * place at all, which projects the web sidebar names, the lighter way row of a thread that isn't one of Dusty's
 * projects, which of today's tiles show, and a project's status dot. Words are each app's own; this says only what to
 * show.
 */
import type {
  CodeProjectSummary,
  CodeThreadCard,
  CodeTile,
  CodeToday,
  LightStage,
  ProjectQueue,
} from '@whombat/core';

/**
 * A Whombat without the Projects place: it doesn't know the ops (`unknown_op`, 501), or nothing answers at that address
 * (404 from a Whombat that routes by path). The apps then show no Projects place, and never an error.
 */
export function codeProjectsMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; status?: unknown };
  return (
    e.code === 'unknown_op' ||
    e.code === 'not_implemented' ||
    e.code === 'not_found' ||
    e.status === 501 ||
    e.status === 404
  );
}

/** A project's dot: something waits for the person (amber diamond), something at work (green), or calm (grey). */
export type CodeProjectDot = 'wait' | 'work' | 'idle';

export function codeProjectDot(p: Pick<CodeProjectSummary, 'needsYou' | 'atWork' | 'busy'>): CodeProjectDot {
  if (p.needsYou > 0) return 'wait';
  return p.busy || p.atWork > 0 ? 'work' : 'idle';
}

/** At most this many busy projects are rows of their own under Projects in the sidebar. */
export const CODE_SIDEBAR_ROWS_MAX = 5;

export interface CodeSidebarRow {
  id: string;
  name: string;
  dot: CodeProjectDot;
  /** What is at work on it (the count after its name); null at none. */
  count: number | null;
  needsYou: number;
  selected: boolean;
}

export interface CodeSidebarSection {
  rows: CodeSidebarRow[];
  /** The projects folded into one row that opens All projects; 0: no such row. */
  folded: number;
  /** Every folded project is calm (“Three calm”); else some busy ones didn't fit (“Three more”). */
  foldedCalm: boolean;
}

/**
 * All projects' cards: the projects worked on lately in the server's order, and the quiet ones (nothing at work or
 * waiting, no work for two days) folded under them. An older Whombat marks none quiet: every project shows.
 */
export function codeProjectsSplit<P extends Pick<CodeProjectSummary, 'quiet'>>(
  projects: readonly P[],
): { shown: P[]; quiet: P[] } {
  return {
    shown: projects.filter((p) => p.quiet !== true),
    quiet: projects.filter((p) => p.quiet === true),
  };
}

/**
 * The sidebar's rows under Projects: busy projects, then starred ones, as rows of their own (at most five, in the
 * server's order, which puts them first), the rest worked on lately folded into one row; quiet projects aren't counted.
 * The open project's row is selected.
 */
export function codeSidebarSection(
  projects: readonly CodeProjectSummary[],
  selectedId: string | null,
): CodeSidebarSection {
  const busy = projects.filter((p) => p.busy);
  const starred = projects.filter((p) => !p.busy && p.project.favorite === true);
  const shown = [...busy, ...starred].slice(0, CODE_SIDEBAR_ROWS_MAX);
  const rows = shown.map((p) => ({
    id: p.project.id,
    name: p.project.name,
    dot: codeProjectDot(p),
    count: p.atWork > 0 ? p.atWork : null,
    needsYou: p.needsYou,
    selected: p.project.id === selectedId,
  }));
  const folded = codeProjectsSplit(projects).shown.length - shown.length;
  return { rows, folded, foldedCalm: busy.length <= shown.length };
}

/** One stop on the lighter way row. */
export interface LightWayItem {
  stage: LightStage;
  state: 'done' | 'now' | 'next';
}

const LIGHT_WAY: readonly LightStage[] = ['building', 'checks', 'landing'];

/**
 * The lighter way row of a handed thread, one of the person's own or a job from Chat: Building › Checks › Landing, and
 * Beta only where Beta is shown (Whombat's own repository on a Whombat that follows Beta). Before the thread builds
 * anything (`stage` null) every stop is still to come.
 */
export function lightWay(stage: LightStage | null, beta: boolean): LightWayItem[] {
  const stages = beta ? [...LIGHT_WAY, 'beta' as const] : LIGHT_WAY;
  // A thread past landing on a project without Beta shows every stop done, landing too.
  const at = stage === null ? -1 : stage === 'beta' && !beta ? stages.length : stages.indexOf(stage);
  return stages.map((s, i) => ({ stage: s, state: i < at ? 'done' : i === at ? 'now' : 'next' }));
}

/** The tiles a project's Today shows, in order: GitHub's numbers only with GitHub, Reached Beta only where it counts. */
export function codeTilesShown(today: Pick<CodeToday, 'github' | 'beta'>): CodeTile[] {
  const tiles: CodeTile[] = today.github ? ['landed', 'fixes', 'features', 'issues'] : [];
  if (today.beta) tiles.push('beta');
  tiles.push('settled');
  return tiles;
}

/** A tile's numbers: today's (big) and this week's (under it). */
export function codeTileCount(today: CodeToday, tile: CodeTile): { today: number; week: number } {
  const count = tile === 'beta' ? today.beta : today[tile];
  return count ? { today: count.today, week: count.week } : { today: 0, week: 0 };
}

/**
 * The person's own threads that show as cards, the rest folded into one row. Another agent's thread hangs under its
 * parent when that is among `own` or `under` (the handed threads shown above them); one whose parent isn't there
 * stands on its own, as the server lists it.
 */
export function ownCardsShown(
  own: readonly CodeThreadCard[],
  more: number,
  max: number,
  under: readonly Pick<CodeThreadCard, 'threadId'>[] = [],
): { cards: CodeThreadCard[]; folded: number } {
  const parents = new Set([...own, ...under].map((t) => t.threadId));
  const top = own.filter((t) => t.parentThreadId === null || !parents.has(t.parentThreadId));
  const cards = top.slice(0, max);
  return { cards, folded: top.length - cards.length + more };
}

/** A polling refresh can replace a schedule while the editor is open. An unrelated board edit is harmless. */
export function projectQueueChanged(original: ProjectQueue, current: ProjectQueue): boolean {
  return (
    original.enabled !== current.enabled ||
    original.limit !== current.limit ||
    original.startHour !== current.startHour ||
    original.endHour !== current.endHour ||
    original.stopOnDecision !== current.stopOnDecision ||
    original.expiresAt !== current.expiresAt
  );
}
