/**
 * Read-only session store readers and shared query/redaction helpers for `session_search`:
 * - `createJsonlDiggerSessionReader`: reads Digger append-only JSONL logs (`<profile>/digger/sessions/<id>.jsonl`).
 * - `HermesSqliteSessionReader`: strictly read-only `node:sqlite` reader over Hermes`s `state.db`
 *   (short-lived `readOnly: true` connections, WAL-safe, FTS5 + trigram + LIKE fallback).
 */
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { formatDiggerSessionId, stripDiggerSessionPrefix } from '@whombat/core';
import { canonicalizeExistingPrefixSync, isInsideDir } from './paths';

export const HIDDEN_SESSION_SOURCES = new Set([
  'kanban',
  'subagent',
  'tool',
  'outsider',
  'feedback',
  '_feedback',
]);
export const DEFAULT_SQLITE_TIMEOUT_MS = 250;
export const SAFE_BARE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const PREVIEW_MAX_CHARS = 160;
const SNIPPET_BEFORE = 100;
const SNIPPET_AFTER = 200;
const MAX_JSONL_FILE_BYTES = 64 * 1024 * 1024;
const RELATIVE_BOUND_RE = /^(\d+)\s*(h|d|w)$/i;
const RELATIVE_UNIT_SECONDS: Readonly<Record<string, number>> = {
  h: 3600,
  d: 86_400,
  w: 604_800,
};
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI escape sequence stripping
export const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const DATA_URL_RE = /data:[^\s,"']*;base64,[A-Za-z0-9+/=_-]*/g;
const DATA_URL_PLACEHOLDER = '[inline data omitted]';

/** Normalized session metadata shared across Digger and Hermes session readers. */
export interface StoredSessionMeta {
  readonly id: string;
  readonly engine: 'digger' | 'hermes';
  readonly title: string | null;
  readonly source: string;
  readonly model: string | null;
  readonly startedAt: number;
  readonly lastActiveAt: number;
  readonly parentSessionId?: string | null;
  readonly endReason?: string | null;
  readonly messageCount: number;
  readonly preview?: string;
  readonly outside?: boolean;
  readonly profileName?: string | null;
}

/** Normalized transcript message shared across Digger and Hermes session readers. */
export interface StoredSessionMessage {
  readonly id: number;
  readonly sessionId: string;
  readonly role: string;
  readonly content: string;
  readonly timestamp: number;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly toolCalls?: unknown;
  readonly active?: boolean;
  readonly compacted?: boolean;
}

/**
 * Small read-only interface over Digger's session store (`<profile>/digger/sessions/<id>.jsonl`).
 * Kept intentionally narrow so the orchestrator can adapt Engineer 9's session store directly.
 */
export interface DiggerSessionReader {
  listSessions(): Promise<readonly StoredSessionMeta[]> | readonly StoredSessionMeta[];
  getSession(sessionId: string): Promise<StoredSessionMeta | null> | StoredSessionMeta | null;
  readMessages(sessionId: string): Promise<readonly StoredSessionMessage[]> | readonly StoredSessionMessage[];
}

export type ParsedJsonlLine =
  | {
      kind: 'meta';
      title?: string | null;
      source?: string;
      model?: string | null;
      startedAt?: number;
      lastActiveAt?: number;
      parentSessionId?: string | null;
      endReason?: string | null;
      outside?: boolean;
    }
  | {
      kind: 'message';
      role: string;
      content: string;
      timestamp?: number;
      id?: number;
      toolName?: string;
      toolCallId?: string;
      toolCalls?: unknown;
      active?: boolean;
      compacted?: boolean;
    };

export interface JsonlDiggerSessionReaderOptions {
  /** Optional adapter to map a custom JSONL record shape into meta/message entries. */
  parseLine?: (raw: Record<string, unknown>, lineIndex: number) => ParsedJsonlLine | null;
}

/* Secret redaction & formatting helpers --------------------------------------------------------------------------- */

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\bsk-ant-[A-Za-z0-9_-]{12,}\b/g, '[redacted]'],
  [/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, 'Bearer [redacted]'],
  [
    /\b([A-Za-z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY))\s*([:=])\s*(['"]?)[^\s'"]{8,}\3/gi,
    '$1$2[redacted]',
  ],
];

export function redactSessionText(text: string | null | undefined): string {
  if (!text) return '';
  let out = text.replace(ANSI_RE, '').replace(DATA_URL_RE, DATA_URL_PLACEHOLDER);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redactSessionText(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactValue(v);
    return out;
  }
  return value;
}

export function flattenContent(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const block of raw) {
      if (typeof block === 'string') {
        if (block.trim()) parts.push(block);
        continue;
      }
      if (typeof block !== 'object' || block === null) continue;
      const obj = block as Record<string, unknown>;
      if (typeof obj.text === 'string' && obj.text.trim()) {
        parts.push(obj.text);
      } else if (obj.type === 'image' || obj.type === 'image_url') {
        parts.push(DATA_URL_PLACEHOLDER);
      }
    }
    return parts.join('\n');
  }
  if (raw === null || raw === undefined) return '';
  return String(raw);
}

export function normalizeTimestamp(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw / 1000 : raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num > 1e12 ? num / 1000 : num;
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return ms / 1000;
  }
  return null;
}

export function isHiddenSession(meta: StoredSessionMeta | null | undefined): boolean {
  if (!meta) return true;
  if (meta.outside) return true;
  const source = (meta.source || '').trim().toLowerCase();
  if (HIDDEN_SESSION_SOURCES.has(source)) return true;
  const profile = (meta.profileName || '').trim().toLowerCase();
  if (profile === '_feedback' || profile === 'outsider') return true;
  return false;
}

export function buildSnippet(text: string, terms: readonly string[]): string {
  const clean = redactSessionText(text);
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let pos = -1;
  for (const term of terms) {
    if (!term) continue;
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0 && (pos === -1 || idx < pos)) pos = idx;
  }
  const start = pos >= 0 ? Math.max(0, pos - SNIPPET_BEFORE) : 0;
  const end = Math.min(clean.length, Math.max(pos, 0) + SNIPPET_AFTER);
  let window = clean.slice(start, end);
  const sorted = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (sorted.length > 0) {
    const escaped = sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    window = window.replace(new RegExp(escaped, 'gi'), (m) => `>>>${m}<<<`);
  }
  return `${start > 0 ? '...' : ''}${window}${end < clean.length ? '...' : ''}`;
}

