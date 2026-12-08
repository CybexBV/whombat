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
import { catalogConnections, changes, dispatches } from '../db/schema/index';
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

/** Any character but what JavaScript's `\s` takes for a space, so a title the list would drop never takes a place. */
const NOT_ONLY_SPACE = '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]';

/**
 * Only the owner's own turns in their Chat with this agent get it, in a thread: not a channel or Feedback (others read
 * there, or outsiders' words start the turn), not a turn a member asked for, not a Finance turn, a search answer or a
 * quiet turn, and nothing in a thread the desk took part in: the desk speaks in a room, maybe aloud, and its turns
 * carry on the same session as the phone's in that thread.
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
  if (await askedByMember(db, row)) return false;
  const [desk] = await db
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.conversationId, conversation.id),
        eq(dispatches.threadRootId, row.threadRootId),
        sql`${dispatches.fromDesk} is distinct from false`,
      ),
    )
    .limit(1);
  return !desk;
}

/**
 * The changes for a turn, or null: the whole window every turn, not only what is new since the session's last turn.
 * That turn may not have had the list (a session from before this, a change committed just after its claim), an Undo
 * since changes how a change reads, and a long session may have compacted its earlier turns away.
 */
export async function changedElsewhereOf(
  db: Db | Tx,
  input: {
    row: DispatchRow;
    conversation: ConversationRow;
    personId: string;
    financeTurn: boolean;
    now: Date;
  },
): Promise<ChangedElsewhere | null> {
  const { row, conversation, now } = input;
  if (!(await getsIt(db, row, conversation, input.personId, input.financeTurn))) return null;
  const threadRootId = row.threadRootId;
  if (!threadRootId) return null;
  const from = new Date(now.getTime() - CHANGED_ELSEWHERE_HOURS * HOUR);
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
        // A change without words has nothing to tell (and the runner refuses an empty title in the claim).
        sql`${changes.title} ~ ${NOT_ONLY_SPACE}`,
        gt(changes.createdAt, from),
        lte(changes.createdAt, now),
        // Handing work to T3 Code changes no thing, and its words can come from an outsiders' report: a connection's
        // change counts only while the connection is there and isn't T3 Code (removing it keeps its changes).
        sql`(${changes.subjectKind} is distinct from 'connection' or exists (select 1 from ${catalogConnections}
          where ${catalogConnections.id} = ${changes.subjectId} and ${catalogConnections.catalogId} <> 't3code'))`,
        // What a thread with Finance in it changed stays there: its words may carry the owner's books.
        sql`not exists (select 1 from ${dispatches} where ${dispatches.conversationId} = ${changes.conversationId}
          and ${dispatches.threadRootId} = ${changes.threadRootId} and ${dispatches.finance})`,
      ),
    )
    .orderBy(desc(changes.createdAt), desc(changes.id))
    .limit(CHANGED_ELSEWHERE_MAX + 1);
  const shown = rows
    .slice(0, CHANGED_ELSEWHERE_MAX)
    .reverse()
    .flatMap((c) => {
      const title = oneLine(c.title).slice(0, 200).trim();
      const on = oneLine(c.subjectName ?? '')
        .slice(0, 120)
        .trim();
      return title
        ? [
            {
              at: c.createdAt.toISOString(),
              title,
              ...(on ? { on } : {}),
              ...(c.undoneAt ? { undone: true as const } : {}),
            },
          ]
        : [];
    });
  if (!shown.length) return null;
  return { changes: shown, ...(rows.length > CHANGED_ELSEWHERE_MAX ? { more: true as const } : {}) };
}

/** Each change one line: its words are a list entry, and a line break in them would read as another. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
