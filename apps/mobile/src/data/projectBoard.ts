/**
 * Running a project with the assistant on the phone (docs/decisions/projects.md): what happened since the last visit
 * and where to start, the decisions waiting across projects with what each holds up, a project's roadmap (Now, Next,
 * Later, put aside) and its queue, what the assistant noticed, what shipped and what it keeps in mind. All written from
 * the box's data, never by a model. Pure: no React Native imports, unit-tested; the screens are `screens/projects/`.
 */
import type {
  CodeProjectAsk,
  CodeProjectIdea,
  CodeProjectMemory,
  CodeProjectSummary,
  ManageProjectBody,
  NeedsYouItem,
  ProjectBoard,
  ProjectBriefing,
  ProjectQueue,
  ProjectShipment,
  ProjectSignal,
} from '@whombat/core';
import { dayKey, daysAgo, formatClock, formatDayDivider, formatShortWeekday } from '@whombat/core/text';
import { mobileTranslator } from '../i18n/translate';
import { listWords } from './codeProjects';

/* Since the last visit --------------------------------------------------------------------------------------------- */

export interface BriefingLine {
  codeProjectId: string;
  name: string;
  /** “3 landed, 1 reached Beta and 1 failed”. */
  counts: string;
  /** “Settle finished threads”; null when the box names nothing. */
  latest: string | null;
  failed: boolean;
  spoken: string;
}

export interface BriefingView {
  /** “Since yesterday 18:20”. */
  since: string;
  lines: BriefingLine[];
}

/** When the last visit was, as the briefing's head says it. */
export function sinceWords(since: string, now: Date, timeZone: string, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  const time = formatClock(since, timeZone);
  const diff = daysAgo(since, now, timeZone);
  if (diff <= 0) return t('codeProjects.briefing.sinceToday', { time });
  if (diff === 1) return t('codeProjects.briefing.sinceYesterday', { time });
  return t('codeProjects.briefing.sinceDay', { day: formatShortWeekday(since, timeZone, locale), time });
}

/**
 * What changed in each project since the last visit, as lines: only projects where something landed, reached Beta,
 * finished or failed, named as All projects names them (one the list doesn't show is left out).
 */
export function briefingView(
  briefing: ProjectBriefing,
  projects: readonly CodeProjectSummary[],
  now: Date,
  timeZone: string,
  locale?: string | null,
): BriefingView {
  const { t } = mobileTranslator(locale);
  const names = new Map(projects.map((p) => [p.project.id as string, p.project.name]));
  const lines: BriefingLine[] = [];
  for (const u of briefing.updates) {
    const name = names.get(u.codeProjectId);
    if (!name) continue;
    const parts = [
      u.landed ? t('codeProjects.briefing.landed', { count: u.landed }) : null,
      u.beta ? t('codeProjects.briefing.beta', { count: u.beta }) : null,
      u.finished ? t('codeProjects.briefing.finished', { count: u.finished }) : null,
      u.failed ? t('codeProjects.briefing.failed', { count: u.failed }) : null,
    ].filter((p): p is string => p !== null);
    if (!parts.length) continue;
    const counts = listWords(parts, locale);
    const latest = u.title?.trim() ? t('codeProjects.briefing.latest', { title: u.title.trim() }) : null;
    lines.push({
      codeProjectId: u.codeProjectId,
      name,
      counts,
      latest,
      failed: u.failed > 0,
      spoken: [name, counts, latest].filter(Boolean).join('. '),
    });
  }
  return { since: sinceWords(briefing.since, now, timeZone, locale), lines };
}

/** Where to start: the project with the most decisions waiting, else the one where most failed; null: nowhere. */
export function whereToStart(
  projects: readonly CodeProjectSummary[],
  briefing: ProjectBriefing | null | undefined,
  locale?: string | null,
): { codeProjectId: string | null; name: string | null; text: string } {
  const { t } = mobileTranslator(locale);
  const waiting = decisionProjects(projects)[0];
  if (waiting)
    return {
      codeProjectId: waiting.project.id,
      name: waiting.project.name,
      text: t('codeProjects.briefing.startDecisions', {
        project: waiting.project.name,
        count: waiting.needsYou,
      }),
    };
  const shown = new Map(projects.map((p) => [p.project.id as string, p.project.name]));
  let worst: { id: string; name: string; failed: number } | null = null;
  for (const u of briefing?.updates ?? []) {
    const name = shown.get(u.codeProjectId);
    if (name && u.failed > (worst?.failed ?? 0)) worst = { id: u.codeProjectId, name, failed: u.failed };
  }
  if (worst)
    return {
      codeProjectId: worst.id,
      name: worst.name,
      text: t('codeProjects.briefing.startFailed', { project: worst.name, count: worst.failed }),
    };
  return { codeProjectId: null, name: null, text: t('codeProjects.briefing.startNone') };
}

