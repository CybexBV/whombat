import { crc32 } from 'node:zlib';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { makeJpeg } from '../../test/feedback';
import { type ExifStripResult, streamForPackage } from './exif-strip';

async function collect(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of source) parts.push(chunk);
  return Buffer.concat(parts);
}

/** Splits `buf` into tiny chunks to test chunk-boundary handling thoroughly. */
async function* tinyChunks(buf: Buffer, size = 7): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, Math.min(buf.length, i + size));
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Builds a valid PNG carrying an `eXIf` chunk and a `tEXt` chunk before `IEND`. */
function makePngWithExif(exifMarker: string, textComment: string): Buffer {
  const png = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 180;
    png.data[i + 1] = 90;
    png.data[i + 2] = 40;
    png.data[i + 3] = 255;
  }
  const base = PNG.sync.write(png);
  // Insert eXIf and tEXt immediately before the trailing 12-byte IEND chunk.
  const iendStart = base.length - 12;
  const exif = pngChunk('eXIf', Buffer.from(`MM\0*\0\0\0\x08${exifMarker}`, 'latin1'));
  const text = pngChunk('tEXt', Buffer.from(`Comment\0${textComment}`, 'latin1'));
  return Buffer.concat([base.subarray(0, iendStart), exif, text, base.subarray(iendStart)]);
}

function riffChunk(fourcc: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 4, 'ascii');
  head.writeUInt32LE(payload.length, 4);
  const pad = payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([head, payload, pad]);
}

/** Builds a minimal extended VP8X WebP carrying EXIF and XMP chunks. */
function makeWebpWithExif(exifMarker: string, xmpMarker: string): Buffer {
  const vp8xPayload = Buffer.alloc(10);
  vp8xPayload[0] = 0x08 | 0x04; // EXIF + XMP flags
  vp8xPayload[4] = 3; // width - 1
  vp8xPayload[7] = 3; // height - 1
  const vp8Payload = Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x04, 0x00, 0x04, 0x00]);
  const body = Buffer.concat([
    riffChunk('VP8X', vp8xPayload),
    riffChunk('VP8 ', vp8Payload),
    riffChunk('EXIF', Buffer.from(`Exif\0\0${exifMarker}`, 'latin1')),
    riffChunk('XMP ', Buffer.from(`<xmp>${xmpMarker}</xmp>`, 'utf8')),
  ]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([riff, body]);
}

describe('exif-strip', () => {
  it('strips EXIF APP1, COM and non-ICC APP2 from JPEG while keeping ICC profile and valid pixels', async () => {
    const base = makeJpeg(8, 6, 'GPS-52.37-4.89-SECRET-CAMERA');
    // Also inject a COM comment and an ICC APP2 segment right after SOI.
    const comPayload = Buffer.from('Secret camera comment', 'latin1');
    const comSeg = Buffer.alloc(4 + comPayload.length);
    comSeg.writeUInt16BE(0xfffe, 0);
    comSeg.writeUInt16BE(comPayload.length + 2, 2);
    comPayload.copy(comSeg, 4);

    const iccPayload = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'ascii'), Buffer.from([1, 1, 9, 8])]);
    const iccSeg = Buffer.alloc(4 + iccPayload.length);
    iccSeg.writeUInt16BE(0xffe2, 0);
    iccSeg.writeUInt16BE(iccPayload.length + 2, 2);
    iccPayload.copy(iccSeg, 4);

    const original = Buffer.concat([base.subarray(0, 2), comSeg, iccSeg, base.subarray(2)]);
    const origPixels = jpeg.decode(original);
    const result: ExifStripResult = { stripped: false };

    // Stream in 7-byte chunks to exercise boundary transitions.
    const stripped = await collect(
      streamForPackage('image/jpeg', async () => tinyChunks(original, 7), result),
    );

    expect(result.stripped).toBe(true);
    expect(stripped.includes(Buffer.from('GPS-52.37-4.89-SECRET-CAMERA'))).toBe(false);
    expect(stripped.includes(Buffer.from('Secret camera comment'))).toBe(false);
    expect(stripped.includes(Buffer.from('ICC_PROFILE\0'))).toBe(true);
    // Decodes cleanly to identical dimensions & pixel values (lossless).
    const decoded = jpeg.decode(stripped);
    expect(decoded.width).toBe(origPixels.width);
    expect(decoded.height).toBe(origPixels.height);
    expect(Buffer.from(decoded.data)).toEqual(Buffer.from(origPixels.data));
  });

  it('leaves a clean JPEG without metadata unflagged', async () => {
    const clean = makeJpeg(6, 6);
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('image/jpeg', async () => [clean], result));
    expect(result.stripped).toBe(false);
    expect(out).toEqual(clean);
  });

  it('strips eXIf and tEXt chunks from PNG while preserving exact pixels', async () => {
    const original = makePngWithExif('GPS-LAT-52-PNG', 'Phone-Model-Secret');
    const origDecoded = PNG.sync.read(original);
    const result: ExifStripResult = { stripped: false };

    const stripped = await collect(
      streamForPackage('image/png', async () => tinyChunks(original, 11), result),
    );

    expect(result.stripped).toBe(true);
    expect(stripped.includes(Buffer.from('GPS-LAT-52-PNG'))).toBe(false);
    expect(stripped.includes(Buffer.from('Phone-Model-Secret'))).toBe(false);
    expect(stripped.includes(Buffer.from('eXIf'))).toBe(false);
    const decoded = PNG.sync.read(stripped);
    expect(decoded.width).toBe(origDecoded.width);
    expect(decoded.height).toBe(origDecoded.height);
    expect(decoded.data).toEqual(origDecoded.data);
  });

  it('strips EXIF and XMP chunks from extended WebP and updates RIFF size and VP8X flags', async () => {
    const original = makeWebpWithExif('WEBP-GPS-SECRET', 'WEBP-XMP-SECRET');
    const result: ExifStripResult = { stripped: false };

    const stripped = await collect(
      streamForPackage('image/webp', async () => tinyChunks(original, 9), result),
    );

    expect(result.stripped).toBe(true);
    expect(stripped.includes(Buffer.from('WEBP-GPS-SECRET'))).toBe(false);
    expect(stripped.includes(Buffer.from('WEBP-XMP-SECRET'))).toBe(false);
    expect(stripped.toString('ascii', 0, 4)).toBe('RIFF');
    expect(stripped.toString('ascii', 8, 12)).toBe('WEBP');
    expect(stripped.readUInt32LE(4)).toBe(stripped.length - 8);
    // VP8X flags byte 0 has EXIF (0x08) and XMP (0x04) cleared.
    expect(stripped.toString('ascii', 12, 16)).toBe('VP8X');
    expect(stripped[20]).toBe(0);
  });

  it('passes non-photo files (PDF, XML) through untouched', async () => {
    const pdf = Buffer.from('%PDF-1.4\nExif\0\0not-a-photo\n%%EOF\n');
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('application/pdf', async () => [pdf], result));
    expect(result.stripped).toBe(false);
    expect(out).toEqual(pdf);
  });
});
