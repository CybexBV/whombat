import { describe, expect, it } from 'vitest';
import { utf8Decode, utf8Encode } from './bytes.js';
import { DeflateError, deflateRaw, inflateRawLimited } from './deflate.js';
import { encodeFrame, FrameDecoder } from './frame.js';
import { SESSION_MAX_DECOMPRESSED_CONTROL_BYTES } from './limits.js';

describe('raw DEFLATE wire helpers', () => {
  it('round-trips JSON payloads with strong compression', () => {
    const json = JSON.stringify({
      t: 'result',
      id: 'r1',
      kind: 'ok',
      output: { rows: Array(50).fill('hello') },
    });
    const raw = utf8Encode(json);
    const compressed = deflateRaw(raw, 1);

    expect(utf8Decode(inflateRawLimited(compressed, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES))).toBe(json);
    expect(compressed.length).toBeLessThan(raw.length / 5);
  });

  it('accepts output exactly at the limit and rejects limit + 1', () => {
    const exact = new Uint8Array(4096).fill(0x41);
    const over = new Uint8Array(4097).fill(0x41);
    expect(inflateRawLimited(deflateRaw(exact), 4096).length).toBe(4096);
    expect(() => inflateRawLimited(deflateRaw(over), 4096)).toThrowError(DeflateError);
    try {
      inflateRawLimited(deflateRaw(over), 4096);
    } catch (err) {
      expect((err as DeflateError).code).toBe('too_large');
    }
  });

  it('aborts decompression bombs without expanding full output', () => {
    const bomb = new Uint8Array(20 * 1024 * 1024);
    const compressed = deflateRaw(bomb, 9);
    expect(compressed.length).toBeLessThan(30_000);
    let caught: unknown;
    try {
      inflateRawLimited(compressed, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DeflateError);
    expect((caught as DeflateError).code).toBe('too_large');
  });

  it('rejects empty, truncated, invalid-limit, and corrupt streams', () => {
    expect(() => inflateRawLimited(new Uint8Array(0), 1024)).toThrowError(DeflateError);
    expect(() => inflateRawLimited(new Uint8Array([0xff, 0xff, 0xff, 0xff]), 1024)).toThrowError(
      DeflateError,
    );
    const valid = deflateRaw(utf8Encode('hello world '.repeat(200)));
    expect(() => inflateRawLimited(valid.subarray(0, valid.length - 1), 8192)).toThrowError(
      expect.objectContaining({ name: 'DeflateError', code: 'corrupt' }),
    );
    expect(() => inflateRawLimited(valid, 0)).toThrowError(
      expect.objectContaining({ name: 'DeflateError', code: 'too_large' }),
    );
    expect(() => inflateRawLimited(valid, 1.5)).toThrowError(
      expect.objectContaining({ name: 'DeflateError', code: 'too_large' }),
    );
    expect(inflateRawLimited(deflateRaw(new Uint8Array(0)), 16)).toEqual(new Uint8Array(0));

    // Subarray views with non-zero byteOffset inflate identically.
    const framed = new Uint8Array(valid.length + 7);
    framed.set(valid, 5);
    expect(utf8Decode(inflateRawLimited(framed.subarray(5, 5 + valid.length), 8192))).toBe(
      'hello world '.repeat(200),
    );
  });

  it('encodes and decodes controlDeflate (0x06) frames on stream 0', () => {
    const payload = deflateRaw(utf8Encode('{"t":"pong","n":7}'));
    const wire = encodeFrame({ type: 'controlDeflate', streamId: 0, payload });
    const decoder = new FrameDecoder();
    const frames = decoder.push(wire);
    expect(frames).toEqual([{ type: 'controlDeflate', streamId: 0, payload }]);
  });
});
