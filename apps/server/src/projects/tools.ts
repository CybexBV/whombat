/**
 * The agent's project tools (docs/decisions/projects.md): `project_start`, `project_brief`, `project_roadmap` and
 * `project_read`, served while projects are on and T3 Code manages. Briefing and drafting are the person's own turns'
 * (the interview); starting is too, or the wrap-up of a council the person asked for, and drafting also the wake that
 * brings back the read-only look the person's interview turn handed over (`start-gate.ts`); approving is never a tool.
 * A `/code` prompt sent to be merged starts a project whose brief is the prompt and whose one step the person's own
 * message may approve (`code.ts`). Each refusal says in a line what to do instead.
 */
import {
  isValidSensitivePath,
  type McpToolName,
  type ProjectAnswerOutput,
  type ProjectAskOutput,
  type ProjectBriefOutput,
  type ProjectDecideOutput,
  type ProjectLandedOutput,
  type ProjectOrderOutput,
  type ProjectPauseOutput,
  type ProjectReadOutput,
  type ProjectRoadmapOutput,
  type ProjectStartOutput,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { chatRoomOf, isProjectChat } from '../chats/rooms';
import { projectMemoryUpdate } from '../code-projects/memory';
import { projectMemoryForWork } from '../code-projects/memory-context';
import { projectThreadSay } from '../code-projects/say';
import { findProject } from '../council/run';
import { messages, type ProjectRow } from '../db/schema/index';
import { isThePerson } from '../domain/the-person';
import { ApiError } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import { PERSONS_TURN } from '../t3code/brief';
import { t3Projects } from '../t3code/project-repo';
import { managedT3Connection } from '../t3code/providers';
import { ownTurn } from '../vault/self-serve';
import { codePromptOf } from './code';
import { createProject, draftRoadmap, resumeProject, writeBrief } from './commands';
import { projectContext, projectOfChatThread } from './context';
import { pauseWork, stopForPause } from './controls';
import { confirmStepLanded } from './landed';
import { answerQuestion, askPerson, logDecision } from './questions';
import { loadProject } from './record';
import { reorderRoadmap } from './reorder';
import { missingOf } from './roadmap';
import { councilOriginOf, lookOriginsOf, mayDraftFromLook, mayStartProject } from './start-gate';

type Refusal = Extract<ProjectStartOutput, { status: 'refused' }>;
const refuse = (reason: Refusal['reason'], message: string): Refusal => ({
  status: 'refused',
  reason,
  message,
});

const opts = (ctx: ToolContext) => ({ burrowId: ctx.burrowId, actorId: ctx.agentId });

/** The thread this turn works in: its root, or the message it answers when that opens one. */
async function threadOf(ctx: ToolContext): Promise<string | null> {
  if (ctx.dispatch.threadRootId) return ctx.dispatch.threadRootId;
  if (!ctx.dispatch.messageId) return null;
  const [m] = await ctx.services.db
    .select({ id: messages.id, threadRootId: messages.threadRootId })
    .from(messages)
    .where(eq(messages.id, ctx.dispatch.messageId));
  return m ? (m.threadRootId ?? m.id) : null;
}

/**
 * The turn the person the Whombat is for started with their own message (never a member's, and never a turn Whombat
 * started for them, such as a project's own wake), or null.
 */
async function personsTurn(ctx: ToolContext) {
  if (!PERSONS_TURN.has(ctx.dispatch.trigger)) return null;
  const turn = await ownTurn(ctx.services.db, ctx);
  if (!turn || !(await isThePerson(ctx.services.db, ctx.burrowId, turn.person.id))) return null;
  return turn;
}

/**
 * A turn that may start a project, for the person the Whombat is for: their own turn, or the wake of a council they
 * started themselves, which carries on what they asked (“one round, then start the interview”). Null otherwise.
 */
async function startersTurn(ctx: ToolContext) {
  const council =
    ctx.dispatch.trigger === 'council' ? await councilOriginOf(ctx.services.db, ctx.dispatch) : null;
  if (!mayStartProject(ctx.dispatch, council)) return null;
  const turn = await ownTurn(ctx.services.db, ctx);
  if (!turn || !(await isThePerson(ctx.services.db, ctx.burrowId, turn.person.id))) return null;
  return turn;
}

/**
 * A turn that may draft `project`'s roadmap: the person's own; the wake that brings back the read-only look at the
 * repository their interview turn handed to T3 Code, so the roadmap goes up as soon as the look is in; the wrap-up of a
 * council they asked for, in the project's thread; or the project's own wake, which adds or changes a step when a pause
 * or a finding needs one. A draft is only offered: inside the brief it goes on under the Go ahead already given,
 * otherwise it waits for theirs on the plan card.
 */
async function draftersTurn(ctx: ToolContext, project: ProjectRow) {
  const inThread =
    ctx.dispatch.conversationId === project.conversationId &&
    ctx.dispatch.threadRootId === project.threadRootId;
  if (ctx.dispatch.trigger === 'project') return inThread ? project : null;
  if (ctx.dispatch.trigger === 'council') return inThread ? startersTurn(ctx) : null;
  if (ctx.dispatch.trigger !== 't3_thread') return personsTurn(ctx);
  const looks = await lookOriginsOf(ctx.services.db, ctx.dispatch.id);
  if (!mayDraftFromLook(ctx.dispatch, project, looks)) return null;
  const turn = await ownTurn(ctx.services.db, ctx);
  if (!turn || turn.person.id !== project.personId) return null;
  return (await isThePerson(ctx.services.db, ctx.burrowId, turn.person.id)) ? turn : null;
}

const missingText = (missing: readonly string[]) =>
  missing.length ? `Still missing: ${missing.join(', ')}.` : 'The brief is complete: draft the roadmap.';

/** The project the call names, or this thread's. */
async function projectFor(ctx: ToolContext, projectId?: string) {
  if (projectId) {
    const row = await loadProject(ctx.services.db, ctx.burrowId, projectId);
    return row && !row.endedAt ? row : null;
  }
  const thread = await threadOf(ctx);
  return projectOfChatThread(ctx.services.db, ctx.burrowId, ctx.dispatch.conversationId, thread);
}

const projectStart: ToolHandler<'project_start'> = async (ctx, input): Promise<ProjectStartOutput> => {
  if (!(await startersTurn(ctx)))
    return refuse(
      'not_now',
      'A project starts only in the person’s own turn, or once a council they asked for has finished (after council_finish). It didn’t start: don’t say it did; tell the person it starts as soon as they reply.',
    );
  const connection = await managedT3Connection(ctx.services.db, ctx.burrowId);
  if (!connection)
    return refuse('no_t3', 'A project needs T3 Code connected at Manage: its work runs there.');
  const thread = await threadOf(ctx);
  if (!thread)
    return refuse('not_now', 'Start a project in a thread of the person’s Chat or of a project’s chat.');
  const open = await projectOfChatThread(ctx.services.db, ctx.burrowId, ctx.dispatch.conversationId, thread);
  if (open) return refuse('busy', `This thread already has a project (${open.id}): carry on with it.`);
  // The person's /code prompt: its words, its T3 Code project and repository are the brief.
  const code = await codePromptOf(ctx.services.db, ctx);
  const prompt = code?.options.words ? await codePlace(ctx, connection, code) : null;
  if (prompt && 'status' in prompt) return prompt;
  const res = await ctx.services.pipeline.commit(
    createProject,
    {
      title: input.title,
      conversationId: ctx.dispatch.conversationId,
      threadRootId: thread,
      connectionId: connection.id,
      ...(input.success ? { success: input.success } : {}),
      ...(prompt ? { prompt } : {}),
    },
    opts(ctx),
  );
  if (res.status !== 'ok') return refuse('not_now', 'The project couldn’t start.');
  if (prompt && code)
    return {
      status: 'started',
      projectId: res.result.projectId,
      missing: [],
      message: `Whombat took the brief from the person’s /code prompt: its words are the goal (the builder reads them unchanged), with its T3 Code project${input.success ? '' : ' and “the change works as asked” as success'}. Don’t interview and don’t look first: draft the roadmap now with project_roadmap, one milestone whose stages fit the work (bugfix for something broken, else what it changes), its doneCheck what the prompt says done is, and paths when you can tell. ${code.options.goOn ? 'They let it go on with its recommendations, so it starts as soon as it is drafted.' : 'It then waits for their Go ahead on the plan card.'}`,
    };
  const missing = missingOf({
    brief: input.success ? { success: input.success } : {},
    t3ProjectId: null,
    repo: null,
  });
  return {
    status: 'started',
    projectId: res.result.projectId,
    missing,
    message: `For a small, clear change keep your recommendation with project_brief now and start the read-only look; otherwise interview the person: every open choice at once in one short numbered list, each with your suggestion, and one quick reply that takes all your suggestions, in their language. ${missingText(missing)}`,
  };
};

/**
 * Where the person's /code prompt runs: the T3 Code project they chose and its GitHub repository, with the prompt's
 * words; a refusal when the connection or project changed since, or the project has no repository to land on.
 */
async function codePlace(
  ctx: ToolContext,
  connection: NonNullable<Awaited<ReturnType<typeof managedT3Connection>>>,
  code: NonNullable<Awaited<ReturnType<typeof codePromptOf>>>,
): Promise<
  { messageId: string; words: string; t3ProjectId: string; repo: string } | ReturnType<typeof refuse>
> {
  const { options } = code;
  if (options.connectionId !== connection.id || !options.words)
    return refuse(
      'no_t3',
      'T3 Code was connected again since the person sent this prompt: nothing started. Ask them to send it again.',
    );
  const found = (await t3Projects(ctx.services, connection)).find((p) => p.id === options.projectId);
  if (!found)
    return refuse(
      'not_found',
      'T3 Code no longer has the project the prompt was sent to: nothing started. Tell the person in a line.',
    );
  if (!found.repo)
    return refuse(
      'missing',
      'That T3 Code project has no GitHub repository, and a project’s work lands on GitHub: nothing started. Tell the person in a line that sent without Merge it runs as one T3 Code thread whose work stays on its branch.',
    );
  return { messageId: code.messageId, words: options.words, t3ProjectId: found.id, repo: found.repo };
}

const projectBrief: ToolHandler<'project_brief'> = async (ctx, input): Promise<ProjectBriefOutput> => {
  const turn = await startersTurn(ctx);
  if (!turn)
    return refuse(
      'not_now',
      'The brief is written in the person’s own turns, or once a council they asked for has finished.',
    );
  const project = await projectFor(ctx, input.projectId);
  // A council's wrap-up writes the brief of its own thread's project only.
  const elsewhere =
    ctx.dispatch.trigger === 'council' &&
    (project?.conversationId !== ctx.dispatch.conversationId ||
      project?.threadRootId !== ctx.dispatch.threadRootId);
  if (!project || elsewhere) return refuse('not_found', 'That project isn’t here.');
  let place: { connectionId: string; t3ProjectId: string; repo: string } | undefined;
  if (input.project) {
    const connection = await managedT3Connection(ctx.services.db, ctx.burrowId);
    if (!connection) return refuse('no_t3', 'T3 Code isn’t connected at Manage.');
    const found = findProject(await t3Projects(ctx.services, connection), input.project);
    if (!found) return refuse('not_found', 'T3 Code has no project by that name: ask which one it is.');
    if (!found.repo)
      return refuse(
        'missing',
        'That T3 Code project has no GitHub repository: the work must land on GitHub.',
      );
    place = { connectionId: connection.id, t3ProjectId: found.id, repo: found.repo };
  }
  const { projectId: _id, project: _p, ...brief } = input;
  const res = await ctx.services.pipeline.commit(
    writeBrief,
    { projectId: project.id, brief, ...(place ? { place } : {}) },
    opts(ctx),
  );
  if (res.status !== 'ok') return refuse('not_now', 'The brief couldn’t be kept.');
  // The interview can use the memory as soon as the project has a destination in this thread.
  const memory =
    place &&
    turn.conversation.dmPersonId === turn.person.id &&
    (chatRoomOf(turn.conversation) === 'chat' || isProjectChat(turn.conversation)) &&
    (!ctx.dispatch.askedById || ctx.dispatch.askedById === turn.person.id) &&
    project.conversationId === ctx.dispatch.conversationId &&
    project.threadRootId === ctx.dispatch.threadRootId
      ? await projectMemoryForWork(ctx.services.db, { burrowId: ctx.burrowId, ...place })
      : null;
  return {
    status: 'ok',
    missing: res.result.missing,
    message: [missingText(res.result.missing), memory].filter(Boolean).join('\n'),
  };
};

const projectRoadmap: ToolHandler<'project_roadmap'> = async (ctx, input): Promise<ProjectRoadmapOutput> => {
  const project = await loadProject(ctx.services.db, ctx.burrowId, input.projectId);
  if (!(await (project && !project.endedAt ? draftersTurn(ctx, project) : personsTurn(ctx))))
    return refuse(
      'not_now',
      'The roadmap is drafted in the person’s own turns, when the look at the code their interview asked for is back, at the end of a council they asked for, or in the project’s own wake in its thread.',
    );
  if (!project || project.endedAt) return refuse('not_found', 'That project isn’t here.');
  const badSensitive = [
    ...(input.sensitive ?? []),
    ...input.milestones.flatMap((m) => m.sensitive ?? []),
  ].filter((p) => !isValidSensitivePath(p));
  if (badSensitive.length)
    return refuse(
      'missing',
      `sensitive takes repo-relative file or folder paths (like "apps/server/src/db/" or "package.json"), not sentences (${badSensitive.slice(0, 2).join('; ')}). Put behavioural rules in the brief’s constraints instead.`,
    );
  const unchecked = input.milestones.filter((m) => m.stages.includes('optimisation') && !m.check);
  if (unchecked.length)
    return refuse(
      'missing',
      `An optimisation stage needs its named check and target (${unchecked.map((m) => m.title).join(', ')}).`,
    );
  let places: Record<string, { t3ProjectId: string; repo: string }> | undefined;
  if (input.milestones.some((m) => m.project)) {
    const connection = await managedT3Connection(ctx.services.db, ctx.burrowId);
    if (!connection) return refuse('no_t3', 'T3 Code isn’t connected at Manage.');
    const list = await t3Projects(ctx.services, connection);
    places = {};
    for (let i = 0; i < input.milestones.length; i++) {
      const name = input.milestones[i]?.project;
      if (!name) continue;
      const found = findProject(list, name);
      if (!found) return refuse('not_found', `T3 Code has no project called “${name}” (milestone ${i + 1}).`);
      if (!found.repo)
        return refuse('missing', `T3 Code project “${name}” has no GitHub repository (milestone ${i + 1}).`);
      places[String(i)] = { t3ProjectId: found.id, repo: found.repo };
    }
  }
  // In the turn of the person's /code prompt the project came from, their message may approve its first draft.
  const code = project.brief.fromPrompt ? await codePromptOf(ctx.services.db, ctx) : null;
  const byPrompt = code?.messageId === project.brief.fromPrompt ? code : null;
  try {
    const res = await ctx.services.pipeline.commit(
      draftRoadmap,
      { ...input, ...(places ? { places } : {}), ...(byPrompt ? { byPrompt: byPrompt.messageId } : {}) },
      opts(ctx),
    );
    if (res.status !== 'ok') return refuse('not_now', 'The roadmap couldn’t be drafted.');
    return {
      status: 'drafted',
      planId: res.result.planId,
      message: res.result.byPrompt
        ? 'The person gave their go-ahead with the /code prompt, so the step starts now. Tell them in one short line that T3 Code is on it and that you’ll say here when it has landed; don’t ask them to press anything.'
        : byPrompt?.options.goOn && res.result.waits
          ? 'The roadmap is on the plan card and waits for the person’s Go ahead: their /code prompt goes ahead by itself only as one step in its own repository, with its words as the goal and Settings’ builders. Tell them in a line what it holds.'
          : res.result.waits
            ? 'The roadmap is on the plan card. Tell the person in a line or two what it holds; they approve it with Go ahead there.'
            : res.result.paused
              ? 'The change is on the plan card under the approval the person already gave, and the project stays paused: it goes on when they tell you to carry on. Tell them in one line what changed and recommend carrying on.'
              : 'The change is on the plan card and goes on under the approval the person already gave: nothing waits for them. Tell them in one line what changed and why; don’t ask them to press anything.',
    };
  } catch (err) {
    if (err instanceof ApiError && err.message === 'started')
      return refuse(
        'busy',
        'A milestone that is at work or landed stays in the roadmap under its own title, stages, repository and done check: keep it and redraft around it (a stopped or failed milestone can be changed).',
      );
    const order = orderRefusal(err);
    if (order) return order;
    if (err instanceof ApiError && err.message === 'unchecked')
      return refuse('missing', 'An optimisation stage needs its named check and target.');
    if (err instanceof ApiError && err.message === 'missing') {
      const missing = missingOf(project);
      return refuse('missing', `The roadmap waits for a complete brief. ${missingText(missing)}`);
    }
    throw err;
  }
};

/** Why an order of steps was refused, in words the agent can act on; null when it wasn't the order. */
function orderRefusal(err: unknown) {
  if (!(err instanceof ApiError)) return null;
  if (err.message === 'parallel') {
    const { first, second, overlap } = err.extra.details as {
      first: number;
      second: number;
      overlap: string[] | null;
    };
    const why = overlap ? ` Their paths overlap: ${JSON.stringify(overlap)}.` : '';
    return refuse(
      'missing',
      `Steps ${first} and ${second} can’t work beside each other.${why} Check the repository findings first. Give each step precise paths covering all its edits. Use after only for a real dependency or unavoidable overlap.`,
    );
  }
  if (err.message === 'held') {
    const details = (err.extra.details ?? {}) as { step?: number; project?: string };
    return refuse(
      'busy',
      `Another project, “${details.project ?? '?'}”, works in the new folders of step ${details.step ?? '?'} now. Leave them out of that step, or set them once that project’s step there is done.`,
    );
  }
  if (err.message === 'pair')
    return refuse(
      'missing',
      `Step ${String(err.extra.details ?? '?')} can’t run beside the step before it that way. Use after and paths instead of parallelWithPrevious.`,
    );
  if (err.message === 'after')
    return refuse(
      'missing',
      'A step’s after names only steps on the roadmap before it, by number (1 is the first).',
    );
  return null;
}

const projectOrder: ToolHandler<'project_order'> = async (ctx, input): Promise<ProjectOrderOutput> => {
  if (!(await projectsTurn(ctx, input.projectId)))
    return refuse('not_now', 'A project’s order is set in its own turns.');
  try {
    const res = await ctx.services.pipeline.commit(reorderRoadmap, input, opts(ctx));
    if (res.status !== 'ok') return refuse('not_now', 'The order couldn’t be set.');
    return {
      status: 'drafted',
      message: !res.result.changed
        ? 'The roadmap already has that order: nothing changed.'
        : res.result.waits
          ? 'The new order is on the plan card. Tell the person in a line or two which steps can run at the same time; they approve it with Go ahead there, and the step at work goes on meanwhile.'
          : 'The new order is on the plan card and goes on under the approval the person already gave. Tell them in one line which steps now run at the same time; don’t ask them to press anything.',
    };
  } catch (err) {
    const order = orderRefusal(err);
    if (order) return order;
    if (err instanceof ApiError && err.message === 'no_roadmap')
      return refuse('not_found', 'This project has no roadmap yet: draft it with project_roadmap.');
    throw err;
  }
};

const projectRead: ToolHandler<'project_read'> = async (ctx, input): Promise<ProjectReadOutput> => {
  const project = await projectFor(ctx, input.projectId);
  if (!project) return refuse('not_found', 'There is no project here.');
  return { status: 'ok', project: await projectContext(ctx.services.db, project) };
};

/** The person's own turn, or the project's own wake (Whombat woke its agent for it). */
async function projectsTurn(ctx: ToolContext, projectId: string) {
  const project = await loadProject(ctx.services.db, ctx.burrowId, projectId);
  if (!project || project.endedAt) return null;
  // The project's wake, or a wake for a council in its thread (that council's decision is logged then).
  if (ctx.dispatch.trigger === 'project' || ctx.dispatch.trigger === 'council') {
    const ours =
      ctx.dispatch.conversationId === project.conversationId &&
      ctx.dispatch.threadRootId === project.threadRootId;
    return ours ? project : null;
  }
  return (await personsTurn(ctx)) ? project : null;
}

const projectDecide: ToolHandler<'project_decide'> = async (ctx, input): Promise<ProjectDecideOutput> => {
  const project = await projectsTurn(ctx, input.projectId);
  if (!project) return refuse('not_now', 'A project’s decisions are logged in its own turns.');
  const res = await ctx.services.pipeline.commit(logDecision, input, opts(ctx));
  if (res.status !== 'ok') return refuse('not_now', 'The decision couldn’t be logged.');
  return {
    status: 'logged',
    decisionId: res.result.decisionId,
    message: 'Logged. No need to tell the person about a small one.',
  };
};

const projectAsk: ToolHandler<'project_ask'> = async (ctx, input): Promise<ProjectAskOutput> => {
  const project = await projectsTurn(ctx, input.projectId);
  if (!project) return refuse('not_now', 'Questions for the person are queued in the project’s own turns.');
  const res = await ctx.services.pipeline.commit(askPerson, input, opts(ctx));
  if (res.status !== 'ok') return refuse('not_now', 'The question couldn’t be queued.');
  return {
    status: 'queued',
    questionId: res.result.questionId,
    message:
      'Queued. Whombat sends the waiting questions together, at most once a day: don’t ask it in the chat.',
  };
};

const projectAnswer: ToolHandler<'project_answer'> = async (ctx, input): Promise<ProjectAnswerOutput> => {
  if (!(await personsTurn(ctx)))
    return refuse('not_now', 'Only the person’s own words answer their questions.');
  const project = await loadProject(ctx.services.db, ctx.burrowId, input.projectId);
  if (!project || project.endedAt) return refuse('not_found', 'That project isn’t here.');
  try {
    const res = await ctx.services.pipeline.commit(answerQuestion, input, opts(ctx));
    if (res.status !== 'ok') return refuse('not_now', 'The answer couldn’t be kept.');
    return { status: 'ok', open: res.result.open, message: 'Kept as the person’s decision.' };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'not_found')
      return refuse('not_found', 'No question by that id was sent to the person.');
    throw err;
  }
};

