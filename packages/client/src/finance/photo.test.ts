import { afterEach, describe, expect, it, vi } from 'vitest';
import { financeRefusal } from './index';
import {
  financeFileSource,
  financePhotoType,
  invoiceFileAllowed,
  receiptFileAllowed,
  sniffPhoto,
  stripPhotoMetadata,
} from './photo';

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** A JPEG segment: marker, length, payload. */
const segment = (marker: number, payload: number[]) => [
  0xff,
  marker,
  (payload.length + 2) >> 8,
  (payload.length + 2) & 0xff,
  ...payload,
];

/** An Exif block (little-endian TIFF) with the orientation and a GPS pointer, as a phone writes it. */
function exif(orientation: number): number[] {
  const entries = [
    [0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00],
    [0x25, 0x88, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x26, 0x00, 0x00, 0x00],
  ];
  return [
    ...ascii('Exif\0\0'),
    ...[0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00],
    entries.length,
    0x00,
    ...entries.flat(),
    0x00,
    0x00,
    0x00,
    0x00,
    ...ascii('GPS 52.37N 4.89E'),
  ];
}

const SCAN = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56];

function jpeg(orientation: number): Uint8Array {
  return Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xe0, ascii('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    ...segment(0xe1, exif(orientation)),
    ...segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>Camera Model</x:xmpmeta>')),
    ...segment(0xed, ascii('Photoshop 3.0\0Byline Someone')),
    ...segment(0xe2, ascii('ICC_PROFILE\0\x01\x01colour')),
    ...segment(0xe2, ascii('MPF\0index')),
    ...segment(0xe3, ascii('Kodak Meta Camera Serial')),
    ...segment(0xeb, ascii('HDR gain map Camera Serial')),
    ...segment(0xee, ascii('Adobe\0\x64\0\0\0\0\x01')),
    ...segment(0xef, ascii('Owner Name')),
    ...segment(0xfe, ascii('A comment')),
    ...segment(0xdb, [0x00, ...Array.from({ length: 8 }, (_, i) => i + 1)]),
    ...segment(0xc0, [0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]),
    ...segment(0xda, [0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    ...SCAN,
    0xff,
    0xd9,
    // A second picture appended after the first, with its own Exif.
    0xff,
    0xd8,
    ...segment(0xe1, exif(1)),
    0xff,
    0xd9,
  ]);
}

const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);

describe('photo metadata', () => {
  it('takes a JPEG’s Exif, XMP, IPTC, comment and appended pictures out, keeping its pixels and colour', () => {
    const clean = stripPhotoMetadata(jpeg(6));
    const t = text(clean);
    for (const gone of ['GPS', 'xmpmeta', 'Byline', 'A comment', 'MPF', 'Serial', 'Owner'])
      expect(t).not.toContain(gone);
    for (const kept of ['JFIF', 'ICC_PROFILE', 'Adobe']) expect(t).toContain(kept);
    expect(t).toContain(text(Uint8Array.from(SCAN)));
    expect([...clean.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...clean.slice(-2)]).toEqual([0xff, 0xd9]);
  });

  it('takes a JFXX thumbnail out, with the metadata inside it', () => {
    const base = jpeg(1);
    const thumbnail = [0xff, 0xd8, ...segment(0xe1, ascii('Exif\0\0Thumb GPS 52.37N')), 0xff, 0xd9];
    // After the JFIF segment (2 + 18 bytes), a JFXX extension holding a JPEG thumbnail (code 0x10).
    const withThumbnail = Uint8Array.from([
      ...base.slice(0, 20),
      ...segment(0xe0, [...ascii('JFXX\0'), 0x10, ...thumbnail]),
      ...base.slice(20),
    ]);
    const t = text(stripPhotoMetadata(withThumbnail));
    expect(t).not.toContain('JFXX');
    expect(t).not.toContain('Thumb');
    expect(t).toContain('JFIF');
  });

  it('keeps a sideways photo’s orientation as the only Exif, and none for an upright one', () => {
    const sideways = text(stripPhotoMetadata(jpeg(6)));
    expect(sideways.split('Exif').length - 1).toBe(1);
    // Big-endian orientation entry: tag 0x0112, SHORT, one value, 6.
    expect(sideways).toContain(text(Uint8Array.from([0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0x00, 0x06])));
    expect(text(stripPhotoMetadata(jpeg(1)))).not.toContain('Exif');
  });

  it('takes a PNG’s Exif, text and time chunks out', () => {
    const chunk = (type: string, data: number[]) => [
      0,
      0,
      0,
      data.length,
      ...ascii(type),
      ...data,
      0,
      0,
      0,
      0,
    ];
    const png = Uint8Array.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
      ...chunk('tEXt', ascii('Author\0Someone')),
      ...chunk('eXIf', ascii('MM\0*GPS')),
      ...chunk('tIME', [7, 234, 12, 3, 10, 0, 0]),
      // Content credentials nobody listed, carrying an Exif record with a place: only listed chunks stay.
      ...chunk('caBX', ascii('c2pa Exif GPS 52.37')),
      ...chunk('sRGB', [0]),
      ...chunk('IDAT', [1, 2, 3]),
      ...chunk('IEND', []),
    ]);
    const t = text(stripPhotoMetadata(png));
    for (const gone of ['tEXt', 'Someone', 'eXIf', 'GPS', 'tIME', 'caBX', 'c2pa'])
      expect(t).not.toContain(gone);
    for (const kept of ['IHDR', 'sRGB', 'IDAT', 'IEND']) expect(t).toContain(kept);
  });

  it('leaves other files and broken pictures as they are', () => {
    const pdf = Uint8Array.from(ascii('%PDF-1.7 Exif'));
    expect(stripPhotoMetadata(pdf)).toBe(pdf);
    const broken = Uint8Array.from([0xff, 0xd8, 0x00, 0x01]);
    expect(stripPhotoMetadata(broken)).toBe(broken);
  });

  it('tells which files may be a receipt', () => {
    expect(financePhotoType('IMG_0001.HEIC', '')).toBe('heic');
    expect(financePhotoType('bon.jpeg', '')).toBe('jpeg');
    expect(financePhotoType('scan', 'image/png')).toBe('png');
    expect(financePhotoType('bon.webp', '')).toBe('webp');
    expect(receiptFileAllowed('bon.jpg', 'image/jpeg')).toBe(true);
    expect(receiptFileAllowed('bon.pdf', 'application/pdf')).toBe(true);
    // Drawn again as JPEG when sent, or refused then.
    expect(receiptFileAllowed('IMG_0001.heic', 'image/heic')).toBe(true);
    expect(receiptFileAllowed('bon', '')).toBe(true);
    expect(receiptFileAllowed('notes.txt', 'text/plain')).toBe(false);
  });
});

