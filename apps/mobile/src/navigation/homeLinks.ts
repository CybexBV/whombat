/**
 * Links to a Whombat Home (docs/decisions/home.md): a Home box's pages (`whombat://homebox/<key>`, and `/settings`,
 * `/people`; the web's `/homebox/<key>`) and an owner's invite (`app.whombat.com/home/join#<box>.<code>[.<host>]`).
 * When the person has a Whombat to open, the link opens there as any other link does (its Home pages reach the phone's
 * own Home boxes too). Without one, the Home-only pages open it: a box by the phone's own ways to it, an invite straight
 * at the Home box's own address or on the home network. Pure, so it is unit-tested.
 */
import { readHomeInviteLink } from '@whombat/client/home-box-app';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';

export type HomeBoxPage = 'home' | 'settings' | 'people';

export type HomeLink =
  | { to: 'box'; box: string; page: HomeBoxPage }
  /** `invite`: the part after `#` when it is an invite; null opens Add a Whombat Home as it is. */
  | { to: 'join'; invite: string | null };

/** A Home box's key in a link: base58 or the like, never a path or a query. */
const BOX_KEY = /^[A-Za-z0-9_-]{1,128}$/;

function decodedPart(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** The invite a link's `#…` (or `?invite=`) carries, or null when it isn't one. */
export function inviteOfFragment(fragment: string | null | undefined): string | null {
  const text = fragment ? decodedPart(fragment)?.trim() : null;
  return text && readHomeInviteLink(text) ? text : null;
}

/** A Home box's page from a path (`/homebox/<key>`, `/homebox/<key>/settings`, `/homebox/<key>/people`), or null. */
export function homeBoxPageOf(pathname: string): Extract<HomeLink, { to: 'box' }> | null {
  const m = /^\/homebox\/([^/]+)(?:\/(settings|people))?\/?$/.exec(pathname);
  const box = m ? decodedPart(m[1] ?? '') : null;
  if (!box || !BOX_KEY.test(box)) return null;
  return { to: 'box', box, page: (m?.[2] as 'settings' | 'people' | undefined) ?? 'home' };
}

/**
 * The phone's address for an invite path (the web's `/home/join#…`, or `?invite=…`): Add a Whombat Home with the
 * invite filled in. Null for any other path.
 */
export function homeJoinScreenUrl(pathname: string, search: string, hash: string | undefined): string | null {
  if (!/^\/home\/join\/?$/.test(pathname)) return null;
  const query = new URLSearchParams(search);
  const invite = inviteOfFragment(hash) ?? inviteOfFragment(query.get('invite'));
  return invite ? `whombat://home/join?invite=${encodeURIComponent(invite)}` : 'whombat://home/join';
}

/**
 * The app's own `whombat://home/join#…` as the navigator reads it: the invite after `#` becomes `?invite=`, which the
 * navigator hands Add a Whombat Home (it keeps no fragment). Any other link is left as it is.
 */
export function homeJoinAppUrl(url: string): string {
  const m = /^whombat:\/\/home\/join\/?(?:\?[^#]*)?#(.*)$/.exec(url);
  if (!m) return url;
  return homeJoinScreenUrl('/home/join', '', m[1]) ?? url;
}

/** The path or URL's parts: path, query and fragment. */
function partsOf(rest: string): { pathname: string; search: string; hash: string | undefined } {
  const hashAt = rest.indexOf('#');
  const beforeHash = hashAt < 0 ? rest : rest.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  return {
    pathname: queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt),
    search: queryAt < 0 ? '' : beforeHash.slice(queryAt + 1),
    hash: hashAt < 0 ? undefined : rest.slice(hashAt + 1),
  };
}

/**
 * A Home link that opened the app, and whether it came as the app's own `whombat://` address (which a Whombat's
 * navigator hears by itself while one is shown). Links of the hosted app count only from its own origins.
 */
export function homeLinkOf(
  url: string,
  uiOrigins: readonly string[],
): { home: HomeLink; app: boolean } | null {
  let rest: string;
  let app: boolean;
  const custom = /^whombat:\/\/(.*)$/.exec(url);
  if (custom) {
    rest = `/${custom[1] ?? ''}`;
    app = true;
  } else {
    const m = /^(https?:\/\/[^/?#]+)(.*)$/.exec(url);
    if (!m?.[1] || !uiOrigins.some((o) => o.replace(/\/+$/, '').toLowerCase() === m[1]?.toLowerCase()))
      return null;
    rest = m[2] || '/';
    app = false;
  }
  const { pathname, search, hash } = partsOf(rest);
  const box = homeBoxPageOf(pathname);
  if (box) return { home: box, app };
  if (!/^\/home\/join\/?$/.test(pathname)) return null;
  const invite = inviteOfFragment(hash) ?? inviteOfFragment(new URLSearchParams(search).get('invite'));
  return { home: { to: 'join', invite }, app };
}

/** The link as a Whombat's navigator takes it from the managed root (the web's path; `appUrlForPath` reads it). */
export function homeLinkPath(home: HomeLink): string {
  if (home.to === 'join') return home.invite ? `/home/join#${home.invite}` : '/home/join';
  return `/homebox/${home.box}${home.page === 'home' ? '' : `/${home.page}`}`;
}

/** Where the Home-only pages start for the link. */
export function homeOnlyStartOf(home: HomeLink): HomeOnlyStart {
  if (home.to === 'join') return home.invite ? { screen: 'add', invite: home.invite } : { screen: 'add' };
  return home.page === 'home'
    ? { screen: 'box', box: home.box }
    : { screen: 'box', box: home.box, page: home.page };
}

export type HomeLinkWay =
  /**
   * In the person's Whombat, as any link: `path` for its navigator, or null when that navigator, shown now, hears the
   * app's own address by itself.
   */
  { way: 'whombat'; path: string | null } | { way: 'homeOnly'; start: HomeOnlyStart };

/**
 * How a Home link opens. `whombat`: the person has a Whombat this phone opens (the one used last, let in); `showing`:
 * it is on screen now.
 */
export function homeLinkWay(
  link: { home: HomeLink; app: boolean },
  at: { whombat: boolean; showing: boolean },
): HomeLinkWay {
  if (!at.whombat) return { way: 'homeOnly', start: homeOnlyStartOf(link.home) };
  return { way: 'whombat', path: link.app && at.showing ? null : homeLinkPath(link.home) };
}
