/**
 * Digger's `session_search` tool: searches and reads the person's past conversations across both
 * engines while both exist — Digger's own append-only JSONL session logs (via a small pluggable
 * `DiggerSessionReader` interface) and Hermes's `state.db` (strictly read-only through
 * `node:sqlite`, never writing and never holding locks across calls).
 *
 * Implements Hermes's five modes:
 * 1. Browse (no args): most recent sessions across both engines.
 * 2. Discover (`query`): full-text search deduped by session/lineage with adaptive detail.
 * 3. Search-in-session (`query` + `session_id`): matching messages inside one session/lineage.
 * 4. Read (`session_id` alone): whole transcript or head+tail with per-message caps.
 * 5. Scroll (`session_id` + `around_message_id`): +/- window around an anchor message.
 *
 * Strictly scoped to the person's own profile: outsider turns are refused, cross-profile lookups
 * are refused, hidden/outsider sources are filtered out everywhere, and derived outputs are
 * secret-redacted.
 */
import { isAbsolute, join } from 'node:path';
import { DIGGER_SESSION_PREFIX, formatDiggerSessionId, stripDiggerSessionPrefix } from '@whombat/core';
import { readForgottenHermesSessions } from '../session/forgotten-hermes.js';
import { makeToolResult } from './output';
import {
  ANSI_RE,
  buildSnippet,
  createJsonlDiggerSessionReader,
  DEFAULT_SQLITE_TIMEOUT_MS,
  type DiggerSessionReader,
  HermesSqliteSessionReader,
  inTimeWindow,
  isHiddenSession,
  orRelaxedQuery,
  parseSearchQuery,
  parseTimeBound,
  redactSessionText,
  redactValue,
  SAFE_BARE_ID_RE,
  type StoredSessionMessage,
  type StoredSessionMeta,
  scoreTextAgainstQuery,
} from './session-search-stores';
import type { DiggerTool } from './types';

export {
  createJsonlDiggerSessionReader,
  type DiggerSessionReader,
  HermesSqliteSessionReader,
  type JsonlDiggerSessionReaderOptions,
  type ParsedJsonlLine,
  redactSessionText,
  type StoredSessionMessage,
  type StoredSessionMeta,
} from './session-search-stores';

export const SESSION_SEARCH_TOOL_NAME = 'session_search';
export const HERMES_SESSION_PREFIX = 'hermes:';

const DEMOTED_SESSION_SOURCES = new Set(['cron', 'automation']);
const RECALL_TOOL_NAMES = new Set(['session_search', 'tool_search']);
const COMPACTION_PREFIXES = ['[CONTEXT COMPACTION', '[CONTEXT SUMMARY]:'] as const;
const FRESH_RESET_END_REASONS = new Set(['reset', 'new_session', 'idle', 'daily']);

const READ_HEAD = 20;
const READ_TAIL = 10;
const READ_MAX_CONTENT = 2000;
const SCROLL_TOOL_ROW_MAX = 1500;
const SCROLL_TEXT_MAX = 8000;
const DISCOVER_WINDOW = 5;
const DISCOVER_BOOKEND = 3;
const DISCOVER_BOOKEND_MAX = 1200;
const DISCOVER_MSG_MAX = 4000;
const TOOL_ARGS_PREVIEW = 200;
const ANCHOR_TOOL_ARGS_MAX = 2000;
const EXCLUDE_SESSION_IDS_CAP = 20;
const DISCOVER_SCAN_LIMIT = 300;

export interface SessionSearchToolOptions {
  /** Person's Hermes/Digger profile directory (`$HERMES_HOME`). */
  profileDir?: string;
  /** Pluggable reader over Digger's session logs (defaults to JSONL reader at `<profileDir>/digger/sessions`). */
  diggerReader?: DiggerSessionReader | null;
  /** Explicit path to Hermes's read-only SQLite store (defaults to `<profileDir>/state.db`). */
  hermesDbPath?: string | null;
  /** Current session id or getter (excluded from discovery unless messages were compacted out of live context). */
  currentSessionId?: string | null | (() => string | null);
  /** True when the turn belongs to an outsider: strictly refuses searching the person's sessions. */
  outside?: boolean;
  /** SQLite busy timeout in ms for read-only Hermes queries (default 250 ms). */
  sqliteTimeoutMs?: number;
  /** Clock override for deterministic relative time bounds in tests. */
  now?: () => Date;
}

function slimToolCalls(toolCalls: unknown, cap: number | null, redact: boolean): unknown {
  const base = redact ? redactValue(toolCalls) : toolCalls;
  if (!Array.isArray(base) || cap === null) return base;
  return base.map((call) => {
    if (typeof call !== 'object' || call === null || Array.isArray(call)) return call;
    const obj = call as Record<string, unknown>;
    const fn =
      typeof obj.function === 'object' && obj.function !== null && !Array.isArray(obj.function)
        ? (obj.function as Record<string, unknown>)
        : null;
    if (fn && fn.arguments !== undefined) {
      const rawArgs = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments);
      if (rawArgs.length > cap) {
        return { ...obj, function: { ...fn, arguments: `${rawArgs.slice(0, cap)}…` } };
      }
      return obj;
    }
    if (obj.input !== undefined) {
      const rawInput = typeof obj.input === 'string' ? obj.input : JSON.stringify(obj.input);
      if (rawInput.length > cap) {
        return { ...obj, input: `${rawInput.slice(0, cap)}…` };
      }
    }
    return obj;
  });
}

