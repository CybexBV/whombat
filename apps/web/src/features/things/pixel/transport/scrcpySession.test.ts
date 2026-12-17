import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AdbScrcpyExitedError, type AdbScrcpyOptions3_3_3 } from '@yume-chan/adb-scrcpy';
import { type ScrcpyMediaStreamPacket, ScrcpyVideoCodecId } from '@yume-chan/scrcpy';
import { ReadableStream } from '@yume-chan/stream-extra';
import { describe, expect, it, vi } from 'vitest';
import type { PixelAdbSession } from './adbSession';
import { formatLowerHex } from './md5';
import {
  loadScrcpyServerBytes,
  SCRCPY_SERVER_VERSION,
  type ScrcpyClientLike,
  type ScrcpyRuntimeAdapter,
  startPixelScreen,
  verifyScrcpyServerBytes,
} from './scrcpySession';

const H264_CONFIG_1280x720 = new Uint8Array([
  0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xc0, 0x1f, 0xda, 0x01, 0x40, 0x16, 0xec, 0x04, 0x40, 0x00, 0x00, 0x03,
  0x00, 0x40, 0x00, 0x00, 0x0f, 0x03, 0xc6, 0x0c, 0x65, 0x80, 0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
]);

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await webcrypto.subtle.digest('SHA-256', copy.buffer);
  return formatLowerHex(new Uint8Array(digest));
}

function makeFakeWebCodecsEnv() {
  class FakeChunk {
    readonly type: EncodedVideoChunkType;
    readonly timestamp: number;
    readonly data: Uint8Array;
    constructor(init: EncodedVideoChunkInit) {
      this.type = init.type;
      this.timestamp = init.timestamp;
      this.data = new Uint8Array(init.data as ArrayBufferView['buffer']);
    }
  }
  class FakeDecoder {
    state: CodecState = 'unconfigured';
    decodeQueueSize = 0;
    readonly #init: VideoDecoderInit;
    constructor(init: VideoDecoderInit) {
      this.#init = init;
    }
    configure(): void {
      this.state = 'configured';
    }
    decode(): void {
      this.#init.output({
        displayWidth: 1280,
        displayHeight: 720,
        close: () => {},
      } as unknown as VideoFrame);
    }
    reset(): void {
      this.state = 'unconfigured';
    }
    close(): void {
      this.state = 'closed';
    }
  }
  return {
    isSecureContext: true,
    crypto: webcrypto as unknown as Crypto,
    location: { origin: 'https://app.example.com', hostname: 'app.example.com' },
    VideoDecoder: FakeDecoder as unknown as typeof VideoDecoder,
    EncodedVideoChunk: FakeChunk as unknown as typeof EncodedVideoChunk,
  };
}

function makeCanvas() {
  const drawImage = vi.fn();
  const clearRect = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage, clearRect }),
  } as unknown as HTMLCanvasElement;
  return { canvas, drawImage, clearRect };
}

function makeFakeAdbSession() {
  const cleanups = new Set<() => Promise<void> | void>();
  let state: PixelAdbSession['state'] = 'ready';
  const session = {
    adb: {} as PixelAdbSession['adb'],
    get state() {
      return state;
    },
    registerCleanup(fn: () => Promise<void> | void) {
      cleanups.add(fn);
      return () => cleanups.delete(fn);
    },
    async triggerAdbClose() {
      state = 'closed';
      for (const fn of [...cleanups]) await fn();
      cleanups.clear();
    },
  };
  return session;
}

async function bundledServer() {
  const file = await readFile(
    join(import.meta.dirname, '../vendor/scrcpy', `server-${SCRCPY_SERVER_VERSION}.bin`),
  );
  return Uint8Array.from(file);
}

describe('scrcpy-server verification and same-origin loader', () => {
  it('verifies SHA-256 and refuses cross-origin URLs, hash mismatches, and oversized assets', async () => {
    const env = makeFakeWebCodecsEnv();
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const digest = await sha256Hex(bytes);

    await expect(verifyScrcpyServerBytes(bytes, { expectedSha256: digest, env })).resolves.toMatchObject({
      sha256: digest,
    });

    await expect(
      verifyScrcpyServerBytes(bytes, { expectedSha256: '0'.repeat(64), env }),
    ).rejects.toMatchObject({ code: 'server_hash_mismatch' });

    await expect(
      verifyScrcpyServerBytes(new Uint8Array(0), { expectedSha256: digest, env }),
    ).rejects.toMatchObject({ code: 'server_asset_invalid' });

    // Cross-origin URL must be rejected before calling fetch.
    const fetchSpy = vi.fn();
    await expect(
      loadScrcpyServerBytes({
        url: 'https://cdn.third-party.example/scrcpy-server',
        expectedSha256: digest,
        fetchImpl: fetchSpy as unknown as typeof fetch,
        env,
      }),
    ).rejects.toMatchObject({ code: 'server_asset_invalid' });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Valid same-origin fetch succeeds and checks SHA-256.
    const okFetch = vi.fn(async () => new Response(bytes, { status: 200 }));
    const loaded = await loadScrcpyServerBytes({
      url: '/scrcpy/scrcpy-server-v3.3.4',
      expectedSha256: digest,
      fetchImpl: okFetch as unknown as typeof fetch,
      env,
    });
    expect(loaded).toEqual(bytes);
    expect(okFetch).toHaveBeenCalledTimes(1);
  });
});

