/**
 * Browser notifications for a managed Whombat (MA-18, CT-42; AP-29): the browser subscribes with control's VAPID
 * key, registers the subscription with control over the cloud session (`push.register {platform: 'webpush'}`),
 * and gives the opaque handle to its appliance over the secure session (`push.handles.set`). Control sends a
 * generic payload (`{title, body, kind, ref}`, encrypted to the subscription); the service worker shows it and a
 * click opens `/?push=<kind>&ref=<ref>`, which the app resolves through the session.
 */

import type { AvatarLook } from '@whombat/avatars';
import { avatarUrl } from '@whombat/avatars/urls';
import type { WhombatClient } from '@whombat/client';
import {
  type ControlApi,
  clearPush,
  ensurePushHandle,
  type PushStore,
  pushFromCode,
  type SavedPush,
  tellAppliance,
} from '@whombat/client/managed/boot';
import { type ApplianceSession, sessionOps } from '@whombat/client/session/boot';
import { BOX_WEBPUSH_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { announceSignOut } from '../app/boot/signedOutElsewhere';

const KEY = 'whombat:push';
const DEVICE_MAP_KEY = 'whombat:push-devices';
/** Sentinel `SavedPush.handle` indicating box-proxied Web Push (`push.token.set` via each Whombat's own Link). */
export const BOX_LINK_PUSH_HANDLE = 'box-link';

type PushStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Synchronous read of this browser's stored push registration (used on initial render to route `?from=` without race). */
export function readSavedPushSync(
  storage: PushStorage | (() => PushStorage) = () => window.localStorage,
): SavedPush | null {
  try {
    const reach = typeof storage === 'function' ? storage : () => storage;
    const raw = reach().getItem(KEY);
    return raw ? (JSON.parse(raw) as SavedPush) : null;
  } catch {
    return null;
  }
}

/**
 * This browser's push registration in local storage, reached when used (reaching it may throw, AP-594): unreadable is
 * none; a write that fails rejects (never pretends it was saved), and the callers that only tidy up ignore that.
 */
export function localPushStore(
  storage: PushStorage | (() => PushStorage) = () => window.localStorage,
): PushStore {
  const reach = typeof storage === 'function' ? storage : () => storage;
  return {
    async get() {
      try {
        const raw = reach().getItem(KEY);
        return raw ? (JSON.parse(raw) as SavedPush) : null;
      } catch {
        return null;
      }
    },
    async set(value) {
      reach().setItem(KEY, JSON.stringify(value));
    },
    async remove() {
      reach().removeItem(KEY);
    },
  };
}

export interface ManagedWebPush {
  /** Control's VAPID key, or null when control has none (browser notifications aren't offered then). */
  vapidKey(): Promise<string | null>;
  /** Whether this browser's current subscription is registered and this appliance has its handle. */
  registered(endpoint: string | null): Promise<boolean>;
  enable(subscription: PushSubscriptionJSON): Promise<void>;
  disable(): Promise<void>;
}

export function createManagedWebPush(input: {
  control: ControlApi;
  session: ApplianceSession;
  device: string;
  store?: PushStore;
}): ManagedWebPush {
  const store = input.store ?? localPushStore();
  let vapid: Promise<string | null> | null = null;
  return {
    vapidKey() {
      vapid ??= input.control.pushVapidKey().catch(() => null);
      return vapid;
    },
    async registered(endpoint) {
      const saved = await store.get();
      return !!endpoint && saved?.address === endpoint && saved.appliances.includes(input.device);
    },
    async enable(sub) {
      if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys.auth) throw new Error('incomplete subscription');
      const saved = await ensurePushHandle(input.control, store, {
        platform: 'webpush',
        subscription: {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
          expirationTime: sub.expirationTime ?? null,
        },
      });
      await tellAppliance(input.session, store, input.device, saved);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('whombat:push-changed'));
      }
    },
    disable: () => clearPush(input.control, store, input.session),
  };
}