const projectPause: ToolHandler<'project_pause'> = async (ctx, input): Promise<ProjectPauseOutput> => {
  if (!(await personsTurn(ctx)))
    return refuse('not_now', 'Only the person pauses a project or lets it go on, in their own turn.');
  const project = await loadProject(ctx.services.db, ctx.burrowId, input.projectId);
  if (!project || project.endedAt) return refuse('not_found', 'That project isn’t here.');
  // The person's pause stops what works on it now, as the card's Pause does.
  const res = input.pause
    ? await ctx.services.pipeline.commit(pauseWork, { projectId: project.id }, opts(ctx))
    : await ctx.services.pipeline.commit(resumeProject, { projectId: project.id }, opts(ctx));
  if (res.status !== 'ok') return refuse('not_now', 'That couldn’t be done now.');
  if (input.pause && 'stop' in res.result) await stopForPause(ctx.services, project.id, res.result.stop);
  const after = await loadProject(ctx.services.db, ctx.burrowId, project.id);
  const state = after?.state ?? project.state;
  const resumed = !input.pause && (res.result as { resumed?: boolean }).resumed === true;
  const paused = input.pause && (res.result as { paused?: boolean }).paused === true;
  return {
    status: 'ok',
    state,
    message: input.pause
      ? paused
        ? 'Paused: its builder and reviewers stopped, and nothing of it starts until the person lets it go on.'
        : 'It wasn’t running.'
      : !resumed
        ? 'It wasn’t paused.'
        : state === 'roadmap'
          ? 'It goes on, but its roadmap changed: it waits for the person’s Go ahead first.'
          : 'It goes on from where it was.',
  };
};

const projectLanded: ToolHandler<'project_landed'> = async (ctx, input): Promise<ProjectLandedOutput> => {
  if (!(await personsTurn(ctx)))
    return refuse(
      'not_now',
      'Only the person’s own turn confirms a step already landed on the default branch.',
    );
  const project = await loadProject(ctx.services.db, ctx.burrowId, input.projectId);
  if (!project || project.endedAt) return refuse('not_found', 'That project isn’t here.');
  return confirmStepLanded(ctx.services, project, input, opts(ctx));
};

export const PROJECT_TOOL_HANDLERS = {
  project_start: projectStart,
  project_brief: projectBrief,
  project_roadmap: projectRoadmap,
  project_order: projectOrder,
  project_read: projectRead,
  project_decide: projectDecide,
  project_ask: projectAsk,
  project_answer: projectAnswer,
  project_pause: projectPause,
  project_landed: projectLanded,
  project_thread_say: projectThreadSay,
  project_memory_update: projectMemoryUpdate,
} as const satisfies { [K in McpToolName & `project_${string}`]: ToolHandler<K> };
