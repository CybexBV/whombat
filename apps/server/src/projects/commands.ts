/**
 * A project's writes (docs/decisions/projects.md), each one commit through the pipeline, signed as the agent (Whombat
 * acting for the project) unless it is the person's own. The record is the only place a milestone's state comes from.
 */
import { newId, PROJECT_FIELD_MAX, ProjectRoadmapInput, projectsOn } from '@whombat/core';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { makePlan } from '../commands/plans';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  catalogConnections,
  PROJECT_STAGES,
  type ProjectAsk,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectState,
  projectLaunches,
  projects,
} from '../db/schema/index';
import { lockPlanRow, type StoredStep } from '../domain/plans';
import { thePerson } from '../domain/the-person';
import { wakeQuietly } from '../domain/wake';
import { ApiError, conflict, forbidden, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadPrincipalRow } from '../read/principals';
import {
  MAX_TRIES,
  milestoneOf,
  newMilestone,
  PROJECT_ENDED,
  projectRequestId,
  spendDay,
  triesOf,
} from './record';
import {
  missingOf,
  orderedStages,
  roadmapApproved,
  roadmapFingerprint,
  roadmapStep,
  syncPlan,
} from './roadmap';
import { PAUSE_NOTICE, tellBundle, tellProject } from './tell';

const Id = z.string().min(1).max(64);
const ThreadId = z.string().min(1).max(300);
const Stage = z.enum(PROJECT_STAGES);

/** Only Whombat (the agent's signature) runs a project's own bookkeeping. */
function asWhombat(ctx: ApplyContext): void {
  if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat runs a project.');
}

async function lockProject(tx: Tx, ctx: ApplyContext, id: string): Promise<ProjectRow> {
  const [row] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.burrowId, ctx.burrow.id)))
    .for('update');
  if (!row) throw notFound('Project');
  return row;
}

export const isEnded = (p: Pick<ProjectRow, 'state'>) =>
  (PROJECT_ENDED as readonly string[]).includes(p.state);

/** A milestone changed in place; unknown steps are refused. Pure. */
export function withMilestone(
  project: Pick<ProjectRow, 'milestones'>,
  stepId: string,
  change: (m: ProjectMilestone) => ProjectMilestone,
): ProjectMilestone[] {
  let found = false;
  const next = project.milestones.map((m) => {
    if (m.stepId !== stepId) return m;
    found = true;
    return change(m);
  });
  if (!found) throw notFound('Milestone');
  return next;
}

