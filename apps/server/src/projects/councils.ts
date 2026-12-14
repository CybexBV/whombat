/**
 * A project's councils (docs/decisions/projects.md): the roadmap names the big technical decisions each milestone puts
 * to a council, and approving it was the person's ask for them. In the project's own wake a council starts only as one
 * of those, for the milestone at work, not started before and within the day's two (a re-check after fixes is free);
 * it is then linked to its milestone,
 * and no council time-out ends it while the project runs. Outside projects a council is the person's word, as always.
 */
import { projectsOn } from '@whombat/core';
import { eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import { councilById, councilMembersByCouncilIds, councilStatusRows } from '../council/reads';
import type { Db, Tx } from '../db/client';
import { burrows, type ProjectMilestone, projects } from '../db/schema/index';
import { forbidden, notFound } from '../lib/errors';
import {
  AT_WORK,
  councilSittingCounts,
  councilWaitsForTomorrow,
  landingCommit,
  milestoneOf,
  milestoneT3ProjectId,
  spendDay,
} from './record';
import { workGoesOn } from './roadmap';
import { asWhombat, lockProject, saveMilestones, saveOne } from './save';
import { failStage } from './tries';

type Entry = ProjectMilestone['councils'][number];
export const needsClearance = (c: Entry) => Boolean(c.required || c.hold || c.reviewCommit);
export function councilFindings(m: ProjectMilestone): string {
  return m.councils
    .flatMap((c) => (c.hold ? [c.title, c.hold.condition, c.hold.findings ?? ''] : []))
    .join('\n')
    .trim();
}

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
  const rows = await councilStatusRows(db, ids);
  const unsat = new Set(rows.filter((r) => r.state !== 'active' && !r.lead).map((r) => r.id));
  return m.councils.filter((c) => !c.councilId || unsat.has(c.councilId));
}

/** The roadmap-named council a project's wake may start now, or why not. */
export async function projectCouncilFor(
  db: Db,
  input: {
    burrowId: string;
    projectId: string | null;
    title: string;
    at: string;
    review: boolean;
    /** The wake turn starting it: the step that wake was for comes first. */
    dispatchId?: string;
  },
): Promise<
  | {
      ok: true;
      projectId: string;
      stepId: string;
      question: string;
      review?: { commit: string; projectId: string; findings: string };
    }
  | { ok: false; message: string }
> {
  const [burrow] = await db
    .select({ software: burrows.software })
    .from(burrows)
    .where(eq(burrows.id, input.burrowId));
  const [project] = input.projectId
    ? await db.select().from(projects).where(eq(projects.id, input.projectId))
    : [];
  if (!project || project.burrowId !== input.burrowId || project.state !== 'running' || !projectsOn(burrow))
    return { ok: false, message: 'A project’s wake starts a council only while its project runs.' };
  // Two steps can be at work at once: the council is the one a step at work still has to sit, by its title. When two
  // name the same title, one ready for its council comes first, the step this wake was for first among those.
  const named: Entry[] = [];
  const matches: { m: ProjectMilestone; entry: Entry; rank: number }[] = [];
  for (const x of project.milestones.filter((y) => AT_WORK.includes(y.state))) {
    const free = await stillToSit(db, x);
    named.push(...free);
    const found = free.find((c) => same(c.title, input.title));
    if (!found) continue;
    const woken =
      !!input.dispatchId &&
      Object.entries(x.handoffs).some(([k, v]) => k.startsWith('woke:') && v === input.dispatchId);
    const ready = !needsClearance(found) || !!landingCommit(x);
    matches.push({ m: x, entry: found, rank: (ready ? 0 : 2) + (woken ? 0 : 1) });
  }
  const best = matches.sort((a, b) => a.rank - b.rank)[0];
  const m = best?.m;
  const entry = best?.entry;
  if (!m || !entry)
    return {
      ok: false,
      message: named.length
        ? `Here a council starts only as one the roadmap names for a step at work, by its title: ${named.map((c) => `“${c.title}”`).join(', ')}.`
        : 'No step at work names a council still to sit: none starts here.',
    };
  if (councilWaitsForTomorrow(project, entry, input.at))
    return { ok: false, message: 'This project sat its two councils today: this one waits for tomorrow.' };
  const linked = { ok: true as const, projectId: project.id, stepId: m.stepId, question: entry.question };
  if (!needsClearance(entry) && !(entry.required === undefined && input.review)) return linked;
  const commit = landingCommit(m);
  const projectId = milestoneT3ProjectId(project, m);
  if (!commit || !projectId)
    return { ok: false, message: 'The council reviews the final commit once its stage checks pass.' };
  return { ...linked, review: { commit, projectId, findings: councilFindings(m) } };
}

/**
 * Links a council to the roadmap's entry it is and counts it in the day's two, in the commit that starts it: false
 * when the project doesn't run now, projects are off, the entry was taken or the day's two were sat.
 */
