/**
 * Settling a send whose delivery wasn't confirmed (`pendingSends.ts`): the box's copy of a new question takes the local
 * thread's place wherever it shows, and Send again sends what the box never got exactly as it was sent the first time.
 */
import { useQueryClient } from '@tanstack/react-query';
import type { CommitResult } from '@whombat/client';
import { confirmOptimisticMessage, rollbackOptimisticMessage } from '@whombat/client/query';
import { sendRequestId, useMessagesInfinite, useWhombat } from '@whombat/client/react';
import type { ChatRoom, ChatThread, Message } from '@whombat/core';
import type { SendMessageBody, SendMessageResponse } from '@whombat/core/contracts';
import { useEffect, useMemo, useRef } from 'react';
import { useSearchUpdate } from '../../app/routing/navigation';
import { liveT } from '../../i18n/live';
import { useToastIfAny } from '../../lib/toast';
import { outcomeText, refusalText } from '../conversations/refusal';
import { draftKeyFor, readDraft, writeDraft } from './drafts';
import { confirmOptimisticChatThread, rollbackOptimisticChatThread } from './optimisticThreads';
import {
  forgetSend,
  type PendingSend,
  pendingSend,
  readSendAgain,
  sendArrived,
  sendFailure,
  storedCopy,
  usePendingSends,
  withPendingRows,
} from './pendingSends';
import { useStableCallback } from './useStableCallback';

type SearchUpdate = ReturnType<typeof useSearchUpdate>;

/** The box has the question: its own thread opens in the local one's place. */
function useOpenStoredQuestion() {
  const qc = useQueryClient();
  const { queries, commands } = useWhombat();
  const updateSearch = useSearchUpdate();
  return useStableCallback((send: PendingSend, real: Message) => {
    // Another view of the same question may have opened it already.
    if (!pendingSend(commands, send.requestId)) return;
    const localId = send.message.id;
    confirmOptimisticMessage(qc, send.clientId, real);
    confirmOptimisticChatThread(qc, queries, {
      burrow: send.burrow,
      localId,
      realMessage: real,
      where: send.where ?? '',
    });
    sendArrived(commands, send.requestId);
    void updateSearch((s) => (s.thread === localId ? { ...s, thread: real.id } : s), { replace: true });
  });
}

/** Back to the new chat, in place of a question that isn't there. */
function leaveQuestion(updateSearch: SearchUpdate, localId: string, fresh: boolean) {
  void updateSearch(
    (s) =>
      s.thread === localId
        ? {
            ...s,
            thread: undefined,
            focus: undefined,
            // In All Whombats the thread's source leaves with it. The list keeps its own Private scope.
            ...(!s.channel && { source: undefined }),
            ...(fresh ? { new: 1 } : { box: undefined }),
          }
        : s,
    { replace: true },
  );
}

/**
 * The conversation's new questions whose call is over without the box's copy: while there are any, its newest
 * messages are read (live events and refetches keep them current), and a question found there by its client id opens
 * as the box's thread. A question the box says went through but that a read started afterwards doesn't show leaves
 * without its words coming back: the box has it, and the room's list shows it.
 */
export function useStoredQuestions(burrow: string, conversationId: string | null | undefined) {
  const { commands, queries } = useWhombat();
  const qc = useQueryClient();
  const updateSearch = useSearchUpdate();
  const questions = usePendingSends(commands, conversationId ?? undefined, null);
  const waiting = useMemo(
    () => questions.filter((s) => !!s.room && !!commands?.get(s.requestId)?.settled),
    [questions, commands],
  );
  const history = useMessagesInfinite(
    waiting.length && conversationId ? { params: { burrow, conversationId } } : null,
  );
  const open = useOpenStoredQuestion();
  const read = history.isSuccess && !history.isFetching ? history.data : undefined;
  const confirmed = useMemo(() => {
    const copies = new Map<string, Message>();
    if (!history.data || !waiting.length) return copies;
    const messages = history.data.pages.flatMap((page) => page.messages);
    for (const send of waiting) {
      const copy = storedCopy(messages, send);
      if (copy) copies.set(send.message.id, copy);
    }
    return copies;
  }, [waiting, history.data]);
  const refetch = history.refetch;
  const readAgain = useRef(new Set<string>());
  useEffect(() => {
    if (!read || !commands) return;
    for (const send of waiting) {
      const real = confirmed.get(send.message.id);
      if (real) {
        open(send, real);
        continue;
      }
      if (commands.get(send.requestId)?.phase !== 'completed' || readAgain.current.has(send.requestId))
        continue;
      readAgain.current.add(send.requestId);
      void refetch().then((again) => {
        if (!again.isSuccess || !pendingSend(commands, send.requestId)) return;
        if (again.data.pages.some((page) => storedCopy(page.messages, send))) return;
        const localId = send.message.id;
        rollbackOptimisticChatThread(qc, queries, {
          burrow,
          localId,
          keepDraftIn: draftKeyFor(qc, burrow, send.conversationId),
        });
        sendArrived(commands, send.requestId);
        leaveQuestion(updateSearch, localId, false);
      });
    }
  }, [read, waiting, confirmed, commands, open, refetch, qc, queries, burrow, updateSearch]);
  return { questions, confirmed };
}

