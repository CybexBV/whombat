/**
 * The outbox in the app (AP-717): one per Whombat (`scope`), sending through the typed client once the phone is online
 * and — on a managed Whombat — its session is open, refreshing the conversation after each message. `useOutboxSend` is
 * what a conversation's composer asks before sending; `OutboxRows` shows its waiting messages above the composer. The
 * composers' unsent drafts live beside it, in the same box and scope (`useDraft`, MX-02).
 */
import { onlineManager, type Query, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@whombat/client';
import {
  applySendReceipt,
  cacheSyncState,
  endpointQueries,
  findCachedMessage,
  invalidateAfterFetch,
  mapMessagesIn,
  messageThreadQueries,
  onQueryCacheUpdated,
  parseKey,
} from '@whombat/client/query';
import { sendRequestId, useWhombat } from '@whombat/client/react';
import type { ChatRuntime, Message, ThreadView } from '@whombat/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AppState } from 'react-native';
import { useI18n } from '../i18n';
import { createDraftStore, type DraftStore, draftKey } from './drafts';
import { watchUnsent } from './leaveUnsent';
import {
  createOutbox,
  type Outbox,
  type OutboxMessage,
  outboxFor,
  type ReplyRead,
  sendOutcome,
} from './outbox';
import { deviceBox } from './secureBoxNative';

interface OutboxValue {
  outbox: Outbox;
  /** Online and connected: a message goes now. */
  online: boolean;
  /** Unsent drafts per conversation and thread (MX-02). */
  drafts: DraftStore;
}

const OutboxContext = createContext<OutboxValue | null>(null);

function useOnline(): boolean {
  return useSyncExternalStore(
    (listener) => onlineManager.subscribe(listener),
    () => onlineManager.isOnline(),
  );
}

function knownThreadRoot(qc: QueryClient, conversationId: string | null, messageId: string | null) {
  if (!messageId) return undefined;
  for (const { state } of endpointQueries(qc, 'messages.thread', { messageId })) {
    const view = state.data as ThreadView | undefined;
    if (view?.conversationId === conversationId) return view.root.id;
  }
  const message = findCachedMessage(qc, messageId);
  return message?.conversationId === conversationId ? (message.threadRootId ?? message.id) : undefined;
}

function replyRead(query: Query, messages: readonly Message[]): ReplyRead | undefined {
  const key = parseKey(query.queryKey);
  const request = query.promise;
  if (!key || !request || key.query.before || query.state.fetchMeta?.fetchMore) return;
  if (key.endpointId === 'messages.thread') {
    const view = query.state.data as ThreadView;
    return {
      request,
      conversationId: view.conversationId,
      inThread: true,
      // The root always comes back, even on a page that leaves out earlier replies to it.
      coversQuestion: (id) => (view.root.id === id ? !view.more : view.replies.some((m) => m.id === id)),
    };
  }
  const { conversationId } = key.params;
  if (typeof conversationId === 'string')
    return {
      request,
      conversationId,
      inThread: false,
      coversQuestion: (id) => messages.some((m) => m.id === id),
    };
}

export function OutboxProvider({
  scope,
  person,
  sameSavedAccount = false,
  connected,
  children,
}: {
  /** The storage scope (`managed:<org>/<Whombat>`, `server:<url>`). */
  scope: string;
  person?: string;
  sameSavedAccount?: boolean;
  /** The managed session is open (always true over HTTP). */
  connected: boolean;
  children: ReactNode;
}) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const online = useOnline() && connected;
  const { rawLocale } = useI18n();
  const latest = useRef({ client, qc, online, locale: rawLocale });
  latest.current = { client, qc, online, locale: rawLocale };
  const [outbox] = useState(() =>
    createOutbox({
      box: deviceBox(),
      scope,
      canSend: () => latest.current.online,
      readsInProgress: () => {
        const { qc } = latest.current;
        return [...endpointQueries(qc, 'messages.thread'), ...endpointQueries(qc, 'messages.list')].flatMap(
          (query) => (query.state.fetchStatus !== 'idle' && query.promise ? [query.promise] : []),
        );
      },
      locale: () => latest.current.locale,
      cachedThreadRoot: (item) => knownThreadRoot(latest.current.qc, item.conversationId, item.threadRootId),
      async resolveThreadRoot(item) {
        const { threadRootId, conversationId, burrow } = item;
        if (!threadRootId) return null;
        const { client, qc } = latest.current;
        const known = knownThreadRoot(qc, conversationId, threadRootId);
        if (known) return known;
        try {
          const { message } = await client.messages.get({ params: { burrow, messageId: threadRootId } });
          return message.conversationId === conversationId
            ? (message.threadRootId ?? message.id)
            : threadRootId;
        } catch (error) {
          // A removed destination gets its own lane, where the normal send can report the refusal.
          if (isApiError(error, 'not_found')) return threadRootId;
          throw error;
        }
      },
      async send(item) {
        const params = { burrow: item.burrow, conversationId: item.conversationId };
        const body = {
          text: item.text,
          clientId: item.id,
          ...(item.threadRootId ? { threadRootId: item.threadRootId } : {}),
          ...(item.attachmentIds?.length ? { attachmentIds: item.attachmentIds } : {}),
          ...(item.runtime ? { runtime: item.runtime } : {}),
        } as Parameters<typeof client.messages.send>[0]['body'];
        const result = await latest.current.client.messages.send({
          params,
          body,
          requestId: sendRequestId(item.id),
        });
        return sendOutcome({ result }, latest.current.locale);
      },
      onSent(item, outcome): void {
        const { qc } = latest.current;
        // The reply clears its options before the queued row is removed.
        if (outcome.message)
          applySendReceipt(qc, { ...outcome.message, clientId: outcome.message.clientId ?? item.id });
        if (item.quickReplyTo) outbox.seeReplies([], cacheSyncState(qc).tombstones);
        const reads = endpointQueries(qc, 'messages.list', { conversationId: item.conversationId });
        const threadRootId = outcome.message?.threadRootId ?? item.resolvedThreadRootId ?? item.threadRootId;
        if (threadRootId) reads.push(...messageThreadQueries(qc, item.conversationId, threadRootId));
        invalidateAfterFetch(qc, reads);
      },
    }),
  );
  useLayoutEffect(() => {
    void outbox.load();
    return () => outbox.dispose();
  }, [outbox]);
  // A switch to another Whombat drops this outbox: what still waits in it is asked about first (`leaveUnsent.ts`).
  useEffect(
    () => watchUnsent({ count: () => outbox.items().length, locale: () => latest.current.locale }),
    [outbox],
  );
  useEffect(
    () =>
      onQueryCacheUpdated(
        qc,
        (event) => {
          const [, endpoint] = event.query.queryKey;
          if (endpoint === 'messages.thread' || endpoint === 'messages.list' || endpoint === 'messages.get')
            outbox.learnCachedThreadRoots();
          if (event.type !== 'updated') return;
          const { action, query } = event;
          if (
            action.type !== 'success' ||
            (endpoint !== 'messages.thread' && endpoint !== 'messages.list') ||
            (!outbox.answered().size && !outbox.items().some((m) => m.quickReplyTo && m.state === 'sending'))
          )
            return;
          const replies: Message[] = [];
          // A live reply can supply the id a redacted receipt omitted. Another view may still be reading old data.
          if (query.state.data)
            mapMessagesIn(query.state.data, (m) => {
              replies.push(m);
              return m;
            });
          const read = action.manual ? undefined : replyRead(query, replies);
          outbox.seeReplies(replies, cacheSyncState(qc).tombstones, read);
        },
        { includeAdded: true },
      ),
    [outbox, qc],
  );
  // Back online (or the session back): what waited goes, in order. Offline, no try-again waits on a timer.
  useEffect(() => {
    if (online) void outbox.flush();
    else outbox.pause();
  }, [online, outbox]);
  // Queue unsent text before a switch can read it back or a sign-out can remove it.
  const drafts = useMemo(
    () => createDraftStore({ box: deviceBox(), scope, sameSavedAccount, ...(person && { person }) }),
    [scope, person, sameSavedAccount],
  );
  useLayoutEffect(() => {
    void drafts.load();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') void drafts.flush();
    });
    return () => {
      sub.remove();
      void drafts.flush();
      drafts.dispose();
    };
  }, [drafts]);
  const value = useMemo(() => ({ outbox, online, drafts }), [outbox, online, drafts]);
  return <OutboxContext.Provider value={value}>{children}</OutboxContext.Provider>;
}

