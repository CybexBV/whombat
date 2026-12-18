/**
 * Whombat Home's own app: where it starts (the home used last, else its first screen, which opens the phone's first
 * home once), which links and taps it takes (a home, an invite, its account's sign-in, a notification) and that it
 * takes none of Whombat's, and what the first screen says about the account.
 */
import { describe, expect, it } from 'vitest';
import { appUrl } from '../managed/incoming';
import {
  firstHomeView,
  firstOwnHomeView,
  type HomeView,
  homeAccountLine,
  homeAppUrlOf,
  WELCOME,
} from './homeEntry';

const UI = ['https://app.whombat.com'];
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
// Read as the Home build reads them: a test runs as Whombat's build unless told otherwise.
const read = (url: string) => homeAppUrlOf(appUrl(url, UI, 'home'));

describe('where Whombat Home starts', () => {
  it('opens the home used last, else its first screen', () => {
    expect(firstHomeView({ screen: 'box', box: BOX })).toEqual({
      name: 'homes',
      start: { screen: 'box', box: BOX },
    });
    expect(firstHomeView(null)).toBe(WELCOME);
  });

  it('opens the phone’s first home once, only while nothing else opened', () => {
    const started: HomeView = WELCOME;
    expect(firstOwnHomeView(started, started, BOX)).toEqual({
      name: 'homes',
      start: { screen: 'box', box: BOX },
    });
    // No home on this phone: the first screen stays.
    expect(firstOwnHomeView(started, started, null)).toBe(started);
    // A link opened another home, or the add page, before the list was read: that stays.
    const linked: HomeView = { name: 'homes', start: { screen: 'add' } };
    expect(firstOwnHomeView(linked, started, BOX)).toBe(linked);
    // The person went back to the first screen meanwhile (a new value): it stays too.
    const back: HomeView = { name: 'welcome' };
    expect(firstOwnHomeView(back, started, BOX)).toBe(back);
  });
});

describe('links Whombat Home opens', () => {
  it('opens a home’s pages, its Settings and People, from the web’s and the app’s addresses', () => {
    expect(read(`https://app.whombat.com/homebox/${BOX}`)).toEqual({
      kind: 'home',
      start: { screen: 'box', box: BOX },
    });
    expect(read(`https://app.whombat.com/homebox/${BOX}/people`)).toEqual({
      kind: 'home',
      start: { screen: 'box', box: BOX, page: 'people' },
    });
    expect(read(`whombat://homebox/${BOX}/settings`)).toBeNull();
    expect(read(`whombat-home://homebox/${BOX}/settings`)).toEqual({
      kind: 'home',
      start: { screen: 'box', box: BOX, page: 'settings' },
    });
  });

  it('opens Add a Whombat Home for an invite link, also one it can’t read', () => {
    expect(read('https://app.whombat.com/home/join')).toEqual({ kind: 'home', start: { screen: 'add' } });
    const invite = read('https://app.whombat.com/home/join#not-an-invite');
    expect(invite).toEqual({ kind: 'home', start: { screen: 'add' } });
  });

  it('takes its account’s sign-in links and a tapped notification', () => {
    // Which callback paths are Home's is the link reader's (`appUrl`, by the app's product); these are what it sorted.
    expect(homeAppUrlOf({ kind: 'magic', token: 't0k3n' })).toEqual({ kind: 'magic', token: 't0k3n' });
    const link = { token: 't0k3n', key: 'k3y', appliance: null } as never;
    expect(homeAppUrlOf({ kind: 'phone', link })).toEqual({ kind: 'phone', link });
    expect(homeAppUrlOf({ kind: 'tap', tap: { kind: 'alert', ref: 'r1', from: 'f1' } })).toEqual({
      kind: 'tap',
      tap: { kind: 'alert', ref: 'r1', from: 'f1' },
    });
  });

  it('opens none of Whombat’s links: a Whombat’s page, a claim, a chat', () => {
    expect(read('https://app.whombat.com/appliances/dev_1/chat')).toBeNull();
    expect(read('https://app.whombat.com/claim')).toBeNull();
    expect(read('https://app.whombat.com/c/general')).toBeNull();
    expect(read('https://example.com/homebox/x')).toBeNull();
    expect(homeAppUrlOf(null)).toBeNull();
  });
});

describe('the account on Whombat Home’s first screen', () => {
  it('says who is signed in, signed out, or that control can’t be reached', () => {
    expect(homeAccountLine({ account: { email: 'noor@example.com' } })).toEqual({
      kind: 'signedIn',
      email: 'noor@example.com',
    });
    expect(homeAccountLine(null)).toEqual({ kind: 'signedOut' });
    expect(homeAccountLine('unreachable')).toEqual({ kind: 'unreachable' });
    expect(homeAccountLine('loading')).toEqual({ kind: 'loading' });
  });
});
