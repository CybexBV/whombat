import { describe, expect, it } from 'vitest';
import {
  ANDROID_RELEASE_CERT_SHA256,
  APP_IDENTITIES,
  APP_LINK_PATHS,
  AppProduct,
  appForLinkPath,
  appleAppId,
  appOpensLinkPath,
  appProductOf,
  HOSTED_APPLE_APP_SITE_ASSOCIATION,
  HOSTED_ASSET_LINKS,
  magicLinkPath,
  phoneSignInPath,
  sameAppProduct,
  ZONE_APPLE_APP_SITE_ASSOCIATION,
  ZONE_ASSET_LINKS,
} from './apps.js';
import { base64urlEncode } from './bytes.js';
import { BOX_ASSET_LINKS } from './own-address.js';
import {
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_APPLE_ASSOCIATION,
  PERSONAL_PASSKEY_ASSET_LINKS,
} from './session/index.js';

/** A path each glob stands for: `*` filled in with a slug or a box key. */
const sample = (glob: string) => glob.replaceAll('*', 'k3y');

describe('the app selector', () => {
  it('reads an absent app as Whombat, so older clients keep their links', () => {
    expect(appProductOf(undefined)).toBe('whombat');
    expect(appProductOf(null)).toBe('whombat');
    expect(magicLinkPath()).toBe('/auth/verify');
    expect(phoneSignInPath()).toBe('/auth/phone');
    expect(magicLinkPath('home')).toBe('/home/auth/verify');
    expect(phoneSignInPath('home')).toBe('/home/auth/phone');
  });

  it('binds a link to the app that asked for it, an absent app counting as Whombat', () => {
    expect(sameAppProduct(undefined, undefined)).toBe(true);
    expect(sameAppProduct(undefined, 'whombat')).toBe(true);
    expect(sameAppProduct('home', 'home')).toBe(true);
    expect(sameAppProduct(undefined, 'home')).toBe(false);
    expect(sameAppProduct('home', null)).toBe(false);
  });

  it('knows two apps only', () => {
    for (const bad of ['homebox', 'Home', 'house', '', null, 1])
      expect(AppProduct.safeParse(bad).success).toBe(false);
  });
});

describe('the apps’ identities', () => {
  it('keeps Whombat’s and gives Home its own', () => {
    expect(APP_IDENTITIES.whombat).toEqual({
      androidPackage: 'com.whombat.mobile',
      iosBundleId: 'com.whombat.mobile',
      scheme: 'whombat',
    });
    expect(APP_IDENTITIES.home).toEqual({
      androidPackage: 'com.whombat.home',
      iosBundleId: 'com.whombat.home',
      scheme: 'whombat-home',
    });
    expect(appleAppId('whombat')).toBe('4R8P9MTF9T.com.whombat.mobile');
  });

  it('signs both Android apps with the release key whose origin every verifier accepts', () => {
    const bytes = Uint8Array.from(ANDROID_RELEASE_CERT_SHA256.split(':').map((h) => Number.parseInt(h, 16)));
    expect(PASSKEY_ANDROID_ORIGINS).toEqual([`android:apk-key-hash:${base64urlEncode(bytes)}`]);
  });
});

describe('verified links', () => {
  it('opens each path in one app only', () => {
    for (const glob of APP_LINK_PATHS.home) {
      expect(appForLinkPath(sample(glob)), glob).toBe('home');
      expect(appOpensLinkPath('whombat', sample(glob)), glob).toBe(false);
    }
    for (const glob of APP_LINK_PATHS.whombat) {
      expect(appForLinkPath(sample(glob)), glob).toBe('whombat');
      expect(appOpensLinkPath('home', sample(glob)), glob).toBe(false);
    }
  });

  it('gives Home its box pages, invitations and sign-in callbacks, also under Whombat’s wider patterns', () => {
    for (const path of [
      '/homebox',
      '/homebox/k3y',
      '/homebox/k3y/chat',
      '/homebox/k3y/automations/x',
      '/home/join',
      '/home/auth/verify',
      '/home/auth/phone',
    ])
      expect(appForLinkPath(path), path).toBe('home');
    for (const path of ['/auth/verify', '/burrow-hq/chat', '/appliances/k3y', '/invitations/accept'])
      expect(appForLinkPath(path), path).toBe('whombat');
    // Whombat's own Home place and the account stay in the browser.
    for (const path of ['/', '/home', '/home/devices', '/homeboxes', '/account', '/add'])
      expect(appForLinkPath(path), path).toBeNull();
  });
});

describe('the association files', () => {
  it('let both apps use the hosted app’s passkeys and open their links, Whombat first for older readers', () => {
    expect(HOSTED_ASSET_LINKS.map((s) => s.target.package_name)).toEqual([
      'com.whombat.mobile',
      'com.whombat.home',
    ]);
    for (const s of HOSTED_ASSET_LINKS) {
      expect(s.relation).toEqual([
        'delegate_permission/common.handle_all_urls',
        'delegate_permission/common.get_login_creds',
      ]);
      expect(s.target.sha256_cert_fingerprints).toEqual([ANDROID_RELEASE_CERT_SHA256]);
    }
    expect(HOSTED_APPLE_APP_SITE_ASSOCIATION.webcredentials.apps).toEqual([
      '4R8P9MTF9T.com.whombat.mobile',
      '4R8P9MTF9T.com.whombat.home',
    ]);
    // An iPhone reads the entries in order: Home's narrower paths first.
    expect(HOSTED_APPLE_APP_SITE_ASSOCIATION.applinks?.details.map((d) => d.appIDs)).toEqual([
      ['4R8P9MTF9T.com.whombat.home'],
      ['4R8P9MTF9T.com.whombat.mobile'],
    ]);
    expect(BOX_ASSET_LINKS).toBe(HOSTED_ASSET_LINKS);
  });

  it('let both apps use your passkey on the zone, and open nothing there', () => {
    expect(PERSONAL_PASSKEY_ASSET_LINKS).toBe(ZONE_ASSET_LINKS);
    expect(PERSONAL_PASSKEY_APPLE_ASSOCIATION).toBe(ZONE_APPLE_APP_SITE_ASSOCIATION);
    expect(ZONE_ASSET_LINKS.map((s) => [s.target.package_name, s.relation])).toEqual([
      ['com.whombat.mobile', ['delegate_permission/common.get_login_creds']],
      ['com.whombat.home', ['delegate_permission/common.get_login_creds']],
    ]);
    expect(ZONE_APPLE_APP_SITE_ASSOCIATION).toEqual({
      webcredentials: { apps: ['4R8P9MTF9T.com.whombat.mobile', '4R8P9MTF9T.com.whombat.home'] },
    });
  });
});
