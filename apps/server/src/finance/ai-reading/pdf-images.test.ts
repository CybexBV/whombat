import { deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { extractPdfImages, PDF_AI_MAX_IMAGES } from './pdf-images';

/** Minimal JPEG header + EOI marker for test payloads. */
const FAKE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00, 0xff, 0xd9,
]);

function pdfWithObjects(objects: Buffer[]): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  objects.forEach((obj, i) => {
    parts.push(Buffer.from(`${i + 1} 0 obj\n`), obj, Buffer.from('\nendobj\n'));
  });
  parts.push(Buffer.from('%%EOF\n'));
  return Buffer.concat(parts);
}

function jpegXObject(width: number, height: number, data: Buffer = FAKE_JPEG): Buffer {
  return Buffer.concat([
    Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.byteLength} >>\nstream\n`,
    ),
    data,
    Buffer.from('\nendstream'),
  ]);
}

describe('extractPdfImages', () => {
  it('extracts embedded JPEG scan images verbatim', () => {
    const pdf = pdfWithObjects([jpegXObject(800, 1200)]);
    const images = extractPdfImages(pdf);
    expect(images).toHaveLength(1);
    expect(images[0]?.mediaType).toBe('image/jpeg');
    expect(images[0]?.ext).toBe('jpg');
    expect(images[0]?.bytes.equals(FAKE_JPEG)).toBe(true);
  });

  it('decodes FlateDecode RGB raster images into valid PNGs', () => {
    const width = 16;
    const height = 12;
    const rawPixels = Buffer.alloc(width * height * 3, 0x80);
    const compressed = deflateSync(rawPixels);
    const obj = Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
      ),
      compressed,
      Buffer.from('\nendstream'),
    ]);
    const images = extractPdfImages(pdfWithObjects([obj]));
    expect(images).toHaveLength(1);
    expect(images[0]?.mediaType).toBe('image/png');
    const decoded = PNG.sync.read(images[0]?.bytes as Buffer);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(decoded.data[0]).toBe(0x80);
  });

  it('skips tiny spacer images and enforces the max image cap', () => {
    const objs = [
      jpegXObject(2, 2), // too small — skipped
      ...Array.from({ length: PDF_AI_MAX_IMAGES + 3 }, () => jpegXObject(600, 800)),
    ];
    const images = extractPdfImages(pdfWithObjects(objs));
    expect(images).toHaveLength(PDF_AI_MAX_IMAGES);
    expect(images.map((i) => i.index)).toEqual([1, 2, 3, 4]);
  });

  it('returns empty for non-image or truncated PDFs', () => {
    expect(extractPdfImages(Buffer.from('%PDF-1.4\nhello\n%%EOF'))).toEqual([]);
    expect(extractPdfImages(Buffer.from('short'))).toEqual([]);
  });
});
