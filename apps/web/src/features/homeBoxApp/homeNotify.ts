/**
 * Browser messages from a Home box (Home API 2.8; docs/decisions/home.md): only when the person turns them on for this
 * browser, it subscribes with control's VAPID key (the subscription a Whombat's notifications already use, when there
 * is one) and hands it to the Home box in their sealed session (`notify.register`). This browser remembers, per Home
 * box, the endpoint it gave and the id control knows the box by, so a tapped message (`/?push=…&from=…`) finds its Home
 * box. Turning them off, or forgetting the Home box, takes the browser off (`notify.unregister`) and keeps the
 * subscription itself for the Whombats that use it.
 */
import {
  type HomeAlertTap,
  type HomeAppApi,
  homeBoxOfPushFrom,
  homeBoxPath,
  homeWebPushToken,
  type NotifyRegisterOutput,
  registerHomeNotify,
  unregisterHomeNotify,
} from '@whombat/client/home-box-app';
import { pushFromCode } from '@whombat/client/managed';
import { readPushTap } from '../../managed/webPush';
import {
  getExistingSubscription,
  isPushSupported,
  registerServiceWorker,
  subscribePush,
} from '../../push/webPush';

const KEY = 'whombat:home-push';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** What this browser gave one Home box. */
export interface SavedHomePush {
  endpoint: string;
  /** The id control knows the Home box by; absent while its own Link is off. */
  device?: string;
}

