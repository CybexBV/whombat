/**
 * Measures unmarked stale readings and conflicting confirmed states across every
 * supported Whombat Home client surface. Bundles the suite once with esbuild
 * (like `scripts/vitest-bundle.ts`) and runs it on plain Node 24, cleaning up the
 * temporary bundle directory on exit.
 *
 * Usage:
 *   pnpm exec tsx scripts/measure-home-client-consistency.ts [--target 0] [--scale 1] [--repeat 1] [--json <file>] [--markdown <file>]
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleForTest } from './vitest-bundle.ts';

const here = dirname(fileURLToPath(import.meta.url));
const entry = resolve(here, 'home-client-consistency', 'run.ts');

async function main(): Promise<void> {
  const bundle = await bundleForTest(entry);
  try {
    const res = spawnSync(process.execPath, [bundle, ...process.argv.slice(2)], {
      stdio: 'inherit',
      env: process.env,
    });
    if (res.error) throw res.error;
    process.exitCode = res.status ?? 1;
  } finally {
    rmSync(dirname(bundle), { recursive: true, force: true });
  }
}

main().catch((err) => {
  process.stderr.write(
    `measure-home-client-consistency error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
