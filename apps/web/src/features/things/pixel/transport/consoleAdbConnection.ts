/**
 * Bridges a Whombat `ConsoleSocket` (raw unframed ADB bytes over encrypted console framing)
 * to `@yume-chan/adb`'s `AdbDaemonConnection` packet streams.
 *
 * Safeguards implemented here:
 * - Bounded pre-CNXN quiet drain (`clearPending` equivalent): discards stale USB bytes left over
 *   from an earlier client before sending our first `CNXN`, failing closed if the wire never goes quiet.
 * - Strict 24-byte ADB header validation (`magic == ~command`, payload <= 1 MiB, checksum verified when non-zero).
 * - Bounded repeated-`CLSE` deduplication so Android's duplicate closes for already-closed streams
 *   neither loop nor interfere with subsequent `OPEN` requests.
 * - Finite inbound byte queue (fail closed on overflow) and outbound `bufferedAmount` backpressure
 *   with safe chunking strictly below the console stream's maximum frame size.
 */

import {
  AdbCommand,
  type AdbDaemonConnection,
  type AdbPacketData,
  type AdbPacketInit,
  calculateChecksum,
} from '@yume-chan/adb';
import {
  type Consumable,
  ReadableStream,
  type ReadableStreamDefaultController,
  WritableStream,
} from '@yume-chan/stream-extra';
import { PixelTransportError } from './errors';
import {
  DEFAULT_CONSOLE_OPEN_TIMEOUT_MS,
  PIXEL_SOCKET_STATE,
  type PixelConsoleCloseEvent,
  type PixelConsoleMessageEvent,
  type PixelConsoleSocket,
  waitForConsoleOpen,
} from './ticket';

export const ADB_HEADER_BYTES = 24;
/** Matches the appliance USB relay's maximum ADB packet payload (1 MiB). */
export const ADB_MAX_PAYLOAD_BYTES = 1024 * 1024;
/** Chunk size kept well below the console stream's 2 MiB maximum message size. */
export const DEFAULT_CONSOLE_CHUNK_BYTES = 256 * 1024;
export const DEFAULT_STALE_DRAIN_QUIET_MS = 100;
export const DEFAULT_STALE_DRAIN_MAX_BYTES = 64 * 1024;
export const DEFAULT_STALE_DRAIN_MAX_TOTAL_MS = 1_500;
export const DEFAULT_MAX_INBOUND_QUEUE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES = 1024 * 1024;
export const DEFAULT_OUTBOUND_BACKPRESSURE_TIMEOUT_MS = 10_000;
export const DEFAULT_BACKPRESSURE_POLL_MS = 10;
export const DEFAULT_MAX_REPEATED_CLSE = 64;
export const DEFAULT_MAX_CLOSED_STREAM_HISTORY = 64;
export const DEFAULT_MAX_PRE_AUTH_IGNORED_PACKETS = 64;

export interface ConsoleAdbConnectionOptions {
  readonly connectTimeoutMs?: number;
  readonly staleDrainQuietMs?: number;
  readonly staleDrainMaxBytes?: number;
  readonly staleDrainMaxTotalMs?: number;
  readonly maxPayloadSize?: number;
  readonly maxInboundQueueBytes?: number;
  readonly maxOutboundBufferedBytes?: number;
  readonly maxConsoleChunkBytes?: number;
  readonly outboundBackpressureTimeoutMs?: number;
  readonly backpressurePollMs?: number;
  readonly maxRepeatedClse?: number;
  readonly maxClosedStreamHistory?: number;
  readonly maxPreAuthIgnoredPackets?: number;
  readonly signal?: AbortSignal;
}

export interface ConsoleAdbConnectionStats {
  readonly drainedStaleBytes: number;
  readonly repeatedClseDropped: number;
  readonly preAuthPacketsIgnored: number;
  readonly packetsReceived: number;
  readonly packetsSent: number;
}

