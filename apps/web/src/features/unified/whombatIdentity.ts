import { fingerprintOf } from '@whombat/client/managed/boot';
import { createWhombatIdentityStore, type WhombatPoolSnapshot } from '@whombat/client/unified';
import { onIdentityForgotten } from '../../managed/identityStorage';

export const whombatIdentities = createWhombatIdentityStore(
  () => window.localStorage,
  (changed) => {
    const receive = (event: StorageEvent) => changed(event.key);
    window.addEventListener('storage', receive);
    const off = onIdentityForgotten(changed);
    return () => {
      off();
      window.removeEventListener('storage', receive);
    };
  },
);

/** Match the name on a notification to the switcher, even without an address or a running pool. */
export function distinguishWhombats<
  T extends Pick<WhombatPoolSnapshot, 'name' | 'device' | 'host' | 'appliance'>,
>(boxes: readonly T[]): T[] {
  const counts = new Map<string, number>();
  for (const box of boxes) {
    const key = box.name.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return boxes.map((box) => {
    if ((counts.get(box.name.trim().toLowerCase()) ?? 0) < 2) return box;
    const peer = box.appliance?.peerId;
    const label = box.host || (peer ? fingerprintOf(peer) : box.device);
    return { ...box, name: `${box.name} (${label})` };
  });
}
