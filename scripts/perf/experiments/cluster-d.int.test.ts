/**
 * Cluster D equivalence: the Path 4 ring (`realtime-ring.ts`) and the Path 10a reads and commit (`server-postgres.ts`)
 * against production, on a real Postgres seeded like the benchmarks' (`pg-workloads.ts`). Needs Postgres because the
 * ring authorizes topics and the reads and commit are SQL; every comparison is deep-equal after ids that differ by
 * construction (cursor epochs, new message and event ids) are named the same.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { forgetTurnSecrets, rememberTurnSecret } from '../../../apps/server/src/agent-commands/secrets.ts';
import { verifyBurrowChain } from '../../../apps/server/src/audit/verify.ts';
import {
  listThreadsIn,
  type ThreadListOptions,
  type ThreadPlace,
} from '../../../apps/server/src/chats/read.ts';
import type { CommandDef } from '../../../apps/server/src/commit/types.ts';
import {
  type LogEvent,
  type LogSubscriber,
  parseCursor,
  SessionEventLog,
} from '../../../apps/server/src/managed/events.ts';
import { loadPrincipalRow, type PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import type { BusFrame } from '../../../apps/server/src/realtime/bus.ts';
import { type RealtimeEvent, topics } from '../../../packages/core/src/contracts/realtime.ts';
import { createPgPerfContext, type PgPerfContext, sendMessage } from '../pg-workloads.ts';
import { SessionEventLogFast } from './realtime-ring.ts';
import {
  applyPerfCoveringIndexes,
  commitFast,
  commitSendMessageFast,
  dropPerfCoveringIndexes,
  listThreadsInCte,
  listThreadsInFast,
} from './server-postgres.ts';

let pg: PgPerfContext;

beforeAll(async () => {
  pg = await createPgPerfContext('typical');
}, 300_000);

afterAll(async () => {
  await pg?.close();
});

/* Path 4: the realtime ring ------------------------------------------------------------------------- */

type Rec =
  | {
      kind: 'send';
      sub: string;
      cur: string | null;
      eph: boolean;
      topic: string;
      event: unknown;
      eventId: string | null;
      at: string;
    }
  | { kind: 'overflow'; sub: string; cur: string | null };

/** A cursor without its log's epoch: the two logs number the same frames the same. */
const idOf = (c: string | null): string | null => {
  if (!c) return null;
  const p = parseCursor(c);
  return p ? `${p.generation}.${p.id}` : c;
};

interface Recorder {
  s: LogSubscriber;
  out: Rec[];
}

function recorder(onSend?: (e: LogEvent) => void): Recorder {
  const out: Rec[] = [];
  const s: LogSubscriber = {
    accountId: pg.accountId,
    generation: 1,
    protocolMinor: 10_000,
    send(e) {
      out.push({
        kind: 'send',
        sub: e.subscription,
        cur: idOf(e.cursor),
        eph: e.ephemeral,
        topic: e.topic,
        event: JSON.parse(JSON.stringify(e.event)),
        eventId: e.eventId,
        at: e.at,
      });
      onSend?.(e);
    },
    overflow(sub, cursor) {
      out.push({ kind: 'overflow', sub, cur: idOf(cursor) });
    },
  };
  return { s, out };
}

type AnyLog = SessionEventLog | SessionEventLogFast;
const OPTS = { maxAgeMs: 3_600_000, maxCount: 10_000 };

async function twin(opts: { maxAgeMs: number; maxCount: number; maxBytes?: number } = OPTS) {
  const prod = new SessionEventLog(pg.services, opts);
  const fast = new SessionEventLogFast(pg.services, opts);
  await prod.start();
  await fast.start();
  const flushed = async () => {
    // Twice: a send that erases or publishes queues more work behind the first fence.
    for (let i = 0; i < 3; i++) {
      await Promise.all([prod.flushed(), fast.flushed()]);
      await new Promise((r) => setImmediate(r));
    }
  };
  return {
    prod,
    fast,
    flushed,
    close() {
      prod.close();
      fast.close();
    },
  };
}

let tick = 0;
const conv = () => topics.conversation(pg.conversationId);
const burrow = () => topics.burrow(pg.burrowId);

