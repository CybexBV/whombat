/**
 * Whombat House in web fixture mode: wraps `@whombat/client/house/fixtures` and picks its mode from
 * explicit test options, `VITE_FIXTURE_HOUSE`, or `localStorage['whombat:fixture-house']` (off by default so
 * existing web visual baselines stay unchanged).
 */
import {
  createHouseFixtureWorld,
  HOUSE_FIXTURE_KEY,
  type HouseFixtureKind,
} from '@whombat/client/house/fixtures';

export { HOUSE_FIXTURE_KEY, type HouseFixtureKind };

const KINDS: readonly HouseFixtureKind[] = ['off', 'seeded', 'down', 'setup'];

function isKind(value: unknown): value is HouseFixtureKind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value);
}

/** Resolves the House fixture mode: explicit option, then Vite env, then localStorage, else `'off'`. */
export function houseFixtureKind(option?: HouseFixtureKind): HouseFixtureKind {
  if (isKind(option)) return option;
  const env = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_FIXTURE_HOUSE;
  if (isKind(env)) return env;
  try {
    const stored = globalThis.localStorage?.getItem(HOUSE_FIXTURE_KEY);
    if (isKind(stored)) return stored;
  } catch {
    // Ignore restricted storage environments.
  }
  return 'off';
}

export function createHouseFixtures(options: { kind?: HouseFixtureKind | undefined } = {}) {
  return createHouseFixtureWorld({ kind: houseFixtureKind(options.kind) });
}
