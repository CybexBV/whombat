/**
 * Path 10a experiments: the Server's busiest Postgres reads and its commit, made with fewer round trips.
 *
 * Experimental and isolated: nothing in the server imports this file. Each function answers exactly what its production
 * twin answers (`cluster-d.int.test.ts` checks it deep-equal) and keeps every durability rule: one transaction per
 * acknowledged commit, `fsync`, `synchronous_commit` and `full_page_writes` untouched, the backup barrier, the burrow
 * lock taken in a statement of its own before the chain head is read.
 *
 * - `listThreadsInFast`: the page and the settled count in one prepared statement; the newest reply, the title and the
 *   working turn of every row in one prepared statement; the burrow's repository icons read at the start, beside the
 *   page; the rest through the production helpers, all at once.
 * - `listThreadsInCte`: the page, the count and those per-row facts in one statement.
 * - `commitFast` / `commitSendMessageFast`: production's commit, but its own statements prepared, the burrow and the
 *   actor read together, the chain head read once per transaction (after the lock, kept up to date by each append and
 *   put back when a savepoint rolls back), and each event signed with Node's Ed25519 on a cached key object.
 *
 * Not here: `homeOverviewFast`. Every section of `homeOverview` is private to `home/overview.ts` and written with
 * drizzle-orm operators this folder can't import; a faster one with the same answer needs a production seam first (the
 * overview taking its section reads as a parameter, or exporting them). The fused message insert and the batched search
 * indexing need the same: `postMessage` writes its row and registers its indexing as an opaque `after` hook.
 */
import { createPrivateKey, createPublicKey, type KeyObject, sign as signEd25519 } from 'node:crypto';
import { scrubForAgent } from '../../../apps/server/src/agent-commands/secrets.ts';
import { createAskApproval } from '../../../apps/server/src/approvals/create.ts';
import { BURROW_LOCK_CLASS, toAuditEvent } from '../../../apps/server/src/audit/events.ts';
import type { ThreadListOptions, ThreadPlace } from '../../../apps/server/src/chats/read.ts';
import { threadSettleOf } from '../../../apps/server/src/chats/settle-rules.ts';
import { repoShortName, threadRepos } from '../../../apps/server/src/chats/thread-repo.ts';
import { threadChoices } from '../../../apps/server/src/chats/thread-runtime.ts';
import { endedJobs, waitingThreadSets } from '../../../apps/server/src/chats/thread-state.ts';
import { messageSubjectOf } from '../../../apps/server/src/chats/view.ts';
import { threadWorks, withWork } from '../../../apps/server/src/chats/work.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { underBurrowLock } from '../../../apps/server/src/commit/lock-scope.ts';
import {
  applyContext,
  loadBurrowRow,
  toJsonObject,
  WRITE_LIMIT,
} from '../../../apps/server/src/commit/pipeline.ts';
import { currentCommandScope } from '../../../apps/server/src/commit/scope.ts';
import type {
  BurrowRow,
  CommandDef,
  CommitOptions,
  CommitResult,
  CompletionHook,
  EmitFields,
  OnBehalfOf,
  PostCommitHook,
  PublishOptions,
  TxSession,
} from '../../../apps/server/src/commit/types.ts';
import { activeCouncilThreads } from '../../../apps/server/src/council/reads.ts';
import type { Db, Tx } from '../../../apps/server/src/db/client.ts';
import { dbWrite } from '../../../apps/server/src/db/writes.ts';
import { activeDelegationThreads } from '../../../apps/server/src/delegate/reads.ts';
import { repoIconKey } from '../../../apps/server/src/github/repo-icons.ts';
import { forbidden, notFound, validationError } from '../../../apps/server/src/lib/errors.ts';
import { iso, normalizeIso } from '../../../apps/server/src/lib/time.ts';
import { memberCardText } from '../../../apps/server/src/members/approval-view.ts';
import { runningProjectThreads } from '../../../apps/server/src/projects/reads.ts';
import { forgetAuditCounts } from '../../../apps/server/src/read/audit.ts';
import {
  engineActor,
  loadGrants,
  loadPrincipalRow,
  toActor,
} from '../../../apps/server/src/read/principals.ts';
import { toApproval } from '../../../apps/server/src/read/work.ts';
import type { BusFrame } from '../../../apps/server/src/realtime/bus.ts';
import { capGrants } from '../../../apps/server/src/runtime/capped-keys.ts';
import { cappedNow } from '../../../apps/server/src/runtime/dispatch-scope.ts';
import type { Services } from '../../../apps/server/src/services.ts';
import { watchingT3Threads } from '../../../apps/server/src/t3code/reads.ts';
import { threadTitlesOf } from '../../../apps/server/src/thread-titles/read.ts';
import {
  blockedEventFields,
  CHAT_THREAD_TEXT_MAX,
  CHAT_THREADS_LIMIT_DEFAULT,
  CHAT_THREADS_LIMIT_MAX,
  type ChainHead,
  type ChatThread,
  cardTitle,
  type Decision,
  decide,
  describeDecision,
  EventEnvelope,
  envelopeOf,
  hashEnvelope,
  newId,
  nextChainPosition,
  RealtimeEvent,
  type SignedEvent,
  type StoredCard,
  threadPreview,
  topics,
  withoutDrawnBlocks,
} from '../../../packages/core/src/index.ts';

