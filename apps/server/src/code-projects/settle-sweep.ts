/**
 * Dusty's look at the person's own and handed T3 Code threads (docs/decisions/projects-place.md): with the watcher's
 * passes, a few threads at a time, each quiet thread of every code project is checked against the proof
 * (`settle-proof.ts`). One that holds is settled, or, while Dusty only lists them, recorded as one it would settle; one
 * that doesn't is left for the person (Settle quiet threads) with why. Settling Whombat's own threads is the watcher's
 * (`t3code/settle-quiet.ts`).
 */
import type { CodeQuietReason } from '@whombat/core';
import { and, asc, eq, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { catalogConnections, codeProjects, codeProjectThreads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { readThreadTail, settleCheck, T3_SETTLE_QUIET_MS } from '../t3code/settle';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { type SettleThreadInput, settleThread } from './settle';
import { type Proof, proveFinished } from './settle-proof';
import { type CodeProjectThreadRow, recordSettle } from './store';

/**
 * Dusty only lists the person's own and handed threads it would settle, and settles none of them itself, until a week
 * on Home showed how many the proof holds back. Turning real settling on is changing this one line.
 */
export const OWN_THREADS_LIST_ONLY = true;

const listOnlyForTests = new WeakMap<Services, boolean>();

/** Whether Dusty only lists the person's threads it would settle (the one place this is read). */
export function ownThreadsListOnly(services: Services): boolean {
  return listOnlyForTests.get(services) ?? OWN_THREADS_LIST_ONLY;
}

/** Tests: settle the person's threads for real (false), or back to the default (null). */
export function useOwnThreadsListOnlyForTests(services: Services, listOnly: boolean | null): void {
  if (listOnly === null) listOnlyForTests.delete(services);
  else listOnlyForTests.set(services, listOnly);
}

/** At most this many of the person's threads are looked at in one watcher pass. */
const SWEEP_PER_PASS = 2;
/** A thread at work or quiet only a little while is looked at again no sooner than this. */
const LOOK_MS = 30 * 60_000;
/** A quiet thread that stays as it was is looked at less often, at least once a day. */
const LOOK_MAX_MS = 24 * 3_600_000;

interface Candidate {
  thread: CodeProjectThreadRow;
  repo: string | null;
  connection: CatalogConnectionRow;
}

/** The look's result on the thread's row; `settledAt` once it is closed in T3 Code. */
async function noteLook(
  db: Db | Tx,
  row: Pick<CodeProjectThreadRow, 'connectionId' | 'threadId'>,
  set: {
    quietReason?: CodeQuietReason | null;
    quietSince?: Date | null;
    settleLookAt: Date | null;
    settledAt?: Date;
  },
  now: Date,
): Promise<void> {
  await dbWrite(db, (w) =>
    w
      .update(codeProjectThreads)
      .set({ ...set, updatedAt: now })
      .where(
        and(
          eq(codeProjectThreads.connectionId, row.connectionId),
          eq(codeProjectThreads.threadId, row.threadId),
        ),
      ),
  );
}

/** When a quiet thread is looked at again: the longer it has been quiet, the less often. */
const nextLook = (now: Date, quietSince: Date) =>
  new Date(
    now.getTime() + Math.min(LOOK_MAX_MS, Math.max(LOOK_MS, (now.getTime() - quietSince.getTime()) / 4)),
  );

/**
 * One pass: the person's threads due a look (never looked at first, then the one due longest), a few at a time. A look
 * that fails is tried again later; one thread's failure doesn't stop the others.
 */
export async function sweepOwnThreads(
  services: Services,
  quietMs: number = T3_SETTLE_QUIET_MS,
): Promise<void> {
  const now = services.clock();
  const rows = await services.db
    .select({ thread: codeProjectThreads, repo: codeProjects.repo, connection: catalogConnections })
    .from(codeProjectThreads)
    .innerJoin(codeProjects, eq(codeProjects.id, codeProjectThreads.codeProjectId))
    .innerJoin(catalogConnections, eq(catalogConnections.id, codeProjectThreads.connectionId))
    .where(
      and(
        ne(codeProjectThreads.origin, 'whombat'),
        isNull(codeProjectThreads.settledAt),
        or(isNull(codeProjectThreads.settleLookAt), lte(codeProjectThreads.settleLookAt, now)),
        isNull(codeProjects.hiddenAt),
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
        // Look only: Whombat changes nothing there, so it neither settles nor says it would.
        ne(catalogConnections.access, 'read'),
      ),
    )
    .orderBy(sql`${codeProjectThreads.settleLookAt} asc nulls first`, asc(codeProjectThreads.firstSeenAt))
    .limit(SWEEP_PER_PASS);
  for (const row of rows as Candidate[])
    await lookAtOwnThread(services, row, now, quietMs).catch(async (err: unknown) => {
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err), connectionId: row.connection.id },
        'code projects: a thread of the person’s could not be looked at',
      );
      await noteLook(services.db, row.thread, { settleLookAt: new Date(now.getTime() + LOOK_MS) }, now);
    });
}

