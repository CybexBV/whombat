/**
 * Bounded in-memory caches for session reads:
 *
 * 1. `ExportHandoffCache` (per-session): when a read result exceeds the CONTROL frame ceiling and the
 *    server responds with `too_large` (`use_export_stream`), we briefly retain the already-encoded JSON
 *    bytes so the client's immediate `open{kind: 'export'}` streams them directly without running every
 *    DB query a second time.
 * 2. `ReadMemoCache` (per-dispatcher): bounded LRU memo + deterministic content ETag for allowlisted
 *    non-secret read operations. Invalidated synchronously on relevant `RealtimeBus` frames, authorization
 *    changes, and GDPR erasures, with a short TTL ceiling so time-sensitive fields never go stale.
 */
import { createHash } from 'node:crypto';
import type { RealtimeBus } from '../realtime/bus';
import type { SessionPrincipal } from './trust';

/** Deterministic JSON canonicalization for small RPC input objects (sorted keys). */
export function canonicalInputKey(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalInputKey).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalInputKey(obj[k])}`)
    .join(',')}}`;
}

/**
 * Minimum serialized JSON payload bytes before emitting conditional `etag`/`notModified`.
 * Below 160 B, the 29-byte `etag` field plus a ~152 B `304 notModified` reply does not beat sending the body directly.
 */
export const ETAG_MIN_BYTES = 160;

/**
 * Computes a compact, deterministic ETag and UTF-8 JSON byte length from output, ignoring volatile
 * top-level response timestamps.
 */
export function computeContentEtagWithSize(output: unknown): { etag: string; bytes: number } {
  let rawSerialized: string;
  try {
    rawSerialized = JSON.stringify(output ?? null);
  } catch {
    return { etag: `r1:${createHash('sha256').update('').digest('hex').slice(0, 16)}`, bytes: 0 };
  }
  const bytes = Buffer.byteLength(rawSerialized, 'utf8');
  let target = output ?? null;
  let hashSource = rawSerialized;
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    const obj = target as Record<string, unknown>;
    const hasTopVolatile = 'generatedAt' in obj || 'asOf' in obj || 'serverTime' in obj;
    const uptime = obj.uptime;
    const hasUptimeFrom =
      uptime !== null && typeof uptime === 'object' && !Array.isArray(uptime) && 'from' in uptime;
    if (hasTopVolatile || hasUptimeFrom) {
      const { generatedAt: _g, asOf: _a, serverTime: _s, ...stable } = obj;
      if (hasUptimeFrom) {
        const { from: _f, ...stableUptime } = uptime as Record<string, unknown>;
        stable.uptime = stableUptime;
      }
      target = stable;
      hashSource = JSON.stringify(target);
    }
  }
  const hash = createHash('sha256').update(hashSource).digest('hex').slice(0, 16);
  return { etag: `r1:${hash}`, bytes };
}

/** Computes a compact, deterministic ETag from output, ignoring volatile top-level response timestamps. */
export function computeContentEtag(output: unknown): string {
  return computeContentEtagWithSize(output).etag;
}

/* 1. Per-session oversized export handoff buffer ------------------------------------------------- */

interface HandoffEntry {
  bytes: Uint8Array;
  busRev: number;
  expiresAt: number;
}

const DEFAULT_HANDOFF_TTL_MS = 15_000;
const DEFAULT_HANDOFF_MAX_BYTES = 4 * 1024 * 1024;

export class ExportHandoffCache {
  private readonly entries = new Map<string, HandoffEntry>();
  private readonly off: (() => void)[] = [];
  private totalBytes = 0;

  constructor(
    private readonly bus?: RealtimeBus,
    private readonly maxBytes = DEFAULT_HANDOFF_MAX_BYTES,
    private readonly ttlMs = DEFAULT_HANDOFF_TTL_MS,
  ) {
    if (bus) {
      this.off.push(bus.onControl(() => this.clear()));
      this.off.push(bus.onErase(() => this.clear()));
    }
  }

  static key(op: string, input: unknown, authzGeneration: number, protocolMinor: number): string {
    return `${op}|${authzGeneration}|${protocolMinor}|${canonicalInputKey(input)}`;
  }

  put(key: string, bytes: Uint8Array, busRev: number, nowMs = Date.now()): void {
    this.prune(nowMs);
    if (this.bus && this.bus.globalRevision() !== busRev) return;
    if (bytes.length > this.maxBytes) return;
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes -= prev.bytes.length;
      this.entries.delete(key);
    }
    while (this.totalBytes + bytes.length > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value as string;
      const oldest = this.entries.get(oldestKey);
      if (oldest) this.totalBytes -= oldest.bytes.length;
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { bytes, busRev, expiresAt: nowMs + this.ttlMs });
    this.totalBytes += bytes.length;
  }

  /** Consumes and returns buffered bytes if still fresh and the bus revision has not moved (one-shot handoff). */
  take(key: string, busRev: number, nowMs = Date.now()): Uint8Array | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - entry.bytes.length);
    if (entry.expiresAt <= nowMs || entry.busRev !== busRev) return null;
    return entry.bytes;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    this.clear();
  }

  private prune(nowMs: number): void {
    for (const [k, v] of this.entries) {
      if (v.expiresAt <= nowMs) {
        this.totalBytes = Math.max(0, this.totalBytes - v.bytes.length);
        this.entries.delete(k);
      }
    }
  }
}

