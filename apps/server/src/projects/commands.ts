/**
 * A project's writes (docs/decisions/projects.md), each one commit through the pipeline, signed as the agent (Whombat
 * acting for the project) unless it is the person's own. The record is the only place a milestone's state comes from.
 */
import {
  newId,
  PROJECT_FIELD_MAX,
  ProjectRoadmapInput,
  projectsOn,
  SoftwareKindSetup,
  softwareOn,
} from '@whombat/core';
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
import { softwareSetupOf } from '../software/setup';
import { current } from './checked';
import { sameBuilder, stageModelsOf } from './models';
import {
  AT_WORK,
  attemptOf,
  checksReadAgain,
  clearStage,
  DAY_CAPS,
  dayOf,
  hardTriesOf,
  landingWaitsOnChecks,
  MAX_TRIES,
  milestoneOf,
  milestoneRepo,
  newMilestone,
  nextMilestone,
  projectRequestId,
  RESERVED_EVENT_WAKES,
  redraftStoppedMilestone,
  resetFailedMilestone,
  spendDay,
  stageDone,
  stageKey,
  stageMayStart,
  stageTriesOf,
  stageWaits,
  withMilestone,
} from './record';
import { clearRepoWait, findRepoBlocker, findRepoHolder, noteRepoWait, repoWait } from './repo-lock';
import {
  checkKey,
  missingOf,
  movePlanToEnd,
  orderedStages,
  roadmapApproved,
  roadmapFingerprint,
  roadmapStep,
  syncPlan,
  workGoesOn,
} from './roadmap';
import {
  asWhombat,
  endLeads,
  endReviews,
  isEnded,
  lockProject,
  pause,
  saveMilestones,
  saveOne,
} from './save';
import { offerPictures } from './shots';
import { tellLeadStarted, tellProject } from './tell';
import { failStage, failTry, landingFailed } from './tries';

export { asWhombat, isEnded, lockProject, withMilestone };

const Id = z.string().min(1).max(64);
const ThreadId = z.string().min(1).max(300);
const Stage = z.enum(PROJECT_STAGES);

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
    // A step waiting its turn on its repository starts nothing, a launch sent before it went on again included: that
    // goes out again once its turn came.
    const m = milestoneOf(project, input.milestoneId);
    if (m && AT_WORK.includes(m.state) && typeof m.handoffs.waitingForProject === 'string')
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
    // A new launch only for a milestone at work of a running, approved project: a pass that read the project before
    // the person withdrew it starts nothing after. A redraft waiting for Go ahead doesn't stop the milestone at work.
    if (project.state !== 'running' || !workGoesOn(project, m) || m?.state !== 'running')
      return { status: 'paused', requestId };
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
    if (!day) {
      const today = ctx.at.slice(0, 10);
      if (m.handoffs.launchCappedDay !== today) {
        // Saved with the plan card, so it says the step carries on tomorrow rather than what it last did.
        await saveOne(tx, ctx, project, {
          ...m,
          handoffs: { ...m.handoffs, launchCappedDay: today, activity: null },
        });
        await tellProject(ctx, project, 'project.capped.launches', m.stepId, {}, { notify: false });
      }
      return { status: 'capped', requestId };
    }
    // A review going out is what lets the plan card say the step is being reviewed.
    const reviewing =
      input.kind === 'review' ? { [stageKey(input.stage, 'ReviewSent')]: input.attempt } : null;
    if (reviewing || m.handoffs.launchCappedDay)
      await saveOne(
        tx,
        ctx,
        project,
        { ...m, handoffs: { ...m.handoffs, launchCappedDay: null, ...reviewing } },
        { day },
      );
    else await tx.update(projects).set({ day }).where(eq(projects.id, project.id));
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
    // Ended while its call was out (the person withdrew the work): keep the thread T3 Code started, to stop it.
    if (row.state === 'ended' && input.threadId && !row.threadId) {
      await tx
        .update(projectLaunches)
        .set({ threadId: input.threadId, answeredAt: ctx.now })
        .where(eq(projectLaunches.requestId, row.requestId));
      return { state: 'stop' };
    }
    // Ended, and T3 Code says it started nothing for it: there is nothing to stop.
    if (row.state === 'ended' && !input.threadId && !row.answeredAt) {
      await tx
        .update(projectLaunches)
        .set({ answeredAt: ctx.now })
        .where(eq(projectLaunches.requestId, row.requestId));
      return { state: 'ended' };
    }
    if (row.state !== 'sent') return { state: row.state };
    // Sent before Cancel, its answer lost and found again: a launch that isn't the milestone's current one any more is
    // kept, to stop its thread, and never counts as at work.
    let started: { project: ProjectRow; milestone: ProjectMilestone } | null = null;
    if (input.threadId) {
      const [project] = await tx.select().from(projects).where(eq(projects.id, row.projectId)).for('update');
      const m = project ? milestoneOf(project, row.milestoneId) : null;
      const current =
        !!project &&
        !isEnded(project) &&
        workGoesOn(project, m) &&
        m?.state === 'running' &&
        (m.stage ?? m.stages[0]) === row.stage &&
        row.attempt ===
          (row.kind === 'lead'
            ? Math.max(1, attemptOf(m))
            : Number(m.handoffs[stageKey(row.stage, 'Round')] ?? 1));
      if (!current) {
        await tx
          .update(projectLaunches)
          .set({ state: 'ended', threadId: input.threadId, answeredAt: ctx.now, endedAt: ctx.now })
          .where(eq(projectLaunches.requestId, row.requestId));
        return { state: 'stop' };
      }
      if (row.kind === 'lead' && !m.handoffs.startedTold) started = { project, milestone: m };
    }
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
    if (started) {
      const { project, milestone: m } = started;
      // Only the project's first step says it started: after that, the agent's word that a step landed says what
      // comes next, and the plan card shows the step at work. What is said is the last word a check-in counts from.
      const says = project.milestones.every((x) => x.stepId === m.stepId || x.state === 'queued');
      await tx
        .update(projects)
        .set({
          milestones: project.milestones.map((x) =>
            x.stepId === m.stepId
              ? {
                  ...x,
                  handoffs: {
                    ...x.handoffs,
                    startedTold: row.attempt,
                    ...(says ? { progressAt: ctx.at } : {}),
                  },
                }
              : x,
          ),
          updatedAt: ctx.now,
        })
        .where(eq(projects.id, project.id));
      if (says) await tellLeadStarted(ctx, project, m, row.stage);
    }
    return { state };
  },
});