const local = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** Every Home box this browser gets messages from. Unreadable is none. */
export function readHomePushes(storage: Storage | null = local()): Record<string, SavedHomePush> {
  try {
    const raw = storage?.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, SavedHomePush> = {};
    for (const [box, v] of Object.entries(parsed as Record<string, unknown>)) {
      const saved = v as Partial<SavedHomePush> | null;
      if (typeof saved?.endpoint !== 'string') continue;
      out[box] = {
        endpoint: saved.endpoint,
        ...(typeof saved.device === 'string' && { device: saved.device }),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeHomePush(box: string, value: SavedHomePush | null, storage: Storage | null = local()): void {
  try {
    const all = readHomePushes(storage);
    if (value) all[box] = value;
    else delete all[box];
    if (Object.keys(all).length === 0) storage?.removeItem(KEY);
    else storage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Not remembered: the switch shows off and the person turns it on again.
  }
  syncHomePushCodes(storage);
}

/** This browser's code for each Home box it takes messages from: what that box's pushes carry as `from`. */
export function homePushCodes(storage: Storage | null = local()): string[] {
  const codes: string[] = [];
  for (const saved of Object.values(readHomePushes(storage)))
    if (saved.device) codes.push(pushFromCode(saved.endpoint, saved.device));
  return codes;
}

/**
 * Tells the service worker which codes are homes', so a home's push without a preview (its own backups, updates and
 * box problems) reads as a home's. Send the list on page load, on a change and when a new worker takes over.
 */
export function syncHomePushCodes(storage: Storage | null = local()): void {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'homes', homes: homePushCodes(storage) });
  } catch {
    // The browser can block access to service workers.
  }
}

/**
 * The Home box a tapped message came from (`/?push=<kind>&ref=…&from=…`), with its kind and the push's ref (an incident
 * alert opens by it, on that Home box only); null for any other page.
 */
export function homePushTapOf(search: string, storage: Storage | null = local()): HomeAlertTap | null {
  const tap = readPushTap(search);
  if (!tap?.from) return null;
  for (const [box, saved] of Object.entries(readHomePushes(storage))) {
    if (!saved.device) continue;
    if (homeBoxOfPushFrom(saved.endpoint, tap.from, [{ box, device: saved.device }]))
      return { box, kind: tap.kind, ref: tap.ref };
  }
  return null;
}

/** The code a shown notification's address carries (`/?push=…&from=…`), or null. */
function fromOfPath(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const query = path.indexOf('?');
  const from = query < 0 ? null : new URLSearchParams(path.slice(query + 1)).get('from');
  return from && /^[A-Za-z0-9_-]{16,43}$/.test(from) ? from : null;
}

/** The notifications this browser can still see, as the service worker shows them. */
type ShownNotification = Pick<Notification, 'data'>;

/**
 * What waits on each home this browser takes messages from, by the home's key: the notifications it sent that this
 * browser still shows (not tapped or put away), as the phone counts a home's in its shade (docs/decisions/multi-box.md).
 * Empty without homes, a worker or what it shows.
 */
export async function homeNotificationCounts(
  storage: Storage | null = local(),
  shown: () => Promise<readonly ShownNotification[]> = shownNotifications,
): Promise<Record<string, number>> {
  const byCode = new Map<string, string>();
  for (const [box, saved] of Object.entries(readHomePushes(storage)))
    if (saved.device) byCode.set(pushFromCode(saved.endpoint, saved.device), box);
  if (byCode.size === 0) return {};
  const counts: Record<string, number> = {};
  for (const n of await shown().catch(() => [])) {
    const from = fromOfPath((n.data as { path?: unknown } | null | undefined)?.path);
    const box = from ? byCode.get(from) : undefined;
    if (box) counts[box] = (counts[box] ?? 0) + 1;
  }
  return counts;
}

async function shownNotifications(): Promise<readonly ShownNotification[]> {
  const registration = await navigator.serviceWorker?.getRegistration();
  return (await registration?.getNotifications()) ?? [];
}

/** A tapped message waiting for its Home box's pages to open it. */
let pendingTap: HomeAlertTap | null = null;

export function holdHomePushTap(tap: HomeAlertTap): void {
  pendingTap = tap;
}

/** The tap waiting for this Home box, taken once: another Home box's pages never take it. */
export function takeHomePushTap(box: string): { kind: string; ref: string | null } | null {
  if (pendingTap?.box !== box) return null;
  const { kind, ref } = pendingTap;
  pendingTap = null;
  return { kind, ref };
}

/**
 * A tapped message from a Home box, at the page's start (`/?push=…&from=…`): its Home box's pages open in its place,
 * and they open the message once the session is up. False when the page isn't one.
 */
export function openHomePushTap(): boolean {
  const tap = homePushTapOf(window.location.search);
  if (!tap) return false;
  holdHomePushTap(tap);
  window.history.replaceState(null, '', homeBoxPath(tap.box));
  return true;
}

/** Why this browser can't take messages, or null when it can. */
export function homeWebPushBlocked(vapid: boolean): 'unavailable' | 'denied' | null {
  if (!vapid || !isPushSupported() || typeof window === 'undefined' || !window.isSecureContext)
    return 'unavailable';
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') return 'denied';
  return null;
}

/** Whether this browser gave this Home box its current subscription. */
export async function homeWebPushOn(box: string): Promise<boolean> {
  const saved = readHomePushes()[box];
  if (!saved) return false;
  const sub = await getExistingSubscription().catch(() => null);
  return sub?.endpoint === saved.endpoint;
}

/**
 * Turns this browser's messages from the Home box on: the browser's own question (from a tap), the subscription with
 * control's key, and the Home box's answer kept.
 */
export async function enableHomeWebPush(input: {
  app: HomeAppApi;
  box: string;
  vapidKey: string;
}): Promise<NotifyRegisterOutput> {
  const registration = await registerServiceWorker();
  const sub =
    (await registration.pushManager.getSubscription()) ?? (await subscribePush(registration, input.vapidKey));
  return registerHomeSubscription(input.app, input.box, sub.toJSON());
}

/** Gives the Home box this browser's subscription again (a new session, a new endpoint) and keeps its answer. */
export async function registerHomeSubscription(
  app: HomeAppApi,
  box: string,
  sub: PushSubscriptionJSON,
): Promise<NotifyRegisterOutput> {
  const token = homeWebPushToken(sub);
  if (!token) throw new Error('incomplete subscription');
  const out = await registerHomeNotify(app, token);
  writeHomePush(box, { endpoint: token.token, ...(out.device && { device: out.device }) });
  return out;
}

/** While the Home box's pages are open and this browser is on: the current subscription, given again. */
export async function refreshHomeWebPush(app: HomeAppApi, box: string): Promise<NotifyRegisterOutput | null> {
  if (!readHomePushes()[box]) return null;
  const sub = await getExistingSubscription().catch(() => null);
  if (!sub) {
    // The browser dropped it (permission taken back): this Home box sends here no more.
    await disableHomeWebPush(app, box);
    return null;
  }
  return registerHomeSubscription(app, box, sub.toJSON());
}

/** Takes this browser off the Home box's messages; the subscription stays for the Whombats that use it. */
export async function disableHomeWebPush(app: HomeAppApi | null, box: string): Promise<void> {
  if (app) await unregisterHomeNotify(app);
  writeHomePush(box, null);
}

/**
 * Signing out: this browser forgets every Home box's messages and drops its subscription, so no Home box reaches it
 * again (control tells each Home box the endpoint is gone at its next message). Nothing to do when none was on.
 */
export async function forgetHomeWebPushes(storage: Storage | null = local()): Promise<void> {
  if (Object.keys(readHomePushes(storage)).length === 0) return;
  try {
    storage?.removeItem(KEY);
  } catch {
    // nothing kept
  }
  syncHomePushCodes(storage);
  const sub = await getExistingSubscription().catch(() => null);
  await sub?.unsubscribe().catch(() => false);
}
