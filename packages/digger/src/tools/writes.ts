/**
 * Per-dispatch write-recording hooks for write-capable tools. The durable JSONL store lives in the
 * agent loop; this module provides the in-memory recorder used in unit tests and a no-op fallback.
 */
import type { WriteEndRecord, WriteRecorder, WriteStartRecord } from './types';

export type WriteLogEntry = ({ phase: 'before' } & WriteStartRecord) | ({ phase: 'after' } & WriteEndRecord);

/** In-memory WriteRecorder that records every `before` and `after` call in exact arrival order. */
export class MemoryWriteRecorder implements WriteRecorder {
  readonly entries: WriteLogEntry[] = [];

  before(record: WriteStartRecord): void {
    this.entries.push({ phase: 'before', ...record });
  }

  after(record: WriteEndRecord): void {
    this.entries.push({ phase: 'after', ...record });
  }

  /**
   * Returns started writes that have no matching completion record, optionally scoped to one dispatch.
   * Mirrors what retry recovery checks before calling the model again.
   */
  uncertain(dispatchId?: string): WriteStartRecord[] {
    const started = new Map<string, WriteStartRecord>();
    for (const entry of this.entries) {
      if (dispatchId !== undefined && entry.dispatchId !== dispatchId) continue;
      const key = `${entry.dispatchId}:${entry.callId}`;
      if (entry.phase === 'before') {
        const { phase: _phase, ...record } = entry;
        started.set(key, record);
      } else {
        started.delete(key);
      }
    }
    return [...started.values()];
  }

  clear(): void {
    this.entries.length = 0;
  }
}

/** No-op recorder for callers that do not persist write records. */
export const noopWriteRecorder: WriteRecorder = {
  before() {},
  after() {},
};
