/**
 * Lossless streaming EXIF and metadata stripping for photos packaged into an accountant period package.
 *
 * Originals in Finance's archive stay byte-for-byte intact on disk; only the copy streamed into the ZIP
 * passes through these read-only transforms:
 * - JPEG (`image/jpeg`): removes APP1 (EXIF, XMP), non-ICC APP2, APP3..APP13, APP15 and COM (`0xFFFE`) segments
 *   while keeping JFIF (APP0), ICC color profiles (APP2 `ICC_PROFILE\0`), Adobe color transform (APP14) and all
 *   image data (baseline and progressive scans) untouched in O(1) memory.
 * - PNG (`image/png`): removes `eXIf`, `tEXt`, `zTXt`, `iTXt` and `tIME` chunks in O(1) memory.
 * - WebP (`image/webp`): removes `EXIF` and `XMP ` RIFF chunks from extended `VP8X` files, clears the EXIF/XMP
 *   feature flags in `VP8X` and updates the 4-byte RIFF container size in O(1) memory.
 * - All other file types (PDF, XML, CSV, GIF, etc.) pass straight through byte-for-byte.
 */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_STRIP_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
const ICC_PROFILE_PREFIX = Buffer.from('ICC_PROFILE\0', 'ascii');

export interface ExifStripResult {
  stripped: boolean;
}

/** Whether `mediaType` is a raster photo format that may carry EXIF/XMP metadata. */
export function isExifBearingMediaType(mediaType: string): boolean {
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  return base === 'image/jpeg' || base === 'image/png' || base === 'image/webp';
}

/**
 * Small pull-based byte reader over an async/sync chunk source, keeping at most the unread remainder of the
 * current chunk plus a tiny lookahead window in memory.
 */
class ChunkReader {
  private readonly iter: AsyncIterator<Uint8Array>;
  private buf: Buffer = Buffer.alloc(0);
  private pos = 0;
  private eof = false;

  constructor(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
    const asyncIter = (source as AsyncIterable<Uint8Array>)[Symbol.asyncIterator];
    if (typeof asyncIter === 'function') {
      this.iter = asyncIter.call(source);
    } else {
      const syncIter = (source as Iterable<Uint8Array>)[Symbol.iterator]();
      this.iter = {
        next: async () => syncIter.next(),
        return: async () => ({ value: undefined, done: true }),
      };
    }
  }

  private async pull(): Promise<boolean> {
    if (this.eof) return false;
    for (;;) {
      const next = await this.iter.next();
      if (next.done) {
        this.eof = true;
        return false;
      }
      const chunk = next.value;
      if (chunk.byteLength === 0) continue;
      const incoming = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (this.pos >= this.buf.length) {
        this.buf = incoming;
        this.pos = 0;
      } else {
        this.buf = Buffer.concat([this.buf.subarray(this.pos), incoming]);
        this.pos = 0;
      }
      return true;
    }
  }

  /** Ensures at least `n` bytes are buffered, returning how many are available (`< n` only at EOF). */
  async ensure(n: number): Promise<number> {
    while (this.buf.length - this.pos < n) {
      if (!(await this.pull())) break;
    }
    return this.buf.length - this.pos;
  }

