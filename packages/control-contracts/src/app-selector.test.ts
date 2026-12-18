import { describe, expect, it } from 'vitest';
import { type AndroidDownload, androidDownloadFor, controlApi, magicLinkUrl } from './index.js';

const TOKEN = 't'.repeat(43);
const BAD_APPS = ['homebox', 'Home', 'house', '', null];

describe('the app a sign-in link is for', () => {
  it('mails Whombat’s link when the request names no app, as before', () => {
    const body = controlApi.auth.requestMagicLink.body;
    expect(body.parse({ email: 'mara@example.com', next: '/chat' })).toEqual({
      email: 'mara@example.com',
      next: '/chat',
    });
    expect(magicLinkUrl({ uiUrl: 'https://app.whombat.com/', token: TOKEN, next: '/chat?x=1' })).toBe(
      `https://app.whombat.com/auth/verify#token=${TOKEN}&next=%2Fchat%3Fx%3D1`,
    );
  });

  it('mails Home’s callback for Home, its secrets in the fragment', () => {
    expect(
      controlApi.auth.requestMagicLink.body.safeParse({ email: 'mara@example.com', app: 'home' }).success,
    ).toBe(true);
    expect(magicLinkUrl({ uiUrl: 'https://app.whombat.com', token: TOKEN, app: 'home' })).toBe(
      `https://app.whombat.com/home/auth/verify#token=${TOKEN}`,
    );
  });

  it('refuses an app it doesn’t know, when asking and when exchanging', () => {
    for (const app of BAD_APPS) {
      expect(
        controlApi.auth.requestMagicLink.body.safeParse({ email: 'mara@example.com', app }).success,
      ).toBe(false);
      expect(controlApi.auth.verify.body.safeParse({ token: TOKEN, app }).success).toBe(false);
    }
    expect(controlApi.auth.verify.body.safeParse({ token: TOKEN }).success).toBe(true);
    expect(controlApi.auth.verify.body.safeParse({ token: TOKEN, app: 'home' }).success).toBe(true);
  });
});

describe('the app a phone handoff is for', () => {
  it('takes an older browser’s empty start and an older phone’s bare token', () => {
    expect(controlApi.auth.createPhoneHandoff.body.parse({})).toEqual({});
    expect(controlApi.auth.redeemPhoneHandoff.body.parse({ token: TOKEN })).toEqual({ token: TOKEN });
  });

  it('names Home on both sides, and nothing else', () => {
    expect(controlApi.auth.createPhoneHandoff.body.safeParse({ app: 'home' }).success).toBe(true);
    expect(controlApi.auth.redeemPhoneHandoff.body.safeParse({ token: TOKEN, app: 'home' }).success).toBe(
      true,
    );
    for (const app of BAD_APPS) {
      expect(controlApi.auth.createPhoneHandoff.body.safeParse({ app }).success).toBe(false);
      expect(controlApi.auth.redeemPhoneHandoff.body.safeParse({ token: TOKEN, app }).success).toBe(false);
    }
    expect(controlApi.auth.createPhoneHandoff.body.safeParse({ app: 'home', device: 'x' }).success).toBe(
      false,
    );
  });
});

describe('the Android download of each app', () => {
  const whombat: AndroidDownload = {
    version: '3.375.0',
    versionCode: 3_375_000,
    size: 41_000_000,
    sha256: 'a'.repeat(64),
    publishedAt: '2026-12-18T12:00:00Z',
    url: 'https://api.whombat.com/v1/downloads/android/whombat-3.375.0.apk',
  };
  const home: AndroidDownload = {
    ...whombat,
    version: '1.0.0',
    versionCode: 1_000_000,
    url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.0.apk',
    app: 'home',
  };

  it('asks for Whombat’s app without an app, and refuses one it doesn’t know', () => {
    const query = controlApi.downloads.android.query;
    expect(query.parse({})).toEqual({});
    expect(query.parse({ channel: 'beta', app: 'home' })).toEqual({ channel: 'beta', app: 'home' });
    for (const app of BAD_APPS) expect(query.safeParse({ app }).success).toBe(false);
  });

  it('never hands an updater the other app’s APK, also from a control that answers without an app', () => {
    const response = controlApi.downloads.android.response;
    // An older control's answer has no `app`: it is Whombat's.
    expect(response.parse({ android: whombat }).android?.app).toBeUndefined();
    expect(androidDownloadFor('whombat', whombat)).toBe(whombat);
    expect(androidDownloadFor('home', whombat)).toBeNull();
    expect(androidDownloadFor('home', home)).toBe(home);
    expect(androidDownloadFor('whombat', home)).toBeNull();
    expect(androidDownloadFor('home', null)).toBeNull();
    expect(response.safeParse({ android: { ...home, app: 'house' } }).success).toBe(false);
  });
});
