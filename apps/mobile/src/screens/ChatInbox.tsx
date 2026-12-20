/**
 * Chat and Feedback as a mail inbox (Whombat chat-inbox.md CIB-01…CIB-10; app chat-inbox-phone.md): the room's open
 * threads, newest activity first. Each row starts with an icon that says what the thread is about (a repository's, a
 * server's, else the assistant's face), with a blue dot on it when something is new and a small turning ring while the
 * assistant works; then the title and the time, and up to two lines of the newest reply (“You: …”, a reporter's name;
 * none before the assistant's own) with “Waiting for you” in front when something waits, and a count of what is new.
 * Above the list: light chips All · Unread · Waiting, and Settled at the end. A row opens its thread; swiped left it
 * settles (Undo in the toast), swiped right it is marked unread or read, as in a mail app; a long press has Rename and
 * Refresh title (where the Whombat gives threads titles), the same and the thread's link. The list has no message box:
 * one round New chat button floats over its lower right corner and opens the new chat (`newChat`); the rows scroll
 * under it and the last one clear of it.
 *
 * The rows are the shared `inboxRows` over `chats.threads` (`state: open`, paged) and `chats.unread`; settling is the
 * phone's own (`useSettleThread`), marking the shared hooks'. Over old rows the quiet “Updating…” or “Couldn’t update ·
 * Try again” floats as over a conversation (`ReadStatePill`); a pull spins until its reads have answered.
 */

