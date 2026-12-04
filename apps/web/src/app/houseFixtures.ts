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
import {
  createHouseNativeFixtureWorld,
  HOUSE_NATIVE_FIXTURE_KEY,
  type HouseNativeFixtureKind,
} from '@whombat/client/house-native/fixtures';

export { HOUSE_FIXTURE_KEY, HOUSE_NATIVE_FIXTURE_KEY, type HouseFixtureKind, type HouseNativeFixtureKind };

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

const NATIVE_KINDS: readonly HouseNativeFixtureKind[] = ['off', 'seeded', 'starting'];

function isNativeKind(value: unknown): value is HouseNativeFixtureKind {
  return typeof value === 'string' && (NATIVE_KINDS as readonly string[]).includes(value);
}

/**
 * The house's own integrations (`@whombat/client/house-native/fixtures`): explicit option, then
 * `VITE_FIXTURE_HOUSE_NATIVE`, then `localStorage['whombat:fixture-house-native']`, else `'off'`.
 */
export function houseNativeFixtureKind(option?: HouseNativeFixtureKind): HouseNativeFixtureKind {
  if (isNativeKind(option)) return option;
  const env = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_FIXTURE_HOUSE_NATIVE;
  if (isNativeKind(env)) return env;
  try {
    const stored = globalThis.localStorage?.getItem(HOUSE_NATIVE_FIXTURE_KEY);
    if (isNativeKind(stored)) return stored;
  } catch {
    // Ignore restricted storage environments.
  }
  return 'off';
}

/** Where a browser keeps the fixture house's made-up history being on (`seeded`). */
export const HOUSE_HISTORY_FIXTURE_KEY = 'whombat:fixture-house-history';

/**
 * The fixture house's made-up history and energy: explicit option, then `VITE_FIXTURE_HOUSE_HISTORY=seeded`, then
 * `localStorage['whombat:fixture-house-history']`, else off (the reference comparisons keep a house with none).
 */
export function houseHistoryFixtureOn(option?: boolean): boolean {
  if (option !== undefined) return option;
  const env = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_FIXTURE_HOUSE_HISTORY;
  if (env === 'seeded') return true;
  try {
    return globalThis.localStorage?.getItem(HOUSE_HISTORY_FIXTURE_KEY) === 'seeded';
  } catch {
    return false;
  }
}

export function createHouseFixtures(
  options: {
    kind?: HouseFixtureKind | undefined;
    native?: HouseNativeFixtureKind | undefined;
    nativeWaitMs?: number | undefined;
    history?: boolean | undefined;
  } = {},
) {
  const house = createHouseFixtureWorld({
    kind: houseFixtureKind(options.kind),
    history: houseHistoryFixtureOn(options.history),
  });
  const native = createHouseNativeFixtureWorld(
    {
      kind: houseNativeFixtureKind(options.native),
      ...(options.nativeWaitMs !== undefined ? { waitMs: options.nativeWaitMs } : {}),
    },
    (req) => house.handle(req),
  );
  // REST through the house's own integrations; the session's own ops (room screens) straight to the house.
  return { handle: native.handle, session: house.session };
}
