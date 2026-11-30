/**
 * Chat and Feedback on the phone (Whombat chat-channel.md CHT-01…CHT-03, CHT-22, chat-inbox.md; chat-channel.md
 * AP-2453, chat-inbox-phone.md): the person's private room with the agent, threaded, shown as a mail inbox of its open
 * threads (`ChatInbox`) with one New chat button floating over it. Chat is the first tab, its
 * top row has Feedback beside its title (with its unread badge, once the room exists); Settled is at the end of the
 * list's filters. Feedback is a screen of its own above it, with the same list. The rooms
 * (`useChatRooms`), the threads and the words are shared with the web. Each person has only these rooms with the agent
 * (Whombat one-agent.md OA-04; app one-agent.md AP-4980).
 *
 * A new thread starts in the new chat (`NewChatPage`): the room's box alone, with the cursor in it, and what is sent
 * opens as its thread. The button opens it as a page of its own (`NewChatScreen`); with two pages Chat's new chat is
 * the right page while nothing is open there (iphone-duo.md AP-6301), and the button brings it back.
 *
 * While the app is open, a job the agent handed to T3 Code from one of the room's threads says in a toast when it starts
 * to need the person, is done or failed (`useJobToasts`).
 */

import { type RouteProp, StackActions, useRoute } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { figurePoseAt } from '@whombat/avatars/figures';
import { channelLabel, chatWords } from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import { useChannelPeople, useChannels, useChatRooms, useHandoffs } from '@whombat/client/react';
import type { Channel, ChatRoom } from '@whombat/core';
import { type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { WhombatAvatar } from '../avatars/Avatars';
import { DustyFigure } from '../avatars/DustyFigure';
import { useBurrowBase } from '../data/BurrowProvider';
import { chatCopy } from '../data/chatRoom';
import { fitHeaderButtons, HEADER_GAP, type HeaderButtonSpec } from '../data/headerFit';
import { ownerNameOf } from '../data/memberApp';
import type { NativeMenuSpec } from '../data/nativeMenu';
import { useRole } from '../data/role';
import { channelHint, type RoomEntry, roomEntries, shownRoom, showsRooms } from '../data/rooms';
import { useAgentWords, useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import { ListToggleContext, RestingPageContext, useBeside, usePaneRole } from '../navigation/panes';
import type { TabParamList } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import {
  BackButton,
  ChatHeader,
  LARGE_TITLE_LEFT,
  LinedHeader,
  ListToggleButton,
  ROOM_HEADER_HEIGHT,
  Screen,
} from '../ui/headers';
import { Ellipsis } from '../ui/icons';
import { useJobToasts } from '../ui/job';
import { CountBadge } from '../ui/ListRow';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../ui/nativeMenu';
import { SHELL_TARGET } from '../ui/places';
import { ErrorState, QuietText, SkeletonRows } from '../ui/primitives';
import { RoomStrip } from '../ui/roomStrip';
import { usePageFrame } from '../ui/screenShape';
import { Touchable } from '../ui/Touchable';
import { TabTop } from '../ui/topRow';
import { ChannelSettingsSheet, NewChannelSheet } from './ChannelSheets';
import { ChatInbox } from './ChatInbox';
import { ChatView } from './ChatView';

/**
 * The Chat tab; Files is one of Places (phone-shell-final.md), what needs the person the Inbox tab's alone. On a
 * Whombat that takes members (members-channels.md) the rooms run under the title: the owner's own Chat as
 * Private first, then the channels, then New channel for the owner; a member has only the channels. A channel opens in
 * the same room body as Chat, with its topic and how many people are on the Whombat under the rooms, and for the owner a
 * button to its settings.
 */
export function ChatRoomScreen() {
  const { t: tMobile } = useMobileT();
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const navigation = useAppNavigation();
  const { slug } = useBurrowBase();
  const role = useRole();
  const owner = role.role === 'owner';
  const rooms = useChatRooms(owner ? slug : null);
  const channelsRead = useChannels(slug);
  const channels = channelsRead.data?.channels ?? null;
  const people = useChannelPeople(channels ? slug : null).data?.people;
  const entries = useMemo(
    () =>
      roomEntries({ role: role.role, privateUnread: rooms.chat?.unread ?? 0, channels, locale: rawLocale }),
    [role.role, rooms.chat?.unread, channels, rawLocale],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  // A link to a channel (a push, a notification, a search hit) shows it; the room chosen by hand after it stays.
  const route = useRoute<RouteProp<TabParamList, 'ChatRoom'>>();
  const asked = route.params?.room;
  useEffect(() => {
    if (!asked) return;
    setChosen(asked);
    navigation.setParams({ room: undefined } as never);
  }, [asked, navigation]);
  const shown = shownRoom(entries, chosen);
  const channel = shown?.kind === 'channel' ? shown.channel : null;
  const [making, setMaking] = useState(false);
  const [settingUp, setSettingUp] = useState<Channel | null>(null);
  const feedback = owner && !channel ? rooms.feedback : null;
  const page = usePageFrame();
  const { fontScale } = useWindowDimensions();
  const [moreOpen, setMoreOpen] = useState(false);
  const title = channel ? channelLabel(channel.name, rawLocale) : chatWordsHere.chat;
  // Feedback (its unread count) stands beside the title while it fits; on a narrow page or with large text it goes
  // into ⋯. Settled is at the end of the list's filters.
  const buttons: HeaderButtonSpec[] = feedback
    ? [{ id: 'feedback', label: chatWordsHere.feedback, badge: feedback.unread > 0 }]
    : [];
  // The title keeps its room beside Places and Search, which take more of the row than the header's old padding.
  const icons = 2 * SHELL_TARGET + 18 - (LARGE_TITLE_LEFT + 10);
  const fit = fitHeaderButtons(page.right - page.left - icons, title, buttons, fontScale);
  const open = (id: string) => {
    if (id === 'feedback') navigation.navigate('Feedback');
  };
  const menu: NativeMenuSpec = {
    title: null,
    reactions: null,
    more: null,
    sections: [fit.more.map((b) => ({ id: b.id, title: b.label }))],
  };
  const pick = (room: RoomEntry) => {
    if (room.kind === 'new') setMaking(true);
    else setChosen(room.key);
  };
  return (
    <Screen>
      <TabTop
        title={title}
        lined={false}
        right={
          <>
            {fit.shown.map((b) => (
              <HeaderButton
                key={b.id}
                label={b.label}
                count={b.id === 'feedback' ? (feedback?.unread ?? 0) : 0}
                onPress={() => open(b.id)}
              />
            ))}
            {fit.more.length ? (
              <HeaderMore menu={menu} onPick={open} onOpen={() => setMoreOpen(true)} />
            ) : null}
            {channel && owner ? (
              <ChannelSettingsButton
                label={tMobile('channel.settings')}
                onPress={() => setSettingUp(channel)}
              />
            ) : null}
          </>
        }
      />
      <MenuSheet
        spec={menu}
        visible={moreOpen}
        label={tMobile('screens2.chat.moreInChat')}
        onClose={() => setMoreOpen(false)}
        onPick={open}
      />
      {showsRooms(entries) ? <RoomStrip rooms={entries} shown={shown?.key ?? null} onPick={pick} /> : null}
      {channel ? (
        <ChannelHead
          channel={channel}
          people={people?.filter((p) => p.kind === 'person' && !p.removed).length ?? 0}
        />
      ) : null}
      {channel ? (
        <ChannelBody key={channel.id} channel={channel} />
      ) : owner ? (
        <RoomBody
          room="chat"
          conversationId={rooms.chat?.id ?? null}
          known={rooms.known}
          failed={!!rooms.error}
          back={chatWordsHere.chat}
        />
      ) : channelsRead.error ? (
        <ErrorState text={tMobile('rooms.failed')} onRetry={() => void channelsRead.refetch()} />
      ) : !channels ? (
        <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />
      ) : (
        <RoomEmpty
          avatar={<WhombatAvatar size={44} silhouette />}
          text={tMobile('rooms.noChannels', { owner: ownerNameOf(people) ?? '…' })}
        />
      )}
      {owner ? (
        <NewChannelSheet
          visible={making}
          first={!channels?.length}
          onClose={() => setMaking(false)}
          onMade={(made) => {
            setMaking(false);
            setChosen(made.id);
          }}
        />
      ) : null}
      {owner ? (
        <ChannelSettingsSheet
          channel={settingUp}
          onClose={() => setSettingUp(null)}
          onArchived={() => {
            setSettingUp(null);
            setChosen(null);
          }}
        />
      ) : null}
    </Screen>
  );
}

/**
 * Under the rooms in a channel: its topic (two lines at most) and how many people are on the Whombat, quiet, with the
 * hairline the list's filters would draw.
 */
function ChannelHead({ channel, people }: { channel: Channel; people: number }) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const count = people > 0 ? tMobile('channel.people', { count: people }) : null;
  if (!channel.topic && !count) return null;
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: LARGE_TITLE_LEFT, paddingBottom: 6 }}>
      {channel.topic ? (
        <Text size={13} lh={1.4} color={theme.colors.ink2} numberOfLines={2} style={{ flex: 1, minWidth: 0 }}>
          {channel.topic}
        </Text>
      ) : (
        <View style={{ flex: 1 }} />
      )}
      {count ? (
        <Text size={12} mono color={theme.colors.mut} style={{ paddingTop: 1 }}>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

/** A channel's open threads, as Chat's: its New thread opens the channel's new thread page. */
function ChannelBody({ channel }: { channel: Channel }) {
  const { t: tMobile } = useMobileT();
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const navigation = useAppNavigation();
  const words = useAgentWords();
  const back = channelLabel(channel.name, rawLocale);
  const threaded = useMemo(
    () => ({
      onThreadStarted: (rootId: string) => navigation.navigate('Thread', { messageId: rootId, back }),
    }),
    [navigation, back],
  );
  const newChat = useMemo(
    () => ({
      label: chatWordsHere.newThread,
      selected: false,
      onPress: () => navigation.navigate('NewChat', { channel: channel.id }),
    }),
    [chatWordsHere.newThread, navigation, channel.id],
  );
  return (
    <ChatView
      conversationId={channel.id}
      authors
      placeholder={tMobile('channel.placeholder', { name: channel.name })}
      backLabel={back}
      threaded={threaded}
      channel
      inbox={
        <ChatInbox
          room="chat"
          conversationId={channel.id}
          channel
          back={back}
          welcome={
            <RoomEmpty
              avatar={<WhombatAvatar size={44} label={words.Name} />}
              text={tMobile('channel.empty')}
            />
          }
          newChat={newChat}
        />
      }
    />
  );
}

/** A channel's settings, the owner's: a 44dp ⋯ beside the title. */
function ChannelSettingsButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={22}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}
    >
      <Ellipsis size={20} color={theme.colors.ink2} strokeWidth={1.75} />
    </Touchable>
  );
}

