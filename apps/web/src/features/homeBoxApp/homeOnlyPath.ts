/**
 * The addresses of the web's Home pages (docs/decisions/home.md, docs/decisions/product-apps.md), apart from the pages
 * themselves so the hosted app's start can tell them without loading any of their code.
 *
 * Whombat Home's front door on app.whombat.com is `/homebox`: it opens the home used last, or Home's own list, Add a
 * home or welcome. A home's own pages stay at `/homebox/<key>` and invitations at `/home/join`. Home's sign-in links
 * land on pages of their own (`/home/auth/verify`, `/home/auth/phone`), so only the Home app or this site opens them.
 */
import { magicLinkPath, phoneSignInPath } from '@whombat/protocol/session';

/** Where an invite link opens on the web: `app.whombat.com/home/join#<box>.<code>[.<host>]`. */
export const HOME_JOIN_PATH = '/home/join';

/** Whombat Home's front door: the home used last, else Home's list, else its welcome. */
export const HOME_ENTRY_PATH = '/homebox';
/** Home's own list of the homes this browser keeps and the account lists. */
export const HOME_LIST_PATH = '/homebox/homes';
/** Adding a home: set one up with the phone app, join one with an invite, or type its code. */
export const HOME_ADD_PATH = '/homebox/add';
/** Home's first screen for a browser that keeps no home yet: sign in, join or set one up. */
export const HOME_WELCOME_PATH = '/homebox/welcome';
/** Only a page hint goes to the account. The home key stays in this browser. */
export const HOME_ASSISTANT_RETURN = '?assistant=1';
export function homeWelcomeFrom(pathname: string): string {
  return /^\/homebox\/[^/?#]+\/assistant\/?$/.test(pathname) && homeBoxKeyOfPath(pathname)
    ? HOME_WELCOME_PATH + HOME_ASSISTANT_RETURN
    : HOME_WELCOME_PATH;
}
/** The emailed sign-in link asked for from Home's pages (`#token=…&next=…`). */
export const HOME_VERIFY_PATH = magicLinkPath('home');
/** The Home app's phone sign-in QR code opened in a browser (`#t=…&k=…`). */
export const HOME_PHONE_PATH = phoneSignInPath('home');

/** The query that says a page both products share (the account, adding by code, the phone page) was opened from Home. */
export const FROM_HOME = 'app=home';
/** Home's phone page: the Whombat Home app's download and its sign-in code. */
export const HOME_MOBILE_PATH = `/mobile?${FROM_HOME}`;
/** The account page opened from Home: its way back goes to Home. */
export const HOME_ACCOUNT_PATH = `/account?${FROM_HOME}`;

/** Whether a shared page's address says it was opened from Whombat Home, so its ways back lead there. */
export function openedFromHome(search: string): boolean {
  return new URLSearchParams(search).get('app') === 'home';
}

/** A shared page's address marked as opened from Home (`/add?code=…` → `/add?code=…&app=home`). */
export function withFromHome(path: string): string {
  return `${path}${path.includes('?') ? '&' : '?'}${FROM_HOME}`;
}

/** Home's own pages under `/homebox` that are no home: a home's key is a PeerId, never one of these words. */
const ENTRY_PAGES: ReadonlySet<string> = new Set(['homes', 'add', 'welcome']);

/** Which of Home's own pages an address is: the front door, the list, Add a home or the welcome. */
export type HomeEntryPage = 'entry' | 'homes' | 'add' | 'welcome';

/** The Home page `pathname` shows, or null when it is a home's own page or nothing of Home's. */
export function homeEntryPageOf(pathname: string): HomeEntryPage | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === HOME_ENTRY_PATH) return 'entry';
  const m = /^\/homebox\/([^/?#]+)$/.exec(path);
  const word = m?.[1];
  return word && ENTRY_PAGES.has(word) ? (word as HomeEntryPage) : null;
}

/** The path of a Home box's own pages (`/homebox/<key>` plus optional `rest`), without loading `@whombat/client/home-box-app`. */
export function homeBoxUrl(box: string, rest = ''): string {
  return `${HOME_ENTRY_PATH}/${encodeURIComponent(box)}${rest}`;
}

/** The home a home's page is about (`/homebox/<key>…`), or null for any other address, Home's own pages included. */
export function homeBoxKeyOfPath(pathname: string): string | null {
  const m = /^\/homebox\/([^/?#]+)/.exec(pathname);
  if (!m?.[1] || ENTRY_PAGES.has(m[1])) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** A Home box's own pages: `/homebox/<key>` or a page under it. */
export function isHomeBoxPagePath(pathname: string): boolean {
  return homeBoxKeyOfPath(pathname) !== null;
}

/** A Home box's pages (`/homebox/<key>`, a page under it) or an invite: what the Home-only pages answer. */
export function isHomeOnlyPath(pathname: string): boolean {
  return pathname === HOME_JOIN_PATH || isHomeBoxPagePath(pathname);
}

/** Any page of Whombat Home on this site: its front door and own pages, a home's pages, an invite, its sign-in links. */
export function isHomeProductPath(pathname: string): boolean {
  return (
    homeEntryPageOf(pathname) !== null ||
    isHomeOnlyPath(pathname) ||
    pathname === HOME_VERIFY_PATH ||
    pathname === HOME_PHONE_PATH
  );
}
