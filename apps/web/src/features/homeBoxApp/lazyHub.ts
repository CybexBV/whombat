/**
 * Lazy `HomeBoxHub` proxy for Work shells (`ApplianceApp`, `UnifiedApp`).
 *
 * When this browser has no stored Whombat Home boxes and is not opening a Home box or invite,
 * this proxy stays completely free of `@whombat/client/home-box-app`, `./webHub`, and `./hub`,
 * keeping Work-only first loads from downloading the Home client bundle. The moment a Home box
 * is present, added in storage, looked up in the switcher, or opened, the real hub loads on
 * demand and transparently replaces the proxy backing.
 */
import type { HaWhombatSource, HomeBoxEntry, HomeBoxReach } from '@whombat/client/home-box/v2';
import type { HomeSeen } from '@whombat/client/home-box-app';
import type { ApplianceSession } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { readHomePushes, syncHomePushCodes } from './homePushPeek';
import type { HomeBoxHub, HomeBoxHubOptions } from './hub';
import {
  OWN_HOME_BOXES_KEY,
  type OwnHomeBoxPeek,
  peekWebOwnHomeBoxes,
  SAME_PAGE_HOME_BOXES_EVENT,
} from './ownHomesPeek';

export type LazyHomeBoxHubOptions = Omit<
  HomeBoxHubOptions,
  'identity' | 'own' | 'appVersion' | 'deviceName' | 'lang'
>;

export interface LazyHomeBoxHub extends HomeBoxHub {
  /** Resolves with the underlying real `HomeBoxHub`, loading `./webHub` and `./hub` if needed. */
  ensureReady(): Promise<HomeBoxHub>;
  /** Returns the loaded real `HomeBoxHub` synchronously once ready, or null while still unloaded. */
  getReady(): HomeBoxHub | null;
}

const EMPTY_ENTRIES: readonly HomeBoxEntry[] = [];
const EMPTY_HA: readonly [] = [];

/**
 * Pure mirror of `haWhombatConnecting` (from `./hub`) without importing Home modules.
 * Whether the app is still working out a Whombat's role or opening its session.
 */
export function haWhombatConnecting(
  summary: Pick<WhombatPoolSnapshot, 'status' | 'viewerRole'>,
  session: Pick<ApplianceSession, 'state'> | null,
): boolean {
  if (summary.viewerRole === 'member') return false;
  const here = session?.state().status ?? null;
  if (here === 'idle' || here === 'connecting' || summary.status === 'connecting') return true;
  return summary.status === 'open' && (here !== 'open' || summary.viewerRole === null);
}

/**
 * Pure mirror of `assistantDiscoverable` (from `@whombat/client/home-box/v2`) without importing Home modules: one a
 * question may ask, or one this app is let in at (away, or a member's).
 */
function assistantDiscoverable(
  w: Pick<HaWhombatSource, 'owner' | 'connecting' | 'member' | 'enrolled'>,
): boolean {
  return (!w.member && (w.owner || w.connecting === true)) || w.enrolled === true;
}

/** Display name of a Home box entry (mirrors `homeBoxName` without importing Home modules). */
export function homeBoxDisplayName(entry: Pick<HomeBoxEntry, 'name' | 'fingerprint'>): string {
  if (entry.name) return entry.name;
  return entry.fingerprint.split('-').slice(0, 3).join(' ');
}

function peekToEntries(list: readonly OwnHomeBoxPeek[]): readonly HomeBoxEntry[] {
  if (list.length === 0) return EMPTY_ENTRIES;
  return list.map((b) => {
    const reach: HomeBoxReach[] =
      b.ownLink && (b.host || b.device)
        ? [
            {
              route: 'own_link',
              ...(b.host ? { host: b.host } : {}),
              ...(b.device ? { device: b.device } : {}),
            },
          ]
        : [];
    return {
      kind: 'homebox',
      box: b.box,
      fingerprint: b.fingerprint,
      name: b.name,
      state: 'ready',
      until: null,
      reach,
      via: [],
    };
  });
}

let pushCodesSynced = false;

function ensureHomePushCodesSynced(): void {
  if (pushCodesSynced || typeof navigator === 'undefined') return;
  if (Object.keys(readHomePushes()).length === 0) return;
  pushCodesSynced = true;
  syncHomePushCodes();
  navigator.serviceWorker?.addEventListener?.('controllerchange', () => syncHomePushCodes());
}

