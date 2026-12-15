/**
 * Path 8 worker: unread counts and exact full-text search against a lived-in, skewed world on a disposable Postgres 17.
 *
 *   --variant baseline | 8a | 8b | 8s-a | 8s-c   [--quick] [--scale <n>]
 *
 * Variants:
 * - `baseline`: pre-step-7 schema (the 4 indexes from `0136_unread_search_indexes` dropped) and frozen pre-step-7
 *   unread & search implementations (`scripts/perf/baselines/08-postgres-chats-search-baseline.ts`).
 * - `8a`: unmodified migrated production build (all 4 indexes from `0136_unread_search_indexes` plus integrated
 *   production unread counts, `personUnreadCounts`, and exact `search`).
 * - `8s-a`: isolated exact-search view (`messages_unsearchable_idx` from `0136` plus integrated production `search`,
 *   with frozen baseline unread and the 3 unread indexes dropped).
 * - `8b`: experimental last-two-authors trigger prototype (`scripts/perf/prototypes/08-postgres-chats-search.ts`,
 *   not shipped) on pre-step-7 indexes.
 * - `8s-c`: experimental in-process inverted index ceiling (not shipped, excluded from drop-in speedups).
 *
 * Reads are measured after `VACUUM ANALYZE` and again after fresh writes (`.fresh`), each pool connection warmed
 * past Postgres's five-execution generic-plan threshold first.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SearchCounts, type SearchResultType, searchFilterOf } from '@whombat/core';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { unreadRootIds, unreadThreads } from '../../../apps/server/src/chats/unread.ts';
import type { BurrowRow } from '../../../apps/server/src/commit/types.ts';
import type { Db, Sql } from '../../../apps/server/src/db/client.ts';
import * as schema from '../../../apps/server/src/db/schema/index.ts';
import { hiddenConversationIds } from '../../../apps/server/src/github/visibility.ts';
import {
  burrowConversationIds,
  personUnreadCounts,
  unreadCounts,
} from '../../../apps/server/src/read/conversations.ts';
import { loadPrincipalRow, type PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { type SearchInput, search } from '../../../apps/server/src/read/search.ts';
import { IDS, TEST_BURROW_ID } from '../../../apps/server/src/seed/test-world.ts';
import type { Services } from '../../../apps/server/src/services.ts';
import {
  ALL_STEP7_INDEXES,
  dropIndexes,
  personUnreadCountsBaseline,
  SEARCH_STEP7_INDEX,
  searchBaseline,
  UNREAD_STEP7_INDEXES,
  unreadCountsBaseline,
  unreadRootIdsBaseline,
  unreadThreadsBaseline,
} from '../baselines/08-postgres-chats-search-baseline.ts';
import { forceGc, measureWorkload, type SampleStats } from '../lib/harness.ts';
import { createPerfDb, diffWalSnapshots, type PerfDbHandle, type PgWalSnapshot } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import {
  DECISION_JOIN,
  decisionReadable,
  TRACKER_8B,
  tsQueryOf,
  type UnreadImpl,
  unread8b,
  ZERO_COUNTS,
} from '../prototypes/08-postgres-chats-search.ts';

/* The seeded world ------------------------------------------------------------------------------------ */

/**
 * The server's services, imported only when the worker runs: they pull in the whole runtime, which the integration
 * test (it shares the seeding below) doesn't need.
 */
async function makeServices(
  handle: PerfDbHandle,
): Promise<{ services: Services; close: () => Promise<void> }> {
  const [{ loadConfig }, { MemoryMailer }, { createServices, silentLogger }] = await Promise.all([
    import('../../../apps/server/src/config.ts'),
    import('../../../apps/server/src/mail/mailer.ts'),
    import('../../../apps/server/src/services.ts'),
  ]);
  const dirs = ['files', 'backups', 'finance'].map((d) => mkdtempSync(join(tmpdir(), `wb-perf08-${d}-`)));
  const config = loadConfig({
    WHOMBAT_FILES_DIR: dirs[0],
    WHOMBAT_BACKUP_FILES_DIR: dirs[1],
    WHOMBAT_FINANCE_DIR: dirs[2],
    DATABASE_URL: handle.url,
    NODE_ENV: 'production',
    WHOMBAT_MASTER_KEY: Buffer.alloc(32, 0x42).toString('base64'),
    RUNNER_TOKEN: 'perf-synthetic-runner-token-0123456789abcdef',
    WHOMBAT_CONTENT_KEY_FILE: join(dirs[0] as string, 'content.key'),
    WHOMBAT_MANAGER_SOCKET: join(dirs[0] as string, 'manager.sock'),
    WHOMBAT_ADMIN_SOCKET: join(dirs[0] as string, 'admin.sock'),
    LOG_LEVEL: 'silent',
  });
  const services = createServices({ config, sql: handle.sql, mailer: new MemoryMailer(), log: silentLogger });
  return {
    services,
    close: async () => {
      await services.github.idle().catch(() => {});
      await services.background.settle();
      services.github.close();
      services.typing.close();
      services.files.close();
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    },
  };
}

/**
 * The few rows of the test world the chats world stands on (the burrow, its person and agent, the person's Chat and a
 * branch room), written directly: for the integration test, which runs without the services. The worker loads the
 * full test world instead.
 */