/** Starts a project in a thread of the person's Chat: its interview comes first. */
export const createProject = defineCommand({
  name: 'project.create',
  schema: z.object({
    title: z.string().trim().min(1).max(160),
    conversationId: Id,
    threadRootId: Id.nullable(),
    connectionId: Id.optional(),
  }),
  async apply(tx, ctx, input): Promise<{ projectId: string }> {
    asWhombat(ctx);
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Conversation');
    const person = await thePerson(tx, ctx.burrow.id);
    if (!person) throw conflict('This Whombat has nobody to run a project for.');
    const id = newId('project');
    await tx.insert(projects).values({
      id,
      burrowId: ctx.burrow.id,
      title: input.title,
      conversationId: conversation.id,
      threadRootId: input.threadRootId,
      agentId: ctx.actor.id,
      personId: person.id,
      connectionId: input.connectionId ?? null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    return { projectId: id };
  },
});

/** What the launch's commit said to do. */
export type LaunchVerdict =
  | { status: 'send'; requestId: string; call: Record<string, unknown> }
  | { status: 'started'; requestId: string; threadId: string }
  | { status: 'lost' | 'refused' | 'ended' | 'paused'; requestId: string }
  /** Today's launches are used up: it goes out tomorrow. */
  | { status: 'capped'; requestId: string };

/**
 * Writes a launch before it goes out, or says what became of it: `send` (call T3 Code with this id: a first try, or
 * the same id again on the same sign-in, which T3 Code answers with the thread it already started), `started`
 * (it has its thread), `lost` (sent on a sign-in T3 Code no longer has: the project pauses, nothing is sent again).
 * One lead at a time per project: a second one is refused.
 */
export const launchSent = defineCommand({
  name: 'project.launch_sent',
  schema: z.object({
    projectId: Id,
    milestoneId: Id,
    stage: Stage,
    attempt: z.number().int().min(1).max(1000),
    kind: z.enum(['lead', 'review']),
    /** The call to T3 Code (without its `clientRequestId`, which comes from the record). */
    call: z.record(z.string(), z.unknown()),
  }),
  async apply(tx, ctx, input): Promise<LaunchVerdict> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const requestId = projectRequestId(input);
    const [existing] = await tx
      .select()
      .from(projectLaunches)
      .where(eq(projectLaunches.requestId, requestId))
      .for('update');
    if (existing) {
      if (existing.state === 'started' && existing.threadId)
        return { status: 'started', requestId, threadId: existing.threadId };
      if (existing.state !== 'sent')
        return { status: existing.state as 'lost' | 'refused' | 'ended', requestId };
    }
    // Projects switched off is the pause of them all.
    if (project.state === 'paused' || isEnded(project) || !projectsOn(ctx.burrow))
      return { status: 'paused', requestId };
    if (!project.connectionId) throw conflict('This project has no T3 Code connection.');
    const [connection] = await tx
      .select({ status: catalogConnections.status, credentialVersion: catalogConnections.credentialVersion })
      .from(catalogConnections)
      .where(eq(catalogConnections.id, project.connectionId));
    if (!connection) throw notFound('Connection');
    if (existing) {
      // The same call again, as it first went out: the brief written then, not one made now.
      if (existing.credentialVersion === connection.credentialVersion)
        return { status: 'send', requestId, call: existing.call };
      // T3 Code knows the id only within the sign-in it was sent on: it can't be found again, and sending it blind
      // could start the work twice. The project waits for the person.
      await tx
        .update(projectLaunches)
        .set({ state: 'lost', endedAt: ctx.now })
        .where(eq(projectLaunches.requestId, requestId));
      await pause(tx, ctx, project, 'launch_lost');
      return { status: 'lost', requestId };
    }
    if (input.kind === 'lead') {
      const [other] = await tx
        .select({ requestId: projectLaunches.requestId })
        .from(projectLaunches)
        .where(
          and(
            eq(projectLaunches.projectId, project.id),
            eq(projectLaunches.kind, 'lead'),
            inArray(projectLaunches.state, ['sent', 'started']),
            ne(projectLaunches.requestId, requestId),
          ),
        )
        .limit(1);
      if (other) throw conflict('second_lead');
    }
    const day = spendDay(project, ctx.at, 'launches');
    if (!day) return { status: 'capped', requestId };
    await tx.update(projects).set({ day }).where(eq(projects.id, project.id));
    const call = { ...input.call, clientRequestId: requestId };
    await tx.insert(projectLaunches).values({
      requestId,
      call,
      burrowId: ctx.burrow.id,
      projectId: project.id,
      milestoneId: input.milestoneId,
      stage: input.stage,
      attempt: input.attempt,
      kind: input.kind,
      connectionId: project.connectionId,
      credentialVersion: connection.credentialVersion,
      sentAt: ctx.now,
    });
    return { status: 'send', requestId, call };
  },
});

/** T3 Code's answer to a launch: the thread it started (kept as soon as it is known), or that it refused. */
export const launchAnswered = defineCommand({
  name: 'project.launch_answered',
  schema: z.object({ requestId: z.string().min(1).max(120), threadId: ThreadId.nullable() }),
  async apply(tx, ctx, input): Promise<{ state: string }> {
    asWhombat(ctx);
    const [row] = await tx
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.requestId, input.requestId), eq(projectLaunches.burrowId, ctx.burrow.id)))
      .for('update');
    if (!row) throw notFound('Launch');
    if (row.state !== 'sent') return { state: row.state };
    const state = input.threadId ? 'started' : 'refused';
    await tx
      .update(projectLaunches)
      .set({
        state,
        threadId: input.threadId,
        answeredAt: ctx.now,
        ...(input.threadId ? {} : { endedAt: ctx.now }),
      })
      .where(eq(projectLaunches.requestId, row.requestId));
    return { state };
  },
});

