/**
 * Whombat's way to Whombat Home (`homeProductUrl`) and the sign-in words each app's build shows (`signInWords`).
 */
import { describe, expect, it } from 'vitest';
import { PRODUCT_NAV_EN, PRODUCT_NAV_NL } from '../i18n/messages/productNav';
import { managedCopy } from './copy';
import { homeProductUrl } from './homeProductLink';
import { signInWords } from './signInWords';

describe('homeProductUrl', () => {
  const origin = 'https://app.example.com/';

  it('opens Home’s entry on the environment’s hosted app', () => {
    expect(homeProductUrl(undefined, origin)).toBe('https://app.example.com/homebox');
    expect(homeProductUrl({ screen: 'add' }, origin)).toBe('https://app.example.com/homebox');
    expect(homeProductUrl({ screen: 'box', box: '  ' }, origin)).toBe('https://app.example.com/homebox');
  });

  it('opens one home, or its Settings or People, with the box id kept as one path part', () => {
    expect(homeProductUrl({ screen: 'box', box: 'box_linden' }, origin)).toBe(
      'https://app.example.com/homebox/box_linden',
    );
    expect(homeProductUrl({ screen: 'box', box: 'a/b?c', page: 'people' }, origin)).toBe(
      'https://app.example.com/homebox/a%2Fb%3Fc/people',
    );
  });

  it('never carries an invite', () => {
    const url = homeProductUrl({ screen: 'add', invite: 'secret-invite' }, origin);
    expect(url).not.toContain('secret-invite');
  });
});

describe('signInWords', () => {
  it('Whombat’s build keeps Whombat’s own sign-in words', () => {
    for (const locale of ['en', 'nl']) {
      const words = signInWords(locale, 'whombat');
      const own = managedCopy(locale).signIn;
      for (const key of ['title', 'tip', 'scanSub', 'scanTip', 'scanTitle'] as const) {
        expect(words[key]).toBe(own[key]);
      }
    }
  });

  it('Home’s build names Whombat Home where the screen names the app, in English and Dutch', () => {
    const cases = [
      ['en', PRODUCT_NAV_EN],
      ['nl', PRODUCT_NAV_NL],
    ] as const;
    for (const [locale, words] of cases) {
      const home = signInWords(locale, 'home');
      const own = managedCopy(locale).signIn;
      expect(home.title).toBe(words['productNav.homeSignIn.title']);
      expect(home.tip).toBe(words['productNav.homeSignIn.tip']);
      expect(home.scanSub).toBe(words['productNav.homeSignIn.scanSub']);
      expect(home.scanTip).toBe(words['productNav.homeSignIn.scanTip']);
      // The steps themselves stay the account's.
      expect(home.send).toBe(own.send);
      expect(home.scan).toBe(own.scan);
    }
  });
});
