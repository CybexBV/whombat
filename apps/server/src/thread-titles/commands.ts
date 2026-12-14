/**
 * Threads' titles through the commit pipeline (docs/decisions/thread-titles.md):
 *
 * - `queueFirstTitle` (inside `postMessage`): a thread a person starts gets a title turn, `due` at once.
 * - `titleAfterReply` (inside `postMessage`): a first message that didn't say what it is about gets one more turn after
 *   the assistant's first reply.
 * - `thread_title.start`, signed by the agent: the quiet turn (trigger `thread_title`) is queued on the provider's
 *   smallest model, with a thread id of its own that no message has; without an AI ready it tries again a little later,
 *   a few times.
 * - `thread_title.write`: the turn's `thread_title`. A name a person gave stays, unless they asked for a new title.
 * - `thread_title.rename`: a person names the thread, or (no name) gives it back to Whombat, which makes a new one.
 * - `thread_title.refresh`: a person asks for a new title from the whole thread.
 * - `thread_title.tidy`: a turn that ended without a title, or took too long, is tried again once, then given up.
 *
 * The signed events carry ids only, never the title.
 */
import {
  ChatRuntime,
  cleanThreadTitle,
  MessageId,
  newId,
  RenameThreadBody,
  type ThreadTitle,
  ThreadTitleInput,
  topics,
} from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { isChannel, threadedRoom } from '../chats/rooms';
import { maySettle, settlePlaceOf } from '../chats/settle';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { dispatches, messages, threadTitles } from '../db/schema/index';
import { wakeQuietly } from '../domain/wake';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { type ConversationRow, loadConversationRow } from '../read/conversations';
import { loadPrincipalRow } from '../read/principals';
import { nudgeThreadTitles, titleSettled } from './nudge';

/** The signed events. */
export const THREAD_TITLED_EVENT = 'chat.thread_titled';
export const THREAD_RENAMED_EVENT = 'chat.thread_renamed';

/** How long a title turn may take before it counts as ended without a title. */
export const THREAD_TITLE_WRITING_MAX_MS = 5 * 60_000;
/** How many turns try before Whombat leaves the thread called by its first line. */
export const THREAD_TITLE_TRIES = 2;
/** How long a title waits before it tries again (no AI ready yet, a turn that ended without one). */
export const THREAD_TITLE_RETRY_MS = 60_000;

/** What a turn hears when it calls `thread_title` without being a title turn. */
export const NOT_A_THREAD_TITLE = 'thread_title is only for the title Whombat asks you to give a thread.';
/** What a title turn hears when it calls anything else. */
export const THREAD_TITLE_TOOL_REFUSED = 'While naming the thread you only name it: end with thread_title.';

/** A thread's title row, locked for this commit. */
async function titleRow(tx: Tx, rootId: string) {
  const [row] = await tx.select().from(threadTitles).where(eq(threadTitles.rootId, rootId)).for('update');
  return row ?? null;
}

/** The title row of a title turn, or null. */
export async function titleOfTurn(db: Db | Tx, burrowId: string, dispatchId: string) {
  const [row] = await db
    .select()
    .from(threadTitles)
    .where(and(eq(threadTitles.burrowId, burrowId), eq(threadTitles.dispatchId, dispatchId)));
  return row ?? null;
}

/** The thread's new title (or none) to whoever has its list open: the person's apps, or everyone in a channel. */
function publishTitle(
  ctx: ApplyContext,
  conv: ConversationRow,
  rootId: string,
  title: ThreadTitle | null,
  eventId: string,
): void {
  const frame = { type: 'thread.titled' as const, conversationId: conv.id, rootId, title, eventId };
  if (isChannel(conv)) ctx.publish(topics.conversation(conv.id), frame, { eventId });
  else if (conv.dmPersonId) ctx.publish(topics.me(conv.dmPersonId), frame, { eventId });
}

/** Starts the title turns that are due once this commit is in. */
function nudgeAfter(ctx: ApplyContext): void {
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.after(async () => nudgeThreadTitles(services, burrowId));
}

