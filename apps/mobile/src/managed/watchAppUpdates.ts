/**
 * A newer app is looked for while the app isn't open too, and notified (update-check.md), on the channel the phone
 * follows (`appChannel.ts`): the background check gets its new address when the phone moves to the other channel.
 */
import { type AppChannel, androidDownloadUrl, type SyncStorage } from '@whombat/client/managed';
import { WhombatUpdater } from '../../modules/whombat-updater';
import { currentAppChannel, keepAppChannelIn, onAppChannel } from './appChannel';
import { PHONE_PLATFORM } from './env';

/** Once per app run, with the registry's file (where the Whombats' channels are kept) and control's address. */
export function watchAppUpdates(storage: SyncStorage, controlUrl: string): void {
  keepAppChannelIn(storage);
  if (PHONE_PLATFORM !== 'android') return;
  const watch = (channel: AppChannel) => WhombatUpdater.watchUpdates(androidDownloadUrl(controlUrl, channel));
  watch(currentAppChannel());
  onAppChannel(watch);
}