export function makePreview(raw: string): string {
  let clean = redactSessionText(raw).replace(/\s+/g, ' ').trim();
  if (clean.length > PREVIEW_MAX_CHARS) {
    clean = `${clean.slice(0, PREVIEW_MAX_CHARS).replace(/\S*$/, '').trimEnd()}...`;
  }
  return clean;
}

/* Query parsing & matching (shared semantics across Digger JSONL and Hermes FTS5) --------------------------------- */

interface QueryClause {
  readonly required: readonly QueryTerm[];
  readonly excluded: readonly QueryTerm[];
}

interface QueryTerm {
  readonly value: string;
  readonly lower: string;
  readonly prefix: boolean;
  readonly phrase: boolean;
}

export interface ParsedSearchQuery {
  readonly clauses: readonly QueryClause[]; // OR of AND-clauses
  readonly positiveTerms: readonly string[];
  readonly hasCjk: boolean;
  readonly hasExplicitOr: boolean;
}

function containsCjk(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x20000 && cp <= 0x2a6df) ||
      (cp >= 0x3000 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af)
    ) {
      return true;
    }
  }
  return false;
}

export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const tokenRe = /"([^"]+)"|(\S+)/g;
  const rawTokens: { text: string; phrase: boolean }[] = [];
  for (const match of raw.matchAll(tokenRe)) {
    if (match[1] !== undefined) {
      if (match[1].trim()) rawTokens.push({ text: match[1].trim(), phrase: true });
    } else if (match[2]) {
      rawTokens.push({ text: match[2], phrase: false });
    }
  }

  const clauses: { required: QueryTerm[]; excluded: QueryTerm[] }[] = [];
  let current: { required: QueryTerm[]; excluded: QueryTerm[] } = { required: [], excluded: [] };
  let negateNext = false;
  let hasExplicitOr = false;
  const positiveTerms: string[] = [];

  for (const tok of rawTokens) {
    if (!tok.phrase) {
      const upper = tok.text.toUpperCase();
      if (upper === 'AND') continue;
      if (upper === 'OR') {
        hasExplicitOr = true;
        if (current.required.length || current.excluded.length) {
          clauses.push(current);
          current = { required: [], excluded: [] };
        }
        negateNext = false;
        continue;
      }
      if (upper === 'NOT') {
        negateNext = true;
        continue;
      }
    }

    const isPrefix = !tok.phrase && tok.text.length > 1 && tok.text.endsWith('*') && !containsCjk(tok.text);
    const cleaned = isPrefix ? tok.text.replace(/\*+$/, '') : tok.text;
    if (!cleaned) {
      negateNext = false;
      continue;
    }
    const term: QueryTerm = {
      value: cleaned,
      lower: cleaned.toLowerCase(),
      prefix: isPrefix,
      phrase: tok.phrase,
    };
    if (negateNext) {
      current.excluded.push(term);
      negateNext = false;
    } else {
      current.required.push(term);
      positiveTerms.push(cleaned);
    }
  }
  if (current.required.length || current.excluded.length) {
    clauses.push(current);
  }

  return {
    clauses,
    positiveTerms,
    hasCjk: containsCjk(raw),
    hasExplicitOr,
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termMatchesText(term: QueryTerm, lowerText: string): number {
  if (!lowerText) return 0;
  if (term.phrase || containsCjk(term.lower)) {
    let count = 0;
    let idx = lowerText.indexOf(term.lower);
    while (idx !== -1) {
      count += 1;
      idx = lowerText.indexOf(term.lower, idx + term.lower.length);
    }
    return count;
  }
  if (term.prefix) {
    const re = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(term.lower)}`, 'g');
    let count = 0;
    while (re.exec(lowerText) !== null) count += 1;
    return count;
  }
  // Word-boundary or substring match (mirrors FTS5 unicode61 token match).
  if (/^[a-z0-9_]+$/i.test(term.lower)) {
    const re = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(term.lower)}(?:$|[^a-z0-9_])`, 'g');
    let count = 0;
    while (re.exec(lowerText) !== null) count += 1;
    return count;
  }
  return lowerText.includes(term.lower) ? 1 : 0;
}

/** Returns a positive relevance score if `text` satisfies the parsed query, else 0. */
export function scoreTextAgainstQuery(parsed: ParsedSearchQuery, text: string): number {
  if (parsed.clauses.length === 0) return 0;
  const lower = text.toLowerCase();
  let best = 0;
  for (const clause of parsed.clauses) {
    if (clause.required.length === 0) continue;
    let rejected = false;
    for (const ex of clause.excluded) {
      if (termMatchesText(ex, lower) > 0) {
        rejected = true;
        break;
      }
    }
    if (rejected) continue;
    let score = 0;
    let allMatched = true;
    for (const req of clause.required) {
      const hits = termMatchesText(req, lower);
      if (hits <= 0) {
        allMatched = false;
        break;
      }
      score += 1 + Math.log2(hits);
    }
    if (allMatched && score > best) best = score;
  }
  return best;
}

/** Builds an OR-relaxed query from a multi-term AND query (matching Hermes's single any-term fallback). */
export function orRelaxedQuery(raw: string): string | null {
  const parsed = parseSearchQuery(raw);
  if (parsed.hasExplicitOr || parsed.positiveTerms.length < 2) return null;
  const unique = [...new Set(parsed.positiveTerms)];
  if (unique.length < 2) return null;
  return unique.map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' OR ');
}

export function sanitizeFts5Query(raw: string): string {
  const parsed = parseSearchQuery(raw);
  if (parsed.clauses.length === 0) return '';
  const clauseStrings = parsed.clauses
    .map((clause) => {
      const parts: string[] = [];
      for (const req of clause.required) {
        const quoted = `"${req.value.replace(/"/g, '""')}"`;
        parts.push(req.prefix && /^[A-Za-z0-9_]+$/.test(req.value) ? `${req.value}*` : quoted);
      }
      for (const ex of clause.excluded) {
        const quoted = `"${ex.value.replace(/"/g, '""')}"`;
        parts.push(`NOT ${quoted}`);
      }
      return parts.join(' ');
    })
    .filter(Boolean);
  return clauseStrings.join(' OR ');
}

/* Time-bound parsing (ISO date/datetime or relative 7d/24h/2w) ----------------------------------------------------- */

