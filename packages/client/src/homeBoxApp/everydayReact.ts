/**
 * The first ten minutes' reads, in React: who the person is (their phone among their ways in), the first page of
 * devices (the lamp, kept current by the controls and the live messages like every other read of devices), and the
 * first page of routines (which of them set the lamp, kept current when one is saved or switched), read only while the
 * steps are worth it. And whether the Home box's pages hold any copy of the home, for the manual path. Works in React
 * DOM and React Native.
 */
import { type Query, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeviceRow } from '@whombat/home-api';
import type { You } from '@whombat/home-api/v2';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { type EverydayRoutines, type EverydaySetupInput, everydaySetupWorth } from './everydaySetup';
import { homeAppQueryKey, useHomeMe } from './reactBase';

/** One page is enough to find a lamp on a new home; a home with more already has its lamps in rooms. */
const SETUP_DEVICES = 50;
/** And to find the lamp's routine: a new home has a few. */
const SETUP_RULES = 50;

const retryReadOnce = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;
const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

export interface EverydaySetupReads {
  you: You | null;
  devices: readonly DeviceRow[] | null;
  /** Routines on the Home box; null until read, and below Home API 2.1. */
  rules: EverydayRoutines | null;
  ready: boolean;
}

/** The Home boxes whose steps started in this run of the app: they stay until done or hidden. */
const started = new Set<string>();

/**
 * Whether the steps read anything on this Home box (`everydaySetupWorth`): only on a home without a lamp in a room, and
 * then until they are done, also once the lamp has its room.
 */
export function useEverydaySetupWorth(box: string | null, overview: EverydaySetupInput['overview']): boolean {
  const worth = everydaySetupWorth(overview, box !== null && started.has(box));
  useEffect(() => {
    if (box && worth) started.add(box);
  }, [box, worth]);
  return worth;
}

/** What the steps are ticked from. `rules`: the Home box runs routines (Home API 2.1). */
export function useEverydaySetupReads(
  app: HomeAppApi | null,
  options: { enabled: boolean; rules: boolean },
): EverydaySetupReads {
  const me = useHomeMe(app, options.enabled);
  const devices = useQuery({
    queryKey: homeAppQueryKey('devices', { limit: SETUP_DEVICES }),
    queryFn: () => {
      if (!app) throw unreachable();
      return app.call('devices', { limit: SETUP_DEVICES });
    },
    enabled: app !== null && options.enabled,
    retry: retryReadOnce,
  });
  // Kept as the rules lists are (`rules` and `total`), so a rule saved, switched or deleted elsewhere reaches it too.
  const rules = useQuery({
    queryKey: homeAppQueryKey('rules', { limit: SETUP_RULES }),
    queryFn: () => {
      if (!app) throw unreachable();
      return app.call('rules', { limit: SETUP_RULES });
    },
    enabled: app !== null && options.enabled && options.rules,
    retry: retryReadOnce,
  });
  return {
    you: me.data ?? null,
    devices: devices.data?.rows ?? null,
    rules: options.rules && rules.data ? { rows: rules.data.rules, total: rules.data.total } : null,
    ready: devices.data !== undefined && (!options.rules || rules.data !== undefined),
  };
}

/** A read the Home box answered, not the app's own note of the connection (`box.status`). */
const readOfHome = (q: Query) => {
  const call = (q.queryKey[2] as { call?: unknown } | undefined)?.call;
  return call !== 'box.status' && q.state.data !== undefined;
};

const quiet = () => () => {};

/**
 * Whether the Home box's pages hold anything read of the home: a saved start, or what an earlier session read. While
 * they don't, the manual path says nothing is saved instead of giving the copy a time. In the Home box's own cache, and
 * only while `enabled` (the manual path shows): false otherwise, without following the cache.
 */
export function useEverydayCopyShown(enabled = true): boolean {
  const qc = useQueryClient();
  const cache = qc.getQueryCache();
  const subscribe = useCallback(
    (change: () => void) => (enabled ? cache.subscribe(change) : quiet()),
    [cache, enabled],
  );
  const read = () => enabled && cache.findAll({ queryKey: [QUERY_ROOT, 'homeBox'] }).some(readOfHome);
  return useSyncExternalStore(subscribe, read, read);
}