import { useQueryClient } from '@tanstack/react-query';
import {
  type InboxFilter,
  type InboxRow,
  inboxCounts,
  inboxFiltered,
  inboxRows,
  inboxWords,
  memberInboxRows,
  type RowStatus,
  rowStatusWords,
  sameRowStatus,
  settleWords,
} from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import {
  useChannelThreads,
  useChannelUnread,
  useChatThreads,
  useHandoffs,
  useMarkChannelThreadUnread,
  useMarkThreadUnread,
  useReadChannelThread,
  useReadThread,
  useThreadUnread,
  useWhombat,
} from '@whombat/client/react';
import {
  api,
  type BurrowAccent,
  type ChatRoom,
  type ChatThread,
  type ConversationLink,
  type ThreadView,
} from '@whombat/core';
import { memo, type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, FlatList, Platform, ScrollView, View } from 'react-native';
import { useChatBox } from '../all/ChatDestination';
import { rowOn } from '../all/model';
import { useBurrowBase, useNow } from '../data/BurrowProvider';
import {
  type InboxActionId,
  type InboxSwipe,
  inboxActions,
  inboxEmpty,
  inboxRowLabel,
  inboxSwipe,
  parseInboxAction,
} from '../data/chatInbox';
import { chatCopy } from '../data/chatRoom';
import { copiedText, messageLinkPath } from '../data/messageActions';
import { type NativeMenuSpec, plainMenu } from '../data/nativeMenu';
import { pullSettled, pullTargets } from '../data/pullRefresh';
import { useIsOwner, useOwnerName } from '../data/role';
import { threadQuery } from '../data/threadPages';
import { settleCopy } from '../data/threadSettle';
import { isThreadTitleAction, TITLE_SYMBOLS } from '../data/threadTitle';
import { useAgentWords } from '../data/useAgent';
import { useChannelSettle } from '../data/useChannelSettle';
import { usePrefetchThread } from '../data/useThreadOpening';
import { useSettleThread } from '../data/useThreadSettle';
import { useThreadWork } from '../data/useThreadWork';
import { useWebUrl } from '../data/useWebUrl';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { isBesideThread, useBeside } from '../navigation/panes';
import { useScrollPlace } from '../navigation/scrollPlace';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { Check, ChevronRight, Mail, MailOpen } from '../ui/icons';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../ui/nativeMenu';
import { NEW_CHAT_BUTTON, NEW_CHAT_BUTTON_EDGE, NewChatButton } from '../ui/newChatButton';
import { ErrorState, SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { closeSwipeRows, type SwipeAction, SwipeRow } from '../ui/swipeRow';
import { Touchable } from '../ui/Touchable';
import { THREAD_ICON, ThreadIcon } from '../ui/threadIcon';
import { hitSlopFor } from '../ui/touchTarget';
import { ReadStatePill } from '../ui/updatingPill';
import { WhombatMark } from '../ui/WhombatMark';
import { errorText, showFailure } from './feedback';
import { useThreadTitleActions } from './threadTitle';

/** SF Symbols for a row's menu on iPhone. */
const ACTION_SYMBOLS: Record<InboxActionId, string> = {
  ...TITLE_SYMBOLS,
  settle: 'checkmark.circle',
  mark_unread: 'envelope.badge',
  mark_read: 'envelope.open',
  copy_link: 'link',
  share: 'square.and.arrow.up',
};

/** A row's sides, and the room between its icon and its words (where the hairline under it starts). */
const ROW_SIDE = 16;
const ICON_GAP = 12;

export function ChatInbox({
  room,
  conversationId,
  channel = false,
  back,
  welcome,
  newChat,
}: {
  room: ChatRoom;
  conversationId: string;
  /**
   * The conversation is a channel (members-channels.md): its threads, what is new, reading and settling are the
   * channel's (`channels.*`), for everyone on the Whombat; nothing of the owner's Chat is asked for.
   */
  channel?: boolean;
  /** The back label on a thread opened from here (“Chat”, “Feedback”). */
  back: string;
  /** A room that never had a thread: the agent's face and its first words. */
  welcome: ReactNode;
  /** The New chat button: what a screen reader calls it, whether the new chat shows beside the list, what it opens. */
  newChat: { label: string; selected: boolean; onPress: () => void };
}) {
  const { rawLocale } = useI18n();
  const chatCopyHere = chatCopy(rawLocale);

  const { t: tMobile } = useMobileT();
  const navigation = useAppNavigation();
  // The list runs on under iOS's tab bar or to the window's edge; the button and the last row stay clear of that.
  const bottomRoom = useBottomRoom();
  const qc = useQueryClient();
  const { slug, mode } = useBurrowBase();
  const now = useNow();
  const beside = useBeside();
  // The thread open beside the list (two pages) is being read: it never shows as new.
  const openRootId =
    beside?.name === 'Thread'
      ? ((beside.params as { messageId?: string } | undefined)?.messageId ?? null)
      : null;
  const { rows, threads, listed } = useInboxRows({ room, conversationId, channel, openRootId });
  const mark = useInboxMarks({ room, conversationId, channel });
  // Rename and Refresh title, where the Whombat gives threads titles; a channel's for everyone in it.
  const box = useChatBox();
  const destination = box ? `${box.name} · ${back}` : undefined;
  const titling = useThreadTitleActions(channel ? conversationId : null, destination);
  // The title a thread has now, read when its menu is picked: the rows' handlers stay the same as the list changes.
  const listedNow = useRef(listed);
  listedNow.current = listed;
  const prefetch = usePrefetchThread(slug);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const counts = inboxCounts(rows);
  const shown = inboxFiltered(rows, filter);
  const list = useRef<FlatList<InboxRow>>(null);
  const scroll = useScrollPlace(`inbox/${conversationId}/${filter}`);

  // Copy link where the thread has a web address (not in the demo world); Share for Chat on a box.
  const webUrl = useWebUrl();
  const canLink = !channel && mode !== 'fixtures' && webUrl('/') !== null;
  const canShare = useManaged() !== null && room === 'chat' && !channel;
  const where = useMemo<ConversationLink>(
    () => (room === 'feedback' ? { type: 'dm', room: 'feedback' } : { type: 'dm' }),
    [room],
  );

  const open = useCallback(
    (rootId: string) =>
      navigation.navigate('Thread', { messageId: rootId, back, ...(channel && { channel: conversationId }) }),
    [navigation, back, channel, conversationId],
  );
  const titleAct = titling.act;
  const act = useCallback(
    (rootId: string, id: InboxActionId) => {
      switch (id) {
        case 'rename':
        case 'retitle':
          titleAct(rootId, id, listedNow.current.find((t) => t.rootId === rootId)?.title);
          return;
        case 'settle':
        case 'mark_unread':
        case 'mark_read':
          mark(rootId, id);
          return;
        case 'copy_link': {
          const url = webUrl(messageLinkPath({ id: rootId, threadRootId: null }, where, slug));
          if (url) void copyToClipboard(url, copiedText(rawLocale).link, rawLocale);
          return;
        }
        case 'share':
          navigation.navigate('ShareLink', { rootId });
          return;
      }
    },
    [titleAct, mark, webUrl, where, slug, navigation, rawLocale],
  );
  // Elsewhere than iPhone a row's menu is a sheet, for the row it was opened on.
  const [menuFor, setMenuFor] = useState<{ rootId: string; spec: NativeMenuSpec } | null>(null);
  // A pull spins until the reads it asked for have answered or failed, or until they wait to get online: they go on
  // by themselves then, and the pill says “Updating…” meanwhile. Either way the pill says what came of it.
  const [pulling, setPulling] = useState(false);
  const refresh = () => {
    setPulling(true);
    const unreadKey = queryKeys.scope(channel ? 'channels.unread' : 'chats.unread');
    const watched = pullTargets(qc, { exact: [threads.queryKey], active: [unreadKey] });
    void pullSettled(
      qc,
      [threads.read.refetch(), qc.invalidateQueries({ queryKey: unreadKey })],
      watched,
    ).then(() => setPulling(false));
  };

  const renderItem = ({ item }: { item: InboxRow }) => {
    const swipe = inboxSwipe(item);
    return (
      <InboxRowView
        row={item}
        swipe={swipe}
        // Marked read in Unread, the row leaves that list.
        marksAway={filter === 'unread'}
        selected={isBesideThread(beside, item.rootId)}
        actions={inboxActions(swipe, { link: canLink, share: canShare, titles: titling.titles }, rawLocale)}
        onOpen={open}
        onPressIn={prefetch}
        onAct={act}
        onMenu={(rootId, spec) => setMenuFor({ rootId, spec })}
        destination={destination}
        nowMs={now.getTime()}
      />
    );
  };

  let empty: ReactNode = null;
  if (threads.isLoading)
    empty = <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />;
  else if (threads.error)
    empty = (
      <ErrorState
        text={
          channel
            ? tMobile('channel.failed')
            : room === 'chat'
              ? chatCopyHere.failed
              : chatCopyHere.feedbackFailed
        }
        onRetry={threads.refetch}
      />
    );
  // A room that never had a thread greets; one whose threads are all settled says so.
  else if (filter === 'all' && !threads.settledCount) empty = welcome;
  else empty = <InboxEmpty filter={filter} />;

  return (
    <View style={{ flex: 1 }}>
      <FilterBar
        filter={filter}
        counts={counts}
        onChange={setFilter}
        onSettled={() => navigation.navigate('Settled', channel ? { channel: conversationId } : { room })}
      />
      <View style={{ flex: 1 }}>
        <FlatList
          ref={list}
          onContentSizeChange={(_, height) => {
            if (shown.length)
              scroll.sized(height, (offset) => list.current?.scrollToOffset({ offset, animated: false }));
          }}
          onScroll={({ nativeEvent }) => scroll.record(Math.max(0, nativeEvent.contentOffset.y))}
          data={shown as InboxRow[]}
          keyExtractor={(r) => r.rootId}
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
            if (threads.hasMore && !threads.loadingMore) threads.loadMore();
          }}
          refreshControl={<ThemedRefreshControl refreshing={pulling} onRefresh={refresh} />}
          ListEmptyComponent={<View style={{ flex: 1, justifyContent: 'center' }}>{empty}</View>}
        />
        {/* Over old threads: “Updating…” or “Couldn’t update · Try again”, as over a conversation. A pull has its
            spinner, and an empty list showing its own error says it already. */}
        {pulling || (shown.length === 0 && !!threads.error) ? null : <ReadStatePill source={threads.read} />}
        <NewChatButton
          label={newChat.label}
          selected={newChat.selected}
          bottom={NEW_CHAT_BUTTON_EDGE + bottomRoom}
          onPress={newChat.onPress}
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
            if (target && action) act(target.rootId, action);
          }}
        />
      )}
      {titling.sheet}
    </View>
  );
}

