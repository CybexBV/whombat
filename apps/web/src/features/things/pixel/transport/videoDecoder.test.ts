import { describe, expect, it, vi } from 'vitest';
import { PixelH264Decoder, parseH264ConfigPacket } from './videoDecoder';

/**
 * Valid Annex-B H.264 Baseline 3.1 SPS (1280x720) + PPS configuration packet.
 * profile_idc=0x42 (66), constraint_set=0xC0, level_idc=0x1F (31), 80x45 macroblocks = 1280x720.
 */
const H264_CONFIG_1280x720 = new Uint8Array([
  0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xc0, 0x1f, 0xda, 0x01, 0x40, 0x16, 0xec, 0x04, 0x40, 0x00, 0x00, 0x03,
  0x00, 0x40, 0x00, 0x00, 0x0f, 0x03, 0xc6, 0x0c, 0x65, 0x80, 0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80,
]);

interface MockVideoFrame {
  readonly displayWidth: number;
  readonly displayHeight: number;
  closed: boolean;
  close(): void;
}

function makeMockFrame(width: number, height: number): MockVideoFrame {
  const frame: MockVideoFrame = {
    displayWidth: width,
    displayHeight: height,
    closed: false,
    close() {
      frame.closed = true;
    },
  };
  return frame;
}

function createFakeWebCodecsHarness() {
  let activeInit: VideoDecoderInit | null = null;
  let lastInstance: FakeVideoDecoder | null = null;
  const configuredConfigs: VideoDecoderConfig[] = [];
  const decodedChunks: Array<{ type: EncodedVideoChunkType; timestamp: number; data: Uint8Array }> = [];
  const drawnFrames: MockVideoFrame[] = [];
  let clearCount = 0;

  class FakeEncodedVideoChunk {
    readonly type: EncodedVideoChunkType;
    readonly timestamp: number;
    readonly data: Uint8Array;
    constructor(init: EncodedVideoChunkInit) {
      this.type = init.type;
      this.timestamp = init.timestamp;
      this.data =
        init.data instanceof Uint8Array
          ? init.data.slice()
          : new Uint8Array(init.data as ArrayBuffer).slice();
    }
  }

  class FakeVideoDecoder {
    state: CodecState = 'unconfigured';
    decodeQueueSize = 0;
    resetCalls = 0;
    closeCalls = 0;

    constructor(init: VideoDecoderInit) {
      activeInit = init;
      lastInstance = this;
    }

    configure(config: VideoDecoderConfig): void {
      this.state = 'configured';
      configuredConfigs.push(config);
    }

    decode(chunk: FakeEncodedVideoChunk): void {
      decodedChunks.push({ type: chunk.type, timestamp: chunk.timestamp, data: chunk.data });
    }

    reset(): void {
      this.state = 'unconfigured';
      this.decodeQueueSize = 0;
      this.resetCalls += 1;
    }

    close(): void {
      this.state = 'closed';
      this.closeCalls += 1;
    }
  }

  const canvas = {
    width: 0,
    height: 0,
    getContext: (type: string) =>
      type === '2d'
        ? {
            drawImage(frame: MockVideoFrame) {
              drawnFrames.push(frame);
            },
            clearRect() {
              clearCount += 1;
            },
          }
        : null,
  } as unknown as HTMLCanvasElement;

  const scheduled = new Map<number, () => void>();
  let nextRafId = 1;
  const requestFrame = (cb: () => void) => {
    const id = nextRafId++;
    scheduled.set(id, cb);
    return id;
  };
  const cancelFrame = (id: number) => {
    scheduled.delete(id);
  };
  const flushFrames = () => {
    const entries = [...scheduled.entries()];
    scheduled.clear();
    for (const [, cb] of entries) cb();
  };

  return {
    canvas,
    env: {
      isSecureContext: true,
      VideoDecoder: FakeVideoDecoder as unknown as typeof VideoDecoder,
      EncodedVideoChunk: FakeEncodedVideoChunk as unknown as typeof EncodedVideoChunk,
    },
    requestFrame,
    cancelFrame,
    flushFrames,
    configuredConfigs,
    decodedChunks,
    drawnFrames,
    get clearCount() {
      return clearCount;
    },
    get decoderInstance(): FakeVideoDecoder {
      if (!lastInstance) throw new Error('expected decoder instance');
      return lastInstance;
    },
    emitOutput(frame: MockVideoFrame) {
      activeInit?.output(frame as unknown as VideoFrame);
    },
    emitError(err: DOMException) {
      activeInit?.error(err);
    },
  };
}

