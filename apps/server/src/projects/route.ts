/**
 * Every change to code is a project while software development is on (docs/decisions/projects.md): in a turn for the
 * person, new work for T3 Code that would change code is refused with what to do instead. Their own turn starts the
 * project; a wake for them (a look back, a yes, a reminder) can't, so the agent recommends it and the person's answer
 * starts it. Looks (a question that changes nothing), steering a job at work, answering its plan and a follow-up on a
 * job that ran go on as before, and so does every turn that isn't the person's (an automation's step, a member's ask,
 * a report), a report's fix that didn't land, the fix a website report was handed over for, a `/code` prompt that
 * leaves its work on a branch for the person (Merge off), and a release or hands-on job the agent names as a one-off:
 * those keep the single T3 Code job. A `/code` prompt sent to be merged is a project of one step (`code.ts`).
 */
import { projectsOn } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { burrows, dispatches, messages } from '../db/schema/index';
import { promptOptionsOf } from '../domain/agent-brief';
import { isThePerson } from '../domain/the-person';
import type { ToolContext } from '../mcp/tools';
import type { Services } from '../services';
import { handoverWatch } from '../t3code/reads';
import { ownTurn } from '../vault/self-serve';
import { codePromptOf } from './code';
import { projectOfChatThread } from './context';
import { councilOriginOf, mayStartProject } from './start-gate';

/** Work that is one job by nature, never a project: shipping a release, or work on a device in the person's hands. */
export const ONE_OFFS = ['release', 'hands-on'] as const;

/**
 * Wakes that work for the person without being their turn: a look or job back, their yes, a reminder they set, a job's
 * note, more detail they asked for, their project. A change found there is still a project, which only their own turn
 * starts. Automations, Looks, checklist tasks and website reports keep their own ways.
 */
const PERSONS_WAKES: ReadonlySet<string> = new Set([
  't3_thread',
  'approval_granted',
  'task_finished',
  'notify',
  'schedule',
  'expand',
  'project',
]);

const START_TEXT =
  'While software development is on, every change to code is a project. Start one in this thread with project_start: for a small, clear change keep your own recommendation with project_brief in the same turn and look at the code read-only at once, so the roadmap goes up for their Go ahead. Only shipping a release or work on a device in their hands is a job of its own (oneOff "release" or "hands-on"). Nothing ran.';

const LOOK_TEXT =
  'That thread only looked at the code and has ended. To ask it more, send with workKind "research"; a change to the code is a project (project_start). Nothing ran.';

const WAKE_TEXT =
  'While software development is on, every change to code is a project, and only the person’s own message starts one. Say in a line what you recommend and end with a REPLIES line whose first reply asks for it (in a council, inside council_finish): their answer starts the project. Nothing ran.';

const CODE_TEXT =
  'While software development is on, a /code prompt sent to be merged runs as a project of one step in this thread, not as a T3 Code thread of its own: project_start (Whombat takes the brief from the prompt), then project_roadmap with its one step in the same turn. No interview and no look first. Nothing ran.';

const REDRAFT_TEXT =
  'This thread is a project, and its builders make every change in it: add or change a step with project_roadmap (a change inside the brief needs no new Go ahead), or log a direction for the builder at work with project_decide. Nothing ran.';

/**
 * Whether a hand-over must be a project instead, and what the agent hears then; null when it goes on. `workKind` and
 * `oneOff` are what the call named (Whombat's own arguments, taken out before T3 Code sees it); a send without a kind
 * steers a job or answers its plan.
 */
