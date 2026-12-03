import { deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { readScan, SCAN_BUDGETS } from './scan-read';
import { type ScanBudgets, scanPdf, unpredict } from './scan-worker';

/** A JPEG's first and last markers: enough for a picture that goes as it is. */
const jpeg = (fill: number) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, fill, fill]), Buffer.from([0xff, 0xd9])]);

type Obj = string | Buffer;

/** A PDF of numbered objects (from 1) with a trailer naming its catalog. */
function pdf(objects: Obj[], root = 1): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  objects.forEach((obj, i) => {
    parts.push(
      Buffer.from(`${i + 1} 0 obj\n`),
      Buffer.isBuffer(obj) ? obj : Buffer.from(obj),
      Buffer.from('\nendobj\n'),
    );
  });
  parts.push(Buffer.from(`trailer\n<< /Size ${objects.length + 1} /Root ${root} 0 R >>\n%%EOF\n`));
  return Buffer.concat(parts);
}

function stream(dict: string, data: Buffer, length: string | number = data.length): Buffer {
  return Buffer.concat([
    Buffer.from(`<< ${dict} /Length ${length} >>\nstream\n`),
    data,
    Buffer.from('\nendstream'),
  ]);
}

const jpegImage = (w: number, h: number, fill: number, length?: string) =>
  stream(
    `/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
    jpeg(fill),
    length,
  );

const BUDGETS: ScanBudgets = { ...SCAN_BUDGETS, minEdge: 300 };

describe('scanPdf', () => {
  it('finds the pages’ pictures in page order, following the page tree and its inherited resources', () => {
    // Objects: 1 catalog, 2 pages (kids in reverse object order), 3 page A (shows image 7), 4 page B (inherits image 6),
    // 5 resources of B's parent, 6 and 7 the pictures. Stream order is 6 then 7; page order is 7 then 6.
    const doc = pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 7 0 R >> >> >>',
      '<< /Type /Page /Parent 8 0 R >>',
      '<< /XObject << /Im2 6 0 R >> >>',
      jpegImage(1200, 1600, 0x22),
      jpegImage(1200, 1600, 0x11),
      '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Resources 5 0 R /Count 1 >>',
    ]);
    const found = scanPdf(doc, BUDGETS);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.pages).toBe(2);
    expect(found.covered).toBe(2);
    expect(found.images.map((i) => [i.page, i.bytes[6]])).toEqual([
      [1, 0x11],
      [2, 0x22],
    ]);
  });

  it('reads a /Length held in another object and nested dictionaries in the picture’s own', () => {
    const doc = pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Resources << /XObject << /Scan 4 0 R >> /ProcSet [/PDF /ImageC] >> >>',
      stream(
        '/Type /XObject /Subtype /Image /Width 1000 /Height 1400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Metadata << /Info << /Made (a scanner) >> >>',
        jpeg(0x33),
        '5 0 R',
      ),
      String(jpeg(0x33).length),
    ]);
    const found = scanPdf(doc, BUDGETS);
    expect(found.ok && found.images.map((i) => i.bytes.length)).toEqual([jpeg(0x33).length]);
  });

  it('undoes PNG predictors on a deflated picture, and leaves out one whose predictor doesn’t fit its rows', () => {
    const width = 320;
    const height = 310;
    // Each row: filter type 2 (“up”) with the first row a gradient and every row after it adding 1.
    const rows: number[] = [];
    for (let y = 0; y < height; y++) {
      rows.push(2);
      for (let x = 0; x < width; x++) rows.push(y === 0 ? x & 0xff : 1);
    }
    const data = deflateSync(Buffer.from(rows));
    const image = (columns: number) =>
      stream(
        `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 1 /BitsPerComponent 8 /Columns ${columns} >>`,
        data,
      );
    const doc = (columns: number) =>
      pdf([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Resources << /XObject << /Im 4 0 R >> >> >>',
        image(columns),
      ]);
    const found = scanPdf(doc(width), BUDGETS);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    const [pic] = found.images;
    expect(pic?.mediaType).toBe('image/png');
    const png = PNG.sync.read(Buffer.from(pic?.bytes ?? []));
    expect([png.width, png.height]).toEqual([width, height]);
    // Pixel (x=5, y=3) is 5 + 3 once the predictor is undone; garbled bytes would be 1.
    expect(png.data[(3 * width + 5) * 4]).toBe(8);
    const wrong = scanPdf(doc(width - 1), BUDGETS);
    expect(wrong.ok && wrong.images).toEqual([]);
  });

  it('leaves out a logo, says which pages have no picture, and keeps within its budgets', () => {
    const big = (fill: number) => jpegImage(1240, 1754, fill);
    const doc = pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
      // Page 1: a logo and the page's scan. Page 2: text only. Page 3: a picture far over the pixel budget.
      '<< /Type /Page /Resources << /XObject << /Logo 6 0 R /Scan 7 0 R >> >> /Contents 9 0 R >>',
      '<< /Type /Page /Resources << /Font << /F1 10 0 R >> >> /Contents 9 0 R >>',
      '<< /Type /Page /Resources << /XObject << /Huge 8 0 R >> >> >>',
      jpegImage(120, 60, 0x01),
      big(0x07),
      jpegImage(20_000, 20_000, 0x08),
      stream('', Buffer.from('BT /F1 12 Tf (Total 12.10) Tj ET')),
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]);
    const found = scanPdf(doc, BUDGETS);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.images.map((i) => [i.page, i.bytes[6]])).toEqual([[1, 0x07]]);
    expect([found.covered, found.pages]).toEqual([1, 3]);

    // At most `maxPages` pages and `maxImages` pictures.
    const many = pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${Array.from({ length: 20 }, (_, i) => `${i + 3} 0 R`).join(' ')}] /Count 20 >>`,
      ...Array.from(
        { length: 20 },
        (_, i) => `<< /Type /Page /Resources << /XObject << /Im ${i + 23} 0 R >> >> >>`,
      ),
      ...Array.from({ length: 20 }, (_, i) => big(i)),
    ]);
    const capped = scanPdf(many, { ...BUDGETS, maxPages: 5, maxImages: 3 });
    expect(capped.ok && [capped.pages, capped.covered, capped.images.map((i) => i.page)]).toEqual([
      20,
      3,
      [1, 2, 3],
    ]);
  });

  it('finds nothing in a PDF it can’t read, without throwing', () => {
    expect(scanPdf(Buffer.from('%PDF-1.4\nhello, this is not a document at all\n%%EOF'), BUDGETS)).toEqual({
      ok: true,
      pages: 0,
      images: [],
      covered: 0,
    });
    expect(scanPdf(Buffer.from('short'), BUDGETS)).toEqual({ ok: false, why: 'broken' });
  });
});

