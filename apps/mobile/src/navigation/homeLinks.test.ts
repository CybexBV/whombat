/**
 * Links to a Whombat Home: which links are one (Home's front door, a home's pages, an invite), and the hosted app's
 * address the Whombat app hands each on to.
 */

import { homeInviteLink } from '@whombat/client/home-box-app';
import { describe, expect, it } from 'vitest';
import { appUrl } from '../managed/incoming';
import { type HomeLink, homeForwardUrl, homeLinkOf, homeLinkPath, homeOnlyStartOf } from './homeLinks';
import { appUrlForPath } from './routes';

const UI = ['https://app.whombat.com'];
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const CODE = 'qrstuvwxyzABCDEFGHIJKL';
const AWAY = `${BOX}.${CODE}.linden-lane.whombat.app`;
const AT_HOME = `${BOX}.${CODE}`;

describe('a Whombat Home’s link', () => {
  it('keeps the selected dashboard page when forwarding a link from a message', () => {
    const path = `/homebox/${BOX}/dashboards/hb_abcdefghijklmnop?page=%222%22`;
    for (const extra of ['&key=secret', '&thread=msg_123', '&approval=42']) {
      expect(homeForwardUrl(appUrlForPath(path + extra), UI)).toBe(UI[0] + path);
    }
  });

  it('forwards just the recognised Home settings section', () => {
    const path = `/homebox/${BOX}/settings`;
    expect(homeForwardUrl(appUrlForPath(`${path}?section=updates&key=secret`), UI)).toBe(
      `${UI[0]}${path}?section=updates`,
    );
    expect(homeForwardUrl(appUrlForPath(`${path}?section=unknown`), UI)).toBe(UI[0] + path);
  });

  it('forwards a wall link from a message without its query', () => {
    const path = `/homebox/${BOX}/wall`;
    expect(homeForwardUrl(appUrlForPath(`${path}?key=secret`), UI)).toBe(UI[0] + path);
  });

  it('names a Home box’s page, from the app’s address or the web’s', () => {
    expect(homeLinkOf(`whombat://homebox/${BOX}`, UI)).toEqual({
      home: { to: 'box', box: BOX, page: 'home' },
      app: true,
    });
    expect(homeLinkOf(`whombat://homebox/${BOX}/settings`, UI)?.home).toEqual({
      to: 'box',
      box: BOX,
      page: 'settings',
    });
    expect(homeLinkOf(`https://app.whombat.com/homebox/${BOX}/people`, UI)).toEqual({
      home: { to: 'box', box: BOX, page: 'people' },
      app: false,
    });
  });

  it('carries an owner’s invite with its own address, or opens Add a Whombat Home without one', () => {
    expect(
      homeLinkOf(homeInviteLink({ box: BOX as never, code: CODE, host: 'linden-lane.whombat.app' }), UI),
    ).toEqual({ home: { to: 'join', invite: AWAY }, app: false });
    expect(homeLinkOf(`whombat://home/join#${AT_HOME}`, UI)).toEqual({
      home: { to: 'join', invite: AT_HOME },
      app: true,
    });
    expect(homeLinkOf('https://app.whombat.com/home/join#not-an-invite', UI)?.home).toEqual({
      to: 'join',
      invite: null,
    });
  });

  it('names any page under a home: the Home app’s own, or the hosted page on the origin it came from', () => {
    expect(
      homeLinkOf(`https://app.whombat.com/homebox/${BOX}/dashboards/hb_abcdefghijklmnop?page=lights`, UI),
    ).toEqual({
      home: {
        to: 'box',
        box: BOX,
        page: { at: 'dashboard', dashboard: 'hb_abcdefghijklmnop', page: 'lights' },
      },
      app: false,
    });
    expect(homeLinkOf(`https://APP.whombat.com/homebox/${BOX}/wall`, UI)?.home).toEqual({
      to: 'web',
      box: BOX,
      path: `/homebox/${BOX}/wall`,
      url: `https://app.whombat.com/homebox/${BOX}/wall`,
    });
    for (const part of ['discover', 'connectors'])
      expect(homeLinkOf(`whombat://homebox/${BOX}/${part}?key=secret`, [])?.home).toEqual({
        to: 'box',
        box: BOX,
        page: { at: 'settings', section: 'connectors' },
      });
    // The app's own address opens the hosted page on the app's first origin; without one there is nowhere to open it.
    expect(homeLinkOf(`whombat://homebox/${BOX}/wall`, UI)?.home).toMatchObject({
      to: 'web',
      url: `https://app.whombat.com/homebox/${BOX}/wall`,
    });
    expect(homeLinkOf(`whombat://homebox/${BOX}/wall`, [])).toBeNull();
  });

  it('names Home’s own pages on the hosted app by their words, never as a home', () => {
    for (const [path, home] of [
      ['/homebox', { to: 'entry' }],
      ['/homebox/', { to: 'entry' }],
      ['/homebox?push=1', { to: 'entry' }],
      ['/homebox/homes', { to: 'homes' }],
      ['/homebox/welcome/', { to: 'welcome' }],
      ['/homebox/add', { to: 'join', invite: null }],
    ] as const)
      expect(homeLinkOf(`https://app.whombat.com${path}`, UI)?.home, path).toEqual(home);
  });

  it('is nothing else: another site, a key that is a path, another page', () => {
    expect(homeLinkOf(`https://evil.example/home/join#${AT_HOME}`, UI)).toBeNull();
    expect(homeLinkOf('whombat://homebox/..%2Fsettings', UI)).toBeNull();
    expect(homeLinkOf(`whombat://homebox/${BOX}/rooms/..%2Fsettings`, UI)).toBeNull();
    expect(homeLinkOf('https://app.whombat.com/home/rooms', UI)).toBeNull();
    expect(homeLinkOf('https://app.whombat.com/homebox/homes/kitchen', UI)).toBeNull();
  });
});