export const pauseProject = defineCommand({
  name: 'project.pause',
  schema: z.object({
    projectId: Id,
    why: z.string().min(1).max(40),
    stepId: Id.optional(),
    vars: z.record(z.string().max(40), z.string().max(200)).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ paused: boolean }> {
    const project = await lockProject(tx, ctx, input.projectId);
    if (ctx.actor.kind === 'person' && ctx.actor.id !== project.personId)
      throw forbidden('Only the person the project is for pauses it.');
    return { paused: await pause(tx, ctx, project, input.why, input.stepId, input.vars) };
  },
});

export { attemptOf };

/**
 * Lets a paused project go on from where it was, on the person's word. A milestone the tries stopped gets three new
 * tries; one whose landing differed from what was checked counts as landed once it is on the default branch (the
 * person looked at it); after a launch
 * that couldn't be found again, the milestone at work starts its lead and review under new ids, never the lost one. A
 * step at work whose repository another project's step holds now waits its turn, as a queued step does.
 */
export const resumeProject = defineCommand({
  name: 'project.resume',
  schema: z.object({ projectId: Id, onlyWhy: z.literal('missing_check').optional() }),
  async apply(tx, ctx, input): Promise<{ resumed: boolean }> {
    const project = await lockProject(tx, ctx, input.projectId);
    if (ctx.actor.kind === 'person' && ctx.actor.id !== project.personId)
      throw forbidden('Only the person the project is for lets it go on.');
    if (project.state !== 'paused') return { resumed: false };
    if (input.onlyWhy && project.pausedWhy !== input.onlyWhy) return { resumed: false };
    const from: ProjectState = project.pausedFrom ?? 'interview';
    const milestones = project.milestones.map((m): ProjectMilestone => {
      if (m.state === 'queued') return { ...m, handoffs: clearRepoWait(m.handoffs) };
      if (m.state === 'failed') return resetFailedMilestone(m);
      const landed = m.handoffs.landedReport;
      // The person looked at a landing that differed: it counts once Whombat sees it on the default branch.
      if (m.state === 'landing' && project.pausedWhy === 'landed_differs' && typeof landed === 'string')
        return { ...m, handoffs: { ...m.handoffs, landingOk: landed } };
      // Work that reached the default branch before Whombat checked it: the person looked, so it counts.
      if (project.pausedWhy === 'landed_early' && (m.state === 'running' || m.state === 'gate')) {
        const looked =
          m.state === 'gate'
            ? m.handoffs.ready
            : m.stage
              ? (m.handoffs[stageKey(m.stage, 'Commit')] ?? m.handoffs[stageKey(m.stage, 'ResumeCommit')])
              : null;
        return { ...m, handoffs: { ...m.handoffs, earlyOk: typeof looked === 'string' ? looked : null } };
      }
      // Paused because its builder couldn't run: the person changed Settings or waited, so it takes Settings as now.
      if (project.pausedWhy === 'model' && m.state === 'running')
        return {
          ...m,
          software: stageModelsOf(softwareOn(ctx.burrow) ? softwareSetupOf(ctx.burrow) : null, project.brief),
        };
      if (m.state !== 'running' || project.pausedWhy !== 'launch_lost') return m;
      const round = m.stage ? stageKey(m.stage, 'Round') : null;
      return {
        ...m,
        handoffs: {
          ...m.handoffs,
          attempt: attemptOf(m) + 1,
          ...(round && typeof m.handoffs[round] === 'number'
            ? { [round]: Number(m.handoffs[round]) + 1 }
            : {}),
        },
      };
    });
    // A roadmap changed while it was paused waits for the person's Go ahead again before anything new starts; the
    // milestone at work goes on under the approval it started with.
    const back: ProjectState =
      from === 'running' && !milestones.some((m) => workGoesOn(project, m)) ? 'roadmap' : from;
    if (project.pausedWhy === 'landed_differs')
      for (const m of project.milestones)
        if (m.state === 'landing') await endLeads(tx, ctx, project.id, m.stepId);
    // The time it was paused isn't a stall: what is at work is measured from now. Its repository may be another
    // project's now: it waits its turn rather than work beside that project.
    const atWork = milestones.find((m) => AT_WORK.includes(m.state));
    const holder = back === 'running' && atWork ? await findRepoHolder(tx, ctx, project, atWork) : null;
    const fresh = milestones.map((m) =>
      m === atWork
        ? {
            ...m,
            handoffs: {
              ...(holder ? { ...m.handoffs, ...repoWait(m, holder, ctx.at) } : clearRepoWait(m.handoffs)),
              eventAt: ctx.at,
            },
          }
        : m,
    );
    await tx
      .update(projects)
      .set({
        state: back,
        pausedWhy: null,
        pausedFrom: null,
        pausedAt: null,
        milestones: fresh,
        updatedAt: ctx.now,
      })
      .where(eq(projects.id, project.id));
    const plan = project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
    if (plan)
      await syncPlan(ctx, plan, { state: back, pausedWhy: null, milestones: fresh, ask: project.ask });
    // A launch that couldn't be found again: the person looked in T3 Code, so it starts again under a new id.
    if (project.pausedWhy === 'launch_lost')
      await tx
        .update(projectLaunches)
        .set({ state: 'ended', endedAt: ctx.now })
        .where(and(eq(projectLaunches.projectId, project.id), eq(projectLaunches.state, 'sent')));
    if (input.onlyWhy === 'missing_check') {
      const m = fresh.find((x) => x.state === 'running');
      await tellProject(ctx, project, 'project.resumed.missingCheck', m?.stepId, {}, { notify: false });
    }
    return { resumed: true };
  },
});

/**
 * T3 Code said no to a launch: a lead's is a failed try (the next lead has a new id), a review's starts again under a
 * new id. The day's launch cap keeps a launch T3 Code keeps refusing from going round all day.
 */
export const launchRefused = defineCommand({
  name: 'project.launch_refused',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    kind: z.enum(['lead', 'review']),
    /** For a review: the round whose launch ended or was refused; an older one was seen already. */
    round: z.number().int().optional(),
    /** For a review: T3 Code refused it (a failed try), rather than Cancel ending it. */
    refused: z.boolean().optional(),
    /** For a review: its run ended without a verdict line, which counts as a refusal. */
    why: z.enum(['no_verdict']).optional(),
    /** For a lead: what T3 Code said when it refused, kept for the agent that tells the person. */
    detail: z.string().max(2000).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'seen' | 'retry' | 'stopped' | 'again' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (m?.state !== 'running' || project.state !== 'running') return { next: 'seen' };
    if (input.kind === 'lead')
      return { next: await failTry(tx, ctx, project, m, 'refused', input.detail ?? null) };
    if (!m.stage) return { next: 'seen' };
    const round = stageKey(m.stage, 'Round');
    if (input.round !== undefined && Number(m.handoffs[round] ?? 1) !== input.round) return { next: 'seen' };
    return { next: await reviewAgain(tx, ctx, project, m, !!input.refused) };
  },
});

