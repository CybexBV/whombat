/**
 * Project wake and activity commands (split from `commands.ts` to keep command modules focused).
 */
import { projectsOn } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { projects } from '../db/schema/index';
import { wakeQuietly } from '../domain/wake';
import { loadPrincipalRow } from '../read/principals';
import { DAY_CAPS, dayOf, milestoneOf, RESERVED_EVENT_WAKES, spendDay } from './record';
import { asWhombat, lockProject } from './save';
import { offerPictures } from './shots';

const Id = z.string().min(1).max(64);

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
    // A stall is measured from the step's last job event: one that came since makes it no stall.
    if (input.key.startsWith('woke:stall:') && m.handoffs.eventAt !== input.key.slice('woke:stall:'.length))
      return { status: 'seen' };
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
        ? {
            ...x,
            handoffs: {
              ...x.handoffs,
              [input.key]: woken.dispatchId,
              progressAt: ctx.at,
              // Its council starts now: the wait for its turn is over and its clock starts again.
              ...(input.key.startsWith('woke:council:') ? { eventAt: ctx.at } : {}),
            },
          }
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
    /** A completed/idle run that ended without a reply from that run: kept once with when it was first seen. */
    silentEnd: z.string().max(700).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ noted: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (!m) return { noted: false };
    if (input.silentEnd) {
      if (
        m.handoffs.silentEnd === input.silentEnd &&
        typeof m.handoffs.silentEndSince === 'string' &&
        Number.isFinite(Date.parse(m.handoffs.silentEndSince))
      )
        return { noted: false };
      // Do not move `eventAt`: a run that repeatedly flips between completed and running must still hit the stall limit.
      const next = {
        ...m,
        handoffs: { ...m.handoffs, silentEnd: input.silentEnd, silentEndSince: ctx.at },
      };
      await tx
        .update(projects)
        .set({
          milestones: project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
          updatedAt: ctx.now,
        })
        .where(eq(projects.id, project.id));
      return { noted: true };
    }
    const activity = input.activity !== undefined ? input.activity : (m.handoffs.activity ?? null);
    const hadSilent = m.handoffs.silentEnd != null || m.handoffs.silentEndSince != null;
    if (!input.moved && !hadSilent && m.handoffs.items === input.items && m.handoffs.activity === activity)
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
        ...(hadSilent ? { silentEnd: null, silentEndSince: null } : {}),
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