export async function seedBaseWorld(q: Sql): Promise<void> {
  const at = new Date(Date.now() - 200 * 86_400_000).toISOString();
  const key = {
    public_key: '00'.repeat(32),
    fingerprint: 'perf',
    secret_key_enc: 'v1:unused',
    created_at: at,
  };
  await q`insert into burrows ${q({ id: TEST_BURROW_ID, name: 'Burrow HQ', slug: 'burrow-hq', time_zone: 'Europe/Amsterdam', created_at: at })}`;
  await q`insert into principals ${q([
    { id: IDS.mara, burrow_id: TEST_BURROW_ID, kind: 'person', name: 'Mara Okafor', handle: 'mara', ...key },
    { id: IDS.dusty, burrow_id: TEST_BURROW_ID, kind: 'agent', name: 'Dusty', handle: 'dusty', ...key },
  ])}`;
  await q`insert into conversations ${q([
    {
      id: IDS.dmDusty,
      burrow_id: TEST_BURROW_ID,
      kind: 'dm',
      slug: 'dusty--mara',
      title: 'Dusty',
      dm_agent_id: IDS.dusty,
      dm_person_id: IDS.mara,
      created_at: at,
    },
    {
      id: IDS.general,
      burrow_id: TEST_BURROW_ID,
      kind: 'branch',
      slug: 'general',
      title: 'general',
      dm_agent_id: null,
      dm_person_id: null,
      created_at: at,
    },
  ])}`;
}

export interface ChatsWorld {
  burrowId: string;
  owner: string;
  agent: string;
  team: string;
  board: string;
  chat: string;
  /** Everyone who reads the team channel: the owner and nine members. */
  readers: string[];
  caughtUp: string;
  behind: string;
  neverRead: string;
  /** A member who isn't picked for the board channel and approves nothing. */
  member: string;
  openRoots: Map<string, string[]>;
  messages: number;
  documents: number;
  approvals: number;
}

const EN = (
  'release deploy server backup invoice billing report meeting schedule database network storage monitor alert ' +
  'dashboard ticket customer update review branch commit build pipeline config service latency memory disk queue ' +
  'worker export import payment budget contract supplier calendar agenda roadmap feature bugfix hotfix staging ' +
  'production metrics logs traces certificate domain firewall router printer laptop phone tablet license vendor ' +
  'quote order delivery warehouse shipment office holiday training onboarding handbook policy security password ' +
  'account profile upload download sync reminder note draft summary question answer idea plan task project sprint ' +
  'retro standup demo feedback survey design mockup prototype research analysis forecast revenue expense receipt tax'
).split(' ');
const NL = (
  'overleg planning afspraak vergadering rekening offerte levering magazijn klant leverancier begroting uitgave ' +
  'ontvangst belasting controle vakantie opleiding beleid beveiliging wachtwoord gebruiker bestand telefoon netwerk ' +
  'opslag melding storing oplossing vraag antwoord idee taak verslag samenvatting agenda kalender herinnering'
).split(' ');

function words(rng: SeededRng, dutch: boolean): string {
  const vocab = dutch ? NL : EN;
  const out: string[] = [];
  const n = rng.int(6, 22);
  for (let i = 0; i < n; i++) out.push(vocab[Math.floor(vocab.length * rng.next() ** 2)] as string);
  // The broad word nearly every document has, and the rare words a selective query finds.
  if (rng.next() < 0.95) out.splice(rng.int(0, out.length), 0, 'team');
  if (rng.next() < 0.012) out.push(dutch ? 'factuur' : 'kubernetes');
  if (rng.next() < 0.006) out.push(dutch ? 'betaling' : 'cluster');
  if (rng.next() < 0.004) out.push('gateway');
  return `${out.join(' ')}.`;
}

interface SeedMessage {
  id: string;
  conv: string;
  author: string;
  at: number;
  text: string;
  mentions: string;
  root: string | null;
  quiet: boolean;
  deleted: boolean;
  settled: boolean;
  finance: boolean;
  outsiders: boolean;
  provenance: string | null;
}

