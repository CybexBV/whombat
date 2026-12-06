/**
 * Audit log read side: filters and chip counts (same semantics as core's `filterAuditEvents` /
 * `countAuditKinds`), newest first with a `seq` cursor, every event verified on read (hash, signature by
 * the actor's key, link to its predecessor), CSV export of the current filter.
 */
import {
  type AuditActorFilter,
  type AuditApprovalState,
  type AuditCounts,
  type AuditEvent,
  type AuditKindFilter,
  type AuditPage,
  auditCsv,
  GENESIS_HASH,
} from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, lt, or, type SQL, sql } from 'drizzle-orm';
import { onEventAppended, rowToSignedEvent, toAuditEvent, verifyListedEvent } from '../audit/events';
import type { BurrowRow } from '../commit/types';
import type { Db } from '../db/client';
import { approvals, events, principals } from '../db/schema/index';
import { isoOrNull } from '../lib/time';
import { withAuditVaultDetail } from '../vault/detail';
import { loadPrincipalRows, shortName } from './principals';

const KIND_OF: Record<Exclude<AuditKindFilter, 'all'>, string> = {
  code: 'Code',
  asks: 'Asks',
  keys: 'Keys',
  vault: 'Vault',
  messages: 'Messages',
  blocked: 'Blocked',
};

export interface AuditFilterInput {
  actor: AuditActorFilter;
  kind: AuditKindFilter;
  who?: string | undefined;
}

async function baseConditions(db: Db, burrowId: string, filter: AuditFilterInput): Promise<SQL[] | null> {
  return (await baseFilter(db, burrowId, filter))?.where ?? null;
}

/** The filter's conditions, and a key naming them for the counts cache (the person filtered on by id). */
async function baseFilter(
  db: Db,
  burrowId: string,
  filter: AuditFilterInput,
): Promise<{ where: SQL[]; key: string } | null> {
  const where: SQL[] = [eq(events.burrowId, burrowId), isNotNull(events.text)];
  let whoId = '';
  if (filter.actor !== 'everyone') {
    const kind = filter.actor === 'agents' ? 'agent' : 'person';
    where.push(
      sql`${events.actorId} in (select ${principals.id} from ${principals} where ${principals.burrowId} = ${burrowId} and ${principals.kind} = ${kind})`,
    );
  }
  if (filter.who) {
    const [who] = await db
      .select({ id: principals.id })
      .from(principals)
      .where(and(eq(principals.burrowId, burrowId), eq(principals.handle, filter.who)));
    if (!who) return null;
    whoId = who.id;
    const match = or(eq(events.actorId, who.id), eq(events.aboutId, who.id));
    if (match) where.push(match);
  }
  return { where, key: `${filter.actor}|${whoId}` };
}

/* Chip counts, kept per burrow -------------------------------------------------------------------- */

/** How many filters' counts a burrow keeps (everyone, people, agents, and the people filtered on one by one). */
const COUNTS_KEPT_MAX = 64;

/**
 * The chip counts of each burrow's log by filter, with the chain head they were counted at, per database. An append
 * forgets the burrow's counts; a read takes kept counts only while the chain head is still the one they were counted
 * at, so counts read while an append was not yet committed (or was rolled back) are never kept past the next change.
 */
type KeptCounts = Map<string, Map<string, { head: number; counts: AuditCounts }>>;
let keptCounts = new WeakMap<Db, KeptCounts>();
/** Every database's kept counts, for an append (which doesn't say its database) to forget its burrow's. */
const keptCountsAll = new Set<WeakRef<KeptCounts>>();

/** Forgets the kept counts of a burrow's log (every burrow's without one). */
export function forgetAuditCounts(burrowId?: string): void {
  if (burrowId === undefined) {
    keptCounts = new WeakMap();
    keptCountsAll.clear();
    return;
  }
  for (const ref of keptCountsAll) {
    const kept = ref.deref();
    if (kept) kept.delete(burrowId);
    else keptCountsAll.delete(ref);
  }
}