/**
 * A room's open threads as its list's rows (newest activity first), each with what the list knows of it: the shared
 * `inboxRows` over the room's threads, what is new in them, their hand-overs and the assistant's live work. Chat's list
 * draws them, and All Whombats gathers every Whombat's.
 */
export function useInboxRows({
  room,
  conversationId,
  channel = false,
  openRootId,
}: {
  room: ChatRoom;
  conversationId: string;
  channel?: boolean;
  /** The thread open beside the list: being read, it never shows as new. */
  openRootId: string | null;
}) {
  const { rawLocale } = useI18n();
  const { slug, people, timeZone, me } = useBurrowBase();
  const now = useNow();
  const words = useAgentWords();
  const chatThreads = useChatThreads(slug, room, { state: 'open', conversationId, enabled: !channel });
  const channelThreads = useChannelThreads(slug, channel ? conversationId : null, { state: 'open' });
  const threads = channel ? channelThreads : chatThreads;
  // A channel's thread is a Chat thread without a room: its rows are made the same way.
  const listed = useMemo(
    () =>
      channel
        ? channelThreads.threads.map((t) => ({ ...t, room: 'chat' }) as unknown as ChatThread)
        : chatThreads.threads,
    [channel, channelThreads.threads, chatThreads.threads],
  );
  const chatUnread = useThreadUnread(slug, room, !channel);
  const channelUnread = useChannelUnread(slug, conversationId, channel);
  const unread = channel ? channelUnread : chatUnread;
  // What the assistant handed to T3 Code from each thread, and its own work as it happens: each row says where it stands.
  const handoffs = useHandoffs(slug, channel ? null : conversationId);
  const owner = useIsOwner();
  const liveWork = useThreadWork(slug, conversationId, owner, people);
  // What waits in a channel waits for the owner, who alone answers its cards: a member's rows say so.
  const ownerName = useOwnerName();
  const rows = useMemo(() => {
    const all = inboxRows(listed, unread, {
      me: me.id,
      agentId: people.agent?.id,
      agentName: words.Name,
      nameOf: (id) => people.get(id)?.name,
      now,
      timeZone,
      openRootId,
      locale: rawLocale,
      handoffs,
      // The assistant's own live turn or a run there; T3 Code's work comes from `handoffs`.
      live: (rootId) => {
        const work = liveWork(rootId);
        return !!work && work.by !== 't3code';
      },
    });
    return owner ? all : memberInboxRows(all, ownerName ?? '…', rawLocale);
  }, [
    listed,
    unread,
    me.id,
    people,
    words.Name,
    now,
    timeZone,
    openRootId,
    rawLocale,
    handoffs,
    liveWork,
    owner,
    ownerName,
  ]);
  return { rows, listed, threads, unread };
}

