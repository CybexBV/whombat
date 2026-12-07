/**
 * Whombat Home in fixture mode (docs/decisions/home.md): the made-up Home box of `@whombat/client/home-box/fake` on the
 * fixture session, so Settings → Whombat Home pairs, refuses wrong letters and unpairs without a Home box.
 * `VITE_FIXTURE_HOMEBOX` (option `homeBox`, or `localStorage['whombat:fixture-homebox']` for the visual suite) picks
 * the world: `waiting` (the default: one Home box showing `KXQ MTR`), `paired` (switching, at Home API 1.2), `paused`
 * (an owner paused control), `unreachable` or `none`. In development
 * the Home box is `window.__WHOMBAT_HOME_BOX__` (`letters()`, `unpairOnBox()`, `setOnNetwork(false)`).
 */
import {
  createFakeHomeBox,
  type FakeHomeBox,
  type FakeHomeBoxWorld,
  isFakeHomeBoxWorld,
} from '@whombat/client/home-box/fake';

/** Where the visual suite picks a world before the page loads (fixture mode only). */
export const HOME_BOX_FIXTURE_KEY = 'whombat:fixture-homebox';

/** The world from `homeBox`, else `VITE_FIXTURE_HOMEBOX`, else the page's storage, else `waiting`. */
export function homeBoxFixtureWorld(option?: FakeHomeBoxWorld): FakeHomeBoxWorld {
  if (option) return option;
  const env = import.meta.env.VITE_FIXTURE_HOMEBOX;
  if (isFakeHomeBoxWorld(env)) return env;
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_BOX_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeHomeBoxWorld(stored) ? stored : 'waiting';
}

/** The fixture world's Home box, new for each session (the account names who pairs). */
export function homeBoxFixture(option: FakeHomeBoxWorld | undefined, owner: string): FakeHomeBox {
  const box = createFakeHomeBox({ world: homeBoxFixtureWorld(option), owner });
  if (import.meta.env.DEV && typeof window !== 'undefined')
    (window as unknown as { __WHOMBAT_HOME_BOX__?: FakeHomeBox }).__WHOMBAT_HOME_BOX__ = box;
  return box;
}
