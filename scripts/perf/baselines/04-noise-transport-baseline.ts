/**
 * Frozen pre-optimization `secureByteStream` baseline (Path 04, before step-6 small-write coalescing).
 *
 * Copies `packages/secure-channel/src/secure-byte-stream.ts` before coalescing so reproducible ABBA
 * benchmarks compare the integrated production `secureByteStream` against the exact prior behavior
 * (eager slicing per write + `queue.shift()`, without combining queued small writes).
 */

import type { SecureByteStreamOptions } from '@whombat/secure-channel';
import {
  type ByteStream,
  ClosedError,
  MAX_MESSAGE_BYTES,
  type SecureConnection,
} from '@whombat/secure-channel';

/** Exact pre-optimization `secureByteStream` implementation (no small-write coalescing). */
export function secureByteStreamBaseline(
  connection: SecureConnection,
  options: SecureByteStreamOptions = {},
): ByteStream {
  const high = options.highWaterBytes ?? 1024 * 1024;
  const pieceBytes = connection.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  const queue: Uint8Array[] = [];
  let queued = 0;
  let pumping = false;
  let failure: unknown;
  let closing = false;
  const drainWaiters: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  const idleWaiters: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  const settle = (): void => {
    if (failure !== undefined) {
      for (const w of [...drainWaiters.splice(0), ...idleWaiters.splice(0)]) w.reject(failure);
      return;
    }
    if (queued <= high / 2) for (const w of drainWaiters.splice(0)) w.resolve();
    if (queued === 0) for (const w of idleWaiters.splice(0)) w.resolve();
  };
  const fail = (err: unknown): void => {
    failure ??= err;
    queue.length = 0;
    queued = 0;
    connection.abort(err instanceof Error ? err : new Error(String(err)));
    settle();
  };

  void connection.closed.then((err) => {
    if (err) fail(err);
  });

  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      for (let piece = queue.shift(); piece && failure === undefined; piece = queue.shift()) {
        await connection.send(piece);
        queued -= piece.byteLength;
        settle();
      }
    } catch (err) {
      fail(err);
    } finally {
      pumping = false;
    }
  };

  return {
    read: () => connection.receive(),
    write(chunk: Uint8Array): boolean {
      if (failure !== undefined) throw failure;
      if (closing) throw new ClosedError('write after close');
      for (let i = 0; i < chunk.byteLength; i += pieceBytes) {
        const piece = chunk.slice(i, Math.min(i + pieceBytes, chunk.byteLength));
        queue.push(piece);
        queued += piece.byteLength;
      }
      void pump();
      return queued < high;
    },
    drained(): Promise<void> {
      if (failure !== undefined) return Promise.reject(failure);
      if (queued <= high / 2) return Promise.resolve();
      return new Promise((resolve, reject) => drainWaiters.push({ resolve, reject }));
    },
    async close(): Promise<void> {
      if (failure !== undefined) throw failure;
      if (closing) return;
      closing = true;
      if (queued > 0) await new Promise<void>((resolve, reject) => idleWaiters.push({ resolve, reject }));
      if (failure !== undefined) throw failure;
      await connection.close();
    },
    abort(reason: Error): void {
      fail(reason);
    },
  };
}