onEventAppended(forgetAuditCounts);

function keepCounts(db: Db, burrowId: string, key: string, head: number, counts: AuditCounts) {
  let byBurrow = keptCounts.get(db);
  if (!byBurrow) {
    byBurrow = new Map();
    keptCounts.set(db, byBurrow);
    keptCountsAll.add(new WeakRef(byBurrow));
  }
  let kept = byBurrow.get(burrowId);
  if (!kept) {
    kept = new Map();
    byBurrow.set(burrowId, kept);
  }
  // A burrow keeps the counts of its most used filters; the oldest goes first.
  if (!kept.has(key) && kept.size >= COUNTS_KEPT_MAX) {
    const oldest = kept.keys().next().value;
    if (oldest !== undefined) kept.delete(oldest);
  }
  kept.set(key, { head, counts: { ...counts } });
}

/** The burrow's chain head (0 before its first event): one look at the chain's index. */
async function chainHeadSeq(db: Db, burrowId: string): Promise<number> {
  const [row] = await db
    .select({ seq: events.seq })
    .from(events)
    .where(eq(events.burrowId, burrowId))
    .orderBy(desc(events.seq))
    .limit(1);
  return row?.seq ?? 0;
}

/**
 * The chip counts for a filter: kept ones while the chain hasn't moved since they were counted, else counted again
 * (one grouped scan, in the same statement as the head it is counted at).
 */
async function auditCounts(
  db: Db,
  burrowId: string,
  base: { where: SQL[]; key: string },
): Promise<AuditCounts> {
  const kept = keptCounts.get(db)?.get(burrowId)?.get(base.key);
  if (kept && kept.head === (await chainHeadSeq(db, burrowId))) return { ...kept.counts };
  const countRows = await db
    .select({
      kind: events.kind,
      n: sql<number>`count(*)::int`,
      head: sql<number>`(select coalesce(max(h.seq), 0)::int from ${events} h where h.burrow_id = ${burrowId})`,
    })
    .from(events)
    .where(and(...base.where))
    .groupBy(events.kind);
  const counts: AuditCounts = { all: 0, code: 0, asks: 0, keys: 0, vault: 0, messages: 0, blocked: 0 };
  for (const r of countRows) {
    counts.all += r.n;
    for (const [f, k] of Object.entries(KIND_OF)) if (k === r.kind) counts[f as keyof AuditCounts] += r.n;
  }
  const head = countRows[0]?.head;
  if (head !== undefined) keepCounts(db, burrowId, base.key, Number(head), counts);
  return counts;
}

/** Verifies events against their actors' keys and the predecessor of each in the chain. */
async function verified(
  db: Db,
  burrowId: string,
  rows: (typeof events.$inferSelect)[],
): Promise<AuditEvent[]> {
  if (rows.length === 0) return [];
  const actorIds = [...new Set(rows.map((r) => r.actorId))];
  const keyRows = await db
    .select({ id: principals.id, publicKey: principals.publicKey })
    .from(principals)
    .where(inArray(principals.id, actorIds));
  const keys = new Map(keyRows.map((k) => [k.id, k.publicKey]));
  const prevSeqs = [...new Set(rows.map((r) => r.seq - 1).filter((s) => s > 0))];
  const prevRows = prevSeqs.length
    ? await db
        .select({ seq: events.seq, hash: events.hash })
        .from(events)
        .where(and(eq(events.burrowId, burrowId), inArray(events.seq, prevSeqs)))
    : [];
  const prevHash = new Map(prevRows.map((p) => [p.seq, p.hash]));
  const approvalIds = rows
    .filter((r) => r.approvalId && r.type === 'approval.requested')
    .map((r) => r.approvalId as string);
  const approvalRows = approvalIds.length
    ? await db.select().from(approvals).where(inArray(approvals.id, approvalIds))
    : [];
  const approvalState = new Map<string, AuditApprovalState>(
    approvalRows.map((a) => [
      a.id,
      {
        number: a.number,
        state: a.state,
        decidedById: a.decidedById,
        decidedAt: isoOrNull(a.decidedAt),
        executedAt: isoOrNull(a.executedAt),
      },
    ]),
  );
  return rows.map((row) => {
    const event = rowToSignedEvent(row);
    // The hash is computed again on every read; only the Ed25519 verdict for the same hash, signature and key is kept.
    const single = verifyListedEvent(event, keys.get(row.actorId));
    const expectedPrev = row.seq === 1 ? GENESIS_HASH : prevHash.get(row.seq - 1);
    const linked = expectedPrev !== undefined && expectedPrev === row.prevHash;
    const approval =
      row.approvalId && row.type === 'approval.requested'
        ? (approvalState.get(row.approvalId) ?? null)
        : null;
    return toAuditEvent(event, single && linked, approval);
  });
}