/**
 * What a row's swipes and menu do to its thread in a room: settle it (Undo in the toast), mark it unread, or read to its
 * end. Chat's list adds the thread's link and Share.
 */
export function useInboxMarks({
  room,
  conversationId,
  channel = false,
}: {
  room: ChatRoom;
  conversationId: string;
  channel?: boolean;
}): (rootId: string, id: 'settle' | 'mark_unread' | 'mark_read') => void {
  const { rawLocale } = useI18n();
  const inboxWordsHere = inboxWords(rawLocale);
  const qc = useQueryClient();
  const { queries } = useWhombat();
  const { slug } = useBurrowBase();
  const settleChat = useSettleThread();
  const settleChannel = useChannelSettle(slug, channel ? conversationId : null);
  const markChatUnread = useMarkThreadUnread(slug);
  const markChannelUnread = useMarkChannelThreadUnread(slug);
  const markUnread = channel ? markChannelUnread : markChatUnread;
  const readChatThread = useReadThread(slug);
  const readChannelThread = useReadChannelThread(slug);
  const readThread = channel ? readChannelThread : readChatThread;
  // Read to its end: the thread's newest page (cached, or asked for) says which message that is.
  const markRead = useCallback(
    (rootId: string) => {
      void qc
        .fetchQuery(
          queries.endpoint(api.messages.thread, {
            params: { burrow: slug, messageId: rootId },
            query: threadQuery(),
          }),
        )
        .then((view: ThreadView) => {
          const last = view.replies.at(-1)?.id ?? view.root.id;
          readThread({ conversationId, rootId, messageId: last });
        })
        .catch((error: unknown) => showFailure(errorText(error, rawLocale), rawLocale));
    },
    [qc, queries, slug, readThread, conversationId, rawLocale],
  );
  return useCallback(
    (rootId, id) => {
      switch (id) {
        case 'settle':
          if (channel) settleChannel(rootId, true);
          else settleChat({ rootId, room }, true);
          return;
        case 'mark_unread':
          markUnread({ conversationId, rootId });
          AccessibilityInfo.announceForAccessibility(inboxWordsHere.markedUnread);
          return;
        case 'mark_read':
          markRead(rootId);
          return;
      }
    },
    [
      channel,
      settleChannel,
      settleChat,
      room,
      markUnread,
      conversationId,
      markRead,
      inboxWordsHere.markedUnread,
    ],
  );
}