/** The Feedback room, above Chat. */
export function FeedbackScreen() {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const navigation = useAppNavigation();
  const { slug } = useBurrowBase();
  const rooms = useChatRooms(slug);
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'ChatRoom' });
  return (
    <Screen>
      <RoomHeader title={chatWordsHere.feedback} back={{ label: chatWordsHere.chat, onPress: goBack }} />
      <RoomBody
        room="feedback"
        conversationId={rooms.feedback?.id ?? null}
        known={rooms.known}
        failed={!!rooms.error}
        back={chatWordsHere.feedback}
      />
    </Screen>
  );
}

/**
 * A room as an inbox of its open threads (`ChatInbox`), with the button that opens its new chat.
 */
function RoomBody({
  room,
  conversationId,
  known,
  failed,
  back,
}: {
  room: ChatRoom;
  conversationId: string | null;
  /** `chats.list` has answered. */
  known: boolean;
  failed: boolean;
  back: string;
}) {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const chatCopyHere = chatCopy(rawLocale);

  const { t: tMobile } = useMobileT();
  const navigation = useAppNavigation();
  const qc = useQueryClient();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const agent = useTheAgentHere();
  // The room's hand-overs to T3 Code: a job that starts to need the person, is done or failed says so while the app
  // is open.
  useJobToasts(useHandoffs(slug, conversationId));
  const threaded = useMemo(
    () => ({
      onThreadStarted: (rootId: string) => navigation.navigate('Thread', { messageId: rootId, back }),
    }),
    [navigation, back],
  );
  // New chat opens the new chat as a page of its own. With two pages Chat's is the right page while nothing is open
  // there, so the button brings that back instead.
  const role = usePaneRole();
  const resting = useContext(RestingPageContext);
  const beside = useBeside();
  const show = room === 'chat' && role === 'list' ? resting?.show : undefined;
  const newChat = useMemo(
    () => ({
      label: newChatTitle(room, rawLocale),
      selected: !!show && beside === null,
      onPress: show ?? (() => navigation.navigate('NewChat', { room })),
    }),
    [room, show, beside, navigation, rawLocale],
  );
  if (!conversationId) {
    if (failed && !known)
      return (
        <ErrorState
          text={room === 'chat' ? chatCopyHere.failed : chatCopyHere.feedbackFailed}
          onRetry={() => void qc.invalidateQueries({ queryKey: queryKeys.scope('chats.list') })}
        />
      );
    if (!known)
      return <SkeletonRows count={6} avatarSize={24} lines={1} label={tMobile('screens.loading-messages')} />;
  }
  const welcome =
    agent && room === 'chat' ? (
      <DustyGreeting text={words.chatEmpty} />
    ) : (
      <RoomEmpty
        avatar={
          agent ? <WhombatAvatar size={44} label={agent.name} /> : <WhombatAvatar size={44} silhouette />
        }
        text={room === 'chat' ? words.chatEmpty : chatWordsHere.feedbackEmpty}
      />
    );
  return (
    <ChatView
      conversationId={conversationId}
      authors
      placeholder={words.chatPlaceholder}
      backLabel={back}
      ownRoom
      threaded={threaded}
      chatRoom={room}
      inbox={
        conversationId ? (
          <ChatInbox
            room={room}
            conversationId={conversationId}
            back={back}
            welcome={welcome}
            newChat={newChat}
          />
        ) : (
          welcome
        )
      }
    />
  );
}

