/**
 * Messages written while the phone is offline (AP-717): kept in order — on the device, sealed in the `SecureBox` like the
 * cached burrow — shown under the conversation as “Waiting to send”, and sent one after another once the connection is
 * back. Each keeps the client id it was written with, so a send that may already have arrived is the same request again
 * (the server's idempotency), never a second copy. One the server refuses stays as “Not sent” with Retry and Delete;
 * the messages after it in the same conversation wait behind it, so a conversation never reads out of order.
 *
 * Pure apart from the injected `send` and box (`OutboxProvider` wires the client and the phone's box).
 */
import { backoffDelay } from '@whombat/client';
import { newClientId } from '@whombat/client/query';
import type { ChatRuntime, Message } from '@whombat/core';
import { mobileTranslator } from '../i18n/translate';
import type { SecureBox } from './secureBox';

export interface OutboxMessage {
  /** The message's client id: its idempotency key on every attempt. */
  id: string;
  burrow: string;
  conversationId: string;
  threadRootId: string | null;
  /** Group a previously saved reply link with its root. Keep the original target in a repeated send. */
  resolvedThreadRootId?: string;
  text: string;
  /** The question whose answer control sent this reply. */
  quickReplyTo?: string;
  /** Files already uploaded when it was written. */
  attachmentIds?: string[];
  /**
   * What answers a new thread of the Chat, chosen in the box (`SendMessageBody.runtime`, chat-runtime-android.md
   * AP-2719); absent: the agent's own.
   */
  runtime?: ChatRuntime;
  createdAt: number;
  state: 'waiting' | 'sending' | 'failed';
  /** Why it wasn't sent (`failed`). */
  error?: string;
  /** Sends that ended without an answer (the connection went again). */
  attempts: number;
}

type SentOutcome = { kind: 'sent'; messageId?: string; message?: Message };

export type SendOutcome =
  | SentOutcome
  /**
   * Not now: offline, the session went, no answer. Still connected, it is tried again by itself after a growing pause;
   * otherwise on the next connection.
   */
  | { kind: 'later' }
  | { kind: 'failed'; error: string };

/** After this many sends without an answer while online, it shows as not sent rather than trying for ever. */
/** Where a Whombat's waiting messages are kept in its storage scope on the device. */
export const OUTBOX_NAME = 'outbox';

export const MAX_ATTEMPTS = 5;

/** Errors that say nothing was refused: the message is tried again when the connection is back. */
const TRANSIENT = new Set([
  'NetworkError',
  'NotDeliveredError',
  'DeadlineExceededError',
  'SessionClosedError',
  'OutcomeUnknownError',
]);

/**
 * What a send's answer means for the outbox: the server took it (stored, or held for a person's approval — either way
 * it is no longer this phone's to send), it couldn't be reached, or it refused (the reason shown under the message).
 */
export function sendOutcome(
  answer: { result: { status: string; message?: string; data?: { message?: Message } } } | { error: unknown },
  locale?: string,
): SendOutcome {
  const { t } = mobileTranslator(locale);
  if ('result' in answer) {
    const { result } = answer;
    if (result.status === 'ok') {
      const message = result.data?.message;
      return message ? { kind: 'sent', messageId: message.id, message } : { kind: 'sent' };
    }
    if (result.status === 'pending_approval') return { kind: 'sent' };
    return { kind: 'failed', error: result.message?.trim() || t('data.outbox.refused') };
  }
  const error = answer.error as {
    name?: unknown;
    state?: unknown;
    status?: unknown;
    message?: unknown;
  } | null;
  const name = typeof error?.name === 'string' ? error.name : '';
  // It went through, but its answer isn't kept (CT-195).
  if (name === 'OutcomeRedactedError' && error?.state === 'completed') return { kind: 'sent' };
  if (TRANSIENT.has(name)) return { kind: 'later' };
  if (name === 'ApiError') {
    const status = typeof error?.status === 'number' ? error.status : 0;
    if (status >= 500 || status === 408 || status === 429) return { kind: 'later' };
    const message = typeof error?.message === 'string' ? error.message.trim() : '';
    return { kind: 'failed', error: message || t('data.outbox.refused') };
  }
  return { kind: 'failed', error: t('data.outbox.wentWrong') };
}

