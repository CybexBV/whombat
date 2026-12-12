/**
 * Deleting one of Hermes's old conversations from its store, as Hermes 1.0.2's `hermes sessions delete <id> --yes`
 * did (`persistence/sqlite/conversation/_store/sessions.py` `delete_session`, `retirement.py`, `local.py`,
 * `session_retention.py`), with Node's own SQLite now that no Hermes runs here. Under the profile's lock, in one
 * transaction:
 *
 * - the conversation: the id with every segment of its local lineage, the compression continuations that carry it on,
 *   and the sub-agent runs it started (Hermes's `_delegate_from` marker, or a child it made as `subagent`), however
 *   deep. A branch, a reset that began a conversation of its own, a tool session: kept, as their own top-level
 *   conversations (Hermes orphans them the same way), so nothing outside the conversation is lost;
 * - its messages (Hermes's search index follows through the store's own triggers), usage rows, the turn ledger's rows
 *   and the copies of its text in receipts and results, its routes and local receipts; a marker that the id is
 *   retired, so a Hermes that ever runs on this store again never brings it back; prompts nothing uses any more.
 *
 * After the commit: its transcript files in `sessions/` and the tool output archives (`cache/spillover`,
 * `cache/pruned`) nothing left in the store points at. Retained gateway media (Telegram and other messaging
 * surfaces, never Whombat's) are recorded as Hermes records them, not unlinked.
 *
 * Hermes refused while one of its turns held the session; here none can (the profile's lock), and none will again, so
 * a turn's leftover lease or unfinished ledger row doesn't stop the delete.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  breathe,
  childrenOf,
  chunks,
  closeLegacyStore,
  continuationsOf,
  hasColumn,
  inspectLegacyStore,
  isBusyError,
  type LegacyCaps,
  type LocalReceipt,
  legacyStorePath,
  loadLocalReceipts,
  loadSessionGraph,
  marks,
  openLegacyStore,
  type SessionNode,
} from './sessions-legacy';

export type LegacyDeleteOutcome =
  /** Deleted: every session id that went, the asked one first. */
  | { kind: 'deleted'; removed: string[] }
  /** Not in the store (or no store): nothing to do there. */
  | { kind: 'gone' }
  /** Another connection held the store. */
  | { kind: 'busy' }
  /** A store this code doesn't know: left as it is. */
  | { kind: 'unsupported'; why: string };

/** A transcript file name may hold only these (Hermes's ids; anything else never names a file here). */
const FILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** An archive's name in a transcript pointer (`session_rules/media.py`). */
const ARCHIVE_NAME = /^[A-Za-z0-9_.-]+$/;
const SPILLOVER_DIR = 'cache/spillover';
const PRUNED_DIR = 'cache/pruned';
const SPILLOVER_RE = /spillover(?:\/|\\+)([A-Za-z0-9_.-]+)/g;
const PRUNED_RE = /cache\/pruned\/([A-Za-z0-9_.-]+)/g;

const SPILLOVER_RETIRED = 'gateway.spillover.retired.v1.';
const MEDIA_RETIRED = 'gateway.media.retired.v1.';
const RETIRED = 'gateway.retired_session.v1.';
const ADMISSION_RESULT = 'gateway.admission.result.v1.';
const API_SETTINGS = 'gateway.api.settings.v1.';
const VIEWER_CLOSE = 'gateway.viewer_close.v1:';
const API_BINDING = 'gateway.api.binding.v1.';
const API_DECLARED = 'gateway.api.conversation.v1.';
const MUTATION = 'gateway.mutation.v1.';
/** Where a mutation receipt names a session, and the fields that copy its text (`retire_mutation_receipts`). */
const MUTATION_SESSION_PATHS = [
  '$.result.session_id',
  '$.result.target_message.session_id',
  '$.result.target_session_id',
  '$.result.previous_target_session_id',
];
const MUTATION_TEXT_FIELDS = ['target_message', 'summary', 'title'];
/** Messages deleted per statement (each fires the search index's triggers). */
const MESSAGE_STEP = 500;
/** Message ids scanned per step when looking for archive pointers. */
const SCAN_STEP = 5_000;

