/**
 * What the agent's own T3 Code calls may not do to a project's threads (docs/decisions/projects.md): Whombat starts
 * them and sends them on itself, so their events reach the agent once, as the project's wake.
 */
import type { CatalogConnectionRow } from '../connections/types';
import type { Db } from '../db/client';
import { projectOfThread } from './record';

/** Tools that would send a project's thread on, stop it or settle it. */
const DRIVES = new Set(['t3_thread_send', 't3_thread_interrupt', 't3_thread_organize']);

export const PROJECT_THREAD_REFUSAL =
  'This T3 Code thread is part of a project: Whombat sends it on itself. Use the project’s tools instead.';

/** Why the agent's call may not touch this thread; null when it may. */
export async function projectThreadRefusal(
  db: Db,
  connection: Pick<CatalogConnectionRow, 'id' | 'catalogId'>,
  tool: string,
  args: Record<string, unknown>,
): Promise<string | null> {
  if (connection.catalogId !== 't3code' || typeof args.threadId !== 'string') return null;
  const answers = tool === 't3_pending_request' && args.action !== 'list' && args.action !== 'read';
  if (!DRIVES.has(tool) && !answers) return null;
  return (await projectOfThread(db, connection.id, args.threadId)) ? PROJECT_THREAD_REFUSAL : null;
}
