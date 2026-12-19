import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type * as esbuild from 'esbuild';
import { buildWorkspaceBarrelIndexes, mayImportBarrel, rewriteBarrelImports } from '../../lib/debarrel';
import { isInlineSchemaPropTarget, isLazyZodTarget, transformLazyZod } from '../../lib/lazy-zod-plugin';

/**
 * Combined workspace source transform during esbuild bundling:
 * 1. Rewrites named value imports from workspace barrels directly to their defining leaf modules so entry points
 *    (`digger.mjs`, `runner.mjs`, workers) tree-shake unused domain, contract, i18n, and provider modules.
 * 2. Wraps eligible Zod schema declarations in pure lazy thunks so unused schemas tree-shake and retained schemas
 *    defer V8 object allocation until first access.
 */
export function lazyZodEsbuildPlugin(repoRoot: string): esbuild.Plugin {
  const lazyZodPath = join(repoRoot, 'packages', 'core', 'src', 'lazy-zod.ts');
  const coreSrcPrefix = `${join(repoRoot, 'packages', 'core', 'src')}/`;
  const repoPrefix = `${repoRoot.replaceAll('\\', '/')}/`;
  return {
    name: 'whombat-workspace-optimize',
    setup(build) {
      const barrelIndexes = buildWorkspaceBarrelIndexes(repoRoot);
      build.onLoad({ filter: /\.(?:ts|tsx|mts|js|mjs)$/ }, async (args) => {
        const normalized = args.path.replaceAll('\\', '/');
        const isWorkspaceSrc = normalized.startsWith(repoPrefix) && !normalized.includes('/node_modules/');
        const lazyTarget = isLazyZodTarget(args.path);
        if (!isWorkspaceSrc && !lazyTarget) return null;

        const original = await readFile(args.path, 'utf8');
        let code = original;
        let changed = false;

        if (isWorkspaceSrc && mayImportBarrel(code)) {
          const debarreled = rewriteBarrelImports(code, barrelIndexes, args.path);
          if (debarreled !== null) {
            code = debarreled;
            changed = true;
          }
        }

        if (lazyTarget) {
          const importSpec = normalized.startsWith(coreSrcPrefix.replaceAll('\\', '/'))
            ? toRelativeSpec(args.path, lazyZodPath)
            : normalized.includes('/node_modules/')
              ? lazyZodPath
              : '@whombat/core/lazy-zod';
          const transformed = transformLazyZod(code, importSpec, {
            wrapInlineProps: isInlineSchemaPropTarget(args.path),
          });
          if (transformed.count > 0) {
            code = transformed.code;
            changed = true;
          }
        }

        if (!changed) return null;
        return {
          contents: code,
          loader: loaderFor(args.path),
          resolveDir: dirname(args.path),
        };
      });
    },
  };
}

function toRelativeSpec(fromFile: string, targetFile: string): string {
  const rel = relative(dirname(fromFile), targetFile).replaceAll('\\', '/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function loaderFor(filePath: string): esbuild.Loader {
  if (filePath.endsWith('.tsx')) return 'tsx';
  if (filePath.endsWith('.ts') || filePath.endsWith('.mts')) return 'ts';
  return 'js';
}

const NODE_NOISE_CRYPTO_SHIM = `
import crypto from 'node:crypto';
import { Uint8ArrayList } from 'uint8arraylist';
import { pureJsCrypto } from './js.js';

const CHACHA_POLY1305 = 'chacha20-poly1305';

export { pureJsCrypto };
export const defaultCrypto = pureJsCrypto;
export const nodeCrypto = {
  hashSHA256(data) {
    const hash = crypto.createHash('sha256');
    if (data instanceof Uint8Array) return hash.update(data).digest();
    for (const buf of data) hash.update(buf);
    return hash.digest();
  },
  chaCha20Poly1305Encrypt(plaintext, nonce, ad, k) {
    const cipher = crypto.createCipheriv(CHACHA_POLY1305, k, nonce, { authTagLength: 16 });
    cipher.setAAD(ad, { plaintextLength: plaintext.byteLength });
    if (plaintext instanceof Uint8Array) {
      const updated = cipher.update(plaintext);
      const final = cipher.final();
      const tag = cipher.getAuthTag();
      return Buffer.concat([updated, final, tag], updated.byteLength + final.byteLength + tag.byteLength);
    }
    const output = new Uint8ArrayList();
    for (const buf of plaintext) output.append(cipher.update(buf));
    const final = cipher.final();
    if (final.byteLength > 0) output.append(final);
    output.append(cipher.getAuthTag());
    return output;
  },
  chaCha20Poly1305Decrypt(ciphertext, nonce, ad, k) {
    const authTag = ciphertext.subarray(ciphertext.length - 16);
    const decipher = crypto.createDecipheriv(CHACHA_POLY1305, k, nonce, { authTagLength: 16 });
    const text =
      ciphertext instanceof Uint8Array
        ? ciphertext.subarray(0, ciphertext.length - 16)
        : ciphertext.sublist(0, ciphertext.length - 16);
    decipher.setAAD(ad, { plaintextLength: text.byteLength });
    decipher.setAuthTag(authTag);
    if (text instanceof Uint8Array) {
      const output = decipher.update(text);
      const final = decipher.final();
      return final.byteLength > 0 ? Buffer.concat([output, final], output.byteLength + final.byteLength) : output;
    }
    const output = new Uint8ArrayList();
    for (const buf of text) output.append(decipher.update(buf));
    const final = decipher.final();
    if (final.byteLength > 0) output.append(final);
    return output;
  },
};
`;

/**
 * Replaces `@libp2p/noise/dist/src/crypto/index.js` during bundling with an OpenSSL-only shim so the unused
 * `@chainsafe/as-chacha20poly1305` and `@chainsafe/as-sha256` WebAssembly heaps are never bundled or instantiated.
 */
export function stripChainsafeNoiseWasmPlugin(): esbuild.Plugin {
  return {
    name: 'whombat-strip-chainsafe-noise-wasm',
    setup(build) {
      build.onLoad(
        { filter: /[\\/]@libp2p[\\/]noise[\\/]dist[\\/]src[\\/]crypto[\\/]index\.js$/ },
        (args) => ({
          contents: NODE_NOISE_CRYPTO_SHIM,
          loader: 'js',
          resolveDir: dirname(args.path),
        }),
      );
    },
  };
}
