/**
 * Lightweight storage and notification-count helpers for Home browser pushes.
 * Kept free of `@whombat/client/home-box-app` so the switcher menu and Work-side push sync do not
 * statically import the Home client bundle.
 */
import { pushFromCode } from '@whombat/client/managed/boot';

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

export function writeHomePush(
  box: string,
  value: SavedHomePush | null,
  storage: Storage | null = local(),
): void {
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
