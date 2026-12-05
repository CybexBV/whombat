/**
 * The Chat tab, and with All Whombats on, every Whombat's Chat as one list: their open threads, newest activity first,
 * drawn by the Chat list's own row with the Whombat's name and dot before the time. A row's swipes act on its own
 * Whombat (settle, unread, read); a tap opens the thread there, that Whombat becoming the open one when it isn't
 * (`hop`), so the real thread with its own reply box shows it. Above the list the same filters as one Whombat's Chat,
 * without Settled (each Whombat's own Chat has it), and one calm line about a Whombat that can't be reached. New chat
 * opens the open Whombat's new chat, where the person can choose who answers.
 */
import { chatWords, type InboxFilter, type InboxRow, inboxCounts, inboxFiltered } from '@whombat/client';
import { burrowAccentOf } from '@whombat/core';
import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, RefreshControl, View } from 'react-native';
import { useNow } from '../data/BurrowProvider';
import { type InboxActionId, inboxActions, inboxSwipe, parseInboxAction } from '../data/chatInbox';
import type { NativeMenuSpec } from '../data/nativeMenu';
import { useIsOwner } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { isBesideThread, useBeside } from '../navigation/panes';
import { FilterBar, InboxEmpty, InboxRowView, type RowWhombat } from '../screens/ChatInbox';
import { ChatRoomScreen } from '../screens/ChatRoomScreen';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Screen } from '../ui/headers';
import { hasNativeMenu, MenuSheet } from '../ui/nativeMenu';
import { NEW_CHAT_BUTTON, NEW_CHAT_BUTTON_EDGE, NewChatButton } from '../ui/newChatButton';
import { SkeletonRows } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { closeSwipeRows } from '../ui/swipeRow';
import { TabTop } from '../ui/topRow';
import { useWhombatName, whombatAccentColor } from '../ui/whombatButton';
import { type AllData, useAllData } from './dataContext';
import { useAllOn, useAllWhombats } from './host';
import {
  type MergedChatRow,
  mergeChatRows,
  newChatHop,
  readableOthers,
  threadHop,
  unreachableLine,
} from './model';
import { RowScope } from './scope';

/** The Chat tab: every Whombat's Chat with All Whombats on, the open Whombat's own otherwise. */
export function ChatTab() {
  return useAllOn() ? <AllChatScreen /> : <ChatRoomScreen />;
}

interface RowHandlers {
  open: (rootId: string) => void;
  act: (rootId: string, id: InboxActionId) => void;
  prefetch: (rootId: string) => void;
  menu: (rootId: string, spec: NativeMenuSpec) => void;
}

/** Each Whombat's rows' names and dots: the pool's names, the open Whombat's as its own button says it. */
export function useRowWhombats(data: AllData | null): ReadonlyMap<string, RowWhombat> {
  const theme = useTheme();
  const managed = useManaged();
  const ownName = useWhombatName();
  return useMemo(() => {
    const out = new Map<string, RowWhombat>();
    for (const b of data?.boxes ?? [])
      out.set(b.device, { name: b.name, color: whombatAccentColor(b.accent, theme) });
    if (managed && ownName && !out.has(managed.applianceId)) {
      const known = managed.whombats.known(managed.applianceId);
      const accent = known?.purpose || known?.accent ? burrowAccentOf(known) : null;
      out.set(managed.applianceId, { name: ownName, color: whombatAccentColor(accent, theme) });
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
  const theme = useTheme();
  const navigation = useAppNavigation();
  const bottomRoom = useBottomRoom();
  const beside = useBeside();
  const now = useNow();
  const all = useAllWhombats();
  const data = useAllData();
  const tags = useRowWhombats(data);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const lists = useMemo(
    () =>
      data
        ? data.devices.flatMap((d) => {
            const list = data.chats.get(d);
            return list ? [list] : [];
          })
        : [],
    [data],
  );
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
      failed: lists.filter((l) => l.failed).map((l) => l.device),
    },
    rawLocale,
  );

  // What a row's taps do, made once for each Whombat: the row keeps them, so they read the newest list when called.
  const latest = useRef({ data, all, navigation, back: chatWordsHere.chat });
  latest.current = { data, all, navigation, back: chatWordsHere.chat };
  const [menuFor, setMenuFor] = useState<{ device: string; rootId: string; spec: NativeMenuSpec } | null>(
    null,
  );
  const handlers = useRef(new Map<string, RowHandlers>());
  const handlersOf = useCallback((device: string): RowHandlers => {
    const made = handlers.current.get(device);
    if (made) return made;
    const listOf = () => latest.current.data?.chats.get(device);
    const next: RowHandlers = {
      open: (rootId) => {
        const { data: now, all: mode, navigation: nav, back } = latest.current;
        if (device === now?.mounted) nav.navigate('Thread', { messageId: rootId, back });
        else mode?.hop(device, threadHop(rootId, back));
      },
      act: (rootId, id) => {
        if (id === 'settle' || id === 'mark_unread' || id === 'mark_read') listOf()?.act(rootId, id);
      },
      // Another Whombat's thread opens once that Whombat is the open one, with its own reads: nothing to read ahead.
      prefetch: (rootId) => {
        if (device === latest.current.data?.mounted) listOf()?.prefetch(rootId);
      },
      menu: (rootId, spec) => setMenuFor({ device, rootId, spec }),
    };
    handlers.current.set(device, next);
    return next;
  }, []);

  // A new chat starts on the open Whombat, where it can be given to another; one where the person is a member has no
  // Chat of their own, so it starts on the first Whombat they own.
  const owner = useIsOwner();
  const newChat = () => {
    const first = data ? readableOthers(data.boxes, data.mounted)[0] : undefined;
    if (!owner && first) all?.hop(first.device, newChatHop());
    else navigation.navigate('NewChat', { room: 'chat' });
  };

  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    setPulling(true);
    void Promise.allSettled(lists.map((l) => l.refetch())).then(() => setPulling(false));
  };

  const renderItem = ({ item }: { item: MergedChatRow<InboxRow> }) => {
    const list = data?.chats.get(item.device);
    const swipe = inboxSwipe(item.row);
    const on = handlersOf(item.device);
    return (
      <RowScope scope={list?.scope ?? null}>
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
          whombat={tags.get(item.device) ?? null}
        />
      </RowScope>
    );
  };

  const loading = lists.length === 0 || lists.some((l) => l.loading);
  const empty = loading ? (
    <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />
  ) : (
    <InboxEmpty filter={filter} />
  );

  return (
    <Screen>
      <TabTop title={chatWordsHere.chat} lined={false} />
      <UnreachableLine text={unreachable} />
      <FilterBar filter={filter} counts={counts} onChange={setFilter} />
      <View style={{ flex: 1 }}>
        <FlatList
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
          onScrollBeginDrag={closeSwipeRows}
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            for (const l of lists) if (l.hasMore) l.loadMore();
          }}
          refreshControl={
            <RefreshControl
              refreshing={pulling}
              onRefresh={refresh}
              colors={[theme.colors.ink]}
              tintColor={theme.colors.mut}
              progressBackgroundColor={theme.colors.sf}
            />
          }
          ListEmptyComponent={<View style={{ flex: 1, justifyContent: 'center' }}>{empty}</View>}
        />
        <NewChatButton
          label={chatWordsHere.newChat}
          bottom={NEW_CHAT_BUTTON_EDGE + bottomRoom}
          onPress={newChat}
        />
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
            if (target && action) handlersOf(target.device).act(target.rootId, action);
          }}
        />
      )}
    </Screen>
  );
}
