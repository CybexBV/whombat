import { fingerprintOf, type KnownAppliance } from '@whombat/client/managed/boot';
import { useSyncExternalStore } from 'react';
import { saveReadingPosition } from '../app/routing/readingPosition';
import { homePushCodes } from '../features/homeBoxApp/homePushPeek';
import { webProductOfPath } from '../install/webProduct';
import { normalizedHostOf } from '../managed/reconcileLinkBoxes';
import { hasSavedBoxPush, readPushTap, readSavedPushSync, resolvePushFromDevice } from '../managed/webPush';

/** A click belongs to its own browser history entry until the sender answers. */
export interface PendingTap {
  device: string;
  senderLabel?: string;
  ref: string;
  burrow?: string;
  search: string;
}

export function pushSender(
  appliances: readonly KnownAppliance[],
  search: string,
  ownPage = false,
): string | null {
  const tap = readPushTap(search);
  if (!tap) return null;
  const enrolled = appliances.filter((a) => a.enrolled);
  if (tap.burrow) {
    // A direct registration can survive adding more Whombats. Only its original box knows this row.
    const registered = ownPage ? enrolled : enrolled.filter((a) => hasSavedBoxPush(a.device));
    return registered.length === 1 ? (registered[0]?.device ?? null) : null;
  }
  // Only an old push to a single Whombat can omit the sender. Never ask the last-used box to guess.
  if (!tap.from) return enrolled.length === 1 ? (enrolled[0]?.device ?? null) : null;
  const saved = readSavedPushSync();
  return resolvePushFromDevice(
    saved?.address,
    tap.from,
    enrolled.map((a) => a.device),
  );
}

function subscribe(change: () => void) {
  const events = ['whombat:navigate', 'popstate', 'storage', 'whombat:push-changed'];
  for (const event of events) window.addEventListener(event, change);
  return () => {
    for (const event of events) window.removeEventListener(event, change);
  };
}

function pendingSearch(): string {
  return typeof window !== 'undefined' &&
    window.location.pathname === '/' &&
    new URLSearchParams(window.location.search).has('push')
    ? window.location.search
    : '';
}

/** Keep this entry when the passkey lets the browser back in. */
export function signingInForTap() {
  return readPushTap(pendingSearch()) !== null;
}

/** The email link can carry the opaque fields Control sent. Never give it a box-direct row id,
 * a burrow, a destination or any other parameters from the page. */
export function signInNext({ pathname, search }: Pick<URL, 'pathname' | 'search'>): string | undefined {
  if (pathname === '/') {
    const tap = readPushTap(search);
    return tap?.from ? `/?push=${tap.kind}&ref=${tap.ref}&from=${tap.from}` : undefined;
  }
  return ['/login', '/auth/verify', '/signup', '/waitlist'].includes(pathname)
    ? undefined
    : pathname + search;
}

/** Undefined outside a tap, null for a sender we don't know. A refreshed Link directory or registration
 * can supply the missing device id while the tap is still pending. */
export function usePendingTap(
  appliances: readonly KnownAppliance[],
  ownPage = false,
): PendingTap | null | undefined {
  const search = useSyncExternalStore(subscribe, pendingSearch, () => '');
  const device = useSyncExternalStore(
    subscribe,
    () => (search ? pushSender(appliances, search, ownPage) : null),
    () => null,
  );
  if (!search) return;
  const tap = readPushTap(search);
  if (!device || !tap) return null;
  // An alert can leave All Whombats for a single session. Keep the same distinguishing
  // label on its retry page, even when the shared menu is no longer mounted.
  const sender = appliances.find((a) => a.enrolled && a.device === device);
  const name = sender?.name?.trim();
  const duplicate =
    sender &&
    name &&
    appliances.some(
      (a) => a.enrolled && a.peerId !== sender.peerId && a.name?.trim().toLowerCase() === name.toLowerCase(),
    );
  const senderLabel =
    duplicate && `${name} (${normalizedHostOf(sender.ownAddress) || fingerprintOf(sender.peerId)})`;
  return {
    device,
    ref: tap.ref,
    search,
    ...(senderLabel && { senderLabel }),
    ...(tap.burrow && { burrow: tap.burrow }),
  };
}

export function stillAtTap(search: string): boolean {
  return pendingSearch() === search;
}

/** A window may have changed products since the worker saw its URL. Only a live page of the right
 * product accepts the click. A tab still signing in or joining a box keeps its one-time link. */
export function listenForPushTaps() {
  const workers = navigator.serviceWorker;
  if (!workers?.addEventListener) return;
  const receive = (event: MessageEvent) => {
    const data = event.data;
    const port = event.ports?.[0];
    if (
      !port ||
      data?.type !== 'notification-tap' ||
      event.origin !== location.origin ||
      typeof data.path !== 'string' ||
      !Number.isFinite(data.until) ||
      Date.now() >= data.until
    )
      return;
    const decline = () => port.postMessage('declined');
    const product = webProductOfPath(location.pathname);
    if (
      product !== data.product ||
      /^\/(?:(?:home|homebox)\/)?(?:auth|join|add|add-device|appliances|connect|link|login|signup|claim|c|migrate)(?:\/|$)/.test(
        location.pathname,
      ) ||
      /^#(?:token|passkey|peer)=/.test(location.hash) ||
      (location.pathname === '/' && new URLSearchParams(location.search).has('open'))
    )
      return decline();
    const path = product === 'home' ? '/homebox' : '/';
    if (!URL.canParse(data.path, location.origin)) return decline();
    const url = new URL(data.path, location.origin);
    if (url.origin !== location.origin || url.username || url.password || url.pathname !== path)
      return decline();
    const tap = readPushTap(url.search);
    if (!tap || (tap.from && product === 'whombat' && homePushCodes().includes(tap.from))) return decline();
    const query = new URLSearchParams({ push: tap.kind, ref: tap.ref });
    if (tap.from) query.set('from', tap.from);
    if (tap.burrow) query.set('burrow', tap.burrow);
    // Bypass the current box's inner router. It mustn't redirect '/' to Chat or consume another box's ref.
    const pending = location.pathname === path && new URLSearchParams(location.search).has('push');
    if (!pending) saveReadingPosition();
    const update = pending ? History.prototype.replaceState : History.prototype.pushState;
    update.call(history, {}, '', `${path}?${query}`);
    window.dispatchEvent(new Event('whombat:navigate'));
    port.postMessage('accepted');
  };
  workers.addEventListener('message', receive);
  return () => workers.removeEventListener('message', receive);
}