const NONE: readonly OutboxMessage[] = [];
const NO_ANSWERS: ReturnType<Outbox['answered']> = new Map();
const noSubscription = () => () => {};

/** True while a message waits to be sent (not one that failed): the connection is kept for it in the background (AP-925). */
export function useOutboxWaiting(): boolean {
  const ctx = useContext(OutboxContext);
  return useSyncExternalStore(
    ctx ? ctx.outbox.subscribe : noSubscription,
    () => !!ctx && ctx.outbox.items().some((m) => m.state !== 'failed'),
  );
}

/** The waiting messages of one conversation (or thread), and what to do with them. */
export function useOutbox(conversationId: string | null, threadRootId: string | null) {
  const ctx = useContext(OutboxContext);
  const qc = useQueryClient();
  const rootId = knownThreadRoot(qc, conversationId, threadRootId) ?? threadRootId;
  const all = useSyncExternalStore(ctx ? ctx.outbox.subscribe : noSubscription, () =>
    ctx ? ctx.outbox.items() : NONE,
  );
  const items = useMemo(
    () => (conversationId ? outboxFor(all, conversationId, rootId) : NONE),
    [all, conversationId, rootId],
  );
  const retry = useCallback(
    (id: string) => {
      ctx?.outbox.retry(id);
      void ctx?.outbox.flush();
    },
    [ctx],
  );
  const remove = useCallback((id: string) => ctx?.outbox.remove(id), [ctx]);
  return { items, retry, remove };
}