export async function linkCouncil(
  tx: Tx,
  ctx: ApplyContext,
  input: {
    projectId: string;
    stepId: string;
    title: string;
    question: string;
    councilId: string;
    reviewCommit?: string;
  },
): Promise<boolean> {
  if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat runs a project.');
  const [project] = await tx.select().from(projects).where(eq(projects.id, input.projectId)).for('update');
  if (!project || project.burrowId !== ctx.burrow.id) throw notFound('Project');
  if (project.state !== 'running' || !projectsOn(ctx.burrow)) return false;
  // One council sits at a time in the project's thread: two starts at once find each other here, under the lock.
  const linked = project.milestones.flatMap((x) =>
    x.councils.flatMap((c) => (c.councilId && c.councilId !== input.councilId ? [c.councilId] : [])),
  );
  if ((await councilStatusRows(tx, linked)).some((r) => r.state === 'active')) return false;
  const m = milestoneOf(project, input.stepId);
  const free = m ? await stillToSit(tx, m) : [];
  const at =
    m?.councils.findIndex(
      (c) => free.includes(c) && same(c.title, input.title) && same(c.question, input.question),
    ) ?? -1;
  const entry = m?.councils[at];
  // A re-check of the same council after fixes is outside the day's councils.
  const day = entry && !councilSittingCounts(entry) ? undefined : spendDay(project, ctx.at, 'councils');
  if (!m || at < 0 || day === null) return false;
  if (
    !entry ||
    !AT_WORK.includes(m.state) ||
    (needsClearance(entry) && !input.reviewCommit) ||
    (input.reviewCommit && input.reviewCommit !== landingCommit(m))
  )
    return false;
  const councils = m.councils.map((c, i) =>
    i === at ? { ...c, councilId: input.councilId, reviewCommit: input.reviewCommit } : c,
  );
  const today = ctx.at.slice(0, 10);
  const milestones = project.milestones.map((x) => {
    if (x.stepId === m.stepId) return { ...m, councils, handoffs: { ...m.handoffs, councilCappedDay: null } };
    // The day's last council went to this step: one beside it at the gate for its own now waits for tomorrow.
    const next = x.state === 'gate' ? x.councils.find((c) => !c.councilId) : undefined;
    return day && next && councilWaitsForTomorrow({ day }, next, ctx.at)
      ? { ...x, handoffs: { ...x.handoffs, councilCappedDay: today } }
      : x;
  });
  await saveMilestones(tx, ctx, project, milestones, day ? { day } : {});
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

type Barrier = { kind: 'wait' | 'repeat' | 'fix'; index: number; findings?: string };

/** Review rows are authoritative even if the lead's summary says everything passed. */
export async function councilBarrier(
  db: Db | Tx,
  m: ProjectMilestone,
  commit: string,
): Promise<Barrier | null> {
  for (const [index, c] of m.councils.entries()) {
    if (!c.councilId) return { kind: 'wait', index };
    const row = await councilById(db, c.councilId);
    if (row?.state === 'active') return { kind: 'wait', index };
    if (!row?.builderThreadId) return { kind: 'repeat', index };
    // An older review has no binding to a revision. Preserve explicit dissent and ask again on this commit.
    const legacy = c.required === undefined && row.kind === 'review';
    if (!needsClearance(c) && !legacy) continue;
    const members = (await councilMembersByCouncilIds(db, [row.id])).filter((x) => x.role === 'member');
    const findings = members
      .filter((x) => x.verdict === 'changes')
      .map((x) => x.answer ?? x.label)
      .join('\n');
    if (legacy && !needsClearance(c) && !findings) continue;
    if (
      c.hold?.commit === commit ||
      (c.hold && !c.hold.commit) ||
      (findings && (!c.reviewCommit || c.reviewCommit === commit))
    )
      return { kind: 'fix', index, findings };
    if (
      c.reviewCommit !== commit ||
      row.state !== 'done' ||
      row.kind !== 'review' ||
      members.length < 2 ||
      members.some((x) => x.state !== 'done' || x.verdict !== 'agree') ||
      !row.seats.every((_, i) => members.some((x) => x.position === i))
    )
      return { kind: 'repeat', index };
  }
  return null;
}

/** Re-read under the project lock. Only an order that hasn't gone out can be sent back. */
export const resolveCouncil = defineCommand({
  name: 'project.council_check',
  schema: z.object({ projectId: z.string(), stepId: z.string() }),
  async apply(tx, ctx, input) {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = structuredClone(milestoneOf(project, input.stepId));
    const commit = m && landingCommit(m);
    if (!m || !commit || project.state !== 'running' || !workGoesOn(project, m)) return { changed: false };
    const barrier = await councilBarrier(tx, m, commit);
    if (!barrier || barrier.kind === 'wait') return { changed: false };
    const c = m.councils[barrier.index];
    if (!c) return { changed: false };
    m.approvedCommit = null;
    m.state = 'gate';
    m.handoffs.ready = commit;
    m.handoffs.landTold = null;
    m.handoffs.landingHeldBy = null;
    if (barrier.kind === 'fix') {
      c.reviewCommit = commit;
      c.hold = {
        commit,
        condition: c.hold?.condition ?? c.question,
        findings: [...new Set([c.hold?.findings, barrier.findings].filter(Boolean))].join('\n'),
      };
      m.handoffs.ready = null;
      await failStage(tx, ctx, project, m, 'council', councilFindings(m));
    } else {
      c.councilId = null;
      c.round = (c.round ?? 0) + 1;
      if (councilWaitsForTomorrow(project, c, ctx.at)) m.handoffs.councilCappedDay = ctx.at.slice(0, 10);
      await saveOne(tx, ctx, project, m);
    }
    return { changed: true };
  },
});