/** A refetch can replace the whole list. Keep unsettled messages until their stored copies arrive. */
export function useMessagesWithPending(
  read: Message[],
  conversationId: string | undefined,
  threadRootId: string | null | undefined,
): Message[] {
  const { commands } = useWhombat();
  const unsettled = usePendingSends(commands, conversationId, threadRootId);
  useEffect(() => {
    for (const p of unsettled) {
      if (!p.room && storedCopy(read, p)) sendArrived(commands, p.requestId);
    }
  }, [read, unsettled, commands]);
  return useMemo(() => {
    const missing = unsettled.filter(
      (p) => !p.room && !read.some((m) => m.clientId === p.clientId && m.authorId === p.message.authorId),
    );
    return missing.length ? [...read, ...missing.map((p) => p.message)] : read;
  }, [read, unsettled]);
}

/** A refusal may come from a delivery check or a retry. Keep anything typed since the first attempt. */
function useReturnDraft() {
  const { commands, queries } = useWhombat();
  const qc = useQueryClient();
  const updateSearch = useSearchUpdate();
  return useStableCallback((requestId: string) => {
    const send = pendingSend(commands, requestId);
    if (!send) return;
    const { burrow, conversationId, threadRootId, message } = send;
    const key = draftKeyFor(qc, burrow, threadRootId ? 'thread' : conversationId, threadRootId);
    forgetSend(commands, requestId);
    rollbackOptimisticMessage(qc, conversationId, send.clientId);
    if (send.room && !threadRootId) {
      rollbackOptimisticChatThread(qc, queries, { burrow, localId: message.id, keepDraftIn: key });
      leaveQuestion(updateSearch, message.id, true);
    }
    const there = readDraft(key);
    if (message.text) writeDraft(key, there ? `${message.text}\n\n${there}` : message.text);
  });
}

/**
 * Send again, offered only for what the tracker found the box never got (`not_delivered`): the tracked request goes
 * again with the same id and input (its client id, files, thread and what answers it), whatever is still on screen.
 * The box answers it as it would have the first time; a refusal gives the words back to the box they came from.
 */
export function useSendActions() {
  const { client, commands, queries } = useWhombat();
  const qc = useQueryClient();
  const toast = useToastIfAny();
  const updateSearch = useSearchUpdate();
  const open = useOpenStoredQuestion();
  const giveBack = useReturnDraft();
  const onResend = useStableCallback((message: Message) => {
    if (!commands || !message.clientId) return;
    const clientId = message.clientId;
    const requestId = sendRequestId(clientId);
    const command = commands.get(requestId);
    if (command?.phase !== 'not_delivered') return;
    const send = pendingSend(commands, requestId);
    const { params, body } = command.input as unknown as {
      params: { burrow: string; conversationId: string };
      body: SendMessageBody;
    };
    const conversationId = params.conversationId;
    const threadRootId = body.threadRootId ?? null;
    // A new question of Chat or Feedback (its own thread), not a message in a room.
    const question = send?.room && !threadRootId ? send : null;
    commands.begin({ requestId, endpoint: command.endpoint, input: command.input, label: command.label });
    void (async () => {
      let result: CommitResult<SendMessageResponse>;
      try {
        result = await client.messages.send({
          params,
          body,
          requestId,
          onProgress: (phase) => commands.progress(requestId, phase),
        });
      } catch (error) {
        if (!commands.get(requestId)) return;
        commands.settle(requestId, { ok: false, error });
        const end = sendFailure(error);
        // Even when the reply was lost again, a fresh read can find the stored copy.
        if (end !== 'lost') readSendAgain(qc, { conversationId, threadRootId });
        else {
          if (commands.get(requestId)?.phase === 'not_delivered') toast?.show(liveT('actionText.sendFailed'));
          else {
            giveBack(requestId);
            toast?.show(
              refusalText(error, liveT('actionText.sendFailed'), {
                notFound: liveT('messages.notAvailable'),
                forbidden: liveT('actionText.notInConversation'),
              }),
            );
          }
        }
        return;
      }
      if (!commands.get(requestId)) return;
      commands.settle(requestId, { ok: true });
      if (result.status !== 'ok') {
        // Waiting for a person's approval goes once approved; blocked doesn't go: either way not from here.
        if (result.status === 'pending_approval') {
          forgetSend(commands, requestId);
          rollbackOptimisticMessage(qc, conversationId, clientId);
          if (question) {
            rollbackOptimisticChatThread(qc, queries, {
              burrow: params.burrow,
              localId: question.message.id,
              keepDraftIn: draftKeyFor(qc, params.burrow, conversationId),
            });
            leaveQuestion(updateSearch, question.message.id, true);
          }
        } else giveBack(requestId);
        toast?.show(outcomeText(result));
        return;
      }
      const real = result.data.message;
      readSendAgain(qc, { conversationId, threadRootId });
      if (question) open(question, real);
      else {
        confirmOptimisticMessage(qc, clientId, real);
        sendArrived(commands, requestId);
      }
    })();
  });
  return useMemo(() => ({ onResend, onRejected: giveBack }), [onResend, giveBack]);
}

/**
 * A room's Threads list with its new questions whose delivery isn't settled, also after the list was read again; each
 * gives way to the box's copy as it turns up.
 */
export function useThreadsWithUnsettled(
  burrow: string,
  room: ChatRoom,
  conversationId: string | null | undefined,
  threads: readonly ChatThread[],
): readonly ChatThread[] {
  const { questions, confirmed } = useStoredQuestions(burrow, conversationId);
  return useMemo(
    () => withPendingRows(threads, questions, room, confirmed),
    [threads, questions, room, confirmed],
  );
}
