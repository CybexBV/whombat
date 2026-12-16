/**
 * Turns of work Whombat no longer has: Projects and their chats, Whombat's own council, checklists, readings of landed
 * changes, and `/code` prompts the release before sent as a project. None runs and none is tried again, also when the
 * release before queued it after this one first ran (a box rolled back and updated again): the claim ends such a turn
 * at once, and a failed one gets no Try again.
 */
import { eq } from 'drizzle-orm';
import { projectChatKeyOf } from '../chats/rooms';
import type { Db, Tx } from '../db/client';
import { conversations, dispatches } from '../db/schema/index';
import { agentBriefOf } from '../domain/agent-brief';
import { wakesOnlyRetiredWork } from '../t3code/retired';
import type { DispatchRow } from './context';

/** Kinds of turn whose work is gone. */
export const RETIRED_TRIGGERS: ReadonlySet<string> = new Set([
  'council',
  'delegation',
  'project',
  'code_kinds',
]);

/**
 * The words the release before put in the brief of a `/code` prompt it sent as a project, exactly as it wrote them: only
 * such a brief asks for the project tools that are gone. A prompt of the person's own that names a project tool (or a
 * `project_start_date`) is theirs and runs.
 */
export const OLD_PROJECT_BRIEF =
  'First project_start with a short title (pass success when the prompt says how to know it worked): Whombat takes the brief from the prompt';

/** How far back a chain of retries is followed to the turn that was asked for. */
const RETRIES_MAX = 20;

type TurnRow = Pick<
  DispatchRow,
  'id' | 'burrowId' | 'agentId' | 'trigger' | 'retryOfId' | 'conversationId' | 'messageId'
>;

/**
 * Whether the turn, or one it goes back to, is of a retired kind: a Try again (`retry`) or a turn carried on after a
 * usage limit goes back to the turn that was asked for.
 */
async function ofRetiredKind(db: Db | Tx, row: Pick<DispatchRow, 'trigger' | 'retryOfId'>): Promise<boolean> {
  let at = row;
  for (let i = 0; i <= RETRIES_MAX; i++) {
    if (RETIRED_TRIGGERS.has(at.trigger)) return true;
    if (!at.retryOfId) return false;
    const [earlier] = await db
      .select({ trigger: dispatches.trigger, retryOfId: dispatches.retryOfId })
      .from(dispatches)
      .where(eq(dispatches.id, at.retryOfId));
    if (!earlier) return false;
    at = earlier;
  }
  return false;
}

/** Whether a turn belongs to work Whombat no longer has. */
export async function retiredTurn(db: Db | Tx, row: TurnRow): Promise<boolean> {
  if (await ofRetiredKind(db, row)) return true;
  const [room] = await db
    .select({ kind: conversations.kind, taskKey: conversations.taskKey })
    .from(conversations)
    .where(eq(conversations.id, row.conversationId));
  if (room && projectChatKeyOf(room) !== null) return true;
  if (row.messageId) {
    const brief = await agentBriefOf(db, row.burrowId, row.messageId, row.agentId);
    if (brief?.includes(OLD_PROJECT_BRIEF)) return true;
  }
  return row.trigger === 't3_thread' && (await wakesOnlyRetiredWork(db, row.id));
}
