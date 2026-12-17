import { webcrypto } from 'node:crypto';
import { ConsoleSocket } from '@whombat/client/session';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { checkBrowserSupport, checkH264WebCodecsSupport } from './errors';
import {
  PIXEL_BROWSER_ACTION,
  PIXEL_CONSOLE_SESSION_PREFIX,
  PIXEL_SOCKET_STATE,
  type PixelConsoleCloseEvent,
  type PixelConsoleErrorEvent,
  type PixelConsoleMessageEvent,
  type PixelConsoleOpenEvent,
  type PixelConsoleSocket,
  requestPixelConsoleSocket,
  sha256Utf8Hex,
  waitForConsoleOpen,
} from './ticket';

class MockConsoleSocket implements PixelConsoleSocket {
  readyState: number = PIXEL_SOCKET_STATE.CONNECTING;
  binaryType: 'arraybuffer' | 'blob' = 'arraybuffer';
  bufferedAmount = 0;
  error = null as PixelConsoleSocket['error'];
  onopen: ((event: PixelConsoleOpenEvent) => void) | null = null;
  onmessage: ((event: PixelConsoleMessageEvent) => void) | null = null;
  onclose: ((event: PixelConsoleCloseEvent) => void) | null = null;
  onerror: ((event: PixelConsoleErrorEvent) => void) | null = null;
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];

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

  send(): void {}

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = PIXEL_SOCKET_STATE.CLOSED;
  }

  emitOpen(): void {
    this.readyState = PIXEL_SOCKET_STATE.OPEN;
    for (const fn of [...this.#listeners.open]) fn({ type: 'open' });
  }

  emitClose(code: number, reason = '', wasClean = false): void {
    this.readyState = PIXEL_SOCKET_STATE.CLOSED;
    for (const fn of [...this.#listeners.close]) fn({ type: 'close', code, reason, wasClean });
  }
}

function secureEnv() {
  return {
    isSecureContext: true,
    crypto: webcrypto as unknown as Crypto,
    indexedDB: new IDBFactory(),
    location: { origin: 'https://app.example.com', hostname: 'app.example.com' },
    navigator: { maxTouchPoints: 5 },
  };
}

describe('browser capability checks', () => {
  it('reports secure context, storage, WebCodecs, and touch capability accurately', () => {
    const base = secureEnv();
    const insecure = checkBrowserSupport({ ...base, isSecureContext: false });
    expect(insecure.adbSupported).toBe(false);
    expect(insecure.screenSupported).toBe(false);
    expect(insecure.reasons).toContain('insecure_context');

    const adbOnly = checkBrowserSupport({
      ...base,
      VideoDecoder: undefined,
      EncodedVideoChunk: undefined,
    });
    expect(adbOnly.adbSupported).toBe(true);
    expect(adbOnly.screenSupported).toBe(false);
    expect(adbOnly.touchCapable).toBe(true);
    expect(adbOnly.reasons).toEqual(['webcodecs_unsupported']);

    const full = checkBrowserSupport({
      ...base,
      VideoDecoder: class {} as unknown as typeof VideoDecoder,
      EncodedVideoChunk: class {} as unknown as typeof EncodedVideoChunk,
    });
    expect(full.adbSupported).toBe(true);
    expect(full.screenSupported).toBe(true);
    expect(full.reasons).toEqual([]);
  });

  it('probes H.264 WebCodecs hardware and fallback support safely', async () => {
    const base = secureEnv();
    const isConfigSupported = vi
      .fn()
      .mockResolvedValueOnce({ supported: false })
      .mockResolvedValueOnce({ supported: true });
    const FakeDecoder = Object.assign(() => {}, { isConfigSupported });

    const result = await checkH264WebCodecsSupport('avc1.42E01F', {
      ...base,
      VideoDecoder: FakeDecoder as unknown as typeof VideoDecoder,
    });
    expect(result).toEqual({
      supported: true,
      hardwareAccelerated: false,
      codec: 'avc1.42E01F',
    });
    expect(isConfigSupported).toHaveBeenCalledTimes(2);

    const insecure = await checkH264WebCodecsSupport('avc1.42E01F', {
      ...base,
      isSecureContext: false,
      VideoDecoder: FakeDecoder as unknown as typeof VideoDecoder,
    });
    expect(insecure.supported).toBe(false);
  });
});

describe('requestPixelConsoleSocket ticket helper', () => {
  it('generates 64-hex token, sends sha256(utf8(token)) in owner action, opens pixel- session, and never exposes token', async () => {
    const env = secureEnv();
    const socket = new MockConsoleSocket();
    let seenAction: { action: string; target: string } | null = null;
    let seenConsoleTarget: { burrow: string; sessionId: string; token: string } | null = null;

    const result = await requestPixelConsoleSocket({
      burrow: 'bur_test_1',
      env,
      async runOwnerAction(payload) {
        seenAction = payload;
        // openConsole must not be called until owner action finishes.
        expect(seenConsoleTarget).toBeNull();
      },
      openConsole(target) {
        seenConsoleTarget = target;
        return socket;
      },
    });

    if (!seenAction || !seenConsoleTarget) throw new Error('expected action and console target');
    const action: { action: string; target: string } = seenAction;
    const consoleTarget: { burrow: string; sessionId: string; token: string } = seenConsoleTarget;
    expect(action.action).toBe(PIXEL_BROWSER_ACTION);
    expect(action.target).toMatch(/^[0-9a-f]{64}$/);
    expect(consoleTarget.token).toMatch(/^[0-9a-f]{64}$/);
    expect(consoleTarget.token).not.toBe(action.target);

    // Confirm exact brief contract: target === sha256(utf8(token)).
    const expectedTarget = await sha256Utf8Hex(consoleTarget.token, env.crypto);
    expect(action.target).toBe(expectedTarget);
    expect(consoleTarget.burrow).toBe('bur_test_1');
    expect(consoleTarget.sessionId).toBe(`${PIXEL_CONSOLE_SESSION_PREFIX}${expectedTarget}`);

    expect(result.socket).toBe(socket);
    expect(result.sessionId).toBe(`${PIXEL_CONSOLE_SESSION_PREFIX}${expectedTarget}`);
    expect(result.target).toBe(expectedTarget);
    // Token must never be returned or persisted in web storage.
    expect('token' in result).toBe(false);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('does not open console when owner action fails, and fails cleanly when console is unavailable or aborted', async () => {
    const env = secureEnv();
    const openConsole = vi.fn(() => new MockConsoleSocket());

    await expect(
      requestPixelConsoleSocket({
        burrow: 'bur_1',
        env,
        runOwnerAction: async () => {
          throw new Error('owner denied');
        },
        openConsole,
      }),
    ).rejects.toThrow('owner denied');
    expect(openConsole).not.toHaveBeenCalled();

    await expect(
      requestPixelConsoleSocket({
        burrow: 'bur_1',
        env,
        runOwnerAction: async () => {},
        openConsole: () => null,
      }),
    ).rejects.toMatchObject({ code: 'console_unavailable' });

    const ac = new AbortController();
    await expect(
      requestPixelConsoleSocket({
        burrow: 'bur_1',
        env,
        signal: ac.signal,
        runOwnerAction: async () => {
          ac.abort();
        },
        openConsole,
      }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(openConsole).not.toHaveBeenCalled();
  });
});

describe('waitForConsoleOpen', () => {
  it('resolves when open fires, times out and closes when stuck, and rejects on early close', async () => {
    const s1 = new MockConsoleSocket();
    const p1 = waitForConsoleOpen(s1, { timeoutMs: 200 });
    s1.emitOpen();
    await expect(p1).resolves.toBeUndefined();

    const s2 = new MockConsoleSocket();
    await expect(waitForConsoleOpen(s2, { timeoutMs: 25 })).rejects.toMatchObject({
      code: 'connect_timeout',
    });
    expect(s2.closeCalls).toHaveLength(1);

    const s3 = new MockConsoleSocket();
    s3.error = { code: 'refused', message: 'denied' };
    const p3 = waitForConsoleOpen(s3, { timeoutMs: 200 });
    s3.emitClose(4003, 'refused', false);
    await expect(p3).rejects.toMatchObject({ code: 'session_closed' });

    // Real @whombat/client/session ConsoleSocket is directly assignable to PixelConsoleSocket.
    const realSocket = new ConsoleSocket('session:console/pixel-test');
    const openReal = waitForConsoleOpen(realSocket, { timeoutMs: 200 });
    realSocket._open('pixel-adb');
    await expect(openReal).resolves.toBeUndefined();
    realSocket.close();
  });
});