export interface ConsoleAdbConnectionHandle {
  readonly connection: AdbDaemonConnection;
  readonly stats: () => ConsoleAdbConnectionStats;
  readonly close: (reason?: string) => void;
}

/** Bounded FIFO byte queue with zero-copy slice extraction when a chunk satisfies a read directly. */
class BoundedByteQueue {
  readonly #chunks: Uint8Array[] = [];
  #headOffset = 0;
  #totalBytes = 0;

  constructor(private readonly maxBytes: number) {}

  get length(): number {
    return this.#totalBytes;
  }

  push(chunk: Uint8Array): boolean {
    if (chunk.byteLength === 0) return true;
    if (this.#totalBytes + chunk.byteLength > this.maxBytes) {
      return false;
    }
    this.#chunks.push(chunk);
    this.#totalBytes += chunk.byteLength;
    return true;
  }

  take(byteLength: number): Uint8Array | null {
    if (byteLength === 0) return new Uint8Array(0);
    if (this.#totalBytes < byteLength) return null;

    const first = this.#chunks[0];
    if (first && first.byteLength - this.#headOffset >= byteLength) {
      const slice = first.subarray(this.#headOffset, this.#headOffset + byteLength);
      this.#headOffset += byteLength;
      this.#totalBytes -= byteLength;
      if (this.#headOffset === first.byteLength) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
      // Copy into a standalone buffer so holding a packet never pins a large incoming slab.
      return slice.slice();
    }

    const out = new Uint8Array(byteLength);
    let written = 0;
    while (written < byteLength) {
      const head = this.#chunks[0];
      if (!head) break;
      const available = head.byteLength - this.#headOffset;
      const toCopy = Math.min(available, byteLength - written);
      out.set(head.subarray(this.#headOffset, this.#headOffset + toCopy), written);
      written += toCopy;
      this.#headOffset += toCopy;
      this.#totalBytes -= toCopy;
      if (this.#headOffset === head.byteLength) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
    }
    return out;
  }

  clear(): void {
    this.#chunks.length = 0;
    this.#headOffset = 0;
    this.#totalBytes = 0;
  }
}

interface ParsedHeader {
  readonly command: number;
  readonly arg0: number;
  readonly arg1: number;
  readonly payloadLength: number;
  readonly checksum: number;
}

function parseAdbHeader(header: Uint8Array, maxPayloadSize: number): ParsedHeader | null {
  if (header.byteLength !== ADB_HEADER_BYTES) return null;
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const command = view.getUint32(0, true);
  const arg0 = view.getUint32(4, true);
  const arg1 = view.getUint32(8, true);
  const payloadLength = view.getUint32(12, true);
  const checksum = view.getUint32(16, true);
  const magic = view.getUint32(20, true);

  if (~command >>> 0 !== magic) {
    return null;
  }
  if (payloadLength > maxPayloadSize) {
    return null;
  }
  return { command, arg0, arg1, payloadLength, checksum };
}

function serializeAdbPacket(packet: AdbPacketInit, maxPayloadSize: number): Uint8Array {
  const payloadLength = packet.payload.byteLength;
  if (payloadLength > maxPayloadSize) {
    throw new PixelTransportError(
      'protocol_error',
      `Outbound ADB payload (${payloadLength} bytes) exceeds limit (${maxPayloadSize} bytes).`,
    );
  }
  const out = new Uint8Array(ADB_HEADER_BYTES + payloadLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, packet.command >>> 0, true);
  view.setUint32(4, packet.arg0 >>> 0, true);
  view.setUint32(8, packet.arg1 >>> 0, true);
  view.setUint32(12, payloadLength >>> 0, true);
  view.setUint32(16, packet.checksum >>> 0, true);
  view.setUint32(20, ~packet.command >>> 0, true);
  if (payloadLength > 0) {
    out.set(packet.payload, ADB_HEADER_BYTES);
  }
  return out;
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]';
}

/**
 * Wait for `socket` to open (if still connecting), drain stale pre-CNXN USB bytes,
 * and construct a bounded `AdbDaemonConnection` over `socket`.
 *
 * Attaches message listeners before `open` fires so stale bytes emitted immediately on
 * connect are never missed between `open` and drain startup.
 */
export async function createConsoleAdbConnection(
  socket: PixelConsoleSocket,
  options: ConsoleAdbConnectionOptions = {},
): Promise<ConsoleAdbConnectionHandle> {
  if (socket.readyState !== PIXEL_SOCKET_STATE.CONNECTING && socket.readyState !== PIXEL_SOCKET_STATE.OPEN) {
    throw new PixelTransportError('session_closed', 'Console socket is closed before starting ADB.');
  }
  if (options.signal?.aborted) {
    socket.close(1000, 'aborted');
    throw new PixelTransportError('aborted', 'ADB connection setup was aborted.');
  }

  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONSOLE_OPEN_TIMEOUT_MS;
  const staleDrainQuietMs = options.staleDrainQuietMs ?? DEFAULT_STALE_DRAIN_QUIET_MS;
  const staleDrainMaxBytes = options.staleDrainMaxBytes ?? DEFAULT_STALE_DRAIN_MAX_BYTES;
  const staleDrainMaxTotalMs = options.staleDrainMaxTotalMs ?? DEFAULT_STALE_DRAIN_MAX_TOTAL_MS;
  const maxPayloadSize = Math.min(options.maxPayloadSize ?? ADB_MAX_PAYLOAD_BYTES, ADB_MAX_PAYLOAD_BYTES);
  const maxInboundQueueBytes = options.maxInboundQueueBytes ?? DEFAULT_MAX_INBOUND_QUEUE_BYTES;
  const maxOutboundBufferedBytes = options.maxOutboundBufferedBytes ?? DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES;
  const maxConsoleChunkBytes = Math.min(
    options.maxConsoleChunkBytes ?? DEFAULT_CONSOLE_CHUNK_BYTES,
    ADB_MAX_PAYLOAD_BYTES,
  );
  const outboundBackpressureTimeoutMs =
    options.outboundBackpressureTimeoutMs ?? DEFAULT_OUTBOUND_BACKPRESSURE_TIMEOUT_MS;
  const backpressurePollMs = Math.max(1, options.backpressurePollMs ?? DEFAULT_BACKPRESSURE_POLL_MS);
  const maxRepeatedClse = options.maxRepeatedClse ?? DEFAULT_MAX_REPEATED_CLSE;
  const maxClosedStreamHistory = options.maxClosedStreamHistory ?? DEFAULT_MAX_CLOSED_STREAM_HISTORY;
  const maxPreAuthIgnoredPackets = options.maxPreAuthIgnoredPackets ?? DEFAULT_MAX_PRE_AUTH_IGNORED_PACKETS;

  let phase: 'draining' | 'active' | 'closed' = staleDrainQuietMs > 0 ? 'draining' : 'active';
  let authenticated = false;
  let drainedStaleBytes = 0;
  let repeatedClseDropped = 0;
  let preAuthPacketsIgnored = 0;
  let packetsReceived = 0;
  let packetsSent = 0;

  const byteQueue = new BoundedByteQueue(maxInboundQueueBytes);
  let pendingHeader: ParsedHeader | null = null;
  const closedStreams = new Map<string, number>();
  let readableController: ReadableStreamDefaultController<AdbPacketData> | null = null;
  let terminalError: PixelTransportError | null = null;
  let streamEnded = false;

  const backpressureWaiters = new Set<() => void>();

  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let totalDrainTimer: ReturnType<typeof setTimeout> | null = null;
  let drainResolve: (() => void) | null = null;
  let drainReject: ((err: PixelTransportError) => void) | null = null;

  const clearDrainTimers = () => {
    if (quietTimer !== null) {
      clearTimeout(quietTimer);
      quietTimer = null;
    }
    if (totalDrainTimer !== null) {
      clearTimeout(totalDrainTimer);
      totalDrainTimer = null;
    }
  };

  const wakeBackpressureWaiters = () => {
    for (const wake of [...backpressureWaiters]) {
      wake();
    }
    backpressureWaiters.clear();
  };

  const recordClosedStream = (key: string) => {
    if (closedStreams.has(key)) return;
    if (closedStreams.size >= maxClosedStreamHistory) {
      const oldest = closedStreams.keys().next().value;
      if (oldest !== undefined) closedStreams.delete(oldest);
    }
    closedStreams.set(key, 0);
  };

  const fail = (err: PixelTransportError, closeSocket = true) => {
    if (phase === 'closed') return;
    phase = 'closed';
    terminalError = err;
    clearDrainTimers();
    byteQueue.clear();
    pendingHeader = null;
    detachListeners();
    wakeBackpressureWaiters();

    if (closeSocket) {
      try {
        socket.close(1000, err.code);
      } catch {
        // Ignore close errors when the socket is already closing or closed.
      }
    }

    if (drainReject) {
      const reject = drainReject;
      drainResolve = null;
      drainReject = null;
      reject(err);
    }

    if (readableController) {
      try {
        readableController.error(err);
      } catch {
        // Ignore if stream was already closed or errored.
      }
      readableController = null;
    }
  };

  const closeClean = (reason = 'closed') => {
    if (phase === 'closed') return;
    phase = 'closed';
    streamEnded = true;
    clearDrainTimers();
    byteQueue.clear();
    pendingHeader = null;
    detachListeners();
    wakeBackpressureWaiters();

    try {
      socket.close(1000, reason);
    } catch {
      // Ignore close errors on already-closed sockets.
    }

    if (drainReject) {
      const reject = drainReject;
      drainResolve = null;
      drainReject = null;
      reject(new PixelTransportError('session_closed', `ADB connection closed (${reason}).`));
    }

    if (readableController) {
      try {
        readableController.close();
      } catch {
        // Ignore if stream was already closed or errored.
      }
      readableController = null;
    }
  };

  /** Filter packets according to ADB auth and repeated-CLSE rules; returns null when packet should be skipped. */
  const filterIncomingPacket = (packet: AdbPacketData): AdbPacketData | null => {
    if (!authenticated) {
      if (packet.command === AdbCommand.Connect) {
        authenticated = true;
        return packet;
      }
      if (packet.command === AdbCommand.Auth) {
        return packet;
      }
      preAuthPacketsIgnored += 1;
      if (preAuthPacketsIgnored > maxPreAuthIgnoredPackets) {
        fail(
          new PixelTransportError(
            'protocol_error',
            'Too many non-authentication ADB packets arrived before CNXN.',
          ),
        );
        return null;
      }
      return null;
    }

    if (packet.command === AdbCommand.Okay && packet.arg0 !== 0 && packet.arg1 !== 0) {
      // A newly opened stream clears any prior record under the same pair.
      closedStreams.delete(`${packet.arg0}:${packet.arg1}`);
      return packet;
    }

    if (packet.command === AdbCommand.Close) {
      if (packet.payload.byteLength !== 0) {
        fail(new PixelTransportError('protocol_error', 'Received ADB CLSE packet with non-empty payload.'));
        return null;
      }
      // CLSE(0, localId) signals a failed OPEN; never suppress it.
      if (packet.arg0 === 0) {
        return packet;
      }
      const key = `${packet.arg0}:${packet.arg1}`;
      const priorRepeats = closedStreams.get(key);
      if (priorRepeats !== undefined) {
        const nextRepeats = priorRepeats + 1;
        if (nextRepeats > maxRepeatedClse) {
          fail(
            new PixelTransportError(
              'protocol_error',
              'Device exceeded the maximum repeated ADB CLSE packet limit.',
            ),
          );
          return null;
        }
        closedStreams.set(key, nextRepeats);
        repeatedClseDropped += 1;
        return null;
      }
      recordClosedStream(key);
      return packet;
    }

    return packet;
  };

  const pumpPackets = () => {
    if (phase !== 'active' || !readableController) return;

    while (phase === 'active' && readableController && (readableController.desiredSize ?? 0) > 0) {
      if (!pendingHeader) {
        const headerBytes = byteQueue.take(ADB_HEADER_BYTES);
        if (!headerBytes) break;
        const parsed = parseAdbHeader(headerBytes, maxPayloadSize);
        if (!parsed) {
          fail(new PixelTransportError('protocol_error', 'Received invalid ADB packet header.'));
          return;
        }
        pendingHeader = parsed;
      }

      if (byteQueue.length < pendingHeader.payloadLength) {
        break;
      }

      const payload = byteQueue.take(pendingHeader.payloadLength);
      if (!payload) break;
      const header = pendingHeader;
      pendingHeader = null;

      // Modern adbd omits checksums by writing 0; validate whenever non-zero.
      if (header.checksum !== 0 && calculateChecksum(payload) >>> 0 !== header.checksum) {
        fail(new PixelTransportError('protocol_error', 'ADB packet payload checksum mismatch.'));
        return;
      }

      packetsReceived += 1;
      const filtered = filterIncomingPacket({
        command: header.command,
        arg0: header.arg0,
        arg1: header.arg1,
        payload,
      });
      if (phase !== 'active' || !readableController) return;
      if (filtered) {
        readableController.enqueue(filtered);
      }
    }
  };

  const resetQuietTimer = () => {
    if (quietTimer !== null) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (phase !== 'draining') return;
      phase = 'active';
      clearDrainTimers();
      const resolve = drainResolve;
      drainResolve = null;
      drainReject = null;
      resolve?.();
    }, staleDrainQuietMs);
  };

  const onMessage = (event: PixelConsoleMessageEvent) => {
    if (phase === 'closed') return;
    if (!isArrayBuffer(event.data)) {
      fail(new PixelTransportError('protocol_error', 'Console stream delivered non-binary data.'));
      return;
    }
    const chunk = new Uint8Array(event.data);
    if (chunk.byteLength === 0) return;

    if (phase === 'draining') {
      drainedStaleBytes += chunk.byteLength;
      if (drainedStaleBytes > staleDrainMaxBytes) {
        fail(
          new PixelTransportError(
            'stale_stream_noise',
            'USB stream emitted too many stale bytes before authentication.',
          ),
        );
        return;
      }
      resetQuietTimer();
      return;
    }

    if (!byteQueue.push(chunk)) {
      fail(
        new PixelTransportError(
          'inbound_buffer_overflow',
          'Inbound ADB byte buffer exceeded its maximum capacity.',
        ),
      );
      return;
    }
    pumpPackets();
  };

  const onClose = (event: PixelConsoleCloseEvent) => {
    if (phase === 'closed') return;
    if (phase === 'draining') {
      const detail = socket.error?.code ?? `code ${event.code}`;
      fail(
        new PixelTransportError(
          'session_closed',
          `Console closed while draining stale USB bytes (${detail}).`,
        ),
        false,
      );
      return;
    }
    if (event.wasClean && event.code === 1000 && !socket.error) {
      pumpPackets();
      closeClean('remote_closed');
    } else {
      const detail = socket.error?.code ?? `code ${event.code}`;
      fail(new PixelTransportError('session_closed', `Console stream ended (${detail}).`), false);
    }
  };

  const onAbort = () => {
    fail(new PixelTransportError('aborted', 'ADB transport was aborted.'));
  };

  const detachListeners = () => {
    socket.removeEventListener('message', onMessage);
    socket.removeEventListener('close', onClose);
    options.signal?.removeEventListener('abort', onAbort);
  };

  socket.addEventListener('message', onMessage);
  socket.addEventListener('close', onClose);
  options.signal?.addEventListener('abort', onAbort, { once: true });

  if (socket.readyState === PIXEL_SOCKET_STATE.CONNECTING) {
    try {
      await waitForConsoleOpen(socket, { timeoutMs: connectTimeoutMs, signal: options.signal });
    } catch (err) {
      const transportErr =
        err instanceof PixelTransportError
          ? err
          : new PixelTransportError('session_closed', 'Console stream failed to open.', { cause: err });
      fail(transportErr, false);
      throw transportErr;
    }
    // Check if an error (such as stale_stream_noise) already terminated the stream during open.
    if (terminalError) {
      throw terminalError;
    }
  }

  if (phase === 'draining') {
    await new Promise<void>((resolve, reject) => {
      drainResolve = resolve;
      drainReject = reject;
      resetQuietTimer();
      totalDrainTimer = setTimeout(() => {
        fail(
          new PixelTransportError(
            'stale_stream_noise',
            'USB stream did not go quiet before ADB authentication.',
          ),
        );
      }, staleDrainMaxTotalMs);
    });
  }

  const waitForOutboundCapacity = async (): Promise<void> => {
    if (socket.bufferedAmount < maxOutboundBufferedBytes) return;
    const deadline = Date.now() + outboundBackpressureTimeoutMs;
    while (phase === 'active' && socket.bufferedAmount >= maxOutboundBufferedBytes) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const err = new PixelTransportError(
          'outbound_backpressure_timeout',
          'Console outbound buffer remained full past the backpressure timeout.',
        );
        fail(err);
        throw err;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(
          () => {
            backpressureWaiters.delete(wake);
            resolve();
          },
          Math.min(backpressurePollMs, remaining),
        );
        const wake = () => {
          clearTimeout(timer);
          resolve();
        };
        backpressureWaiters.add(wake);
      });
    }
    if (phase !== 'active') {
      throw terminalError ?? new PixelTransportError('session_closed', 'ADB transport is closed.');
    }
  };

