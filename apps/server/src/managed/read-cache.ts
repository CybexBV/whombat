/**
 * Bounded in-memory caches for session reads:
 *
 * 1. `ExportHandoffCache` (per-session): when a read result exceeds the CONTROL frame ceiling and the
 *    server responds with `too_large` (`use_export_stream`), we briefly retain the already-encoded JSON
 *    bytes so the client's immediate `open{kind: 'export'}` streams them directly without running every
 *    DB query a second time.
 * 2. `ReadMemoCache` (per-dispatcher): bounded LRU + single-flight read cache keeping validated
 *    `(outputJson, etag, bytes)` for allowlisted non-secret read operations. Invalidated synchronously
 *    on relevant `RealtimeBus` frames, authorization changes, locale changes, and GDPR erasures, with a
 *    short TTL ceiling so time-sensitive fields never go stale. Per-request ids and allowlisted deflate
 *    are always applied per request, never shared across requests.
 */
import { createHash, randomBytes } from 'node:crypto';
import { SESSION_MAX_CONTROL_BYTES, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES } from '@whombat/protocol';
import { RequestId, SessionEncodeError } from '@whombat/protocol/session';
import { REVISION_IGNORED_EVENTS, type RealtimeBus } from '../realtime/bus';
import type { SessionPrincipal } from './trust';
import { compressControlPayload } from './wire-compression';

const utf8Encoder = new TextEncoder();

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
 * Checks that `value` strictly satisfies `@whombat/core/domain`'s `JsonValue` schema
 * (finite numbers, plain objects/arrays only, no `undefined`, no enumerable symbols, no own `__proto__`).
 * Returns `false` on any violation or excessive nesting so callers fall back to `encodeSessionMessage`.
 */
export function isValidJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 128) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!isValidJsonValue(value[i], depth + 1)) return false;
    }
    return true;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  const obj = value as Record<string, unknown>;
  const syms = Object.getOwnPropertySymbols(obj);
  for (let i = 0; i < syms.length; i++) {
    if (Object.prototype.propertyIsEnumerable.call(obj, syms[i] as symbol)) return false;
  }
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as string;
    if (k === '__proto__') return false;
    if (!isValidJsonValue(obj[k], depth + 1)) return false;
  }
  return true;
}

/**
 * Computes a deterministic content ETag from already-serialized JSON, stripping volatile
 * top-level timestamps (`generatedAt`, `asOf`, `serverTime`, `uptime.from`).
 */
export function etagFromJson(output: unknown, rawSerialized: string): string {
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
  return `r1:${hash}`;
}

/**
 * Computes a compact, deterministic ETag and UTF-8 JSON byte length from output, ignoring volatile
 * top-level response timestamps. Includes `outputJson` only when `output` strictly passes `JsonValue`
 * validation so callers can safely splice it into a `ResultMessage`.
 */
export function computeContentEtagWithSize(output: unknown): {
  etag: string;
  bytes: number;
  outputJson?: string;
} {
  let rawSerialized: string;
  let valid = false;
  try {
    valid = isValidJsonValue(output ?? null);
    rawSerialized = JSON.stringify(output ?? null);
  } catch {
    return { etag: `r1:${randomBytes(8).toString('hex')}`, bytes: 0 };
  }
  if (typeof rawSerialized !== 'string') {
    return { etag: `r1:${randomBytes(8).toString('hex')}`, bytes: 0 };
  }
  const bytes = Buffer.byteLength(rawSerialized, 'utf8');
  const etag = etagFromJson(output, rawSerialized);
  return valid ? { etag, bytes, outputJson: rawSerialized } : { etag, bytes };
}

interface SerializedOutput {
  outputJson: string;
  etag: string;
  bytes: number;
  memBytes: number;
}

