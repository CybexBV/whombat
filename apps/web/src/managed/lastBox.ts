/**
 * Where the web app opens (docs/decisions/multi-box.md, docs/decisions/product-apps.md): after a sign-in and at `/`,
 * All Whombats with two or more Whombats, otherwise the box used last, a home or a Whombat; someone with only homes
 * lands in their home. A Whombat used last is the registry's own record; this browser keeps beside it only whether the
 * box used last was a home, and which: a home's page sets it, a Whombat's page clears it.
 *
 * Each product keeps its own latest selection: the registry's Whombat for Whombat, and the home used last for Whombat
 * Home (`whombat:last-home`), which opening a Whombat never clears. Someone who uses both may choose which product `/`
 * opens (`whombat:start-product`); until they do, the rule above stands.
 */
import { homeBoxPath } from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type LastBox,
  readLastBox,
  type StartAt,
  sameLastBox,
  whereToStart,
  writeLastBox,
} from '@whombat/client/managed';
import type { AppProduct } from '@whombat/protocol/session';
import {
  HOME_ENTRY_PATH,
  HOME_LIST_PATH,
  HOME_PHONE_PATH,
  HOME_VERIFY_PATH,
  HOME_WELCOME_PATH,
  homeBoxKeyOfPath,
} from '../features/homeBoxApp/homeOnlyPath';
import { readWebOwnHomeBoxes } from '../features/homeBoxApp/stores';

const KEY = 'whombat:last-box';
/** Whombat Home's own latest selection: the home used last, kept while Whombats are used. */
const LAST_HOME_KEY = 'whombat:last-home';
/** The product `/` opens, when the person chose one. */
const START_PRODUCT_KEY = 'whombat:start-product';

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
  '/auth/phone',
  '/home/join',
  HOME_VERIFY_PATH,
  HOME_PHONE_PATH,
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
  const home = homeBoxKeyOfPath(pathname);
  if (home) {
    keep({ kind: 'home', box: home });
    keepLastHome(home);
  } else if (pathname === '/' && new URLSearchParams(search).has('box')) keep(null);
  else if (
    !NOT_A_BOX.has(pathname) &&
    !pathname.startsWith('/appliances/') &&
    !pathname.startsWith('/homebox')
  )
    keep(null);
}

/** Whombat Home's own latest selection in this browser: the home used last, whatever Whombat was used since. */
export function readWebLastHome(): string | null {
  try {
    const raw = storage()?.getItem(LAST_HOME_KEY);
    return raw && homeBoxKeyOfPath(homeBoxPath(raw)) === raw ? raw : null;
  } catch {
    return null;
  }
}

function keepLastHome(box: string): void {
  const s = storage();
  try {
    if (s && s.getItem(LAST_HOME_KEY) !== box) s.setItem(LAST_HOME_KEY, box);
  } catch {
    // A full or blocked storage: Home opens its first home.
  }
}

/** The product `/` opens in this browser, when the person chose one; null keeps the rule of the box used last. */
export function readWebStartProduct(): AppProduct | null {
  try {
    const raw = storage()?.getItem(START_PRODUCT_KEY);
    return raw === 'home' || raw === 'whombat' ? raw : null;
  } catch {
    return null;
  }
}

/** Chooses the product `/` opens; null goes back to opening where the person was last. */
export function writeWebStartProduct(product: AppProduct | null): void {
  const s = storage();
  if (!s) return;
  try {
    if (product) s.setItem(START_PRODUCT_KEY, product);
    else s.removeItem(START_PRODUCT_KEY);
  } catch {
    // A full or blocked storage: `/` opens as it did before.
  }
}

/**
 * Whether this page runs in an installed app's own window rather than a browser tab. Whombat Home's installed app opens
 * at `/homebox`, so an installed window at `/` is Whombat's own.
 */
function installedWindow(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
    return ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some(
      (mode) => window.matchMedia?.(`(display-mode: ${mode})`).matches === true,
    );
  } catch {
    return false;
  }
}

