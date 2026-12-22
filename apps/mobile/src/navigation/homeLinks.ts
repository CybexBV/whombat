/**
 * Links to a Whombat Home (docs/decisions/home.md, docs/decisions/product-apps.md): Home's front door on the hosted app
 * (`/homebox`, its list `/homebox/homes`, its welcome `/homebox/welcome`, Add a home `/homebox/add`), a home's pages
 * (`/homebox/<key>` and every page under it, `homeBoxPlaces.ts`) and an owner's invite
 * (`app.whombat.com/home/join#<box>.<code>[.<host>]`), on the hosted app or as the app's own address. In the Home app
 * they open its pages, or the hosted page where the app has none; the Whombat app has none and hands the link on
 * (`homeForwardUrl`). An invite stays in its fragment and opens Add a Whombat Home, the existing protected way in. Pure,
 * so it is unit-tested.
 */
import { readHomeInviteLink } from '@whombat/client/home-box-app';
import { appForLinkPath } from '@whombat/protocol';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { type HomeBoxPlace, homeBoxAddressOf, homeBoxPlacePath } from './homeBoxPlaces';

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
  /** What Home may do with the energy (Home API 2.56), opened at one unit with `unit`. */
  HomeEnergySetup: { box: string; unit?: string; back?: string };
  /** Climate, water and charging (Home API 2.33): rehearsal only, on simulated equipment. */
  HomeBoxWorkflows: { box: string; kind?: 'climate' | 'water' | 'charging'; back?: string };
};

export type HomeLink =
  /** A home's page: its start (`home`), or a page under it the Home app has. */
  | { to: 'box'; box: string; page: 'home' | HomeBoxPlace }
  /** `invite`: the part after `#` when it is an invite; null opens Add a Whombat Home as it is. */
  | { to: 'join'; invite: string | null }
  /** Home's front door (`/homebox`): the app as it is, or where it starts. */
  | { to: 'entry' }
  /** Home's list of homes (`/homebox/homes`) or its welcome (`/homebox/welcome`): the app's first screen, which is both. */
  | { to: 'homes' | 'welcome' }
  /**
   * A home's page only the hosted app has (the wall screen, a page newer than this app): `url` on the origin
   * the link came from (the first of the app's origins for its own address), rebuilt from what was read of it.
   */
  | { to: 'web'; box: string; path: string; url: string };

/** Words under `/homebox/` that are Home's own pages on the hosted app, never a home's key (a key is a PeerId). */
const ENTRY_WORDS: ReadonlyMap<string, HomeLink> = new Map<string, HomeLink>([
  ['homes', { to: 'homes' }],
  ['welcome', { to: 'welcome' }],
  // Adding a home opens Add a Whombat Home as it is.
  ['add', { to: 'join', invite: null }],
]);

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
 * The Home link a path of the hosted app names (`origin` for a page only the hosted app has), or null when it names
 * none: another path, a key or a part that isn't a name, or no origin to open a hosted page on.
 */