/* 2. Dispatcher-level read memo + ETag cache ----------------------------------------------------- */

/**
 * Non-secret read operations whose backing data changes through committed mutations (which publish on
 * `RealtimeBus`). While `bus.globalRevision()` is unchanged and the short TTL holds, repeating the exact
 * same read for the same viewer returns the memoized output (or `notModified: true` when the client's
 * `etag` matches) with zero SQL queries.
 */
export const MEMOIZED_READ_OPS: ReadonlySet<string> = new Set([
  'home.overview',
  'home.shell',
  'conversations.bootstrap',
  'conversations.list',
  'chats.list',
  'chats.threads',
  'chats.unread',
  'messages.list',
  'messages.thread',
  'automations.list',
  'automations.runs',
  'audit.list',
  'notifications.inbox',
  'channels.list',
  'channels.people',
  'approvals.list',
  'prs.list',
  'runs.list',
  'work.needsYou',
  'watch.list',
  'changes.list',
  'widgets.list',
  'me.getPreferences',
  'files.summary',
]);

/**
 * Additional read operations that are safe for content-hash conditional `etag`/`notModified` even though
 * their upstream sources (hosts hub, external services, Docker containers, desk widgets) may change outside
 * `RealtimeBus`.
 */
export const ETAG_ONLY_READ_OPS: ReadonlySet<string> = new Set([
  'services.list',
  'hosts.fleet',
  'hosts.getServer',
  'hosts.status',
  'hosts.listAlerts',
  'things.page',
  'things.watch',
  'desk.screen.views',
  'desk.screens',
  'desk.get',
  'overview.views',
  'usage.list',
]);

export function mayMemoizeRead(op: string): boolean {
  return MEMOIZED_READ_OPS.has(op);
}

export function mayEmitEtag(op: string): boolean {
  return MEMOIZED_READ_OPS.has(op) || ETAG_ONLY_READ_OPS.has(op);
}

interface MemoEntry {
  output: unknown;
  etag: string;
  busRev: number;
  expiresAt: number;
  bytes: number;
}

const DEFAULT_MEMO_TTL_MS = 15_000;
const DEFAULT_MEMO_MAX_ENTRIES = 128;
const DEFAULT_MEMO_MAX_BYTES = 8 * 1024 * 1024;

function viewerCacheKey(principal: SessionPrincipal): string {
  const accountId = principal.account?.id ?? `peer:${principal.peerId}`;
  const member = principal.member
    ? `m:${principal.member.admin ? 1 : 0}:${principal.member.burrowId}:${principal.member.principalId}`
    : 'o';
  const assistant = principal.assistant ? `a:${principal.assistant.agentId}` : '';
  return `${accountId}|g${principal.authzGeneration}|${member}|${assistant}|p${principal.protocolMinor ?? 0}`;
}

export class ReadMemoCache {
  private readonly entries = new Map<string, MemoEntry>();
  private totalBytes = 0;
  private readonly off: (() => void)[] = [];

  constructor(
    private readonly bus: RealtimeBus,
    private readonly options: { ttlMs?: number; maxEntries?: number; maxBytes?: number } = {},
  ) {
    this.off.push(this.bus.onControl(() => this.clear()));
    this.off.push(this.bus.onErase(() => this.clear()));
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    this.clear();
  }

  key(principal: SessionPrincipal, op: string, input: unknown, locale: string): string {
    return `${viewerCacheKey(principal)}|${locale}|${op}|${canonicalInputKey(input)}`;
  }

  get(key: string, nowMs = Date.now()): { output: unknown; etag: string; bytes: number } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs || entry.busRev !== this.bus.globalRevision()) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
      return null;
    }
    // Touch LRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { output: entry.output, etag: entry.etag, bytes: entry.bytes };
  }

  set(key: string, output: unknown, busRev: number, nowMs = Date.now()): { etag: string; bytes: number } {
    const { etag, bytes } = computeContentEtagWithSize(output);
    const maxBytes = this.options.maxBytes ?? DEFAULT_MEMO_MAX_BYTES;
    const maxEntries = this.options.maxEntries ?? DEFAULT_MEMO_MAX_ENTRIES;
    const ttlMs = this.options.ttlMs ?? DEFAULT_MEMO_TTL_MS;
    // Skip caching if bus already moved while the handler ran, or if the entry alone exceeds 1 MiB.
    if (busRev !== this.bus.globalRevision() || bytes > Math.min(maxBytes, 1024 * 1024))
      return { etag, bytes };
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.bytes);
      this.entries.delete(key);
    }
    while ((this.entries.size >= maxEntries || this.totalBytes + bytes > maxBytes) && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value as string;
      const oldest = this.entries.get(oldestKey);
      if (oldest) this.totalBytes = Math.max(0, this.totalBytes - oldest.bytes);
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { output, etag, busRev, expiresAt: nowMs + ttlMs, bytes });
    this.totalBytes += bytes;
    return { etag, bytes };
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}
