/**
 * Scrcpy remote screen and control session over an authenticated `PixelAdbSession`.
 *
 * Security and privacy invariants enforced here:
 * - No dynamic third-party downloads: callers supply `serverBytes` (or load from same-origin
 *   `/scrcpy/scrcpy-server-v3.3.4`), verified by SHA-256 before pushing to the device.
 * - `audio: false`, `clipboardAutosync: false`, `stayAwake: false`, `cleanup: true`, and
 *   `tunnelForward: true` are hardcoded and cannot be overridden.
 * - No screen recording, snapshots, clipboard forwarding, or PIN/keyguard bypasses exist.
 * - Android keyguard and `FLAG_SECURE` windows remain enforced natively by Android.
 */

import { AdbScrcpyClient, AdbScrcpyExitedError, AdbScrcpyOptions3_3_3 } from '@yume-chan/adb-scrcpy';
import { type ScrcpyMediaStreamPacket, ScrcpyVideoCodecId } from '@yume-chan/scrcpy';
import { ReadableStream } from '@yume-chan/stream-extra';
import type { PixelAdbSession } from './adbSession';
import {
  assertSecureCryptoContext,
  checkBrowserSupport,
  isPixelTransportError,
  type PixelBrowserEnv,
  PixelTransportError,
  resolveBrowserEnv,
} from './errors';
import { type AttachCanvasInputOptions, type PixelControlWriter, PixelInputAdapter } from './inputAdapter';
import { formatLowerHex } from './md5';
import {
  PixelH264Decoder,
  type PixelH264DecoderOptions,
  type PixelVideoSize,
  type PixelVideoStats,
} from './videoDecoder';

export const SCRCPY_SERVER_VERSION = '3.3.4';
export const SCRCPY_SERVER_SHA256 = '8588238c9a5a00aa542906b6ec7e6d5541d9ffb9b5d0f6e1bc0e365e2303079e';
export const SCRCPY_SERVER_ASSET_PATH = '/scrcpy/scrcpy-server-v3.3.4';
export const SCRCPY_DEVICE_SERVER_PATH = '/data/local/tmp/scrcpy-server.jar';
export const SCRCPY_MAX_SERVER_BYTES = 2 * 1024 * 1024;
export const DEFAULT_SCRCPY_START_TIMEOUT_MS = 15_000;
export const DEFAULT_SCRCPY_MAX_SIZE = 1280;
export const DEFAULT_SCRCPY_MAX_FPS = 30;
export const DEFAULT_SCRCPY_BIT_RATE = 4_000_000;

const PUSH_CHUNK_BYTES = 64 * 1024;
const MAX_SERVER_OUTPUT_LINES = 32;
const MAX_SERVER_OUTPUT_LINE_CHARS = 256;
const KEYFRAME_REQUEST_COOLDOWN_MS = 1_500;
const CLOSE_BOUND_MS = 2_000;

export type PixelScreenState = 'starting' | 'streaming' | 'closing' | 'closed';

export interface VerifyScrcpyServerOptions {
  readonly expectedSha256?: string;
  readonly env?: PixelBrowserEnv;
}