export interface LegacyDeleteOptions {
  log?: (level: 'info' | 'warn', msg: string) => void;
  /** The clock in seconds (Hermes's `time.time()`), for the retired markers. */
  now?: () => number;
  /** How long to wait for another connection's lock (tests). */
  busyMs?: number;
}

/** `cache/spillover/<name>` and `cache/pruned/<name>` references in a message's text (`archive_refs_in_text`). */
function archiveRefs(...texts: unknown[]): Set<string> {
  const refs = new Set<string>();
  for (const t of texts) {
    if (typeof t !== 'string') continue;
    for (const m of t.matchAll(SPILLOVER_RE)) refs.add(`${SPILLOVER_DIR}/${m[1]}`);
    for (const m of t.matchAll(PRUNED_RE)) refs.add(`${PRUNED_DIR}/${m[1]}`);
  }
  return refs;
}

/** A spillover archive is recorded by its name, a prune original by `cache/pruned/<name>` (`retirement_candidates_in_text`). */
const candidateOf = (ref: string): string =>
  ref.startsWith(`${SPILLOVER_DIR}/`) ? ref.slice(SPILLOVER_DIR.length + 1) : ref;

/** The SQL that finds messages that may point at an archive (`SPILLOVER_SQL_FILTER`). */
function pointerFilter(caps: LegacyCaps): string {
  const cols = hasColumn(caps, 'messages', 'api_content') ? ['content', 'api_content'] : ['content'];
  return `(${cols.flatMap((c) => [`instr(${c}, 'spillover') > 0`, `instr(${c}, 'cache/pruned/') > 0`]).join(' OR ')})`;
}

/**
 * The sessions that go with `id`: its local conversation (`owned_lineage_ids`), the compression continuations that carry
 * any of them on, every segment of a local conversation one of those belongs to, then their sub-agent runs.
 */
export function sessionsToDelete(
  id: string,
  graph: ReadonlyMap<string, SessionNode>,
  receipts: ReadonlyMap<string, LocalReceipt>,
): string[] {
  // `local_lineage_owner` / `local_conversation_ids`: a segment names its conversation's creation id as `chat_id`, and
  // the creation receipt's lineage lists every segment.
  const ownerOf = (sid: string): string => {
    const owner = graph.get(sid)?.chatId;
    if (!owner || owner === sid) return sid;
    return receipts.get(owner)?.lineage?.includes(sid) ? owner : sid;
  };
  const conversation = (sid: string): string[] => {
    const owner = ownerOf(sid);
    const lineage = receipts.get(owner)?.lineage;
    return lineage ? [owner, ...lineage] : [sid];
  };
  const children = childrenOf(graph);
  const scope = continuationsOf(new Set([id, ...conversation(id)]), graph, children);
  for (const sid of [...scope]) for (const x of conversation(sid)) scope.add(x);
  const all = continuationsOf(scope, graph, children);

  // Sub-agent runs (`_collect_delegate_child_ids`): a row whose marker names a deleted session, or a child of one that
  // carries a marker; also a child it made as `subagent` (a run from before Hermes marked them), unless a chat owns it.
  const delegates = new Set<string>();
  let frontier = [...all];
  while (frontier.length > 0) {
    const doomed = new Set(frontier);
    const next: string[] = [];
    for (const node of graph.values()) {
      if (all.has(node.id) || delegates.has(node.id)) continue;
      const marker = typeof node.delegateFrom === 'string' ? node.delegateFrom : null;
      const underDoomed = node.parent !== null && doomed.has(node.parent);
      const made =
        underDoomed &&
        node.createdSource === 'subagent' &&
        node.resetFrom == null &&
        node.chatAdopted == null &&
        node.branchedFrom == null;
      if ((marker !== null && doomed.has(marker)) || (underDoomed && node.delegateFrom != null) || made) {
        delegates.add(node.id);
        next.push(node.id);
      }
    }
    frontier = next;
  }
  const out = [id, ...[...all].filter((x) => x !== id).sort(), ...[...delegates].sort()];
  return out.filter((x) => graph.has(x));
}

