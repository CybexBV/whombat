/**
 * A project's decisions and the questions for its person (docs/decisions/projects.md): small decisions and councils'
 * outcomes logged with their reason, product choices queued with Whombat's recommendation and sent together at most
 * once a day, and the person's answers kept as their decisions.
 */
import { PROJECT_FIELD_MAX, projectsOn } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { councilById } from '../council/reads';
import { type ProjectMilestone, projectLaunches, projects } from '../db/schema/index';
import { conflict, notFound } from '../lib/errors';
import { asWhombat, isEnded, lockProject } from './commands';
import { AT_WORK, landingCommit, milestoneOf } from './record';
import { tellBundle } from './tell';

const Id = z.string().min(1).max(64);

/** A bundle's id: the day it went out (at most one a day). Pure. */
export const bundleOf = (at: string) => `b-${at.slice(0, 10)}`;

/** Acknowledging a steer must neither advance a replacement lead nor count as progress by the builder. */
export const decisionSent = defineCommand({
  name: 'project.decision_sent',
  schema: z.object({
    projectId: Id,
    requestId: Id,
    count: z.number().int().positive().optional(),
    /** What the builder was told of a step working beside it. */
    beside: z.string().max(4000).optional(),
  }),
  async apply(tx, ctx, input) {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const [launch] = await tx
      .select()
      .from(projectLaunches)
      .where(eq(projectLaunches.requestId, input.requestId));
    if (launch?.projectId !== project.id || launch.kind !== 'lead' || launch.state !== 'started') return;
    const m = milestoneOf(project, launch.milestoneId);
    if (!m) return;
    if (input.beside !== undefined) m.handoffs.besideSent = input.beside;
    const { count } = input;
    if (
      count !== undefined &&
      count <= project.decisions.length &&
      Number(m.handoffs.decisionsSent ?? 0) < count
    )
      m.handoffs.decisionsSent = count;
    await tx.update(projects).set({ milestones: project.milestones }).where(eq(projects.id, project.id));
  },
});

/** Logs a decision of the project's: a small one with its reason, or a council's outcome. */
export const logDecision = defineCommand({
  name: 'project.decide',
  schema: z.object({
    projectId: Id,
    level: z.enum(['small', 'council']),
    councilId: Id.optional(),
    blocking: z.boolean().optional(),
    title: z.string().trim().min(1).max(160),
    choice: z.string().trim().min(1).max(PROJECT_FIELD_MAX),
    why: z.string().trim().min(1).max(PROJECT_FIELD_MAX),
  }),
  async apply(tx, ctx, input): Promise<{ decisionId: string }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    // A landing condition belongs to the step whose council set it; any other decision is the project's.
    let owner: ProjectMilestone | undefined;
    if (input.blocking) {
      const m = project.milestones.find(
        (x) => AT_WORK.includes(x.state) && x.councils.some((c) => c.councilId === input.councilId),
      );
      const entry = m?.councils.find((c) => c.councilId === input.councilId);
      if (
        input.level !== 'council' ||
        !m ||
        !entry?.councilId ||
        m.state === 'landing' ||
        (await councilById(tx, entry.councilId))?.state !== 'active'
      )
        throw conflict('Record a landing condition on this step’s active council before council_finish.');
      entry.hold = {
        ...entry.hold,
        commit: entry.reviewCommit ?? landingCommit(m),
        condition: [...new Set([entry.hold?.condition, input.choice].filter(Boolean))].join('\n'),
      };
      owner = m;
    }
    const id = `dec-${project.decisions.length + 1}`;
    const decisions = [
      ...project.decisions,
      {
        id,
        level: input.level,
        ...(input.councilId ? { councilId: input.councilId } : {}),
        ...(owner ? { stepId: owner.stepId } : {}),
        title: input.title,
        choice: input.choice,
        why: input.why,
        at: ctx.at,
      },
    ];
    await tx
      .update(projects)
      .set({ decisions, ...(input.blocking ? { milestones: project.milestones } : {}), updatedAt: ctx.now })
      .where(eq(projects.id, project.id));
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
