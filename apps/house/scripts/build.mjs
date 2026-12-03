// Bundles `@whombat/house` into a self-contained Node 24 ESM file (`dist/main.js`) that runs with `node dist/main.js`.
// Node 24 built-ins including `node:sqlite` stay external.
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(pkgDir, '../..');
const outfile = process.argv[2] ? resolve(process.argv[2]) : resolve(pkgDir, 'dist/main.js');

function loadEsbuild() {
  for (const manifest of [
    resolve(pkgDir, 'package.json'),
    resolve(repoRoot, 'scripts/package/package.json'),
    resolve(repoRoot, 'apps/widget/package.json'),
  ]) {
    try {
      return createRequire(manifest)('esbuild');
    } catch {
      // Try the next workspace package that pins esbuild.
    }
  }
  throw new Error('Could not resolve esbuild from workspace packages.');
}

const esbuild = loadEsbuild();

const BANNER = [
  "import { createRequire as __wbCreateRequire } from 'node:module';",
  'const require = __wbCreateRequire(import.meta.url);',
].join('\n');

await esbuild.build({
  absWorkingDir: pkgDir,
  entryPoints: ['src/main.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  external: ['node:*'],
  banner: { js: BANNER },
  legalComments: 'none',
  charset: 'utf8',
  logLevel: 'warning',
});
