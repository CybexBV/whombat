/**
 * Chat and Feedback on the phone (Whombat chat-channel.md CHT-01…CHT-03, CHT-22, chat-inbox.md; chat-channel.md
 * AP-2453, chat-inbox-phone.md): the person's private room with the agent, threaded, shown as a mail inbox of its open
 * threads (`ChatInbox`) with one New chat button floating over it. Chat is the first tab; Settled is at the end of the
 * list's filters. Feedback is a screen of its own, opened from Places once the room exists, with the same list. The rooms
 * (`useChatRooms`), the threads and the words are shared with the web. Each person has only these rooms with the agent
 * (Whombat one-agent.md OA-04; app one-agent.md AP-4980).
 *
 * Once the Whombat has a channel (members-channels.md) Chat opens on the list of its rooms — Private, the channels, New
 * channel — and a room opens over the list in the same tab, with a back to it; a held room has its menu (Mark all as
 * read, Copy link, Notifications, Channel settings). A channel's ⋯ opens its menu: what the viewer hears about it (All,
 * Mentions, Nothing; members-channels.md MC-46) and, for the owner and admins, its settings. Without a channel Chat
 * opens straight into Private; the owner and admins make channels in Settings → People (and, once there is one, from
 * the list's last row).
 *
 * A new thread starts in the new chat (`NewChatPage`): the room's box alone, with the cursor in it, and what is sent
 * opens as its thread. The button opens it as a page of its own (`NewChatScreen`); with two pages Chat's new chat is
 * the right page while nothing is open there (iphone-duo.md AP-6301), and the button brings it back.
 *
 * While the app is open, a job the agent handed to T3 Code from one of the room's threads says in a toast when it starts
 * to need the person, is done or failed (`useJobToasts`).
 */

import { type RouteProp, StackActions, useFocusEffect, useRoute } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { figurePoseAt } from '@whombat/avatars/figures';
import { channelLabel, chatWords, membersWords } from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import {
  useChannelNotifyChoice,
  useChannelPeople,
  useChannels,
  useChatRooms,
  useHandoffs,
} from '@whombat/client/react';
import { channelGroupWords, unifiedWords } from '@whombat/client/unified';
import type { Channel, ChatRoom } from '@whombat/core';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BackHandler, View } from 'react-native';
import { type ChatBox, ChatDestination, useChatBox } from '../all/ChatDestination';
import { ChannelButton, ChatNavigation } from '../all/ChatNavigation';
import { useAllWhombats } from '../all/host';
import type { PrivateChat } from '../all/model';
import { usePrivateChatSelection } from '../all/privateChat';
import { WhoAnswers } from '../all/WhoAnswers';
import { WhombatAvatar } from '../avatars/Avatars';
import { DustyFigure } from '../avatars/DustyFigure';
import { useBurrowBase } from '../data/BurrowProvider';
import { channelPeopleCount } from '../data/channelAccess';
import { chatCopy } from '../data/chatRoom';
import { HEADER_GAP } from '../data/headerFit';
import { ownerNameOf } from '../data/memberApp';
import { copiedText } from '../data/messageActions';
import { useIsOwner, useManagesChannels, useRole } from '../data/role';
import {
  channelHint,
  chatPlace,
  listsRooms,
  PRIVATE_ROOM,
  parseRoomPick,
  type RoomEntry,
  roomEntries,
  roomLinkPath,
  roomMenu,
} from '../data/rooms';
import { useAgentWords, useTheAgentHere } from '../data/useAgent';
import { useMarkRoomRead } from '../data/useMarkRoomRead';
import { useWebUrl } from '../data/useWebUrl';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { ListToggleContext, RestingPageContext, useBeside, usePaneRole } from '../navigation/panes';
import type { RootStackParamList, TabParamList } from '../navigation/routes';
import { useTabPressedAgain } from '../navigation/tabAgain';
import { useShowsConversation } from '../navigation/ViewingReport';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import {
  BackButton,
  ChatHeader,
  LARGE_TITLE_LEFT,
  LinedHeader,
  ListToggleButton,
  ROOM_HEADER_HEIGHT,
  Screen,
  useScreenReach,
} from '../ui/headers';
import { Ellipsis, Lock, Plus } from '../ui/icons';
import { useJobToasts } from '../ui/job';
import { Button, ErrorState, QuietText, SkeletonRows } from '../ui/primitives';
import { RoomList } from '../ui/roomList';
import { SlideOver } from '../ui/slideOver';
import { Touchable } from '../ui/Touchable';
import { TabTop } from '../ui/topRow';
import { WhombatMark } from '../ui/WhombatMark';
import { ChannelMenuSheet, ChannelSettingsSheet, NewChannelSheet } from './ChannelSheets';
import { ChatInbox } from './ChatInbox';
import { ChatView } from './ChatView';

