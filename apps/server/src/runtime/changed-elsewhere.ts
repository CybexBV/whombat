/**
 * What the agent changed in its other threads of the person's Chat lately (`DispatchContext.changedElsewhere`,
 * docs/decisions/chat-channel.md). Each Chat thread is a session of its own, so a thread never saw what another one
 * changed: two threads working on the same device at once took each other's changes for someone else's. The turn gets
 * the changes' own words from Whombat's record of what it changed, never another thread's messages.
 */
import {
  CHANGED_ELSEWHERE_HOURS,
  CHANGED_ELSEWHERE_MAX,
  type ChangedElsewhere,
  quietTurn,
} from '@whombat/core';
import { and, desc, eq, gt, isNotNull, lte, ne, notInArray, notLike, sql } from 'drizzle-orm';
import { chatRoomOf } from '../chats/rooms';
import type { Db, Tx } from '../db/client';
import { changes } from '../db/schema/index';
import { EVERYDAY_CHANGE_PREFIX } from '../home/changes';
import type { ConversationRow } from '../read/conversations';
import { askedByMember } from './asker';
import type { DispatchRow } from './context';

/**
 * Changes that say nothing about how a thing was left: every command the agent ran (reads too; it reports what a
 * command changed with `report_change`), Whombat's helper updates, clicks on a server's screen and sites kept signed in.
 */
const NOT_CHANGES = [
  'hosts.server_command',
  'hosts.agent_updated',
  'hosts.screen',
  'hosts.mac_screen',
  'hosts.mac_ui',
  'browser.kept_site',
];

const HOUR = 60 * 60_000;

/**
 * Only the owner's own turns in their Chat with this agent get it, in a thread: not a channel or Feedback (others read
 * there, or outsiders' words start the turn), not a turn a member asked for or one from the desk (said in a room, maybe
 * aloud), not a Finance turn, a search answer or a quiet turn.
 */
async function getsIt(
  db: Db | Tx,
  row: DispatchRow,
  conversation: ConversationRow,
  personId: string,
  financeTurn: boolean,
): Promise<boolean> {
  if (!row.threadRootId || row.search || financeTurn || quietTurn(row.trigger)) return false;
  // Stored as from the desk when its origin couldn't be told: only a turn known not to be gets it.
  if (row.fromDesk !== false) return false;
  if (chatRoomOf(conversation) !== 'chat') return false;
  if (conversation.dmPersonId !== personId || conversation.dmAgentId !== row.agentId) return false;
  return !(await askedByMember(db, row));
}

/**
 * The changes for a turn, or null. `since`: when the turn's resumed session last had a turn that finished (it saw what
 * came before in that turn's own list); null for a new session. Never more than `CHANGED_ELSEWHERE_HOURS` back.
 */
export async function changedElsewhereOf(
  db: Db | Tx,
  input: {
    row: DispatchRow;
    conversation: ConversationRow;
    personId: string;
    financeTurn: boolean;
    since: Date | null;
    now: Date;
  },
): Promise<ChangedElsewhere | null> {
  const { row, conversation, now } = input;
  if (!(await getsIt(db, row, conversation, input.personId, input.financeTurn))) return null;
  const threadRootId = row.threadRootId;
  if (!threadRootId) return null;
  const floor = now.getTime() - CHANGED_ELSEWHERE_HOURS * HOUR;
  const from = new Date(Math.max(floor, input.since?.getTime() ?? floor));
  const rows = await db
    .select({
      createdAt: changes.createdAt,
      title: changes.title,
      subjectName: changes.subjectName,
      undoneAt: changes.undoneAt,
    })
    .from(changes)
    .where(
      and(
        eq(changes.burrowId, row.burrowId),
        eq(changes.conversationId, conversation.id),
        eq(changes.actorId, row.agentId),
        // A change whose thread isn't known (one carried out after a yes on its card) is left out rather than said to
        // be another thread's: it may be this one's.
        isNotNull(changes.threadRootId),
        ne(changes.threadRootId, threadRootId),
        notInArray(changes.kind, NOT_CHANGES),
        notLike(changes.kind, `${EVERYDAY_CHANGE_PREFIX}%`),
        gt(changes.createdAt, from),
        lte(changes.createdAt, now),
        // Handing work to T3 Code changes no thing; its words can come from an outsiders' report.
        sql`not exists (select 1 from catalog_connections cc where ${changes.subjectKind} = 'connection'
          and cc.id = ${changes.subjectId} and cc.catalog_id = 't3code')`,
        // What a thread with Finance in it changed stays there: its words may carry the owner's books.
        sql`not exists (select 1 from dispatches d where d.conversation_id = ${changes.conversationId}
          and d.thread_root_id = ${changes.threadRootId} and d.finance)`,
      ),
    )
    .orderBy(desc(changes.createdAt), desc(changes.id))
    .limit(CHANGED_ELSEWHERE_MAX + 1);
  if (!rows.length) return null;
  const shown = rows.slice(0, CHANGED_ELSEWHERE_MAX).reverse();
  return {
    changes: shown.map((c) => ({
      at: c.createdAt.toISOString(),
      title: c.title.slice(0, 200),
      ...(c.subjectName ? { on: c.subjectName.slice(0, 120) } : {}),
      ...(c.undoneAt ? { undone: true as const } : {}),
    })),
    ...(rows.length > CHANGED_ELSEWHERE_MAX ? { more: true as const } : {}),
  };
}