/** The project is done with a launch's thread (its stage moved on): another lead may start. */
export const launchEnded = defineCommand({
  name: 'project.launch_ended',
  schema: z.object({ requestId: z.string().min(1).max(120) }),
  async apply(tx, ctx, input): Promise<{ ended: boolean }> {
    asWhombat(ctx);
    const rows = await tx
      .update(projectLaunches)
      .set({ state: 'ended', endedAt: ctx.now })
      .where(
        and(
          eq(projectLaunches.requestId, input.requestId),
          eq(projectLaunches.burrowId, ctx.burrow.id),
          eq(projectLaunches.state, 'started'),
        ),
      )
      .returning({ requestId: projectLaunches.requestId });
    return { ended: rows.length > 0 };
  },
});

/**
 * Pauses a project (kept as it is, nothing starts); a second pause keeps the first reason. The person is told why in
 * the project's thread, unless they paused it themselves.
 */
async function pause(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  why: string,
  stepId?: string | null,
): Promise<boolean> {
  if (project.state === 'paused' || isEnded(project)) return false;
  await tx
    .update(projects)
    .set({ state: 'paused', pausedWhy: why, pausedFrom: project.state, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
  const notice = PAUSE_NOTICE[why];
  if (notice && ctx.actor.kind === 'agent') await tellProject(ctx, project, notice, stepId);
  return true;
}

export const pauseProject = defineCommand({
  name: 'project.pause',
  schema: z.object({ projectId: Id, why: z.string().min(1).max(40) }),
  async apply(tx, ctx, input): Promise<{ paused: boolean }> {
    const project = await lockProject(tx, ctx, input.projectId);
    if (ctx.actor.kind === 'person' && ctx.actor.id !== project.personId)
      throw forbidden('Only the person the project is for pauses it.');
    return { paused: await pause(tx, ctx, project, input.why) };
  },
});

/** Lets a paused project go on from where it was. */
export const resumeProject = defineCommand({
  name: 'project.resume',
  schema: z.object({ projectId: Id }),
  async apply(tx, ctx, input): Promise<{ resumed: boolean }> {
    const project = await lockProject(tx, ctx, input.projectId);
    if (ctx.actor.kind === 'person' && ctx.actor.id !== project.personId)
      throw forbidden('Only the person the project is for lets it go on.');
    if (project.state !== 'paused') return { resumed: false };
    const back: ProjectState = project.pausedFrom ?? 'interview';
    await tx
      .update(projects)
      .set({ state: back, pausedWhy: null, pausedFrom: null, updatedAt: ctx.now })
      .where(eq(projects.id, project.id));
    return { resumed: true };
  },
});

/** Where Whombat found a milestone's commit: on the default branch, and running on this box. */
export const milestoneFollowed = defineCommand({
  name: 'project.milestone_followed',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    landedCommit: z.string().min(7).max(64).nullable().optional(),
    landedAt: z.string().nullable().optional(),
    inBetaAt: z.string().nullable().optional(),
    runtime: z.boolean().nullable().optional(),
  }),
  async apply(tx, ctx, input): Promise<{ milestone: ProjectMilestone | null }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    let result: ProjectMilestone | null = null;
    const milestones = withMilestone(project, input.stepId, (m) => {
      const next: ProjectMilestone = { ...m, checkedAt: ctx.at };
      if (input.landedCommit !== undefined) next.landedCommit = input.landedCommit;
      if (input.landedAt !== undefined) next.landedAt = input.landedAt;
      if (input.inBetaAt !== undefined) next.inBetaAt = input.inBetaAt;
      if (input.runtime !== undefined) next.runtime = input.runtime;
      if (next.inBetaAt && next.state === 'landed') next.state = 'in_beta';
      result = next;
      return next;
    });
    await tx.update(projects).set({ milestones, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    return { milestone: result };
  },
});

/* The interview and the roadmap ------------------------------------------------------------------ */

const Field = z.string().trim().min(1).max(PROJECT_FIELD_MAX);

/** Keeps what the interview found (and where the work happens, once known). */
export const writeBrief = defineCommand({
  name: 'project.brief',
  schema: z.object({
    projectId: Id,
    brief: z.object({
      goal: Field.optional(),
      audience: Field.optional(),
      outOfScope: Field.optional(),
      constraints: Field.optional(),
      design: Field.optional(),
      success: Field.optional(),
    }),
    place: z
      .object({ connectionId: Id, t3ProjectId: z.string().min(1).max(300), repo: z.string().min(3).max(200) })
      .optional(),
  }),
  async apply(tx, ctx, input): Promise<{ missing: string[] }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const brief = { ...project.brief, ...input.brief };
    const place = input.place
      ? {
          connectionId: input.place.connectionId,
          t3ProjectId: input.place.t3ProjectId,
          repo: input.place.repo,
        }
      : {};
    await tx
      .update(projects)
      .set({ brief, ...place, updatedAt: ctx.now })
      .where(eq(projects.id, project.id));
    return { missing: missingOf({ ...project, ...place, brief }) };
  },
});

