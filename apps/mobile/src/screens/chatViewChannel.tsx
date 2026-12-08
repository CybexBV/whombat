/**
 * What a chat view does differently in a channel (Whombat members-channels.md; app members-channels.md):
 * its threads' unread counts and read markers are a channel's (`channels.*`), and the box lists the people of the
 * channels after `@`. Chat and Feedback keep their own.
 */

import {
  useChannelPeople,
  useChannelUnread,
  useReadChannelThread,
  useReadThread,
  useThreadUnread,
} from '@whombat/client/react';
import type { ChatRoom } from '@whombat/core';
import type { ReactNode } from 'react';
import { MentionSuggestions } from '../ui/mentionSuggestions';

/** The room's threads with something new, and marking one read: Chat's or Feedback's, or the channel's. */
export function useRoomThreadReads(
  slug: string,
  chatRoom: ChatRoom | null | undefined,
  conversationId: string | null,
  channel: boolean,
) {
  const chatUnread = useThreadUnread(slug, chatRoom ?? 'chat', !!chatRoom && !channel);
  const channelUnread = useChannelUnread(slug, conversationId, channel);
  const readChatThread = useReadThread(slug);
  const readChannelThread = useReadChannelThread(slug);
  return {
    threadUnread: channel ? channelUnread : chatUnread,
    readThread: channel ? readChannelThread : readChatThread,
  };
}

/** Over the box: the prompts' list where it shows, else in a channel the people matching the `@word` being typed. */
export function useComposerAbove(
  slug: string,
  channel: boolean,
  viewerId: string,
  fill: (text: string) => void,
  prompts: ((typed: string, maxHeight?: number) => ReactNode) | undefined,
): ((typed: string, maxHeight?: number) => ReactNode) | undefined {
  const people = useChannelPeople(channel ? slug : null).data?.people;
  if (prompts || !channel || !people) return prompts;
  return (typed, maxHeight) => (
    <MentionSuggestions
      text={typed}
      people={people}
      viewerId={viewerId}
      {...(maxHeight !== undefined ? { maxHeight } : {})}
      onPick={fill}
    />
  );
}
