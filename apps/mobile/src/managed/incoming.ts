/**
 * Links that open the phone app, sorted into what they ask for (`appUrl`): a magic link, the computer's phone sign-in
 * QR code (`<ui>/auth/phone#…` or `whombat://auth/phone#…`, AP-531), a tapped notification, or one of these: a link
 * that sets up this phone for a Whombat (add a device, naming the Whombat's identity, AP-64), `…/claim` (with the card
 * when its QR code opened it, AP-47), or a
 * link that names an appliance (MR-45), a burrow page of the hosted UI in either form (AP-366: burrow-less
 * `/c/general`, which opens in the Whombat last used, or the old `/<burrow>/c/general`), or a provider's answer to a
 * sign-in the phone started (`/connect/…`, phone-connect.md PC-05). Pure, so it is unit-tested.
 *
 * Each app reads only its own links (docs/decisions/product-apps.md): the Whombat app never opens a Home link or a Home
 * sign-in callback, and the Home app reads its own (`incomingHome.ts`) and nothing of Whombat's. The other app's link
 * is null, so it opens nothing.
 */
import { splitBurrowPath } from '@whombat/client';
import type { GoogleReturn } from '@whombat/client/managed';
import {
  type ClaimCard,
  type KnownAppliance,
  knownForLink,
  type PhoneSignInLink,
  parseApplianceLinkPath,
  parseClaimFragment,
  parseMagicLinkUrl,
  parsePhoneSignInLink,
  parseSetupLink,
  type SetupLink,
} from '@whombat/client/managed';
import { type AppProduct, appForLinkPath } from '@whombat/protocol/session';
import { isShareUrl } from '../data/shareInbox';
import type { HomeLink } from '../navigation/homeLinks';
import { anchorOfPath, type PushTap, parsePushTapUrl } from '../navigation/routes';
import { PRODUCT } from '../product';
import { connectReturnOf } from './connectReturn';
import { HOME_APP_SCHEME, homeAppLink, homeAppUrl } from './incomingHome';

export type IncomingLink =
  | { kind: 'setup'; link: SetupLink }
  /** `device`: a directory id or a PeerId. `path` keeps the link's query (`?thread=`, `?burrow=`) and its message. */
  | { kind: 'appliance'; device: string; path: string }
  /** A burrow page without an appliance: opened in the Whombat last used; `path` keeps the query. */
  | { kind: 'path'; path: string }
  | { kind: 'claim'; card: ClaimCard | null }
  /**
   * A provider's answer to a sign-in the phone started (`<ui>/connect/<id>?code=…&state=…`; phone-connect.md PC-05,
   * AP-2905): finished over the session of the Whombat that started it.
   */
  | { kind: 'connect'; back: GoogleReturn; entry: string }
  /**
   * A Whombat Home's page or an owner's invite (`navigation/homeLinks.ts`), in the Home app only. `app`: it came as the
   * app's own address (`whombat-home://…`).
   */
  | { kind: 'home'; home: HomeLink; app: boolean };

/** First segments the hosted UI keeps for itself: never a burrow page, even in the old form's shape. */
const UI_PAGES = new Set([
  'all',
  'add',
  'appliances',
  'auth',
  'claim',
  'legal',
  'login',
  'connect',
  'billing',
]);

/** The path of a hosted-UI link (`https://<ui>/…`), or of the app's own `whombat://appliances/…`. */
export function uiPathOf(url: string, uiOrigins: readonly string[]): string | null {
  const before = url.split('#')[0] ?? '';
  const custom = /^whombat:\/\/(appliances\/[^?]*)/.exec(before);
  if (custom?.[1]) return `/${custom[1]}`;
  const m = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?/.exec(before);
  if (!m?.[1] || !uiOrigins.some((o) => o.replace(/\/+$/, '').toLowerCase() === m[1]?.toLowerCase()))
    return null;
  return m[2] ?? '/';
}

/** The query of a link (`?…`, without the fragment), or `''`. */
function searchOf(url: string): string {
  const before = url.split('#')[0] ?? '';
  const at = before.indexOf('?');
  return at < 0 ? '' : before.slice(at);
}

/** The message a link's fragment names (`#msg_…`), or `''`: no other fragment goes on into the app. */
function messageOf(url: string): string {
  const anchor = anchorOfPath(url);
  return anchor ? `#${anchor}` : '';
}

/** The Whombat a page's `?box=` names, or null. */
function boxOf(url: string): string | null {
  const raw = /[?&]box=([^&]+)/.exec(searchOf(url))?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw).trim() || null;
  } catch {
    return null;
  }
}

