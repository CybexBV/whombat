import { randomBytes } from 'node:crypto';
import v8 from 'node:v8';
import { runInNewContext } from 'node:vm';
import { crc32 } from 'node:zlib';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { GIF, makeJpeg } from '../../test/feedback';
import {
  CannotClean,
  type ExifStripResult,
  exifOrientation,
  orientationTiff,
  preparePackageCopy,
  streamForPackage,
} from './exif-strip';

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

const u16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v);
  return b;
};
const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
};
function box(type: string, payload: Buffer): Buffer {
  return Buffer.concat([u32(8 + payload.length), Buffer.from(type, 'latin1'), payload]);
}
function fullBox(type: string, version: number, payload: Buffer): Buffer {
  return box(type, Buffer.concat([Buffer.from([version, 0, 0, 0]), payload]));
}

/**
 * A HEIF file shaped as phones write them: `ftyp`, `meta` (handler, primary item, `iloc`, `iinf` with an image item,
 * an Exif item and an XMP item) and `mdat` holding the three items' bytes. `method` 2 places the Exif item by reference,
 * which the cleaner doesn't follow.
 */
function makeHeif(brand: 'heic' | 'avif', exifMarker: string, xmpMarker: string, method = 0) {
  const ftyp = box(
    'ftyp',
    Buffer.concat([Buffer.from(brand), u32(0), Buffer.from('mif1'), Buffer.from(brand)]),
  );
  const image = randomBytes(300);
  const exif = Buffer.concat([u32(6), Buffer.from(`Exif\0\0MM\0*\0\0\0\x08${exifMarker}`, 'latin1')]);
  const xmp = Buffer.from(`<x:xmpmeta>${xmpMarker}</x:xmpmeta>`);
  const hdlr = fullBox('hdlr', 0, Buffer.concat([u32(0), Buffer.from('pict'), Buffer.alloc(13)]));
  const pitm = fullBox('pitm', 0, u16(1));
  const infe = (id: number, type: string, extra = '') =>
    fullBox('infe', 2, Buffer.concat([u16(id), u16(0), Buffer.from(type), Buffer.from(`\0${extra}`)]));
  const iinf = fullBox(
    'iinf',
    0,
    Buffer.concat([
      u16(3),
      infe(1, brand === 'avif' ? 'av01' : 'hvc1'),
      infe(2, 'Exif'),
      infe(3, 'mime', 'application/rdf+xml\0'),
    ]),
  );
  // iloc version 1: 4-byte offsets and lengths, no base offset, a construction method per item.
  const item = (id: number, how: number, off: number, len: number) =>
    Buffer.concat([u16(id), u16(how), u16(0), u16(1), u32(off), u32(len)]);
  const iloc = (start: number) =>
    fullBox(
      'iloc',
      1,
      Buffer.concat([
        Buffer.from([0x44, 0x00]),
        u16(3),
        item(1, 0, start, image.length),
        item(2, method, start + image.length, exif.length),
        item(3, 0, start + image.length + exif.length, xmp.length),
      ]),
    );
  const metaOf = (start: number) => fullBox('meta', 0, Buffer.concat([hdlr, pitm, iloc(start), iinf]));
  const start = ftyp.length + metaOf(0).length + 8;
  const file = Buffer.concat([ftyp, metaOf(start), box('mdat', Buffer.concat([image, exif, xmp]))]);
  const exifAt: [number, number] = [start + image.length, start + image.length + exif.length];
  const xmpAt: [number, number] = [exifAt[1], exifAt[1] + xmp.length];
  return { file, image, exifAt, xmpAt };
}

/**
 * A HEIC with one 4×4 image item, and what a test adds: boxes at the top level (between `meta` and `mdat`), inside
 * `meta`, `iprp` or `ipco`, more items with their bytes in `mdat`, or bytes at the end of `mdat` that no item reads.
 */
function heifWith(opts: {
  top?: Buffer[];
  meta?: Buffer[];
  iprp?: Buffer[];
  ipco?: Buffer[];
  items?: { type: string; name?: string; extra?: string; bytes: Buffer }[];
  loose?: Buffer;
}) {
  const ftyp = box('ftyp', Buffer.concat([Buffer.from('heic'), u32(0), Buffer.from('mif1heic')]));
  const hdlr = fullBox('hdlr', 0, Buffer.concat([u32(0), Buffer.from('pict'), Buffer.alloc(13)]));
  const pitm = fullBox('pitm', 0, u16(1));
  const image = randomBytes(64);
  const items = [{ type: 'hvc1', name: '', extra: '', bytes: image }, ...(opts.items ?? [])];
  const infe = (id: number, type: string, name: string, extra: string) =>
    fullBox(
      'infe',
      2,
      Buffer.concat([u16(id), u16(0), Buffer.from(type, 'latin1'), Buffer.from(`${name}\0${extra}`)]),
    );
  const iinf = fullBox(
    'iinf',
    0,
    Buffer.concat([
      u16(items.length),
      ...items.map((it, i) => infe(i + 1, it.type, it.name ?? '', it.extra ?? '')),
    ]),
  );
  const ipco = box(
    'ipco',
    Buffer.concat([fullBox('ispe', 0, Buffer.concat([u32(4), u32(4)])), ...(opts.ipco ?? [])]),
  );
  const ipma = fullBox('ipma', 0, Buffer.concat([u32(1), u16(1), Buffer.from([1, 0x81])]));
  const iprp = box('iprp', Buffer.concat([ipco, ipma, ...(opts.iprp ?? [])]));
  const iloc = (start: number) => {
    let at = start;
    const entries = items.map((it, i) => {
      const entry = Buffer.concat([u16(i + 1), u16(0), u16(0), u16(1), u32(at), u32(it.bytes.length)]);
      at += it.bytes.length;
      return entry;
    });
    return fullBox('iloc', 1, Buffer.concat([Buffer.from([0x44, 0x00]), u16(items.length), ...entries]));
  };
  const metaOf = (start: number) =>
    fullBox('meta', 0, Buffer.concat([hdlr, pitm, iinf, iloc(start), iprp, ...(opts.meta ?? [])]));
  const top = Buffer.concat(opts.top ?? []);
  const imageAt = ftyp.length + metaOf(0).length + top.length + 8;
  const mdat = box('mdat', Buffer.concat([...items.map((it) => it.bytes), opts.loose ?? Buffer.alloc(0)]));
  return { file: Buffer.concat([ftyp, metaOf(imageAt), top, mdat]), image, imageAt };
}

