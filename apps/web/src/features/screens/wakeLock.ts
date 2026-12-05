/**
 * Keeps the display awake while a screen is drawn (desk-display-web.md AP-5965): the Wake Lock API, taken again when
 * the page shows, since a wake lock ends when the page is hidden. Nothing where the browser doesn't have it.
 */
import { useEffect } from 'react';

export function useWakeLock(on = true) {
  useEffect(() => {
    if (!on) return;
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
    };
    if (!nav.wakeLock) return;
    let lock: { release(): Promise<void> } | null = null;
    let live = true;
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      nav.wakeLock
        ?.request('screen')
        .then((l) => {
          if (live) lock = l;
          else void l.release();
        })
        .catch(() => {});
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', take);
      void lock?.release().catch(() => {});
    };
  }, [on]);
}
