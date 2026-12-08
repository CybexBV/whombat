/**
 * Warm in-memory + durable append-only JSONL session store for Digger.
 * Session ids carry the `digger:` prefix (`digger:<uuid>`), stored on disk without the prefix at
 * `<profile>/digger/sessions/<id>.jsonl`. Tolerates a torn last line after a crash and supports
 * durable forget (dropping the warm copy, removing the file, and ignoring late appends).
 */
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DIGGER_SESSION_PREFIX, isDiggerSessionId } from '@whombat/core';
import type { ModelMessage } from '../model/types.js';
import type {
  AppendMessageOptions,
  CompactSessionOptions,
  RecordAuxUsageOptions,
  SessionAuxUsageEntry,
  SessionCompactionEntry,
  SessionLogEntry,
  SessionMessageEntry,
  SessionMetaEntry,
  SessionResumeInfo,
  SessionStoreOptions,
} from './types.js';

const DEFAULT_MAX_WARM_SESSIONS = 64;
/** How many forgotten session ids are remembered (oldest go first), so a long-running engine doesn't grow forever. */
const MAX_FORGOTTEN_TRACKED = 1000;
/** The entry types and background tasks this version writes and reads; others come from a newer version. */
const KNOWN_ENTRY_TYPES = new Set(['meta', 'message', 'compaction', 'aux_usage']);
const KNOWN_AUX_TASKS = new Set(['background_review', 'background_compression']);
const SAFE_BARE_SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** Generates a new Digger session id (`digger:<uuid>`). */
export function createDiggerSessionId(): string {
  return `${DIGGER_SESSION_PREFIX}${randomUUID()}`;
}

/** Extracts and validates the bare `<id>` segment from a `digger:<id>` session id. */
export function stripDiggerSessionPrefix(sessionId: string): string {
  if (!isDiggerSessionId(sessionId)) {
    throw new Error(`Invalid Digger session id: ${JSON.stringify(sessionId)}`);
  }
  const bare = sessionId.slice(DIGGER_SESSION_PREFIX.length);
  if (!SAFE_BARE_SESSION_ID.test(bare) || bare === '.' || bare === '..') {
    throw new Error(`Unsafe Digger session id: ${JSON.stringify(sessionId)}`);
  }
  return bare;
}

/** Canonical on-disk JSONL path: `<profile>/digger/sessions/<id>.jsonl` (`<id>` without `digger:`). */
export function sessionFilePath(profileDir: string, sessionId: string): string {
  const bare = stripDiggerSessionPrefix(sessionId);
  return join(profileDir, 'digger', 'sessions', `${bare}.jsonl`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidModelMessage(value: unknown): value is ModelMessage {
  if (!isPlainObject(value)) return false;
  const role = value.role;
  if (role === 'user') {
    return typeof value.content === 'string' || Array.isArray(value.content);
  }
  if (role === 'assistant') {
    return value.content === null || typeof value.content === 'string' || Array.isArray(value.content);
  }
  if (role === 'tool') {
    return (
      typeof value.toolCallId === 'string' &&
      value.toolCallId.length > 0 &&
      (typeof value.content === 'string' || Array.isArray(value.content))
    );
  }
  return false;
}

/**
 * One line of a session log, read:
 * - `ok`: an entry this version knows.
 * - `unknown`: a well-formed entry of this format a newer version wrote (a type or a background task this one doesn't
 *   know): skipped and kept on disk, so going back to an older release and forward again loses nothing.
 * - `version`: an entry of another format version (a newer release's): the session can't be read here, and isn't cut.
 * - `invalid`: JSON that is no entry (a known type with bad fields, not an object): refused, and isn't cut.
 * - `syntax_error`: not JSON at all, the torn line a crash leaves mid-write.
 */
type ParsedSessionLine =
  | { kind: 'ok'; entry: SessionLogEntry }
  | { kind: 'unknown'; seq: number | null }
  | { kind: 'version' }
  | { kind: 'invalid' }
  | { kind: 'syntax_error' };

function parseSessionLine(raw: string): ParsedSessionLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'syntax_error' };
  }
  if (!isPlainObject(parsed)) return { kind: 'invalid' };
  if (parsed.v !== 1) return { kind: 'version' };
  const unknownType = typeof parsed.type === 'string' && !KNOWN_ENTRY_TYPES.has(parsed.type);
  const unknownTask =
    parsed.type === 'aux_usage' && typeof parsed.task === 'string' && !KNOWN_AUX_TASKS.has(parsed.task);
  if (unknownType || unknownTask) {
    const seq = typeof parsed.seq === 'number' && Number.isInteger(parsed.seq) ? parsed.seq : null;
    return { kind: 'unknown', seq };
  }
  const entry = knownSessionEntry(parsed);
  return entry ? { kind: 'ok', entry } : { kind: 'invalid' };
}

