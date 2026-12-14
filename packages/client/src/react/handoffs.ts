/**
 * What the agent handed to T3 Code from a conversation (Whombat t3code.md T3-24; app t3code-handoff.md AP-6610): the
 * conversation's hand-overs from `conversations.handoffs`, kept current by the `conversation.handoffs` frame. Web and
 * phone share it.
 */
import { replaceEqualDeep, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Handoff, JobAnswersBody, Message, ProjectWork } from '@whombat/core';
import {
  api,
  type ConversationHandoffs,
  type HandoffAnswerBody,
  type HandoffConfigureBody,
  type HandoffQueueBody,
  HandoffQueueItem,
  HandoffQueueText,
  type HandoffSendBody,
  type HandoffStopBody,
  type ProjectControlBody,
} from '@whombat/core/contracts';
import { useState } from 'react';
import type { CommitResult } from '../http/types';
import type { jobWords } from '../job';
import { projectPressed } from '../projectWork';
import { queryKeys } from '../query/keys';
import { useWhombat } from './context';
import { queryHook } from './queries';

export const useHandoffsQuery = queryHook(api.conversations.handoffs);
export const useHandoffActivityQuery = queryHook(api.conversations.handoffActivity);

const NONE: readonly Handoff[] = [];
const NO_PROJECTS: readonly ProjectWork[] = [];

/**
 * The hand-overs as read again, keeping the project cards shown when the answer has none: the box couldn't read them
 * just then, so a refresh never clears them (the frame does the same). Pure.
 */
function withKeptProjects(
  old: ConversationHandoffs | undefined,
  next: ConversationHandoffs,
): ConversationHandoffs {
  return next.projects === undefined && old?.projects && old.conversationId === next.conversationId
    ? { ...next, projects: old.projects }
    : next;
}

/** One set of options for every reader of the hand-overs, so the query keeps the cards whichever reader fetched. */
const HANDOFFS_QUERY = {
  retry: false,
  structuralSharing: (old: unknown, next: unknown) =>
    replaceEqualDeep(
      old,
      withKeptProjects(old as ConversationHandoffs | undefined, next as ConversationHandoffs),
    ),
} as const;

/**
 * The conversation's hand-overs, oldest first. Empty while they load, when asked for nothing (`conversationId` null or
 * `enabled` false), and from a Whombat that doesn't know `conversations.handoffs` yet.
 */
export function useHandoffs(
  burrow: string | null | undefined,
  conversationId: string | null | undefined,
  enabled = true,
): readonly Handoff[] {
  const { data } = useHandoffsQuery(
    burrow && conversationId && enabled ? { params: { burrow, conversationId } } : null,
    HANDOFFS_QUERY,
  );
  return data?.handoffs ?? NONE;
}

/**
 * The projects at work from the conversation, each one's live card (Whombat projects.md), from the same read as its
 * hand-overs. Empty while it loads and from a Whombat from before them; a read again that couldn't get them keeps the
 * cards shown.
 */
export function useProjectWorks(
  burrow: string | null | undefined,
  conversationId: string | null | undefined,
  enabled = true,
): readonly ProjectWork[] {
  const { data } = useHandoffsQuery(
    burrow && conversationId && enabled ? { params: { burrow, conversationId } } : null,
    HANDOFFS_QUERY,
  );
  return data?.projects ?? NO_PROJECTS;
}

/**
 * Live activity items and queued messages of one T3 Code job, loaded through the Whombat box when the person opens
 * Activity (works away from LAN).
 */
export function useHandoffActivity(
  burrow: string | null | undefined,
  conversationId: string | null | undefined,
  handoffId: string | null | undefined,
  enabled: boolean,
) {
  return useHandoffActivityQuery(
    burrow && conversationId && handoffId && enabled
      ? { params: { burrow, conversationId, handoffId } }
      : null,
    {
      retry: false,
      staleTime: 2_000,
      refetchInterval: enabled ? 3_500 : false,
    },
  );
}

/** Read the whole message on every Edit. The live preview must never seed or replace the draft. */
export function useJobQueue(
  burrow: string,
  conversationId: string,
  handoffId: string,
  feedback: {
    words: ReturnType<typeof jobWords>['queue'];
    success: (message: string) => void;
    failure: (message: string) => void;
    blocked: (outcome: Exclude<CommitResult<ConversationHandoffs>, { status: 'ok' }>) => void;
  },
) {
  const { queue } = useJobActions(burrow, conversationId);
  const { words, success, failure, blocked } = feedback;
  const { client } = useWhombat();
  const [draft, setDraft] = useState('');
  const read = useMutation({
    mutationFn: async (queuedRunId: string) => {
      const item = await client.conversations.handoffQueueItem({
        params: { burrow, conversationId, handoffId, queuedRunId },
      });
      if (item.queuedRunId !== queuedRunId) throw new Error('Unexpected queued message');
      return HandoffQueueItem.parse(item);
    },
    onSuccess: (item) => setDraft(item.text),
    onError: () => failure(words.unreadable),
    gcTime: 0,
  });
  const busy = read.isPending || queue.isPending;
  const tooLong = !HandoffQueueText.safeParse(draft).success;
  const canSave = !busy && !tooLong && !!draft.trim();
  function close() {
    read.reset();
    setDraft('');
  }
  async function run(action: HandoffQueueBody['action'], queuedRunId: string) {
    if (busy || (action === 'edit' && (!canSave || read.data?.queuedRunId !== queuedRunId))) return;
    try {
      const result = await queue.mutateAsync({
        handoffId,
        action,
        queuedRunId,
        ...(action === 'edit' ? { text: draft, revision: read.data?.revision } : {}),
      });
      if (result.status !== 'ok') return blocked(result);
      if (action === 'edit') close();
      success(action === 'promote' ? words.promoted : action === 'edit' ? words.edited : words.cancelled);
    } catch {
      failure(
        action === 'promote' ? words.promoteFailed : action === 'edit' ? words.editFailed : words.failed,
      );
    }
  }
  return {
    begin: read.mutate,
    editingId: read.data?.queuedRunId,
    draft,
    setDraft,
    tooLong,
    close,
    run,
    busy,
    canSave,
  };
}

