/**
 * Messages sent from this tab whose delivery isn't settled: what the person wrote stays on screen (a new question as
 * its own thread, a reply in its thread) with “Not confirmed yet” and Check again until the box's copy shows, a check
 * finds it, or it is sent again. A refetch of a list or a thread, or a pane opened again, shows it again from here.
 *
 * Kept in memory beside the session's command tracker, which holds the exact request (`TrackedCommand.input`): a send
 * shows only while the tracker still tracks it and the box didn't refuse it, so clearing the tracker (sign-out,
 * another account or box) hides them all. The managed session saves an encrypted copy for reloads in this tab.
 */
import type { QueryClient } from '@tanstack/react-query';
import { sendWasLost, wentThrough } from '@whombat/client';
import { isOptimisticMessage, queryKeys } from '@whombat/client/query';
import type { CommandTracker, TrackedCommand } from '@whombat/client/session';
import type { ChatRoom, ChatRuntime, ChatThread, Message } from '@whombat/core';
import { useMemo, useSyncExternalStore } from 'react';
import { localThreadRow } from './optimisticThreads';

export interface PendingSend {
  requestId: string;
  clientId: string;
  burrow: string;
  conversationId: string;
  /** The thread it replies in; null for a new question, whose thread is its own (`message.id`). */
  threadRootId: string | null;
  /** What shows: the local copy (`msg_local-…`) with the words, mentions and files as sent. */
  message: Message;
  /** A new question's room and where its thread lives, to show it again. */
  room?: ChatRoom;
  where?: string;
  runtime?: ChatRuntime;
}

const stores = new WeakMap<CommandTracker, Map<string, PendingSend>>();
const observers = new WeakMap<CommandTracker, () => void>();
const listeners = new Set<() => void>();

function changed(tracker: CommandTracker): void {
  observers.get(tracker)?.();
  for (const listener of [...listeners]) listener();
}

function storeOf(tracker: CommandTracker): Map<string, PendingSend> {
  let store = stores.get(tracker);
  if (!store) {
    const sends = new Map<string, PendingSend>();
    // Sends the tracker has tracked: a send is remembered just before its call starts tracking it.
    const tracked = new WeakSet<PendingSend>();
    store = sends;
    stores.set(tracker, sends);
    // What the tracker forgot (cleared at sign-out or a switch) goes from here too; a new phase shows at once.
    tracker.subscribe(() => {
      for (const [id, send] of sends) {
        if (tracker.get(id)) tracked.add(send);
        else if (tracked.has(send)) sends.delete(id);
      }
      changed(tracker);
    });
  }
  return store;
}

/** The session follows its own sends, including removals that leave the command in the tracker. */
export function watchPendingSends(
  tracker: CommandTracker,
  update: (sends: ReadonlyMap<string, PendingSend>) => void,
): () => void {
  const sends = storeOf(tracker);
  const notify = () => update(sends);
  observers.set(tracker, notify);
  notify();
  return () => {
    if (observers.get(tracker) === notify) observers.delete(tracker);
  };
}

/** Keep `send` on screen until its delivery is settled. */
export function rememberSend(tracker: CommandTracker | null, send: PendingSend): void {
  if (!tracker) return;
  storeOf(tracker).set(send.requestId, send);
  changed(tracker);
}

/** It went, it was refused or its words went back into the box: nothing more to show. */
export function forgetSend(tracker: CommandTracker | null, requestId: string): void {
  if (tracker && stores.get(tracker)?.delete(requestId)) changed(tracker);
}

/** The box's copy is on screen: neither the send nor its tracked command is needed any more. */
export function sendArrived(tracker: CommandTracker | null, requestId: string): void {
  if (!tracker) return;
  forgetSend(tracker, requestId);
  // A call still on its way settles itself; only a finished one is forgotten here.
  if (tracker.get(requestId)?.settled) tracker.forget(requestId);
}

/** The tracked command while the send shows (tracked, not refused). */
export function shownCommand(tracker: CommandTracker, send: PendingSend): TrackedCommand | undefined {
  const command = tracker.get(send.requestId);
  return command && command.phase !== 'rejected' ? command : undefined;
}

function shownSends(tracker: CommandTracker | null, keep: (send: PendingSend) => boolean): PendingSend[] {
  if (!tracker) return [];
  const sends = stores.get(tracker);
  if (!sends) return [];
  return [...sends.values()].filter((send) => keep(send) && !!shownCommand(tracker, send));
}