/** A `v: 1` entry of a known type with its fields checked, or null when they don't hold. */
function knownSessionEntry(parsed: Record<string, unknown>): SessionLogEntry | null {
  if (parsed.type === 'meta') {
    if (
      typeof parsed.sessionId !== 'string' ||
      !isDiggerSessionId(parsed.sessionId) ||
      typeof parsed.createdAtMs !== 'number' ||
      !Number.isFinite(parsed.createdAtMs)
    ) {
      return null;
    }
    return {
      v: 1,
      type: 'meta',
      sessionId: parsed.sessionId,
      createdAtMs: parsed.createdAtMs,
    };
  }

  if (parsed.type === 'message') {
    if (
      typeof parsed.seq !== 'number' ||
      !Number.isInteger(parsed.seq) ||
      parsed.seq < 1 ||
      typeof parsed.atMs !== 'number' ||
      !Number.isFinite(parsed.atMs) ||
      !isValidModelMessage(parsed.message)
    ) {
      return null;
    }
    if (parsed.dispatchId !== undefined && typeof parsed.dispatchId !== 'string') return null;
    return {
      v: 1,
      type: 'message',
      seq: parsed.seq,
      message: parsed.message,
      ...(parsed.dispatchId !== undefined ? { dispatchId: parsed.dispatchId } : {}),
      atMs: parsed.atMs,
    };
  }

  if (parsed.type === 'compaction') {
    if (
      typeof parsed.seq !== 'number' ||
      !Number.isInteger(parsed.seq) ||
      parsed.seq < 1 ||
      typeof parsed.atMs !== 'number' ||
      !Number.isFinite(parsed.atMs) ||
      !Array.isArray(parsed.messages) ||
      !parsed.messages.every((m) => isValidModelMessage(m))
    ) {
      return null;
    }
    if (parsed.summary !== undefined && typeof parsed.summary !== 'string') return null;
    if (parsed.dispatchId !== undefined && typeof parsed.dispatchId !== 'string') return null;
    if (
      parsed.compactedBeforeSeq !== undefined &&
      (typeof parsed.compactedBeforeSeq !== 'number' || !Number.isInteger(parsed.compactedBeforeSeq))
    ) {
      return null;
    }
    return {
      v: 1,
      type: 'compaction',
      seq: parsed.seq,
      messages: parsed.messages as ModelMessage[],
      ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
      ...(parsed.compactedBeforeSeq !== undefined ? { compactedBeforeSeq: parsed.compactedBeforeSeq } : {}),
      ...(parsed.dispatchId !== undefined ? { dispatchId: parsed.dispatchId } : {}),
      atMs: parsed.atMs,
    };
  }

  if (parsed.type === 'aux_usage') {
    if (
      (parsed.task !== 'background_review' && parsed.task !== 'background_compression') ||
      typeof parsed.model !== 'string' ||
      typeof parsed.atMs !== 'number' ||
      !Number.isFinite(parsed.atMs) ||
      !isPlainObject(parsed.usage) ||
      typeof parsed.usage.inputTokens !== 'number' ||
      typeof parsed.usage.outputTokens !== 'number'
    ) {
      return null;
    }
    if (parsed.dispatchId !== undefined && typeof parsed.dispatchId !== 'string') return null;
    return {
      v: 1,
      type: 'aux_usage',
      task: parsed.task,
      model: parsed.model,
      usage: parsed.usage as unknown as SessionAuxUsageEntry['usage'],
      ...(parsed.dispatchId !== undefined ? { dispatchId: parsed.dispatchId } : {}),
      atMs: parsed.atMs,
    };
  }

  return null;
}

/**
 * Appends whole lines or nothing. A failed append (a full disk) can leave part of a line behind; the next append would
 * be glued onto it, losing that line too and, once more follow, leaving a file that no longer opens. So a failed
 * append puts the file back to the length it had.
 */
