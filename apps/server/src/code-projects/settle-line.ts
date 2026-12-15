/**
 * The settle line of the Projects place (docs/decisions/projects-place.md): how many threads Dusty settled today, what
 * Dusty did (its settles, its messages to handed threads, hand-overs and take-backs, the newest first), the quiet threads
 * of the person's it left for them with why, and Settle quiet threads, which settles the ones the person picks through
 * the same check as every settle.
 */
import {
  CODE_DUSTY_DID_MAX,
  CODE_QUIET_MAX,
  CODE_SETTLE_LOG_MAX,
  type CodeDustyDid,
  type CodeQuietThread,
  type CodeSettled,
  type CodeSettleLine,
  type CodeTileCount,
  type DayWindow,
  type SettleThreadsBody,
  type SettleThreadsResponse,
} from '@whombat/core';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { threadUrl } from '../council/run';
import type { Db } from '../db/client';
import { catalogConnections, codeProjectSettles, codeProjectThreads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';
import type { SettleWait } from '../t3code/settle';
import { buttonRefusal } from '../things/kinds/buttons';
import { settleThread } from './settle';
import { ownThreadsListOnly } from './settle-sweep';
import { codeProjectRow, threadRecordOf } from './store';

/** At most this many of the person's picks are settled at once: each is checked live in T3 Code first. */
const SETTLE_AT_ONCE = 3;
/** The most settled threads a tile's list carries. */
const SETTLED_LIST_MAX = 500;

const forProject = (codeProjectId: string | null) =>
  codeProjectId ? eq(codeProjectSettles.codeProjectId, codeProjectId) : undefined;

/** Threads settled today and this week; `dustyOnly`: not the person's own picks from Settle quiet threads. */
export async function settledCount(
  db: Db,
  burrowId: string,
  codeProjectId: string | null,
  window: DayWindow,
  opts: { dustyOnly?: boolean } = {},
): Promise<CodeTileCount> {
  const [row] = await db
    .select({
      today: sql<number>`count(*) filter (where ${codeProjectSettles.at} >= ${window.todayStart.toISOString()}::timestamptz)::int`,
      week: sql<number>`count(*)::int`,
    })
    .from(codeProjectSettles)
    .where(
      and(
        eq(codeProjectSettles.burrowId, burrowId),
        eq(codeProjectSettles.mode, 'settled'),
        gte(codeProjectSettles.at, window.weekStart),
        lt(codeProjectSettles.at, window.tomorrowStart),
        forProject(codeProjectId),
        opts.dustyOnly ? ne(codeProjectSettles.source, 'person') : undefined,
      ),
    );
  return { today: row?.today ?? 0, week: row?.week ?? 0 };
}

/** Threads settled today and this week, grouped by code project plus the grand total across all of them. */
export async function settledCountsByProject(
  db: Db,
  burrowId: string,
  window: DayWindow,
): Promise<{ total: CodeTileCount; byProject: Map<string, CodeTileCount> }> {
  const rows = await db
    .select({
      codeProjectId: codeProjectSettles.codeProjectId,
      today: sql<number>`count(*) filter (where ${codeProjectSettles.at} >= ${window.todayStart.toISOString()}::timestamptz)::int`,
      week: sql<number>`count(*)::int`,
    })
    .from(codeProjectSettles)
    .where(
      and(
        eq(codeProjectSettles.burrowId, burrowId),
        eq(codeProjectSettles.mode, 'settled'),
        gte(codeProjectSettles.at, window.weekStart),
        lt(codeProjectSettles.at, window.tomorrowStart),
      ),
    )
    .groupBy(codeProjectSettles.codeProjectId);
  const total: CodeTileCount = { today: 0, week: 0 };
  const byProject = new Map<string, CodeTileCount>();
  for (const r of rows) {
    total.today += r.today;
    total.week += r.week;
    if (r.codeProjectId) byProject.set(r.codeProjectId, { today: r.today, week: r.week });
  }
  return { total, byProject };
}

/**
 * What Dusty did since `since`, the newest first: its settles (not the person's own picks), what it sent the threads
 * handed to it, the threads it took over and those the person took back.
 */
export async function dustyDid(
  db: Db,
  burrowId: string,
  codeProjectId: string | null,
  since: Date,
): Promise<CodeDustyDid[]> {
  const [settles, threads] = await Promise.all([
    db
      .select()
      .from(codeProjectSettles)
      .where(
        and(
          eq(codeProjectSettles.burrowId, burrowId),
          eq(codeProjectSettles.mode, 'settled'),
          ne(codeProjectSettles.source, 'person'),
          gte(codeProjectSettles.at, since),
          forProject(codeProjectId),
        ),
      )
      .orderBy(desc(codeProjectSettles.at))
      .limit(CODE_DUSTY_DID_MAX),
    // A send, a hand-over and a take-back each touch the record, so one touched before `since` has none since.
    db
      .select()
      .from(codeProjectThreads)
      .where(
        and(
          eq(codeProjectThreads.burrowId, burrowId),
          gte(codeProjectThreads.updatedAt, since),
          codeProjectId ? eq(codeProjectThreads.codeProjectId, codeProjectId) : undefined,
        ),
      )
      .orderBy(desc(codeProjectThreads.updatedAt))
      .limit(SETTLED_LIST_MAX),
  ]);
  const did: CodeDustyDid[] = settles.map((r) => ({
    kind: 'settled',
    threadId: r.threadId,
    title: r.title.slice(0, 160) || 'A thread',
    codeProjectId: r.codeProjectId,
    at: r.at.toISOString(),
    origin: r.origin,
    why: r.why,
  }));
  const from = since.getTime();
  for (const r of threads) {
    const thread = {
      threadId: r.threadId,
      title: (r.title ?? '').trim().slice(0, 160) || 'A thread',
      codeProjectId: r.codeProjectId,
    };
    for (const send of r.sends) {
      const at = Date.parse(send.at);
      if (send.by !== 'person' && at >= from)
        did.push({
          kind: 'sent',
          ...thread,
          at: new Date(at).toISOString(),
          intent: send.intent.slice(0, 40),
        });
    }
    if (r.handedAt && r.handedAt.getTime() >= from)
      did.push({ kind: 'handed', ...thread, at: r.handedAt.toISOString(), how: r.handedHow ?? 'person' });
    if (r.takenBackAt && r.takenBackAt.getTime() >= from)
      did.push({ kind: 'taken_back', ...thread, at: r.takenBackAt.toISOString() });
  }
  return did.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, CODE_DUSTY_DID_MAX);
}

