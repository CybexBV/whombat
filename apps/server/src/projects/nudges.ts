/**
 * Whether a project waits for its person, and the nudges they had to give it (docs/decisions/projects.md): a message of
 * theirs in a running project's thread that Whombat didn't wait for. Its own module: the message commands use it.
 */
import { projectsOn } from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import { type ProjectRow, projects } from '../db/schema/index';

/** Whether the project waits for the person: a Go ahead, or questions they were sent and haven't answered. Pure. */
export function waitsOnPerson(project: Pick<ProjectRow, 'ask' | 'questions'>): boolean {
  return !!project.ask || project.questions.some((q) => q.bundle !== null && q.answer === null);
}

/**
 * Counts a nudge: a message of the person in a running project's thread that isn't an answer Whombat waits for (a
 * bundle's questions, a Go ahead's talk) and isn't the interview. The goal is that none are needed.
 */
export async function countNudge(
  tx: Tx,
  ctx: ApplyContext,
  conversationId: string,
  threadRootId: string,
): Promise<void> {
  // Switched off, projects are paused all together: nothing of them counts.
  if (ctx.actor.kind !== 'person' || !projectsOn(ctx.burrow)) return;
  const [project] = await tx
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, ctx.burrow.id),
        eq(projects.conversationId, conversationId),
        eq(projects.threadRootId, threadRootId),
        eq(projects.personId, ctx.actor.id),
        inArray(projects.state, ['running', 'paused']),
      ),
    )
    .limit(1);
  if (!project || waitsOnPerson(project) || project.state === 'paused') return;
  await tx
    .update(projects)
    .set({ nudges: sql`${projects.nudges} + 1` })
    .where(eq(projects.id, project.id));
}