/**
 * The same commit gets a new review (a review round of its own): after Cancel ended the last one, or as a hard try
 * when T3 Code refused it, it gave no verdict, or it stopped moving. Hard tries count apart from the stage's review
 * rounds; the third stops the milestone, its lead ends, and the stage starts over from what passed once the person
 * lets it go on.
 */
async function reviewAgain(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  hard: boolean,
): Promise<'again' | 'stopped'> {
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  const round = stageKey(stage, 'Round');
  await endReviews(tx, ctx, project.id, m.stepId, stage);
  const handoffs = { ...m.handoffs, [round]: Number(m.handoffs[round] ?? 1) + 1 };
  if (!hard) {
    await saveOne(tx, ctx, project, { ...m, handoffs });
    return 'again';
  }
  const tries = hardTriesOf(m, stage) + 1;
  const counted = { ...handoffs, [stageKey(stage, 'Hard')]: tries };
  if (tries < MAX_TRIES) {
    await saveOne(tx, ctx, project, { ...m, handoffs: counted });
    return 'again';
  }
  const saved = await saveOne(tx, ctx, project, {
    ...m,
    state: 'failed',
    handoffs: {
      ...clearStage({ ...m, handoffs: counted }, stage),
      attempt: attemptOf(m) + 1,
      ready: null,
      tell: null,
      told: null,
    },
  });
  await endLeads(tx, ctx, project.id, m.stepId);
  await pause(tx, ctx, saved, 'tries', m.stepId);
  return 'stopped';
}

/** The threads of a milestone's launches of a kind still sent or started, to tell to stop once they are ended. */
async function liveLaunches(tx: Tx, projectId: string, stepId: string, kind: 'lead' | 'review') {
  return tx
    .select({ threadId: projectLaunches.threadId, requestId: projectLaunches.requestId })
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.milestoneId, stepId),
        eq(projectLaunches.kind, kind),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
}

/**
 * A milestone at work that had no news for six hours (no move in its threads, no long command of theirs going on):
 * the work at hand starts over once without the person, as a hard try: a fresh builder from the last pushed commit
 * (a landing's from the commit that passed), a fresh reviewer on the same commit, or the builder told the checks never
 * finished. The second stall of the milestone stops it and tells the person. The gate is Whombat's own step: its stall
 * only wakes the agent. Returns the launches it ended, whose threads are told to stop.
 */