describe('where the Whombat app hands a Whombat Home link on', () => {
  it('keeps the hosted app’s own Home address as it came, whatever its fragment carries', () => {
    for (const url of [
      `https://app.whombat.com/homebox/${BOX}/dashboards/main?page=2`,
      'https://app.whombat.com/homebox',
      `https://app.whombat.com/home/join#${AWAY}`,
      'https://app.whombat.com/home/auth/verify#token=abc&next=%2Fhomebox',
      'https://app.whombat.com/home/auth/phone#t=abc&k=def',
    ])
      expect(homeForwardUrl(url, UI)).toBe(url);
  });

  it('turns the app’s own address into the same page on the hosted app, the invite back in the fragment', () => {
    expect(homeForwardUrl(`whombat://homebox/${BOX}`, UI)).toBe(`https://app.whombat.com/homebox/${BOX}`);
    expect(homeForwardUrl(`whombat://homebox/${BOX}/settings`, UI)).toBe(
      `https://app.whombat.com/homebox/${BOX}/settings`,
    );
    expect(homeForwardUrl(`whombat://homebox/${BOX}/dashboards/hb_abcdefghijklmnop?page=2`, UI)).toBe(
      `https://app.whombat.com/homebox/${BOX}/dashboards/hb_abcdefghijklmnop?page=%222%22`,
    );
    expect(homeForwardUrl(`whombat://homebox/${BOX}/wall`, UI)).toBe(
      `https://app.whombat.com/homebox/${BOX}/wall`,
    );
    expect(homeForwardUrl('whombat://homebox/homes', UI)).toBe('https://app.whombat.com/homebox/homes');
    expect(homeForwardUrl(`whombat://home/join#${AT_HOME}`, UI)).toBe(
      `https://app.whombat.com/home/join#${encodeURIComponent(AT_HOME)}`,
    );
    expect(homeForwardUrl(`whombat://home/join?invite=${encodeURIComponent(AWAY)}`, UI)).toBe(
      `https://app.whombat.com/home/join#${encodeURIComponent(AWAY)}`,
    );
    expect(homeForwardUrl('whombat://home/join', UI)).toBe('https://app.whombat.com/home/join');
  });

  it('leaves out what the app’s address carried that the page doesn’t read: a widget’s key stays on the phone', () => {
    expect(homeForwardUrl(`whombat://homebox/${BOX}?widget=lights&key=${'k'.repeat(43)}&to=on`, UI)).toBe(
      `https://app.whombat.com/homebox/${BOX}`,
    );
    expect(homeForwardUrl(`whombat://homebox/${BOX}/wall?key=${'k'.repeat(43)}#t=abc`, UI)).toBe(
      `https://app.whombat.com/homebox/${BOX}/wall`,
    );
  });

  it('sends any other Home address of the app to Home’s start, carrying nothing', () => {
    for (const url of [
      'whombat://home',
      'whombat://home/room/kitchen',
      'whombat://home/auth/verify#token=abc',
      'whombat://homebox/..%2Fsettings',
    ])
      expect(homeForwardUrl(url, UI)).toBe('https://app.whombat.com/homebox');
  });

  it('is nothing for Whombat’s own links, another site, or another app’s address', () => {
    for (const url of [
      'https://app.whombat.com/auth/verify#token=abc',
      'https://app.whombat.com/home',
      'https://app.whombat.com/c/general',
      `https://evil.example/home/join#${AT_HOME}`,
      'whombat://homework',
      'whombat://inbox',
      `whombat-home://homebox/${BOX}`,
    ])
      expect(homeForwardUrl(url, UI)).toBeNull();
    expect(homeForwardUrl(`whombat://homebox/${BOX}`, [])).toBeNull();
  });

  it('comes in as a link of its own in the Home app, and opens nothing in the Whombat app', () => {
    expect(appUrl(`whombat-home://homebox/${BOX}`, UI, 'home')).toEqual({
      kind: 'link',
      link: { kind: 'home', home: { to: 'box', box: BOX, page: 'home' }, app: true },
    });
    expect(appUrl(`https://app.whombat.com/home/join#${AWAY}`, UI, 'home')).toEqual({
      kind: 'link',
      link: { kind: 'home', home: { to: 'join', invite: AWAY }, app: false },
    });
    expect(appUrl(`whombat://homebox/${BOX}`, UI, 'whombat')).toBeNull();
    expect(appUrl(`https://app.whombat.com/home/join#${AWAY}`, UI, 'whombat')).toBeNull();
  });
});

