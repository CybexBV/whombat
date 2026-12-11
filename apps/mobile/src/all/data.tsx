/**
 * What All Whombats' Chat and Inbox show, gathered once for both tabs: every Whombat's open Chat threads as its own
 * Chat makes their rows (`useInboxRows`), and its Inbox as its own Inbox makes it (`phoneInboxList`). The open Whombat's
 * come from its own reads; another Whombat's from its `ForeignScope` (the pool's session, a cache of its own). Each list
 * keeps what acts on its rows there (settling, marking, an Inbox button), so a row's buttons always act on its own
 * Whombat. Nothing is gathered while All Whombats is off.
 */
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@whombat/client/query';
import { useChatRooms, useHomeOverview } from '@whombat/client/react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBurrowBase, useNow } from '../data/BurrowProvider';
import { chatTabCount } from '../data/chatRoom';
import { needsYouTabBadge, phoneInboxList } from '../data/needsYou';
import { useIsOwner } from '../data/role';
import { useAgentWords } from '../data/useAgent';
import { usePrefetchThread } from '../data/useThreadOpening';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { useInboxMarks, useInboxRows } from '../screens/ChatInbox';
import { type AllData, type ChatList, DataContext, type InboxList } from './dataContext';
import { useAllOn, useAllSnapshots } from './host';
import { readableOthers } from './model';
import { ForeignScope, type ScopeValue, useScopeValue } from './scope';

type Report<T> = (device: string, value: T | null) => void;

function useReport<T>(device: string, report: Report<T>, value: T) {
  useEffect(() => report(device, value), [device, report, value]);
  useEffect(() => () => report(device, null), [device, report]);
}

function useMapState<T>(): [ReadonlyMap<string, T>, Report<T>] {
  const [map, setMap] = useState<ReadonlyMap<string, T>>(() => new Map());
  const report = useCallback<Report<T>>((device, value) => {
    setMap((cur) => {
      if (value === null ? !cur.has(device) : cur.get(device) === value) return cur;
      const next = new Map(cur);
      if (value === null) next.delete(device);
      else next.set(device, value);
      return next;
    });
  }, []);
  return [map, report];
}

/**
 * Around the open Whombat's screens: while All Whombats is on, gathers every Whombat's Chat and Inbox for its tabs.
 * Inside the navigator's container, so a row's taps can go to a screen.
 */
export function AllDataProvider({ children }: { children: ReactNode }) {
  return useAllOn() ? <Gather>{children}</Gather> : children;
}

function Gather({ children }: { children: ReactNode }) {
  const boxes = useAllSnapshots();
  const mounted = useManaged()?.applianceId ?? '';
  // A member has no Chat of their own there and no Inbox: their Whombat's lists stay in its own tabs.
  const owner = useIsOwner();
  const [chats, reportChat] = useMapState<ChatList>();
  const [inboxes, reportInbox] = useMapState<InboxList>();
  const others = readableOthers(boxes, mounted);
  const devices = useMemo(() => {
    const order = boxes.map((b) => b.device);
    return order.includes(mounted) ? order : [mounted, ...order];
  }, [boxes, mounted]);
  const value = useMemo<AllData>(
    () => ({ devices, boxes, mounted, chats, inboxes }),
    [devices, boxes, mounted, chats, inboxes],
  );
  return (
    <DataContext.Provider value={value}>
      {owner ? <Collect device={mounted} reportChat={reportChat} reportInbox={reportInbox} /> : null}
      {others.map((b) => (
        <ForeignScope key={b.device} device={b.device} slug={b.burrowSlug} name={b.name}>
          <Collect device={b.device} reportChat={reportChat} reportInbox={reportInbox} />
        </ForeignScope>
      ))}
      {children}
    </DataContext.Provider>
  );
}

function Collect({
  device,
  reportChat,
  reportInbox,
}: {
  device: string;
  reportChat: Report<ChatList>;
  reportInbox: Report<InboxList>;
}) {
  const scope = useScopeValue(device);
  return (
    <>
      <ChatCollect device={device} scope={scope} report={reportChat} />
      <InboxCollect device={device} scope={scope} report={reportInbox} />
    </>
  );
}

const NO_ROWS: ChatList['rows'] = [];
const nothing = () => {};

export function ChatCollect({
  device,
  scope,
  report,
}: {
  device: string;
  scope: ScopeValue | null;
  report: Report<ChatList>;
}) {
  const { slug } = useBurrowBase();
  const rooms = useChatRooms(slug);
  const conversationId = rooms.chat?.id ?? null;
  const unread = chatTabCount(rooms);
  if (conversationId)
    return (
      <ChatRows
        device={device}
        conversationId={conversationId}
        unread={unread}
        scope={scope}
        report={report}
      />
    );
  return (
    <ChatWaiting
      device={device}
      loading={!rooms.known && !rooms.error}
      failed={!!rooms.error && !rooms.known}
      scope={scope}
      report={report}
    />
  );
}

