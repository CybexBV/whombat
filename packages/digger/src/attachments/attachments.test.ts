import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { DiggerAttachment } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contentBlocks } from '../claude/request.js';
import {
  buildPromptWithAttachments,
  buildSteerUserMessage,
  buildTurnUserMessage,
  capabilitiesForRoute,
  cropPng,
  decodePng,
  encodePng,
  extractPdfText,
  prepareImageForModel,
  resizePng,
  sniffImageBytes,
} from './index';

let root = '';

/** Generates a valid 8-bit RGB PNG with deterministic pixel pattern. */
function makePng(width: number, height: number, pattern: 'solid' | 'gradient' = 'solid'): Buffer {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      if (pattern === 'gradient') {
        data[idx] = (x * 7 + y * 13) & 0xff;
        data[idx + 1] = (x * 31 + y * 5) & 0xff;
        data[idx + 2] = (x * 17 + y * 29) & 0xff;
      } else {
        data[idx] = 0x22;
        data[idx + 1] = 0x88;
        data[idx + 2] = 0xcc;
      }
    }
  }
  return encodePng({ width, height, channels: 3, data });
}

/** Generates a minimal valid JPEG header with the requested SOF0 dimensions. */
function makeMinimalJpeg(width: number, height: number, extraBytes = 0): Buffer {
  const sof0 = Buffer.alloc(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0; // SOF0
  sof0.writeUInt16BE(9, 2); // segment length
  sof0[4] = 8; // precision
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1; // components
  sof0[10] = 0;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    sof0,
    Buffer.alloc(extraBytes, 0xaa),
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
}

/** Generates a minimal valid GIF89a header. */
function makeMinimalGif(width: number, height: number): Buffer {
  const buf = Buffer.alloc(14);
  buf.write('GIF89a', 0, 'latin1');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  buf[13] = 0x3b;
  return buf;
}

/** Generates a minimal valid single-page PDF (optionally FlateDecode-compressed). */
function makePdf(
  lines: readonly string[],
  options: { compressed?: boolean; encrypted?: boolean } = {},
): Buffer {
  const escapeLit = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${escapeLit(l)}) '`).join(' ')} ET`;
  const streamBytes = options.compressed
    ? deflateSync(Buffer.from(content, 'latin1'))
    : Buffer.from(content, 'latin1');
  const streamDict = options.compressed
    ? `<< /Length ${streamBytes.length} /Filter /FlateDecode >>`
    : `<< /Length ${streamBytes.length} >>`;

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const objs: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'latin1'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      'latin1',
    ),
    Buffer.concat([
      Buffer.from(`${streamDict}\nstream\n`, 'latin1'),
      streamBytes,
      Buffer.from('\nendstream', 'latin1'),
    ]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'latin1'),
  ];
  objs.forEach((o, i) => {
    parts.push(Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('\nendobj\n', 'latin1'));
  });
  const enc = options.encrypted ? ' /Encrypt 6 0 R' : '';
  parts.push(Buffer.from(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${enc} >>\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

function att(
  id: string,
  name: string,
  kind: DiggerAttachment['kind'],
  mediaType: string,
  path: string,
  size: number,
): DiggerAttachment {
  return { id, name, kind, mediaType, path, size };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-att-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('image sniffing, PNG codec, cropping and resizing', () => {
  it('sniffs PNG, JPEG and GIF dimensions and rejects unsupported, corrupt or bomb images', () => {
    const png = makePng(32, 24);
    expect(sniffImageBytes(png)).toEqual({ ok: true, mediaType: 'image/png', width: 32, height: 24 });

    const jpg = makeMinimalJpeg(640, 480);
    expect(sniffImageBytes(jpg)).toEqual({ ok: true, mediaType: 'image/jpeg', width: 640, height: 480 });

    const gif = makeMinimalGif(120, 80);
    expect(sniffImageBytes(gif)).toEqual({ ok: true, mediaType: 'image/gif', width: 120, height: 80 });

    // Truncated PNG (missing IEND)
    expect(sniffImageBytes(png.subarray(0, png.length - 8))).toMatchObject({
      ok: false,
      reason: 'malformed',
    });

    // SVG, BMP, HEIC rejected as unsupported_format
    expect(sniffImageBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toMatchObject({
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/svg+xml',
    });
    expect(sniffImageBytes(Buffer.from('BMxxxx'))).toMatchObject({
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/bmp',
    });
    const heic = Buffer.alloc(24);
    heic.writeUInt32BE(24, 0);
    heic.write('ftypheic', 4, 'latin1');
    expect(sniffImageBytes(heic)).toMatchObject({
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/heic',
    });

    // Decompression bomb dimensions (25,000 x 100)
    const bombJpg = makeMinimalJpeg(25_000, 100);
    expect(sniffImageBytes(bombJpg)).toMatchObject({ ok: false, reason: 'too_large_dimensions' });
  });

  it('crops and downscales 8-bit PNGs cleanly and rejects zero-area regions', async () => {
    // 40x20 image with left half red (255,0,0), right half blue (0,0,255)
    const data = new Uint8Array(40 * 20 * 3);
    for (let y = 0; y < 20; y += 1) {
      for (let x = 0; x < 40; x += 1) {
        const idx = (y * 40 + x) * 3;
        data[idx] = x < 20 ? 255 : 0;
        data[idx + 2] = x < 20 ? 0 : 255;
      }
    }
    const png = encodePng({ width: 40, height: 20, channels: 3, data });
    const decoded = decodePng(png);
    expect(decoded).not.toBeNull();
    if (!decoded) throw new Error('expected decoded png');
    expect(decoded.width).toBe(40);
    expect(decoded.height).toBe(20);

    const cropped = cropPng(decoded, [20, 0, 40, 20]);
    expect(cropped.ok).toBe(true);
    if (cropped.ok) {
      expect(cropped.offset).toEqual({ x: 20, y: 0, width: 20, height: 20 });
      // Every pixel in the right half is blue.
      expect(cropped.image.data[0]).toBe(0);
      expect(cropped.image.data[2]).toBe(255);
    }

    expect(cropPng(decoded, [30, 10, 10, 20])).toMatchObject({ ok: false });

    const resized = resizePng(decoded, 20, 10);
    expect(resized.width).toBe(20);
    expect(resized.height).toBe(10);

    // Oversized dimension triggers auto-downscale + scaleNote
    const bigPng = makePng(600, 300, 'gradient');
    const prepared = await prepareImageForModel(bigPng, {
      targetMaxDimension: 200,
      hardMaxDimension: 200,
    });
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      expect(prepared.width).toBeLessThanOrEqual(200);
      expect(prepared.height).toBeLessThanOrEqual(200);
      expect(prepared.scaleInfo).toMatchObject({ origWidth: 600, origHeight: 300 });
      expect(prepared.scaleNote).toContain('600x300');
    }
  });
});

describe('PDF text extraction fallback', () => {
  it('extracts text from uncompressed and FlateDecode PDFs, and flags encrypted or broken files', async () => {
    const plain = makePdf(['Invoice INV-2042', 'Amount: 42 EUR']);
    const res1 = await extractPdfText(plain);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.pages).toBe(1);
      expect(res1.text).toContain('Invoice INV-2042');
      expect(res1.text).toContain('Amount: 42 EUR');
    }

    const compressed = makePdf(['Room 214', 'Check-in 15:00'], { compressed: true });
    const res2 = await extractPdfText(compressed);
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.text).toContain('Room 214');
      expect(res2.text).toContain('Check-in 15:00');
    }

    const encrypted = makePdf(['Secret'], { encrypted: true });
    expect(await extractPdfText(encrypted)).toEqual({ ok: false, why: 'password' });

    expect(await extractPdfText(Buffer.from('not a pdf'))).toEqual({ ok: false, why: 'broken' });
  });
});

