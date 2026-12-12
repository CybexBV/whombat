/**
 * What the phone knows of the notifications its boxes sent (`elsewhere.ts`): its push address, learned when it registers
 * for notifications, and the notifications in the shade that carry which box sent them, which `ElsewhereBridge` reads
 * (`useElsewhere.tsx`). The name buttons, the sheet of boxes and the app icon's badge read them here, apart from the
 * reader, so a page with a name button needs nothing of the phone's notification plumbing. The homes that send to this
 * phone come from what it saved when it gave each its token.
 */
import { pushFromCode } from '@whombat/client/managed';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { type ShadeNotification, WhombatLive } from '../../modules/whombat-live';
import { useHomeDevice } from '../homeBoxApp/device';
import {
  type ElsewhereCounts,
  elsewhereCounts,
  type HomeSender,
  homePushCodesOf,
  pushNamesOf,
} from './elsewhere';

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** This install's push address (its FCM or APNs token), once it registered for notifications. */
export const pushAddress = store<string | null>(null);

/** The notifications in the shade that carry which Whombat sent them. */
export const marked = store<readonly ShadeNotification[]>([]);

/** This phone's code for a Whombat, or null while its push address is unknown. */
export function codeFor(address: string | null, device: string): string | null {
  return address ? pushFromCode(address, device) : null;
}

export type Elsewhere = ElsewhereCounts;

const NO_SENDERS: readonly HomeSender[] = [];

/** The homes that send to this phone, read again whenever the shade changes (a new home may have just sent). */
function useHomeSenders(shade: readonly ShadeNotification[]): readonly HomeSender[] {
  const store = useHomeDevice()?.push?.store ?? null;
  const [senders, setSenders] = useState<readonly HomeSender[]>(NO_SENDERS);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shade` is the word that something new may have come.
  useEffect(() => {
    if (!store) return;
    let live = true;
    store.senders().then(
      (next) => {
        if (!live) return;
        setSenders((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [store, shade]);
  return senders;
}

/**
 * What waits on the other boxes, seen from the open Whombat (`device`), or from a home's pages (`home`) over it, where
 * the Whombat under them counts as one of the others.
 */
export function useElsewhere(device: string | null, home: string | null = null): Elsewhere {
  const address = useSyncExternalStore(pushAddress.subscribe, pushAddress.get, pushAddress.get);
  const shade = useSyncExternalStore(marked.subscribe, marked.get, marked.get);
  const senders = useHomeSenders(shade);
  return useMemo(
    () => elsewhereCounts({ address, shade, whombat: device, home, senders }),
    [address, shade, device, home, senders],
  );
}

let namesSent: string | null = null;

/**
 * Tells Android which box each code stands for, so a notification says which box sent it when the person has more
 * than one: their Whombats as the app last listed them and the homes that send to this phone. Only when it changed.
 */
export function sendPushNames(
  whombats: readonly { device: string; name: string }[],
  homes: readonly { device: string; name: string }[],
): void {
  if (Platform.OS !== 'android') return;
  const names = pushNamesOf(pushAddress.get(), [...whombats, ...homes]);
  const key = JSON.stringify(names);
  if (key === namesSent) return;
  namesSent = key;
  WhombatLive.setPushNames(names);
}

let homesSent: string | null = null;

/**
 * Tells Android which codes are the homes' that send to this phone, so a home's push without a preview (its own
 * backups, updates and box problems) reads as a home's, also on a phone with homes only: whenever the phone learns
 * its address or a home that sends to it. Mounted with the shade's reader, which every root has.
 */
export function usePushHomes(): void {
  const address = useSyncExternalStore(pushAddress.subscribe, pushAddress.get, pushAddress.get);
  const shade = useSyncExternalStore(marked.subscribe, marked.get, marked.get);
  const senders = useHomeSenders(shade);
  useEffect(() => {
    if (Platform.OS !== 'android' || !address) return;
    const codes = homePushCodesOf(address, senders);
    const key = JSON.stringify(codes);
    if (key === homesSent) return;
    homesSent = key;
    WhombatLive.setPushHomes(codes);
  }, [address, senders]);
}