/** Seeds the skewed world on top of the test world: 500 threads (half settled), ≈24.5k messages, 10 readers. */
export async function seedChatsWorld(
  q: Sql,
  options: { scale?: number; seed?: number } = {},
): Promise<ChatsWorld> {
  const scale = options.scale ?? 1;
  const rng = new SeededRng(options.seed ?? 8);
  const burrowId = TEST_BURROW_ID;
  const owner = IDS.mara;
  const agent = IDS.dusty;
  const team = 'cnv_perf-team';
  const board = 'cnv_perf-board';
  const chat = IDS.dmDusty;
  const members = Array.from({ length: 9 }, (_, i) => `prn_perf-m${String(i + 1).padStart(2, '0')}`);
  const joined = new Date(Date.now() - 120 * 86_400_000).toISOString();
  await q`insert into principals ${q(
    members.map((id, i) => ({
      id,
      burrow_id: burrowId,
      kind: 'person',
      name: `Member ${i + 1}`,
      handle: `member${i + 1}`,
      public_key: '00'.repeat(32),
      fingerprint: 'perf',
      secret_key_enc: 'v1:unused',
      created_at: joined,
      member_access: 'ask',
      member_role: i < 2 ? 'admin' : 'member',
      position: i + 1,
    })),
  )}`;
  await q`insert into conversations ${q([
    {
      id: team,
      burrow_id: burrowId,
      kind: 'channel',
      slug: 'team',
      title: 'team',
      created_at: joined,
      channel_visibility: null,
    },
    {
      id: board,
      burrow_id: burrowId,
      kind: 'channel',
      slug: 'board',
      title: 'board',
      created_at: joined,
      channel_visibility: 'picked',
    },
  ])}`;
  const picked = [members[3] as string, members[4] as string];
  await q`insert into channel_members ${q(
    picked.map((p) => ({ conversation_id: board, principal_id: p, burrow_id: burrowId, added_at: joined })),
  )}`;
  const readers = [owner, ...members];
  const boardReaders = [owner, members[0] as string, members[1] as string, ...picked];

  const total = Math.max(40, Math.round(500 * scale));
  const heavy = Math.max(1, Math.round(10 * scale));
  const medium = Math.max(2, Math.round(90 * scale));
  const sizes = Array.from({ length: total }, (_, i) => (i < heavy ? 500 : i < heavy + medium ? 100 : 25));
  rng.shuffle(sizes);
  const now = Date.now();
  const span = 60 * 86_400_000;
  const msgs: SeedMessage[] = [];
  const roomOf: string[] = [];
  const settledSet = new Set(rng.shuffle(Array.from({ length: total }, (_, i) => i)).slice(0, total / 2));
  for (let t = 0; t < total; t++) {
    const r = rng.next();
    const conv = r < 0.72 ? team : r < 0.8 ? board : chat;
    roomOf.push(conv);
    const people = conv === chat ? [owner] : conv === board ? boardReaders : readers;
    const author = () =>
      rng.next() < 0.25 || conv === chat ? (rng.next() < 0.6 ? agent : owner) : rng.pick(people);
    const flags = () => ({
      finance: rng.next() < 0.01,
      outsiders: rng.next() < 0.005,
      provenance: rng.next() < 0.005 ? 'feedback_assessment' : null,
    });
    const rootAt = now - span + Math.floor(rng.next() * (span - 86_400_000));
    const rootId = `msg_perf-${t}-0`;
    const mention = () => (rng.next() < 0.05 ? rng.pick(people) : '');
    const dutch = rng.next() < (conv === chat ? 0.4 : 0.25);
    msgs.push({
      id: rootId,
      conv,
      author: author(),
      at: rootAt,
      text: words(rng, dutch),
      mentions: mention(),
      root: null,
      quiet: false,
      deleted: rng.next() < 0.01,
      settled: settledSet.has(t),
      ...flags(),
    });
    const window = Math.min(
      now - rootAt - 1000,
      (sizes[t] as number) >= 500 ? 30 * 86_400_000 : 5 * 86_400_000,
    );
    for (let k = 1; k <= (sizes[t] as number); k++) {
      msgs.push({
        id: `msg_perf-${t}-${k}`,
        conv,
        author: author(),
        at: rootAt + 1 + Math.floor(rng.next() * window),
        text: words(rng, dutch),
        mentions: mention(),
        root: rootId,
        quiet: rng.next() < 0.02,
        deleted: rng.next() < 0.02,
        settled: false,
        ...flags(),
      });
    }
  }
  msgs.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  for (let i = 0; i < msgs.length; i += 4000) {
    const c = msgs.slice(i, i + 4000);
    const json = JSON.stringify(
      c.map((m) => ({ ...m, at: new Date(m.at).toISOString(), prov: m.provenance, men: m.mentions })),
    );
    // Rows as one JSON parameter: arrays of nullable values don't need a client-side array serializer.
    await q`insert into messages (id, burrow_id, conversation_id, author_id, created_at, text, mentions, thread_root_id,
        quiet, deleted_at, finance, outsiders_run, provenance)
      select e->>'id', ${burrowId}, e->>'conv', e->>'author', (e->>'at')::timestamptz, e->>'text',
             coalesce(string_to_array(nullif(e->>'men', ''), ','), '{}'), e->>'root', (e->>'quiet')::bool,
             case when (e->>'deleted')::bool then (e->>'at')::timestamptz end, (e->>'finance')::bool,
             (e->>'outsiders')::bool, e->>'prov'
        from jsonb_array_elements(${json}::jsonb) with ordinality as u(e, n)
       order by n`;
  }
  await q`update messages r set reply_count = x.n, last_reply_at = x.last, thread_participant_ids = x.parts
    from (select thread_root_id, count(*) filter (where deleted_at is null)::int as n, max(created_at) as last,
                 array_agg(distinct author_id) as parts
            from messages where thread_root_id like 'msg_perf-%' group by thread_root_id) x
   where r.id = x.thread_root_id`;
  const settledIds = msgs.filter((m) => m.settled).map((m) => m.id);
  await q`update messages set settled_at = coalesce(last_reply_at, created_at) + interval '1 hour', settled_how = 'person'
    where id in (select jsonb_array_elements_text(${JSON.stringify(settledIds)}::jsonb))`;

  // Read markers: six readers mostly caught up, three behind, one who never read anything.
  const ords = await q<{ id: string; root: string | null; conv: string; ord: string }[]>`
    select id, thread_root_id as root, conversation_id as conv, ord::text from messages where id like 'msg_perf-%'
    order by ord`;
  const threadOrds = new Map<string, number[]>();
  const topOrds = new Map<string, number[]>();
  for (const r of ords) {
    const key = r.root ?? r.id;
    const list = threadOrds.get(key) ?? [];
    list.push(Number(r.ord));
    threadOrds.set(key, list);
    if (!r.root) topOrds.set(r.conv, [...(topOrds.get(r.conv) ?? []), Number(r.ord)]);
  }
  const reads: { root: string; pid: string; ord: number }[] = [];
  const states: { conv: string; pid: string; ord: number }[] = [];
  const at = (list: number[], f: number) =>
    list[Math.min(list.length - 1, Math.floor(list.length * f))] as number;
  for (const conv of [team, board, chat]) {
    const audience = conv === chat ? [owner] : conv === board ? boardReaders : readers;
    const tops = topOrds.get(conv) ?? [];
    for (const pid of audience) {
      const idx = readers.indexOf(pid);
      const kind = idx < 6 ? 'caught' : idx < 9 ? 'behind' : 'never';
      if (kind === 'never' || tops.length === 0) continue;
      states.push({ conv, pid, ord: at(tops, kind === 'caught' ? 0.97 : 0.5) });
      for (let t = 0; t < total; t++) {
        if (roomOf[t] !== conv) continue;
        const list = threadOrds.get(`msg_perf-${t}-0`) ?? [];
        const r = rng.next();
        if (kind === 'caught') reads.push({ root: `msg_perf-${t}-0`, pid, ord: at(list, r < 0.9 ? 1 : 0.6) });
        else if (r < 0.4) reads.push({ root: `msg_perf-${t}-0`, pid, ord: at(list, 0.5) });
      }
    }
  }
  await q`insert into read_states (conversation_id, principal_id, last_read_ord)
    select e->>'conv', e->>'pid', (e->>'ord')::bigint from jsonb_array_elements(${JSON.stringify(states)}::jsonb) e
    on conflict (conversation_id, principal_id) do update set last_read_ord = excluded.last_read_ord`;
  for (let i = 0; i < reads.length; i += 5000) {
    const c = reads.slice(i, i + 5000);
    await q`insert into thread_reads (root_id, principal_id, last_read_ord)
      select e->>'root', e->>'pid', (e->>'ord')::bigint from jsonb_array_elements(${JSON.stringify(c)}::jsonb) e`;
  }

  // Search documents as the index writes them (unsearchable ones too: indexed before the rule), and decisions.
  await q`insert into search_documents (id, burrow_id, type, conversation_id, "where", author_id, text, link, created_at)
    select m.id, m.burrow_id,
           case when m.thread_root_id is null and m.reply_count > 0 then 'THREAD' else 'MESSAGE' end,
           m.conversation_id, case when c.kind = 'channel' then '#' || c.slug else c.title end, m.author_id, m.text,
           jsonb_build_object('type', 'message', 'messageId', m.id), m.created_at
      from messages m join conversations c on c.id = m.conversation_id
     where m.id like 'msg_perf-%' and m.deleted_at is null`;
  const approvalCount = Math.max(8, Math.round(60 * scale));
  const aps = Array.from({ length: approvalCount }, (_, i) => ({
    id: `apr_perf-${i}`,
    number: 1000 + i,
    priv: i % 2 === 0,
    at: new Date(now - Math.floor(rng.next() * span)).toISOString(),
  }));
  // Half of them private to the owner (rows from before private approvals went): a member never finds those.
  await q`insert into approvals (id, burrow_id, number, requester_id, key_id, action, title, question, conditions,
      state, execution, conversation_id, created_at)
    select u.id, ${burrowId}, u.number, ${agent}, 'deploy.staging',
           jsonb_build_object('type', 'deploy', 'params', jsonb_build_object('environment', 'staging',
             'service', 'gateway', 'ref', 'main', 'sha', null, 'prNumber', null)),
           'Approve the gateway rollout for service ' || u.number, 'Roll out the gateway?',
           jsonb_build_array((jsonb_build_object('kind', 'person_approves', 'approverIds', jsonb_build_array(${owner}::text))
             || case when u.priv then '{"private": true}'::jsonb else '{}'::jsonb end)),
           'pending', '{"state": "idle", "startedAt": null, "finishedAt": null, "durationMs": null, "resultUrl": null, "error": null}'::jsonb,
           ${team}, u.at
      from jsonb_to_recordset(${JSON.stringify(aps)}::jsonb) as u(id text, number int, priv bool, at timestamptz)`;
  await q`insert into search_documents (id, burrow_id, type, conversation_id, "where", author_id, text, link, created_at)
    select a.id, a.burrow_id, 'DECISION', a.conversation_id, '#team', a.requester_id,
           a.title || ' · team rollout of the gateway', jsonb_build_object('type', 'approval', 'number', a.number),
           a.created_at
      from approvals a where a.id like 'apr_perf-%'`;
  const [docs] = await q<{ n: number }[]>`select count(*)::int as n from search_documents`;
  const openRoots = new Map<string, string[]>();
  const byId = new Map(msgs.map((m) => [m.id, m]));
  for (let t = 0; t < total; t++) {
    const m = byId.get(`msg_perf-${t}-0`);
    if (!m || m.settled || m.deleted) continue;
    openRoots.set(m.conv, [...(openRoots.get(m.conv) ?? []), m.id]);
  }
  return {
    burrowId,
    owner,
    agent,
    team,
    board,
    chat,
    readers,
    caughtUp: members[0] as string,
    behind: members[6] as string,
    neverRead: members[8] as string,
    member: members[2] as string,
    openRoots,
    messages: msgs.length,
    documents: docs?.n ?? 0,
    approvals: approvalCount,
  };
}

