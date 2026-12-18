/**
 * Links to a Whombat Home: which links are one, where each opens in the Home app, and the hosted app's address the
 * Whombat app hands each on to.
 */

import { homeInviteLink } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { appUrl } from '../managed/incoming';
import {
  type HomeLink,
  homeForwardUrl,
  homeJoinAppUrl,
  homeLinkOf,
  homeLinkPath,
  homeLinkWay,
  homeOnlyStartOf,
} from './homeLinks';
import { appUrlForPath } from './routes';

const UI = ['https://app.whombat.com'];
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const CODE = 'qrstuvwxyzABCDEFGHIJKL';
const AWAY = `${BOX}.${CODE}.linden-lane.whombat.app`;
const AT_HOME = `${BOX}.${CODE}`;

describe('a Whombat Home’s link', () => {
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

  it('is nothing else: another site, a key that is a path, another page', () => {
    expect(homeLinkOf(`https://evil.example/home/join#${AT_HOME}`, UI)).toBeNull();
    expect(homeLinkOf('whombat://homebox/..%2Fsettings', UI)).toBeNull();
    expect(homeLinkOf(`whombat://homebox/${BOX}/rules`, UI)).toBeNull();
    expect(homeLinkOf('https://app.whombat.com/home/rooms', UI)).toBeNull();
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
    expect(homeForwardUrl(`whombat://home/join#${AT_HOME}`, UI)).toBe(
      `https://app.whombat.com/home/join#${encodeURIComponent(AT_HOME)}`,
    );
    expect(homeForwardUrl(`whombat://home/join?invite=${encodeURIComponent(AWAY)}`, UI)).toBe(
      `https://app.whombat.com/home/join#${encodeURIComponent(AWAY)}`,
    );
    expect(homeForwardUrl('whombat://home/join', UI)).toBe('https://app.whombat.com/home/join');
  });

  it('sends any other Home address of the app to Home’s start, carrying nothing', () => {
    for (const url of [
      'whombat://home',
      'whombat://home/room/kitchen',
      `whombat://homebox/${BOX}/rules`,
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

  it('opens the Home box’s own pages over the Whombat shown now, never in it', () => {
    const over = vi.fn(() => true);
    expect(homeLinkWay({ home: box }, over)).toEqual({ way: 'over' });
    expect(over).toHaveBeenCalledWith({ screen: 'box', box: BOX, page: 'people' });
    homeLinkWay({ home: invite }, over);
    expect(over).toHaveBeenLastCalledWith({ screen: 'add', invite: AWAY });
  });

  it('with no Whombat shown: the pages by themselves, at the box’s page or at Add a Whombat Home with the invite', () => {
    const none = () => false;
    expect(homeLinkWay({ home: box }, none)).toEqual({
      way: 'homeOnly',
      start: { screen: 'box', box: BOX, page: 'people' },
    });
    expect(homeLinkWay({ home: invite }, none)).toEqual({
      way: 'homeOnly',
      start: { screen: 'add', invite: AWAY },
    });
    expect(homeOnlyStartOf({ to: 'box', box: BOX, page: 'home' })).toEqual({ screen: 'box', box: BOX });
    expect(homeOnlyStartOf({ to: 'join', invite: null })).toEqual({ screen: 'add' });
  });

  it('in a Whombat, the path opens the same page, the invite filled in', () => {
    expect(appUrlForPath(homeLinkPath(box))).toBe(`whombat://homebox/${BOX}/people`);
    expect(appUrlForPath(homeLinkPath(invite))).toBe(
      `whombat://home/join?invite=${encodeURIComponent(AWAY)}`,
    );
    expect(appUrlForPath(homeLinkPath({ to: 'join', invite: null }))).toBe('whombat://home/join');
    // The app's own address, as the navigator of a Whombat shown now reads it: no fragment.
    expect(homeJoinAppUrl(`whombat://home/join#${AT_HOME}`)).toBe(`whombat://home/join?invite=${AT_HOME}`);
    expect(homeJoinAppUrl(`whombat://homebox/${BOX}`)).toBe(`whombat://homebox/${BOX}`);
  });
});
