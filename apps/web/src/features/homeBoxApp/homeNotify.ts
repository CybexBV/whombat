/**
 * Browser messages from a Home box (Home API 2.8; docs/decisions/home.md): only when the person turns them on for this
 * browser, it subscribes with control's VAPID key (the subscription a Whombat's notifications already use, when there
 * is one) and hands it to the Home box in their sealed session (`notify.register`). This browser remembers, per Home
 * box, the endpoint it gave and the id control knows the box by, so a tapped message (`/?push=…&from=…`) finds its Home
 * box. Turning them off, or forgetting the Home box, takes the browser off (`notify.unregister`) and keeps the
 * subscription itself for the Whombats that use it.
 */
import {
  type HomeAppApi,
  homeBoxOfPushFrom,
  homeBoxPath,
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
}

/** The Home box a tapped message came from (`/?push=<kind>&ref=…&from=…`), with its kind; null for any other page. */
export function homePushTapOf(
  search: string,
  storage: Storage | null = local(),
): { box: string; kind: string } | null {
  const tap = readPushTap(search);
  if (!tap?.from) return null;
  for (const [box, saved] of Object.entries(readHomePushes(storage))) {
    if (!saved.device) continue;
    if (homeBoxOfPushFrom(saved.endpoint, tap.from, [{ box, device: saved.device }]))
      return { box, kind: tap.kind };
  }
  return null;
}

/** A tapped message waiting for its Home box's pages to open it. */
let pendingTap: { box: string; kind: string } | null = null;

export function holdHomePushTap(tap: { box: string; kind: string }): void {
  pendingTap = tap;
}

/** The tap waiting for this Home box, taken once. */
export function takeHomePushTap(box: string): string | null {
  if (pendingTap?.box !== box) return null;
  const { kind } = pendingTap;
  pendingTap = null;
  return kind;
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
  writeHomePush(box, null);
  if (app) await unregisterHomeNotify(app);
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
  const sub = await getExistingSubscription().catch(() => null);
  await sub?.unsubscribe().catch(() => false);
}