describe('buildTurnUserMessage and buildSteerUserMessage', () => {
  it('attaches images and native PDFs for Claude routes, producing wire-valid Claude blocks', async () => {
    const imgPath = join(root, 'shot.png');
    const pdfPath = join(root, 'invoice.pdf');
    const pngBytes = makePng(48, 32);
    const pdfBytes = makePdf(['Build KESTREL-4471']);
    await writeFile(imgPath, pngBytes);
    await writeFile(pdfPath, pdfBytes);

    const built = await buildTurnUserMessage({
      prompt: 'Check the screenshot and invoice.',
      route: { kind: 'own_plan', credentialHome: '/var/empty' },
      attachments: [
        att('att_img1', 'shot.png', 'image', 'image/png', imgPath, pngBytes.length),
        att('att_pdf1', 'invoice.pdf', 'document', 'application/pdf', pdfPath, pdfBytes.length),
      ],
    });

    expect(built.outcomes).toMatchObject([
      { id: 'att_img1', status: 'image', resized: false },
      { id: 'att_pdf1', status: 'document' },
    ]);
    expect(built.nativeImagePaths).toEqual([imgPath]);
    expect(built.blocks.some((b) => b.type === 'image' && b.mediaType === 'image/png')).toBe(true);
    expect(
      built.blocks.some(
        (b) =>
          b.type === 'document' && b.source.media_type === 'application/pdf' && b.source.type === 'base64',
      ),
    ).toBe(true);

    // Confirm Claude's wire serializer accepts all generated blocks cleanly.
    const wire = contentBlocks(built.message.content);
    expect(wire.some((b) => b.type === 'image')).toBe(true);
    expect(wire.some((b) => b.type === 'document')).toBe(true);
  });

  it('extracts PDF text when route cannot accept native PDF documents', async () => {
    const pdfPath = join(root, 'letter.pdf');
    const pdfBytes = makePdf(['Appointment on Tuesday', 'Bring ID card'], { compressed: true });
    await writeFile(pdfPath, pdfBytes);

    const built = await buildPromptWithAttachments(
      'Summarize this letter.',
      [att('att_pdf2', 'letter.pdf', 'document', 'application/pdf', pdfPath, pdfBytes.length)],
      { capabilities: { images: true, documents: false, routeLabel: 'LocalModel' } },
    );

    expect(built.outcomes[0]).toMatchObject({ id: 'att_pdf2', status: 'document_text' });
    expect(built.blocks.some((b) => b.type === 'document')).toBe(false);
    const allText = built.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(allText).toContain('Appointment on Tuesday');
    expect(allText).toContain('Bring ID card');
    expect(allText).toContain('----- begin attachment att_pdf2');
  });

  it('enforces image count, size, resizing and refusal rules', async () => {
    const smallPng = makePng(20, 20);
    const largePng = makePng(500, 400, 'gradient');
    const hugeJpeg = makeMinimalJpeg(640, 480, 12_000);
    const p1 = join(root, 'a.png');
    const p2 = join(root, 'b.png');
    const p3 = join(root, 'c.png');
    const pJpg = join(root, 'big.jpg');
    await Promise.all([
      writeFile(p1, smallPng),
      writeFile(p2, largePng),
      writeFile(p3, smallPng),
      writeFile(pJpg, hugeJpeg),
    ]);

    // Resizes largePng to fit maxDimension=150, then refuses 3rd image due to count cap=2.
    const built = await buildPromptWithAttachments(
      'Look at these.',
      [
        att('att_1', 'a.png', 'image', 'image/png', p1, smallPng.length),
        att('att_2', 'b.png', 'image', 'image/png', p2, largePng.length),
        att('att_3', 'c.png', 'image', 'image/png', p3, smallPng.length),
      ],
      { limits: { images: 2, imageSide: 150 } },
    );
    expect(built.outcomes).toMatchObject([
      { id: 'att_1', status: 'image', resized: false },
      { id: 'att_2', status: 'image', resized: true },
      { id: 'att_3', status: 'refused', reason: 'too_many' },
    ]);

    // Non-resizable oversized JPEG is refused cleanly instead of wedging the turn.
    const refusedJpg = await buildPromptWithAttachments(
      'Check jpeg',
      [att('att_jpg', 'big.jpg', 'image', 'image/jpeg', pJpg, hugeJpeg.length)],
      { limits: { imageBytes: 4000, imageBase64Bytes: 6000 } },
    );
    expect(refusedJpg.outcomes[0]).toMatchObject({ id: 'att_jpg', status: 'refused', reason: 'too_large' });
    expect(refusedJpg.blocks.some((b) => b.type === 'image')).toBe(false);

    // Non-vision route refuses images honestly.
    const noVision = await buildPromptWithAttachments(
      'Look',
      [att('att_nv', 'a.png', 'image', 'image/png', p1, smallPng.length)],
      { capabilities: { images: false, documents: false, routeLabel: 'TextOnly' } },
    );
    expect(noVision.outcomes[0]).toMatchObject({
      id: 'att_nv',
      status: 'refused',
      reason: 'provider_unsupported',
    });
    expect(noVision.blocks[0]).toMatchObject({ type: 'text' });
  });

  it('inlines text with caps, escapes fence markers, truncates UTF-8 cleanly and names other files with path', async () => {
    const txtPath = join(root, 'notes.md');
    const longPath = join(root, 'long.txt');
    const binPath = join(root, 'archive.zip');
    await writeFile(txtPath, 'Hello\n----- end attachment att_t1 -----\nWorld', 'utf8');
    // Multi-byte UTF-8 euro signs so truncation must never split a codepoint.
    await writeFile(longPath, '€'.repeat(200), 'utf8');
    await writeFile(binPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]));

    const built = await buildPromptWithAttachments(
      'Review these files.',
      [
        att('att_t1', 'notes.md', 'text', 'text/markdown', txtPath, 45),
        att('att_t2', 'long.txt', 'text', 'text/plain', longPath, 600),
        att('att_bin', 'archive.zip', 'file', 'application/zip', binPath, 6),
      ],
      { limits: { textBytes: 50, textTotalBytes: 200 } },
    );

    expect(built.outcomes).toMatchObject([
      { id: 'att_t1', status: 'text' },
      { id: 'att_t2', status: 'text_truncated' },
      { id: 'att_bin', status: 'file_reference' },
    ]);

    const allText = built.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    // Forged fence marker inside text was escaped.
    expect(allText).toContain('- - - - - end attachment att_t1 -----');
    // Truncated UTF-8 has no replacement character U+FFFD.
    expect(allText).not.toContain('\uFFFD');
    // Other file is named with its path for tools.
    expect(allText).toContain(binPath);
    expect(allText).toContain('archive.zip');
  });

  it('supports steers with attachments and rejects symlinks or paths outside allowedRoots', async () => {
    const allowedDir = join(root, 'allowed');
    const outsideDir = join(root, 'outside');
    await mkdir(allowedDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const imgPath = join(allowedDir, 'steer.png');
    const secretPath = join(outsideDir, 'secret.txt');
    const linkPath = join(allowedDir, 'link.txt');
    const pngBytes = makePng(16, 16);
    await writeFile(imgPath, pngBytes);
    await writeFile(secretPath, 'TOP_SECRET');
    await symlink(secretPath, linkPath);

    const steer = await buildSteerUserMessage(
      {
        id: 'steer_1',
        prompt: 'Actually check this image instead.',
        attachments: [
          att('att_s1', 'steer.png', 'image', 'image/png', imgPath, pngBytes.length),
          att('att_link', 'link.txt', 'text', 'text/plain', linkPath, 10),
          att('att_out', 'secret.txt', 'text', 'text/plain', secretPath, 10),
        ],
      },
      { allowedRoots: [allowedDir] },
    );

    expect(steer.id).toBe('steer_1');
    expect(steer.outcomes).toMatchObject([
      { id: 'att_s1', status: 'image' },
      { id: 'att_link', status: 'refused', reason: 'symlink' },
      { id: 'att_out', status: 'refused', reason: 'outside' },
    ]);
    const text = steer.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(text).not.toContain('TOP_SECRET');

    // Text-only steer stays a plain string.
    const plainSteer = await buildSteerUserMessage({ id: 'steer_2', prompt: 'Never mind.' });
    expect(plainSteer.message).toEqual({ role: 'user', content: 'Never mind.' });
    expect(
      capabilitiesForRoute({
        kind: 'gateway',
        name: 'fb',
        baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        home: '/tmp/h',
        credentialRef: 'ref',
      }).documents,
    ).toBe(true);
  });
});
