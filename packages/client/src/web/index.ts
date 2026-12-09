/**
 * `@whombat/client/web` — browser-only helpers (DOM APIs). React Native has its own equivalents
 * (AppState, NetInfo) in the mobile app.
 */
import type { Realtime } from '../realtime/realtime';

export interface BrowserLifecycleTarget {
  reconnectNow?(): void;
  probe?(options?: { onlyIfChecking?: boolean; fast?: boolean }): void;
  probeAll?(options?: { onlyIfChecking?: boolean; fast?: boolean }): void;
  state?(): { status: string };
}

/** Minimum interval between visibility-triggered liveness probes so rapid tab switching doesn't spam pings. */
const VISIBILITY_PROBE_THROTTLE_MS = 2_000;

/**
 * Reconnect or probe right away when the browser comes back online, wakes from a frozen/hidden tab, or switches
 * network path, instead of waiting out a backoff or stall timer. Returns a cleanup function.
 */
export function bindBrowserLifecycle(
  realtime: Realtime | BrowserLifecycleTarget,
  target: Window = window,
): () => void {
  let lastProbeAt = 0;
  let wasBlurred = false;
  const wake = (force: boolean) => {
    if (target.document.visibilityState === 'hidden') return;
    const targetLike = realtime as BrowserLifecycleTarget;
    if (typeof targetLike.probeAll === 'function') {
      const now = Date.now();
      if (!force && now - lastProbeAt < VISIBILITY_PROBE_THROTTLE_MS) return;
      lastProbeAt = now;
      targetLike.probeAll({ fast: true });
      return;
    }
    if (typeof targetLike.probe === 'function' && targetLike.state?.().status === 'open') {
      const now = Date.now();
      if (!force && now - lastProbeAt < VISIBILITY_PROBE_THROTTLE_MS) return;
      lastProbeAt = now;
      targetLike.probe({ fast: true });
      return;
    }
    targetLike.reconnectNow?.();
  };
  const onVisible = () => {
    if (target.document.visibilityState === 'hidden') {
      wasBlurred = true;
      return;
    }
    wasBlurred = false;
    wake(false);
  };
  const onBlur = () => {
    wasBlurred = true;
  };
  const onFocus = () => {
    if (!wasBlurred) return;
    wasBlurred = false;
    wake(false);
  };
  const onNetwork = () => wake(true);
  target.addEventListener('online', onNetwork);
  target.addEventListener('blur', onBlur);
  target.addEventListener('focus', onFocus);
  target.document.addEventListener('visibilitychange', onVisible);
  target.document.addEventListener('resume', onNetwork);
  const conn = (target.navigator as (Navigator & { connection?: EventTarget }) | undefined)?.connection;
  conn?.addEventListener?.('change', onNetwork);
  return () => {
    target.removeEventListener('online', onNetwork);
    target.removeEventListener('blur', onBlur);
    target.removeEventListener('focus', onFocus);
    target.document.removeEventListener('visibilitychange', onVisible);
    target.document.removeEventListener('resume', onNetwork);
    conn?.removeEventListener?.('change', onNetwork);
  };
}

export {
  createObjectUrlCache,
  type ObjectUrlCache,
  type ObjectUrlEntry,
  type ResourceBlobStore,
  type StoredResourceBlob,
  saveResource,
} from './resources';
export {
  type BroadcastChannelLike,
  createTabCoordinator,
  type TabCoordinator,
  type TabCoordinatorOptions,
  type WebLocksLike,
} from './tabPool';
