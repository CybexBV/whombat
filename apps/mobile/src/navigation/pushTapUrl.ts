/**
 * Shared push tap URL parsing and back-button spoken label helpers used by both Whombat and Whombat Home.
 * Kept apart from `navigation/routes.ts` so Home loads no Whombat-only host, connection, or finance route parsers.
 */
import { mobileTranslator } from '../i18n/translate';

/** Deep links (`whombat://approvals/12`) for notifications and the settings "open" actions. */
export const APP_SCHEME = 'whombat';

function decoded(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** A query's key or value, decoded; as written when it isn't a valid escape. */
const queryPart = (part: string): string => decoded(part) ?? part;

/** A query's `key=value` pair; the value keeps any `=` of its own (“?q=a=b”). */
function queryPair(pair: string): [string, string] {
  const at = pair.indexOf('=');
  return at < 0 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)];
}

/** The URL an inbox notification should open, for platforms where the app builds it (iOS taps). */
export function notificationUrl(input: {
  path: string;
  burrow: string;
  notificationId: string | null;
}): string {
  const q = [
    `path=${encodeURIComponent(input.path)}`,
    `burrow=${encodeURIComponent(input.burrow)}`,
    ...(input.notificationId ? [`notification=${encodeURIComponent(input.notificationId)}`] : []),
  ];
  return `${APP_SCHEME}://open?${q.join('&')}`;
}

/**
 * A tapped managed push (content-free): `whombat://push?kind=…&ref=…`. It names only a generic kind and an opaque ref;
 * what to open is decided from the session (`pushTarget` in `@whombat/client/managed`).
 */
export interface PushTap {
  kind: string;
  ref: string;
  /** Which box sent it, as this phone's code for it (`pushFromCode`); absent from an older control. */
  from?: string;
}

export function pushTapUrl(tap: PushTap): string {
  const from = tap.from !== undefined ? `&from=${encodeURIComponent(tap.from)}` : '';
  return `${APP_SCHEME}://push?kind=${encodeURIComponent(tap.kind)}&ref=${encodeURIComponent(tap.ref)}${from}`;
}

export function parsePushTapUrl(url: string | null | undefined): PushTap | null {
  const prefix = `${APP_SCHEME}://push?`;
  if (!url?.startsWith(prefix)) return null;
  const params = new Map<string, string>();
  for (const pair of url.slice(prefix.length).split('&')) {
    const [k, v] = queryPair(pair);
    const key = queryPart(k);
    if (params.has(key)) return null;
    params.set(key, queryPart(v));
  }
  const kind = params.get('kind');
  const ref = params.get('ref');
  // The ref is opaque, 22–43 base64url characters; anything else is not ours.
  if (!kind || !/^[a-z]{1,20}$/.test(kind) || !ref || !/^[A-Za-z0-9_-]{22,43}$/.test(ref)) return null;
  // Never downgrade a broken sender to an older, unmarked notification.
  const from = params.get('from');
  if (from !== undefined && !/^[A-Za-z0-9_-]{22}$/.test(from)) return null;
  return { kind, ref, ...(from ? { from } : {}) };
}

/** iOS: the URL for a tapped push's data, or null when it is not a Whombat push. */
export function urlFromPushData(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  // A managed box's APNs push carries `w: {kind, ref, from}` (control's generic alert).
  if ('w' in data) {
    const w = data.w;
    if (!w || typeof w !== 'object') return null;
    const { kind, ref, from } = w as Record<string, unknown>;
    if (from !== undefined && (typeof from !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(from))) return null;
    if (typeof kind !== 'string' || typeof ref !== 'string') return null;
    const url = pushTapUrl({ kind, ref, ...(from ? { from } : {}) });
    return parsePushTapUrl(url) ? url : null;
  }
  const { path, burrow, notificationId } = data as Record<string, unknown>;
  if (typeof path !== 'string' || !path) return null;
  return notificationUrl({
    path,
    burrow: typeof burrow === 'string' ? burrow : '',
    notificationId: typeof notificationId === 'string' && notificationId ? notificationId : null,
  });
}

/**
 * What TalkBack says for a “‹ …” button: “Back to Inbox”, or just “Back” when the button names no place
 * (its label is “Back” itself).
 */
export function backButtonLabel(label: string, locale?: string): string {
  const place = label.trim();
  const { t } = mobileTranslator(locale);
  const back = t('managed.back');
  return !place || place.toLowerCase() === 'back' || place === back
    ? back
    : t('navigation.backTo', { place });
}