/** A page of the log, events about a Vault entry with its detail (docs/decisions/vault.md VT-52). */
export async function auditPage(
  db: Db,
  burrowId: string,
  filter: AuditFilterInput & { before?: string | undefined; limit: number },
): Promise<AuditPage> {
  const empty: AuditPage = {
    events: [],
    counts: { all: 0, code: 0, asks: 0, keys: 0, vault: 0, messages: 0, blocked: 0 },
    before: null,
    hasMore: false,
  };
  const base = await baseFilter(db, burrowId, filter);
  if (!base) return empty;
  const where = [...base.where];
  if (filter.kind !== 'all') where.push(eq(events.kind, KIND_OF[filter.kind] as never));
  if (filter.before && /^\d+$/.test(filter.before)) where.push(lt(events.seq, Number(filter.before)));
  // Every page says the counts; a later page (and a first page again) takes them kept while the log hasn't moved.
  const [counts, rows] = await Promise.all([
    auditCounts(db, burrowId, base),
    db
      .select()
      .from(events)
      .where(and(...where))
      .orderBy(desc(events.seq))
      .limit(filter.limit + 1),
  ]);
  const hasMore = rows.length > filter.limit;
  const page = rows.slice(0, filter.limit);
  const last = page[page.length - 1];
  return {
    events: await withAuditVaultDetail(db, await verified(db, burrowId, page)),
    counts,
    before: hasMore && last ? String(last.seq) : null,
    hasMore,
  };
}

/**
 * One event of the log by id — a listed one only: hidden events (`text` null, such as `browser.used`, whose payload
 * holds a page's origin) are never listed and are not found here either (BT-D47).
 */
export async function auditEvent(db: Db, burrowId: string, id: string): Promise<AuditEvent | null> {
  const rows = await db
    .select()
    .from(events)
    .where(and(eq(events.burrowId, burrowId), eq(events.id, id), isNotNull(events.text)));
  const [event] = await withAuditVaultDetail(db, await verified(db, burrowId, rows));
  return event ?? null;
}

/** CSV of every event matching the filter (up to 10 000), the `vault` column on a Vault entry's rows. */
export async function auditExport(db: Db, burrow: BurrowRow, filter: AuditFilterInput, now: Date) {
  const base = await baseConditions(db, burrow.id, filter);
  const where = base ? [...base] : null;
  if (where && filter.kind !== 'all') where.push(eq(events.kind, KIND_OF[filter.kind] as never));
  const rows = where
    ? await db
        .select()
        .from(events)
        .where(and(...where))
        .orderBy(desc(events.seq))
        .limit(10_000)
    : [];
  const list = await withAuditVaultDetail(db, await verified(db, burrow.id, rows));
  const people = await loadPrincipalRows(db, burrow.id);
  const byId = new Map(people.map((p) => [p.id, p]));
  const csv = auditCsv(list, {
    principal: (id) => {
      const p = byId.get(id);
      if (!p) return undefined;
      return p.kind !== 'person'
        ? { kind: 'agent', name: p.name, shortName: p.name }
        : { kind: 'person', name: p.name, shortName: shortName(p) };
    },
    now,
    timeZone: burrow.timeZone,
  });
  return { csv, count: list.length };
}