/**
 * The Whombat this phone joined without the account that a link opens in, with the path in it: the one the link names,
 * or for a page that names none the joined one showing now (`showing`). Null for anything else, which the signed-in
 * account's Whombats answer.
 */
export function joinedLink(
  link: IncomingLink | null,
  joined: readonly KnownAppliance[],
  showing: string | null,
): { device: string; path: string } | null {
  if (link?.kind !== 'appliance' && link?.kind !== 'path') return null;
  const enrolled = joined.filter((k) => k.enrolled);
  const id = link.kind === 'appliance' ? link.device : showing;
  const known = id ? knownForLink(enrolled, id) : null;
  return known && { device: known.device, path: link.path };
}

/**
 * Which app a link is for: Home's pages, invitations and sign-in callbacks (on the hosted app, or as either app's own
 * address) are Home's, and the hosted app's Whombat paths Whombat's. Null for what neither opens, another host and
 * notification taps. The Whombat app can hand a Home link it still gets to the browser or the Home app with it.
 */
export function linkProductOf(url: string, uiOrigins: readonly string[]): AppProduct | null {
  const before = url.trim().split(/[?#]/)[0] ?? '';
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(before)?.[1]?.toLowerCase();
  if (scheme === HOME_APP_SCHEME) return 'home';
  let path: string;
  if (scheme === 'whombat') path = `/${before.slice('whombat://'.length).replace(/^\/+/, '')}`;
  else {
    const at = uiPathOf(before, uiOrigins);
    if (at === null) return null;
    path = at;
  }
  return appForLinkPath(path.replace(/(.)\/+$/, '$1'));
}

export function incomingLink(
  url: string,
  uiOrigins: readonly string[],
  product: AppProduct = PRODUCT,
): IncomingLink | null {
  if (product === 'home') return homeAppLink(url, uiOrigins);
  // A home's page or invite is the Home app's: the Whombat app opens none.
  if (linkProductOf(url, uiOrigins) === 'home') return null;
  const setup = parseSetupLink(url, uiOrigins);
  if (setup) return { kind: 'setup', link: setup };
  const path = uiPathOf(url, uiOrigins);
  if (path === '/claim') return { kind: 'claim', card: parseClaimFragment(url) };
  if (!path) return null;
  const back = connectReturnOf(path, searchOf(url));
  if (back) return { kind: 'connect', back, entry: path.split('/')[2] ?? '' };
  const named = parseApplianceLinkPath(path);
  const rest = `${searchOf(url)}${messageOf(url)}`;
  if (named) return { kind: 'appliance', device: named.device, path: `${named.path}${rest}` };
  const split = splitBurrowPath(path);
  if (!split || path === '/' || UI_PAGES.has(path.split('/')[1] ?? '')) return null;
  // A page that names its Whombat in the query (`?box=`): what a Whombat without a directory id writes.
  const box = boxOf(url);
  return box
    ? { kind: 'appliance', device: box, path: `${path}${rest}` }
    : { kind: 'path', path: `${path}${rest}` };
}

/** Anything that opens the app, sorted: handled by `ManagedApp.onUrl` whether or not the phone is signed in. */
export type AppUrl =
  | { kind: 'magic'; token: string }
  /** The computer's QR code (CT-190): signs this phone in and lets it in to the Whombat it names. */
  | { kind: 'phone'; link: PhoneSignInLink }
  | { kind: 'link'; link: IncomingLink }
  | { kind: 'tap'; tap: PushTap };

/**
 * What opened this app (`product`, the build's own by default), sorted; null for the other app's links and callbacks,
 * which open nothing here.
 */
export function appUrl(
  url: string,
  uiOrigins: readonly string[],
  product: AppProduct = PRODUCT,
): AppUrl | null {
  if (product === 'home') return homeAppUrl(url, uiOrigins);
  // The iPhone's share extension opening the app: the share screen opens on its own (ShareIntentBridge).
  if (isShareUrl(url)) return null;
  // Home's sign-in callbacks and pages are never the Whombat app's, whatever they carry.
  if (linkProductOf(url, uiOrigins) === 'home') return null;
  const magic = parseMagicLinkUrl(url, uiOrigins);
  if (magic) return { kind: 'magic', token: magic.token };
  const phone = parsePhoneSignInLink(url, uiOrigins);
  if (phone) return { kind: 'phone', link: phone };
  const link = incomingLink(url, uiOrigins, product);
  if (link) return { kind: 'link', link };
  const tap = parsePushTapUrl(url);
  return tap ? { kind: 'tap', tap } : null;
}