/** What a room's new chat is called: its button for a screen reader, and its page's title. */
function newChatTitle(room: ChatRoom, locale?: string | null): string {
  const words = chatWords(locale);
  return room === 'chat' ? words.newChat : words.newThread;
}

/** The new chat as a page of its own: what a list's New chat button opens (`whombat` route `NewChat`). */
export function NewChatScreen({ route }: { route: { params?: { room?: ChatRoom; channel?: string } } }) {
  const channel = route.params?.channel;
  if (channel) return <ChannelNewThreadPage conversationId={channel} />;
  return <NewChatPage room={route.params?.room === 'feedback' ? 'feedback' : 'chat'} pushed />;
}

/**
 * A channel's new thread (members-channels.md): the channel's box alone, with the cursor in it, the hint of
 * when the assistant answers under it and `@` listing the people; what is sent opens as its thread in its place.
 */
function ChannelNewThreadPage({ conversationId }: { conversationId: string }) {
  const { t: tMobile } = useMobileT();
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const navigation = useAppNavigation();
  const { slug } = useBurrowBase();
  const role = useRole();
  const agent = useTheAgentHere();
  const channel = useChannels(slug).data?.channels.find((c) => c.id === conversationId) ?? null;
  const back = channel ? channelLabel(channel.name, rawLocale) : chatWordsHere.chat;
  const threaded = useMemo(
    () => ({
      onThreadStarted: (rootId: string) =>
        navigation.dispatch(StackActions.replace('Thread', { messageId: rootId, back })),
    }),
    [navigation, back],
  );
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'ChatRoom' });
  return (
    <Screen>
      <ChatHeader onBack={goBack} backLabel={back} title={chatWordsHere.newThread} subtitle={back} />
      <ChatView
        conversationId={conversationId}
        authors
        placeholder={channel ? tMobile('channel.placeholder', { name: channel.name }) : chatWordsHere.reply}
        backLabel={back}
        threaded={threaded}
        channel
        fresh
        focusKey={1}
        composerNote={
          channel
            ? channelHint(
                { listens: channel.assistantListens, access: role.access, assistant: agent?.name ?? '' },
                rawLocale,
              )
            : null
        }
        renderEmpty={() => (
          <RoomEmpty avatar={<WhombatAvatar size={44} silhouette />} text={tMobile('channel.empty')} />
        )}
      />
    </Screen>
  );
}