const queueThread = (item: OutboxMessage) => item.resolvedThreadRootId ?? item.threadRootId;

/** The next message to send: the oldest waiting one with no earlier message in its destination. */
export function nextToSend(
  items: readonly OutboxMessage[],
  unknownThread: (item: OutboxMessage) => boolean = () => false,
  failedLookups?: ReadonlySet<string>,
): OutboxMessage | null {
  const held = new Set<string>();
  const unresolved = new Set<string>();
  const earlierReplies = new Set<string>();
  for (const item of items) {
    const rootId = queueThread(item);
    if (unknownThread(item)) {
      // The box can still accept the original address. Send it when no earlier reply could share its thread.
      if (item.state === 'waiting' && failedLookups?.has(item.id) && !earlierReplies.has(item.conversationId))
        return item;
      unresolved.add(item.conversationId);
      earlierReplies.add(item.conversationId);
      continue;
    }
    if (rootId) {
      earlierReplies.add(item.conversationId);
      if (unresolved.has(item.conversationId)) continue;
    }
    const lane = `${item.conversationId}|${rootId ?? ''}`;
    if (held.has(lane)) continue;
    if (item.state === 'waiting') return item;
    held.add(lane);
  }
  return null;
}

/** The messages one conversation (or one thread) shows as waiting, oldest first. */
export function outboxFor(
  items: readonly OutboxMessage[],
  conversationId: string,
  threadRootId: string | null,
): OutboxMessage[] {
  return items.filter((i) => i.conversationId === conversationId && queueThread(i) === threadRootId);
}

/** The line under a waiting message. */
export function outboxLabel(item: Pick<OutboxMessage, 'state' | 'error'>, locale?: string): string {
  const { t } = mobileTranslator(locale);
  switch (item.state) {
    case 'waiting':
      return t('data.outbox.waiting');
    case 'sending':
      return t('data.outbox.sending');
    case 'failed':
      return item.error ? t('data.outbox.notSentWhy', { error: item.error }) : t('data.outbox.notSent');
  }
}

type AnswerLocation = { conversationId: string; inThread: boolean };
type SeenReply = Pick<Message, 'id' | 'clientId'>;

type AnswerReceipt = AnswerLocation & {
  clientId: string;
  messageId?: string;
  earlierReads: WeakSet<Promise<unknown>>;
};

export type ReplyRead = AnswerLocation & {
  request: Promise<unknown>;
  coversQuestion: (id: string) => boolean;
};

export interface Outbox {
  items(): readonly OutboxMessage[];
  hasPending(conversationId: string, rootId: string | null, onlyAnswers?: boolean): boolean;
  learnCachedThreadRoots(): void;
  answered(): ReadonlyMap<string, AnswerReceipt>;
  seeReplies(messages: readonly SeenReply[], deleted: ReadonlySet<string>, read?: ReplyRead): void;
  subscribe(listener: () => void): () => void;
  /** Starts the outbox and reads what was kept on the device. */
  load(): Promise<void>;
  ready(): boolean;
  add(
    input: Omit<OutboxMessage, 'id' | 'createdAt' | 'state' | 'attempts'> & { id?: string },
    onConfirmed?: (messageId: string) => void,
  ): OutboxMessage;
  retry(id: string): void;
  remove(id: string): void;
  /**
   * Sends what is waiting, in order, while `canSend()` holds; stops at the first one that has to wait, and — still
   * connected — tries again by itself after a pause.
   */
  flush(): Promise<void>;
  /** Drops the pending try-again (the connection went: coming back flushes anyway). */
  pause(): void;
  /** The outbox is left: pending reads and sends stop changing it. */
  dispose(): void;
}

