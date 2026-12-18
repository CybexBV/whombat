/**
 * The hosted app's two products on one origin, Whombat and Whombat Home, as a browser installs them: each its own web
 * app manifest (its own id, start page, scope and icons), so a person can install either one, or both, and an
 * installed Whombat keeps the identity it always had. Pure, and small enough for the page's first file: no I/O, no
 * schema library.
 */
import type { AppProduct } from '@whombat/protocol';

export type WebProduct = AppProduct;

/** Home's start page on the web: its homes, or the welcome without one. */
export const HOME_WEB_START = '/homebox';

/**
 * Home's own pages besides `/homebox/…`: its invitation and its own sign-in callbacks. The same paths Home's apps open
 * (`APP_LINK_PATHS.home` in `@whombat/protocol`, which a test compares, as does the service worker's copy).
 */
export const HOME_WEB_PAGES: readonly string[] = [
  HOME_WEB_START,
  '/home/join',
  '/home/auth/verify',
  '/home/auth/phone',
];

/** The product a page of the hosted app belongs to: Home's pages, else Whombat's (the retired `/home` included). */
export function webProductOfPath(pathname: string): WebProduct {
  return HOME_WEB_PAGES.includes(pathname) || pathname.startsWith(`${HOME_WEB_START}/`) ? 'home' : 'whombat';
}

/** One of the tab's icons (`<link rel="icon">`). */
export interface WebProductIcon {
  href: string;
  type?: string;
  sizes?: string;
}

/** What a page tells the browser about the app it installs as. */
export interface WebProductIdentity {
  /** Its web app manifest. */
  manifest: string;
  /** The icon an iPhone or iPad puts on the home screen. */
  appleTouchIcon: string;
  /** Its name under that icon, and the page's title until the page names itself. */
  name: string;
  /** The tab's icons, in the order the page names them. */
  icons: readonly WebProductIcon[];
}

export const WEB_PRODUCT_IDENTITY: Readonly<Record<WebProduct, WebProductIdentity>> = {
  // Whombat's files and name stay as they were: an installed Whombat is recognised by them.
  whombat: {
    manifest: '/manifest.webmanifest',
    appleTouchIcon: '/apple-touch-icon.png',
    name: 'Whombat',
    icons: [
      { href: '/favicon.ico', sizes: 'any' },
      { href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  },
  // Home's tab shows Home's own icon, the one it installs with.
  home: {
    manifest: '/home.webmanifest',
    appleTouchIcon: '/home-apple-touch-icon.png',
    name: 'Whombat Home',
    icons: [{ href: '/home-icon-192.png', type: 'image/png', sizes: '192x192' }],
  },
};