/* Decisions across projects ---------------------------------------------------------------------------------------- */

/** The projects where something waits for the person, the most first (the box's order among equals). */
export function decisionProjects(projects: readonly CodeProjectSummary[]): CodeProjectSummary[] {
  return projects
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.needsYou > 0)
    .sort((a, b) => b.p.needsYou - a.p.needsYou || a.i - b.i)
    .map(({ p }) => p);
}

/** What a waiting decision holds up, what the assistant suggests, and what happens when it is left. */
export interface DecisionWords {
  /** Null where the item's own words already say it (an Inbox item). */
  impact: string | null;
  advice: string;
  ifLeft: string;
}

/**
 * Why a thread's ask matters. A plan or a permission is approved in T3 Code and a question of the person's own thread is
 * answered there (or the thread handed over): the advice never offers what the page can't do.
 */
export function askDecision(ask: CodeProjectAsk, assistant: string, locale?: string | null): DecisionWords {
  const { t } = mobileTranslator(locale);
  const key =
    ask.kind === 'question' ? (ask.state === 'handed' ? 'handedQuestion' : 'ownQuestion') : ask.kind;
  const words = { thread: ask.threadTitle, assistant };
  return {
    impact: t(`codeProjects.decide.${key}.impact`, words),
    advice: t(`codeProjects.decide.${key}.advice`, words),
    ifLeft: t(`codeProjects.decide.${key}.ifLeft`, words),
  };
}

/** An Inbox item about the project: its own words say what it is; this says what to do and what waiting means. */
export function inboxDecision(item: NeedsYouItem, assistant: string, locale?: string | null): DecisionWords {
  const { t } = mobileTranslator(locale);
  const key = item.kind === 'approval' ? 'approval' : 'item';
  return {
    impact: null,
    advice: t(`codeProjects.decide.${key}.advice`, { assistant }),
    ifLeft: t(`codeProjects.decide.${key}.ifLeft`, { assistant }),
  };
}

/* The roadmap ------------------------------------------------------------------------------------------------------ */

export type BoardLane = ProjectBoard['items'][number]['lane'];
export const BOARD_LANES: readonly BoardLane[] = ['now', 'next', 'later', 'aside'];

/** An idea on the roadmap, with the moves its buttons send (null: no such move from here). */
export interface RoadmapRow {
  idea: CodeProjectIdea;
  lane: BoardLane;
  /** Approved for the queue. */
  queued: boolean;
  /** What it waits for, with where each stands; undefined from a Whombat that doesn't keep them. */
  dependencies: ProjectBoard['items'][number]['dependencies'];
  up: Extract<ManageProjectBody, { action: 'move' }> | null;
  down: Extract<ManageProjectBody, { action: 'move' }> | null;
}

export type Roadmap = Record<BoardLane, RoadmapRow[]>;

/**
 * The roadmap's lanes from the board's order, each item joined to its idea. An item without an idea is work already at
 * work (it shows as its card in Now) or one the page doesn't list, and has no row. An idea the board doesn't place yet
 * goes at the end of Later. Up and down move an idea past its visible neighbour: the box's index counts the lane after
 * the idea is taken out, so up takes the neighbour's place and down the place after it.
 */
export function roadmap(board: ProjectBoard, ideas: readonly CodeProjectIdea[]): Roadmap {
  const byId = new Map(ideas.map((i) => [i.projectId as string, i]));
  const lanes: Roadmap = { now: [], next: [], later: [], aside: [] };
  const placed = new Set<string>();
  for (const lane of BOARD_LANES) {
    const all = board.items.filter((it) => it.lane === lane);
    const shown = all
      .map((it, index) => ({ it, index, idea: byId.get(it.projectId) }))
      .filter((x): x is { it: (typeof all)[number]; index: number; idea: CodeProjectIdea } => !!x.idea);
    shown.forEach(({ it, idea }, i) => {
      placed.add(it.projectId);
      const before = shown[i - 1];
      const after = shown[i + 1];
      const move = (index: number) =>
        ({ revision: board.revision, action: 'move', projectId: idea.projectId, lane, index }) as const;
      lanes[lane].push({
        idea,
        lane,
        queued: it.queued,
        dependencies: it.dependencies,
        up: before ? move(before.index) : null,
        down: after ? move(after.index) : null,
      });
    });
  }
  for (const idea of ideas) {
    if (placed.has(idea.projectId)) continue;
    lanes.later.push({ idea, lane: 'later', queued: false, dependencies: undefined, up: null, down: null });
  }
  return lanes;
}

