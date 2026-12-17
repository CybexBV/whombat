import { AdbCommand, type AdbPacketInit, calculateChecksum } from '@yume-chan/adb';
import { Consumable } from '@yume-chan/stream-extra';
import { describe, expect, it } from 'vitest';
import { ADB_HEADER_BYTES, createConsoleAdbConnection } from './consoleAdbConnection';
import {
  PIXEL_SOCKET_STATE,
  type PixelConsoleCloseEvent,
  type PixelConsoleErrorEvent,
  type PixelConsoleMessageEvent,
  type PixelConsoleOpenEvent,
  type PixelConsoleSocket,
} from './ticket';

class FakeConsoleSocket implements PixelConsoleSocket {
  readyState: number = PIXEL_SOCKET_STATE.OPEN;
  binaryType: 'arraybuffer' | 'blob' = 'arraybuffer';
  bufferedAmount = 0;
  error = null as PixelConsoleSocket['error'];
  onopen: ((event: PixelConsoleOpenEvent) => void) | null = null;
  onmessage: ((event: PixelConsoleMessageEvent) => void) | null = null;
  onclose: ((event: PixelConsoleCloseEvent) => void) | null = null;
  onerror: ((event: PixelConsoleErrorEvent) => void) | null = null;

  readonly sentChunks: Uint8Array[] = [];
  closed = false;

