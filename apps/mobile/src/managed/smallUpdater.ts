/** The iPhone app gets every update from TestFlight; the tests and the web preview have no updater. */
import type { SmallUpdater, TryStore } from './smallUpdate';

export const smallUpdater: SmallUpdater | null = null;
export const tryStore: TryStore = { read: () => null, write: () => {} };
