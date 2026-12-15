/**
 * The own-threads switch (docs/decisions/projects-place.md): on a code project where the person turned on “Dusty looks
 * after my own threads on this Whombat”, each thread they started there goes to Dusty once they haven't written in it
 * for two hours, as if they had pressed Hand to Dusty (`handedHow: 'switch'`). Never one they took back or one that is
 * settled. Only threads with work in the last two days: an older one is left to settling, so turning the switch on
 * doesn't wake Dusty for every old thread at once. A few each pass, the quietest first.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, codeProjects } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { loadAgentRow } from '../read/principals';
import type { Services } from '../services';
import { watchedByWhombat } from '../t3code/handed';
import { callT3, threadsOf } from '../things/kinds/business/t3code';
import { buttonRefusal } from '../things/kinds/buttons';
import { list, rec, str } from '../things/words';
import { handOver } from './hand';
import { type ListedThread, noteListedThreads, threadRecordsOf } from './origins';
import { PERSON_QUIET_MS, personWroteAt, userMessagesOf } from './say';
import type { CodeProjectRow } from './store';

/** How often the switch looks. */
export const OWN_THREADS_EVERY_MS = 5 * 60_000;
/** A thread with no work for longer than this is left as it is. */
const RECENT_MS = 2 * 24 * 3_600_000;
/** The threads of a project listed in one look. */
const LISTED = 50;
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
  const body = await callT3(services, connection, 't3_thread_list', {
    projectId: project.t3ProjectId,
    limit: LISTED,
  });
  const recent = threadsOf(body)
    .filter(
      (t) =>
        t.projectId === project.t3ProjectId &&
        !t.settled &&
        !t.child &&
        now.getTime() - t.updatedAt.getTime() <= RECENT_MS &&
        // Started in the last two hours: the person wrote its first message then.
        now.getTime() - t.createdAt.getTime() >= PERSON_QUIET_MS,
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
    const read = await callT3(services, connection, 't3_thread_read', {
      threadId: t.id,
      view: 'messages',
      limit: 20,
      maxCharsPerItem: 5000,
    });
    const wrote = personWroteAt(userMessagesOf(read), record.sends, now) ?? t.createdAt;
    if (now.getTime() - wrote.getTime() < PERSON_QUIET_MS) continue;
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

/** Looks every few minutes while the server runs; returns its removal. */
export function startOwnThreadsSwitch(services: Services): () => void {
  return services.housekeeping.add('own threads switch', OWN_THREADS_EVERY_MS, () =>
    ownThreadsPass(services),
  );
}