describe('a payment’s missing invoice', () => {
  it('takes an e-invoice as well as a PDF or a photo, as the Add menu does', () => {
    expect(receiptFileAllowed('factuur.xml', 'application/xml')).toBe(false);
    expect(invoiceFileAllowed('factuur.xml', 'application/xml')).toBe(true);
    expect(invoiceFileAllowed('UBL-2026-114.XML', '')).toBe(true);
    expect(invoiceFileAllowed('factuur.xml', 'text/xml')).toBe(true);
    expect(invoiceFileAllowed('factuur.pdf', 'application/pdf')).toBe(true);
    expect(invoiceFileAllowed('bon.jpg', 'image/jpeg')).toBe(true);
    expect(invoiceFileAllowed('notes.txt', 'text/plain')).toBe(false);
  });
});

/** A WebP: a VP8X header saying it has Exif and XMP, the picture, and both metadata chunks. */
function webp(): Uint8Array {
  const chunk = (type: string, data: number[]) => [
    ...ascii(type),
    data.length & 0xff,
    (data.length >> 8) & 0xff,
    0,
    0,
    ...data,
    ...(data.length % 2 ? [0] : []),
  ];
  const body = [
    ...ascii('WEBP'),
    ...chunk('VP8X', [0x08 | 0x04 | 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...chunk('VP8L', [0x2f, 1, 2, 3, 4]),
    ...chunk('EXIF', exif(6).slice(6)),
    ...chunk('XMP ', ascii('<x:xmpmeta>Camera Model</x:xmpmeta>')),
    // Content credentials nobody listed: they go too.
    ...chunk('C2PA', ascii('Exif GPS 52.37')),
  ];
  const size = body.length;
  return Uint8Array.from([...ascii('RIFF'), size & 0xff, (size >> 8) & 0xff, 0, 0, ...body]);
}

/** The first bytes of an ISO media file naming `major` and `compatible` brands. */
const ftyp = (major: string, ...compatible: string[]) => {
  const size = 16 + compatible.length * 4;
  return Uint8Array.from([
    0,
    0,
    0,
    size,
    ...ascii('ftyp'),
    ...ascii(major),
    0,
    0,
    0,
    0,
    ...compatible.flatMap(ascii),
  ]);
};

const named = (bytes: Uint8Array, name: string, type = '') =>
  Object.assign(new Blob([bytes as BlobPart], { type }), { name });

describe('every picture by its contents', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tells a picture by its first bytes, AVIF apart from HEIC', () => {
    expect(sniffPhoto(jpeg(1))).toBe('jpeg');
    expect(sniffPhoto(webp())).toBe('webp');
    expect(sniffPhoto(ftyp('heic', 'mif1', 'heic'))).toBe('heic');
    expect(sniffPhoto(ftyp('mif1', 'mif1', 'heic'))).toBe('heic');
    expect(sniffPhoto(ftyp('avif', 'mif1', 'miaf'))).toBe('avif');
    expect(sniffPhoto(ftyp('mif1', 'avif', 'mif1'))).toBe('avif');
    expect(sniffPhoto(ftyp('isom', 'mp41'))).toBeNull();
    expect(sniffPhoto(Uint8Array.from(ascii('%PDF-1.7')))).toBeNull();
  });

  it('takes a WebP’s Exif and XMP out and says so in its header', () => {
    const clean = stripPhotoMetadata(webp());
    const t = text(clean);
    for (const gone of ['EXIF', 'GPS', 'XMP', 'xmpmeta', 'C2PA']) expect(t).not.toContain(gone);
    expect(t).toContain('VP8L');
    expect((clean[20] ?? 0) & 0x0c).toBe(0);
    expect((clean[20] ?? 0) & 0x10).toBe(0x10);
    const riffSize = (clean[4] ?? 0) | ((clean[5] ?? 0) << 8) | ((clean[6] ?? 0) << 16);
    expect(riffSize).toBe(clean.length - 8);
  });

  it('sends a photo cleaned, named by what it is when its name doesn’t say, and a PDF untouched', async () => {
    const source = await financeFileSource(named(jpeg(6), 'scan'));
    expect(source).toMatchObject({ name: 'scan.jpg', type: 'image/jpeg' });
    expect(text(await source.read(0, source.size))).not.toContain('GPS');
    const sent = await financeFileSource(named(webp(), 'bon.webp', 'image/webp'));
    expect(sent.name).toBe('bon.webp');
    expect(text(await sent.read(0, sent.size))).not.toContain('xmpmeta');
    // A PDF goes untouched.
    expect(
      (await financeFileSource(named(Uint8Array.from(ascii('%PDF-1.7')), 'bon.pdf', 'application/pdf'))).size,
    ).toBe(8);
  });

  it('draws any other picture again as JPEG, and refuses one it can’t draw', async () => {
    const heic = named(Uint8Array.from([...ftyp('heic', 'mif1'), ...ascii('GPS 52.37N')]), 'IMG_0001.HEIC');
    const drawn = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const source = await financeFileSource(heic, async () => new Blob([drawn], { type: 'image/jpeg' }));
    expect(source).toMatchObject({ name: 'IMG_0001.jpg', type: 'image/jpeg', size: drawn.length });
    const refused = await financeFileSource(heic, async () => null).catch((error: unknown) => error);
    expect(financeRefusal(refused)?.code).toBe('unsupported_photo');
    // Named as a photo, but its contents aren't one this side can read: not sent as it is.
    const odd = await financeFileSource(named(Uint8Array.from([1, 2, 3]), 'bon.jpg', 'image/jpeg')).catch(
      (error: unknown) => error,
    );
    expect(financeRefusal(odd)?.code).toBe('unsupported_photo');
  });

  it('sends a tall screenshot larger than a model is given at its full size, only cleaned', async () => {
    // Over the 3.75 MB an AI model is given and taller than a model's 8000 px: the box makes the model's copy.
    const height = 9000;
    const pixels = new Uint8Array(4_000_000);
    const be = (n: number) => [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    const chunk = (type: string, data: ArrayLike<number>) => [
      ...be(data.length),
      ...ascii(type),
      ...Array.from(data),
      0,
      0,
      0,
      0,
    ];
    const head = [
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...chunk('IHDR', [...be(1200), ...be(height), 8, 2, 0, 0, 0]),
      ...chunk('tEXt', ascii('Author\0Someone')),
    ];
    const idat = [...be(pixels.length), ...ascii('IDAT')];
    const tail = [0, 0, 0, 0, ...chunk('IEND', [])];
    const shot = new Blob([Uint8Array.from(head), Uint8Array.from(idat), pixels, Uint8Array.from(tail)], {
      type: 'image/png',
    });
    // A browser that could scale it: nothing is drawn all the same.
    let redrawn = 0;
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1200, height, close: () => {} }));
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          redrawn++;
          return { fillRect: () => {}, drawImage: () => {} };
        }
        async convertToBlob() {
          return new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
        }
      },
    );
    const source = await financeFileSource(Object.assign(shot, { name: 'screenshot.png' }), async () => {
      redrawn++;
      return null;
    });
    const sent = await source.read(0, source.size);
    expect([source.name, source.type, redrawn]).toEqual(['screenshot.png', 'image/png', 0]);
    expect(source.size).toBe(shot.size - chunk('tEXt', ascii('Author\0Someone')).length);
    expect(text(sent.subarray(0, 64))).not.toContain('Someone');
    expect(new DataView(sent.buffer, sent.byteOffset).getUint32(20)).toBe(height);
  });
});
