/**
 * What Whombat tells the person about their project (docs/decisions/projects.md): one short line in the project's
 * thread, as their assistant, inside the commit that paused it or made it wait, with a notification. Never asks the
 * agent anything (no turn), and never says more than the person needs to act.
 */
import { eq } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import {
  type ProjectMilestone,
  type ProjectQuestion,
  type ProjectRow,
  type ProjectStage,
  plans,
} from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { agentContext } from '../guides/place';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { loadConversationRow } from '../read/conversations';
import { loadAgentRow } from '../read/principals';

export type ProjectNotice =
  | 'project.paused.signin'
  | 'project.paused.launchLost'
  | 'project.paused.tries'
  | 'project.paused.stageTries'
  | 'project.paused.landedDiffers'
  | 'project.paused.landedEarly'
  | 'project.paused.model'
  | 'project.capped.launches'
  | 'project.model.fellBack'
  | 'project.model.gone'
  | 'project.passed.design'
  | 'project.passed.contract'
  | 'project.passed.sensitive'
  | 'project.finished'
  | 'project.milestone.started'
  | 'project.milestone.startedWith'
  | 'project.stage.moved'
  | 'project.stage.movedWith';

const STAGE_KEY: Record<ProjectStage, ServerMessageKey> = {
  design: 'project.stage.design',
  contract: 'project.stage.contract',
  backend: 'project.stage.backend',
  frontend: 'project.stage.frontend',
  optimisation: 'project.stage.optimisation',
};

/** The localized name of a milestone stage. Pure. */
export const stageWord = (locale: string | null, stage: ProjectStage) => tServer(locale, STAGE_KEY[stage]);

/** The step's number on the plan, for the person: its place among the milestones. Pure. */
export const stepNumber = (project: Pick<ProjectRow, 'milestones'>, stepId: string | null | undefined) =>
  Math.max(1, project.milestones.findIndex((m) => m.stepId === stepId) + 1);

/** Posts `notice` in the project's thread. Nothing when the thread's Chat or the agent is gone. */
export async function tellProject(
  ctx: ApplyContext,
  project: Pick<ProjectRow, 'burrowId' | 'conversationId' | 'threadRootId' | 'title' | 'milestones'>,
  notice: ProjectNotice,
  stepId?: string | null,
  vars: Record<string, string> = {},
  opts: { notify?: boolean } = {},
): Promise<void> {
  const conversation = await loadConversationRow(ctx.tx, project.conversationId);
  const agent = await loadAgentRow(ctx.tx, project.burrowId);
  if (!conversation || !agent) return;
  const locale = await burrowLocale(ctx.services, project.burrowId);
  const text = tServer(locale, notice, {
    ...vars,
    title: project.title,
    step: stepNumber(project, stepId),
  });
  const notify = opts.notify !== false;
  await postMessage(agentContext(ctx, agent), {
    conversation,
    threadRootId: project.threadRootId,
    text,
    dispatch: false,
    notify,
    notifyDmPerson: notify,
  });
}

/** Announces that a milestone's lead started work, quietly so the thread stays alive without buzzing. */
export async function tellLeadStarted(
  ctx: ApplyContext,
  project: Pick<
    ProjectRow,
    'burrowId' | 'conversationId' | 'threadRootId' | 'title' | 'planId' | 'milestones'
  >,
  m: Pick<ProjectMilestone, 'stepId' | 'software'>,
  stage: ProjectStage,
): Promise<void> {
  const [planRow] = project.planId
    ? await ctx.tx.select({ steps: plans.steps }).from(plans).where(eq(plans.id, project.planId))
    : [];
  const stepTitle = planRow?.steps.find((s) => s.id === m.stepId)?.title ?? project.title;
  const locale = await burrowLocale(ctx.services, project.burrowId);
  const builder = m.software?.[stage]?.builder?.modelLabel ?? null;
  await tellProject(
    ctx,
    project,
    builder ? 'project.milestone.startedWith' : 'project.milestone.started',
    m.stepId,
    { stepTitle, stage: stageWord(locale, stage), ...(builder ? { builder } : {}) },
    { notify: false },
  );
}

/** Announces quietly that a milestone moved from one stage to the next. */
export async function tellStageMoved(
  ctx: ApplyContext,
  project: Pick<ProjectRow, 'burrowId' | 'conversationId' | 'threadRootId' | 'title' | 'milestones'>,
  stepId: string,
  from: ProjectStage,
  to: ProjectStage,
  builder?: string | null,
): Promise<void> {
  const locale = await burrowLocale(ctx.services, project.burrowId);
  await tellProject(
    ctx,
    project,
    builder ? 'project.stage.movedWith' : 'project.stage.moved',
    stepId,
    { from: stageWord(locale, from), to: stageWord(locale, to), ...(builder ? { builder } : {}) },
    { notify: false },
  );
}

/** The notice a pause tells, by its reason; none for a pause the person made themselves. */
export const PAUSE_NOTICE: Record<string, ProjectNotice> = {
  signin: 'project.paused.signin',
  launch_lost: 'project.paused.launchLost',
  tries: 'project.paused.tries',
  stage_tries: 'project.paused.stageTries',
  landed_differs: 'project.paused.landedDiffers',
  landed_early: 'project.paused.landedEarly',
  model: 'project.paused.model',
};

/**
 * Posts the questions waiting for the person in the project's thread, each with Whombat's recommendation, as one
 * message: they answer in the chat, and the agent keeps their answers.
 */
export async function tellBundle(
  ctx: ApplyContext,
  project: Pick<ProjectRow, 'burrowId' | 'conversationId' | 'threadRootId' | 'title'>,
  questions: readonly Pick<ProjectQuestion, 'question' | 'recommendation'>[],
): Promise<void> {
  const conversation = await loadConversationRow(ctx.tx, project.conversationId);
  const agent = await loadAgentRow(ctx.tx, project.burrowId);
  if (!conversation || !agent) return;
  const locale = await burrowLocale(ctx.services, project.burrowId);
  const text = [
    tServer(locale, 'project.bundle.intro', { title: project.title }),
    ...questions.map((q, i) =>
      tServer(locale, 'project.bundle.item', {
        n: i + 1,
        question: q.question,
        recommendation: q.recommendation,
      }),
    ),
  ].join('\n');
  await postMessage(agentContext(ctx, agent), {
    conversation,
    threadRootId: project.threadRootId,
    text,
    dispatch: false,
    notifyDmPerson: true,
  });
}