  /** Reads exactly `n` bytes, or null if fewer remain before EOF. */
  async readExact(n: number): Promise<Buffer | null> {
    if (n === 0) return Buffer.alloc(0);
    const avail = await this.ensure(n);
    if (avail < n) return null;
    const out = Buffer.from(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return out;
  }

  /** Reads up to `n` bytes (returns fewer only at EOF). */
  async readUpTo(n: number): Promise<Buffer> {
    if (n <= 0) return Buffer.alloc(0);
    const avail = await this.ensure(n);
    const take = Math.min(n, avail);
    if (take === 0) return Buffer.alloc(0);
    const out = Buffer.from(this.buf.subarray(this.pos, this.pos + take));
    this.pos += take;
    return out;
  }

  /** Streams `remaining` bytes directly in bounded chunks without copying into one buffer. */
  async *forwardBytes(remaining: number): AsyncGenerator<Uint8Array> {
    let left = remaining;
    while (left > 0) {
      if (this.pos >= this.buf.length) {
        if (!(await this.pull())) break;
      }
      const take = Math.min(left, this.buf.length - this.pos);
      yield this.buf.subarray(this.pos, this.pos + take);
      this.pos += take;
      left -= take;
    }
  }

  /** Discards `remaining` bytes without buffering them. */
  async skipBytes(remaining: number): Promise<number> {
    let left = remaining;
    let skipped = 0;
    while (left > 0) {
      if (this.pos >= this.buf.length) {
        if (!(await this.pull())) break;
      }
      const take = Math.min(left, this.buf.length - this.pos);
      this.pos += take;
      left -= take;
      skipped += take;
    }
    return skipped;
  }

  /** Streams all remaining buffered + unread bytes as-is. */
  async *forwardRest(): AsyncGenerator<Uint8Array> {
    if (this.pos < this.buf.length) {
      yield this.buf.subarray(this.pos);
      this.pos = this.buf.length;
    }
    while (await this.pull()) {
      yield this.buf.subarray(this.pos);
      this.pos = this.buf.length;
    }
  }

  /** Returns the current unread slice without advancing. */
  peekAvailable(): Buffer {
    return this.buf.subarray(this.pos);
  }

  advance(n: number): void {
    this.pos += n;
  }

  async pullMore(): Promise<boolean> {
    return this.pull();
  }

  async close(): Promise<void> {
    await this.iter.return?.();
  }
}

/**
 * Lossless streaming EXIF/XMP/IPTC/comment stripper for JPEG.
 * Keeps SOI, APP0 (JFIF), APP2 ICC_PROFILE, APP14 (Adobe), tables, frames, scans and EOI intact.
 */
export async function* stripJpegMetadata(
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const reader = new ChunkReader(source);
  try {
    const soi = await reader.readUpTo(2);
    if (soi.length < 2 || soi[0] !== 0xff || soi[1] !== 0xd8) {
      if (soi.length > 0) yield soi;
      yield* reader.forwardRest();
      return;
    }
    yield soi;

    let pendingMarker: number | null = null;

    for (;;) {
      let marker: number;
      if (pendingMarker !== null) {
        marker = pendingMarker;
        pendingMarker = null;
      } else {
        // Expect 0xFF marker prefix (with optional 0xFF fill bytes).
        const prefix = await reader.readExact(1);
        if (!prefix) return;
        if (prefix[0] !== 0xff) {
          // Malformed byte stream outside scan: emit untouched so we never corrupt an unusual file.
          yield prefix;
          yield* reader.forwardRest();
          return;
        }
        let nextByte = await reader.readExact(1);
        while (nextByte && nextByte[0] === 0xff) {
          nextByte = await reader.readExact(1);
        }
        if (!nextByte) {
          yield Buffer.from([0xff]);
          return;
        }
        marker = nextByte[0] as number;
      }

      // EOI: end of image.
      if (marker === 0xd9) {
        yield Buffer.from([0xff, 0xd9]);
        // Drop any trailing metadata/MPF thumbnails after EOI.
        const trailing = await reader.skipBytes(Number.MAX_SAFE_INTEGER);
        if (trailing > 0) result.stripped = true;
        return;
      }

      // Standalone markers without a length field (TEM, RST0..RST7, SOI, stuffed 0x00).
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        yield Buffer.from([0xff, marker]);
        continue;
      }

      const lenBuf = await reader.readExact(2);
      if (!lenBuf) {
        yield Buffer.from([0xff, marker]);
        return;
      }
      const segLen = lenBuf.readUInt16BE(0);
      if (segLen < 2) {
        yield Buffer.from([0xff, marker, lenBuf[0] as number, lenBuf[1] as number]);
        yield* reader.forwardRest();
        return;
      }
      const payloadLen = segLen - 2;

      // APP1 (EXIF, XMP), APP3..APP13 (IPTC, Meta, Photoshop), APP15, COM (comment): strip.
      const stripAlways =
        marker === 0xe1 || marker === 0xfe || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef;

      if (stripAlways) {
        await reader.skipBytes(payloadLen);
        result.stripped = true;
        continue;
      }

      // APP2: keep only ICC color profiles (`ICC_PROFILE\0`); drop FlashPix/MPF/other APP2.
      if (marker === 0xe2) {
        const peekLen = Math.min(ICC_PROFILE_PREFIX.length, payloadLen);
        const head = await reader.readUpTo(peekLen);
        const isIcc = head.length === ICC_PROFILE_PREFIX.length && head.equals(ICC_PROFILE_PREFIX);
        if (!isIcc) {
          await reader.skipBytes(payloadLen - head.length);
          result.stripped = true;
          continue;
        }
        yield Buffer.from([0xff, marker, lenBuf[0] as number, lenBuf[1] as number]);
        yield head;
        yield* reader.forwardBytes(payloadLen - head.length);
        continue;
      }

      // Keep this segment's header + payload.
      yield Buffer.from([0xff, marker, lenBuf[0] as number, lenBuf[1] as number]);
      yield* reader.forwardBytes(payloadLen);

      // Start of Scan (0xDA): stream entropy-coded scan data until next non-stuffed, non-RST marker.
      if (marker === 0xda) {
        scanLoop: for (;;) {
          let avail = reader.peekAvailable();
          if (avail.length === 0) {
            if (!(await reader.pullMore())) return;
            avail = reader.peekAvailable();
          }
          const ff = avail.indexOf(0xff);
          if (ff === -1) {
            const out = Buffer.from(avail);
            reader.advance(avail.length);
            yield out;
            continue;
          }
          if (ff > 0) {
            const out = Buffer.from(avail.subarray(0, ff));
            reader.advance(ff);
            yield out;
          }
          // We are positioned right at 0xFF. Consume any consecutive 0xFF fill bytes.
          let ffCount = 0;
          for (;;) {
            const b = await reader.readExact(1);
            if (!b) {
              if (ffCount > 0) yield Buffer.alloc(ffCount, 0xff);
              return;
            }
            const byte = b[0] as number;
            if (byte === 0xff) {
              ffCount += 1;
              continue;
            }
            if (byte === 0x00) {
              // Byte-stuffed 0xFF inside entropy-coded data.
              const stuffed = Buffer.allocUnsafe(ffCount + 1);
              stuffed.fill(0xff, 0, ffCount);
              stuffed[ffCount] = 0x00;
              yield stuffed;
              break;
            }
            if (byte >= 0xd0 && byte <= 0xd7) {
              // Restart marker inside scan data.
              yield Buffer.from([0xff, byte]);
              break;
            }
            // Any other marker ends the entropy scan; handle it in the outer loop.
            pendingMarker = byte;
            break scanLoop;
          }
        }
      }
    }
  } finally {
    await reader.close();
  }
}