function formatTimestamp(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return 'unknown';
  try {
    return new Date(ts * 1000).toISOString();
  } catch {
    return String(ts);
  }
}

function isCompactionSummary(content: string): boolean {
  const trimmed = content.trimStart();
  return COMPACTION_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function isRecallOnlyMessage(msg: StoredSessionMessage): boolean {
  if (
    msg.role !== 'assistant' ||
    msg.content.trim() !== '' ||
    !Array.isArray(msg.toolCalls) ||
    !msg.toolCalls.length
  ) {
    return false;
  }
  return msg.toolCalls.every((call) => {
    if (typeof call !== 'object' || call === null) return false;
    const obj = call as Record<string, unknown>;
    const fn =
      typeof obj.function === 'object' && obj.function !== null
        ? (obj.function as Record<string, unknown>)
        : null;
    const name = typeof fn?.name === 'string' ? fn.name : typeof obj.name === 'string' ? obj.name : '';
    return RECALL_TOOL_NAMES.has(name);
  });
}

function shapeMessage(
  msg: StoredSessionMessage,
  options: {
    anchorId?: number | null;
    maxContentLen?: number | null;
    derived?: boolean;
    anchorArgsMax?: number | null;
  } = {},
): Record<string, unknown> {
  const derived = options.derived === true;
  let content = msg.content.replace(ANSI_RE, '');
  if (derived) content = redactSessionText(content);

  const isAnchor = options.anchorId !== undefined && options.anchorId !== null && msg.id === options.anchorId;
  const entry: Record<string, unknown> = {
    id: msg.id,
    role: msg.role,
    content,
    timestamp: msg.timestamp,
  };
  if (msg.toolName) entry.tool_name = msg.toolName;
  if (msg.toolCallId) entry.tool_call_id = msg.toolCallId;
  if (msg.toolCalls !== undefined) {
    const cap = isAnchor ? (options.anchorArgsMax ?? ANCHOR_TOOL_ARGS_MAX) : TOOL_ARGS_PREVIEW;
    entry.tool_calls = slimToolCalls(msg.toolCalls, cap, derived);
  }
  if (isAnchor) entry.anchor = true;
  if (options.maxContentLen && content.length > options.maxContentLen) {
    entry.content = `${content.slice(0, options.maxContentLen)}…`;
    entry.content_truncated = true;
    entry.original_content_chars = content.length;
  }
  return entry;
}

/* Unified cross-engine session_search implementation -------------------------------------------------------------- */

interface UnifiedHit {
  engine: 'digger' | 'hermes';
  sessionId: string;
  lineageRoot: string;
  messageId: number;
  role: string;
  timestamp: number;
  source: string;
  model: string | null;
  sessionStarted: number;
  score: number;
  snippet: string;
  meta: StoredSessionMeta;
  compacted?: boolean;
}

function clampInt(raw: unknown, fallback: number, lo: number, hi: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(lo, Math.min(hi, Math.trunc(raw)));
}

function normalizeExcludeIds(raw: unknown): string[] {
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
    if (out.length >= EXCLUDE_SESSION_IDS_CAP) break;
  }
  return out;
}

function searchError(message: string, error: 'error' | 'denied' | 'cancelled' = 'error') {
  const payload = { success: false, error: message };
  return makeToolResult({
    ok: false,
    output: JSON.stringify(payload),
    error,
    structured: payload,
  });
}

function searchOk(payload: Record<string, unknown>) {
  const body = { success: true, ...payload };
  return makeToolResult({
    ok: true,
    output: JSON.stringify(body),
    structured: body,
  });
}

/** Validates a requested session_id and splits optional `digger:`/`hermes:` engine prefix. */
function parseRequestedSessionId(
  raw: string,
):
  | { ok: true; engineHint: 'digger' | 'hermes' | null; lookupId: string; rawId: string }
  | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: 'session_id must not be empty.' };
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.includes('\0')) {
    return {
      ok: false,
      message:
        'Cross-profile or path-like session ids are not allowed; only this person’s own sessions may be searched.',
    };
  }
  if (trimmed.startsWith(DIGGER_SESSION_PREFIX)) {
    const bare = stripDiggerSessionPrefix(trimmed);
    if (!SAFE_BARE_ID_RE.test(bare)) return { ok: false, message: `Invalid session_id: ${trimmed}` };
    return { ok: true, engineHint: 'digger', lookupId: formatDiggerSessionId(bare), rawId: trimmed };
  }
  if (trimmed.startsWith(HERMES_SESSION_PREFIX)) {
    const bare = trimmed.slice(HERMES_SESSION_PREFIX.length);
    if (!SAFE_BARE_ID_RE.test(bare)) return { ok: false, message: `Invalid session_id: ${trimmed}` };
    return { ok: true, engineHint: 'hermes', lookupId: bare, rawId: trimmed };
  }
  if (!SAFE_BARE_ID_RE.test(trimmed)) return { ok: false, message: `Invalid session_id: ${trimmed}` };
  return { ok: true, engineHint: null, lookupId: trimmed, rawId: trimmed };
}