export const stageStalled = defineCommand({
  name: 'project.stalled',
  schema: z.object({ projectId: Id, stepId: Id, since: z.string().min(1).max(40) }),
  async apply(
    tx,
    ctx,
    input,
  ): Promise<{
    next: 'seen' | 'retry' | 'again' | 'fix' | 'stopped';
    stop: { threadId: string | null; requestId: string }[];
  }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m || project.state !== 'running' || m.handoffs.eventAt !== input.since)
      return { next: 'seen', stop: [] };
    // At the gate or before its order to land, a pass the half hour gave that is read again waits on the checks too.
    const beforeLanding = landingWaitsOnChecks(m);
    if (m.state !== 'running' && m.state !== 'landing' && !beforeLanding) return { next: 'seen', stop: [] };
    // A pass the half hour gave that is read again waits on the checks: one still running six hours on counts.
    const waits = beforeLanding
      ? 'checks'
      : m.state !== 'running'
        ? 'work'
        : checksReadAgain(m)
          ? 'checks'
          : stageWaits(m);
    if (waits === 'passed') return { next: 'seen', stop: [] };
    const leads = await liveLaunches(tx, project.id, m.stepId, 'lead');
    const reviews = await liveLaunches(tx, project.id, m.stepId, 'review');
    const stalls = (typeof m.handoffs.stalls === 'number' ? m.handoffs.stalls : 0) + 1;
    const stage =
      m.state === 'landing'
        ? (m.stages.at(-1) ?? m.stage ?? 'backend')
        : (m.stage ?? m.stages[0] ?? 'backend');
    // A landing starts over from the commit that passed, not from the start of its stage.
    const resume =
      m.state === 'landing' && m.approvedCommit
        ? { [stageKey(stage, 'ResumeCommit')]: m.approvedCommit }
        : {};
    const counted: ProjectMilestone = { ...m, stage, handoffs: { ...m.handoffs, ...resume, stalls } };
    if (stalls >= 2) {
      await endLeads(tx, ctx, project.id, m.stepId);
      await endReviews(tx, ctx, project.id, m.stepId, stage);
      const saved = await saveOne(tx, ctx, project, {
        ...counted,
        state: 'failed',
        approvedCommit: null,
        handoffs: {
          ...clearStage(counted, stage),
          attempt: attemptOf(m) + 1,
          ready: null,
          landTold: null,
          landedReport: null,
          tell: null,
          told: null,
          activity: null,
        },
      });
      await pause(tx, ctx, saved, 'stalled', m.stepId);
      return { next: 'stopped', stop: [...leads, ...reviews] };
    }
    if (waits === 'review')
      return { next: await reviewAgain(tx, ctx, project, counted, true), stop: reviews };
    // Back to its builder from the gate or an order not sent yet, keeping its review, as a red check would.
    const toFix: ProjectMilestone = beforeLanding
      ? {
          ...counted,
          state: 'running',
          approvedCommit: null,
          handoffs: { ...counted.handoffs, ready: null, landTold: null, landingChecks: null },
        }
      : counted;
    if (waits === 'checks')
      return {
        next: await failStage(
          tx,
          ctx,
          project,
          toFix,
          'ci',
          'The repository’s checks didn’t finish within six hours.',
        ),
        stop: [],
      };
    return { next: await failTry(tx, ctx, project, counted, 'stalled'), stop: leads };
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
    // Paused in the same pass (another milestone's brake): nothing moves until the person lets it go on.
    if (project.state === 'paused') return { milestone: null };
    let result: ProjectMilestone | null = null;
    const milestones = withMilestone(project, input.stepId, (m) => {
      const next: ProjectMilestone = { ...m, checkedAt: ctx.at };
      if (input.landedCommit !== undefined) next.landedCommit = input.landedCommit;
      if (input.landedAt !== undefined) next.landedAt = input.landedAt;
      if (input.inBetaAt !== undefined) next.inBetaAt = input.inBetaAt;
      if (input.runtime !== undefined) next.runtime = input.runtime;
      if (next.inBetaAt && next.state === 'landed') next.state = 'in_beta';
      // Nothing the box runs: finished once it landed.
      if (next.runtime === false && next.state === 'landed') next.state = 'done';
      result = next;
      return next;
    });
    // A new state shows on the plan card; a look that found nothing new only notes when it looked.
    const moved = milestones.some((m, i) => m.state !== project.milestones[i]?.state);
    const saved = moved ? await saveMilestones(tx, ctx, project, milestones) : { ...project, milestones };
    if (!moved)
      await tx.update(projects).set({ milestones, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    await finishIfDone(tx, ctx, saved);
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
      software: z.partialRecord(Stage, SoftwareKindSetup).optional(),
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
    // An active milestone inheriting the project's default repo/T3 project keeps the destination it started under
    // (PRJ-61) rather than being retargeted mid-flight when the project's default changes.
    const placeChanged =
      !!input.place && (input.place.repo !== project.repo || input.place.t3ProjectId !== project.t3ProjectId);
    const frozenMilestones =
      placeChanged && project.milestones.some((m) => AT_WORK.includes(m.state) && (!m.repo || !m.t3ProjectId))
        ? project.milestones.map((m) =>
            AT_WORK.includes(m.state)
              ? {
                  ...m,
                  repo: m.repo ?? project.repo ?? null,
                  t3ProjectId: m.t3ProjectId ?? project.t3ProjectId ?? null,
                }
              : m,
          )
        : undefined;
    const plan =
      project.fingerprint && project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
    if (plan) {
      // A drafted roadmap was approved with this brief and repository: a change asks for Go ahead again.
      const next = await settleRoadmap(
        tx,
        ctx,
        project,
        { brief, ...place, ...(frozenMilestones ? { milestones: frozenMilestones } : {}) },
        plan.steps,
      );
      await syncPlan(ctx, plan, next);
    } else {
      await tx
        .update(projects)
        .set({
          brief,
          ...place,
          ...(frozenMilestones ? { milestones: frozenMilestones } : {}),
          updatedAt: ctx.now,
        })
        .where(eq(projects.id, project.id));
    }
    return { missing: missingOf({ ...project, ...place, brief }) };
  },
});

/** Milestone states a redraft can't drop: their work started, landed or is part of the record. */
const KEPT_STATES = new Set<ProjectMilestone['state']>([
  'running',
  'gate',
  'landing',
  'landed',
  'in_beta',
  'done',
]);

/**
 * Writes the roadmap as it now stands and works out whether the person's approval still covers it: a change to the
 * milestones, the sensitive list, the brief or the repository after an approval asks for Go ahead again. A running
 * project's milestone at work goes on meanwhile under the approval it started with; the ask waits on the first step
 * that hasn't started, and nothing new starts before the Go ahead.
 */
