import { describe, expect, it } from 'vitest';
import { appSchemeLink, mobileAppOf, mobilePagePath, phoneLinkAppOf } from './product';

describe('which app a phone page is for', () => {
  it('reads Home only from `app=home`, everything else is Whombat', () => {
    expect(mobileAppOf('?app=home')).toBe('home');
    expect(mobileAppOf('?x=1&app=home')).toBe('home');
    for (const search of ['', '?app=whombat', '?app=Home', '?app=homebox', '?app=']) {
      expect(mobileAppOf(search)).toBe('whombat');
    }
  });

  it('links each app’s page, Whombat’s at the address it always had', () => {
    expect(mobilePagePath('whombat')).toBe('/mobile');
    expect(mobilePagePath('home')).toBe('/mobile?app=home');
    expect(mobileAppOf(new URL(mobilePagePath('home'), 'https://example.com').search)).toBe('home');
  });

  it('tells the QR code’s pages apart by path', () => {
    expect(phoneLinkAppOf('/auth/phone')).toBe('whombat');
    expect(phoneLinkAppOf('/auth/phone/')).toBe('whombat');
    expect(phoneLinkAppOf('/home/auth/phone')).toBe('home');
    for (const path of ['/auth/verify', '/home/auth/verify', '/homebox', '/mobile', '/x/auth/phone']) {
      expect(phoneLinkAppOf(path)).toBeNull();
    }
  });

  it('opens each app in its own scheme', () => {
    const fragment = new URLSearchParams({ t: 'token', k: 'key' });
    expect(appSchemeLink('whombat', fragment)).toBe('whombat://auth/phone#t=token&k=key');
    expect(appSchemeLink('home', fragment)).toBe('whombat-home://home/auth/phone#t=token&k=key');
  });
});