/** The tap the service worker opened (`/?push=<kind>&ref=<ref>[&from=<from>]`), if this page is one. */
export function readPushTap(
  search: string,
): { kind: string; ref: string; from?: string; burrow?: string } | null {
  const params = new URLSearchParams(search);
  const kind = params.get('push');
  const ref = params.get('ref');
  if (!kind || !/^[a-z]{1,20}$/.test(kind) || !ref) return null;
  if (['push', 'ref', 'from', 'burrow'].some((key) => params.getAll(key).length > 1)) return null;
  const rawFrom = params.get('from');
  const burrow = params.get('burrow');
  if (burrow !== null) {
    return kind === 'direct' &&
      rawFrom === null &&
      /^ntf_[\w-]{1,64}$/.test(ref) &&
      /^[a-z0-9][a-z0-9-]{0,62}$/.test(burrow)
      ? { kind, ref, burrow }
      : null;
  }
  if (!/^[A-Za-z0-9_-]{22,43}$/.test(ref)) return null;
  if (rawFrom === null) return { kind, ref };
  return /^[A-Za-z0-9_-]{16,43}$/.test(rawFrom) ? { kind, ref, from: rawFrom } : null;
}

export function readPushDeviceMapSync(
  storage: PushStorage | (() => PushStorage) = () => window.localStorage,
): Record<string, string> {
  try {
    const reach = typeof storage === 'function' ? storage : () => storage;
    const raw = reach().getItem(DEVICE_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function savePushDeviceId(
  localDevice: string,
  controlDevice: string | undefined,
  storage: PushStorage | (() => PushStorage) = () => window.localStorage,
): void {
  if (!controlDevice) return;
  try {
    const reach = typeof storage === 'function' ? storage : () => storage;
    const map = readPushDeviceMapSync(reach);
    if (map[localDevice] === controlDevice) return;
    map[localDevice] = controlDevice;
    reach().setItem(DEVICE_MAP_KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable; SW prefixing and tap matching still work whenever `localDevice === controlDevice`.
  }
}

export function clearPushDeviceMap(
  storage: PushStorage | (() => PushStorage) = () => window.localStorage,
): void {
  try {
    const reach = typeof storage === 'function' ? storage : () => storage;
    reach().removeItem(DEVICE_MAP_KEY);
  } catch {
    // nothing kept
  }
}

/**
 * Registers this browser's active Web Push subscription on one Whombat via `push.token.set` (minor >= 89),
 * records Control's device ID for `from`-code matching, and adds `device` to the saved `box-link` push record.
 */
export async function registerBoxLinkWebPush(
  session: ApplianceSession,
  store: PushStore,
  device: string,
  sub: PushSubscriptionJSON,
  deviceStorage?: PushStorage | (() => PushStorage),
): Promise<SavedPush> {
  if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys.auth) throw new Error('incomplete subscription');
  const out = await sessionOps.pushTokenSet(session, {
    platform: 'webpush',
    token: sub.endpoint,
    appId: 'webpush',
    webPush: {
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      expirationTime: sub.expirationTime ?? null,
    },
  });
  savePushDeviceId(device, out.device, deviceStorage);
  const existing = await store.get();
  const prevAppliances =
    existing?.address === sub.endpoint && existing.handle === BOX_LINK_PUSH_HANDLE ? existing.appliances : [];
  const next: SavedPush = {
    platform: 'webpush',
    address: sub.endpoint,
    handle: BOX_LINK_PUSH_HANDLE,
    appliances: prevAppliances.includes(device) ? prevAppliances : [...prevAppliances, device],
  };
  await store.set(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('whombat:push-changed'));
  }
  return next;
}

/**
 * Browser notifications on `app.whombat.com` without a Control login (passkey-only owners & invited members):
 * fetches Control's shared public VAPID key once and hands the subscription to each Whombat over its E2E session
 * (`push.token.set`, minor >= 89). Falls back to `fallback` (single-box `createBoxWebPush`) when a Whombat is on an
 * older protocol minor (< 89).
 */
export function createBoxLinkWebPush(input: {
  pushVapidKey: () => Promise<string | null>;
  session: ApplianceSession;
  device: string;
  fallback?: ManagedWebPush;
  store?: PushStore;
  deviceStorage?: PushStorage | (() => PushStorage);
}): ManagedWebPush {
  const store = input.store ?? localPushStore();
  let vapid: Promise<string | null> | null = null;
  const isOlderBox = (): boolean => {
    const s = input.session.state();
    return s.status === 'open' && !protocolAtLeast(s.info.protocol, BOX_WEBPUSH_MINOR);
  };
  return {
    vapidKey() {
      if (isOlderBox()) return input.fallback ? input.fallback.vapidKey() : Promise.resolve(null);
      vapid ??= input.pushVapidKey().catch(() => null);
      return vapid;
    },
    async registered(endpoint) {
      if (isOlderBox()) return input.fallback ? input.fallback.registered(endpoint) : false;
      const saved = await store.get();
      return (
        !!endpoint &&
        saved?.address === endpoint &&
        saved.handle === BOX_LINK_PUSH_HANDLE &&
        saved.appliances.includes(input.device)
      );
    },
    async enable(sub) {
      if (isOlderBox()) {
        if (input.fallback) return input.fallback.enable(sub);
        throw new Error('this Whombat needs an update for browser notifications');
      }
      await registerBoxLinkWebPush(input.session, store, input.device, sub, input.deviceStorage);
    },
    async disable() {
      if (isOlderBox()) {
        if (input.fallback) return input.fallback.disable();
        return;
      }
      await sessionOps.pushTokenClear(input.session).catch(() => {});
      await store.remove().catch(() => {});
      clearPushDeviceMap(input.deviceStorage);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('whombat:push-changed'));
      }
    },
  };
}