/**
 * Drafts the roadmap as the project's plan, or redrafts it: steps keep their place (a started milestone keeps its
 * record), new ones are added, ones left out are cancelled. Refused while the brief misses anything. The roadmap then
 * waits for the person's Go ahead; a redraft after an approval needs a new one before anything more starts.
 */
export const draftRoadmap = defineCommand({
  name: 'project.roadmap',
  schema: ProjectRoadmapInput,
  async apply(tx, ctx, input): Promise<{ planId: string }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const missing = missingOf(project);
    if (missing.length) throw new ApiError('conflict', 'missing', { details: { missing } });
    let plan = project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
    if (!plan) {
      const conversation = await loadConversationRow(tx, project.conversationId);
      if (!conversation) throw notFound('Conversation');
      const made = await makePlan(ctx, conversation, {
        conversationId: conversation.id,
        title: project.title,
        steps: [],
        canvas: false,
        ...(project.threadRootId ? { sourceMessageId: project.threadRootId } : {}),
      });
      await tx.update(projects).set({ planId: made.planId }).where(eq(projects.id, project.id));
      plan = await lockPlanRow(tx, ctx.burrow.id, made.planId);
      if (!plan) throw notFound('Plan');
    }
    // Steps by place: a milestone keeps its step (and its record) when the redraft keeps its place.
    const steps: StoredStep[] = [];
    const milestones: ProjectMilestone[] = [];
    input.milestones.forEach((m, i) => {
      const old = plan.steps[i];
      const step = old ? { ...old, title: m.title } : roadmapStep(newId('step'), m.title, ctx.at);
      steps.push(step);
      const kept = old ? project.milestones.find((x) => x.stepId === old.id) : undefined;
      const started = kept && kept.state !== 'queued';
      milestones.push(
        newMilestone({
          ...(kept ?? {}),
          stepId: step.id,
          stages: started && kept ? kept.stages : orderedStages(m.stages),
          doneCheck: m.doneCheck,
          dependsOn: i > 0 ? (steps[i - 1]?.id ?? null) : null,
          uses: m.uses ?? null,
          sensitive: m.sensitive ?? [],
          check: m.check ?? null,
          councils: (m.councils ?? []).map((c) => ({
            title: c.title,
            question: c.question,
            councilId: kept?.councils.find((k) => k.title === c.title)?.councilId ?? null,
          })),
        }),
      );
    });
    // Steps the redraft leaves out: cancelled, kept for history.
    for (const old of plan.steps.slice(input.milestones.length))
      steps.push({ ...old, state: 'cancelled', stateLabel: 'Cancelled' });
    const sensitive = [...new Set([...project.sensitive, ...(input.sensitive ?? [])])];
    const titles = new Map(steps.map((s) => [s.id, s.title]));
    const fingerprint = roadmapFingerprint(milestones, titles, sensitive);
    const approved = !!project.approval && project.approval.fingerprint === fingerprint;
    const first = milestones.find((m) => m.state !== 'done' && m.state !== 'in_beta') ?? milestones[0];
    const ask: ProjectAsk | null =
      approved || !first
        ? project.ask
        : { kind: 'roadmap', stepId: first.stepId, fingerprint, commit: null, at: ctx.at };
    const state: ProjectState =
      project.state === 'paused' ? 'paused' : approved && project.state === 'running' ? 'running' : 'roadmap';
    const next = { ...project, milestones, ask, fingerprint, sensitive, state };
    await tx
      .update(projects)
      .set({ milestones, ask, fingerprint, sensitive, state, updatedAt: ctx.now })
      .where(eq(projects.id, project.id));
    await syncPlan(ctx, plan, next, steps);
    return { planId: plan.id };
  },
});