/**
 * The Chat tab; Files is one of Places (phone-shell-final.md), what needs the person the Inbox tab's alone. On a
 * Whombat that takes members (members-channels.md), once there is a channel, Chat opens on the list of its rooms
 * (`RoomList`): the owner's own Chat as Private first, then the channels, then New channel for the owner and admins; a
 * member has only the channels they were given. A room opens in the same tab, in the same room body as Chat, under a
 * header whose back goes to the list (so do Android's back and pressing the Chat tab again); a channel has its topic
 * and how many people see it under that, and for the owner and admins a button to its settings. A link to a room opens
 * it directly. Without a channel Chat opens straight into the owner's chat; channels are made in Settings → People.
 */
export function ChatRoomScreen({ allList }: { allList?: ReactNode }) {
  const box = useChatBox();
  const { t: tMobile } = useMobileT();
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const navigation = useAppNavigation();
  const { slug, mode } = useBurrowBase();
  const role = useRole();
  const owner = role.role === 'owner';
  const manages = useManagesChannels();
  const { selected, pending, verified } = usePrivateChatSelection();
  const rooms = useChatRooms(owner && (!allList || verified) ? slug : null);
  const channelsRead = useChannels(slug);
  const channels = allList && channelsRead.error ? null : (channelsRead.data?.channels ?? null);
  const people = useChannelPeople(channels ? slug : null).data?.people;
  const entries = useMemo(
    () =>
      roomEntries({
        role: role.role,
        admin: role.admin,
        privateUnread: rooms.chat?.unread ?? 0,
        channels,
        locale: rawLocale,
      }),
    [role.role, role.admin, rooms.chat?.unread, channels, rawLocale],
  );
  // Keep the room in the tab's state. Restoring it still requires a match in the viewer's own rooms.
  const route = useRoute<RouteProp<TabParamList, 'ChatRoom'>>();
  const setChosen = useCallback(
    (room: string | null) => {
      navigation.setParams({ room: room ?? undefined } as never);
    },
    [navigation],
  );
  const chosen = route.params?.room ?? null;
  const all = useAllWhombats();
  const choice = selected ?? pending;
  const privateChat = chosen ? null : choice;
  const beside = useBeside();
  useLayoutEffect(() => {
    // A shared row changes the tab's room in place. Close the old Private detail, keeping a link's own thread.
    if (!choice || !chosen) return;
    all?.forgetPrivateChat(choice);
    if (!beside || chosen === PRIVATE_ROOM) return;
    if ((beside.params as { channel?: string } | undefined)?.channel !== chosen)
      navigation.dispatch(StackActions.popToTop());
  }, [all, choice, chosen, beside, navigation]);
  const place = chatPlace(entries, chosen);
  // A stale or inaccessible channel must never fall through to Private in All Whombats.
  const open = place.kind === 'room' && (!allList || place.room.kind === 'channel') ? place.room : null;
  const listed = !!allList || listsRooms(entries);
  const missing = !!allList && !!chosen && chosen !== PRIVATE_ROOM && !open;
  // Over the list a room has a way back to it: the header's back, Android's back and the Chat tab pressed again.
  const inRoom = listed && (open !== null || missing);
  const toList = useCallback(() => {
    if (privateChat) return all?.selectPrivateChat(null);
    // The channel's Back button can be pressed with one of its threads still open on the right.
    if (allList && inRoom && beside) navigation.dispatch(StackActions.popToTop());
    setChosen(null);
  }, [all, privateChat, allList, inRoom, beside, navigation, setChosen]);
  useFocusEffect(
    useCallback(() => {
      if (!inRoom && !privateChat) return undefined;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        toList();
        return true;
      });
      return () => sub.remove();
    }, [inRoom, privateChat, toList]),
  );
  useTabPressedAgain('ChatRoom', toList);
  const channel = open?.kind === 'channel' ? open.channel : null;
  const [making, setMaking] = useState(false);
  // The channel whose settings are open, read from the list each time so a change shows as soon as the box has it.
  const [settingUpId, setSettingUp] = useState<string | null>(null);
  const settingUp = channels?.find((c) => c.id === settingUpId) ?? null;
  // A channel's menu, everyone's: what they hear about it, and its settings for the owner and admins.
  const notifyChoice = useChannelNotifyChoice();
  const [menuId, setMenuId] = useState<string | null>(null);
  const menuChannel = channels?.find((c) => c.id === menuId) ?? null;
  // A room's menu: Copy link where the Whombat has a web address (not in the demo world).
  const webUrl = useWebUrl();
  const canLink = mode !== 'fixtures' && webUrl('/') !== null;
  const markRead = useMarkRoomRead(rawLocale);
  const menuOf = useCallback(
    (room: RoomEntry) => roomMenu(room, { manages, canLink, notify: notifyChoice }, rawLocale),
    [manages, canLink, notifyChoice, rawLocale],
  );
  const pickInMenu = (room: RoomEntry, id: string) => {
    if (room.kind === 'new') return;
    switch (parseRoomPick(id)) {
      case 'read': {
        const conversationId = room.kind === 'channel' ? room.channel.id : rooms.chat?.id;
        if (conversationId) markRead({ conversationId, channel: room.kind === 'channel' });
        return;
      }
      case 'link': {
        const url = webUrl(roomLinkPath(room, slug));
        if (url) void copyToClipboard(url, copiedText(rawLocale).link, rawLocale);
        return;
      }
      case 'notify':
        if (room.kind === 'channel') setMenuId(room.channel.id);
        return;
      case 'settings':
        if (room.kind === 'channel') setSettingUp(room.channel.id);
        return;
      case null:
        return;
    }
  };
  const pick = (room: RoomEntry) => {
    if (room.kind === 'new') setMaking(true);
    else setChosen(room.key);
  };
  // The ⋯ beside a channel's name: its menu where the Whombat lets each person choose what they hear, else (an older
  // Whombat) the settings straight away, the owner's and admins' only.
  const settingsButton = !channel ? null : notifyChoice ? (
    <ChannelSettingsButton label={tMobile('channel.menu')} onPress={() => setMenuId(channel.id)} />
  ) : manages ? (
    <ChannelSettingsButton label={tMobile('channel.settings')} onPress={() => setSettingUp(channel.id)} />
  ) : null;
  // The owner's chat: while the channels are first read, a moment, so Chat doesn't show it and then the list.
  const firstRead = owner && channels === null && channelsRead.isLoading;
  // The room open here, for the Whombat's pushes: a channel, or Private (the owner's Chat); the list is none.
  useShowsConversation(
    firstRead || (open === null && (!privateChat || !verified))
      ? null
      : channel
        ? channel.id
        : (rooms.chat?.id ?? null),
    channel ? 'channel' : 'room',
  );
  const reach = useScreenReach();
  const roomPage = missing ? (
    <>
      <RoomHeader
        title={chatWordsHere.chat}
        box={box}
        back={{ label: chatWordsHere.chat, onPress: toList }}
        right={<ChannelButton />}
      />
      {channelsRead.error ? (
        <ErrorState text={tMobile('rooms.failed')} onRetry={() => void channelsRead.refetch()} />
      ) : channels ? (
        <ErrorState text={tMobile('channel.gone')} />
      ) : (
        <SkeletonRows count={4} lines={2} label={tMobile('screens.loading-the-threads')} />
      )}
    </>
  ) : open === null ? null : (
    <>
      {listed ? (
        <RoomHeader
          title={open.label}
          box={box}
          back={{ label: chatWordsHere.chat, onPress: toList }}
          right={
            <>
              {allList ? <ChannelButton /> : null}
              {settingsButton}
            </>
          }
        />
      ) : null}
      {channel ? (
        <ChannelHead channel={channel} people={channelPeopleCount(channel, people)} locked={manages} />
      ) : null}
      {channel ? (
        <ChannelBody key={channel.id} channel={channel} />
      ) : (
        <RoomBody
          room="chat"
          conversationId={rooms.chat?.id ?? null}
          known={rooms.known}
          failed={!!rooms.error}
          back={listed ? open.label : chatWordsHere.chat}
        />
      )}
    </>
  );
  const contents = (
    <>
      {listed ? (
        // With a channel, a room slides in over the list as a pushed page does, and goes back the same way.
        <SlideOver
          under={
            allList ?? (
              <>
                <TabTop title={chatWordsHere.chat} lined />
                <RoomList rooms={entries} onOpen={pick} menuOf={menuOf} onPick={pickInMenu} />
              </>
            )
          }
          over={inRoom ? roomPage : null}
          overKey={inRoom ? chosen : null}
          onBack={toList}
          reach={reach}
        />
      ) : (
        <>
          <TabTop title={chatWordsHere.chat} lined={false} />
          {firstRead ? (
            <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />
          ) : open !== null ? (
            roomPage
          ) : channelsRead.error ? (
            <ErrorState text={tMobile('rooms.failed')} onRetry={() => void channelsRead.refetch()} />
          ) : !channels ? (
            <SkeletonRows count={6} lines={2} label={tMobile('screens.loading-the-threads')} />
          ) : (
            <RoomEmpty
              avatar={<WhombatAvatar size={44} silhouette />}
              text={
                manages
                  ? tMobile('rooms.noChannelsAdmin')
                  : tMobile('rooms.noChannels', { owner: ownerNameOf(people) ?? '…' })
              }
              action={
                manages ? (
                  <Button
                    label={tMobile('rooms.newChannel')}
                    icon={Plus}
                    variant="secondary"
                    onPress={() => setMaking(true)}
                  />
                ) : null
              }
            />
          )}
        </>
      )}
      {manages ? (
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
      <ChannelMenuSheet
        channel={menuChannel}
        notify={notifyChoice}
        onClose={() => setMenuId(null)}
        onSettings={manages ? setSettingUp : null}
      />
      {manages ? (
        <ChannelSettingsSheet
          channel={settingUp}
          onClose={() => setSettingUp(null)}
          onArchived={() => {
            setSettingUp(null);
            setChosen(null);
          }}
        />
      ) : null}
    </>
  );
  return (
    <Screen>
      {allList ? (
        <ChatNavigation box={box} channel={inRoom ? chosen : null}>
          {contents}
        </ChatNavigation>
      ) : (
        contents
      )}
    </Screen>
  );
}

/**
 * Under a channel's header: its topic (two lines at most) and how many people see it, quiet, with the hairline the
 * list's filters would draw; for the owner and admins a lock before the count when only the people picked see it.
 */
function ChannelHead({ channel, people, locked }: { channel: Channel; people: number; locked: boolean }) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const count = people > 0 ? tMobile('channel.people', { count: people }) : null;
  const { rawLocale } = useI18n();
  const lock = locked && channel.visibility === 'picked';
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
        <View
          accessible
          accessibilityLabel={lock ? `${count}, ${membersWords(rawLocale).onlyPicked}` : count}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 1 }}
        >
          {lock ? <Lock size={12} color={theme.colors.mut} strokeWidth={1.9} /> : null}
          <Text size={12} mono color={theme.colors.mut}>
            {count}
          </Text>
        </View>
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
      onThreadStarted: (rootId: string) =>
        navigation.navigate('Thread', { messageId: rootId, back, channel: channel.id }),
    }),
    [navigation, back, channel.id],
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