function frame(topic: string, event: unknown, eventId: string | null = null): BusFrame {
  tick += 1;
  return {
    topic,
    event: event as RealtimeEvent,
    eventId,
    at: new Date(Date.UTC(2026, 11, 14, 8, 0, 0, tick)).toISOString(),
  };
}

const message = (type: 'message.created' | 'message.updated', id: string) => ({
  type,
  message: {
    id,
    conversationId: pg.conversationId,
    authorId: pg.personId,
    text: `Words of ${id}`,
    createdAt: '2026-12-14T08:00:00.000Z',
    threadRootId: null,
    card: null,
    attachmentIds: [],
    mentions: [],
    reactions: [{ value: '👍', count: 1, mine: false, principalIds: [pg.personId] }],
  },
});
const runUpdated = (id: string) => ({ type: 'automation.run.updated', run: { id, state: 'running' } });
const typing = (id: string) => ({ type: 'typing', principalId: pg.personId, message: { id } });
const publish = (f: BusFrame) => pg.services.bus.publish(f);

async function subscribeBoth(
  t: Awaited<ReturnType<typeof twin>>,
  a: Recorder,
  b: Recorder,
  input: { id: string; topics: string[]; after: (log: AnyLog) => string | null },
) {
  const [p, f] = await Promise.all([
    t.prod.subscribe(a.s, { id: input.id, topics: input.topics, after: input.after(t.prod) }),
    t.fast.subscribe(b.s, { id: input.id, topics: input.topics, after: input.after(t.fast) }),
  ]);
  const shape = (r: typeof p) => ({
    cursor: idOf(r.cursor),
    denied: r.denied,
    snapshotRequired: r.snapshotRequired,
  });
  expect(shape(f)).toStrictEqual(shape(p));
  return { p, f };
}

function sameRun(t: Awaited<ReturnType<typeof twin>>, a: Recorder, b: Recorder) {
  expect(b.out).toStrictEqual(a.out);
  expect(t.fast.currentFloor).toBe(t.prod.currentFloor);
}

/** The production log's subscriptions, to change a live one's topics as the fast log's `revoke` and `grant` do. */
function prodSub(log: SessionEventLog, id: string) {
  const subs = (
    log as unknown as { subs: Set<{ id: string; topics: Map<string, { principal: PrincipalRow }> }> }
  ).subs;
  const found = [...subs].find((s) => s.id === id);
  if (!found) throw new Error(`no subscription ${id}`);
  return found;
}