/**
 * The person's actions on a job handed to T3 Code (answering, steering/queuing, stopping, queue edits, switching
 * model): each answers with the conversation's hand-overs, which replace the cached list at once (the frame follows).
 */
export function useJobActions(burrow: string, conversationId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const keep = (result: CommitResult<ConversationHandoffs>) => {
    if (result.status !== 'ok') return;
    qc.setQueryData<ConversationHandoffs>(
      queryKeys.endpoint(api.conversations.handoffs, { params: { burrow, conversationId } }),
      (old) => withKeptProjects(old, result.data),
    );
  };
  const answer = useMutation<CommitResult<ConversationHandoffs>, Error, HandoffAnswerBody>({
    mutationFn: (body) =>
      client.request(api.conversations.handoffAnswer, { params: { burrow, conversationId }, body }),
    onSuccess: keep,
  });
  const send = useMutation<CommitResult<ConversationHandoffs>, Error, HandoffSendBody>({
    mutationFn: (body) =>
      client.request(api.conversations.handoffSend, { params: { burrow, conversationId }, body }),
    onSuccess: keep,
  });
  const stop = useMutation<CommitResult<ConversationHandoffs>, Error, HandoffStopBody>({
    mutationFn: (body) =>
      client.request(api.conversations.handoffStop, { params: { burrow, conversationId }, body }),
    onSuccess: keep,
  });
  const queue = useMutation<CommitResult<ConversationHandoffs>, Error, HandoffQueueBody>({
    mutationFn: (body) =>
      client.request(api.conversations.handoffQueue, { params: { burrow, conversationId }, body }),
    onSuccess: keep,
  });
  const configure = useMutation<CommitResult<ConversationHandoffs>, Error, HandoffConfigureBody>({
    mutationFn: (body) =>
      client.request(api.conversations.handoffConfigure, { params: { burrow, conversationId }, body }),
    onSuccess: keep,
  });
  return { answer, send, stop, queue, configure };
}

/**
 * The press of the person a project is for on its card (Whombat projects.md): Pause, Carry on or Try again. The card
 * changes at once, as it will look, and the answer's hand-overs replace it; a press that didn't go through puts the card
 * back and reads it again (it may have moved meanwhile).
 */
export function useProjectControl(burrow: string, conversationId: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const key = queryKeys.endpoint(api.conversations.handoffs, { params: { burrow, conversationId } });
  const undo = (before: ConversationHandoffs | undefined) => {
    if (before) qc.setQueryData<ConversationHandoffs>(key, before);
    void qc.invalidateQueries({ queryKey: key });
  };
  return useMutation<
    CommitResult<ConversationHandoffs>,
    Error,
    ProjectControlBody,
    { before: ConversationHandoffs | undefined }
  >({
    mutationFn: (body) =>
      client.request(api.conversations.projectControl, { params: { burrow, conversationId }, body }),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<ConversationHandoffs>(key);
      if (before?.projects) {
        const at = new Date().toISOString();
        qc.setQueryData<ConversationHandoffs>(key, {
          ...before,
          projects: before.projects.map((p) =>
            p.id === body.projectId ? projectPressed(p, body.action, at) : p,
          ),
        });
      }
      return { before };
    },
    onError: (_err, _body, context) => undo(context?.before),
    onSuccess: (result, _body, context) => {
      if (result.status !== 'ok') return undo(context?.before);
      qc.setQueryData<ConversationHandoffs>(key, (old) => withKeptProjects(old, result.data));
    },
  });
}

/**
 * The person's answers to what a job's result message left for them, sent together (Whombat t3code.md T3-60): T3 Code
 * carries them out in one run. Answers with the message as it is now (its `jobResult.sends` has them); the
 * `message.updated` frame follows.
 */
export function useJobAnswers(burrow: string) {
  const { client } = useWhombat();
  return useMutation<CommitResult<{ message: Message }>, Error, { messageId: string } & JobAnswersBody>({
    mutationFn: ({ messageId, answers }) =>
      client.request(api.messages.jobAnswers, { params: { burrow, messageId }, body: { answers } }),
  });
}
