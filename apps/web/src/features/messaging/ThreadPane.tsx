import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import {
  canSettle,
  composerMentionTargets,
  composerText,
  jobHandoffs,
  jobInMessage,
  jobPartsAfter,
  sendWasLost,
  settledLine,
  threadHandoffs,
  threadStage,
  threadStageWord,
  threadWorkLine,
} from '@whombat/client';
import {
  confirmOptimisticMessage,
  isOptimisticMessage,
  newClientId,
  optimisticMessage,
} from '@whombat/client/query';
import {
  sendRequestId,
  useChannelThreads,
  useChannelUnread,
  useChatThreads,
  useConversation,
  useHandoffs,
  useIgnoreQuestionOffered,
  useMyRole,
  useSettleChannelThread,
  useSubscription,
  useTheAgent,
  useThreadUnread,
  useWhombat,
} from '@whombat/client/react';
import {
  type Attachment,
  api,
  type ChatSubject,
  isDeletedMessage,
  type Message,
  memberWakesAssistant,
  openQuestion,
  type Principal,
  replySuggestions,
  resolveMentions,
  shortNameOf,
  suggestionMessage,
  topics,
} from '@whombat/core';
import { CircleCheck, Mail, Share } from 'lucide-react';
import {
  lazy,
  type MutableRefObject,
  memo,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAppServices } from '../../app/providers';