function serializeValidatedOutput(output: unknown): SerializedOutput | null {
  try {
    const normalized = output ?? null;
    if (!isValidJsonValue(normalized)) return null;
    const outputJson = JSON.stringify(normalized);
    if (typeof outputJson !== 'string') return null;
    const bytes = Buffer.byteLength(outputJson, 'utf8');
    const etag = etagFromJson(normalized, outputJson);
    const memBytes = outputJson.length * 2 + 128;
    return { outputJson, etag, bytes, memBytes };
  } catch {
    return null;
  }
}

/**
 * Encodes a `result{kind: 'ok'}` CONTROL payload around a pre-validated `outputJson` string,
 * validating `id`, `etag`, and `maxBytes` identically to `encodeSessionMessage`.
 */
export function encodeSplicedResultPayload(
  id: string,
  outputJson: string,
  etag: string | undefined,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  if (!RequestId.safeParse(id).success) {
    throw new SessionEncodeError('invalid result: id');
  }
  if (etag !== undefined && (typeof etag !== 'string' || etag.length < 1 || etag.length > 128)) {
    throw new SessionEncodeError('invalid result: etag');
  }
  const json =
    etag !== undefined
      ? `{"t":"result","id":${JSON.stringify(id)},"kind":"ok","output":${outputJson},"etag":${JSON.stringify(etag)}}`
      : `{"t":"result","id":${JSON.stringify(id)},"kind":"ok","output":${outputJson}}`;
  const payload = utf8Encoder.encode(json);
  if (payload.length > maxBytes) {
    throw new SessionEncodeError(`control message of ${payload.length} bytes exceeds ${maxBytes}`);
  }
  return payload;
}

/**
 * Encodes a `result{kind: 'ok', output: null, etag, notModified: true}` CONTROL payload,
 * validating `id`, `etag`, and `maxBytes` identically to `encodeSessionMessage`.
 */
export function encodeSplicedNotModifiedPayload(
  id: string,
  etag: string,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  if (!RequestId.safeParse(id).success) {
    throw new SessionEncodeError('invalid result: id');
  }
  if (typeof etag !== 'string' || etag.length < 1 || etag.length > 128) {
    throw new SessionEncodeError('invalid result: etag');
  }
  const json = `{"t":"result","id":${JSON.stringify(id)},"kind":"ok","output":null,"etag":${JSON.stringify(etag)},"notModified":true}`;
  const payload = utf8Encoder.encode(json);
  if (payload.length > maxBytes) {
    throw new SessionEncodeError(`control message of ${payload.length} bytes exceeds ${maxBytes}`);
  }
  return payload;
}

export interface SplicedResult {
  /** The CONTROL payload: byte-identical to `encodeSessionMessage` of the same result message. */
  payload: Uint8Array;
  /** Per-request raw DEFLATE (null: send plain). Never shared across request ids. */
  compressed: Uint8Array | null;
  notModified: boolean;
}

/**
 * Splices one request's `id`, conditional `etag`/`notModified`, and per-request raw DEFLATE around
 * a validated cached `(outputJson, etag, bytes)` entry.
 */
