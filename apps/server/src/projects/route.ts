/**
 * Every change to code is a project while software development is on (docs/decisions/projects.md): in a turn that may
 * start a project, new work for T3 Code that would change code is refused with what to do instead. Looks (a question
 * that changes nothing), steering a job at work, answering its plan and a follow-up on a job that ran go on as before,
 * and so does every turn that can't start a project (an automation's step, a member's ask, a report, a project's own
 * wake), a report's fix that didn't land, the fix a website report was handed over for, and a release or hands-on job
 * the agent names as a one-off: those keep the single T3 Code job.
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
import { projectOfChatThread } from './context';
import { councilOriginOf, mayStartProject } from './start-gate';

/** Work that is one job by nature, never a project: shipping a release, or work on a device in the person's hands. */
export const ONE_OFFS = ['release', 'hands-on'] as const;

const START_TEXT =
  'While software development is on, every change to code is a project. Start one in this thread with project_start: for a small, clear change keep your own recommendation with project_brief in the same turn and look at the code read-only at once, so the roadmap goes up for their Go ahead. Only shipping a release or work on a device in their hands is a job of its own (oneOff "release" or "hands-on"). Nothing ran.';

const LOOK_TEXT =
  'That thread only looked at the code and has ended. To ask it more, send with workKind "research"; a change to the code is a project (project_start). Nothing ran.';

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
  },
): Promise<string | null> {
  const { workKind, oneOff, threadId } = call.args;
  if (call.reportTurn || call.prompt || call.followsUpFix) return null;
  if (call.tool !== 't3_thread_launch' && call.tool !== 't3_thread_send') return null;
  // A look changes nothing, and a one-off is a job of its own.
  if (workKind === 'research' || (ONE_OFFS as readonly unknown[]).includes(oneOff)) return null;
  if (call.tool === 't3_thread_launch') {
    // A launch without its kind is refused as it is (`softwareHandover`).
    if (workKind === undefined) return null;
  } else {
    // A send steers a job at work, answers its plan or follows up on a job that changed code, and goes on. Only a
    // look that ended can't be turned into a build: more to ask it is a look again, a change is a project.
    if (typeof threadId !== 'string') return null;
    const watch = await handoverWatch(ctx.services.db, ctx.burrowId, call.connectionId, threadId);
    if (!watch || watch.state !== 'idle' || watch.goAheadSince || watch.finishLine !== null) return null;
    if (await fromCode(ctx, watch.originDispatchId)) return null;
  }
  const council =
    ctx.dispatch.trigger === 'council' ? await councilOriginOf(ctx.services.db, ctx.dispatch) : null;
  // Only where a project could start: the person's own turn, or a council they asked for (finished or not: its
  // findings become a project, never a job of their own).
  if (!mayStartProject(ctx.dispatch, council ? { ...council, finished: true } : null)) return null;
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
  if (workKind === undefined) return LOOK_TEXT;
  return open ? REDRAFT_TEXT : START_TEXT;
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