/** Only a unique local pin may stand for a Control id. A real id takes precedence over any
 * stale alias while Link reconciles the directory. Use the same rule for the preview and click. */
function pushAliases(devices: readonly string[], deviceMap: Record<string, string>) {
  const known = new Set(devices);
  const owners = new Map<string, string | null>();
  for (const device of known) {
    const mapped = deviceMap[device];
    if (typeof mapped !== 'string' || !mapped || known.has(mapped)) continue;
    owners.set(mapped, owners.has(mapped) ? null : device);
  }
  return owners;
}

/** Matches a push notification's opaque `from` code back to a known Whombat device id. */
export function resolvePushFromDevice(
  subscriptionEndpoint: string | null | undefined,
  from: string | undefined,
  devices: readonly string[],
  deviceMap: Record<string, string> = readPushDeviceMapSync(),
): string | null {
  if (!subscriptionEndpoint || !from) return null;
  for (const device of devices) if (pushFromCode(subscriptionEndpoint, device) === from) return device;
  for (const [mapped, device] of pushAliases(devices, deviceMap)) {
    if (device && pushFromCode(subscriptionEndpoint, mapped) === from) return device;
  }
  return null;
}

/**
 * The agent's picture a notification from its Whombat shows: its bust, as a path on this page's origin (the service
 * worker takes nothing else). Null when the picture isn't served from here.
 */
export function pushIconPath(
  look: AvatarLook | null | undefined,
  origin: string | undefined = typeof location === 'undefined' ? undefined : location.origin,
): string | null {
  if (!origin) return null;
  try {
    const url = new URL(avatarUrl('idle', PUSH_ICON_SIZE, 'bust', look), origin);
    return url.origin === origin ? url.pathname : null;
  } catch {
    return null;
  }
}

/** The notification picture's size: the bust's smaller file, which notifications scale down. */
const PUSH_ICON_SIZE = 48;

/** A home's pushes carry a house in place of an agent's picture (a path on this page's origin). */
export const HOME_PUSH_ICON = '/home-icon-192.png';