function sessionMetaBlock(meta: StoredSessionMeta): Record<string, unknown> {
  return {
    engine: meta.engine,
    when: formatTimestamp(meta.startedAt),
    source: meta.source,
    model: meta.model ?? 'unknown',
    title: meta.title ? redactSessionText(meta.title) : null,
  };
}

function buildAnchoredHydration(
  meta: StoredSessionMeta,
  messages: readonly StoredSessionMessage[],
  anchorId: number,
  options: {
    lineageRoot: string;
    matchedRole: string;
    detail: 'full' | 'compact';
    positiveTerms: readonly string[];
    snippetOverride?: string;
  },
): Record<string, unknown> {
  const anchorIdx = messages.findIndex((m) => m.id === anchorId);
  const idx = anchorIdx >= 0 ? anchorIdx : 0;
  const start = Math.max(0, idx - DISCOVER_WINDOW);
  const end = Math.min(messages.length, idx + DISCOVER_WINDOW + 1);
  const windowRows = messages.slice(start, end);
  const anchorRow = messages[idx];
  const full = options.detail === 'full';

  const bookendStart = full
    ? messages
        .slice(0, Math.min(DISCOVER_BOOKEND, start))
        .filter((m) => !isCompactionSummary(m.content))
        .map((m) => shapeMessage(m, { maxContentLen: DISCOVER_BOOKEND_MAX, derived: true }))
    : [];
  const bookendEnd = full
    ? messages
        .slice(Math.max(end, messages.length - DISCOVER_BOOKEND))
        .filter((m) => !isCompactionSummary(m.content))
        .map((m) => shapeMessage(m, { maxContentLen: DISCOVER_BOOKEND_MAX, derived: true }))
    : [];

  const shapedWindow = (full ? windowRows : anchorRow ? [anchorRow] : []).map((m) =>
    shapeMessage(m, { anchorId, maxContentLen: DISCOVER_MSG_MAX, derived: true }),
  );

  const snippet =
    options.snippetOverride ??
    (anchorRow
      ? buildSnippet(
          anchorRow.content || (anchorRow.toolCalls ? JSON.stringify(anchorRow.toolCalls) : ''),
          options.positiveTerms,
        )
      : '');

  const entry: Record<string, unknown> = {
    session_id: meta.id,
    engine: meta.engine,
    when: formatTimestamp(meta.startedAt),
    source: meta.source,
    model: meta.model ?? 'unknown',
    title: meta.title ? redactSessionText(meta.title) : null,
    matched_role: options.matchedRole,
    match_message_id: anchorRow?.id ?? anchorId,
    snippet,
    bookend_start: bookendStart,
    messages: shapedWindow,
    bookend_end: bookendEnd,
    messages_before: start,
    messages_after: Math.max(0, messages.length - end),
    detail: options.detail,
  };
  if (options.lineageRoot && options.lineageRoot !== meta.id) {
    entry.parent_session_id = options.lineageRoot;
  }
  return entry;
}

