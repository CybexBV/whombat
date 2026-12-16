/**
 * Turns of work Whombat no longer has: Projects and their chats, Whombat's own council, checklists, readings of landed
 * changes, and `/code` prompts the release before 0141 sent as a project. Old rows of them stay in the database: the
 * claim ends one at once, and a failed one gets no Try again.
 */
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { conversations, dispatches } from '../db/schema/index';
import { agentBriefOf } from '../domain/agent-brief';
import type { DispatchRow } from './context';

/** Kinds of turn whose work is gone. */
export const RETIRED_TRIGGERS: ReadonlySet<string> = new Set([
  'council',
  'delegation',
  'project',
  'code_kinds',
]);

/**
 * The words the release before 0141 put in the brief of a `/code` prompt it sent as a project, exactly as it wrote
 * them: only such a brief asks for the project tools that are gone. A prompt of the person's own that names a project
 * tool (or a `project_start_date`) is theirs and runs.
 */
export const OLD_PROJECT_BRIEF =
  'First project_start with a short title (pass success when the prompt says how to know it worked): Whombat takes the brief from the prompt';

/** How far back a chain of retries is followed to the turn that was asked for. */
const RETRIES_MAX = 20;

type TurnRow = Pick<
  DispatchRow,
  'id' | 'burrowId' | 'agentId' | 'trigger' | 'retryOfId' | 'conversationId' | 'messageId' | 'error'
>;
type Link = Pick<DispatchRow, 'id' | 'trigger' | 'retryOfId' | 'error'>;

/**
 * The turn and the turns it goes back to: a Try again (`retry`) or a turn carried on after a usage limit goes back to the
 * turn that failed, up to the one that was asked for.
 */
async function chainOf(db: Db | Tx, row: Link): Promise<Link[]> {
  const chain = [row];
  let at = row;
  for (let i = 0; i < RETRIES_MAX && at.retryOfId; i++) {
    const [earlier] = await db
      .select({
        id: dispatches.id,
        trigger: dispatches.trigger,
        retryOfId: dispatches.retryOfId,
        error: dispatches.error,
      })
      .from(dispatches)
      .where(eq(dispatches.id, at.retryOfId));
    if (!earlier) break;
    chain.push(earlier);
    at = earlier;
  }
  return chain;
}

/**
 * Whether a turn belongs to work Whombat no longer has. A Try again or a carried-on turn counts as the turn it goes back
 * to: of a retired kind, in a chat that is gone (the project chats went with `0142_drop_projects`), a `/code` prompt
 * sent as a project, or a wake for threads only retired work watched. Those watches are gone; the failed wakes they
 * asked for carry the mark the migrations left on them (`error` `retired`). The mark counts only in a chain that began
 * as a wake, the one place it is written: another turn's error may read the same.
 */
export async function retiredTurn(db: Db | Tx, row: TurnRow): Promise<boolean> {
  const chain = await chainOf(db, row);
  if (chain.some((t) => RETIRED_TRIGGERS.has(t.trigger))) return true;
  const [room] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.id, row.conversationId));
  if (!room) return true;
  if (row.messageId) {
    const brief = await agentBriefOf(db, row.burrowId, row.messageId, row.agentId);
    if (brief?.includes(OLD_PROJECT_BRIEF)) return true;
  }
  return chain.at(-1)?.trigger === 't3_thread' && chain.some((t) => t.error === 'retired');
}
