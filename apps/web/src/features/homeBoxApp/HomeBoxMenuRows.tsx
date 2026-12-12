/**
 * The person's homes where the web lists boxes (docs/decisions/home.md, multi-box.md): each home once, with a house, its
 * line and dot from what this browser just saw of it (never from a stored address). The name menu draws them in
 * `NameMenu`; All Whombats' sidebar and Manage your boxes draw them with `HomeRowMark`.
 */
import { type HomeSeen, type HomeSwitchRow, homeSwitchRows } from '@whombat/client/home-box-app';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useWebI18n } from '../../i18n/provider';
import { WhombatMark } from '../unified/WhombatMark';
import { useHomeBoxEntries, useHomeHub } from './context';
import { homeNotificationCounts } from './homeNotify';
import type { HomeBoxHub } from './hub';

/** The rows the name's menu and All Whombats show, for the person's homes now. */
export function useHomeRows(current: string | null): HomeSwitchRow[] {
  const { tag } = useWebI18n();
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const seen = useHomeSeen(hub);
  return useMemo(
    () => homeSwitchRows(entries, current, tag, { app: 'web', seen }),
    [entries, current, tag, seen],
  );
}

/** A home's mark: the house on Home's wood tone, with the state dot while it isn't waiting. */
export function HomeRowMark({
  row,
  small = false,
  large = false,
}: {
  row: Pick<HomeSwitchRow, 'name' | 'dot'>;
  small?: boolean;
  /** As a row on Manage your Whombats. */
  large?: boolean;
}) {
  return (
    <WhombatMark
      name={row.name}
      home
      small={small}
      large={large}
      {...(row.dot !== null && { online: row.dot === 'on' })}
    />
  );
}

const nothing = () => () => {};

/**
 * What the browser just saw of each home: the hub's sessions, read without opening one. A made-up hub (the fixture
 * world) has no `seen`; its one made-up session says it.
 */
export function useHomeSeen(hub: HomeBoxHub | null): (box: string) => HomeSeen | null {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  const entries = useSyncExternalStore(
    hub ? hub.subscribe : nothing,
    () => hub?.entries() ?? null,
    () => null,
  );
  useEffect(() => {
    if (!hub) return;
    if (hub.subscribeSeen) return hub.subscribeSeen(bump);
    const offs = (entries ?? []).map((e) => hub.connection(e.box)?.subscribe(bump));
    return () => {
      for (const off of offs) off?.();
    };
  }, [hub, entries, bump]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the hub's word that what it saw changed.
  return useMemo(() => {
    if (!hub) return () => null;
    if (hub.seen) return (box: string) => hub.seen?.(box) ?? null;
    return (box: string) => {
      const st = hub.connection(box)?.state();
      if (!st) return null;
      return { phase: st.phase, route: st.phase === 'open' ? (st.reach?.route ?? null) : null };
    };
  }, [hub, tick]);
}

const NONE: Readonly<Record<string, number>> = {};

/**
 * What waits on each home in this browser (docs/decisions/multi-box.md): the notifications it sent that still show,
 * counted on the home's row and in the name button as the phone counts its shade. Read again when the menu opens
 * (`look`), when the page comes back to the front and when the service worker shows something new; never on a timer.
 */
export function useHomeWaiting(hub: HomeBoxHub | null): {
  waiting: (box: string) => number;
  look: () => void;
} {
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>(NONE);
  const look = useCallback(() => {
    void homeNotificationCounts().then(
      (next) =>
        setCounts((now) => {
          const keys = Object.keys(next);
          const same = keys.length === Object.keys(now).length && keys.every((k) => now[k] === next[k]);
          return same ? now : next;
        }),
      () => {},
    );
  }, []);
  useEffect(() => {
    if (!hub || typeof window === 'undefined') return;
    look();
    const onVisible = () => {
      if (document.visibilityState === 'visible') look();
    };
    const onShown = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === 'shown') look();
    };
    const worker = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', onVisible);
    worker?.addEventListener('message', onShown);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', onVisible);
      worker?.removeEventListener('message', onShown);
    };
  }, [hub, look]);
  const waiting = useCallback((box: string) => counts[box] ?? 0, [counts]);
  return { waiting, look };
}