async function settleRoadmap(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  change: Partial<
    Pick<ProjectRow, 'milestones' | 'sensitive' | 'brief' | 'repo' | 'connectionId' | 't3ProjectId'>
  >,
  steps: readonly StoredStep[],
): Promise<ProjectRow> {
  const base = { ...project, ...change };
  const titles = new Map(steps.map((s) => [s.id, s.title]));
  const fingerprint = roadmapFingerprint(base.milestones, titles, base.sensitive, base);
  const approved = !!project.approval && project.approval.fingerprint === fingerprint;
  const goesOn =
    !approved &&
    !!project.approval &&
    project.state === 'running' &&
    base.milestones.some((m) => AT_WORK.includes(m.state));
  const first =
    (goesOn ? base.milestones.find((m) => m.state === 'queued') : undefined) ??
    base.milestones.find((m) => m.state !== 'done' && m.state !== 'in_beta') ??
    base.milestones[0];
  const ask: ProjectAsk | null =
    approved || !first
      ? project.ask
      : { kind: 'roadmap', stepId: first.stepId, fingerprint, commit: null, at: ctx.at };
  const state: ProjectState =
    project.state === 'paused'
      ? 'paused'
      : (approved || goesOn) && project.state === 'running'
        ? 'running'
        : 'roadmap';
  // Drafted while paused in the interview: once it goes on, it waits for the roadmap's Go ahead.
  const pausedFrom =
    project.state === 'paused' && project.pausedFrom === 'interview' && base.milestones.length > 0
      ? { pausedFrom: 'roadmap' as const }
      : {};
  const next = { ...base, ask, fingerprint, state, ...pausedFrom };
  await tx
    .update(projects)
    .set({ ...change, ask, fingerprint, state, ...pausedFrom, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
  return next;
}

/**
 * Drafts the roadmap as the project's plan, or redrafts it: milestones keep their steps by title (a started one keeps
 * its record), new ones are added, ones left out are cancelled. Refused while the brief misses anything. The roadmap then
 * waits for the person's Go ahead; a redraft after an approval needs a new one before anything more starts.
 */
const DraftRoadmapSchema = ProjectRoadmapInput.extend({
  /** Resolved per-milestone T3 Code project & repo (keyed by milestone index), when a milestone names another repo. */
  places: z
    .record(
      z.string(),
      z.object({ t3ProjectId: z.string().min(1).max(300), repo: z.string().min(1).max(300) }),
    )
    .optional(),
});

export const draftRoadmap = defineCommand({
  name: 'project.roadmap',
  schema: DraftRoadmapSchema,
  async apply(tx, ctx, input): Promise<{ planId: string }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const missing = missingOf(project);
    if (missing.length) throw new ApiError('conflict', 'missing', { details: { missing } });
    const hadPlan = !!project.planId;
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
    // A milestone keeps its step (and its record) by its title; a new title takes the place of a step that hadn't
    // started. A milestone that has started can't be dropped or renamed: its work and history are tied to it.
    const taken = new Set<string>();
    const titled = new Set(input.milestones.map((m) => m.title));
    const recordOf = (stepId: string) => project.milestones.find((x) => x.stepId === stepId);
    const open = (s: StoredStep) => !taken.has(s.id) && s.state !== 'cancelled';
    const steps: StoredStep[] = [];
    const milestones: ProjectMilestone[] = [];
    input.milestones.forEach((m, i) => {
      let old = plan.steps.find((s) => open(s) && s.title === m.title);
      const there = plan.steps[i];
      if (
        !old &&
        there &&
        open(there) &&
        !titled.has(there.title) &&
        (recordOf(there.id)?.state ?? 'queued') === 'queued'
      )
        old = there;
      if (old) taken.add(old.id);
      const step = old ? { ...old, title: m.title } : roadmapStep(newId('step'), m.title, ctx.at);
      steps.push(step);
      const kept = old ? recordOf(old.id) : undefined;
      const locked = !!kept && KEPT_STATES.has(kept.state);
      const nextStages = orderedStages(m.stages);
      const place = input.places?.[String(i)];
      const nextRepo = place?.repo ?? null;
      const nextT3 = place?.t3ProjectId ?? null;
      // What it was checked against stays as it was once its work is live or landed; a stopped or failed step can be
      // revised (including its stages, check and repository).
      if (
        locked &&
        (kept.doneCheck !== m.doneCheck ||
          (kept.uses ?? null) !== (m.uses ?? null) ||
          checkKey(kept.check) !== checkKey(m.check) ||
          (AT_WORK.includes(kept.state) &&
            (nextStages.join(',') !== kept.stages.join(',') || nextRepo !== (kept.repo ?? null))))
      )
        throw new ApiError('conflict', 'started', {
          details: { message: 'A milestone that has started keeps what done means for it.' },
        });
      const stages = locked ? kept.stages : nextStages;
      const check = locked ? kept.check : (m.check ?? null);
      if (!locked && stages.includes('optimisation') && !check)
        throw new ApiError('conflict', 'unchecked', {
          details: { message: 'An optimisation stage needs its named check and target.' },
        });
      const t3ProjectId = locked ? (kept.t3ProjectId ?? null) : nextT3;
      const repo = locked ? (kept.repo ?? null) : nextRepo;
      const revised =
        kept && !locked && kept.state !== 'queued'
          ? redraftStoppedMilestone(kept, stages, check, { t3ProjectId, repo })
          : {};
      milestones.push(
        newMilestone({
          ...(kept ?? {}),
          ...revised,
          stepId: step.id,
          stages,
          doneCheck: m.doneCheck,
          dependsOn: i > 0 ? (steps[i - 1]?.id ?? null) : null,
          uses: m.uses ?? null,
          byHand: m.byHand ?? null,
          sensitive: m.sensitive ?? [],
          check,
          t3ProjectId,
          repo,
          councils: (m.councils ?? []).map((c) => ({
            title: c.title,
            question: c.question,
            // A council already sat keeps counting only for the question it was asked.
            councilId:
              kept?.councils.find((k) => k.title === c.title && k.question === c.question)?.councilId ?? null,
          })),
        }),
      );
    });
    if (project.milestones.some((m) => KEPT_STATES.has(m.state) && !taken.has(m.stepId)))
      throw new ApiError('conflict', 'started', {
        details: { message: 'A milestone that has started stays in the roadmap under its own title.' },
      });
    // Steps the redraft leaves out: cancelled, kept for history.
    for (const old of plan.steps) if (!taken.has(old.id)) steps.push({ ...old, state: 'cancelled' });
    const sensitive = [...new Set([...project.sensitive, ...(input.sensitive ?? [])])];
    const next = await settleRoadmap(tx, ctx, project, { milestones, sensitive }, steps);
    await syncPlan(ctx, plan, next, steps);
    if (hadPlan) await movePlanToEnd(ctx, plan);
    return { planId: plan.id };
  },
});

/* Running milestones, and the brakes on landing ------------------------------------------------- */

/** Milestone states that are finished: landed and confirmed, and on Beta when they changed what the box runs. */
export const FINISHED_MILESTONE: readonly string[] = ['done', 'in_beta'];

/**
 * Ends the project once every milestone is finished. The agent is woken once to write the closing word itself (what was
 * built, where to try it, what is left for the person by hand), with the last step's pictures; when it can't be woken,
 * Whombat's own line tells the person. Production stays theirs.
 */
export async function finishIfDone(tx: Tx, ctx: ApplyContext, project: ProjectRow): Promise<void> {
  if (isEnded(project) || !project.milestones.length) return;
  if (!project.milestones.every((m) => FINISHED_MILESTONE.includes(m.state))) return;
  const last = project.milestones.at(-1) as ProjectMilestone;
  const person = await loadPrincipalRow(tx, project.personId);
  const woken =
    person?.accountId && projectsOn(ctx.burrow)
      ? await wakeQuietly(ctx, {
          agentId: project.agentId,
          conversationId: project.conversationId,
          threadRootId: project.threadRootId,
          person: person.accountId,
          trigger: 'project',
          coalesce: false,
          own: true,
        })
      : null;
  const milestones = woken
    ? project.milestones.map((m) =>
        m.stepId === last.stepId
          ? { ...m, handoffs: { ...m.handoffs, 'woke:finished': woken.dispatchId } }
          : m,
      )
    : project.milestones;
  await tx
    .update(projects)
    .set({ state: 'finished', endedAt: ctx.now, updatedAt: ctx.now, milestones })
    .where(eq(projects.id, project.id));
  if (woken) await offerPictures(tx, project.id, last.stepId, woken.dispatchId);
  else await tellProject(ctx, project, 'project.finished');
}

export { nextMilestone };

/**
 * Starts the next milestone, once the person's approval covers the roadmap as it is, projects are on, the project
 * runs, nothing else of it is at work, and no other running project holds or precedes it on the same repository.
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
    const blocker = await findRepoBlocker(tx, ctx, project, m);
    if (blocker) {
      await noteRepoWait(tx, ctx, project, m, blocker);
      return { started: false };
    }
    const next: ProjectMilestone = {
      ...m,
      state: 'running',
      // Back where it stopped: the first stage that hasn't handed on its commit yet.
      stage: m.stages.find((st) => !stageDone(m, st)) ?? m.stages[0] ?? null,
      handoffs: {
        ...clearRepoWait(m.handoffs),
        attempt: attemptOf(m) + 1,
        eventAt: ctx.at,
      },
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

/**
 * A step at work that went on again while another project's step held its repository: it goes on once no other
 * project's step works there, and waits its turn meanwhile, as a queued step does. Returns whether it still waits.
 */
export const repoTurn = defineCommand({
  name: 'project.repo_turn',
  schema: z.object({ projectId: Id, stepId: Id }),
  async apply(tx, ctx, input): Promise<{ waiting: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (project.state !== 'running') return { waiting: true };
    if (!m || !AT_WORK.includes(m.state) || typeof m.handoffs.waitingForProject !== 'string')
      return { waiting: false };
    const holder = await findRepoHolder(tx, ctx, project, m);
    if (holder) {
      await noteRepoWait(tx, ctx, project, m, holder);
      return { waiting: true };
    }
    // Its turn: saved as a change, so the stall clock counts from now.
    await saveOne(tx, ctx, project, { ...m, handoffs: clearRepoWait(m.handoffs) });
    return { waiting: false };
  },
});

const Commit = z.string().regex(/^[0-9a-f]{7,64}$/i);

/**
 * What a lead's run ended with, read once per run: a stage done (to its review and checks), it landed (to the landing
 * check), or neither while its stage was at work, which is a failed try. A stage reported before its turn is refused
 * and counted as a failed one.
 */
export const leadReported = defineCommand({
  name: 'project.lead_report',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    runId: z.string().min(1).max(300),
    report: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('stage'), stage: Stage, commit: Commit }),
      z.object({ kind: z.literal('landed'), commit: Commit }),
      z.object({ kind: z.literal('none') }),
    ]),
    /** What the lead said at the end of the run, kept when it didn't finish: the person is told why. */
    detail: z.string().max(4000).optional(),
    /** What it said it built and what is left by hand, when it finished: the agent's word when the step lands. */
    summary: z.string().max(1000).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'seen' | 'review' | 'check' | 'fix' | 'retry' | 'stopped' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    // Paused, the run's end is read again once it goes on.
    if (!m || m.handoffs.leadRun === input.runId || project.state !== 'running') return { next: 'seen' };
    const seen: ProjectMilestone = { ...m, handoffs: { ...m.handoffs, leadRun: input.runId } };
    const withSeen = {
      ...project,
      milestones: project.milestones.map((x) => (x.stepId === m.stepId ? seen : x)),
    };
    const r = input.report;
    // While the stage's commit is with the reviewer, the checks or the person, a report changes nothing: the lead was
    // told to stop and wait, and what is being looked at stays as it is.
    if (m.state === 'running' && stageWaits(m) !== 'work') {
      await saveOne(tx, ctx, project, seen);
      return { next: 'seen' };
    }
    // Told to land, the run ended without saying what landed: the same lead fixes what blocked it.
    if (m.state === 'landing' && m.handoffs.landTold && r.kind !== 'landed')
      return { next: await landingFailed(tx, ctx, withSeen, seen, r, input.detail ?? null) };
    if (r.kind === 'stage' && m.state === 'running') {
      const s = m.stage;
      // Only the stage at work, once it may start: the backend never before the contract passed, and so on.
      if (!s || r.stage !== s || !stageMayStart(m, s) || stageWaits(m) !== 'work')
        return { next: await failStage(tx, ctx, withSeen, seen, 'order', r.stage) };
      const round =
        (typeof m.handoffs[stageKey(s, 'Round')] === 'number'
          ? Number(m.handoffs[stageKey(s, 'Round')])
          : 0) + 1;
      await saveOne(tx, ctx, project, {
        ...seen,
        handoffs: {
          ...seen.handoffs,
          [stageKey(s, 'Commit')]: r.commit.toLowerCase(),
          [stageKey(s, 'Round')]: round,
          [stageKey(s, 'At')]: ctx.at,
          [stageKey(s, 'ReviewSent')]: null,
          activity: null,
          ...(input.summary ? { leadSaid: input.summary.slice(0, 600) } : {}),
        },
      });
      return { next: 'review' };
    }
    if (r.kind === 'landed' && m.state === 'landing') {
      await saveOne(tx, ctx, project, {
        ...seen,
        handoffs: {
          ...seen.handoffs,
          landedReport: r.commit.toLowerCase(),
          activity: null,
          // What the stage's run said it built counts over the landing's few words.
          ...(input.summary && !seen.handoffs.leadSaid ? { leadSaid: input.summary.slice(0, 600) } : {}),
        },
      });
      return { next: 'check' };
    }
    // A run that ended while its stage waits on Whombat or the person (someone wrote in its thread) is no failed try.
    if (m.state !== 'running' || stageWaits(m) !== 'work') {
      await saveOne(tx, ctx, project, seen);
      return { next: 'seen' };
    }
    return { next: await failTry(tx, ctx, withSeen, seen, 'unfinished', input.detail ?? null) };
  },
});