/**
 * All · Waiting n · Working n · Done n · Unread n as light chips (30dp, padded to 44 for the finger), the chosen one on
 * `sf2`, scrolling sideways when the phone is too narrow for them; a number only when there is one, Waiting's in the
 * warning's ink, Working's in ink, Done's green and Unread's blue. At the end of the row a quiet “Settled ›” opens the
 * room's settled threads. A hairline under the row.
 */
export function FilterBar({
  filter,
  counts,
  onChange,
  onSettled,
}: {
  filter: InboxFilter;
  counts: { unread: number; waiting: number; working: number; done: number };
  onChange: (f: InboxFilter) => void;
  /** Opens the settled threads; without it there is no Settled at the end (All Whombats has none to show). */
  onSettled?: () => void;
}) {
  const { rawLocale } = useI18n();
  const inboxWordsHere = inboxWords(rawLocale);
  const settleWordsHere = settleWords(rawLocale);
  const theme = useTheme();
  const items: { value: InboxFilter; label: string; n: number | null; tone: string }[] = [
    { value: 'all', label: inboxWordsHere.all, n: null, tone: theme.colors.mut },
    { value: 'waiting', label: inboxWordsHere.waiting, n: counts.waiting, tone: theme.colors.warnText },
    { value: 'working', label: inboxWordsHere.working, n: counts.working, tone: theme.colors.ink2 },
    { value: 'done', label: inboxWordsHere.done, n: counts.done, tone: theme.colors.okText },
    { value: 'unread', label: inboxWordsHere.unread, n: counts.unread, tone: theme.chart.chart1 },
  ];
  return (
    <View
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: ROW_SIDE,
        paddingRight: 6,
        paddingBottom: 4,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        accessibilityLabel={inboxWordsHere.show}
        // A scroll view cuts touches at its edge: it is 44 tall so each 30dp chip's padding reaches, and its
        // margin takes the extra back so the row looks as it did.
        style={{ flexShrink: 1, marginVertical: -7 }}
        contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 }}
      >
        {items.map((it) => {
          const on = it.value === filter;
          return (
            <Touchable
              key={it.value}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={it.n !== null ? `${it.label}, ${it.n}` : it.label}
              onPress={() => onChange(it.value)}
              feedback={on ? 'none' : 'wash'}
              ringRadius={15}
              hitSlop={hitSlopFor(30)}
              style={{
                minHeight: 30,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
                borderRadius: 15,
                backgroundColor: on ? theme.colors.sf2 : 'transparent',
              }}
            >
              <Text
                size={13}
                weight={on ? 600 : 400}
                color={on ? theme.colors.ink : theme.colors.mut}
                numberOfLines={1}
              >
                {it.label}
              </Text>
              {it.n ? (
                <Text size={11} mono weight={500} color={it.tone} style={{ fontVariant: ['tabular-nums'] }}>
                  {String(it.n)}
                </Text>
              ) : null}
            </Touchable>
          );
        })}
      </ScrollView>
      {onSettled ? (
        <Touchable
          onPress={onSettled}
          accessibilityRole="button"
          accessibilityLabel={settleWordsHere.settled}
          feedback="wash"
          ringRadius={10}
          style={{
            marginLeft: 'auto',
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            paddingLeft: 10,
            paddingRight: 8,
            borderRadius: 10,
          }}
        >
          <Text size={13} color={theme.colors.mut} numberOfLines={1}>
            {settleWordsHere.settled}
          </Text>
          <ChevronRight size={14} color={theme.colors.mut} strokeWidth={1.8} />
        </Touchable>
      ) : null}
    </View>
  );
}

