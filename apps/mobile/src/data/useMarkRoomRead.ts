/**
 * Mark all as read for a room in the Chat tab's list (app members-channels.md): every open thread with something new
 * in the owner's Chat or in a channel is read up to its newest message, as opening each one would. What is new comes
 * from the box (`chats.unread`, `channels.unread`), the newest message from each thread's newest page; reading goes
 * through the same calls the inbox's Mark as read uses, so the counts follow at once.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useReadChannelThread, useReadThread, useWhombat } from '@whombat/client/react';
import { api, type ChatUnreadResponse, type ThreadView } from '@whombat/core';
import { useCallback } from 'react';
import { errorText, showFailure } from '../screens/feedback';
import { useBurrowBase } from './BurrowProvider';
import { threadQuery } from './threadPages';

export function useMarkRoomRead(
  locale?: string | null,
): (room: { conversationId: string; channel: boolean }) => void {
  const qc = useQueryClient();
  const { queries } = useWhombat();
  const { slug } = useBurrowBase();
  const readChat = useReadThread(slug);
  const readChannel = useReadChannelThread(slug);
  return useCallback(
    ({ conversationId, channel }) => {
      const unread: Promise<ChatUnreadResponse> = channel
        ? qc.fetchQuery(
            queries.endpoint(api.channels.unread, {
              params: { burrow: slug, conversationId: conversationId as never },
            }),
          )
        : qc.fetchQuery(
            queries.endpoint(api.chats.unread, { params: { burrow: slug }, query: { room: 'chat' } }),
          );
      const read = channel ? readChannel : readChat;
      void unread
        .then((data) =>
          Promise.all(
            data.threads.map((t) =>
              qc
                .fetchQuery(
                  queries.endpoint(api.messages.thread, {
                    params: { burrow: slug, messageId: t.rootId },
                    query: threadQuery(),
                  }),
                )
                .then((view: ThreadView) => {
                  const last = view.replies.at(-1)?.id ?? view.root.id;
                  read({ conversationId, rootId: t.rootId, messageId: last });
                }),
            ),
          ),
        )
        // The person asked for it (Mark all as read): a failure is an alert they tap away.
        .catch((error: unknown) => showFailure(errorText(error, locale), locale));
    },
    [qc, queries, slug, readChat, readChannel, locale],
  );
}
