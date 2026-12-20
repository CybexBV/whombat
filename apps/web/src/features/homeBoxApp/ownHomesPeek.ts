/**
 * Lightweight browser-storage peek for this browser's own Whombat Home boxes.
 * Kept free of `@whombat/client/home-box-app` and `@whombat/home-api` so hosted boot,
 * Work-only screens, and lazy passkey / hub bridges can check whether this browser knows
 * any Home boxes without pulling the Home client bundle.
 */

/** The key's slot in the browser's key store: apart from the one it uses with its Whombats. */
export const HOME_KEY_SLOT = 'home';

/** Where the Home boxes this browser joined are listed. */
export const OWN_HOME_BOXES_KEY = 'whombat:home-boxes';

/**
 * Told on this page when one of its lists changed the stored one: the browser's `storage` event reaches only its other
 * tabs, and a sign-in at the account keeps a Home box in a list of its own that the name's menu must see at once.
 */
export const SAME_PAGE_HOME_BOXES_EVENT = 'whombat:home-boxes-changed';

const OWN_HOME_BOXES_MAX = 8;

/** Minimal shape of a stored Home box entry needed by boot routing and lazy sign-in/hub bridges. */
export interface OwnHomeBoxPeek {
  box: string;
  fingerprint: string;
  name: string;
  ownLink: boolean;
  host?: string | null;
  device?: string | null;
}

function pageStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isValidBoxRecord(raw: unknown): raw is OwnHomeBoxPeek {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (typeof r.box !== 'string' || r.box.length === 0) return false;
  if (typeof r.fingerprint !== 'string' || r.fingerprint.length === 0) return false;
  if (typeof r.name !== 'string' || r.name.length === 0) return false;
  if (typeof r.handle !== 'string' || r.handle.length === 0) return false;
  if (r.address !== null && typeof r.address !== 'string') return false;
  if (typeof r.ownLink !== 'boolean') return false;
  if (r.host !== undefined && r.host !== null && (typeof r.host !== 'string' || r.host.length === 0))
    return false;
  if (r.device !== undefined && r.device !== null && (typeof r.device !== 'string' || r.device.length === 0))
    return false;
  if (typeof r.joined !== 'string' || r.joined.length === 0) return false;
  return true;
}

/** Reads this browser's stored Home boxes without loading the Home client schemas; drops corrupt storage as empty. */
export function peekWebOwnHomeBoxes(
  storage: Pick<Storage, 'getItem'> | null = pageStorage(),
): OwnHomeBoxPeek[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OWN_HOME_BOXES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const obj = parsed as { v?: unknown; boxes?: unknown };
    if (obj.v !== 1 || !Array.isArray(obj.boxes) || obj.boxes.length > OWN_HOME_BOXES_MAX) return [];
    const seen = new Set<string>();
    const out: OwnHomeBoxPeek[] = [];
    for (const item of obj.boxes) {
      if (!isValidBoxRecord(item) || seen.has(item.box)) return [];
      seen.add(item.box);
      out.push({
        box: item.box,
        fingerprint: item.fingerprint,
        name: item.name,
        ownLink: item.ownLink,
        ...(item.host !== undefined && { host: item.host }),
        ...(item.device !== undefined && { device: item.device }),
      });
    }
    return out;
  } catch {
    return [];
  }
}
