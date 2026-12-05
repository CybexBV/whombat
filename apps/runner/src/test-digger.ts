/**
 * The Digger engine for runner tests, bundled once per test file the way a release ships it (`app/digger.mjs`).
 *
 * Started from source, every Digger process loads its TypeScript through tsx: one to two seconds a start, more with
 * the cores busy, and the soak and pod tests start Digger a dozen times. A bundle starts in a few hundred milliseconds,
 * so those tests wait on what they check instead of on the transform.
 */
import { fileURLToPath } from 'node:url';
import { bundleForTest } from '../../../scripts/vitest-bundle.js';

/** The engines tests run: the real one, and the scripted ones of the soak and end-to-end tests. */
export type DiggerEngine = 'main' | 'testing/soak-engine' | 'testing/e2e-engine';

/** The environment that makes a pod, the registry and DiggerProvider start this engine from its bundle. */
export async function diggerEnv(
  engine: DiggerEngine = 'main',
  base: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const entry = fileURLToPath(new URL(`../../../packages/digger/src/${engine}.ts`, import.meta.url));
  return { ...base, WHOMBAT_DIGGER_ENTRY: await bundleForTest(entry) };
}