export function spliceResult(
  id: string,
  read: Pick<CachedReadEntry, 'outputJson' | 'etag' | 'bytes'>,
  clientEtag: string | undefined,
  options: { etag?: boolean; deflate?: boolean } = {},
): SplicedResult {
  const ceiling =
    options.deflate === false ? SESSION_MAX_CONTROL_BYTES : SESSION_MAX_DECOMPRESSED_CONTROL_BYTES;
  const emitEtag = (options.etag ?? true) && read.bytes >= ETAG_MIN_BYTES;
  if (emitEtag && clientEtag && clientEtag === read.etag) {
    return {
      payload: encodeSplicedNotModifiedPayload(id, read.etag, ceiling),
      compressed: null,
      notModified: true,
    };
  }
  const payload = encodeSplicedResultPayload(id, read.outputJson, emitEtag ? read.etag : undefined, ceiling);
  return {
    payload,
    compressed: options.deflate === false ? null : compressControlPayload(payload),
    notModified: false,
  };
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

export interface CachedReadEntry {
  outputJson: string;
  etag: string;
  /** UTF-8 byte length of `outputJson` (compared against `ETAG_MIN_BYTES`). */
  bytes: number;
  busRev: number;
}

interface MemoEntry extends CachedReadEntry {
  expiresAt: number;
  /** Accounted in-memory bytes (UTF-16 string size + map entry overhead). */
  memBytes: number;
  globalEpoch: number;
  runEpoch: number;
  runProgressIndependent: boolean;
}

interface FlightResult<T> {
  value: T;
  entry: CachedReadEntry | null;
}

export interface ReadMemoReadOptions<T> {
  nowMs?: number;
  signal?: AbortSignal;
  /** Selects whether a computed result may be cached and extracts its JSON payload. */
  extract?: (value: T) => { cacheable: boolean; output: unknown };
}

export type ReadMemoOutcome<T> =
  | { kind: 'cached'; entry: CachedReadEntry }
  | { kind: 'computed'; leader: boolean; value: T; entry: CachedReadEntry | null };

const DEFAULT_MEMO_TTL_MS = 15_000;
const DEFAULT_MEMO_MAX_ENTRIES = 128;
const DEFAULT_MEMO_MAX_BYTES = 8 * 1024 * 1024;
const SINGLE_ENTRY_MAX_BYTES = 1024 * 1024;

/** Live run-progress frames that do not change visible audit rows (text != null) or channel listings. */
const RUN_PROGRESS_EVENTS: ReadonlySet<string> = new Set(['run.log', 'run.updated']);

/**
 * Memoized reads whose outputs do not depend on `run.log` or `run.updated` alone: listed audit events
 * always emit `audit.appended`, and channel listing changes (channels, messages, unreads, dispatches,
 * membership, preferences) emit their own frames or bump the bus revision.
 */
export const RUN_PROGRESS_INDEPENDENT_OPS: ReadonlySet<string> = new Set(['channels.list', 'audit.list']);

const RUN_INDEPENDENT_PREFIX = 'r\u0000';
const ALL_EVENTS_PREFIX = 'a\u0000';

function viewerCacheKey(principal: SessionPrincipal): string {
  const accountId = principal.account?.id ?? `peer:${principal.peerId}`;
  const member = principal.member
    ? `m:${principal.member.admin ? 1 : 0}:${principal.member.burrowId}:${principal.member.principalId}`
    : 'o';
  const assistant = principal.assistant ? `a:${principal.assistant.agentId}` : '';
  return `${accountId}\u0000g${principal.authzGeneration}\u0000${member}\u0000${assistant}\u0000p${principal.protocolMinor ?? 0}`;
}

export class ReadMemoCache {
  private readonly entries = new Map<string, MemoEntry>();
  private readonly inflight = new Map<string, Promise<FlightResult<unknown>>>();
  private totalBytes = 0;
  private clearGeneration = 0;
  private globalEpoch = 0;
  private runEpoch = 0;
  private seenRev: number;
  private readonly off: (() => void)[] = [];
  computes = 0;
  joins = 0;
  hits = 0;

  constructor(
    private readonly bus: RealtimeBus,
    private readonly options: { ttlMs?: number; maxEntries?: number; maxBytes?: number } = {},
  ) {
    this.seenRev = this.bus.globalRevision();
    this.off.push(this.bus.onControl(() => this.clear()));
    this.off.push(this.bus.onErase(() => this.clear()));
    this.off.push(
      this.bus.onFrame(({ event }) => {
        const rev = this.bus.globalRevision();
        if (REVISION_IGNORED_EVENTS.has(event.type)) {
          if (rev !== this.seenRev) this.invalidateGlobal(rev);
          return;
        }
        // Any revision gap means a zero-frame commit, control/erase, or an earlier listener read during
        // publication before this listener ran. All of those fail closed.
        if (rev !== this.seenRev + 1) {
          this.invalidateGlobal(rev);
          return;
        }
        if (RUN_PROGRESS_EVENTS.has(event.type)) {
          this.seenRev = rev;
          this.runEpoch += 1;
          return;
        }
        this.invalidateGlobal(rev);
      }),
    );
  }

  private invalidateGlobal(rev: number): void {
    this.globalEpoch += 1;
    this.seenRev = rev;
    if (this.entries.size > 0) {
      this.entries.clear();
      this.totalBytes = 0;
    }
  }

  private syncRevision(): void {
    const rev = this.bus.globalRevision();
    if (rev !== this.seenRev) this.invalidateGlobal(rev);
  }

  /** Registers an external invalidation unsubscribe callback cleaned up by `close()`. */
  addCleanup(off: () => void): void {
    this.off.push(off);
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    this.clear();
  }

  key(principal: SessionPrincipal, op: string, input: unknown, locale: string): string {
    const scope = RUN_PROGRESS_INDEPENDENT_OPS.has(op) ? RUN_INDEPENDENT_PREFIX : ALL_EVENTS_PREFIX;
    return `${scope}${viewerCacheKey(principal)}\u0000${locale}\u0000${op}\u0000${canonicalInputKey(input)}`;
  }

  /** Synchronous LRU cache hit returning the validated `(outputJson, etag, bytes)` entry without parsing JSON. */
  getEntry(key: string, nowMs = Date.now()): CachedReadEntry | null {
    this.syncRevision();
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (
      entry.expiresAt <= nowMs ||
      entry.globalEpoch !== this.globalEpoch ||
      (!entry.runProgressIndependent && entry.runEpoch !== this.runEpoch)
    ) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.memBytes);
      return null;
    }
    this.hits += 1;
    // Touch LRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * Backwards-compatible synchronous lookup returning `{ output, outputJson, etag, bytes }`.
   * `output` is lazily parsed on access so callers checking hit presence or reading `outputJson` pay zero `JSON.parse`.
   */
  get(
    key: string,
    nowMs = Date.now(),
  ): { output: unknown; outputJson: string; etag: string; bytes: number } | null {
    const entry = this.getEntry(key, nowMs);
    if (!entry) return null;
    let parsed: unknown;
    let hasParsed = false;
    return {
      get output(): unknown {
        if (!hasParsed) {
          parsed = JSON.parse(entry.outputJson);
          hasParsed = true;
        }
        return parsed;
      },
      outputJson: entry.outputJson,
      etag: entry.etag,
      bytes: entry.bytes,
    };
  }

  set(
    key: string,
    output: unknown,
    busRev: number,
    nowMs = Date.now(),
  ): { etag: string; bytes: number; outputJson?: string } {
    const serialized = serializeValidatedOutput(output);
    if (!serialized) {
      const fallback = computeContentEtagWithSize(output);
      return { etag: fallback.etag, bytes: fallback.bytes };
    }
    this.keep(
      key,
      {
        outputJson: serialized.outputJson,
        etag: serialized.etag,
        bytes: serialized.bytes,
        busRev,
      },
      serialized.memBytes,
      this.clearGeneration,
      nowMs,
    );
    return { etag: serialized.etag, bytes: serialized.bytes, outputJson: serialized.outputJson };
  }

  /**
   * Bounded single-flight read: returns a cached entry immediately on hit, or coalesces concurrent
   * misses for the exact same `(memoKey, busRev, clearGeneration)` into one computation.
   * A caller's `signal` rejects only that caller without stopping the shared computation for others.
   */
  async read<T>(
    memoKey: string,
    compute: () => Promise<T>,
    options: ReadMemoReadOptions<T> = {},
  ): Promise<ReadMemoOutcome<T>> {
    const nowMs = options.nowMs ?? Date.now();
    const signal = options.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new Error('aborted');
    }
    const cached = this.getEntry(memoKey, nowMs);
    if (cached) {
      return { kind: 'cached', entry: cached };
    }

    const busRev = this.bus.globalRevision();
    const clearGen = this.clearGeneration;
    const flightKey = `${memoKey}\u0000${busRev}\u0000${clearGen}`;
    let flight = this.inflight.get(flightKey) as Promise<FlightResult<T>> | undefined;
    let leader = false;
    if (flight) {
      this.joins += 1;
    } else {
      leader = true;
      this.computes += 1;
      let settled = false;
      let started: Promise<FlightResult<T>> | undefined;
      started = (async (): Promise<FlightResult<T>> => {
        try {
          const value = await compute();
          const extracted = options.extract ? options.extract(value) : { cacheable: true, output: value };
          if (!extracted.cacheable) {
            return { value, entry: null };
          }
          const serialized = serializeValidatedOutput(extracted.output);
          if (!serialized) {
            return { value, entry: null };
          }
          const entry: CachedReadEntry = {
            outputJson: serialized.outputJson,
            etag: serialized.etag,
            bytes: serialized.bytes,
            busRev,
          };
          this.keep(memoKey, entry, serialized.memBytes, clearGen, nowMs);
          return { value, entry };
        } finally {
          settled = true;
          if (started && this.inflight.get(flightKey) === started) {
            this.inflight.delete(flightKey);
          }
        }
      })();
      started.catch(() => {});
      if (!settled) {
        this.inflight.set(flightKey, started as Promise<FlightResult<unknown>>);
      }
      flight = started;
    }

    const result = signal ? await awaitWithSignal(flight, signal) : await flight;
    return { kind: 'computed', leader, value: result.value, entry: result.entry };
  }

  private keep(key: string, entry: CachedReadEntry, memBytes: number, clearGen: number, nowMs: number): void {
    this.syncRevision();
    const maxBytes = this.options.maxBytes ?? DEFAULT_MEMO_MAX_BYTES;
    const maxEntries = this.options.maxEntries ?? DEFAULT_MEMO_MAX_ENTRIES;
    const ttlMs = this.options.ttlMs ?? DEFAULT_MEMO_TTL_MS;
    // Never cache stale flights (after any bus revision bump, control event, locale change, or erasure)
    // or oversized entries exceeding the single-entry or cache byte cap.
    if (
      entry.busRev !== this.seenRev ||
      clearGen !== this.clearGeneration ||
      entry.bytes > Math.min(maxBytes, SINGLE_ENTRY_MAX_BYTES) ||
      memBytes > maxBytes
    ) {
      return;
    }
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.memBytes);
      this.entries.delete(key);
    }
    while (
      (this.entries.size >= maxEntries || this.totalBytes + memBytes > maxBytes) &&
      this.entries.size > 0
    ) {
      const oldestKey = this.entries.keys().next().value as string;
      const oldest = this.entries.get(oldestKey);
      if (oldest) this.totalBytes = Math.max(0, this.totalBytes - oldest.memBytes);
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, {
      ...entry,
      expiresAt: nowMs + ttlMs,
      memBytes,
      globalEpoch: this.globalEpoch,
      runEpoch: this.runEpoch,
      runProgressIndependent: key.startsWith(RUN_INDEPENDENT_PREFIX),
    });
    this.totalBytes += memBytes;
  }

  clear(): void {
    this.clearGeneration += 1;
    this.globalEpoch += 1;
    this.seenRev = this.bus.globalRevision();
    this.entries.clear();
    this.inflight.clear();
    this.totalBytes = 0;
  }

  stats(): {
    entries: number;
    bytes: number;
    inflight: number;
    computes: number;
    joins: number;
    hits: number;
  } {
    return {
      entries: this.entries.size,
      bytes: this.totalBytes,
      inflight: this.inflight.size,
      computes: this.computes,
      joins: this.joins,
      hits: this.hits,
    };
  }
}

function awaitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}
