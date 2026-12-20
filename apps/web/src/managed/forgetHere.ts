/**
 * This browser forgets a Whombat: its record (and with it the pin and the right to open it here), its encrypted cache,
 * its held links and its push handle. The Whombat itself and the account are untouched.
 */
import { type ApplianceRegistry, forgetAppliance } from '@whombat/client/managed/boot';
import { browserStorageScope, clearBoxBrowserCache } from './browserCacheWipe';
import { forgetHeldFor } from './held';
import { forgetWhombatIdentity } from './identityStorage';
import { forgetNewChatBox } from './placeStorage';
import { localPushStore } from './webPush';

export function forgetOnThisBrowser(
  registry: ApplianceRegistry,
  device: string,
  endpointPeerId: string,
): void {
  const known = registry.get(device);
  registry.remove(device);
  if (known) {
    forgetWhombatIdentity(known.peerId);
    void clearBoxBrowserCache(browserStorageScope(known.orgId, known.peerId, endpointPeerId));
  }
  forgetHeldFor(device);
  forgetNewChatBox(device);
  // Only tidying the local list (the Whombat won't wake this browser any more): a storage failure changes nothing.
  void forgetAppliance(localPushStore(), device).catch(() => {});
}
