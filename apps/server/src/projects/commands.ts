/**
 * A project's writes (docs/decisions/projects.md), each one commit through the pipeline, signed as the agent (Whombat
 * acting for the project) unless it is the person's own. The record is the only place a milestone's state comes from.
 */
import { newId, PROJECT_FIELD_MAX, ProjectRoadmapInput } from '@whombat/core';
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
import { ApiError, conflict, forbidden, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { newMilestone, PROJECT_ENDED, projectRequestId } from './record';
import { missingOf, orderedStages, roadmapFingerprint, roadmapStep, syncPlan } from './roadmap';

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
  | { status: 'lost' | 'refused' | 'ended' | 'paused'; requestId: string };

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
    if (project.state === 'paused' || isEnded(project)) return { status: 'paused', requestId };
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

/** Pauses a project (kept as it is, nothing starts); a second pause keeps the first reason. */
async function pause(tx: Tx, ctx: ApplyContext, project: ProjectRow, why: string): Promise<boolean> {
  if (project.state === 'paused' || isEnded(project)) return false;
  await tx
    .update(projects)
    .set({ state: 'paused', pausedWhy: why, pausedFrom: project.state, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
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
      if (next.landedCommit && (m.state === 'landing' || m.state === 'gate')) next.state = 'landed';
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
