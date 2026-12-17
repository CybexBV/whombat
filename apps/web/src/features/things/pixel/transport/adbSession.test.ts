import { webcrypto } from 'node:crypto';
import { AdbAuthType, AdbCommand, calculateChecksum } from '@yume-chan/adb';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { hasActivePixelAdbSession, openPixelAdbSession, type PixelAdbSessionState } from './adbSession';
import { ADB_HEADER_BYTES } from './consoleAdbConnection';
import * as transportExports from './index';
import { deletePixelAdbKey } from './keys';
import {
  PIXEL_SOCKET_STATE,
  type PixelConsoleCloseEvent,
  type PixelConsoleErrorEvent,
  type PixelConsoleMessageEvent,
  type PixelConsoleOpenEvent,
  type PixelConsoleSocket,
} from './ticket';

interface FakeAdbdOptions {
  /** Whether the fake Pixel already trusts the browser's signature on first AUTH. */
  trusted?: boolean;
  skipAuth?: boolean;
  /** Whether the owner approves when AUTH(PublicKey) arrives (false = send 3rd AUTH to deny). */
  approvePublicKey?: boolean;
  /** Keep hanging on CNXN or AUTH(PublicKey) to test timeouts. */
  hangAt?: 'cnxn' | 'approval' | null;
  /** Inject stale USB bytes right after socket open before CNXN. */
  staleLeadingBytes?: Uint8Array;
  /** Emit repeated CLSE packets when closing mock ADB streams. */
  repeatClseCount?: number;
  /** Custom device banner string. */
  banner?: string;
}

function encodeAdbPacket(
  command: number,
  arg0: number,
  arg1: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(ADB_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, command >>> 0, true);
  view.setUint32(4, arg0 >>> 0, true);
  view.setUint32(8, arg1 >>> 0, true);
  view.setUint32(12, payload.byteLength >>> 0, true);
  view.setUint32(16, calculateChecksum(payload) >>> 0, true);
  view.setUint32(20, (~command >>> 0) >>> 0, true);
  out.set(payload, ADB_HEADER_BYTES);
  return out;
}

/** In-memory fake Android adbd speaking raw ADB packets over a PixelConsoleSocket. */
class FakeAdbdSocket implements PixelConsoleSocket {
  readyState: number = PIXEL_SOCKET_STATE.CONNECTING;
  binaryType: 'arraybuffer' | 'blob' = 'arraybuffer';
  bufferedAmount = 0;
  error = null as PixelConsoleSocket['error'];
  onopen: ((event: PixelConsoleOpenEvent) => void) | null = null;
  onmessage: ((event: PixelConsoleMessageEvent) => void) | null = null;
  onclose: ((event: PixelConsoleCloseEvent) => void) | null = null;
  onerror: ((event: PixelConsoleErrorEvent) => void) | null = null;

  closed = false;
  receivedPublicKey: string | null = null;
  receivedSignatureBytes: number | null = null;
  readonly openedServices: string[] = [];

