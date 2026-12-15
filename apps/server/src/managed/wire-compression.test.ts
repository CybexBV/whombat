import { once } from 'node:events';
import { createDeflateRaw, deflateRawSync } from 'node:zlib';
import {
  DeflateError,
  deflateRaw,
  inflateRawLimited,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
} from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import { compressControlPayload, inflateRawLimitedServer } from './wire-compression';

describe('server bounded raw DEFLATE decompression', () => {
  it('matches portable inflateRawLimited byte-for-byte across small, boundary, and 512 KiB payloads', () => {
    const sizes = [0, 1, 16, 4096, 65_536, 111_000, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES];
    for (const size of sizes) {
      const plain = Buffer.alloc(size, 'whombat-control-payload ');
      const compressed = deflateRaw(plain, 1);
      const limit = Math.max(1, size);

      const portable = inflateRawLimited(compressed, limit);
      const server = inflateRawLimitedServer(compressed, limit);

      expect(server).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(server).equals(plain)).toBe(true);
      expect(Buffer.from(server).equals(portable)).toBe(true);
    }

    // Round-trip through compressControlPayload and non-zero byteOffset subarrays (as FrameDecoder produces).
    const payload = Buffer.from(
      JSON.stringify({ t: 'result', id: 'req_0123456789abcdef', rows: Array(200).fill('ok') }),
    );
    const wire = compressControlPayload(payload);
    expect(wire).not.toBeNull();
    const framed = new Uint8Array((wire?.length ?? 0) + 9);
    framed.set(wire as Uint8Array, 5);
    const slice = framed.subarray(5, 5 + (wire?.length ?? 0));
    expect(
      Buffer.from(inflateRawLimitedServer(slice, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES)).equals(payload),
    ).toBe(true);
  });

  it('enforces exact output caps, rejects 100 MiB decompression bombs, and matches error codes', async () => {
    const compressor = createDeflateRaw();
    const pieces: Buffer[] = [];
    compressor.on('data', (chunk: Buffer) => pieces.push(chunk));
    const mb = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 100; i++) {
      if (!compressor.write(mb)) await once(compressor, 'drain');
    }
    compressor.end();
    await once(compressor, 'end');
    const bomb = Buffer.concat(pieces);
    expect(bomb.length).toBeLessThan(110_000);

    const valid = deflateRawSync(Buffer.from('hello world '.repeat(200)));
    const cases: readonly [string, Uint8Array, number, 'too_large' | 'corrupt'][] = [
      ['100 MiB bomb', bomb, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES, 'too_large'],
      ['limit + 1', deflateRawSync(Buffer.alloc(17, 0x41)), 16, 'too_large'],
      ['zero limit', valid, 0, 'too_large'],
      ['negative limit', valid, -5, 'too_large'],
      ['fractional limit', valid, 12.5, 'too_large'],
      ['empty payload', new Uint8Array(0), 16, 'corrupt'],
      ['corrupt bytes', new Uint8Array([0xff, 0xff, 0xff, 0xff]), 16, 'corrupt'],
      ['truncated stream', valid.subarray(0, valid.length - 1), 8192, 'corrupt'],
    ];

    for (const [label, input, limit, code] of cases) {
      let portableErr: unknown;
      let serverErr: unknown;
      try {
        inflateRawLimited(input, limit);
      } catch (err) {
        portableErr = err;
      }
      try {
        inflateRawLimitedServer(input, limit);
      } catch (err) {
        serverErr = err;
      }
      expect(portableErr, label).toBeInstanceOf(DeflateError);
      expect(serverErr, label).toBeInstanceOf(DeflateError);
      expect((portableErr as DeflateError).code, label).toBe(code);
      expect((serverErr as DeflateError).code, label).toBe(code);
    }
  });
});