/* Running milestones, and the brakes on landing ------------------------------------------------- */

/** Saves a project's milestones (and more) and shows them on its plan. */
async function saveMilestones(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  given: ProjectMilestone[],
  more: Partial<typeof projects.$inferInsert> = {},
): Promise<ProjectRow> {
  // A milestone that changed had a job event now: what a stall is measured from.
  const before = new Map(project.milestones.map((m) => [m.stepId, JSON.stringify(m)]));
  const milestones = given.map((m) =>
    before.get(m.stepId) === JSON.stringify(m) ? m : { ...m, handoffs: { ...m.handoffs, eventAt: ctx.at } },
  );
  const next = { ...project, ...more, milestones } as ProjectRow;
  await tx
    .update(projects)
    .set({ ...more, milestones, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
  const plan = project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
  if (plan) await syncPlan(ctx, plan, next);
  return next;
}

/** Ends the lead launches of a milestone still sent or started: its thread is done with. */
async function endLeads(tx: Tx, ctx: ApplyContext, projectId: string, stepId: string): Promise<void> {
  await tx
    .update(projectLaunches)
    .set({ state: 'ended', endedAt: ctx.now })
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.milestoneId, stepId),
        eq(projectLaunches.kind, 'lead'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
}

/** States in which a milestone is at work: one at a time. */
const AT_WORK: readonly string[] = ['running', 'gate', 'landing'];
/** States after which the next milestone may start. */
const LANDED: readonly string[] = ['landed', 'in_beta', 'done'];

/** The milestone that may start now: the first queued one whose milestone before it landed. Pure. */
export function nextMilestone(project: Pick<ProjectRow, 'milestones'>): ProjectMilestone | null {
  if (project.milestones.some((m) => AT_WORK.includes(m.state))) return null;
  const m = project.milestones.find((x) => x.state === 'queued');
  if (!m) return null;
  const before = m.dependsOn ? milestoneOf(project, m.dependsOn) : null;
  return !before || LANDED.includes(before.state) ? m : null;
}

/** A failed try: counted on the stage; the third stops the milestone and pauses the project for the person. */
async function failTry(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<'retry' | 'stopped'> {
  await endLeads(tx, ctx, project.id, m.stepId);
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  const fails = { ...m.fails, [stage]: (m.fails[stage] ?? 0) + 1 };
  const stopped = triesOf({ fails }) >= MAX_TRIES;
  const next: ProjectMilestone = {
    ...m,
    fails,
    state: stopped ? 'failed' : 'running',
    approvedCommit: null,
    handoffs: {
      ...m.handoffs,
      attempt: triesOf({ fails }) + 1,
      ready: null,
      landTold: null,
      landedReport: null,
    },
  };
  const saved = await saveMilestones(
    tx,
    ctx,
    project,
    project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
  );
  if (stopped) await pause(tx, ctx, saved, 'tries', m.stepId);
  return stopped ? 'stopped' : 'retry';
}

/**
 * Starts the next milestone, once the person's approval covers the roadmap as it is, projects are on, the project
 * runs and nothing else of it is at work.
 */
export const startMilestone = defineCommand({
  name: 'project.milestone_start',
  schema: z.object({ projectId: Id, stepId: Id }),
  async apply(tx, ctx, input): Promise<{ started: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (project.state !== 'running' || !roadmapApproved(project) || !projectsOn(ctx.burrow))
      return { started: false };
    const m = nextMilestone(project);
    if (!m || m.stepId !== input.stepId) return { started: false };
    const next: ProjectMilestone = {
      ...m,
      state: 'running',
      stage: m.stages[0] ?? null,
      handoffs: { ...m.handoffs, attempt: triesOf(m) + 1 },
    };
    await saveMilestones(
      tx,
      ctx,
      project,
      project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
    );
    return { started: true };
  },
});

const Commit = z.string().regex(/^[0-9a-f]{7,64}$/i);

/**
 * What a lead's run ended with, read once per run: its work is ready to land (to the gate), it landed (to the landing
 * check), or neither, which is a failed try.
 */
export const leadReported = defineCommand({
  name: 'project.lead_report',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    runId: z.string().min(1).max(300),
    report: z.discriminatedUnion('kind', [
      z.object({ kind: z.enum(['ready', 'landed']), commit: Commit }),
      z.object({ kind: z.literal('none') }),
    ]),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'seen' | 'gate' | 'check' | 'retry' | 'stopped' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m || m.handoffs.leadRun === input.runId || isEnded(project)) return { next: 'seen' };
    const seen = { ...m, handoffs: { ...m.handoffs, leadRun: input.runId } };
    const r = input.report;
    if (r.kind === 'ready' && (m.state === 'running' || m.state === 'gate')) {
      const next: ProjectMilestone = {
        ...seen,
        state: 'gate',
        handoffs: { ...seen.handoffs, ready: r.commit.toLowerCase() },
      };
      await saveMilestones(
        tx,
        ctx,
        project,
        project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
      );
      return { next: 'gate' };
    }
    if (r.kind === 'landed' && m.state === 'landing') {
      const next: ProjectMilestone = {
        ...seen,
        handoffs: { ...seen.handoffs, landedReport: r.commit.toLowerCase() },
      };
      await saveMilestones(
        tx,
        ctx,
        project,
        project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
      );
      return { next: 'check' };
    }
    if (!AT_WORK.includes(m.state)) return { next: 'seen' };
    const withSeen = {
      ...project,
      milestones: project.milestones.map((x) => (x.stepId === m.stepId ? seen : x)),
    };
    return { next: await failTry(tx, ctx, withSeen, seen) };
  },
});

/**
 * The gate before landing: Whombat read the whole branch against the default branch. A commit GitHub doesn't have is a
 * failed try; one that changes a sensitive file waits for the person's Go ahead on exactly that commit; anything else
 * is approved to land, and the lead is told to land it.
 */
export const gateDecided = defineCommand({
  name: 'project.gate',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    commit: Commit,
    /** GitHub doesn't know the commit. */
    unknown: z.boolean(),
    /** The sensitive files it changes; GitHub's list cut short counts as sensitive. */
    sensitive: z.boolean(),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'retry' | 'stopped' | 'ask' | 'land' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    const commit = input.commit.toLowerCase();
    if (m?.state !== 'gate' || m.handoffs.ready !== commit || project.state !== 'running')
      return { next: 'stale' };
    if (input.unknown) return { next: await failTry(tx, ctx, project, m) };
    if (input.sensitive && m.handoffs.sensitiveApproved !== commit) {
      if (
        project.ask?.kind === 'sensitive' &&
        project.ask.stepId === m.stepId &&
        project.ask.commit === commit
      )
        return { next: 'ask' };
      const ask: ProjectAsk = { kind: 'sensitive', stepId: m.stepId, fingerprint: null, commit, at: ctx.at };
      const saved = await saveMilestones(tx, ctx, project, project.milestones, { ask });
      await tellProject(ctx, saved, 'project.ask.sensitive', m.stepId);
      return { next: 'ask' };
    }
    const next: ProjectMilestone = {
      ...m,
      state: 'landing',
      approvedCommit: commit,
      handoffs: { ...m.handoffs, landTold: null, landedReport: null },
    };
    await saveMilestones(
      tx,
      ctx,
      project,
      project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
    );
    return { next: 'land' };
  },
});