  readonly #opts: Required<FakeAdbdOptions>;
  #rxBuf = new Uint8Array(0);
  #nextRemoteId = 100;
  readonly #pendingClose = new Map<string, { remoteId: number; localId: number }>();
  readonly #listeners = {
    open: new Set<(event: PixelConsoleOpenEvent) => void>(),
    message: new Set<(event: PixelConsoleMessageEvent) => void>(),
    close: new Set<(event: PixelConsoleCloseEvent) => void>(),
    error: new Set<(event: PixelConsoleErrorEvent) => void>(),
  };

  constructor(opts: FakeAdbdOptions = {}) {
    this.#opts = {
      trusted: opts.trusted ?? false,
      skipAuth: opts.skipAuth ?? false,
      approvePublicKey: opts.approvePublicKey ?? true,
      hangAt: opts.hangAt ?? null,
      staleLeadingBytes: opts.staleLeadingBytes ?? new Uint8Array(0),
      repeatClseCount: opts.repeatClseCount ?? 0,
      banner:
        opts.banner ??
        'device::ro.product.name=komodo;ro.product.model=Pixel 9 Pro XL;ro.product.device=komodo;features=shell_v2,cmd,stat_v2',
    };

    queueMicrotask(() => {
      if (this.closed) return;
      this.readyState = PIXEL_SOCKET_STATE.OPEN;
      for (const fn of [...this.#listeners.open]) fn({ type: 'open' });
      if (this.#opts.staleLeadingBytes.byteLength > 0) {
        this.#emitBytes(this.#opts.staleLeadingBytes);
      }
    });
  }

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
    if (this.closed) return;
    const chunk =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const merged = new Uint8Array(this.#rxBuf.byteLength + chunk.byteLength);
    merged.set(this.#rxBuf, 0);
    merged.set(chunk, this.#rxBuf.byteLength);
    this.#rxBuf = merged;
    this.#processPackets();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = PIXEL_SOCKET_STATE.CLOSED;
  }

  #emitBytes(bytes: Uint8Array): void {
    if (this.closed) return;
    const copy = bytes.slice();
    queueMicrotask(() => {
      if (this.closed) return;
      for (const fn of [...this.#listeners.message]) {
        fn({ type: 'message', data: copy.buffer });
      }
    });
  }

  #sendPacket(command: number, arg0: number, arg1: number, payload?: Uint8Array): void {
    this.#emitBytes(encodeAdbPacket(command, arg0, arg1, payload));
  }

  #processPackets(): void {
    while (this.#rxBuf.byteLength >= ADB_HEADER_BYTES) {
      const view = new DataView(this.#rxBuf.buffer, this.#rxBuf.byteOffset, ADB_HEADER_BYTES);
      const command = view.getUint32(0, true);
      const arg0 = view.getUint32(4, true);
      const arg1 = view.getUint32(8, true);
      const payloadLength = view.getUint32(12, true);
      if (this.#rxBuf.byteLength < ADB_HEADER_BYTES + payloadLength) return;

      const payload = this.#rxBuf.slice(ADB_HEADER_BYTES, ADB_HEADER_BYTES + payloadLength);
      this.#rxBuf = this.#rxBuf.slice(ADB_HEADER_BYTES + payloadLength);
      this.#handlePacket(command, arg0, arg1, payload);
    }
  }

  #handlePacket(command: number, arg0: number, arg1: number, payload: Uint8Array): void {
    if (command === AdbCommand.Connect) {
      if (this.#opts.hangAt === 'cnxn') return;
      if (this.#opts.skipAuth) {
        this.#sendPacket(
          AdbCommand.Connect,
          0x01000001,
          1024 * 1024,
          new TextEncoder().encode(this.#opts.banner),
        );
        return;
      }
      const token = new Uint8Array(20).fill(0x42);
      this.#sendPacket(AdbCommand.Auth, AdbAuthType.Token, 0, token);
      return;
    }

    if (command === AdbCommand.Auth) {
      if (arg0 === AdbAuthType.Signature) {
        this.receivedSignatureBytes = payload.byteLength;
        if (this.#opts.trusted) {
          this.#sendPacket(
            AdbCommand.Connect,
            0x01000001,
            1024 * 1024,
            new TextEncoder().encode(this.#opts.banner),
          );
        } else {
          const token2 = new Uint8Array(20).fill(0x99);
          this.#sendPacket(AdbCommand.Auth, AdbAuthType.Token, 0, token2);
        }
        return;
      }
      if (arg0 === AdbAuthType.PublicKey) {
        this.receivedPublicKey = new TextDecoder().decode(payload);
        if (this.#opts.hangAt === 'approval') return;
        if (this.#opts.approvePublicKey) {
          this.#sendPacket(
            AdbCommand.Connect,
            0x01000001,
            1024 * 1024,
            new TextEncoder().encode(this.#opts.banner),
          );
        } else {
          // Reject by sending a 3rd AUTH token.
          this.#sendPacket(AdbCommand.Auth, AdbAuthType.Token, 0, new Uint8Array(20).fill(0xee));
        }
      }
      return;
    }

    if (command === AdbCommand.Open) {
      const localId = arg0;
      const service = new TextDecoder().decode(payload).replace(/\0$/, '');
      this.openedServices.push(service);
      const remoteId = this.#nextRemoteId++;
      this.#sendPacket(AdbCommand.Okay, remoteId, localId);
      const reply = new TextEncoder().encode(`echo:${service}`);
      this.#pendingClose.set(`${localId}:${remoteId}`, { remoteId, localId });
      // Wait one tick after OKAY so the client finishes OPEN before WRTE arrives (standard ADB).
      setTimeout(() => {
        if (!this.closed) this.#sendPacket(AdbCommand.Write, remoteId, localId, reply);
      }, 1);
      return;
    }

    if (command === AdbCommand.Okay) {
      // Without delayed_ack, adbd sends CLSE after the client ACKs WRTE.
      const pending = this.#pendingClose.get(`${arg0}:${arg1}`);
      if (pending) {
        this.#pendingClose.delete(`${arg0}:${arg1}`);
        for (let i = 0; i <= this.#opts.repeatClseCount; i += 1) {
          this.#sendPacket(AdbCommand.Close, pending.remoteId, pending.localId);
        }
      }
    }
  }
}

function makeEnv() {
  return {
    isSecureContext: true,
    crypto: webcrypto as unknown as Crypto,
    indexedDB: new IDBFactory(),
    location: { origin: 'https://app.example.com', hostname: 'app.example.com' },
  };
}

describe('openPixelAdbSession', () => {
  it('completes first-time pairing with approval callback, drains stale bytes, handles repeated CLSE, and exposes typed Adb', async () => {
    const env = makeEnv();
    const keyDbName = 'test-adb-session-pair';
    const states: PixelAdbSessionState[] = [];
    const approvals: string[] = [];

    let fakeSocket: FakeAdbdSocket | null = null;

    const session = await openPixelAdbSession({
      targetId: 'pixel-pair-1',
      burrow: 'bur_1',
      env,
      keyDbName,
      expectedDevice: { model: 'Pixel 9 Pro XL', device: 'komodo' },
      connectionOptions: { staleDrainQuietMs: 15 },
      runOwnerAction: async () => {},
      openConsole: () => {
        fakeSocket = new FakeAdbdSocket({
          trusted: false,
          approvePublicKey: true,
          staleLeadingBytes: new Uint8Array([0x01, 0xaa, 0xbb, 0xcc]),
          repeatClseCount: 4,
        });
        return fakeSocket;
      },
      onStateChange: (s) => states.push(s),
      onApprovalRequired: (info) => approvals.push(info.fingerprint),
    });

    expect(states).toEqual(['connecting', 'authenticating', 'awaiting_approval', 'ready']);
    expect(approvals).toEqual([session.keyInfo.fingerprint]);
    if (!fakeSocket) throw new Error('expected fakeSocket');
    const openedSocket: FakeAdbdSocket = fakeSocket;
    expect(openedSocket.receivedSignatureBytes).toBe(256);
    expect(openedSocket.receivedPublicKey).toContain(session.keyInfo.label);
    expect(session.banner.model).toBe('Pixel 9 Pro XL');
    expect(session.banner.device).toBe('komodo');
    expect(session.stats.drainedStaleBytes).toBe(4);
    expect(hasActivePixelAdbSession('pixel-pair-1')).toBe(true);

    // Run two sequential ADB streams over the exposed typed Adb instance to verify repeated CLSE recovery.
    for (const service of ['service-one', 'service-two']) {
      const adbSocket = await session.adb.createSocket(service);
      const reader = adbSocket.readable.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      expect(new TextDecoder().decode(merged)).toBe(`echo:${service}`);
    }

    expect(session.stats.repeatedClseDropped).toBe(8); // 4 repeats per stream x 2 streams

    // Enforces single active session per target without invoking runOwnerAction.
    const secondAction = vi.fn(async () => {});
    await expect(
      openPixelAdbSession({
        targetId: 'pixel-pair-1',
        burrow: 'bur_1',
        env,
        keyDbName,
        runOwnerAction: secondAction,
        openConsole: () => new FakeAdbdSocket({ trusted: true }),
      }),
    ).rejects.toMatchObject({ code: 'session_already_active' });
    expect(secondAction).not.toHaveBeenCalled();

    const cleanupSpy = vi.fn();
    session.registerCleanup(cleanupSpy);
    await session.close();
    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(session.state).toBe('closed');
    expect(hasActivePixelAdbSession('pixel-pair-1')).toBe(false);
    expect(await session.closed).toEqual({ reason: 'client_closed', error: null });
  });

  it('handles trusted reconnect without approval prompt, device mismatch, unauthorized, and timeouts', async () => {
    const env = makeEnv();
    const keyDbName = 'test-adb-session-states';

    // Trusted reconnect skips awaiting_approval.
    const states: PixelAdbSessionState[] = [];
    const s1 = await openPixelAdbSession({
      targetId: 'pixel-trusted',
      burrow: 'bur_1',
      env,
      keyDbName,
      connectionOptions: { staleDrainQuietMs: 0 },
      runOwnerAction: async () => {},
      openConsole: () => new FakeAdbdSocket({ trusted: true }),
      onStateChange: (s) => states.push(s),
    });
    expect(states).toEqual(['connecting', 'authenticating', 'ready']);
    await s1.close();

    await expect(
      openPixelAdbSession({
        targetId: 'pixel-unverified',
        burrow: 'bur_1',
        env,
        keyDbName,
        connectionOptions: { staleDrainQuietMs: 0 },
        runOwnerAction: async () => {},
        openConsole: () => new FakeAdbdSocket({ skipAuth: true }),
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    expect(hasActivePixelAdbSession('pixel-unverified')).toBe(false);

    // Unauthorized when Android denies public key.
    await expect(
      openPixelAdbSession({
        targetId: 'pixel-denied',
        burrow: 'bur_1',
        env,
        keyDbName,
        connectionOptions: { staleDrainQuietMs: 0 },
        runOwnerAction: async () => {},
        openConsole: () => new FakeAdbdSocket({ trusted: false, approvePublicKey: false }),
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    expect(hasActivePixelAdbSession('pixel-denied')).toBe(false);

    // Device mismatch closes and releases slot.
    await expect(
      openPixelAdbSession({
        targetId: 'pixel-mismatch',
        burrow: 'bur_1',
        env,
        keyDbName,
        expectedDevice: { model: 'Pixel 9 Pro XL', device: 'komodo' },
        connectionOptions: { staleDrainQuietMs: 0 },
        runOwnerAction: async () => {},
        openConsole: () =>
          new FakeAdbdSocket({
            trusted: true,
            banner: 'device::ro.product.model=Other Phone;ro.product.device=other',
          }),
      }),
    ).rejects.toMatchObject({ code: 'device_mismatch' });
    expect(hasActivePixelAdbSession('pixel-mismatch')).toBe(false);

    // Initial handshake timeout.
    await expect(
      openPixelAdbSession({
        targetId: 'pixel-auth-timeout',
        burrow: 'bur_1',
        env,
        keyDbName,
        handshakeTimeoutMs: 40,
        connectionOptions: { staleDrainQuietMs: 0 },
        runOwnerAction: async () => {},
        openConsole: () => new FakeAdbdSocket({ hangAt: 'cnxn' }),
      }),
    ).rejects.toMatchObject({ code: 'auth_timeout' });

    // Owner approval timeout on Pixel.
    await expect(
      openPixelAdbSession({
        targetId: 'pixel-approval-timeout',
        burrow: 'bur_1',
        env,
        keyDbName,
        approvalTimeoutMs: 40,
        connectionOptions: { staleDrainQuietMs: 0 },
        runOwnerAction: async () => {},
        openConsole: () => new FakeAdbdSocket({ trusted: false, hangAt: 'approval' }),
      }),
    ).rejects.toMatchObject({ code: 'approval_timeout' });
  });

  it('cancels a pending Android approval when the browser key is forgotten', async () => {
    const env = makeEnv();
    const targetId = 'forgotten-during-prompt';
    const keyDbName = 'test-pending-key';
    let notify!: () => void;
    const prompted = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const opening = openPixelAdbSession({
      targetId,
      env,
      keyDbName,
      burrow: 'bur_1',
      connectionOptions: { staleDrainQuietMs: 0 },
      runOwnerAction: async () => {},
      openConsole: () => new FakeAdbdSocket({ hangAt: 'approval' }),
      approvalTimeoutMs: 1000,
      onApprovalRequired: notify,
    });
    const checked = expect(opening).rejects.toMatchObject({ code: 'aborted' });
    await prompted;
    await deletePixelAdbKey(targetId, { env, dbName: keyDbName });
    await checked;
    expect(hasActivePixelAdbSession(targetId)).toBe(false);
  });

  it('auto-tears down active session when key is deleted or hard session duration expires', async () => {
    const env = makeEnv();
    const keyDbName = 'test-adb-session-teardown';

    // Key deletion closes live session and runs registered cleanups.
    const s1 = await openPixelAdbSession({
      targetId: 'pixel-del-key',
      burrow: 'bur_1',
      env,
      keyDbName,
      connectionOptions: { staleDrainQuietMs: 0 },
      runOwnerAction: async () => {},
      openConsole: () => new FakeAdbdSocket({ trusted: true }),
    });
    const cleanup1 = vi.fn();
    s1.registerCleanup(cleanup1);
    await deletePixelAdbKey('pixel-del-key', { env, dbName: keyDbName });
    const info1 = await s1.closed;
    expect(info1.reason).toBe('key_deleted');
    expect(cleanup1).toHaveBeenCalledTimes(1);
    expect(hasActivePixelAdbSession('pixel-del-key')).toBe(false);

    // Hard session duration cap auto-expires with a short injected duration.
    const s2 = await openPixelAdbSession({
      targetId: 'pixel-expire',
      burrow: 'bur_1',
      env,
      keyDbName,
      maxSessionDurationMs: 50,
      connectionOptions: { staleDrainQuietMs: 0 },
      runOwnerAction: async () => {},
      openConsole: () => new FakeAdbdSocket({ trusted: true }),
    });
    const cleanup2 = vi.fn();
    s2.registerCleanup(cleanup2);

    const info2 = await s2.closed;
    expect(info2.reason).toBe('expired');
    expect(info2.error?.code).toBe('session_expired');
    expect(cleanup2).toHaveBeenCalledTimes(1);
    expect(hasActivePixelAdbSession('pixel-expire')).toBe(false);
  });

  it('does not export any arbitrary shell UI or clipboard sync helpers from the barrel', () => {
    const exportedNames = Object.keys(transportExports);
    expect(exportedNames.some((n) => /shell|terminal|clipboard|pin/i.test(n))).toBe(false);
  });
});
