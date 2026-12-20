/**
 * Lightweight storage and notification-count helpers for Home browser pushes.
 * Kept free of `@whombat/client/home-box-app` so the switcher menu and Work-side push sync do not
 * statically import the Home client bundle.
 */
import { pushFromCode } from '@whombat/client/managed/boot';
import { OWN_HOME_BOXES_KEY, peekWebOwnHomeBoxes, SAME_PAGE_HOME_BOXES_EVENT } from './ownHomesPeek';

const KEY = 'whombat:home-push';
const registering = new Map<string, symbol>();
let revision = 0;
let stopWatching: (() => void) | undefined;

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

export function writeHomePush(
  box: string,
  value: SavedHomePush | null,
  storage: Storage | null = local(),
): void {
  registering.delete(box);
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
  // The mixed list also counts subscribed homes when deciding whether to draw Whombat marks.
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('whombat:push-changed'));
}

function homeSenders(storage: Storage | null) {
  const senders = new Map<string, { endpoint: string; device: string; code: string }>();
  for (const [box, { endpoint, device }] of Object.entries(readHomePushes(storage)))
    if (device) senders.set(box, { endpoint, device, code: pushFromCode(endpoint, device) });
  return senders;
}

/** This browser's code for each Home box it takes messages from: what that box's pushes carry as `from`. */
export function homePushCodes(storage: Storage | null = local()): string[] {
  return [...homeSenders(storage).values()].map(({ code }) => code);
}

/** Only name a sender if the same registration identifies exactly one of this browser's homes. */
function homePushList(storage: Storage | null) {
  const senders = homeSenders(storage);
  const homes = [...senders.values()].map(({ code }) => code);
  const boxes = peekWebOwnHomeBoxes(storage).flatMap(({ box, name }) => {
    const sender = senders.get(box);
    if (!sender?.endpoint || homes.indexOf(sender.code) !== homes.lastIndexOf(sender.code)) return [];
    return [{ ...sender, name, home: true }];
  });
  return { homes, boxes };
}

/** Once Home is keeping the worker up to date, a drawing in progress must use its latest list too. */
export function watchedHomePushNames() {
  return stopWatching ? homePushList(local()).boxes : undefined;
}

/** A newer registration, turning alerts off or signing out retires an unfinished request. */
export function beginHomePushRegistration(box: string): () => boolean {
  const attempt = Symbol();
  registering.set(box, attempt);
  const prior = readHomePushes()[box];
  return () => {
    const saved = readHomePushes()[box];
    return (
      registering.get(box) === attempt &&
      prior?.endpoint === saved?.endpoint &&
      prior?.device === saved?.device
    );
  };
}

/**
 * The registration identifies the sender. Only a home this browser still knows can supply its name.
 * A hard reload may have an active worker without a controller yet.
 */
export async function syncHomePushCodes(storage: Storage | null = local()): Promise<void> {
  const current = ++revision;
  try {
    const workers = navigator.serviceWorker;
    const worker = workers?.controller ?? (await workers?.getRegistration?.('/sw.js'))?.active;
    if (!worker || current !== revision) return;
    const { homes, boxes } = homePushList(storage);
    const names = Object.fromEntries(boxes.map(({ code, name }) => [code, name]));
    worker.postMessage({ type: 'homes', homes, names });
  } catch {
    // The browser can block access to service workers.
  }
}

/** Both the lazy switcher and Home itself share one set of listeners on this page. */
export function watchHomePushCodes(): void {
  if (stopWatching || typeof window === 'undefined') return;
  let workers: ServiceWorkerContainer;
  try {
    workers = navigator.serviceWorker;
  } catch {
    return;
  }
  if (!workers) return;
  const sync = () => syncHomePushCodes();
  const onStorage = ({ key }: StorageEvent) => {
    if (key === KEY || key === OWN_HOME_BOXES_KEY || key === null) sync();
  };
  workers.addEventListener?.('controllerchange', sync);
  window.addEventListener(SAME_PAGE_HOME_BOXES_EVENT, sync);
  window.addEventListener('storage', onStorage);
  stopWatching = () => {
    workers.removeEventListener?.('controllerchange', sync);
    window.removeEventListener(SAME_PAGE_HOME_BOXES_EVENT, sync);
    window.removeEventListener('storage', onStorage);
  };
  sync();
}

/** Signing out cancels a lookup even before Home has removed its saved registrations. */
export function stopHomePushCodes(): void {
  revision++;
  registering.clear();
  stopWatching?.();
  stopWatching = undefined;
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

async function shownNotifications(): Promise<readonly ShownNotification[]> {
  const registration = await navigator.serviceWorker?.getRegistration();
  return (await registration?.getNotifications()) ?? [];
}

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
  for (const [box, { code }] of homeSenders(storage)) byCode.set(code, box);
  if (byCode.size === 0) return {};
  const counts: Record<string, number> = {};
  for (const n of await shown().catch(() => [])) {
    const from = fromOfPath((n.data as { path?: unknown } | null | undefined)?.path);
    const box = from ? byCode.get(from) : undefined;
    if (box) counts[box] = (counts[box] ?? 0) + 1;
  }
  return counts;
}
