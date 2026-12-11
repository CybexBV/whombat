/**
 * Durable append-only per-dispatch write record at `<profile>/digger/writes/<dispatchId>.jsonl`.
 * Each append flushes via `datasync` before resolving so a kill immediately after a side effect
 * leaves the preceding `start` line on disk and fails closed on retry.
 */
import { mkdir, open, readFile, rm, truncate } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ModelContentBlock } from '../model/types.js';
import { digestToolInput } from './digest.js';
import type {
  CompletedWrite,
  UncertainWrite,
  WriteRecordEntry,
  WriteRecordInspection,
  WriteResultEntry,
  WriteStartEntry,
} from './types.js';

const SAFE_DISPATCH_ID = /^[A-Za-z0-9._-]{1,200}$/;

/** Validates a dispatch id so it can never escape `<profile>/digger/writes/`. */
export function validateDispatchId(dispatchId: string): string {
  if (
    typeof dispatchId !== 'string' ||
    !SAFE_DISPATCH_ID.test(dispatchId) ||
    dispatchId === '.' ||
    dispatchId === '..'
  ) {
    throw new Error(`Invalid dispatch id for write record: ${JSON.stringify(dispatchId)}`);
  }
  return dispatchId;
}

/** Canonical on-disk path for one dispatch's write record: `<profile>/digger/writes/<dispatchId>.jsonl`. */
export function writeRecordPath(profileDir: string, dispatchId: string): string {
  return join(profileDir, 'digger', 'writes', `${validateDispatchId(dispatchId)}.jsonl`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidContent(value: unknown): value is string | readonly ModelContentBlock[] {
  return typeof value === 'string' || Array.isArray(value);
}

function parseEntry(raw: string): WriteRecordEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.v !== 1) return null;
  if (
    typeof parsed.callId !== 'string' ||
    !parsed.callId ||
    typeof parsed.tool !== 'string' ||
    !parsed.tool ||
    typeof parsed.attempt !== 'number' ||
    !Number.isInteger(parsed.attempt) ||
    parsed.attempt < 1 ||
    typeof parsed.atMs !== 'number' ||
    !Number.isFinite(parsed.atMs)
  ) {
    return null;
  }

  if (parsed.type === 'start') {
    if (typeof parsed.inputDigest !== 'string' || !parsed.inputDigest) return null;
    if (parsed.input !== undefined && !isPlainObject(parsed.input)) return null;
    if (parsed.label !== undefined && typeof parsed.label !== 'string') return null;
    if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'string') return null;
    return {
      v: 1,
      type: 'start',
      callId: parsed.callId,
      tool: parsed.tool,
      inputDigest: parsed.inputDigest,
      ...(parsed.input !== undefined ? { input: parsed.input } : {}),
      ...(parsed.label !== undefined ? { label: parsed.label } : {}),
      ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
      attempt: parsed.attempt,
      atMs: parsed.atMs,
    };
  }

  if (parsed.type === 'result') {
    if (typeof parsed.ok !== 'boolean' || !isValidContent(parsed.content)) return null;
    if (parsed.isError !== undefined && typeof parsed.isError !== 'boolean') return null;
    return {
      v: 1,
      type: 'result',
      callId: parsed.callId,
      tool: parsed.tool,
      attempt: parsed.attempt,
      ok: parsed.ok,
      content: parsed.content,
      ...(parsed.isError !== undefined ? { isError: parsed.isError } : {}),
      atMs: parsed.atMs,
    };
  }

  return null;
}

export interface RecordWriteStartInput {
  callId: string;
  tool: string;
  input: Record<string, unknown>;
  /** Optional precomputed digest; defaults to `digestToolInput(input)`. */
  inputDigest?: string;
  label?: string;
  sessionId?: string;
  attempt: number;
  atMs?: number;
}

export interface RecordWriteResultInput {
  callId: string;
  tool: string;
  attempt: number;
  ok: boolean;
  content: string | readonly ModelContentBlock[];
  isError?: boolean;
  atMs?: number;
}

export interface WriteRecordStoreOptions {
  now?: () => number;
}

/** Manages append-only per-dispatch write records under `<profileDir>/digger/writes/`. */
export class WriteRecordStore {
  readonly profileDir: string;
  readonly #now: () => number;
  readonly #dirReady = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();

  constructor(profileDir: string, options: WriteRecordStoreOptions = {}) {
    this.profileDir = profileDir;
    this.#now = options.now ?? Date.now;
  }

  pathFor(dispatchId: string): string {
    return writeRecordPath(this.profileDir, dispatchId);
  }

