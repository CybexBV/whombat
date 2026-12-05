/**
 * A project's councils (docs/decisions/projects.md): the roadmap names the big technical decisions each milestone puts
 * to a council, and approving it was the person's ask for them. In the project's own wake a council starts only as one
 * of those, for the milestone at work, not started before and within the day's two; it is then linked to its milestone,
 * and no council time-out ends it while the project runs. Outside projects a council is the person's word, as always.
 */
import { projectsOn } from '@whombat/core';
import { eq, inArray, isNull } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { burrows, councils, type ProjectMilestone, projects } from '../db/schema/index';
import { forbidden, notFound } from '../lib/errors';
import { AT_WORK, DAY_CAPS, dayOf, milestoneOf, spendDay } from './record';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The milestone's councils still to sit: not started yet, or started but ended before its lead ever ran (it decided
 * nothing, so it may start again).
 */
async function stillToSit(
  db: Db | Tx,
  m: Pick<ProjectMilestone, 'councils'>,
): Promise<ProjectMilestone['councils']> {
  const ids = m.councils.flatMap((c) => (c.councilId ? [c.councilId] : []));
  const rows = ids.length
    ? await db
        .select({ id: councils.id, state: councils.state, lead: councils.builderThreadId })
        .from(councils)
        .where(inArray(councils.id, ids))
    : [];
  const unsat = new Set(rows.filter((r) => r.state !== 'active' && !r.lead).map((r) => r.id));
  return m.councils.filter((c) => !c.councilId || unsat.has(c.councilId));
}

/** The roadmap-named council a project's wake may start now, or why not. */
export async function projectCouncilFor(
  db: Db,
  input: { burrowId: string; projectId: string | null; title: string; at: string },
): Promise<
  { ok: true; projectId: string; stepId: string; question: string } | { ok: false; message: string }
> {
  const [burrow] = await db
    .select({ projects: burrows.projects })
    .from(burrows)
    .where(eq(burrows.id, input.burrowId));
  const [project] = input.projectId
    ? await db.select().from(projects).where(eq(projects.id, input.projectId))
    : [];
  if (!project || project.burrowId !== input.burrowId || project.state !== 'running' || !projectsOn(burrow))
    return { ok: false, message: 'A project’s wake starts a council only while its project runs.' };
  const m = project.milestones.find((x) => AT_WORK.includes(x.state));
  const named = m ? await stillToSit(db, m) : [];
  const entry = named.find((c) => same(c.title, input.title));
  if (!m || !entry)
    return {
      ok: false,
      message: named.length
        ? `Here a council starts only as one the roadmap names for the step at work, by its title: ${named.map((c) => `“${c.title}”`).join(', ')}.`
        : 'The step at work names no council still to sit: none starts here.',
    };
  if (dayOf(project, input.at).councils >= DAY_CAPS.councils)
    return { ok: false, message: 'This project sat its two councils today: this one waits for tomorrow.' };
  return { ok: true, projectId: project.id, stepId: m.stepId, question: entry.question };
}

/**
 * Links a council to the roadmap's entry it is and counts it in the day's two, in the commit that starts it: false
 * when the project doesn't run now, projects are off, the entry was taken or the day's two were sat.
 */
export async function linkCouncil(
  tx: Tx,
  ctx: ApplyContext,
  input: { projectId: string; stepId: string; title: string; question: string; councilId: string },
): Promise<boolean> {
  if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat runs a project.');
  const [project] = await tx.select().from(projects).where(eq(projects.id, input.projectId)).for('update');
  if (!project || project.burrowId !== ctx.burrow.id) throw notFound('Project');
  if (project.state !== 'running' || !projectsOn(ctx.burrow)) return false;
  const m = milestoneOf(project, input.stepId);
  const free = m ? await stillToSit(tx, m) : [];
  const at =
    m?.councils.findIndex(
      (c) => free.includes(c) && same(c.title, input.title) && same(c.question, input.question),
    ) ?? -1;
  const day = spendDay(project, ctx.at, 'councils');
  if (!m || at < 0 || !day) return false;
  const councils = m.councils.map((c, i) => (i === at ? { ...c, councilId: input.councilId } : c));
  const milestones = project.milestones.map((x) => (x.stepId === m.stepId ? { ...m, councils } : x));
  await tx.update(projects).set({ milestones, day, updatedAt: ctx.now }).where(eq(projects.id, project.id));
  return true;
}

/** The councils linked to a project that hasn't ended: no council time-out applies to them. */
export async function projectCouncilIds(db: Db): Promise<string[]> {
  const rows = await db
    .select({ milestones: projects.milestones })
    .from(projects)
    .where(isNull(projects.endedAt));
  return rows.flatMap((r) =>
    r.milestones.flatMap((m) => m.councils.flatMap((c) => (c.councilId ? [c.councilId] : []))),
  );
}

/**
 * Whether a milestone still waits on a council the roadmap named for it (not sat yet, or still at work): it doesn't
 * land before the decision it asked for is made.
 */
export async function councilsPending(db: Db, m: Pick<ProjectMilestone, 'councils'>): Promise<boolean> {
  if ((await stillToSit(db, m)).length) return true;
  const ids = m.councils.flatMap((c) => (c.councilId ? [c.councilId] : []));
  if (!ids.length) return false;
  const rows = await db.select({ state: councils.state }).from(councils).where(inArray(councils.id, ids));
  // Each sat to the end (done, or stopped by the person): one Whombat can't find is no decision.
  return rows.length < ids.length || rows.some((r) => r.state === 'active');
}