describe('PixelH264Decoder', () => {
  it('parses Annex-B H.264 SPS/PPS, prepends config to first keyframe, paints and closes every VideoFrame', () => {
    const parsed = parseH264ConfigPacket(H264_CONFIG_1280x720);
    expect(parsed.codec).toBe('avc1.42C01F');
    expect(parsed.width).toBe(1280);
    expect(parsed.height).toBe(720);

    const harness = createFakeWebCodecsHarness();
    const sizes: Array<{ width: number; height: number }> = [];
    const decoder = new PixelH264Decoder({
      canvas: harness.canvas,
      env: harness.env,
      requestFrame: harness.requestFrame,
      cancelFrame: harness.cancelFrame,
      onSizeChange: (s) => sizes.push(s),
    });

    // No recording or snapshot APIs exist on the decoder.
    expect('snapshot' in decoder).toBe(false);

    decoder.decodePacket({ type: 'configuration', data: H264_CONFIG_1280x720 });
    expect(sizes).toEqual([{ width: 1280, height: 720 }]);

    // Delta before first keyframe is safely dropped instead of crashing.
    decoder.decodePacket({
      type: 'data',
      keyframe: false,
      pts: 1n,
      data: new Uint8Array([0x00, 0x00, 0x01, 0x41]),
    });
    expect(harness.decodedChunks).toHaveLength(0);
    expect(decoder.stats.queueDrops).toBe(1);

    // First keyframe triggers configure() and prepends SPS/PPS config bytes.
    const keyPayload = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0xaa]);
    decoder.decodePacket({ type: 'data', keyframe: true, pts: 100n, data: keyPayload });
    expect(harness.configuredConfigs).toHaveLength(1);
    expect(harness.configuredConfigs[0]?.codec).toBe('avc1.42C01F');
    expect(harness.decodedChunks).toHaveLength(1);
    expect(harness.decodedChunks[0]?.type).toBe('key');
    expect(harness.decodedChunks[0]?.data.byteLength).toBe(
      H264_CONFIG_1280x720.byteLength + keyPayload.byteLength,
    );

    // Normal delta frame after keyframe is decoded directly.
    const deltaPayload = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41, 0xbb]);
    decoder.decodePacket({ type: 'data', keyframe: false, pts: 133n, data: deltaPayload });
    expect(harness.decodedChunks).toHaveLength(2);
    expect(harness.decodedChunks[1]?.type).toBe('delta');

    // Multiple decoded frames arriving before rAF: older frame is immediately closed and dropped.
    const frame1 = makeMockFrame(1280, 720);
    const frame2 = makeMockFrame(1280, 720);
    harness.emitOutput(frame1);
    harness.emitOutput(frame2);
    expect(frame1.closed).toBe(true);
    expect(frame2.closed).toBe(false);
    expect(decoder.stats.framesDropped).toBe(1);

    harness.flushFrames();
    expect(harness.drawnFrames).toEqual([frame2]);
    expect(frame2.closed).toBe(true);
    expect(harness.canvas.width).toBe(1280);
    expect(harness.canvas.height).toBe(720);
    expect(decoder.stats.framesRendered).toBe(1);

    decoder.clearCanvas();
    expect(harness.clearCount).toBe(1);
    decoder.dispose();
    expect(harness.decoderInstance.closeCalls).toBe(1);
  });

  it('bounds decodeQueueSize by dropping deltas until keyframe and resetting on keyframe backlog', () => {
    const harness = createFakeWebCodecsHarness();
    const onKeyframeNeeded = vi.fn();
    const decoder = new PixelH264Decoder({
      canvas: harness.canvas,
      env: harness.env,
      maxDecodeQueueSize: 3,
      requestFrame: harness.requestFrame,
      cancelFrame: harness.cancelFrame,
      onKeyframeNeeded,
    });

    decoder.decodePacket({ type: 'configuration', data: H264_CONFIG_1280x720 });
    decoder.decodePacket({ type: 'data', keyframe: true, pts: 1n, data: new Uint8Array([0, 0, 0, 1, 0x65]) });

    // Simulate congested decoder queue.
    harness.decoderInstance.decodeQueueSize = 3;
    decoder.decodePacket({
      type: 'data',
      keyframe: false,
      pts: 2n,
      data: new Uint8Array([0, 0, 0, 1, 0x41]),
    });
    expect(onKeyframeNeeded).toHaveBeenCalledTimes(1);
    expect(decoder.stats.queueDrops).toBe(1);
    expect(harness.decodedChunks).toHaveLength(1);

    // Subsequent delta is also skipped while waiting for keyframe, even if queue drains.
    harness.decoderInstance.decodeQueueSize = 1;
    decoder.decodePacket({
      type: 'data',
      keyframe: false,
      pts: 3n,
      data: new Uint8Array([0, 0, 0, 1, 0x41]),
    });
    expect(decoder.stats.queueDrops).toBe(2);

    // Fresh keyframe while decodeQueueSize > 0 resets decoder, re-configures, and resumes cleanly.
    decoder.decodePacket({ type: 'data', keyframe: true, pts: 4n, data: new Uint8Array([0, 0, 0, 1, 0x65]) });
    expect(harness.decoderInstance.resetCalls).toBe(1);
    expect(decoder.stats.decoderResets).toBe(1);
    expect(harness.configuredConfigs).toHaveLength(2);
    expect(harness.decodedChunks).toHaveLength(2);

    decoder.dispose();
  });

  it('closes pending frames on dispose and refuses insecure context or missing WebCodecs', () => {
    const harness = createFakeWebCodecsHarness();
    expect(
      () =>
        new PixelH264Decoder({
          canvas: harness.canvas,
          env: { ...harness.env, isSecureContext: false },
        }),
    ).toThrowError(/secure/);
    expect(
      () =>
        new PixelH264Decoder({
          canvas: harness.canvas,
          env: { isSecureContext: true, VideoDecoder: undefined, EncodedVideoChunk: undefined },
        }),
    ).toThrowError(/VideoDecoder/);

    const onError = vi.fn();
    const decoder = new PixelH264Decoder({
      canvas: harness.canvas,
      env: harness.env,
      requestFrame: harness.requestFrame,
      cancelFrame: harness.cancelFrame,
      onError,
    });
    const pendingFrame = makeMockFrame(720, 1280);
    harness.emitOutput(pendingFrame);
    expect(pendingFrame.closed).toBe(false);

    decoder.dispose();
    expect(pendingFrame.closed).toBe(true);

    // Late frame arriving after dispose is immediately closed.
    const lateFrame = makeMockFrame(720, 1280);
    harness.emitOutput(lateFrame);
    expect(lateFrame.closed).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});
