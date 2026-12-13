/**
 * What is being done on a project's step now (docs/decisions/projects.md), kept in memory between the project pass's
 * reads: the task list and helpers of the builder or reviewer at work, read from its T3 Code thread the way a job's are
 * (`t3code/progress.ts`), and GitHub's checks on the step's commit as the last read found them. The work on top of the
 * project's thread shows them. They are never written to the record: after a restart the next pass reads them again.
 */
import {
  HANDOFF_PLAN_MAX,
  type HandoffPlanStep,
  PROJECT_CHECKS_MAX,
  PROJECT_HELPERS_MAX,
  type ProjectWorkCheck,
  type ProjectWorkHelper,
} from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import type { GhCommitStatus } from '../github/adapter';
import type { Services } from '../services';
import { withPlan } from '../t3code/plan-item';
import { EMPTY_PROGRESS, readProgress, type T3Progress } from '../t3code/progress';
import { readThread } from '../t3code/threads';
import { callT3 } from '../things/kinds/business/t3code';
import { rec } from '../things/words';
import type { CheckVerdict } from './stages';

/**
 * The briefs' line asking a builder or reviewer to keep its task list in words the person can follow, as they see it
 * live. Pure.
 */
export function taskListLine(language: 'en' | 'nl'): string {
  return `- Keep your task list (your plan or to-do tool) current while you work: one short line per task in plain ${language === 'nl' ? 'Dutch' : 'English'} someone who isn’t a developer understands (“Show the password under the code”), never names of files, commands or tests. The person follows it live.`;
}

/** A thread nobody read for this long, or a step's checks, drop out. */
const KEEP_MS = 24 * 3600_000;
/** A first read starts this many items before the thread's end, where its newest task list is. */
const FIRST_READ = 50;
/**
 * When a first read finds no task list (a server just started, so it reads a long thread again from near its end), it
 * looks back for one this many pages of `LOOK_BACK_PAGE` items at most.
 */
const LOOK_BACK_PAGES = 3;
const LOOK_BACK_PAGE = 100;
/** Long enough for a to-do tool's name at the start of its text; a list cut short is read again in full. */
const LOOK_BACK_CHARS = 400;

interface SeenThread {
  items: number;
  progress: T3Progress;
  backlog: boolean;
  at: number;
}

interface SeenChecks {
  commit: string;
  rows: ProjectWorkCheck[];
  at: number;
}

const threads = new Map<string, SeenThread>();
const checks = new Map<string, SeenChecks>();

const threadKey = (connectionId: string, threadId: string) => `${connectionId}\u0000${threadId}`;
const stepKey = (projectId: string, stepId: string) => `${projectId}\u0000${stepId}`;

function prune(now: number): void {
  for (const map of [threads, checks] as Map<string, { at: number }>[])
    for (const [key, seen] of map) if (now - seen.at > KEEP_MS) map.delete(key);
}

/**
 * Reads what is new in a thread at work once it has new items (`items`: how many it has now): its task list in full when
 * it changed, its helpers as they start and end. The first read starts near its end. A read that fails throws, and the
 * next pass reads again from where the last one ended.
 */
export async function readWork(
  read: (args: Record<string, unknown>) => Promise<unknown>,
  connectionId: string,
  threadId: string,
  items: number,
  now: Date,
): Promise<boolean> {
  const key = threadKey(connectionId, threadId);
  const before = threads.get(key);
  const previous = before?.progress.plan;
  const changed = (plan: T3Progress['plan']) =>
    !!previous && plan !== previous && JSON.stringify(previous) !== JSON.stringify(plan);
  if (before && before.items === items && !before.backlog) {
    // T3 Code ticks a task off by editing its list in place: the thread doesn't grow, so the list is read by its id
    // now and then (`withPlan`), nothing else.
    before.progress = await withPlan(read, threadId, { items: [] }, before.progress, {
      now,
      working: true,
      key: `project\u0000${key}`,
    });
    before.at = now.getTime();
    return changed(before.progress.plan);
  }
  // Positions count from 0 and a read starts after the one it names: a short thread is read from its first item.
  const from = !before && items > FIRST_READ + 1 ? items - FIRST_READ - 1 : null;
  const got = before
    ? await readThread(read, threadId, before.progress.readTo, before.items)
    : from !== null
      ? await readThread(read, threadId, from, items)
      : await readThread(read, threadId, null, 0);
  let progress = await withPlan(
    read,
    threadId,
    got.body,
    readProgress(before?.progress ?? EMPTY_PROGRESS, got.body, now),
    { now, working: true, key: `project\u0000${key}` },
  );
  // A worker writes its list early and ticks it off now and then: one read from near the end can miss it.
  if (from !== null && progress.planKey === null)
    progress = await planBefore(read, threadId, from + 1, progress, now, `project\u0000${key}`);
  threads.set(key, {
    items,
    backlog: got.backlog,
    progress: { ...progress, readTo: got.readTo },
    at: now.getTime(),
  });
  prune(now.getTime());
  return changed(progress.plan);
}

