import { useEffect, useRef } from 'react';
import type { UnreadTotals } from './unread';

type BadgingNavigator = Navigator & {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

function setAppBadge({ count, any }: { count: number; any: boolean }) {
  const nav = navigator as BadgingNavigator;
  const ignore = () => {};
  // No count but something unread: the flag (dot) badge.
  if (count > 0) nav.setAppBadge?.(count).catch(ignore);
  else if (any) nav.setAppBadge?.().catch(ignore);
  else nav.clearAppBadge?.().catch(ignore);
}

type Source = 'messages' | 'homes';

/** A desktop and a narrow layout can both mount their menu. Count a source once. */
export function createAppBadge(publish: (totals: UnreadTotals) => void) {
  const sources = new Map<symbol, { source: Source; totals: UnreadTotals }>();
  function sync() {
    const active = new Map<Source, UnreadTotals>();
    for (const { source, totals } of sources.values()) active.set(source, totals);
    let count = 0;
    let any = false;
    for (const totals of active.values()) {
      count += totals.count;
      any ||= totals.any;
    }
    publish({ count, any });
  }
  return {
    set(key: symbol, source: Source, totals: UnreadTotals) {
      sources.delete(key);
      sources.set(key, { source, totals });
      sync();
    },
    remove(key: symbol) {
      if (sources.delete(key)) sync();
    },
  };
}

const badge = createAppBadge(setAppBadge);

/** A Home-only view keeps its count when the Whombat conversation shell closes. */
export function useAppBadge(source: Source, count: number, any = count > 0) {
  const key = useRef(Symbol());
  useEffect(() => {
    badge.set(key.current, source, { count, any });
  }, [source, count, any]);
  useEffect(() => {
    const id = key.current;
    return () => badge.remove(id);
  }, []);
}
