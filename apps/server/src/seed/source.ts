/**
 * Where `pnpm db:seed` gets its world. Loaded lazily so production servers do not load fixture data at startup.
 */
import { testWorld } from './test-world';
import type { SeedWorld } from './world';

export async function seedWorldSource(): Promise<{ world: SeedWorld; source: string }> {
  try {
    const f = (await import('@whombat/fixtures')) as unknown as Record<string, unknown>;
    if (typeof f.seedWorld === 'function') {
      return { world: (await f.seedWorld()) as SeedWorld, source: '@whombat/fixtures seedWorld()' };
    }
    if (f.SEED_WORLD && typeof f.SEED_WORLD === 'object') {
      return { world: f.SEED_WORLD as SeedWorld, source: '@whombat/fixtures SEED_WORLD' };
    }
  } catch {
    // A fixtures world that can't be built: fall through to the test world.
  }
  return { world: testWorld(), source: 'built-in test world (apps/server/src/seed/test-world.ts)' };
}