export interface HeldMessage {
  text: string;
  clientId?: string;
  quickReplyTo?: string;
  attachmentIds?: readonly string[];
  /** What answers the new thread, chosen in the Chat's box (chat-runtime-android.md AP-2719); absent: the agent's own. */
  runtime?: ChatRuntime;
}

/**
 * What the composer asks before sending: `hold(message)` keeps it in the outbox and returns true while the phone is
 * offline (or the session is down), or while this conversation or thread has an earlier message in the outbox.
 * False: send it now, as before. Without an outbox (the demo world) it never holds.
 */
export function useOutboxSend(target: {
  burrow: string;
  conversationId: string | null;
  threadRootId: string | null;
  onStarted?: (messageId: string) => void;
}) {
  const ctx = useContext(OutboxContext);
  const qc = useQueryClient();
  const { burrow, conversationId, onStarted } = target;
  const threadRootId = knownThreadRoot(qc, conversationId, target.threadRootId) ?? target.threadRootId;
  const outbox = ctx?.outbox;
  const isAnswerPending = useCallback(
    () =>
      !!outbox &&
      !!conversationId &&
      (!outbox.ready() || outbox.hasPending(conversationId, threadRootId, true)),
    [outbox, conversationId, threadRootId],
  );
  const answerPending = useSyncExternalStore(outbox?.subscribe ?? noSubscription, isAnswerPending);
  const answered = useSyncExternalStore(
    outbox?.subscribe ?? noSubscription,
    () => outbox?.answered() ?? NO_ANSWERS,
  );
  // Each queued send belongs only to the composer and destination it was written in.
  const origin = useMemo(
    () => ({ outbox, burrow, conversationId, threadRootId }),
    [outbox, burrow, conversationId, threadRootId],
  );
  const active = useRef<{ origin: typeof origin; onStarted: typeof onStarted } | null>(null);
  useLayoutEffect(() => {
    active.current = { origin, onStarted };
    return () => {
      active.current = null;
    };
  }, [origin, onStarted]);
  const hold = useCallback(
    (message: HeldMessage, openThread = true): boolean => {
      if (!ctx || !conversationId) return false;
      if (ctx.online && ctx.outbox.ready() && !ctx.outbox.hasPending(conversationId, threadRootId))
        return false;
      ctx.outbox.add(
        {
          burrow,
          conversationId,
          threadRootId,
          ...(threadRootId ? { resolvedThreadRootId: threadRootId } : {}),
          text: message.text,
          ...(message.clientId ? { id: message.clientId } : {}),
          ...(message.quickReplyTo ? { quickReplyTo: message.quickReplyTo } : {}),
          ...(message.attachmentIds?.length ? { attachmentIds: [...message.attachmentIds] } : {}),
          ...(message.runtime ? { runtime: message.runtime } : {}),
        },
        openThread && !threadRootId && active.current?.onStarted
          ? (id) => {
              if (active.current?.origin === origin) active.current.onStarted?.(id);
            }
          : undefined,
      );
      void ctx.outbox.flush();
      return true;
    },
    [ctx, burrow, conversationId, threadRootId, origin],
  );
  const sendReply = (
    message: { text: string },
    questionId: string,
    send: (reply: { text: string }) => void,
  ) => {
    // Read the queue at press time so two presses before React redraws only add one answer.
    if (isAnswerPending() || outbox?.answered().has(questionId)) return false;
    if (!hold({ ...message, quickReplyTo: questionId }, false)) send(message);
    return true;
  };
  return { hold, sendReply, answerPending, answered };
}

/**
 * A composer's kept draft (MX-02): `kept` is what was typed here before (read again once the device's drafts are in),
 * `save` keeps what is typed now, and leaving writes it. Without an outbox (the demo world) nothing is kept.
 */
export function useDraft(conversationId: string | null, threadRootId: string | null) {
  const drafts = useContext(OutboxContext)?.drafts ?? null;
  const key = conversationId ? draftKey(conversationId, threadRootId) : null;
  const [kept, setKept] = useState(() => (drafts && key ? drafts.get(key) : ''));
  useEffect(() => {
    if (!drafts || !key) return;
    setKept(drafts.get(key));
    return drafts.onLoad(() => setKept(drafts.get(key)));
  }, [drafts, key]);
  const save = useCallback(
    (text: string) => (drafts && key ? drafts.set(key, text) : undefined),
    [drafts, key],
  );
  // Leaving the conversation writes what was typed at once.
  useEffect(() => () => void drafts?.flush(), [drafts]);
  return { kept, save };
}