/** A box whose pushes the service worker names: a Whombat (its agent's picture) or a home (the house). */
export interface PushBoxName {
  /** The id control knows the box by. */
  device: string;
  name: string;
  look?: AvatarLook | null;
  home?: boolean;
  /** The push address the box sends to, when it isn't this browser's own subscription (a home's, saved apart). */
  endpoint?: string;
}

/**
 * Shares the local `{ [fromCode]: boxName }` map with the service worker so a person with more than one box (Whombats
 * and homes together) sees on each notification which box sent it, whenever previews are enabled, without sending
 * names to control; and `{ [fromCode]: path }` of each Whombat's agent's picture, or the house for a home, as its
 * notifications' icon (agent-looks.md).
 */
export function syncPushWhombatNames(
  subscriptionEndpoint: string | null | undefined,
  boxes: readonly PushBoxName[],
  deviceMap: Record<string, string> = readPushDeviceMapSync(),
  iconOf: (look: AvatarLook | null | undefined) => string | null = pushIconPath,
): void {
  if (!subscriptionEndpoint || typeof navigator === 'undefined') return;
  const controller = navigator.serviceWorker?.controller;
  if (!controller) return;
  controller.postMessage({
    type: 'whombats',
    ...pushBoxNames(subscriptionEndpoint, boxes, deviceMap, iconOf),
  });
}

/** The service worker's name and picture maps, by each box's code: empty with one box (nothing to tell apart). */
export function pushBoxNames(
  subscriptionEndpoint: string,
  boxes: readonly PushBoxName[],
  deviceMap: Record<string, string>,
  iconOf: (look: AvatarLook | null | undefined) => string | null = pushIconPath,
): { names: Record<string, string>; icons: Record<string, string> } {
  const names: Record<string, string> = {};
  const icons: Record<string, string> = {};
  if (boxes.length > 1) {
    const aliases = pushAliases(
      boxes.map((box) => box.device),
      deviceMap,
    );
    for (const box of boxes) {
      const icon = box.home ? HOME_PUSH_ICON : iconOf(box.look);
      const endpoint = box.endpoint ?? subscriptionEndpoint;
      const codes = [pushFromCode(endpoint, box.device)];
      const mapped = box.home ? undefined : deviceMap[box.device];
      if (mapped && aliases.get(mapped) === box.device) codes.push(pushFromCode(endpoint, mapped));
      for (const code of codes) {
        names[code] = box.name;
        if (icon) icons[code] = icon;
      }
    }
  }
  return { names, icons };
}

/**
 * Where the service worker keeps what the page told it (`public/sw.js`: `LOCALE_CACHE` and its entries). The page
 * reaches the same cache, so a sign-out empties it even when no worker is running to hear the message.
 */
export const WORKER_CACHE = 'whombat-sw-locale';
/** The entries of `WORKER_CACHE` that name boxes: their names, their pictures and which codes are homes'. */
export const WORKER_BOX_ENTRIES: readonly string[] = [
  '/__whombat-whombats',
  '/__whombat-whombat-icons',
  '/__whombat-homes',
];

/** Empties the worker's kept names, pictures and homes; the language stays (it isn't the person's). */
async function forgetWorkerCopies(): Promise<void> {
  if (typeof caches === 'undefined') return;
  if (!(await caches.has(WORKER_CACHE))) return;
  const cache = await caches.open(WORKER_CACHE);
  await Promise.all(WORKER_BOX_ENTRIES.map((entry) => cache.delete(entry)));
}

/**
 * Signing out, in either product (one origin, one browser): the service worker forgets each box's name and picture and
 * which codes are homes', and the notifications this browser still shows are put away, so the next person here sees
 * none of them. Told to the worker that controls the page and to the active one, which a page it doesn't control yet
 * (the first visit, a hard reload) reaches only through its registration; what it kept is emptied from here too. Both
 * products' sign-outs come here once the account's token and the browser's list are gone, so the browser's other tabs
 * and windows of either product start again signed out from here as well.
 */
