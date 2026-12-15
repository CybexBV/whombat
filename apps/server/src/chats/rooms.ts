/**
 * The person's two rooms with the agent (docs/decisions/chat-channel.md CHT-01…CHT-03; one-agent.md OA-04; one-person.md
 * OP-S72): **Chat**, the default DM (`task_key IS NULL`), and **Feedback**, a `dm` row with the task key `feedback`,
 * titled “Feedback” and never retitled; and the **channels** the owner makes for everyone on the Whombat
 * (members-channels.md), conversations of kind `channel`. All three are threaded: a top-level message opens
 * a thread and the agent answers in it. A **project chat** (docs/decisions/projects-place.md) is threaded too: one `dm`
 * row per code project, keyed `code-project:<id>`, shown only in the Projects place, never in Chat's lists. A task chat
 * (any other key, from before Chat) stays flat. The owner's turns read them; an outsiders' turn never does (OP-17).
 */
import { type ChatRoom, codeProjectOfRoomKey, type DispatchTrigger, quietTurn } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { conversations } from '../db/schema/index';
import type { ConversationRow } from '../read/conversations';

export type { ChatRoom };

/** The Feedback room's task key (`conversations_task_idx`). */
export const FEEDBACK_ROOM_KEY = 'feedback';

/** The Feedback room's title on every screen (CHT-03). */
export const FEEDBACK_ROOM_TITLE = 'Feedback';

type RoomRow = Pick<ConversationRow, 'kind' | 'taskKey' | 'dmAgentId' | 'dmPersonId'>;

/** Whether a conversation is a channel everyone on the Whombat shares (members-channels.md). */
export function isChannel(row: Pick<ConversationRow, 'kind'>): boolean {
  return row.kind === 'channel';
}

/** Which of the two rooms a DM row would be by its key alone: null for anything else. */
export function roomByKey(row: Pick<ConversationRow, 'kind' | 'taskKey'>): ChatRoom | null {
  if (row.kind !== 'dm') return null;
  if (row.taskKey === null) return 'chat';
  return row.taskKey === FEEDBACK_ROOM_KEY ? 'feedback' : null;
}

/**
 * The code project whose chat a row is by its key alone (a `dm` keyed `code-project:<id>`), or null. Apps from before
 * the Projects place never list it: it is no room of Chat's and no task chat.
 */
export function projectChatKeyOf(row: Pick<ConversationRow, 'kind' | 'taskKey'>): string | null {
  return row.kind === 'dm' ? codeProjectOfRoomKey(row.taskKey) : null;
}

/** Whether a conversation is a person's project chat with the agent. */
export function isProjectChat(row: RoomRow): boolean {
  return !!row.dmAgentId && !!row.dmPersonId && projectChatKeyOf(row) !== null;
}

/** `rows` without their project chats, and those by conversation with the code project each is about. */
export function splitProjectChats<T extends Pick<ConversationRow, 'id' | 'kind' | 'taskKey'>>(
  listed: T[],
): { rows: T[]; projectChats: Map<string, string> } {
  const projectChats = new Map<string, string>();
  for (const row of listed) {
    const codeProjectId = projectChatKeyOf(row);
    if (codeProjectId) projectChats.set(row.id, codeProjectId);
  }
  return { rows: listed.filter((r) => !projectChats.has(r.id)), projectChats };
}

/** Whether a row is threaded by its key alone: Chat, Feedback or a project chat. */
export function threadedByKey(row: Pick<ConversationRow, 'kind' | 'taskKey'>): boolean {
  return roomByKey(row) !== null || projectChatKeyOf(row) !== null;
}

/** Whether a conversation row is the person's Feedback room. */
export function isFeedbackRoom(row: Pick<ConversationRow, 'kind' | 'taskKey'>): boolean {
  return roomByKey(row) === 'feedback';
}

/** Which of the person's rooms a conversation is, or null: their Chat or Feedback room with the agent. */
export function chatRoomOf(row: RoomRow): ChatRoom | null {
  if (!row.dmAgentId || !row.dmPersonId) return null;
  return roomByKey(row);
}

/**
 * Whether a top-level message here opens a thread the agent answers in (CHT-02, channel-threads.md CH-01): the
 * person's Chat or Feedback room, one of their project chats (each job and idea its own thread), or a channel.
 */
export function threadedRoom(row: RoomRow): boolean {
  return chatRoomOf(row) !== null || isProjectChat(row) || isChannel(row);
}

/**
 * Whether a turn for `person` may read a conversation (OP-S72): the person's own room with the agent only in the
 * person's turns (`person` null: an outsiders' turn, OP-17); a channel in the owner's turns, never in an outsiders' (what
 * people say to each other there is theirs); every other room of the burrow.
 */
export function readsRoom(
  conversation: Pick<ConversationRow, 'kind' | 'dmPersonId'>,
  person: { id: string } | null,
): boolean {
  if (isChannel(conversation)) return person !== null;
  if (conversation.kind !== 'dm' || !conversation.dmPersonId) return true;
  return person?.id === conversation.dmPersonId;
}

/**
 * Whether a turn reads the room's top-level window (messages after `roomClearedAt`): only person turns allowed to read
 * the room, in non-threaded rooms, and never quiet background turns. Active thread messages are read separately.
 */
export function readsRoomWindow(
  conversation: RoomRow,
  person: { id: string } | null,
  trigger?: string | null,
): boolean {
  return (
    person !== null &&
    readsRoom(conversation, person) &&
    !threadedRoom(conversation) &&
    !(trigger && quietTurn(trigger as DispatchTrigger))
  );
}

/** The person's Feedback room, if it exists. */
export async function feedbackRoomId(db: Db | Tx, agentId: string, personId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.kind, 'dm'),
        eq(conversations.dmAgentId, agentId),
        eq(conversations.dmPersonId, personId),
        eq(conversations.taskKey, FEEDBACK_ROOM_KEY),
      ),
    );
  return row?.id ?? null;
}
