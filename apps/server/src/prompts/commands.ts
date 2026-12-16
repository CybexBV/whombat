/**
 * The person's prompts through the commit pipeline (docs/decisions/prompts.md): keeping one, changing one, removing one,
 * bringing back the shipped ones, and using one on a T3 Code project. All the person's own, in Settings, in Chat, or by
 * the assistant's settings tools on their word (which run as them).
 */
import {
  ConversationId,
  MessageId,
  newId,
  PROMPT_ANSWER_MAX,
  PROMPT_PARTS_MAX,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  PROMPTS_MAX,
  type Prompt,
  PromptAi,
  PromptId,
  PromptPart,
  projectsOn,
  promptLastRun,
  promptLine,
  promptMayMerge,
  promptTask,
  promptTitleFrom,
  SavePromptBody,
  STARTER_PROMPTS,
  type StarterPrompt,
  starterPromptOf,
} from '@whombat/core';
import { and, eq, max } from 'drizzle-orm';
import { z } from 'zod';
import { chatRoomOf } from '../chats/rooms';
import { codeProjectOfChat } from '../code-projects/chat';
import { sendMessage } from '../commands/messages';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { type PromptRow, prompts } from '../db/schema/index';
import { briefAgent } from '../domain/agent-brief';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, forbidden, notFound } from '../lib/errors';
import { type ConversationRow, loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import { managedT3Connection } from '../t3code/providers';
import { codeProjectBrief, type PromptLaunchAi, promptBrief } from './brief';
import { ownView, promptList, starterView, withRun } from './view';

/** Settings, Chat and the assistant change prompts as the person; nobody else does. */
function personOnly(kind: string) {
  if (kind !== 'person') throw forbidden('Only you keep your prompts.');
}

/** What the apps show when a prompt can't go to a project because T3 Code isn't connected with Manage. */
export const T3_NOT_CONNECTED = 'Connect T3 Code with Manage at Connections to run a prompt on a repository.';

export async function promptRows(db: Db | Tx, burrowId: string): Promise<PromptRow[]> {
  return db.select().from(prompts).where(eq(prompts.burrowId, burrowId));
}

export async function listPrompts(db: Db | Tx, burrowId: string): Promise<Prompt[]> {
  return promptList(await promptRows(db, burrowId));
}

type Found =
  | { kind: 'starter'; starter: StarterPrompt; row: PromptRow | null; prompt: Prompt }
  | { kind: 'own'; row: PromptRow; prompt: Prompt };

/** A prompt by its id as the list shows it; a shipped one the person removed is not found. */
async function findPrompt(tx: Tx, burrowId: string, id: string): Promise<Found> {
  const starter = starterPromptOf(id);
  if (starter) {
    const [row] = await tx
      .select()
      .from(prompts)
      .where(and(eq(prompts.burrowId, burrowId), eq(prompts.starterKey, starter.key)));
    if (row?.hidden) throw notFound('Prompt');
    return { kind: 'starter', starter, row: row ?? null, prompt: starterView(starter, row ?? null) };
  }
  const [row] = await tx
    .select()
    .from(prompts)
    .where(and(eq(prompts.burrowId, burrowId), eq(prompts.id, id)));
  if (!row || row.starterKey) throw notFound('Prompt');
  return { kind: 'own', row, prompt: ownView(row) };
}

/** A shipped prompt's row, made when the person first touches it. */
async function starterRow(tx: Tx, burrowId: string, starter: StarterPrompt, now: Date): Promise<PromptRow> {
  const [row] = await tx
    .insert(prompts)
    .values({
      id: newId('prompt'),
      burrowId,
      starterKey: starter.key,
      onRepository: starter.onRepository,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [kept] = await tx
    .select()
    .from(prompts)
    .where(and(eq(prompts.burrowId, burrowId), eq(prompts.starterKey, starter.key)));
  if (!kept) throw new Error('prompt row not kept');
  return kept;
}

/** The merge switch as saved: only on a prompt for a repository, and kept as it was when an older app leaves it out. */
function mergeOf(input: Pick<SavePromptBody, 'onRepository' | 'merge'>, was: boolean): boolean {
  return input.onRepository && (input.merge ?? was);
}

/** A description or question of the person's own prompt as kept: empty is none, absent (an older app) keeps it. */
function ownLine(value: string | null | undefined, was: string | null): string | null {
  return value === undefined ? was : value?.trim() || null;
}

/**
 * A description or question on a shipped prompt's row: null while it is as shipped (so it follows what Whombat ships),
 * '' when the person cleared it, absent (an older app) keeps it.
 */
function starterLine(
  value: string | null | undefined,
  shipped: string | null,
  was: string | null,
): string | null {
  if (value === undefined) return was;
  const line = value?.trim() ?? '';
  return line === (shipped ?? '') ? null : line;
}

export const createPrompt = defineCommand({
  name: 'prompts.create',
  schema: SavePromptBody,
  async apply(tx, ctx, input): Promise<Prompt> {
    personOnly(ctx.actor.kind);
    if ((await listPrompts(tx, ctx.burrow.id)).length >= PROMPTS_MAX)
      throw conflict(`You keep ${PROMPTS_MAX} prompts at most: remove one first.`);
    const [last] = await tx
      .select({ position: max(prompts.position) })
      .from(prompts)
      .where(eq(prompts.burrowId, ctx.burrow.id));
    const [row] = await tx
      .insert(prompts)
      .values({
        id: newId('prompt'),
        burrowId: ctx.burrow.id,
        title: input.title,
        description: input.description?.trim() || null,
        text: input.text,
        ask: (input.onRepository && input.ask?.trim()) || null,
        onRepository: input.onRepository,
        ownIt: input.ownIt,
        merge: input.onRepository && input.merge === true,
        ai: input.ai,
        position: (last?.position ?? -1) + 1,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
    if (!row) throw new Error('prompt not kept');
    return ownView(row);
  },
});

export const savePrompt = defineCommand({
  name: 'prompts.save',
  schema: SavePromptBody.extend({ promptId: PromptId }),
  async apply(tx, ctx, input): Promise<Prompt> {
    personOnly(ctx.actor.kind);
    const found = await findPrompt(tx, ctx.burrow.id, input.promptId);
    if (found.kind === 'own') {
      const [row] = await tx
        .update(prompts)
        .set({
          title: input.title,
          description: ownLine(input.description, found.row.description),
          text: input.text,
          ask: input.onRepository ? ownLine(input.ask, found.row.ask) : null,
          onRepository: input.onRepository,
          ownIt: input.ownIt,
          merge: mergeOf(input, found.row.merge),
          ai: input.ai,
          updatedAt: ctx.now,
        })
        .where(eq(prompts.id, found.row.id))
        .returning();
      if (!row) throw notFound('Prompt');
      return ownView(row);
    }
    // Words left as shipped stay null, so they keep following what Whombat ships.
    const { starter } = found;
    const row = found.row ?? (await starterRow(tx, ctx.burrow.id, starter, ctx.now));
    const [saved] = await tx
      .update(prompts)
      .set({
        title: input.title === starter.title ? null : input.title,
        description: starterLine(input.description, starter.description, row.description),
        text: input.text === starter.text.trim() ? null : input.text,
        ask: starterLine(input.ask, starter.ask?.question ?? null, row.ask),
        onRepository: input.onRepository,
        ownIt: input.ownIt,
        merge: mergeOf(input, row.merge) && promptMayMerge(starter),
        ai: input.ai,
        updatedAt: ctx.now,
      })
      .where(eq(prompts.id, row.id))
      .returning();
    if (!saved) throw notFound('Prompt');
    return starterView(starter, saved);
  },
});

export const removePrompt = defineCommand({
  name: 'prompts.remove',
  schema: z.object({ promptId: PromptId }),
  async apply(tx, ctx, input): Promise<Prompt[]> {
    personOnly(ctx.actor.kind);
    const found = await findPrompt(tx, ctx.burrow.id, input.promptId);
    if (found.kind === 'own') await tx.delete(prompts).where(eq(prompts.id, found.row.id));
    else {
      // A shipped prompt stays away until the shipped ones are brought back; its runs stay with it.
      const row = found.row ?? (await starterRow(tx, ctx.burrow.id, found.starter, ctx.now));
      await tx.update(prompts).set({ hidden: true, updatedAt: ctx.now }).where(eq(prompts.id, row.id));
    }
    return listPrompts(tx, ctx.burrow.id);
  },
});

export const restorePrompts = defineCommand({
  name: 'prompts.restore',
  schema: z.object({}),
  async apply(tx, ctx): Promise<Prompt[]> {
    personOnly(ctx.actor.kind);
    // Each shipped prompt as shipped again: its words, settings and place in the list; where it ran stays.
    for (const starter of STARTER_PROMPTS)
      await tx
        .update(prompts)
        .set({
          title: null,
          description: null,
          text: null,
          ask: null,
          onRepository: starter.onRepository,
          ownIt: false,
          merge: false,
          ai: null,
          hidden: false,
          updatedAt: ctx.now,
        })
        .where(and(eq(prompts.burrowId, ctx.burrow.id), eq(prompts.starterKey, starter.key)));
    return listPrompts(tx, ctx.burrow.id);
  },
});

/** The AI the thread runs on, as the route found it against what T3 Code runs now. */
const LaunchAi = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('default') }),
  z.object({
    kind: z.literal('chosen'),
    modelSelection: z.object({
      instanceId: z.string().min(1),
      model: z.string().min(1),
      options: z.array(z.unknown()),
    }),
  }),
  z.object({ kind: z.literal('unavailable'), ai: PromptAi }),
]);

/** The parts of the repository a run is pointed at (`/code`'s step after the project); none: the whole project. */
const Focus = z.array(PromptPart).max(PROMPT_PARTS_MAX).default([]);

/** Where a `/code` prompt runs: the person's Chat, or their chat about one code project in the Projects place. */
interface PromptRoom {
  conversation: ConversationRow;
  /** A project chat's code project: its prompts run on its own T3 Code project, over the connection it came from. */
  codeProject: { name: string; connectionId: string } | null;
  /** Whether the prompt may be merged: always in Chat; in a project chat only when its project has a repository. */
  mayMerge: boolean;
}

/**
 * The room a `/code` prompt is sent in, for the person who sends it: their Chat, or one of their project chats, whose
 * prompts run only on that code project's own T3 Code project (the drawer of its page sends them there). Merge is off
 * there without a GitHub repository, as the drawer shows it.
 */
async function promptRoom(
  tx: Tx,
  ctx: ApplyContext,
  conversationId: string,
  project: { id: string },
): Promise<PromptRoom> {
  const conversation = await loadConversationRow(tx, conversationId);
  if (
    !conversation ||
    conversation.burrowId !== ctx.burrow.id ||
    conversation.dmPersonId !== ctx.actor.id ||
    !conversation.dmAgentId
  )
    throw notFound('Chat');
  if (chatRoomOf(conversation) === 'chat') return { conversation, codeProject: null, mayMerge: true };
  const codeProject = await codeProjectOfChat(tx, conversation);
  if (!codeProject) throw notFound('Chat');
  if (codeProject.t3ProjectId !== project.id)
    throw conflict(
      tServer(await burrowLocale(ctx.services), 'codeProjects.chat.otherProject', {
        project: codeProject.name,
      }),
    );
  return { conversation, codeProject, mayMerge: codeProject.repo !== null };
}

/**
 * Posts the person's line in the room (their Chat, or a project chat: it opens a thread there) and briefs the agent to
 * start a new T3 Code thread with `task` unchanged. While software development is on, a prompt sent to be merged runs
 * as a project of one step instead (`projects/code.ts`): the agent is briefed for that, and `words` (the prompt without
 * a single job's lines) become its goal.
 */
async function dispatchCodePrompt(
  tx: Tx,
  ctx: ApplyContext,
  input: {
    room: PromptRoom;
    rootId?: string | undefined;
    project: { id: string; title: string };
    title: string;
    task: string;
    /** The prompt's words as a project's goal: `task` without the lines for merging and going on. */
    words: string;
    ai: PromptLaunchAi;
    merge: boolean;
    /** The parts of the repository the run is pointed at, named after the project in Chat's line. */
    focus: readonly PromptPart[];
    /** “Go on with its recommendations”: the agent answers the thread's stops itself. */
    goOn: boolean;
  },
): Promise<{ messageId: string; rootId: string }> {
  const { conversation, codeProject } = input.room;
  if (!conversation.dmAgentId) throw notFound('Chat');
  const connection = await managedT3Connection(tx, ctx.burrow.id);
  if (!connection) throw conflict(T3_NOT_CONNECTED);
  if (codeProject && codeProject.connectionId !== connection.id)
    throw conflict(
      tServer(await burrowLocale(ctx.services), 'codeProjects.chat.otherConnection', {
        project: codeProject.name,
      }),
    );
  // The person's own message, as if they had typed it: the thread, unread state and the agent's turn as for any other.
  const posted = await sendMessage.apply(tx, ctx, {
    conversationId: conversation.id,
    text: promptLine(
      input.title,
      input.project.title,
      input.focus.map((p) => p.name),
    ),
    ...(input.rootId ? { threadRootId: input.rootId } : {}),
  });
  await briefAgent(ctx, {
    messageId: posted.id,
    agentId: conversation.dmAgentId,
    prompt: {
      projectId: input.project.id,
      connectionId: connection.id,
      merge: input.merge,
      goOn: input.goOn,
      words: input.words,
    },
    brief:
      input.merge && projectsOn(ctx.burrow)
        ? codeProjectBrief({
            person: ctx.actor.shortName,
            title: input.title,
            project: input.project,
            words: input.words,
            ai: input.ai,
            goOn: input.goOn,
          })
        : promptBrief({
            person: ctx.actor.shortName,
            title: input.title,
            project: input.project,
            handle: connection.handle,
            task: input.task,
            ai: input.ai,
            merge: input.merge,
            goOn: input.goOn,
          }),
  });
  const message = await loadMessageRow(tx, posted.id);
  return { messageId: posted.id, rootId: message?.threadRootId ?? posted.id };
}

export const usePrompt = defineCommand({
  name: 'prompts.use',
  schema: z.object({
    promptId: PromptId,
    conversationId: ConversationId,
    rootId: MessageId.optional(),
    project: z.object({ id: z.string().min(1).max(200), title: z.string().trim().min(1).max(200) }),
    ai: LaunchAi.default({ kind: 'default' }),
    ownIt: z.boolean().optional(),
    merge: z.boolean().optional(),
    answer: z.string().trim().min(1).max(PROMPT_ANSWER_MAX).optional(),
    focus: Focus,
    goOn: z.boolean().default(false),
  }),
  async apply(tx, ctx, input): Promise<{ messageId: string; rootId: string }> {
    personOnly(ctx.actor.kind);
    const found = await findPrompt(tx, ctx.burrow.id, input.promptId);
    const { prompt } = found;
    if (!prompt.onRepository)
      throw conflict('This prompt isn’t for a repository: its words go into your message instead.');
    // Its words point at the answer (“the objective described below”): without one the thread has nothing to work on.
    if (prompt.ask && !input.answer)
      throw conflict(
        `This prompt asks “${prompt.ask.question}” first. Answer it, or update the app if it has no field for it.`,
      );
    const room = await promptRoom(tx, ctx, input.conversationId, input.project);
    const ownIt = input.ownIt ?? prompt.ownIt;
    const merge = (input.merge ?? prompt.merge) && promptMayMerge(prompt) && room.mayMerge;
    const answer =
      prompt.ask && input.answer ? { question: prompt.ask.question, answer: input.answer } : null;
    // When it last ran here, read before this run is recorded: the thread can start from what changed since.
    const lastRun = promptLastRun(prompt, input.project.id);
    const parts = { text: prompt.text, ownIt, answer, focus: input.focus };
    const used = await dispatchCodePrompt(tx, ctx, {
      room,
      rootId: input.rootId,
      project: input.project,
      title: prompt.title,
      task: promptTask({ ...parts, merge, goOn: input.goOn }, lastRun),
      words: promptTask(parts, lastRun),
      ai: input.ai,
      merge,
      focus: input.focus,
      goOn: input.goOn,
    });
    const run = { projectId: input.project.id, title: input.project.title, at: ctx.at };
    const row =
      found.kind === 'own'
        ? found.row
        : (found.row ?? (await starterRow(tx, ctx.burrow.id, found.starter, ctx.now)));
    await tx
      .update(prompts)
      .set({ runs: withRun(row.runs, run) })
      .where(eq(prompts.id, row.id));
    return used;
  },
});

export const runCodePrompt = defineCommand({
  name: 'prompts.run',
  schema: z.object({
    conversationId: ConversationId,
    rootId: MessageId.optional(),
    project: z.object({ id: z.string().min(1).max(200), title: z.string().trim().min(1).max(200) }),
    title: z.string().trim().min(1).max(PROMPT_TITLE_MAX).optional(),
    text: z.string().trim().min(1).max(PROMPT_TEXT_MAX),
    ownIt: z.boolean().default(false),
    merge: z.boolean().default(false),
    ai: LaunchAi.default({ kind: 'default' }),
    focus: Focus,
    goOn: z.boolean().default(false),
  }),
  async apply(tx, ctx, input): Promise<{ messageId: string; rootId: string }> {
    personOnly(ctx.actor.kind);
    const room = await promptRoom(tx, ctx, input.conversationId, input.project);
    const title = input.title?.trim() || promptTitleFrom(input.text);
    const parts = { text: input.text, ownIt: input.ownIt, focus: input.focus };
    const merge = input.merge && room.mayMerge;
    return dispatchCodePrompt(tx, ctx, {
      room,
      rootId: input.rootId,
      project: input.project,
      title,
      task: promptTask({ ...parts, merge, goOn: input.goOn }, null),
      words: promptTask(parts, null),
      ai: input.ai,
      merge,
      focus: input.focus,
      goOn: input.goOn,
    });
  },
});

export const PROMPT_COMMANDS = [
  createPrompt,
  savePrompt,
  removePrompt,
  restorePrompts,
  usePrompt,
  runCodePrompt,
];