/** A 16×16 still AVIF from ffmpeg (libaom-av1, `-still-picture 1`). */
const FFMPEG_AVIF =
  'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVI' +
  'YW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAaAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYw' +
  'MUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAQAAAAEAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgA' +
  'AgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAibWRhdAoGGAz/2gCAMhAYAAAAUAAQAppnrsEK2XYM';

/**
 * The ffmpeg AVIF above laid out again with other names for its handler (`hdlr`) and its image item (`infe`): its own
 * `ftyp`, properties and AV1 bytes, in ffmpeg's order. With ffmpeg's names (`PictureHandler`, `Color`) it is that file.
 */
function ffmpegAvifNamed(handlerName: string, itemName: string): Buffer {
  const ff = Buffer.from(FFMPEG_AVIF, 'base64');
  const boxOf = (type: string) => {
    const at = ff.indexOf(Buffer.from(type, 'latin1')) - 4;
    return ff.subarray(at, at + ff.readUInt32BE(at));
  };
  const av1 = boxOf('mdat').subarray(8);
  const hdlr = fullBox(
    'hdlr',
    0,
    Buffer.concat([u32(0), Buffer.from('pict'), Buffer.alloc(12), Buffer.from(`${handlerName}\0`)]),
  );
  const iloc = (at: number) =>
    fullBox(
      'iloc',
      0,
      Buffer.concat([Buffer.from([0x44, 0x00]), u16(1), u16(1), u16(0), u16(1), u32(at), u32(av1.length)]),
    );
  const infe = fullBox(
    'infe',
    2,
    Buffer.concat([u16(1), u16(0), Buffer.from('av01'), Buffer.from(`${itemName}\0`)]),
  );
  const iinf = fullBox('iinf', 0, Buffer.concat([u16(1), infe]));
  const metaOf = (at: number) =>
    fullBox('meta', 0, Buffer.concat([hdlr, fullBox('pitm', 0, u16(1)), iloc(at), iinf, boxOf('iprp')]));
  const at = boxOf('ftyp').length + metaOf(0).length + 8;
  return Buffer.concat([boxOf('ftyp'), metaOf(at), box('mdat', av1)]);
}

/** `file` with zeros over each of `names` (where each first appears). */
function namesCleared(file: Buffer, names: readonly string[]): Buffer {
  const out = Buffer.from(file);
  for (const name of names) {
    const at = file.indexOf(Buffer.from(name));
    expect(at, name).toBeGreaterThan(0);
    out.fill(0, at, at + Buffer.byteLength(name));
  }
  return out;
}

/**
 * A HEIC laid out as an iPhone writes one: a grid of HEVC tiles as the primary image (its grid description in
 * `idat`), a thumbnail, an HDR gain map as an auxiliary image, an Exif item and an XMP item, `dinf` saying it is all
 * in this file, and the properties an iPhone gives them. Returns the byte ranges the Exif and XMP items take.
 */
