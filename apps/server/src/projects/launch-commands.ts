/**
 * A project's launch commands (split from `commands.ts` to keep command modules focused): a launch is written before
 * it goes out, and T3 Code's answer is kept on it.
 */
import { projectsOn } from '@whombat/core';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import {
  catalogConnections,
  PROJECT_STAGES,
  type ProjectMilestone,
  type ProjectRow,
  projectLaunches,
  projects,
} from '../db/schema/index';
import { conflict, notFound } from '../lib/errors';
import {
  AT_WORK,
  attemptOf,
  LANDED,
  mayWorkBeside,
  milestoneOf,
  projectRequestId,
  spendDay,
  stageKey,
} from './record';
import { workGoesOn } from './roadmap';
import { asWhombat, isEnded, lockProject, pause, saveOne } from './save';
import { tellLeadStarted, tellProject } from './tell';

const Id = z.string().min(1).max(64);
const ThreadId = z.string().min(1).max(300);
const Stage = z.enum(PROJECT_STAGES);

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
 * A second lead needs a different step of the same approved pair, in a different repository. A review round whose call
 * names a thread (`threadId`) goes to the stage's kept reviewer: that thread moves from the launch that last had it to
 * this one, so it stays one launch's, and the round is sent there under this launch's id.
 */
export const launchSent = defineCommand({
  name: 'project.launch_sent',
  schema: z.object({
    projectId: Id,
    milestoneId: Id,
    stage: Stage,
    attempt: z.number().int().min(1).max(1000),
    kind: z.enum(['lead', 'review']),
    /** The brief can predate the lock if the agent decided something during launch. */
    decisionCount: z.number().int().nonnegative().optional(),
    /** What the lead's brief said of a step working beside it. */
    beside: z.string().max(80).optional(),
    defaultReviewer: z.boolean().optional(),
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
    // Software development switched off is the pause of every project.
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
    // Let the next pass prepare a fresh launch if the owner just chose a reviewer.
    if (input.kind === 'review' && input.defaultReviewer && m.software?.[input.stage]?.reviewers.length)
      return { status: 'paused', requestId };
    // A later round sent to the stage's kept reviewer: only a thread an ended review of this stage holds.
    const keptThread =
      input.kind === 'review' && typeof input.call.threadId === 'string' ? input.call.threadId : null;
    let holder: string | null = null;
    if (keptThread) {
      const [held] = await tx
        .select()
        .from(projectLaunches)
        .where(
          and(
            eq(projectLaunches.connectionId, project.connectionId),
            eq(projectLaunches.threadId, keptThread),
          ),
        )
        .for('update');
      if (
        held?.projectId !== project.id ||
        held.milestoneId !== m.stepId ||
        held.stage !== input.stage ||
        held.kind !== 'review' ||
        held.state !== 'ended'
      )
        return { status: 'refused', requestId };
      holder = held.requestId;
    }
    if (input.kind === 'lead') {
      const others = await tx
        .select({ stepId: projectLaunches.milestoneId })
        .from(projectLaunches)
        .where(
          and(
            eq(projectLaunches.projectId, project.id),
            eq(projectLaunches.kind, 'lead'),
            inArray(projectLaunches.state, ['sent', 'started']),
            ne(projectLaunches.requestId, requestId),
          ),
        );
      for (const other of others) {
        const peer = milestoneOf(project, other.stepId);
        if (!peer || peer.stepId === m.stepId || !mayWorkBeside(project, peer, m))
          throw conflict('second_lead');
      }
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
    const sent: ProjectMilestone['handoffs'] =
      input.kind === 'review'
        ? { [stageKey(input.stage, 'ReviewSent')]: input.attempt }
        : {
            decisionsSent: input.decisionCount ?? project.decisions.length,
            ...(input.beside !== undefined ? { besideSent: input.beside } : {}),
          };
    await saveOne(
      tx,
      ctx,
      project,
      { ...m, handoffs: { ...m.handoffs, launchCappedDay: null, ...sent } },
      { day },
    );
    const call = { ...input.call, clientRequestId: requestId };
    // A thread is one launch's: the kept reviewer's moves to this round, which ends and settles it from now on.
    if (holder)
      await tx.update(projectLaunches).set({ threadId: null }).where(eq(projectLaunches.requestId, holder));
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
      ...(keptThread ? { threadId: keptThread } : {}),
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
    // A review round sent to the stage's kept reviewer thread rather than a launch of its own.
    const sentToKept = typeof row.call.threadId === 'string';
    // Ended while its call was out (the person withdrew the work): keep the thread T3 Code started, or the kept
    // reviewer that took the round, to stop it.
    if (row.state === 'ended' && input.threadId && (!row.threadId || (sentToKept && !row.answeredAt))) {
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
    // T3 Code didn't take the round for the kept reviewer: the launch ends and keeps its thread, which is settled as
    // any ended one, and the round goes to a fresh reviewer.
    if (sentToKept && !input.threadId) {
      await tx
        .update(projectLaunches)
        .set({ state: 'ended', answeredAt: ctx.now, endedAt: ctx.now })
        .where(eq(projectLaunches.requestId, row.requestId));
      return { state: 'ended' };
    }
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
      // Only a step that starts with the project says it started (the first, or one beside it): after that, the
      // agent's word that a step landed says what comes next, and the plan card shows the step at work. What is said is the last word a check-in counts from.
      const first =
        project.milestones[0]?.stepId === m.stepId ||
        (m.needs?.length === 0 && !project.milestones.some((x) => LANDED.includes(x.state)));
      // A /code prompt that was its own go-ahead: the agent's line in that turn already says it started, so a second
      // message saying the same thing seconds later would only repeat it.
      const says = first && !(project.approval?.message && row.attempt <= 1);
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
                    ...(first ? { progressAt: ctx.at } : {}),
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