/** Which Whombat a row is from. Keep the resolved colour for other mixed lists. */
export interface RowWhombat {
  device?: string;
  accent?: BurrowAccent | null;
  name: string;
  color: string;
}

interface InboxRowProps {
  row: InboxRow;
  swipe: InboxSwipe;
  /** Marking it read takes it out of the list (the Unread filter). */
  marksAway: boolean;
  /** Its thread is open beside the list. */
  selected: boolean;
  actions: readonly { id: InboxActionId; title: string }[];
  onOpen: (rootId: string) => void;
  onPressIn: (rootId: string) => void;
  onAct: (rootId: string, id: InboxActionId) => void;
  onMenu: (rootId: string, spec: NativeMenuSpec) => void;
  /** The clock for a T3 Code job's minutes. */
  nowMs: number;
  /** In All Whombats: the Whombat it is from, on its own line so the thread title keeps its space. */
  whombat?: RowWhombat | null;
  /** A single room names its Whombat on the menu only. */
  destination?: string | undefined;
}

/**
 * One thread's row: 64dp at least, as tall as its words. The icon (40, its state on its corners), then the title (one
 * line, a repository's name at its end quieter) and the time in mono, and under them up to two lines of the newest reply
 * (or what T3 Code does now) with where the thread stands in front (“Waiting for you”, “T3 Code is working · 6m”,
 * “Done”), and the count of what is new. Something new: the title bold
 * in ink, the time and count blue, the reply in ink2; read: the title medium in ink2, the reply muted. The hairline
 * under it starts where the words do. The whole row is the button; swiped left it settles, right it is marked unread
 * or read; held, its menu.
 */