  readonly #listeners = {
    open: new Set<(event: PixelConsoleOpenEvent) => void>(),
    message: new Set<(event: PixelConsoleMessageEvent) => void>(),
    close: new Set<(event: PixelConsoleCloseEvent) => void>(),
    error: new Set<(event: PixelConsoleErrorEvent) => void>(),
  };

  addEventListener(type: 'open', listener: (event: PixelConsoleOpenEvent) => void): void;
  addEventListener(type: 'message', listener: (event: PixelConsoleMessageEvent) => void): void;
  addEventListener(type: 'close', listener: (event: PixelConsoleCloseEvent) => void): void;
  addEventListener(type: 'error', listener: (event: PixelConsoleErrorEvent) => void): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: never) => void): void {
    (this.#listeners[type] as Set<(event: never) => void>).add(listener);
  }

  removeEventListener(type: 'open', listener: (event: PixelConsoleOpenEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: PixelConsoleMessageEvent) => void): void;
  removeEventListener(type: 'close', listener: (event: PixelConsoleCloseEvent) => void): void;
  removeEventListener(type: 'error', listener: (event: PixelConsoleErrorEvent) => void): void;
  removeEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: never) => void): void {
    (this.#listeners[type] as Set<(event: never) => void>).delete(listener);
  }

  send(data: ArrayBuffer | ArrayBufferView): void {
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data).slice()
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    this.sentChunks.push(bytes);
  }

  close(): void {
    this.closed = true;
    this.readyState = PIXEL_SOCKET_STATE.CLOSED;
  }

  pushIncoming(bytes: Uint8Array): void {
    const copy = bytes.slice();
    for (const fn of [...this.#listeners.message]) {
      fn({ type: 'message', data: copy.buffer });
    }
  }

  emitRemoteClose(code = 1000, reason = '', wasClean = true): void {
    this.readyState = PIXEL_SOCKET_STATE.CLOSED;
    for (const fn of [...this.#listeners.close]) {
      fn({ type: 'close', code, reason, wasClean });
    }
  }
}

function encodePacket(
  command: number,
  arg0: number,
  arg1: number,
  payload: Uint8Array = new Uint8Array(0),
  opts: { checksum?: number; magic?: number } = {},
): Uint8Array {
  const out = new Uint8Array(ADB_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, command >>> 0, true);
  view.setUint32(4, arg0 >>> 0, true);
  view.setUint32(8, arg1 >>> 0, true);
  view.setUint32(12, payload.byteLength >>> 0, true);
  view.setUint32(16, (opts.checksum ?? calculateChecksum(payload)) >>> 0, true);
  view.setUint32(20, (opts.magic ?? ~command >>> 0) >>> 0, true);
  out.set(payload, ADB_HEADER_BYTES);
  return out;
}

describe('createConsoleAdbConnection', () => {
  it('drains stale USB bytes before CNXN until quiet, then parses fragmented and coalesced packets', async () => {
    const socket = new FakeConsoleSocket();
    const handlePromise = createConsoleAdbConnection(socket, {
      staleDrainQuietMs: 25,
      staleDrainMaxBytes: 1024,
      staleDrainMaxTotalMs: 500,
    });

    // Inject garbage leftover USB reply bytes before quiet settles.
    socket.pushIncoming(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]));
    const handle = await handlePromise;
    expect(handle.stats().drainedStaleBytes).toBe(6);

    const reader = handle.connection.readable.getReader();
    const bannerPayload = new TextEncoder().encode('device::ro.product.model=Pixel 9 Pro XL;');
    const cnxn = encodePacket(AdbCommand.Connect, 0x01000001, 1024 * 1024, bannerPayload, { checksum: 0 });
    const okay = encodePacket(AdbCommand.Okay, 7, 1);

    // Deliver CNXN split across odd byte boundaries, then OKAY coalesced with its tail.
    const combined = new Uint8Array(cnxn.byteLength + okay.byteLength);
    combined.set(cnxn, 0);
    combined.set(okay, cnxn.byteLength);
    socket.pushIncoming(combined.subarray(0, 7));
    socket.pushIncoming(combined.subarray(7, 29));
    socket.pushIncoming(combined.subarray(29));

    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(first.value?.command).toBe(AdbCommand.Connect);
    expect(new TextDecoder().decode(first.value?.payload)).toContain('Pixel 9 Pro XL');

    const second = await reader.read();
    expect(second.done).toBe(false);
    expect(second.value).toMatchObject({ command: AdbCommand.Okay, arg0: 7, arg1: 1 });

    reader.releaseLock();
    handle.close();
  });

  it('fails closed when stale USB bytes exceed byte cap or never go quiet', async () => {
    const socket1 = new FakeConsoleSocket();
    const p1 = createConsoleAdbConnection(socket1, {
      staleDrainQuietMs: 30,
      staleDrainMaxBytes: 16,
      staleDrainMaxTotalMs: 300,
    });
    socket1.pushIncoming(new Uint8Array(20));
    await expect(p1).rejects.toMatchObject({ code: 'stale_stream_noise' });
    expect(socket1.closed).toBe(true);

    const socket2 = new FakeConsoleSocket();
    const p2 = createConsoleAdbConnection(socket2, {
      staleDrainQuietMs: 40,
      staleDrainMaxBytes: 1024,
      staleDrainMaxTotalMs: 70,
    });
    const spam = setInterval(() => socket2.pushIncoming(new Uint8Array([1])), 15);
    try {
      await expect(p2).rejects.toMatchObject({ code: 'stale_stream_noise' });
    } finally {
      clearInterval(spam);
    }
  });

  it('deduplicates repeated empty CLSE packets for closed streams while preserving CLSE(0, localId) and failing over cap', async () => {
    const socket = new FakeConsoleSocket();
    const handle = await createConsoleAdbConnection(socket, {
      staleDrainQuietMs: 0,
      maxRepeatedClse: 3,
    });
    const reader = handle.connection.readable.getReader();

    // Authenticate first so post-auth CLSE tracking is active.
    socket.pushIncoming(encodePacket(AdbCommand.Connect, 0x01000001, 1024 * 1024, new Uint8Array(0)));
    expect((await reader.read()).value?.command).toBe(AdbCommand.Connect);

    // First CLSE(9, 1) passes through; next 3 identical repeats are dropped silently; next OPEN's OKAY arrives cleanly.
    socket.pushIncoming(encodePacket(AdbCommand.Close, 9, 1));
    socket.pushIncoming(encodePacket(AdbCommand.Close, 9, 1));
    socket.pushIncoming(encodePacket(AdbCommand.Close, 9, 1));
    socket.pushIncoming(encodePacket(AdbCommand.Close, 9, 1));
    socket.pushIncoming(encodePacket(AdbCommand.Close, 0, 2)); // failed OPEN must pass through
    socket.pushIncoming(encodePacket(AdbCommand.Okay, 10, 3));

    expect((await reader.read()).value).toMatchObject({ command: AdbCommand.Close, arg0: 9, arg1: 1 });
    expect((await reader.read()).value).toMatchObject({ command: AdbCommand.Close, arg0: 0, arg1: 2 });
    expect((await reader.read()).value).toMatchObject({ command: AdbCommand.Okay, arg0: 10, arg1: 3 });
    expect(handle.stats().repeatedClseDropped).toBe(3);

    // One more repeat for (9, 1) exceeds maxRepeatedClse (3) and fails closed.
    socket.pushIncoming(encodePacket(AdbCommand.Close, 9, 1));
    await expect(reader.read()).rejects.toMatchObject({ code: 'protocol_error' });
    expect(socket.closed).toBe(true);
  });

  it('rejects bad magic, bad non-zero checksum, non-empty CLSE, and inbound buffer overflow', async () => {
    // Bad magic
    const s1 = new FakeConsoleSocket();
    const h1 = await createConsoleAdbConnection(s1, { staleDrainQuietMs: 0 });
    const r1 = h1.connection.readable.getReader();
    s1.pushIncoming(encodePacket(AdbCommand.Connect, 1, 1, new Uint8Array(0), { magic: 0x12345678 }));
    await expect(r1.read()).rejects.toMatchObject({ code: 'protocol_error' });

    // Bad non-zero checksum
    const s2 = new FakeConsoleSocket();
    const h2 = await createConsoleAdbConnection(s2, { staleDrainQuietMs: 0 });
    const r2 = h2.connection.readable.getReader();
    s2.pushIncoming(encodePacket(AdbCommand.Connect, 1, 1, new Uint8Array([1, 2, 3]), { checksum: 999 }));
    await expect(r2.read()).rejects.toMatchObject({ code: 'protocol_error' });

    // Non-empty CLSE
    const s3 = new FakeConsoleSocket();
    const h3 = await createConsoleAdbConnection(s3, { staleDrainQuietMs: 0 });
    const r3 = h3.connection.readable.getReader();
    s3.pushIncoming(encodePacket(AdbCommand.Connect, 0x01000001, 4096));
    await r3.read();
    s3.pushIncoming(encodePacket(AdbCommand.Close, 5, 1, new Uint8Array([0xaa])));
    await expect(r3.read()).rejects.toMatchObject({ code: 'protocol_error' });

    // Inbound buffer overflow
    const s4 = new FakeConsoleSocket();
    const h4 = await createConsoleAdbConnection(s4, {
      staleDrainQuietMs: 0,
      maxInboundQueueBytes: 64,
    });
    const r4 = h4.connection.readable.getReader();
    s4.pushIncoming(new Uint8Array(128));
    await expect(r4.read()).rejects.toMatchObject({ code: 'inbound_buffer_overflow' });
    expect(s4.closed).toBe(true);
  });

  it('chunks large outbound packets and enforces outbound backpressure with timeout', async () => {
    const socket = new FakeConsoleSocket();
    const handle = await createConsoleAdbConnection(socket, {
      staleDrainQuietMs: 0,
      maxConsoleChunkBytes: 32,
      maxOutboundBufferedBytes: 64,
      outboundBackpressureTimeoutMs: 120,
      backpressurePollMs: 5,
    });
    const writer = handle.connection.writable.getWriter();

    const payload = new Uint8Array(40).fill(0x55);
    const pkt: AdbPacketInit = {
      command: AdbCommand.Write,
      arg0: 1,
      arg1: 2,
      payload,
      checksum: calculateChecksum(payload),
      magic: AdbCommand.Write ^ 0xffffffff,
    };

    // Apply backpressure: write pauses until bufferedAmount drops below high-water mark.
    socket.bufferedAmount = 128;
    const writePromise = Consumable.WritableStream.write(writer, pkt);
    await new Promise((r) => setTimeout(r, 15));
    expect(socket.sentChunks).toHaveLength(0);

    socket.bufferedAmount = 0;
    await writePromise;
    expect(socket.sentChunks.length).toBe(2); // 24 + 40 = 64 bytes -> two 32-byte chunks
    expect(socket.sentChunks[0]?.byteLength).toBe(32);
    expect(socket.sentChunks[1]?.byteLength).toBe(32);
    expect(handle.stats().packetsSent).toBe(1);

    // If backpressure never clears, write times out cleanly.
    socket.bufferedAmount = 256;
    await expect(Consumable.WritableStream.write(writer, pkt)).rejects.toMatchObject({
      code: 'outbound_backpressure_timeout',
    });
    expect(socket.closed).toBe(true);
  });
});
