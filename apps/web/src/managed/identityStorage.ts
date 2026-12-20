import { sha256Hex } from '@whombat/core/audit';

// Match createWhombatIdentityStore without loading the unified app from Home or hosted sign-out.
const PREFIX = 'whombat:identity:';
const listeners = new Set<(key: string | null) => void>();

export function onIdentityForgotten(listener: (key: string | null) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function forgetWhombatIdentity(peerId: string): void {
  if (peerId) remove(PREFIX + sha256Hex(peerId));
}

/** A deleted account may already have lost its registry. A browser wipe includes orphaned choices too. */
export function forgetAllWhombatIdentities(): void {
  remove(null);
}

function remove(key: string | null) {
  try {
    if (key) localStorage.removeItem(key);
    else {
      for (const stored of Object.keys(localStorage)) {
        if (stored.startsWith(PREFIX)) localStorage.removeItem(stored);
      }
    }
  } catch {
    // Storage can be blocked even while signing out.
  }
  // The storage event only reaches other tabs.
  for (const listener of listeners) {
    try {
      listener(key);
    } catch {
      // A broken view must not interrupt the browser wipe.
    }
  }
}