describe('unpredict', () => {
  it('refuses rows that don’t fit and an unknown filter type', () => {
    expect(unpredict(new Uint8Array([0, 1, 2, 0, 3]), 2, 1, 8)).toBeNull();
    expect(unpredict(new Uint8Array([9, 1, 2]), 2, 1, 8)).toBeNull();
    expect(Array.from(unpredict(new Uint8Array([1, 1, 2, 2, 1, 1]), 2, 1, 8) ?? [])).toEqual([1, 3, 2, 4]);
  });
});

describe('readScan', () => {
  it('reads an oversized scan in a worker of its own, within its budgets', async () => {
    // 30 deflated grey pages of 4000×4000 noise-free pixels: small on disk, 480 MB of pixels if all were decoded.
    const side = 4000;
    const pixels = deflateSync(Buffer.alloc(side * side, 0x80));
    const n = 30;
    const doc = pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(' ')}] /Count ${n} >>`,
      ...Array.from(
        { length: n },
        (_, i) => `<< /Type /Page /Resources << /XObject << /Im ${i + 3 + n} 0 R >> >> >>`,
      ),
      ...Array.from({ length: n }, () =>
        stream(
          `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
          pixels,
        ),
      ),
    ]);
    const found = await readScan(doc);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.pages).toBe(n);
    // 16 M pixels is within the pixel budget; the first `maxPages` pages are looked at, each one picture.
    expect(found.images.length).toBe(SCAN_BUDGETS.maxImages);
    expect(found.images.reduce((sum, i) => sum + i.bytes.length, 0)).toBeLessThanOrEqual(
      SCAN_BUDGETS.maxTotalBytes,
    );
  });

  it('gives up on a scan that takes too long', async () => {
    const doc = pdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Resources << /XObject << /Im 4 0 R >> >> >>',
      jpegImage(1000, 1000, 1),
    ]);
    expect(await readScan(doc, { timeoutMs: 1 })).toEqual({ ok: false, why: 'too_slow' });
  });
});
