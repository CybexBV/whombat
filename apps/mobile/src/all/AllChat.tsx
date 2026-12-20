/**
 * The Chat tab, and with All Whombats on, each Whombat's channels and one list of open threads, newest activity first,
 * drawn by the Chat list's own row with the Whombat's mark and name above the title. A row's swipes act on its own
 * Whombat (settle, unread, read); a tap opens the thread there, that Whombat becoming the open one when it isn't
 * (`hop`), so the real thread with its own reply box shows it. Above the list the same filters as one Whombat's Chat,
 * without Settled (each Whombat's own Chat has it), and one calm line about a Whombat that can't be reached. New chat
 * opens the open Whombat's new chat, where the person can choose who answers.
 */
import { chatWords, type InboxFilter, type InboxRow, inboxCounts, inboxFiltered } from '@whombat/client';
import { burrowAccentOf } from '@whombat/core';
import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, View } from 'react-native';
import { useNow } from '../data/BurrowProvider';
import { type InboxActionId, inboxActions, inboxSwipe, parseInboxAction } from '../data/chatInbox';
import type { NativeMenuSpec } from '../data/nativeMenu';
import { useIsOwner } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { isBesideThread, useBeside } from '../navigation/panes';
import { useScrollPlace } from '../navigation/scrollPlace';
import { FilterBar, InboxEmpty, InboxRowView, type RowWhombat } from '../screens/ChatInbox';
import { ChatRoomScreen } from '../screens/ChatRoomScreen';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { hasNativeMenu, MenuSheet } from '../ui/nativeMenu';
import { NEW_CHAT_BUTTON, NEW_CHAT_BUTTON_EDGE, NewChatButton } from '../ui/newChatButton';
import { SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { closeSwipeRows } from '../ui/swipeRow';
import { TabTop } from '../ui/topRow';
import { useWhombatName, whombatAccentColor } from '../ui/whombatButton';
import { type AllData, useAllData } from './dataContext';
import { GroupedChannels } from './GroupedChannels';
import { useAllOn } from './host';
import { type MergedChatRow, mergeChatRows, newChatHop, threadHop, unreachableLine } from './model';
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
  const { t: tMobile } = useMobileT();
  const navigation = useAppNavigation();
  const bottomRoom = useBottomRoom();
  const beside = useBeside();
  const now = useNow();
  const managed = useManaged();
  const data = useAllData();
  const tags = useRowWhombats(data);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const listRef = useRef<FlatList<MergedChatRow<InboxRow>>>(null);
  const scroll = useScrollPlace(`all/chat/${filter}`);
  const size = useRef({ viewport: 0, content: 0 });
  const channels = useMemo(() => Array.from(data?.channels.values() ?? []), [data?.channels]);
  const lists = useMemo(() => data?.devices.flatMap((d) => data.chats.get(d) ?? []) ?? [], [data]);
  const merged = useMemo(
    () => mergeChatRows(lists.map((l) => ({ device: l.device, rows: l.rows }))),
    [lists],
  );
  const rows = useMemo(() => merged.map((m) => m.row), [merged]);
  const counts = inboxCounts(rows);
  const shown = useMemo(() => {
    const kept = new Set<InboxRow>(inboxFiltered(rows, filter));
    return merged.filter((m) => kept.has(m.row));
  }, [merged, rows, filter]);
  const unreachable = unreachableLine(
    {
      boxes: data?.boxes ?? [],
      mounted: data?.mounted ?? '',
      failed: [...lists, ...channels].filter((l) => l.failed).map((l) => l.device),
    },
    rawLocale,
  );

  // What a row's taps do, made once for each Whombat: the row keeps them, so they read the newest list when called.
  const latest = useRef({ data, managed, navigation, back: chatWordsHere.chat });
  latest.current = { data, managed, navigation, back: chatWordsHere.chat };
  const [menuFor, setMenuFor] = useState<{
    act: RowHandlers['act'];
    rootId: string;
    spec: NativeMenuSpec;
  } | null>(null);
  const handlers = useRef(new Map<string, { scope: string; actions: RowHandlers }>());
  const handlersOf = useCallback((device: string, scope: string): RowHandlers => {
    const made = handlers.current.get(device);
    if (made?.scope === scope) return made.actions;
    const listOf = (rootId: string) => {
      const { data, managed } = latest.current;
      const source = data?.chats.get(device);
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
      menu: (rootId, spec) => setMenuFor({ act: next.act, rootId, spec }),
    };
    handlers.current.set(device, { scope, actions: next });
    return next;
  }, []);

  // A new chat starts on the open Whombat, where it can be given to another; one where the person is a member has no
  // Chat of their own, so it starts on the first Whombat they own.
  const owner = useIsOwner();
  const firstOwned = lists.find((l) => l.scope?.role.role === 'owner' && !l.failed && !l.loading);
  const canStart = owner || !!firstOwned;
  const newChat = () => {
    if (owner) navigation.navigate('NewChat', { room: 'chat' });
    else firstOwned?.scope?.hop(newChatHop());
  };

  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    setPulling(true);
    void Promise.allSettled([...lists, ...channels].map((l) => l.refetch())).then(() => setPulling(false));
  };

  const renderItem = ({ item }: { item: MergedChatRow<InboxRow> }) => {
    const list = data?.chats.get(item.device);
    const box = tags.get(item.device);
    const scope = item.device === data?.mounted ? managed?.cacheScope : list?.scope?.managed?.cacheScope;
    if (!list || !box || !scope) return null;
    const swipe = inboxSwipe(item.row);
    const on = handlersOf(item.device, scope);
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

  const grouped = data && data.groups.groups.length > 0;
  // Whombats answer one at a time. Wait until the list can actually scroll to the saved position.
  const restore = () => {
    const { viewport, content } = size.current;
    if (!viewport || !(grouped || shown.length)) return;
    scroll.sized(Math.ceil(content - viewport), (offset) =>
      listRef.current?.scrollToOffset({ offset, animated: false }),
    );
  };
  const filters =
    owner || lists.length ? <FilterBar filter={filter} counts={counts} onChange={setFilter} /> : null;
  const loading = !channels.length || [...lists, ...channels].some((l) => l.loading);
  const empty =
    grouped && !lists.length ? null : loading ? (
      <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />
    ) : (
      <InboxEmpty filter={filter} />
    );

  return (
    <>
      <TabTop title={chatWordsHere.chat} lined={!!grouped} />
      <UnreachableLine text={unreachable} />
      {!grouped ? filters : null}
      <View style={{ flex: 1 }}>
        <FlatList
          ref={listRef}
          ListHeaderComponent={
            grouped ? (
              <>
                <GroupedChannels data={data} boxes={tags} />
                {filters}
              </>
            ) : null
          }
          onLayout={({ nativeEvent }) => {
            size.current.viewport = nativeEvent.layout.height;
            restore();
          }}
          onContentSizeChange={(_, height) => {
            size.current.content = height;
            restore();
          }}
          onScroll={({ nativeEvent }) => scroll.record(Math.max(0, nativeEvent.contentOffset.y))}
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
          onEndReached={() => {
            for (const l of lists) if (l.hasMore) l.loadMore();
          }}
          refreshControl={<ThemedRefreshControl refreshing={pulling} onRefresh={refresh} />}
          ListEmptyComponent={<View style={{ flex: 1, justifyContent: 'center' }}>{empty}</View>}
        />
        {canStart ? (
          <NewChatButton
            label={chatWordsHere.newChat}
            bottom={NEW_CHAT_BUTTON_EDGE + bottomRoom}
            onPress={newChat}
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
