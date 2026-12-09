/**
 * The addresses of the web's Home-only pages (docs/decisions/home.md), apart from the pages themselves so the hosted
 * app's start can tell them without loading any of their code.
 */

/** Where an invite link opens on the web: `app.whombat.com/home/join#<box>.<code>[.<host>]`. */
export const HOME_JOIN_PATH = '/home/join';

/** A Home box's own pages: `/homebox/<key>` or a page under it. */
export function isHomeBoxPagePath(pathname: string): boolean {
  return /^\/homebox\/[^/?#]+(\/|$)/.test(pathname);
}

/** A Home box's pages (`/homebox/<key>`, a page under it) or an invite: what the Home-only pages answer. */
export function isHomeOnlyPath(pathname: string): boolean {
  return pathname === HOME_JOIN_PATH || isHomeBoxPagePath(pathname);
}
