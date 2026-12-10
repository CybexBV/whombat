/**
 * The person's Home boxes on this phone (docs/decisions/home.md): each once, by its key, from this phone's own list
 * (plus the demo's made-up Home box in demo mode). Each Home box works independently through the home network or its
 * own Whombat Link address — never through a Whombat appliance.
 */
import { type HomeBoxEntry, homeBoxEntries } from '@whombat/client/home-box/v2';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useManaged } from '../managed/context';
import { useHomeDevice } from './device';
import type { LinkedHomeBox } from './here';

export interface HomeBoxes {
  entries: HomeBoxEntry[];
  /** Always null: Home boxes work independently of any Whombat. */
  current: string | null;
  nameOf(device: string): string | null;
  linkedOf(box: string): LinkedHomeBox | null;
  refresh(): void;
}

const EMPTY_OWN: readonly never[] = [];

export function useHomeBoxes(): HomeBoxes {
  const homeDevice = useHomeDevice();
  const managed = useManaged();

  const ownStore = homeDevice?.own ?? null;
  const own = useSyncExternalStore(
    useCallback((listener: () => void) => ownStore?.subscribe(listener) ?? (() => {}), [ownStore]),
    () => ownStore?.list() ?? EMPTY_OWN,
    () => ownStore?.list() ?? EMPTY_OWN,
  );

  const demo = !managed ? (homeDevice?.demo ?? null) : null;
  const entries = useMemo(() => {
    const base = homeBoxEntries({ own, app: 'phone' });
    if (!demo) return base;
    const demoEntry = demo.app.entry();
    return base.some((e) => e.box === demoEntry.box) ? base : [demoEntry, ...base];
  }, [demo, own]);

  return {
    entries,
    current: null,
    nameOf: () => null,
    linkedOf: () => null,
    refresh: () => {},
  };
}
