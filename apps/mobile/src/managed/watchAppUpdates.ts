/**
 * A newer app is looked for while the app isn't open too, and notified (update-check.md), on the channel the phone
 * follows (`appChannel.ts`): the background check gets its new address when the phone moves to the other channel.
 */
import type { OwnHomeBoxStore } from '@whombat/client/home-box-app';
import { type AppChannel, androidDownloadUrl, type SyncStorage } from '@whombat/client/managed';
import { WhombatUpdater } from '../../modules/whombat-updater';
import { PRODUCT } from '../product';
import { currentAppChannel, keepAppChannelIn, onAppChannel } from './appChannel';
import { APP_BUILD } from './config';
import { PHONE_PLATFORM, phoneClient } from './env';

/** Once per app run, with the registry's file (where the Whombats' channels are kept) and control's address. */
export function watchAppUpdates(storage: SyncStorage, controlUrl: string, homes?: OwnHomeBoxStore): void {
  if (PHONE_PLATFORM !== 'android') return;
  // The background check only knows the version of the whole app. After a small update it would announce, as a whole app,
  // the version that runs already.
  const own = phoneClient(APP_BUILD).buildNumber;
  const seen = WhombatUpdater.updateSeen();
  if (own !== undefined && seen !== null && seen < own) WhombatUpdater.markUpdateSeen(own);
  keepAppChannelIn(storage, homes);
  const watch = (channel: AppChannel) =>
    WhombatUpdater.watchUpdates(androidDownloadUrl(controlUrl, channel, PRODUCT));
  watch(currentAppChannel());
  onAppChannel(watch);
}