/** Records an archive or a media file as Hermes's deletion fence does: a candidate in `state_meta`. */
function recordCandidate(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare('INSERT OR IGNORE INTO state_meta(key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

/** The media a turn's admission kept (`admission_media_references` and the API's turn media). */
function admissionMedia(payload: unknown): { path: string }[] {
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as Record<string, { media?: unknown } | undefined>;
  const lists = [p.attachments_v1?.media, p.native_text_v1?.media, p.api_turn_v1?.media];
  return lists.flatMap((l) =>
    Array.isArray(l)
      ? l.filter((r): r is { path: string } => !!r && typeof r === 'object' && typeof r.path === 'string')
      : [],
  );
}

/** Removes a deleted session's transcript files (`SessionArtifacts.remove_for`): best effort, as Hermes. */
export async function removeTranscriptFiles(profileDir: string, ids: readonly string[]): Promise<void> {
  const safe = ids.filter((id) => FILE_ID.test(id));
  // Local development's scripted fixture also keeps its own replay files. Never follow a link out of the profile.
  if (process.env.NODE_ENV !== 'production' && (await realDir(profileDir, 'scripted-hermes/sessions'))) {
    for (const id of safe)
      await unlink(join(profileDir, 'scripted-hermes', 'sessions', id + '.json')).catch(() => {});
  }
  const dir = join(profileDir, 'sessions');
  const st = await lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return;
  if (safe.length === 0) return;
  const names = new Set(safe);
  const paths = safe.flatMap((id) => [`${id}.json`, `${id}.jsonl`, `session_${id}.json`]);
  // A gateway request dump, `request_dump_<id>_*.json`, with the id matched literally.
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.startsWith('request_dump_') || !name.endsWith('.json')) continue;
    const body = name.slice('request_dump_'.length);
    const room = body.length - '.json'.length;
    for (let i = body.indexOf('_'); i !== -1 && i < room; i = body.indexOf('_', i + 1))
      if (names.has(body.slice(0, i))) {
        paths.push(name);
        break;
      }
  }
  for (const name of paths) await unlink(join(dir, name)).catch(() => {});
}

/** Whether `<profile>/<sub>` is a real directory all the way (no link followed out of the profile). */
async function realDir(profileDir: string, sub: string): Promise<boolean> {
  let path = profileDir;
  for (const part of sub.split('/')) {
    path = join(path, part);
    const st = await lstat(path).catch(() => null);
    if (!st?.isDirectory()) return false;
  }
  return true;
}

/**
 * Unlinks the recorded tool output archives no message left in the store points at (`collect_retired_spillover`), and
 * drops the candidates it settled. A store it can't scan keeps its files and candidates.
 */
async function collectArchives(
  db: DatabaseSync,
  caps: LegacyCaps,
  profileDir: string,
  unrecorded: ReadonlySet<string>,
): Promise<void> {
  const meta = hasColumn(caps, 'state_meta', 'key');
  const rows: { key: string | null; ref: string }[] = [...unrecorded].map((ref) => ({ key: null, ref }));
  if (meta)
    for (const { key, value } of db
      .prepare('SELECT key, value FROM state_meta WHERE key GLOB ?')
      .all(`${SPILLOVER_RETIRED}*`) as { key: string; value: unknown }[]) {
      try {
        const ref = typeof value === 'string' ? JSON.parse(value) : null;
        if (typeof ref === 'string') rows.push({ key, ref });
      } catch {
        // Not a candidate Hermes wrote; left alone.
      }
    }
  if (rows.length === 0) return;

  const referenced = new Set<string>();
  db.exec('BEGIN');
  try {
    const top = Number(
      (db.prepare('SELECT MAX(rowid) AS top FROM messages').get() as { top: unknown }).top ?? 0,
    );
    const cols = hasColumn(caps, 'messages', 'api_content')
      ? 'content, api_content'
      : 'content, NULL AS api_content';
    const step = db.prepare(
      `SELECT ${cols} FROM messages WHERE rowid > ? AND rowid <= ? AND ${pointerFilter(caps)}`,
    );
    for (let lo = 0; lo < top; lo += SCAN_STEP) {
      for (const r of step.all(lo, lo + SCAN_STEP) as { content: unknown; api_content: unknown }[])
        for (const ref of archiveRefs(r.content, r.api_content)) referenced.add(ref);
      await breathe();
    }
    db.exec('COMMIT');
  } catch (err) {
    closeTransaction(db);
    throw err;
  }

  const done: string[] = [];
  const dirs = new Map<string, boolean>();
  for (const { key, ref } of rows) {
    const sub = ref.startsWith(`${PRUNED_DIR}/`) ? PRUNED_DIR : SPILLOVER_DIR;
    const name = sub === PRUNED_DIR ? ref.slice(PRUNED_DIR.length + 1) : ref;
    if (!ARCHIVE_NAME.test(name) || name === '.' || name === '..') continue;
    if (!referenced.has(`${sub}/${name}`)) {
      if (!dirs.has(sub)) dirs.set(sub, await realDir(profileDir, sub));
      if (dirs.get(sub)) {
        try {
          await unlink(join(profileDir, sub, name));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') continue;
        }
      }
    }
    if (key) done.push(key);
  }
  if (done.length === 0) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const part of chunks(done))
      db.prepare(`DELETE FROM state_meta WHERE key IN (${marks(part.length)})`).run(...part);
    db.exec('COMMIT');
  } catch (err) {
    closeTransaction(db);
    throw err;
  }
}

