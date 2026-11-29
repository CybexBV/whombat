/**
 * Channels (session minor 24; Whombat members-channels.md): rooms the owner makes that everyone on the Whombat shares,
 * threaded like Chat. Everyone lists them and their threads, reads and settles threads and keeps their own read markers;
 * only the owner makes, renames, archives and sets one up. Messages in a channel go through `messages.*` as in any
 * conversation. Session ops too (`channels.*`), and on a member's session among the few it resolves.
 */
import { z } from 'zod';
import { CHAT_THREADS_LIMIT_MAX, ChatThread } from '../domain/conversation.js';
import { AssistantListens, Channel, ChannelName, ChannelPerson, ChannelTopic } from '../domain/members.js';
import { ConversationId, MessageId } from '../ids.js';
import { BurrowParam, endpoint, QueryBool } from './endpoint.js';
import {
  ChatThreadsQuery,
  ChatThreadsResponse,
  ChatUnreadResponse,
  ReadThreadBody,
  ReadThreadResponse,
  SettleThreadBody,
} from './home.js';

const B = z.object({ burrow: BurrowParam });
const ChannelParams = B.extend({ conversationId: ConversationId });
const ChannelThreadParams = ChannelParams.extend({ rootId: MessageId });

/** `channels.list`: the channels that aren't archived, or with `archived` only the archived ones. */
export const ChannelsListQuery = z.object({ archived: QueryBool.optional() });
export type ChannelsListQuery = z.input<typeof ChannelsListQuery>;
/** By name. */
export const ChannelsListResponse = z.object({ channels: z.array(Channel) });
export type ChannelsListResponse = z.infer<typeof ChannelsListResponse>;

/** A new channel (the owner only): its name and, if given, its topic. */
export const CreateChannelBody = z.object({ name: ChannelName, topic: ChannelTopic.optional() });
export type CreateChannelBody = z.input<typeof CreateChannelBody>;
export const ChannelResponse = z.object({ channel: Channel });
export type ChannelResponse = z.infer<typeof ChannelResponse>;

/** A channel's name, topic, when the assistant answers there and whether it is archived (the owner only). */
export const UpdateChannelBody = z
  .object({
    name: ChannelName.optional(),
    topic: ChannelTopic.optional(),
    assistantListens: AssistantListens.optional(),
    archived: z.boolean().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Change at least one thing.');
export type UpdateChannelBody = z.input<typeof UpdateChannelBody>;

/**
 * A channel's thread: a Chat thread without its room. A channel's threads are nobody's own, so none carries a runtime
 * choice; `waiting` says something in it waits for the owner.
 */
export const ChannelThread = ChatThread.omit({ room: true, place: true, code: true });
export type ChannelThread = z.infer<typeof ChannelThread>;

/** `channels.threads`' query: `chats.threads`' without the room (the channel is in the path). */
export const ChannelThreadsQuery = ChatThreadsQuery.omit({ room: true, place: true });
export type ChannelThreadsQuery = z.input<typeof ChannelThreadsQuery>;
/** Newest `lastAt` first; `next` is the `before` of the next page, null on the last. */
export const ChannelThreadsResponse = ChatThreadsResponse.extend({
  threads: z.array(ChannelThread).max(CHAT_THREADS_LIMIT_MAX),
});
export type ChannelThreadsResponse = z.infer<typeof ChannelThreadsResponse>;

/** The thread as it is now, after `channels.settle`. */
export const SettleChannelThreadResponse = z.object({ thread: ChannelThread });
export type SettleChannelThreadResponse = z.infer<typeof SettleChannelThreadResponse>;

/** Everyone a channel's messages can come from: the owner, the members (removed ones too) and the assistant. */
export const ChannelPeopleResponse = z.object({ people: z.array(ChannelPerson) });
export type ChannelPeopleResponse = z.infer<typeof ChannelPeopleResponse>;

export const channelEndpoints = {
  list: endpoint({
    id: 'channels.list',
    method: 'GET',
    path: '/burrows/:burrow/channels',
    summary:
      'The Whombat’s channels by name, with the caller’s own unread threads and mentions; the archived ones with `archived` (session minor 24).',
    params: B,
    query: ChannelsListQuery,
    response: ChannelsListResponse,
  }),
  create: endpoint({
    id: 'channels.create',
    method: 'POST',
    path: '/burrows/:burrow/channels',
    summary: 'Make a channel everyone on the Whombat sees (the owner only).',
    params: B,
    body: CreateChannelBody,
    response: ChannelResponse,
    status: 201,
  }),
  update: endpoint({
    id: 'channels.update',
    method: 'PATCH',
    path: '/burrows/:burrow/channels/:conversationId',
    summary:
      'Rename a channel, change its topic, whether the assistant answers every message there, or archive it or bring it back (the owner only).',
    params: ChannelParams,
    body: UpdateChannelBody,
    response: ChannelResponse,
  }),
  people: endpoint({
    id: 'channels.people',
    method: 'GET',
    path: '/burrows/:burrow/channels/people',
    summary:
      'Everyone a channel’s messages can come from, with their names and faces: the owner, the members and the assistant.',
    params: B,
    response: ChannelPeopleResponse,
  }),
  threads: endpoint({
    id: 'channels.threads',
    method: 'GET',
    path: '/burrows/:burrow/channels/:conversationId/threads',
    summary:
      'A channel’s threads, newest activity first, the open or the settled ones; paged by `before`, as Chat’s.',
    params: ChannelParams,
    query: ChannelThreadsQuery,
    response: ChannelThreadsResponse,
  }),
  unread: endpoint({
    id: 'channels.unread',
    method: 'GET',
    path: '/burrows/:burrow/channels/:conversationId/unread',
    summary: 'Which open threads of a channel have something the caller hasn’t read, and how much.',
    params: ChannelParams,
    response: ChatUnreadResponse,
  }),
  readThread: endpoint({
    id: 'channels.readThread',
    method: 'POST',
    path: '/burrows/:burrow/channels/:conversationId/threads/:rootId/read',
    summary: 'Mark a channel’s thread read up to a message, for the caller only; never moves back.',
    params: ChannelThreadParams,
    body: ReadThreadBody,
    response: ReadThreadResponse,
  }),
  markUnread: endpoint({
    id: 'channels.markUnread',
    method: 'POST',
    path: '/burrows/:burrow/channels/:conversationId/threads/:rootId/unread',
    summary:
      'Mark a channel’s thread unread for the caller: its newest message from someone else counts as new again.',
    params: ChannelThreadParams,
    response: ReadThreadResponse,
  }),
  settle: endpoint({
    id: 'channels.settle',
    method: 'PUT',
    path: '/burrows/:burrow/channels/:conversationId/threads/:rootId/settled',
    summary:
      'Settle a channel’s thread for everyone, or open a settled one again. Refused while the assistant works on it or something in it waits for the owner.',
    params: ChannelThreadParams,
    body: SettleThreadBody,
    response: SettleChannelThreadResponse,
  }),
};
