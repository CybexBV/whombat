import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { compressedSiblings, compressible, precompressFile } from '../../precompress';

describe('pre-compressed assets', () => {
  it('compresses text files under assets/ and index.html from 1 KiB, never fonts, images or other root files', () => {
    expect(compressible('assets/index-abc.js', 4096)).toBe(true);
    expect(compressible('assets/index-abc.css', 4096)).toBe(true);
    expect(compressible('assets/pdf.worker.min-abc.mjs', 4096)).toBe(true);
    expect(compressible('assets/logo-abc.svg', 4096)).toBe(true);
    expect(compressible('index.html', 4096)).toBe(true);
    expect(compressible('assets/index-abc.js', 1023)).toBe(false);
    expect(compressible('index.html', 1023)).toBe(false);
    expect(compressible('assets/font-abc.woff2', 40_000)).toBe(false);
    expect(compressible('assets/icon-abc.png', 40_000)).toBe(false);
    expect(compressible('sw.js', 4096)).toBe(false);
  });

  it('writes deterministic .br output that decompresses to the original', async () => {
    const text = 'export const x = "whombat";\n'.repeat(200);
    const data = Buffer.from(text);
    const first = await compressedSiblings('assets/a.js', data);
    expect(first.map((s) => s.fileName)).toEqual(['assets/a.js.br']);
    expect(brotliDecompressSync(first[0]?.data ?? Buffer.alloc(0)).toString()).toBe(text);
    const second = await compressedSiblings('assets/a.js', data);
    expect(second.map((s) => Buffer.from(s.data).toString('hex'))).toEqual(
      first.map((s) => Buffer.from(s.data).toString('hex')),
    );
  });

  it('keeps no sibling that saves less than a tenth', async () => {
    const noise = crypto.getRandomValues(new Uint8Array(4096));
    expect(await compressedSiblings('assets/noise.js', noise)).toEqual([]);
  });

  it('stores compressible assets/ files .br-only while keeping index.html and root files uncompressed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-precompress-'));
    try {
      mkdirSync(join(dir, 'assets'));
      const js = 'export const msg = "whombat";\n'.repeat(200);
      const html = `<!doctype html><html><body>${'<p>hello</p>'.repeat(150)}</body></html>`;
      const version = '{"version":"1.0.0"}\n';
      const tiny = 'export const a = 1;\n';
      writeFileSync(join(dir, 'assets/app-1234.js'), js);
      writeFileSync(join(dir, 'assets/tiny-1234.js'), tiny);
      writeFileSync(join(dir, 'index.html'), html);
      writeFileSync(join(dir, 'version.json'), version);

      await Promise.all([
        precompressFile(dir, 'assets/app-1234.js'),
        precompressFile(dir, 'assets/tiny-1234.js'),
        precompressFile(dir, 'index.html'),
        precompressFile(dir, 'version.json'),
      ]);

      expect(existsSync(join(dir, 'assets/app-1234.js'))).toBe(false);
      expect(existsSync(join(dir, 'assets/app-1234.js.gz'))).toBe(false);
      expect(existsSync(join(dir, 'assets/app-1234.js.br'))).toBe(true);
      expect(brotliDecompressSync(readFileSync(join(dir, 'assets/app-1234.js.br'))).toString()).toBe(js);

      expect(existsSync(join(dir, 'assets/tiny-1234.js'))).toBe(true);
      expect(existsSync(join(dir, 'assets/tiny-1234.js.br'))).toBe(false);

      expect(existsSync(join(dir, 'index.html'))).toBe(true);
      expect(existsSync(join(dir, 'index.html.br'))).toBe(true);
      expect(existsSync(join(dir, 'index.html.gz'))).toBe(false);

      expect(existsSync(join(dir, 'version.json'))).toBe(true);
      expect(existsSync(join(dir, 'version.json.br'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