export function clearPushWhombatNames(): void {
  clearPushDeviceMap();
  announceSignOut();
  void forgetWorkerCopies().catch(() => {
    // Storage blocked: nothing was kept there.
  });
  const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (!workers) return;
  const forget = (worker: ServiceWorker | null | undefined) => {
    worker?.postMessage({ type: 'whombats', names: {}, icons: {} });
    worker?.postMessage({ type: 'homes', homes: [] });
  };
  const controller = workers.controller;
  forget(controller);
  void (async () => {
    const registration = await workers.getRegistration?.('/sw.js');
    if (!registration) return;
    if (registration.active && registration.active !== controller) forget(registration.active);
    for (const shown of await registration.getNotifications()) shown.close();
  })().catch(() => {
    // Blocked service workers: nothing was kept or shown through them.
  });
}

/**
 * Browser notifications from the box itself (Whombat hermes-engine.md HE-61; contracts CT-1307; hermes-engine-app.md
 * AP-5428): where no control is behind the page — the box's own page — and the page is secure (its Tailscale page, or
 * `localhost`), the browser subscribes with the box's own VAPID key (`devices.vapidKey` over the session) and registers
 * the subscription with the box (`devices.register`), which sends the notifications. A box without a key of its own
 * (`push.web_unavailable`) offers none.
 */
/** Whether this browser already holds a box-direct push registration for `applianceId` (or the legacy box key). */
export function hasSavedBoxPush(applianceId?: string, store?: PushStorage): boolean {
  try {
    const reach = store ?? window.localStorage;
    const key = applianceId ? `${BOX_KEY}:${applianceId}` : BOX_KEY;
    return Boolean(reach.getItem(key));
  } catch {
    return false;
  }
}

export function createBoxWebPush(input: {
  client: WhombatClient | (() => WhombatClient);
  /** Optional appliance id to isolate direct-box push registrations on shared hosted origins. */
  applianceId?: string;
  /** When true, allows viewing and disabling an already-enabled subscription without re-enabling alongside other boxes. */
  disableOnly?: boolean;
  store?: PushStorage;
}): ManagedWebPush {
  const client = () => (typeof input.client === 'function' ? input.client() : input.client);
  const reach = () => input.store ?? window.localStorage;
  const storageKey = input.applianceId ? `${BOX_KEY}:${input.applianceId}` : BOX_KEY;
  let vapid: Promise<string | null> | null = null;
  const saved = (): { endpoint: string; deviceId: string } | null => {
    try {
      const raw = reach().getItem(storageKey);
      return raw ? (JSON.parse(raw) as { endpoint: string; deviceId: string }) : null;
    } catch {
      return null;
    }
  };
  return {
    vapidKey() {
      if (input.disableOnly && !saved()) return Promise.resolve(null);
      vapid ??= client()
        .devices.vapidKey({})
        .then(
          (r) => r.publicKey,
          () => null,
        );
      return vapid;
    },
    async registered(endpoint) {
      return !!endpoint && saved()?.endpoint === endpoint;
    },
    async enable(sub) {
      if (input.disableOnly) throw new Error('direct box push is disabled with multiple Whombats');
      if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys.auth) throw new Error('incomplete subscription');
      const r = await client().devices.register({
        body: {
          platform: 'web',
          provider: 'webpush',
          token: sub.endpoint,
          webPush: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
        },
      });
      if (r.status !== 'ok') throw new Error('not registered');
      try {
        reach().setItem(storageKey, JSON.stringify({ endpoint: sub.endpoint, deviceId: r.data.device.id }));
      } catch {
        // Not remembered: the next visit asks the browser again.
      }
    },
    async disable() {
      const s = saved();
      if (s)
        await client()
          .devices.remove({ params: { deviceId: s.deviceId } })
          .catch(() => {});
      try {
        reach().removeItem(storageKey);
      } catch {
        // nothing kept
      }
    },
  };
}

const BOX_KEY = 'whombat:box-push';
