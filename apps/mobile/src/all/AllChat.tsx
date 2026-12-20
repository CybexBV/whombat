/**
 * The Chat tab, and with All Whombats on, one or every owned Whombat's open threads, newest activity first,
 * drawn by the Chat list's own row with the Whombat's mark and name above the title. A row's swipes act on its own
 * Whombat (settle, unread, read); a tap opens the thread there, that Whombat becoming the open one when it isn't
 * (`hop`), so the real thread with its own reply box shows it. Above the list the same filters as one Whombat's Chat,
 * without Settled (each Whombat's own Chat has it). The list and New chat share the header's Private choice.
 */
import { chatWords, type InboxFilter, type InboxRow, inboxCounts, inboxFiltered } from '@whombat/client';
import { channelGroupWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, View } from 'react-native';
import { useBurrowBase, useNow } from '../data/BurrowProvider';
import { type InboxActionId, inboxActions, inboxSwipe, parseInboxAction } from '../data/chatInbox';
import type { NativeMenuSpec } from '../data/nativeMenu';
import { useIsOwner } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { isBesideThread, useBeside } from '../navigation/panes';
import { AllScrollPositions, useScrollPlace } from '../navigation/scrollPlace';
import { FilterBar, InboxEmpty, InboxRowView, type RowWhombat } from '../screens/ChatInbox';
import { ChatRoomScreen } from '../screens/ChatRoomScreen';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Menu } from '../ui/icons';
import { hasNativeMenu, MenuSheet } from '../ui/nativeMenu';
import { NEW_CHAT_BUTTON, NEW_CHAT_BUTTON_EDGE, NewChatButton } from '../ui/newChatButton';
import { Button, ErrorState, SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { closeSwipeRows } from '../ui/swipeRow';
import { TabTop } from '../ui/topRow';
import { useWhombatName, whombatAccentColor } from '../ui/whombatButton';
import { type AllData, type ChatList, DrawerContext, useAllData } from './dataContext';
import { useAllOn } from './host';
import { type MergedChatRow, mergeChatRows, threadHop, unreachableLine } from './model';
import { usePrivateChat } from './privateChat';
import { RowScope, sessionStillOpen } from './scope';

/** The Chat tab: every Whombat's Chat with All Whombats on, the open Whombat's own otherwise. */
export function ChatTab() {
  return <ChatRoomScreen allList={useAllOn() ? <AllChatScreen /> : null} />;
}

interface RowHandlers {
  open: (rootId: string) => void;
  act: (rootId: string, id: InboxActionId) => void;
  prefetch: (rootId: string) => void;
  menu: (rootId: string, spec: NativeMenuSpec) => void;
}

/** Each Whombat's rows' names and marks: the pool's names, the open Whombat's as its own button says it. */
export function useRowWhombats(data: AllData | null): ReadonlyMap<string, RowWhombat> {
  const theme = useTheme();
  const managed = useManaged();
  const ownName = useWhombatName();
  return useMemo(() => {
    const out = new Map<string, RowWhombat>();
    for (const b of data?.boxes ?? [])
      out.set(b.device, {
        device: b.device,
        name: b.name,
        accent: b.accent,
        color: whombatAccentColor(b.accent, theme),
      });
    if (managed && ownName) {
      const known = managed.whombats.known(managed.applianceId);
      const accent = known?.purpose || known?.accent ? burrowAccentOf(known) : null;
      out.set(managed.applianceId, {
        device: managed.applianceId,
        name: ownName,
        accent,
        color: whombatAccentColor(accent, theme),
      });
    }
    return out;
  }, [data?.boxes, theme, managed, ownName]);
}

/** The line over the lists about Whombats that can't be read now, or null. */
export function UnreachableLine({ text }: { text: string | null }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text
      size={13}
      lh={1.45}
      color={theme.colors.mut}
      accessibilityLiveRegion="polite"
      style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}
    >
      {text}
    </Text>
  );
}

function AllChatScreen() {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const { device, canStart, newChat } = usePrivateChat();
  const { slug } = useBurrowBase();
  const managed = useManaged();
  const place =
    device === null ? 'all/chat' : `all/chat/private/${JSON.stringify([device, managed?.cacheScope, slug])}`;
  // The host and its reading positions survive a hop to another Whombat. Keep each list's filter with them.
  const session = useContext(AllScrollPositions);
  const [local, setLocal] = useState<ReadonlyMap<string, InboxFilter>>(() => new Map());
  const filters = session ? chatFilters.get(session) : local;
  const setFilter = (filter: InboxFilter) => {
    const next = new Map(filters).set(place, filter);
    if (session) chatFilters.set(session, next);
    setLocal(next);
  };
  return (
    <>
      {/* Replace with AllChatHeader when the channel drawer is integrated. */}
      <TabTop title={chatWordsHere.chat} lined />
      <ConversationList
        key={place}
        place={place}
        device={device}
        filter={filters?.get(place) ?? 'all'}
        setFilter={setFilter}
        canStart={canStart}
        newChat={newChat}
      />
    </>
  );
}

