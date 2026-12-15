/**
 * Whether a run's end waits for the person's go-ahead on a plan (docs/decisions/t3code.md): the watcher keeps such a
 * thread unsettled and tells the agent a plan waits, as the settle check (`settle.ts`) reads it.
 */
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { callT3 } from '../things/kinds/business/t3code';
import { isPlanWait } from './brief';
import { proposedPlanAtEnd } from './settle';
import { answerArgs } from './threads';

/**
 * Its last answer ends with Whombat's go-ahead marker, or T3 Code's own proposed plan (plan mode) ends its latest turn:
 * looked for in what the watcher just read (`body`), else in the thread's last messages.
 */
export async function endsWithPlan(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  run: { items: number; body: unknown; answer: string | null },
): Promise<boolean> {
  if (isPlanWait(run.answer) || proposedPlanAtEnd(run.body)) return true;
  return proposedPlanAtEnd(
    await callT3(services, connection, 't3_thread_read', answerArgs(threadId, run.items, 1)),
  );
}