export const InboxRowView = memo(function InboxRowView({
  row,
  swipe,
  marksAway,
  selected,
  actions,
  onOpen,
  onPressIn,
  onAct,
  onMenu,
  nowMs,
  whombat = null,
  destination,
}: InboxRowProps) {
  const { rawLocale } = useI18n();
  const inboxWordsHere = inboxWords(rawLocale);
  const theme = useTheme();
  const isNew = row.unread > 0;
  // What T3 Code does now (or what it asks to approve) stands in for the newest reply.
  const line = row.status?.line ?? row.line;
  const shownWho = row.status?.line ? null : row.shownWho;
  const trailing = useMemo<SwipeAction[]>(
    () =>
      swipe.settle
        ? [
            {
              label: settleCopy(rawLocale).swipe,
              icon: Check,
              leaves: true,
              run: () => onAct(row.rootId, 'settle'),
            },
          ]
        : [],
    [swipe.settle, onAct, row.rootId, rawLocale],
  );
  const leading = useMemo<SwipeAction[]>(
    () =>
      swipe.mark === 'unread'
        ? [
            {
              label: inboxWordsHere.markUnread,
              icon: Mail,
              tone: 'new',
              run: () => onAct(row.rootId, 'mark_unread'),
            },
          ]
        : swipe.mark === 'read'
          ? [
              {
                label: inboxWordsHere.markRead,
                icon: MailOpen,
                tone: 'new',
                leaves: marksAway,
                run: () => onAct(row.rootId, 'mark_read'),
              },
            ]
          : [],
    [swipe.mark, marksAway, onAct, row.rootId, inboxWordsHere.markUnread, inboxWordsHere.markRead],
  );
  // Rename and Refresh title in a group of their own, a line under them.
  const spec = useMemo(() => {
    const item = (a: (typeof actions)[number]) => ({ id: a.id, title: a.title, icon: ACTION_SYMBOLS[a.id] });
    return plainMenu(
      [
        actions.filter((a) => isThreadTitleAction(a.id)).map(item),
        actions.filter((a) => !isThreadTitleAction(a.id)).map(item),
      ],
      whombat?.name ?? destination,
    );
  }, [actions, whombat?.name, destination]);
  const pick = (id: string) => {
    const action = parseInboxAction(id);
    if (action) onAct(row.rootId, action);
  };
  const body = (
    <Touchable
      onPress={() => onOpen(row.rootId)}
      onPressIn={() => onPressIn(row.rootId)}
      {...(hasNativeMenu || actions.length === 0 ? null : { onLongPress: () => onMenu(row.rootId, spec) })}
      feedback="wash"
      accessibilityLabel={
        whombat
          ? rowOn(inboxRowLabel(row, rawLocale), whombat.name, rawLocale)
          : inboxRowLabel(row, rawLocale)
      }
      accessibilityState={{ selected }}
      // Screen readers can't swipe or hold: the row's actions carry what the swipes and the menu do.
      accessibilityActions={actions.map((a) => ({ name: a.id, label: a.title }))}
      onAccessibilityAction={(e) => pick(e.nativeEvent.actionName)}
      style={{
        flexDirection: 'row',
        minHeight: 64,
        paddingLeft: ROW_SIDE,
        backgroundColor: selected ? theme.colors.sel : 'transparent',
      }}
    >
      <View style={{ width: THREAD_ICON, marginTop: 12, marginRight: ICON_GAP }}>
        <ThreadIcon row={row} fresh={isNew} status={row.status?.kind ?? null} />
      </View>
      <View
        style={{
          flex: 1,
          minWidth: 0,
          paddingTop: 11,
          paddingBottom: 12,
          paddingRight: ROW_SIDE,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.line,
        }}
      >
        {whombat ? <WhombatTag whombat={whombat} /> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Text
            size={14}
            weight={isNew ? 700 : 500}
            color={isNew ? theme.colors.ink : theme.colors.ink2}
            numberOfLines={1}
            style={{ flex: 1, minWidth: 0 }}
          >
            {row.titleHead}
            {row.titleTail ? (
              <Text size={14} weight={400} color={theme.colors.mut}>
                {row.titleTail}
              </Text>
            ) : null}
          </Text>
          <Text
            size={11.5}
            mono
            weight={isNew ? 500 : 400}
            color={isNew ? theme.chart.chart1 : theme.colors.mut}
            style={{ fontVariant: ['tabular-nums'] }}
          >
            {row.when}
          </Text>
        </View>
        {row.status || line ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 3 }}>
            <Text
              size={13}
              lh={1.32}
              color={isNew ? theme.colors.ink2 : theme.colors.mut}
              numberOfLines={2}
              style={{ flex: 1, minWidth: 0 }}
            >
              {row.status ? <StatusChip status={row.status} nowMs={nowMs} /> : null}
              {row.status && line ? ' ' : null}
              {shownWho && line ? (
                <Text
                  size={13}
                  weight={600}
                  color={isNew ? theme.colors.ink2 : theme.colors.mut}
                >{`${shownWho}: `}</Text>
              ) : null}
              {line}
            </Text>
            {isNew ? <NewCount n={row.unread} /> : null}
          </View>
        ) : isNew ? (
          <View style={{ alignItems: 'flex-end', marginTop: 3 }}>
            <NewCount n={row.unread} />
          </View>
        ) : null}
      </View>
    </Touchable>
  );
  return (
    <SwipeRow leading={leading} trailing={trailing}>
      {hasNativeMenu && actions.length ? (
        <NativeMenu spec={spec} onPick={pick}>
          {body}
        </NativeMenu>
      ) : (
        body
      )}
    </SwipeRow>
  );
}, sameRow);