export interface VerifiedScrcpyServer {
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface LoadScrcpyServerOptions {
  readonly url?: string;
  readonly expectedSha256?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly env?: PixelBrowserEnv;
}

/** Injectable scrcpy client surface for deterministic unit tests without a live Android device. */
export interface ScrcpyClientLike {
  readonly output: ReadableStream<string>;
  readonly exited: Promise<void>;
  readonly videoStream:
    | Promise<{
        readonly metadata: {
          readonly deviceName?: string;
          readonly width?: number;
          readonly height?: number;
          readonly codec: ScrcpyVideoCodecId;
        };
        readonly stream: ReadableStream<ScrcpyMediaStreamPacket>;
        readonly sizeChanged?: (listener: (size: PixelVideoSize) => void) => () => void;
      }>
    | undefined;
  readonly controller: (PixelControlWriter & { resetVideo(): Promise<void> }) | undefined;
  readonly clipboard?: ReadableStream<string> | undefined;
  close(): Promise<void>;
}

export interface ScrcpyRuntimeAdapter {
  pushServer(
    adb: PixelAdbSession['adb'],
    stream: ReadableStream<Uint8Array>,
    devicePath: string,
  ): Promise<void>;
  start(
    adb: PixelAdbSession['adb'],
    devicePath: string,
    options: AdbScrcpyOptions3_3_3<true>,
  ): Promise<ScrcpyClientLike>;
}

export interface StartPixelScreenOptions {
  readonly canvas: HTMLCanvasElement;
  /** Caller-supplied `scrcpy-server` binary bytes (verified by SHA-256 before pushing to device). */
  readonly serverBytes: Uint8Array;
  readonly serverVersion?: string;
  readonly serverSha256?: string;
  readonly deviceServerPath?: string;
  /** Enable touch/scroll/key input control (default true). */
  readonly control?: boolean;
  /** Wake the display on start to show the lock screen if off; never unlocks keyguard (default true). */
  readonly powerOn?: boolean;
  /** Maximum long-edge resolution in pixels (`0` for native, or 320..2560; default 1280). */
  readonly maxSize?: number;
  /** Maximum frames per second (1..60; default 30). */
  readonly maxFps?: number;
  /** Target H.264 bitrate in bits/sec (500_000..16_000_000; default 4_000_000). */
  readonly videoBitRate?: number;
  readonly hardwareAcceleration?: HardwareAcceleration;
  readonly maxDecodeQueueSize?: number;
  readonly startTimeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onStateChange?: (state: PixelScreenState) => void;
  readonly onSizeChange?: (size: PixelVideoSize) => void;
  readonly onError?: (error: PixelTransportError) => void;
  readonly env?: PixelBrowserEnv;
  readonly decoderOptions?: Pick<PixelH264DecoderOptions, 'requestFrame' | 'cancelFrame'>;
  /** @internal Test hook for injecting a fake scrcpy runtime. */
  readonly runtime?: ScrcpyRuntimeAdapter;
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToChunkedStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + PUSH_CHUNK_BYTES, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}

function clampInt(value: number, min: number, max: number): number {
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

const defaultScrcpyRuntime: ScrcpyRuntimeAdapter = {
  async pushServer(adb, stream, devicePath) {
    await AdbScrcpyClient.pushServer(adb, stream, devicePath);
  },
  async start(adb, devicePath, options) {
    return AdbScrcpyClient.start(adb, devicePath, options);
  },
};

/** Verify that caller-supplied `scrcpy-server` bytes are bounded and match the expected SHA-256 digest. */
export async function verifyScrcpyServerBytes(
  bytes: Uint8Array,
  options: VerifyScrcpyServerOptions = {},
): Promise<VerifiedScrcpyServer> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new PixelTransportError('server_asset_invalid', 'scrcpy-server binary bytes are empty.');
  }
  if (bytes.byteLength > SCRCPY_MAX_SERVER_BYTES) {
    throw new PixelTransportError(
      'server_asset_invalid',
      `scrcpy-server binary (${bytes.byteLength} bytes) exceeds maximum allowed size.`,
    );
  }
  const expected = (options.expectedSha256 ?? SCRCPY_SERVER_SHA256).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new PixelTransportError(
      'server_asset_invalid',
      'Expected scrcpy-server SHA-256 digest is invalid.',
    );
  }

  const cryptoImpl = assertSecureCryptoContext(options.env);
  const digestBuffer = await cryptoImpl.subtle.digest('SHA-256', copyToArrayBuffer(bytes));
  const actual = formatLowerHex(new Uint8Array(digestBuffer));
  if (actual !== expected) {
    throw new PixelTransportError(
      'server_hash_mismatch',
      `scrcpy-server SHA-256 mismatch (expected ${expected.slice(0, 12)}..., got ${actual.slice(0, 12)}...).`,
    );
  }
  return { bytes, sha256: actual };
}

/**
 * Load the pinned `scrcpy-server` binary from this app's own origin and verify its SHA-256 digest.
 * Refuses any cross-origin or third-party URL.
 */
