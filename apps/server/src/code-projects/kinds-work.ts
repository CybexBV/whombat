/**
 * Whether the Whombat work that made a change was a bug fix (docs/decisions/projects-place.md): a project step of that
 * kind that landed it, or a thread Whombat handed bug-fix work to (a hand-over or a checklist task) whose branch, pull
 * request or merge it is. Other kinds of work don't decide: the change's labels and title say then, else Dusty reads it.
 */
import type { WorkKind } from '@whombat/core';
import { and, eq, or } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { codeProjectThreads } from '../db/schema/index';
import { taskWorkKinds } from '../delegate/work-kinds';
import { bugfixLandings } from '../projects/change-work';
import { threadWorkOn } from '../t3code/change-work';

/** What a change is known by. */
export interface ChangeClues {
  sha: string;
  /** The branch it brought in. */
  branch: string | null;
  prNumber: number | null;
}

/** Work started this long before the week can still land in it. */
const WORK_BEFORE_MS = 14 * 86_400_000;

const sameCommit = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
};

/** The kind of work Whombat started each thread for, as the Projects place recorded it at its launch. */
async function recordedKinds(
  db: Db | Tx,
  refs: readonly { connectionId: string; threadId: string }[],
): Promise<Map<string, WorkKind>> {
  if (!refs.length) return new Map();
  const rows = await db
    .select({
      connectionId: codeProjectThreads.connectionId,
      threadId: codeProjectThreads.threadId,
      workKind: codeProjectThreads.workKind,
    })
    .from(codeProjectThreads)
    .where(
      or(
        ...refs.map((r) =>
          and(
            eq(codeProjectThreads.connectionId, r.connectionId),
            eq(codeProjectThreads.threadId, r.threadId),
          ),
        ),
      ),
    );
  return new Map(
    rows.flatMap((r) => (r.workKind ? [[`${r.connectionId}\u0000${r.threadId}`, r.workKind] as const] : [])),
  );
}

/** The shas of the changes the Whombat work behind them says are bug fixes. */
export async function bugfixChanges(
  db: Db | Tx,
  burrowId: string,
  repo: string,
  since: Date,
  changes: readonly ChangeClues[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!changes.length) return out;
  const from = new Date(since.getTime() - WORK_BEFORE_MS);
  const [landings, threads] = await Promise.all([
    bugfixLandings(db, burrowId, repo, from),
    threadWorkOn(db, burrowId, repo, from),
  ]);
  for (const c of changes) if (landings.some((l) => sameCommit(l, c.sha))) out.add(c.sha);
  const matched = new Map<string, typeof threads>();
  for (const c of changes) {
    if (out.has(c.sha)) continue;
    const by = threads.filter(
      (t) =>
        (t.commit && sameCommit(t.commit, c.sha)) ||
        (c.branch && t.branch === c.branch) ||
        (c.prNumber !== null && t.prNumbers.includes(c.prNumber)),
    );
    if (by.length) matched.set(c.sha, by);
  }
  if (!matched.size) return out;
  const all = [...matched.values()].flat();
  const [tasks, recorded] = await Promise.all([
    taskWorkKinds(
      db,
      all.flatMap((t) => (t.delegationTaskId ? [t.delegationTaskId] : [])),
    ),
    recordedKinds(db, all),
  ]);
  for (const [sha, by] of matched)
    if (
      by.some(
        (t) =>
          (t.delegationTaskId ? tasks.get(t.delegationTaskId) : undefined) === 'bugfix' ||
          recorded.get(`${t.connectionId}\u0000${t.threadId}`) === 'bugfix',
      )
    )
      out.add(sha);
  return out;
}
