/**
 * The bytes of the owner's browser ADB session with the Link Gateway Pixel: the daemon's browser socket on one side, the
 * session's `console` stream on the other (`browser.ts` decides who may have it).
 *
 * The daemon accepts one connection on its browser socket, sends one byte `0x01` once it reached the Pixel, and after
 * that every byte is Android's ADB, both ways. Nothing here reads, parses or keeps those bytes: each chunk the socket
 * gives goes to the client as one console message (`[u32 len][bytes]`, `@whombat/protocol/console`), and each message
 * from the client goes to the socket unchanged. A slow browser pauses the socket (1 MiB queued at most), and a slow
 * socket holds back the session's credit. Either side closing closes the other; the session ends at its deadline.
 */
import { connect, type Socket } from 'node:net';
import { CONSOLE_MAX_MESSAGE_BYTES } from '@whombat/protocol';
import { encodeConsoleMessages } from '@whombat/protocol/console';
import { STREAM_RESET } from '../managed/ports';
import type { OpenedStream, StreamContext } from '../managed/resources';
import { BoundedCollabDecoder, CollabBudget } from '../managed/session/collab-decoder';
import { StreamReset } from '../managed/session/streams';

/** The meta's protocol: raw ADB bytes in console framing. */
export const LINK_GATEWAY_BROWSER_PROTOCOL = 'adb';

/** The one byte the daemon sends once the Pixel is reached. */
const ACK = 0x01;
/** Queued toward the session (waiting for its credit) before the socket is paused. */
export const BROWSER_HIGH_WATER = 1024 * 1024;
/** At most this much goes into one write toward the session. */
const BATCH_BYTES = 256 * 1024;
/** After the client's END, how long the daemon gets to close its side. */
const END_GRACE_MS = 5_000;

/** Why the browser socket gave no session. Fixed codes only: never a path's contents or the daemon's bytes. */
export type BrowserSocketFailure = 'no_socket' | 'refused' | 'timeout' | 'bad_ack' | 'closed' | 'aborted';

export class BrowserSocketError extends Error {
  override name = 'BrowserSocketError';
  constructor(readonly code: BrowserSocketFailure) {
    super(`link gateway browser socket: ${code}`);
  }
}

/** A connected browser socket after the daemon's byte, paused until a session takes it. */
export interface BrowserSocket {
  readonly socket: Socket;
  /** What came after the daemon's byte in the same read (ADB's first bytes), at most one read's worth. */
  readonly early: Uint8Array | null;
  /** When the daemon's byte came (ms since the epoch). */
  readonly ackAt: number;
}

function once(path: string, ackMs: number, signal: AbortSignal | undefined, now: () => number) {
  return new Promise<BrowserSocket>((resolve, reject) => {
    const socket = connect({ path, allowHalfOpen: false });
    let settled = false;
    const finish = (err: BrowserSocketError | null, early?: Uint8Array | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      if (err) {
        socket.destroy();
        reject(err);
        return;
      }
      // Paused: the daemon's ADB bytes wait in the kernel until a session takes them.
      socket.pause();
      // A later error before a session takes it ends up as `close`, which the owner of the socket hears.
      socket.on('error', () => {});
      resolve({ socket, early: early ?? null, ackAt: now() });
    };
    const onAbort = () => finish(new BrowserSocketError('aborted'));
    const onData = (chunk: Buffer) => {
      if (chunk[0] !== ACK) return finish(new BrowserSocketError('bad_ack'));
      socket.pause();
      finish(null, chunk.length > 1 ? new Uint8Array(chunk.subarray(1)) : null);
    };
    const onError = (err: NodeJS.ErrnoException) => {
      const code = err.code;
      finish(
        new BrowserSocketError(
          code === 'ENOENT' || code === 'EACCES' || code === 'ENOTSOCK'
            ? 'no_socket'
            : code === 'ECONNREFUSED'
              ? 'refused'
              : 'closed',
        ),
      );
    };
    const onClose = () => finish(new BrowserSocketError('closed'));
    const timer = setTimeout(() => finish(new BrowserSocketError('timeout')), ackMs);
    timer.unref?.();
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Connects to the daemon's browser socket and waits for its byte. The daemon makes the socket before it answers the
 * arming call, so a missing or refusing socket is tried again briefly; everything stays within `ackMs`.
 */
export async function connectBrowserSocket(
  path: string,
  options: { ackMs: number; signal?: AbortSignal; now?: () => number },
): Promise<BrowserSocket> {
  const now = options.now ?? Date.now;
  const until = now() + options.ackMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return await once(path, Math.max(1, until - now()), options.signal, now);
    } catch (err) {
      const code = err instanceof BrowserSocketError ? err.code : 'closed';
      const retry = (code === 'no_socket' || code === 'refused') && attempt < 4 && until - now() > 150;
      if (!retry) throw err instanceof BrowserSocketError ? err : new BrowserSocketError('closed');
      await new Promise((r) => setTimeout(r, 100));
      if (options.signal?.aborted) throw new BrowserSocketError('aborted');
    }
  }
}

/** Splits one socket read into console messages, each within the contract's bound (a read is far smaller anyway). */
function messagesOf(chunk: Uint8Array): Uint8Array[] {
  if (chunk.length <= CONSOLE_MAX_MESSAGE_BYTES) return [chunk];
  const out: Uint8Array[] = [];
  for (let o = 0; o < chunk.length; o += CONSOLE_MAX_MESSAGE_BYTES)
    out.push(chunk.subarray(o, o + CONSOLE_MAX_MESSAGE_BYTES));
  return out;
}

/** Waits until the socket takes more, or is gone. */
function drained(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    if (socket.destroyed || !socket.writable) return resolve();
    const done = () => {
      socket.off('drain', done);
      socket.off('close', done);
      resolve();
    };
    socket.on('drain', done);
    socket.on('close', done);
  });
}