/**
 * A room's new chat: only its box (what answers, files, voice typing, the kept draft) under one line of welcome, so
 * what is sent starts a thread, which opens in its place. `pushed`: a page the New chat button opened, with a way back
 * and the cursor in the box from the start; Back from the thread it becomes goes to the list. Otherwise it is the
 * right page beside Chat while nothing is open there (AP-6301), which Chat's New chat brings back and wakes.
 */
export function NewChatPage({ room = 'chat', pushed = false }: { room?: ChatRoom; pushed?: boolean }) {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const chatCopyHere = chatCopy(rawLocale);

  const navigation = useAppNavigation();
  const { slug } = useBurrowBase();
  const rooms = useChatRooms(slug);
  const words = useAgentWords();
  const agent = useTheAgentHere();
  const qc = useQueryClient();
  const resting = useContext(RestingPageContext);
  // The button that hides Chat's list starts the header (it is there whenever this page is beside Chat).
  const toggles = useContext(ListToggleContext) !== null;
  const waking = resting?.waking ?? false;
  const woke = resting?.woke;
  const [focusKey, setFocusKey] = useState(pushed ? 1 : 0);
  useEffect(() => {
    if (pushed || !waking) return;
    setFocusKey((k) => k + 1);
    woke?.();
  }, [pushed, waking, woke]);
  const back = room === 'chat' ? chatWordsHere.chat : chatWordsHere.feedback;
  const threaded = useMemo(
    () => ({
      onThreadStarted: (rootId: string) => {
        const thread = { messageId: rootId, back };
        // The page it was written on becomes the thread, so Back goes to the list.
        if (pushed) navigation.dispatch(StackActions.replace('Thread', thread));
        else navigation.navigate('Thread', thread);
      },
    }),
    [navigation, back, pushed],
  );
  const goBack = () =>
    navigation.canGoBack()
      ? navigation.goBack()
      : room === 'chat'
        ? navigation.navigate('Tabs', { screen: 'ChatRoom' })
        : navigation.navigate('Feedback');
  const conversationId = (room === 'chat' ? rooms.chat : rooms.feedback)?.id ?? null;
  return (
    <Screen>
      {pushed ? (
        <ChatHeader onBack={goBack} backLabel={back} title={newChatTitle(room, rawLocale)} />
      ) : (
        <LinedHeader
          minHeight={ROOM_HEADER_HEIGHT}
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingVertical: 6,
            paddingLeft: toggles ? 10 : LARGE_TITLE_LEFT,
            paddingRight: LARGE_TITLE_LEFT,
          }}
        >
          <ListToggleButton />
          <Text size={16} weight={600} numberOfLines={1} accessibilityRole="header">
            {newChatTitle(room, rawLocale)}
          </Text>
        </LinedHeader>
      )}
      {!conversationId && rooms.error && !rooms.known ? (
        <ErrorState
          text={room === 'chat' ? chatCopyHere.failed : chatCopyHere.feedbackFailed}
          onRetry={() => void qc.invalidateQueries({ queryKey: queryKeys.scope('chats.list') })}
        />
      ) : (
        <ChatView
          conversationId={conversationId}
          authors
          placeholder={words.chatPlaceholder}
          backLabel={back}
          ownRoom
          threaded={threaded}
          chatRoom={room}
          fresh
          focusKey={focusKey}
          renderEmpty={() =>
            agent ? (
              <DustyGreeting text={words.chatEmpty} />
            ) : (
              <RoomEmpty avatar={<WhombatAvatar size={44} silhouette />} text={words.chatEmpty} />
            )
          }
        />
      )}
    </Screen>
  );
}

