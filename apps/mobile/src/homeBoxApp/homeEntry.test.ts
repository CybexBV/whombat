/**
 * Whombat Home's own app: where it starts (the home used last, else its first screen, which opens the phone's first
 * home once), which links and taps it takes (a home's page, an invite, its front door and first screen, a page only
 * the hosted app has, its account's sign-in, a notification) and where each opens, that it takes none of Whombat's,
 * and what the first screen says about the account.
 */
import { describe, expect, it } from 'vitest';
import { appUrl } from '../managed/incoming';
import {
  firstHomeView,
  firstOwnHomeView,
  type HomeView,
  homeAccountLine,
  homeAppUrlOf,
  linkedHomeView,
  listedHomeView,
  openedHomeView,
  WELCOME,
} from './homeEntry';
import { homeOnlyRoutes } from './homeOnly';

const UI = ['https://app.whombat.com'];
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const DASH = 'hb_abcdefghijklmnop';
const RULE = 'hr_abcdefghijklmnop';
const read = (url: string) => homeAppUrlOf(appUrl(url, UI, 'home'));
/** The pages a link opens the Home-only navigator with, the last on top. */
const opens = (url: string) => {
  const got = read(url);
  return got?.kind === 'home' ? homeOnlyRoutes(got.start) : got;
};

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

  it('opens a linked settings page over the list and drops unsupported sections', () => {
    const url = `https://app.whombat.com/homebox/${BOX}/settings`;
    const list = { name: 'HomeBoxSettings', params: { box: BOX } };
    expect(opens(`${url}?section=updates&secret=ignored`)).toEqual([
      { name: 'HomeBox', params: { box: BOX } },
      list,
      { name: 'HomeBoxSettings', params: { box: BOX, section: 'updates' } },
    ]);
    expect(opens(`${url}?section=android`)).toEqual([
      { name: 'HomeBox', params: { box: BOX } },
      list,
      { name: 'HomeBoxSettings', params: { box: BOX, section: 'devices' } },
    ]);
    for (const path of ['connectors?setup=1#secret', 'discover?key=secret', 'settings?section=connectors']) {
      const expected = [
        { name: 'HomeBox', params: { box: BOX } },
        list,
        { name: 'HomeBoxSettings', params: { box: BOX, section: 'connectors' } },
      ];
      expect(opens(`https://app.whombat.com/homebox/${BOX}/${path}`)).toEqual(expected);
      expect(opens(`whombat-home://homebox/${BOX}/${path}`)).toEqual(expected);
    }
    expect(opens(`${url}?section=__proto__`)).toEqual([{ name: 'HomeBox', params: { box: BOX } }, list]);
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

  it('opens a saved dashboard, its page and every page under a home where the web opens it, back to the home', () => {
    const home = { name: 'HomeBox', params: { box: BOX } };
    const at = `https://app.whombat.com/homebox/${BOX}`;
    expect(opens(`${at}?page=evening`)).toEqual([{ name: 'HomeBox', params: { box: BOX, page: 'evening' } }]);
    expect(opens(`${at}/dashboards/${DASH}?page=lights`)).toEqual([
      home,
      { name: 'HomeBoxDashboard', params: { box: BOX, dashboard: DASH, page: 'lights' } },
    ]);
    expect(opens(`whombat-home://homebox/${BOX}/dashboards/${DASH}/edit`)).toEqual([
      home,
      { name: 'HomeBoxDashboard', params: { box: BOX, dashboard: DASH } },
      { name: 'HomeBoxDashboardEdit', params: { box: BOX, dashboard: DASH } },
    ]);
    expect(opens(`${at}/dashboards`)).toEqual([home, { name: 'HomeBoxDashboards', params: { box: BOX } }]);
    expect(opens(`${at}/routines`)).toEqual([{ name: 'HomeBox', params: { box: BOX, tab: 'routines' } }]);
    expect(opens(`${at}/rooms/kitchen`)).toEqual([
      home,
      { name: 'HomeRoom', params: { room: 'kitchen', homeBox: BOX } },
    ]);
    expect(opens(`${at}/devices/plug-1`)).toEqual([
      home,
      { name: 'HomeDevice', params: { device: 'plug-1', homeBox: BOX } },
    ]);
    expect(opens(`${at}/automations/${RULE}/edit`)).toEqual([
      home,
      { name: 'HomeRule', params: { rule: RULE, homeBox: BOX } },
      { name: 'HomeRuleEdit', params: { rule: RULE, homeBox: BOX } },
    ]);
    expect(opens(`${at}/automations/new`)).toEqual([
      home,
      { name: 'HomeRuleEdit', params: { homeBox: BOX } },
    ]);
    expect(opens(`${at}/alerts/${'r'.repeat(22)}`)).toEqual([
      home,
      { name: 'HomeAlert', params: { box: BOX, ref: 'r'.repeat(22) } },
    ]);
    expect(opens(`${at}/settings/handover`)).toEqual([
      home,
      { name: 'HomeBoxSettings', params: { box: BOX } },
      { name: 'HomeBoxHandover', params: { box: BOX } },
    ]);
    expect(opens(`${at}/routines/help/new`)).toEqual([
      home,
      { name: 'HomeBoxAssistance', params: { box: BOX, start: 'manual' } },
    ]);
    expect(opens(`${at}/migrate?step=connect&manual=true`)).toEqual([
      home,
      { name: 'HomeBoxMigrate', params: { box: BOX, step: 'connect', manual: true } },
    ]);
    expect(opens(`${at}/channels?push=true`)).toEqual([
      home,
      { name: 'HomeBoxChannels', params: { box: BOX, push: true } },
    ]);
    expect(opens(`${at}/workflows?kind=charging`)).toEqual([
      home,
      { name: 'HomeBoxWorkflows', params: { box: BOX, kind: 'charging' } },
    ]);
    expect(opens(`${at}/compare/setup`)).toEqual([home, { name: 'HomeMapping', params: { homeBox: BOX } }]);
  });

  it('keeps the wall screen and the pages it hasn’t got on the hosted app, where the web asks for the way in', () => {
    expect(read(`https://app.whombat.com/homebox/${BOX}/wall`)).toEqual({
      kind: 'web',
      url: `https://app.whombat.com/homebox/${BOX}/wall`,
    });
    expect(read(`whombat-home://homebox/${BOX}/future?key=secret`)).toEqual({
      kind: 'web',
      url: `https://app.whombat.com/homebox/${BOX}/future`,
    });
  });

  it('takes Home’s front door as the app is, and its list and welcome as its first screen', () => {
    expect(read('https://app.whombat.com/homebox')).toEqual({ kind: 'entry' });
    expect(read('https://app.whombat.com/homebox/homes')).toEqual({ kind: 'list' });
    expect(read('whombat-home://homebox/welcome')).toEqual({ kind: 'list' });
    expect(read('https://app.whombat.com/homebox/add')).toEqual({ kind: 'home', start: { screen: 'add' } });
  });

  it('opens none of Whombat’s links: a Whombat’s page, a claim, a chat', () => {
    expect(read('https://app.whombat.com/appliances/dev_1/chat')).toBeNull();
    expect(read('https://app.whombat.com/claim')).toBeNull();
    expect(read('https://app.whombat.com/c/general')).toBeNull();
    expect(read('https://example.com/homebox/x')).toBeNull();
    expect(read(`whombat://homebox/${BOX}`)).toBeNull();
    expect(homeAppUrlOf(null)).toBeNull();
  });
});

describe('what a link does to the pages already open', () => {
  const start = { screen: 'box', box: BOX } as const;

  it('a link opens its page afresh, also the same page again; anything else keeps the pages', () => {
    const first = linkedHomeView(start, 1);
    expect(linkedHomeView(start, 2)).not.toEqual(first);
    // A notification or the first screen opening the same place keeps the pages the link opened.
    expect(openedHomeView(first, start)).toEqual(first);
    expect(openedHomeView(WELCOME, start)).toEqual({ name: 'homes', start });
  });

  it('a link to the list stays on the first screen: the phone’s first home doesn’t open over it', () => {
    const listed = listedHomeView();
    expect(listed).toEqual(WELCOME);
    expect(firstOwnHomeView(listed, WELCOME, BOX)).toBe(listed);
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
