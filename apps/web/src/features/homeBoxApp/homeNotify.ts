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
  homePushArrived,
  homeWebPushToken,
  type NotifyRegisterOutput,
  registerHomeNotify,
  unregisterHomeNotify,
} from '@whombat/client/home-box-app';
import { readPushTap } from '../../managed/webPush';
import {
  getExistingSubscription,
  isPushSupported,
  registerServiceWorker,
  subscribePush,
} from '../../push/webPush';
import {
  beginHomePushRegistration,
  homeNotificationCounts,
  homePushCodes,
  readHomePushes,
  type SavedHomePush,
  stopHomePushCodes,
  syncHomePushCodes,
  writeHomePush,
} from './homePushPeek';

export { homeNotificationCounts, homePushCodes, readHomePushes, type SavedHomePush, syncHomePushCodes };

const KEY = 'whombat:home-push';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

const local = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/**
 * The Home box a tapped message came from (`/?push=<kind>&ref=…&from=…`), with its kind and the push's ref (an incident
 * alert opens by it, on that Home box only); null for any other page.
 */
export function homePushTapOf(search: string, storage: Storage | null = local()): HomeAlertTap | null {
  const tap = readPushTap(search);
  if (!tap?.from) return null;
  let matched: HomeAlertTap | null = null;
  for (const [box, saved] of Object.entries(readHomePushes(storage))) {
    if (!saved.device || !homeBoxOfPushFrom(saved.endpoint, tap.from, [{ box, device: saved.device }]))
      continue;
    if (matched) return null;
    matched = { box, kind: tap.kind, ref: tap.ref };
  }
  return matched;
}

/** A tapped message waiting for its Home box's pages to open it. */
let pendingTap: (HomeAlertTap & { address: string }) | null = null;

function cancelHomeTap() {
  pendingTap = null;
  window.removeEventListener('popstate', cancelHomeTap);
  window.removeEventListener('whombat:navigate', checkHomeTap);
}

function checkHomeTap() {
  if (pendingTap?.address !== window.location.href) cancelHomeTap();
}

export function holdHomePushTap(tap: HomeAlertTap): void {
  pendingTap = { ...tap, address: window.location.href };
  window.addEventListener('whombat:navigate', checkHomeTap);
  window.addEventListener('popstate', cancelHomeTap);
}

/** The tap waiting for this Home box, taken once: another Home box's pages never take it. */
export function takeHomePushTap(box: string): { kind: string; ref: string | null } | null {
  checkHomeTap();
  if (pendingTap?.box !== box) return null;
  const { kind, ref } = pendingTap;
  homePushArrived(ref);
  cancelHomeTap();
  return { kind, ref };
}

/**
 * A tapped message from a Home box, at the page's start (`/?push=…&from=…`): its Home box's pages open in its place,
 * and they open the message once the session is up. False when the page isn't one.
 */
export function openHomePushTap(): boolean {
  if (!['/', '/homebox'].includes(window.location.pathname)) return false;
  const tap = homePushTapOf(window.location.search);
  if (!tap) return false;
  window.history.replaceState(null, '', homeBoxPath(tap.box));
  holdHomePushTap(tap);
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
  const current = beginHomePushRegistration(input.box);
  const registration = await registerServiceWorker();
  const sub =
    (await registration.pushManager.getSubscription()) ?? (await subscribePush(registration, input.vapidKey));
  if (!current()) throw new DOMException('Registration cancelled', 'AbortError');
  return registerHomeSubscription(input.app, input.box, sub.toJSON(), current);
}

/** Gives the Home box this browser's subscription again (a new session, a new endpoint) and keeps its answer. */
export async function registerHomeSubscription(
  app: HomeAppApi,
  box: string,
  sub: PushSubscriptionJSON,
  current = beginHomePushRegistration(box),
): Promise<NotifyRegisterOutput> {
  const token = homeWebPushToken(sub);
  if (!token) throw new Error('incomplete subscription');
  const out = await registerHomeNotify(app, token);
  if (current()) writeHomePush(box, { endpoint: token.token, ...(out.device && { device: out.device }) });
  return out;
}

/** While the Home box's pages are open and this browser is on: the current subscription, given again. */
export async function refreshHomeWebPush(app: HomeAppApi, box: string): Promise<NotifyRegisterOutput | null> {
  if (!readHomePushes()[box]) return null;
  const current = beginHomePushRegistration(box);
  const sub = await getExistingSubscription().catch(() => null);
  if (!current()) return null;
  if (!sub) {
    // The browser dropped it (permission taken back): this Home box sends here no more.
    await disableHomeWebPush(app, box);
    return null;
  }
  return registerHomeSubscription(app, box, sub.toJSON(), current);
}

/** Takes this browser off the Home box's messages; the subscription stays for the Whombats that use it. */
export async function disableHomeWebPush(app: HomeAppApi | null, box: string): Promise<void> {
  if (pendingTap?.box === box) cancelHomeTap();
  writeHomePush(box, null);
  if (app) await unregisterHomeNotify(app);
}

/**
 * Signing out: this browser forgets every Home box's messages and drops its subscription, so no Home box reaches it
 * again (control tells each Home box the endpoint is gone at its next message). Nothing to do when none was on.
 */
export async function forgetHomeWebPushes(storage: Storage | null = local()): Promise<void> {
  if (pendingTap) cancelHomeTap();
  stopHomePushCodes();
  if (Object.keys(readHomePushes(storage)).length === 0) return;
  try {
    storage?.removeItem(KEY);
  } catch {
    // nothing kept
  }
  syncHomePushCodes(null);
  const sub = await getExistingSubscription().catch(() => null);
  await sub?.unsubscribe().catch(() => false);
}