/** The second reviewer's verdict on a stage's commit: passed is kept on the record; failed is a failed try. */
export const reviewReported = defineCommand({
  name: 'project.review_report',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    commit: Commit,
    passed: z.boolean(),
    findings: z.string().max(4000),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'passed' | 'fix' | 'retry' | 'stopped' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    // Paused, nothing moves: the verdict is read again once it goes on.
    if (project.state !== 'running') return { next: 'stale' };
    await endReviews(tx, ctx, project.id, input.stepId, input.stage);
    if (!current(m, input.stage, input.commit) || stageWaits(m) !== 'review') return { next: 'stale' };
    if (!input.passed) return { next: await failStage(tx, ctx, project, m, 'review', input.findings) };
    await saveOne(tx, ctx, project, {
      ...m,
      handoffs: {
        ...m.handoffs,
        [stageKey(input.stage, 'Reviewed')]: input.commit.toLowerCase(),
        [`${input.stage}Review`]: 'passed',
        activity: null,
      },
    });
    return { next: 'passed' };
  },
});

/**
 * Moves the stage at work on once it passed its review and checks: its commit is kept as the stage's, and the lead goes
 * on with the next stage, or, after the last, the milestone goes to the gate with that commit. A design or contract
 * doesn't wait for the person (they approved the roadmap), and an ask for one left from before is withdrawn. Nothing is
 * posted here: the plan card shows the stage at work, and the agent's word tells the person what matters. How many
 * rounds the stage took, and what the last was about, are kept for that word. Safe to run on every pass.
 */
