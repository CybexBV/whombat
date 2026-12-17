/**
 * Bounded, recording-free H.264 WebCodecs video decoder for scrcpy video streams.
 *
 * Parses Annex-B SPS/PPS configuration packets with `@yume-chan/scrcpy`'s `h264ParseConfiguration`,
 * decodes frames with browser-native `VideoDecoder`, draws each latest frame directly onto a
 * caller-supplied `HTMLCanvasElement`, and immediately closes every `VideoFrame`.
 *
 * Recording, snapshots, and frame buffering are intentionally absent.
 */

import { h264ParseConfiguration, type ScrcpyMediaStreamPacket } from '@yume-chan/scrcpy';
import { WritableStream, type WritableStreamDefaultController } from '@yume-chan/stream-extra';
import { type PixelBrowserEnv, PixelTransportError, resolveBrowserEnv } from './errors';

export const DEFAULT_MAX_DECODE_QUEUE_SIZE = 8;

export interface PixelVideoSize {
  readonly width: number;
  readonly height: number;
}

export interface PixelVideoStats {
  readonly framesDecoded: number;
  readonly framesRendered: number;
  readonly framesDropped: number;
  readonly queueDrops: number;
  readonly decoderResets: number;
  readonly decodeQueueSize: number;
}

export interface PixelH264DecoderOptions {
  readonly canvas: HTMLCanvasElement;
  readonly hardwareAcceleration?: HardwareAcceleration;
  /** Maximum queued chunks allowed in VideoDecoder before dropping delta frames until next keyframe. */
  readonly maxDecodeQueueSize?: number;
  readonly onSizeChange?: (size: PixelVideoSize) => void;
  readonly onError?: (error: PixelTransportError) => void;
  /** Called when queue overflow forces waiting for a keyframe so the caller can request video reset. */
  readonly onKeyframeNeeded?: () => void;
  readonly env?: PixelBrowserEnv;
  /** Injectable frame scheduler for unit tests without a browser paint loop. */
  readonly requestFrame?: (cb: () => void) => number;
  readonly cancelFrame?: (id: number) => void;
}

interface ParsedH264Config {
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  readonly raw: Uint8Array;
}