/**
 * Lossless streaming metadata stripper for PNG: removes `eXIf`, `tEXt`, `zTXt`, `iTXt` and `tIME` chunks
 * while forwarding `IHDR`, `PLTE`, `IDAT`, `IEND` and color/display chunks verbatim in O(1) memory.
 */
export async function* stripPngMetadata(
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const reader = new ChunkReader(source);
  try {
    const sig = await reader.readUpTo(8);
    if (sig.length < 8 || !sig.equals(PNG_SIG)) {
      if (sig.length > 0) yield sig;
      yield* reader.forwardRest();
      return;
    }
    yield sig;

    for (;;) {
      const header = await reader.readUpTo(8);
      if (header.length === 0) return;
      if (header.length < 8) {
        yield header;
        return;
      }
      const length = header.readUInt32BE(0);
      const type = header.toString('ascii', 4, 8);
      if (PNG_STRIP_CHUNKS.has(type)) {
        await reader.skipBytes(length + 4);
        result.stripped = true;
        continue;
      }
      yield header;
      yield* reader.forwardBytes(length + 4);
      if (type === 'IEND') {
        const trailing = await reader.skipBytes(Number.MAX_SAFE_INTEGER);
        if (trailing > 0) result.stripped = true;
        return;
      }
    }
  } finally {
    await reader.close();
  }
}

