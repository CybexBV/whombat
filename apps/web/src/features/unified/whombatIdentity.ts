import { createWhombatIdentityStore } from '@whombat/client/unified';

export const whombatIdentities = createWhombatIdentityStore(
  () => window.localStorage,
  (changed) => {
    const receive = (event: StorageEvent) => changed(event.key);
    window.addEventListener('storage', receive);
    return () => window.removeEventListener('storage', receive);
  },
);