/**
 * What Whombat noted while a milestone lands: that its lead was told to land the approved commit (so it isn't told
 * twice), and the default branch's newest commit before the landing (what a landing may merge in).
 */
export const landingNoted = defineCommand({
  name: 'project.landing_noted',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    commit: Commit,
    told: z.boolean().optional(),
    mainSeen: Commit.optional(),
  }),
  async apply(tx, ctx, input): Promise<{ noted: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (m?.state !== 'landing' || m.approvedCommit !== input.commit.toLowerCase()) return { noted: false };
    const handoffs = {
      ...m.handoffs,
      ...(input.told ? { landTold: m.approvedCommit } : {}),
      ...(input.mainSeen ? { mainSeen: input.mainSeen.toLowerCase() } : {}),
    };
    const next = { ...m, handoffs };
    await tx
      .update(projects)
      .set({
        milestones: project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
        updatedAt: ctx.now,
      })
      .where(eq(projects.id, project.id));
    return { noted: true };
  },
});

/**
 * The check after landing: the approved commit is inside what landed, and nothing else came with it but the default
 * branch merged in, the What's new lines and the translations. Then the milestone landed and its lead is done; else the
 * project pauses and the person is told.
 */
export const landedChecked = defineCommand({
  name: 'project.landed_check',
  schema: z.object({ projectId: Id, stepId: Id, landed: Commit, ok: z.boolean() }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'landed' | 'paused' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    const landed = input.landed.toLowerCase();
    if (m?.state !== 'landing' || m.handoffs.landedReport !== landed) return { next: 'stale' };
    if (!input.ok) {
      await pause(tx, ctx, project, 'landed_differs', m.stepId);
      return { next: 'paused' };
    }
    await endLeads(tx, ctx, project.id, m.stepId);
    const next: ProjectMilestone = { ...m, state: 'landed', landedCommit: landed, landedAt: ctx.at };
    await saveMilestones(
      tx,
      ctx,
      project,
      project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
    );
    return { next: 'landed' };
  },
});

