/**
 * Sealed tunnel pipe over a Whombat (`HomeSealedPipe`) and `ByteStream` adapter for `@whombat/secure-channel`
 * (docs/decisions/home.md).
 *
 * Pure: uses standard base64 encoding/decoding without Node-only APIs so web browsers, React Native, and Node run the
 * exact same code.
 */
import {
  type BoxHandle,
  HOME_SEALED_PIECE_BYTES,
  HOME_TUNNEL_PIECES_IN_FLIGHT,
  homeTunnelTopic,
  type PeerIdString,
  readHomeLive,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import type { ByteStream } from '@whombat/secure-channel';
import type { ApplianceSession, SessionSubscription } from '../../session/types';
import type { HomeSealedPipe } from './session';
import { HomeBoxV2Error, whombatHomeApi } from './whombat';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_DECODE = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    table[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

/** Pure base64 encoder (RFC 4648) working identically in browser, React Native, and Node. */
export function encodeBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] as number;
    const b1 = i + 1 < len ? (bytes[i + 1] as number) : 0;
    const b2 = i + 2 < len ? (bytes[i + 2] as number) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      B64_ALPHABET[(triple >>> 18) & 0x3f] as string,
      B64_ALPHABET[(triple >>> 12) & 0x3f] as string,
      i + 1 < len ? (B64_ALPHABET[(triple >>> 6) & 0x3f] as string) : '=',
      i + 2 < len ? (B64_ALPHABET[triple & 0x3f] as string) : '=',
    );
  }
  return parts.join('');
}

