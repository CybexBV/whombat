/**
 * The Software page's changes on their way (software-page.md): the build feed says where each branch is, from its
 * checks to a release; this names each change after the T3 Code thread working on that branch, else after the branch
 * itself, and links it to the card of the thread whose agent checks it (the one on the branch when the feed doesn't
 * say). The builds' own lines (the tests, the land) then say the same names, so the machines and the newest event read
 * like the rest of the page.
 */

import type {
  DeskBuildFeedChange,
  DeskBuildFeedShip,
  DeskFlowChange,
  DeskFlowJob,
  DeskFlowNews,
  DeskFlowShip,
} from '@whombat/core';

/**
 * A branch in words where no thread names it: its last part, dashes and underscores as spaces, with a capital first
 * (“t3/notes-watch-only” → “Notes watch only”).
 */
export function branchWords(branch: string): string {
  const last = branch.split('/').filter(Boolean).at(-1) ?? branch;
  const words = last.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return branch.slice(0, 120);
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 120);
}

/** A thread at work on a branch, as the page knows it: its card's key, its title and its project's name. */
export interface BranchThread {
  key: string;
  title: string;
  project?: string | undefined;
}

const sameProject = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The thread working on a change: one on its branch in its project, else the only one on its branch. Two projects can
 * have a branch of the same name; without the project nothing says which.
 */
function threadOf(change: DeskFlowChange, threads: ReadonlyMap<string, readonly BranchThread[]>) {
  const on = change.branch ? (threads.get(change.branch) ?? []) : [];
  return on.find((t) => sameProject(t.project, change.project)) ?? (on.length === 1 ? on[0] : undefined);
}

/**
 * The card on the page of a T3 Code thread whose agent ran a change's check or join (T3 Code's own thread id): its own,
 * or its lead's for a helper; nothing when the page shows no card for it.
 */
export type AgentCard = (t3Thread: string) => string | undefined;

/**
 * Each change with a title: its thread's, else its branch's in words; and the card it links: the thread whose agent
 * ran its last check or join, else the thread on its branch. A lead's helpers each check a branch of their own, so a
 * change is named after a thread only when that thread is on its branch.
 */
export function namedChanges(
  changes: readonly DeskBuildFeedChange[],
  threads: ReadonlyMap<string, readonly BranchThread[]>,
  agentCard?: AgentCard,
): DeskFlowChange[] {
  return changes.map(({ t3Thread, ...c }) => {
    const t = threadOf(c, threads);
    const title = (t?.title || (c.branch ? branchWords(c.branch) : c.title))?.slice(0, 120);
    const card = (t3Thread ? agentCard?.(t3Thread) : undefined) ?? t?.key;
    return { ...c, ...(title ? { title } : {}), ...(card ? { thread: card } : {}) };
  });
}

/** A branch's title among the changes, for the builds' lines that name a branch. */
export function titleByBranch(
  changes: readonly DeskFlowChange[] | undefined,
): (what: string | undefined) => string | undefined {
  const titles = new Map<string, string>();
  for (const c of changes ?? [])
    if (c.branch && c.title && !titles.has(c.branch)) titles.set(c.branch, c.title);
  return (what) => (what ? (titles.get(what) ?? what) : what);
}

/** The builds with their changes named, and the tests and the land called by those names too. */
export function nameShip(
  ship: DeskBuildFeedShip,
  threads: ReadonlyMap<string, readonly BranchThread[]>,
  agentCard?: AgentCard,
): DeskFlowShip {
  if (!ship.changes?.length) return ship;
  const changes = namedChanges(ship.changes, threads, agentCard);
  const title = titleByBranch(changes);
  const job = (j: DeskFlowJob): DeskFlowJob => {
    const what = title(j.what);
    return what === j.what ? j : { ...j, ...(what ? { what: what.slice(0, 120) } : {}) };
  };
  return {
    ...ship,
    changes,
    tests: ship.tests.map(job),
    land: { ...ship.land, ...(ship.land.now ? { now: job(ship.land.now) } : {}) },
  };
}

/** The newest event called by its change's name when it names a branch (a branch that passed its checks). */
export function namedNews(news: DeskFlowNews, ship: DeskFlowShip | null): DeskFlowNews {
  const what = titleByBranch(ship?.changes)(news.what);
  return what && what !== news.what ? { ...news, what: what.slice(0, 120) } : news;
}

/* Which branch each thread works on ------------------------------------------------------------------------------- */

/** A thread's branch as T3 Code's page of the thread says it (null: none), and when that was read. */
interface Kept {
  branch: string | null;
  at: number;
  ok: boolean;
}

/** Each T3 Code's threads' branches. A thread seldom moves to another branch: read again after half an hour. */
const BRANCHES = new Map<string, Map<string, Kept>>();
const BRANCH_KEEP_MS = 30 * 60_000;
const BRANCH_RETRY_MS = 5 * 60_000;
/** Threads read per page read at most, the newest first; the rest on the next reads. */
export const BRANCH_READS_MAX = 6;
const BRANCH_WAIT_MS = 3_000;

/**
 * The branch of each of these threads (newest first), from what is kept and from T3 Code's page of each thread not
 * read lately (at most `BRANCH_READS_MAX` a read, waited for at most 3 s; a slower answer is kept for the next read).
 * Threads no longer listed are let go.
 */
export async function threadBranches(
  connectionId: string,
  threadIds: readonly string[],
  read: (threadId: string) => Promise<string | null>,
  now: number,
): Promise<Map<string, string>> {
  const kept = BRANCHES.get(connectionId) ?? new Map<string, Kept>();
  for (const id of [...kept.keys()]) if (!threadIds.includes(id)) kept.delete(id);
  BRANCHES.set(connectionId, kept);
  const due = threadIds
    .filter((id) => {
      const k = kept.get(id);
      return !k || now - k.at >= (k.ok ? BRANCH_KEEP_MS : BRANCH_RETRY_MS);
    })
    .slice(0, BRANCH_READS_MAX);
  if (due.length) {
    // Marked before the answer, so a read still going isn't started again by the next page read.
    for (const id of due) kept.set(id, { branch: kept.get(id)?.branch ?? null, at: now, ok: false });
    const reads = due.map((id) =>
      read(id).then(
        (branch) => kept.set(id, { branch, at: now, ok: true }),
        () => undefined,
      ),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(reads),
      new Promise<void>((done) => {
        timer = setTimeout(done, BRANCH_WAIT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
  const out = new Map<string, string>();
  for (const id of threadIds) {
    const branch = kept.get(id)?.branch;
    if (branch) out.set(id, branch);
  }
  return out;
}

/** Forget every kept branch (tests). */
export function forgetThreadBranches(): void {
  BRANCHES.clear();
}
