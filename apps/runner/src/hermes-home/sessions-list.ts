/**
 * A profile's Hermes conversations (contracts 2.1 `sessions.list`, CT-1453; hermes-native.md HN-K09): what the server
 * prunes from (`sessions.delete` for the ones no thread names). Read from Hermes's store with Node's own SQLite
 * (`sessions-legacy.ts`), as Hermes 1.0.2 listed them for an editor (`whombat_hermes.sessions`: `list_sessions_rich`
 * over every source, archived and hidden ones too, then `acp_adapter.catalog`'s ids):
 *
 * - one entry per conversation: a top-level session, a branch or a reset; not an earlier reset segment of a local
 *   lineage, a compression continuation or a sub-agent run, which are part of their conversation;
 * - under the id an editor holds: the listed session's own, or its local lineage's creation id;
 * - its source as Hermes says it began (`created_source` when that names a surface, else `source`), and the latest
 *   activity over the session and the continuations that carry it on (never older than what Hermes reported, so a
 *   prune waits at least as long);
 * - least recently active first, at most `HERMES_SESSIONS_LIST_MAX` (`more`: the most recent were left out).
 *
 * A read: no profile lock and no pod quiesced, so a running turn neither waits for it nor makes it `busy`; the store is
 * opened read-only. A profile or store that doesn't exist has no conversations (nothing is made for a read); a store
 * this code doesn't know is refused rather than read wrong, so nothing is pruned from it.
 */
import { stat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import {
  HERMES_SESSIONS_LIST_MAX,
  type HermesHome,
  type HermesHomeResult,
  HermesSessionListing,
} from '@whombat/core';
import { type HermesHomeContext, HermesHomeError } from './context';
import {
  childrenOf,
  closeLegacyStore,
  continuationsOf,
  inspectLegacyStore,
  isBusyError,
  isListable,
  legacyStorePath,
  loadLocalReceipts,
  loadSessionGraph,
  openLegacyStore,
} from './sessions-legacy';

/** The id Whombat stores after `hermes:`; anything else isn't listed. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SOURCE_MAX = 40;
/** Labels that say where a row is routed or nothing at all, never where it began (`_NOT_A_SURFACE`). */
const NOT_A_SURFACE: ReadonlySet<string> = new Set(['', 'local', 'unknown']);
const ACP = 'acp';

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Where Hermes says a conversation began: its creating surface when it names one, else its source as stored. */
export function began(row: { createdSource: string; source: string }): string {
  const label = NOT_A_SURFACE.has(row.createdSource)
    ? row.source || row.createdSource || 'unknown'
    : row.createdSource;
  return label.slice(0, SOURCE_MAX);
}

/** `2026-10-25T09:58:16.123Z` (UTC, milliseconds, cut as Python's `datetime` cuts microseconds). */
export function iso(seconds: number): string {
  return new Date(Math.floor(Math.round(seconds * 1e6) / 1000)).toISOString();
}

interface Listed {
  id: string;
  source: string;
  at: number;
}

/** Every conversation in an open store, in the order the contract wants. */
async function listStore(db: DatabaseSync): Promise<Listed[]> {
  const inspected = inspectLegacyStore(db);
  if (inspected.kind === 'empty') return [];
  if (inspected.kind === 'unsupported')
    throw new HermesHomeError('failed', `Hermes’s session store can’t be read: ${inspected.why}.`);
  const { caps } = inspected;
  db.exec('BEGIN');
  const graph = await loadSessionGraph(db, caps, { withLastActive: true });
  const receipts = loadLocalReceipts(db, caps);
  db.exec('COMMIT');

  // Local lineages (`local_lineage_index`, `read_local_owners`): every segment is listed under its creation id, and a
  // lineage's earlier reset segments aren't listed at all.
  const owners = new Map<string, string>();
  const superseded = new Set<string>();
  for (const receipt of receipts.values()) {
    if (receipt.owner === null || receipt.lineage === null) continue;
    for (const physical of receipt.lineage) owners.set(physical, receipt.owner);
    if (receipt.lineage.length > 1 && receipt.wholeLineage) {
      const starts = receipt.lineage.filter(
        (_sid, i) => i === 0 || graph.get(receipt.lineage?.[i - 1] ?? '')?.endReason === 'session_reset',
      );
      for (const sid of starts.slice(0, -1)) superseded.add(sid);
    }
  }

  const children = childrenOf(graph);
  // Hermes's list order (newest start first) decides which source a conversation keeps when two segments disagree.
  const rows = [...graph.values()].sort((a, b) => {
    const sa = typeof a.startedAt === 'number' ? a.startedAt : 0;
    const sb = typeof b.startedAt === 'number' ? b.startedAt : 0;
    return sb - sa;
  });
  const found = new Map<string, { source: string; at: number }>();
  for (const row of rows) {
    if (!isListable(row, graph) || superseded.has(row.id)) continue;
    const id = owners.get(row.id) ?? row.id;
    let at: number | null = null;
    for (const sid of continuationsOf([row.id], graph, children)) {
      const t = graph.get(sid)?.lastActive;
      if (typeof t === 'number' && t > 0 && (at === null || t > at)) at = t;
    }
    if (!ID.test(id) || at === null) continue;
    let source = began(row);
    const held = found.get(id);
    if (held) {
      // A source other than an editor's wins (a prune then keeps the conversation).
      source = held.source !== ACP ? held.source : source;
      at = Math.max(at, held.at);
    }
    found.set(id, { source, at });
  }
  return [...found.entries()]
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * A home's conversations, least recently active first (at most `HERMES_SESSIONS_LIST_MAX`; `more` when the store has
 * more). An entry the contract can't carry is left out.
 */
export async function listSessions(
  ctx: HermesHomeContext,
  home: HermesHome,
): Promise<HermesHomeResult<'sessions.list'>> {
  const profile = ctx.profileDir(home);
  if (!(await isDir(profile))) return { sessions: [], more: false };
  const path = await legacyStorePath(profile);
  if (path === null) return { sessions: [], more: false };
  if (path === 'link')
    throw new HermesHomeError('failed', 'Hermes’s session store is a link; it isn’t read.');
  let db: DatabaseSync | null = null;
  let listed: Listed[];
  try {
    db = openLegacyStore(path, 'read');
    listed = await listStore(db);
  } catch (err) {
    // The server reports each failure once per profile and announces recovery.
    if (err instanceof HermesHomeError) throw err;
    if (isBusyError(err)) throw new HermesHomeError('busy', 'Hermes’s session store is busy.');
    throw new HermesHomeError('failed', 'Hermes’s session store couldn’t be read.');
  } finally {
    if (db) closeLegacyStore(db);
  }
  const sessions: HermesSessionListing[] = [];
  for (const entry of listed.slice(0, HERMES_SESSIONS_LIST_MAX)) {
    const parsed = HermesSessionListing.safeParse({
      id: entry.id,
      source: entry.source,
      lastActiveAt: iso(entry.at),
    });
    if (parsed.success) sessions.push(parsed.data);
  }
  return { sessions, more: listed.length > HERMES_SESSIONS_LIST_MAX };
}