/** The postgres.js client under `services.sql`: tagged templates are prepared, `unsafe` with `prepare` too. */
type PgClient = Services['sql'];
type Row = Record<string, unknown>;

/* Index helpers (ablation only, on a throwaway database) ------------------------------------------------ */

/**
 * Two covering indexes the reads above could use: the newest reply with words or files of a thread, and a T3 Code
 * watch by thread. Only for measuring with and without them; production's migrations don't have them.
 */
export async function applyPerfCoveringIndexes(sql: PgClient): Promise<void> {
  await sql.unsafe(`create index if not exists perf_reply_latest on messages (thread_root_id, ord desc)
    where thread_root_id is not null and deleted_at is null and not quiet
      and (btrim(text) <> '' or cardinality(attachment_ids) > 0)`);
  await sql.unsafe(`create index if not exists perf_watch_root on t3_watches (conversation_id, thread_root_id, armed_at desc)
    include (agent_id, state, council_id, delegation_task_id)`);
  await sql.unsafe('analyze messages');
  await sql.unsafe('analyze t3_watches');
}

/** Takes the ablation indexes away again. */
export async function dropPerfCoveringIndexes(sql: PgClient): Promise<void> {
  await sql.unsafe('drop index if exists perf_reply_latest');
  await sql.unsafe('drop index if exists perf_watch_root');
}

/* Shared row helpers ---------------------------------------------------------------------------------- */

/** As Drizzle reads a `timestamp with time zone` in `date` mode (the client keeps them as strings). */
const dateOf = (v: unknown): Date => new Date(v as string);
const dateOrNull = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string);

/** The first message of a thread as the list reads it (production's `threadColumns`, files counted). */
interface FastThreadRow {
  id: string;
  authorId: string;
  text: string;
  files: number;
  card: StoredCard | null;
  subjectKind: string | null;
  subjectId: string | null;
  subjectName: string | null;
  createdAt: Date;
  replyCount: number;
  lastReplyAt: Date | null;
  settledAt: Date | null;
  settledHow: string | null;
}

function threadRowOf(r: Row): FastThreadRow {
  return {
    id: r.id as string,
    authorId: r.author_id as string,
    text: r.text as string,
    files: r.files as number,
    card: (r.card ?? null) as StoredCard | null,
    subjectKind: (r.subject_kind ?? null) as string | null,
    subjectId: (r.subject_id ?? null) as string | null,
    subjectName: (r.subject_name ?? null) as string | null,
    createdAt: dateOf(r.created_at),
    replyCount: r.reply_count as number,
    lastReplyAt: dateOrNull(r.last_reply_at),
    settledAt: dateOrNull(r.settled_at),
    settledHow: (r.settled_how ?? null) as string | null,
  };
}

const LAST_TEXT_MAX = 200;
const PREVIEW_SOURCE_MAX = 2000;

/** Production's `previewOf`. */
function previewOf(text: string, max = LAST_TEXT_MAX): string | undefined {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l);
  if (!line) return undefined;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Production's `threadText`. */
