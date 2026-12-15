/**
 * Handing one of the person's own T3 Code threads to Dusty and taking it back, and the person's answers passed on to a
 * handed thread (docs/decisions/projects-place.md).
 *
 * Hand to Dusty is the person's decision, signed (`code_project.thread_handed`): the thread's record says `handed`, and
 * Whombat watches the thread from the project's chat (`t3code/handed.ts`), so what it does wakes Dusty there, with no
 * finish line and no result message. Take back is signed too: the record says `shown` again and when it was taken back,
 * so the own-threads switch never takes it again, and the watch goes. Only threads the person or another agent started
 * are handed: Whombat's own are Dusty's already. A thread the place never listed is recorded first, from T3 Code.
 *
 * The person's answer from Needs you goes the way the agent's words do (`say.ts`): one of the waiting question's own
 * options as its answer, or their words, unchanged (the answer to a question that offers no options, else a message),
 * recorded as theirs.
 */
import type { AnswerThreadBody, HandThreadBody } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { connectionRow } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { codeProjectThreads } from '../db/schema/index';
import { isThePerson } from '../domain/the-person';
import { assistantCalled } from '../home/assistant-name';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, forbidden, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadAgentRow, shortName } from '../read/principals';
import type { Services } from '../services';
import { armHandedWatch, stopHandedWatch } from '../t3code/handed';
import { publishHandoffs } from '../t3code/handoffs';
import { kickPass } from '../t3code/kick';
import { T3Failure } from '../things/kinds/business/t3code';
import { buttonRefusal } from '../things/kinds/buttons';
import { projectChatOf } from './chat';
import {
  afterSaid,
  type LiveThread,
  optionAnswers,
  readLive,
  sendDigest,
  sendToThread,
  type ThreadSend,
  threadSaid,
  wordsAsAnswers,
} from './say';
import { type CodeProjectRow, type CodeProjectThreadRow, codeProjectRow, threadRecordOf } from './store';
import { recordSeenThread, type SeenThread, seenThreadOf } from './thread-seen';

export interface PersonCtx {
  burrowId: string;
  personId: string;
}

const Id = z.string().min(1).max(64);

/**
 * Hands a thread to Dusty (`handed`), or takes it back. Handing: by the person (`person`), or by the own-threads switch
 * after two quiet hours (`switch`, signed by the agent for the person whose switch it is), never a thread they took
 * back. The watch's wakes go to the project's chat, for `personId`.
 */
export const threadHanded = defineCommand({
  name: 'code_project.thread_handed',
  schema: z.discriminatedUnion('handed', [
    z.object({
      handed: z.literal(true),
      how: z.enum(['person', 'switch']),
      codeProjectId: Id,
      connectionId: Id,
      threadId: z.string().min(1).max(300),
      conversationId: Id,
      personId: Id,
    }),
    z.object({
      handed: z.literal(false),
      codeProjectId: Id,
      connectionId: Id,
      threadId: z.string().min(1).max(300),
    }),
  ]),
  async apply(tx, ctx, input): Promise<{ changed: boolean; conversationId: string | null }> {
    // The threads are the person's the Whombat is for: never a member's to give, and the switch only for them.
    const allowed =
      input.handed && input.how === 'switch'
        ? ctx.actor.kind === 'agent' && (await isThePerson(tx, ctx.burrow.id, input.personId))
        : ctx.actor.kind === 'person' &&
          (!input.handed || input.personId === ctx.actor.id) &&
          (await isThePerson(tx, ctx.burrow.id, ctx.actor.id));
    if (!allowed)
      throw forbidden(await wordsNaming(ctx.services, tx, ctx.burrow.id, 'codeProjects.hand.onlyYou'));
    const pk = and(
      eq(codeProjectThreads.burrowId, ctx.burrow.id),
      eq(codeProjectThreads.connectionId, input.connectionId),
      eq(codeProjectThreads.threadId, input.threadId),
    );
    const [row] = await tx.select().from(codeProjectThreads).where(pk).for('update');
    if (!row) throw notFound('Thread');
    if (!input.handed) {
      if (row.state !== 'handed') return { changed: false, conversationId: null };
      await tx
        .update(codeProjectThreads)
        .set({
          state: 'shown',
          handedAt: null,
          handedBy: null,
          handedHow: null,
          takenBackAt: ctx.now,
          updatedAt: ctx.now,
        })
        .where(pk);
      const conversationId = await stopHandedWatch(ctx, input.connectionId, input.threadId);
      await ctx.emit({
        type: 'code_project.thread_taken_back',
        kind: 'System',
        text: null,
        where: null,
        payload: { codeProjectId: input.codeProjectId, connectionId: input.connectionId },
      });
      return { changed: true, conversationId };
    }
    if (row.origin === 'whombat')
      throw conflict(await wordsNaming(ctx.services, tx, ctx.burrow.id, 'codeProjects.hand.whombats', true));
    if (row.state === 'handed') return { changed: false, conversationId: null };
    // The switch takes only a thread still the person's to give: never one they took back or one settled meanwhile.
    if (input.how === 'switch' && (row.takenBackAt || row.settledAt || row.origin !== 'person'))
      return { changed: false, conversationId: null };
    const chat = await loadConversationRow(tx, input.conversationId);
    if (!chat || chat.burrowId !== ctx.burrow.id) throw notFound('Conversation');
    const agentId = chat.dmAgentId ?? (await loadAgentRow(tx, ctx.burrow.id))?.id;
    if (!agentId) throw conflict('This Whombat’s agent isn’t ready yet. Try again in a moment.');
    await tx
      .update(codeProjectThreads)
      .set({
        state: 'handed',
        handedAt: ctx.now,
        handedBy: input.personId,
        handedHow: input.how,
        codeProjectId: input.codeProjectId,
        updatedAt: ctx.now,
      })
      .where(pk);
    await armHandedWatch(ctx, {
      connectionId: input.connectionId,
      threadId: input.threadId,
      title: row.title,
      conversationId: chat.id,
      agentId,
      personId: input.personId,
    });
    await ctx.emit({
      type: 'code_project.thread_handed',
      kind: 'System',
      text: null,
      where: null,
      payload: { codeProjectId: input.codeProjectId, connectionId: input.connectionId, how: input.how },
    });
    return { changed: true, conversationId: chat.id };
  },
});

