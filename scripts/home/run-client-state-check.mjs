#!/usr/bin/env node
/**
 * Bundles `scripts/home/check-client-state.mts` into a throwaway directory and runs it with Node.
 * Bundling once avoids Node/tsx CJS-vs-ESM mismatches across mobile and client packages and keeps runs fast.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const entry = join(here, 'check-client-state.mts');

function loadEsbuild() {
  const fromRoot = createRequire(join(root, 'package.json'));
  const tsxEntry = fromRoot.resolve('tsx');
  return createRequire(tsxEntry)('esbuild');
}

const esbuild = loadEsbuild();
const work = mkdtempSync(join(tmpdir(), 'whombat-home-check-'));
const bundle = join(work, 'check-client-state.mjs');

try {
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    mainFields: ['module', 'main'],
    target: 'node24',
    outfile: bundle,
    logLevel: 'silent',
  });
  execFileSync(process.execPath, [bundle, ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
  });
} catch (error) {
  if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number') {
    process.exitCode = error.status;
  } else {
    throw error;
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