const chatFilters = new WeakMap<object, ReadonlyMap<string, InboxFilter>>();

function ConversationList({
  place,
  device,
  filter,
  setFilter,
  canStart,
  newChat,
}: {
  place: string;
  device: string | null;
  filter: InboxFilter;
  setFilter(filter: InboxFilter): void;
  canStart: boolean;
  newChat(): void;
}) {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const { t: tMobile } = useMobileT();
  const navigation = useAppNavigation();
  const bottomRoom = useBottomRoom();
  const beside = useBeside();
  const now = useNow();
  const managed = useManaged();
  const owner = useIsOwner();
  const data = useAllData();
  const tags = useRowWhombats(data);
  const listRef = useRef<FlatList<MergedChatRow<InboxRow>>>(null);
  const scroll = useScrollPlace(`${place}/${filter}`);
  const size = useMemo(() => ({ viewport: 0, content: 0, scroll }), [scroll]);
  // A shared channel failing or loading elsewhere has no bearing on one Whombat's Private list.
  const channels = useMemo(
    () => (device === null ? Array.from(data?.channels.values() ?? []) : []),
    [data?.channels, device],
  );
  const lists = useMemo(
    () => (device === null ? (data?.devices ?? []) : [device]).flatMap((d) => data?.chats.get(d) ?? []),
    [data?.devices, data?.chats, device],
  );
  const merged = useMemo(() => mergeChatRows(lists), [lists]);
  const rows = useMemo(() => merged.map((m) => m.row), [merged]);
  const counts = inboxCounts(rows);
  const shown = useMemo(() => {
    const kept = new Set<InboxRow>(inboxFiltered(rows, filter));
    return merged.filter((m) => kept.has(m.row));
  }, [merged, rows, filter]);
  const unreachable =
    device === null
      ? unreachableLine(
          {
            boxes: data?.boxes ?? [],
            mounted: data?.mounted ?? '',
            failed: [...lists, ...channels].filter((l) => l.failed).map((l) => l.device),
          },
          rawLocale,
        )
      : null;

  // What a row's taps do, made once for each Whombat: the row keeps them, so they read the newest list when called.
  const latest = useRef({ data, lists, channels, managed, navigation, back: chatWordsHere.chat });
  latest.current = { data, lists, channels, managed, navigation, back: chatWordsHere.chat };
  const [menuFor, setMenuFor] = useState<{
    act: RowHandlers['act'];
    available(): boolean;
    rootId: string;
    spec: NativeMenuSpec;
  } | null>(null);
  // A swipe, a menu or an end-of-list event can arrive after this list closed.
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (menuFor && !menuFor.available()) setMenuFor(null);
  });
  // Each mounted ChatRows reader owns a stable action. A reconnection can replace it even for the same viewer.
  const handlers = useRef(new WeakMap<ChatList['act'], { scope: string; actions: RowHandlers }>());
  const handlersOf = useCallback(({ device, act }: ChatList, scope: string): RowHandlers => {
    const made = handlers.current.get(act);
    if (made?.scope === scope) return made.actions;
    const listOf = (rootId: string) => {
      if (!active.current) return null;
      const { data, lists, managed } = latest.current;
      const source = lists.find((l) => l.device === device && l.act === act);
      if (!source?.rows.some(({ row }) => row.rootId === rootId)) return null;
      const box = device === data?.mounted ? managed : source.scope?.managed;
      return box?.cacheScope === scope && sessionStillOpen(box, device) ? source : null;
    };
    const next: RowHandlers = {
      open: (rootId) => {
        const { data: now, navigation: nav, back } = latest.current;
        const source = listOf(rootId);
        if (!source) return;
        if (device === now?.mounted) nav.navigate('Thread', { messageId: rootId, back });
        else source.scope?.hop(threadHop(rootId, back));
      },
      act: (rootId, id) => {
        if (id === 'settle' || id === 'mark_unread' || id === 'mark_read') listOf(rootId)?.act(rootId, id);
      },
      // Another Whombat's thread opens once that Whombat is the open one, with its own reads: nothing to read ahead.
      prefetch: (rootId) => {
        if (device === latest.current.data?.mounted) listOf(rootId)?.prefetch(rootId);
      },
      menu: (rootId, spec) => {
        if (listOf(rootId)) setMenuFor({ act: next.act, available: () => !!listOf(rootId), rootId, spec });
      },
    };
    handlers.current.set(act, { scope, actions: next });
    return next;
  }, []);

  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    if (!active.current) return;
    const { lists, channels } = latest.current;
    setPulling(true);
    void Promise.allSettled([...lists, ...channels].map((l) => l.refetch())).then(() => setPulling(false));
  };

  const renderItem = ({ item }: { item: MergedChatRow<InboxRow> }) => {
    const list = data?.chats.get(item.device);
    const box = tags.get(item.device);
    const scope = item.device === data?.mounted ? managed?.cacheScope : list?.scope?.managed?.cacheScope;
    if (!list || !box || !scope) return null;
    const swipe = inboxSwipe(item.row);
    const on = handlersOf(list, scope);
    return (
      <RowScope scope={list.scope}>
        <InboxRowView
          row={item.row}
          swipe={swipe}
          marksAway={filter === 'unread'}
          selected={item.device === data?.mounted && isBesideThread(beside, item.row.rootId)}
          // A thread's link and Share are its own Whombat's, in its own Chat.
          actions={inboxActions(swipe, { link: false, share: false }, rawLocale)}
          onOpen={on.open}
          onPressIn={on.prefetch}
          onAct={on.act}
          onMenu={on.menu}
          nowMs={now.getTime()}
          whombat={box}
        />
      </RowScope>
    );
  };

  const loadMore = () => {
    if (!active.current) return;
    for (const list of latest.current.lists) if (list.hasMore) list.loadMore();
  };

  // Whombats answer one at a time. Wait until the list can actually scroll to the saved position.
  const restore = () => {
    const { viewport, content } = size;
    if (!active.current || !viewport || !content || !shown.length) return;
    size.scroll.sized(Math.ceil(content - viewport), (offset) =>
      listRef.current?.scrollToOffset({ offset, animated: false }),
    );
    // After a hop one Whombat may have only its first page again, short of the saved offset.
    if (device !== null && size.scroll.pending()) loadMore();
  };
  const memberOnly = device === null && !owner && !lists.length;
  const loading =
    lists.some((l) => l.loading) ||
    (!lists.length && !memberOnly && (device !== null || managed?.connection?.status === 'open'));
  const empty = loading ? (
    <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />
  ) : !memberOnly && lists.every((l) => l.failed) ? (
    <ErrorState text={tMobile('chatRoom.chatCopy.failed')} {...(lists.length > 0 && { onRetry: refresh })} />
  ) : memberOnly && channels.length > 0 && channels.every((l) => l.failed) ? (
    <ErrorState text={tMobile('rooms.failed')} onRetry={refresh} />
  ) : memberOnly ? (
    <MemberEmpty />
  ) : (
    <InboxEmpty filter={filter} />
  );

  return (
    <>
      <UnreachableLine text={unreachable} />
      {memberOnly ? null : <FilterBar filter={filter} counts={counts} onChange={setFilter} />}
      <View style={{ flex: 1 }}>
        <FlatList
          key={filter}
          ref={listRef}
          onLayout={({ nativeEvent }) => {
            size.viewport = nativeEvent.layout.height;
            restore();
          }}
          onContentSizeChange={(_, height) => {
            size.content = height;
            restore();
          }}
          onScroll={({ nativeEvent }) => {
            if (active.current && shown.length) scroll.record(Math.max(0, nativeEvent.contentOffset.y));
          }}
          data={shown}
          keyExtractor={(m) => m.key}
          renderItem={renderItem}
          style={{ flex: 1 }}
          contentContainerStyle={{
            flexGrow: 1,
            paddingBottom: NEW_CHAT_BUTTON + 2 * NEW_CHAT_BUTTON_EDGE + bottomRoom,
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={() => {
            scroll.drag();
            closeSwipeRows();
          }}
          onEndReachedThreshold={0.5}
          onEndReached={loadMore}
          refreshControl={<ThemedRefreshControl refreshing={pulling} onRefresh={refresh} />}
          ListEmptyComponent={<View style={{ flex: 1, justifyContent: 'center' }}>{empty}</View>}
        />
        {canStart ? (
          <NewChatButton
            label={chatWordsHere.newChat}
            bottom={NEW_CHAT_BUTTON_EDGE + bottomRoom}
            onPress={() => {
              if (active.current) newChat();
            }}
          />
        ) : null}
      </View>
      {hasNativeMenu ? null : (
        <MenuSheet
          spec={menuFor?.spec ?? null}
          visible={menuFor !== null}
          label={tMobile('screens2.chat.threadActions')}
          onClose={() => setMenuFor(null)}
          onPick={(id) => {
            const target = menuFor;
            setMenuFor(null);
            const action = parseInboxAction(id);
            if (target && action) target.act(target.rootId, action);
          }}
        />
      )}
    </>
  );
}

/** Match the Channels control in the header when there are no private conversations to choose from. */
function MemberEmpty() {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { colors } = useTheme();
  const drawer = useContext(DrawerContext);
  const channels = channelGroupWords(rawLocale).channels;
  return (
    <View style={{ alignItems: 'center', paddingHorizontal: 24, gap: 12 }}>
      <Text size={15} lh={1.45} color={colors.mut} style={{ textAlign: 'center' }}>
        {t('data.emptyPage.needsYou')}
      </Text>
      {drawer?.show ? (
        <Button
          label={channels}
          icon={Menu}
          variant="secondary"
          onPress={drawer.show}
          accessibilityState={{ expanded: drawer.expanded }}
          style={{ minHeight: 48 }}
        />
      ) : null}
    </View>
  );
}