function threadText(text: string, files: number, card: StoredCard | null): string {
  const line = previewOf(withoutDrawnBlocks(text).replace(/[*_`#>]/g, ''), CHAT_THREAD_TEXT_MAX);
  if (line) return line;
  if (files) return files === 1 ? 'A file' : `${files} files`;
  return card ? cardTitle(card).slice(0, CHAT_THREAD_TEXT_MAX) : '';
}

/** Production's `replyText`. */
function replyText(text: string, files: number): string {
  const words = threadPreview(text, CHAT_THREAD_TEXT_MAX);
  if (words) return words;
  if (files) return files === 1 ? 'A file' : `${files} files`;
  return '';
}

/* The page ------------------------------------------------------------------------------------------- */

const THREAD_COLUMNS = `m.id, m.author_id, left(m.text, ${PREVIEW_SOURCE_MAX}) as text,
  cardinality(m.attachment_ids)::int as files, m.card, m.subject_kind, m.subject_id, m.subject_name, m.created_at,
  m.reply_count, m.last_reply_at, m.settled_at, m.settled_how`;

/** The per-row facts both variants read: the newest reply, the title, a turn at work. `$a`: agent, `$c`: conversation. */
const factColumns = (root: string, replied: string, a: string, c: string) => ({
  select: `lr.author_id as lr_author, lr.text as lr_text, lr.files as lr_files, lr.created_at as lr_at,
    lr.approval_id as lr_approval, tt.title as tt_title, tt.title_by as tt_by,
    exists (select 1 from dispatches d where d.agent_id = ${a} and d.conversation_id = ${c}
      and d.state in ('queued', 'claimed', 'running') and d.thread_root_id = ${root}) as working`,
  joins: `left join lateral (
      select q.author_id, left(q.text, ${PREVIEW_SOURCE_MAX}) as text, cardinality(q.attachment_ids)::int as files,
             q.created_at, case when q.card->>'kind' = 'approval' then q.card->>'approvalId' end as approval_id
        from messages q
       where ${replied} and q.thread_root_id = ${root} and q.deleted_at is null and not q.quiet
         and (btrim(q.text) <> '' or cardinality(q.attachment_ids) > 0)
       order by q.ord desc limit 1) lr on true
    left join thread_titles tt on tt.root_id = ${root} and tt.title is not null`,
});

interface PageShape {
  subjectKind: boolean;
  subjectId: boolean;
  state: 'open' | 'settled' | undefined;
  before: boolean;
}

/**
 * One fixed statement text per shape of the request (so each is prepared once per connection), with its parameters.
 * `$1` conversation, then the subject's kind and id, then the time edge(s), last the limit.
 */
function pageQuery(
  place: ThreadPlace,
  options: Omit<ThreadListOptions, 'room' | 'place'>,
  shape: PageShape,
  mode: { kind: 'page'; count: boolean; facts: boolean } | { kind: 'same' } | { kind: 'older' },
  edge: { before?: string; from?: string; to?: string },
  limit: number,
): { text: string; params: unknown[] } {
  const params: unknown[] = [place.id];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const settledShelf = shape.state === 'settled';
  const pageBy = settledShelf ? 'm.settled_at' : 'coalesce(m.last_reply_at, m.created_at)';
  const here = [
    'm.conversation_id = $1',
    'm.thread_root_id is null',
    'm.deleted_at is null',
    `not (m.quiet and not exists (select 1 from messages q
       where q.thread_root_id = m.id and q.deleted_at is null and not q.quiet))`,
  ];
  if (shape.subjectKind) here.push(`m.subject_kind = ${p(options.subject?.kind)}`);
  if (shape.subjectId) here.push(`m.subject_id = ${p(options.subject?.id)}`);
  const listed = [...here];
  if (shape.state === 'open') listed.push('m.settled_at is null');
  if (settledShelf) listed.push('m.settled_at is not null');
  if (mode.kind === 'page' && shape.before) listed.push(`${pageBy} < ${p(edge.before)}::timestamptz`);
  if (mode.kind === 'same')
    listed.push(`${pageBy} >= ${p(edge.from)}::timestamptz and ${pageBy} < ${p(edge.to)}::timestamptz`);
  if (mode.kind === 'older') listed.push(`${pageBy} < ${p(edge.from)}::timestamptz`);
  const where = listed.join(' and ');
  if (mode.kind === 'older') return { text: `select m.id from messages m where ${where} limit 1`, params };
  const order = `order by ${pageBy} desc, m.id desc`;
  if (mode.kind === 'same')
    return { text: `select ${THREAD_COLUMNS} from messages m where ${where} ${order}`, params };
  const lim = p(limit + 1);
  const page = `select ${THREAD_COLUMNS}, ${pageBy} as page_at from messages m where ${where} ${order} limit ${lim}`;
  const counted = mode.count
    ? `(select count(*)::int as n from messages m where ${here.join(' and ')} and m.settled_at is not null)`
    : '(select null::int as n)';
  if (!mode.facts) {
    return {
      text: `select c.n as settled_n, p.* from ${counted} c left join lateral (${page}) p on true
        order by p.page_at desc, p.id desc`,
      params,
    };
  }
  const facts = factColumns('p.id', 'p.reply_count > 0', p(place.agentId), '$1');
  return {
    text: `with p as (${page})
      select c.n as settled_n, p.*, ${facts.select}
        from ${counted} c left join p on true ${facts.joins}
       order by p.page_at desc, p.id desc`,
    params,
  };
}

/** Runs a statement prepared: one round trip once the connection has it. */
function run(client: PgClient, q: { text: string; params: unknown[] }): Promise<Row[]> {
  return client.unsafe(q.text, q.params as never[], { prepare: true }) as unknown as Promise<Row[]>;
}

/** The newest reply, title and working turn of each root, in one prepared statement. */
const FACTS_SQL = (() => {
  const f = factColumns('r.id', 'r.replied', '$3', '$4');
  // The replied ones as a second id list: postgres.js sends a boolean array as one boolean.
  return `select r.id, ${f.select}
    from (select id, id = any($2::text[]) as replied from unnest($1::text[]) as id) r ${f.joins}`;
})();

type LastReply = NonNullable<ChatThread['last']>;
interface Facts {
  last: Map<string, { last: LastReply; approvalId: string | null }>;
  titles: Map<string, { text: string; by: string }>;
  working: Set<string>;
}

function factsOf(rows: readonly Row[]): Facts {
  const out: Facts = { last: new Map(), titles: new Map(), working: new Set() };
  for (const r of rows) {
    const id = r.id as string | null;
    if (!id) continue;
    if (r.lr_author) {
      const text = replyText(r.lr_text as string, r.lr_files as number);
      if (text)
        out.last.set(id, {
          last: { authorId: r.lr_author as string, text, at: iso(dateOf(r.lr_at)) },
          approvalId: (r.lr_approval ?? null) as string | null,
        });
    }
    if (r.tt_title && r.tt_by) out.titles.set(id, { text: r.tt_title as string, by: r.tt_by as string });
    if (r.working) out.working.add(id);
  }
  return out;
}

/** Every repository icon of the burrow, read beside the page; `storedRepoIcons`' answer is made from it. */
async function burrowIcons(client: PgClient, burrowId: string) {
  const rows = (await client`
    select ri.repo, ri.attachment_id, a.url, ri.next_check_at <= now() as due
      from repo_icons ri
      left join attachments a on a.id = ri.attachment_id and a.state = 'ready'
     where ri.burrow_id = ${burrowId}`) as unknown as Row[];
  return new Map(rows.map((r) => [r.repo as string, r]));
}

function iconsFor(all: Map<string, Row>, fullNames: readonly string[]) {
  const out = new Map<string, { iconUrl: string | null; due: boolean }>();
  for (const key of new Set(fullNames.map(repoIconKey))) {
    const r = all.get(key);
    if (!r) out.set(key, { iconUrl: null, due: true });
    else {
      const url = (r.url ?? null) as string | null;
      out.set(key, { iconUrl: url, due: !!r.due || (r.attachment_id !== null && !url) });
    }
  }
  return out;
}

/** What a member reads in place of an approval card's words (production's `memberCardTexts`). */
async function memberWords(db: Db, member: ThreadPlace['member'], ids: readonly (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (!member || !wanted.length) return new Map<string, string>();
  const rows = await db.query.approvals.findMany({ where: (a, { inArray }) => inArray(a.id, wanted) });
  return new Map(rows.map((row) => [row.id, memberCardText(toApproval(row), member.locale)]));
}

/** Production's `threadsOf`, with the facts given and the icons read beforehand. */
async function threadsOfFast(
  services: Services,
  place: ThreadPlace,
  rows: readonly FastThreadRow[],
  known: Facts | null,
  icons: Promise<Map<string, Row>>,
  iconsDue?: (repos: string[]) => void,
): Promise<ChatThread[]> {
  if (!rows.length) return [];
  const db = services.db;
  const ids = rows.map((r) => r.id);
  const where = {
    burrowId: place.burrowId,
    conversationId: place.id,
    agentId: place.agentId,
    personId: place.personId,
  };
  const now = new Date();
  const factsAsked = known
    ? Promise.resolve(known)
    : run(services.sql, {
        text: FACTS_SQL,
        params: [ids, rows.filter((r) => r.replyCount > 0).map((r) => r.id), place.agentId, place.id],
      }).then(factsOf);
  const [facts, t3, councils, delegations, projects, waits, choices, works, repoOf, jobs, allIcons] =
    await Promise.all([
      factsAsked,
      watchingT3Threads(db, where, ids),
      activeCouncilThreads(db, place.id, ids),
      activeDelegationThreads(db, place.id, ids),
      runningProjectThreads(db, place.id, ids),
      waitingThreadSets(db, where, ids, now),
      place.room === 'chat' ? threadChoices(db, ids) : Promise.resolve(new Map()),
      threadWorks(db, place.id, ids),
      threadRepos(db, where, ids),
      endedJobs(db, where, ids),
      icons,
    ]);
  const held = new Set<string>(facts.working);
  for (const set of [t3, councils, delegations, projects]) for (const id of set) held.add(id);
  const approvalOf = (card: StoredCard | null) => (card?.kind === 'approval' ? card.approvalId : null);
  const words = await memberWords(db, place.member, [
    ...rows.map((r) => approvalOf(r.card)),
    ...[...facts.last.values()].map((l) => l.approvalId),
  ]);
  const wordsOf = (approvalId: string | null) => (approvalId ? words.get(approvalId) : undefined);
  const iconMap = iconsFor(allIcons, [...repoOf.values()]);
  const due = [...new Set(repoOf.values())].filter((name) => iconMap.get(repoIconKey(name))?.due);
  if (due.length && iconsDue) iconsDue(due);
  return rows.map((r): ChatThread => {
    const subject = messageSubjectOf(r as never);
    const title = facts.titles.get(r.id);
    const working = facts.working.has(r.id);
    const waiting = waits.waiting.has(r.id);
    const thread: ChatThread = {
      conversationId: place.id,
      room: place.room === 'channel' ? 'chat' : place.room,
      rootId: r.id,
      authorId: r.authorId,
      text: threadText(wordsOf(approvalOf(r.card)) ?? r.text, r.files, r.card),
      ...(subject ? { subject } : {}),
      ...(title ? { title: title as NonNullable<ChatThread['title']> } : {}),
      createdAt: iso(r.createdAt),
      replyCount: r.replyCount,
      lastAt: iso(r.lastReplyAt ?? r.createdAt),
      working,
      runtime: choices.get(r.id) ?? null,
      settled: threadSettleOf(r as never),
      waiting,
      ...(waiting && !waits.answerDue.has(r.id) ? { questionOnly: true } : {}),
      ...(held.has(r.id) && !working ? { handedOver: true } : {}),
    };
    const reply = facts.last.get(r.id);
    if (reply) {
      const w = wordsOf(reply.approvalId);
      thread.last = w ? { ...reply.last, text: replyText(w, 0) } : reply.last;
    }
    const job = jobs.get(r.id);
    if (job) thread.job = job;
    const repo = repoOf.get(r.id);
    if (repo) {
      const iconUrl = iconMap.get(repoIconKey(repo))?.iconUrl;
      thread.repo = { fullName: repo, name: repoShortName(repo), ...(iconUrl ? { iconUrl } : {}) };
    }
    return withWork(thread, works.get(r.id));
  });
}

type ThreadList = { threads: ChatThread[]; next: string | null; settledCount?: number };

async function listThreadsVia(
  services: Services,
  place: ThreadPlace,
  options: Omit<ThreadListOptions, 'room' | 'place'>,
  cte: boolean,
): Promise<ThreadList> {
  const limit = Math.max(1, Math.min(options.limit ?? CHAT_THREADS_LIMIT_DEFAULT, CHAT_THREADS_LIMIT_MAX));
  const settledShelf = options.state === 'settled';
  const before = options.before ? new Date(options.before) : null;
  const shape: PageShape = {
    subjectKind: !!options.subject,
    subjectId: !!options.subject?.id,
    state: options.state,
    before: !!before && !Number.isNaN(before.getTime()),
  };
  const sql = services.sql;
  // The burrow's icons are read beside the page: the page's repositories need them later.
  const icons = burrowIcons(sql, place.burrowId);
  icons.catch(() => {});
  const head = await run(
    sql,
    pageQuery(
      place,
      options,
      shape,
      { kind: 'page', count: !options.before, facts: cte },
      { before: shape.before ? before?.toISOString() : undefined },
      limit,
    ),
  );
  const settledN = head[0]?.settled_n;
  const rows = head.filter((r) => r.id !== null && r.id !== undefined);
  const all = rows.map(threadRowOf);
  let page = all.slice(0, limit);
  let more = all.length > limit;
  let facts: Facts | null = cte ? factsOf(rows) : null;
  const at = (r: FastThreadRow) => (settledShelf ? r.settledAt : r.lastReplyAt) ?? r.createdAt;
  const edge = page.at(-1);
  const after = all[limit];
  if (edge && after && at(after).getTime() === at(edge).getTime()) {
    const from = new Date(at(edge).getTime());
    const to = new Date(from.getTime() + 1);
    const span = { from: from.toISOString(), to: to.toISOString() };
    const [same, older] = await Promise.all([
      run(sql, pageQuery(place, options, shape, { kind: 'same' }, span, limit)),
      run(sql, pageQuery(place, options, shape, { kind: 'older' }, span, limit)),
    ]);
    page = [...page.filter((r) => at(r).getTime() !== from.getTime()), ...same.map(threadRowOf)];
    more = older.length > 0;
    // Rows the tie brought in have no facts yet: read them all again (rare).
    facts = null;
  }
  const threads = await threadsOfFast(services, place, page, facts, icons, options.iconsDue);
  const last = threads.at(-1);
  const cursor = settledShelf ? last?.settled?.at : last?.lastAt;
  return {
    threads,
    next: more && cursor ? cursor : null,
    ...(options.before ? {} : { settledCount: (settledN as number | null) ?? 0 }),
  };
}

/** `listThreadsIn` with the page and count in one prepared statement and the per-row facts in another. */
export function listThreadsInFast(
  services: Services,
  place: ThreadPlace,
  options: Omit<ThreadListOptions, 'room' | 'place'> = {},
): Promise<ThreadList> {
  return listThreadsVia(services, place, options, false);
}

/** `listThreadsIn` with the page, count and per-row facts in one statement. */
export function listThreadsInCte(
  services: Services,
  place: ThreadPlace,
  options: Omit<ThreadListOptions, 'room' | 'place'> = {},
): Promise<ThreadList> {
  return listThreadsVia(services, place, options, true);
}

/** Production's `threadTitlesOf`, kept in reach for the tests' spot checks. */
export { threadTitlesOf };

/* The commit ----------------------------------------------------------------------------------------- */

/** The postgres.js transaction under a Drizzle transaction: its tagged templates are prepared statements. */
export function clientOf(tx: Tx): PgClient {
  const client = (tx as unknown as { session?: { client?: PgClient } }).session?.client;
  if (!client) throw new Error('No postgres.js client under this transaction');
  return client;
}

/** The PKCS#8 header of a raw 32-byte Ed25519 seed. */
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SIGNERS_MAX = 256;
const signers = new Map<string, { key: KeyObject; publicHex: string }>();

/**
 * A signing key object and its public key for a secret key the custody already decrypted (it keeps those in memory
 * too). Node's Ed25519 signs as RFC 8032 says, so the signature is byte for byte noble's.
 */
function signerOf(secretHex: string): { key: KeyObject; publicHex: string } {
  const known = signers.get(secretHex);
  if (known) return known;
  const key = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, Buffer.from(secretHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
  const made = { key, publicHex: spki.subarray(spki.length - 32).toString('hex') };
  if (signers.size >= SIGNERS_MAX) {
    const oldest = signers.keys().next().value;
    if (oldest !== undefined) signers.delete(oldest);
  }
  signers.set(secretHex, made);
  return made;
}

/** Forgets the cached signing keys. */
export function clearFastSigners(): void {
  signers.clear();
}

const DraftSchema = EventEnvelope.omit({ v: true, seq: true, prevHash: true });

function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

const jsonOrNull = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));

interface BackgroundHook {
  what: string;
  hook: PostCommitHook;
  key: string | undefined;
}

/** Production's `Session` with its own statements prepared and the chain head kept for the transaction. */
class FastSession implements TxSession {
  readonly outbox: { topic: string; event: RealtimeEvent; eventId: string | null }[] = [];
  readonly beforeHooks: PostCommitHook[] = [];
  readonly beforePublishHooks: (() => void)[] = [];
  readonly completions: CompletionHook[] = [];
  readonly hooks: PostCommitHook[] = [];
  readonly backgroundHooks: BackgroundHook[] = [];
  private readonly ids: string[] = [];
  private readonly keys = new Map<string, string>();
  /** The chain head once read in this transaction (after the burrow lock); undefined: not read yet. */
  private head: ChainHead | null | undefined = undefined;

  constructor(
    readonly tx: Tx,
    readonly client: PgClient,
    readonly services: Services,
    readonly burrowId: string,
  ) {}

  get eventIds(): readonly string[] {
    return this.ids;
  }

  rememberKey(principalId: string, secretKeyEnc: string): void {
    this.keys.set(principalId, secretKeyEnc);
  }

  private async chainHead(): Promise<ChainHead | null> {
    if (this.head !== undefined) return this.head;
    const [row] = (await this.client`
      select seq, hash from events where burrow_id = ${this.burrowId} order by seq desc limit 1`) as unknown as Row[];
    this.head = row ? { seq: Number(row.seq), hash: row.hash as string } : null;
    return this.head;
  }

  async append(actorId: string, fields: EmitFields & { createdAt: string }): Promise<SignedEvent> {
    const { approvalState, ...rest } = fields;
    const draft = DraftSchema.parse({
      ...rest,
      id: rest.id ?? newId('event'),
      burrowId: this.burrowId,
      actorId,
      payload: rest.payload ?? {},
    });
    let enc = this.keys.get(actorId);
    if (!enc) {
      const [row] = (await this.client`
        select secret_key_enc, burrow_id, revoked_at from principals where id = ${actorId}`) as unknown as Row[];
      if (!row || row.burrow_id !== this.burrowId)
        throw new Error(`Cannot sign as ${actorId} in ${this.burrowId}`);
      if (row.revoked_at) throw forbidden('This principal has been revoked.');
      enc = row.secret_key_enc as string;
      this.keys.set(actorId, enc);
    }
    const signer = signerOf(this.services.custody.decrypt(draft.actorId, enc));
    const head = await this.chainHead();
    const clean = compact({
      ...draft,
      createdAt: normalizeIso(draft.createdAt),
      payload: draft.payload ?? {},
    });
    const envelope = envelopeOf({ v: 1, ...clean, ...nextChainPosition(head) });
    const hash = hashEnvelope(envelope);
    const signed: SignedEvent = {
      ...envelope,
      hash,
      sig: signEd25519(null, Buffer.from(hash, 'hex'), signer.key).toString('hex'),
      signer: signer.publicHex,
    };
    // The one listener production's log has: what was read of the burrow's log is out of date from here.
    forgetAuditCounts(signed.burrowId);
    await this.client`
      insert into events (id, burrow_id, seq, v, prev_hash, actor_id, type, kind, text, "where", key_used, key_note,
        on_behalf_of, on_behalf_of_id, about_id, decided, approval_id, ref, payload, created_at, hash, sig, signer)
      values (${signed.id}, ${signed.burrowId}, ${signed.seq}, ${signed.v}, ${signed.prevHash}, ${signed.actorId},
        ${signed.type}, ${signed.kind}, ${signed.text}, ${signed.where}, ${jsonOrNull(signed.keyUsed)}::jsonb,
        ${signed.keyNote ?? null}, ${signed.onBehalfOf ?? null}, ${signed.onBehalfOfId ?? null},
        ${signed.aboutId ?? null}, ${jsonOrNull(signed.decided)}::jsonb, ${signed.approvalId ?? null},
        ${jsonOrNull(signed.ref)}::jsonb, ${JSON.stringify(signed.payload)}::jsonb,
        ${new Date(signed.createdAt).toISOString()}::timestamptz, ${signed.hash}, ${signed.sig}, ${signed.signer})`;
    this.head = { seq: signed.seq, hash: signed.hash };
    this.ids.push(signed.id);
    if (signed.text !== null) {
      this.publish(
        topics.burrow(this.burrowId),
        { type: 'audit.appended', event: toAuditEvent(signed, true, approvalState ?? null) },
        { eventId: signed.id },
      );
    }
    return signed;
  }

  publish(topic: string, event: RealtimeEvent, options: PublishOptions = {}): void {
    const checked = this.services.config.NODE_ENV === 'production' ? event : RealtimeEvent.parse(event);
    this.outbox.push({ topic, event: checked, eventId: options.eventId ?? null });
  }

  beforeCommit(hook: PostCommitHook): void {
    this.beforeHooks.push(hook);
  }

  beforePublish(hook: () => void): void {
    this.beforePublishHooks.push(hook);
  }

  complete(hook: CompletionHook): void {
    this.completions.push(hook);
  }

  after(hook: PostCommitHook): void {
    this.hooks.push(hook);
  }

  background(what: string, hook: PostCommitHook, key?: string): void {
    this.backgroundHooks.push({ what, hook, key });
  }

  async attempt<R>(work: () => Promise<R>): Promise<R> {
    const mark = {
      outbox: this.outbox.length,
      ids: this.ids.length,
      before: this.beforeHooks.length,
      beforePublish: this.beforePublishHooks.length,
      completions: this.completions.length,
      hooks: this.hooks.length,
      background: this.backgroundHooks.length,
      head: this.head,
    };
    try {
      return await this.tx.transaction(() => work());
    } catch (error) {
      // The savepoint took its rows back: the events (and with them the chain head), frames and hooks go too.
      this.outbox.length = mark.outbox;
      this.ids.length = mark.ids;
      this.beforeHooks.length = mark.before;
      this.beforePublishHooks.length = mark.beforePublish;
      this.completions.length = mark.completions;
      this.hooks.length = mark.hooks;
      this.backgroundHooks.length = mark.background;
      this.head = mark.head;
      throw error;
    }
  }

  flushOutbox(): BusFrame[] {
    if (this.outbox.length === 0) return [];
    const at = iso(this.services.clock());
    return this.outbox.map((o) => ({
      topic: o.topic,
      event: JSON.parse(JSON.stringify(o.event)) as RealtimeEvent,
      eventId: o.eventId,
      at,
    }));
  }
}

/** Production's private `behalf`. */
function behalf(onBehalfOf: OnBehalfOf): Partial<EmitFields> {
  const out: Partial<EmitFields> = {};
  if (onBehalfOf.text) out.onBehalfOf = onBehalfOf.text;
  const id = onBehalfOf.askedById ?? onBehalfOf.principalId;
  if (id) out.onBehalfOfId = id;
  return out;
}

/** The pipeline's after-commit step (private in production; called as it is so frames and hooks behave the same). */
type AfterCommit = (
  frames: BusFrame[],
  beforePublish: (() => void)[],
  hooks: PostCommitHook[],
  background: BackgroundHook[],
) => Promise<void>;

const BURROW_LOCK_SLOW_MS = 2_000;
const BURROW_LOCK_HIGH_WATER = 5;
const waitingByBurrow = new Map<string, number>();

/** Production's `Pipeline.transact` on a `FastSession`. */
async function transactFast<R>(
  services: Services,
  burrowId: string,
  fn: (session: FastSession) => Promise<R>,
): Promise<{ result: R; eventIds: string[] }> {
  let session: FastSession | undefined;
  const scope = currentCommandScope();
  const { result, frames } = await dbWrite(services.db, (w) =>
    w.transaction((tx) =>
      underBurrowLock(async () => {
        const client = clientOf(tx);
        await client`select set_config('statement_timeout', ${WRITE_LIMIT}, true), set_config('lock_timeout', ${WRITE_LIMIT}, true)`;
        if (burrowId) {
          const waiting = (waitingByBurrow.get(burrowId) ?? 0) + 1;
          waitingByBurrow.set(burrowId, waiting);
          const waitStart = Date.now();
          try {
            // The lock in a statement of its own: the chain head is read only once it is held.
            await client`select pg_advisory_xact_lock(${BURROW_LOCK_CLASS}::int, hashtext(${burrowId}))`;
          } finally {
            const left = (waitingByBurrow.get(burrowId) ?? 1) - 1;
            if (left > 0) waitingByBurrow.set(burrowId, left);
            else waitingByBurrow.delete(burrowId);
          }
          const waitMs = Date.now() - waitStart;
          if (waitMs >= BURROW_LOCK_SLOW_MS || waiting >= BURROW_LOCK_HIGH_WATER) {
            services.log.warn(
              { burrowId, waitMs, waitingCount: waiting },
              'slow or contended burrow lock acquisition',
            );
          }
        }
        const s = new FastSession(tx, client, services, burrowId);
        session = s;
        const value = await fn(s);
        for (const hook of s.beforeHooks) await hook();
        const flushed = s.flushOutbox();
        if (scope) await scope.beforeCommit(tx);
        return { result: value, frames: flushed };
      }),
    ),
  );
  scope?.afterCommit();
  const s = session as unknown as FastSession;
  const pipeline = services.pipeline as unknown as { afterCommit: AfterCommit };
  await pipeline.afterCommit.call(
    services.pipeline,
    frames,
    s.beforePublishHooks,
    s.hooks,
    s.backgroundHooks,
  );
  const eventIds = [...s.eventIds];
  for (const hook of s.completions) eventIds.push(...(await hook()));
  return { result, eventIds };
}

/** Production's `Pipeline.commit` on `transactFast`: the same checks, decisions, writes and hooks, in the same order. */
export async function commitFast<S extends CommandDef['schema'], R>(
  services: Services,
  def: CommandDef<S, R>,
  input: unknown,
  options: CommitOptions,
): Promise<CommitResult<R>> {
  const parsed = def.schema.safeParse(input);
  if (!parsed.success) throw validationError(parsed.error);
  const parsedData = parsed.data as Parameters<CommandDef<S, R>['apply']>[2];
  const scope = currentCommandScope();
  scope?.beforeWrite?.();
  const { result, eventIds } = await transactFast(services, options.burrowId, async (session) => {
    const tx = session.tx;
    // The burrow and the actor in one go (pipelined on the transaction's connection); the burrow's answer counts first.
    const [burrow, actorRow] = await Promise.all([
      loadBurrowRow(tx, options.burrowId) as Promise<BurrowRow | undefined>,
      loadPrincipalRow(tx, options.actorId),
    ]);
    if (!burrow) throw notFound('Whombat');
    if (!actorRow || actorRow.burrowId !== burrow.id) throw forbidden('You’re not on this Whombat.');
    if (actorRow.revokedAt) throw forbidden('This principal has been revoked.');
    const actor = toActor(actorRow);
    session.rememberKey(actor.id, actor.secretKeyEnc);
    const data =
      actor.kind === 'agent' ? await scrubForAgent(services, tx, actor.id, parsedData) : parsedData;
    const now = options.now ?? services.clock();
    const at = iso(now);
    const onBehalfOf = options.onBehalfOf ?? {};
    if (options.approvalId) {
      const held = await tx.query.approvals.findFirst({
        where: (a, { eq }) => eq(a.id, options.approvalId ?? ''),
      });
      if (
        !held ||
        held.burrowId !== burrow.id ||
        held.state !== 'approved' ||
        held.requesterId !== actor.id ||
        held.command?.name !== def.name ||
        held.execution.state !== 'running'
      ) {
        throw forbidden('That approval does not cover this action.');
      }
    }
    const requirement = def.requiredKey
      ? await def.requiredKey(data, {
          db: tx,
          services,
          burrow,
          actor,
          approvalId: options.approvalId ?? null,
        })
      : null;
    let decision: Decision | null = null;
    if (requirement) {
      const given = requirement.grants && cappedNow() ? capGrants(requirement.grants) : requirement.grants;
      const grants = actor.kind === 'agent' ? (given ?? (await loadGrants(tx, actor.id))) : [];
      decision = decide(engineActor(actor), grants, requirement.keyId, requirement.scope);
      if (decision.outcome === 'deny') {
        const fields = blockedEventFields(decision, actor.shortName, requirement.attempt);
        const event = await session.append(actor.id, {
          ...fields,
          where: requirement.where ?? null,
          ...(requirement.ref ? { ref: requirement.ref } : {}),
          ...behalf(onBehalfOf),
          payload: { command: def.name, keyId: requirement.keyId, reason: decision.reason },
          createdAt: at,
        });
        const keyNeeded = fields.keyUsed as NonNullable<typeof fields.keyUsed>;
        return {
          status: 'blocked',
          keyNeeded,
          eventId: event.id,
          message: describeDecision(decision, actor.shortName),
        } satisfies CommitResult<R>;
      }
      if (
        decision.outcome === 'ask' &&
        !options.approvalId &&
        (requirement.onAsk ?? 'approval') === 'approval'
      ) {
        const created = await createAskApproval(session, {
          burrow,
          actor,
          decision,
          requirement,
          command: { name: def.name, input: toJsonObject(data) },
          at,
          onBehalfOf,
        });
        return {
          status: 'pending_approval',
          approvalId: created.approval.id,
          approvalNumber: created.approval.number,
          eventId: created.eventId,
          message: describeDecision(decision, actor.shortName),
        } satisfies CommitResult<R>;
      }
    }
    const ctx = applyContext(session, {
      burrow,
      actor,
      now,
      at,
      decision,
      requirement,
      approvalId: options.approvalId ?? null,
      onBehalfOf,
    });
    const value = await def.apply(tx, ctx, data);
    return { status: 'ok', result: value, eventIds: [...session.eventIds] } satisfies CommitResult<R>;
  });
  if (result.status === 'ok') {
    scope?.resultDecided?.();
    return { ...result, eventIds };
  }
  return result;
}

/** `send_message` through `commitFast`. */
export function commitSendMessageFast(services: Services, input: unknown, ctx: CommitOptions) {
  return commitFast(services, sendMessage, input, ctx);
}