describe('Path 4: SessionEventLogFast matches SessionEventLog', () => {
  it('delivers live, replays from cursors and answers foreign cursors the same', async () => {
    const t = await twin();
    try {
      const a = recorder();
      const b = recorder();
      await subscribeBoth(t, a, b, { id: 's1', topics: [conv(), burrow()], after: () => null });
      for (let i = 0; i < 30; i++) {
        if (i % 3 === 0) publish(frame(burrow(), runUpdated(`run_live${i}`)));
        else publish(frame(conv(), message('message.created', `msg_live${i}`), `evt_live${i}`));
        if (i % 7 === 0) publish(frame(conv(), typing(`msg_live${i}`)));
      }
      await t.flushed();
      expect(a.out.filter((r) => r.kind === 'send').length).toBeGreaterThanOrEqual(30);
      sameRun(t, a, b);
      const c = recorder();
      const d = recorder();
      await subscribeBoth(t, c, d, {
        id: 's2',
        topics: [conv(), burrow()],
        after: (log) => log.cursor(1, 0),
      });
      const e = recorder();
      const f = recorder();
      await subscribeBoth(t, e, f, { id: 's3', topics: [conv()], after: (log) => log.cursor(1, 12) });
      await t.flushed();
      expect(c.out.length).toBe(30);
      sameRun(t, c, d);
      sameRun(t, e, f);
      for (const after of ['c1.zzzzzz.1.3', 'c1.zzzzzz.9.3', 'nonsense', null]) {
        const g = recorder();
        const h = recorder();
        await subscribeBoth(t, g, h, { id: `s-${after}`, topics: [conv()], after: () => after });
      }
    } finally {
      t.close();
    }
  });

  it('keeps the same floor when it evicts and sweeps, and expires the same cursors', async () => {
    const t = await twin({ maxAgeMs: 3_600_000, maxCount: 5 });
    try {
      for (let i = 0; i < 12; i++) publish(frame(conv(), message('message.created', `msg_floor${i}`)));
      expect(t.fast.currentFloor).toBe(t.prod.currentFloor);
      const a = recorder();
      const b = recorder();
      await subscribeBoth(t, a, b, { id: 'old', topics: [conv()], after: (log) => log.cursor(1, 2) });
      const c = recorder();
      const d = recorder();
      await subscribeBoth(t, c, d, { id: 'edge', topics: [conv()], after: (log) => log.cursor(1, 7) });
      await t.flushed();
      sameRun(t, c, d);
      const later = new Date(Date.now() + 7_200_000);
      const [p, f] = await Promise.all([t.prod.sweep(later), t.fast.sweep(later)]);
      expect(f).toBe(p);
      expect(t.fast.currentFloor).toBe(t.prod.currentFloor);
      expect(t.fast.stats().ring).toBe(0);
    } finally {
      t.close();
    }
  });

  it('erases runs on the burrow topic and any event carrying an erased message, in the ring and in replay', async () => {
    const t = await twin();
    try {
      const a = recorder();
      const b = recorder();
      await subscribeBoth(t, a, b, { id: 'live', topics: [conv(), burrow()], after: () => null });
      for (let i = 0; i < 6; i++) publish(frame(conv(), message('message.created', `msg_er${i}`)));
      publish(frame(conv(), message('message.updated', 'msg_er3')));
      publish(frame(burrow(), runUpdated('run_er1')));
      publish(frame(burrow(), runUpdated('run_er2')));
      // A message id on the burrow topic is not the conversation's: it stays.
      publish(frame(burrow(), message('message.created', 'msg_er2')));
      await t.flushed();
      const spec = {
        burrowId: pg.burrowId,
        rooms: [pg.conversationId],
        messageIds: ['msg_er2', 'msg_er3'],
        runIds: ['run_er1'],
      };
      const [p, f] = [t.prod.erase(spec), t.fast.erase(spec)];
      expect(f).toBe(p);
      expect(p).toBeGreaterThanOrEqual(4);
      const c = recorder();
      const d = recorder();
      await subscribeBoth(t, c, d, {
        id: 'replay',
        topics: [conv(), burrow()],
        after: (log) => log.cursor(1, 0),
      });
      await t.flushed();
      sameRun(t, a, b);
      sameRun(t, c, d);
      const replayed = JSON.stringify(c.out);
      expect(replayed).not.toContain('run_er1');
      expect(replayed).toContain('run_er2');
      expect(t.fast.stats().erasable).toBeGreaterThan(0);
    } finally {
      t.close();
    }
  });

  it('erases queued rows during the drain, inside a re-entrant send, and ephemeral rows without an id', async () => {
    const t = await twin();
    try {
      // Erased before the drain runs: queued rows, an ephemeral (id: null) row among them.
      const a = recorder();
      const b = recorder();
      await subscribeBoth(t, a, b, { id: 'drain', topics: [conv()], after: () => null });
      for (let i = 0; i < 5; i++) publish(frame(conv(), message('message.created', `msg_dr${i}`)));
      publish(frame(conv(), typing('msg_dr9')));
      pg.services.bus.erase({
        burrowId: pg.burrowId,
        rooms: [pg.conversationId],
        messageIds: ['msg_dr2', 'msg_dr9'],
      });
      await t.flushed();
      sameRun(t, a, b);
      const sent = JSON.stringify(a.out);
      expect(sent).not.toContain('msg_dr2');
      expect(sent).not.toContain('msg_dr9');
      t.close();

      // A send that erases a row queued behind it, each log erasing in its own.
      const u = await twin();
      try {
        const eraseIn = (log: AnyLog) => (e: LogEvent) => {
          const id = (e.event as { message?: { id?: string } }).message?.id;
          if (id === 'msg_re1')
            log.erase({ burrowId: pg.burrowId, rooms: [pg.conversationId], messageIds: ['msg_re3'] });
        };
        const c = recorder(eraseIn(u.prod));
        const d = recorder(eraseIn(u.fast));
        await subscribeBoth(u, c, d, { id: 'reentrant', topics: [conv()], after: () => null });
        for (let i = 0; i < 5; i++) publish(frame(conv(), message('message.created', `msg_re${i}`)));
        await u.flushed();
        sameRun(u, c, d);
        expect(JSON.stringify(c.out)).not.toContain('msg_re3');
      } finally {
        u.close();
      }
    } finally {
      t.close();
    }
  });

  it('evicts past erased heads and keeps its per-topic index trimmed', async () => {
    const t = await twin({ maxAgeMs: 3_600_000, maxCount: 4 });
    try {
      for (let i = 0; i < 4; i++) publish(frame(conv(), message('message.created', `msg_ev${i}`)));
      pg.services.bus.erase({
        burrowId: pg.burrowId,
        rooms: [pg.conversationId],
        messageIds: ['msg_ev0', 'msg_ev1'],
      });
      for (let i = 4; i < 9; i++) publish(frame(conv(), message('message.created', `msg_ev${i}`)));
      expect(t.fast.currentFloor).toBe(t.prod.currentFloor);
      const a = recorder();
      const b = recorder();
      await subscribeBoth(t, a, b, { id: 'after-evict', topics: [conv()], after: (log) => log.cursor(1, 5) });
      await t.flushed();
      sameRun(t, a, b);
      const stats = t.fast.stats();
      expect(stats.ring).toBeLessThanOrEqual(4);
      // The topic's live entries start at its first kept one: nothing evicted or erased stays at its head.
      expect(stats.topics).toBe(1);
      expect(stats.erasable).toBeLessThanOrEqual(stats.ring);
    } finally {
      t.close();
    }
  });

  it('overflows past 1000 pending rows the same way', async () => {
    const t = await twin();
    try {
      const a = recorder();
      const b = recorder();
      await subscribeBoth(t, a, b, { id: 'flood', topics: [conv()], after: () => null });
      for (let i = 0; i < 1005; i++) publish(frame(conv(), message('message.created', `msg_fl${i}`)));
      await t.flushed();
      expect(a.out.some((r) => r.kind === 'overflow')).toBe(true);
      sameRun(t, a, b);
      publish(frame(conv(), message('message.created', 'msg_fl_after')));
      await t.flushed();
      sameRun(t, a, b);
    } finally {
      t.close();
    }
  });

  it('follows topic changes and closes on a live subscription', async () => {
    const t = await twin();
    try {
      const principal = await loadPrincipalRow(pg.services.db, pg.personId);
      if (!principal) throw new Error('no person');
      const a = recorder();
      const b = recorder();
      const { p, f } = await subscribeBoth(t, a, b, {
        id: 'perm',
        topics: [conv(), burrow()],
        after: () => null,
      });
      publish(frame(conv(), message('message.created', 'msg_pm0')));
      prodSub(t.prod, 'perm').topics.delete(conv());
      (f as { revoke(topic: string): void }).revoke(conv());
      publish(frame(conv(), message('message.created', 'msg_pm1')));
      publish(frame(burrow(), runUpdated('run_pm1')));
      prodSub(t.prod, 'perm').topics.set(conv(), { principal });
      (f as { grant(topic: string, p: PrincipalRow): void }).grant(conv(), principal);
      publish(frame(conv(), message('message.created', 'msg_pm2')));
      await t.flushed();
      sameRun(t, a, b);
      expect(JSON.stringify(a.out)).not.toContain('msg_pm1');
      p.close();
      f.close();
      publish(frame(conv(), message('message.created', 'msg_pm3')));
      await t.flushed();
      sameRun(t, a, b);
      expect(JSON.stringify(a.out)).not.toContain('msg_pm3');
    } finally {
      t.close();
    }
  });
});