/* Decisions, questions for the person, wakes and nudges ------------------------------------------ */

/** A bundle's id: the day it went out (at most one a day). Pure. */
export const bundleOf = (at: string) => `b-${at.slice(0, 10)}`;

/** Logs a decision of the project's: a small one with its reason, or a council's outcome. */
export const logDecision = defineCommand({
  name: 'project.decide',
  schema: z.object({
    projectId: Id,
    level: z.enum(['small', 'council']),
    title: z.string().trim().min(1).max(160),
    choice: z.string().trim().min(1).max(PROJECT_FIELD_MAX),
    why: z.string().trim().min(1).max(PROJECT_FIELD_MAX),
  }),
  async apply(tx, ctx, input): Promise<{ decisionId: string }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const id = `dec-${project.decisions.length + 1}`;
    const decisions = [
      ...project.decisions,
      { id, level: input.level, title: input.title, choice: input.choice, why: input.why, at: ctx.at },
    ];
    await tx.update(projects).set({ decisions, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    return { decisionId: id };
  },
});

/** Queues a product choice for the person, with the agent's recommendation, for the next bundle. */
export const askPerson = defineCommand({
  name: 'project.ask',
  schema: z.object({
    projectId: Id,
    question: z.string().trim().min(1).max(500),
    recommendation: z.string().trim().min(1).max(500),
  }),
  async apply(tx, ctx, input): Promise<{ questionId: string }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const id = `q-${project.questions.length + 1}`;
    const questions = [
      ...project.questions,
      {
        id,
        question: input.question,
        recommendation: input.recommendation,
        bundle: null,
        answer: null,
        askedAt: ctx.at,
        answeredAt: null,
      },
    ];
    await tx.update(projects).set({ questions, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    return { questionId: id };
  },
});

/** Keeps the person's answer to a question they were sent: a decision of theirs. */
export const answerQuestion = defineCommand({
  name: 'project.answer',
  schema: z.object({
    projectId: Id,
    questionId: z.string().min(1).max(64),
    answer: z.string().trim().min(1).max(1000),
  }),
  async apply(tx, ctx, input): Promise<{ open: number }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const q = project.questions.find((x) => x.id === input.questionId);
    if (!q?.bundle) throw notFound('Question');
    const questions = project.questions.map((x) =>
      x.id === q.id ? { ...x, answer: input.answer, answeredAt: ctx.at } : x,
    );
    const decisions = q.answer
      ? project.decisions
      : [
          ...project.decisions,
          {
            id: `dec-${project.decisions.length + 1}`,
            level: 'person' as const,
            title: q.question,
            choice: input.answer,
            why: null,
            at: ctx.at,
            bundle: q.bundle,
          },
        ];
    await tx
      .update(projects)
      .set({ questions, decisions, updatedAt: ctx.now })
      .where(eq(projects.id, project.id));
    return { open: questions.filter((x) => x.answer === null).length };
  },
});

/**
 * Sends the questions waiting for the person together, in the project's thread, with Whombat's recommendations: at
 * most one bundle a day, and none while the project is paused.
 */
export const sendBundle = defineCommand({
  name: 'project.bundle',
  schema: z.object({ projectId: Id }),
  async apply(tx, ctx, input): Promise<{ sent: number }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (project.state === 'paused' || isEnded(project) || !projectsOn(ctx.burrow)) return { sent: 0 };
    const bundle = bundleOf(ctx.at);
    if (project.questions.some((q) => q.bundle === bundle)) return { sent: 0 };
    const waiting = project.questions.filter((q) => q.bundle === null && q.answer === null);
    if (!waiting.length) return { sent: 0 };
    const questions = project.questions.map((q) => (waiting.includes(q) ? { ...q, bundle } : q));
    await tx.update(projects).set({ questions, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    await tellBundle(ctx, project, waiting);
    return { sent: waiting.length };
  },
});

/**
 * Wakes the project's agent for one event of a milestone (keyed, so the same event wakes it once): only while the
 * project runs and projects are on, and within the day's wakes.
 */
export const wakeProject = defineCommand({
  name: 'project.wake',
  schema: z.object({ projectId: Id, stepId: Id, key: z.string().min(1).max(200) }),
  async apply(
    tx,
    ctx,
    input,
  ): Promise<{ status: 'woken' | 'seen' | 'not_now' | 'capped'; dispatchId?: string }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m) return { status: 'not_now' };
    if (m.handoffs[input.key]) return { status: 'seen' };
    if (project.state !== 'running' || !projectsOn(ctx.burrow)) return { status: 'not_now' };
    const day = spendDay(project, ctx.at, 'wakes');
    if (!day) return { status: 'capped' };
    const person = await loadPrincipalRow(tx, project.personId);
    if (!person?.accountId) return { status: 'not_now' };
    const woken = await wakeQuietly(ctx, {
      agentId: project.agentId,
      conversationId: project.conversationId,
      threadRootId: project.threadRootId,
      person: person.accountId,
      trigger: 'project',
      coalesce: false,
      own: true,
    });
    if (!woken) return { status: 'not_now' };
    const milestones = project.milestones.map((x) =>
      x.stepId === m.stepId ? { ...x, handoffs: { ...x.handoffs, [input.key]: woken.dispatchId } } : x,
    );
    await tx.update(projects).set({ milestones, day, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    return { status: 'woken', dispatchId: woken.dispatchId };
  },
});

/** The lead's thread moved (new items): a job event, so a long run isn't taken for a stall. */
export const leadActive = defineCommand({
  name: 'project.lead_active',
  schema: z.object({ projectId: Id, stepId: Id, items: z.number().int().min(0) }),
  async apply(tx, ctx, input): Promise<{ noted: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m || m.handoffs.items === input.items) return { noted: false };
    const next = { ...m, handoffs: { ...m.handoffs, items: input.items, eventAt: ctx.at } };
    await tx
      .update(projects)
      .set({
        milestones: project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
        updatedAt: ctx.now,
      })
      .where(eq(projects.id, project.id));
    return { noted: true };
  },
});
