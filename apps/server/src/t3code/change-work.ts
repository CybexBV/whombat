/**
 * The threads Whombat handed work to on a repository, by what a change that landed is known by: the branch, the pull
 * requests and the merge its finish line found. The Projects place's numbers read them to tell a bug fix Whombat made
 * from other work (docs/decisions/projects-place.md).
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { t3Watches } from '../db/schema/index';
import { progressOf } from './progress';

export interface ThreadWorkRef {
  connectionId: string;
  threadId: string;
  /** The branch it worked on, as T3 Code said. */
  branch: string | null;
  /** Its pull requests on this repository, by number. */
  prNumbers: number[];
  /** The merge its finish line found on the default branch (a full commit id). */
  commit: string | null;
  /** The checklist task it is, when a checklist started it. */
  delegationTaskId: string | null;
}

/** The pull request numbers of links on one repository (`https://github.com/<repo>/pull/<n>`). */
function prNumbersOf(urls: readonly string[], repo: string): number[] {
  const out: number[] = [];
  const lower = repo.toLowerCase();
  for (const url of urls) {
    const m = /\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url);
    if (m?.[1]?.toLowerCase() === lower && m[2]) out.push(Number(m[2]));
  }
  return out;
}

/** Threads Whombat handed work to on `repo` since `since` (when they were last armed). */
export async function threadWorkOn(
  db: Db | Tx,
  burrowId: string,
  repo: string,
  since: Date,
): Promise<ThreadWorkRef[]> {
  const rows = await db
    .select({
      connectionId: t3Watches.connectionId,
      threadId: t3Watches.threadId,
      prs: t3Watches.prs,
      progress: t3Watches.progress,
      finish: t3Watches.finish,
      delegationTaskId: t3Watches.delegationTaskId,
    })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.burrowId, burrowId),
        sql`lower(${t3Watches.repo}) = ${repo.toLowerCase()}`,
        gte(t3Watches.armedAt, since),
      ),
    );
  return rows.map((r) => {
    const progress = progressOf(r.progress);
    const link = progress.pullRequest;
    const numbers = new Set(prNumbersOf(r.prs ?? [], repo));
    if (link && link.repo.toLowerCase() === repo.toLowerCase()) numbers.add(link.number);
    return {
      connectionId: r.connectionId,
      threadId: r.threadId,
      branch: progress.branch?.trim() || null,
      prNumbers: [...numbers],
      commit: r.finish?.commit ?? null,
      delegationTaskId: r.delegationTaskId,
    };
  });
}
