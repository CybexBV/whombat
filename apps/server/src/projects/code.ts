/**
 * The person's `/code` prompt as a project of one step (docs/decisions/projects.md). While software development is on,
 * a prompt sent to be merged (Merge on) changes code and lands, so it runs as a project like every other change: the
 * builder and reviewers Settings picks for its kind, the landing and the follow to Beta. Its brief is the prompt (the
 * words reach the builder unchanged), with no interview and no look first; the agent only names the step's stages.
 *
 * “Go on with its recommendations” on the prompt is the person's go-ahead given in advance: the roadmap's first draft
 * is approved by their own `/code` message, read again from what Whombat recorded with it when they sent it, never from
 * anything the agent says. Without it the roadmap waits for their Go ahead like every roadmap. A prompt that leaves its
 * work on a branch (Merge off) stays one T3 Code job.
 */
import { and, eq } from 'drizzle-orm';
import { lockedDependsOn } from '../code-projects/dependencies';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { messages, type ProjectRow, projects } from '../db/schema/index';
import { type PromptOptions, promptOptionsOf } from '../domain/agent-brief';
import { PERSONS_TURN } from '../t3code/brief';
import { kickPass } from '../t3code/kick';
import { approveRoadmap } from './approvals';
import { ownModelsKey } from './models';

/** What success looks like when the prompt doesn't say. */
export const CODE_SUCCESS = 'The change works as asked.';

/** The turn as this module reads it. */
interface CodeTurn {
  burrowId: string;
  agentId: string;
  dispatch: {
    trigger: string;
    messageId: string | null;
    askedById: string | null;
    capped: boolean;
  };
}

/**
 * The person's `/code` prompt this turn answers when it runs as a project (Merge on, recorded with their own message),
 * with its options; null for any other turn. Whether software development is on is the caller's to know.
 */
export async function codePromptOf(
  db: Db | Tx,
  turn: CodeTurn,
): Promise<{ messageId: string; options: PromptOptions } | null> {
  const { dispatch } = turn;
  if (!PERSONS_TURN.has(dispatch.trigger) || !dispatch.messageId || dispatch.askedById || dispatch.capped)
    return null;
  const options = await promptOptionsOf(db, turn.burrowId, dispatch.messageId, turn.agentId);
  return options?.merge ? { messageId: dispatch.messageId, options } : null;
}

/** The person's message as the approval reads it. */
export interface CodeMessage {
  id: string;
  authorId: string | null;
  conversationId: string;
  threadRootId: string | null;
}

/**
 * Whether the person's `/code` message approves `project`'s roadmap as it now stands: they sent it to be merged and let
 * it go on with its recommendations, the project came from that message in its own thread, its goal is still the
 * prompt's words and its place the T3 Code project they chose, Settings picks who builds, and this is the roadmap's
 * first draft: one step, in that repository, waiting for nothing else. Anything else waits for their Go ahead. Pure.
 */
export function promptApproves(
  project: Pick<
    ProjectRow,
    | 'personId'
    | 'conversationId'
    | 'threadRootId'
    | 'brief'
    | 'connectionId'
    | 't3ProjectId'
    | 'repo'
    | 'milestones'
    | 'approval'
    | 'state'
  >,
  message: CodeMessage | null,
  options: PromptOptions | null,
  firstDraft: boolean,
): boolean {
  if (!options?.merge || !options.goOn || !options.words?.trim()) return false;
  if (!message || message.authorId !== project.personId) return false;
  if (message.conversationId !== project.conversationId) return false;
  if ((message.threadRootId ?? message.id) !== project.threadRootId) return false;
  if (project.brief.fromPrompt !== message.id || project.brief.goal !== options.words) return false;
  if (ownModelsKey(project.brief)) return false;
  if (project.connectionId !== options.connectionId || project.t3ProjectId !== options.projectId)
    return false;
  if (!firstDraft || project.approval || project.state !== 'roadmap') return false;
  const [step, ...more] = project.milestones;
  if (!step || more.length) return false;
  return (
    (step.repo ?? project.repo) === project.repo &&
    (step.t3ProjectId ?? project.t3ProjectId) === project.t3ProjectId
  );
}

/**
 * Approves `project`'s first roadmap on the person's `/code` message when `promptApproves` says it may, reading the
 * message and what was recorded with it again inside the commit; the approval names the message. Returns the project as
 * it then stands, or null when it waits for their Go ahead. The watcher's pass runs at once, so the step's builder
 * starts in this turn.
 */
export async function approveByPrompt(
  ctx: ApplyContext,
  project: ProjectRow,
  messageId: string,
  firstDraft: boolean,
): Promise<ProjectRow | null> {
  const [message] = await ctx.tx
    .select({
      id: messages.id,
      authorId: messages.authorId,
      conversationId: messages.conversationId,
      threadRootId: messages.threadRootId,
    })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.conversationId, project.conversationId)));
  const options = await promptOptionsOf(ctx.tx, ctx.burrow.id, messageId, project.agentId);
  if (!project.fingerprint || !promptApproves(project, message ?? null, options, firstDraft)) return null;
  // Advance consent predates the owner's choice to add prerequisites. Keep the draft and ask again.
  if ((await lockedDependsOn(ctx.tx, project.burrowId, project.conversationId, project.id)).length)
    return null;
  const approved = await approveRoadmap(
    ctx,
    project,
    { fingerprint: project.fingerprint, at: ctx.at, by: project.personId, message: messageId },
    false,
  );
  await ctx.tx
    .update(projects)
    .set({ ...approved, ask: null, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
  const services = ctx.services;
  ctx.after(async () => kickPass(services));
  return { ...project, ...approved, ask: null };
}