function iphoneHeic() {
  const ftyp = box(
    'ftyp',
    Buffer.concat([Buffer.from('heic'), u32(0), Buffer.from('mif1MiHEMiPrmiafMiHBheic')]),
  );
  const hdlr = fullBox('hdlr', 0, Buffer.concat([u32(0), Buffer.from('pict'), Buffer.alloc(13)]));
  const dinf = box('dinf', fullBox('dref', 0, Buffer.concat([u32(1), fullBox('url ', 0, Buffer.alloc(0))])));
  dinf[dinf.length - 1] = 1; // the `url ` entry's flags: self-contained
  const pitm = fullBox('pitm', 0, u16(5));
  const tiles = [1, 2, 3, 4].map(() => randomBytes(96));
  const thumbnail = randomBytes(48);
  const gainMap = randomBytes(40);
  const exif = Buffer.concat([u32(6), Buffer.from('Exif\0\0MM\0*\0\0\0\x08IPHONE-GPS-52.09', 'latin1')]);
  const xmp = Buffer.from('<x:xmpmeta><apdi:HDRGainMap>IPHONE-XMP</apdi:HDRGainMap></x:xmpmeta>');
  const infe = (id: number, type: string, flags = 0, extra = '') =>
    box(
      'infe',
      Buffer.concat([
        Buffer.from([2, 0, 0, flags]),
        u16(id),
        u16(0),
        Buffer.from(type),
        Buffer.from(`\0${extra}`),
      ]),
    );
  const iinf = fullBox(
    'iinf',
    0,
    Buffer.concat([
      u16(9),
      infe(1, 'hvc1', 1),
      infe(2, 'hvc1', 1),
      infe(3, 'hvc1', 1),
      infe(4, 'hvc1', 1),
      infe(5, 'grid'),
      infe(6, 'hvc1', 1),
      infe(7, 'Exif', 1),
      infe(8, 'mime', 1, 'application/rdf+xml\0'),
      infe(9, 'hvc1', 1),
    ]),
  );
  const ref = (type: string, from: number, to: number[]) =>
    box(type, Buffer.concat([u16(from), u16(to.length), ...to.map(u16)]));
  const iref = fullBox(
    'iref',
    0,
    Buffer.concat([
      ref('dimg', 5, [1, 2, 3, 4]),
      ref('thmb', 6, [5]),
      ref('cdsc', 7, [5]),
      ref('auxl', 9, [5]),
      ref('cdsc', 8, [9]),
    ]),
  );
  const ipco = box(
    'ipco',
    Buffer.concat([
      box('colr', Buffer.concat([Buffer.from('prof'), randomBytes(64)])),
      box('hvcC', randomBytes(40)),
      fullBox('ispe', 0, Buffer.concat([u32(512), u32(512)])),
      fullBox('ispe', 0, Buffer.concat([u32(1024), u32(768)])),
      box('irot', Buffer.from([1])),
      fullBox('pixi', 0, Buffer.from([3, 8, 8, 8])),
      box('hvcC', randomBytes(40)),
      fullBox('ispe', 0, Buffer.concat([u32(320), u32(240)])),
      fullBox('auxC', 0, Buffer.from('urn:com:apple:photo:2020:aux:hdrgainmap\0')),
      box('colr', Buffer.concat([Buffer.from('nclx'), Buffer.from([0, 12, 0, 13, 0, 1, 0x80])])),
      box('clap', Buffer.alloc(32, 1)),
    ]),
  );
  const ipma = fullBox(
    'ipma',
    0,
    Buffer.concat([u32(2), u16(5), Buffer.from([2, 0x81, 0x85]), u16(9), Buffer.from([1, 0x89])]),
  );
  const iprp = box('iprp', Buffer.concat([ipco, ipma]));
  const grid = Buffer.from([0, 0, 1, 1, 0x04, 0x00, 0x03, 0x00]);
  const idat = box('idat', grid);
  // mdat: the Exif and XMP first, then the thumbnail, the tiles and the gain map.
  const parts: [number, Buffer][] = [
    [7, exif],
    [8, xmp],
    [6, thumbnail],
    [1, tiles[0] as Buffer],
    [2, tiles[1] as Buffer],
    [3, tiles[2] as Buffer],
    [4, tiles[3] as Buffer],
    [9, gainMap],
  ];
  const iloc = (start: number) => {
    let at = start;
    const entries = parts.map(([id, bytes]) => {
      const entry = Buffer.concat([u16(id), u16(0), u16(0), u16(1), u32(at), u32(bytes.length)]);
      at += bytes.length;
      return entry;
    });
    const gridEntry = Buffer.concat([u16(5), u16(1), u16(0), u16(1), u32(0), u32(grid.length)]);
    return fullBox(
      'iloc',
      1,
      Buffer.concat([Buffer.from([0x44, 0x00]), u16(parts.length + 1), gridEntry, ...entries]),
    );
  };
  const metaOf = (start: number) =>
    fullBox('meta', 0, Buffer.concat([hdlr, dinf, pitm, iinf, iref, iprp, idat, iloc(start)]));
  const start = ftyp.length + metaOf(0).length + 8;
  const file = Buffer.concat([ftyp, metaOf(start), box('mdat', Buffer.concat(parts.map(([, b]) => b)))]);
  const cleared: [number, number][] = [
    [start, start + exif.length],
    [start + exif.length, start + exif.length + xmp.length],
  ];
  return { file, cleared };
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
  it('keeps a JPEG’s Orientation in a minimal EXIF block while the rest of its metadata goes', async () => {
    // EXIF with Orientation 6 (turn 90° clockwise to show) and a GPS marker further in the block.
    const tiff = Buffer.concat([orientationTiff(6, false), Buffer.from('GPS-52.09-5.12-PORTRAIT', 'latin1')]);
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    const seg = Buffer.alloc(4);
    seg.writeUInt16BE(0xffe1, 0);
    seg.writeUInt16BE(payload.length + 2, 2);
    const base = makeJpeg(8, 6);
    const original = Buffer.concat([base.subarray(0, 2), seg, payload, base.subarray(2)]);
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('image/jpeg', async () => tinyChunks(original, 5), result));

    expect(result.stripped).toBe(true);
    expect(out.includes(Buffer.from('GPS-52.09-5.12-PORTRAIT'))).toBe(false);
    // The copy's APP1 holds only the Orientation, still 6.
    expect(out.readUInt16BE(2)).toBe(0xffe1);
    const app1 = out.subarray(4, 2 + out.readUInt16BE(4));
    expect(app1.subarray(2, 8).toString('latin1')).toBe('Exif\0\0');
    expect(exifOrientation(app1.subarray(8))).toEqual({ orientation: 6, littleEndian: false });
    expect(Buffer.from(jpeg.decode(out).data)).toEqual(Buffer.from(jpeg.decode(original).data));
  });

  it('drops a JPEG’s JFXX thumbnail with the EXIF inside it, keeping its JFIF header and image', async () => {
    // A JFXX extension (APP0, code 0x10) holding a whole JPEG thumbnail that has GPS in its own EXIF.
    const thumbnail = makeJpeg(2, 2, 'THUMB-GPS-52.0907N-5.1214E');
    const jfxx = Buffer.concat([Buffer.from('JFXX\0', 'latin1'), Buffer.from([0x10]), thumbnail]);
    const base = makeJpeg(8, 6);
    // jpeg-js writes the JFIF header first; the JFXX segment follows it, where the standard puts it.
    expect(base.readUInt16BE(2)).toBe(0xffe0);
    expect(base.toString('latin1', 6, 11)).toBe('JFIF\0');
    const jfifEnd = 4 + base.readUInt16BE(4);
    const original = Buffer.concat([
      base.subarray(0, jfifEnd),
      u16(0xffe0),
      u16(jfxx.length + 2),
      jfxx,
      base.subarray(jfifEnd),
    ]);
    expect(original.includes(Buffer.from('THUMB-GPS'))).toBe(true);
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('image/jpeg', async () => tinyChunks(original, 6), result));

    expect(result.stripped).toBe(true);
    expect(out.includes(Buffer.from('THUMB-GPS'))).toBe(false);
    expect(out.includes(Buffer.from('JFXX'))).toBe(false);
    // What is left is the photo as it was without the thumbnail: its JFIF header, and an image that opens the same.
    expect(out).toEqual(base);
    expect(Buffer.from(jpeg.decode(out).data)).toEqual(Buffer.from(jpeg.decode(original).data));
  });

  it('copies a JPEG’s scan data in bulk rather than byte by byte', async () => {
    const w = 400;
    const h = 300;
    const data = randomBytes(w * h * 4);
    const photo = Buffer.from(jpeg.encode({ width: w, height: h, data }, 90).data);
    expect(photo.length).toBeGreaterThan(100_000);
    const pieces: Uint8Array[] = [];
    for await (const p of streamForPackage('image/jpeg', async () => [photo], { stripped: false }))
      pieces.push(p);
    expect(Buffer.concat(pieces)).toEqual(photo);
    // Random pixels stuff many 0xFF bytes; a piece per stuffed byte would be thousands.
    expect(pieces.length).toBeLessThan(40);
  });

  it('drops a WebP’s bytes after its RIFF container and keeps its Orientation', async () => {
    const tiff = Buffer.concat([orientationTiff(8, true), Buffer.from('WEBP-GPS-TRAILING', 'latin1')]);
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x08 | 0x04;
    const body = Buffer.concat([
      riffChunk('VP8X', vp8x),
      riffChunk('VP8 ', Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x04, 0x00, 0x04, 0x00])),
      riffChunk('EXIF', Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])),
      riffChunk('XMP ', Buffer.from('<xmp>WEBP-XMP-TRAILING</xmp>')),
    ]);
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 'latin1');
    riff.writeUInt32LE(4 + body.length, 4);
    riff.write('WEBP', 8, 'latin1');
    // One byte after the container used to make the file look broken, and go out untouched.
    const original = Buffer.concat([riff, body, Buffer.from([0])]);
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('image/webp', async () => tinyChunks(original, 9), result));

    expect(result.stripped).toBe(true);
    expect(out.includes(Buffer.from('WEBP-GPS-TRAILING'))).toBe(false);
    expect(out.includes(Buffer.from('WEBP-XMP-TRAILING'))).toBe(false);
    expect(out.readUInt32LE(4)).toBe(out.length - 8);
    expect(out[20]).toBe(0x08); // EXIF flag kept for the Orientation, XMP flag cleared
    const exifAt = out.indexOf('EXIF');
    const exif = out.subarray(exifAt + 8, exifAt + 8 + out.readUInt32LE(exifAt + 4));
    expect(exifOrientation(exif)).toEqual({ orientation: 8, littleEndian: true });
  });

  it('streams a large VP8X chunk instead of reading it into memory', async () => {
    const vp8x = randomBytes(2 * 1024 * 1024);
    vp8x[0] = 0x08;
    const body = Buffer.concat([
      riffChunk('VP8X', vp8x),
      riffChunk('VP8 ', Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x04, 0x00, 0x04, 0x00])),
      riffChunk('EXIF', Buffer.from('Exif\0\0MM\0*\0\0\0\x08VP8X-BIG-GPS', 'latin1')),
    ]);
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 'latin1');
    riff.writeUInt32LE(4 + body.length, 4);
    riff.write('WEBP', 8, 'latin1');
    const original = Buffer.concat([riff, body]);
    const pieces: Uint8Array[] = [];
    for await (const p of streamForPackage('image/webp', async () => tinyChunks(original, 64 * 1024), {
      stripped: false,
    }))
      pieces.push(p);
    expect(Math.max(...pieces.map((p) => p.byteLength))).toBeLessThanOrEqual(64 * 1024);
    const out = Buffer.concat(pieces);
    expect(out.includes(Buffer.from('VP8X-BIG-GPS'))).toBe(false);
    expect(out[20]).toBe(0);
    // Buffer.equals: a deep `toEqual` walks the 2 MB byte by byte and takes seconds on a busy machine.
    expect(out.subarray(21, 20 + vp8x.length).equals(vp8x.subarray(1))).toBe(true);
  });

  it('keeps a PNG’s image and colour chunks, its Orientation, and drops private chunks', async () => {
    const png = new PNG({ width: 4, height: 4 });
    png.data.fill(200);
    const base = PNG.sync.write(png);
    const iend = base.length - 12;
    const exif = pngChunk('eXIf', Buffer.concat([orientationTiff(3, false), Buffer.from('PNG-GPS-ORIENT')]));
    const priv = pngChunk('prVt', Buffer.from('PRIVATE-CAMERA-SERIAL'));
    const original = Buffer.concat([base.subarray(0, iend), exif, priv, base.subarray(iend)]);
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('image/png', async () => tinyChunks(original, 13), result));
    expect(result.stripped).toBe(true);
    expect(out.includes(Buffer.from('PNG-GPS-ORIENT'))).toBe(false);
    expect(out.includes(Buffer.from('PRIVATE-CAMERA-SERIAL'))).toBe(false);
    const at = out.indexOf('eXIf');
    expect(exifOrientation(out.subarray(at + 4, at + 4 + out.readUInt32BE(at - 4)))?.orientation).toBe(3);
    expect(PNG.sync.read(out).data).toEqual(PNG.sync.read(original).data);
  });

  it('clears the Exif and XMP items of HEIC and AVIF photos, wherever they are stored', async () => {
    for (const [brand, mediaType] of [
      ['heic', 'application/octet-stream'],
      ['avif', 'image/avif'],
    ] as const) {
      const { file, image, exifAt, xmpAt } = makeHeif(brand, 'HEIF-GPS-52.1-5.1', 'HEIF-XMP-OWNER');
      const result: ExifStripResult = { stripped: false };
      const out = await collect(streamForPackage(mediaType, async () => tinyChunks(file, 17), result));
      expect(result.stripped, brand).toBe(true);
      expect(out.length).toBe(file.length);
      expect(out.includes(Buffer.from('HEIF-GPS-52.1-5.1'))).toBe(false);
      expect(out.includes(Buffer.from('HEIF-XMP-OWNER'))).toBe(false);
      // Everything else is where it was: the boxes, the image data.
      expect(out.subarray(0, exifAt[0])).toEqual(file.subarray(0, exifAt[0]));
      expect(out.indexOf(image)).toBe(file.indexOf(image));
      expect(out.subarray(exifAt[0], exifAt[1]).every((b) => b === 0)).toBe(true);
      expect(out.subarray(xmpAt[0], xmpAt[1]).every((b) => b === 0)).toBe(true);
    }
  });

  it('leaves out photos it can’t clean, before their entry starts', async () => {
    const tiff = Buffer.concat([Buffer.from('II*\0\x08\0\0\0', 'latin1'), Buffer.from('TIFF-GPS')]);
    const bigTiff = Buffer.concat([Buffer.from('II+\0\x08\0\0\0', 'latin1'), Buffer.from('BIGTIFF-GPS')]);
    const dng = Buffer.concat([Buffer.from('MM\0*\0\0\0\x08', 'latin1'), Buffer.from('DNG-GPS')]);
    const orf = Buffer.concat([Buffer.from('IIRO\x08\0\0\0', 'latin1'), Buffer.from('ORF-GPS')]);
    const rw2 = Buffer.concat([Buffer.from('IIU\0\x08\0\0\0', 'latin1'), Buffer.from('RW2-GPS')]);
    const cr3 = box(
      'ftyp',
      Buffer.concat([Buffer.from('crx '), u32(1), Buffer.from('crx '), Buffer.from('isom')]),
    );
    const unlistedFtyp = box('ftyp', Buffer.concat([Buffer.from('mif9'), u32(0), Buffer.from('mif9')]));
    const broken = Buffer.concat([makeJpeg(4, 4).subarray(0, 2), Buffer.from('not a segment')]);
    const byReference = makeHeif('heic', 'REF-GPS', 'REF-XMP', 2).file;
    // WebP with RIFF size < 4 and WebP without any image chunk (VP8 /VP8L/ANMF).
    const shortWebp = Buffer.from('RIFF\x00\x00\x00\x00WEBPextra', 'latin1');
    const noImageWebpBody = Buffer.concat([
      riffChunk('VP8X', Buffer.alloc(10)),
      riffChunk('EXIF', Buffer.from('Exif\0\0GPS', 'latin1')),
    ]);
    const noImageWebp = Buffer.concat([
      Buffer.from('RIFF', 'latin1'),
      Buffer.from(new Uint32Array([4 + noImageWebpBody.length]).buffer),
      Buffer.from('WEBP', 'latin1'),
      noImageWebpBody,
    ]);
    for (const [label, bytes, mediaType] of [
      ['tiff', tiff, 'application/octet-stream'],
      ['bigtiff without type', bigTiff, ''],
      ['dng without type', dng, ''],
      ['olympus orf without type', orf, 'application/octet-stream'],
      ['panasonic rw2 without type', rw2, ''],
      ['canon cr3 without type', cr3, 'application/octet-stream'],
      ['unlisted ftyp brand without type', unlistedFtyp, ''],
      ['gif', GIF, 'image/gif'],
      ['broken jpeg', broken, 'image/jpeg'],
      ['heic by reference', byReference, 'image/heic'],
      ['webp riff size < 4', shortWebp, 'image/webp'],
      ['webp without image chunk', noImageWebp, 'image/webp'],
      ['unknown image', Buffer.from('????'), 'image/x-unknown'],
    ] as const) {
      const copy = await preparePackageCopy(mediaType, async () => [bytes]);
      expect(copy, label).toEqual({ ok: false, reason: 'photo_metadata' });
    }
    await expect(
      collect(streamForPackage('image/tiff', async () => [tiff], { stripped: false })),
    ).rejects.toThrow(CannotClean);
  });

  it('fails closed on HEIC/AVIF boxes, items, data references and versions that can carry metadata', async () => {
    const ftyp = box(
      'ftyp',
      Buffer.concat([Buffer.from('heic'), u32(0), Buffer.from('mif1'), Buffer.from('heic')]),
    );
    const hdlr = fullBox('hdlr', 0, Buffer.concat([u32(0), Buffer.from('pict'), Buffer.alloc(13)]));
    const pitm = fullBox('pitm', 0, u16(1));
    const infe = (id: number, type: string, extra = '', version = 2) =>
      fullBox(
        'infe',
        version,
        Buffer.concat([
          version === 3 ? u32(id) : u16(id),
          u16(0),
          Buffer.from(type),
          Buffer.from(`\0${extra}`),
        ]),
      );
    const ilocOne = (dataRef = 0, version = 1) =>
      fullBox(
        'iloc',
        version,
        Buffer.concat([
          Buffer.from([0x44, 0x00]),
          version < 2 ? u16(1) : u32(1),
          version < 2 ? u16(1) : u32(1),
          ...(version >= 1 ? [u16(0)] : []),
          u16(dataRef),
          u16(1),
          u32(0),
          u32(8),
        ]),
      );
    const build = (metaChildren: Buffer[], topExtra: Buffer[] = [], metaVersion = 0) =>
      Buffer.concat([
        ftyp,
        fullBox('meta', metaVersion, Buffer.concat(metaChildren)),
        box('mdat', Buffer.alloc(32)),
        ...topExtra,
      ]);

    const okIinf = fullBox('iinf', 0, Buffer.concat([u16(1), infe(1, 'hvc1')]));
    const exifIinf = fullBox('iinf', 0, Buffer.concat([u16(2), infe(1, 'hvc1'), infe(2, 'Exif')]));
    const exifDref1Iloc = fullBox(
      'iloc',
      1,
      Buffer.concat([
        Buffer.from([0x44, 0x00]),
        u16(2),
        u16(1),
        u16(0),
        u16(0),
        u16(1),
        u32(0),
        u32(8),
        u16(2),
        u16(0),
        u16(1), // dataReference = 1 (self-contained dref)
        u16(1),
        u32(8),
        u32(16),
      ]),
    );
    // Final top-level uuid box whose size field is 0 (extends to EOF) carrying XMP GPS.
    const eofUuid = Buffer.concat([
      u32(0),
      Buffer.from('uuid', 'latin1'),
      Buffer.alloc(16, 0xab),
      Buffer.from('<x:xmpmeta>EOF-UUID-GPS</x:xmpmeta>'),
    ]);

    const cases: [string, Buffer][] = [
      ['iloc dataReference != 0 on Exif', build([hdlr, pitm, exifIinf, exifDref1Iloc])],
      ['iloc dataReference != 0 on image', build([hdlr, pitm, okIinf, ilocOne(1)])],
      ['xml inside meta', build([hdlr, pitm, okIinf, ilocOne(), fullBox('xml ', 0, Buffer.from('<gps/>'))])],
      ['bxml inside meta', build([hdlr, pitm, okIinf, ilocOne(), fullBox('bxml', 0, Buffer.from([1, 2]))])],
      ['uuid inside meta', build([hdlr, pitm, okIinf, ilocOne(), box('uuid', Buffer.alloc(24))])],
      ['udta inside meta', build([hdlr, pitm, okIinf, ilocOne(), box('udta', Buffer.from('GPS'))])],
      ['top-level udta', build([hdlr, pitm, okIinf, ilocOne()], [box('udta', Buffer.from('©xyz+52.3+4.9'))])],
      ['final uuid box of size 0', Buffer.concat([makeHeif('heic', 'A', 'B').file, eofUuid])],
      [
        'non-image mime item (application/xml)',
        build([
          hdlr,
          pitm,
          fullBox('iinf', 0, Buffer.concat([u16(2), infe(1, 'hvc1'), infe(2, 'mime', 'application/xml\0')])),
          ilocOne(),
        ]),
      ],
      [
        'non-image mime item (text/xml)',
        build([
          hdlr,
          pitm,
          fullBox('iinf', 0, Buffer.concat([u16(2), infe(1, 'hvc1'), infe(2, 'mime', 'text/xml\0')])),
          ilocOne(),
        ]),
      ],
      [
        'uri item',
        build([
          hdlr,
          pitm,
          fullBox('iinf', 0, Buffer.concat([u16(2), infe(1, 'hvc1'), infe(2, 'uri ', 'urn:xmp\0')])),
          ilocOne(),
        ]),
      ],
      ['unknown meta version', build([hdlr, pitm, okIinf, ilocOne()], [], 1)],
      [
        'unknown iinf version',
        build([hdlr, pitm, fullBox('iinf', 2, Buffer.concat([u32(1), infe(1, 'hvc1')])), ilocOne()]),
      ],
      [
        'unknown infe version',
        build([hdlr, pitm, fullBox('iinf', 0, Buffer.concat([u16(1), infe(1, 'hvc1', '', 4)])), ilocOne()]),
      ],
      ['unknown iloc version', build([hdlr, pitm, okIinf, ilocOne(0, 3)])],
      ['unknown pitm version', build([hdlr, fullBox('pitm', 2, u16(1)), okIinf, ilocOne()])],
      ['unknown hdlr version', build([fullBox('hdlr', 1, Buffer.alloc(17)), pitm, okIinf, ilocOne()])],
    ];

    for (const [label, bytes] of cases) {
      const copy = await preparePackageCopy('image/heic', async () => [bytes]);
      expect(copy, label).toEqual({ ok: false, reason: 'photo_metadata' });
    }
  });

  it('sends a HEIC or AVIF with no metadata anywhere: padding and unread bytes cleared, the unknown left out', async () => {
    const gps = Buffer.from('Exif\0\0MM\0*GPS-52.0907N-5.1214E-PHONE', 'latin1');
    const needle = Buffer.from('GPS-52.0907N');
    const udes = fullBox('udes', 0, Buffer.from('en\0Receipt\0Taken at Voorbeeldstraat 1\0home\0', 'latin1'));
    const itai = fullBox('itai', 0, Buffer.concat([u32(0), u32(0x6a1b2c3d), Buffer.alloc(5)]));
    const dinf = (location: string) =>
      box('dinf', fullBox('dref', 0, Buffer.concat([u32(1), fullBox('url ', 0, Buffer.from(location))])));

    for (const [label, made] of [
      ['a user description property', heifWith({ ipco: [udes] })],
      ['a timestamp property', heifWith({ ipco: [itai] })],
      [
        'an embedded PNG carrying eXIf',
        heifWith({
          items: [{ type: 'mime', extra: 'image/png\0', bytes: makePngWithExif('PNG-GPS-52.09', 'Utrecht') }],
        }),
      ],
      [
        'an embedded JPEG item',
        heifWith({ items: [{ type: 'jpeg', bytes: makeJpeg(4, 4, 'JPEG-GPS-52.09') }] }),
      ],
      [
        'a data reference with a location',
        heifWith({ meta: [dinf('https://example.com/gps?52.09,5.12\0')] }),
      ],
      [
        'an entity group with text after its ids',
        heifWith({ meta: [box('grpl', fullBox('altr', 0, Buffer.concat([u32(10), u32(1), u32(1), gps])))] }),
      ],
      ['an unknown box in grpl', heifWith({ meta: [box('grpl', box('xyzw', gps))] })],
      [
        'an item reference with text after its ids',
        heifWith({ meta: [fullBox('iref', 0, box('thmb', Buffer.concat([u16(1), u16(1), u16(1), gps])))] }),
      ],
    ] as const) {
      expect(await preparePackageCopy('image/heic', async () => [made.file]), label).toEqual({
        ok: false,
        reason: 'photo_metadata',
      });
    }

    for (const [label, made] of [
      ['old Exif in a top-level free box', heifWith({ top: [box('free', gps)] })],
      ['old Exif in a skip box inside meta', heifWith({ meta: [box('skip', gps)] })],
      ['old Exif in a free box inside iprp', heifWith({ iprp: [box('free', gps)] })],
      ['old Exif in a free property inside ipco', heifWith({ ipco: [box('free', gps)] })],
      ['old Exif in mdat that no item reads', heifWith({ loose: gps })],
      ['a self-contained data reference', heifWith({ meta: [dinf('\0')], top: [box('free', gps)] })],
    ] as const) {
      expect(made.file.includes(needle), label).toBe(true);
      const result: ExifStripResult = { stripped: false };
      const out = await collect(
        streamForPackage('image/heic', async () => tinyChunks(made.file, 13), result),
      );
      expect(out.length, label).toBe(made.file.length);
      expect(out.includes(needle), label).toBe(false);
      expect(result.stripped, label).toBe(true);
      // The image's bytes are where they were.
      expect(out.subarray(made.imageAt, made.imageAt + made.image.length), label).toEqual(made.image);
    }

    // A file whose padding is empty already counts as clean, padding boxes with no contents at all are fine, and so
    // are references and groups that hold only ids.
    for (const [label, quiet] of [
      ['zeros in a padding box', heifWith({ top: [box('free', Buffer.alloc(32))] })],
      [
        'empty padding boxes in meta, iprp and ipco',
        heifWith({
          meta: [box('free', Buffer.alloc(0))],
          iprp: [box('skip', Buffer.alloc(0))],
          ipco: [box('free', Buffer.alloc(0))],
        }),
      ],
      [
        'a reference and a group of ids',
        heifWith({
          meta: [
            fullBox('iref', 0, box('thmb', Buffer.concat([u16(1), u16(1), u16(1)]))),
            box('grpl', fullBox('altr', 0, Buffer.concat([u32(10), u32(1), u32(1)]))),
          ],
        }),
      ],
    ] as const) {
      const quietResult: ExifStripResult = { stripped: false };
      const quietOut = await collect(streamForPackage('image/heic', async () => [quiet.file], quietResult));
      expect(quietOut, label).toEqual(quiet.file);
      expect(quietResult.stripped, label).toBe(false);
    }
  });

  it('clears the names a HEIC or AVIF gives its image and its handler, and the image still reads', async () => {
    // A phone or an app can name the image item after the photo's file, and the handler after whoever saved it.
    expect(ffmpegAvifNamed('PictureHandler', 'Color')).toEqual(Buffer.from(FFMPEG_AVIF, 'base64'));
    const names = ['Saved for Voorbeeld BV by M. Example', 'IMG_2041 bonnetje Voorbeeldstraat 1.HEIC'];
    const file = ffmpegAvifNamed(names[0] as string, names[1] as string);
    const result: ExifStripResult = { stripped: false };
    const out = await collect(streamForPackage('image/avif', async () => tinyChunks(file, 11), result));

    expect(result.stripped).toBe(true);
    for (const marker of ['Voorbeeld', 'Example', 'IMG_2041'])
      expect(out.includes(Buffer.from(marker)), marker).toBe(false);
    // Only the names changed, to zeros of the same length: every box, size, offset, the handler type, the item's id
    // and type, its properties and its AV1 bytes are where they were (ffmpeg 9 decodes the copy to the same 16×16
    // pixels as the original, checked on 4 December 2026).
    expect(out).toEqual(namesCleared(file, names));
    // The copy reads as a photo Whombat can clean, with nothing left to take out.
    const again: ExifStripResult = { stripped: false };
    expect(await collect(streamForPackage('image/avif', async () => [out], again))).toEqual(out);
    expect(again.stripped).toBe(false);

    // A named XMP item keeps its content type, moved up to follow the cleared name, so it still reads as XMP.
    const xmpNamed = heifWith({
      items: [
        {
          type: 'mime',
          name: 'IMG_2041 bonnetje.xmp',
          extra: 'application/rdf+xml\0',
          bytes: Buffer.from('<x:xmpmeta>GPS</x:xmpmeta>'),
        },
      ],
    });
    const xmpOut = await collect(
      streamForPackage('image/heic', async () => [xmpNamed.file], { stripped: false }),
    );
    expect(xmpOut.length).toBe(xmpNamed.file.length);
    expect(xmpOut.includes(Buffer.from('IMG_2041'))).toBe(false);
    expect(xmpOut.includes(Buffer.from('mime\0application/rdf+xml\0'))).toBe(true);
    const xmpAgain: ExifStripResult = { stripped: false };
    expect(await collect(streamForPackage('image/heic', async () => [xmpOut], xmpAgain))).toEqual(xmpOut);
    expect(xmpAgain.stripped).toBe(false);
  });

  it('passes a real encoder’s AVIF with only its names cleared and an iPhone’s HEIC layout with only its Exif and XMP cleared', async () => {
    // A 16×16 still AVIF as ffmpeg's libaom-av1 writes it (ispe, pixi, av1C, colr), made on 4 December 2026.
    const avif = Buffer.from(FFMPEG_AVIF, 'base64');
    const avifResult: ExifStripResult = { stripped: false };
    expect(await collect(streamForPackage('image/avif', async () => [avif], avifResult))).toEqual(
      namesCleared(avif, ['PictureHandler', 'Color']),
    );
    expect(avifResult.stripped).toBe(true);

    const phone = iphoneHeic();
    const result: ExifStripResult = { stripped: false };
    const out = await collect(
      streamForPackage('image/heic', async () => tinyChunks(phone.file, 101), result),
    );
    expect(result.stripped).toBe(true);
    expect(out.length).toBe(phone.file.length);
    for (const marker of ['IPHONE-GPS', 'IPHONE-XMP'])
      expect(out.includes(Buffer.from(marker)), marker).toBe(false);
    for (const [s, e] of phone.cleared) expect(out.subarray(s, e).every((b) => b === 0)).toBe(true);
    // Everything else, the boxes, the tiles, the thumbnail, the gain map and the grid in idat, is as it was.
    const kept = (buf: Buffer) => {
      const copy = Buffer.from(buf);
      for (const [s, e] of phone.cleared) copy.fill(0, s, e);
      return copy;
    };
    expect(out).toEqual(kept(phone.file));
  });

  it('opens a file before its entry: missing is left out, a plain file is read once, a photo twice', async () => {
    expect(await preparePackageCopy('application/pdf', async () => null)).toEqual({
      ok: false,
      reason: 'missing_file',
    });
    const refused = async () => {
      throw new Error('EACCES');
    };
    expect(await preparePackageCopy('application/pdf', refused)).toEqual({ ok: false, reason: 'unreadable' });
    const failsOnRead = async function* () {
      yield* [];
      throw new Error('EIO');
    };
    expect(await preparePackageCopy('application/pdf', async () => failsOnRead())).toEqual({
      ok: false,
      reason: 'unreadable',
    });

    let opens = 0;
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    const plain = await preparePackageCopy('application/pdf', async () => {
      opens += 1;
      return [pdf];
    });
    if (!plain.ok) throw new Error('expected a copy');
    expect(await collect(plain.data({ stripped: false }))).toEqual(pdf);
    expect(opens).toBe(1);

    opens = 0;
    const photo = makeJpeg(4, 4, 'TWICE-GPS');
    const copy = await preparePackageCopy('image/jpeg', async () => (++opens > 1 ? null : [photo]));
    if (!copy.ok) throw new Error('expected a copy');
    // The file going away between the check and the copy fails the package rather than leaving an empty file in it.
    await expect(collect(copy.data({ stripped: false }))).rejects.toThrow();
    expect(opens).toBe(2);
  });

  it('rejects short archive reads cleanly before and after the entry starts', async () => {
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 0x41), Buffer.from('\n%%EOF\n')]);

    // 1. Disk stat already shorter (e.g. truncated to 0 bytes): left out as unreadable before opening.
    expect(
      await preparePackageCopy('application/pdf', async () => [Buffer.alloc(0)], {
        expectedSize: pdf.length,
        statSize: async () => 0,
      }),
    ).toEqual({ ok: false, reason: 'unreadable' });

    // 2. Clean EOF on initial read before HEAD_BYTES: left out as unreadable before the entry starts.
    expect(
      await preparePackageCopy('application/pdf', async () => [Buffer.alloc(0)], {
        expectedSize: pdf.length,
      }),
    ).toEqual({ ok: false, reason: 'unreadable' });

    // 3. Clean EOF after HEAD_BYTES (after entry starts): copy.data throws so the stream is cut.
    const shortPlain = await preparePackageCopy('application/pdf', async () => [pdf.subarray(0, 100)], {
      expectedSize: pdf.length,
    });
    expect(shortPlain.ok).toBe(true);
    if (!shortPlain.ok) throw new Error('expected copy');
    await expect(collect(shortPlain.data({ stripped: false }))).rejects.toThrow(/expected/);

    // 4. Photo truncated between pass 1 and pass 2 (clean EOF mid-stream): copy.data throws.
    const photo = makeJpeg(8, 8, 'SHORT-PASS2-GPS');
    let pass = 0;
    const shortPhoto = await preparePackageCopy(
      'image/jpeg',
      async () => (++pass === 1 ? [photo] : [photo.subarray(0, 40)]),
      { expectedSize: photo.length },
    );
    expect(shortPhoto.ok).toBe(true);
    if (!shortPhoto.ok) throw new Error('expected photo copy');
    await expect(collect(shortPhoto.data({ stripped: false }))).rejects.toThrow(/expected/);
  });

  it('streams a 50 MiB original with a signal holding one chunk at a time, and cancel still wakes a waiting read', async () => {
    // A garbage collection on demand, so what stays reachable is measured rather than what wasn't collected yet.
    v8.setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const held = () => {
      gc();
      const m = process.memoryUsage();
      return (m.heapUsed + m.arrayBuffers) / 1024 / 1024;
    };
    const CHUNK = 64 * 1024;
    const COUNT = 800; // 50 MiB, Finance's largest document
    const open = async () =>
      (function* () {
        const head = Buffer.alloc(CHUNK, 0x41);
        head.write('%PDF-1.4\n');
        yield head;
        for (let i = 1; i < COUNT; i++) yield Buffer.alloc(CHUNK, i & 0xff);
      })();
    const ac = new AbortController();
    const before = held();
    const copy = await preparePackageCopy('application/pdf', open, {
      expectedSize: CHUNK * COUNT,
      signal: ac.signal,
    });
    if (!copy.ok) throw new Error(copy.reason);
    let chunks = 0;
    let bytes = 0;
    let peak = 0;
    for await (const chunk of copy.data({ stripped: false })) {
      bytes += chunk.byteLength;
      if (++chunks % 100 === 0) peak = Math.max(peak, held() - before);
    }
    expect(bytes).toBe(CHUNK * COUNT);
    // Holding every chunk read so far would be 50 MiB by the end.
    expect(peak).toBeLessThan(16);

    // A read still waiting for the disk wakes on cancel, and the file is let go.
    const ac2 = new AbortController();
    let destroyed = false;
    let waiting = () => {};
    const blocked = new Promise<void>((r) => {
      waiting = r;
    });
    const slow = Object.assign(
      (async function* () {
        yield Buffer.from('%PDF-1.4\n'.padEnd(64, '%'));
        waiting();
        await new Promise(() => {});
      })(),
      {
        destroy: () => {
          destroyed = true;
        },
      },
    );
    const plain = await preparePackageCopy('application/pdf', async () => slow, { signal: ac2.signal });
    if (!plain.ok) throw new Error(plain.reason);
    const pending = collect(plain.data({ stripped: false }));
    await blocked;
    ac2.abort();
    await expect(pending).rejects.toThrow(/aborted/i);
    expect(destroyed).toBe(true);
  });

  it('aborts a photo’s first read and second read immediately when the signal fires', async () => {
    const photo = makeJpeg(8, 8, 'CANCEL-PASS-GPS');

    // Pass 1 waiting for bytes past HEAD_BYTES: abort rejects immediately and destroys the stream.
    const ac1 = new AbortController();
    let destroyed1 = false;
    let waiting1 = () => {};
    const pass1Blocked = new Promise<void>((r) => {
      waiting1 = r;
    });
    const slowPass1 = Object.assign(
      (async function* () {
        yield photo.subarray(0, 64);
        waiting1();
        await new Promise(() => {}); // never resolves unless aborted
      })(),
      {
        destroy: () => {
          destroyed1 = true;
        },
      },
    );
    const pending1 = preparePackageCopy('image/jpeg', async () => slowPass1, {
      expectedSize: photo.length,
      signal: ac1.signal,
    });
    await pass1Blocked;
    ac1.abort();
    await expect(pending1).rejects.toThrow(/aborted/i);
    expect(destroyed1).toBe(true);

    // Pass 2 waiting for bytes: abort rejects immediately and destroys the stream.
    const ac2 = new AbortController();
    let destroyed2 = false;
    let waiting2 = () => {};
    const pass2Blocked = new Promise<void>((r) => {
      waiting2 = r;
    });
    let calls = 0;
    const copy2 = await preparePackageCopy(
      'image/jpeg',
      async () => {
        calls += 1;
        if (calls === 1) return [photo];
        return Object.assign(
          (async function* () {
            yield photo.subarray(0, 64);
            waiting2();
            await new Promise(() => {});
          })(),
          {
            destroy: () => {
              destroyed2 = true;
            },
          },
        );
      },
      { expectedSize: photo.length, signal: ac2.signal },
    );
    expect(copy2.ok).toBe(true);
    if (!copy2.ok) throw new Error('expected copy');
    const pending2 = collect(copy2.data({ stripped: false }));
    await pass2Blocked;
    ac2.abort();
    await expect(pending2).rejects.toThrow(/aborted/i);
    expect(destroyed2).toBe(true);
  });
});