export function parseTimeBound(raw: unknown, nowMs: number): number | null {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const rel = RELATIVE_BOUND_RE.exec(text);
  if (rel?.[1] && rel[2]) {
    const unit = RELATIVE_UNIT_SECONDS[rel[2].toLowerCase()] ?? 86_400;
    return Math.floor(nowMs / 1000) - Number(rel[1]) * unit;
  }
  // Date-only `YYYY-MM-DD` parses as midnight UTC in JS Date.parse.
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new Error(
      `Invalid time bound '${text}' (expected ISO date/datetime like 2026-07-01, or a relative duration like 7d, 24h, 2w).`,
    );
  }
  return Math.floor(ms / 1000);
}

export function inTimeWindow(
  startedAt: number | null | undefined,
  afterTs: number | null,
  beforeTs: number | null,
): boolean {
  if (afterTs === null && beforeTs === null) return true;
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return false;
  if (afterTs !== null && startedAt < afterTs) return false;
  if (beforeTs !== null && startedAt >= beforeTs) return false;
  return true;
}

/* Default Digger JSONL session reader (`<profile>/digger/sessions/<id>.jsonl`) ------------------------------------ */

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * A line's message number. The session store numbers each message line with `seq` and records a compaction by the
 * highest `seq` it summarised, while meta and usage lines get no number; counting lines instead would leave the
 * newest summarised messages looking live.
 */
function lineMessageId(raw: Record<string, unknown>, msgObj: Record<string, unknown>, idx: number): number {
  return positiveInteger(raw.seq) ?? positiveInteger(raw.id) ?? positiveInteger(msgObj.id) ?? idx + 1;
}

function defaultParseJsonlLine(raw: Record<string, unknown>, idx: number): ParsedJsonlLine | null {
  const kind = typeof raw.type === 'string' ? raw.type.toLowerCase() : '';
  if (kind === 'session' || kind === 'meta' || kind === 'header' || kind === 'session_meta') {
    return {
      kind: 'meta',
      title: typeof raw.title === 'string' ? raw.title : null,
      ...(typeof raw.source === 'string' ? { source: raw.source } : {}),
      model: typeof raw.model === 'string' ? raw.model : null,
      ...(normalizeTimestamp(
        raw.startedAt ?? raw.started_at ?? raw.createdAt ?? raw.created_at ?? raw.createdAtMs,
      ) !== null
        ? {
            startedAt: normalizeTimestamp(
              raw.startedAt ?? raw.started_at ?? raw.createdAt ?? raw.created_at ?? raw.createdAtMs,
            ) as number,
          }
        : {}),
      ...(normalizeTimestamp(raw.lastActiveAt ?? raw.last_active ?? raw.updatedAt ?? raw.updated_at) !== null
        ? {
            lastActiveAt: normalizeTimestamp(
              raw.lastActiveAt ?? raw.last_active ?? raw.updatedAt ?? raw.updated_at,
            ) as number,
          }
        : {}),
      ...(typeof (raw.parentSessionId ?? raw.parent_session_id) === 'string'
        ? { parentSessionId: String(raw.parentSessionId ?? raw.parent_session_id) }
        : {}),
      ...(typeof (raw.endReason ?? raw.end_reason) === 'string'
        ? { endReason: String(raw.endReason ?? raw.end_reason) }
        : {}),
      ...(typeof raw.outside === 'boolean' ? { outside: raw.outside } : {}),
    };
  }

  if (kind === 'aux_usage') return null;

  if (kind === 'compaction' || kind === 'summary') {
    const content = flattenContent(raw.summary ?? raw.content);
    if (!content) return null;
    const ts = normalizeTimestamp(raw.timestamp ?? raw.at ?? raw.atMs ?? raw.createdAt);
    return {
      kind: 'message',
      role: typeof raw.role === 'string' ? raw.role : 'assistant',
      content,
      ...(ts !== null ? { timestamp: ts } : {}),
      id: lineMessageId(raw, raw, idx),
      active: true,
      compacted: false,
    };
  }

  // Wrapped `{ type: 'message', message: { role, content, ... } }` or direct `{ role, content, ... }`.
  const msgObj =
    typeof raw.message === 'object' && raw.message !== null && !Array.isArray(raw.message)
      ? (raw.message as Record<string, unknown>)
      : raw;
  const role = typeof msgObj.role === 'string' ? msgObj.role : '';
  if (!role || (role !== 'user' && role !== 'assistant' && role !== 'tool' && role !== 'system')) {
    return null;
  }

  const content = flattenContent(msgObj.content);
  const ts = normalizeTimestamp(raw.timestamp ?? msgObj.timestamp ?? raw.at ?? raw.atMs ?? raw.createdAt);
  const id = lineMessageId(raw, msgObj, idx);
  const toolName =
    typeof msgObj.toolName === 'string'
      ? msgObj.toolName
      : typeof msgObj.tool_name === 'string'
        ? msgObj.tool_name
        : typeof raw.toolName === 'string'
          ? raw.toolName
          : undefined;
  const toolCallId =
    typeof msgObj.toolCallId === 'string'
      ? msgObj.toolCallId
      : typeof msgObj.tool_call_id === 'string'
        ? msgObj.tool_call_id
        : undefined;
  const toolCalls = msgObj.toolCalls ?? msgObj.tool_calls;

  return {
    kind: 'message',
    role,
    content,
    ...(ts !== null ? { timestamp: ts } : {}),
    id,
    ...(toolName ? { toolName } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    active: raw.active !== false && msgObj.active !== false,
    compacted: raw.compacted === true || msgObj.compacted === true,
  };
}

async function readRegularFileBounded(
  filePath: string,
  maxBytes: number,
): Promise<{ text: string; mtimeS: number } | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = await handle.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const { bytesRead } = await handle.read(buf, offset, st.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return { text: buf.subarray(0, offset).toString('utf8'), mtimeS: st.mtimeMs / 1000 };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function parseDiggerJsonlFile(
  filePath: string,
  bareId: string,
  parseLine: (raw: Record<string, unknown>, idx: number) => ParsedJsonlLine | null,
): Promise<{ meta: StoredSessionMeta; messages: StoredSessionMessage[] } | null> {
  const file = await readRegularFileBounded(filePath, MAX_JSONL_FILE_BYTES);
  if (!file) return null;

  const canonicalId = formatDiggerSessionId(bareId);
  let title: string | null = null;
  let source = 'digger';
  let model: string | null = null;
  let startedAt: number | null = null;
  let lastActiveAt: number | null = null;
  let parentSessionId: string | null = null;
  let endReason: string | null = null;
  let outside = false;

  const messages: StoredSessionMessage[] = [];
  let seq = 0;

  const lines = file.text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (!line) continue;
    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(line);
    } catch {
      // Tolerate a truncated trailing line from a crash.
      continue;
    }
    if (typeof parsedRaw !== 'object' || parsedRaw === null || Array.isArray(parsedRaw)) continue;
    const rawObj = parsedRaw as Record<string, unknown>;
    if (
      typeof rawObj.type === 'string' &&
      rawObj.type.toLowerCase() === 'compaction' &&
      typeof rawObj.compactedBeforeSeq === 'number' &&
      Number.isFinite(rawObj.compactedBeforeSeq)
    ) {
      const cutoff = rawObj.compactedBeforeSeq;
      for (let m = 0; m < messages.length; m += 1) {
        const prev = messages[m];
        if (prev && prev.id <= cutoff && !prev.compacted) {
          messages[m] = { ...prev, compacted: true };
        }
      }
    }
    const entry = parseLine(rawObj, i);
    if (!entry) continue;

    if (entry.kind === 'meta') {
      if (entry.title !== undefined) title = entry.title;
      if (entry.source) source = entry.source;
      if (entry.model !== undefined) model = entry.model;
      if (entry.startedAt !== undefined)
        startedAt = startedAt === null ? entry.startedAt : Math.min(startedAt, entry.startedAt);
      if (entry.lastActiveAt !== undefined) lastActiveAt = Math.max(lastActiveAt ?? 0, entry.lastActiveAt);
      if (entry.parentSessionId !== undefined) parentSessionId = entry.parentSessionId;
      if (entry.endReason !== undefined) endReason = entry.endReason;
      if (entry.outside !== undefined) outside = entry.outside;
      continue;
    }

    if (entry.active === false && entry.compacted !== true) continue;
    seq += 1;
    const ts = entry.timestamp ?? file.mtimeS;
    if (startedAt === null || ts < startedAt) startedAt = ts;
    if (lastActiveAt === null || ts > lastActiveAt) lastActiveAt = ts;

    messages.push({
      id: typeof entry.id === 'number' && Number.isInteger(entry.id) && entry.id > 0 ? entry.id : seq,
      sessionId: canonicalId,
      role: entry.role,
      content: entry.content,
      timestamp: ts,
      ...(entry.toolName ? { toolName: entry.toolName } : {}),
      ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
      ...(entry.toolCalls !== undefined ? { toolCalls: entry.toolCalls } : {}),
      active: entry.active !== false,
      compacted: entry.compacted === true,
    });
  }

  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim());
  const preview = firstUser ? makePreview(firstUser.content) : '';

  const meta: StoredSessionMeta = {
    id: canonicalId,
    engine: 'digger',
    title,
    source,
    model,
    startedAt: startedAt ?? file.mtimeS,
    lastActiveAt: lastActiveAt ?? startedAt ?? file.mtimeS,
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(endReason ? { endReason } : {}),
    messageCount: messages.length,
    preview,
    outside,
  };
  return { meta, messages };
}