/** Whether a thread's record is of this code project. */
function ofProject(record: CodeProjectThreadRow, project: CodeProjectRow): boolean {
  return (
    record.connectionId === project.connectionId &&
    (record.codeProjectId === project.id ||
      (record.codeProjectId === null && record.t3ProjectId === project.t3ProjectId))
  );
}

/** The code project and the thread's record, both of this Whombat, or a 404. */
async function projectAndRecord(
  services: Services,
  burrowId: string,
  codeProjectId: string,
  threadId: string,
) {
  const project = await codeProjectRow(services.db, burrowId, codeProjectId);
  if (!project) throw notFound('Project');
  const record = await threadRecordOf(services.db, project.connectionId, threadId);
  if (record && (record.burrowId !== burrowId || !ofProject(record, project))) throw notFound('Thread');
  return { project, record };
}

/** The project's T3 Code connection, when Whombat may change things there now; else the person's reason. */
async function usableConnection(services: Services, project: CodeProjectRow): Promise<CatalogConnectionRow> {
  const connection = await connectionRow(services.db, project.connectionId);
  if (!connection || connection.burrowId !== project.burrowId) throw notFound('Connection');
  const refusal = buttonRefusal({ row: connection });
  if (refusal) throw forbidden(refusal);
  if (connection.status !== 'active') throw conflict(await words(services, 'codeProjects.t3.signIn'));
  return connection;
}

async function words(services: Services, key: ServerMessageKey): Promise<string> {
  return tServer(await burrowLocale(services), key);
}

/** Words that name the assistant: by its own name, as all of Whombat's words do (`start` when they begin with it). */
async function wordsNaming(
  services: Services,
  db: Db | Tx,
  burrowId: string,
  key: ServerMessageKey,
  start = false,
): Promise<string> {
  const locale = await burrowLocale(services);
  const agent = await loadAgentRow(db, burrowId);
  return tServer(locale, key, { assistant: assistantCalled(agent ? shortName(agent) : null, start, locale) });
}

/**
 * A thread the place never recorded, as T3 Code tells it: in this project, it is recorded as the person's, or another
 * agent's when it has a parent. One Whombat watches as its own is refused. The record, or a 404.
 */