/** Moves an idea to the end of another lane; the person orders it there with up and down. */
export function moveToLane(board: ProjectBoard, row: RoadmapRow, lane: BoardLane): ManageProjectBody {
  const index = board.items.filter((it) => it.lane === lane && it.projectId !== row.idea.projectId).length;
  return { revision: board.revision, action: 'move', projectId: row.idea.projectId, lane, index };
}

/**
 * Approve this plan as it is now and line it up in Next. Consent is to one version: the idea's time stamps it, and the
 * box refuses when the plan changed since.
 */
export function enqueueBody(board: ProjectBoard, idea: CodeProjectIdea): ManageProjectBody | null {
  if (!idea.drafted || !idea.planId || !idea.stepId) return null;
  return {
    revision: board.revision,
    action: 'enqueue',
    projectId: idea.projectId,
    planId: idea.planId,
    stepId: idea.stepId,
    expectedAt: idea.at,
  };
}

/** Whether everything the idea waits for is done: Go waits for that, approving it for the queue doesn't. */
export function readyToStart(row: Pick<RoadmapRow, 'dependencies'>): boolean {
  return (row.dependencies ?? []).every((d) => d.state === 'done');
}

/** What an idea's row says of where it stands; it never offers Go while something it waits for isn't done. */
export function roadmapStatus(
  row: RoadmapRow,
  queueOn: boolean,
  assistant: string,
  locale?: string | null,
): string {
  const { t } = mobileTranslator(locale);
  const ready = readyToStart(row);
  if (row.queued)
    return t(
      queueOn
        ? ready
          ? 'codeProjects.idea.queued'
          : 'codeProjects.idea.queuedBlocked'
        : ready
          ? 'codeProjects.idea.queuedOff'
          : 'codeProjects.idea.queuedOffBlocked',
    );
  if (!row.idea.drafted) return t('codeProjects.idea.talking', { assistant });
  if (row.lane === 'next')
    return t(ready ? 'codeProjects.idea.readyNext' : 'codeProjects.idea.readyNextBlocked');
  return t(ready ? 'codeProjects.idea.drafted' : 'codeProjects.idea.draftedBlocked');
}

/* The queue -------------------------------------------------------------------------------------------------------- */

/** `07:00`. */
export function hourLabel(hour: number): string {
  return `${String(((hour % 24) + 24) % 24).padStart(2, '0')}:00`;
}

/** An hour on, or back, round the clock. */
export function stepHour(hour: number, by: 1 | -1): number {
  return (hour + by + 24) % 24;
}

/** The queue's one-off end, when a chat set it up “for tonight”; the regular controls make a schedule that repeats. */
export function queueExpiresAt(queue: ProjectQueue): string | null {
  return queue.expiresAt ?? null;
}

export interface QueueWords {
  /** Whether it starts work by itself. */
  head: string;
  /** “One project at a time, from 22:00 to 07:00, overnight”; null while it is off. */
  how: string | null;
  /** “Waits while a decision is open.”; null when it doesn't. */
  stops: string | null;
  /** “Just this once: it turns off tomorrow at 07:00.”; null for a schedule that repeats. */
  expires: string | null;
}

/** The hours, in words: any hour when they are the same, overnight when the end comes first. */
export function queueHours(
  queue: Pick<ProjectQueue, 'startHour' | 'endHour'>,
  locale?: string | null,
): string {
  const { t } = mobileTranslator(locale);
  if (queue.startHour === queue.endHour) return t('codeProjects.queue.anyHour');
  const words = { start: hourLabel(queue.startHour), end: hourLabel(queue.endHour) };
  return t(
    queue.endHour < queue.startHour ? 'codeProjects.queue.overnight' : 'codeProjects.queue.hours',
    words,
  );
}

export function queueWords(
  queue: ProjectQueue,
  assistant: string,
  now: Date,
  timeZone: string,
  locale?: string | null,
): QueueWords {
  const { t } = mobileTranslator(locale);
  if (!queue.enabled) return { head: t('codeProjects.queue.off'), how: null, stops: null, expires: null };
  const limit = t(queue.limit === 2 ? 'codeProjects.queue.two' : 'codeProjects.queue.one');
  const ends = queueExpiresAt(queue);
  let expires: string | null = null;
  if (ends) {
    const time = formatClock(ends, timeZone);
    const diff = -daysAgo(ends, now, timeZone);
    expires =
      diff <= 0
        ? t('codeProjects.queue.expiresToday', { time })
        : diff === 1
          ? t('codeProjects.queue.expiresTomorrow', { time })
          : t('codeProjects.queue.expiresDay', { day: formatShortWeekday(ends, timeZone, locale), time });
  }
  return {
    head: t('codeProjects.queue.on', { assistant }),
    how: `${limit}, ${queueHours(queue, locale)}`,
    stops: queue.stopOnDecision ? t('codeProjects.queue.stops') : null,
    expires,
  };
}