/** A channel's menu (or, on an older Whombat, the owner's and admins' settings): a 44dp ⋯ beside the title. */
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

/** The Feedback room, one of Places; its back names where it was opened from (Chat when nothing says). */
export function FeedbackScreen() {
  return useIsOwner() ? <OwnerFeedbackScreen /> : <UnavailableRoom />;
}

/** A saved or linked private room can't be opened by a member. Keep a way back without asking for it. */
function UnavailableRoom() {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const box = useChatBox();
  return (
    <Screen>
      <RoomHeader
        title={chatWords(rawLocale).chat}
        box={box}
        back={{
          label: t('screens2.common.back'),
          onPress: () =>
            navigation.canGoBack()
              ? navigation.goBack()
              : navigation.navigate('Tabs', { screen: 'ChatRoom' }),
        }}
      />
      <ErrorState text={t('data.messages.notInConversation')} />
    </Screen>
  );
}

function OwnerFeedbackScreen() {
  const box = useChatBox();
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const navigation = useAppNavigation();
  const from = useRoute<RouteProp<RootStackParamList, 'Feedback'>>().params?.back;
  const { slug } = useBurrowBase();
  const rooms = useChatRooms(slug);
  useShowsConversation(rooms.feedback?.id ?? null, 'room');
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'ChatRoom' });
  return (
    <Screen>
      <RoomHeader
        title={chatWordsHere.feedback}
        box={box}
        back={{ label: from ?? chatWordsHere.chat, onPress: goBack }}
      />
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
export function NewChatScreen({ route }: { route: { params?: RootStackParamList['NewChat'] } }) {
  // Capture the choice once on Back from an alert. A later selection cannot take over a restored draft.
  const all = useAllWhombats();
  const [restored] = useState(all?.privateChat ?? undefined);
  const choice = route.params?.privateChat;
  if (choice === 'restore' && !restored) return <UnavailableRoom />;
  const channel = route.params?.channel;
  if (channel) return <ChannelNewThreadPage conversationId={channel} />;
  return (
    <NewChatPage
      room={route.params?.room === 'feedback' ? 'feedback' : 'chat'}
      privateChat={choice === 'restore' ? restored : choice}
      pushed
    />
  );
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
  const box = useChatBox();
  const read = useChannels(slug);
  const channel = read.error ? null : read.data?.channels.find((c) => c.id === conversationId && !c.archived);
  const back = channel ? channelLabel(channel.name, rawLocale) : chatWordsHere.chat;
  const threaded = useMemo(
    () => ({
      onThreadStarted: (rootId: string) =>
        navigation.dispatch(
          StackActions.replace('Thread', { messageId: rootId, back, channel: conversationId }),
        ),
    }),
    [navigation, back, conversationId],
  );
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'ChatRoom' });
  return (
    <Screen>
      <ChatHeader onBack={goBack} backLabel={back} title={chatWordsHere.newThread} subtitle={back} />
      {!channel ? (
        read.error ? (
          <ErrorState text={tMobile('rooms.failed')} onRetry={() => void read.refetch()} />
        ) : read.data ? (
          <ErrorState text={tMobile('channel.gone')} />
        ) : (
          <SkeletonRows count={3} lines={1} label={tMobile('screens.loading-the-threads')} />
        )
      ) : (
        <ChatView
          conversationId={channel.id}
          authors
          placeholder={
            box
              ? channelGroupWords(rawLocale).messageIn(channel.name, box.name)
              : tMobile('channel.placeholder', { name: channel.name })
          }
          composerTop={box ? () => <ChatDestination box={box} channel={channel.name} /> : null}
          destination={box?.name}
          backLabel={back}
          threaded={threaded}
          channel
          fresh
          focusKey={1}
          composerNote={channelHint(
            { listens: channel.assistantListens, access: role.access, assistant: agent?.name ?? '' },
            rawLocale,
          )}
          renderEmpty={() => (
            <RoomEmpty avatar={<WhombatAvatar size={44} silhouette />} text={tMobile('channel.empty')} />
          )}
        />
      )}
    </Screen>
  );
}