/* Path 10a: listThreadsIn ---------------------------------------------------------------------------- */

const place = (extra: Partial<ThreadPlace> = {}): ThreadPlace => ({
  id: pg.conversationId,
  agentId: pg.agentId,
  burrowId: pg.burrowId,
  personId: pg.personId,
  room: 'chat',
  ...extra,
});

type ListOptions = Omit<ThreadListOptions, 'room' | 'place'>;

async function sameList(p: ThreadPlace, options: ListOptions) {
  const due: string[][] = [[], [], []];
  const prod = await listThreadsIn(pg.services.db, p, { ...options, iconsDue: (r) => due[0]?.push(...r) });
  const fast = await listThreadsInFast(pg.services, p, { ...options, iconsDue: (r) => due[1]?.push(...r) });
  const cte = await listThreadsInCte(pg.services, p, { ...options, iconsDue: (r) => due[2]?.push(...r) });
  expect(fast).toStrictEqual(prod);
  expect(cte).toStrictEqual(prod);
  expect(due[1]).toStrictEqual(due[0]);
  expect(due[2]).toStrictEqual(due[0]);
  return prod;
}

/** Every page of a shelf, the fast reads matching on each; how many threads it had. */
async function walk(p: ThreadPlace, options: ListOptions, limit: number): Promise<number> {
  let before: string | undefined;
  let seen = 0;
  for (let page = 0; page < 400; page++) {
    const got = await sameList(p, { ...options, limit, ...(before ? { before } : {}) });
    seen += got.threads.length;
    before = got.next ?? undefined;
    if (!before) return seen;
  }
  throw new Error('too many pages');
}