/**
 * The product the start follows here: the person's choice, except Home's inside the installed Whombat window, which
 * keeps opening Whombat as it always did (Home has its own installed app).
 */
function startProductHere(): AppProduct | null {
  const product = readWebStartProduct();
  return product === 'home' && installedWindow() ? null : product;
}

/** The homes this browser keeps, by key. */
function keptHomes(): string[] {
  return readWebOwnHomeBoxes().map((b) => b.box);
}

/** The home Whombat Home opens: its own last one while it is kept, else the box used last if a home, else the first. */
function homeToOpen(homes: readonly string[]): string | null {
  const last = readWebLastHome();
  if (last && homes.includes(last)) return last;
  const box = readWebLastBox();
  if (box?.kind === 'home' && homes.includes(box.box)) return box.box;
  return homes[0] ?? null;
}

/**
 * Where Whombat Home's front door (`/homebox`) goes: the home to open, else Home's own list for someone signed in (the
 * account may list homes this browser doesn't keep yet), else the welcome.
 */
export function homeEntryTarget(signedIn: boolean, homes: readonly string[] = keptHomes()): string {
  const home = homeToOpen(homes);
  if (home) return homeBoxPath(home);
  return signedIn ? HOME_LIST_PATH : HOME_WELCOME_PATH;
}

/** Where this browser starts now, from what it is let in to, what was used last and the product the person chose. */
export function webStartAt(registry: ApplianceRegistry): StartAt {
  const whombats = registry
    .list()
    .filter((a) => a.enrolled)
    .map((a) => a.device);
  const homes = keptHomes();
  const product = startProductHere();
  if (product === 'home') {
    const home = homeToOpen(homes);
    return home ? { kind: 'home', box: home } : { kind: 'list' };
  }
  // Whombat chosen: its own selection alone, never a home used since.
  return whereToStart({
    whombats,
    homes: product === 'whombat' ? [] : homes,
    last: product === 'whombat' ? null : readWebLastBox(),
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
      return startProductHere() === 'home' ? HOME_ENTRY_PATH : '/';
  }
}

/**
 * At `/` with fewer than two Whombats: the home to open in place of the Whombat or the list, when the box used last (or
 * the only kind there is) is a home; null to stay.
 */
export function webHomeAtStart(registry: ApplianceRegistry): string | null {
  const at = webStartAt(registry);
  if (at.kind === 'home') return homeBoxPath(at.box);
  // Home chosen and no home here yet: its front door, which welcomes.
  return startProductHere() === 'home' ? HOME_ENTRY_PATH : null;
}

/**
 * Where the page opened at `/`: the home to go to in place of it, once (see `webHomeAtStart`). `lastOnly`: only when the
 * box used last here was that home, for a browser that isn't signed in (it may have Whombats of an account that would
 * show after signing in).
 */
export function webHomeAtOpen(registry: ApplianceRegistry, lastOnly = false): string | null {
  if (!atOpening) return null;
  const product = startProductHere();
  if (product === 'whombat') return null;
  if (lastOnly && readWebLastBox()?.kind !== 'home' && product !== 'home') return null;
  return webHomeAtStart(registry);
}

/**
 * Where Whombat opens when the person switches to it: its own latest selection (All Whombats with two or more, else
 * the Whombat used last), never a home, and Manage your boxes with none here. The box used last is a Whombat's from now.
 */
export function whombatStartPath(registry: ApplianceRegistry): string {
  keep(null);
  const at = whereToStart({
    whombats: registry
      .list()
      .filter((a) => a.enrolled)
      .map((a) => a.device),
    homes: [],
    last: null,
    lastWhombat: registry.lastUsed(),
    allWithSeveral: true,
  });
  if (at.kind === 'all') return '/all';
  if (at.kind === 'whombat') {
    registry.setLastUsed(at.device);
    return '/';
  }
  return '/whombats';
}
