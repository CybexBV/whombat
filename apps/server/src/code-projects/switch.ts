/**
 * The own-threads switch (docs/decisions/projects-place.md): on a code project where the person turned on “Dusty looks
 * after my own threads on this Whombat”, each thread they started there goes to Dusty once they haven't written in it
 * for two hours, as if they had pressed Hand to Dusty (`handedHow: 'switch'`). Never one they took back, one that is
 * settled, or one at work or that moved in the last two hours. Only threads with work in the last two days: an older
 * one is left to settling, so turning the switch on doesn't wake Dusty for every old thread at once. A few each pass,
 * the quietest first.
 *
 * The same sweep keeps every handed thread watched while it is handed, whoever handed it (`keepHandedWatches`).
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, codeProjects, codeProjectThreads } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { loadConversationRow } from '../read/conversations';
import { loadAgentRow } from '../read/principals';
import type { Services } from '../services';
import {
  dropHandedWatches,
  handedWatchKeys,
  restoreHandedWatch,
  wakeMovedHandedWatches,
  watchedByWhombat,
} from '../t3code/handed';
import { listPages } from '../t3code/list-pages';
import { AT_WORK } from '../t3code/status';
import { callT3, threadsOf } from '../things/kinds/business/t3code';
import { buttonRefusal } from '../things/kinds/buttons';
import { list, rec, str } from '../things/words';
import { handOver } from './hand';
import { type ListedThread, noteListedThreads, threadRecordsOf } from './origins';
import { PERSON_QUIET_MS, personWroteAt, readMessagesSince } from './say';
import type { CodeProjectRow } from './store';

/** How often the switch looks. */
export const OWN_THREADS_EVERY_MS = 5 * 60_000;
/** A thread with no work for longer than this is left as it is. */
const RECENT_MS = 2 * 24 * 3_600_000;
/**
 * The most threads of a project that aren't settled listed in one look, a page at a time: a busy day starts a hundred or
 * more, and one past the first page may be the person's quietest.
 */
const LISTED = 200;
/** At most this many threads' messages are read, and handed over, in one pass over all projects. */
const READS_PER_PASS = 10;
const HANDS_PER_PASS = 3;

interface Budget {
  reads: number;
  hands: number;
  handed: number;
}

/** One pass over every code project with the switch on; how many threads it handed over. */
export async function ownThreadsPass(services: Services): Promise<number> {
  const rows = await services.db
    .select({ project: codeProjects, connection: catalogConnections })
    .from(codeProjects)
    .innerJoin(catalogConnections, eq(catalogConnections.id, codeProjects.connectionId))
    .where(
      and(
        eq(codeProjects.ownThreads, true),
        isNull(codeProjects.hiddenAt),
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
      ),
    );
  const budget: Budget = { reads: READS_PER_PASS, hands: HANDS_PER_PASS, handed: 0 };
  for (const row of rows) {
    if (budget.reads <= 0 || budget.hands <= 0) break;
    // One project's failure (T3 Code away for a moment) doesn't stop the others; the next pass tries again.
    await switchProject(services, row.project, row.connection as CatalogConnectionRow, budget).catch(
      (err: unknown) =>
        services.log.warn(
          { err: err instanceof Error ? err.message : String(err), codeProjectId: row.project.id },
          'code projects: the own-threads switch could not look at a project',
        ),
    );
  }
  return budget.handed;
}