export async function projectRouteRefusal(
  ctx: Pick<ToolContext, 'services' | 'burrowId' | 'agentId' | 'dispatch'> & { services: Services },
  call: {
    tool: string;
    connectionId: string;
    args: Record<string, unknown>;
    reportTurn: boolean;
    prompt: boolean;
    followsUpFix: boolean;
    /** The finish line the call named; a look has none. */
    finishLine?: string;
  },
): Promise<string | null> {
  const { workKind, oneOff, threadId } = call.args;
  if (call.reportTurn || call.followsUpFix) return null;
  if (call.tool !== 't3_thread_launch' && call.tool !== 't3_thread_send') return null;
  // A /code prompt sent to be merged changes code and lands, so it is a project; one that leaves its work on a branch
  // for the person stays one T3 Code job.
  const code =
    call.prompt && call.tool === 't3_thread_launch' && (await codePromptOf(ctx.services.db, ctx)) !== null;
  if (call.prompt && !code) return null;
  // A look changes nothing (one with a finish line would), and a one-off is a job of its own.
  if (workKind === 'research' && !call.finishLine && !code) return null;
  if ((ONE_OFFS as readonly unknown[]).includes(oneOff)) return null;
  if (call.tool === 't3_thread_launch') {
    // A launch without its kind is refused as it is (`softwareHandover`); a /code prompt's is a project's whatever
    // kind it named.
    if (workKind === undefined && !code) return null;
  } else {
    // A send steers a job at work, answers its plan or follows up on a job that changed code, and goes on. Only a
    // look that ended can't be turned into a build: more to ask it is a look again, a change is a project.
    if (typeof threadId !== 'string') return null;
    const watch = await handoverWatch(ctx.services.db, ctx.burrowId, call.connectionId, threadId);
    if (watch?.state !== 'idle' || watch.goAheadSince || watch.finishLine !== null) return null;
    // A council's or a checklist task's thread finishes as it is.
    if (watch.councilId || watch.delegationTaskId) return null;
    if (await fromCode(ctx, watch.originDispatchId)) return null;
  }
  const council =
    ctx.dispatch.trigger === 'council' ? await councilOriginOf(ctx.services.db, ctx.dispatch) : null;
  // The person's own turn and a council they asked for start projects (a council's findings become a project, never a
  // job of their own, so one still at work is held to it too); a wake for them recommends one.
  const starts = mayStartProject(ctx.dispatch, council);
  const wake = PERSONS_WAKES.has(ctx.dispatch.trigger) && !ctx.dispatch.askedById && !ctx.dispatch.capped;
  if (!starts && !wake && !mayStartProject(ctx.dispatch, council ? { ...council, finished: true } : null))
    return null;
  const [burrow] = await ctx.services.db
    .select({ software: burrows.software })
    .from(burrows)
    .where(eq(burrows.id, ctx.burrowId));
  if (!projectsOn(burrow)) return null;
  // Projects are for the person the Whombat is for, never a member.
  const turn = await ownTurn(ctx.services.db, ctx);
  if (!turn || !(await isThePerson(ctx.services.db, ctx.burrowId, turn.person.id))) return null;
  const trigger = await triggerOf(ctx);
  // The fix a website report was handed over for runs as that report's job (its own approval asked for it).
  if (trigger?.provenance === 'feedback_handoff') return null;
  const open = await projectOfChatThread(
    ctx.services.db,
    ctx.burrowId,
    ctx.dispatch.conversationId,
    ctx.dispatch.threadRootId ?? (trigger ? (trigger.threadRootId ?? trigger.id) : null),
  );
  if (code) return open ? REDRAFT_TEXT : CODE_TEXT;
  if (workKind === undefined) return LOOK_TEXT;
  if (open) return REDRAFT_TEXT;
  return starts ? START_TEXT : WAKE_TEXT;
}

/** Whether the turn that handed a thread its work was a `/code` prompt's, whose job has its own finish. */
async function fromCode(
  ctx: Pick<ToolContext, 'services' | 'burrowId' | 'agentId'>,
  dispatchId: string | null,
): Promise<boolean> {
  if (!dispatchId) return false;
  const [d] = await ctx.services.db
    .select({ messageId: dispatches.messageId })
    .from(dispatches)
    .where(eq(dispatches.id, dispatchId));
  if (!d?.messageId) return false;
  return (await promptOptionsOf(ctx.services.db, ctx.burrowId, d.messageId, ctx.agentId)) !== null;
}

/** The message the turn answers, when it has one. */
async function triggerOf(ctx: Pick<ToolContext, 'services' | 'dispatch'>) {
  if (!ctx.dispatch.messageId) return null;
  const [m] = await ctx.services.db
    .select({ id: messages.id, threadRootId: messages.threadRootId, provenance: messages.provenance })
    .from(messages)
    .where(eq(messages.id, ctx.dispatch.messageId));
  return m ?? null;
}