async function lookAtOwnThread(
  services: Services,
  { thread, repo, connection }: Candidate,
  now: Date,
  quietMs: number,
): Promise<void> {
  const { db } = services;
  let tail: unknown;
  try {
    tail = await readThreadTail(services, connection, thread.threadId);
  } catch (err) {
    // A thread T3 Code no longer has is over for Whombat too.
    if (err instanceof T3Failure && /not_found/i.test(err.code))
      return noteLook(db, thread, { quietReason: null, settleLookAt: null, settledAt: now }, now);
    throw err;
  }
  const proof: Proof = await githubScope.run({ burrowId: connection.burrowId }, () =>
    proveFinished(
      {
        read: (args) => callT3(services, connection, 't3_thread_read', args),
        check: (read) => settleCheck(services, connection, thread.threadId, { tail: read }),
        github: services.github.adapter ?? null,
      },
      { threadId: thread.threadId, repo, tail, now, quietMs },
    ),
  );
  switch (proof.kind) {
    case 'unknown':
      return noteLook(db, thread, { settleLookAt: new Date(now.getTime() + LOOK_MS) }, now);
    case 'settled':
      return noteLook(db, thread, { quietReason: null, settleLookAt: null, settledAt: proof.at }, now);
    case 'busy':
      return noteLook(db, thread, { quietReason: null, quietSince: null, settleLookAt: proof.lookAt }, now);
    case 'quiet':
      return noteLook(
        db,
        thread,
        {
          quietReason: proof.reason,
          quietSince: proof.quietSince,
          settleLookAt: nextLook(now, proof.quietSince),
        },
        now,
      );
    case 'holds':
      break;
  }
  const quiet = { quietSince: proof.quietSince, settleLookAt: nextLook(now, proof.quietSince) };
  const title = (thread.title ?? '').trim().slice(0, 160) || proof.check.state.title || 'A thread';
  if (ownThreadsListOnly(services)) {
    await recordSettle(db, {
      burrowId: thread.burrowId,
      connectionId: thread.connectionId,
      threadId: thread.threadId,
      codeProjectId: thread.codeProjectId,
      title,
      origin: thread.origin,
      why: 'merged',
      source: 'watcher',
      mode: 'would',
      at: now,
    });
    return noteLook(db, thread, { ...quiet, quietReason: 'would_settle' }, now);
  }
  const input: SettleThreadInput = {
    connection,
    threadId: thread.threadId,
    source: 'watcher',
    why: 'merged',
    title,
    checked: proof.check,
  };
  const settled = await settleThread(services, input);
  if (settled.kind === 'settled') return;
  if (settled.kind === 'gone')
    return noteLook(db, thread, { quietReason: null, settleLookAt: null, settledAt: now }, now);
  const reason: CodeQuietReason =
    settled.kind === 'waits' && settled.wait === 'unreadable' ? 'unreadable' : 'waiting';
  await noteLook(
    db,
    thread,
    { ...quiet, quietReason: reason, settleLookAt: new Date(now.getTime() + LOOK_MS) },
    now,
  );
}
