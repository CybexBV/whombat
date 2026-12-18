/**
 * What Whombat Home's own app opens (docs/decisions/home.md), apart from drawing it: where it starts (the home used
 * last, else the first screen, which opens the phone's only home by itself), and what a link or a tapped notification
 * asks for (a home's page, Home's front door or first screen, a page only the hosted app has). Whombat's links aren't
 * Home's: the Home app opens none of them. Pure, so it is unit-tested.
 */
import type { PhoneSignInLink } from '@whombat/client/managed';
import type { AppUrl } from '../managed/incoming';
import { homeOnlyStartOf } from '../navigation/homeLinks';
import type { PushTap } from '../navigation/routes';
import type { HomeClaimTarget } from './homeLinkAccount';
import type { HomeOnlyStart } from './homeOnly';

/**
 * What the Home app shows under any sign-in: its first screen, one home's pages, a Home box's code of eight letters
 * going into the account's Link, or the claim of an unclaimed home in it.
 */
export type HomeView =
  | { name: 'welcome' }
  | { name: 'homes'; start: HomeOnlyStart; link?: number }
  | { name: 'code' }
  | { name: 'claim'; target: HomeClaimTarget };

export const WELCOME: HomeView = Object.freeze({ name: 'welcome' });

/** Where the app starts: the home used last on this phone, else the first screen. */
export function firstHomeView(last: HomeOnlyStart | null): HomeView {
  return last ? { name: 'homes', start: last } : WELCOME;
}

/**
 * A link or tap the Home app takes: its account's sign-in (emailed or the computer's code), a home's page or an
 * invite, an alert, Home's front door (`entry`: the app as it is, or where it starts), its first screen (`list`: the
 * list of homes and the welcome are one screen here) or a home's page only the hosted app has (`web`).
 */
export type HomeAppUrl =
  | { kind: 'magic'; token: string }
  | { kind: 'phone'; link: PhoneSignInLink }
  | { kind: 'home'; start: HomeOnlyStart }
  | { kind: 'entry' }
  | { kind: 'list' }
  | { kind: 'web'; url: string }
  | { kind: 'tap'; tap: PushTap };

/**
 * Only Home's own: its front door, a home's pages or an invite, its sign-in callbacks and a tapped notification. Every
 * other link (a Whombat's page, a claim, adding a device to a Whombat) is Whombat's, and opens nothing here.
 */
export function homeAppUrlOf(got: AppUrl | null): HomeAppUrl | null {
  if (!got) return null;
  if (got.kind === 'magic') return { kind: 'magic', token: got.token };
  if (got.kind === 'phone') return { kind: 'phone', link: got.link };
  if (got.kind === 'tap') return { kind: 'tap', tap: got.tap };
  if (got.link.kind !== 'home') return null;
  const { home } = got.link;
  switch (home.to) {
    case 'box':
    case 'join':
      return { kind: 'home', start: homeOnlyStartOf(home) };
    case 'entry':
      return { kind: 'entry' };
    case 'homes':
    case 'welcome':
      return { kind: 'list' };
    case 'web':
      return { kind: 'web', url: home.url };
  }
}

/**
 * The view a link to a home's page opens: its pages afresh at `start` (`link` the link's count), never the same pages
 * where the person went meanwhile.
 */
export function linkedHomeView(start: HomeOnlyStart, link: number): HomeView {
  return { name: 'homes', start, link };
}

/**
 * The view anything else opens at `start` (the first screen, a notification, a passkey's home): the pages afresh only
 * when they show another place, so a notification for the pages already open is taken there.
 */
export function openedHomeView(now: HomeView, start: HomeOnlyStart): HomeView {
  return now.name === 'homes' && now.link !== undefined
    ? { name: 'homes', start, link: now.link }
    : { name: 'homes', start };
}

/** The first screen, for a link to Home's list or welcome: a new value, so the first home doesn't open by itself. */
export function listedHomeView(): HomeView {
  return { name: 'welcome' };
}

/**
 * The first screen opens the phone's home by itself once per run, when the app started there with no home used last
 * and no link moved it meanwhile. With several homes it opens the first, as the first screen lists them.
 */
export function firstOwnHomeView(now: HomeView, started: HomeView, box: string | null): HomeView {
  if (!box || now !== started || now.name !== 'welcome') return now;
  return { name: 'homes', start: { screen: 'box', box } };
}

/** What the account part of the first screen says: signed in as, signed out, or control can't be reached. */
export type HomeAccountLine =
  | { kind: 'signedIn'; email: string }
  | { kind: 'signedOut' }
  | { kind: 'unreachable' }
  | { kind: 'loading' };

export function homeAccountLine(
  cloud: { account: { email: string } } | null | 'loading' | 'unreachable',
): HomeAccountLine {
  if (cloud === 'loading') return { kind: 'loading' };
  if (cloud === 'unreachable') return { kind: 'unreachable' };
  return cloud ? { kind: 'signedIn', email: cloud.account.email } : { kind: 'signedOut' };
}
