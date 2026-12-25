/** This phone's small updates (`smallUpdate.ts`), over its updater: one for the whole app. */
import { APP_BUILD } from './config';
import { phoneClient } from './env';
import { createSmallUpdates } from './smallUpdate';
import { smallUpdater, tryStore } from './smallUpdater';

export const smallUpdates = createSmallUpdates(
  smallUpdater,
  tryStore,
  () => phoneClient(APP_BUILD).buildNumber,
);