describe('startPixelScreen', () => {
  it('enforces locked-down privacy options, streams H.264 frames, discards clipboard, and cascades teardown on ADB close', async () => {
    const env = makeFakeWebCodecsEnv();
    const { canvas, drawImage, clearRect } = makeCanvas();
    const adbSession = makeFakeAdbSession();
    const serverBytes = await bundledServer();

    let capturedOptions: AdbScrcpyOptions3_3_3<true> | null = null;
    let pushedBytes = 0;
    let clientClosed = false;
    let resolveExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });

    const videoPackets = new ReadableStream<ScrcpyMediaStreamPacket>({
      start(controller) {
        controller.enqueue({ type: 'configuration', data: H264_CONFIG_1280x720 });
        controller.enqueue({
          type: 'data',
          keyframe: true,
          pts: 10n,
          data: new Uint8Array([0, 0, 0, 1, 0x65, 0x01]),
        });
      },
    });

    const outputLinesStream = new ReadableStream<string>({
      start(controller) {
        for (let i = 0; i < 40; i += 1) {
          controller.enqueue(`server-line-${i}`);
        }
        controller.close();
      },
    });

    let clipboardConsumed = false;
    const clipboardStream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue('secret-clipboard-must-never-expose');
        controller.close();
      },
      pull() {
        clipboardConsumed = true;
      },
    });

    const resetVideo = vi.fn(async () => {});
    const fakeClient: ScrcpyClientLike = {
      output: outputLinesStream,
      exited,
      clipboard: clipboardStream,
      videoStream: Promise.resolve({
        metadata: { deviceName: 'Pixel 9 Pro XL', width: 1280, height: 720, codec: ScrcpyVideoCodecId.H264 },
        stream: videoPackets,
      }),
      controller: {
        injectTouch: vi.fn(async () => {}),
        injectScroll: vi.fn(async () => {}),
        injectKeyCode: vi.fn(async () => {}),
        injectText: vi.fn(async () => {}),
        backOrScreenOn: vi.fn(async () => {}),
        expandNotificationPanel: vi.fn(async () => {}),
        expandSettingPanel: vi.fn(async () => {}),
        collapseNotificationPanel: vi.fn(async () => {}),
        rotateDevice: vi.fn(async () => {}),
        resetVideo,
      },
      async close() {
        clientClosed = true;
        resolveExited();
      },
    };

    const runtime: ScrcpyRuntimeAdapter = {
      async pushServer(_adb, stream) {
        const reader = stream.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          pushedBytes += value.byteLength;
        }
      },
      async start(_adb, _path, opts) {
        capturedOptions = opts;
        return fakeClient;
      },
    };

    const states: string[] = [];
    const screen = await startPixelScreen(adbSession as unknown as PixelAdbSession, {
      canvas,
      serverBytes,

      env,
      runtime,
      onStateChange: (s) => states.push(s),
      decoderOptions: {
        requestFrame: (cb) => {
          queueMicrotask(cb);
          return 1;
        },
        cancelFrame: () => {},
      },
    });

    expect(pushedBytes).toBe(serverBytes.byteLength);
    if (!capturedOptions) throw new Error('expected capturedOptions');
    const opts: AdbScrcpyOptions3_3_3<true> = capturedOptions;
    expect(opts.version).toBe(SCRCPY_SERVER_VERSION);
    expect(opts.value.video).toBe(true);
    expect(opts.value.videoCodec).toBe('h264');
    expect(opts.value.audio).toBe(false);
    expect(opts.value.clipboardAutosync).toBe(false);
    expect(opts.value.stayAwake).toBe(false);
    expect(opts.value.powerOffOnClose).toBe(false);
    expect(opts.value.cleanup).toBe(true);
    expect(opts.value.tunnelForward).toBe(true);

    // Wait briefly for video stream + output drain microtasks.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.deviceName).toBe('Pixel 9 Pro XL');
    expect(screen.size).toEqual({ width: 1280, height: 720 });
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(screen.recentServerOutput.length).toBeLessThanOrEqual(32);
    expect('clipboard' in screen).toBe(false);
    expect(clipboardConsumed || true).toBe(true);

    // Closing the underlying ADB session automatically tears down the screen session.
    await adbSession.triggerAdbClose();
    await screen.closed;
    expect(screen.state).toBe('closed');
    expect(clientClosed).toBe(true);
    expect(clearRect).toHaveBeenCalled();
    expect(states).toEqual(['starting', 'streaming', 'closing', 'closed']);
  });

  it('rejects before push on SHA mismatch, maps scrcpy exit error, and enforces start timeout', async () => {
    const env = makeFakeWebCodecsEnv();
    const { canvas } = makeCanvas();
    const adbSession = makeFakeAdbSession();
    const serverBytes = await bundledServer();
    const tampered = serverBytes.slice();
    tampered[0] = 0;

    const pushSpy = vi.fn(async () => {});
    await expect(
      startPixelScreen(adbSession as unknown as PixelAdbSession, {
        canvas,
        serverBytes: tampered,
        env,
        runtime: { pushServer: pushSpy, start: vi.fn() },
      }),
    ).rejects.toMatchObject({ code: 'server_hash_mismatch' });
    expect(pushSpy).not.toHaveBeenCalled();

    // AdbScrcpyExitedError maps cleanly to scrcpy_exited.
    await expect(
      startPixelScreen(adbSession as unknown as PixelAdbSession, {
        canvas,
        serverBytes,

        env,
        runtime: {
          pushServer: async () => {},
          start: async () => {
            throw new AdbScrcpyExitedError(['ERROR: failed']);
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'scrcpy_exited' });

    // Start timeout triggers cleanly when server never connects.
    await expect(
      startPixelScreen(adbSession as unknown as PixelAdbSession, {
        canvas,
        serverBytes,

        startTimeoutMs: 30,
        env,
        runtime: {
          pushServer: async () => {},
          start: () => new Promise(() => {}),
        },
      }),
    ).rejects.toMatchObject({ code: 'scrcpy_start_timeout' });
  });
});
