import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function buildEntry(source: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'house-build-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'entry.ts'), source);
  const buildScriptUrl = pathToFileURL(resolve(import.meta.dirname, '../scripts/build.mjs')).href;
  const { buildHouseBundle } = (await import(buildScriptUrl)) as {
    buildHouseBundle: (opts: {
      absWorkingDir: string;
      entryPoints: string[];
      outfile: string;
    }) => Promise<void>;
  };
  await buildHouseBundle({
    absWorkingDir: dir,
    entryPoints: [join(dir, 'entry.ts')],
    outfile: join(dir, 'bundle.mjs'),
  });
}

describe('house bundle', () => {
  it('fails on a native addon or a loader for one', async () => {
    for (const source of [
      "import load from 'node-gyp-build'; export const x = load;",
      "import bindings from 'bindings'; export const x = bindings;",
      "import addon from './build/Release/addon.node'; export const x = addon;",
    ]) {
      await expect(buildEntry(source)).rejects.toThrow(/Native addons/);
    }
  });

  it('builds plain code', async () => {
    await expect(
      buildEntry("import { createHash } from 'node:crypto'; export const h = createHash;"),
    ).resolves.toBeUndefined();
  });
});
