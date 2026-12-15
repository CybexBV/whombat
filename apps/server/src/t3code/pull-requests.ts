/**
 * Pull requests of jobs handed to T3 Code that the thread didn't open itself (docs/decisions/t3code.md T3-47): an
 * automation's `open_pull_request` step opens the pull request from the branch its own T3 Code thread worked on, and it
 * becomes that job's, so the job shows Pull request, Checks and Merged as it does for one the thread opened. Written in
 * the step's own commit; whoever has the conversation open gets its hand-overs after it.
 */
import type { AutomationDefinition } from '@whombat/core';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { pullRequests, repos, t3WatchColumns, t3Watches } from '../db/schema/index';
import { linkPullRequest, progressOf } from './progress';

/** At most this many jobs take one pull request (the threads of a run that worked on its branch). */
const JOBS_MAX = 5;

/**
 * The watch's progress is still what it was read as: a write made from an older read would undo a newer change (a new
 * hand-over starting the job anew, a pull request linked to it).
 */
export const sameProgress = (progress: unknown) =>
  progress === null || progress === undefined
    ? isNull(t3Watches.progress)
    : sql`${t3Watches.progress} = ${JSON.stringify(progress)}::jsonb`;

/** Where an automation's run hands work over: its own conversation and the ones its agent steps name. */
function placesOf(run: { conversationId: string; definition: AutomationDefinition }): string[] {
  const named = run.definition.steps.flatMap((s) =>
    s.kind === 'dispatch_agent' && s.conversation !== 'run' ? [s.conversation] : [],
  );
  return [...new Set([run.conversationId, ...named])];
}

/**
 * Links the pull request an automation's step opened (or found open) in `repo` to the jobs of the T3 Code threads its
 * run handed work to on that pull request's branch: same places, handed over since the run began, the branch T3 Code
 * says the thread works on. A job with a pull request of its own keeps it. Returns the conversations whose hand-overs
 * changed (to send after the commit).
 */
export async function linkRunPullRequest(
  tx: Tx,
  run: {
    burrowId: string;
    conversationId: string;
    createdAt: Date;
    definition: AutomationDefinition;
  },
  pr: { repo: string; number: number },
  now: Date,
): Promise<string[]> {
  const [row] = await tx
    .select({ branch: pullRequests.branch, url: pullRequests.url })
    .from(pullRequests)
    .innerJoin(repos, eq(repos.id, pullRequests.repoId))
    .where(
      and(
        eq(pullRequests.burrowId, run.burrowId),
        eq(repos.fullName, pr.repo),
        eq(pullRequests.number, pr.number),
      ),
    );
  const branch = row?.branch.trim();
  if (!branch || !row?.url) return [];
  const jobs = await tx
    .select(t3WatchColumns)
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.burrowId, run.burrowId),
        inArray(t3Watches.conversationId, placesOf(run)),
        gte(t3Watches.armedAt, run.createdAt),
        // A council's and a checklist's threads show on their own cards, which link their own pull requests.
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
        sql`${t3Watches.progress}->>'branch' = ${branch}`,
      ),
    )
    .limit(JOBS_MAX)
    // Held until the step's commit: the watcher's next write of a job's progress then sees the link (`sameProgress`).
    .for('update');
  const changed = new Set<string>();
  for (const job of jobs) {
    const before = progressOf(job.progress);
    const after = linkPullRequest(before, { repo: pr.repo, number: pr.number, url: row.url }, now);
    if (after === before) continue;
    const linked = await tx
      .update(t3Watches)
      .set({ progress: after })
      .where(and(eq(t3Watches.connectionId, job.connectionId), eq(t3Watches.threadId, job.threadId)))
      .returning({ conversationId: t3Watches.conversationId });
    for (const l of linked) changed.add(l.conversationId);
  }
  return [...changed];
}

/** The branch Whombat's copy of a pull request is opened from (`owner:branch` for a fork's), or null when it has none. */
export async function mirroredPullRequestBranch(
  db: Db | Tx,
  burrowId: string,
  repo: string,
  number: number,
): Promise<string | null> {
  const [row] = await db
    .select({ branch: pullRequests.branch })
    .from(pullRequests)
    .innerJoin(repos, eq(repos.id, pullRequests.repoId))
    .where(
      and(
        eq(pullRequests.burrowId, burrowId),
        sql`lower(${repos.fullName}) = lower(${repo})`,
        eq(pullRequests.number, number),
      ),
    )
    .limit(1);
  return row?.branch.trim() || null;
}

/**
 * An open pull request in Whombat's copy opened from a branch (its own repository's, not a fork's), in that repository
 * when it is named: its repository, or null when there is none. The Projects place's guard holds a launch on that
 * branch against it.
 */
export async function openPullRequestFrom(
  db: Db | Tx,
  burrowId: string,
  branch: string,
  repo: string | null,
): Promise<{ repo: string } | null> {
  const [row] = await db
    .select({ repo: repos.fullName })
    .from(pullRequests)
    .innerJoin(repos, eq(repos.id, pullRequests.repoId))
    .where(
      and(
        eq(pullRequests.burrowId, burrowId),
        eq(pullRequests.state, 'open'),
        eq(pullRequests.branch, branch),
        repo ? sql`lower(${repos.fullName}) = lower(${repo})` : undefined,
      ),
    )
    .limit(1);
  return row ? { repo: row.repo } : null;
}

/**
 * The T3 Code threads Whombat watches that work on a branch, for the Projects place's guard: T3 Code's own word for each
 * thread's branch, in that repository when it is named. A link never counts (a pull request a watch lists, or its
 * job's linked one): any thread can link or watch any pull request.
 */
export async function threadsOnBranch(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
  branch: string,
  repo: string | null,
): Promise<string[]> {
  const rows = await db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.burrowId, burrowId),
        eq(t3Watches.connectionId, connectionId),
        sql`${t3Watches.progress}->>'branch' = ${branch}`,
        repo ? sql`lower(${t3Watches.repo}) = lower(${repo})` : undefined,
      ),
    )
    .limit(20);
  return [...new Set(rows.map((r) => r.threadId))];
}