/** The send of a new question shown as the thread `localId` (`msg_local-…`), while it shows. */
export function pendingQuestion(tracker: CommandTracker | null, localId: string): PendingSend | undefined {
  return shownSends(tracker, (s) => s.threadRootId === null && s.message.id === localId)[0];
}

/** The send of this request, shown or not. */
export function pendingSend(tracker: CommandTracker | null, requestId: string): PendingSend | undefined {
  return tracker ? stores.get(tracker)?.get(requestId) : undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const NO_SENDS: readonly PendingSend[] = [];

/**
 * The sends that show in a conversation, oldest first: replies in `threadRootId`, or with null the new questions.
 * Each carries the phase its tracked command is in, so the list changes when a check moves it on.
 */
export function usePendingSends(
  tracker: CommandTracker | null,
  conversationId: string | undefined,
  threadRootId: string | null | undefined,
): readonly PendingSend[] {
  const key = useSyncExternalStore(
    subscribe,
    () => {
      if (!conversationId || threadRootId === undefined) return '';
      return shownSends(
        tracker,
        (s) => s.conversationId === conversationId && s.threadRootId === threadRootId,
      )
        .map((s) => `${s.requestId}:${tracker?.get(s.requestId)?.phase}`)
        .join(' ');
    },
    () => '',
  );
  return useMemo(() => {
    if (!key || !conversationId || threadRootId === undefined) return NO_SENDS;
    return shownSends(
      tracker,
      (s) => s.conversationId === conversationId && s.threadRootId === threadRootId,
    ).sort((a, b) => a.message.createdAt.localeCompare(b.message.createdAt));
  }, [key, tracker, conversationId, threadRootId]);
}

/** The new question shown as the thread `localId`, while it shows. */
export function usePendingQuestion(tracker: CommandTracker | null, localId: string): PendingSend | undefined {
  const key = useSyncExternalStore(
    subscribe,
    () => {
      const send = pendingQuestion(tracker, localId);
      return send ? `${send.requestId}:${tracker?.get(send.requestId)?.phase}` : '';
    },
    () => '',
  );
  return useMemo(() => (key ? pendingQuestion(tracker, localId) : undefined), [key, tracker, localId]);
}

/**
 * A room's Threads list with its new questions still on their way at the top, newest first, each once: a refetch of
 * the list doesn't drop them.
 */
export function withPendingRows(
  threads: readonly ChatThread[],
  pending: readonly PendingSend[],
  room: ChatRoom,
  confirmed: ReadonlyMap<string, Message>,
): readonly ChatThread[] {
  if (!pending.length) return threads;
  // Thread rows have no client id. Only a message read can prove which local and stored roots
  // are the same question. Hide the extra row immediately, even before the effect updates the URL.
  const ids = new Set(threads.map((t) => t.rootId));
  const kept = confirmed.size
    ? threads.filter((t) => {
        const real = confirmed.get(t.rootId);
        return !real || !ids.has(real.id);
      })
    : threads;
  const rows = pending.filter((s) => {
    const real = confirmed.get(s.message.id);
    return s.room === room && !ids.has(s.message.id) && !(real && ids.has(real.id));
  });
  if (!rows.length) return kept;
  return [
    ...rows.map((s) => localThreadRow(s.message, room, s.conversationId, s.runtime)).reverse(),
    ...kept,
  ];
}

/**
 * How a send that threw ended: `lost` (refused, or it never reached the box: its words go back into the box),
 * `stored` (it went through without its answer: the box's copy is read again) or `uncertain` (it may have arrived:
 * it stays with Check again, and is never sent again by itself).
 */
export function sendFailure(error: unknown): 'lost' | 'stored' | 'uncertain' {
  if (wentThrough(error)) return 'stored';
  return sendWasLost({ error }) ? 'lost' : 'uncertain';
}

/** Read again what can hold the box's copy of a send: its conversation's list and, for a reply, its thread. */
export function readSendAgain(qc: QueryClient, send: Pick<PendingSend, 'conversationId' | 'threadRootId'>) {
  const list = qc.invalidateQueries({
    queryKey: queryKeys.scope('messages.list', { conversationId: send.conversationId }),
  });
  if (send.threadRootId)
    return qc.invalidateQueries({
      queryKey: queryKeys.scope('messages.thread', { messageId: send.threadRootId }),
    });
  return list;
}

/** The box's copy of a send among `messages` (same client id, not a local copy). */
export function storedCopy(messages: readonly Message[], send: PendingSend): Message | undefined {
  return messages.find(
    (m) => m.clientId === send.clientId && m.authorId === send.message.authorId && !isOptimisticMessage(m),
  );
}