function sameRow(a: InboxRowProps, b: InboxRowProps): boolean {
  const keys = Object.keys(a.row) as (keyof InboxRow)[];
  return (
    keys.every((k) => (k === 'status' ? sameRowStatus(a.row.status, b.row.status) : a.row[k] === b.row[k])) &&
    a.swipe.settle === b.swipe.settle &&
    a.swipe.mark === b.swipe.mark &&
    a.marksAway === b.marksAway &&
    a.selected === b.selected &&
    a.actions.length === b.actions.length &&
    a.actions.every((x, i) => x.id === b.actions[i]?.id) &&
    a.onOpen === b.onOpen &&
    a.onPressIn === b.onPressIn &&
    a.onAct === b.onAct &&
    a.destination === b.destination &&
    a.whombat?.name === b.whombat?.name &&
    a.whombat?.device === b.whombat?.device &&
    a.whombat?.accent === b.whombat?.accent &&
    a.whombat?.color === b.whombat?.color &&
    // Only a T3 Code job's clock follows the time.
    (a.row.status?.since == null || a.nowMs === b.nowMs)
  );
}

/**
 * Where the thread stands at the start of the reply's words, which wrap under it, on `sf2`, 19dp, 6 round: “Waiting for
 * you” and “Didn’t finish” in `warnText` 600, “Done” in `okText` 600, work in `ink2` 500, checks and Stopped in `mut`.
 * The row's label says it.
 */
function StatusChip({ status, nowMs }: { status: RowStatus; nowMs: number }) {
  const theme = useTheme();
  const loud = status.kind === 'waiting' || status.kind === 'failed' || status.kind === 'done';
  const color =
    status.kind === 'waiting' || status.kind === 'failed'
      ? theme.colors.warnText
      : status.kind === 'done'
        ? theme.colors.okText
        : status.kind === 'working'
          ? theme.colors.ink2
          : theme.colors.mut;
  return (
    <View
      style={{
        minHeight: 19,
        justifyContent: 'center',
        paddingHorizontal: 6,
        borderRadius: 6,
        backgroundColor: theme.colors.sf2,
        transform: [{ translateY: 4 }],
      }}
    >
      <Text size={12} weight={loud ? 600 : 500} color={color} numberOfLines={1}>
        {rowStatusWords(status, nowMs)}
      </Text>
    </View>
  );
}

/** A row's Whombat in All Whombats: its mark and name. The row's label says it. */
function WhombatTag({ whombat }: { whombat: RowWhombat }) {
  const theme = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}
    >
      <WhombatMark device={whombat.device} name={whombat.name} accent={whombat.accent} size={22} />
      <Text size={12} color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
        {whombat.name}
      </Text>
    </View>
  );
}

/** The count of new messages: a blue pill (18dp, at least 20 wide), its number light. The row's label says it. */
function NewCount({ n }: { n: number }) {
  const theme = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        minWidth: 20,
        minHeight: 18,
        marginTop: 1,
        paddingHorizontal: 6,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.chart.chart1,
      }}
    >
      <Text
        size={11}
        weight={700}
        color={theme.colors.onSolid}
        maxFontSizeMultiplier={1.3}
        style={{ fontVariant: ['tabular-nums'] }}
      >
        {n > 99 ? '99+' : String(n)}
      </Text>
    </View>
  );
}

/** A filter with nothing in it: a tick in a circle, its words and, for some, a line under them. */
export function InboxEmpty({ filter }: { filter: InboxFilter }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const words = inboxEmpty(filter, rawLocale);
  return (
    <View style={{ alignItems: 'center', gap: 6, paddingHorizontal: 24, paddingVertical: 56 }}>
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          marginBottom: 4,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Check size={18} color={theme.colors.ok} strokeWidth={2} />
      </View>
      <Text size={15} weight={600} style={{ textAlign: 'center' }}>
        {words.title}
      </Text>
      {words.hint ? (
        <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ textAlign: 'center' }}>
          {words.hint}
        </Text>
      ) : null}
    </View>
  );
}
