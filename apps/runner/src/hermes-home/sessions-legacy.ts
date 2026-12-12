/**
 * Hermes Agent's session store (`<profile>/state.db`), read and changed by the runner itself with Node's own SQLite:
 * Whombat no longer starts Hermes to list or delete its old conversations, so it follows what the last Hermes it
 * pinned (1.0.2, schema version 35) does to the same file, rule by rule (see `sessions-legacy-delete.ts` for the
 * delete). A store this code doesn't know — written by a newer Hermes, without a schema version, or with a table that
 * would keep rows of a deleted conversation in a way the code can't clear — is refused as `unsupported`: it is never
 * guessed at.
 *
 * One conversation, as Hermes lists it for an editor (what Whombat stores after `hermes:`): a top-level session, a
 * branch or a reset that isn't part of a local lineage, with the compression continuations that carry it on and the
 * sub-agent runs it started. A local lineage (Hermes's own creation receipts in `state_meta`) is one conversation
 * under its creation id, whichever segment is current.
 *
 * `node:sqlite` is synchronous and the runner serves turns on the same thread, so long reads and writes are cut into
 * short steps that let the event loop run between them (`breathe`), inside one transaction.
 */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** The store's file in a profile. */
export const LEGACY_STORE_FILE = 'state.db';
/** The newest schema version Whombat knows: Hermes 1.0.2's. A store at a higher one was written by a newer Hermes. */
export const LEGACY_SCHEMA_MAX = 35;
/** How long a statement waits for another connection's lock before it counts as busy. */
export const LEGACY_BUSY_MS = 5_000;
/** Ids per `IN (…)` list. */
export const ID_CHUNK = 400;
/** Sessions read per step. */
const PAGE = 1_000;
/** Hermes's own bound on a compression chain walk (`_CHAIN_CAP`). */
export const CHAIN_CAP = 1_000;

/** Hermes's creation receipt of a local conversation: `<prefix><creation id>` → `{session_id, lineage, entry}`. */
export const LOCAL_POLICY_PREFIX = 'gateway.local_policy.v1:';
/** Where a session ended because a reset began a new conversation on the same routing key (`_RESET_END_REASONS`). */
const RESET_END_REASONS: ReadonlySet<string> = new Set([
  'session_reset',
  'session_switch',
  'idle',
  'daily',
  'suspended',
  'resume_pending_expired',
]);
/** Hermes's window for a trusted timestamp cell (`EPOCH_MIN`…`EPOCH_MAX`); anything else is ignored. */
export const EPOCH_MAX = 4_200_000_000;

/**
 * The tables a delete clears rows of, with the tables Hermes 1.0.2 has that refer to them. Another table that refers
 * to one of them must let SQLite take its rows along (`ON DELETE CASCADE` or `SET NULL`), or the store is refused.
 */
const CLEARED: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'sessions',
    new Set(['sessions', 'messages', 'session_model_usage', 'session_admissions', 'worker_executions']),
  ],
  ['messages', new Set<string>()],
  ['session_admissions', new Set<string>()],
  ['worker_executions', new Set(['worker_receipts'])],
  ['worker_receipts', new Set<string>()],
  ['session_model_usage', new Set<string>()],
  ['system_prompts', new Set(['sessions'])],
  ['state_meta', new Set<string>()],
  ['gateway_routing', new Set<string>()],
  ['compression_locks', new Set<string>()],
  ['session_turn_leases', new Set<string>()],
]);

/** What a store has: its tables and their columns (lowercase), and its schema version. */
export interface LegacyCaps {
  version: number;
  tables: ReadonlySet<string>;
  columns: ReadonlyMap<string, ReadonlySet<string>>;
}

export type LegacyInspection =
  | { kind: 'ok'; caps: LegacyCaps }
  /** No tables at all: a store that never held a conversation. */
  | { kind: 'empty' }
  | { kind: 'unsupported'; why: string };