function homeLinkAt(
  pathname: string,
  search: string,
  hash: string | undefined,
  origin: string | null,
): HomeLink | null {
  if (/^\/home\/join\/?$/.test(pathname)) {
    const invite = inviteOfFragment(hash) ?? inviteOfFragment(new URLSearchParams(search).get('invite'));
    return { to: 'join', invite };
  }
  if (/^\/homebox\/*$/.test(pathname)) return { to: 'entry' };
  const m = /^\/homebox\/(.+)$/.exec(pathname);
  if (!m?.[1]) return null;
  // Home's own page by its word; nothing is under one of them.
  const [first, ...under] = m[1].replace(/\/+$/, '').split('/');
  const word = ENTRY_WORDS.get(first ?? '');
  if (word) return under.length ? null : word;
  const at = homeBoxAddressOf(m[1], search);
  if (!at) return null;
  if ('place' in at) return { to: 'box', box: at.box, page: at.place ?? 'home' };
  return origin !== null ? { to: 'web', box: at.box, path: at.web, url: `${origin}${at.web}` } : null;
}

/**
 * A Home box's pages, the web's `/homebox/<key>` and every page under it: the app's own address for the same page
 * (`whombat://homebox/<key>…`), which the Whombat app hands on to the hosted app. Null for any other path.
 */
export function homeBoxScreenUrl(pathname: string, search: string): string | null {
  // The receiving app chooses the trusted origin. Keep a relative path here, including for web-only pages.
  const link = homeLinkAt(pathname, search, undefined, '');
  if (!link || link.to === 'join') return null;
  return `whombat:/${homeLinkPath(link)}`;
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

/** The origin of `url` when it is one of `uiOrigins` (as they are written there), else null. */
function uiOriginOf(url: string, uiOrigins: readonly string[]): { origin: string; rest: string } | null {
  const m = /^(https?:\/\/[^/?#]+)(.*)$/.exec(url);
  const origin = m?.[1]
    ? uiOrigins.find((o) => o.replace(/\/+$/, '').toLowerCase() === m[1]?.toLowerCase())
    : undefined;
  return origin ? { origin: origin.replace(/\/+$/, ''), rest: m?.[2] || '/' } : null;
}

/**
 * A Home link that opened the app, and whether it came as the app's own `whombat://` address. Links of the hosted app
 * count only from its own origins.
 */
export function homeLinkOf(
  url: string,
  uiOrigins: readonly string[],
): { home: HomeLink; app: boolean } | null {
  let rest: string;
  let origin: string | null;
  let app: boolean;
  const custom = /^whombat:\/\/(.*)$/.exec(url);
  if (custom) {
    rest = `/${custom[1] ?? ''}`;
    origin = uiOrigins[0]?.replace(/\/+$/, '') ?? null;
    app = true;
  } else {
    const hosted = uiOriginOf(url, uiOrigins);
    if (!hosted) return null;
    ({ origin, rest } = hosted);
    app = false;
  }
  const { pathname, search, hash } = partsOf(rest);
  const home = homeLinkAt(pathname, search, hash, origin);
  return home ? { home, app } : null;
}

/**
 * The link as a path of the hosted app: a home's page with the query it reads, an invite in the fragment (which never
 * reaches a server), Home's own pages by their words.
 */
export function homeLinkPath(home: HomeLink): string {
  switch (home.to) {
    case 'join':
      return home.invite ? `/home/join#${encodeURIComponent(home.invite)}` : '/home/join';
    case 'entry':
      return HOME_ENTRY;
    case 'homes':
    case 'welcome':
      return `${HOME_ENTRY}/${home.to}`;
    case 'web':
      return home.path;
    case 'box':
      // The box's key is letters, digits, `_` and `-` only (`homeBoxAddressOf`): nothing to escape.
      return `${HOME_ENTRY}/${home.box}${homeBoxPlacePath(home.page === 'home' ? null : home.page)}`;
  }
}

/** Where the Home-only pages start for a link to a home's page or an invite. */
export function homeOnlyStartOf(home: Extract<HomeLink, { to: 'box' | 'join' }>): HomeOnlyStart {
  if (home.to === 'join') return home.invite ? { screen: 'add', invite: home.invite } : { screen: 'add' };
  return home.page === 'home'
    ? { screen: 'box', box: home.box }
    : { screen: 'box', box: home.box, page: home.page };
}

/** Where Whombat Home starts on the hosted app (docs/decisions/product-apps.md). */
const HOME_ENTRY = '/homebox';

/**
 * The address a Home link has on the hosted app, which the Whombat app hands on: Whombat Home opens it where it is
 * installed (the address is one of its verified links), the browser elsewhere, and the Whombat app never does (it
 * doesn't claim those paths). Null for a link that isn't Home's.
 *
 * - The hosted app's own Home address (`/homebox…`, `/home/join`, Home's sign-in callbacks), from one of `uiOrigins`:
 *   unchanged except for the Connectors picker, which never forwards a supplied choice. An invite or a sign-in
 *   token stays in its fragment, which never reaches a server.
 * - The app's own `whombat://` address for Home's front door, a home's page or an invite: the same page on the hosted
 *   app, with only the query that page reads and the invite back in the fragment, so nothing else the app's address
 *   carried (a widget's key) goes on. Any other `whombat://homebox…` or `whombat://home…` (a Whombat's old Home
 *   section): Home's start, carrying nothing.
 */
export function homeForwardUrl(url: string, uiOrigins: readonly string[]): string | null {
  const custom = /^whombat:\/\/(.*)$/.exec(url);
  if (!custom) {
    const hosted = uiOriginOf(url, uiOrigins);
    if (!hosted) return null;
    const { pathname, search } = partsOf(hosted.rest);
    if (appForLinkPath(pathname) !== 'home') return null;
    const link = homeLinkAt(pathname, search, undefined, hosted.origin);
    if (
      link?.to === 'box' &&
      typeof link.page === 'object' &&
      link.page.at === 'settings' &&
      link.page.section === 'connectors'
    )
      return `${hosted.origin}${homeLinkPath(link)}`;
    return url;
  }
  const ui = uiOrigins[0]?.replace(/\/+$/, '');
  const { pathname } = partsOf(`/${custom[1] ?? ''}`);
  if (!ui || !/^\/home(?:box)?(?:\/|$)/.test(pathname)) return null;
  const link = homeLinkOf(url, uiOrigins)?.home;
  return `${ui}${link ? homeLinkPath(link) : HOME_ENTRY}`;
}
