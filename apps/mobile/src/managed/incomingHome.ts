/**
 * Links that open the Whombat Home app (docs/decisions/product-apps.md): its own sign-in callbacks, a home's pages, an
 * invitation and a tapped notification. Each app reads only its own links, so a sign-in always comes back to the app
 * that asked for it and a Home link never opens a Whombat (or the other way round): anything else is null and opens
 * nothing. Pure, and kept apart from the Whombat app's links so the Home app carries none of their code.
 *
 * - Email sign-in: `https://<ui>/home/auth/verify#token=…` and the app's own `whombat-home://home/auth/verify#…`.
 * - The computer's QR code: `https://<ui>/home/auth/phone#t=…&k=…` and `whombat-home://home/auth/phone#…`.
 * - Home's front door (`/homebox`, its list `/homebox/homes`, its welcome and Add a home), a home's pages
 *   (`/homebox/<key>` and every page under it: dashboards, rooms, devices, automations, alerts, the wall screen, …)
 *   and an invitation (`/home/join#…`), on the hosted app or as `whombat-home://…` (`navigation/homeLinks.ts`).
 *
 * The short `whombat-home://auth/verify` and `whombat-home://auth/phone` read as the same callbacks: the scheme is the
 * Home app's alone, so the path can't name the other app's.
 */
import { type PhoneSignInLink, parseMagicLinkUrl, parsePhoneSignInLink } from '@whombat/client/managed';
import { APP_IDENTITIES } from '@whombat/protocol/session';
import { type HomeLink, homeLinkOf } from '../navigation/homeLinks';
import { type PushTap, parsePushTapUrl } from '../navigation/pushTapUrl';

/** The Home app's own URL scheme, `whombat-home`. */
export const HOME_APP_SCHEME = APP_IDENTITIES.home.scheme;

const HOME_PREFIX = `${HOME_APP_SCHEME}://`;
const WHOMBAT_PREFIX = `${APP_IDENTITIES.whombat.scheme}://`;

/** What opened the Home app, in the shapes the Whombat app's `appUrl` gives. */
export type HomeAppUrl =
  | { kind: 'magic'; token: string }
  | { kind: 'phone'; link: PhoneSignInLink }
  | { kind: 'link'; link: { kind: 'home'; home: HomeLink; app: boolean } }
  | { kind: 'tap'; tap: PushTap };

/** `whombat-home://auth/…` as the canonical `whombat-home://home/auth/…`; every other link as it is. */
function canonicalCallback(url: string): string {
  return /^whombat-home:\/\/\/?auth\//.test(url)
    ? `${HOME_PREFIX}home/auth/${url.slice(HOME_PREFIX.length).replace(/^\/?auth\//, '')}`
    : url;
}

/** A home's page or an invitation, from the hosted app or the Home app's own scheme; null for anything else. */
export function homeAppLink(
  url: string,
  uiOrigins: readonly string[],
): { kind: 'home'; home: HomeLink; app: boolean } | null {
  // The Whombat app's own links never reach the Home app; one that did opens nothing here.
  if (url.startsWith(WHOMBAT_PREFIX)) return null;
  // The Home paths are the same under either scheme: read them the way the Whombat app's are read.
  const asRead = url.startsWith(HOME_PREFIX) ? `${WHOMBAT_PREFIX}${url.slice(HOME_PREFIX.length)}` : url;
  const home = homeLinkOf(asRead, uiOrigins);
  return home ? { kind: 'home', ...home } : null;
}

/** A tapped notification, as `whombat://push?…` or the Home app's own `whombat-home://push?…`. */
function homeTap(url: string): PushTap | null {
  const asRead = url.startsWith(`${HOME_PREFIX}push?`)
    ? `${WHOMBAT_PREFIX}${url.slice(HOME_PREFIX.length)}`
    : url;
  return parsePushTapUrl(asRead);
}

/** Anything that opens the Home app, sorted; null for what isn't the Home app's. */
export function homeAppUrl(url: string, uiOrigins: readonly string[]): HomeAppUrl | null {
  const callback = canonicalCallback(url.trim());
  const magic = parseMagicLinkUrl(callback, uiOrigins, 'home');
  if (magic) return { kind: 'magic', token: magic.token };
  const phone = parsePhoneSignInLink(callback, uiOrigins, 'home');
  if (phone) return { kind: 'phone', link: phone };
  const tap = homeTap(url);
  if (tap) return { kind: 'tap', tap };
  const link = homeAppLink(url, uiOrigins);
  return link ? { kind: 'link', link } : null;
}

/** The Home app's QR code reader: only a Home sign-in code (`/home/auth/phone#…`), never Whombat's. */
export function homePhoneSignInLink(text: string, uiOrigins: readonly string[]): PhoneSignInLink | null {
  return parsePhoneSignInLink(canonicalCallback(text.trim()), uiOrigins, 'home');
}
