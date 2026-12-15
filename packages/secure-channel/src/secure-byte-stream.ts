import type { ByteStream } from './byte-stream.js';
import { MAX_MESSAGE_BYTES, type SecureConnection } from './channel.js';
import { ClosedError } from './errors.js';

export interface SecureByteStreamOptions {
  /** `write` returns false above this many queued bytes. Default 1 MiB. */
  highWaterBytes?: number;
}

/**
 * View a `SecureConnection` as a `ByteStream`, for protocols that frame themselves — the session protocol's
 * length-prefixed frames of any size up to its own limit. Queued writes are coalesced or cut into records of at
 * most the connection's `maxMessageBytes` (`MAX_MESSAGE_BYTES`, 65514, when it names none); when idle, the first
 * write is sent immediately without waiting for more. A record is delivered only once all of its bytes are
 * authenticated (records may share or span Noise frames when writes queue). Reads return record payloads in
 * order (chunk boundaries carry no meaning). An authenticated close reads as end of stream.
 *
 * Failure semantics: if any queued piece cannot be sent (rekey threshold, transport failure, flow-control or
 * buffer limit), the connection is aborted — the peer sees a failure, never a clean end — and every later
 * `write`, `drained` and `close` on this stream rejects with that error. `close()` resolves only after every
 * written byte was handed to the connection and the authenticated close was sent.
 */
export function secureByteStream(
  connection: SecureConnection,
  options: SecureByteStreamOptions = {},
): ByteStream {
  const high = options.highWaterBytes ?? 1024 * 1024;
  // A connection with a smaller cap rejects larger records, so pieces follow its own limit.
  const pieceBytes = connection.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  const queue: Array<Uint8Array | undefined> = [];
  let head = 0;
  let offset = 0;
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
    if (failure !== undefined) return;
    failure = err ?? new ClosedError();
    queue.length = 0;
    head = 0;
    offset = 0;
    queued = 0;
    connection.abort(failure instanceof Error ? failure : new Error(String(failure)));
    settle();
  };

  // Surface a connection failure (e.g. DECRYPT_FAILED on a replayed record) to writers and waiters at once,
  // not only when the next queued piece is sent.
  void connection.closed.then((err) => {
    if (err) fail(err);
  });

  // Pull exactly `size` bytes from owned queued chunks without aliasing caller memory or reusing scratch space.
  const take = (size: number): Uint8Array => {
    const first = queue[head] as Uint8Array;
    const firstAvail = first.byteLength - offset;
    if (size <= firstAvail) {
      const part = offset === 0 && size === first.byteLength ? first : first.subarray(offset, offset + size);
      offset += size;
      if (offset === first.byteLength) {
        queue[head] = undefined;
        head += 1;
        offset = 0;
      }
      return part;
    }
    const combined = new Uint8Array(size);
    let pos = 0;
    while (pos < size) {
      const cur = queue[head] as Uint8Array;
      const avail = cur.byteLength - offset;
      const n = Math.min(size - pos, avail);
      if (offset === 0 && n === cur.byteLength) {
        combined.set(cur, pos);
        queue[head] = undefined;
        head += 1;
      } else {
        combined.set(cur.subarray(offset, offset + n), pos);
        offset += n;
        if (offset === cur.byteLength) {
          queue[head] = undefined;
          head += 1;
          offset = 0;
        }
      }
      pos += n;
    }
    return combined;
  };

  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      while (queued > 0 && failure === undefined) {
        const sent = Math.min(queued, pieceBytes);
        await connection.send(take(sent));
        if (failure !== undefined) break;
        queued -= sent;
        if (head === queue.length) {
          queue.length = 0;
          head = 0;
        } else if (head >= 1024 && head * 2 >= queue.length) {
          queue.splice(0, head);
          head = 0;
        }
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
      if (chunk.byteLength > 0) {
        // Always copy into a fresh Uint8Array: Node's byte-buffer subclass aliases on `.slice()`, and copying a
        // small subarray also avoids retaining its caller's larger backing array.
        queue.push(new Uint8Array(chunk));
        queued += chunk.byteLength;
        void pump();
      }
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
