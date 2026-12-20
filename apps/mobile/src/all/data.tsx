/**
 * What All Whombats' Chat and Inbox show, gathered once for both tabs: every Whombat's open Chat threads as its own
 * Chat makes their rows (`useInboxRows`), and its Inbox as its own Inbox makes it (`phoneInboxList`). The open Whombat's
 * come from its own reads; another Whombat's from its `ForeignScope` (the pool's session, a cache of its own). Each list
 * keeps what acts on its rows there (settling, marking, an Inbox button), so a row's buttons always act on its own
 * Whombat. Nothing is gathered while All Whombats is off.
 */
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@whombat/client/query';
import { useChannels, useChatRooms, useHomeOverview } from '@whombat/client/react';
import { scopeFromInfo, scopeKey } from '@whombat/client/session';
import { channelGroups, type WhombatPoolSnapshot } from '@whombat/client/unified';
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
import { useDisplayBoxes, usePhoneWhombatNames, WhombatNames } from '../ui/useWhombatNames';
import { useChannelChoices } from './channelChoices';
import { type AllData, type ChannelList, type ChatList, DataContext, type InboxList } from './dataContext';
import { useAllOn, useAllSnapshots } from './host';
import { readableOthers } from './model';
import { ForeignScope, type ScopeValue, sessionStillOpen, useScopeValue } from './scope';

type Report<T> = (device: string, value: T | null) => void;

function useReport<T>(device: string, report: Report<T>, value: T) {
  useEffect(() => report(device, value), [device, report, value]);
  useEffect(() => () => report(device, null), [device, report]);
}

function useMapState<T extends { scope: ScopeValue | null }>(
  mounted: string,
  boxes: readonly WhombatPoolSnapshot[],
  viewer: string | null = mounted,
): [ReadonlyMap<string, T>, Report<T>] {
  const [map, setMap] = useState<ReadonlyMap<string, { list: T; viewer: string | null }>>(() => new Map());
  const report = useCallback<Report<T>>(
    (device, value) => {
      setMap((cur) => {
        const old = cur.get(device);
        if (value === null ? !old : old?.list === value && old.viewer === viewer) return cur;
        const next = new Map(cur);
        if (value === null) next.delete(device);
        else next.set(device, { list: value, viewer });
        return next;
      });
    },
    [viewer],
  );
  // Hide a lost session at once, before its collector's cleanup runs. Only the open Whombat can have no scope.
  const live = useMemo(() => {
    const lists = new Map<string, T>();
    for (const [device, { list, viewer: seen }] of map) {
      if (device === mounted) {
        if (!list.scope && viewer !== null && seen === viewer) lists.set(device, list);
        continue;
      }
      const { scope } = list;
      if (scope?.device !== device || !sessionStillOpen(scope.managed, device)) continue;
      const box = boxes.find((b) => b.device === device);
      if (
        box?.status === 'open' &&
        box.viewerRole === scope.role.role &&
        box.burrowSlug === scope.burrow.base.slug
      )
        lists.set(device, list);
    }
    return lists;
  }, [boxes, map, mounted, viewer]);
  return [live, report];
}

// The pool yields the mounted session to the app. Its last summary can name a different viewer or role.
function useMountedViewer(device: string) {
  const managed = useManaged();
  const owner = useIsOwner();
  const { slug, me } = useBurrowBase();
  if (managed?.connection?.status !== 'open' || !sessionStillOpen(managed, device)) return null;
  const { info } = managed.connection;
  if (!info.account || (me?.accountId && me.accountId !== info.account.id)) return null;
  if (owner) {
    const known = managed.whombats.known(device);
    if (!known?.enrolled || known.peerId !== info.appliance.id) return null;
    const scope = scopeFromInfo(known.orgId, info);
    if (!scope || scopeKey(scope) !== managed.cacheScope) return null;
  }
  return JSON.stringify([device, slug, owner, managed.cacheScope, info.account.id, info.endpointId]);
}

/**
 * Around the open Whombat's screens: while All Whombats is on, gathers every Whombat's Chat and Inbox for its tabs.
 * Inside the navigator's container, so a row's taps can go to a screen.
 */
export function AllDataProvider({ children }: { children: ReactNode }) {
  const names = usePhoneWhombatNames(useAllSnapshots());
  const all = useAllOn();
  return (
    <WhombatNames.Provider value={names}>
      {all ? <Gather>{children}</Gather> : children}
    </WhombatNames.Provider>
  );
}