describe('Path 10a: listThreadsInFast and listThreadsInCte match listThreadsIn', () => {
  beforeAll(async () => {
    const sql = pg.services.sql;
    const b = pg.burrowId;
    const c = pg.conversationId;
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const at = (min: number) => new Date(Date.now() - 3 * 86_400_000 + min * 60_000).toISOString();
    // Four threads posted in the same millisecond, the newest of all: a page edge falls among them.
    for (let i = 0; i < 4; i++) {
      await sql`insert into messages (id, burrow_id, conversation_id, author_id, text, created_at)
        values (${`msg_cdtie${i}`}, ${b}, ${c}, ${pg.personId}, ${`Same moment ${i}`}, ${future})`;
    }
    // A quiet request with only quiet replies is no thread; one with a reply of the agent's is.
    await sql`insert into messages (id, burrow_id, conversation_id, author_id, text, created_at, quiet, reply_count, last_reply_at)
      values ('msg_cdquiet0', ${b}, ${c}, ${pg.agentId}, 'Quiet run', ${at(1)}, true, 1, ${at(2)}),
             ('msg_cdquiet1', ${b}, ${c}, ${pg.agentId}, 'Quiet run that spoke', ${at(3)}, true, 1, ${at(4)})`;
    await sql`insert into messages (id, burrow_id, conversation_id, thread_root_id, author_id, text, created_at, quiet)
      values ('msg_cdquiet0r', ${b}, ${c}, 'msg_cdquiet0', ${pg.agentId}, 'still quiet', ${at(2)}, true),
             ('msg_cdquiet1r', ${b}, ${c}, 'msg_cdquiet1', ${pg.agentId}, 'Found it.', ${at(4)}, false)`;
    // Threads about something, one of files only, one whose first message and last reply are approval cards.
    await sql`insert into messages (id, burrow_id, conversation_id, author_id, text, created_at, subject_kind, subject_id, subject_name)
      values ('msg_cdsubj0', ${b}, ${c}, ${pg.personId}, 'Disk on node-a.example.com', ${at(5)}, 'host', 'hst_a', 'node-a'),
             ('msg_cdsubj1', ${b}, ${c}, ${pg.personId}, 'Disk on node-b.example.com', ${at(6)}, 'host', 'hst_b', 'node-b'),
             ('msg_cdsubj2', ${b}, ${c}, ${pg.personId}, 'Backups on node-a.example.com', ${at(7)}, 'host', 'hst_a', 'node-a')`;
    // A turn at work in one of them, so the rows' "working" is read.
    await sql`insert into dispatches (id, burrow_id, agent_id, trigger, mode, conversation_id, message_id,
        thread_root_id, state, created_at)
      values ('dsp_cdwork', ${b}, ${pg.agentId}, 'mention', 'reply', ${c}, 'msg_cdsubj1', 'msg_cdsubj1', 'running', ${at(6)})`;
    await sql`insert into messages (id, burrow_id, conversation_id, author_id, text, created_at, attachment_ids)
      values ('msg_cdfiles', ${b}, ${c}, ${pg.personId}, '', ${at(8)}, '{att_cd1,att_cd2}'::text[])`;
    const [apr] = await sql<
      { id: string }[]
    >`select id from approvals where burrow_id = ${b} order by id limit 1`;
    if (!apr) throw new Error('the seed has no approval');
    // The benchmark seed's action has no params, which a member's card words need (production reads them too).
    await sql`update approvals set action = jsonb_build_object('type', 'custom', 'params',
        jsonb_build_object('name', 'restart_worker', 'keyId', 'deploy.production', 'data', '{}'::jsonb))
      where id = ${apr.id}`;
    const card = JSON.stringify({ kind: 'approval', approvalId: apr.id });
    await sql`insert into messages (id, burrow_id, conversation_id, author_id, text, created_at, card, reply_count, last_reply_at)
      values ('msg_cdcard', ${b}, ${c}, ${pg.agentId}, 'May I restart the worker?', ${at(9)}, ${card}::jsonb, 1, ${at(10)})`;
    await sql`insert into messages (id, burrow_id, conversation_id, thread_root_id, author_id, text, created_at, card)
      values ('msg_cdcardr', ${b}, ${c}, 'msg_cdcard', ${pg.agentId}, 'Restart it now?', ${at(10)}, ${card}::jsonb)`;
  }, 120_000);

  it('answers every shelf, page and view the same, with and without the covering indexes', async () => {
    try {
      for (const indexed of [false, true]) {
        if (indexed) await applyPerfCoveringIndexes(pg.services.sql);
        for (const p of [place(), place({ room: 'channel' }), place({ member: { locale: 'nl' } })]) {
          await sameList(p, { limit: 50, state: 'open' });
          await sameList(p, { limit: 50, state: 'settled' });
          await sameList(p, { limit: 50 });
          await sameList(p, { limit: 50, state: 'open', subject: { kind: 'host' as never } });
          await sameList(p, { limit: 50, subject: { kind: 'host' as never, id: 'hst_a' } });
          await sameList(p, { limit: 50, before: 'not a time' });
        }
        // The tie: limit 2 ends the page inside the four threads of one millisecond.
        const tie = await sameList(place(), { limit: 2, state: 'open' });
        expect(tie.threads.filter((x) => x.rootId.startsWith('msg_cdtie')).length).toBe(4);
        const all = await sameList(place(), { limit: 200 });
        const ids = all.threads.map((x) => x.rootId);
        expect(ids).toContain('msg_cdquiet1');
        expect(ids).not.toContain('msg_cdquiet0');
        expect(all.threads.find((x) => x.rootId === 'msg_cdfiles')?.text).toBe('2 files');
        expect(all.threads.some((x) => x.repo)).toBe(true);
        expect(all.threads.some((x) => x.working)).toBe(true);
        expect(all.threads.some((x) => x.handedOver)).toBe(true);
        expect(all.threads.some((x) => x.waiting)).toBe(true);
        expect(all.threads.some((x) => x.title)).toBe(true);
        for (const state of ['open', 'settled', undefined] as const) {
          const n = await walk(place(), state ? { state } : {}, 7);
          expect(n).toBeGreaterThan(0);
        }
      }
    } finally {
      await dropPerfCoveringIndexes(pg.services.sql);
    }
  }, 300_000);
});