describe('where a Whombat Home’s link opens', () => {
  const box: HomeLink = { to: 'box', box: BOX, page: 'people' };
  const invite: HomeLink = { to: 'join', invite: AWAY };

  it('in the Home app: the home’s page over its Home page, or Add a Whombat Home with the invite', () => {
    expect(homeOnlyStartOf(box)).toEqual({ screen: 'box', box: BOX, page: 'people' });
    expect(homeOnlyStartOf(invite)).toEqual({ screen: 'add', invite: AWAY });
    expect(homeOnlyStartOf({ to: 'box', box: BOX, page: 'home' })).toEqual({ screen: 'box', box: BOX });
    expect(homeOnlyStartOf({ to: 'join', invite: null })).toEqual({ screen: 'add' });
  });

  it('in the Whombat app, the path is the same page’s app address, the invite filled in', () => {
    expect(appUrlForPath(homeLinkPath(box))).toBe(`whombat://homebox/${BOX}/people`);
    expect(appUrlForPath(`/homebox/${BOX}/rooms/kitchen`)).toBe(`whombat://homebox/${BOX}/rooms/kitchen`);
    expect(appUrlForPath(homeLinkPath(invite))).toBe(
      `whombat://home/join?invite=${encodeURIComponent(AWAY)}`,
    );
    expect(appUrlForPath(homeLinkPath({ to: 'join', invite: null }))).toBe('whombat://home/join');
  });
});