export async function loadScrcpyServerBytes(options: LoadScrcpyServerOptions = {}): Promise<Uint8Array> {
  const resolved = resolveBrowserEnv(options.env);
  assertSecureCryptoContext(options.env);

  const origin = resolved.location?.origin;
  if (!origin || origin === 'null') {
    throw new PixelTransportError(
      'insecure_context',
      'Cannot load same-origin scrcpy-server asset without a valid page origin.',
    );
  }

  const url = options.url ?? SCRCPY_SERVER_ASSET_PATH;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url, origin);
  } catch (cause) {
    throw new PixelTransportError('server_asset_invalid', 'Invalid scrcpy-server asset URL.', { cause });
  }
  if (parsedUrl.origin !== origin || (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:')) {
    throw new PixelTransportError(
      'server_asset_invalid',
      'Refusing to load scrcpy-server from a different origin.',
    );
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new PixelTransportError('server_asset_invalid', 'Fetch API is unavailable.');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_SCRCPY_START_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    if (options.signal?.aborted) {
      throw new PixelTransportError('aborted', 'scrcpy-server fetch was aborted.');
    }

    const response = await fetchImpl(parsedUrl.toString(), {
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new PixelTransportError(
        'server_asset_invalid',
        `Failed to fetch scrcpy-server asset (HTTP ${response.status}).`,
      );
    }

    const declaredLength = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredLength) && declaredLength > SCRCPY_MAX_SERVER_BYTES) {
      throw new PixelTransportError(
        'server_asset_invalid',
        'scrcpy-server response exceeded maximum allowed byte length.',
      );
    }

    let bytes: Uint8Array;
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > SCRCPY_MAX_SERVER_BYTES) {
            await reader.cancel().catch(() => {});
            throw new PixelTransportError(
              'server_asset_invalid',
              'scrcpy-server response stream exceeded maximum allowed size.',
            );
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      bytes = new Uint8Array(await response.arrayBuffer());
    }

    const verified = await verifyScrcpyServerBytes(bytes, {
      expectedSha256: options.expectedSha256,
      env: options.env,
    });
    return verified.bytes;
  } catch (cause) {
    if (isPixelTransportError(cause)) throw cause;
    if (timedOut) {
      throw new PixelTransportError('scrcpy_start_timeout', 'Timed out fetching scrcpy-server asset.', {
        cause,
      });
    }
    if (options.signal?.aborted) {
      throw new PixelTransportError('aborted', 'scrcpy-server fetch was aborted.', { cause });
    }
    throw new PixelTransportError('server_asset_invalid', 'Could not load scrcpy-server asset.', { cause });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export class PixelScreenSession {
  readonly decoder: PixelH264Decoder;
  readonly input: PixelInputAdapter | null;
  readonly deviceName: string | undefined;

  #state: PixelScreenState = 'streaming';
  #closingPromise: Promise<void> | null = null;
  #lastKeyframeRequestAt = 0;
  readonly #client: ScrcpyClientLike;
  readonly #canvas: HTMLCanvasElement;
  readonly #videoAbort = new AbortController();
  readonly #outputLines: string[];
  readonly #unregisterAdbCleanup: () => void;
  readonly #unsubscribes: (() => void)[] = [];
  readonly #stateListeners = new Set<(state: PixelScreenState) => void>();
  readonly #sizeListeners = new Set<(size: PixelVideoSize) => void>();
  readonly #errorListeners = new Set<(error: PixelTransportError) => void>();
  readonly #closedPromise: Promise<void>;
  #resolveClosed!: () => void;

  /** @internal Created by `startPixelScreen`. */
  constructor(init: {
    client: ScrcpyClientLike;
    canvas: HTMLCanvasElement;
    decoder: PixelH264Decoder;
    input: PixelInputAdapter | null;
    deviceName: string | undefined;
    outputLines: string[];
    videoStream: ReadableStream<ScrcpyMediaStreamPacket>;
    videoSizeChanged?: (listener: (size: PixelVideoSize) => void) => () => void;
    adbSession: PixelAdbSession;
    onStateChange?: (state: PixelScreenState) => void;
    onSizeChange?: (size: PixelVideoSize) => void;
    onError?: (error: PixelTransportError) => void;
  }) {
    this.#client = init.client;
    this.#canvas = init.canvas;
    this.decoder = init.decoder;
    this.input = init.input;
    this.deviceName = init.deviceName;
    this.#outputLines = init.outputLines;

    if (init.onStateChange) this.#stateListeners.add(init.onStateChange);
    if (init.onSizeChange) this.#sizeListeners.add(init.onSizeChange);
    if (init.onError) this.#errorListeners.add(init.onError);

    this.#closedPromise = new Promise<void>((resolve) => {
      this.#resolveClosed = resolve;
    });

    const handleSize = (size: PixelVideoSize) => {
      this.input?.setVideoSize(size);
      for (const listener of [...this.#sizeListeners]) {
        try {
          listener(size);
        } catch {
          // Ignore size listener errors.
        }
      }
    };

    this.#unsubscribes.push(this.decoder.onSizeChange(handleSize));
    if (init.videoSizeChanged) {
      this.#unsubscribes.push(init.videoSizeChanged(handleSize));
    }

    this.#unsubscribes.push(
      this.decoder.onError((err) => {
        this.#emitError(err);
        void this.close();
      }),
    );

    this.#unregisterAdbCleanup = init.adbSession.registerCleanup(() => this.close());

    // Pipe H.264 stream into our bounded WebCodecs decoder.
    void init.videoStream.pipeTo(this.decoder.writable, { signal: this.#videoAbort.signal }).then(
      () => {
        if (this.#state === 'streaming') {
          void this.close();
        }
      },
      (cause: unknown) => {
        if (this.#videoAbort.signal.aborted || this.#state !== 'streaming') return;
        const err = isPixelTransportError(cause)
          ? cause
          : new PixelTransportError('decoder_error', 'Video stream failed unexpectedly.', { cause });
        this.#emitError(err);
        void this.close();
      },
    );

    void this.#client.exited.then(
      () => {
        if (this.#state === 'streaming') {
          void this.close();
        }
      },
      () => {
        if (this.#state === 'streaming') {
          void this.close();
        }
      },
    );
  }

  get state(): PixelScreenState {
    return this.#state;
  }

  get size(): PixelVideoSize {
    return { width: this.decoder.width, height: this.decoder.height };
  }

  get stats(): PixelVideoStats {
    return this.decoder.stats;
  }

  /** Last bounded lines emitted by scrcpy-server stdout (diagnostic only, max 32 lines). */
  get recentServerOutput(): readonly string[] {
    return [...this.#outputLines];
  }

  get closed(): Promise<void> {
    return this.#closedPromise;
  }

  /** Attach pointer/wheel/optional keyboard listeners to the bound canvas. */
  attachCanvasInput(options?: AttachCanvasInputOptions): () => void {
    if (!this.input || this.#state !== 'streaming') return () => {};
    return this.input.attachCanvas(this.#canvas, options);
  }

  /** Request a fresh H.264 keyframe from scrcpy-server (rate-limited to avoid flooding). */
  async requestKeyframe(): Promise<void> {
    if (this.#state !== 'streaming' || !this.#client.controller) return;
    const now = Date.now();
    if (now - this.#lastKeyframeRequestAt < KEYFRAME_REQUEST_COOLDOWN_MS) return;
    this.#lastKeyframeRequestAt = now;
    try {
      await this.#client.controller.resetVideo();
    } catch {
      // Ignore reset errors if control stream is closing.
    }
  }

  onStateChange(listener: (state: PixelScreenState) => void): () => void {
    this.#stateListeners.add(listener);
    return () => {
      this.#stateListeners.delete(listener);
    };
  }

  onSizeChange(listener: (size: PixelVideoSize) => void): () => void {
    this.#sizeListeners.add(listener);
    if (this.decoder.width > 0 && this.decoder.height > 0) {
      listener({ width: this.decoder.width, height: this.decoder.height });
    }
    return () => {
      this.#sizeListeners.delete(listener);
    };
  }

  onError(listener: (error: PixelTransportError) => void): () => void {
    this.#errorListeners.add(listener);
    return () => {
      this.#errorListeners.delete(listener);
    };
  }

  /** Tear down input, decoder, canvas frame, and remote scrcpy-server without closing the ADB session. */
  close(): Promise<void> {
    if (this.#closingPromise) return this.#closingPromise;

    this.#closingPromise = (async () => {
      this.#emitState('closing');
      this.#unregisterAdbCleanup();

      for (const unsub of this.#unsubscribes) {
        try {
          unsub();
        } catch {
          // Ignore unsubscribe errors.
        }
      }
      this.#unsubscribes.length = 0;

      // Best-effort release of held pointers and keys before cutting control.
      if (this.input) {
        await Promise.race([
          this.input.releaseAllInputs().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 250)),
        ]);
        this.input.dispose();
      }

      this.#videoAbort.abort();
      this.decoder.clearCanvas();
      this.decoder.dispose();

      await Promise.race([
        this.#client.close().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, CLOSE_BOUND_MS)),
      ]);

      this.#emitState('closed');
      this.#stateListeners.clear();
      this.#sizeListeners.clear();
      this.#errorListeners.clear();
      this.#resolveClosed();
    })();

    return this.#closingPromise;
  }

  #emitState(state: PixelScreenState): void {
    this.#state = state;
    for (const listener of [...this.#stateListeners]) {
      try {
        listener(state);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  #emitError(error: PixelTransportError): void {
    for (const listener of [...this.#errorListeners]) {
      try {
        listener(error);
      } catch {
        // Ignore listener errors.
      }
    }
  }
}

function drainBoundedOutput(stream: ReadableStream<string>, target: string[]): void {
  const reader = stream.getReader();
  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const line = value.trim().slice(0, MAX_SERVER_OUTPUT_LINE_CHARS);
        if (!line) continue;
        if (target.length >= MAX_SERVER_OUTPUT_LINES) {
          target.shift();
        }
        target.push(line);
      }
    } catch {
      // Output drain ends naturally when scrcpy process stops or ADB closes.
    } finally {
      reader.releaseLock();
    }
  })();
}

function discardStream(stream: ReadableStream<unknown> | undefined): void {
  if (!stream) return;
  const reader = stream.getReader();
  void (async () => {
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {
      // Ignore drain errors on unused streams.
    } finally {
      reader.releaseLock();
    }
  })();
}

/**
 * Push verified `scrcpy-server` bytes, start scrcpy with locked-down privacy defaults,
 * and wire H.264 WebCodecs decoding + bounded input control onto `options.canvas`.
 */
export async function startPixelScreen(
  adbSession: PixelAdbSession,
  options: StartPixelScreenOptions,
): Promise<PixelScreenSession> {
  if (adbSession.state !== 'ready') {
    throw new PixelTransportError(
      'session_closed',
      'ADB session must be ready before starting remote screen.',
    );
  }

  const support = checkBrowserSupport(options.env);
  if (!support.secureContext) {
    throw new PixelTransportError('insecure_context', 'Remote screen requires a secure browser context.');
  }
  if (!support.webCodecs) {
    throw new PixelTransportError(
      'webcodecs_unsupported',
      'Browser does not support WebCodecs H.264 video decoding.',
    );
  }
  if (options.signal?.aborted) {
    throw new PixelTransportError('aborted', 'Remote screen startup was aborted.');
  }

  options.onStateChange?.('starting');

  await verifyScrcpyServerBytes(options.serverBytes, {
    expectedSha256: options.serverSha256,
    env: options.env,
  });

  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_SCRCPY_START_TIMEOUT_MS;
  const deviceServerPath = options.deviceServerPath ?? SCRCPY_DEVICE_SERVER_PATH;
  const serverVersion = options.serverVersion ?? SCRCPY_SERVER_VERSION;
  const runtime = options.runtime ?? defaultScrcpyRuntime;

  const maxSize = options.maxSize === 0 ? 0 : clampInt(options.maxSize ?? DEFAULT_SCRCPY_MAX_SIZE, 320, 2560);
  const maxFps = clampInt(options.maxFps ?? DEFAULT_SCRCPY_MAX_FPS, 1, 60);
  const videoBitRate = clampInt(options.videoBitRate ?? DEFAULT_SCRCPY_BIT_RATE, 500_000, 16_000_000);
  const controlEnabled = options.control ?? true;

  // Hardcoded safety invariants: no audio, no clipboard autosync, no stayAwake, forward tunnel only.
  const scrcpyOptions = new AdbScrcpyOptions3_3_3(
    {
      video: true,
      videoCodec: 'h264',
      audio: false,
      control: controlEnabled,
      clipboardAutosync: false,
      stayAwake: false,
      powerOn: options.powerOn ?? true,
      powerOffOnClose: false,
      cleanup: true,
      tunnelForward: true,
      sendDummyByte: true,
      sendDeviceMeta: true,
      sendCodecMeta: true,
      sendFrameMeta: true,
      maxSize,
      maxFps,
      videoBitRate,
      logLevel: 'warn',
    },
    { version: serverVersion },
  );

  let client: ScrcpyClientLike | null = null;
  let decoder: PixelH264Decoder | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  let rejectStart: ((err: PixelTransportError) => void) | null = null;

  const startGate = new Promise<never>((_resolve, reject) => {
    rejectStart = reject;
  });

  const onAbort = () => {
    rejectStart?.(new PixelTransportError('aborted', 'Remote screen startup was aborted.'));
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  startTimer = setTimeout(() => {
    rejectStart?.(
      new PixelTransportError(
        'scrcpy_start_timeout',
        `Remote screen did not start within ${startTimeoutMs} ms.`,
      ),
    );
  }, startTimeoutMs);

  try {
    await Promise.race([
      runtime.pushServer(adbSession.adb, bytesToChunkedStream(options.serverBytes), deviceServerPath),
      startGate,
    ]);

    client = await Promise.race([runtime.start(adbSession.adb, deviceServerPath, scrcpyOptions), startGate]);

    const outputLines: string[] = [];
    drainBoundedOutput(client.output, outputLines);
    // Explicitly discard any clipboard stream so clipboard contents never reach JS listeners.
    discardStream(client.clipboard);

    if (!client.videoStream) {
      throw new PixelTransportError('protocol_error', 'scrcpy server did not provide a video stream.');
    }

    const videoStream = await Promise.race([client.videoStream, startGate]);
    if (videoStream.metadata.codec !== ScrcpyVideoCodecId.H264) {
      throw new PixelTransportError(
        'protocol_error',
        `Unexpected scrcpy video codec (${String(videoStream.metadata.codec)}); expected H.264.`,
      );
    }

    let screenRef: PixelScreenSession | null = null;
    decoder = new PixelH264Decoder({
      canvas: options.canvas,
      hardwareAcceleration: options.hardwareAcceleration,
      maxDecodeQueueSize: options.maxDecodeQueueSize,
      onKeyframeNeeded: () => {
        void screenRef?.requestKeyframe();
      },
      env: options.env,
      ...options.decoderOptions,
    });

    const initialSize: PixelVideoSize = {
      width: videoStream.metadata.width ?? 0,
      height: videoStream.metadata.height ?? 0,
    };

    const input =
      controlEnabled && client.controller
        ? new PixelInputAdapter({
            controller: client.controller,
            initialVideoSize: initialSize,
            onError: (cause) => {
              options.onError?.(
                isPixelTransportError(cause)
                  ? cause
                  : new PixelTransportError('protocol_error', 'Failed to send remote input.', { cause }),
              );
            },
          })
        : null;

    const screen = new PixelScreenSession({
      client,
      canvas: options.canvas,
      decoder,
      input,
      deviceName: videoStream.metadata.deviceName,
      outputLines,
      videoStream: videoStream.stream,
      videoSizeChanged: videoStream.sizeChanged,
      adbSession,
      onStateChange: options.onStateChange,
      onSizeChange: options.onSizeChange,
      onError: options.onError,
    });
    screenRef = screen;

    if (initialSize.width > 0 && initialSize.height > 0) {
      options.onSizeChange?.(initialSize);
    }
    options.onStateChange?.('streaming');
    return screen;
  } catch (cause) {
    decoder?.dispose();
    if (client) {
      await Promise.race([
        client.close().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, CLOSE_BOUND_MS)),
      ]);
    }
    if (isPixelTransportError(cause)) throw cause;
    if (cause instanceof AdbScrcpyExitedError) {
      throw new PixelTransportError('scrcpy_exited', 'scrcpy-server exited during startup.', { cause });
    }
    throw new PixelTransportError('protocol_error', 'Failed to start Pixel remote screen.', { cause });
  } finally {
    if (startTimer !== null) clearTimeout(startTimer);
    rejectStart = null;
    options.signal?.removeEventListener('abort', onAbort);
  }
}