function closeTransaction(db: DatabaseSync): void {
  try {
    if (db.isTransaction) db.exec('ROLLBACK');
  } catch {
    // The connection's close rolls it back.
  }
}

/** The deletion work inside the write transaction; returns the archive pointers it couldn't record. */
async function deleteRows(
  db: DatabaseSync,
  caps: LegacyCaps,
  doomed: readonly string[],
  receipts: ReadonlyMap<string, LocalReceipt>,
  now: number,
): Promise<Set<string>> {
  const meta = hasColumn(caps, 'state_meta', 'key') && hasColumn(caps, 'state_meta', 'value');
  const parts = chunks(doomed);
  const doomedSet = new Set(doomed);
  const unrecorded = new Set<string>();

  // The archives the doomed messages point at, before their rows take the pointers away (`retire_spillover`).
  const textCols = hasColumn(caps, 'messages', 'api_content')
    ? 'content, api_content'
    : 'content, NULL AS api_content';
  for (const part of parts) {
    const rows = db
      .prepare(
        `SELECT ${textCols} FROM messages WHERE session_id IN (${marks(part.length)}) AND ${pointerFilter(caps)}`,
      )
      .all(...part) as { content: unknown; api_content: unknown }[];
    for (const r of rows)
      for (const ref of archiveRefs(r.content, r.api_content)) {
        if (meta) recordCandidate(db, `${SPILLOVER_RETIRED}${candidateOf(ref)}`, candidateOf(ref));
        else unrecorded.add(candidateOf(ref));
      }
    await breathe();
  }

  // The turn ledger: admissions (their input, their results' transcript copies) and worker runs with their receipts.
  if (hasColumn(caps, 'session_admissions', 'target_session_id')) {
    const detail =
      hasColumn(caps, 'session_admissions', 'admission_id') &&
      hasColumn(caps, 'session_admissions', 'payload_json');
    for (const part of parts) {
      if (detail && meta) {
        const rows = db
          .prepare(
            `SELECT admission_id, payload_json FROM session_admissions WHERE target_session_id IN (${marks(part.length)})`,
          )
          .all(...part) as { admission_id: unknown; payload_json: unknown }[];
        for (const row of rows) {
          let payload: unknown = null;
          try {
            payload = typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : null;
          } catch {
            payload = null;
          }
          for (const ref of admissionMedia(payload))
            recordCandidate(
              db,
              `${MEDIA_RETIRED}${createHash('sha256').update(ref.path, 'utf8').digest('hex')}`,
              ref,
            );
          db.prepare('DELETE FROM state_meta WHERE key = ?').run(
            `${ADMISSION_RESULT}${String(row.admission_id)}`,
          );
        }
      }
      db.prepare(`DELETE FROM session_admissions WHERE target_session_id IN (${marks(part.length)})`).run(
        ...part,
      );
    }
  }
  if (hasColumn(caps, 'worker_executions', 'session_id')) {
    for (const part of parts) {
      if (
        hasColumn(caps, 'worker_receipts', 'execution_id') &&
        hasColumn(caps, 'worker_executions', 'execution_id')
      )
        db.prepare(
          `DELETE FROM worker_receipts WHERE execution_id IN
             (SELECT execution_id FROM worker_executions WHERE session_id IN (${marks(part.length)}))`,
        ).run(...part);
      db.prepare(`DELETE FROM worker_executions WHERE session_id IN (${marks(part.length)})`).run(...part);
    }
  }

  if (meta) {
    // Mutation receipts keep their ids and digests but lose the text they copied (`retire_mutation_receipts`).
    const named = MUTATION_SESSION_PATHS.map(
      (p) => `json_extract(value, '${p}') IN (SELECT value FROM json_each($ids))`,
    ).join(' OR ');
    const update = db.prepare('UPDATE state_meta SET value = ? WHERE key = ?');
    for (const part of parts) {
      const rows = db
        .prepare(
          `SELECT key, value FROM state_meta WHERE key GLOB $glob AND CASE WHEN json_valid(value) THEN (${named}) END`,
        )
        .all({ glob: `${MUTATION}*`, ids: JSON.stringify(part) }) as { key: string; value: string }[];
      for (const { key, value } of rows) {
        let receipt: { result?: unknown };
        try {
          receipt = JSON.parse(value) as { result?: unknown };
        } catch {
          continue;
        }
        const result = receipt.result;
        if (!result || typeof result !== 'object' || Array.isArray(result)) continue;
        const r = result as Record<string, unknown>;
        if (!MUTATION_TEXT_FIELDS.some((f) => f in r)) continue;
        for (const f of MUTATION_TEXT_FIELDS) if (f in r) r[f] = null;
        update.run(JSON.stringify(receipt), key);
      }
    }
    // Routes and receipts that would lead back to a deleted id (`retire_routes`, `retire_local_receipts`).
    const drop = db.prepare('DELETE FROM state_meta WHERE key = ?');
    for (const sid of doomed) {
      drop.run(`${API_SETTINGS}${sid}`);
      drop.run(`${VIEWER_CLOSE}${sid}`);
      drop.run(`${API_BINDING}${sid}`);
    }
    for (const receipt of receipts.values())
      if (
        (receipt.owner !== null && doomedSet.has(receipt.owner)) ||
        (receipt.target !== null && doomedSet.has(receipt.target))
      )
        drop.run(receipt.key);
    for (const { key, value } of db
      .prepare('SELECT key, value FROM state_meta WHERE key GLOB ?')
      .all(`${API_DECLARED}*`) as { key: string; value: unknown }[])
      if (typeof value === 'string' && doomedSet.has(value)) drop.run(key);
    // The retired marker (only a store with Hermes's turn ledger reads it): a Hermes on this store never recreates or
    // admits work for the id again. An earlier marker is replaced as Hermes's `_mark_retired` does.
    if (caps.tables.has('session_admissions')) {
      const mark = db.prepare(
        `INSERT INTO state_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = CASE
           WHEN NOT json_valid(state_meta.value) THEN json_remove(excluded.value, '$.own')
           WHEN json_extract(state_meta.value, '$.own') IS NOT NULL
             OR json_extract(state_meta.value, '$.expires') THEN excluded.value
           ELSE json_remove(excluded.value, '$.own') END`,
      );
      for (const sid of doomed) mark.run(`${RETIRED}${sid}`, JSON.stringify({ retired_at: now, own: true }));
    }
  }
  if (hasColumn(caps, 'gateway_routing', 'entry_json'))
    for (const part of parts)
      db.prepare(
        `DELETE FROM gateway_routing WHERE json_valid(entry_json)
           AND json_extract(entry_json, '$.session_id') IN (SELECT value FROM json_each(?))`,
      ).run(JSON.stringify(part));
  // A lease or compression lock a turn left behind (no turn runs while the profile is locked).
  for (const [table, col] of [
    ['compression_locks', 'session_id'],
    ['session_turn_leases', 'conversation_id'],
  ] as const)
    if (hasColumn(caps, table, col))
      for (const part of parts)
        db.prepare(`DELETE FROM ${table} WHERE ${col} IN (${marks(part.length)})`).run(...part);
  await breathe();

  // The messages, a few hundred per statement: each fires the search index's triggers, which need the session row.
  for (const sid of doomed) {
    const step = db.prepare(
      `DELETE FROM messages WHERE rowid IN (SELECT rowid FROM messages WHERE session_id = ? LIMIT ${MESSAGE_STEP})`,
    );
    while (Number(step.run(sid).changes) > 0) await breathe();
  }

  for (const part of parts) {
    if (hasColumn(caps, 'sessions', 'parent_session_id'))
      // What stays (a branch, a reset, a tool session) becomes a conversation of its own.
      db.prepare(
        `UPDATE sessions SET parent_session_id = NULL WHERE parent_session_id IN (${marks(part.length)})`,
      ).run(...part);
    if (hasColumn(caps, 'session_model_usage', 'session_id'))
      db.prepare(`DELETE FROM session_model_usage WHERE session_id IN (${marks(part.length)})`).run(...part);
    db.prepare(`DELETE FROM sessions WHERE id IN (${marks(part.length)})`).run(...part);
    await breathe();
  }
  // Prompts nothing refers to any more (`_delete_unreferenced_system_prompts`); only where sessions say which they use.
  if (hasColumn(caps, 'system_prompts', 'hash') && hasColumn(caps, 'sessions', 'system_prompt_hash')) {
    const byTools = hasColumn(caps, 'sessions', 'tool_names')
      ? ' AND NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.tool_names = system_prompts.hash)'
      : '';
    db.exec(
      `DELETE FROM system_prompts WHERE NOT EXISTS
         (SELECT 1 FROM sessions WHERE sessions.system_prompt_hash = system_prompts.hash)${byTools}`,
    );
  }
  return unrecorded;
}