/** The progress with the newest task list among the items before `position`, reading back a few pages at most. */
async function planBefore(
  read: (args: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
  position: number,
  p: T3Progress,
  now: Date,
  key: string,
): Promise<T3Progress> {
  let at = position;
  for (let n = 0; n < LOOK_BACK_PAGES && at > 0; n++) {
    const body = await read({
      threadId,
      view: 'activity',
      beforePosition: at,
      limit: LOOK_BACK_PAGE,
      maxCharsPerItem: LOOK_BACK_CHARS,
    });
    const found = await withPlan(read, threadId, body, p, { now, key });
    if (found.planKey !== null) return found;
    const earlier = rec(body).earlierPosition;
    if (typeof earlier !== 'number' || earlier >= at) break;
    at = earlier;
  }
  // Many builders keep their first list for the entire thread. After a restart a long thread's opening
  // is outside the bounded search above, so read one page from the start as well.
  if (at > 0) {
    const opening = await read({
      threadId,
      view: 'activity',
      afterPosition: -1,
      limit: Math.min(at, FIRST_READ),
      maxCharsPerItem: LOOK_BACK_CHARS,
    });
    return withPlan(read, threadId, opening, p, { now, key });
  }
  return p;
}

/**
 * Reads what a builder or reviewer at work is doing (its task list and helpers) when its thread moved. Never in the way
 * of the pass: a read that fails is tried again next time. A changed task is work even when the thread did not grow.
 */
export async function readWorkOf(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  items: number,
): Promise<boolean> {
  return readWork(
    (args) => callT3(services, connection, 't3_thread_read', args, 'things.read'),
    connection.id,
    threadId,
    items,
    services.clock(),
  ).catch((err: unknown) => {
    services.log.debug({ err: err instanceof Error ? err.name : 'error' }, 'project: reading the work');
    return false;
  });
}

/** What the thread's last read found it doing: its task list and the helpers that still work; null before a read. */
export function workOf(
  connectionId: string,
  threadId: string,
): { tasks: HandoffPlanStep[]; helpers: ProjectWorkHelper[] } | null {
  const seen = threads.get(threadKey(connectionId, threadId));
  if (!seen) return null;
  return {
    tasks: seen.progress.plan.slice(0, HANDOFF_PLAN_MAX),
    helpers: seen.progress.helpers
      .filter((h) => h.state === 'working')
      .slice(0, PROJECT_HELPERS_MAX)
      .map((h) => ({ title: h.title, kind: h.kind, state: h.state, since: h.since })),
  };
}

const CHECK_ORDER: Record<ProjectWorkCheck['state'], number> = { failed: 0, running: 1, again: 2, passed: 3 };

/**
 * Each check on a commit as the person reads it: failed, still running, stopped by GitHub and running once more, or
 * passed; the ones to look at first, at most `PROJECT_CHECKS_MAX`. Pure.
 */
export function checkRows(
  v: Pick<CheckVerdict, 'runs' | 'red' | 'stopped'>,
  statuses: readonly Pick<GhCommitStatus, 'context' | 'state'>[],
): ProjectWorkCheck[] {
  const rows = new Map<string, ProjectWorkCheck['state']>();
  for (const r of v.runs)
    rows.set(
      r.name,
      r.status !== 'completed'
        ? 'running'
        : v.stopped.some((x) => x.id === r.id)
          ? 'again'
          : v.red.includes(r.name)
            ? 'failed'
            : 'passed',
    );
  // GitHub lists a context's newest status first.
  for (const s of statuses)
    if (!rows.has(s.context))
      rows.set(s.context, s.state === 'pending' ? 'running' : s.state === 'success' ? 'passed' : 'failed');
  return [...rows]
    .map(([name, state]) => ({ name: name.slice(0, 200), state }))
    .filter((r) => r.name)
    .sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state])
    .slice(0, PROJECT_CHECKS_MAX);
}

/** Keeps what the pass read of a step's checks on `commit`. */
export function noteChecks(
  projectId: string,
  stepId: string,
  commit: string,
  rows: ProjectWorkCheck[],
  now: Date,
): void {
  checks.set(stepKey(projectId, stepId), { commit, rows, at: now.getTime() });
  prune(now.getTime());
}

/** The checks the pass last read on the step's `commit`; none when it read another commit's, or none yet. */
export function checksOf(projectId: string, stepId: string, commit: string | null): ProjectWorkCheck[] {
  const seen = checks.get(stepKey(projectId, stepId));
  return seen && commit && seen.commit === commit ? seen.rows : [];
}
