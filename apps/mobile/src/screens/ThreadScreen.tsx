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
 * changes, the checks, the field that steers it). An ended job keeps its receipt while the Whombat still lists it. A
 * software project Whombat runs from the thread is pinned under the header instead (`ProjectWorkBar`), so the chat with
 * the assistant goes on with nothing between its last message and the reply box.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  agentWords,
  channelLabel,
  chatWords,
  jobPartsAfter,
  roomOfConversation,
  rootTitle,
  threadProjects,
} from '@whombat/client';
import {
  useChannels,
  useChannelThreads,
  useChatRooms,
  useChatThreads,
  useHandoffs,
  useProjectWorks,
  useThread,
  useTyping,
} from '@whombat/client/react';
import { replyOnPlaceholder } from '@whombat/client/unified';
import { type ChatSubject, threadName } from '@whombat/core';
import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { useAllOn } from '../all/host';
import { useBurrowBase, useNow } from '../data/BurrowProvider';
import { channelTakenAway } from '../data/channelAccess';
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
import { ProjectWorkBar, useProjectPress } from '../ui/projectCard';
import { SubjectChip } from '../ui/subjectChip';
import { SettleButton, SettledThreadLine, ShareThreadButton } from '../ui/threadSettle';
import { useWhombatName } from '../ui/whombatButton';
import { ChatView } from './ChatView';

type Props = NativeStackScreenProps<RootStackParamList, 'Thread'>;

const HomeSuggestion = lazy(() =>
  import('../homeBoxApp/HomeQuestion').then((m) => ({ default: m.HomeSuggestion })),
);

export function ThreadScreen({ route, navigation }: Props) {
  const { rawLocale } = useI18n();
  const chatWordsHere = chatWords(rawLocale);
  const { t: tMobile } = useMobileT();
  const { slug, timeZone } = useBurrowBase();
  const now = useNow();
  const { messageId } = route.params;
  // The same page `ChatView` shows (one request): the newest replies where threads are paged (MX-09).
  // Until it is there: the root as the room already has it (`useThreadPlaceholder`), not grey rows.
  const placeholderData = useThreadPlaceholder(slug, messageId);
  const query = useThread({ params: { burrow: slug, messageId }, query: threadQuery() }, { placeholderData });
  const rootId = query.data?.root.id ?? messageId;
  const role = useRole();
  const owner = role.role === 'owner';
  const rooms = useChatRooms(owner ? slug : null);
  const conversationId = query.data?.conversationId ?? null;
  // A thread of a channel (members-channels.md): shared, settled and read as the channel's.
  const channels = useChannels(slug).data?.channels;
  const channel = channels?.find((c) => c.id === conversationId) ?? null;
  // A member taken out of the channel loses it at once, also while one of its threads is open here.
  const takenAway = channelTakenAway({ manages: useManagesChannels(), channels, conversationId });
  const room = channel ? null : roomOfConversation(rooms, query.data?.conversationId);
  // The thread open here, for the Whombat's pushes: one in a channel or in the person's own room counts.
  useShowsConversation(takenAway ? null : conversationId, channel ? 'channel' : room ? 'room' : 'other');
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
  // With All Whombats on, the box says which Whombat's assistant the reply goes to.
  const allOn = useAllOn();
  const whombatName = useWhombatName();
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
        // A council or a delegation at work from here too, as the server says (delegate.md).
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
  // A project Whombat runs from here: pinned under the header while it runs or is paused (projects.md), so nothing sits
  // between the chat and the reply box.
  const projects = useProjectWorks(slug, room ? conversationId : null);
  // By the thread's root, as the web does: a thread opened from one of its replies shows its project too.
  const projectsHere = useMemo(() => threadProjects(projects, rootId), [projects, rootId]);
  // The cards' Pause and Carry on: the Whombat offers them only to the person the project is for.
  const projectPress = useProjectPress(slug, conversationId);
  const threadWord = tMobile('screens2.thread.thread');
  const openPlan = useCallback(
    (planId: string) => navigation.navigate('Plan', { planId, back: threadWord }),
    [navigation, threadWord],
  );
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

  if (takenAway)
    return (
      <Screen>
        <ChatHeader onBack={goBack} backLabel={back} title={header.title} />
        <ErrorState text={tMobile('channel.gone')} />
      </Screen>
    );

  if (!query.data) {
    const failure = query.error ? conversationLoadError(query.error, rawLocale) : null;
    return (
      <Screen>
        <ChatHeader onBack={goBack} backLabel={back} title={header.title} />
        {failure ? (
          <ErrorState
            text={failure.text}
            {...(failure.retry ? { onRetry: () => void query.refetch() } : {})}
          />
        ) : (
          <SkeletonRows count={4} avatarSize={24} lines={1} label={tMobile('screens.loading-the-thread')} />
        )}
      </Screen>
    );
  }

  return (
    <Screen>
      {roomLike ? (
        <RoomThreadHeader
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
      {projectsHere.length ? (
        <View testID="thread-projects" style={{ paddingHorizontal: 12, paddingTop: 8, gap: 8 }}>
          {projectsHere.map((p) => (
            <ProjectWorkBar
              key={p.id}
              work={p}
              agent={agent?.name ?? null}
              onOpenPlan={openPlan}
              onPress={owner ? projectPress.press : null}
              pressing={projectPress.pressing === p.id}
            />
          ))}
        </View>
      ) : null}
      <ChatView
        conversationId={query.data.conversationId}
        threadRootId={messageId}
        authors
        placeholder={
          allOn && room === 'chat' && whombatName
            ? replyOnPlaceholder(agent?.name ?? agentWords(null, rawLocale).Name, whombatName, rawLocale)
            : roomLike
              ? chatWordsHere.reply
              : tMobile('screens.reply-in-thread')
        }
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
          query.data.root.card?.kind === 'pill' &&
          query.data.root.card.homeQuestion ? (
            <>
              {jobPanel}
              <Suspense fallback={null}>
                <HomeSuggestion key={query.data.root.id} session={managed.session} thread={query.data} />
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
  back,
  onBack,
  question,
  showQuestion,
  subject,
  onSettle,
  onShare,
}: {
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
      <BackButton label={back} onPress={onBack} compact={shown} />
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={question || tMobile('screens2.thread.thread')}
        style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
      >
        <Text size={16} weight={600} numberOfLines={1} style={{ opacity: shown ? 1 : 0 }}>
          {question}
        </Text>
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
