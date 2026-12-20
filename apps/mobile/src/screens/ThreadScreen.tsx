/**
 * A thread (not mocked on mobile): its root and replies in the conversation's bubbles, answered in the thread; “N
 * replies” under a root in a branch room lands here. The header says where it is (“feat/invoice-pdf”) and what about. A
 * link to a reply opens it at that reply (`anchor`, MX-03).
 *
 * A thread in Chat or Feedback (Whombat chat-channel.md CHT-02, CHT-22; chat-channel.md AP-2453) is the Chat channel
 * mockup's screen: “‹ Chat” and what the thread is about (its chip) in the header, “Reply…” in the composer. In Chat its
 * reply box has the “what answers” button for the thread, and the replies say what answered them (chat-runtime.md
 * AP-2715…AP-2728). Its header has ✓ Settle after the chip, which puts the thread away and goes back to the room, unless
 * the agent works on it or it waits for the person's answer; a settled thread says so under the header with Open again,
 * and “A reply opens it again.” under the reply box (chat-settle.md AP-6150, AP-6154, AP-6157).
 *
 * A thread whose work the agent handed to T3 Code shows that job (docs/app/decisions/job-view.md): the stage track
 * folded under the header, and at the thread's end the job's parts (the receipt, a question's options, the plan, the
 * changes, the checks, the field that steers it). An ended job keeps its receipt while the Whombat still lists it.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  agentWords,
  channelLabel,
  chatWords,
  jobPartsAfter,
  roomOfConversation,
  rootTitle,
} from '@whombat/client';
import {
  useChannels,
  useChannelThreads,
  useChatRooms,
  useChatThreads,
  useConversation,
  useHandoffs,
  useThread,
  useTyping,
} from '@whombat/client/react';
import { channelGroupWords, replyOnPlaceholder } from '@whombat/client/unified';
import { type ChatSubject, threadName } from '@whombat/core';
import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { type ChatBox, ChatDestination, useChatBox } from '../all/ChatDestination';
import { useBurrowBase, useNow } from '../data/BurrowProvider';
import { jobParts, threadJob } from '../data/job';
import { conversationLoadError, threadHeader } from '../data/messages';
import { useManagesChannels, useRole } from '../data/role';
import { channelHint } from '../data/rooms';
import { threadQuery } from '../data/threadPages';
import { settleCopy, settledWhen, settleOffer } from '../data/threadSettle';
import { useTheAgentHere } from '../data/useAgent';
import { useChannelSettle } from '../data/useChannelSettle';
import { useThreadPlaceholder } from '../data/useThreadOpening';
import { useSettleThread } from '../data/useThreadSettle';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import type { RootStackParamList } from '../navigation/routes';
import { useShowsConversation } from '../navigation/ViewingReport';
import { Text } from '../theme/Text';
import {
  BackButton,
  ChatHeader,
  LinedHeader,
  ListToggleButton,
  ROOM_HEADER_HEIGHT,
  Screen,
} from '../ui/headers';
import { JobPanel } from '../ui/job';
import { ErrorState, SkeletonRows } from '../ui/primitives';
import { SubjectChip } from '../ui/subjectChip';
import { SettleButton, SettledThreadLine, ShareThreadButton } from '../ui/threadSettle';
import { WhombatMark } from '../ui/WhombatMark';
import { ChatView } from './ChatView';

type Props = NativeStackScreenProps<RootStackParamList, 'Thread'>;

const HomeSuggestion = lazy(() =>
  import('../ui/HomeSuggestion').then((m) => ({ default: m.HomeSuggestion })),
);

export function ThreadScreen({ route, navigation }: Props) {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const { t: tMobile } = useMobileT();
  const { slug, timeZone, currentBootstrap } = useBurrowBase();
  const now = useNow();
  const { messageId } = route.params;
  // The same page `ChatView` shows (one request): the newest replies where threads are paged (MX-09).
  // Until it is there: the root as the room already has it (`useThreadPlaceholder`), not grey rows.
  const placeholderData = useThreadPlaceholder(slug, messageId);
  const query = useThread({ params: { burrow: slug, messageId }, query: threadQuery() }, { placeholderData });
  const rootId = query.data?.root.id ?? messageId;
  const role = useRole();
  const owner = role.role === 'owner';
  const conversationId = query.data?.conversationId ?? null;
  // A thread of a channel (members-channels.md): shared, settled and read as the channel's.
  const notification = route.key.startsWith('push-');
  const box = useChatBox(notification);
  const manages = useManagesChannels();
  const expected = route.params.channel;
  const channelOnly = !owner || expected !== undefined;
  const rooms = useChatRooms(channelOnly ? null : slug);
  const room = channelOnly ? null : roomOfConversation(rooms, conversationId);
  const ownerRoom =
    !!room || (!channelOnly && currentBootstrap().sidebar.branchRooms.some((r) => r.id === conversationId));
  const roomsReady = channelOnly || rooms.known || !!rooms.error;
  const channelId =
    ownerRoom || (expected !== undefined && expected !== conversationId) ? null : conversationId;
  const activeRead = useChannels(slug);
  const active = activeRead.isSuccess
    ? activeRead.data.channels.find((c) => !c.archived && c.id === channelId)
    : undefined;
  // The normal list omits archived channels. Only the owner and admins can still open their threads.
  const checkArchive = manages && !!channelId && roomsReady && activeRead.isSuccess && !active;
  const archivedRead = useChannels(checkArchive ? slug : null, { archived: true });
  const channelRead = checkArchive ? archivedRead : activeRead;
  const channel =
    checkArchive && archivedRead.isSuccess
      ? archivedRead.data.channels.find((c) => c.archived && c.id === channelId)
      : active;
  // An owner's older task chat can also be absent from the list of rooms. Check its kind on this
  // Whombat before enabling a reply. Older boxes can lack channels entirely, but a failed archive
  // lookup needs a retry on the same box.
  const unknown = !channelOnly && !!channelId && !channel;
  const detail = useConversation(
    unknown && conversationId && roomsReady && (channelRead.isSuccess || activeRead.error)
      ? { params: { burrow: slug, conversationId } }
      : null,
  );
  const needsChannel = channelOnly || (unknown && detail.data?.conversation.kind === 'channel');
  const takenAway = !!conversationId && needsChannel && !channel;
  const checking = unknown && !detail.data;
  const failed = query.error ? query : unknown && detail.error ? detail : null;
  const blocked = checking || takenAway || (!!failed && (!!box || !ownerRoom));
  // The thread open here, for the Whombat's pushes: one in a channel or in the person's own room counts.
  useShowsConversation(blocked ? null : conversationId, channel ? 'channel' : room ? 'room' : 'other');
  // Whether it can settle now: the room's threads (the list Chat already reads) say whether the agent works on it or it
  // waits for the person; a turn going on in it now says the first.
  const chatThreads = useChatThreads(slug, room ?? 'chat', { conversationId, enabled: !!room });
  const channelThreads = useChannelThreads(slug, channel?.id ?? null, { state: 'open' });
  const listed = (channel ? channelThreads.threads : chatThreads.threads).find((t) => t.rootId === rootId);
  const roomLike = !!room || !!channel;
  const { typing } = useTyping(roomLike ? conversationId : null, rootId);
  const settleChat = useSettleThread();
  const settleChannel = useChannelSettle(slug, channel?.id ?? null);
  const settle = (target: { rootId: string; room: typeof room }, settled: boolean) =>
    channel ? settleChannel(target.rootId, settled) : settleChat(target, settled);
  const agent = useTheAgentHere();
  const managed = useManaged();
  const settled = query.data?.root.settled ?? null;
  // Nor while T3 Code still works on what the agent handed it from here (t3code-handoff.md AP-6615).
  const handoffs = useHandoffs(slug, room ? conversationId : null);
  const handedOver = handoffs.some((h) => h.rootId === rootId && h.state !== 'ended');
  const offer = roomLike
    ? settleOffer({
        settled,
        working: !!listed?.working || typing.length > 0,
        waiting: !!listed?.waiting,
        questionOnly: !!listed?.questionOnly,
        // Work handed over from here that the server still counts as going on.
        handedOver: handedOver || !!listed?.handedOver,
      })
    : null;
  const back =
    route.params.back ??
    (channel
      ? channelLabel(channel.name, rawLocale)
      : room === 'feedback'
        ? chatWordsHere.feedback
        : room
          ? chatWordsHere.chat
          : tMobile('screens2.common.back'));
  const goBack = () =>
    navigation.canGoBack()
      ? navigation.goBack()
      : room === 'feedback'
        ? navigation.navigate('Feedback')
        : navigation.navigate('Tabs', roomLike ? { screen: 'ChatRoom' } : undefined);
  // Where it is and what about come with the thread itself.
  const header = threadHeader(query.isPlaceholderData ? undefined : query.data, rawLocale);
  // Whether the thread's first message is on screen: once it scrolls away its question becomes the header's title.
  const [rootInView, setRootInView] = useState(true);
  // The job it handed to T3 Code, ended ones too (their receipt): the track under the header, its parts at the end.
  const jobHandoff = useMemo(() => threadJob(handoffs, messageId), [handoffs, messageId]);
  // An ended job whose result is a message in the thread has no parts: no footer at all, not an empty one.
  const jobPanel = useMemo(
    () =>
      jobHandoff && conversationId && (jobHandoff.state !== 'ended' || jobParts(jobHandoff).length > 0) ? (
        <JobPanel
          slug={slug}
          conversationId={conversationId}
          handoff={jobHandoff}
          agentName={agent?.name ?? agentWords(null, rawLocale).name}
        />
      ) : null,
    [jobHandoff, conversationId, slug, agent?.name, rawLocale],
  );
  const threadWord = tMobile('screens2.thread.thread');
  // Once the chat went on after the job ended, its parts stay where it finished (job-view.md AP-8945).
  const jobPanelAfter = useCallback(
    (rows: readonly { id: string; at: string }[]) =>
      jobHandoff && jobPanel ? jobPartsAfter(jobHandoff, rows) : null,
    [jobHandoff, jobPanel],
  );
  // Settling the open thread goes back to the room (AP-6150); Undo is in the toast there.
  const settleHere = () => {
    settle({ rootId, room }, true);
    goBack();
  };

  if (!query.data || blocked) {
    const failure = failed ? conversationLoadError(failed.error, rawLocale) : null;
    return (
      <Screen>
        <ChatHeader onBack={goBack} backLabel={back} title={header.title} />
        {failure ? (
          <ErrorState
            text={failure.text}
            {...(failure.retry ? { onRetry: () => void failed?.refetch() } : {})}
          />
        ) : (takenAway || checking) && channelRead.error ? (
          <ErrorState text={tMobile('rooms.failed')} onRetry={() => void channelRead.refetch()} />
        ) : takenAway && channelRead.data ? (
          <ErrorState text={tMobile('channel.gone')} />
        ) : (
          <SkeletonRows count={4} avatarSize={24} lines={1} label={tMobile('screens.loading-the-thread')} />
        )}
      </Screen>
    );
  }

  const latest = query.data.replies.at(-1);
  return (
    <Screen>
      {roomLike ? (
        <RoomThreadHeader
          box={box}
          back={back}
          onBack={goBack}
          // Its title where the room's list has one (made by Whombat or given by a person), else its first line.
          question={threadName(listed ?? {}, rootTitle(query.data.root))}
          showQuestion={!rootInView}
          subject={query.data.root.subject ?? null}
          onSettle={offer === 'settle' ? settleHere : null}
          onShare={
            room === 'chat' && managed && !query.data.root.deletedAt
              ? () => navigation.navigate('ShareLink', { rootId: messageId })
              : null
          }
        />
      ) : (
        <ChatHeader onBack={goBack} backLabel={back} title={header.title} subtitle={header.subtitle} />
      )}
      {roomLike && settled ? (
        <SettledThreadLine
          when={settledWhen(settled, now, timeZone, rawLocale)}
          onOpenAgain={() => settle({ rootId, room }, false)}
        />
      ) : null}
      <ChatView
        conversationId={query.data.conversationId}
        threadRootId={messageId}
        authors
        placeholder={
          box && channel
            ? channelGroupWords(rawLocale).replyIn(channel.name, box.name)
            : box && room === 'chat'
              ? replyOnPlaceholder(agent?.name ?? agentWords(null, rawLocale).Name, box.name, rawLocale)
              : roomLike
                ? chatWordsHere.reply
                : tMobile('screens.reply-in-thread')
        }
        composerTop={box ? () => <ChatDestination box={box} channel={channel?.name} /> : null}
        destination={box?.name}
        temporary={notification}
        backLabel={threadWord}
        ownRoom={!!room}
        chatRoom={room}
        channel={!!channel}
        anchor={route.params.anchor ?? null}
        onAnchorDone={() => navigation.setParams({ anchor: undefined })}
        composerNote={
          roomLike && settled
            ? settleCopy(rawLocale).replyOpens
            : channel
              ? channelHint(
                  { listens: channel.assistantListens, access: role.access, assistant: agent?.name ?? '' },
                  rawLocale,
                )
              : null
        }
        onRootInView={roomLike ? setRootInView : undefined}
        footer={
          room === 'chat' &&
          !channel &&
          managed &&
          ((query.data.root.card?.kind === 'pill' && query.data.root.card.homeQuestion) ||
            (latest?.card?.kind === 'pill' && latest.card.homeConnector && latest.authorId === agent?.id)) ? (
            <>
              {jobPanel}
              <Suspense fallback={null}>
                <HomeSuggestion key={query.data.root.id} thread={query.data} />
              </Suspense>
            </>
          ) : (
            jobPanel
          )
        }
        footerAfter={jobPanelAfter}
        skipHandoffId={jobPanel ? (jobHandoff?.id ?? null) : null}
      />
    </Screen>
  );
}

/**
 * A room's thread header (the mockup's phone): the back button at the left (the chevron and the room's name on iPhone,
 * the arrow on Android), the thread's title or question as its title once the first message has scrolled out of view
 * (before that it is read but not drawn; iPhone's back button keeps only its chevron while it shows), the subject's
 * chip at the right, then ✓ Settle where the thread can settle now.
 */