/* Path 10a: the commit ------------------------------------------------------------------------------- */

const DROPPED = new Set(['id', 'ord', 'seq', 'prev_hash', 'hash', 'sig', 'updated_at']);

function dropKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dropKeys);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !DROPPED.has(k))
        .map(([k, x]) => [k, dropKeys(x)]),
    );
  return v;
}

function normalized(v: unknown, names: Record<string, string>): unknown {
  let s = JSON.stringify(v ?? null);
  for (const [from, to] of Object.entries(names)) s = s.split(from).join(to);
  return dropKeys(JSON.parse(s));
}

async function rowOf(table: 'messages' | 'conversations', id: string): Promise<Record<string, unknown>> {
  const sql = pg.services.sql;
  const rows =
    table === 'messages'
      ? await sql<{ r: Record<string, unknown> }[]>`select to_jsonb(t) as r from messages t where id = ${id}`
      : await sql<
          { r: Record<string, unknown> }[]
        >`select to_jsonb(t) as r from conversations t where id = ${id}`;
  return rows[0]?.r ?? {};
}

const changed = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  Object.fromEntries(
    Object.keys(after)
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((k) => [k, after[k]]),
  );

type Commit = typeof commitSendMessageFast;
const prodCommit: Commit = (services, input, ctx) => services.pipeline.commit(sendMessage, input, ctx);