export const stageAdvance = defineCommand({
  name: 'project.stage_advance',
  schema: z.object({ projectId: Id, stepId: Id }),
  async apply(tx, ctx, input): Promise<{ next: 'stay' | 'stage' | 'gate' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (m?.state !== 'running' || !m.stage || project.state !== 'running' || !workGoesOn(project, m))
      return { next: 'stay' };
    const s = m.stage;
    const commit = m.handoffs[stageKey(s, 'Commit')] as string | null;
    if (stageWaits(m) !== 'passed' || !commit) return { next: 'stay' };
    const following = m.stages[m.stages.indexOf(s) + 1];
    const fixWhy = typeof m.handoffs.fixWhy === 'string' ? m.handoffs.fixWhy : null;
    const fixDetail =
      typeof m.handoffs.fixDetail === 'string' ? m.handoffs.fixDetail.replace(/\s+/g, ' ').trim() : '';
    const done = {
      ...m.handoffs,
      [stageKey(s, 'Done')]: commit,
      [stageKey(s, 'LastFix')]:
        stageTriesOf(m, s) > 0 && fixWhy
          ? `${fixWhy}${fixDetail ? `: ${fixDetail.slice(0, 300)}` : ''}`
          : null,
      [stageKey(s, 'ResumeCommit')]: null,
      [stageKey(s, 'Handover')]: null,
      fixWhy: null,
      fixDetail: null,
      activity: null,
      launchCappedDay: null,
    };
    if (following && !stageMayStart({ ...m, handoffs: done }, following)) return { next: 'stay' };
    const switchLead = !!following && !sameBuilder(m, s, following);
    if (switchLead) await endLeads(tx, ctx, project.id, m.stepId);
    const leftover =
      project.ask?.stepId === m.stepId && (project.ask.kind === 'design' || project.ask.kind === 'contract');
    const next: ProjectMilestone = following
      ? {
          ...m,
          stage: following,
          handoffs: switchLead
            ? { ...done, attempt: attemptOf(m) + 1, tell: null, told: null }
            : { ...done, tell: `go:${following}` },
        }
      : { ...m, state: 'gate', handoffs: { ...done, ready: commit, tell: null } };
    await saveOne(tx, ctx, project, next, leftover ? { ask: null } : {});
    return { next: following ? 'stage' : 'gate' };
  },
});