/**
 * A room's new chat: only its box (what answers, files, voice typing, the kept draft) under one line of welcome, so
 * what is sent starts a thread, which opens in its place. `pushed`: a page the New chat button opened, with a way back
 * and the cursor in the box from the start; Back from the thread it becomes goes to the list. Otherwise it is the
 * right page beside Chat while nothing is open there (AP-6301), which Chat's New chat brings back and wakes.
 */
interface NewChatProps {
  room?: ChatRoom;
  pushed?: boolean;
  privateChat?: PrivateChat | undefined;
}

export function NewChatPage(props: NewChatProps) {
  // The wide layout also mounts this page beside a member's channel list.
  if (!useIsOwner()) return props.pushed ? <UnavailableRoom /> : null;
  return <OwnerNewChatPage {...props} />;
}

function OwnerNewChatPage({ room = 'chat', pushed = false, privateChat }: NewChatProps) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const chatWordsHere = chatWords(rawLocale);
  const chatCopyHere = chatCopy(rawLocale);

  const navigation = useAppNavigation();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const agent = useTheAgentHere();
  const qc = useQueryClient();
  // All Whombats: the person chooses who answers over the box; words typed for another Whombat's assistant came along.
  const all = useAllWhombats();
  const managed = useManaged();
  const box = useChatBox();
  const { selected, pending, verified } = usePrivateChatSelection();
  const waiting = all?.on && room === 'chat' && !verified;
  const rooms = useChatRooms(waiting ? null : slug);
  const allChat = all?.on === true && room === 'chat' && !all.privateChat && !privateChat;
  const [carried] = useState(() =>
    allChat && pushed && managed ? (all?.takeDraft(managed.applianceId, managed.cacheScope) ?? null) : null,
  );
  // The composer remounts after a reconnect. Never overwrite later edits with the originally carried words.
  const toFill = useRef(carried);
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
  // A scoped page may still be on the stack when access changes. Never turn it into a picker for another box.
  const choice = selected ?? pending;
  if ((privateChat && privateChat !== choice) || (room === 'chat' && all?.privateChat && !choice))
    return pushed ? <UnavailableRoom /> : null;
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
      {waiting ? (
        <SkeletonRows count={6} avatarSize={24} lines={1} label={t('screens.loading-messages')} />
      ) : !conversationId && rooms.error && !rooms.known ? (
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
          destination={box?.name}
          composerTop={
            allChat
              ? (typed) => <WhoAnswers typed={typed} />
              : box
                ? () => (
                    <ChatDestination
                      box={box}
                      assistant={room === 'chat' && selected ? words.Name : undefined}
                    />
                  )
                : null
          }
          renderEmpty={(fill) => (
            <>
              {allChat && carried ? <FillOnce text={toFill} fill={fill} /> : null}
              {agent ? (
                <DustyGreeting
                  text={allChat ? unifiedWords(rawLocale).switcher.newChatHint : words.chatEmpty}
                />
              ) : (
                <RoomEmpty avatar={<WhombatAvatar size={44} silhouette />} text={words.chatEmpty} />
              )}
            </>
          )}
        />
      )}
    </Screen>
  );
}