/** Only the queue's own settings: a one-off end the box keeps beside them is never sent back. */
export function queueSettings(queue: ProjectQueue): ProjectQueue {
  return {
    enabled: queue.enabled,
    limit: queue.limit,
    startHour: queue.startHour,
    endHour: queue.endHour,
    stopOnDecision: queue.stopOnDecision,
  };
}

/* What the assistant keeps in mind --------------------------------------------------------------------------------- */

export const MEMORY_FIELDS = ['purpose', 'audience', 'priorities', 'decisions', 'ruledOut'] as const;
export type MemoryField = (typeof MEMORY_FIELDS)[number];

export interface MemoryMerge {
  memory: CodeProjectMemory;
  /** Fields both the person and someone else changed, differently: the person's words stay, theirs are shown. */
  conflicts: MemoryField[];
}

/**
 * Three-way merge of the person's edit with what the box has now. A field only they changed keeps theirs; one only
 * the other side changed takes the other side's; one both changed the same way is fine; one both changed differently
 * keeps the person's words and is named, so they can look before saving. Nothing the person typed is dropped.
 */
export function mergeMemory(
  base: CodeProjectMemory,
  mine: CodeProjectMemory,
  theirs: CodeProjectMemory,
): MemoryMerge {
  const memory = { ...mine };
  const conflicts: MemoryField[] = [];
  for (const f of MEMORY_FIELDS) {
    if (mine[f] === base[f]) memory[f] = theirs[f];
    else if (theirs[f] !== base[f] && theirs[f] !== mine[f]) conflicts.push(f);
  }
  return { memory, conflicts };
}

export function sameMemory(a: CodeProjectMemory, b: CodeProjectMemory): boolean {
  return MEMORY_FIELDS.every((f) => a[f] === b[f]);
}

/* What the assistant noticed --------------------------------------------------------------------------------------- */

export interface SignalView {
  key: string;
  text: string;
  advice: string;
  /** What the project chat's box starts with when the person talks about it. */
  fill: string;
}

/** A signal as a tentative line, what the assistant suggests, and the words that open the talk about it. */
export function signalView(signal: ProjectSignal, assistant: string, locale?: string | null): SignalView {
  const { t } = mobileTranslator(locale);
  const titles = listWords(
    signal.titles.map((s) => `“${s}”`),
    locale,
  );
  return {
    key: `${signal.kind}:${signal.titles.join('|')}`,
    text: t(`codeProjects.signal.${signal.kind}`, { count: signal.titles.length, titles }),
    advice: t(`codeProjects.signal.${signal.kind}.advice`, { assistant }),
    fill: t('codeProjects.signals.fill', { titles }),
  };
}

/* What shipped ----------------------------------------------------------------------------------------------------- */

export interface ShipmentRow {
  key: string;
  title: string;
  /** “Landed 14:02, on its way to Beta”. */
  when: string;
  url: string | null;
  tryUrl: string | null;
  /** What the project chat's box starts with for Report a problem. */
  report: string;
  spoken: string;
}

export interface ShipmentDay {
  key: string;
  /** “Today · Wednesday 23 September”. */
  day: string;
  rows: ShipmentRow[];
}

/** What shipped, newest first, under the day it happened on the box's clock. */
export function shipmentDays(
  history: readonly ProjectShipment[],
  now: Date,
  timeZone: string,
  locale?: string | null,
): ShipmentDay[] {
  const { t } = mobileTranslator(locale);
  const sorted = [...history].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const days: ShipmentDay[] = [];
  for (const s of sorted) {
    const key = dayKey(s.at, timeZone);
    let day = days.at(-1);
    if (!day || day.key !== key) {
      day = { key, day: formatDayDivider(s.at, now, timeZone, locale), rows: [] };
      days.push(day);
    }
    const when = t(`codeProjects.history.${s.stage}`, { time: formatClock(s.at, timeZone) });
    day.rows.push({
      key: `${s.at}:${s.title}`,
      title: s.title,
      when,
      url: s.url,
      tryUrl: s.tryUrl,
      report: t('codeProjects.history.reportFill', { title: s.title }),
      spoken: `${s.title}, ${when}`,
    });
  }
  return days;
}

/** The first `limit` rows of the days, keeping each day's head. */
export function firstShipments(days: readonly ShipmentDay[], limit: number): ShipmentDay[] {
  const out: ShipmentDay[] = [];
  let left = limit;
  for (const d of days) {
    if (left <= 0) break;
    out.push({ ...d, rows: d.rows.slice(0, left) });
    left -= d.rows.length;
  }
  return out;
}
