/**
 * Live device network state for Home box route selection: skips private LAN (`home_network`) on cellular and triggers
 * immediate liveness probe / route reorder when switching between Wi-Fi and cellular.
 */
import { type NetSnapshot, networkKey } from '../managed/background';

export interface HomeNetworkHint {
  readonly cellular: boolean;
  readonly key: string | null;
}

let currentNet: NetSnapshot | null = null;
let currentKey: string | null | undefined;
let started = false;
const listeners = new Set<() => void>();

function applySnapshot(n: NetSnapshot): void {
  currentNet = n;
  const nextKey = networkKey(n);
  const changed = currentKey !== undefined && nextKey !== currentKey;
  currentKey = nextKey;
  if (changed) {
    for (const listener of [...listeners]) listener();
  }
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  try {
    // Loaded lazily so Node unit tests never evaluate NetInfo's Flow-typed native module.
    const mod = require('@react-native-community/netinfo') as {
      default?: {
        fetch(): Promise<NetSnapshot>;
        addEventListener(listener: (n: NetSnapshot) => void): () => void;
      };
    };
    const NetInfo = mod.default ?? (mod as unknown as NonNullable<typeof mod.default>);
    if (typeof NetInfo?.fetch === 'function') {
      void NetInfo.fetch()
        .then((n) => applySnapshot(n))
        .catch(() => {});
    }
    if (typeof NetInfo?.addEventListener === 'function') {
      NetInfo.addEventListener((n) => applySnapshot(n));
    }
  } catch {
    // Non-native / test runtime without NetInfo.
  }
}

/** Current cellular/network-key hint for Home box route ordering, or null if unknown yet. */
export function currentHomeNetwork(): HomeNetworkHint | null {
  ensureStarted();
  if (!currentNet) return null;
  return {
    cellular: currentNet.type === 'cellular',
    key: networkKey(currentNet),
  };
}

/** Subscribes to actual network changes (`networkKey` transitions, ignoring duplicate NetInfo reports). */
export function subscribeHomeNetwork(listener: () => void): () => void {
  ensureStarted();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
