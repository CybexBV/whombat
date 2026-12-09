/**
 * Links to a Whombat Home: which links are one, and where each opens — in the person's Whombat as any link, or the
 * Home-only pages when the phone has no Whombat to open.
 */
import { homeInviteLink } from '@whombat/client/home-box-app';
import { describe, expect, it } from 'vitest';
import { appUrl } from '../managed/incoming';
import {
  type HomeLink,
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

  it('comes in as a link of its own, before burrow pages', () => {
    expect(appUrl(`whombat://homebox/${BOX}`, UI)).toEqual({
      kind: 'link',
      link: { kind: 'home', home: { to: 'box', box: BOX, page: 'home' }, app: true },
    });
    expect(appUrl(`https://app.whombat.com/home/join#${AWAY}`, UI)).toEqual({
      kind: 'link',
      link: { kind: 'home', home: { to: 'join', invite: AWAY }, app: false },
    });
  });
});

describe('where a Whombat Home’s link opens', () => {
  const box: HomeLink = { to: 'box', box: BOX, page: 'people' };
  const invite: HomeLink = { to: 'join', invite: AWAY };

  it('with a Whombat: there, as any link; one shown now hears the app’s own address itself', () => {
    expect(homeLinkWay({ home: box, app: false }, { whombat: true, showing: true })).toEqual({
      way: 'whombat',
      path: `/homebox/${BOX}/people`,
    });
    expect(homeLinkWay({ home: box, app: true }, { whombat: true, showing: true })).toEqual({
      way: 'whombat',
      path: null,
    });
    expect(homeLinkWay({ home: invite, app: true }, { whombat: true, showing: false })).toEqual({
      way: 'whombat',
      path: `/home/join#${AWAY}`,
    });
  });

  it('without one: the Home-only pages, at the box’s page or at Add a Whombat Home with the invite', () => {
    expect(homeLinkWay({ home: box, app: true }, { whombat: false, showing: false })).toEqual({
      way: 'homeOnly',
      start: { screen: 'box', box: BOX, page: 'people' },
    });
    expect(homeLinkWay({ home: invite, app: false }, { whombat: false, showing: false })).toEqual({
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