/**
 * Lossless streaming EXIF/XMP stripper for WebP: inspects RIFF chunk headers in pass 1 (skipping payloads),
 * and only rewrites the RIFF size and `VP8X` EXIF/XMP flags in pass 2 when `EXIF` or `XMP ` chunks are present.
 */
export async function* stripWebpMetadata(
  open: () => Promise<AsyncIterable<Uint8Array> | Iterable<Uint8Array> | null>,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  // Pass 1: inspect RIFF chunk headers only (O(1) memory).
  const first = await open();
  if (!first) return;
  let needsStrip = false;
  let keptPayloadSize = 4; // 'WEBP'
  const scan = new ChunkReader(first);
  try {
    const riff = await scan.readUpTo(12);
    if (
      riff.length === 12 &&
      riff.toString('ascii', 0, 4) === 'RIFF' &&
      riff.toString('ascii', 8, 12) === 'WEBP'
    ) {
      let valid = true;
      for (;;) {
        const ch = await scan.readUpTo(8);
        if (ch.length === 0) break;
        if (ch.length < 8) {
          valid = false;
          break;
        }
        const fourcc = ch.toString('ascii', 0, 4);
        const size = ch.readUInt32LE(4);
        const padded = size + (size & 1);
        const skipped = await scan.skipBytes(padded);
        if (skipped < size) {
          valid = false;
          break;
        }
        if (fourcc === 'EXIF' || fourcc === 'XMP ') {
          needsStrip = true;
        } else {
          keptPayloadSize += 8 + skipped;
        }
      }
      if (!valid) needsStrip = false;
    }
  } finally {
    await scan.close();
  }

  // Pass 2: stream either untouched or with EXIF/XMP chunks removed and RIFF/VP8X updated.
  const second = await open();
  if (!second) return;
  if (!needsStrip) {
    for await (const chunk of second) yield chunk;
    return;
  }

  const reader = new ChunkReader(second);
  try {
    const riff = await reader.readExact(12);
    if (!riff) return;
    const newHeader = Buffer.from(riff);
    newHeader.writeUInt32LE(keptPayloadSize, 4);
    yield newHeader;
    result.stripped = true;

    for (;;) {
      const ch = await reader.readUpTo(8);
      if (ch.length === 0) return;
      if (ch.length < 8) {
        yield ch;
        return;
      }
      const fourcc = ch.toString('ascii', 0, 4);
      const size = ch.readUInt32LE(4);
      const padded = size + (size & 1);
      if (fourcc === 'EXIF' || fourcc === 'XMP ') {
        await reader.skipBytes(padded);
        continue;
      }
      if (fourcc === 'VP8X' && size >= 10) {
        const payload = await reader.readExact(padded);
        if (!payload) return;
        // Clear bit 3 (0x08 EXIF) and bit 2 (0x04 XMP) in VP8X flags byte 0.
        payload[0] = (payload[0] as number) & ~(0x08 | 0x04);
        yield ch;
        yield payload;
        continue;
      }
      yield ch;
      yield* reader.forwardBytes(padded);
    }
  } finally {
    await reader.close();
  }
}

/**
 * Streams a document for the period package, stripping EXIF/metadata on photos while streaming all other
 * file types byte-for-byte. `result.stripped` is set to `true` if any metadata segment/chunk was removed.
 */
export async function* streamForPackage(
  mediaType: string,
  open: () => Promise<AsyncIterable<Uint8Array> | Iterable<Uint8Array> | null>,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'image/webp') {
    yield* stripWebpMetadata(open, result);
    return;
  }
  const source = await open();
  if (!source) return;
  if (base === 'image/jpeg') {
    yield* stripJpegMetadata(source, result);
    return;
  }
  if (base === 'image/png') {
    yield* stripPngMetadata(source, result);
    return;
  }
  for await (const chunk of source) yield chunk;
}