/** Creates Digger's `session_search` tool searching both Digger JSONL and read-only Hermes SQLite stores. */
export function createSessionSearchTool(options: SessionSearchToolOptions = {}): DiggerTool {
  const resolveStores = async (envProfile?: string) => {
    const profileDir = options.profileDir ?? (envProfile && isAbsolute(envProfile) ? envProfile : undefined);
    const diggerReader =
      options.diggerReader !== undefined
        ? options.diggerReader
        : profileDir
          ? createJsonlDiggerSessionReader(join(profileDir, 'digger', 'sessions'))
          : null;
    const hermesDbPath =
      options.hermesDbPath !== undefined
        ? options.hermesDbPath
        : profileDir
          ? join(profileDir, 'state.db')
          : null;
    // Hermes conversations deleted while no Hermes here could take them out of its store stay out; a list that can't
    // be read leaves all of Hermes's history out rather than show one of them.
    const forgotten = profileDir ? await readForgottenHermesSessions(profileDir) : new Set<string>();
    const hermesReader =
      hermesDbPath && forgotten !== 'unreadable'
        ? new HermesSqliteSessionReader(hermesDbPath, {
            timeoutMs: options.sqliteTimeoutMs ?? DEFAULT_SQLITE_TIMEOUT_MS,
            forgotten,
          })
        : null;
    return { diggerReader, hermesReader };
  };

  return {
    name: SESSION_SEARCH_TOOL_NAME,
    description:
      'Search or read past conversations across Digger and Hermes session history, or scroll inside one. ' +
      'Five shapes, picked by args: `query` = discovery (top-N matching sessions, top result fully hydrated); ' +
      '`session_id` + `around_message_id` = scroll (window of messages around an anchor); ' +
      '`query` + `session_id` = search inside that session (matching messages with ids to scroll around); ' +
      '`session_id` alone = read a session; no args = browse recent sessions. ' +
      'Results are actual stored messages, scoped strictly to this person’s own sessions.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Search query (keywords, quoted phrases, boolean AND/OR/NOT, prefix `word*`). Omit to browse recent sessions.',
        },
        limit: {
          type: 'integer',
          description: 'Max sessions or hits to return (discovery default 3, browse default 10, max 10).',
          minimum: 1,
          maximum: 10,
        },
        sort: {
          type: 'string',
          enum: ['newest', 'oldest'],
          description: "Optional temporal sort: omit for relevance, 'newest', or 'oldest'.",
        },
        detail: {
          type: 'string',
          enum: ['adaptive', 'full'],
          description: "'adaptive' (default) hydrates only the top hit in full; 'full' hydrates all hits.",
          default: 'adaptive',
        },
        after: {
          type: 'string',
          description:
            'Inclusive lower bound on session start time (ISO date/datetime or relative 7d, 24h, 2w).',
        },
        before: {
          type: 'string',
          description:
            'Exclusive upper bound on session start time (ISO date/datetime or relative 7d, 24h, 2w).',
        },
        exclude_session_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Session ids already inspected in this task (capped at 20).',
        },
        session_id: {
          type: 'string',
          description: 'Session id to read, scroll, or search inside.',
        },
        around_message_id: {
          type: 'integer',
          description: 'Anchor message id for scroll mode.',
        },
        window: {
          type: 'integer',
          description: 'Messages to return on each side of around_message_id (clamped 1..20, default 5).',
          default: 5,
        },
        role_filter: {
          type: 'string',
          description:
            "Optional comma-separated roles (defaults to 'user,assistant'; pass 'user,assistant,tool' to include tool output).",
        },
        profile: {
          type: 'string',
          description:
            'Not permitted for cross-profile reads; only this person’s own profile may be searched.',
        },
      },
      required: [],
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return searchError('Search cancelled.', 'cancelled');
      }
      if (options.outside) {
        return searchError(
          'Session search is not available for outsiders’ turns; the owner’s past sessions are private.',
          'denied',
        );
      }

      const args =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {};

      // Strictly refuse cross-profile probes (e.g. `profile: "_feedback"` or another profile).
      if (typeof args.profile === 'string' && args.profile.trim()) {
        return searchError(
          'This turn may only search this person’s own sessions; reading another profile is not allowed.',
          'denied',
        );
      }

      const { diggerReader, hermesReader } = await resolveStores(ctx.hermesHome ?? ctx.env?.HERMES_HOME);
      const nowMs = (options.now ?? ctx.now ?? (() => new Date()))().getTime();
      const resolvedCurrent =
        typeof options.currentSessionId === 'function'
          ? options.currentSessionId()
          : options.currentSessionId;
      const currentSessionId = resolvedCurrent ?? ctx.turnSession ?? null;

      const rawSessionId = typeof args.session_id === 'string' ? args.session_id.trim() : '';
      const rawQuery = typeof args.query === 'string' ? args.query.trim() : '';
      const hasAround = args.around_message_id !== undefined && args.around_message_id !== null;

      const loadSessionById = async (
        idStr: string,
      ): Promise<
        | { ok: true; meta: StoredSessionMeta; messages: readonly StoredSessionMessage[] }
        | { ok: false; message: string; denied?: boolean }
      > => {
        const parsedId = parseRequestedSessionId(idStr);
        if (!parsedId.ok) return { ok: false, message: parsedId.message, denied: true };

        if (parsedId.engineHint === 'digger' || parsedId.engineHint === null) {
          if (diggerReader) {
            const meta = await diggerReader.getSession(parsedId.lookupId);
            if (meta && !isHiddenSession(meta)) {
              const messages = await diggerReader.readMessages(meta.id);
              return { ok: true, meta, messages };
            }
          }
          if (parsedId.engineHint === 'digger') {
            return { ok: false, message: `session_id not found in this profile: ${parsedId.rawId}` };
          }
        }

        if (hermesReader) {
          const { meta, busy } = await hermesReader.getSession(parsedId.lookupId);
          if (busy) return { ok: false, message: 'Hermes’s session store is busy; try again shortly.' };
          if (meta && !isHiddenSession(meta)) {
            const { messages, busy: msgBusy } = await hermesReader.readMessages(meta.id);
            if (msgBusy) return { ok: false, message: 'Hermes’s session store is busy; try again shortly.' };
            return { ok: true, meta, messages };
          }
        }
        return { ok: false, message: `session_id not found in this profile: ${parsedId.rawId}` };
      };

      const isCurrentSessionMatch = (sid: string): boolean => {
        if (!currentSessionId) return false;
        return (
          sid === currentSessionId ||
          stripDiggerSessionPrefix(sid) === stripDiggerSessionPrefix(currentSessionId)
        );
      };

      // Mode 1: SCROLL (`session_id` + `around_message_id`)
      if (rawSessionId && hasAround) {
        const aroundRaw = Number(args.around_message_id);
        if (!Number.isInteger(aroundRaw)) {
          return searchError('scroll requires integer around_message_id.');
        }
        const windowSize = clampInt(args.window, 5, 1, 20);
        const loaded = await loadSessionById(rawSessionId);
        if (!loaded.ok) return searchError(loaded.message, loaded.denied ? 'denied' : 'error');

        let { meta, messages } = loaded;
        let anchorId = aroundRaw;
        let warning: string | undefined;

        let idx = messages.findIndex((m) => m.id === anchorId);
        // Lineage rebind for Hermes sessions when anchor lives in a descendant session.
        if (idx === -1 && meta.engine === 'hermes' && hermesReader) {
          const owner = await hermesReader.getMessageOwner(anchorId);
          if (owner && owner.sessionId !== meta.id) {
            const lineage = await hermesReader.lineageIds(meta.id);
            if (lineage.includes(owner.sessionId)) {
              const rebound = await loadSessionById(owner.sessionId);
              if (rebound.ok) {
                warning = `around_message_id ${anchorId} lives in ${owner.sessionId} (in the same lineage as ${meta.id}); rebound transparently.`;
                meta = rebound.meta;
                messages = rebound.messages;
                idx = messages.findIndex((m) => m.id === anchorId);
              }
            }
          }
        }

        // Snap to nearest message id when the model guessed an intermediate id.
        if (idx === -1 && messages.length > 0) {
          const nextIdx = messages.findIndex((m) => m.id > anchorId);
          idx = nextIdx >= 0 ? nextIdx : messages.length - 1;
          const snappedId = (messages[idx] as StoredSessionMessage).id;
          warning = `around_message_id ${anchorId} is not in ${meta.id}; scrolled to nearest message ${snappedId}.`;
          anchorId = snappedId;
        }

        if (idx === -1) {
          return searchError(`around_message_id ${aroundRaw} not found in session_id ${meta.id}.`);
        }

        const anchorMsg = messages[idx] as StoredSessionMessage;
        if (isCurrentSessionMatch(meta.id) && !anchorMsg.compacted) {
          return searchError(
            'scroll rejected: anchor lives in the current session’s live context (already in your active context).',
          );
        }

        const start = Math.max(0, idx - windowSize);
        const end = Math.min(messages.length, idx + windowSize + 1);
        const slice = messages.slice(start, end);
        return searchOk({
          mode: 'scroll',
          session_id: meta.id,
          engine: meta.engine,
          around_message_id: anchorId,
          session_meta: sessionMetaBlock(meta),
          window: windowSize,
          messages: slice.map((m) =>
            shapeMessage(m, {
              anchorId,
              anchorArgsMax: null,
              maxContentLen:
                m.id === anchorId ? null : m.role === 'tool' ? SCROLL_TOOL_ROW_MAX : SCROLL_TEXT_MAX,
              derived: false,
            }),
          ),
          messages_before: start,
          messages_after: Math.max(0, messages.length - end),
          hint: 'Scroll forward: re-call with around_message_id = the LAST message id; backward: the FIRST message id.',
          ...(warning ? { warning } : {}),
        });
      }

      // Mode 2: READ (`session_id` alone)
      if (rawSessionId && !rawQuery) {
        const loaded = await loadSessionById(rawSessionId);
        if (!loaded.ok) return searchError(loaded.message, loaded.denied ? 'denied' : 'error');

        const { meta, messages } = loaded;
        const shaped = messages.map((m) =>
          shapeMessage(m, { maxContentLen: READ_MAX_CONTENT, derived: false }),
        );
        const total = shaped.length;
        const truncated = total > READ_HEAD + READ_TAIL;
        const shown = truncated
          ? [...shaped.slice(0, READ_HEAD), ...shaped.slice(total - READ_TAIL)]
          : shaped;

        return searchOk({
          mode: 'read',
          session_id: meta.id,
          engine: meta.engine,
          session_meta: sessionMetaBlock(meta),
          message_count: total,
          truncated,
          messages: shown,
          ...(truncated
            ? {
                message: `Session has ${total} messages; showing first ${READ_HEAD} + last ${READ_TAIL}. Pass around_message_id (any id above) to scroll the middle.`,
              }
            : {}),
        });
      }

      // Mode 3: BROWSE (no `query`, no `session_id`)
      if (!rawQuery) {
        let browseAfterTs: number | null;
        let browseBeforeTs: number | null;
        try {
          browseAfterTs = parseTimeBound(args.after, nowMs);
          browseBeforeTs = parseTimeBound(args.before, nowMs);
        } catch (err) {
          return searchError(err instanceof Error ? err.message : String(err));
        }
        const limit = clampInt(args.limit, 10, 1, 10);
        const diggerSessions = diggerReader ? [...(await diggerReader.listSessions())] : [];
        const hermesRes = hermesReader
          ? await hermesReader.listRecent(limit + 30)
          : { sessions: [] as StoredSessionMeta[], busy: false };

        const hiddenIds = new Set<string>();
        if (currentSessionId) {
          hiddenIds.add(currentSessionId);
          hiddenIds.add(stripDiggerSessionPrefix(currentSessionId));
          if (hermesReader && !currentSessionId.startsWith(DIGGER_SESSION_PREFIX)) {
            const { rootId, hasCompression } = await hermesReader.resolveLineageRoot(currentSessionId);
            if (hasCompression && rootId) hiddenIds.add(rootId);
          }
        }

        const combined = [...diggerSessions, ...hermesRes.sessions]
          .filter(
            (s) =>
              !isHiddenSession(s) &&
              !hiddenIds.has(s.id) &&
              !hiddenIds.has(stripDiggerSessionPrefix(s.id)) &&
              inTimeWindow(s.startedAt, browseAfterTs, browseBeforeTs),
          )
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt || b.startedAt - a.startedAt)
          .slice(0, limit);

        const results = combined.map((s) => ({
          session_id: s.id,
          engine: s.engine,
          title: s.title ? redactSessionText(s.title) : null,
          source: s.source,
          model: s.model ?? 'unknown',
          started_at: s.startedAt,
          last_active: s.lastActiveAt,
          when: formatTimestamp(s.startedAt),
          message_count: s.messageCount,
          preview: s.preview ?? '',
        }));

        return searchOk({
          mode: 'browse',
          results,
          count: results.length,
          message: `Showing ${results.length} most recent sessions. Pass query= to search, or session_id+around_message_id to scroll.`,
          ...(hermesRes.busy
            ? { warning: 'Hermes’s session store was busy; showing available sessions.' }
            : {}),
        });
      }

      // Parse shared query parameters for Search-in-session and Discover modes.
      const limit = clampInt(args.limit, 3, 1, 10);
      const sortRaw = typeof args.sort === 'string' ? args.sort.trim().toLowerCase() : '';
      const sort: 'newest' | 'oldest' | null = sortRaw === 'newest' || sortRaw === 'oldest' ? sortRaw : null;
      const detail: 'adaptive' | 'full' =
        typeof args.detail === 'string' && args.detail.trim().toLowerCase() === 'full' ? 'full' : 'adaptive';
      const roles =
        typeof args.role_filter === 'string'
          ? args.role_filter
              .split(',')
              .map((r) => r.trim())
              .filter(Boolean)
          : ['user', 'assistant'];
      const effectiveRoles = roles.length > 0 ? roles : ['user', 'assistant'];

      let afterTs: number | null;
      let beforeTs: number | null;
      try {
        afterTs = parseTimeBound(args.after, nowMs);
        beforeTs = parseTimeBound(args.before, nowMs);
      } catch (err) {
        return searchError(err instanceof Error ? err.message : String(err));
      }

      // Mode 4: SEARCH-IN-SESSION (`query` + `session_id`)
      if (rawSessionId) {
        const loaded = await loadSessionById(rawSessionId);
        if (!loaded.ok) return searchError(loaded.message, loaded.denied ? 'denied' : 'error');

        const parsedQuery = parseSearchQuery(rawQuery);
        if (parsedQuery.clauses.length === 0) {
          return searchError('query must contain at least one search term.');
        }

        const roleSet = new Set(effectiveRoles);
        const scopeSessions: { meta: StoredSessionMeta; messages: readonly StoredSessionMessage[] }[] = [
          loaded,
        ];
        if (loaded.meta.engine === 'hermes' && hermesReader) {
          const ids = await hermesReader.lineageIds(loaded.meta.id);
          for (const sid of ids) {
            if (sid === loaded.meta.id) continue;
            const other = await loadSessionById(sid);
            if (other.ok) scopeSessions.push(other);
          }
        }

        const matches: {
          meta: StoredSessionMeta;
          messages: readonly StoredSessionMessage[];
          msg: StoredSessionMessage;
          score: number;
        }[] = [];
        let liveSkipped = 0;

        for (const item of scopeSessions) {
          if (!inTimeWindow(item.meta.startedAt, afterTs, beforeTs)) continue;
          const isCurrent = isCurrentSessionMatch(item.meta.id);
          for (const msg of item.messages) {
            if (!roleSet.has(msg.role)) continue;
            const haystack = `${msg.content}\n${msg.toolName ?? ''}\n${msg.toolCalls ? JSON.stringify(msg.toolCalls) : ''}`;
            const score = scoreTextAgainstQuery(parsedQuery, haystack);
            if (score <= 0) continue;
            if (isCurrent && !msg.compacted) {
              liveSkipped += 1;
              continue;
            }
            matches.push({ meta: item.meta, messages: item.messages, msg, score });
          }
        }

        matches.sort((a, b) => {
          if (sort === 'newest') return b.msg.timestamp - a.msg.timestamp || b.msg.id - a.msg.id;
          if (sort === 'oldest') return a.msg.timestamp - b.msg.timestamp || a.msg.id - b.msg.id;
          return b.score - a.score || b.msg.timestamp - a.msg.timestamp;
        });

        const topMatches = matches.slice(0, limit);
        const results = topMatches.map((m, index) =>
          buildAnchoredHydration(m.meta, m.messages, m.msg.id, {
            lineageRoot: loaded.meta.id,
            matchedRole: m.msg.role,
            detail: detail === 'full' || index === 0 ? 'full' : 'compact',
            positiveTerms: parsedQuery.positiveTerms,
          }),
        );

        return searchOk({
          mode: 'discover',
          session_id: loaded.meta.id,
          engine: loaded.meta.engine,
          query: rawQuery,
          detail,
          results,
          count: results.length,
          ...(results.length === 0
            ? {
                message: liveSkipped
                  ? 'Matches exist only in your active context; nothing earlier in this session matched.'
                  : 'No matching messages in this session. Queries AND all terms by default — broaden with OR (`alpha OR beta`) or prefix-match with `deploy*`.',
              }
            : {}),
        });
      }

      // Mode 5: DISCOVER (`query` across both engines)
      const excludeIds = normalizeExcludeIds(args.exclude_session_ids);
      const excludedRoots = new Set<string>(excludeIds);
      for (const sid of excludeIds) {
        excludedRoots.add(stripDiggerSessionPrefix(sid));
        if (hermesReader && !sid.startsWith(DIGGER_SESSION_PREFIX)) {
          const { rootId } = await hermesReader.resolveLineageRoot(sid);
          if (rootId) excludedRoots.add(rootId);
        }
      }

      const currentHermesRoot =
        currentSessionId && hermesReader && !currentSessionId.startsWith(DIGGER_SESSION_PREFIX)
          ? (await hermesReader.resolveLineageRoot(currentSessionId)).rootId
          : null;

      const runDiscover = async (
        queryText: string,
        relaxedFrom?: string,
      ): Promise<ReturnType<typeof searchOk>> => {
        const parsedQuery = parseSearchQuery(queryText);
        if (parsedQuery.clauses.length === 0) {
          return searchError('query must contain at least one search term.');
        }

        const hits: UnifiedHit[] = [];
        const messageCache = new Map<string, readonly StoredSessionMessage[]>();
        const metaCache = new Map<string, StoredSessionMeta>();
        const roleSet = new Set(effectiveRoles);
        const titleQuery = queryText.replace(/^[`'"]+|[`'"]+$/g, '').trim();
        let hermesBusy = false;

        // 1. Search Digger JSONL sessions.
        if (diggerReader) {
          const diggerSessions = await diggerReader.listSessions();
          for (const meta of diggerSessions) {
            if (isHiddenSession(meta)) continue;
            if (!inTimeWindow(meta.startedAt, afterTs, beforeTs)) continue;
            if (excludedRoots.has(meta.id) || excludedRoots.has(stripDiggerSessionPrefix(meta.id))) continue;
            metaCache.set(meta.id, meta);

            const messages = await diggerReader.readMessages(meta.id);
            messageCache.set(meta.id, messages);

            const isCurrent = isCurrentSessionMatch(meta.id);
            // Title match boost
            if (meta.title && titleQuery && meta.title.trim().toLowerCase() === titleQuery.toLowerCase()) {
              const firstMsg = messages[0];
              if (!isCurrent) {
                hits.push({
                  engine: 'digger',
                  sessionId: meta.id,
                  lineageRoot: meta.id,
                  messageId: firstMsg?.id ?? 1,
                  role: 'session_title',
                  timestamp: meta.startedAt,
                  source: meta.source,
                  model: meta.model,
                  sessionStarted: meta.startedAt,
                  score: 1000,
                  snippet: `Session title matched: ${redactSessionText(meta.title)}`,
                  meta,
                });
              }
            }

            for (const msg of messages) {
              if (!roleSet.has(msg.role)) continue;
              if (isCurrent && !msg.compacted) continue;
              if (isRecallOnlyMessage(msg)) continue;
              const haystack = `${msg.content}\n${msg.toolName ?? ''}\n${msg.toolCalls ? JSON.stringify(msg.toolCalls) : ''}`;
              const score = scoreTextAgainstQuery(parsedQuery, haystack);
              if (score <= 0) continue;
              hits.push({
                engine: 'digger',
                sessionId: meta.id,
                lineageRoot: meta.id,
                messageId: msg.id,
                role: msg.role,
                timestamp: msg.timestamp,
                source: meta.source,
                model: meta.model,
                sessionStarted: meta.startedAt,
                score,
                snippet: buildSnippet(
                  msg.content || JSON.stringify(msg.toolCalls ?? ''),
                  parsedQuery.positiveTerms,
                ),
                meta,
                compacted: msg.compacted === true,
              });
            }
          }
        }

        // 2. Search Hermes SQLite sessions (read-only).
        if (hermesReader) {
          if (titleQuery) {
            const titleMeta = await hermesReader.findByTitle(titleQuery);
            if (
              titleMeta &&
              !isHiddenSession(titleMeta) &&
              inTimeWindow(titleMeta.startedAt, afterTs, beforeTs)
            ) {
              const { rootId } = await hermesReader.resolveLineageRoot(titleMeta.id);
              const leftLive =
                titleMeta.endReason === 'compression' ||
                (titleMeta.endReason !== null &&
                  titleMeta.endReason !== undefined &&
                  FRESH_RESET_END_REASONS.has(titleMeta.endReason));
              const skipCurrent =
                isCurrentSessionMatch(titleMeta.id) ||
                (currentHermesRoot !== null && rootId === currentHermesRoot && !leftLive);
              if (!skipCurrent && !excludedRoots.has(titleMeta.id) && !excludedRoots.has(rootId)) {
                metaCache.set(titleMeta.id, titleMeta);
                hits.push({
                  engine: 'hermes',
                  sessionId: titleMeta.id,
                  lineageRoot: rootId,
                  messageId: 0,
                  role: 'session_title',
                  timestamp: titleMeta.startedAt,
                  source: titleMeta.source,
                  model: titleMeta.model,
                  sessionStarted: titleMeta.startedAt,
                  score: 1000,
                  snippet: `Session title matched: ${redactSessionText(titleMeta.title)}`,
                  meta: titleMeta,
                });
              }
            }
          }

          const hermesSearch = await hermesReader.searchMessages({
            query: queryText,
            roles: effectiveRoles,
            limit: DISCOVER_SCAN_LIMIT,
            sort,
            afterTs,
            beforeTs,
          });
          hermesBusy = hermesSearch.busy;

          const lineageCache = new Map<string, string>();
          for (const h of hermesSearch.hits) {
            let meta = metaCache.get(h.sessionId) ?? null;
            if (!meta) {
              const fetched = await hermesReader.getSession(h.sessionId);
              if (!fetched.meta || isHiddenSession(fetched.meta)) continue;
              meta = fetched.meta;
              metaCache.set(h.sessionId, meta);
            }
            let rootId = lineageCache.get(h.sessionId);
            if (!rootId) {
              rootId = (await hermesReader.resolveLineageRoot(h.sessionId)).rootId;
              lineageCache.set(h.sessionId, rootId);
            }
            if (excludedRoots.has(h.sessionId) || excludedRoots.has(rootId)) continue;

            const owner = await hermesReader.getMessageOwner(h.messageId);
            const compacted = owner?.compacted === true;
            const leftLive =
              meta.endReason === 'compression' ||
              (meta.endReason !== null &&
                meta.endReason !== undefined &&
                FRESH_RESET_END_REASONS.has(meta.endReason));

            if (isCurrentSessionMatch(h.sessionId) && !compacted) continue;
            if (currentHermesRoot !== null && rootId === currentHermesRoot && !leftLive && !compacted)
              continue;

            hits.push({
              engine: 'hermes',
              sessionId: h.sessionId,
              lineageRoot: rootId,
              messageId: h.messageId,
              role: h.role,
              timestamp: h.timestamp,
              source: meta.source,
              model: meta.model,
              sessionStarted: meta.startedAt,
              score: h.rank,
              snippet: h.snippet,
              meta,
              compacted,
            });
          }
        }

        // Demote cron/automation below interactive sessions, then rank by sort/relevance.
        hits.sort((a, b) => {
          const aDemoted = DEMOTED_SESSION_SOURCES.has(a.source.toLowerCase()) ? 1 : 0;
          const bDemoted = DEMOTED_SESSION_SOURCES.has(b.source.toLowerCase()) ? 1 : 0;
          if (aDemoted !== bDemoted) return aDemoted - bDemoted;
          if (sort === 'newest') return b.timestamp - a.timestamp || b.score - a.score;
          if (sort === 'oldest') return a.timestamp - b.timestamp || b.score - a.score;
          return b.score - a.score || b.timestamp - a.timestamp;
        });

        // Dedupe by lineage root up to `limit`, skipping search-echo rows.
        const picked: UnifiedHit[] = [];
        const seenLineages = new Set<string>();
        for (const hit of hits) {
          if (picked.length >= limit) break;
          const lineageKey = `${hit.engine}:${hit.lineageRoot}`;
          if (seenLineages.has(lineageKey)) continue;

          let messages = messageCache.get(hit.sessionId);
          if (!messages) {
            if (hit.engine === 'digger' && diggerReader) {
              messages = await diggerReader.readMessages(hit.sessionId);
            } else if (hit.engine === 'hermes' && hermesReader) {
              messages = (await hermesReader.readMessages(hit.sessionId)).messages;
            } else {
              messages = [];
            }
            messageCache.set(hit.sessionId, messages);
          }

          const anchor = messages.find((m) => m.id === hit.messageId);
          if (anchor && isRecallOnlyMessage(anchor)) continue;

          seenLineages.add(lineageKey);
          picked.push(hit);
        }

        // One-shot OR relaxation when strict AND produced zero results (e.g. only current session matched all terms).
        if (picked.length === 0 && relaxedFrom === undefined) {
          const relaxed = orRelaxedQuery(queryText);
          if (relaxed) {
            return runDiscover(relaxed, queryText);
          }
        }

        if (picked.length === 0) {
          return searchOk({
            mode: 'discover',
            query: queryText,
            detail,
            results: [],
            count: 0,
            message:
              'No matching sessions found. Search ANDs all terms by default — broaden with OR (`alpha OR beta`), exact-match with quoted phrases, exclude with NOT, or prefix-match with `deploy*`.',
            ...(relaxedFrom !== undefined ? { relaxed_from: relaxedFrom } : {}),
            ...(hermesBusy ? { warning: 'Hermes’s session store was busy during this search.' } : {}),
          });
        }

        const results = picked.map((hit, index) => {
          const messages = messageCache.get(hit.sessionId) ?? [];
          const anchorId = hit.role === 'session_title' ? (messages[0]?.id ?? 0) : hit.messageId;
          return buildAnchoredHydration(hit.meta, messages, anchorId, {
            lineageRoot: hit.lineageRoot,
            matchedRole: hit.role,
            detail: detail === 'full' || index === 0 ? 'full' : 'compact',
            positiveTerms: parsedQuery.positiveTerms,
            ...(hit.role === 'session_title' ? { snippetOverride: hit.snippet } : {}),
          });
        });

        return searchOk({
          mode: 'discover',
          query: queryText,
          detail,
          results,
          count: results.length,
          sessions_searched: seenLineages.size,
          ...(relaxedFrom !== undefined
            ? {
                relaxed_from: relaxedFrom,
                message: 'No other session matched every term; showing sessions that match any term.',
              }
            : {}),
          ...(hermesBusy ? { warning: 'Hermes’s session store was busy; showing available sessions.' } : {}),
        });
      };

      return runDiscover(rawQuery);
    },
  };
}