import { useHereHref, useNavigateHref, useSearchUpdate } from '../../app/routing/navigation';
import { threadPosition } from '../../app/routing/readingPosition';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { SHARE_TEXT } from '../../i18n/clientWords';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { CHAT_WORDS, INBOX_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import { useToastIfAny } from '../../lib/toast';
import { MessageCard } from '../cards';
import { CardLookContext } from '../cards/cardLook';
import { useChannelPeopleHere } from '../channels/useChannelPeopleHere';
import { inboxNextAfter, useInboxSplit } from '../chats/inboxNav';
import { RanOnMarkedProvider } from '../chats/runtime/RanOn';
import { useThreadRuntimeTool } from '../chats/runtime/useChatRuntimeTool';
import { useSettle } from '../chats/useSettle';
import { useThreadMarks } from '../chats/useThreadMarks';
import { outcomeText, refusalText } from '../conversations/refusal';
import { CreatePlanModal, type CreatePlanSource } from '../plans';

const LazyHomeSuggestion = lazy(() =>
  import('../homeBoxApp/HomeQuestion').then((m) => ({ default: m.HomeSuggestion })),
);

import { useComposerPrompts } from '../prompts/useComposerPrompts';
import { usePrompts } from '../prompts/usePrompts';
import { useSaveAsPrompt } from '../prompts/useSaveAsPrompt';
import { ShareDialog } from '../shares/ShareDialog';
import { Composer } from './Composer';
import roomStyles from './ConversationRoom.module.css';
import { DeliveryState } from './DeliveryState';
import { draftKeyFor, readDraft, useDraft, writeDraft } from './drafts';
import { HandoffLines } from './Handoff';
import { JobCard, JobDetails } from './JobView';
import { TypingIndicator } from './MessageList';
import { MessageEditor } from './MessageParts';
import { channelMentionables } from './mentionList';
import { useMessageUrl } from './messageLink';
import { foldMessages } from './model';
import { awaitOptimisticThread, isPendingOptimisticThread } from './optimisticThreads';
import { usePendingDeletes } from './pendingDeletes';
import {
  forgetSend,
  pendingQuestion,
  readSendAgain,
  rememberSend,
  sendFailure,
  usePendingQuestion,
} from './pendingSends';
import { QuestionCard } from './QuestionCard';
import { QuickReplies } from './QuickReplies';
import { takeCardFocus, takeReplyFocus } from './replyFocus';
import { useTypingStop } from './StopTurnButton';
import { type ThreadBack, type ThreadTypingCallbacks, ThreadView } from './ThreadView';
import viewStyles from './ThreadView.module.css';
import { useMessageActions } from './useMessageActions';
import { useReadOpenThread } from './useReadOpenThread';
import { useNow, useSend, useTypingLines } from './useRoom';
import { useMessagesWithPending, useSendActions, useStoredQuestions } from './useSendRecovery';
import { useSkillCommands } from './useSkillCommands';
import { useStableCallback } from './useStableCallback';
import { PAGE_WORDS, THREAD_PAGE, useThreadPages } from './useThreadPages';
import { useUploads } from './useUploads';

const NO_MESSAGES: Message[] = [];
const NOOP = () => {};

export interface ThreadPaneProps {
  burrow: string;
  /** Root message id (`?thread=`). */
  threadId: string;
  /** Removes `?thread=` (the × button; Esc is handled by the shell). */
  onClose: () => void;
  /** Full width instead of the conversation (`&focus=1`). */
  focus?: boolean;
  /** Sets or clears `&focus=1` (the expand and collapse buttons, the back link). */
  onFocusChange?: (focus: boolean) => void;
  /**
   * A thread of Chat or Feedback: its subject chip in the head instead of where it lives,
   * “4 replies” under the first message, “Reply…” in the box.
   */
  chatRoom?: 'chat' | 'feedback';
  /** The subject chip for a Chat thread's head (`chatRoom`); null for none. */
  renderSubject?: (subject: ChatSubject) => ReactNode;
  /** The whole head instead of “Thread” and its buttons (a thing page's Ask pane). */
  header?: ReactNode;
  /** The reply box's words (default: “Reply in thread”, or “Reply to {assistant}…” in a room). */
  replyPlaceholder?: string;
  /** In All Whombats the head and the reply box both say where the message goes. */
  destination?: string | undefined;
  /** A direct chat in All only accepts a thread from that Whombat's private conversation. */
  expectedConversationId?: string;
  /** In a merged list settling can change both the device and the thread. */
  onSettled?: () => void;
  /** The Whombat a Chat thread is on, first in its head (All Whombats). */
  whombat?: ReactNode;
  /** A room thread's one way out (“← Chat”, “← Inbox”): its head is then the room thread's (`ThreadView` `back`). */
  back?: ThreadBack | null;
  /**
   * A thread of a channel: read, marked unread and settled through the channel's ops, nobody addressed without a
   * mention, everyone's name and face on their messages, and the `@` list in the reply box.
   */
  channel?: ChannelHere | null;
}

/** The channel a thread is in, as its pane needs it. */
export interface ChannelHere {
  /** The channel's conversation. */
  id: string;
  /** When the assistant answers there: when mentioned, or every message. */
  listens: 'mentions' | 'all';
  /** The line under the reply box (“Mention @Dusty to ask it something.”); null for none. */
  hint?: string | null;
  /** A member looks: what waits there waits for the owner, so it isn't “Waiting for you” (its card says for whom). */
  member?: boolean;
}

type ThreadPagesResult = ReturnType<typeof useThreadPages>;

/**
 * Isolated typing footer for a thread: subscribes to live `typing` and `agentNow` caches locally so remote typing
 * heartbeats never re-render `ThreadPane` or its message rows.
 */
const ThreadTypingFooter = memo(function ThreadTypingFooter({
  burrow,
  conversationId,
  threadId,
  lookup,
  me,
  onCountChange,
  onNonFaceThinkersChange,
}: {
  burrow: string;
  conversationId: string | undefined;
  threadId: string;
  lookup: (id: string) => Principal | undefined;
  me: Principal | undefined;
} & ThreadTypingCallbacks) {
  const { lines: typing } = useTypingLines(conversationId, threadId, lookup);
  // Stop after “Neo is thinking” in the thread too.
  const typingAction = useTypingStop(burrow, conversationId, lookup, me);
  useLayoutEffect(() => {
    onCountChange(typing.length);
  }, [onCountChange, typing.length]);
  const nonFaceIds = useMemo(
    () =>
      typing.filter((line) => !line.withFace && !!line.principalId).map((line) => line.principalId as string),
    [typing],
  );
  useEffect(() => {
    onNonFaceThinkersChange(nonFaceIds);
  }, [onNonFaceThinkersChange, nonFaceIds]);
  if (!typing.length) return null;
  return (
    <>
      {typing.map((line) => (
        <TypingIndicator
          key={line.key}
          label={line.label}
          spoken={line.spoken}
          at={line.at}
          withFace={line.withFace}
          state={line.state}
          look="thread"
          className={line.withFace ? undefined : viewStyles.typing}
        >
          {typingAction(line)}
        </TypingIndicator>
      ))}
    </>
  );
});

/**
 * Isolated reply composer for a thread: owns draft state, uploads, slash skills/prompts, sending state and thread
 * runtime picker so keystrokes never re-render the message list above it.
 */
const ThreadReplyComposer = memo(function ThreadReplyComposer({
  burrow,
  conversationId,
  threadId,
  rootId,
  optimistic,
  inChannel,
  ownRoom,
  chatRoom,
  promptsHere,
  principals,
  meId,
  agentId,
  mentionables,
  mentionList,
  replies,
  replyPlaceholder,
  destination,
  replyFocusKey,
  onEditLast,
  externalNotice,
  onClearExternalNotice,
  pickFilesRef,
}: {
  burrow: string;
  conversationId: string | undefined;
  threadId: string;
  rootId: string | undefined;
  optimistic: boolean;
  inChannel: boolean;
  ownRoom: boolean;
  chatRoom: 'chat' | 'feedback' | undefined;
  promptsHere: boolean;
  principals: readonly Principal[];
  meId: string | undefined;
  agentId: string | null;
  mentionables: readonly Principal[];
  mentionList: readonly Principal[] | null;
  replies: readonly Message[];
  replyPlaceholder: string;
  destination: string | undefined;
  replyFocusKey: number | undefined;
  onEditLast: () => boolean;
  externalNotice: ReactNode;
  onClearExternalNotice: () => void;
  pickFilesRef: MutableRefObject<((files: File[]) => void) | null>;
}) {
  const { client, commands } = useWhombat();
  const toast = useToastIfAny();
  const qc = useQueryClient();
  const [skillsAsked, setSkillsAsked] = useState(false);
  const { skills } = useSkillCommands(burrow, skillsAsked);
  const sender = useSend({
    burrow,
    conversationId,
    threadRootId: threadId,
    principals,
    meId,
    skills,
    agentId: ownRoom ? agentId : null,
  });
  const offer = useComposerPrompts({
    burrow,
    conversationId: promptsHere ? conversationId : null,
    rootId: threadId,
  });
  // The thread's own chips: files attached here go with the reply, not with the conversation's next message.
  const uploads = useUploads(burrow, conversationId ?? '', threadId);
  useLayoutEffect(() => {
    pickFilesRef.current = conversationId ? uploads.pick : null;
    return () => {
      pickFilesRef.current = null;
    };
  }, [pickFilesRef, conversationId, uploads.pick]);
  // The reply's draft is kept per thread, across reloads, under its root (known before the thread loads).
  const key = draftKeyFor(qc, burrow, 'thread', threadId);
  const [draft, setDraft] = useDraft(key);
  const runtimeTool = useThreadRuntimeTool(burrow, threadId, replies, chatRoom === 'chat' && !optimistic);

  // A reply waits in its box while the question it follows isn't confirmed.
  const [waitNotice, setWaitNotice] = useState<string | null>(null);
  // The files a send carries, shown with it while its delivery isn't settled.
  const readyAttachments = (ids: readonly string[]): Attachment[] =>
    uploads.attachments.flatMap((a) =>
      a.state === 'ready' && a.attachment && ids.includes(a.attachment.id) ? [a.attachment] : [],
    );
  const send = async (typed: string) => {
    const text = typed.trim();
    const files = uploads.readyIds;
    if (!text && !files.length) return;
    if (optimistic && !isPendingOptimisticThread(threadId) && pendingQuestion(commands, threadId)) {
      setWaitNotice(liveT('messages.waitForQuestion'));
      return;
    }
    setDraft('');
    if (optimistic) {
      // Wait for the optimistic root message to confirm before posting a follow-up reply.
      const realRootId = await awaitOptimisticThread(threadId);
      if ((!realRootId || !conversationId) && pendingQuestion(commands, threadId)) {
        // No answer came for the question: the reply goes back into this box (it follows the question to the box's
        // thread once that is found) and waits there.
        const there = readDraft(key);
        if (text) writeDraft(key, there ? `${text}\n\n${there}` : text);
        setWaitNotice(liveT('messages.waitForQuestion'));
        return;
      }
      if (!realRootId || !conversationId) {
        // The optimistic root failed and was rolled back; preserve the follow-up text in the
        // conversation draft (never orphaned under the dead local thread key).
        if (conversationId && text) {
          const convKey = draftKeyFor(qc, burrow, conversationId);
          const existing = readDraft(convKey);
          writeDraft(convKey, existing ? `${existing}\n\n${text}` : text);
        }
        toast?.show(liveT('actionText.sendFailed'));
        return;
      }
      const realDraftKey = draftKeyFor(qc, burrow, 'thread', realRootId);
      const targets = composerMentionTargets(principals, meId);
      const formatted = composerText(text, targets);
      const body = formatted.startsWith('//') ? formatted.slice(1) : formatted;
      const clientId = newClientId();
      const requestId = sendRequestId(clientId);
      const sendParams = { burrow, conversationId };
      const sendBody = {
        text: body,
        mentions: resolveMentions(body, targets),
        threadRootId: realRootId,
        attachmentIds: files.length ? files : undefined,
        clientId,
      };
      if (meId)
        rememberSend(commands, {
          requestId,
          clientId,
          burrow,
          conversationId,
          threadRootId: realRootId,
          message: {
            ...optimisticMessage({
              conversationId,
              authorId: meId,
              text: body,
              clientId,
              threadRootId: realRootId,
              mentions: sendBody.mentions,
            }),
            attachments: readyAttachments(files),
          },
        });
      commands?.begin({
        requestId,
        endpoint: api.messages.send,
        input: { params: sendParams, query: {}, body: sendBody },
        label: 'Message',
      });
      try {
        const result = await client.messages.send({
          params: sendParams,
          body: sendBody,
          requestId,
          onProgress: (phase) => commands?.progress(requestId, phase),
        });
        commands?.settle(requestId, { ok: true });
        forgetSend(commands, requestId);
        if (result.status === 'ok') {
          confirmOptimisticMessage(qc, clientId, result.data.message);
          uploads.clearSent(files);
        } else {
          if (sendWasLost({ result }) && !readDraft(realDraftKey)) writeDraft(realDraftKey, text);
          else uploads.clearSent(files);
          toast?.show(outcomeText(result));
        }
      } catch (err) {
        commands?.settle(requestId, { ok: false, error: err });
        if (sendFailure(err) !== 'lost') {
          // It may have arrived: it shows in the question's thread with Check again until the box's copy is there.
          uploads.clearSent(files);
          readSendAgain(qc, { conversationId, threadRootId: realRootId });
          return;
        }
        forgetSend(commands, requestId);
        if (!readDraft(realDraftKey)) writeDraft(realDraftKey, text);
        toast?.show(
          refusalText(err, liveT('actionText.sendFailed'), {
            notFound: liveT('messages.notAvailable'),
            forbidden: liveT('actionText.notInConversation'),
          }),
        );
      }
      return;
    }
    const outcome = await sender.submit(text, files, { attachments: readyAttachments(files) });
    if (outcome !== 'lost') uploads.clearSent(files);
    else if (!readDraft(key)) setDraft(text);
  };

  return (
    <Composer
      variant="reply"
      placeholder={replyPlaceholder}
      destination={destination}
      value={draft}
      onValueChange={(value) => {
        setDraft(value);
        if (waitNotice) setWaitNotice(null);
        if (sender.notice) sender.clearNotice();
        if (offer.notice) offer.clearNotice();
        if (externalNotice) onClearExternalNotice();
        if (!skillsAsked && !inChannel && value.startsWith('/')) setSkillsAsked(true);
      }}
      onSubmit={(text) => void send(text)}
      mentionables={mentionables}
      mentionList={mentionList}
      viewerId={meId}
      onPickFiles={conversationId ? uploads.pick : null}
      attachments={uploads.attachments}
      onRemoveAttachment={uploads.remove}
      onRetryAttachment={uploads.retry}
      notice={sender.notice ?? offer.notice ?? waitNotice ?? externalNotice}
      focusKey={replyFocusKey}
      burrow={burrow}
      voiceKey={`thread:${rootId ?? ''}`}
      skills={skills}
      prompts={offer.prompts}
      onEditLast={onEditLast}
      runtimeTool={runtimeTool}
    />
  );
});

/**
 * Contents of the 400px thread pane. The shell renders the pane frame (`SidePane width="thread"`); this renders the
 * root, the replies (live through `conv:<id>`) and the reply box.
 */
export function ThreadPane(props: ThreadPaneProps) {
  if (props.threadId.startsWith('msg_local-')) return <OptimisticThreadPane {...props} />;
  return <LiveThreadPane {...props} />;
}

/**
 * Reads an optimistic new-chat thread directly from the seeded query cache without hitting the server. While its
 * question's delivery isn't settled the question itself shows it, also once that cache is gone, and the box's copy
 * opens in its place when it turns up.
 */
function OptimisticThreadPane(props: ThreadPaneProps) {
  const { queries, commands } = useWhombat();
  const q = useQuery<NonNullable<ThreadPagesResult['data']>, Error>({
    queryKey: queries.messages.thread({
      params: { burrow: props.burrow, messageId: props.threadId },
      query: { limit: THREAD_PAGE },
    }).queryKey,
    queryFn: skipToken,
  });
  const question = usePendingQuestion(commands, props.threadId);
  useStoredQuestions(props.burrow, question?.conversationId);
  const data = useMemo<ThreadPagesResult['data']>(
    () =>
      q.data ??
      (question && {
        root: question.message,
        replies: [],
        conversationId: question.conversationId,
        where: question.where ?? '',
        topic: null,
        more: null,
      }),
    [q.data, question],
  );
  const pending = isPendingOptimisticThread(props.threadId);
  const pages = useMemo<ThreadPagesResult>(
    () => ({
      data,
      error: !data && !pending ? new Error('not found') : null,
      refetch: q.refetch,
      replies: data?.replies ?? NO_MESSAGES,
      more: null,
      loadingEarlier: false,
      loadEarlier: NOOP,
    }),
    [data, q.refetch, pending],
  );
  return <ThreadPaneBody {...props} pages={pages} optimistic />;
}

/** Loads a confirmed thread's pages live from the server/cache. */
function LiveThreadPane(props: ThreadPaneProps) {
  // A long thread opens at its newest replies, with “Load earlier replies” above them.
  const pages = useThreadPages(props.burrow, props.threadId);
  return <ThreadPaneBody {...props} pages={pages} optimistic={false} />;
}

function ThreadPaneBody({
  burrow,
  threadId,
  onClose,
  focus = false,
  onFocusChange,
  chatRoom,
  renderSubject,
  header,
  replyPlaceholder,
  destination,
  expectedConversationId,
  onSettled,
  whombat = null,
  back = null,
  channel = null,
  pages,
  optimistic,
}: ThreadPaneProps & { pages: ThreadPagesResult; optimistic: boolean }) {
  const { t, tag } = useWebI18n();
  const inChannel = !!channel;
  // Check before subscribing, marking read, drawing cards or offering a reply under the wrong room's name.
  const expected = expectedConversationId ?? channel?.id;
  const mismatch = !!whombat && !!expected && pages.data && pages.data.conversationId !== expected;
  const data = mismatch || (whombat && pages.error) ? undefined : pages.data;
  const { refetch } = pages;
  const error = mismatch || pages.error;
  const { lookup, principals, me, timeZone, people: channelPeople } = useChannelPeopleHere(burrow, inChannel);
  // “More detail” wakes the assistant: a member who may only talk can't ask it.
  const mayAskMore = memberWakesAssistant(useMyRole(burrow).access);
  const conversationId = data?.conversationId;
  useSubscription(conversationId ? topics.conversation(conversationId) : null);
  // A channel's details come from its list; `conversations.get` isn't a member's to ask.
  const { data: room } = useConversation(
    conversationId && !inChannel ? { params: { burrow, conversationId } } : null,
  );
  // In the person's own rooms (Chat, Feedback) the agent is addressed without a mention.
  const { agent, words } = useTheAgent(burrow);
  const ownRoom = room?.conversation.kind === 'dm';
  // Sender used only for QuickReplies / QuestionCard actions; the composer owns its own send & draft state.
  const quickSender = useSend({
    burrow,
    conversationId,
    threadRootId: threadId,
    principals,
    meId: me?.id,
    agentId: ownRoom ? (agent?.id ?? null) : null,
  });
  // The person's prompts after `/` and “Save as prompt” in a thread of their Chat.
  const promptsHere = chatRoom === 'chat' && ownRoom && !inChannel;
  const promptsAvailable = usePrompts(burrow, promptsHere && !!conversationId).available;
  const saveAsPrompt = useSaveAsPrompt(burrow, me?.id, promptsHere && promptsAvailable);
  // Drag-and-drop onto the pane forwards files to the isolated composer's upload queue.
  const pickFilesRef = useRef<((files: File[]) => void) | null>(null);
  const forwardPickFiles = useCallback((files: File[]) => {
    pickFilesRef.current?.(files);
  }, []);
  const navigateHref = useNavigateHref();
  const stableNavigate = useStableCallback((href: string) => navigateHref(href));
  const updateSearch = useSearchUpdate();
  const here = useHereHref();
  const mentionTargets = useMemo(() => composerMentionTargets(principals, me?.id), [principals, me?.id]);
  // Who `@Name` can mean, for its case: the active people and the agent.
  const mentionables = useMemo(() => principals.filter((p) => p.kind !== 'system'), [principals]);
  const channelMentions = useMemo(
    () => (inChannel ? channelMentionables(principals, channelPeople) : null),
    [inChannel, principals, channelPeople],
  );
  // “Make a plan” from a reply's menu: the plan remembers the reply and its card goes into this thread.
  const [planFrom, setPlanFrom] = useState<CreatePlanSource | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  // Sharing by link: a thread of the person's Chat, on a box (a link needs Whombat's servers).
  const { managed } = useAppServices();
  const shareable = chatRoom === 'chat' && managed !== null && !optimistic;
  const [shareScope, setShareScope] = useState<{ rootId: string; fromMessageId?: string } | null>(null);
  // “Reply in thread” focuses the reply box; after an edit it goes back there too.
  const [replyFocusKey, setReplyFocusKey] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (takeReplyFocus(threadId)) setReplyFocusKey(Date.now());
  }, [threadId]);
  // Answer under a question that waits opens the thread at the card that waits.
  const [focusCard] = useState(() => takeCardFocus(threadId));
  // Reactions, edit, pin and delete in the thread too.
  const actions = useMessageActions({
    burrow,
    where: data?.where ?? '',
    place: 'thread',
    onEditDone: () => setReplyFocusKey(Date.now()),
    linkOf: useMessageUrl(burrow, room, lookup),
    // The root is gone (it had no replies left): there is no thread to show.
    onRemoved: (m) => {
      if (m.id === threadId) onClose();
    },
    extraItems: (m) => [
      // Plans are the owner's rooms' (a channel's people can't open one).
      ...(inChannel
        ? []
        : [
            {
              label: t('messages.makePlan'),
              onSelect: () => {
                setPlanFrom({ messageId: m.id, text: m.text });
                setPlanOpen(true);
              },
            },
          ]),
      ...[saveAsPrompt.item(m)].filter((item) => item !== null),
      ...(shareable && !isDeletedMessage(m)
        ? [
            {
              label: m.id === threadId ? SHARE_TEXT.shareMenu : SHARE_TEXT.shareFromMenu,
              onSelect: () =>
                setShareScope(
                  m.id === threadId ? { rootId: threadId } : { rootId: threadId, fromMessageId: m.id },
                ),
            },
          ]
        : []),
    ],
  });

  // A reply deleted with Undo waiting is out already.
  const hidden = usePendingDeletes();
  const read = useMemo(
    () => (data ? [data.root, ...pages.replies].filter((m) => !hidden.has(m.id)) : NO_MESSAGES),
    [data, pages.replies, hidden],
  );
  const messages = useMessagesWithPending(read, conversationId, optimistic ? undefined : threadId);
  const delivery = useSendActions();
  // What the agent handed to T3 Code from this thread, at its end until its answer came.
  const allHandoffs = useHandoffs(burrow, conversationId, !inChannel);
  const lastAt = messages.at(-1)?.createdAt ?? null;
  const handoffs = useMemo(
    // An ended job stays listed for days with its receipt; its line here goes after half an hour, and at once when its
    // result is a message in the thread.
    () => threadHandoffs(allHandoffs, threadId, lastAt, Date.now()).filter((h) => !jobInMessage(h)),
    [allHandoffs, threadId, lastAt],
  );
  const handedBy = handoffs[0] ? lookup(handoffs[0].agentId) : undefined;
  // The latest job handed to T3 Code from here, ended too while the box still lists it (its receipt).
  const jobHandoff = useMemo(() => {
    const last = jobHandoffs(allHandoffs, threadId).at(-1) ?? null;
    return last && !jobInMessage(last) ? last : null;
  }, [allHandoffs, threadId]);
  // Once the chat went on after the job ended, its parts stay under the last message from before its end.
  const jobAfter = useMemo(() => {
    if (jobHandoff?.state !== 'ended') return null;
    const [root, ...rest] = messages;
    if (!root) return null;
    const drawn = [root, ...foldMessages(rest).visible].map((m) => ({ id: m.id, at: m.createdAt }));
    return jobPartsAfter(jobHandoff, drawn);
  }, [jobHandoff, messages]);
  const jobDetails = useMemo(
    () =>
      jobHandoff && conversationId ? (
        <JobDetails burrow={burrow} conversationId={conversationId} handoff={jobHandoff} />
      ) : null,
    [burrow, conversationId, jobHandoff],
  );
  const jobAtEnd = !!jobHandoff && !jobAfter;
  // The unified card at the thread's end already draws the primary job's T3 Code header; keep compact lines only for any other hand-overs.
  const extraHandoffs = jobAtEnd && jobHandoff ? handoffs.filter((h) => h.id !== jobHandoff.id) : handoffs;
  // How much was new when it opened, before it reads itself: the “New” line goes above the first of those messages.
  const chatUnread = useThreadUnread(burrow, chatRoom ?? 'chat', !!chatRoom && !inChannel);
  const channelUnread = useChannelUnread(burrow, channel?.id, inChannel);
  const unreadCounts = inChannel ? channelUnread : chatUnread;
  // A thread of a room or a channel: the room's head, settling, unread marks.
  const threaded = !!chatRoom || inChannel;
  const [newFrom, setNewFrom] = useState<string | null | undefined>(undefined);
  if (newFrom === undefined && data)
    setNewFrom(threaded ? firstNew(messages, unreadCounts.get(threadId) ?? 0, me?.id) : null);
  // Read while it is open: its dot in the room goes, and the badge with it.
  useReadOpenThread({
    burrow,
    room: chatRoom,
    conversationId,
    rootId: threadId,
    newestId: messages.at(-1)?.id,
    channel: channel?.id ?? null,
  });
  // Settling a Chat or Feedback thread: Settle in the head while it may, and a settled one's line, Open again and hint.
  const chatOpen = useChatThreads(burrow, chatRoom ?? 'chat', {
    state: 'open',
    enabled: !!chatRoom && !inChannel,
  });
  const channelOpen = useChannelThreads(burrow, channel?.id, { state: 'open', enabled: inChannel });
  const open = inChannel ? channelOpen : chatOpen;
  const chatSettle = useSettle(burrow);
  const channelSettle = useSettleChannelThread(burrow);
  const settle = (rootId: string) =>
    channel
      ? channelSettle.mutate({ conversationId: channel.id, rootId, settled: true })
      : chatRoom && chatSettle.settle(chatRoom, rootId);
  const openAgain = (rootId: string) =>
    channel
      ? channelSettle.mutate({ conversationId: channel.id, rootId, settled: false })
      : chatRoom && chatSettle.openAgain(chatRoom, rootId);
  const marks = useThreadMarks(burrow, { channel: inChannel });
  const split = useInboxSplit();
  // Mark as unread needs a message from someone else in it (the server leaves it as it is otherwise).
  const markable = threaded && messages.some((m) => m.authorId !== me?.id && !isDeletedMessage(m));
  const now = useNow(60_000);
  const settled = threaded ? (data?.root.settled ?? null) : null;
  const found = (open.threads as readonly ListedThread[]).find((t) => t.rootId === threadId);
  const listed = found && channel?.member ? { ...found, waiting: false } : found;
  const settleable =
    threaded &&
    !optimistic &&
    !!data &&
    !settled &&
    !isDeletedMessage(data.root) &&
    !open.isLoading &&
    (found ? canSettle(found) : true) &&
    // Not while T3 Code still works on what the agent handed it from here.
    !handoffs.some((h) => h.state !== 'ended');
  // Where the thread stands, from its flags, after the number of replies in its head (“3 replies · Waiting for you”).
  const stage = threaded
    ? threadStage({
        ...listed,
        handedOver: !!listed?.handedOver || handoffs.some((h) => h.state !== 'ended'),
        settled,
      })
    : null;
  const workLine = threaded ? threadWorkLine(handoffs, now.valueOf(), tag) : null;
  const replies = useMemo(() => messages.slice(1), [messages]);
  // A copied reply link (`?thread=<root>#msg_…`) opens the thread at that reply.
  const hash = useRouterState({ select: (state) => state.location.hash });
  const target = /^msg_[\w-]{1,64}$/.test(hash) ? hash : null;
  const saved = threadPosition();
  const seek = saved ? saved.anchor : target;
  const { more, loadingEarlier, loadEarlier } = pages;
  useEffect(() => {
    if (
      !seek ||
      !data ||
      !more ||
      loadingEarlier ||
      seek === data?.root.id ||
      pages.replies.some((m) => m.id === seek)
    )
      return;
    loadEarlier();
  }, [seek, more, loadingEarlier, loadEarlier, data, pages.replies]);

  // Quick replies on the thread's newest message; in the person's own rooms without a mention.
  const quick = useMemo(
    () => replySuggestions(messages, me?.id, (id) => lookup(id)?.kind === 'agent'),
    [messages, me?.id, lookup],
  );
  const ignoreOffered = useIgnoreQuestionOffered();
  const pick = useStableCallback((text: string) => {
    if (!quick) return;
    const author = lookup(quick.authorId);
    void quickSender.submit(suggestionMessage(text, author?.name ?? '', ownRoom || !author));
  });
  // The assistant's question that still waits here, however much it said after it: a card above the reply box.
  const question = useMemo(
    () => openQuestion(messages, me?.id, (id) => lookup(id)?.kind === 'agent'),
    [messages, me?.id, lookup],
  );
  const asker = question ? lookup(question.authorId) : undefined;
  const answer = useStableCallback((text: string) => {
    if (!question) return;
    void quickSender.submit(suggestionMessage(text, asker?.name ?? '', ownRoom || !asker));
  });
  const onEditLast = useStableCallback(() => actions.editLast(messages));
  const clearExternalNotice = useStableCallback(() => quickSender.clearNotice());

  const renderCard = useCallback(
    (m: Message, inside?: readonly Message[]) =>
      m.card ? (
        <>
          {whombat && m.card.kind === 'approval' ? (
            <div className={viewStyles.approvalSource}>{whombat}</div>
          ) : null}
          <MessageCard
            burrow={burrow}
            card={m.card}
            messageId={m.id}
            conversationId={m.conversationId}
            nested={inside}
            variant="thread"
            attachments={m.attachments}
          />
        </>
      ) : null,
    [burrow, whombat],
  );

  // Return null for every message without quick replies or inline job details so memoized rows keep referential equality.
  const renderAfter = useCallback(
    (m: Message) => {
      const showQuick = !!quick && m.id === quick.messageId && quick.messageId !== question?.messageId;
      const showJob = m.id === jobAfter && !!jobDetails;
      // Under what is still on its way: “Sending…”, or “Not confirmed yet” with Check again (and Send again).
      const local = isOptimisticMessage(m);
      if (!showQuick && !showJob && !local) return null;
      return (
        <>
          {local && <DeliveryState message={m} {...delivery} />}
          {showQuick && (
            <QuickReplies
              suggestions={quick.suggestions}
              onPick={pick}
              disabled={quickSender.sending}
              ignore={quick.asks && ignoreOffered ? { burrow, messageId: m.id } : null}
            />
          )}
          {showJob && jobDetails}
        </>
      );
    },
    [
      burrow,
      ignoreOffered,
      jobAfter,
      jobDetails,
      pick,
      question?.messageId,
      quick,
      quickSender.sending,
      delivery,
    ],
  );

  const renderTyping = useCallback(
    (callbacks: ThreadTypingCallbacks) => (
      <ThreadTypingFooter
        burrow={burrow}
        conversationId={conversationId}
        threadId={threadId}
        lookup={lookup}
        me={me}
        onCountChange={callbacks.onCountChange}
        onNonFaceThinkersChange={callbacks.onNonFaceThinkersChange}
      />
    ),
    [burrow, conversationId, threadId, lookup, me],
  );

  const resolvedPlaceholder =
    replyPlaceholder ?? (chatRoom ? CHAT_WORDS.replyTo(words.name) : t('messages.replyInThread'));

  const latest = data?.replies.at(-1);
  const homeThread =
    chatRoom === 'chat' &&
    !inChannel &&
    ownRoom &&
    data &&
    ((data.root.card?.kind === 'pill' && data.root.card.homeQuestion) ||
      (latest?.card?.kind === 'pill' && latest.card.homeConnector && latest.authorId === agent?.id))
      ? data
      : null;
  const composerNode = (
    <ThreadReplyComposer
      burrow={burrow}
      conversationId={conversationId}
      threadId={threadId}
      rootId={data?.root.id}
      optimistic={optimistic}
      inChannel={inChannel}
      ownRoom={ownRoom}
      chatRoom={chatRoom}
      promptsHere={promptsHere}
      principals={principals}
      meId={me?.id}
      agentId={agent?.id ?? null}
      mentionables={mentionables}
      mentionList={channelMentions}
      replies={replies}
      replyPlaceholder={resolvedPlaceholder}
      destination={destination}
      replyFocusKey={replyFocusKey}
      onEditLast={onEditLast}
      externalNotice={quickSender.notice}
      onClearExternalNotice={clearExternalNotice}
      pickFilesRef={pickFilesRef}
    />
  );

  return (
    <>
      {actions.elements}
      {saveAsPrompt.element}
      <ShareDialog burrow={burrow} scope={shareScope} onClose={() => setShareScope(null)} />
      {conversationId && (
        <CreatePlanModal
          burrow={burrow}
          conversationId={conversationId}
          open={planOpen}
          onOpenChange={setPlanOpen}
          source={planFrom}
          onCreated={(plan) =>
            void updateSearch((s) => ({
              ...s,
              plan: plan.id,
              step: undefined,
              thread: undefined,
              plans: undefined,
            }))
          }
        />
      )}
      {/* A Chat thread's cards as in a chat with the assistant (“Tonight at 03:00”). */}
      <CardLookContext.Provider value={chatRoom && !inChannel ? 'chat' : 'room'}>
        <RanOnMarkedProvider burrow={burrow} enabled={chatRoom === 'chat'}>
          <ThreadView
            burrow={burrow}
            onMenu={actions.onMenu}
            menuOpenId={actions.menuOpenId}
            onReact={actions.toggleReaction}
            pickerOpenId={actions.pickerOpenId}
            renderEditor={(m) =>
              m.id === actions.editingId ? (
                <MessageEditor
                  compact
                  initial={m.text}
                  mentionTargets={mentionTargets}
                  allowEmpty={m.attachments.length > 0}
                  pending={actions.editPending}
                  error={actions.editError}
                  onSave={(text) => actions.saveEdit(m, text)}
                  onCancel={actions.cancelEdit}
                />
              ) : null
            }
            header={header}
            headExtra={
              chatRoom || whombat ? (
                <>
                  {whombat}
                  {data?.root.subject && renderSubject ? renderSubject(data.root.subject) : null}
                </>
              ) : undefined
            }
            repliesLine={threaded}
            stageWord={
              // What goes on from it says more than “Handed over”: the same line as its row's; a list waiting for
              // Hand over has only that line to say.
              (stage === 'handedOver' || !stage) && workLine
                ? `${workLine.who} · ${workLine.text}`
                : stage
                  ? threadStageWord(stage, words.name)
                  : null
            }
            headAction={
              <>
                {shareable && data && !isDeletedMessage(data.root) && (
                  <IconButton
                    label={t('chat.shareThread')}
                    onClick={() => setShareScope({ rootId: threadId })}
                    data-thread-share=""
                  >
                    <Icon icon={Share} size={16} />
                  </IconButton>
                )}
                {threaded && markable && conversationId ? (
                  <IconButton
                    label={INBOX_WORDS.markUnread}
                    onClick={() => {
                      // An open thread reads itself: it closes, so it stays unread.
                      marks.markUnread({ conversationId, rootId: threadId });
                      onClose();
                    }}
                    data-thread-unread=""
                  >
                    <Icon icon={Mail} size={16} />
                  </IconButton>
                ) : null}
                {settleable ? (
                  <button
                    type="button"
                    className={viewStyles.settleButton}
                    onClick={() => {
                      // Beside the list the next thread opens, as archiving mail does; otherwise back to the room.
                      if (onSettled) {
                        settle(threadId);
                        onSettled();
                        return;
                      }
                      const next =
                        split && chatRoom && !inChannel ? inboxNextAfter(chatRoom, threadId) : null;
                      settle(threadId);
                      if (next) void updateSearch((s) => ({ ...s, thread: next, focus: undefined }));
                      else onClose();
                    }}
                    data-thread-settle=""
                  >
                    <Icon icon={CircleCheck} size={15} />
                    {SETTLE_WORDS.settle}
                  </button>
                ) : null}
              </>
            }
            stateLine={
              threaded && settled ? (
                <div className={viewStyles.settledLine} data-settled-line="">
                  <Icon icon={CircleCheck} size={15} />
                  <span className={viewStyles.settledWhen}>{settledLine(settled.at, now, timeZone)}</span>
                  <button type="button" className={viewStyles.openAgain} onClick={() => openAgain(threadId)}>
                    {SETTLE_WORDS.openAgain}
                  </button>
                </div>
              ) : null
            }
            replyHint={settled ? SETTLE_WORDS.replyOpens : (channel?.hint ?? null)}
            focusCard={focusCard}
            aboveReply={
              question
                ? (show) => (
                    <QuestionCard
                      burrow={burrow}
                      question={question}
                      asker={asker?.name ?? words.name}
                      onAnswer={answer}
                      onShow={show}
                      disabled={quickSender.sending}
                      ignorable={ignoreOffered}
                    />
                  )
                : undefined
            }
            newFrom={newFrom ?? null}
            rootCard={threaded}
            // Its title as the room's list has it (Whombat's, or a person's name for it), else its first line.
            threadTitle={threaded ? (found?.title?.text ?? null) : null}
            back={back}
            messages={messages}
            where={data?.where ?? ''}
            topic={data?.topic ?? null}
            lookup={lookup}
            timeZone={timeZone}
            now={now}
            onClose={onClose}
            layout={focus ? 'focus' : 'pane'}
            onFocusChange={onFocusChange}
            // A Chat or Feedback thread is always full width: no collapse, its back link goes to the room.
            collapsible={!threaded}
            splitHref={threaded ? here({ thread: undefined, focus: undefined }) : here({ focus: undefined })}
            renderCard={renderCard}
            renderAfter={renderAfter}
            mayAskMore={mayAskMore}
            viewer={me}
            renderTyping={renderTyping}
            handoffs={
              homeThread || extraHandoffs.length || (jobAtEnd && jobHandoff && conversationId) ? (
                <>
                  {homeThread ? (
                    <Suspense fallback={null}>
                      <LazyHomeSuggestion key={homeThread.root.id} thread={homeThread} />
                    </Suspense>
                  ) : null}
                  {extraHandoffs.length ? (
                    <HandoffLines
                      handoffs={extraHandoffs}
                      agentName={handedBy ? shortNameOf(handedBy) : (agent?.name ?? 'the agent')}
                    />
                  ) : null}
                  {jobAtEnd && jobHandoff && conversationId ? (
                    <JobCard
                      burrow={burrow}
                      conversationId={conversationId}
                      handoff={jobHandoff}
                      agentName={handedBy ? shortNameOf(handedBy) : (agent?.name ?? 'the agent')}
                    />
                  ) : null}
                </>
              ) : null
            }
            handoffCount={(homeThread ? 1 : 0) + extraHandoffs.length + (jobAtEnd ? 1 : 0)}
            earlier={
              data && pages.more ? (
                <button
                  type="button"
                  className={roomStyles.older}
                  disabled={pages.loadingEarlier}
                  onClick={pages.loadEarlier}
                  data-thread-earlier=""
                >
                  {pages.loadingEarlier ? t('common.loading') : PAGE_WORDS.earlier}
                </button>
              ) : null
            }
            target={target}
            composer={whombat && !data ? false : composerNode}
            onPickFiles={conversationId ? forwardPickFiles : null}
            viewerId={me?.id}
            // A channel's messages all show who wrote them, the viewer's own too.
            plainOwn={!inChannel && (ownRoom || !!chatRoom)}
            onNavigate={stableNavigate}
            status={
              data ? undefined : error ? (
                <ErrorNote message={t('messages.threadGone')} onRetry={() => void refetch()} />
              ) : (
                <SkeletonRows count={5} avatarSize={32} lines={2} />
              )
            }
          />
        </RanOnMarkedProvider>
      </CardLookContext.Provider>
    </>
  );
}

/** What the pane reads from a listed thread of a room or a channel (where it stands). */
type ListedThread = Parameters<typeof canSettle>[0] & {
  rootId: string;
  title?: { text: string } | null;
};

/**
 * The first of the last `count` messages someone else wrote (not deleted, not still on its way): where the “New” line
 * goes in a thread that opened with `count` new messages. Null with nothing new or nothing of someone else's.
 */
export function firstNew(
  messages: readonly Pick<Message, 'id' | 'authorId' | 'deletedAt'>[],
  count: number,
  meId: string | undefined,
): string | null {
  if (count <= 0) return null;
  let left = count;
  let first: string | null = null;
  for (let i = messages.length - 1; i >= 0 && left > 0; i--) {
    const m = messages[i];
    if (!m || m.authorId === meId || m.id.startsWith('msg_local-') || isDeletedMessage(m)) continue;
    first = m.id;
    left--;
  }
  return first;
}