function RoomThreadHeader({
  box,
  back,
  onBack,
  question,
  showQuestion,
  subject,
  onSettle,
  onShare,
}: {
  box: ChatBox | null;
  back: string;
  onBack: () => void;
  /** The thread's title, else its question (its first message's first line); empty without one. */
  question: string;
  /** The first message has scrolled out of view: the question shows as the title. */
  showQuestion: boolean;
  subject: ChatSubject | null;
  onSettle: (() => void) | null;
  /** Share this thread by link (Chat on a box, share-links.md). */
  onShare: (() => void) | null;
}) {
  const { t: tMobile } = useMobileT();
  const shown = showQuestion && !!question;
  return (
    <LinedHeader
      minHeight={ROOM_HEADER_HEIGHT}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 6,
        paddingLeft: Platform.OS === 'ios' ? 10 : 4,
        paddingRight: 20,
      }}
    >
      <ListToggleButton />
      <BackButton label={back} onPress={onBack} compact={shown || !!box} />
      {box ? <WhombatMark device={box.device} name={box.name} accent={box.accent} size={22} /> : null}
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={[box?.name, question || tMobile('screens2.thread.thread')]
          .filter(Boolean)
          .join(', ')}
        style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
      >
        {box ? (
          <Text size={shown ? 12 : 15} weight={600} numberOfLines={1}>
            {box.name}
          </Text>
        ) : null}
        {shown || !box ? (
          <Text size={16} weight={600} numberOfLines={1} style={{ opacity: shown ? 1 : 0 }}>
            {question}
          </Text>
        ) : null}
      </View>
      {subject ? (
        <SubjectChip
          subject={subject}
          style={{ alignSelf: 'center', maxWidth: shown ? '32%' : onSettle ? '40%' : '55%' }}
        />
      ) : null}
      {onShare ? <ShareThreadButton onPress={onShare} /> : null}
      {onSettle ? <SettleButton onPress={onSettle} /> : null}
    </LinedHeader>
  );
}