/** The lead was sent what the record had for it (the next stage, or what to fix). */
export const leadTold = defineCommand({
  name: 'project.lead_told',
  schema: z.object({ projectId: Id, stepId: Id, tell: z.string().min(1).max(80) }),
  async apply(tx, ctx, input): Promise<{ told: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m || m.handoffs.tell !== input.tell) return { told: false };
    await saveOne(tx, ctx, project, { ...m, handoffs: { ...m.handoffs, told: input.tell } });
    return { told: true };
  },
});

/**
 * The gate before landing: Whombat read the whole branch against the default branch. A commit GitHub doesn't have is a
 * failed try; anything else is approved to land, and the lead is told to land it. One that changes a sensitive file
 * lands too, and the person is told so.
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
    /** The default branch already holds it: it landed before Whombat checked it. */
    early: z.boolean().default(false),
    /** The default branch's newest commit as the gate read it: what a landing may merge in. */
    mainSeen: Commit.optional(),
    /** The roadmap the gate read its sensitive files from: one changed since is read again. */
    fingerprint: z.string().max(64).nullable().optional(),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'retry' | 'stopped' | 'ask' | 'land' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    const commit = input.commit.toLowerCase();
    if (
      m?.state !== 'gate' ||
      m.handoffs.ready !== commit ||
      project.state !== 'running' ||
      !workGoesOn(project, m) ||
      (input.fingerprint !== undefined && input.fingerprint !== project.fingerprint)
    )
      return { next: 'stale' };
    if (input.unknown) return { next: await failTry(tx, ctx, project, m, 'gone') };
    if (input.early && m.handoffs.earlyOk !== commit) {
      await pause(tx, ctx, project, 'landed_early', m.stepId);
      return { next: 'stopped' };
    }
    const next: ProjectMilestone = {
      ...m,
      state: 'landing',
      approvedCommit: commit,
      handoffs: {
        ...m.handoffs,
        landTold: null,
        landedReport: null,
        ...(input.mainSeen ? { mainSeen: input.mainSeen.toLowerCase() } : {}),
      },
    };
    // A sensitive change doesn't wait for the person: its reviewer checked those files closely, and the person is told
    // in a quiet line as it lands. An ask for it left on a record from before is withdrawn.
    const leftover = project.ask?.kind === 'sensitive' && project.ask.stepId === m.stepId;
    const saved = await saveMilestones(
      tx,
      ctx,
      project,
      project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
      leftover ? { ask: null } : {},
    );
    if (input.sensitive) {
      const repo = milestoneRepo(saved, m);
      await tellProject(
        ctx,
        saved,
        'project.passed.sensitive',
        m.stepId,
        { link: repo ? `https://github.com/${repo}/commit/${commit}` : commit },
        { notify: false },
      );
    }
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
  schema: z.object({
    projectId: Id,
    stepId: Id,
    landed: Commit,
    /** The commit that brought the work to the default branch, as read there (the lead's line may name another). */
    checked: Commit.optional(),
    ok: z.boolean(),
    /** Whether it changes what the box runs; only then must it reach Beta to be finished. */
    runtime: z.boolean().default(true),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'landed' | 'paused' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    const landed = input.landed.toLowerCase();
    if (m?.state !== 'landing' || m.handoffs.landedReport !== landed || project.state !== 'running')
      return { next: 'stale' };
    if (!input.ok) {
      await pause(tx, ctx, project, 'landed_differs', m.stepId);
      return { next: 'paused' };
    }
    await endLeads(tx, ctx, project.id, m.stepId);
    const next: ProjectMilestone = {
      ...m,
      state: input.runtime ? 'landed' : 'done',
      runtime: input.runtime,
      landedCommit: input.checked?.toLowerCase() ?? landed,
      landedAt: ctx.at,
    };
    await finishIfDone(tx, ctx, await saveOne(tx, ctx, project, next));
    return { next: 'landed' };
  },
});

/* Wakes and nudges ------------------------------------------------------------------------------- */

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
    if (
      input.key.startsWith('woke:progress:') &&
      dayOf(project, ctx.at).wakes >= DAY_CAPS.wakes - RESERVED_EVENT_WAKES
    )
      return { status: 'capped' };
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
      x.stepId === m.stepId
        ? { ...x, handoffs: { ...x.handoffs, [input.key]: woken.dispatchId, progressAt: ctx.at } }
        : x,
    );
    await tx.update(projects).set({ milestones, day, updatedAt: ctx.now }).where(eq(projects.id, project.id));
    // The step's pictures not shown yet go with the agent's word on how it goes.
    if (/^woke:(landed|stage:|progress:)/.test(input.key))
      await offerPictures(tx, project.id, m.stepId, woken.dispatchId);
    return { status: 'woken', dispatchId: woken.dispatchId };
  },
});

/** The lead's or reviewer's thread moved: a job event (and optional activity text for periodic updates). */
export const leadActive = defineCommand({
  name: 'project.lead_active',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    items: z.number().int().min(0),
    activity: z.string().max(200).nullable().optional(),
    /** Work went on though the thread shows nothing new (it waits on its own long command): noted all the same. */
    moved: z.boolean().optional(),
    /** That thread and its item count while it waits on its own command: kept with when the wait began. */
    ownWait: z.string().max(400).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ noted: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m) return { noted: false };
    const activity = input.activity !== undefined ? input.activity : (m.handoffs.activity ?? null);
    if (!input.moved && m.handoffs.items === input.items && m.handoffs.activity === activity)
      return { noted: false };
    const waitSince =
      input.ownWait && m.handoffs.ownWait === input.ownWait && typeof m.handoffs.ownWaitSince === 'string'
        ? m.handoffs.ownWaitSince
        : ctx.at;
    const next = {
      ...m,
      handoffs: {
        ...m.handoffs,
        items: input.items,
        activity,
        eventAt: ctx.at,
        ...(input.ownWait ? { ownWait: input.ownWait, ownWaitSince: waitSince } : {}),
      },
    };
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
