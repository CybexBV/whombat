/**
 * Links to a Whombat Home (docs/decisions/home.md): a Home box's pages (`whombat://homebox/<key>`, and `/settings`,
 * `/people`; the web's `/homebox/<key>`) and an owner's invite (`app.whombat.com/home/join#<box>.<code>[.<host>]`).
 * A Home box works on its own, so a link always opens its own pages, never a Whombat's. In the Home app they open its
 * pages; the Whombat app has none and hands the link on (`homeForwardUrl`, docs/decisions/product-apps.md). A box opens
 * by the phone's own ways to it first, an invite straight at the Home box's own address or on the home network. Pure,
 * so it is unit-tested.
 */
import { readHomeInviteLink } from '@whombat/client/home-box-app';
import { appForLinkPath } from '@whombat/protocol';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';

export type HomeBoxPage = 'home' | 'settings' | 'people';

/**
 * A Home box's dashboards (Home API 2.14): Manage dashboards, one dashboard on a page of it (`page`; its first without
 * one) and its editor. Its channels and local devices (Home API 2.25), on
 * local devices with `push`; its climate, water and charging (Home API 2.33), on one family with `kind`. `back` is the
 * “‹ …” label.
 */
export type DashParams = {
  HomeBoxDashboards: { box: string; back?: string };
  HomeBoxDashboard: { box: string; dashboard: string; page?: string; back?: string };
  HomeBoxDashboardEdit: { box: string; dashboard: string; page?: string };
  HomeBoxChannels: { box: string; push?: boolean; back?: string };
  /** Climate, water and charging (Home API 2.33): rehearsal only, on simulated equipment. */
  HomeBoxWorkflows: { box: string; kind?: 'climate' | 'water' | 'charging'; back?: string };
};

/** Where those open from a link. */
export const DASH_LINKS = {
  HomeBoxDashboards: 'homebox/:box/dashboards',
  HomeBoxDashboard: 'homebox/:box/dashboards/:dashboard',
  HomeBoxDashboardEdit: 'homebox/:box/dashboards/:dashboard/edit',
  HomeBoxChannels: {
    path: 'homebox/:box/channels',
    parse: { push: (v: string) => v === 'true' || v === '1' },
  },
  HomeBoxWorkflows: 'homebox/:box/workflows',
} as const;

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

/** A Home box's pages, the web's `/homebox/<key>` (and its `/settings`, `/people`): the Home box's screens. */
export function homeBoxScreenUrl(pathname: string): string | null {
  const page = homeBoxPageOf(pathname);
  if (!page) return null;
  return `whombat://homebox/${page.box}${page.page === 'home' ? '' : `/${page.page}`}`;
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
  /** Opened over the Whombat shown now. */
  | { way: 'over' }
  /** The Home box's pages by themselves, at `start`. */
  | { way: 'homeOnly'; start: HomeOnlyStart };

/**
 * How a Home link opens: its own pages either way. `over` opens them over the Whombat shown now and says whether one
 * was; with none, they open by themselves. Neither waits for a Whombat to answer.
 */
export function homeLinkWay(link: { home: HomeLink }, over: (start: HomeOnlyStart) => boolean): HomeLinkWay {
  const start = homeOnlyStartOf(link.home);
  return over(start) ? { way: 'over' } : { way: 'homeOnly', start };
}

/** Where Whombat Home starts on the hosted app (docs/decisions/product-apps.md). */
const HOME_ENTRY = '/homebox';

/**
 * The address a Home link has on the hosted app, which the Whombat app hands on: Whombat Home opens it where it is
 * installed (the address is one of its verified links), the browser elsewhere, and the Whombat app never does (it
 * doesn't claim those paths). Null for a link that isn't Home's.
 *
 * - The hosted app's own Home address (`/homebox…`, `/home/join`, Home's sign-in callbacks), from one of `uiOrigins`:
 *   unchanged, so whatever it carries stays where the sender put it (an invite or a sign-in token in the fragment,
 *   which never reaches a server).
 * - The app's own `whombat://` address for a Home box's page or an invite: the same page on the hosted app, the invite
 *   back in the fragment. Any other `whombat://homebox…` or `whombat://home…` (a Whombat's old Home section): Home's
 *   start, carrying nothing.
 */
export function homeForwardUrl(url: string, uiOrigins: readonly string[]): string | null {
  const custom = /^whombat:\/\/(.*)$/.exec(url);
  if (!custom) {
    const m = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?/.exec(url);
    const origin = m?.[1]
      ? uiOrigins.find((o) => o.replace(/\/+$/, '').toLowerCase() === m[1]?.toLowerCase())
      : null;
    if (!origin) return null;
    return appForLinkPath(m?.[2] ?? '/') === 'home' ? url : null;
  }
  const ui = uiOrigins[0]?.replace(/\/+$/, '');
  const { pathname } = partsOf(`/${custom[1] ?? ''}`);
  if (!ui || !/^\/home(?:box)?(?:\/|$)/.test(pathname)) return null;
  const link = homeLinkOf(url, uiOrigins)?.home;
  if (!link) return `${ui}${HOME_ENTRY}`;
  if (link.to === 'join') return `${ui}/home/join${link.invite ? `#${encodeURIComponent(link.invite)}` : ''}`;
  // The box's key is letters, digits, `_` and `-` only (`BOX_KEY`): nothing to escape.
  return `${ui}${homeLinkPath(link)}`;
}