/**
 * Default read-only `DiggerSessionReader` over `<profile>/digger/sessions/<id>.jsonl`.
 * Refuses symlinks and path traversal, skips outsider/hidden sessions, and tolerates truncated crash tails.
 */
export function createJsonlDiggerSessionReader(
  sessionsDir: string,
  options: JsonlDiggerSessionReaderOptions = {},
): DiggerSessionReader {
  const root = canonicalizeExistingPrefixSync(sessionsDir);
  const parseLine = options.parseLine ?? defaultParseJsonlLine;

  const resolveSessionFile = (rawSessionId: string): { bareId: string; filePath: string } | null => {
    const bare = stripDiggerSessionPrefix(rawSessionId.trim());
    if (!SAFE_BARE_ID_RE.test(bare) || bare.includes('..') || bare.includes('/') || bare.includes('\\')) {
      return null;
    }
    const candidate = resolve(root, `${bare}.jsonl`);
    if (!isInsideDir(candidate, root)) return null;
    return { bareId: bare, filePath: candidate };
  };

  return {
    async listSessions(): Promise<readonly StoredSessionMeta[]> {
      let names: string[];
      try {
        names = await readdir(root);
      } catch {
        return [];
      }
      const sessions: StoredSessionMeta[] = [];
      for (const name of names) {
        if (!name.endsWith('.jsonl') || name.startsWith('.')) continue;
        const bareId = name.slice(0, -'.jsonl'.length);
        if (!SAFE_BARE_ID_RE.test(bareId)) continue;
        const filePath = join(root, name);
        const st = await lstat(filePath).catch(() => null);
        if (!st || st.isSymbolicLink() || !st.isFile()) continue;
        const parsed = await parseDiggerJsonlFile(filePath, bareId, parseLine);
        if (!parsed || isHiddenSession(parsed.meta)) continue;
        sessions.push(parsed.meta);
      }
      sessions.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
      return sessions;
    },

    async getSession(sessionId: string): Promise<StoredSessionMeta | null> {
      const target = resolveSessionFile(sessionId);
      if (!target) return null;
      const parsed = await parseDiggerJsonlFile(target.filePath, target.bareId, parseLine);
      if (!parsed || isHiddenSession(parsed.meta)) return null;
      return parsed.meta;
    },

    async readMessages(sessionId: string): Promise<readonly StoredSessionMessage[]> {
      const target = resolveSessionFile(sessionId);
      if (!target) return [];
      const parsed = await parseDiggerJsonlFile(target.filePath, target.bareId, parseLine);
      if (!parsed || isHiddenSession(parsed.meta)) return [];
      return parsed.messages;
    },
  };
}

/* Read-only Hermes SQLite session reader (`<profile>/state.db` via `node:sqlite`) --------------------------------- */

export interface HermesSearchHit {
  messageId: number;
  sessionId: string;
  role: string;
  snippet: string;
  timestamp: number;
  source: string;
  model: string | null;
  sessionStarted: number;
  rank: number;
}

interface SqliteCapabilities {
  hasSessions: boolean;
  hasMessages: boolean;
  hasFts: boolean;
  hasTrigram: boolean;
  hasLocalReceipts: boolean;
  sessionCols: ReadonlySet<string>;
  messageCols: ReadonlySet<string>;
}

