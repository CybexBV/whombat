/**
 * The viewer's chats with their assistant, as Home's overview reads them: which ones there are, and which of them are
 * threaded rooms.
 */
import { chatListTitle, chatRowsOf } from '../chats/read';
import { type ChatRoom, roomByKey } from '../chats/rooms';
import type { Db } from '../db/client';
import { loadAgentRow, type PrincipalRow } from '../read/principals';
import type { ChatLine } from './chats';

/**
 * The viewer's assistant and their chats with it (its default DM and task chats not archived); with `rooms` (the
 * assistant shell, chat-channel.md CHT-08) their Chat and Feedback room marked as the threaded rooms they are.
 */
export interface ViewerChats {
  agentId: string | null;
  name: string | null;
  ids: string[];
  lines: ChatLine[];
  /** The threaded rooms among `ids` (Chat, Feedback); a task chat isn't one. */
  rooms: Map<string, ChatRoom>;
}

export async function viewerChats(
  db: Db,
  viewer: PrincipalRow,
  rooms = true,
  agentRow: Promise<PrincipalRow | undefined> = loadAgentRow(db, viewer.burrowId),
): Promise<ViewerChats> {
  const agent = await agentRow;
  if (!agent) return { agentId: null, name: null, ids: [], lines: [], rooms: new Map() };
  const rows = await chatRowsOf(db, viewer, agent.id);
  return {
    agentId: agent.id,
    name: agent.name,
    ids: rows.map((r) => r.id),
    rooms: new Map(
      rooms ? rows.flatMap((r) => (roomByKey(r) ? [[r.id, roomByKey(r) as ChatRoom] as const] : [])) : [],
    ),
    lines: rows.map((r) => ({
      id: r.id,
      title: chatListTitle(r, agent.name),
      lastAt: r.lastMessageAt ?? r.createdAt,
      default: r.taskKey === null,
    })),
  };
}