/** Puts words carried from another Whombat's new chat into the box, once. */
function FillOnce({ text, fill }: { text: RefObject<string | null>; fill: (text: string) => void }) {
  useEffect(() => {
    if (!text.current) return;
    fill(text.current);
    text.current = null;
  }, [text, fill]);
  return null;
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
function RoomEmpty({ avatar, text, action }: { avatar: ReactNode; text: string; action?: ReactNode }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 28 }}>
      {avatar}
      <QuietText>{text}</QuietText>
      {action}
    </View>
  );
}

/**
 * A room's header, Feedback's and a room opened from Chat's list: the back button (the chevron or the arrow) back to
 * where it was opened from, then the room's name (24/700), and `right` at the end (a channel's ⋯). No hairline: the
 * list's filters under it draw one.
 */
function RoomHeader({
  title,
  back,
  right,
  box,
}: {
  title: string;
  box?: ChatBox | null;
  back: { label: string; onPress: () => void };
  right?: ReactNode;
}) {
  const theme = useTheme();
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
      {box ? <WhombatMark device={box.device} name={box.name} accent={box.accent} size={32} /> : null}
      <View style={{ flex: 1, minWidth: 56 }}>
        <Text size={box ? 19 : 24} weight={700} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {box ? (
          <Text size={13} color={theme.colors.mut} numberOfLines={1}>
            {box.name}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  );
}