/** A Whombat whose Chat isn't known yet (or has no room yet): no rows, its state for the list. */
function ChatWaiting({
  device,
  loading,
  failed,
  scope,
  report,
}: {
  device: string;
  loading: boolean;
  failed: boolean;
  scope: ScopeValue | null;
  report: Report<ChatList>;
}) {
  const qc = useQueryClient();
  const { slug } = useBurrowBase();
  const refetch = useCallback(
    () => qc.refetchQueries({ queryKey: queryKeys.scope('chats.list', { burrow: slug }) }),
    [qc, slug],
  );
  const value = useMemo<ChatList>(
    () => ({
      device,
      rows: NO_ROWS,
      unread: 0,
      loading,
      failed,
      hasMore: false,
      scope,
      act: nothing,
      prefetch: nothing,
      refetch,
      loadMore: nothing,
    }),
    [device, loading, failed, scope, refetch],
  );
  useReport(device, report, value);
  return null;
}

function ChatRows({
  device,
  conversationId,
  unread,
  scope,
  report,
}: {
  device: string;
  conversationId: string;
  unread: number;
  scope: ScopeValue | null;
  report: Report<ChatList>;
}) {
  const { slug } = useBurrowBase();
  // Nothing is open beside the gathered list: a thread opens over it, on its own Whombat.
  const { rows, listed, threads } = useInboxRows({ room: 'chat', conversationId, openRootId: null });
  const mark = useInboxMarks({ room: 'chat', conversationId });
  const prefetch = usePrefetchThread(slug);
  const dated = useMemo(() => {
    const at = new Map(listed.map((t) => [t.rootId, t.lastAt ?? '']));
    return rows.map((row) => ({ row, at: at.get(row.rootId) ?? '' }));
  }, [rows, listed]);
  // The list holds these for as long as it shows the rows: they read the newest of what they need when called.
  const latest = useRef({ mark, prefetch, threads });
  latest.current = { mark, prefetch, threads };
  const act = useCallback<ChatList['act']>((rootId, id) => latest.current.mark(rootId, id), []);
  const pre = useCallback((rootId: string) => latest.current.prefetch(rootId), []);
  const refetch = useCallback(() => latest.current.threads.read.refetch(), []);
  const loadMore = useCallback(() => {
    const t = latest.current.threads;
    if (t.hasMore && !t.loadingMore) t.loadMore();
  }, []);
  const loading = threads.isLoading;
  const failed = !!threads.error && rows.length === 0;
  const value = useMemo<ChatList>(
    () => ({
      device,
      rows: dated,
      unread,
      loading,
      failed,
      hasMore: threads.hasMore,
      scope,
      act,
      prefetch: pre,
      refetch,
      loadMore,
    }),
    [device, dated, unread, loading, failed, threads.hasMore, scope, act, pre, refetch, loadMore],
  );
  useReport(device, report, value);
  return null;
}

function InboxCollect({
  device,
  scope,
  report,
}: {
  device: string;
  scope: ScopeValue | null;
  report: Report<InboxList>;
}) {
  const { rawLocale } = useI18n();
  const { slug, timeZone } = useBurrowBase();
  const now = useNow();
  const words = useAgentWords();
  const home = useHomeOverview({ params: { burrow: slug } });
  const view = useMemo(
    () => (home.data ? phoneInboxList(home.data, { now, timeZone, assistant: words.name }, rawLocale) : null),
    [home.data, now, timeZone, words.name, rawLocale],
  );
  const badgeOf = needsYouTabBadge(home.data);
  const count = badgeOf.count;
  const tone = badgeOf.tone;
  const badge = useMemo(() => ({ count, tone }), [count, tone]);
  // Another Whombat's taps that go to a screen go there (its navigation hops); the open one's go as in its Inbox. The
  // Inbox's code loads when it is first needed, as its tab's does.
  const { useNeedsYouPress } =
    require('../screens/NeedsYouSheet') as typeof import('../screens/NeedsYouSheet');
  const press = useNeedsYouPress();
  const latest = useRef({ press, home });
  latest.current = { press, home };
  const run = useCallback<InboxList['run']>((item, button) => latest.current.press(item, button), []);
  const refetch = useCallback(() => latest.current.home.refetch(), []);
  const loading = home.isPending;
  const failed = !!home.error && !home.data;
  const value = useMemo<InboxList>(
    () => ({ device, view, assistant: words.name, badge, loading, failed, scope, run, refetch }),
    [device, view, words.name, badge, loading, failed, scope, run, refetch],
  );
  useReport(device, report, value);
  return null;
}
