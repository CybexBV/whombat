/**
 * The comfort widgets' hooks, the same on the web and the phone: a colour light's controls read from its device page
 * (kept current by the live `values`), and what a control was just set to, shown until the device reports something
 * else so a slider doesn't jump back while the answer is on its way.
 */
import { deviceOfValue, isMoveDashboardValue } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeBoxApi } from '../homeBox/api';
import { useHomeDevice } from '../homeBox/react';
import { type DashComfortValues, type DashLampParts, dashLampFromView, dashLampParts } from './dashComfort';

/** `ready`: read from its device page. `loading`, `unreadable`: only what the dashboard has, if anything. */
export type DashLampStatus = 'ready' | 'loading' | 'unreadable' | 'missing';

/**
 * A colour light named by its switch or level: every control its device has once its page is read, its switch and
 * level from the dashboard's own answer until then. A light shown from Home Assistant's dashboards has no page.
 */
export function useDashColourLight(
  api: HomeBoxApi | null,
  view: DashComfortValues,
  named: string | null,
): { parts: DashLampParts | null; status: DashLampStatus } {
  const gone = !named || view.missing.some((m) => m.kind === 'value' && m.value === named);
  const readable = !gone && !!named && !isMoveDashboardValue(named);
  const page = useHomeDevice(api, readable && named ? deviceOfValue(named) : null, readable);
  const fromView = useMemo(
    () => (named && !gone ? dashLampFromView(view, named) : null),
    [view, named, gone],
  );
  const fromPage = useMemo(
    () => (page.data && named && !gone ? dashLampParts(page.data, named) : null),
    [page.data, named, gone],
  );
  if (gone) return { parts: null, status: 'missing' };
  if (fromPage) return { parts: fromPage, status: 'ready' };
  if (!readable || page.isError) return { parts: fromView, status: fromView ? 'unreadable' : 'missing' };
  return { parts: fromView, status: 'loading' };
}

/** How long a value just set is shown while the device hasn't said anything new. */
const WANTED_MS = 6000;

/**
 * What a control was just set to, by its press key: `shown(key, now)` gives it while the device still reads `now` as
 * it did then (compared as JSON), for a few seconds at most; `drop(key)` forgets it, after a refusal.
 */
export function useDashWanted() {
  const [wanted, setWanted] = useState<Record<string, { value: unknown; was: string }>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const t of all.values()) clearTimeout(t);
    };
  }, []);
  const drop = useCallback((key: string) => {
    const t = timers.current.get(key);
    if (t) clearTimeout(t);
    timers.current.delete(key);
    setWanted((w) => {
      if (!(key in w)) return w;
      const { [key]: _gone, ...rest } = w;
      return rest;
    });
  }, []);
  const want = useCallback(
    (key: string, value: unknown, now: unknown) => {
      const t = timers.current.get(key);
      if (t) clearTimeout(t);
      timers.current.set(
        key,
        setTimeout(() => drop(key), WANTED_MS),
      );
      setWanted((w) => ({ ...w, [key]: { value, was: JSON.stringify(now ?? null) } }));
    },
    [drop],
  );
  const shown = useCallback(
    <T>(key: string, now: T): T => {
      const w = wanted[key];
      return w && w.was === JSON.stringify(now ?? null) ? (w.value as T) : now;
    },
    [wanted],
  );
  return { want, shown, drop };
}