/**
 * Deletes the conversation `id` from a profile's Hermes store, with what goes with it. Call under the profile's lock.
 * Throws on anything but a busy store (the caller tries again later).
 */
export async function deleteLegacySession(
  profileDir: string,
  id: string,
  options: LegacyDeleteOptions = {},
): Promise<LegacyDeleteOutcome> {
  const path = await legacyStorePath(profileDir);
  if (path === 'link') return { kind: 'unsupported', why: 'its file is a link' };
  if (path === null) {
    await removeTranscriptFiles(profileDir, [id]);
    return { kind: 'gone' };
  }
  let db: DatabaseSync | null = null;
  try {
    db = openLegacyStore(path, 'write', options.busyMs);
    const inspected = inspectLegacyStore(db);
    if (inspected.kind === 'unsupported') return inspected;
    if (inspected.kind === 'empty') {
      await removeTranscriptFiles(profileDir, [id]);
      return { kind: 'gone' };
    }
    const { caps } = inspected;
    db.exec('BEGIN IMMEDIATE');
    const graph = await loadSessionGraph(db, caps);
    const receipts = loadLocalReceipts(db, caps);
    const doomed = sessionsToDelete(id, graph, receipts);
    if (!doomed.length) {
      db.exec('ROLLBACK');
      await removeTranscriptFiles(profileDir, [id]);
      return { kind: 'gone' };
    }
    // A surviving reset segment can still be listed under a missing creation row.
    if (!graph.has(id)) doomed.unshift(id);
    const now = options.now?.() ?? Date.now() / 1000;
    const unrecorded = await deleteRows(db, caps, doomed, receipts, now);
    db.exec('COMMIT');

    await removeTranscriptFiles(profileDir, doomed);
    try {
      await collectArchives(db, caps, profileDir, unrecorded);
    } catch (err) {
      // Recorded candidates wait for the next delete; the conversation is gone either way.
      options.log?.('warn', `hermes-home · tool output archives kept for now: ${(err as Error).message}`);
    }
    return { kind: 'deleted', removed: doomed };
  } catch (err) {
    if (isBusyError(err)) return { kind: 'busy' };
    throw err;
  } finally {
    if (db) closeLegacyStore(db);
  }
}
