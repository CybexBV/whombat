/**
 * Each app opens only its own links: a sign-in comes back to the app that asked for it, a Home link never opens a
 * Whombat and a Whombat link never opens a home. Anything of the other app is null.
 */
import { phoneSignInLink } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { pushTapUrl } from '../navigation/routes';
import { appUrl, incomingLink, linkProductOf } from './incoming';
import { homeAppUrl, homePhoneSignInLink } from './incomingHome';
import { productPhoneSignInLink } from './signInProduct';

const UI = ['https://app.example.com'];
const ORIGIN = UI[0] as string;
const PEER = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const HOME_KEY = '12D3KooWHomeBoxKey1';
const TOKEN = 'tok_0123456789abcdefABCDEF';
const KEY = 'k'.repeat(43);

const whombatMagic = [`${ORIGIN}/auth/verify#token=${TOKEN}`, `whombat://auth/verify#token=${TOKEN}`];
const homeMagic = [
  `${ORIGIN}/home/auth/verify#token=${TOKEN}`,
  `whombat-home://home/auth/verify#token=${TOKEN}`,
  `whombat-home://auth/verify#token=${TOKEN}`,
];
const whombatPhone = phoneSignInLink(ORIGIN, {
  token: TOKEN,
  key: KEY,
  appliance: { device: 'dev_1', peerId: PEER },
});
const homePhone = [
  phoneSignInLink(ORIGIN, { token: TOKEN, key: KEY, appliance: null }, 'home'),
  `whombat-home://home/auth/phone#t=${TOKEN}&k=${KEY}`,
  `whombat-home://auth/phone#t=${TOKEN}&k=${KEY}`,
];
const homePages = [
  `${ORIGIN}/homebox/${HOME_KEY}`,
  `${ORIGIN}/homebox/${HOME_KEY}/settings`,
  `whombat://homebox/${HOME_KEY}/people`,
  `${ORIGIN}/home/join`,
];

describe('the Whombat app', () => {
  it('reads its own sign-in callbacks as before', () => {
    for (const url of whombatMagic)
      expect(appUrl(url, UI, 'whombat')).toEqual({ kind: 'magic', token: TOKEN });
    expect(appUrl(whombatPhone, UI, 'whombat')).toMatchObject({
      kind: 'phone',
      link: { token: TOKEN, appliance: { device: 'dev_1', peerId: PEER } },
    });
  });

  it('opens none of Home’s callbacks, pages or invitations', () => {
    for (const url of [...homeMagic, ...homePhone, ...homePages]) {
      expect(appUrl(url, UI, 'whombat')).toBeNull();
      expect(incomingLink(url, UI, 'whombat')).toBeNull();
    }
  });

  it('reads only Whombat’s QR code', () => {
    expect(productPhoneSignInLink(whombatPhone, UI, 'whombat')).toMatchObject({ token: TOKEN });
    for (const url of homePhone) expect(productPhoneSignInLink(url, UI, 'whombat')).toBeNull();
  });
});

describe('the Home app', () => {
  it('reads its own sign-in callbacks, the short scheme forms too', () => {
    for (const url of homeMagic) expect(appUrl(url, UI, 'home')).toEqual({ kind: 'magic', token: TOKEN });
    for (const url of homePhone) {
      expect(appUrl(url, UI, 'home')).toEqual({
        kind: 'phone',
        link: { token: TOKEN, key: KEY, appliance: null },
      });
      expect(homePhoneSignInLink(url, UI)).toEqual({ token: TOKEN, key: KEY, appliance: null });
    }
  });

  it('fails closed on Whombat’s callbacks, pages and QR code', () => {
    for (const url of [
      ...whombatMagic,
      whombatPhone,
      `${ORIGIN}/appliances/dev_1/burrow-hq/chat`,
      `whombat://appliances/dev_1/add#p=${PEER}`,
      `${ORIGIN}/claim#v=1&d=dev_1&p=${PEER}`,
      `whombat://homebox/${HOME_KEY}`,
    ])
      expect(appUrl(url, UI, 'home')).toBeNull();
    expect(productPhoneSignInLink(whombatPhone, UI, 'home')).toBeNull();
    // Another host's Home callback is no sign-in either.
    expect(appUrl(`https://evil.example/home/auth/verify#token=${TOKEN}`, UI, 'home')).toBeNull();
  });

  it('opens a home’s pages on the hosted app or its own scheme', () => {
    expect(appUrl(`${ORIGIN}/homebox/${HOME_KEY}/settings`, UI, 'home')).toEqual({
      kind: 'link',
      link: { kind: 'home', home: { to: 'box', box: HOME_KEY, page: 'settings' }, app: false },
    });
    expect(homeAppUrl(`whombat-home://homebox/${HOME_KEY}/people`, UI)).toEqual({
      kind: 'link',
      link: { kind: 'home', home: { to: 'box', box: HOME_KEY, page: 'people' }, app: true },
    });
    expect(incomingLink(`${ORIGIN}/home/join`, UI, 'home')).toEqual({
      kind: 'home',
      home: { to: 'join', invite: null },
      app: false,
    });
  });

  it('reads Home’s own /homebox pages by their words, never as a home', () => {
    const home = (url: string) => {
      const got = appUrl(url, UI, 'home');
      return got?.kind === 'link' && got.link.kind === 'home' ? got.link.home : null;
    };
    expect(home(`${ORIGIN}/homebox/add`)).toEqual({ to: 'join', invite: null });
    for (const url of [`${ORIGIN}/homebox`, `${ORIGIN}/homebox/`, 'whombat-home://homebox'])
      expect(home(url), url).toEqual({ to: 'entry' });
    expect(home(`${ORIGIN}/homebox/homes`)).toEqual({ to: 'homes' });
    expect(home('whombat-home://homebox/welcome')).toEqual({ to: 'welcome' });
  });

  it('opens every page under a home under its own scheme too, the hosted-only ones on the hosted app', () => {
    expect(homeAppUrl(`whombat-home://homebox/${HOME_KEY}/rooms/kitchen`, UI)).toEqual({
      kind: 'link',
      link: {
        kind: 'home',
        home: { to: 'box', box: HOME_KEY, page: { at: 'room', room: 'kitchen' } },
        app: true,
      },
    });
    expect(homeAppUrl(`whombat-home://homebox/${HOME_KEY}/wall`, UI)).toMatchObject({
      link: { home: { to: 'web', url: `${ORIGIN}/homebox/${HOME_KEY}/wall` } },
    });
  });

  it('opens a tapped notification under either scheme', () => {
    const tap = { kind: 'alert', ref: 'r'.repeat(22) };
    expect(appUrl(pushTapUrl(tap), UI, 'home')).toEqual({ kind: 'tap', tap });
    expect(appUrl(pushTapUrl(tap).replace(/^whombat:/, 'whombat-home:'), UI, 'home')).toEqual({
      kind: 'tap',
      tap,
    });
  });
});

describe('which app a link is for', () => {
  it('names Home’s links and Whombat’s, and nothing for another host', () => {
    for (const url of [...homeMagic, ...homePhone, ...homePages]) expect(linkProductOf(url, UI)).toBe('home');
    for (const url of [...whombatMagic, whombatPhone, `${ORIGIN}/appliances/dev_1/chat`])
      expect(linkProductOf(url, UI)).toBe('whombat');
    expect(linkProductOf(`https://evil.example/homebox/${HOME_KEY}`, UI)).toBeNull();
  });
});
