import {
  acceptResponder,
  type ByteStream,
  type ChannelLimits,
  ClosedError,
  generateIdentity,
  INITIAL_WINDOW_BYTES,
  MAX_MESSAGE_BYTES,
  memoryByteStreamPair,
  openInitiator,
  RECORD_COST_OVERHEAD,
  type SecureConnection,
  secureByteStream,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto } from '../../../packages/secure-channel/src/node/crypto.ts';

export type Variant = 'baseline' | '4a' | '4b';
export const MiB = 1024 * 1024;
export const ceilings = [INITIAL_WINDOW_BYTES, 2 * MiB, 4 * MiB].flatMap((windowBytes) =>
  [1, 25, 100].map((rttMs) => ({
    windowBytes,
    rttMs,
    creditMiBps: (windowBytes * 1000) / (MiB * rttMs),
    fullRecordMiBps:
      (Math.floor(windowBytes / (MAX_MESSAGE_BYTES + RECORD_COST_OVERHEAD)) * MAX_MESSAGE_BYTES * 1000) /
      (MiB * rttMs),
  })),
);

// Noise already keeps one synchronous 12-byte nonce per cipher state.
// Pass it straight to the provider. Neither ciphertext nor decrypted records
// can use scratch space: the underlying queues retain their views.
type Pending = { record: Uint8Array; cost: number; resolve: () => void; reject: (reason: unknown) => void };
type Queue = { pendingSends: Pending[]; flushPending: () => void; sendCredit: number; sentCost: number };

// Adapt only this experimental connection's private queue. Stock send checks
// size, queue, rekey and state separately for every DATA record. Stock flush
// still debits the sum of their costs and waits for transport drain.
export function sendPacked(c: SecureConnection, pieces: Uint8Array[]) {
  if (pieces.length < 2) return c.send(pieces[0] as Uint8Array);
  const queue = c as unknown as Queue;
  const flush = queue.flushPending;
  const start = queue.pendingSends.length;
  queue.flushPending = () => {};
  const pending: Promise<void>[] = [];
  try {
    for (const piece of pieces) pending.push(c.send(piece));
  } finally {
    queue.flushPending = flush;
    const group = queue.pendingSends.slice(start);
    const cost = group.reduce((sum, p) => sum + p.cost, 0);
    const bytes = group.reduce((sum, p) => sum + p.record.length, 0);
    // Never hold a ready message behind one still waiting for credit.
    if (
      !start &&
      group.length > 1 &&
      cost <= queue.sendCredit - queue.sentCost &&
      bytes <= MAX_MESSAGE_BYTES + 5
    ) {
      const record = new Uint8Array(bytes);
      let offset = 0;
      for (const p of group) {
        record.set(p.record, offset);
        offset += p.record.length;
      }
      queue.pendingSends.splice(start, group.length, {
        record,
        cost,
        resolve() {
          for (const p of group) p.resolve();
        },
        reject(e) {
          for (const p of group) p.reject(e);
        },
      });
    }
    queue.flushPending();
  }
  return Promise.all(pending).then(() => undefined);
}

export function asStream(c: SecureConnection, variant: Variant, highWaterBytes = MiB): ByteStream {
  if (variant === 'baseline') return secureByteStream(c, { highWaterBytes });
  const cap = c.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  const queue: Uint8Array[] = [];
  let head = 0,
    offset = 0,
    queued = 0,
    pumping = false,
    closing = false;
  let failure: unknown;
  const waiters = new Set<{ limit: number; resolve: () => void; reject: (e: unknown) => void }>();
  function settle() {
    for (const w of waiters) {
      if (!failure && queued > w.limit) continue;
      waiters.delete(w);
      if (failure) w.reject(failure);
      else w.resolve();
    }
  }
  function wait(limit: number) {
    if (failure) return Promise.reject(failure);
    if (queued <= limit) return Promise.resolve();
    return new Promise<void>((resolve, reject) => waiters.add({ limit, resolve, reject }));
  }
  function fail(e: unknown) {
    if (failure) return;
    failure = e ?? new ClosedError();
    queue.length = 0;
    c.abort(e instanceof Error ? e : new Error(String(e)));
    settle();
  }
  void c.closed.then((e) => {
    if (e) fail(e);
  });
  function take(size: number) {
    const first = queue[head] as Uint8Array;
    if (size <= first.length - offset) {
      const part = first.subarray(offset, offset + size);
      offset += size;
      if (offset === first.length) {
        head++;
        offset = 0;
      }
      return part;
    }
    const buf = new Uint8Array(size);
    for (let pos = 0; pos < size; ) {
      const part = take(Math.min(size - pos, (queue[head] as Uint8Array).length - offset));
      buf.set(part, pos);
      pos += part.length;
    }
    return buf;
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queued && !failure) {
        let sent = 0;
        if (variant === '4a') {
          sent = Math.min(queued, cap);
          await c.send(take(sent));
        } else {
          const pieces: Uint8Array[] = [];
          while (head < queue.length) {
            const size = Math.min(cap, (queue[head] as Uint8Array).length - offset);
            if (pieces.length && sent + size + 5 * pieces.length > cap) break;
            pieces.push(take(size));
            sent += size;
          }
          await sendPacked(c, pieces);
        }
        queued -= sent;
        if (head === queue.length || head > 1024) {
          queue.splice(0, head);
          head = 0;
        }
        settle();
      }
    } catch (e) {
      fail(e);
    } finally {
      pumping = false;
    }
  }
  return {
    read: () => c.receive(),
    write(b) {
      if (failure) throw failure;
      if (closing) throw new ClosedError('write after close');
      if (b.length) {
        // Buffer.slice aliases the input, unlike Uint8Array.slice.
        queue.push(new Uint8Array(b));
        queued += b.length;
        void pump();
      }
      return queued < highWaterBytes;
    },
    drained: () => wait(highWaterBytes / 2),
    async close() {
      if (failure) throw failure;
      if (closing) return;
      closing = true;
      await wait(0);
      await c.close();
    },
    abort: fail,
  };
}

export async function connect(
  web = false,
  limits: ChannelLimits = { receiveWindowBytes: 4 * MiB },
  streams = memoryByteStreamPair(),
) {
  const [client, box] = await Promise.all([generateIdentity(), generateIdentity()]);
  const [initiator, responder] = await Promise.all([
    openInitiator({
      identity: client,
      expectedAppliancePeerId: box.peerId,
      stream: streams[0],
      limits,
      crypto: web ? undefined : nodeNoiseCrypto,
    }),
    acceptResponder({ identity: box, stream: streams[1], limits, crypto: nodeNoiseCrypto }),
  ]);
  return { initiator, responder };
}

export async function transfer(
  out: ByteStream,
  input: ByteStream,
  data: Uint8Array,
  width: number,
  verify = false,
) {
  const send = async () => {
    let stalls = 0;
    for (let pos = 0; pos < data.length; pos += width)
      if (!out.write(data.subarray(pos, pos + width))) {
        stalls++;
        await out.drained();
      }
    await out.drained();
    return stalls;
  };
  const read = async () => {
    let bytes = 0;
    while (bytes < data.length) {
      const b = await input.read();
      if (!b || bytes + b.length > data.length) throw Error('wrong transfer length');
      if (verify)
        for (let i = 0; i < b.length; i++) if (b[i] !== data[bytes + i]) throw Error('stream mismatch');
      bytes += b.length;
    }
    return bytes;
  };
  const [stalls, bytes] = await Promise.all([send(), read()]);
  return { stalls, bytes };
}