/** Lets the event loop run between two steps of a long read or write. */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** `items` in slices of `size`. */
export function chunks<T>(items: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** `?,?,?` for `n` values. */
export const marks = (n: number): string => Array.from({ length: n }, () => '?').join(',');

/** Whether SQLite refused because another connection held the file (`SQLITE_BUSY`, `SQLITE_LOCKED`). */
export function isBusyError(err: unknown): boolean {
  const code = (err as { errcode?: unknown } | null)?.errcode;
  if (typeof code === 'number' && ((code & 0xff) === 5 || (code & 0xff) === 6)) return true;
  const text = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return text.includes('database is locked') || text.includes('database table is locked');
}

/** The store's path when it is a regular file (never a link followed), `null` when there is none, or `link`. */
export async function legacyStorePath(profileDir: string): Promise<string | null | 'link'> {
  const path = join(profileDir, LEGACY_STORE_FILE);
  try {
    const st = await lstat(path);
    return st.isFile() ? path : 'link';
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Opens the store. A write sets what Hermes's own connection sets (foreign keys on, no recursive triggers); both accept
 * double-quoted strings in the store's own views and triggers, as the Python that wrote them did.
 */
export function openLegacyStore(path: string, mode: 'read' | 'write', busyMs = LEGACY_BUSY_MS): DatabaseSync {
  const db = new DatabaseSync(path, {
    readOnly: mode === 'read',
    timeout: busyMs,
    enableForeignKeyConstraints: mode === 'write',
    enableDoubleQuotedStringLiterals: true,
  });
  try {
    db.exec(mode === 'read' ? 'PRAGMA query_only = ON' : 'PRAGMA recursive_triggers = OFF');
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/** Closes a connection, rolling back a transaction left open by a failure. */
export function closeLegacyStore(db: DatabaseSync): void {
  try {
    if (db.isTransaction) db.exec('ROLLBACK');
  } catch {
    // Closing rolls back what is left.
  }
  try {
    db.close();
  } catch {
    // Already closed.
  }
}

/** Reads the store's tables, columns and schema version, and whether this code knows them. */
export function inspectLegacyStore(db: DatabaseSync): LegacyInspection {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  if (rows.length === 0) return { kind: 'empty' };
  const tables = new Set(rows.map((r) => r.name.toLowerCase()));
  const columns = new Map<string, ReadonlySet<string>>();
  const colsOf = db.prepare('SELECT name FROM pragma_table_info(?)');
  for (const { name } of rows)
    columns.set(
      name.toLowerCase(),
      new Set((colsOf.all(name) as { name: string }[]).map((c) => c.name.toLowerCase())),
    );

  if (!tables.has('schema_version')) return { kind: 'unsupported', why: 'it has no schema version' };
  const stamped = db.prepare('SELECT version FROM schema_version LIMIT 1').get() as
    | { version?: unknown }
    | undefined;
  const version = typeof stamped?.version === 'number' ? stamped.version : Number.NaN;
  if (!Number.isInteger(version)) return { kind: 'unsupported', why: 'its schema version can’t be read' };
  if (version > LEGACY_SCHEMA_MAX)
    return { kind: 'unsupported', why: `its schema version ${version} is newer than Hermes 1.0.2’s` };

  const sessions = columns.get('sessions');
  const messages = columns.get('messages');
  if (!sessions?.has('id') || !sessions.has('started_at'))
    return { kind: 'unsupported', why: 'it has no sessions table Whombat knows' };
  if (!messages?.has('session_id'))
    return { kind: 'unsupported', why: 'it has no messages table Whombat knows' };

  // A table that holds on to rows a delete clears: known ones are cleared by the delete itself, others must let SQLite
  // take their rows along. Anything else would block the delete or keep part of a deleted conversation.
  const fks = db.prepare('SELECT "table" AS target, on_delete FROM pragma_foreign_key_list(?)');
  for (const { name } of rows) {
    const table = name.toLowerCase();
    for (const fk of fks.all(name) as { target: string; on_delete: string }[]) {
      const target = String(fk.target).toLowerCase();
      const known = CLEARED.get(target);
      if (!known || known.has(table)) continue;
      const action = String(fk.on_delete).toUpperCase();
      if (action !== 'CASCADE' && action !== 'SET NULL')
        return { kind: 'unsupported', why: `its table ${name} keeps rows of ${target}` };
    }
  }
  return { kind: 'ok', caps: { version, tables, columns } };
}

/** Whether a store has a table, and a column in it. */
export function hasColumn(caps: LegacyCaps, table: string, column?: string): boolean {
  const cols = caps.columns.get(table);
  return !!cols && (column === undefined || cols.has(column));
}

/** One session row, with what the lineage rules read. A marker is any value Hermes stored under that key. */
export interface SessionNode {
  id: string;
  parent: string | null;
  source: string;
  createdSource: string;
  endReason: string | null;
  startedAt: unknown;
  endedAt: unknown;
  sessionKey: string | null;
  chatId: string | null;
  branchedFrom: unknown;
  delegateFrom: unknown;
  resetFrom: unknown;
  chatAdopted: unknown;
  /** Hermes's `last_active` (freshest trusted activity or message time, else the start), when read for a listing. */
  lastActive?: number | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : v == null ? null : String(v));

/**
 * Reads every session row, a page at a time (call inside a transaction for one consistent view). `withLastActive`
 * adds Hermes's `last_active` for each, as its listing computes it.
 */
export async function loadSessionGraph(
  db: DatabaseSync,
  caps: LegacyCaps,
  options: { withLastActive?: boolean } = {},
): Promise<Map<string, SessionNode>> {
  const col = (name: string) => (hasColumn(caps, 'sessions', name) ? `s.${name}` : 'NULL');
  const config = hasColumn(caps, 'sessions', 'model_config')
    ? "(CASE WHEN json_valid(s.model_config) THEN s.model_config ELSE '{}' END)"
    : null;
  const marker = (key: string) => (config ? `json_extract(${config}, '$.${key}')` : 'NULL');
  // Hermes's `_sql_session_last_active`: the freshest of the row's activity and its latest message, else its start;
  // a cell outside the trusted window (text, a damaged double) counts as nothing.
  const window = (expr: string) =>
    `(SELECT _w.v FROM (SELECT ${expr} AS v) _w WHERE _w.v BETWEEN 0 AND ${EPOCH_MAX})`;
  const latestMessage = hasColumn(caps, 'messages', 'timestamp')
    ? ` UNION ALL SELECT (SELECT MAX(_m.timestamp) FROM messages _m WHERE _m.session_id = s.id
                            AND _m.timestamp BETWEEN 0 AND ${EPOCH_MAX})`
    : '';
  const lastActive = options.withLastActive
    ? `, COALESCE((SELECT MAX(_a.v) FROM (SELECT ${col('last_activity_at')} AS v${latestMessage}) _a
                   WHERE _a.v BETWEEN 0 AND ${EPOCH_MAX}), ${window('s.started_at')}) AS last_active`
    : '';
  const page = db.prepare(
    `SELECT s.id AS id, ${col('parent_session_id')} AS parent, ${col('source')} AS source,
            ${col('created_source')} AS created_source, ${col('end_reason')} AS end_reason,
            s.started_at AS started_at, ${col('ended_at')} AS ended_at, ${col('session_key')} AS session_key,
            ${col('chat_id')} AS chat_id, ${marker('_branched_from')} AS branched_from,
            ${marker('_delegate_from')} AS delegate_from, ${marker('_reset_from')} AS reset_from,
            ${marker('_chat_adopted')} AS chat_adopted${lastActive}
     FROM sessions s WHERE s.id > ? ORDER BY s.id LIMIT ${PAGE}`,
  );
  const graph = new Map<string, SessionNode>();
  let after = '';
  for (;;) {
    const rows = page.all(after) as Record<string, unknown>[];
    for (const r of rows) {
      const id = text(r.id);
      if (id === null) continue;
      graph.set(id, {
        id,
        parent: text(r.parent) || null,
        source: text(r.source) ?? '',
        createdSource: text(r.created_source) ?? '',
        endReason: text(r.end_reason),
        startedAt: r.started_at,
        endedAt: r.ended_at,
        sessionKey: text(r.session_key),
        chatId: text(r.chat_id),
        branchedFrom: r.branched_from ?? null,
        delegateFrom: r.delegate_from ?? null,
        resetFrom: r.reset_from ?? null,
        chatAdopted: r.chat_adopted ?? null,
        ...(options.withLastActive
          ? { lastActive: typeof r.last_active === 'number' ? r.last_active : null }
          : {}),
      });
    }
    if (rows.length < PAGE) break;
    after = String(rows[rows.length - 1]?.id ?? '');
    await breathe();
  }
  return graph;
}

/** A local conversation's creation receipt, by its key's creation id. */
export interface LocalReceipt {
  key: string;
  /** The receipt's own `session_id` (the conversation's owner), when a string. */
  owner: string | null;
  /** Its segments, when it has a list (non-string members dropped). */
  lineage: string[] | null;
  /** Whether every member of the list was a string (Hermes's lineage index skips a receipt otherwise). */
  wholeLineage: boolean;
  /** The physical segment it routes to now (`entry.session_id`). */
  target: string | null;
}

/** Hermes's creation receipts of local conversations (none without `state_meta`), by the creation id in their key. */
export function loadLocalReceipts(db: DatabaseSync, caps: LegacyCaps): Map<string, LocalReceipt> {
  const out = new Map<string, LocalReceipt>();
  if (!hasColumn(caps, 'state_meta', 'key') || !hasColumn(caps, 'state_meta', 'value')) return out;
  const rows = db
    .prepare('SELECT key, value FROM state_meta WHERE key GLOB ?')
    .all(`${LOCAL_POLICY_PREFIX}*`) as { key: string; value: unknown }[];
  for (const { key, value } of rows) {
    let receipt: unknown;
    try {
      receipt = typeof value === 'string' ? JSON.parse(value) : null;
    } catch {
      receipt = null;
    }
    const r =
      receipt && typeof receipt === 'object' && !Array.isArray(receipt)
        ? (receipt as Record<string, unknown>)
        : {};
    const list = Array.isArray(r.lineage) ? r.lineage : null;
    const entry = r.entry && typeof r.entry === 'object' ? (r.entry as Record<string, unknown>) : null;
    out.set(key.slice(LOCAL_POLICY_PREFIX.length), {
      key,
      owner: typeof r.session_id === 'string' ? r.session_id : null,
      lineage: list ? list.filter((x): x is string => typeof x === 'string') : null,
      wholeLineage: !!list && list.every((x) => typeof x === 'string'),
      target: entry && typeof entry.session_id === 'string' ? entry.session_id : null,
    });
  }
  return out;
}

const present = (v: unknown): boolean => v !== null && v !== undefined;

/** A reset child: its own conversation (`_RESET_CHILD_SQL`: the marker, or the same routing key after a reset end). */
export function isResetChild(node: SessionNode, graph: ReadonlyMap<string, SessionNode>): boolean {
  if (present(node.resetFrom)) return true;
  const parent = node.parent ? graph.get(node.parent) : undefined;
  return (
    !!parent &&
    RESET_END_REASONS.has(parent.endReason ?? '') &&
    !!node.sessionKey &&
    node.sessionKey === parent.sessionKey
  );
}

/** A branch child: its own conversation (`_BRANCH_CHILD_SQL`: the marker, or begun after its parent ended `branched`). */
export function isBranchChild(node: SessionNode, graph: ReadonlyMap<string, SessionNode>): boolean {
  if (present(node.branchedFrom)) return true;
  const parent = node.parent ? graph.get(node.parent) : undefined;
  return (
    !!parent &&
    parent.endReason === 'branched' &&
    typeof node.startedAt === 'number' &&
    typeof parent.endedAt === 'number' &&
    node.startedAt >= parent.endedAt
  );
}

/** A compression continuation of its parent (the chain edge Hermes's listing and chain delete walk). */
export function isContinuation(node: SessionNode, graph: ReadonlyMap<string, SessionNode>): boolean {
  const parent = node.parent ? graph.get(node.parent) : undefined;
  return (
    parent?.endReason === 'compression' &&
    !present(node.branchedFrom) &&
    !present(node.delegateFrom) &&
    !isResetChild(node, graph) &&
    node.source !== 'tool'
  );
}

/** A row the editor's list shows as a conversation of its own (`_LISTABLE_CHILD_SQL`). */
export function isListable(node: SessionNode, graph: ReadonlyMap<string, SessionNode>): boolean {
  return node.parent === null || isBranchChild(node, graph) || isResetChild(node, graph);
}

/** Each session's children. */
export function childrenOf(graph: ReadonlyMap<string, SessionNode>): Map<string, SessionNode[]> {
  const out = new Map<string, SessionNode[]>();
  for (const node of graph.values()) {
    if (!node.parent) continue;
    const list = out.get(node.parent);
    if (list) list.push(node);
    else out.set(node.parent, [node]);
  }
  return out;
}

/** The compression continuations that carry `ids` on, forward (never the segments they were compressed from). */
export function continuationsOf(
  ids: Iterable<string>,
  graph: ReadonlyMap<string, SessionNode>,
  children: ReadonlyMap<string, SessionNode[]>,
): Set<string> {
  const seen = new Set(ids);
  let frontier = [...seen];
  for (let step = 0; step < CHAIN_CAP && frontier.length > 0; step++) {
    const next: string[] = [];
    for (const id of frontier)
      for (const child of children.get(id) ?? [])
        if (!seen.has(child.id) && isContinuation(child, graph)) {
          seen.add(child.id);
          next.push(child.id);
        }
    frontier = next;
  }
  return seen;
}

/** Ids of every session in the store among `ids`, or why the store can't be read. */
export async function presentLegacySessions(
  profileDir: string,
  ids: readonly string[],
): Promise<{ kind: 'ok'; present: string[] } | { kind: 'unsupported'; why: string } | { kind: 'busy' }> {
  const path = await legacyStorePath(profileDir);
  if (path === null || ids.length === 0) return { kind: 'ok', present: [] };
  if (path === 'link') return { kind: 'unsupported', why: 'its file is a link' };
  let db: DatabaseSync | null = null;
  try {
    db = openLegacyStore(path, 'read');
    const inspected = inspectLegacyStore(db);
    if (inspected.kind === 'empty') return { kind: 'ok', present: [] };
    if (inspected.kind === 'unsupported') return inspected;
    const found: string[] = [];
    db.exec('BEGIN');
    for (const part of chunks(ids)) {
      for (const row of db
        .prepare(`SELECT id FROM sessions WHERE id IN (${marks(part.length)})`)
        .all(...part))
        found.push(String((row as { id: unknown }).id));
      await breathe();
    }
    if (found.length < ids.length) {
      const missing = new Set(ids);
      for (const id of found) missing.delete(id);
      const exists = db.prepare('SELECT 1 FROM sessions WHERE id = ?');
      for (const [id, receipt] of loadLocalReceipts(db, inspected.caps)) {
        if (missing.has(id) && receipt.owner === id && receipt.lineage?.some((sid) => exists.get(sid)))
          found.push(id);
      }
    }
    db.exec('COMMIT');
    return { kind: 'ok', present: found };
  } catch (err) {
    if (isBusyError(err)) return { kind: 'busy' };
    throw err;
  } finally {
    if (db) closeLegacyStore(db);
  }
}
