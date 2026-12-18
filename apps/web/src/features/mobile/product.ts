/**
 * Which app the “Mobile app” pages are about: Whombat, or Whombat Home (docs/decisions/product-apps.md PAPP-01…03).
 * One page serves both, so it tells them apart by its address: `/mobile?app=home` and the QR code's `/home/auth/phone`
 * are Home's, everything else Whombat's, as before. Pure (no React, no I/O), so the hosted app's start can import it
 * without loading the pages.
 */
import { type AppProduct, readAppProduct } from '@whombat/client/managed';
import { APP_IDENTITIES, APP_SIGN_IN_PATHS, phoneSignInPath } from '@whombat/protocol/session';

export type { AppProduct } from '@whombat/client/managed';

/** The page that gets a phone the app and signs it in: `/mobile`, Home's with `?app=home`. */
export const MOBILE_PAGE_PATH = '/mobile';

/** Where Home starts on the web (`app.whombat.com/homebox`): Back on Home's phone page goes there. */
export const HOME_ENTRY_PATH = '/homebox';

/** The app a `/mobile` address is for (`location.search`): Home only for `app=home`, anything else Whombat. */
export function mobileAppOf(search: string): AppProduct {
  return readAppProduct(new URLSearchParams(search).get('app'));
}

/** The `/mobile` page for `app`: Whombat's keeps the address it always had. */
export function mobilePagePath(app: AppProduct): string {
  return app === 'home' ? `${MOBILE_PAGE_PATH}?app=home` : MOBILE_PAGE_PATH;
}

/**
 * The app a QR code's page is for, by its path: `/auth/phone` Whombat's, `/home/auth/phone` Home's; null for any other
 * page. A trailing slash is the same page.
 */
export function phoneLinkAppOf(pathname: string): AppProduct | null {
  const path = pathname.replace(/\/+$/, '');
  if (path === APP_SIGN_IN_PATHS.home.phone) return 'home';
  if (path === APP_SIGN_IN_PATHS.whombat.phone) return 'whombat';
  return null;
}

/**
 * The same sign-in in the app's own scheme (`whombat://auth/phone#…`, Home's `whombat-home://home/auth/phone#…`): opens
 * that app where it is installed, and only that app (the client reads each app's own, `parsePhoneSignInLink`).
 */
export function appSchemeLink(app: AppProduct, fragment: URLSearchParams): string {
  return `${APP_IDENTITIES[app].scheme}:/${phoneSignInPath(app)}#${fragment.toString()}`;
}

/**
 * The iPhone app's public TestFlight link, where there is one: Whombat's is in its words (`download.iphoneLink`); Home
 * has no iPhone listing anyone can join yet, so its page never links to one. An iPhone uses Home's web pages instead
 * (`homeWebEntry`).
 */
export function hasIphoneListing(app: AppProduct): boolean {
  return app === 'whombat';
}

/**
 * Where an iPhone opens Whombat Home while it has no iPhone app: Home's front door on this site, or on the account site
 * from a page that isn't on it (a Whombat's own page, `elsewhere`). `address` is how a person types it in Safari.
 */
export function homeWebEntry(here: string, elsewhere: string | null): { href: string; address: string } {
  const url = new URL(HOME_ENTRY_PATH, elsewhere ?? here);
  return { href: elsewhere ? url.toString() : HOME_ENTRY_PATH, address: `${url.host}${url.pathname}` };
}