/** The threads settled since `since`, the newest first. */
export async function settledList(
  db: Db,
  burrowId: string,
  codeProjectId: string | null,
  since: Date,
): Promise<CodeSettled[]> {
  const rows = await db
    .select()
    .from(codeProjectSettles)
    .where(
      and(
        eq(codeProjectSettles.burrowId, burrowId),
        eq(codeProjectSettles.mode, 'settled'),
        gte(codeProjectSettles.at, since),
        forProject(codeProjectId),
      ),
    )
    .orderBy(desc(codeProjectSettles.at))
    .limit(SETTLED_LIST_MAX);
  return rows.map((r) => ({
    threadId: r.threadId,
    title: r.title.slice(0, 160) || 'A thread',
    origin: r.origin,
    why: r.why,
    at: r.at.toISOString(),
    codeProjectId: r.codeProjectId,
  }));
}

/** The person's quiet threads Dusty didn't settle by itself, the one quiet longest last. */
async function quietThreads(
  services: Services,
  burrowId: string,
  codeProjectId: string | null,
): Promise<CodeQuietThread[]> {
  const rows = await services.db
    .select()
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.burrowId, burrowId),
        ne(codeProjectThreads.origin, 'whombat'),
        isNull(codeProjectThreads.settledAt),
        isNotNull(codeProjectThreads.quietReason),
        isNotNull(codeProjectThreads.quietSince),
        codeProjectId ? eq(codeProjectThreads.codeProjectId, codeProjectId) : undefined,
      ),
    )
    .orderBy(desc(codeProjectThreads.quietSince))
    .limit(CODE_QUIET_MAX);
  if (!rows.length) return [];
  const connections = new Map(
    (
      await services.db
        .select()
        .from(catalogConnections)
        .where(inArray(catalogConnections.id, [...new Set(rows.map((r) => r.connectionId))]))
    ).map((c) => [c.id, c]),
  );
  return Promise.all(
    rows.map(async (r) => {
      const connection = connections.get(r.connectionId);
      const url = connection ? await threadUrl(services, connection, r.threadId).catch(() => null) : null;
      return {
        threadId: r.threadId,
        title: (r.title ?? '').trim().slice(0, 160) || 'A thread',
        url: url && url.length <= 2000 ? url : null,
        origin: r.origin,
        codeProjectId: r.codeProjectId,
        quietSince: (r.quietSince as Date).toISOString(),
        reason: r.quietReason as CodeQuietThread['reason'],
      };
    }),
  );
}

/** The settle line of one code project, or of all (`codeProjectId` null). */
export async function settleLineOf(
  services: Services,
  burrowId: string,
  codeProjectId: string | null,
  window: DayWindow,
  opts: { settled?: readonly CodeSettled[] | Promise<readonly CodeSettled[]> } = {},
): Promise<CodeSettleLine> {
  const [count, log, did, quiet] = await Promise.all([
    settledCount(services.db, burrowId, codeProjectId, window, { dustyOnly: true }),
    opts.settled ?? settledList(services.db, burrowId, codeProjectId, window.todayStart),
    dustyDid(services.db, burrowId, codeProjectId, window.todayStart),
    quietThreads(services, burrowId, codeProjectId),
  ]);
  return {
    today: count.today,
    log: log.slice(0, CODE_SETTLE_LOG_MAX),
    did,
    quiet,
    listOnly: ownThreadsListOnly(services),
  };
}

