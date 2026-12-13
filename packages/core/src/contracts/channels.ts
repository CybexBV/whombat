/**
 * Channels (session minor 24; Whombat members-channels.md): rooms the owner or an admin makes, threaded like Chat, open
 * to everyone on the Whombat or (minor 26) only to the members picked. Everyone lists the channels they see and their
 * threads, reads and settles threads and keeps their own read markers; only the owner and admins make, rename, archive
 * and set one up, and (minor 126) only the owner deletes an archived one for good. Messages in a channel go through
 * `messages.*` as in any
 * conversation. Session ops too (`channels.*`), and on a member's session among the few it resolves.
 */
import { z } from 'zod';
import { CHAT_THREADS_LIMIT_MAX, ChatThread, NotifyLevel } from '../domain/conversation.js';
import {
  AssistantListens,
  Channel,
  ChannelName,
  ChannelPerson,
  ChannelTopic,
  ChannelVisibility,
  MEMBERS_MAX,
} from '../domain/members.js';
import { RenameThreadBody } from '../domain/thread-title.js';
import { ConversationId, MessageId, PrincipalId } from '../ids.js';
import { BurrowParam, endpoint, QueryBool } from './endpoint.js';
import {
  ChatThreadsQuery,
  ChatThreadsResponse,
  ChatUnreadResponse,
  ReadThreadBody,
  ReadThreadResponse,
  RenameThreadResponse,
  RetitleThreadResponse,
  SettleThreadBody,
  SettleThreadResponse,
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

/**
 * The members a `picked` channel shows to (minor 26): the whole list, replacing the one before. Admins and the owner
 * see every channel, so they aren't listed; a removed member or an id that isn't a member of this Whombat is refused.
 */
export const ChannelMemberIds = z.array(PrincipalId).max(MEMBERS_MAX);

/**
 * A new channel (the owner or an admin): its name and, if given, its topic; from minor 26 who sees it (`everyone` when
 * left out) and, for `picked`, which members. An app sends `visibility` and `memberIds` only to a box at minor 26 or
 * later: an older one would drop them and open the channel to everyone.
 */
export const CreateChannelBody = z.object({
  name: ChannelName,
  topic: ChannelTopic.optional(),
  visibility: ChannelVisibility.optional(),
  memberIds: ChannelMemberIds.optional(),
});
export type CreateChannelBody = z.input<typeof CreateChannelBody>;
export const ChannelResponse = z.object({ channel: Channel });
export type ChannelResponse = z.infer<typeof ChannelResponse>;

/**
 * A channel's name, topic, when the assistant answers there, whether it is archived and (minor 26) who sees it (the
 * owner or an admin). `memberIds` replaces the picked members; a member taken out stops seeing it at once.
 */
export const UpdateChannelBody = z
  .object({
    name: ChannelName.optional(),
    topic: ChannelTopic.optional(),
    assistantListens: AssistantListens.optional(),
    archived: z.boolean().optional(),
    visibility: ChannelVisibility.optional(),
    memberIds: ChannelMemberIds.optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Change at least one thing.');
export type UpdateChannelBody = z.input<typeof UpdateChannelBody>;

/**
 * `channels.delete` (minor 126): the channel that went and how many messages went with it. Refused (`conflict`) while
 * it isn't archived (`channel_not_archived`) or while something in it is still going on or waits for someone
 * (`channel_busy`).
 */
export const DeleteChannelResponse = z.object({
  conversationId: ConversationId,
  removed: z.number().int().nonnegative(),
});
export type DeleteChannelResponse = z.infer<typeof DeleteChannelResponse>;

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
export const SettleChannelThreadResponse = SettleThreadResponse.extend({ thread: ChannelThread });
export type SettleChannelThreadResponse = z.infer<typeof SettleChannelThreadResponse>;
/** `channels.renameThread`'s answer: `chats.renameThread`'s with a channel's thread. */
export const RenameChannelThreadResponse = RenameThreadResponse.extend({ thread: ChannelThread });
export type RenameChannelThreadResponse = z.infer<typeof RenameChannelThreadResponse>;
/** `channels.retitleThread`'s answer: `chats.retitleThread`'s with a channel's thread. */
export const RetitleChannelThreadResponse = RetitleThreadResponse.extend({ thread: ChannelThread });
export type RetitleChannelThreadResponse = z.infer<typeof RetitleChannelThreadResponse>;

/** Everyone a channel's messages can come from: the owner, the members (removed ones too) and the assistant. */
export const ChannelPeopleResponse = z.object({ people: z.array(ChannelPerson) });
export type ChannelPeopleResponse = z.infer<typeof ChannelPeopleResponse>;

/**
 * `channels.setNotify` (minor 27): what the caller hears about a channel, their own choice (owner, admin or member);
 * null goes back to the default (`all`).
 */
export const SetChannelNotifyBody = z.object({ notify: NotifyLevel.nullable() });
export type SetChannelNotifyBody = z.infer<typeof SetChannelNotifyBody>;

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
    summary: 'Make a channel, for everyone on the Whombat or for the members picked (the owner or an admin).',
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
      'Rename a channel, change its topic, whether the assistant answers every message there or who sees it, or archive it or bring it back (the owner or an admin).',
    params: ChannelParams,
    body: UpdateChannelBody,
    response: ChannelResponse,
  }),
  delete: endpoint({
    id: 'channels.delete',
    method: 'DELETE',
    path: '/burrows/:burrow/channels/:conversationId',
    summary:
      'Delete an archived channel for good (the owner, session minor 126): its threads, messages and files go, nobody sees it any more and what posted there stops. Refused while something in it is still going on or waits for someone.',
    params: ChannelParams,
    response: DeleteChannelResponse,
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
  setNotify: endpoint({
    id: 'channels.setNotify',
    method: 'PUT',
    path: '/burrows/:burrow/channels/:conversationId/notify',
    summary:
      'What the caller hears about a channel: every new message and reply, only mentions and their own threads, or nothing (session minor 27).',
    params: ChannelParams,
    body: SetChannelNotifyBody,
    response: ChannelResponse,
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
  renameThread: endpoint({
    id: 'channels.renameThread',
    method: 'PUT',
    path: '/burrows/:burrow/channels/:conversationId/threads/:rootId/title',
    summary:
      'Give a channel’s thread a name for everyone, which Whombat never changes by itself; null gives it Whombat’s title again (session minor 134).',
    params: ChannelThreadParams,
    body: RenameThreadBody,
    response: RenameChannelThreadResponse,
  }),
  retitleThread: endpoint({
    id: 'channels.retitleThread',
    method: 'POST',
    path: '/burrows/:burrow/channels/:conversationId/threads/:rootId/title/refresh',
    summary:
      'Have Whombat title a channel’s thread again from all of it, keeping the title when it still fits (session minor 134).',
    params: ChannelThreadParams,
    response: RetitleChannelThreadResponse,
  }),
};