async function appendWhole(filePath: string, payload: string): Promise<void> {
  // Only a file that isn't there yet counts as empty: when its length can't be read, nothing is cut back.
  const before = await stat(filePath).then(
    (st) => st.size,
    (err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? 0 : null),
  );
  try {
    await appendFile(filePath, payload, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    if (before !== null) await truncate(filePath, before).catch(() => {});
    throw err;
  }
}

export class SessionCorruptError extends Error {
  readonly sessionId: string;
  readonly lineNumber: number;

  constructor(sessionId: string, lineNumber: number, message?: string) {
    super(message ?? `Corrupt session log entry for ${sessionId} at line ${lineNumber}`);
    this.name = 'SessionCorruptError';
    this.sessionId = sessionId;
    this.lineNumber = lineNumber;
  }
}

/**
 * A session a newer release wrote in a format version this one can't read. Its file is left as it is, so that release
 * reads it again.
 */
export class SessionVersionError extends SessionCorruptError {
  constructor(sessionId: string, lineNumber: number) {
    super(sessionId, lineNumber, `Session ${sessionId} was written by a newer version (line ${lineNumber})`);
    this.name = 'SessionVersionError';
  }
}

/** Internal warm state shared across handles pointing at the same session id. */
interface WarmSessionState {
  readonly id: string;
  readonly createdAtMs: number;
  entries: SessionMessageEntry[];
  messages: ModelMessage[];
  nextSeq: number;
  revision: number;
  lastResumeInfo: SessionResumeInfo;
}

/** Live handle for one Digger session backed by a `SessionStore`. */
export class DiggerSession {
  readonly #store: SessionStore;
  readonly #state: WarmSessionState;

  constructor(store: SessionStore, state: WarmSessionState) {
    this.#store = store;
    this.#state = state;
  }

  get id(): string {
    return this.#state.id;
  }

  get createdAtMs(): number {
    return this.#state.createdAtMs;
  }

  /** Monotonic revision incremented on every append or compaction (for optimistic concurrency). */
  get revision(): number {
    return this.#state.revision;
  }

  /** Information about how this session was last opened/resumed. */
  get resumeInfo(): SessionResumeInfo {
    return this.#state.lastResumeInfo;
  }

  /** Snapshot of the session's model messages in append order. */
  get messages(): readonly ModelMessage[] {
    return this.#state.messages.slice();
  }

  /** Snapshot of metadata-bearing message entries (including `dispatchId` and `seq`). */
  get entries(): readonly SessionMessageEntry[] {
    return this.#state.entries.slice();
  }

  get length(): number {
    return this.#state.messages.length;
  }

  /** Appends one message to memory and the append-only JSONL file (ignored if forgotten). */
  async append(
    message: ModelMessage,
    options: AppendMessageOptions = {},
  ): Promise<SessionMessageEntry | null> {
    const added = await this.appendMany([message], options);
    return added[0] ?? null;
  }

  /** Appends a batch of messages in order in a single disk write (ignored if forgotten). */
  async appendMany(
    messages: readonly ModelMessage[],
    options: AppendMessageOptions = {},
  ): Promise<readonly SessionMessageEntry[]> {
    return await this.#store._appendBatch(this.#state, messages, options);
  }

  /**
   * Commits a compacted message history as an append-only compaction checkpoint so cold resumes use
   * the compacted history while earlier raw messages stay searchable. Returns false if forgotten or
   * if `expectedRevision` no longer matches.
   */
  async replaceCompacted(
    messages: readonly ModelMessage[],
    options: CompactSessionOptions = {},
  ): Promise<boolean> {
    return await this.#store._compact(this.#state, messages, options);
  }
}

/**
 * Manages Digger sessions in memory (warm cache) and on disk (`<profile>/digger/sessions/<id>.jsonl`).
 */
export class SessionStore {
  readonly profileDir: string;
  readonly #maxWarm: number;
  readonly #now: () => number;
  readonly #warm = new Map<string, WarmSessionState>();
  readonly #forgotten = new Set<string>();
  readonly #dirReady = new Set<string>();
  readonly #writeQueues = new Map<string, Promise<void>>();
  readonly #evictedListeners = new Set<(sessionId: string) => void>();

  constructor(profileDir: string, options: SessionStoreOptions = {}) {
    this.profileDir = profileDir;
    this.#maxWarm = Math.max(1, options.maxWarmSessions ?? DEFAULT_MAX_WARM_SESSIONS);
    this.#now = options.now ?? Date.now;
  }

  pathFor(sessionId: string): string {
    return sessionFilePath(this.profileDir, sessionId);
  }

  /**
   * Calls `listener` with every session the warm cache lets go of to stay within its size, so what others keep per
   * session can go with it. Returns how to stop.
   */
  onEvicted(listener: (sessionId: string) => void): () => void {
    this.#evictedListeners.add(listener);
    return () => {
      this.#evictedListeners.delete(listener);
    };
  }

  hasWarm(sessionId: string): boolean {
    return this.#warm.has(sessionId);
  }

  isForgotten(sessionId: string): boolean {
    return this.#forgotten.has(sessionId);
  }

  /** Creates a brand-new `digger:<uuid>` session, writes its meta header to disk, and caches it warm. */
  async create(explicitId?: string): Promise<DiggerSession> {
    const sessionId = explicitId ?? createDiggerSessionId();
    // Validate format and path safety before touching disk.
    const filePath = this.pathFor(sessionId);
    this.#forgotten.delete(sessionId);

    const createdAtMs = this.#now();
    const meta: SessionMetaEntry = {
      v: 1,
      type: 'meta',
      sessionId,
      createdAtMs,
    };

    const state: WarmSessionState = {
      id: sessionId,
      createdAtMs,
      entries: [],
      messages: [],
      nextSeq: 1,
      revision: 0,
      lastResumeInfo: { fromWarmCache: false, recoveredTornLine: false },
    };

    await this.#enqueueFileOp(sessionId, async () => {
      if (this.#forgotten.has(sessionId)) return;
      await this.#ensureDir(dirname(filePath));
      await writeFile(filePath, `${JSON.stringify(meta)}\n`, { encoding: 'utf8', mode: 0o600 });
    });

    if (!this.#forgotten.has(sessionId)) {
      this.#putWarm(state);
    }
    return new DiggerSession(this, state);
  }

  /**
   * Resumes a `digger:<id>` session from the warm cache if present, else from disk.
   * Returns `null` if the session was forgotten or does not exist on disk.
   * Tolerates a torn last line from a crash and truncates the corrupt tail in place.
   */
  async resume(sessionId: string): Promise<DiggerSession | null> {
    if (!isDiggerSessionId(sessionId)) return null;
    // Validate safe filename even before lookup.
    const filePath = this.pathFor(sessionId);

    if (this.#forgotten.has(sessionId)) return null;

    const cached = this.#warm.get(sessionId);
    if (cached) {
      // Refresh LRU recency.
      this.#warm.delete(sessionId);
      this.#warm.set(sessionId, cached);
      cached.lastResumeInfo = { fromWarmCache: true, recoveredTornLine: false };
      return new DiggerSession(this, cached);
    }

    // Wait for any in-flight file op for this session before reading from disk.
    await (this.#writeQueues.get(sessionId) ?? Promise.resolve()).catch(() => {});
    if (this.#forgotten.has(sessionId)) return null;

    let buf: Buffer;
    try {
      buf = await readFile(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }

    const lines: { text: string; endByte: number; hadNewline: boolean }[] = [];
    let offset = 0;
    while (offset < buf.length) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl === -1) {
        const text = buf.subarray(offset).toString('utf8');
        if (text.trim().length > 0) {
          lines.push({ text, endByte: buf.length, hadNewline: false });
        }
        break;
      }
      const text = buf.subarray(offset, nl).toString('utf8');
      if (text.trim().length > 0) {
        lines.push({ text, endByte: nl + 1, hadNewline: true });
      }
      offset = nl + 1;
    }

    let createdAtMs = this.#now();
    let sawValidEntry = false;
    let recoveredTornLine = false;
    let lastValidEndByte = 0;
    let lastValidHadNewline = true;
    let maxSeq = 0;
    let revision = 0;
    const entries: SessionMessageEntry[] = [];
    const messages: ModelMessage[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const read = parseSessionLine(line.text);
      if (read.kind === 'syntax_error') {
        // Only a crash's torn last line is cut away: never a line that is whole JSON.
        if (i === lines.length - 1) {
          recoveredTornLine = true;
          break;
        }
        throw new SessionCorruptError(sessionId, i + 1);
      }
      if (read.kind === 'version') throw new SessionVersionError(sessionId, i + 1);
      if (read.kind === 'invalid') throw new SessionCorruptError(sessionId, i + 1);
      sawValidEntry = true;
      lastValidEndByte = line.endByte;
      lastValidHadNewline = line.hadNewline;
      if (read.kind === 'unknown') {
        // A newer version's entry stays in the file; its sequence number isn't given out again.
        if (read.seq !== null && read.seq > maxSeq) maxSeq = read.seq;
        continue;
      }
      const parsed = read.entry;

      if (parsed.type === 'meta') {
        createdAtMs = parsed.createdAtMs;
      } else if (parsed.type === 'message') {
        entries.push(parsed);
        messages.push(parsed.message);
        if (parsed.seq > maxSeq) maxSeq = parsed.seq;
        revision += 1;
      } else if (parsed.type === 'compaction') {
        messages.length = 0;
        messages.push(...parsed.messages);
        if (parsed.seq > maxSeq) maxSeq = parsed.seq;
        revision += 1;
      }
    }

    if (!sawValidEntry || this.#forgotten.has(sessionId)) {
      // File had only empty bytes or a single torn header line, or was forgotten while reading.
      return null;
    }

    if (recoveredTornLine || !lastValidHadNewline) {
      await this.#enqueueFileOp(sessionId, async () => {
        if (this.#forgotten.has(sessionId)) return;
        if (recoveredTornLine) {
          await truncate(filePath, lastValidEndByte);
        } else {
          // Ensure the next append starts cleanly on a new line.
          await appendFile(filePath, '\n', 'utf8');
        }
      });
    }

    if (this.#forgotten.has(sessionId)) {
      return null;
    }

    const state: WarmSessionState = {
      id: sessionId,
      createdAtMs,
      entries,
      messages,
      nextSeq: maxSeq + 1,
      revision,
      lastResumeInfo: { fromWarmCache: false, recoveredTornLine },
    };
    this.#putWarm(state);
    return new DiggerSession(this, state);
  }

  /**
   * Forgets a session for the server's session-forget path:
   * drops the warm copy, removes the file from disk, and ignores late appends for this id.
   */
  async forget(sessionId: string): Promise<void> {
    if (!isDiggerSessionId(sessionId)) return;
    const filePath = this.pathFor(sessionId);
    this.#forgotten.delete(sessionId);
    this.#forgotten.add(sessionId);
    // Only the newest are remembered, as the warm store does: a forgotten session's late writes come within moments,
    // not after a thousand more forgets.
    while (this.#forgotten.size > MAX_FORGOTTEN_TRACKED) {
      const oldest = this.#forgotten.values().next().value;
      if (oldest === undefined) break;
      this.#forgotten.delete(oldest);
    }
    this.#warm.delete(sessionId);

    await this.#enqueueFileOp(sessionId, async () => {
      await rm(filePath, { force: true });
    });
  }

  /** Drops one session from memory without deleting its file on disk. */
  evictWarm(sessionId: string): void {
    this.#warm.delete(sessionId);
  }

  /** Drops all warm sessions from memory without deleting files on disk. */
  clearWarm(): void {
    this.#warm.clear();
  }

  /** Lists all Digger session ids currently stored on disk (excluding forgotten ids). */
  async listIds(): Promise<string[]> {
    const dir = join(this.profileDir, 'digger', 'sessions');
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const ids: string[] = [];
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const bare = name.slice(0, -'.jsonl'.length);
      if (!SAFE_BARE_SESSION_ID.test(bare)) continue;
      const full = `${DIGGER_SESSION_PREFIX}${bare}`;
      if (!this.#forgotten.has(full)) ids.push(full);
    }
    ids.sort();
    return ids;
  }

  /** @internal Appends messages to warm memory and disk atomically while respecting `forget()`. */
  async _appendBatch(
    state: WarmSessionState,
    messages: readonly ModelMessage[],
    options: AppendMessageOptions,
  ): Promise<readonly SessionMessageEntry[]> {
    if (messages.length === 0 || this.#forgotten.has(state.id)) return [];

    const atMs = options.atMs ?? this.#now();
    const added: SessionMessageEntry[] = [];
    let payload = '';

    for (const message of messages) {
      const entry: SessionMessageEntry = {
        v: 1,
        type: 'message',
        seq: state.nextSeq++,
        message,
        ...(options.dispatchId !== undefined ? { dispatchId: options.dispatchId } : {}),
        atMs,
      };
      added.push(entry);
      payload += `${JSON.stringify(entry)}\n`;
    }

    const filePath = this.pathFor(state.id);
    await this.#enqueueFileOp(state.id, async () => {
      if (this.#forgotten.has(state.id)) return;
      await this.#ensureDir(dirname(filePath));
      await appendWhole(filePath, payload);
    });

    if (this.#forgotten.has(state.id)) {
      return [];
    }

    for (const entry of added) {
      state.entries.push(entry);
      state.messages.push(entry.message);
    }
    // One step per message, as a cold resume counts them, so a revision means the same warm and cold.
    state.revision += added.length;
    this.#putWarm(state);
    return added;
  }

  /** @internal Appends a compaction checkpoint and replaces the active warm message list. */
  async _compact(
    state: WarmSessionState,
    messages: readonly ModelMessage[],
    options: CompactSessionOptions,
  ): Promise<boolean> {
    if (this.#forgotten.has(state.id)) return false;
    if (options.expectedRevision !== undefined && state.revision !== options.expectedRevision) {
      return false;
    }

    const atMs = options.atMs ?? this.#now();
    const compactedBeforeSeq = Math.max(0, state.nextSeq - 1);
    const entry: SessionCompactionEntry = {
      v: 1,
      type: 'compaction',
      seq: state.nextSeq++,
      messages: messages.slice(),
      ...(options.summary !== undefined ? { summary: options.summary } : {}),
      ...(compactedBeforeSeq > 0 ? { compactedBeforeSeq } : {}),
      ...(options.dispatchId !== undefined ? { dispatchId: options.dispatchId } : {}),
      atMs,
    };
    const payload = `${JSON.stringify(entry)}\n`;

    const filePath = this.pathFor(state.id);
    let applied = false;
    await this.#enqueueFileOp(state.id, async () => {
      if (this.#forgotten.has(state.id)) return;
      if (options.expectedRevision !== undefined && state.revision !== options.expectedRevision) {
        return;
      }
      await this.#ensureDir(dirname(filePath));
      await appendWhole(filePath, payload);
      state.messages.length = 0;
      state.messages.push(...entry.messages);
      state.revision += 1;
      applied = true;
    });

    if (!applied || this.#forgotten.has(state.id)) {
      return false;
    }
    this.#putWarm(state);
    return true;
  }

  /** Appends an auxiliary usage entry (post-answer review or background compression) to a session log. */
  async recordAuxUsage(sessionId: string, options: RecordAuxUsageOptions): Promise<void> {
    if (!isDiggerSessionId(sessionId) || this.#forgotten.has(sessionId)) return;
    const filePath = this.pathFor(sessionId);
    const entry: SessionAuxUsageEntry = {
      v: 1,
      type: 'aux_usage',
      task: options.task,
      model: options.model,
      usage: options.usage,
      ...(options.dispatchId !== undefined ? { dispatchId: options.dispatchId } : {}),
      atMs: options.atMs ?? this.#now(),
    };
    const payload = `${JSON.stringify(entry)}\n`;
    await this.#enqueueFileOp(sessionId, async () => {
      if (this.#forgotten.has(sessionId)) return;
      await this.#ensureDir(dirname(filePath));
      await appendWhole(filePath, payload);
    });
  }

  #putWarm(state: WarmSessionState): void {
    this.#warm.delete(state.id);
    this.#warm.set(state.id, state);
    while (this.#warm.size > this.#maxWarm) {
      const oldest = this.#warm.keys().next().value;
      if (oldest === undefined) break;
      this.#warm.delete(oldest);
      for (const listener of this.#evictedListeners) {
        try {
          listener(oldest);
        } catch {
          // A listener's failure never stops the cache from staying within its size.
        }
      }
    }
  }

  async #ensureDir(dir: string): Promise<void> {
    if (this.#dirReady.has(dir)) return;
    await mkdir(dir, { recursive: true });
    this.#dirReady.add(dir);
  }

  async #enqueueFileOp(sessionId: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.#writeQueues.get(sessionId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.#writeQueues.set(sessionId, next);
    try {
      await next;
    } finally {
      if (this.#writeQueues.get(sessionId) === next) {
        this.#writeQueues.delete(sessionId);
      }
    }
  }
}