/** Why a thread the person picked wasn't settled, in their words. */
const WAIT_WORDS: Record<Exclude<SettleWait, 'gone'>, ServerMessageKey> = {
  unreadable: 'codeProjects.settle.unreachable',
  at_work: 'codeProjects.settle.atWork',
  asks: 'codeProjects.settle.asks',
  plan: 'codeProjects.settle.plan',
  queued: 'codeProjects.settle.queued',
  helpers: 'codeProjects.settle.helpers',
  pull_request: 'codeProjects.settle.pullRequest',
};

/** The thread's record: by its code project when the person's pick names one, else by the thread alone. */
async function recordOfPick(db: Db, burrowId: string, pick: SettleThreadsBody['threads'][number]) {
  if (pick.codeProjectId) {
    const project = await codeProjectRow(db, burrowId, pick.codeProjectId);
    const record = project ? await threadRecordOf(db, project.connectionId, pick.threadId) : null;
    if (record || project) return { connectionId: project?.connectionId ?? null, record };
  }
  const [record] = await db
    .select()
    .from(codeProjectThreads)
    .where(and(eq(codeProjectThreads.burrowId, burrowId), eq(codeProjectThreads.threadId, pick.threadId)))
    .limit(1);
  return { connectionId: record?.connectionId ?? null, record: record ?? null };
}

/**
 * Settle quiet threads the person picked. Each still goes through the live check: one at work or waiting for something
 * is left, with why; one T3 Code can't be asked about now too. A thread T3 Code no longer has counts as settled.
 */
export async function settleForPerson(
  services: Services,
  ctx: { burrowId: string; personId: string },
  body: SettleThreadsBody,
): Promise<SettleThreadsResponse> {
  const { db } = services;
  const locale = await burrowLocale(services, ctx.burrowId);
  const settled: string[] = [];
  const refused: SettleThreadsResponse['refused'] = [];
  const connections = new Map<string, CatalogConnectionRow | null>();
  const connectionOf = async (id: string) => {
    if (!connections.has(id)) {
      const [row] = await db
        .select()
        .from(catalogConnections)
        .where(
          and(
            eq(catalogConnections.id, id),
            eq(catalogConnections.burrowId, ctx.burrowId),
            eq(catalogConnections.catalogId, 't3code'),
          ),
        )
        .limit(1);
      connections.set(id, row ?? null);
    }
    return connections.get(id) ?? null;
  };
  const one = async (pick: SettleThreadsBody['threads'][number]) => {
    const refuse = (key: ServerMessageKey) =>
      refused.push({ threadId: pick.threadId, why: tServer(locale, key).slice(0, 400) });
    const { connectionId, record } = await recordOfPick(db, ctx.burrowId, pick);
    const connection = connectionId ? await connectionOf(connectionId) : null;
    if (!connection) return refuse('codeProjects.settle.unknown');
    // Look only: Whombat changes nothing there, in the words the place's other buttons use.
    const lookOnly = buttonRefusal({ row: connection });
    if (lookOnly) return void refused.push({ threadId: pick.threadId, why: lookOnly.slice(0, 400) });
    if (connection.status !== 'active') return refuse('codeProjects.settle.unreachable');
    const outcome = await settleThread(services, {
      connection,
      threadId: pick.threadId,
      source: 'person',
      why: 'person',
      title: record?.title ?? null,
    }).catch((err: unknown) => {
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err), connectionId: connection.id },
        'code projects: a thread the person picked could not be settled',
      );
      return { kind: 'declined' as const, code: 'error' };
    });
    if (outcome.kind === 'settled') return void settled.push(pick.threadId);
    if (outcome.kind === 'gone') {
      // Gone from T3 Code: nothing left to settle, and it leaves the quiet list.
      const now = services.clock();
      await dbWrite(db, (w) =>
        w
          .update(codeProjectThreads)
          .set({ settledAt: now, updatedAt: now })
          .where(
            and(
              eq(codeProjectThreads.connectionId, connection.id),
              eq(codeProjectThreads.threadId, pick.threadId),
            ),
          ),
      );
      return void settled.push(pick.threadId);
    }
    refuse(outcome.kind === 'waits' ? WAIT_WORDS[outcome.wait] : 'codeProjects.settle.declined');
  };
  const picks = [...new Map(body.threads.map((t) => [t.threadId, t])).values()];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(SETTLE_AT_ONCE, picks.length) }, async () => {
      while (next < picks.length) await one(picks[next++] as SettleThreadsBody['threads'][number]);
    }),
  );
  return { settled, refused };
}