/** One commit and everything it wrote, with its own ids named generically. */
async function commitState(commit: Commit, rootId: string, actorId: string, text: string, now: Date) {
  const sql = pg.services.sql;
  const rootBefore = await rowOf('messages', rootId);
  const convBefore = await rowOf('conversations', pg.conversationId);
  const result = await commit(
    pg.services,
    { conversationId: pg.conversationId, threadRootId: rootId, text },
    { burrowId: pg.burrowId, actorId, now },
  );
  await pg.drainBackground();
  const [made] = await sql<{ id: string }[]>`
    select id from messages where thread_root_id = ${rootId} order by ord desc limit 1`;
  if (!made) throw new Error('no message');
  const eventIds = result.status === 'ok' ? result.eventIds : [];
  const names: Record<string, string> = { [made.id]: '<msg>', [rootId]: '<root>' };
  eventIds.forEach((id, i) => {
    names[id] = `<ev${i}>`;
  });
  const events = await sql<{ r: Record<string, unknown> }[]>`
    select to_jsonb(e) as r from events e where id = any(${eventIds}::text[]) order by seq`;
  const dispatches = await sql<{ r: Record<string, unknown> }[]>`
    select to_jsonb(d) as r from dispatches d where message_id = ${made.id} order by id`;
  dispatches.forEach((d, i) => {
    names[d.r.id as string] = `<dsp${i}>`;
  });
  const docs = await sql<{ r: Record<string, unknown> }[]>`
    select to_jsonb(s) as r from search_documents s where to_jsonb(s)::text like ${`%${made.id}%`}`;
  return {
    messageId: made.id,
    state: normalized(
      {
        status: result.status,
        result: result.status === 'ok' ? result.result : null,
        message: await rowOf('messages', made.id),
        root: changed(rootBefore, await rowOf('messages', rootId)),
        conversation: changed(convBefore, await rowOf('conversations', pg.conversationId)),
        events: events.map((e) => e.r),
        dispatches: dispatches.map((d) => d.r),
        searchDocuments: docs.map((d) => d.r),
      },
      names,
    ),
  };
}

async function chainIsWhole() {
  const report = await verifyBurrowChain(pg.services.db, pg.burrowId);
  expect(report.failures).toStrictEqual([]);
  expect(report.ok).toBe(true);
  const [row] = await pg.services.sql<{ n: number; lo: number; hi: number; links: number }[]>`
    select count(*)::int as n, min(seq)::int as lo, max(seq)::int as hi, count(distinct prev_hash)::int as links
      from events where burrow_id = ${pg.burrowId}`;
  expect(row && row.hi - row.lo + 1).toBe(row?.n);
  expect(row?.links).toBe(row?.n);
}