  /** Durably records that a write-capable tool is about to execute (must complete before running the tool). */
  async recordStart(dispatchId: string, input: RecordWriteStartInput): Promise<WriteStartEntry> {
    const entry: WriteStartEntry = {
      v: 1,
      type: 'start',
      callId: input.callId,
      tool: input.tool,
      inputDigest: input.inputDigest ?? digestToolInput(input.input),
      input: input.input,
      ...(input.label ? { label: input.label } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      attempt: input.attempt,
      atMs: input.atMs ?? this.#now(),
    };
    await this.#appendDurable(dispatchId, entry);
    return entry;
  }

  /** Durably records the definite outcome of a write-capable tool once it finishes. */
  async recordResult(dispatchId: string, input: RecordWriteResultInput): Promise<WriteResultEntry> {
    const entry: WriteResultEntry = {
      v: 1,
      type: 'result',
      callId: input.callId,
      tool: input.tool,
      attempt: input.attempt,
      ok: input.ok,
      content: input.content,
      ...(input.isError !== undefined ? { isError: input.isError } : {}),
      atMs: input.atMs ?? this.#now(),
    };
    await this.#appendDurable(dispatchId, entry);
    return entry;
  }

  /**
   * Reads a dispatch's write record and classifies every logged write as completed or uncertain.
   * A torn trailing line is tolerated (leaving an unmatched `start` uncertain — fail closed);
   * interior corruption also fails closed by synthesizing an uncertain entry.
   */
  async inspect(dispatchId: string): Promise<WriteRecordInspection> {
    const filePath = this.pathFor(dispatchId);
    let buf: Buffer;
    try {
      buf = await readFile(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { completed: [], uncertain: [], recoveredTornLine: false, corruptRecord: false };
      }
      throw err;
    }

    const lines: { text: string; startByte: number; endByte: number; hadNewline: boolean }[] = [];
    let offset = 0;
    while (offset < buf.length) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl === -1) {
        const text = buf.subarray(offset).toString('utf8');
        if (text.trim().length > 0) {
          lines.push({ text, startByte: offset, endByte: buf.length, hadNewline: false });
        }
        break;
      }
      const text = buf.subarray(offset, nl).toString('utf8');
      if (text.trim().length > 0) {
        lines.push({ text, startByte: offset, endByte: nl + 1, hadNewline: true });
      }
      offset = nl + 1;
    }

    // Each result closes the latest unfinished start with its call id. Ids are not unique everywhere (some model
    // servers number calls per reply), and keying by id alone would let an earlier write's result close a later one.
    const records: { start: WriteStartEntry; result?: WriteResultEntry }[] = [];
    const open = new Map<string, number[]>();
    let recoveredTornLine = false;
    let corruptRecord = false;
    let lastValidEndByte = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const parsed = parseEntry(line.text);
      if (!parsed) {
        const isLast = i === lines.length - 1;
        if (isLast) {
          recoveredTornLine = true;
          break;
        }
        corruptRecord = true;
        continue;
      }
      lastValidEndByte = line.endByte;
      if (parsed.type === 'start') {
        const at = records.push({ start: parsed }) - 1;
        open.set(parsed.callId, [...(open.get(parsed.callId) ?? []), at]);
      } else {
        const at = open.get(parsed.callId)?.pop();
        const record = at !== undefined ? records[at] : undefined;
        if (record) record.result = parsed;
      }
    }

    if (recoveredTornLine) {
      // Repair the truncated tail so later retry appends never glue onto a torn JSON line.
      await truncate(filePath, lastValidEndByte).catch(() => {});
    }

    const completed: CompletedWrite[] = [];
    const uncertain: UncertainWrite[] = [];

    for (const { start, result } of records) {
      if (result) {
        completed.push({
          callId: start.callId,
          tool: start.tool,
          inputDigest: start.inputDigest,
          ...(start.input !== undefined ? { input: start.input } : {}),
          ...(start.label !== undefined ? { label: start.label } : {}),
          attempt: result.attempt,
          startedAtMs: start.atMs,
          finishedAtMs: result.atMs,
          ok: result.ok,
          content: result.content,
          isError: result.isError ?? !result.ok,
        });
      } else {
        uncertain.push({
          callId: start.callId,
          tool: start.tool,
          inputDigest: start.inputDigest,
          ...(start.input !== undefined ? { input: start.input } : {}),
          ...(start.label !== undefined ? { label: start.label } : {}),
          attempt: start.attempt,
          startedAtMs: start.atMs,
        });
      }
    }

    if (corruptRecord && uncertain.length === 0) {
      uncertain.push({
        callId: 'corrupt_record',
        tool: 'unknown',
        inputDigest: 'sha256:corrupt',
        attempt: 1,
        startedAtMs: this.#now(),
      });
    }

    return { completed, uncertain, recoveredTornLine, corruptRecord };
  }

  /** Removes a dispatch's write record file if present. */
  async delete(dispatchId: string): Promise<void> {
    const filePath = this.pathFor(dispatchId);
    await rm(filePath, { force: true });
  }

  async #appendDurable(dispatchId: string, entry: WriteRecordEntry): Promise<void> {
    const filePath = this.pathFor(dispatchId);
    const prev = this.#queues.get(filePath) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        const dir = dirname(filePath);
        if (!this.#dirReady.has(dir)) {
          await mkdir(dir, { recursive: true });
          this.#dirReady.add(dir);
        }
        const handle = await open(filePath, 'a', 0o600);
        try {
          await handle.writeFile(`${JSON.stringify(entry)}\n`, 'utf8');
          await handle.datasync();
        } finally {
          await handle.close();
        }
      });
    this.#queues.set(filePath, run);
    try {
      await run;
    } finally {
      if (this.#queues.get(filePath) === run) {
        this.#queues.delete(filePath);
      }
    }
  }
}