/** How the socket's side ended: normally (the daemon or the deadline closed it), or broken. */
type Ended = 'end' | 'error';

/**
 * The session's `console` stream on a browser socket (`opened` follows when this returns). `endsAt` is the session's
 * deadline; `onClosed` runs once, when the socket is gone, whatever closed it.
 */
export function pumpBrowserConsole(
  ctx: Pick<StreamContext, 'stream' | 'collabBudget'>,
  browser: BrowserSocket,
  options: { endsAt: number; onClosed: () => void; now?: () => number; highWater?: number },
): OpenedStream {
  const { stream } = ctx;
  const { socket } = browser;
  const now = options.now ?? Date.now;
  const highWater = options.highWater ?? BROWSER_HIGH_WATER;
  const queue: Uint8Array[] = browser.early ? messagesOf(browser.early) : [];
  let queued = queue.reduce((n, m) => n + m.length, 0);
  let paused = true;
  let ended: Ended | null = null;
  let wake: (() => void) | null = null;
  let closedOnce = false;
  let graceTimer: NodeJS.Timeout | undefined;

  const decoder = new BoundedCollabDecoder(ctx.collabBudget ?? new CollabBudget(), {
    max: CONSOLE_MAX_MESSAGE_BYTES,
    awareness: false,
  });
  const deadline = setTimeout(() => socket.destroy(), Math.max(0, options.endsAt - now()));
  deadline.unref?.();

  const closed = (how: Ended) => {
    ended ??= how;
    decoder.fail();
    wake?.();
    if (closedOnce) return;
    closedOnce = true;
    clearTimeout(deadline);
    clearTimeout(graceTimer);
    options.onClosed();
  };

  socket.on('data', (chunk: Buffer) => {
    if (stream.resetCode !== null) return;
    for (const m of messagesOf(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))) {
      queue.push(m);
      queued += m.length;
    }
    if (!paused && queued > highWater) {
      paused = true;
      socket.pause();
    }
    wake?.();
  });
  socket.on('error', () => {
    ended ??= 'error';
  });
  socket.on('close', () => closed(ended ?? 'end'));
  if (socket.destroyed) closed(ended ?? 'end');

  // From the client: each message to the socket unchanged; credit only once the socket took it.
  stream.onData(async (bytes) => {
    if (ended || stream.resetCode !== null) return;
    let messages: Uint8Array[];
    try {
      messages = decoder.push(bytes);
    } catch {
      throw new StreamReset(STREAM_RESET.protocolError, 'bad console framing');
    }
    for (const m of messages) {
      if (socket.destroyed || !socket.writable) return;
      if (!socket.write(m)) await drained(socket);
    }
  });
  stream.onEnd(() => {
    decoder.fail();
    if (socket.destroyed) return;
    socket.end();
    graceTimer = setTimeout(() => socket.destroy(), END_GRACE_MS);
    graceTimer.unref?.();
  });
  stream.onReset(() => {
    queue.length = 0;
    queued = 0;
    socket.destroy();
    closed(ended ?? 'end');
  });

  return {
    meta: { kind: 'console', protocol: LINK_GATEWAY_BROWSER_PROTOCOL },
    run: async () => {
      if (queued <= highWater && !socket.destroyed) {
        paused = false;
        socket.resume();
      }
      for (;;) {
        if (stream.resetCode !== null) return;
        if (queue.length) {
          const batch: Uint8Array[] = [];
          let size = 0;
          while (queue.length && (size === 0 || size + (queue[0] as Uint8Array).length <= BATCH_BYTES)) {
            const next = queue.shift() as Uint8Array;
            batch.push(next);
            size += next.length;
          }
          queued -= size;
          if (paused && queued < highWater / 2 && !socket.destroyed) {
            paused = false;
            socket.resume();
          }
          try {
            await stream.write(encodeConsoleMessages(batch));
          } catch {
            // The client went away (reset): the reset handler closed the socket.
            socket.destroy();
            return;
          }
          continue;
        }
        if (ended) {
          try {
            if (ended === 'end') await stream.end();
            else await stream.reset(STREAM_RESET.internal);
          } catch {
            // Already gone: nothing to tell.
          }
          return;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = null;
      }
    },
  };
}
