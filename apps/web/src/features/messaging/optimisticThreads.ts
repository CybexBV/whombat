/**
 * Optimistic new-chat thread seeding and confirmation: lets a new Chat or Feedback thread open on the first frame with
 * its local root message, then seamlessly swap its cache and URL to the server-confirmed message id without flashing a
 * skeleton or losing an in-progress reply draft.
 */
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { queryKeys, type WhombatQueries } from '@whombat/client/query';
import {
  CHAT_THREAD_TEXT_MAX,
  type ChatRoom,
  type ChatRuntime,
  type ChatThread,
  type ChatThreadsResponse,
  type Message,
} from '@whombat/core';
import type { ThreadView } from '@whombat/core/contracts';
import { draftKeyFor, readDraft, writeDraft } from './drafts';
import { THREAD_PAGE } from './useThreadPages';

interface PendingRoot {
  promise: Promise<string | null>;
  resolve: (realId: string | null) => void;
}

const pendingRoots = new Map<string, PendingRoot>();

function beginOptimisticThread(localId: string): void {
  if (pendingRoots.has(localId)) return;
  let resolve!: (realId: string | null) => void;
  const promise = new Promise<string | null>((r) => {
    resolve = r;
  });
  pendingRoots.set(localId, { promise, resolve });
}

function finishOptimisticThread(localId: string, realId: string | null): void {
  const entry = pendingRoots.get(localId);
  if (!entry) return;
  pendingRoots.delete(localId);
  entry.resolve(realId);
}

/** True while `localId` belongs to an in-flight new-thread send. */
export function isPendingOptimisticThread(localId: string): boolean {
  return pendingRoots.has(localId);
}

/** Resolves with the server-confirmed root id once an optimistic thread confirms, or null if it failed/aborted. */
export function awaitOptimisticThread(localId: string): Promise<string | null> {
  return pendingRoots.get(localId)?.promise ?? Promise.resolve(null);
}

function removeOptimisticThreadFromLists(qc: QueryClient, localId: string): void {
  qc.setQueriesData<InfiniteData<ChatThreadsResponse, string | undefined> | ChatThreadsResponse>(
    { queryKey: queryKeys.scope('chats.threads') },
    (old) => {
      if (!old) return old;
      if ('pages' in old) {
        let changed = false;
        const pages = old.pages.map((page) => {
          const filtered = page.threads.filter((t) => t.rootId !== localId);
          if (filtered.length === page.threads.length) return page;
          changed = true;
          return { ...page, threads: filtered };
        });
        return changed ? { ...old, pages } : old;
      }
      const filtered = old.threads.filter((t) => t.rootId !== localId);
      return filtered.length === old.threads.length ? old : { ...old, threads: filtered };
    },
  );
}

/** A local question's row in its room's Threads list. */
export function localThreadRow(
  message: Message,
  room: ChatRoom,
  conversationId: string,
  runtime?: ChatRuntime,
): ChatThread {
  const text = message.text.slice(0, CHAT_THREAD_TEXT_MAX);
  const titleText = text.trim()
    ? text
    : message.attachments.length === 1
      ? 'A file'
      : message.attachments.length > 1
        ? `${message.attachments.length} files`
        : '';
  return {
    conversationId,
    room,
    rootId: message.id,
    authorId: message.authorId,
    text: titleText,
    subject: message.subject ?? null,
    createdAt: message.createdAt,
    replyCount: 0,
    lastAt: message.createdAt,
    working: false,
    settled: null,
    ...(runtime ? { runtime } : {}),
  };
}

/**
 * The question's delivery isn't settled (no answer came, or it went through without one): its thread stays as it is,
 * and a reply typed there stops waiting for an answer that won't come.
 */
export function releaseOptimisticThread(localId: string): void {
  finishOptimisticThread(localId, null);
}

/** Seed both `messages.thread` and `chats.threads` caches synchronously so the new thread opens immediately. */
export function seedOptimisticChatThread(
  qc: QueryClient,
  queries: WhombatQueries,
  input: {
    burrow: string;
    room: ChatRoom;
    conversationId: string;
    where: string;
    message: Message;
    runtime?: ChatRuntime;
  },
): void {
  const { burrow, room, conversationId, where, message, runtime } = input;
  beginOptimisticThread(message.id);
  const threadKey = queries.messages.thread({
    params: { burrow, messageId: message.id },
    query: { limit: THREAD_PAGE },
  }).queryKey;
  const view: ThreadView = {
    root: message,
    replies: [],
    conversationId,
    where,
    topic: null,
    more: null,
  };
  qc.setQueryData(threadKey, view);

  const threadsKey = queries.chats.threadsInfinite({
    params: { burrow },
    query: { room, state: 'open' },
  }).queryKey;
  const row = localThreadRow(message, room, conversationId, runtime);
  qc.setQueryData<InfiniteData<ChatThreadsResponse, string | undefined>>(threadsKey, (old) => {
    if (!old?.pages.length) return old;
    const first = old.pages[0];
    if (!first || first.threads.some((t) => t.rootId === row.rootId)) return old;
    return {
      ...old,
      pages: [{ ...first, threads: [row, ...first.threads] }, ...old.pages.slice(1)],
    };
  });
}

