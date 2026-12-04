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
import { createHouseHouseholdFixtureWorld } from '@whombat/client/house/fixtures-household';
import {
  createHouseMovingFixtureWorld,
  HOUSE_MOVING_FIXTURE_KEY,
  type HouseMovingFixtureKind,
} from '@whombat/client/house-moving/fixtures';
import {
  createHouseNativeFixtureWorld,
  HOUSE_NATIVE_FIXTURE_KEY,
  type HouseNativeFixtureKind,
} from '@whombat/client/house-native/fixtures';
import {
  createHouseSwitchOffFixtureWorld,
  type HouseSwitchOffFixtureKind,
} from '@whombat/client/house-switch-off/fixtures';

export {
  HOUSE_FIXTURE_KEY,
  HOUSE_MOVING_FIXTURE_KEY,
  HOUSE_NATIVE_FIXTURE_KEY,
  type HouseFixtureKind,
  type HouseMovingFixtureKind,
  type HouseNativeFixtureKind,
  type HouseSwitchOffFixtureKind,
};

const KINDS: readonly HouseFixtureKind[] = ['off', 'seeded', 'down', 'setup', 'later'];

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

const NATIVE_KINDS: readonly HouseNativeFixtureKind[] = ['off', 'seeded', 'starting', 'restored'];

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

const MOVING_KINDS: readonly HouseMovingFixtureKind[] = ['off', 'seeded'];

function isMovingKind(value: unknown): value is HouseMovingFixtureKind {
  return typeof value === 'string' && (MOVING_KINDS as readonly string[]).includes(value);
}

/**
 * Moving devices off Home Assistant and bringing its automations over (`@whombat/client/house-moving/fixtures`):
 * explicit option, then `VITE_FIXTURE_HOUSE_MOVING`, then `localStorage['whombat:fixture-house-moving']`, else `'off'`.
 */
export function houseMovingFixtureKind(option?: HouseMovingFixtureKind): HouseMovingFixtureKind {
  if (isMovingKind(option)) return option;
  const env = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_FIXTURE_HOUSE_MOVING;
  if (isMovingKind(env)) return env;
  try {
    const stored = globalThis.localStorage?.getItem(HOUSE_MOVING_FIXTURE_KEY);
    if (isMovingKind(stored)) return stored;
  } catch {
    // Ignore restricted storage environments.
  }
  return 'off';
}

/** Where a browser keeps what still needs the fixture house's Home Assistant (`seeded`, `ready`, `off`). */
export const HOUSE_SWITCH_OFF_FIXTURE_KEY = 'whombat:fixture-house-switch-off';
const SWITCH_OFF_KINDS: readonly HouseSwitchOffFixtureKind[] = ['off', 'seeded', 'ready'];

function isSwitchOffKind(value: unknown): value is HouseSwitchOffFixtureKind {
  return typeof value === 'string' && (SWITCH_OFF_KINDS as readonly string[]).includes(value);
}

/**
 * What still needs Home Assistant (`@whombat/client/house-switch-off/fixtures`): explicit option, then
 * `VITE_FIXTURE_HOUSE_SWITCH_OFF`, then `localStorage['whombat:fixture-house-switch-off']`, else `'seeded'`.
 */
export function houseSwitchOffFixtureKind(option?: HouseSwitchOffFixtureKind): HouseSwitchOffFixtureKind {
  if (isSwitchOffKind(option)) return option;
  const env = (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_FIXTURE_HOUSE_SWITCH_OFF;
  if (isSwitchOffKind(env)) return env;
  try {
    const stored = globalThis.localStorage?.getItem(HOUSE_SWITCH_OFF_FIXTURE_KEY);
    if (isSwitchOffKind(stored)) return stored;
  } catch {
    // Ignore restricted storage environments.
  }
  return 'seeded';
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
    moving?: HouseMovingFixtureKind | undefined;
    /** Who looks at House: the owner (Sam) or, in the members' world, a member (Anna). */
    viewer?: 'owner' | 'member' | undefined;
    history?: boolean | undefined;
    /** What still needs Home Assistant: some things (the default), nothing (`ready`), or not answered (`off`). */
    switchOff?: HouseSwitchOffFixtureKind | undefined;
  } = {},
) {
  const house = createHouseFixtureWorld({
    kind: houseFixtureKind(options.kind),
    history: houseHistoryFixtureOn(options.history),
  });
  // The household's members and the Home Assistant inventory, over Sam's house.
  const household = createHouseHouseholdFixtureWorld({ viewer: options.viewer }, (req) => house.handle(req));
  // What still needs that Home Assistant, pausing it and removing it (the owner's only).
  const switchOff = createHouseSwitchOffFixtureWorld(
    { kind: options.viewer === 'member' ? 'off' : (options.switchOff ?? 'seeded') },
    (req) => household.handle(req),
  );
  const native = createHouseNativeFixtureWorld(
    {
      kind: houseNativeFixtureKind(options.native),
      ...(options.nativeWaitMs !== undefined ? { waitMs: options.nativeWaitMs } : {}),
    },
    (req) => switchOff.handle(req),
  );
  const moving = createHouseMovingFixtureWorld({ kind: houseMovingFixtureKind(options.moving) }, (req) =>
    native.handle(req),
  );
  // REST through moving and the house's own integrations; the session's own ops (room screens) straight to the house.
  return { handle: moving.handle, session: house.session };
}
