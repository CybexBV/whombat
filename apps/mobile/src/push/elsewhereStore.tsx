/**
 * What the phone knows of the notifications its boxes sent (`elsewhere.ts`): its push address, learned when it registers
 * for notifications, and the notifications in the shade that carry which box sent them, which `ElsewhereBridge` reads
 * (`useElsewhere.tsx`). The name buttons, the sheet of boxes and the app icon's badge read them here, apart from the
 * reader, so a page with a name button needs nothing of the phone's notification plumbing. The homes that send to this
 * phone come from what it saved when it gave each its token. Each app counts and names only its own product's boxes.
 */
import { pushFromCode } from '@whombat/client/managed';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { type ShadeNotification, WhombatLive } from '../../modules/whombat-live';
import { PRODUCT } from '../product';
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

// Whombat never registers with a home, so its list from the combined app is fixed for this run.
// While reading it, don't badge a household alert or overwrite Android's saved codes with an empty list.
const legacy = store<readonly HomeSender[] | null>(NO_SENDERS);

export async function loadLegacyHomeSenders(
  read: Promise<readonly HomeSender[]>,
): Promise<readonly HomeSender[]> {
  legacy.set(null);
  const senders = await read.catch(() => NO_SENDERS);
  legacy.set(senders);
  return senders;
}

function useLegacyHomeSenders() {
  return useSyncExternalStore(legacy.subscribe, legacy.get, legacy.get);
}

/** Home reads its own registrations again whenever the shade changes (a new home may have just sent). */
const useHomeSenders: (shade: readonly ShadeNotification[]) => readonly HomeSender[] | null =
  process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'
    ? (() => {
        const { useHomeDevice } = require('../homeBoxApp/device') as typeof import('../homeBoxApp/device');
        return function useLiveHomeSenders(shade: readonly ShadeNotification[]): readonly HomeSender[] {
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
        };
      })()
    : useLegacyHomeSenders;

/**
 * What waits on this app's other boxes: in Whombat its other Whombats, seen from the open one (`device`); in Whombat
 * Home its other homes, seen from the open one (`home`). The other product's notifications never count.
 */
export function useElsewhere(device: string | null, home: string | null = null): Elsewhere {
  const address = useSyncExternalStore(pushAddress.subscribe, pushAddress.get, pushAddress.get);
  const shade = useSyncExternalStore(marked.subscribe, marked.get, marked.get);
  const senders = useHomeSenders(shade);
  return useMemo(
    () =>
      elsewhereCounts({
        address,
        shade: senders ? shade : [],
        whombat: device,
        home,
        senders: senders ?? NO_SENDERS,
        product: PRODUCT,
      }),
    [address, shade, device, home, senders],
  );
}

let namesSent: string | null = null;

/**
 * Tells Android which box each code stands for, so a notification says which box sent it when the person has more
 * than one of this app's own: Whombat names its Whombats as the app last listed them, Whombat Home the homes that send
 * to this phone. Only when it changed.
 */
export function sendPushNames(
  whombats: readonly { device: string; name: string }[],
  homes: readonly { device: string; name: string }[],
): void {
  if (Platform.OS !== 'android') return;
  const names = pushNamesOf(pushAddress.get(), PRODUCT === 'home' ? homes : whombats);
  const key = JSON.stringify(names);
  if (key === namesSent) return;
  namesSent = key;
  WhombatLive.setPushNames(names);
}

let homesSent: string | null = null;

/**
 * Tells Android which codes are the homes' that send to this phone, so a home's push without a preview (its own
 * backups, updates and box problems) reads as a home's, also on a phone with homes only: whenever the phone learns
 * its address or a home that sends to it. In Whombat this keeps a household alert an older home still sends here from
 * reading as a Whombat's. Mounted with the shade's reader, which every root has.
 */
export function usePushHomes(): void {
  const address = useSyncExternalStore(pushAddress.subscribe, pushAddress.get, pushAddress.get);
  const shade = useSyncExternalStore(marked.subscribe, marked.get, marked.get);
  const senders = useHomeSenders(shade);
  useEffect(() => {
    if (Platform.OS !== 'android' || !address || !senders) return;
    const codes = homePushCodesOf(address, senders);
    const key = JSON.stringify(codes);
    if (key === homesSent) return;
    homesSent = key;
    WhombatLive.setPushHomes(codes);
  }, [address, senders]);
}