/** Pure base64 decoder (RFC 4648) working identically in browser, React Native, and Node. */
export function decodeBase64(text: string): Uint8Array {
  const len = text.length;
  if (len === 0 || len % 4 !== 0) throw new Error('Invalid base64 length');
  let padding = 0;
  if (text.endsWith('==')) padding = 2;
  else if (text.endsWith('=')) padding = 1;
  const out = new Uint8Array((len / 4) * 3 - padding);
  let outIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = text.charCodeAt(i);
    const c1 = text.charCodeAt(i + 1);
    const c2 = text.charCodeAt(i + 2);
    const c3 = text.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (B64_DECODE[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_DECODE[c1] ?? -1) : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (B64_DECODE[c2] ?? -1) : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (B64_DECODE[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) throw new Error('Invalid base64 character');
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (triple >>> 16) & 0xff;
    if (c2 !== 61) out[outIdx++] = (triple >>> 8) & 0xff;
    if (c3 !== 61) out[outIdx++] = triple & 0xff;
  }
  return out;
}

export interface OpenWhombatTunnelOptions {
  readonly session: ApplianceSession;
  readonly to:
    | { readonly to: 'letters'; readonly box: BoxHandle }
    | { readonly to: 'home_box'; readonly box: PeerIdString };
  readonly lang?: () => string | null | undefined;
  readonly timeoutMs?: number;
}

/**
 * Opens a sealed tunnel through a Whombat (`tunnel.open`), subscribes to its session-scoped topic
 * (`homebox:<tunnel>`), and returns a `HomeSealedPipe` that pipelines up to `HOME_TUNNEL_PIECES_IN_FLIGHT` (8)
 * pieces and delivers incoming sealed bytes strictly in `seq` order.
 */
export async function openWhombatTunnelPipe(options: OpenWhombatTunnelOptions): Promise<HomeSealedPipe> {
  const { session } = options;
  const api = whombatHomeApi(session, options.lang);
  const timeoutMs = options.timeoutMs ?? 10_000;

  const opened = await api.call('tunnel.open', options.to, { deadlineMs: timeoutMs });
  const tunnel: TunnelId = opened.tunnel;
  const topic = homeTunnelTopic(tunnel);

  let closed = false;
  let closeReason: TunnelClosedWhy | null = null;
  let nextSendSeq = 0;
  let nextRecvSeq = 0;
  let inFlight = 0;
  const sendWaiters: Array<() => void> = [];
  const dataListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(why: TunnelClosedWhy) => void>();
  const earlyData: Uint8Array[] = [];
  let subscription: SessionSubscription | null = null;
  let offSessionState: (() => void) | null = null;
  let settleReady: ((err?: Error) => void) | null = null;

  const wakeSenders = () => {
    while (sendWaiters.length > 0 && (closed || inFlight < HOME_TUNNEL_PIECES_IN_FLIGHT)) {
      sendWaiters.shift()?.();
    }
  };

  const finishClose = (why: TunnelClosedWhy, tellWhombat: boolean) => {
    if (closed) return;
    closed = true;
    closeReason = why;
    subscription?.close();
    subscription = null;
    offSessionState?.();
    offSessionState = null;
    wakeSenders();
    const pendingReady = settleReady;
    settleReady = null;
    pendingReady?.(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
    if (tellWhombat && session.state().status === 'open') {
      void api.call('tunnel.close', { tunnel }).catch(() => {});
    }
    for (const listener of [...closeListeners]) {
      try {
        listener(why);
      } catch {
        // ignore listener error
      }
    }
    closeListeners.clear();
    dataListeners.clear();
  };

  const emitData = (bytes: Uint8Array) => {
    if (dataListeners.size === 0) {
      earlyData.push(bytes);
      return;
    }
    for (const listener of [...dataListeners]) {
      try {
        listener(bytes);
      } catch {
        // ignore listener error
      }
    }
  };

  // Subscribe to `homebox:<tunnel>` and wait for `onReady` before letting the caller send seq 0.
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (err?: Error) => {
      if (settled) return;
      settled = true;
      settleReady = null;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    settleReady = settle;

    const timer = setTimeout(() => {
      finishClose('unreachable', true);
      settle(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
    }, timeoutMs);

    offSessionState = session.onState((st) => {
      if (st.status !== 'open') {
        finishClose('unreachable', false);
        settle(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
      }
    });

    subscription = session.subscribe([topic], {
      onReady: (info) => {
        if (info.denied.some((d) => d.topic === topic)) {
          finishClose('closed', false);
          settle(new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' }));
          return;
        }
        settle();
      },
      onSnapshotRequired: () => {
        // Ephemeral tunnel streams cannot be resumed after an overflow/drop; close and let caller reopen.
        finishClose('unreachable', true);
      },
      onEvent: (ev) => {
        if (closed || ev.topic !== topic) return;
        const raw = ev.event as { type?: unknown; message?: { kind?: unknown } } | null;
        if (raw?.type !== 'homeBox.message' || !raw.message || typeof raw.message.kind !== 'string') {
          return;
        }
        const parsed = readHomeLive(raw.message as { kind: string });
        if (!parsed) return;
        if (parsed.kind === 'sealed' && parsed.tunnel === tunnel) {
          if (parsed.seq !== nextRecvSeq) {
            finishClose('closed', true);
            return;
          }
          nextRecvSeq += 1;
          try {
            const bytes = decodeBase64(parsed.data);
            if (bytes.byteLength > 0) emitData(bytes);
          } catch {
            finishClose('closed', true);
          }
        } else if (parsed.kind === 'sealed_closed' && parsed.tunnel === tunnel) {
          finishClose(parsed.why, false);
        }
      },
    });
  });

  return {
    route: 'whombat',
    async send(bytes: Uint8Array): Promise<void> {
      if (closed) throw new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' });
      if (bytes.byteLength === 0) return;
      const promises: Promise<void>[] = [];
      for (let off = 0; off < bytes.byteLength; off += HOME_SEALED_PIECE_BYTES) {
        while (!closed && inFlight >= HOME_TUNNEL_PIECES_IN_FLIGHT) {
          await new Promise<void>((resolve) => sendWaiters.push(resolve));
        }
        if (closed) throw new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' });
        const piece = bytes.subarray(off, Math.min(bytes.byteLength, off + HOME_SEALED_PIECE_BYTES));
        const seq = nextSendSeq;
        nextSendSeq += 1;
        inFlight += 1;
        const p = api
          .call('tunnel.send', { tunnel, seq, data: encodeBase64(piece) })
          .then(
            () => undefined,
            (err) => {
              finishClose('closed', false);
              throw err;
            },
          )
          .finally(() => {
            inFlight -= 1;
            wakeSenders();
          });
        promises.push(p);
      }
      await Promise.all(promises);
    },
    onData(listener) {
      if (closed) return () => {};
      dataListeners.add(listener);
      if (earlyData.length > 0) {
        const queued = earlyData.splice(0);
        for (const chunk of queued) listener(chunk);
      }
      return () => {
        dataListeners.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener(closeReason ?? 'closed');
        return () => {};
      }
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    async close() {
      finishClose('closed', true);
    },
  };
}

/**
 * Adapts any `HomeSealedPipe` (Whombat tunnel, home-network WebSocket, or own Link) into `@whombat/secure-channel`'s
 * `ByteStream` interface.
 */
export function pipeByteStream(pipe: HomeSealedPipe): ByteStream {
  const HIGH_WATER = 256 * 1024;
  const inbound: Uint8Array[] = [];
  let pendingRead: { resolve: (v: Uint8Array | null) => void; reject: (e: unknown) => void } | null = null;
  let ended = false;
  let failure: Error | null = null;
  let queuedWriteBytes = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let writeError: Error | null = null;

  const offData = pipe.onData((bytes) => {
    if (ended || failure) return;
    if (pendingRead) {
      const r = pendingRead;
      pendingRead = null;
      r.resolve(bytes);
    } else {
      inbound.push(bytes);
    }
  });

  const offClose = pipe.onClose((why) => {
    if (ended || failure) return;
    if (why === 'closed') {
      ended = true;
      if (pendingRead) {
        const r = pendingRead;
        pendingRead = null;
        r.resolve(null);
      }
    } else {
      failure = new Error(`Home tunnel closed: ${why}`);
      if (pendingRead) {
        const r = pendingRead;
        pendingRead = null;
        r.reject(failure);
      }
    }
  });

  const cleanup = () => {
    offData();
    offClose();
  };

  return {
    read(): Promise<Uint8Array | null> {
      const next = inbound.shift();
      if (next !== undefined) return Promise.resolve(next);
      if (failure) return Promise.reject(failure);
      if (ended) return Promise.resolve(null);
      if (pendingRead) return Promise.reject(new Error('Concurrent read on HomeSealedPipe ByteStream'));
      return new Promise((resolve, reject) => {
        pendingRead = { resolve, reject };
      });
    },
    write(chunk: Uint8Array): boolean {
      if (ended || failure || writeError) {
        throw writeError ?? failure ?? new Error('HomeSealedPipe is closed');
      }
      const copy = new Uint8Array(chunk);
      queuedWriteBytes += copy.byteLength;
      writeChain = writeChain
        .then(() => pipe.send(copy))
        .catch((err) => {
          writeError = err instanceof Error ? err : new Error(String(err));
          if (!failure) {
            failure = writeError;
            if (pendingRead) {
              const r = pendingRead;
              pendingRead = null;
              r.reject(failure);
            }
          }
          throw writeError;
        })
        .finally(() => {
          queuedWriteBytes = Math.max(0, queuedWriteBytes - copy.byteLength);
        });
      // Prevent unhandled rejection when caller doesn't await drained() before next write.
      writeChain.catch(() => {});
      return queuedWriteBytes < HIGH_WATER;
    },
    async drained(): Promise<void> {
      await writeChain;
      if (writeError) throw writeError;
    },
    async close(): Promise<void> {
      try {
        await writeChain;
      } catch {
        // ignore flush error on close
      }
      ended = true;
      cleanup();
      if (pendingRead) {
        const r = pendingRead;
        pendingRead = null;
        r.resolve(null);
      }
      await pipe.close();
    },
    abort(reason: Error): void {
      if (!failure) failure = reason;
      ended = true;
      cleanup();
      if (pendingRead) {
        const r = pendingRead;
        pendingRead = null;
        r.reject(reason);
      }
      void pipe.close().catch(() => {});
    },
  };
}
