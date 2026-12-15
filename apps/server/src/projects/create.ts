/**
 * Starting a project (docs/decisions/projects.md): one commit, signed as the agent, in a thread of the person's Chat or
 * of one of their project chats (projects-place.md: each job and idea there has its own thread and record).
 */
import { newId, PROJECT_FIELD_MAX } from '@whombat/core';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { projects } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { conflict, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { titleFromProject } from '../thread-titles/commands';
import { CODE_SUCCESS } from './code';
import { asWhombat } from './save';

const Id = z.string().min(1).max(64);

/**
 * The longest prompt a `/code` project takes as its goal: the prompt with what the person added to it (its answer and
 * up to twelve parts with their folders), with room to spare.
 */
const CODE_WORDS_MAX = 32_000;

/**
 * Starts a project in a thread of the person's Chat or of a project chat: its interview comes first. A `/code` prompt's
 * project (`projects/code.ts`) starts with its brief and place already from the person's message.
 */
export const createProject = defineCommand({
  name: 'project.create',
  schema: z.object({
    title: z.string().trim().min(1).max(160),
    conversationId: Id,
    threadRootId: Id.nullable(),
    connectionId: Id.optional(),
    /** What success looks like, when the agent knows it already. */
    success: z.string().trim().min(1).max(PROJECT_FIELD_MAX).optional(),
    prompt: z
      .object({
        messageId: Id,
        // As recorded with the person's message, untouched: the approval compares them with it.
        words: z.string().min(1).max(CODE_WORDS_MAX),
        t3ProjectId: z.string().min(1).max(300),
        repo: z.string().min(3).max(200),
      })
      .optional(),
  }),
  async apply(tx, ctx, input): Promise<{ projectId: string }> {
    asWhombat(ctx);
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Conversation');
    const person = await thePerson(tx, ctx.burrow.id);
    if (!person) throw conflict('This Whombat has nobody to run a project for.');
    const id = newId('project');
    await tx.insert(projects).values({
      id,
      burrowId: ctx.burrow.id,
      title: input.title,
      conversationId: conversation.id,
      threadRootId: input.threadRootId,
      agentId: ctx.actor.id,
      personId: person.id,
      connectionId: input.connectionId ?? null,
      ...(input.prompt
        ? {
            brief: {
              goal: input.prompt.words,
              success: input.success ?? CODE_SUCCESS,
              fromPrompt: input.prompt.messageId,
            },
            t3ProjectId: input.prompt.t3ProjectId,
            repo: input.prompt.repo,
          }
        : input.success
          ? { brief: { success: input.success } }
          : {}),
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    // One name for the thread, the project and its plan.
    if (input.threadRootId) await titleFromProject(ctx, conversation, input.threadRootId, input.title);
    return { projectId: id };
  },
});