/* 8s-c: in-process inverted index (ceiling experiment, not an exact Postgres drop-in) ------------------ */

export interface InProcessIndex {
  ids: string[];
  convs: (string | null)[];
  createdAtMs: Float64Array;
  docLen: Uint16Array;
  avgLen: number;
  postings: Map<string, { docs: Int32Array; tf: Uint16Array }>;
  /** One bitset per result type, for chip counts by popcount. */
  typeBits: Map<SearchResultType, Uint32Array>;
  /** Exact visibility per viewer key (the production predicate without words, evaluated by Postgres once). */
  visibility: Map<string, Uint32Array>;
  words: number;
  buildMs: number;
  approxBytes: number;
}

const LEXEME = /'((?:[^']|'')*)'(?::([0-9A-D,]+))?/g;
const setBit = (bits: Uint32Array, i: number) => {
  bits[i >>> 5] = (bits[i >>> 5] as number) | (1 << (i & 31));
};
const hasBit = (bits: Uint32Array, i: number) => ((bits[i >>> 5] as number) & (1 << (i & 31))) !== 0;
function popcount(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/** Builds the index from the documents' stored `tsv` (the same lexemes Postgres matches). */
export async function buildInProcessIndex(db: Db, burrowId: string): Promise<InProcessIndex> {
  const t0 = performance.now();
  const rows = await db.execute<{
    id: string;
    type: SearchResultType;
    conversation_id: string | null;
    created_at: Date;
    tsv: string;
  }>(sql`select id, type, conversation_id, created_at, tsv::text as tsv
           from search_documents where burrow_id = ${burrowId} order by id`);
  const n = rows.length;
  const words = (n + 31) >>> 5;
  const lists = new Map<string, { docs: number[]; tf: number[] }>();
  const index: InProcessIndex = {
    ids: new Array(n),
    convs: new Array(n),
    createdAtMs: new Float64Array(n),
    docLen: new Uint16Array(n),
    avgLen: 1,
    postings: new Map(),
    typeBits: new Map(),
    visibility: new Map(),
    words,
    buildMs: 0,
    approxBytes: 0,
  };
  let total = 0;
  rows.forEach((r, i) => {
    index.ids[i] = r.id;
    index.convs[i] = r.conversation_id;
    index.createdAtMs[i] = new Date(r.created_at).getTime();
    let bits = index.typeBits.get(r.type);
    if (!bits) {
      bits = new Uint32Array(words);
      index.typeBits.set(r.type, bits);
    }
    setBit(bits, i);
    let len = 0;
    for (const m of r.tsv.matchAll(LEXEME)) {
      const lex = (m[1] ?? '').replace(/''/g, "'");
      const tf = m[2] ? m[2].split(',').length : 1;
      len += tf;
      let list = lists.get(lex);
      if (!list) {
        list = { docs: [], tf: [] };
        lists.set(lex, list);
      }
      list.docs.push(i);
      list.tf.push(Math.min(tf, 65535));
    }
    index.docLen[i] = Math.min(len, 65535);
    total += len;
  });
  index.avgLen = n ? total / n : 1;
  index.approxBytes = n * (8 + 2 + 64) + index.typeBits.size * words * 4;
  for (const [lex, l] of lists) {
    index.postings.set(lex, { docs: Int32Array.from(l.docs), tf: Uint16Array.from(l.tf) });
    index.approxBytes += l.docs.length * 6 + lex.length * 2 + 64;
  }
  index.buildMs = performance.now() - t0;
  return index;
}

/** Every document the viewer may open, whatever the words: the same predicates production's scope uses. */
export async function visibleDocIds(
  db: Db,
  viewer: PrincipalRow,
  burrow: BurrowRow,
  hiddenChannelIds: readonly string[] = [],
): Promise<Set<string>> {
  const rooms = new Set(await burrowConversationIds(db, burrow.id));
  const visible = new Set(rooms);
  if (viewer.kind === 'agent')
    for (const id of await hiddenConversationIds(db, viewer.burrowId)) visible.delete(id);
  for (const id of hiddenChannelIds) visible.delete(id);
  const rows = await db.execute<{ id: string }>(sql`
    select sd.id from search_documents sd ${DECISION_JOIN}
     where sd.burrow_id = ${burrow.id}
       and not exists (select 1 from messages m where m.id = sd.id
             and (m.outsiders_run or m.finance or m.provenance = 'feedback_assessment'))
       and (sd.conversation_id is null or sd.conversation_id = any(${sql.param([...visible])}::text[]))
       and (sd.type <> 'DECISION' or ${decisionReadable(viewer, rooms)})`);
  return new Set(rows.map((r) => r.id));
}

export async function addVisibility(
  db: Db,
  index: InProcessIndex,
  key: string,
  viewer: PrincipalRow,
  burrow: BurrowRow,
  hiddenChannelIds: readonly string[] = [],
): Promise<void> {
  const ids = await visibleDocIds(db, viewer, burrow, hiddenChannelIds);
  const bits = new Uint32Array(index.words);
  index.ids.forEach((id, i) => {
    if (ids.has(id)) setBit(bits, i);
  });
  index.visibility.set(key, bits);
  index.approxBytes += bits.byteLength;
}

/** The lexemes of a natural query's tsquery (`'a' | 'b'` halves); null for syntax the index doesn't evaluate. */
export function orLexemes(tsq: string): string[] | null {
  if (/[&!<:]/.test(tsq.replace(/'(?:[^']|'')*'/g, ''))) return null;
  return [...new Set([...tsq.matchAll(/'((?:[^']|'')*)'/g)].map((m) => (m[1] ?? '').replace(/''/g, "'")))];
}

export interface InProcessResult {
  counts: SearchCounts;
  ids: string[];
  /** The query used syntax the index can't evaluate: the caller must ask Postgres. */
  fallback: boolean;
}

/** Chip counts by popcount and a BM25 top-k (ties: newer, then id), inside the viewer's exact visibility bitmap. */
export function queryInProcess(
  index: InProcessIndex,
  viewerKey: string,
  tsq: string | null,
  opts: { limit: number; offset?: number; in?: string },
): InProcessResult {
  const counts = { ...ZERO_COUNTS };
  const visible = index.visibility.get(viewerKey);
  if (!visible) throw new Error(`no visibility bitmap for ${viewerKey}`);
  if (!tsq) return { counts, ids: [], fallback: false };
  const lexemes = orLexemes(tsq);
  if (!lexemes) return { counts, ids: [], fallback: true };
  const n = index.ids.length;
  const hit = new Uint32Array(index.words);
  const score = new Float64Array(n);
  const k1 = 1.2;
  const b = 0.75;
  for (const lex of lexemes) {
    const p = index.postings.get(lex);
    if (!p) continue;
    const df = p.docs.length;
    const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
    for (let j = 0; j < df; j++) {
      const d = p.docs[j] as number;
      if (!hasBit(visible, d) || (opts.in !== undefined && index.convs[d] !== opts.in)) continue;
      setBit(hit, d);
      const tf = p.tf[j] as number;
      const norm = tf + k1 * (1 - b + (b * (index.docLen[d] as number)) / index.avgLen);
      score[d] = (score[d] as number) + (idf * tf * (k1 + 1)) / norm;
    }
  }
  for (const [type, bits] of index.typeBits) {
    let c = 0;
    for (let w = 0; w < index.words; w++) c += popcount((hit[w] as number) & (bits[w] as number));
    counts.all += c;
    counts[searchFilterOf(type)] += c;
  }
  const k = opts.limit + (opts.offset ?? 0);
  const top: number[] = [];
  const better = (a: number, c: number) =>
    score[a] !== score[c]
      ? (score[a] as number) > (score[c] as number)
      : index.createdAtMs[a] !== index.createdAtMs[c]
        ? (index.createdAtMs[a] as number) > (index.createdAtMs[c] as number)
        : (index.ids[a] as string) > (index.ids[c] as string);
  for (let w = 0; w < index.words; w++) {
    let word = hit[w] as number;
    while (word !== 0) {
      const bit = word & -word;
      const d = (w << 5) + (31 - Math.clz32(bit));
      word ^= bit;
      if (top.length < k || better(d, top[top.length - 1] as number)) {
        let at = top.length < k ? top.length : top.length - 1;
        if (top.length < k) top.push(d);
        while (at > 0 && better(d, top[at - 1] as number)) {
          top[at] = top[at - 1] as number;
          at--;
        }
        top[at] = d;
      }
    }
  }
  return { counts, ids: top.slice(opts.offset ?? 0).map((d) => index.ids[d] as string), fallback: false };
}

/* Measurement ------------------------------------------------------------------------------------------ */

const POOL = 10;
const VARIANTS = ['baseline', '8a', '8b', '8s-a', '8s-c'] as const;
type Variant = (typeof VARIANTS)[number];

const baselineUnread: UnreadImpl = {
  name: 'baseline',
  unreadThreads: unreadThreadsBaseline,
  unreadRootIds: unreadRootIdsBaseline,
  personUnreadCounts: personUnreadCountsBaseline,
};

const productionUnread: UnreadImpl = {
  name: '8a',
  unreadThreads,
  unreadRootIds,
  personUnreadCounts,
};

interface Captured {
  query: string;
  params: unknown[];
}

/** Runs `fn` on a drizzle handle that records every statement, then explains the slowest few for real. */
async function explainOf(
  handle: PerfDbHandle,
  fn: (db: Db) => Promise<unknown>,
  keep = 2,
): Promise<{ sql: string; executionMs: number; plan: string[] }[]> {
  const captured: Captured[] = [];
  const db = drizzle(handle.sql, {
    schema,
    logger: { logQuery: (query, params) => captured.push({ query, params }) },
  }) as unknown as Db;
  await fn(db);
  const out: { sql: string; executionMs: number; plan: string[] }[] = [];
  for (const c of captured) {
    if (!/messages|search_documents/.test(c.query) || /^\s*(insert|update|delete)/i.test(c.query)) continue;
    const plan = await handle.explainAnalyze(c.query, c.params);
    const exec = plan.find((l) => l.startsWith('Execution Time'));
    out.push({
      sql: c.query.replace(/\s+/g, ' ').slice(0, 160),
      executionMs: exec ? Number.parseFloat(exec.replace(/[^0-9.]/g, '')) : 0,
      plan: plan.filter((l) => /Scan|Join|Loop|Buffers|Execution|Hash|Aggregate|Sort/.test(l)).slice(0, 14),
    });
  }
  return out.sort((a, b) => b.executionMs - a.executionMs).slice(0, keep);
}

/**
 * `pg_stat_wal` as every backend has reported it: a backend sends its WAL counters on going idle at most once a second,
 * so wait that long and touch every pool connection first. The WAL position gives the exact bytes regardless.
 */
async function settledWal(handle: PerfDbHandle): Promise<{ stats: PgWalSnapshot; lsnBytes: number }> {
  await new Promise((r) => setTimeout(r, 1100));
  await Promise.all(Array.from({ length: POOL }, () => handle.sql`select pg_sleep(0.02)`));
  const [lsn] = await handle.sql<
    { b: string }[]
  >`select pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::text as b`;
  return { stats: await handle.walSnapshot(), lsnBytes: Number(lsn?.b ?? 0) };
}

/** Every pool connection runs the call past Postgres's five-execution custom-plan threshold. */
async function warmConnections(fn: () => Promise<unknown>, rounds: number): Promise<void> {
  await Promise.all(
    Array.from({ length: POOL }, async () => {
      for (let i = 0; i < rounds; i++) await fn();
    }),
  );
}

async function main(): Promise<void> {
  const variant = process.argv[process.argv.indexOf('--variant') + 1] as Variant;
  if (!VARIANTS.includes(variant)) throw new Error(`--variant must be one of ${VARIANTS.join(', ')}`);
  const quick = process.argv.includes('--quick');
  const scaleIdx = process.argv.indexOf('--scale');
  const scaleArg = scaleIdx >= 0 ? Number.parseFloat(process.argv[scaleIdx + 1] ?? '') : Number.NaN;
  const scale = Number.isFinite(scaleArg) && scaleArg > 0 ? scaleArg : quick ? 0.25 : 1;
  const opts = quick
    ? { warmupRuns: 2, minSamples: 5, maxSamples: 12, minWallMs: 20, maxWallMs: 500 }
    : { warmupRuns: 12, minSamples: 35, maxSamples: 300, minWallMs: 600, maxWallMs: 3000 };
  const handle = await createPerfDb('wb_perf08', POOL);
  const { services, close } = await makeServices(handle);
  const [{ loadSeedWorld }, { testWorld }, { sendMessage }, { listThreadsIn }] = await Promise.all([
    import('../../../apps/server/src/seed/load.ts'),
    import('../../../apps/server/src/seed/test-world.ts'),
    import('../../../apps/server/src/commands/messages.ts'),
    import('../../../apps/server/src/chats/read.ts'),
  ]);
  const payloads: WorkerPayload[] = [];
  try {
    // Prepare the exact index set before seeding so baseline and non-shipped variants match the pre-0136 schema.
    if (variant === 'baseline' || variant === '8b' || variant === '8s-c') {
      await dropIndexes(handle.sql, ALL_STEP7_INDEXES);
    } else if (variant === '8s-a') {
      await dropIndexes(handle.sql, UNREAD_STEP7_INDEXES);
    }
    const t0 = performance.now();
    await loadSeedWorld(services, testWorld());
    const world = await seedChatsWorld(handle.sql, { scale });
    await handle.vacuumAnalyze();
    const seedMs = performance.now() - t0;
    const db = services.db;
    const setupStart = performance.now();
    if (variant === '8b') {
      for (const stmt of TRACKER_8B) await handle.sql.unsafe(stmt);
      await handle.sql.unsafe('VACUUM ANALYZE messages');
    } else if (variant === '8a' || variant === '8s-a') {
      const expected = variant === '8a' ? ALL_STEP7_INDEXES : [SEARCH_STEP7_INDEX];
      const present = new Set(
        (
          await handle.sql<{ indexname: string }[]>`
            select indexname from pg_indexes where tablename = 'messages' and indexname like 'messages_%'`
        ).map((r) => r.indexname),
      );
      for (const idx of expected) {
        if (!present.has(idx))
          throw new Error(`expected migration index ${idx} to exist for variant ${variant}`);
      }
    }
    const setupMs = performance.now() - setupStart;
    const burrow = (await burrowRow(db, world.burrowId)) as BurrowRow;
    const ownerRow = (await loadPrincipalRow(db, world.owner)) as PrincipalRow;
    const memberRow = (await loadPrincipalRow(db, world.member)) as PrincipalRow;
    const unread = variant === '8a' ? productionUnread : variant === '8b' ? unread8b : baselineUnread;
    const now = new Date();

    let index: InProcessIndex | null = null;
    const indexExtra: Record<string, unknown> = {};
    const buildIndex = async () => {
      forceGc();
      const heap0 = process.memoryUsage().heapUsed;
      const t = performance.now();
      const built = await buildInProcessIndex(db, world.burrowId);
      await addVisibility(db, built, 'owner', ownerRow, burrow);
      await addVisibility(db, built, 'member', memberRow, burrow, [world.board]);
      forceGc();
      Object.assign(indexExtra, {
        buildMs: performance.now() - t,
        heapDeltaBytes: process.memoryUsage().heapUsed - heap0,
        approxBytes: built.approxBytes,
        lexemes: built.postings.size,
        documents: built.ids.length,
      });
      index = built;
    };
    if (variant === '8s-c') await buildIndex();
    const initialIndex = { ...indexExtra };

    const searches: { name: string; viewer: PrincipalRow; key: string; input: SearchInput }[] = [
      { name: 'en-selective', viewer: ownerRow, key: 'owner', input: si('kubernetes cluster', 'en-US') },
      { name: 'nl-selective', viewer: ownerRow, key: 'owner', input: si('de factuur en betaling', 'nl-NL') },
      { name: 'en-broad', viewer: ownerRow, key: 'owner', input: si('team', 'en-US') },
      { name: 'nl-broad', viewer: ownerRow, key: 'owner', input: si('het team overleg', 'nl-NL') },
      { name: 'zero', viewer: ownerRow, key: 'owner', input: si('xylofoonkwarts', 'en-US') },
      {
        name: 'filtered-in',
        viewer: ownerRow,
        key: 'owner',
        input: { ...si('kubernetes', 'en-US'), in: world.team },
      },
      {
        name: 'filter-only-team',
        viewer: ownerRow,
        key: 'owner',
        input: { ...si('', 'en-US'), in: world.team },
      },
      {
        name: 'private-member',
        viewer: memberRow,
        key: 'member',
        input: { ...si('gateway rollout', 'en-US'), hiddenChannelIds: [world.board] },
      },
    ];
    const useIntegratedSearch = variant === '8a' || variant === '8s-a';
    const first = await (useIntegratedSearch ? search : searchBaseline)(
      db,
      ownerRow,
      burrow,
      searches[0]?.input as SearchInput,
      now,
    );
    searches.push({
      name: 'en-selective-page2',
      viewer: ownerRow,
      key: 'owner',
      input: { ...si('kubernetes cluster', 'en-US'), ...(first.next ? { cursor: first.next } : {}) },
    });
    const runSearch = async (s: (typeof searches)[number], on: Db = db) => {
      if (useIntegratedSearch) return search(on, s.viewer, burrow, s.input, now);
      if (variant === '8s-c' && index) {
        if (!s.input.q.trim()) return searchBaseline(on, s.viewer, burrow, s.input, now);
        const lang = s.input.locale === 'nl-NL' ? 'nl' : 'en';
        const tsq = await tsQueryOf(on, s.input.q, lang);
        const r = queryInProcess(index, s.key, tsq, {
          limit: s.input.limit,
          offset: s.input.cursor ? s.input.limit : 0,
          ...(s.input.in ? { in: s.input.in } : {}),
        });
        if (r.fallback) return searchBaseline(on, s.viewer, burrow, s.input, now);
        // Only the returned page goes back to Postgres for its fields.
        const rows = r.ids.length
          ? await on.execute(sql`select id, "where", left(text, 1000) as snippet, link, created_at, status
              from search_documents where id = any(${sql.param(r.ids)}::text[])`)
          : [];
        return { counts: r.counts, results: rows, ids: r.ids };
      }
      return searchBaseline(on, s.viewer, burrow, s.input, now);
    };
    // The in-process index against what the baseline returns for the same searches (before any writes).
    const parityRows: Record<string, unknown>[] = [];
    if (variant === '8s-c' && index)
      for (const s of searches) {
        if (!s.input.q.trim()) continue;
        const base = await searchBaseline(db, s.viewer, burrow, s.input, now);
        const tsq = await tsQueryOf(db, s.input.q, s.input.locale === 'nl-NL' ? 'nl' : 'en');
        const r = queryInProcess(index, s.key, tsq, {
          limit: s.input.limit,
          offset: s.input.cursor ? s.input.limit : 0,
          ...(s.input.in ? { in: s.input.in } : {}),
        });
        const ids = base.results.map((x) => x.id);
        parityRows.push({
          query: s.name,
          countsEqual: JSON.stringify(r.counts) === JSON.stringify(base.counts),
          overlapAtK: ids.length ? ids.filter((id) => r.ids.includes(id)).length / ids.length : 1,
          sameOrder: JSON.stringify(ids) === JSON.stringify(r.ids),
          fallback: r.fallback,
        });
      }

    const push = (workload: string, stats: SampleStats, extra?: Record<string, unknown>) =>
      payloads.push({ variant, workload, stats, ...(extra ? { extra } : {}) });
    const measured = async (
      workload: string,
      fn: () => Promise<unknown>,
      explain?: (on: Db) => Promise<unknown>,
    ) => {
      await warmConnections(fn, quick ? 1 : 6);
      const stats = await measureWorkload(fn, opts);
      const extra: Record<string, unknown> = {};
      if (explain) extra.explain = await explainOf(handle, explain);
      push(workload, stats, extra);
    };

    const reads = async (suffix: string) => {
      const team = world.team;
      await measured(
        `unread.threads.behind${suffix}`,
        () => unread.unreadThreads(db, world.behind, team),
        (on) => unread.unreadThreads(on, world.behind, team),
      );
      await measured(`unread.threads.caughtUp${suffix}`, () =>
        unread.unreadThreads(db, world.caughtUp, team),
      );
      await measured(`unread.threads.neverRead${suffix}`, () =>
        unread.unreadThreads(db, world.neverRead, team),
      );
      await measured(
        `unread.rootIds.behind${suffix}`,
        () => unread.unreadRootIds(db, world.behind, team),
        (on) => unread.unreadRootIds(on, world.behind, team),
      );
      await measured(`unread.threads.chat${suffix}`, () => unread.unreadThreads(db, world.owner, world.chat));
      await measured(
        `unread.personCounts10${suffix}`,
        () => unread.personUnreadCounts(db, world.burrowId, team, null),
        (on) => unread.personUnreadCounts(on, world.burrowId, team, null),
      );
      const countFn = variant === '8a' ? unreadCounts : unreadCountsBaseline;
      await measured(`unread.counts.behind${suffix}`, () =>
        countFn(db, world.behind, [team, world.board, world.chat]),
      );
      const place = {
        id: team,
        agentId: world.agent,
        burrowId: world.burrowId,
        personId: world.owner,
        room: 'channel' as const,
      };
      await measured(`chats.listThreadsIn30${suffix}`, () => listThreadsIn(db, place, { limit: 30 }));
      for (const s of searches) {
        if (suffix && !['en-selective', 'en-broad', 'nl-selective'].includes(s.name)) continue;
        await measured(
          `search.${s.name}${suffix}`,
          () => runSearch(s),
          variant === '8s-c' ? undefined : (on) => runSearch(s, on),
        );
      }
    };

    await reads('');

    // Writes: a person's reply in the busy channel, through the real commit pipeline, with its WAL.
    const roots = world.openRoots.get(world.team) ?? [];
    let commits = 0;
    const wal0 = await settledWal(handle);
    const writeStats = await measureWorkload(
      async (i) => {
        commits += 1;
        const rootId = roots[(i + 1000) % roots.length] as string;
        return services.pipeline.commit(
          sendMessage,
          {
            conversationId: world.team,
            threadRootId: rootId,
            text: `Quick team note ${i} on the kubernetes rollout`,
          },
          { burrowId: world.burrowId, actorId: world.owner },
        );
      },
      { ...opts, beforeSample: () => services.background.settle() },
    );
    await services.background.settle();
    const wal1 = await settledWal(handle);
    const wal = diffWalSnapshots(wal0.stats, wal1.stats);
    push('write.sendMessage', writeStats, {
      commits,
      walLsnBytesPerCommit: (wal1.lsnBytes - wal0.lsnBytes) / commits,
      walBytesPerCommit: wal.walBytes / commits,
      walRecordsPerCommit: wal.walRecords / commits,
      walFpiPerCommit: wal.walFpi / commits,
      walSyncPerCommit: wal.walSync / commits,
      note: 'includes after-commit hooks and background badges, settled outside the timed window',
    });

    // Fresh writes, no ANALYZE: the in-process index has no incremental upkeep, so it is rebuilt (timed below).
    let rebuild: Record<string, unknown> | null = null;
    if (variant === '8s-c') {
      await buildIndex();
      rebuild = { ...indexExtra };
    }
    await reads('.fresh');

    const sizes = await handle.sql<{ name: string; bytes: string }[]>`
      select c.relname as name, pg_relation_size(c.oid)::text as bytes from pg_class c
       where c.relkind = 'i' and c.relname like 'messages%'`;
    const summary: Record<string, unknown> = {
      seedMs,
      setupMs,
      world: {
        messages: world.messages,
        documents: world.documents,
        approvals: world.approvals,
        readers: 10,
      },
      durability: handle.durability,
      messageIndexBytes: Object.fromEntries(sizes.map((s) => [s.name, Number(s.bytes)])),
    };
    if (variant === '8s-c') {
      summary.inProcessIndex = initialIndex;
      summary.rebuildAfterWrites = rebuild;
      summary.parity = parityRows;
    }
    if (useIntegratedSearch) {
      // Verify the actual production SQL matches `messages_unsearchable_idx` under a forced generic plan.
      const captured: string[] = [];
      const loggingDb = drizzle(handle.sql, {
        schema,
        logger: { logQuery: (query) => captured.push(query) },
      }) as unknown as Db;
      await search(loggingDb, ownerRow, burrow, searches[0]?.input as SearchInput, now);
      const countSql = captured.find((q) => q.includes('group by') && q.includes('search_documents'));
      if (countSql) {
        const plan = await handle.sql.unsafe(`explain (generic_plan) ${countSql}`);
        summary.genericPlanUsesPartialIndex = plan.some((r) =>
          String((r as Record<string, unknown>)['QUERY PLAN']).includes('messages_unsearchable_idx'),
        );
      }
    }
    if (payloads[0]) payloads[0].extra = { ...payloads[0].extra, ...summary };
  } finally {
    await close();
    await handle.drop();
  }
  console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
}

export async function burrowRow(db: Db, id: string): Promise<BurrowRow | undefined> {
  const [row] = await db.select().from(schema.burrows).where(eq(schema.burrows.id, id));
  return row;
}

function si(q: string, locale: string): SearchInput {
  return { q, type: 'all', limit: 20, locale };
}

if (!process.env.VITEST && process.env.WB_PERF_IMPORT_ONLY !== '1') {
  main().then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
