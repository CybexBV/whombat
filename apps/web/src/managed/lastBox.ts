/**
 * Where the web app opens (docs/decisions/multi-box.md): after a sign-in and at `/`, All Whombats with two or more
 * Whombats, otherwise the box used last, a home or a Whombat; someone with only homes lands in their home. A Whombat
 * used last is the registry's own record; this browser keeps beside it only whether the box used last was a home, and
 * which: a home's page sets it, a Whombat's page clears it.
 */
import { homeBoxOfPath, homeBoxPath } from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type LastBox,
  readLastBox,
  type StartAt,
  sameLastBox,
  whereToStart,
  writeLastBox,
} from '@whombat/client/managed';
import { readWebOwnHomeBoxes } from '../features/homeBoxApp/stores';

const KEY = 'whombat:last-box';

/**
 * Whether the page still shows `/`, the address it opened at. The start's rule moves the page from there once; coming
 * back to `/` later (leaving a home, a way back) stays where the person asked to go.
 */
let atOpening =
  typeof window !== 'undefined' &&
  window.location.pathname === '/' &&
  !window.location.search &&
  !window.location.hash;

/** The pages of the account site, never a box's: they leave the record as it was. */
const NOT_A_BOX = new Set([
  '/',
  '/all',
  '/account',
  '/account/delete',
  '/billing',
  '/add',
  '/link',
  '/login',
  '/migrate',
  '/mobile',
  '/signup',
  '/waitlist',
  '/whombats',
  '/appliances',
  '/auth/verify',
  '/home/join',
]);

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The home used last in this browser, or null when the box used last was a Whombat (or nothing is known). */
export function readWebLastBox(): LastBox | null {
  try {
    const raw = storage()?.getItem(KEY);
    return raw ? readLastBox(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function keep(last: LastBox | null): void {
  const s = storage();
  if (!s || sameLastBox(readWebLastBox(), last)) return;
  try {
    if (last) s.setItem(KEY, writeLastBox(last));
    else s.removeItem(KEY);
  } catch {
    // A full or blocked storage: the app opens as it did before.
  }
}

/**
 * What the address the page shows now says about the box in use: a home's page keeps that home, a Whombat's page
 * (`/?box=…`, or any page inside one) hands the record back to the registry; the account's own pages change nothing.
 */
export function noteWebLastBox(pathname: string, search = ''): void {
  if (pathname !== '/' || search) atOpening = false;
  const home = homeBoxOfPath(pathname);
  if (home) keep({ kind: 'home', box: home });
  else if (pathname === '/' && new URLSearchParams(search).has('box')) keep(null);
  else if (
    !NOT_A_BOX.has(pathname) &&
    !pathname.startsWith('/appliances/') &&
    !pathname.startsWith('/homebox')
  )
    keep(null);
}

/** Where this browser starts now, from what it is let in to and what was used last. */
export function webStartAt(registry: ApplianceRegistry): StartAt {
  return whereToStart({
    whombats: registry
      .list()
      .filter((a) => a.enrolled)
      .map((a) => a.device),
    homes: readWebOwnHomeBoxes().map((b) => b.box),
    last: readWebLastBox(),
    lastWhombat: registry.lastUsed(),
    allWithSeveral: true,
  });
}

/** The address of a start: `/all`, `/` with the Whombat marked used last (or with nothing to open), a home's page. */
export function webStartPath(registry: ApplianceRegistry, at: StartAt = webStartAt(registry)): string {
  switch (at.kind) {
    case 'all':
      return '/all';
    case 'home':
      return homeBoxPath(at.box);
    case 'whombat':
      registry.setLastUsed(at.device);
      return '/';
    default:
      return '/';
  }
}

/**
 * At `/` with fewer than two Whombats: the home to open in place of the Whombat or the list, when the box used last (or
 * the only kind there is) is a home; null to stay.
 */
export function webHomeAtStart(registry: ApplianceRegistry): string | null {
  const at = webStartAt(registry);
  return at.kind === 'home' ? homeBoxPath(at.box) : null;
}

/**
 * Where the page opened at `/`: the home to go to in place of it, once (see `webHomeAtStart`). `lastOnly`: only when the
 * box used last here was that home, for a browser that isn't signed in (it may have Whombats of an account that would
 * show after signing in).
 */
export function webHomeAtOpen(registry: ApplianceRegistry, lastOnly = false): string | null {
  if (!atOpening) return null;
  if (lastOnly && readWebLastBox()?.kind !== 'home') return null;
  return webHomeAtStart(registry);
}
