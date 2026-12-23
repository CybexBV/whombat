import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { unwritableFolders } from './writable.js';

let dir: string | null = null;
afterEach(async () => {
  if (!dir) return;
  await chmod(join(dir, 'skills'), 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

it.skipIf(process.getuid?.() === 0)('names a folder it can’t save to, and no other', async () => {
  dir = await mkdtemp(join(tmpdir(), 'digger-writable-'));
  expect(await unwritableFolders(dir)).toEqual([]);
  await mkdir(join(dir, 'memories'));
  await mkdir(join(dir, 'skills'));
  expect(await unwritableFolders(dir)).toEqual([]);
  await chmod(join(dir, 'skills'), 0o500);
  const lines = await unwritableFolders(dir);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('skills');
});