/** Dusty's height in an empty chat where there is room, the least he is drawn at, and what the line under him needs. */
const GREETING_FIGURE = 230;
const GREETING_FIGURE_MIN = 120;
const GREETING_LINE_ROOM = 110;

/**
 * An empty chat (painted-dusty.md): Dusty standing, in the pose of the device's hour, above the line that says what
 * the box is for. He gets smaller when the keyboard or a small screen leaves less room and steps aside when there is
 * too little, so the line and the box always show.
 */
function DustyGreeting({ text }: { text: string }) {
  const theme = useTheme();
  // Read when the chat opens: the pose doesn't change while someone looks at it.
  const [pose] = useState(() => figurePoseAt(new Date().getHours()));
  const [room, setRoom] = useState(0);
  const height = Math.min(GREETING_FIGURE, Math.floor(room - GREETING_LINE_ROOM));
  return (
    <View
      onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
      style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 28 }}
    >
      {height >= GREETING_FIGURE_MIN ? <DustyFigure pose={pose} height={height} /> : null}
      <Text size={15} lh={1.5} color={theme.colors.ink2} style={{ maxWidth: 320, textAlign: 'center' }}>
        {text}
      </Text>
    </View>
  );
}

/** An empty room: the agent's face and one line, in the middle. */
function RoomEmpty({ avatar, text }: { avatar: ReactNode; text: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 28 }}>
      {avatar}
      <QuietText>{text}</QuietText>
    </View>
  );
}