async function switchProject(
  services: Services,
  project: CodeProjectRow,
  connection: CatalogConnectionRow,
  budget: Budget,
): Promise<void> {
  const { db } = services;
  if (buttonRefusal({ row: connection })) return;
  const [person, agent] = await Promise.all([
    thePerson(db, project.burrowId),
    loadAgentRow(db, project.burrowId),
  ]);
  if (!person || !agent) return;
  const now = services.clock();
  const body = await listPages(
    (args) => callT3(services, connection, 't3_thread_list', args),
    { projectId: project.t3ProjectId, settled: false },
    LISTED,
  );
  const recent = threadsOf(body)
    .filter(
      (t) =>
        t.projectId === project.t3ProjectId &&
        !t.settled &&
        !t.child &&
        now.getTime() - t.updatedAt.getTime() <= RECENT_MS &&
        // Started in the last two hours: the person wrote its first message then.
        now.getTime() - t.createdAt.getTime() >= PERSON_QUIET_MS &&
        // At work, or moved in the last two hours: the person may have set it going (a plan approved or a question
        // answered in T3 Code writes no message), so it is still theirs.
        !AT_WORK.includes(t.status) &&
        now.getTime() - t.updatedAt.getTime() >= PERSON_QUIET_MS,
    )
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
  if (!recent.length) return;
  let records = await threadRecordsOf(
    db,
    connection.id,
    recent.map((t) => t.id),
  );
  // A thread the place hasn't listed yet is recorded here first, unless Whombat watches it as its own.
  const parents = new Map(
    list(rec(body).threads).map((t) => [str(rec(t).threadId), str(rec(t).parentThreadId)]),
  );
  const unseen: ListedThread[] = [];
  for (const t of recent)
    if (!records.has(t.id) && !(await watchedByWhombat(db, connection.id, t.id)))
      unseen.push({ threadId: t.id, title: t.title, parentThreadId: parents.get(t.id) ?? null });
  if (unseen.length) {
    await noteListedThreads(
      db,
      {
        burrowId: project.burrowId,
        connectionId: connection.id,
        codeProjectId: project.id,
        t3ProjectId: project.t3ProjectId,
      },
      unseen,
      now,
    );
    records = await threadRecordsOf(
      db,
      connection.id,
      recent.map((t) => t.id),
    );
  }
  for (const t of recent) {
    if (budget.reads <= 0 || budget.hands <= 0) return;
    const record = records.get(t.id);
    if (
      !record ||
      record.burrowId !== project.burrowId ||
      record.origin !== 'person' ||
      record.state !== 'shown' ||
      record.takenBackAt ||
      record.settledAt ||
      (record.codeProjectId !== null && record.codeProjectId !== project.id)
    )
      continue;
    budget.reads--;
    const since = new Date(now.getTime() - PERSON_QUIET_MS);
    const read = await readMessagesSince(
      (tool, args) => callT3(services, connection, tool, args),
      t.id,
      since,
    );
    // Two hours it can't read in full can't show the person was quiet: the thread waits for a later look.
    if (!read.complete) continue;
    const wrote = personWroteAt(read.messages, record.sends, now);
    if (wrote && wrote >= since) continue;
    const eventId = await handOver(
      services,
      { burrowId: project.burrowId, personId: person.id, actorId: agent.id, how: 'switch' },
      project,
      t.id,
    );
    if (eventId) {
      budget.hands--;
      budget.handed++;
    }
  }
}

/**
 * Keeps each handed thread watched from its project chat while it is handed and not settled: puts back a watch that is
 * missing, drops one whose thread was settled or isn't handed any more, and watches one gone quiet again once the thread
 * runs. How many watches it changed. The watches are read before the records, so a hand-over or a take-back committed
 * in between is never undone.
 */
export async function keepHandedWatches(services: Services): Promise<number> {
  const { db } = services;
  const key = (k: { connectionId: string; threadId: string }) => `${k.connectionId}\n${k.threadId}`;
  const watches = await handedWatchKeys(db);
  const records = await db
    .select({ thread: codeProjectThreads, chatId: codeProjects.chatConversationId })
    .from(codeProjectThreads)
    .leftJoin(codeProjects, eq(codeProjects.id, codeProjectThreads.codeProjectId))
    .where(and(eq(codeProjectThreads.state, 'handed'), isNull(codeProjectThreads.settledAt)));
  const handed = new Set(records.map((r) => key(r.thread)));
  const stale = watches.filter((w) => !handed.has(key(w)));
  await dropHandedWatches(db, stale);
  let changed = stale.length;
  const watched = new Set(watches.map(key));
  const now = services.clock();
  for (const { thread, chatId } of records) {
    if (watched.has(key(thread)) || !chatId) continue;
    const chat = await loadConversationRow(db, chatId);
    const agentId = chat?.dmAgentId ?? (await loadAgentRow(db, thread.burrowId))?.id;
    const personId = thread.handedBy ?? (await thePerson(db, thread.burrowId))?.id;
    if (!chat || !agentId || !personId) continue;
    const restored = await restoreHandedWatch(
      db,
      thread.burrowId,
      {
        connectionId: thread.connectionId,
        threadId: thread.threadId,
        title: thread.title,
        conversationId: chat.id,
        agentId,
        personId,
      },
      now,
    );
    if (restored) changed++;
  }
  return changed + (await wakeMovedHandedWatches(services));
}

/** Looks every few minutes while the server runs; returns its removal. */
export function startOwnThreadsSwitch(services: Services): () => void {
  return services.housekeeping.add('own threads switch', OWN_THREADS_EVERY_MS, async () => {
    await keepHandedWatches(services).catch((err: unknown) =>
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'code projects: handed threads’ watches could not be kept',
      ),
    );
    await ownThreadsPass(services);
  });
}