function inspectSqlite(db: DatabaseSync): SqliteCapabilities {
  const tables = new Set<string>(
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all() as { name: string }[]
    ).map((r) => r.name),
  );
  const colsOf = (table: string): ReadonlySet<string> => {
    if (!tables.has(table)) return new Set();
    return new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name),
    );
  };
  return {
    hasSessions: tables.has('sessions'),
    hasMessages: tables.has('messages'),
    hasFts: tables.has('messages_fts'),
    hasTrigram: tables.has('messages_fts_trigram'),
    hasLocalReceipts: tables.has('state_meta'),
    sessionCols: colsOf('sessions'),
    messageCols: colsOf('messages'),
  };
}

function decodeHermesMessageContent(raw: unknown): string {
  if (typeof raw !== 'string') return flattenContent(raw);
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return flattenContent(parsed);
    } catch {
      // Plain text starting with '['.
    }
  }
  return raw;
}

function decodeToolCallsJson(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function escapeLike(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/** How far up a forgotten conversation's compressed segments are followed, and how many sessions are left out at most. */
const LEFT_OUT_HOPS_MAX = 100;
const LEFT_OUT_MAX = 200_000;

function isSqliteBusyError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('locked') || msg.includes('busy');
}

/**
 * Strictly read-only reader over Hermes's `state.db` using Node's built-in `node:sqlite`.
 * Opens a short-lived `readOnly: true` connection per operation and closes it in `finally`, so it
 * never writes to `state.db` and never locks out Hermes or stalls WAL checkpointing.
 */
export class HermesSqliteSessionReader {
  readonly #dbPath: string;
  readonly #timeoutMs: number;
  readonly #forgotten: ReadonlySet<string>;
  #leftOut: ReadonlySet<string> | null = null;

  /** `forgotten`: conversations deleted while no Hermes could take them out of its store (`readForgottenHermesSessions`). */
  constructor(dbPath: string, options: { timeoutMs?: number; forgotten?: ReadonlySet<string> } = {}) {
    this.#dbPath = dbPath;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_SQLITE_TIMEOUT_MS;
    this.#forgotten = options.forgotten ?? new Set();
  }

  /**
   * The sessions left out, worked out once per reader: each forgotten conversation with the segments it was compressed
   * from and every segment and helper conversation that grew from it, as Hermes's own delete takes them.
   */
  #leftOutOf(db: DatabaseSync, caps: SqliteCapabilities): ReadonlySet<string> {
    if (this.#leftOut) return this.#leftOut;
    const out = new Set(this.#forgotten);
    // A reset may be detached from its creation row. Use the same lineage as the runner's conversation list.
    if (out.size && caps.hasLocalReceipts) {
      const receipts = db.prepare(`SELECT value FROM state_meta WHERE key IN
        (SELECT 'gateway.local_policy.v1:' || value FROM json_each(?))`);
      for (const row of receipts.iterate(JSON.stringify([...out]))) {
        if (typeof row.value !== 'string') continue;
        const receipt = JSON.parse(row.value) as { session_id?: unknown; lineage?: unknown };
        if (
          typeof receipt?.session_id !== 'string' ||
          !out.has(receipt.session_id) ||
          !Array.isArray(receipt.lineage)
        )
          continue;
        for (const id of receipt.lineage) {
          if (typeof id === 'string') out.add(id);
          if (out.size > LEFT_OUT_MAX) throw new Error('Legacy conversation list too large');
        }
      }
    }
    if (out.size > 0 && caps.sessionCols.has('parent_session_id')) {
      const hasEndReason = caps.sessionCols.has('end_reason');
      const parentOf = db.prepare(
        `SELECT p.id, ${hasEndReason ? 'p.end_reason' : 'NULL AS end_reason'} FROM sessions s
         JOIN sessions p ON p.id = s.parent_session_id WHERE s.id = ?`,
      );
      for (const id of [...out]) {
        let cur = id;
        for (let hops = 0; hops < LEFT_OUT_HOPS_MAX; hops++) {
          const parent = parentOf.get(cur) as { id?: string; end_reason?: string | null } | undefined;
          if (!parent?.id || parent.end_reason !== 'compression' || out.has(parent.id)) break;
          out.add(parent.id);
          cur = parent.id;
        }
      }
      const children = db.prepare('SELECT id FROM sessions WHERE parent_session_id = ?');
      const queue = [...out];
      while (queue.length > 0 && out.size < LEFT_OUT_MAX) {
        for (const row of children.all(queue.pop() as string) as { id: string }[]) {
          if (out.has(row.id)) continue;
          out.add(row.id);
          queue.push(row.id);
        }
      }
    }
    this.#leftOut = out;
    return out;
  }

  async #withDb<T>(
    fn: (db: DatabaseSync, caps: SqliteCapabilities) => T,
  ): Promise<{ ok: true; value: T } | { ok: false; busy: boolean }> {
    const st = await lstat(this.#dbPath).catch(() => null);
    if (!st?.isFile()) return { ok: false, busy: false };

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(this.#dbPath, {
        readOnly: true,
        timeout: this.#timeoutMs,
      });
      db.exec('PRAGMA query_only = ON');
      const caps = inspectSqlite(db);
      if (!caps.hasSessions || !caps.hasMessages) return { ok: false, busy: false };
      return { ok: true, value: fn(db, caps) };
    } catch (err) {
      return { ok: false, busy: isSqliteBusyError(err) };
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  #rowToMeta(row: Record<string, unknown>): StoredSessionMeta {
    const startedAt = normalizeTimestamp(row.started_at) ?? 0;
    const lastActiveAt = normalizeTimestamp(row.last_activity_at ?? row.ended_at) ?? startedAt;
    const source = String(row.source ?? 'unknown');
    return {
      id: String(row.id ?? ''),
      engine: 'hermes',
      title: typeof row.title === 'string' && row.title.trim() ? row.title : null,
      source,
      model: typeof row.model === 'string' && row.model.trim() ? row.model : null,
      startedAt,
      lastActiveAt,
      parentSessionId:
        typeof row.parent_session_id === 'string' && row.parent_session_id ? row.parent_session_id : null,
      endReason: typeof row.end_reason === 'string' && row.end_reason ? row.end_reason : null,
      messageCount: typeof row.message_count === 'number' ? row.message_count : 0,
      ...(typeof row.preview === 'string' ? { preview: makePreview(row.preview) } : {}),
      profileName: typeof row.profile_name === 'string' ? row.profile_name : null,
    };
  }

  #rowToMessage(row: Record<string, unknown>): StoredSessionMessage {
    const toolCalls = decodeToolCallsJson(row.tool_calls);
    return {
      id: Number(row.id),
      sessionId: String(row.session_id),
      role: String(row.role),
      content: decodeHermesMessageContent(row.content),
      timestamp: normalizeTimestamp(row.timestamp) ?? 0,
      ...(typeof row.tool_name === 'string' && row.tool_name ? { toolName: row.tool_name } : {}),
      ...(typeof row.tool_call_id === 'string' && row.tool_call_id ? { toolCallId: row.tool_call_id } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      active: row.active === undefined ? true : Number(row.active) === 1,
      compacted: row.compacted === undefined ? false : Number(row.compacted) === 1,
    };
  }

  async listRecent(limit: number): Promise<{ sessions: StoredSessionMeta[]; busy: boolean }> {
    const res = await this.#withDb((db, caps) => {
      const hasLastAct = caps.sessionCols.has('last_activity_at');
      const hasEnded = caps.sessionCols.has('ended_at');
      const hasProfile = caps.sessionCols.has('profile_name');
      const hasHidden = caps.sessionCols.has('hidden');
      const hasParent = caps.sessionCols.has('parent_session_id');
      const hasEndReason = caps.sessionCols.has('end_reason');
      const hasTitle = caps.sessionCols.has('title');
      const hasMsgCount = caps.sessionCols.has('message_count');

      const activityExpr = hasLastAct
        ? 'COALESCE(s.last_activity_at, s.started_at)'
        : hasEnded
          ? 'COALESCE(s.ended_at, s.started_at)'
          : 's.started_at';
      const where: string[] = [
        `LOWER(COALESCE(s.source, '')) NOT IN (${[...HIDDEN_SESSION_SOURCES].map(() => '?').join(',')})`,
      ];
      const params: (string | number)[] = [...HIDDEN_SESSION_SOURCES];
      if (hasProfile) where.push("LOWER(COALESCE(s.profile_name, '')) NOT IN ('_feedback', 'outsider')");
      if (hasHidden) where.push('COALESCE(s.hidden, 0) = 0');
      const leftOut = this.#leftOutOf(db, caps);
      if (leftOut.size > 0) {
        where.push('s.id NOT IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify([...leftOut]));
      }

      const sql = `
        SELECT s.id, s.source, s.model, s.started_at,
               ${hasLastAct ? 's.last_activity_at' : 'NULL AS last_activity_at'},
               ${hasEnded ? 's.ended_at' : 'NULL AS ended_at'},
               ${hasTitle ? 's.title' : 'NULL AS title'},
               ${hasParent ? 's.parent_session_id' : 'NULL AS parent_session_id'},
               ${hasEndReason ? 's.end_reason' : 'NULL AS end_reason'},
               ${hasMsgCount ? 's.message_count' : '0 AS message_count'},
               ${hasProfile ? 's.profile_name' : 'NULL AS profile_name'},
               (SELECT m.content FROM messages m WHERE m.session_id = s.id AND m.role = 'user'
                ORDER BY m.id ASC LIMIT 1) AS preview
        FROM sessions s
        WHERE ${where.join(' AND ')}
        ORDER BY ${activityExpr} DESC, s.started_at DESC
        LIMIT ?
      `;
      params.push(limit);
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map((r) => this.#rowToMeta(r)).filter((m) => !isHiddenSession(m));
    });
    return res.ok ? { sessions: res.value, busy: false } : { sessions: [], busy: res.busy };
  }

  async getSession(sessionId: string): Promise<{ meta: StoredSessionMeta | null; busy: boolean }> {
    const res = await this.#withDb((db, caps) => {
      const hasLastAct = caps.sessionCols.has('last_activity_at');
      const hasEnded = caps.sessionCols.has('ended_at');
      const hasProfile = caps.sessionCols.has('profile_name');
      const hasParent = caps.sessionCols.has('parent_session_id');
      const hasEndReason = caps.sessionCols.has('end_reason');
      const hasTitle = caps.sessionCols.has('title');
      const hasMsgCount = caps.sessionCols.has('message_count');

      const sql = `
        SELECT id, source, model, started_at,
               ${hasLastAct ? 'last_activity_at' : 'NULL AS last_activity_at'},
               ${hasEnded ? 'ended_at' : 'NULL AS ended_at'},
               ${hasTitle ? 'title' : 'NULL AS title'},
               ${hasParent ? 'parent_session_id' : 'NULL AS parent_session_id'},
               ${hasEndReason ? 'end_reason' : 'NULL AS end_reason'},
               ${hasMsgCount ? 'message_count' : '0 AS message_count'},
               ${hasProfile ? 'profile_name' : 'NULL AS profile_name'}
        FROM sessions WHERE id = ?
      `;
      const row = db.prepare(sql).get(sessionId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const meta = this.#rowToMeta(row);
      return isHiddenSession(meta) || this.#leftOutOf(db, caps).has(meta.id) ? null : meta;
    });
    return res.ok ? { meta: res.value, busy: false } : { meta: null, busy: res.busy };
  }

  async resolveLineageRoot(sessionId: string): Promise<{ rootId: string; hasCompression: boolean }> {
    const res = await this.#withDb((db, caps) => {
      if (!caps.sessionCols.has('parent_session_id')) return { rootId: sessionId, hasCompression: false };
      const hasEndReason = caps.sessionCols.has('end_reason');
      const stmt = db.prepare(
        `SELECT parent_session_id, ${hasEndReason ? 'end_reason' : 'NULL AS end_reason'} FROM sessions WHERE id = ?`,
      );
      const visited = new Set<string>();
      let cur = sessionId;
      let hasCompression = false;
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const row = stmt.get(cur) as
          | { parent_session_id?: string | null; end_reason?: string | null }
          | undefined;
        if (row?.end_reason === 'compression') hasCompression = true;
        if (!row?.parent_session_id) break;
        cur = row.parent_session_id;
      }
      return { rootId: cur, hasCompression };
    });
    return res.ok ? res.value : { rootId: sessionId, hasCompression: false };
  }

  async lineageIds(sessionId: string): Promise<string[]> {
    const { rootId } = await this.resolveLineageRoot(sessionId);
    const res = await this.#withDb((db, caps) => {
      if (!caps.sessionCols.has('parent_session_id')) return [sessionId];
      const visited = new Set<string>([rootId]);
      const queue = [rootId];
      const stmt = db.prepare('SELECT id FROM sessions WHERE parent_session_id = ?');
      while (queue.length > 0 && visited.size < 100) {
        const cur = queue.shift() as string;
        const kids = stmt.all(cur) as { id: string }[];
        for (const kid of kids) {
          if (!visited.has(kid.id)) {
            visited.add(kid.id);
            queue.push(kid.id);
          }
        }
      }
      const leftOut = this.#leftOutOf(db, caps);
      return [...visited].filter((id) => !leftOut.has(id));
    });
    return res.ok ? res.value : [sessionId];
  }

  async readMessages(sessionId: string): Promise<{ messages: StoredSessionMessage[]; busy: boolean }> {
    const res = await this.#withDb((db, caps) => {
      if (this.#leftOutOf(db, caps).has(sessionId)) return [];
      const hasActive = caps.messageCols.has('active');
      const hasCompacted = caps.messageCols.has('compacted');
      const hasDisplayKind = caps.messageCols.has('display_kind');
      const hasToolName = caps.messageCols.has('tool_name');
      const hasToolCallId = caps.messageCols.has('tool_call_id');
      const hasToolCalls = caps.messageCols.has('tool_calls');

      const where = ['session_id = ?'];
      if (hasActive && hasCompacted) where.push('(active = 1 OR compacted = 1)');
      else if (hasActive) where.push('active = 1');
      if (hasDisplayKind) where.push("COALESCE(display_kind, '') <> 'hidden'");

      const sql = `
        SELECT id, session_id, role, content, timestamp,
               ${hasToolName ? 'tool_name' : 'NULL AS tool_name'},
               ${hasToolCallId ? 'tool_call_id' : 'NULL AS tool_call_id'},
               ${hasToolCalls ? 'tool_calls' : 'NULL AS tool_calls'},
               ${hasActive ? 'active' : '1 AS active'},
               ${hasCompacted ? 'compacted' : '0 AS compacted'}
        FROM messages
        WHERE ${where.join(' AND ')}
        ORDER BY id ASC
      `;
      const rows = db.prepare(sql).all(sessionId) as Record<string, unknown>[];
      return rows.map((r) => this.#rowToMessage(r));
    });
    return res.ok ? { messages: res.value, busy: false } : { messages: [], busy: res.busy };
  }

  async getMessageOwner(
    messageId: number,
  ): Promise<{ sessionId: string; active: boolean; compacted: boolean } | null> {
    const res = await this.#withDb((db, caps) => {
      const hasActive = caps.messageCols.has('active');
      const hasCompacted = caps.messageCols.has('compacted');
      const row = db
        .prepare(
          `SELECT session_id, ${hasActive ? 'active' : '1 AS active'}, ${hasCompacted ? 'compacted' : '0 AS compacted'} FROM messages WHERE id = ?`,
        )
        .get(messageId) as { session_id?: string; active?: number; compacted?: number } | undefined;
      if (!row?.session_id || this.#leftOutOf(db, caps).has(row.session_id)) return null;
      return {
        sessionId: row.session_id,
        active: Number(row.active ?? 1) === 1,
        compacted: Number(row.compacted ?? 0) === 1,
      };
    });
    return res.ok ? res.value : null;
  }

  async findByTitle(titleQuery: string): Promise<StoredSessionMeta | null> {
    const res = await this.#withDb((db, caps) => {
      if (!caps.sessionCols.has('title')) return null;
      const hasLastAct = caps.sessionCols.has('last_activity_at');
      const hasEnded = caps.sessionCols.has('ended_at');
      const hasProfile = caps.sessionCols.has('profile_name');
      const hasParent = caps.sessionCols.has('parent_session_id');
      const hasEndReason = caps.sessionCols.has('end_reason');
      const hasMsgCount = caps.sessionCols.has('message_count');

      const where = [
        "LOWER(TRIM(COALESCE(title, ''))) = LOWER(?)",
        `LOWER(COALESCE(source, '')) NOT IN (${[...HIDDEN_SESSION_SOURCES].map(() => '?').join(',')})`,
      ];
      const params: string[] = [titleQuery, ...HIDDEN_SESSION_SOURCES];
      if (hasProfile) where.push("LOWER(COALESCE(profile_name, '')) NOT IN ('_feedback', 'outsider')");

      const row = db
        .prepare(
          `SELECT id, source, model, started_at,
                  ${hasLastAct ? 'last_activity_at' : 'NULL AS last_activity_at'},
                  ${hasEnded ? 'ended_at' : 'NULL AS ended_at'},
                  title,
                  ${hasParent ? 'parent_session_id' : 'NULL AS parent_session_id'},
                  ${hasEndReason ? 'end_reason' : 'NULL AS end_reason'},
                  ${hasMsgCount ? 'message_count' : '0 AS message_count'},
                  ${hasProfile ? 'profile_name' : 'NULL AS profile_name'}
           FROM sessions WHERE ${where.join(' AND ')}
           ORDER BY started_at DESC LIMIT 1`,
        )
        .get(...params) as Record<string, unknown> | undefined;
      if (!row) return null;
      const meta = this.#rowToMeta(row);
      return isHiddenSession(meta) || this.#leftOutOf(db, caps).has(meta.id) ? null : meta;
    });
    return res.ok ? res.value : null;
  }

  async searchMessages(params: {
    query: string;
    roles: readonly string[];
    limit: number;
    sort: 'newest' | 'oldest' | null;
    afterTs: number | null;
    beforeTs: number | null;
    sessionIds?: readonly string[];
  }): Promise<{ hits: HermesSearchHit[]; busy: boolean }> {
    const parsed = parseSearchQuery(params.query);
    if (parsed.clauses.length === 0) return { hits: [], busy: false };

    const res = await this.#withDb((db, caps) => {
      const hasActive = caps.messageCols.has('active');
      const hasCompacted = caps.messageCols.has('compacted');
      const hasDisplayKind = caps.messageCols.has('display_kind');
      const hasProfile = caps.sessionCols.has('profile_name');

      const buildFilters = (sqlParams: (string | number)[]): string[] => {
        const where: string[] = [];
        if (hasActive && hasCompacted) where.push('(m.active = 1 OR m.compacted = 1)');
        else if (hasActive) where.push('m.active = 1');
        if (hasDisplayKind) where.push("COALESCE(m.display_kind, '') <> 'hidden'");
        where.push(
          `LOWER(COALESCE(s.source, '')) NOT IN (${[...HIDDEN_SESSION_SOURCES].map(() => '?').join(',')})`,
        );
        sqlParams.push(...HIDDEN_SESSION_SOURCES);
        if (hasProfile) where.push("LOWER(COALESCE(s.profile_name, '')) NOT IN ('_feedback', 'outsider')");
        const leftOut = this.#leftOutOf(db, caps);
        if (leftOut.size > 0) {
          where.push('m.session_id NOT IN (SELECT value FROM json_each(?))');
          sqlParams.push(JSON.stringify([...leftOut]));
        }
        if (params.roles.length > 0) {
          where.push(`m.role IN (${params.roles.map(() => '?').join(',')})`);
          sqlParams.push(...params.roles);
        }
        if (params.afterTs !== null) {
          where.push('s.started_at >= ?');
          sqlParams.push(params.afterTs);
        }
        if (params.beforeTs !== null) {
          where.push('s.started_at < ?');
          sqlParams.push(params.beforeTs);
        }
        if (params.sessionIds && params.sessionIds.length > 0) {
          where.push(`m.session_id IN (${params.sessionIds.map(() => '?').join(',')})`);
          sqlParams.push(...params.sessionIds);
        }
        return where;
      };

      const orderByFts =
        params.sort === 'newest'
          ? 'ORDER BY m.timestamp DESC, rank'
          : params.sort === 'oldest'
            ? 'ORDER BY m.timestamp ASC, rank'
            : 'ORDER BY rank';

      const ftsQuery = sanitizeFts5Query(params.query);
      const useTrigram =
        parsed.hasCjk &&
        caps.hasTrigram &&
        !params.roles.includes('tool') &&
        parsed.positiveTerms.every((t) => t.length >= 3);
      const ftsTable = useTrigram
        ? 'messages_fts_trigram'
        : caps.hasFts && !parsed.hasCjk
          ? 'messages_fts'
          : null;

      if (ftsTable && ftsQuery) {
        try {
          const sqlParams: (string | number)[] = [ftsQuery];
          const where = [`${ftsTable} MATCH ?`, ...buildFilters(sqlParams)];
          sqlParams.push(params.limit);
          const sql = `
            SELECT m.id, m.session_id, m.role, m.content, m.timestamp,
                   s.source, s.model, s.started_at AS session_started,
                   snippet(${ftsTable}, 0, '>>>', '<<<', '...', 24) AS snippet,
                   bm25(${ftsTable}) AS rank
            FROM ${ftsTable}
            JOIN messages m ON m.id = ${ftsTable}.rowid
            JOIN sessions s ON s.id = m.session_id
            WHERE ${where.join(' AND ')}
            ${orderByFts}
            LIMIT ?
          `;
          const rows = db.prepare(sql).all(...sqlParams) as Record<string, unknown>[];
          return rows.map((r) => ({
            messageId: Number(r.id),
            sessionId: String(r.session_id),
            role: String(r.role),
            snippet: typeof r.snippet === 'string' ? r.snippet : '',
            timestamp: normalizeTimestamp(r.timestamp) ?? 0,
            source: String(r.source ?? 'unknown'),
            model: typeof r.model === 'string' ? r.model : null,
            sessionStarted: normalizeTimestamp(r.session_started) ?? 0,
            // FTS5 bm25() returns negative scores (more negative = better); invert to positive.
            rank: typeof r.rank === 'number' && Number.isFinite(r.rank) ? -r.rank + 1 : 1,
          }));
        } catch {
          // Fall through to LIKE scan when FTS5 table is absent/corrupt or query is unsupported.
        }
      }

      // LIKE fallback (also handles short CJK queries and DBs without FTS5).
      const hasToolName = caps.messageCols.has('tool_name');
      const hasToolCalls = caps.messageCols.has('tool_calls');
      const sqlParams: (string | number)[] = [];
      const where = buildFilters(sqlParams);

      const likeClauses: string[] = [];
      for (const clause of parsed.clauses) {
        const sub: string[] = [];
        for (const req of clause.required) {
          const pat = `%${escapeLike(req.value)}%`;
          const cols = ["COALESCE(m.content, '') LIKE ? ESCAPE '\\'"];
          sqlParams.push(pat);
          if (hasToolName) {
            cols.push("COALESCE(m.tool_name, '') LIKE ? ESCAPE '\\'");
            sqlParams.push(pat);
          }
          if (hasToolCalls) {
            cols.push("COALESCE(m.tool_calls, '') LIKE ? ESCAPE '\\'");
            sqlParams.push(pat);
          }
          sub.push(`(${cols.join(' OR ')})`);
        }
        for (const ex of clause.excluded) {
          const pat = `%${escapeLike(ex.value)}%`;
          sub.push("COALESCE(m.content, '') NOT LIKE ? ESCAPE '\\'");
          sqlParams.push(pat);
        }
        if (sub.length > 0) likeClauses.push(`(${sub.join(' AND ')})`);
      }
      if (likeClauses.length === 0) return [];
      where.push(`(${likeClauses.join(' OR ')})`);

      const orderByLike =
        params.sort === 'oldest'
          ? 'ORDER BY m.timestamp ASC, m.id ASC'
          : 'ORDER BY m.timestamp DESC, m.id DESC';
      sqlParams.push(params.limit);

      const sql = `
        SELECT m.id, m.session_id, m.role, m.content, m.timestamp,
               s.source, s.model, s.started_at AS session_started
        FROM messages m
        JOIN sessions s ON s.id = m.session_id
        WHERE ${where.join(' AND ')}
        ${orderByLike}
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...sqlParams) as Record<string, unknown>[];
      return rows.map((r) => {
        const content = decodeHermesMessageContent(r.content);
        return {
          messageId: Number(r.id),
          sessionId: String(r.session_id),
          role: String(r.role),
          snippet: buildSnippet(content, parsed.positiveTerms),
          timestamp: normalizeTimestamp(r.timestamp) ?? 0,
          source: String(r.source ?? 'unknown'),
          model: typeof r.model === 'string' ? r.model : null,
          sessionStarted: normalizeTimestamp(r.session_started) ?? 0,
          rank: Math.max(1, scoreTextAgainstQuery(parsed, content)),
        };
      });
    });

    return res.ok ? { hits: res.value, busy: false } : { hits: [], busy: res.busy };
  }
}