  const readable = new ReadableStream<AdbPacketData>(
    {
      start(controller) {
        if (terminalError) {
          controller.error(terminalError);
          return;
        }
        if (streamEnded) {
          controller.close();
          return;
        }
        readableController = controller;
        pumpPackets();
      },
      pull() {
        pumpPackets();
      },
      cancel() {
        closeClean('readable_cancelled');
      },
    },
    { highWaterMark: 16 },
  );

  const writable = new WritableStream<Consumable<AdbPacketInit>>({
    async write(chunk) {
      try {
        const packet = chunk.value;
        if (phase !== 'active' || socket.readyState !== PIXEL_SOCKET_STATE.OPEN) {
          throw terminalError ?? new PixelTransportError('session_closed', 'ADB transport is closed.');
        }

        const serialized = serializeAdbPacket(packet, maxPayloadSize);
        for (let offset = 0; offset < serialized.byteLength; offset += maxConsoleChunkBytes) {
          await waitForOutboundCapacity();
          if (phase !== 'active' || socket.readyState !== PIXEL_SOCKET_STATE.OPEN) {
            throw terminalError ?? new PixelTransportError('session_closed', 'ADB transport is closed.');
          }
          const end = Math.min(offset + maxConsoleChunkBytes, serialized.byteLength);
          const slice = serialized.subarray(offset, end);
          try {
            socket.send(slice);
          } catch (cause) {
            const err = new PixelTransportError('session_closed', 'Failed to send ADB packet on console.', {
              cause,
            });
            fail(err);
            throw err;
          }
        }
        packetsSent += 1;
        chunk.consume();
      } catch (err) {
        // Attach a no-op handler before rejecting `chunk.consumed` so callers that fail at `writer.write`
        // (including `Consumable.WritableStream.write`) do not trigger an unhandled rejection.
        chunk.consumed.catch(() => {});
        chunk.error(err);
        throw err;
      }
    },
    close() {
      closeClean('writable_closed');
    },
    abort() {
      closeClean('writable_aborted');
    },
  });

  return {
    connection: { readable, writable },
    stats: () => ({
      drainedStaleBytes,
      repeatedClseDropped,
      preAuthPacketsIgnored,
      packetsReceived,
      packetsSent,
    }),
    close: closeClean,
  };
}
