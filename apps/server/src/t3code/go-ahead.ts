/**
 * The go-ahead on a big job's plan is the person's (docs/decisions/factory.md): while a thread's plan waits for it, the
 * agent may send the thread on, answer it or settle it only in a later turn the person's own message started. A job
 * the person let go on with its recommendations had their go-ahead in advance (prompts.md): the agent sends it on.
 */
import { and, eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { DispatchRow } from '../runtime/context';
import { dispatchPerson } from '../runtime/person';
import type { Services } from '../services';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { GO_AHEAD_REFUSAL, goAheadTargetThread, PERSONS_TURN } from './brief';
import { stateArgs, threadStateOf } from './threads';

/** The watch of a thread whose plan waits for the person's go-ahead; null when none waits. */
async function waitingWatch(services: Services, connectionId: string, threadId: string) {
  const [row] = await services.db
    .select({
      goAheadSince: t3Watches.goAheadSince,
      originDispatchId: t3Watches.originDispatchId,
      personId: t3Watches.personId,
      goOn: t3Watches.goOn,
    })
    .from(t3Watches)
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)))
    .limit(1);
  return row?.goAheadSince ? { ...row, goAheadSince: row.goAheadSince } : null;
}

/**
 * Whether the plan still waits: the person may have answered it in T3 Code itself, which Whombat doesn't watch while
 * the plan waits. A run that started after the plan came is their answer, and the wait is over. When T3 Code can't be
 * asked now, it still waits.
 */
async function stillWaits(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  since: Date,
): Promise<boolean> {
  let started: Date | null = null;
  try {
    started =
      threadStateOf(await callT3(services, connection, 't3_thread_read', stateArgs(threadId, 0)))?.activity
        .startedAt ?? null;
  } catch (err) {
    if (!(err instanceof T3Failure)) throw err;
    return true;
  }
  if (!started || started.getTime() <= since.getTime()) return true;
  await dbWrite(services.db, (w) =>
    w
      .update(t3Watches)
      .set({ goAheadSince: null })
      .where(and(eq(t3Watches.connectionId, connection.id), eq(t3Watches.threadId, threadId))),
  );
  return false;
}

/** Whether a thread's plan waits for the person's go-ahead now (for settling it). */
export async function planWaiting(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<boolean> {
  const watch = await waitingWatch(services, connection.id, threadId);
  return watch !== null && (await stillWaits(services, connection, threadId, watch.goAheadSince));
}

/**
 * Refuses sending a message to, or answering, a thread whose plan waits for the person, unless this turn is their
 * yes: a turn their own message started (`PERSONS_TURN`), for the person the job is for, and not the turn that handed
 * the job over (which may have read the plan itself before anyone saw it).
 */
export async function goAheadRefusal(
  services: Services,
  connection: CatalogConnectionRow,
  tool: string,
  args: Record<string, unknown>,
  dispatch: Pick<DispatchRow, 'id' | 'trigger' | 'burrowId' | 'onBehalfOfAccountId'>,
): Promise<string | null> {
  const threadId = goAheadTargetThread(tool, args);
  if (!threadId) return null;
  const watch = await waitingWatch(services, connection.id, threadId);
  if (!watch || watch.goOn) return null;
  if (PERSONS_TURN.has(dispatch.trigger) && dispatch.id !== watch.originDispatchId) {
    const person = watch.personId ? await dispatchPerson(services.db, dispatch) : null;
    if (!watch.personId || person?.id === watch.personId) return null;
  }
  return (await stillWaits(services, connection, threadId, watch.goAheadSince)) ? GO_AHEAD_REFUSAL : null;
}