function Gather({ children }: { children: ReactNode }) {
  const boxes = useAllSnapshots();
  const display = useDisplayBoxes(boxes);
  const mounted = useManaged()?.applianceId ?? '';
  const viewer = useMountedViewer(mounted);
  const [channels, reportChannels] = useMapState<ChannelList>(mounted, boxes, viewer);
  const [chats, reportChat] = useMapState<ChatList>(mounted, boxes, viewer);
  const [inboxes, reportInbox] = useMapState<InboxList>(mounted, boxes);
  const others = readableOthers(boxes, mounted);
  const members = boxes.filter(
    (b) => b.device !== mounted && b.status === 'open' && b.viewerRole === 'member' && b.burrowSlug,
  );
  const reports = { reportChannels, reportChat, reportInbox };
  const devices = useMemo(() => {
    const order = boxes.map((b) => b.device);
    return order.includes(mounted) ? order : [mounted, ...order];
  }, [boxes, mounted]);
  const groups = useMemo(
    () =>
      channelGroups(
        devices.map((device) => {
          const chat = chats.get(device);
          return {
            ...(channels.get(device) ?? { device, channels: undefined }),
            keepEmpty: true,
            ...(chat && { privateUnread: chat.privateUnread }),
          };
        }),
      ),
    [channels, chats, devices],
  );
  const value = useMemo<AllData>(
    () => ({ devices, boxes: display, mounted, channels, groups, chats, inboxes }),
    [devices, display, mounted, channels, groups, chats, inboxes],
  );
  return (
    <DataContext.Provider value={value}>
      {/* Changing viewer retires the previous reader's actions, including any late favourite press. */}
      <Collect key={viewer} device={mounted} live={viewer !== null} {...reports} />
      {[...others, ...members].map(
        (b) =>
          b.burrowSlug && (
            <ForeignScope
              key={b.device}
              device={b.device}
              slug={b.burrowSlug}
              name={b.name}
              member={b.viewerRole === 'member'}
            >
              <Collect device={b.device} {...reports} />
            </ForeignScope>
          ),
      )}
      {children}
    </DataContext.Provider>
  );
}

function Collect({
  device,
  live = true,
  reportChannels,
  reportChat,
  reportInbox,
}: {
  device: string;
  live?: boolean;
  reportChannels: Report<ChannelList>;
  reportChat: Report<ChatList>;
  reportInbox: Report<InboxList>;
}) {
  const scope = useScopeValue(device);
  const owner = useIsOwner();
  const { slug } = useBurrowBase();
  const managed = useManaged();
  const connection = managed?.connection;
  const account = live && connection?.status === 'open' ? connection.info.account?.id : undefined;
  const read = useChannels(account ? slug : null);
  const { prefs, toggle: choose } = useChannelChoices(device, account);
  const toggle = useCallback<ChannelList['toggle']>(
    (id) => {
      if ((id !== null || owner) && sessionStillOpen(managed, device)) choose(id);
    },
    [choose, device, managed, owner],
  );
  const channels = account && !read.error ? read.data?.channels : undefined;
  const failed = !!read.error;
  const loading = !!account && read.isLoading;
  const refetch = read.refetch;
  const list = useMemo<ChannelList>(
    () => ({ device, scope, channels, ...(prefs && { prefs }), toggle, failed, loading, refetch }),
    [device, scope, channels, prefs, toggle, failed, loading, refetch],
  );
  useReport(device, reportChannels, list);
  // A member's session has channels only, including when that member is an admin.
  return owner ? (
    <>
      {account ? <ChatCollect device={device} scope={scope} report={reportChat} /> : null}
      <InboxCollect device={device} scope={scope} report={reportInbox} />
    </>
  ) : null;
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
        key={conversationId}
        device={device}
        conversationId={conversationId}
        unread={unread}
        privateUnread={rooms.chat?.unread ?? 0}
        scope={scope}
        report={report}
      />
    );
  return (
    <ChatWaiting
      device={device}
      unread={unread}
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
  unread,
  loading,
  failed,
  scope,
  report,
}: {
  device: string;
  unread: number;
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
      unread,
      privateUnread: 0,
      loading,
      failed,
      hasMore: false,
      scope,
      act: nothing,
      prefetch: nothing,
      refetch,
      loadMore: nothing,
    }),
    [device, unread, loading, failed, scope, refetch],
  );
  useReport(device, report, value);
  return null;
}

function ChatRows({
  device,
  conversationId,
  unread,
  privateUnread,
  scope,
  report,
}: {
  device: string;
  conversationId: string;
  unread: number;
  privateUnread: number;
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
      privateUnread,
      loading,
      failed,
      hasMore: threads.hasMore,
      scope,
      act,
      prefetch: pre,
      refetch,
      loadMore,
    }),
    [
      device,
      dated,
      unread,
      privateUnread,
      loading,
      failed,
      threads.hasMore,
      scope,
      act,
      pre,
      refetch,
      loadMore,
    ],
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