function hexTwoDigits(value: number): string {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

/** Build an RFC 6381 `avc1.PPCCLL` codec string and cropped dimensions from an H.264 Annex-B config packet. */
export function parseH264ConfigPacket(data: Uint8Array): ParsedH264Config {
  const parsed = h264ParseConfiguration(data);
  const codec = `avc1.${hexTwoDigits(parsed.profileIndex)}${hexTwoDigits(parsed.constraintSet)}${hexTwoDigits(parsed.levelIndex)}`;
  return {
    codec,
    width: parsed.croppedWidth,
    height: parsed.croppedHeight,
    raw: data.slice(),
  };
}

export class PixelH264Decoder {
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #decoder: VideoDecoder;
  readonly #EncodedVideoChunkCtor: typeof EncodedVideoChunk;
  readonly #hardwareAcceleration: HardwareAcceleration;
  readonly #maxDecodeQueueSize: number;
  readonly #requestFrame: (cb: () => void) => number;
  readonly #cancelFrame: (id: number) => void;
  readonly #onKeyframeNeeded?: () => void;
  readonly #sizeListeners = new Set<(size: PixelVideoSize) => void>();
  readonly #errorListeners = new Set<(error: PixelTransportError) => void>();
  readonly #writable: WritableStream<ScrcpyMediaStreamPacket>;

  #writableController: WritableStreamDefaultController | null = null;
  #config: ParsedH264Config | null = null;
  #configured = false;
  #awaitingKeyframe = false;
  #disposed = false;
  #fatalError: PixelTransportError | null = null;
  #width = 0;
  #height = 0;
  #pendingFrame: VideoFrame | null = null;
  #rafId: number | null = null;

  #framesDecoded = 0;
  #framesRendered = 0;
  #framesDropped = 0;
  #queueDrops = 0;
  #decoderResets = 0;

  constructor(options: PixelH264DecoderOptions) {
    const resolved = resolveBrowserEnv(options.env);
    if (resolved.isSecureContext !== true) {
      throw new PixelTransportError(
        'insecure_context',
        'WebCodecs video decoding requires a secure browser context.',
      );
    }
    const VideoDecoderCtor = resolved.VideoDecoder;
    const EncodedVideoChunkCtor = resolved.EncodedVideoChunk;
    if (typeof VideoDecoderCtor !== 'function' || typeof EncodedVideoChunkCtor !== 'function') {
      throw new PixelTransportError(
        'webcodecs_unsupported',
        'WebCodecs VideoDecoder is unavailable in this browser.',
      );
    }

    const ctx = options.canvas.getContext('2d');
    if (!ctx) {
      throw new PixelTransportError('decoder_error', 'Could not obtain a 2D canvas rendering context.');
    }

    this.#canvas = options.canvas;
    this.#ctx = ctx;
    this.#EncodedVideoChunkCtor = EncodedVideoChunkCtor;
    this.#hardwareAcceleration = options.hardwareAcceleration ?? 'no-preference';
    this.#maxDecodeQueueSize = Math.max(2, options.maxDecodeQueueSize ?? DEFAULT_MAX_DECODE_QUEUE_SIZE);
    this.#onKeyframeNeeded = options.onKeyframeNeeded;

    this.#requestFrame =
      options.requestFrame ??
      (typeof globalThis.requestAnimationFrame === 'function'
        ? (cb) => globalThis.requestAnimationFrame(cb)
        : (cb) => globalThis.setTimeout(cb, 0) as unknown as number);
    this.#cancelFrame =
      options.cancelFrame ??
      (typeof globalThis.cancelAnimationFrame === 'function'
        ? (id) => globalThis.cancelAnimationFrame(id)
        : (id) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>));

    if (options.onSizeChange) this.#sizeListeners.add(options.onSizeChange);
    if (options.onError) this.#errorListeners.add(options.onError);

    this.#decoder = new VideoDecoderCtor({
      output: (frame) => this.#onDecodedFrame(frame),
      error: (err) =>
        this.#fail(new PixelTransportError('decoder_error', 'H.264 video decoder error.', { cause: err })),
    });

    this.#writable = new WritableStream<ScrcpyMediaStreamPacket>(
      {
        start: (controller) => {
          this.#writableController = controller;
          if (this.#fatalError) {
            controller.error(this.#fatalError);
          }
        },
        write: (packet) => {
          this.decodePacket(packet);
        },
        close: () => {
          this.dispose();
        },
        abort: () => {
          this.dispose();
        },
      },
      { highWaterMark: 4 },
    );
  }

  get writable(): WritableStream<ScrcpyMediaStreamPacket> {
    return this.#writable;
  }

  get width(): number {
    return this.#width;
  }

  get height(): number {
    return this.#height;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get stats(): PixelVideoStats {
    return {
      framesDecoded: this.#framesDecoded,
      framesRendered: this.#framesRendered,
      framesDropped: this.#framesDropped,
      queueDrops: this.#queueDrops,
      decoderResets: this.#decoderResets,
      decodeQueueSize: this.#disposed ? 0 : this.#decoder.decodeQueueSize,
    };
  }

  onSizeChange(listener: (size: PixelVideoSize) => void): () => void {
    this.#sizeListeners.add(listener);
    if (this.#width > 0 && this.#height > 0) {
      listener({ width: this.#width, height: this.#height });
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

  /** Feed one parsed scrcpy H.264 packet into the WebCodecs decoder. */
  decodePacket(packet: ScrcpyMediaStreamPacket): void {
    if (this.#disposed || this.#fatalError) return;

    try {
      if (packet.type === 'configuration') {
        const parsed = parseH264ConfigPacket(packet.data);
        this.#config = parsed;
        this.#configured = false;
        this.#awaitingKeyframe = true;
        this.#updateSize(parsed.width, parsed.height);
        return;
      }

      const config = this.#config;
      if (!config) {
        this.#queueDrops += 1;
        return;
      }

      const isKeyframe = packet.keyframe !== false;
      const timestamp = packet.pts !== undefined ? Number(packet.pts) : 0;

      if (isKeyframe) {
        if (this.#configured && this.#decoder.decodeQueueSize > 0) {
          // Drop stale queued frames on a fresh keyframe to keep remote control responsive.
          this.#decoder.reset();
          this.#configured = false;
          this.#decoderResets += 1;
        }
        this.#awaitingKeyframe = false;
        if (!this.#configured) {
          this.#configureAndDecodeKeyframe(config, packet.data, timestamp);
        } else {
          this.#decoder.decode(
            new this.#EncodedVideoChunkCtor({
              type: 'key',
              timestamp,
              data: packet.data,
            }),
          );
        }
        return;
      }

      if (!this.#configured || this.#awaitingKeyframe) {
        this.#queueDrops += 1;
        return;
      }

      if (this.#decoder.decodeQueueSize >= this.#maxDecodeQueueSize) {
        this.#queueDrops += 1;
        this.#awaitingKeyframe = true;
        this.#onKeyframeNeeded?.();
        return;
      }

      this.#decoder.decode(
        new this.#EncodedVideoChunkCtor({
          type: 'delta',
          timestamp,
          data: packet.data,
        }),
      );
    } catch (cause) {
      this.#fail(new PixelTransportError('decoder_error', 'Failed to decode H.264 video packet.', { cause }));
    }
  }

  /** Clear the canvas (for example when disconnecting so the last frame does not linger on screen). */
  clearCanvas(): void {
    if (this.#canvas.width > 0 && this.#canvas.height > 0) {
      this.#ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;

    if (this.#rafId !== null) {
      this.#cancelFrame(this.#rafId);
      this.#rafId = null;
    }

    if (this.#pendingFrame) {
      this.#pendingFrame.close();
      this.#pendingFrame = null;
    }

    if (this.#decoder.state !== 'closed') {
      try {
        this.#decoder.close();
      } catch {
        // Ignore close errors on already-errored decoders.
      }
    }

    this.#config = null;
    this.#configured = false;
    this.#sizeListeners.clear();
    this.#errorListeners.clear();
  }

  #configureAndDecodeKeyframe(config: ParsedH264Config, keyframeData: Uint8Array, timestamp: number): void {
    this.#decoder.configure({
      codec: config.codec,
      hardwareAcceleration: this.#hardwareAcceleration,
      optimizeForLatency: true,
    });
    this.#configured = true;

    // WebCodecs Annex-B mode expects SPS/PPS prepended to the first keyframe after configure/reset.
    const combined = new Uint8Array(config.raw.byteLength + keyframeData.byteLength);
    combined.set(config.raw, 0);
    combined.set(keyframeData, config.raw.byteLength);

    this.#decoder.decode(
      new this.#EncodedVideoChunkCtor({
        type: 'key',
        timestamp,
        data: combined,
      }),
    );
  }

  #onDecodedFrame(frame: VideoFrame): void {
    this.#framesDecoded += 1;
    if (this.#disposed) {
      frame.close();
      return;
    }

    if (this.#pendingFrame) {
      this.#pendingFrame.close();
      this.#framesDropped += 1;
    }
    this.#pendingFrame = frame;

    if (this.#rafId === null) {
      this.#rafId = this.#requestFrame(() => {
        this.#rafId = null;
        this.#paintPendingFrame();
      });
    }
  }

  #paintPendingFrame(): void {
    const frame = this.#pendingFrame;
    this.#pendingFrame = null;
    if (!frame) return;

    try {
      if (this.#disposed) return;
      const drawWidth = frame.displayWidth || this.#width;
      const drawHeight = frame.displayHeight || this.#height;
      if (drawWidth > 0 && drawHeight > 0) {
        if (this.#canvas.width !== drawWidth) this.#canvas.width = drawWidth;
        if (this.#canvas.height !== drawHeight) this.#canvas.height = drawHeight;
        this.#updateSize(drawWidth, drawHeight);
      }
      this.#ctx.drawImage(frame, 0, 0);
      this.#framesRendered += 1;
    } catch (cause) {
      this.#fail(new PixelTransportError('decoder_error', 'Failed to paint decoded video frame.', { cause }));
    } finally {
      frame.close();
    }
  }

  #updateSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    if (width === this.#width && height === this.#height) return;
    this.#width = width;
    this.#height = height;
    const size: PixelVideoSize = { width, height };
    for (const listener of [...this.#sizeListeners]) {
      try {
        listener(size);
      } catch {
        // Ignore listener errors during size change notification.
      }
    }
  }

  #fail(error: PixelTransportError): void {
    if (this.#fatalError || this.#disposed) return;
    this.#fatalError = error;
    for (const listener of [...this.#errorListeners]) {
      try {
        listener(error);
      } catch {
        // Ignore listener errors during error reporting.
      }
    }
    try {
      this.#writableController?.error(error);
    } catch {
      // Ignore if writable controller is already errored or closed.
    }
    this.dispose();
  }
}
