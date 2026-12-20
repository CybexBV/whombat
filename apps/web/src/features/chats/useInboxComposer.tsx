import { useQueryClient } from '@tanstack/react-query';
import { composerMentionTargets, composerText, sendWasLost } from '@whombat/client';
import { newClientId, OPTIMISTIC_PREFIX, optimisticMessage } from '@whombat/client/query';
import { sendRequestId, useSendMessage, useTheAgent, useWhombat } from '@whombat/client/react';
import {
  type Attachment,
  type ChatRoom,
  type ChatRuntime,
  type Message,
  resolveMentions,
} from '@whombat/core';
import {
  type MutableRefObject,
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { liveT } from '../../i18n/live';
import { CHAT_WORDS } from '../../i18n/shared';
import { outcomeText, refusalText } from '../conversations/refusal';
import { Composer } from '../messaging/Composer';
import { draftKeyFor, readDraft, useDraft, writeDraft } from '../messaging/drafts';
import { skillAddressNotice } from '../messaging/model';
import {
  confirmOptimisticChatThread,
  releaseOptimisticThread,
  rollbackOptimisticChatThread,
  seedOptimisticChatThread,
} from '../messaging/optimisticThreads';
import { forgetSend, pendingQuestion, rememberSend, sendFailure } from '../messaging/pendingSends';
import { simulateAgentReplies, useBurrowContext, useSend } from '../messaging/useRoom';
import { useSkillCommands } from '../messaging/useSkillCommands';
import { useStableCallback } from '../messaging/useStableCallback';
import { useUploads } from '../messaging/useUploads';
import { useComposerPrompts } from '../prompts/useComposerPrompts';

export interface InboxComposerOptions {
  burrow: string;
  /** The room's conversation; null until it is known. */
  conversationId: string | null;
  /** Chat offers the person's prompts after `/`; Feedback doesn't. */
  prompts: boolean;
  placeholder: string;
  /** A new question went through (the server's message), or a prompt posted one: its thread opens. */
  onStarted: (rootId: string) => void;
  /** Room kind for optimistic new-thread seeding (`chat` or `feedback`). */
  room?: ChatRoom;
  /** Display name for the seeded thread's `where` header before the server responds. */
  where?: string;
  /** Called synchronously on submit with the optimistic `msg_local-...` root id so the thread opens immediately. */
  onOptimisticStart?: (localId: string) => void;
  /** Called once the server confirms an optimistic thread root with its real message id. */
  onConfirmed?: (localId: string, realId: string) => void;
  /** Called if an optimistic thread send fails or is refused, with any user-facing notice. */
  onFailed?: (localId: string, notice: string | null) => void;
  /** What answers the next question in Chat: the composer's button and the choice the question carries. */
  runtimeTool?: ReactNode;
  runtime?: ChatRuntime;
  /** A new value puts the cursor in the box; undefined leaves the focus where it is. */
  focusKey?: unknown;
}

/**
 * The box of Chat's and Feedback's new chat: the one composer (`variant="chat"`), its draft kept per room, files, the
 * agent's skills and the person's prompts after `/`. Each question starts a thread, which opens. When optimistic
 * callbacks are supplied, the thread opens immediately with the local root message and swaps to the server id once
 * confirmed.
 */
export function useInboxComposer({
  burrow,
  conversationId,
  prompts: promptsHere,
  placeholder,
  onStarted,
  room,
  where,
  onOptimisticStart,
  onConfirmed,
  onFailed,
  runtimeTool = null,
  runtime,
  focusKey,
}: InboxComposerOptions): { element: ReactNode; pickFiles: ((files: File[]) => void) | null } {
  const qc = useQueryClient();
  const { queries, realtime, commands } = useWhombat();
  const { principals, me } = useBurrowContext(burrow);
  const { agent } = useTheAgent(burrow);
  const mentionables = useMemo(() => principals.filter((p) => p.kind !== 'system'), [principals]);
  // In the person's own room the agent is addressed without a mention; its skills are offered at once.
  const { skills } = useSkillCommands(burrow, true);
  const onSent = useStableCallback((m: Message) => {
    if (!m.threadRootId) onStarted(m.id);
  });
  const sender = useSend({
    burrow,
    conversationId: conversationId ?? undefined,
    principals,
    meId: me?.id,
    skills,
    agentId: agent?.id ?? null,
    onSent,
  });
  const sendMutation = useSendMessage({ burrow, conversationId: conversationId ?? '', threadRootId: null });
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const uploads = useUploads(burrow, conversationId ?? '');
  const onPosted = useStableCallback(({ rootId }: { rootId: string }) => onStarted(rootId));
  const offer = useComposerPrompts({
    burrow,
    conversationId: promptsHere ? conversationId : null,
    onPosted,
  });
  const key = draftKeyFor(qc, burrow, conversationId ?? '-');
  const [draft, setDraft] = useDraft(key);

  const submit = async (typed: string) => {
    const previous = draft;
    const files = uploads.readyIds;
    const readyAttachments = uploads.attachments
      .filter((a) => a.state === 'ready' && a.attachment && files.includes(a.attachment.id))
      .map((a) => a.attachment as Attachment);
    if (onOptimisticStart && room && conversationId && me) {
      setLocalNotice(null);
      const targets = composerMentionTargets(principals, me.id);
      const text = composerText(typed, targets);
      const addressed = agent?.id ? [agent.id] : resolveMentions(text, targets);
      const unaddressed = skills.length ? skillAddressNotice(text, skills, addressed) : null;
      if (unaddressed) {
        setLocalNotice(unaddressed);
        return;
      }
      const body = text.startsWith('//') ? text.slice(1) : text;
      const mentions = resolveMentions(body, targets);
      const clientId = newClientId();
      const optimistic: Message = {
        ...optimisticMessage({
          conversationId,
          authorId: me.id,
          text: body,
          clientId,
          mentions,
        }),
        attachments: readyAttachments,
      };
      const localId = optimistic.id;
      const requestId = sendRequestId(clientId);
      const threadWhere = where ?? CHAT_WORDS[room];
      setDraft('');
      seedOptimisticChatThread(qc, queries, {
        burrow,
        room,
        conversationId,
        where: threadWhere,
        message: optimistic,
        ...(runtime ? { runtime } : {}),
      });
      // The question shows as its thread until its delivery is settled, also when no answer comes.
      rememberSend(commands, {
        requestId,
        clientId,
        burrow,
        conversationId,
        threadRootId: null,
        message: optimistic,
        room,
        where: threadWhere,
        ...(runtime ? { runtime } : {}),
      });
      onOptimisticStart(localId);
      try {
        const result = await sendMutation.mutateAsync({
          text: body,
          attachmentIds: files.length ? files : undefined,
          mentions,
          clientId,
          ...(runtime ? { runtime } : {}),
        });
        forgetSend(commands, requestId);
        if (result.status !== 'ok') {
          const note = outcomeText(result);
          const lost = sendWasLost({ result });
          if (!lost) uploads.clearSent(files);
          else if (!readDraft(key)) writeDraft(key, previous);
          rollbackOptimisticChatThread(qc, queries, {
            burrow,
            localId,
            keepDraftIn: key,
          });
          onFailed?.(localId, note);
          return;
        }
        uploads.clearSent(files);
        const realMessage = result.data.message;
        confirmOptimisticChatThread(qc, queries, {
          burrow,
          localId,
          realMessage,
          where: threadWhere,
        });
        onConfirmed?.(localId, realMessage.id);
        if (!realtime) {
          const replier = agent?.id ?? targets.find((t) => t.kind === 'agent')?.id;
          simulateAgentReplies(
            qc,
            conversationId,
            null,
            result.data.dispatches.length && replier ? [replier] : [],
          );
        }
      } catch (err) {
        if (sendFailure(err) !== 'lost') {
          // It may have arrived, or went through without its answer: its thread stays open with the question, “Not
          // confirmed yet” and Check again, until the box's copy takes its place. Never a second copy.
          uploads.clearSent(files);
          releaseOptimisticThread(localId);
          return;
        }
        forgetSend(commands, requestId);
        const note = refusalText(err, liveT('actionText.sendFailed'), {
          notFound: liveT('messages.notAvailable'),
          forbidden: liveT('actionText.notInConversation'),
        });
        if (!readDraft(key)) writeDraft(key, previous);
        rollbackOptimisticChatThread(qc, queries, { burrow, localId, keepDraftIn: key });
        onFailed?.(localId, note);
      }
      return;
    }

    setDraft('');
    const clientId = newClientId();
    const r = room ?? 'chat';
    const outcome = await sender.submit(typed, files, {
      ...(runtime ? { runtime } : {}),
      attachments: readyAttachments,
      clientId,
      question: { room: r, where: where ?? CHAT_WORDS[r] },
    });
    // Sent files leave the box (also with a message that waits for approval or may have arrived: no second copy);
    // after a refusal or a failure the draft and the files stay for another try.
    if (outcome !== 'lost') uploads.clearSent(files);
    else if (!readDraft(key)) setDraft(previous);
    // No answer came, or it went through without one: the question opens as its own thread, “Not confirmed yet”
    // with Check again, until the box's copy takes its place.
    const unsettled =
      outcome === 'pending' ? pendingQuestion(commands, `${OPTIMISTIC_PREFIX}${clientId}`) : undefined;
    if (unsettled && conversationId) {
      seedOptimisticChatThread(qc, queries, {
        burrow,
        room: r,
        conversationId,
        where: unsettled.where ?? CHAT_WORDS[r],
        message: unsettled.message,
        ...(runtime ? { runtime } : {}),
      });
      releaseOptimisticThread(unsettled.message.id);
      onStarted(unsettled.message.id);
    }
  };

  const element = (
    <Composer
      placeholder={placeholder}
      value={draft}
      onValueChange={(v) => {
        setDraft(v);
        if (localNotice) setLocalNotice(null);
        if (sender.notice) sender.clearNotice();
        if (offer.notice) offer.clearNotice();
      }}
      onSubmit={(text) => void submit(text)}
      mentionables={mentionables}
      viewerId={me?.id}
      onPickFiles={conversationId ? uploads.pick : null}
      attachments={uploads.attachments}
      onRemoveAttachment={uploads.remove}
      onRetryAttachment={uploads.retry}
      notice={localNotice ?? sender.notice ?? offer.notice ?? null}
      skills={skills}
      prompts={offer.prompts}
      variant="chat"
      place="page"
      runtimeTool={runtimeTool}
      burrow={burrow}
      voiceKey={`room:${conversationId ?? ''}`}
      focusKey={focusKey}
    />
  );
  return { element, pickFiles: conversationId ? uploads.pick : null };
}

export interface InboxComposerProps extends InboxComposerOptions {
  /** Ref populated with `pickFiles` while mounted so parent drop zones never subscribe to draft or upload state. */
  pickFilesRef?: MutableRefObject<((files: File[]) => void) | null>;
  /** Files dropped on the room before the new-chat composer mounted, drained on mount. */
  pendingDropRef?: MutableRefObject<File[]>;
}

/** Isolated component wrapper around `useInboxComposer` so typing never re-renders the inbox thread list. */
export const InboxComposer = memo(function InboxComposer({
  pickFilesRef,
  pendingDropRef,
  ...options
}: InboxComposerProps) {
  const composer = useInboxComposer(options);
  useLayoutEffect(() => {
    if (!pickFilesRef) return;
    pickFilesRef.current = composer.pickFiles;
    return () => {
      pickFilesRef.current = null;
    };
  }, [pickFilesRef, composer.pickFiles]);
  useEffect(() => {
    if (!pendingDropRef || !composer.pickFiles || pendingDropRef.current.length === 0) return;
    const queued = pendingDropRef.current.splice(0);
    composer.pickFiles(queued);
  }, [pendingDropRef, composer.pickFiles]);
  return <>{composer.element}</>;
});