async function recordFirstSeen(
  services: Services,
  project: CodeProjectRow,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<CodeProjectThreadRow> {
  let seen: SeenThread | null;
  try {
    seen = await seenThreadOf(services, connection, threadId);
  } catch (err) {
    if (err instanceof T3Failure) throw conflict(await words(services, 'codeProjects.t3.refused'));
    throw conflict(await words(services, 'codeProjects.t3.unreachable'));
  }
  if (!seen || seen.projectId !== project.t3ProjectId) throw notFound('Thread');
  const record = await recordSeenThread(services, project.burrowId, connection, seen);
  if (!record)
    throw conflict(
      await wordsNaming(services, services.db, project.burrowId, 'codeProjects.hand.whombats', true),
    );
  return record;
}

/** After a hand-over or a take-back: the project chat shows it at once, and the watcher reads a handed thread now. */
async function afterHanded(
  services: Services,
  burrowId: string,
  conversationId: string | null,
): Promise<void> {
  if (conversationId) await publishHandoffs(services, burrowId, conversationId);
  kickPass(services);
}

/**
 * Hands a thread to Dusty in the project's chat for `personId`, by the person or by their switch; the event's id, or
 * null when nothing changed. Shared with the own-threads switch.
 */
export async function handOver(
  services: Services,
  ctx: PersonCtx & { actorId: string; how: 'person' | 'switch' },
  project: CodeProjectRow,
  threadId: string,
): Promise<string | null> {
  const conversationId = await projectChatOf(services, ctx, project.id, true);
  if (!conversationId)
    throw conflict(await wordsNaming(services, services.db, ctx.burrowId, 'codeProjects.hand.noChat'));
  const res = await services.pipeline.commit(
    threadHanded,
    {
      handed: true,
      how: ctx.how,
      codeProjectId: project.id,
      connectionId: project.connectionId,
      threadId,
      conversationId,
      personId: ctx.personId,
    },
    {
      burrowId: ctx.burrowId,
      actorId: ctx.actorId,
      ...(ctx.how === 'switch' ? { onBehalfOf: { principalId: ctx.personId } } : {}),
    },
  );
  if (res.status !== 'ok' || !res.result.changed) return null;
  await afterHanded(services, ctx.burrowId, res.result.conversationId);
  return res.eventIds[0] ?? null;
}

/** Hands a thread of the code project to Dusty, or takes it back. */
export async function handThread(
  services: Services,
  ctx: PersonCtx,
  codeProjectId: string,
  body: HandThreadBody,
): Promise<{ eventId: string | null }> {
  const { project, record: known } = await projectAndRecord(
    services,
    ctx.burrowId,
    codeProjectId,
    body.threadId,
  );
  if (!body.handed) {
    if (known?.state !== 'handed') return { eventId: null };
    const res = await services.pipeline.commit(
      threadHanded,
      { handed: false, codeProjectId, connectionId: project.connectionId, threadId: body.threadId },
      { burrowId: ctx.burrowId, actorId: ctx.personId },
    );
    if (res.status !== 'ok' || !res.result.changed) return { eventId: null };
    await afterHanded(services, ctx.burrowId, res.result.conversationId);
    return { eventId: res.eventIds[0] ?? null };
  }
  if (known?.state === 'handed') return { eventId: null };
  if (known?.origin === 'whombat')
    throw conflict(
      await wordsNaming(services, services.db, ctx.burrowId, 'codeProjects.hand.whombats', true),
    );
  // Handing over lets Whombat write to the thread: only where it may change things in T3 Code now.
  const connection = await usableConnection(services, project);
  if (!known) await recordFirstSeen(services, project, connection, body.threadId);
  const eventId = await handOver(
    services,
    { ...ctx, actorId: ctx.personId, how: 'person' },
    project,
    body.threadId,
  );
  return { eventId };
}

/** Passes the person's answer on to what a handed thread waits on. */
export async function answerThread(
  services: Services,
  ctx: PersonCtx,
  codeProjectId: string,
  body: AnswerThreadBody,
): Promise<void> {
  const { project, record } = await projectAndRecord(services, ctx.burrowId, codeProjectId, body.threadId);
  if (!record) throw notFound('Thread');
  if (record.state !== 'handed')
    throw conflict(await wordsNaming(services, services.db, ctx.burrowId, 'codeProjects.answer.notHanded'));
  const connection = await usableConnection(services, project);
  let live: LiveThread;
  try {
    live = await readLive(services, connection, body.threadId, services.clock());
  } catch (err) {
    if (err instanceof T3Failure && err.code === 'thread_not_found') throw notFound('Thread');
    throw conflict(await words(services, 'codeProjects.t3.unreachable'));
  }
  let send: ThreadSend;
  if (body.option !== undefined) {
    if (!live.question) throw conflict(await words(services, 'codeProjects.answer.answered'));
    const answers = optionAnswers(live.question, body.option);
    if (!answers) throw conflict(await words(services, 'codeProjects.answer.changed'));
    send = { kind: 'answer', requestId: live.question.requestId, answers };
  } else {
    const text = body.words ?? '';
    if (live.question) {
      const answers = wordsAsAnswers(live.question, text);
      if (!answers) throw conflict(await words(services, 'codeProjects.answer.pick'));
      send = { kind: 'answer', requestId: live.question.requestId, answers };
    } else if (live.permission) throw conflict(await words(services, 'codeProjects.answer.permission'));
    else send = { kind: 'words', words: text };
  }
  try {
    await sendToThread(services, connection, body.threadId, send);
  } catch (err) {
    if (err instanceof T3Failure) throw conflict(await words(services, 'codeProjects.t3.refused'));
    throw err;
  }
  const res = await services.pipeline.commit(
    threadSaid,
    {
      connectionId: project.connectionId,
      threadId: body.threadId,
      intent: body.option !== undefined ? 'option' : 'person_words',
      digest: send.kind === 'words' ? sendDigest(send.words) : null,
    },
    { burrowId: ctx.burrowId, actorId: ctx.personId },
  );
  if (res.status === 'ok') await afterSaid(services, ctx.burrowId, res.result.conversationId);
}