/** A thread a person just started in a room or channel with threads: its title turn is due. */
export async function queueFirstTitle(
  ctx: ApplyContext,
  conv: ConversationRow,
  rootId: string,
): Promise<void> {
  if (!threadedRoom(conv)) return;
  await ctx.tx
    .insert(threadTitles)
    .values({
      rootId,
      burrowId: ctx.burrow.id,
      conversationId: conv.id,
      turn: 'first',
      state: 'due',
      dueAt: ctx.now,
      updatedAt: ctx.now,
    })
    .onConflictDoNothing();
  nudgeAfter(ctx);
}

/**
 * A project started in a thread gives the thread its own title, so the thread, its project and the project's plan go by
 * one name. A name a person gave stays. A title turn still at work is let go: its late title is not wanted any more.
 */
export async function titleFromProject(
  ctx: ApplyContext,
  conv: ConversationRow,
  rootId: string,
  projectTitle: string,
): Promise<void> {
  if (!threadedRoom(conv)) return;
  const title = cleanThreadTitle(projectTitle);
  if (!title) return;
  // Only a thread of this room that is still there takes the name; the project starts either way.
  const [root] = await ctx.tx
    .select({
      conversationId: messages.conversationId,
      threadRootId: messages.threadRootId,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(eq(messages.id, rootId));
  if (!root || root.conversationId !== conv.id || root.threadRootId || root.deletedAt) return;
  const row = await titleRow(ctx.tx, rootId);
  if (row?.titleBy === 'person' || (row?.title === title && row.state === 'done')) return;
  const named = {
    title,
    titleBy: 'auto' as const,
    titledAt: ctx.now,
    state: 'done' as const,
    dispatchId: null,
    tries: 0,
    dueAt: null,
    updatedAt: ctx.now,
  };
  await ctx.tx
    .insert(threadTitles)
    .values({ rootId, burrowId: ctx.burrow.id, conversationId: conv.id, ...named })
    .onConflictDoUpdate({ target: threadTitles.rootId, set: named });
  const event = await ctx.emit({
    type: THREAD_TITLED_EVENT,
    kind: 'Messages',
    text: null,
    where: null,
    payload: { conversationId: conv.id, rootId },
  });
  publishTitle(ctx, conv, rootId, { text: title, by: 'auto' }, event.id);
}

/** The assistant's reply in a thread whose first message didn't say what it is about: one more title turn. */
export async function titleAfterReply(ctx: ApplyContext, rootId: string): Promise<void> {
  const again = await ctx.tx
    .update(threadTitles)
    .set({ state: 'due', turn: 'again', dueAt: ctx.now, updatedAt: ctx.now })
    .where(and(eq(threadTitles.rootId, rootId), eq(threadTitles.state, 'after_reply')))
    .returning({ rootId: threadTitles.rootId });
  if (again.length) nudgeAfter(ctx);
}

export const startThreadTitle = defineCommand({
  name: 'thread_title.start',
  schema: z.object({
    rootId: MessageId,
    /** The provider's smallest model (`titleRuntime`). */
    runtime: ChatRuntime,
    /** Whose sign-in it runs on: the room's person, a channel's owner. Null: nobody's, it can't run. */
    personId: z.string().min(1).max(64).nullable(),
    /** An AI is ready to run it now. */
    ready: z.boolean(),
  }),
  async apply(
    tx,
    ctx,
    input,
  ): Promise<{ state: 'writing' | 'due' | 'failed'; dispatchId: string | null } | null> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant names threads.');
    const row = await titleRow(tx, input.rootId);
    if (!row || row.burrowId !== ctx.burrow.id || row.state !== 'due') return null;
    const person = input.personId ? await loadPrincipalRow(tx, input.personId) : undefined;
    const account = person?.kind === 'person' && person.burrowId === ctx.burrow.id ? person.accountId : null;
    const woken =
      input.ready && account
        ? await wakeQuietly(ctx, {
            agentId: ctx.actor.id,
            conversationId: row.conversationId,
            // A thread id no message has: the turn reads only the thread it is given, and nothing of it is posted.
            threadRootId: newId('message'),
            person: account,
            trigger: 'thread_title',
            coalesce: false,
            own: true,
            runtime: input.runtime,
          })
        : null;
    if (woken) {
      await tx
        .update(threadTitles)
        .set({ state: 'writing', dispatchId: woken.dispatchId, updatedAt: ctx.now })
        .where(eq(threadTitles.rootId, row.rootId));
      return { state: 'writing', dispatchId: woken.dispatchId };
    }
    // No AI ready (no runner yet, not signed in): a little later, a few times, then the first line stays.
    const tries = row.tries + 1;
    const state = tries >= THREAD_TITLE_TRIES ? 'failed' : 'due';
    await tx
      .update(threadTitles)
      .set({
        state,
        tries,
        dueAt: state === 'due' ? new Date(ctx.now.getTime() + THREAD_TITLE_RETRY_MS) : null,
        updatedAt: ctx.now,
      })
      .where(eq(threadTitles.rootId, row.rootId));
    if (state === 'failed') ctx.after(async () => titleSettled(row.rootId));
    return { state, dispatchId: null };
  },
});

export const writeThreadTitle = defineCommand({
  name: 'thread_title.write',
  schema: z.object({ dispatchId: z.string().min(1).max(64), ...ThreadTitleInput.shape }),
  async apply(tx, ctx, input): Promise<{ kept: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant names threads.');
    const found = await titleOfTurn(tx, ctx.burrow.id, input.dispatchId);
    // Renamed by a person meanwhile, or asked again: this turn's title isn't wanted any more.
    const row = found ? await titleRow(tx, found.rootId) : null;
    if (!row || row.dispatchId !== input.dispatchId || row.state !== 'writing') return { kept: false };
    const title = cleanThreadTitle(input.title);
    if (!title) throw badRequest('Give the thread a title of a few words, then call thread_title again.');
    const conv = await loadConversationRow(tx, row.conversationId);
    if (!conv) return { kept: false };
    // A name a person gave stays, unless they asked for a new title.
    if (row.titleBy === 'person' && row.turn !== 'refresh') {
      await tx
        .update(threadTitles)
        .set({ state: 'done', updatedAt: ctx.now })
        .where(eq(threadTitles.rootId, row.rootId));
      ctx.after(async () => titleSettled(row.rootId));
      return { kept: false };
    }
    const unclear = input.unclear === true && row.turn === 'first';
    await tx
      .update(threadTitles)
      .set({
        title,
        titleBy: 'auto',
        titledAt: ctx.now,
        state: unclear ? 'after_reply' : 'done',
        tries: 0,
        updatedAt: ctx.now,
      })
      .where(eq(threadTitles.rootId, row.rootId));
    const event = await ctx.emit({
      type: THREAD_TITLED_EVENT,
      kind: 'Messages',
      text: null,
      where: null,
      payload: { conversationId: conv.id, rootId: row.rootId, dispatchId: input.dispatchId },
    });
    publishTitle(ctx, conv, row.rootId, { text: title, by: 'auto' }, event.id);
    ctx.after(async () => titleSettled(row.rootId));
    return { kept: true };
  },
});

/**
 * The thread a person names or asks a title for: a thread of their own room, or of a channel they see that isn't
 * archived (whoever may settle it). Anything else is `not_found`.
 */
async function personsThread(ctx: ApplyContext, rootId: string, channel: boolean) {
  if (ctx.actor.kind !== 'person') throw forbidden('Only people name threads.');
  const [root] = await ctx.tx
    .select({ id: messages.id, threadRootId: messages.threadRootId, deletedAt: messages.deletedAt })
    .from(messages)
    .where(eq(messages.id, rootId));
  const conv =
    root && !root.threadRootId && !root.deletedAt
      ? await loadConversationRow(ctx.tx, (await messageConversation(ctx.tx, root.id)) ?? '')
      : undefined;
  const place = conv && (await maySettle(ctx, conv)) ? await settlePlaceOf(ctx.tx, conv) : null;
  if (!root || !conv || !place || (place.room === 'channel') !== channel) throw notFound('Thread');
  return { conv, room: place.room };
}

async function messageConversation(tx: Tx, id: string): Promise<string | null> {
  const [row] = await tx
    .select({ conversationId: messages.conversationId })
    .from(messages)
    .where(eq(messages.id, id));
  return row?.conversationId ?? null;
}

/** “Chat”, “Feedback” or “#general”, for the audit log. */
function whereOf(room: string, conv: ConversationRow): string {
  if (room === 'channel') return `#${conv.title ?? ''}`;
  return room === 'feedback' ? 'Feedback' : 'Chat';
}

export const renameThreadTitle = defineCommand({
  name: 'thread_title.rename',
  schema: z.object({
    rootId: MessageId,
    title: RenameThreadBody.shape.title,
    // A channel's thread (`channels.renameThread`); else one of the caller's rooms (`chats.renameThread`).
    channel: z.boolean().default(false),
  }),
  async apply(tx, ctx, input) {
    const { conv, room } = await personsThread(ctx, input.rootId, input.channel);
    const row = await titleRow(tx, input.rootId);
    const text = input.title?.replace(/\s+/g, ' ').trim() || null;
    const answer = { conversationId: conv.id, room, rootId: input.rootId };
    if (text) {
      if (row?.titleBy === 'person' && row.title === text) return { ...answer, changed: false } as const;
      const named = {
        title: text,
        titleBy: 'person' as const,
        titledAt: ctx.now,
        state: 'done' as const,
        dispatchId: null,
        tries: 0,
        dueAt: null,
        updatedAt: ctx.now,
      };
      await tx
        .insert(threadTitles)
        .values({ rootId: input.rootId, burrowId: ctx.burrow.id, conversationId: conv.id, ...named })
        .onConflictDoUpdate({ target: threadTitles.rootId, set: named });
    } else {
      // Given back to Whombat: its own name was a person's, so it makes a new one from the whole thread.
      if (row?.titleBy !== 'person') return { ...answer, changed: false } as const;
      await tx
        .update(threadTitles)
        .set({
          title: null,
          titleBy: null,
          titledAt: null,
          state: 'due',
          turn: 'refresh',
          dispatchId: null,
          tries: 0,
          dueAt: ctx.now,
          updatedAt: ctx.now,
        })
        .where(eq(threadTitles.rootId, input.rootId));
      nudgeAfter(ctx);
    }
    const where = whereOf(room, conv);
    const event = await ctx.emit({
      type: THREAD_RENAMED_EVENT,
      kind: 'Messages',
      text: `Renamed a thread in ${where}`,
      where,
      payload: { conversationId: conv.id, rootId: input.rootId, by: text ? 'person' : 'auto' },
    });
    publishTitle(ctx, conv, input.rootId, text ? { text, by: 'person' } : null, event.id);
    return { ...answer, changed: true, eventId: event.id } as const;
  },
});

export const refreshThreadTitle = defineCommand({
  name: 'thread_title.refresh',
  schema: z.object({ rootId: MessageId, channel: z.boolean().default(false) }),
  async apply(tx, ctx, input) {
    const { conv, room } = await personsThread(ctx, input.rootId, input.channel);
    const row = await titleRow(tx, input.rootId);
    const answer = { conversationId: conv.id, room, rootId: input.rootId, before: row?.title ?? null };
    // A turn already on its way answers this ask too.
    if (row?.state === 'due' || row?.state === 'writing') return answer;
    const asked = {
      state: 'due' as const,
      turn: 'refresh' as const,
      dispatchId: null,
      tries: 0,
      dueAt: ctx.now,
    };
    await tx
      .insert(threadTitles)
      .values({
        rootId: input.rootId,
        burrowId: ctx.burrow.id,
        conversationId: conv.id,
        ...asked,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({ target: threadTitles.rootId, set: { ...asked, updatedAt: ctx.now } });
    return answer;
  },
});

export const tidyThreadTitles = defineCommand({
  name: 'thread_title.tidy',
  schema: z.object({}),
  async apply(tx, ctx): Promise<{ again: number; failed: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant tidies thread titles.');
    const writing = await tx
      .select()
      .from(threadTitles)
      .where(and(eq(threadTitles.burrowId, ctx.burrow.id), eq(threadTitles.state, 'writing')))
      .for('update');
    const turns = writing.flatMap((w) => (w.dispatchId ? [w.dispatchId] : []));
    const ended = new Set(
      turns.length
        ? (
            await tx
              .select({ id: dispatches.id })
              .from(dispatches)
              .where(
                and(
                  inArray(dispatches.id, turns),
                  inArray(dispatches.state, ['done', 'failed', 'cancelled']),
                ),
              )
          ).map((d) => d.id)
        : [],
    );
    const late = writing.filter(
      (w) =>
        !w.dispatchId ||
        ended.has(w.dispatchId) ||
        ctx.now.getTime() - w.updatedAt.getTime() >= THREAD_TITLE_WRITING_MAX_MS,
    );
    let failed = 0;
    for (const w of late) {
      const tries = w.tries + 1;
      const state = tries >= THREAD_TITLE_TRIES ? 'failed' : 'due';
      if (state === 'failed') failed++;
      await tx
        .update(threadTitles)
        .set({
          state,
          tries,
          dispatchId: null,
          dueAt: state === 'due' ? new Date(ctx.now.getTime() + THREAD_TITLE_RETRY_MS) : null,
          updatedAt: ctx.now,
        })
        .where(eq(threadTitles.rootId, w.rootId));
      if (state === 'failed') ctx.after(async () => titleSettled(w.rootId));
    }
    // A turn no runner took in time is over: it never names the thread late.
    const stale = late.flatMap((w) => (w.dispatchId && !ended.has(w.dispatchId) ? [w.dispatchId] : []));
    if (stale.length)
      await tx
        .update(dispatches)
        .set({ state: 'cancelled', finishedAt: ctx.now, error: 'expired' })
        .where(and(inArray(dispatches.id, stale), eq(dispatches.state, 'queued')));
    if (late.length > failed) nudgeAfter(ctx);
    return { again: late.length - failed, failed };
  },
});

export const catchUpThreadTitles = defineCommand({
  name: 'thread_title.catch_up',
  schema: z.object({
    threads: z.array(z.object({ rootId: MessageId, conversationId: z.string().min(1).max(64) })).max(20),
  }),
  async apply(tx, ctx, input): Promise<{ due: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant names threads.');
    if (!input.threads.length) return { due: 0 };
    // Only first messages of this Whombat's threads, where they still are.
    const roots = await tx
      .select({ id: messages.id, conversationId: messages.conversationId })
      .from(messages)
      .where(
        and(
          eq(messages.burrowId, ctx.burrow.id),
          inArray(
            messages.id,
            input.threads.map((t) => t.rootId),
          ),
          isNull(messages.threadRootId),
        ),
      );
    if (!roots.length) return { due: 0 };
    const added = await tx
      .insert(threadTitles)
      .values(
        roots.map((r) => ({
          rootId: r.id,
          burrowId: ctx.burrow.id,
          conversationId: r.conversationId,
          turn: 'first' as const,
          state: 'due' as const,
          dueAt: ctx.now,
          updatedAt: ctx.now,
        })),
      )
      .onConflictDoNothing()
      .returning({ rootId: threadTitles.rootId });
    return { due: added.length };
  },
});

export const THREAD_TITLE_COMMANDS = [
  startThreadTitle,
  writeThreadTitle,
  renameThreadTitle,
  refreshThreadTitle,
  tidyThreadTitles,
  catchUpThreadTitles,
];
