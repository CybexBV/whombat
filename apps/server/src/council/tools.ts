/**
 * The council's tools (docs/decisions/council.md CNL-S04): `council_start`, `council_note`, `council_tell`,
 * `council_finish` and `council_read`, in the person's own turns while a T3 Code connection manages. Each refusal says
 * in a line what to do instead; the agent passes it on in its own words.
 */
import type {
  CouncilFinishOutput,
  CouncilOkOutput,
  CouncilReadOutput,
  CouncilStartOutput,
  CouncilTellOutput,
  McpToolName,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { softwareForPlace } from '../code-projects/settings-overrides';
import { messages } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import { projectOfChatThread } from '../projects/context';
import { projectCouncilFor } from '../projects/councils';
import { loadPrincipalRow } from '../read/principals';
import { turnRuntime } from '../runtime/turn-runtime';
import { softwareFor } from '../software/choose';
import { PERSONS_TURN } from '../t3code/brief';
import { capabilities } from '../t3code/capabilities';
import { personWordsFor } from '../t3code/follow';
import { t3Projects } from '../t3code/project-repo';
import { isEffortOption, managedT3Connection, providersOf } from '../t3code/providers';
import { ownTurn } from '../vault/self-serve';
import { listOf } from './card';
import { finishCouncil, loadCouncil, noteCouncil, startCouncil } from './commands';
import { councilContext, councilOfThread } from './context';
import { chatSeat, pickSeats, T3_COUNCIL, t3CouncilSeats } from './members';
import { councilDefaults, findProject, launchLead, settleLead, stopThreads, tellLead } from './run';
import { lastT3Council } from './setups';

type Refusal = Extract<CouncilStartOutput, { status: 'refused' }>;
const refuse = (reason: Refusal['reason'], message: string): Refusal => ({
  status: 'refused',
  reason,
  message,
});

const opts = (ctx: ToolContext) => ({
  burrowId: ctx.burrowId,
  actorId: ctx.agentId,
  onBehalfOf: ctx.onBehalfOf,
});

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

/** A refusal from a commit's conflict, in words for the agent. */
function conflictText(err: unknown): { reason: Refusal['reason']; message: string } | null {
  if (!(err instanceof ApiError)) return null;
  if (err.code === 'not_found') return { reason: 'not_found', message: 'That council isn’t here.' };
  if (err.code !== 'conflict') return null;
  if (err.message === 'no_lead')
    return {
      reason: 'busy',
      message: 'This council has no T3 Code thread to tell: finish it with council_finish.',
    };
  return { reason: 'busy', message: err.message };
}

/** What the person wrote to start this turn, for the lead to read as it was asked; null in any other turn. */
const personWords = (ctx: ToolContext) =>
  personWordsFor(ctx.services.db, { agentId: ctx.agentId, dispatch: ctx.dispatch, reportTurn: false }).catch(
    () => null,
  );

/** The person's own turn, or a refusal: councils are theirs (CNL-05). */
async function personsTurn(ctx: ToolContext) {
  const turn = await ownTurn(ctx.services.db, ctx);
  return turn ?? null;
}

/** The note under a card when Settings' council can't sit now. */
const SETTINGS_SEATS_GONE =
  'The council in Settings → Software development can’t sit in T3 Code now, so T3 Code’s own council sits.';
/** … and when the project's own council can't. */
const PROJECT_SEATS_GONE =
  'This project’s own council can’t sit in T3 Code now, so T3 Code’s own council sits.';

const councilStart: ToolHandler<'council_start'> = async (ctx, input) => {
  const { services } = ctx;
  const turn = await personsTurn(ctx);
  if (!turn)
    return refuse('unavailable', 'A council is started only in a turn for the person, when they ask.');
  const connection = await managedT3Connection(services.db, ctx.burrowId);
  if (!connection)
    return refuse(
      'no_t3',
      'A council needs T3 Code connected at Manage: its members run as T3 Code threads on the person’s computer.',
    );
  const threadRootId = await threadOf(ctx);
  // A project's own wake starts only a council its approved roadmap names for the step at work: that was the ask.
  let forProject: Extract<Awaited<ReturnType<typeof projectCouncilFor>>, { ok: true }> | null = null;
  // A council's own wake in an open project's thread is the project's too: it can't start a council of its own.
  const wokenProject =
    ctx.dispatch.trigger === 'project' || ctx.dispatch.trigger === 'council'
      ? await projectOfChatThread(services.db, ctx.burrowId, ctx.dispatch.conversationId, threadRootId)
      : null;
  if (ctx.dispatch.trigger === 'project' || wokenProject) {
    // It decides what the roadmap asked; the project's own lead builds what it decided.
    if (input.kind === 'improve')
      return refuse(
        'limit',
        'A project’s council decides the question the roadmap names; it builds nothing itself.',
      );
    const project = wokenProject;
    const found = await projectCouncilFor(services.db, {
      burrowId: ctx.burrowId,
      projectId: project?.id ?? null,
      review: input.kind === 'review',
      title: input.title,
      at: services.clock().toISOString(),
      dispatchId: ctx.dispatch.id,
    });
    if (!found.ok) return refuse('limit', found.message);
    forProject = found;
  }
  // A project's council asks the roadmap's question as the person approved it.
  const question = forProject?.question ?? input.question;
  const software = await softwareFor(services, ctx.burrowId);
  // While software development is on, a change to code is a project: a council reviews, and its findings become one.
  if (input.kind === 'improve' && software)
    return refuse(
      'limit',
      'While software development is on, changes to code are projects: run this council as a review (kind "review"), and its findings become a project once the person says yes. Nothing started.',
    );
  const here = await councilOfThread(services.db, ctx.burrowId, ctx.dispatch.conversationId, threadRootId);
  if (here?.state === 'active')
    return refuse('busy', 'A council is already at work in this thread: finish or stop it first.');
  let providers: ReturnType<typeof providersOf>;
  try {
    providers = providersOf(await capabilities(services, connection, undefined, true));
  } catch {
    return refuse('unavailable', 'T3 Code can’t be reached now, so the council can’t start.');
  }
  let project: { id: string; title: string; root: string } | null = null;
  const review = forProject?.review;
  const target = review?.projectId ?? input.project;
  if (target) {
    const projects = await t3Projects(services, connection).catch(() => null);
    if (!projects) return refuse('unavailable', 'T3 Code can’t be reached now, so the council can’t start.');
    project = review ? (projects.find((p) => p.id === target) ?? null) : findProject(projects, target);
    if (!project)
      return refuse(
        'no_project',
        `T3 Code has no project “${target}”. Its projects: ${projects.map((p) => p.title).join(', ') || 'none'}. Clone or add it first (t3_project_clone, t3_project_create).`,
      );
  }
  // The council of the project it looks at: that code project's own when it has one, else Settings'.
  const place =
    project && software
      ? await softwareForPlace(services, ctx.burrowId, {
          connectionId: connection.id,
          t3ProjectId: project.id,
        })
      : null;
  const councilSetup = (place?.setup ?? software)?.council ?? null;
  // Who sits on it: the members the person named for this council alone, else the ones the project's settings or
  // Settings → Software development name, else T3 Code's own council (what its last council sat, else Whombat's
  // default; its lead sits its skill's members and the card follows). How it runs is the skill's too, unless those
  // settings or the person set rounds or a score.
  const settingsSeats = !input.members?.length && (councilSetup?.seats.length ?? 0) >= 2;
  const fromSettings = settingsSeats
    ? pickSeats(
        providers,
        (councilSetup?.seats ?? []).map((m) => ({
          provider: m.provider,
          model: m.model,
          effort: m.effort ?? undefined,
        })),
      )
    : null;
  // Settings' members that can't sit now give way to T3 Code's own council, and the card says so.
  const settingsNote =
    fromSettings && !fromSettings.ok
      ? [place?.overrides?.council ? PROJECT_SEATS_GONE : SETTINGS_SEATS_GONE]
      : [];
  const t3Council = !input.members?.length && !fromSettings?.ok;
  const picked = t3Council
    ? t3CouncilSeats(providers, await lastT3Council(services.db, ctx.burrowId))
    : (fromSettings ?? pickSeats(providers, input.members ?? []));
  if (!picked.ok) return refuse(picked.reason, picked.message);
  const seats = { ...picked, notes: [...settingsNote, ...picked.notes] };
  if (input.kind === 'improve' && !project)
    return refuse('no_project', 'A council that improves something needs its project in T3 Code: name it.');
  const made = councilDefaults({
    target: input.target ?? councilSetup?.target ?? undefined,
    rounds: input.rounds ?? councilSetup?.rounds ?? undefined,
  });
  // The lead is the chat's own AI, as this turn runs it; only a company T3 Code can't run gives way to the first seat.
  const builderSeat = 0;
  const agent = await loadPrincipalRow(services.db, ctx.agentId);
  const leadSeat = chatSeat(providers, turnRuntime(agent?.runtime, ctx.dispatch));
  const res = await services.pipeline.commit(
    startCouncil,
    {
      id: made.id,
      conversationId: ctx.dispatch.conversationId,
      threadRootId,
      personId: turn.person.id,
      connectionId: connection.id,
      project,
      kind: review ? 'review' : input.kind,
      title: input.title,
      question,
      intro: input.intro,
      seatNotes: seats.notes,
      seats: seats.seats,
      builderSeat,
      lead: leadSeat,
      setupName: t3Council ? T3_COUNCIL : null,
      target: made.target,
      roundsMax: made.roundsMax,
      goAllTheWay: input.goAllTheWay ?? false,
      forProject: forProject
        ? {
            projectId: forProject.projectId,
            stepId: forProject.stepId,
            title: input.title,
            reviewCommit: review?.commit,
          }
        : null,
    },
    opts(ctx),
  );
  if (res.status !== 'ok') return refuse('unavailable', res.message);
  const { council, lead } = res.result;
  // The tool's answer tells the agent how the start went: no wake for a lead that couldn't start.
  const started = await launchLead(services, council, lead, await personWords(ctx), review);
  const names = council.seats.map((seat) => seat.label);
  return {
    status: 'started',
    councilId: council.id as Extract<CouncilStartOutput, { status: 'started' }>['councilId'],
    members: council.seats.map((seat) => ({
      name: seat.label,
      provider: seat.providerName,
      effort: (seat.options.find((o) => isEffortOption(o.id))?.value as string | undefined) ?? null,
    })),
    // Your intro sits above the card and what T3 Code couldn't run as set under it: nothing goes in a reply of its own.
    message: started
      ? `The council is at work in T3 Code: ${t3Council ? `T3 Code’s own council sits on it (last time ${listOf(names)})` : `${listOf(names)} sit on it`}, and one thread leads it there.${seats.notes.length ? ` Under the card: ${seats.notes.join(' ')}` : ''} Post nothing else and end your turn with only NO_REPLY; you are woken here when the lead is done${council.kind === 'improve' && !council.goAllTheWay ? ' (first with the plan, for the person’s go-ahead)' : ''}.`
      : 'The council’s thread couldn’t start in T3 Code. Say why with council_finish (your summary goes under the card), then end your turn with only NO_REPLY.',
  };
};

/** The agent's council of this turn: by id, in this burrow and conversation. */
async function ownCouncil(ctx: ToolContext, councilId: string) {
  const council = await ctx.services.db.transaction((tx) => loadCouncil(tx, ctx.burrowId, councilId), {
    accessMode: 'read only',
  });
  if (!council || council.conversationId !== ctx.dispatch.conversationId) return null;
  return council;
}

const councilNote: ToolHandler<'council_note'> = async (ctx, input): Promise<CouncilOkOutput> => {
  const council = await ownCouncil(ctx, input.councilId);
  if (!council) return refuse('not_found', 'That council isn’t in this conversation.');
  if (council.state !== 'active')
    return refuse('busy', 'This council has ended: post your words as a reply.');
  try {
    await ctx.services.pipeline.commit(noteCouncil, input, opts(ctx));
  } catch (err) {
    const c = conflictText(err);
    if (c) return refuse(c.reason, c.message);
    throw err;
  }
  return {
    status: 'ok',
    message: 'It’s posted under the card. Post nothing else: end your turn with only NO_REPLY.',
  };
};

const councilTell: ToolHandler<'council_tell'> = async (ctx, input): Promise<CouncilTellOutput> => {
  const council = await ownCouncil(ctx, input.councilId);
  if (!council) return refuse('not_found', 'That council isn’t in this conversation.');
  if (council.state !== 'active')
    return refuse('busy', 'This council has ended: start a new one if more is wanted.');
  if (!council.builderThreadId)
    return refuse('busy', 'This council has no T3 Code thread to tell: finish it with council_finish.');
  try {
    // The go-ahead is the person's own: only the turn their message started passes it on.
    const goAhead = input.goAhead === true && council.stage === 'approve';
    if (goAhead && !PERSONS_TURN.has(ctx.dispatch.trigger))
      return refuse(
        'busy',
        'The go-ahead is the person’s: tell them the plan and ask, and pass their yes on in the turn they answer in.',
      );
    const told = await tellLead(ctx.services, council, {
      message: input.message,
      goAhead,
      personWords: await personWords(ctx),
    });
    if (!told.ok) return refuse('unavailable', told.message);
    return {
      status: 'told',
      message: told.goAhead
        ? 'The lead builds the plan now, and the council’s card says so. Post nothing else: end your turn with only NO_REPLY; you are woken here when it is done.'
        : council.stage === 'approve'
          ? 'The lead changes the plan and nothing is built yet; the council’s card says so. Post nothing else: end your turn with only NO_REPLY; you are woken here with the new plan.'
          : 'The lead has it and works on. Post nothing else: end your turn with only NO_REPLY; you are woken here when it is done.',
    };
  } catch (err) {
    const c = conflictText(err);
    if (c) return refuse(c.reason, c.message);
    throw err;
  }
};

const councilFinishTool: ToolHandler<'council_finish'> = async (ctx, input): Promise<CouncilFinishOutput> => {
  const { services } = ctx;
  const council = await ownCouncil(ctx, input.councilId);
  if (!council) return refuse('not_found', 'That council isn’t in this conversation.');
  if (council.state !== 'active') return refuse('busy', 'This council has ended already.');
  try {
    const res = await services.pipeline.commit(
      finishCouncil,
      {
        councilId: council.id,
        summary: input.summary,
        notes: input.notes ?? [],
        stopped: input.stopped ?? false,
        next: input.next ?? [],
      },
      opts(ctx),
    );
    if (res.status !== 'ok') return refuse('unavailable', res.message);
    // A lead still at work is told to stop (its reviewers with it); one that is done is tidied away in T3 Code.
    if (res.result.working.length)
      await stopThreads(services, council, res.result.working, 'The council finished.');
    else await settleLead(services, council);
    if (!res.result.messageId) return refuse('unavailable', 'The council ended, but its card is gone.');
    return {
      status: 'finished',
      messageId: res.result.messageId as Extract<CouncilFinishOutput, { status: 'finished' }>['messageId'],
      message:
        'Your conclusion is posted under the council’s card, and the person is told. End your turn with only NO_REPLY.',
    };
  } catch (err) {
    const c = conflictText(err);
    if (c) return refuse(c.reason, c.message);
    throw err;
  }
};

const councilRead: ToolHandler<'council_read'> = async (ctx, input): Promise<CouncilReadOutput> => {
  const { db } = ctx.services;
  const council = input.councilId
    ? await ownCouncil(ctx, input.councilId)
    : await councilOfThread(db, ctx.burrowId, ctx.dispatch.conversationId, await threadOf(ctx));
  if (!council) return refuse('not_found', 'There is no council in this thread.');
  const context = await councilContext(db, council, null);
  return context
    ? { status: 'ok', council: context }
    : refuse('unavailable', 'Its T3 Code connection is gone.');
};

export const COUNCIL_TOOL_HANDLERS = {
  council_start: councilStart,
  council_note: councilNote,
  council_tell: councilTell,
  council_finish: councilFinishTool,
  council_read: councilRead,
} as const satisfies { [K in McpToolName & `council_${string}`]: ToolHandler<K> };