/**
 * Swap an optimistic thread over to its server-confirmed root id: drop the temporary list row, pre-populate the real
 * thread query as stale (`updatedAt: 0`) so it renders without a skeleton while fetching replies, carry over any reply
 * draft typed during the round-trip, and release reply waiters.
 */
export function confirmOptimisticChatThread(
  qc: QueryClient,
  queries: WhombatQueries,
  input: {
    burrow: string;
    localId: string;
    realMessage: Message;
    where: string;
  },
): void {
  const { burrow, localId, realMessage, where } = input;
  // Swap the optimistic list row in-place to the server-confirmed root id so the list never flickers.
  const titleText = realMessage.text.slice(0, CHAT_THREAD_TEXT_MAX);
  qc.setQueriesData<InfiniteData<ChatThreadsResponse, string | undefined>>(
    { queryKey: ['whombat', 'chats.threads'] },
    (old) => {
      if (!old?.pages.length) return old;
      let changed = false;
      const hasReal = old.pages.some((p) => p.threads.some((t) => t.rootId === realMessage.id));
      const pages = old.pages.map((p) => {
        if (!p.threads.some((t) => t.rootId === localId)) return p;
        changed = true;
        const threads = hasReal
          ? p.threads.filter((t) => t.rootId !== localId)
          : p.threads.map((t) =>
              t.rootId === localId
                ? {
                    ...t,
                    rootId: realMessage.id,
                    text: titleText || t.text,
                    subject: realMessage.subject ?? t.subject,
                    createdAt: realMessage.createdAt,
                    lastAt: realMessage.createdAt,
                  }
                : t,
            );
        return { ...p, threads };
      });
      return changed ? { ...old, pages } : old;
    },
  );
  const localDraftKey = draftKeyFor(qc, burrow, 'thread', localId);
  const localDraft = readDraft(localDraftKey);
  if (localDraft) {
    const realDraftKey = draftKeyFor(qc, burrow, 'thread', realMessage.id);
    if (!readDraft(realDraftKey)) writeDraft(realDraftKey, localDraft);
    writeDraft(localDraftKey, '');
  }
  const realKey = queries.messages.thread({
    params: { burrow, messageId: realMessage.id },
    query: { limit: THREAD_PAGE },
  }).queryKey;
  if (!qc.getQueryData(realKey)) {
    const seeded: ThreadView = {
      root: realMessage,
      replies: [],
      conversationId: realMessage.conversationId,
      where,
      topic: null,
      more: null,
    };
    qc.setQueryData(realKey, seeded, { updatedAt: 0 });
  }
  const localKey = queries.messages.thread({
    params: { burrow, messageId: localId },
    query: { limit: THREAD_PAGE },
  }).queryKey;
  qc.removeQueries({ queryKey: localKey, exact: true });
  finishOptimisticThread(localId, realMessage.id);
}

/**
 * Clean up an optimistic thread when sending fails or is refused. A reply typed in it goes to `keepDraftIn` (the new
 * chat's box), after what is there.
 */
export function rollbackOptimisticChatThread(
  qc: QueryClient,
  queries: WhombatQueries,
  input: { burrow: string; localId: string; keepDraftIn?: string },
): void {
  const { burrow, localId, keepDraftIn } = input;
  removeOptimisticThreadFromLists(qc, localId);
  const localDraftKey = draftKeyFor(qc, burrow, 'thread', localId);
  const reply = readDraft(localDraftKey);
  if (reply && keepDraftIn) {
    const there = readDraft(keepDraftIn);
    writeDraft(keepDraftIn, there ? `${there}\n\n${reply}` : reply);
  }
  writeDraft(localDraftKey, '');
  const localKey = queries.messages.thread({
    params: { burrow, messageId: localId },
    query: { limit: THREAD_PAGE },
  }).queryKey;
  qc.removeQueries({ queryKey: localKey, exact: true });
  finishOptimisticThread(localId, null);
}