describe('Path 10a: commitSendMessageFast writes what the pipeline writes', () => {
  it('stores the same message, root, conversation, events, dispatches and search rows', async () => {
    const roots = pg.rootIds;
    const cases = [
      { actor: pg.personId, a: roots[3], b: roots[7] },
      { actor: pg.agentId, a: roots[9], b: roots[11] },
    ];
    for (const [i, c] of cases.entries()) {
      if (!c.a || !c.b) throw new Error('the seed has too few threads');
      const now = new Date(Date.UTC(2026, 11, 14, 9, i, 0));
      const text = `Checked node-${i}.example.com: all good.`;
      const prod = await commitState(prodCommit, c.a, c.actor, text, now);
      // A second later: the conversation's own times then change on both commits.
      const fast = await commitState(
        commitSendMessageFast,
        c.b,
        c.actor,
        text,
        new Date(now.getTime() + 1000),
      );
      const later = new Date(now.getTime() + 1000).toISOString().slice(0, 19);
      const sameTime = (s: unknown) =>
        JSON.parse(JSON.stringify(s).split(later).join(now.toISOString().slice(0, 19)));
      expect(sameTime(fast.state)).toStrictEqual(sameTime(prod.state));
    }
    await chainIsWhole();
  }, 120_000);

  it('keeps one whole chain under concurrent commits from both pipelines', async () => {
    const roots = pg.rootIds;
    await Promise.all(
      Array.from({ length: 16 }, (_, i) => {
        const root = roots[(i * 5 + 13) % roots.length] as string;
        const commit = i % 2 ? commitSendMessageFast : prodCommit;
        return commit(
          pg.services,
          { conversationId: pg.conversationId, threadRootId: root, text: `Concurrent reply ${i}` },
          { burrowId: pg.burrowId, actorId: i % 3 ? pg.personId : pg.agentId },
        );
      }),
    );
    await pg.drainBackground();
    await chainIsWhole();
  }, 120_000);

  it('still scrubs what the agent holds', async () => {
    const secret = 'example-secret-7f3a9c2d41b8';
    rememberTurnSecret(pg.services, pg.agentId, 'dsp_cdscrub', secret);
    try {
      const root = pg.rootIds[21] as string;
      const result = await commitSendMessageFast(
        pg.services,
        { conversationId: pg.conversationId, threadRootId: root, text: `The key is ${secret}.` },
        { burrowId: pg.burrowId, actorId: pg.agentId },
      );
      expect(result.status).toBe('ok');
      const [row] = await pg.services.sql<{ text: string }[]>`
        select text from messages where thread_root_id = ${root} order by ord desc limit 1`;
      expect(row?.text).toContain('The key is');
      expect(row?.text).not.toContain(secret);
      const leaked = await pg.services.sql`
        select 1 from events where burrow_id = ${pg.burrowId} and to_jsonb(events)::text like ${`%${secret}%`}`;
      expect(leaked.length).toBe(0);
    } finally {
      forgetTurnSecrets(pg.services, ['dsp_cdscrub']);
    }
  }, 60_000);

  it('rolls a savepoint back with its events and keeps the chain whole after another emit', async () => {
    const probe = {
      name: 'perf_attempt_probe',
      schema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
      async apply(_tx: unknown, ctx: Parameters<CommandDef['apply']>[1]) {
        const fields = (n: number) =>
          ({
            type: 'message.question_ignored',
            kind: 'Messages',
            text: null,
            where: null,
            payload: { probe: n },
          }) as never;
        await ctx.emit(fields(1));
        await ctx
          .attempt(async () => {
            await ctx.emit(fields(2));
            throw new Error('roll back');
          })
          .catch(() => undefined);
        await ctx.emit(fields(3));
        return 'done';
      },
    } as unknown as CommandDef;
    const opts = { burrowId: pg.burrowId, actorId: pg.personId };
    const prod = await pg.services.pipeline.commit(probe, {}, opts);
    const fast = await commitFast(pg.services, probe, {}, opts);
    for (const r of [prod, fast]) {
      expect(r.status).toBe('ok');
      if (r.status !== 'ok') continue;
      expect(r.eventIds.length).toBe(2);
      const rows = await pg.services.sql<{ seq: number; probe: number }[]>`
        select seq::int as seq, (payload->>'probe')::int as probe from events
         where id = any(${[...r.eventIds]}::text[]) order by seq`;
      expect(rows.map((x) => x.probe)).toStrictEqual([1, 3]);
      expect((rows[1]?.seq ?? 0) - (rows[0]?.seq ?? 0)).toBe(1);
    }
    await chainIsWhole();
  }, 60_000);
});
