/**
 * A pull-based byte reader over a stream of chunks, for the photo cleaners (`exif-strip.ts`, `heif-strip.ts`): it keeps
 * only the unread rest of the current chunk plus what a caller asked to look ahead at, and counts the bytes it passed.
 */
export type ByteSource = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

export class ChunkReader {
  private readonly iter: AsyncIterator<Uint8Array>;
  private buf: Buffer = Buffer.alloc(0);
  private pos = 0;
  private eof = false;
  /** Bytes consumed so far (read, forwarded or skipped). */
  private consumed = 0;

  constructor(source: ByteSource) {
    const asyncIter = (source as AsyncIterable<Uint8Array>)[Symbol.asyncIterator];
    if (typeof asyncIter === 'function') {
      this.iter = asyncIter.call(source);
    } else {
      const syncIter = (source as Iterable<Uint8Array>)[Symbol.iterator]();
      this.iter = {
        next: async () => syncIter.next(),
        return: async () => ({ value: undefined, done: true }),
      };
    }
  }

  /** The offset of the next unread byte from the start of the source. */
  get position(): number {
    return this.consumed;
  }

  private async pull(): Promise<boolean> {
    if (this.eof) return false;
    for (;;) {
      const next = await this.iter.next();
      if (next.done) {
        this.eof = true;
        return false;
      }
      const chunk = next.value;
      if (chunk.byteLength === 0) continue;
      const incoming = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (this.pos >= this.buf.length) {
        this.buf = incoming;
        this.pos = 0;
      } else {
        this.buf = Buffer.concat([this.buf.subarray(this.pos), incoming]);
        this.pos = 0;
      }
      return true;
    }
  }

  /** Ensures at least `n` bytes are buffered, returning how many are available (`< n` only at EOF). */
  async ensure(n: number): Promise<number> {
    while (this.buf.length - this.pos < n) {
      if (!(await this.pull())) break;
    }
    return this.buf.length - this.pos;
  }

  /** Reads exactly `n` bytes, or null if fewer remain before EOF. */
  async readExact(n: number): Promise<Buffer | null> {
    if (n === 0) return Buffer.alloc(0);
    const avail = await this.ensure(n);
    if (avail < n) return null;
    const out = Buffer.from(this.buf.subarray(this.pos, this.pos + n));
    this.advance(n);
    return out;
  }

  /** Reads up to `n` bytes (returns fewer only at EOF). */
  async readUpTo(n: number): Promise<Buffer> {
    if (n <= 0) return Buffer.alloc(0);
    const avail = await this.ensure(n);
    const take = Math.min(n, avail);
    if (take === 0) return Buffer.alloc(0);
    const out = Buffer.from(this.buf.subarray(this.pos, this.pos + take));
    this.advance(take);
    return out;
  }

  /** Streams `remaining` bytes in the chunks they came in, without copying them into one buffer. */
  async *forwardBytes(remaining: number): AsyncGenerator<Uint8Array> {
    let left = remaining;
    while (left > 0) {
      if (this.pos >= this.buf.length) {
        if (!(await this.pull())) break;
      }
      const take = Math.min(left, this.buf.length - this.pos);
      const out = this.buf.subarray(this.pos, this.pos + take);
      this.advance(take);
      left -= take;
      yield out;
    }
  }

  /** Discards `remaining` bytes without buffering them; returns how many there were. */
  async skipBytes(remaining: number): Promise<number> {
    let left = remaining;
    let skipped = 0;
    while (left > 0) {
      if (this.pos >= this.buf.length) {
        if (!(await this.pull())) break;
      }
      const take = Math.min(left, this.buf.length - this.pos);
      this.advance(take);
      left -= take;
      skipped += take;
    }
    return skipped;
  }

  /** Streams all remaining buffered and unread bytes as they are. */
  async *forwardRest(): AsyncGenerator<Uint8Array> {
    if (this.pos < this.buf.length) {
      const out = this.buf.subarray(this.pos);
      this.advance(out.length);
      yield out;
    }
    while (await this.pull()) {
      const out = this.buf.subarray(this.pos);
      this.advance(out.length);
      yield out;
    }
  }

  /** The current unread slice, without advancing. */
  peekAvailable(): Buffer {
    return this.buf.subarray(this.pos);
  }

  advance(n: number): void {
    this.pos += n;
    this.consumed += n;
  }

  async pullMore(): Promise<boolean> {
    return this.pull();
  }

  async close(): Promise<void> {
    await this.iter.return?.();
  }
}

/** A photo whose metadata Whombat can't take out (an unknown layout, a broken file): it is left out of the package. */
export class CannotClean extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CannotClean';
  }
}

export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Stream aborted');
}

export function destroySource(source: ByteSource | null | undefined): void {
  if (!source) return;
  const destroy = (source as { destroy?: unknown }).destroy;
  if (typeof destroy === 'function') destroy.call(source);
}

/**
 * Wraps `source` so an abort wakes a pending read immediately and destroys the underlying stream.
 * When `onBytes` is given, calls it with each chunk's byte length as raw bytes arrive.
 */
export async function* withSignal(
  source: ByteSource,
  signal?: AbortSignal,
  onBytes?: (n: number) => void,
): AsyncGenerator<Uint8Array> {
  if (signal?.aborted) {
    destroySource(source);
    throw abortError(signal);
  }
  const asyncIter = (source as AsyncIterable<Uint8Array>)[Symbol.asyncIterator];
  const iter: AsyncIterator<Uint8Array> =
    typeof asyncIter === 'function'
      ? asyncIter.call(source)
      : (() => {
          const s = (source as Iterable<Uint8Array>)[Symbol.iterator]();
          return {
            next: async () => s.next(),
            return: async () => ({ value: undefined, done: true }),
          };
        })();

  if (!signal) {
    try {
      for (;;) {
        const next = await iter.next();
        if (next.done) return;
        onBytes?.(next.value.byteLength);
        yield next.value;
      }
    } finally {
      await Promise.resolve(iter.return?.()).catch(() => {});
    }
  }

  // Each read gets its own abort listener, removed as soon as the read ends. Racing every read against one promise
  // that lives as long as the file would keep each chunk reachable from it until the file ends: a whole original in
  // memory while it streams.
  const read = () =>
    new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
      const onAbort = () => {
        destroySource(source);
        reject(abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      iter.next().then(
        (next) => {
          signal.removeEventListener('abort', onAbort);
          resolve(next);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  try {
    for (;;) {
      if (signal.aborted) throw abortError(signal);
      const next = await read();
      if (signal.aborted) throw abortError(signal);
      if (next.done) return;
      onBytes?.(next.value.byteLength);
      yield next.value;
    }
  } finally {
    if (signal.aborted) {
      destroySource(source);
      // Do not await `iter.return()` on abort: a generator suspended on a pending promise would hang.
      void Promise.resolve(iter.return?.()).catch(() => {});
    } else {
      await Promise.resolve(iter.return?.()).catch(() => {});
    }
  }
}