/** Creates a lazy `HomeBoxHub` that loads `./hub` and `./webHub` only when Home boxes are used. */
export function createLazyHomeBoxHub(options: LazyHomeBoxHubOptions): LazyHomeBoxHub {
  ensureHomePushCodesSynced();
  let real: HomeBoxHub | null = null;
  let loading: Promise<HomeBoxHub> | null = null;
  const listeners = new Set<() => void>();
  const seenListeners = new Set<() => void>();

  // Cached preview entries from localStorage while the real hub is not yet loaded.
  let peekRaw: string | null | undefined;
  let peekEntries: readonly HomeBoxEntry[] = EMPTY_ENTRIES;
  const syncPeek = (): readonly HomeBoxEntry[] => {
    let raw: string | null = null;
    try {
      raw = typeof window !== 'undefined' ? window.localStorage.getItem(OWN_HOME_BOXES_KEY) : null;
    } catch {
      return peekEntries;
    }
    if (raw === peekRaw) return peekEntries;
    peekRaw = raw;
    peekEntries = peekToEntries(peekWebOwnHomeBoxes());
    return peekEntries;
  };
  syncPeek();

  const emit = () => {
    for (const fn of [...listeners]) fn();
  };
  const emitSeen = () => {
    for (const fn of [...seenListeners]) fn();
  };

  const ensureReady = (): Promise<HomeBoxHub> => {
    if (real) return Promise.resolve(real);
    loading ??= Promise.all([import('./hub'), import('./webHub')])
      .then(([{ createHomeBoxHub }, { webHubBasics }]) => {
        const created = createHomeBoxHub({
          ...webHubBasics(),
          ...options,
        });
        real = created;
        created.subscribe(emit);
        created.subscribeSeen?.(emitSeen);
        emit();
        emitSeen();
        return created;
      })
      .catch((err) => {
        loading = null;
        throw err;
      });
    return loading;
  };

  if (typeof window !== 'undefined') {
    const onBoxesChanged = () => {
      if (real) return;
      const before = peekRaw;
      peekRaw = undefined;
      syncPeek();
      if (peekRaw !== before) emit();
    };
    window.addEventListener('storage', (ev) => {
      if (ev.key === OWN_HOME_BOXES_KEY || ev.key === null) onBoxesChanged();
    });
    window.addEventListener(SAME_PAGE_HOME_BOXES_EVENT, onBoxesChanged);
  }

  return {
    ensureReady,
    getReady() {
      return real;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries() {
      return real ? real.entries() : syncPeek();
    },
    connection(box) {
      if (real) return real.connection(box);
      if (syncPeek().some((e) => e.box === box)) void ensureReady();
      return null;
    },
    seen(box): HomeSeen | null {
      return real ? (real.seen?.(box) ?? null) : null;
    },
    subscribeSeen(listener) {
      seenListeners.add(listener);
      return () => {
        seenListeners.delete(listener);
      };
    },
    look() {
      if (real) {
        real.look?.();
        return;
      }
      if (syncPeek().length > 0) {
        void ensureReady().then((hub) => hub.look?.());
      }
    },
    inviteDirect(input) {
      return ensureReady().then((hub) => hub.inviteDirect(input));
    },
    heardOwnLink(box, link) {
      if (real) real.heardOwnLink(box, link);
      else void ensureReady().then((hub) => hub.heardOwnLink(box, link));
    },
    joinCode() {
      return ensureReady().then((hub) => hub.joinCode());
    },
    remember(box) {
      if (real) real.remember(box);
      else void ensureReady().then((hub) => hub.remember(box));
    },
    rename(box, name) {
      if (real) real.rename(box, name);
      else void ensureReady().then((hub) => hub.rename(box, name));
    },
    forget(box) {
      if (real) real.forget(box);
      else void ensureReady().then((hub) => hub.forget(box));
    },
    refresh() {
      if (real) real.refresh();
      else options.refresh?.();
    },
    open(box, path) {
      if (real) real.open(box, path);
      else options.open(box, path);
    },
    openWhombat(device, path) {
      if (real) real.openWhombat(device, path);
      else options.openWhombat(device, path);
    },
    haWhombats() {
      return real ? real.haWhombats() : EMPTY_HA;
    },
    assistantSources() {
      if (real) return real.assistantSources?.() ?? EMPTY_HA;
      return (options.whombats?.() ?? EMPTY_HA).filter(assistantDiscoverable);
    },
    haLooking() {
      return real ? real.haLooking() : false;
    },
    holdWhombats() {
      if (real) real.holdWhombats();
      else options.holdWhombats?.();
    },
  };
}

/** Lazy hub on a page holding one Whombat (`ApplianceApp`): loads Home hub only when Home boxes exist or are used. */
export function lazySingleWhombatHomeBoxHub(): LazyHomeBoxHub {
  return createLazyHomeBoxHub({
    open: () => {},
    openWhombat: () => {},
  });
}

/** Returns the loaded `HomeBoxHub` synchronously, or null while a `LazyHomeBoxHub` has not loaded yet. */
export function getReadyHomeBoxHub(hub: HomeBoxHub | null | undefined): HomeBoxHub | null {
  if (!hub) return null;
  if ('getReady' in hub && typeof (hub as LazyHomeBoxHub).getReady === 'function') {
    return (hub as LazyHomeBoxHub).getReady();
  }
  return hub;
}

/** Ensures a `HomeBoxHub` has loaded its real backing if it is a `LazyHomeBoxHub`. */
export function ensureHomeBoxHubReady(hub: HomeBoxHub | null | undefined): Promise<HomeBoxHub | undefined> {
  if (!hub) return Promise.resolve(undefined);
  if ('ensureReady' in hub && typeof (hub as LazyHomeBoxHub).ensureReady === 'function') {
    return (hub as LazyHomeBoxHub).ensureReady();
  }
  return Promise.resolve(hub);
}
