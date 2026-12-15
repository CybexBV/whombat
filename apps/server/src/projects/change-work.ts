/**
 * The commits Whombat's project steps of the bug-fix kind landed on a repository. The Projects place's numbers read them
 * to count such a change as a fix whatever its title says (docs/decisions/projects-place.md).
 */
import { and, eq, gte } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { projects } from '../db/schema/index';

/** The landed commits of bug-fix steps on `repo`, of projects that moved since `since`. */
export async function bugfixLandings(
  db: Db | Tx,
  burrowId: string,
  repo: string,
  since: Date,
): Promise<string[]> {
  const rows = await db
    .select({ repo: projects.repo, milestones: projects.milestones })
    .from(projects)
    .where(and(eq(projects.burrowId, burrowId), gte(projects.updatedAt, since)));
  const lower = repo.toLowerCase();
  const out: string[] = [];
  for (const p of rows)
    for (const m of p.milestones) {
      const on = (m.repo ?? p.repo)?.toLowerCase();
      if (on === lower && m.landedCommit && m.stages.includes('bugfix'))
        out.push(m.landedCommit.toLowerCase());
    }
  return out;
}
