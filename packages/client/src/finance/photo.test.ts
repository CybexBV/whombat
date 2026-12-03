import { describe, expect, it } from 'vitest';
import { financeFileSource, financePhotoType, receiptFileAllowed, stripPhotoMetadata } from './photo';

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
    for (const gone of ['GPS', 'xmpmeta', 'Byline', 'A comment', 'MPF']) expect(t).not.toContain(gone);
    expect(t).toContain('JFIF');
    expect(t).toContain('ICC_PROFILE');
    expect(t).toContain(text(Uint8Array.from(SCAN)));
    expect([...clean.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...clean.slice(-2)]).toEqual([0xff, 0xd9]);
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
      ...chunk('IDAT', [1, 2, 3]),
      ...chunk('IEND', []),
    ]);
    const t = text(stripPhotoMetadata(png));
    for (const gone of ['tEXt', 'Someone', 'eXIf', 'GPS', 'tIME']) expect(t).not.toContain(gone);
    for (const kept of ['IHDR', 'IDAT', 'IEND']) expect(t).toContain(kept);
  });

  it('leaves other files and broken pictures as they are', () => {
    const pdf = Uint8Array.from(ascii('%PDF-1.7 Exif'));
    expect(stripPhotoMetadata(pdf)).toBe(pdf);
    const broken = Uint8Array.from([0xff, 0xd8, 0x00, 0x01]);
    expect(stripPhotoMetadata(broken)).toBe(broken);
  });

  it('sends a photo cleaned and a PDF untouched', async () => {
    const photo = Object.assign(new Blob([jpeg(6) as BlobPart], { type: 'image/jpeg' }), { name: 'bon.jpg' });
    const source = await financeFileSource(photo);
    expect(source.name).toBe('bon.jpg');
    expect(text(await source.read(0, source.size))).not.toContain('GPS');
    const pdf = Object.assign(new Blob([Uint8Array.from(ascii('%PDF-1.7'))], { type: 'application/pdf' }), {
      name: 'bon.pdf',
    });
    expect((await financeFileSource(pdf)).size).toBe(8);
  });

  it('tells which files may be a receipt', () => {
    expect(financePhotoType('IMG_0001.HEIC', '')).toBe('heic');
    expect(financePhotoType('bon.jpeg', '')).toBe('jpeg');
    expect(financePhotoType('scan', 'image/png')).toBe('png');
    expect(receiptFileAllowed('bon.jpg', 'image/jpeg')).toBe(true);
    expect(receiptFileAllowed('bon.pdf', 'application/pdf')).toBe(true);
    expect(receiptFileAllowed('IMG_0001.heic', 'image/heic')).toBe(false);
    expect(receiptFileAllowed('notes.txt', 'text/plain')).toBe(false);
  });
});
