import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveKey } from '../vitest-project.js';

let root = '';
const write = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'module-cache-key-'));
  write('package.json', '{}');
  write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
  write('packages/a/package.json', '{"exports":"./src/index.ts"}');
  write('node_modules/.pnpm/lock.yaml', 'zod@4.6.5');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('stays the same while nothing an import resolves by changed', () => {
  const before = resolveKey(root);
  write('packages/a/src/index.ts', 'export {};');
  expect(resolveKey(root)).toBe(before);
});

it('changes with the installed lockfile, so code cached for another version of a dependency isn’t read', () => {
  const before = resolveKey(root);
  write('node_modules/.pnpm/lock.yaml', 'zod@4.6.7');
  expect(resolveKey(root)).not.toBe(before);
});

it('changes with a workspace package’s exports', () => {
  const before = resolveKey(root);
  write('packages/a/package.json', '{"exports":"./src/other.ts"}');
  expect(resolveKey(root)).not.toBe(before);
});
