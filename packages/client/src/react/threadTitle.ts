/**
 * A thread's title from the apps (Whombat thread-titles.md, session minor 134): whether the Whombat gives titles, a
 * person's own name for a thread (`chats.renameThread`, `channels.renameThread`) and a new title from the whole thread
 * (`chats.retitleThread`, `channels.retitleThread`). Shared by the web's row menu and the phone's long press.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RetitleOutcome, ThreadTitle } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { protocolAtLeast, THREAD_TITLES_MINOR } from '@whombat/protocol/session';
import { threadTitleWords } from '../chat/title';
import { ApiError } from '../http/errors';
import type { CommitResult } from '../http/types';
import { applyThreadTitle, cachedThreadTitle } from '../query/chatThreads';
import { wentThrough } from '../session/types';
import { useSessionProtocol, useWhombat } from './context';

/** Whether the Whombat gives threads titles and takes Rename and Refresh title (session minor 134). */
export function useThreadTitles(): boolean {
  return protocolAtLeast(useSessionProtocol(), THREAD_TITLES_MINOR);
}

/** Which thread: its first message, and its channel when it is a channel's (else the caller's Chat or Feedback). */
export interface ThreadTitleTarget {
  rootId: string;
  /** The channel's conversation id; absent or null for a thread of the caller's Chat or Feedback room. */
  channel?: string | null;
}

/** The server's own words for a refusal, else the fallback. */
function refusalText(outcome: unknown, fallback: string): string {
  if (outcome instanceof ApiError && outcome.status < 500 && outcome.message) return outcome.message;
  if (outcome && typeof outcome === 'object' && 'status' in outcome) {
    const o = outcome as { status: unknown; message?: unknown };
    if (o.status === 'blocked' && typeof o.message === 'string' && o.message) return o.message;
  }
  return fallback;
}

/**
 * Renames a thread (`title`), or gives it Whombat's title again (`title` null): the lists show the name at once and put
 * the one before back when the Whombat refuses or the request fails (`onRefused` with what to say).
 */
export function useRenameThread(
  burrow: string,
  options: { locale?: string | null; onRefused?: (text: string) => void } = {},
) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    CommitResult<{ thread: { title?: ThreadTitle | null } }>,
    Error,
    ThreadTitleTarget & { title: string | null },
    { before: ThreadTitle | null | undefined }
  >({
    mutationFn: ({ rootId, channel, title }) =>
      channel
        ? client.request(api.channels.renameThread, {
            params: { burrow, conversationId: channel as never, rootId: rootId as never },
            body: { title },
          })
        : client.request(api.chats.renameThread, {
            params: { burrow, rootId: rootId as never },
            body: { title },
          }),
    onMutate: ({ rootId, title }) => {
      const before = cachedThreadTitle(qc, rootId);
      // A name shows at once; Whombat's title again shows the first line until the new title comes.
      applyThreadTitle(qc, { rootId, title: title ? { text: title, by: 'person' } : null });
      return { before };
    },
    onSuccess: (result, { rootId }, context) => {
      if (result.status === 'ok') {
        applyThreadTitle(qc, { rootId, title: result.data.thread.title ?? null });
        return;
      }
      if (context?.before !== undefined) applyThreadTitle(qc, { rootId, title: context.before });
      options.onRefused?.(refusalText(result, threadTitleWords(options.locale).couldntRename));
    },
    onError: (error, { rootId }, context) => {
      if (wentThrough(error)) return;
      if (context?.before !== undefined) applyThreadTitle(qc, { rootId, title: context.before });
      options.onRefused?.(refusalText(error, threadTitleWords(options.locale).couldntRename));
    },
  });
}

/**
 * Asks Whombat for a new title from the whole thread (Refresh title). The answer comes once the title is made or after
 * a short wait; `onDone` hears how it came out (`retitleToast` says what to tell the person), and the list shows a new
 * title in place. A failure counts as `failed`.
 */
export function useRetitleThread(
  burrow: string,
  options: { onDone?: (outcome: RetitleOutcome, target: ThreadTitleTarget) => void } = {},
) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    CommitResult<{ thread: { rootId: string; title?: ThreadTitle | null }; outcome: RetitleOutcome }>,
    Error,
    ThreadTitleTarget
  >({
    mutationFn: ({ rootId, channel }) =>
      channel
        ? client.request(api.channels.retitleThread, {
            params: { burrow, conversationId: channel as never, rootId: rootId as never },
          })
        : client.request(api.chats.retitleThread, { params: { burrow, rootId: rootId as never } }),
    onSuccess: (result, target) => {
      if (result.status !== 'ok') {
        options.onDone?.('failed', target);
        return;
      }
      if (result.data.outcome === 'new')
        applyThreadTitle(qc, { rootId: target.rootId, title: result.data.thread.title ?? null });
      options.onDone?.(result.data.outcome, target);
    },
    onError: (error, target) => {
      if (wentThrough(error)) return;
      options.onDone?.('failed', target);
    },
  });
}