/**
 * Feedback's header (above Chat): the back button (the chevron or the arrow) back to Chat, then the room's name
 * (24/700). No hairline: the list's filters under it draw one.
 */
function RoomHeader({ title, back }: { title: string; back: { label: string; onPress: () => void } }) {
  return (
    <View
      style={{
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: HEADER_GAP,
        paddingVertical: 4,
        paddingLeft: 6,
        paddingRight: 10,
      }}
    >
      <ListToggleButton />
      <BackButton label={back.label} onPress={back.onPress} compact />
      <Text
        size={24}
        weight={700}
        numberOfLines={1}
        accessibilityRole="header"
        style={{ flex: 1, minWidth: 56 }}
      >
        {title}
      </Text>
    </View>
  );
}

/** Chat's ⋯ on a narrow page: iOS's own menu on iPhone, a sheet elsewhere. */
function HeaderMore({
  menu,
  onPick,
  onOpen,
}: {
  menu: NativeMenuSpec;
  onPick: (id: string) => void;
  onOpen: () => void;
}) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const face = <Ellipsis size={20} color={theme.colors.ink2} strokeWidth={1.75} />;
  const style = {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  return hasNativeMenu ? (
    <NativeMenu
      spec={menu}
      onPick={onPick}
      trigger="tap"
      label={tMobile('screens2.chat.moreInChat')}
      style={style}
    >
      <View style={style}>{face}</View>
    </NativeMenu>
  ) : (
    <Touchable
      onPress={onOpen}
      feedback="wash"
      ringRadius={22}
      accessibilityLabel={tMobile('screens2.chat.moreInChat')}
      style={style}
    >
      {face}
    </Touchable>
  );
}

/** “Feedback 2”: an outlined 44pt (48dp on Android) button beside Chat's title (ink2), with an unread count. */
function HeaderButton({ label, count = 0, onPress }: { label: string; count?: number; onPress: () => void }) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `${label}, ${tMobile('screens2.chat.unread', { count })}` : label}
      style={{
        minHeight: Platform.OS === 'android' ? 48 : 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
      }}
    >
      <Text size={15.5} color={theme.colors.ink2}>
        {label}
      </Text>
      {count > 0 ? (
        <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <CountBadge count={count} label={tMobile('screens2.chat.unread', { count })} />
        </View>
      ) : null}
    </Touchable>
  );
}