export function createOutbox(input: {
  box: SecureBox;
  /** The storage scope (`managed:<org>/<Whombat>`). */
  scope: string;
  send(item: OutboxMessage): Promise<SendOutcome>;
  cachedThreadRoot?(item: OutboxMessage): string | undefined;
  resolveThreadRoot?(item: OutboxMessage): Promise<string | null>;
  canSend(): boolean;
  /** Reads on their way when an answer is confirmed can still omit that answer. */
  readsInProgress?(): Promise<unknown>[];
  /** Applies a successful outcome before removing the message from the outbox. */
  onSent?(item: OutboxMessage, outcome: SentOutcome): void;
  now?: () => number;
  /** The app's language now, for the reason kept under a message that wasn't sent. */
  locale?: () => string | undefined;
}): Outbox {
  const { box, scope } = input;
  const resolveThreadRoot = input.resolveThreadRoot;
  const unknownThread = (item: OutboxMessage) =>
    !!resolveThreadRoot && item.threadRootId !== null && item.resolvedThreadRootId === undefined;
  const now = input.now ?? Date.now;
  let items: OutboxMessage[] = [];
  let answered = new Map<string, AnswerReceipt>();
  const seenWhileSending = new Map<string, string>();
  let ready = false;
  let loading: Promise<void> | null = null;
  let cancelRestoreDelay: (() => void) | null = null;
  let flushing: Promise<void> | null = null;
  // The one pending try-again after a send without an answer (a box restarting for an update): without it nothing
  // would send the message again until the connection changed, and it would wait for ever.
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let saveRetry: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let generation = 0;
  let offWipe: (() => void) | null = null;
  const removedBeforeRestore = new Set<string>();
  const confirmations = new Map<string, (messageId: string) => void>();
  const listeners = new Set<() => void>();

  const toWaiting = (item: OutboxMessage): OutboxMessage =>
    item.state === 'sending' ? { ...item, state: 'waiting' } : item;
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const clearSaveRetry = () => {
    if (saveRetry !== null) clearTimeout(saveRetry);
    saveRetry = null;
  };
  const save = (next: OutboxMessage[], started: number, attempts = 0) => {
    // Keep the request id of each send on disk so a restart can ask about the same send.
    const kept = next.map(toWaiting);
    void (kept.length ? box.save(scope, OUTBOX_NAME, kept) : box.remove(scope, OUTBOX_NAME)).catch(() => {
      if (started !== generation || items !== next) return;
      saveRetry = setTimeout(() => {
        saveRetry = null;
        save(next, started, attempts + 1);
      }, backoffDelay(attempts));
    });
  };
  const set = (next: OutboxMessage[], persist = ready) => {
    clearSaveRetry();
    items = next;
    if (persist) save(next, generation);
    notify();
  };
  const update = (id: string, patch: Partial<OutboxMessage>) =>
    set(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  const withCachedThreadRoots = (rows: OutboxMessage[]): OutboxMessage[] => {
    if (!input.cachedThreadRoot || !rows.some(unknownThread)) return rows;
    const mapped = rows.map((item) => {
      const rootId = unknownThread(item) ? input.cachedThreadRoot?.(item) : undefined;
      return rootId ? { ...item, resolvedThreadRootId: rootId } : item;
    });
    return mapped.some((item, index) => item !== rows[index]) ? mapped : rows;
  };

  const reconcile = (added: OutboxMessage[]) => {
    const removed = new Set(removedBeforeRestore);
    return box.update<OutboxMessage[]>(scope, OUTBOX_NAME, (saved) => {
      // Include every startup addition. An earlier append may have failed while a later one got to disk.
      const pending = new Map(added.map((item) => [item.id, item]));
      const earlier: OutboxMessage[] = [];
      for (const item of Array.isArray(saved) ? saved : []) {
        if (removed.has(item.id)) continue;
        if (pending.has(item.id)) pending.set(item.id, item);
        else earlier.push(item);
      }
      const next = [...earlier, ...pending.values()];
      return next.length ? next : null;
    });
  };

  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };
  const releaseWork = () => {
    generation++;
    cancelRestoreDelay?.();
    loading = null;
    flushing = null;
    removedBeforeRestore.clear();
    confirmations.clear();
    seenWhileSending.clear();
    answered = new Map();
    clearRetry();
    clearSaveRetry();
  };
  const retryLater = (attempts: number) => {
    clearRetry();
    if (disposed || !input.canSend() || (!nextToSend(items, unknownThread) && !items.some(unknownThread)))
      return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flush();
    }, backoffDelay(attempts));
  };

  const waitToRestore = (attempt: number) =>
    new Promise<void>((resume) => {
      const done = () => {
        cancelRestoreDelay = null;
        resume();
      };
      const timer = setTimeout(done, backoffDelay(attempt));
      cancelRestoreDelay = () => {
        clearTimeout(timer);
        done();
      };
    });

  const restore = async (started: number) => {
    let attempts = 0;
    while (started === generation) {
      const added = items;
      let saved: OutboxMessage[] | null;
      try {
        // Read the latest disk contents when there were changes, and commit them before sending.
        saved =
          added.length || removedBeforeRestore.size
            ? await reconcile(added)
            : await box.load<OutboxMessage[]>(scope, OUTBOX_NAME);
      } catch {
        // Storage can still contain messages or a deletion that didn't take. Retry before using the queue.
        if (started !== generation) return;
        await waitToRestore(attempts++);
        continue;
      }
      if (started !== generation) return;
      if (items !== added) continue;
      removedBeforeRestore.clear();
      ready = true;
      const restored = Array.isArray(saved) ? saved.map(toWaiting) : [];
      const known = withCachedThreadRoots(restored);
      set(known, known !== restored);
      return;
    }
  };
  const load = () => {
    disposed = false;
    offWipe ??= box.onWipe(() => {
      // The wipe already ordered removal on disk. Discard its old messages and any sends waiting for an answer.
      releaseWork();
      ready = true;
      set([], false);
    });
    if (ready) return Promise.resolve();
    loading ??= restore(generation);
    return loading;
  };

  const run = async (started: number) => {
    clearRetry();
    await load();
    const deferredLookups = new Set<string>();
    while (started === generation) {
      if (!input.canSend()) return;
      const next = nextToSend(items, unknownThread, deferredLookups);
      if (!next) {
        const unresolved = items.find((item) => unknownThread(item) && !deferredLookups.has(item.id));
        if (!unresolved || !resolveThreadRoot) {
          if (deferredLookups.size && items.some((item) => item.state === 'waiting')) retryLater(1);
          return;
        }
        try {
          const rootId = await resolveThreadRoot(unresolved);
          if (started !== generation) return;
          if (
            rootId &&
            items.some(
              (item) =>
                item.id === unresolved.id &&
                item.threadRootId === unresolved.threadRootId &&
                unknownThread(item),
            )
          )
            update(unresolved.id, { resolvedThreadRootId: rootId });
          else deferredLookups.add(unresolved.id);
        } catch {
          deferredLookups.add(unresolved.id);
        }
        continue;
      }
      update(next.id, { state: 'sending' });
      let outcome: SendOutcome;
      try {
        outcome = await input.send(next);
      } catch (error) {
        outcome = sendOutcome({ error }, input.locale?.());
      }
      if (started !== generation) return;
      if (!items.some((i) => i.id === next.id)) continue; // deleted while it was on its way
      if (outcome.kind === 'sent') {
        if (next.quickReplyTo)
          answered = new Map(answered).set(next.quickReplyTo, {
            clientId: next.id,
            messageId: outcome.messageId ?? seenWhileSending.get(next.id),
            conversationId: next.conversationId,
            inThread: next.threadRootId !== null,
            earlierReads: new WeakSet(input.readsInProgress?.()),
          });
        try {
          input.onSent?.(next, outcome);
        } finally {
          if (started === generation) {
            seenWhileSending.delete(next.id);
            const confirm = confirmations.get(next.id);
            confirmations.delete(next.id);
            set(items.filter((i) => i.id !== next.id));
            if (outcome.messageId && started === generation) confirm?.(outcome.messageId);
          }
        }
      } else if (outcome.kind === 'failed') {
        update(next.id, { state: 'failed', error: outcome.error });
      } else {
        const attempts = next.attempts + 1;
        // Online, and still no answer after several tries: say so instead of waiting for ever.
        if (attempts >= MAX_ATTEMPTS && input.canSend())
          update(next.id, {
            state: 'failed',
            attempts,
            error: mobileTranslator(input.locale?.()).t('data.outbox.unreachable'),
          });
        else update(next.id, { state: 'waiting', attempts });
        // The same client id goes again, so a send that did arrive isn't stored twice.
        retryLater(attempts);
        return;
      }
    }
  };

  const flush = () => {
    if (disposed) return Promise.resolve();
    const started = generation;
    flushing ??= run(started).finally(() => {
      if (started === generation) flushing = null;
    });
    return flushing;
  };

  return {
    items: () => items,
    learnCachedThreadRoots() {
      if (!ready || disposed) return;
      const mapped = withCachedThreadRoots(items);
      if (mapped !== items) {
        set(mapped);
        if (input.canSend()) void flush();
      }
    },
    hasPending(conversationId, rootId, onlyAnswers) {
      return items.some(
        (item) =>
          item.conversationId === conversationId &&
          (!onlyAnswers || item.quickReplyTo) &&
          (queueThread(item) === rootId || (rootId !== null && unknownThread(item))),
      );
    },
    answered: () => answered,
    seeReplies(messages, deleted, read) {
      const byClient = (id: string) =>
        messages.find((m) => m.clientId === id && !m.id.startsWith('msg_local-'));
      for (const item of items) {
        if (!item.quickReplyTo || item.state !== 'sending') continue;
        const reply = byClient(item.id);
        if (reply) seenWhileSending.set(item.id, reply.id);
      }
      let next: Map<string, AnswerReceipt> | undefined;
      for (const [questionId, answer] of answered) {
        const messageId = answer.messageId ?? byClient(answer.clientId)?.id;
        const missingFromNewRead =
          read &&
          !answer.earlierReads.has(read.request) &&
          read.conversationId === answer.conversationId &&
          read.inThread === answer.inThread &&
          read.coversQuestion(questionId) &&
          !messages.some((message) => message.id === messageId);
        if ((messageId && deleted.has(messageId)) || missingFromNewRead) {
          next ??= new Map(answered);
          next.delete(questionId);
        } else if (messageId && messageId !== answer.messageId) {
          next ??= new Map(answered);
          next.set(questionId, { ...answer, messageId });
        }
      }
      if (!next) return;
      answered = next;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    ready: () => ready,
    add(message, onConfirmed) {
      const item: OutboxMessage = {
        ...message,
        id: message.id ?? newClientId(now),
        createdAt: now(),
        state: 'waiting',
        attempts: 0,
      };
      if (!disposed) {
        const next = [...items, item];
        if (!ready) {
          // Save new messages without waiting for the screen's restore or replacing the saved queue.
          void load();
          void reconcile(next).catch(() => {});
        }
        if (onConfirmed) confirmations.set(item.id, onConfirmed);
        set(next);
      }
      return item;
    },
    retry(id) {
      if (disposed) return;
      const item = items.find((i) => i.id === id);
      if (item?.state !== 'failed') return;
      const { error: _error, ...rest } = item;
      set(items.map((i) => (i.id === id ? { ...rest, state: 'waiting', attempts: 0 } : i)));
    },
    remove(id) {
      if (disposed) return;
      confirmations.delete(id);
      seenWhileSending.delete(id);
      const next = items.filter((i) => i.id !== id);
      if (!ready) {
        removedBeforeRestore.add(id);
        void reconcile(next).catch(() => {});
      }
      set(next);
      if (!nextToSend(items, unknownThread) && !items.some(unknownThread)) clearRetry();
      // Deleting a refused message can free the next one in that conversation.
      else if (!disposed && !retryTimer) void flush();
    },
    flush,
    pause: clearRetry,
    dispose() {
      disposed = true;
      releaseWork();
      offWipe?.();
      offWipe = null;
      items = items.map(toWaiting);
    },
  };
}
