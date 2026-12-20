/**
 * Pre-compresses compressible files of the box's web build with Brotli (quality 11) when that saves at least a tenth.
 *
 * - Hashed files under `assets/` are stored `.br`-only on disk (no `.gz` and no uncompressed duplicate); the box's
 *   static server serves `.br` directly when accepted and streams Brotli decompression otherwise.
 * - Root files such as `index.html` keep their uncompressed copy on disk alongside `.br` so startup checks and tools
 *   reading `index.html` directly continue to work.
 *
 * Same input, same bytes: release builds stay deterministic.
 */
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import type { Plugin } from 'vite';

const brotli = promisify(brotliCompress);

/** Text formats worth compressing (fonts and images are compressed already). */
export const COMPRESSIBLE = /\.(?:js|mjs|css|svg|json|html|txt|wasm|xml)$/i;
/** Below this a compressed copy saves less than a packet. */
export const MIN_BYTES = 1024;

/** Whether `fileName` (relative to the build's root) gets compressed. */
export function compressible(fileName: string, bytes: number): boolean {
  return (
    (fileName.startsWith('assets/') || fileName === 'index.html') &&
    COMPRESSIBLE.test(fileName) &&
    bytes >= MIN_BYTES
  );
}

/** The `.br` copy of `data` if it saves at least a tenth of the original size. */
export async function compressedSiblings(
  fileName: string,
  data: Uint8Array,
): Promise<{ fileName: string; data: Uint8Array }[]> {
  const br = await brotli(data, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_SIZE_HINT]: data.byteLength,
    },
  });
  return br.byteLength <= data.byteLength * 0.9 ? [{ fileName: `${fileName}.br`, data: br }] : [];
}

/** Pre-compresses one emitted file on disk, keeping only `.br` for compressible hashed files under `assets/`. */
export async function precompressFile(dir: string, fileName: string): Promise<void> {
  const path = join(dir, fileName);
  const data = await readFile(path);
  if (!compressible(fileName, data.byteLength)) return;
  const siblings = await compressedSiblings(fileName, data);
  if (siblings.length === 0) return;
  for (const sibling of siblings) await writeFile(join(dir, sibling.fileName), sibling.data);
  if (fileName.startsWith('assets/')) await unlink(path);
}

export function precompress(): Plugin {
  return {
    name: 'whombat-precompress',
    apply: 'build',
    async writeBundle(options, bundle) {
      const dir = options.dir;
      if (!dir) return;
      await Promise.all(Object.keys(bundle).map((fileName) => precompressFile(dir, fileName)));
    },
  };
}
