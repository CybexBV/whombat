/**
 * The Home app's requests to control and its own callbacks: Whombat's requests stay exactly what every control takes,
 * Home's say `app: 'home'`, and each app reads only its own sign-in links and takes only its own package.
 */
import { describe, expect, it } from 'vitest';
import { fakePeerId } from '../session/fake';
import { androidDownloadOf, androidDownloadUrl, createHttpControl } from './control';
import { uiLinkParts } from './links';
import { parseMagicLinkUrl, readVerifyFragment, verifyOnce } from './magic-link';
import { parsePhoneSignInLink, phoneSignInLink } from './phone-handoff';

const UI = ['https://app.whombat.com'];
const TOKEN = 't'.repeat(43);
const KEY = 'k'.repeat(43);

const android = {
  version: '1.0.0',
  versionCode: 1_000_000,
  size: 52_000_000,
  sha256: 'a'.repeat(64),
  publishedAt: '2026-12-18T10:00:00Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.0.apk',
};

/** A control that records each request and answers `answer`. */
function control(answer: unknown = { ok: true }) {
  const seen: { url: string; body: unknown }[] = [];
  const api = createHttpControl('https://api.whombat.com/', {
    tokens: { get: () => 's'.repeat(40), set: () => {}, remove: () => {} },
    fetch: async (url, init) => {
      seen.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(answer));
    },
  });
  return { api, seen };
}

describe('the app a request to control is for', () => {
  it('a sign-in link: Whombat’s request is as before, Home’s says app home', async () => {
    const { api, seen } = control();
    await api.requestSignInLink('mara@example.com', '/appliances');
    await api.requestSignInLink('mara@example.com', '/appliances', undefined, { app: 'whombat' });
    await api.requestSignInLink('mara@example.com', '/homebox', undefined, { app: 'home' });
    expect(seen.map((s) => s.body)).toEqual([
      { email: 'mara@example.com', next: '/appliances' },
      { email: 'mara@example.com', next: '/appliances' },
      { email: 'mara@example.com', next: '/homebox', app: 'home' },
    ]);
  });

  it('a sign-in link is exchanged in the app it was asked for', async () => {
    const { api, seen } = control({
      token: 's'.repeat(40),
      account: { accountId: 'acc_mara', email: 'mara@example.com', name: 'Mara' },
      orgs: [],
    });
    await api.verifySignIn(TOKEN);
    await api.verifySignIn(TOKEN, { app: 'home' });
    expect(seen.map((s) => s.body)).toEqual([{ token: TOKEN }, { token: TOKEN, app: 'home' }]);
    await verifyOnce({ control: api }, 'h'.repeat(43), { app: 'home' });
    expect(seen.at(-1)?.body).toEqual({ token: 'h'.repeat(43), app: 'home' });
  });

  it('a phone handoff: made and redeemed for the app it is for', async () => {
    const made = control({ handoffId: 'hof_12345678', token: TOKEN, expiresAt: '2026-12-18T10:05:00Z' });
    await made.api.createPhoneHandoff();
    await made.api.createPhoneHandoff({ app: 'home' });
    expect(made.seen.map((s) => s.body)).toEqual([{}, { app: 'home' }]);
    const redeemed = control({
      token: 's'.repeat(40),
      handoffId: 'hof_12345678',
      account: { accountId: 'acc_mara', email: 'mara@example.com', name: 'Mara' },
      orgs: [],
    });
    await redeemed.api.redeemPhoneHandoff(TOKEN);
    await redeemed.api.redeemPhoneHandoff(TOKEN, { app: 'home' });
    expect(redeemed.seen.map((s) => s.body)).toEqual([{ token: TOKEN }, { token: TOKEN, app: 'home' }]);
  });

  it('the Android package: Whombat’s address is unchanged, Home’s adds app home', async () => {
    const { api, seen } = control({ android: null });
    await api.androidDownload();
    await api.androidDownload('beta');
    await api.androidDownload(undefined, { app: 'home' });
    await api.androidDownload('beta', { app: 'home' });
    expect(seen.map((s) => s.url)).toEqual([
      'https://api.whombat.com/v1/downloads/android',
      'https://api.whombat.com/v1/downloads/android?channel=beta',
      'https://api.whombat.com/v1/downloads/android?app=home',
      'https://api.whombat.com/v1/downloads/android?channel=beta&app=home',
    ]);
    // The background check outside the app asks the same addresses.
    expect(androidDownloadUrl('https://api.whombat.com')).toBe(seen[0]?.url);
    expect(androidDownloadUrl('https://api.whombat.com', 'beta', 'whombat')).toBe(seen[1]?.url);
    expect(androidDownloadUrl('https://api.whombat.com', 'production', 'home')).toBe(seen[2]?.url);
    expect(androidDownloadUrl('https://api.whombat.com', 'beta', 'home')).toBe(seen[3]?.url);
  });

  it('the Home app never takes a package control didn’t name as Home’s, and Whombat never takes Home’s', async () => {
    // A control from before Home's package answers Whombat's, naming no app.
    expect(androidDownloadOf({ android }, 'home')).toBeNull();
    expect(androidDownloadOf({ android }, 'whombat')).toEqual(android);
    expect(androidDownloadOf({ android: { ...android, app: 'whombat' } })).toMatchObject(android);
    expect(androidDownloadOf({ android: { ...android, app: 'home' } }, 'home')).toMatchObject({
      ...android,
      app: 'home',
    });
    expect(androidDownloadOf({ android: { ...android, app: 'home' } }, 'whombat')).toBeNull();
    // An app this build doesn't know is neither's, and a malformed answer nothing.
    expect(androidDownloadOf({ android: { ...android, app: 'garden' } }, 'whombat')).toBeNull();
    expect(androidDownloadOf({ android: { ...android, app: 'home', sha256: 'x' } }, 'home')).toBeNull();
    expect(androidDownloadOf({ android: null }, 'home')).toBeNull();
    const older = control({ android });
    expect(await older.api.androidDownload(undefined, { app: 'home' })).toBeNull();
    expect(await older.api.androidDownload()).toEqual(android);
  });
});

describe('each app’s own sign-in callbacks', () => {
  it('a sign-in link comes back only to the app that asked for it', () => {
    const fragment = `#token=${TOKEN}&next=%2Fhomebox`;
    const homeLink = `https://app.whombat.com/home/auth/verify${fragment}`;
    const whombatLink = `https://app.whombat.com/auth/verify${fragment}`;
    expect(parseMagicLinkUrl(homeLink, UI, 'home')).toEqual({ token: TOKEN, next: '/homebox' });
    expect(parseMagicLinkUrl(`whombat-home://home/auth/verify${fragment}`, UI, 'home')).toMatchObject({
      token: TOKEN,
    });
    expect(parseMagicLinkUrl(whombatLink, UI, 'home')).toBeNull();
    expect(parseMagicLinkUrl(`whombat://auth/verify${fragment}`, UI, 'home')).toBeNull();
    expect(parseMagicLinkUrl(`whombat-home://auth/verify${fragment}`, UI, 'home')).toBeNull();
    // Whombat's reads its own as always, and none of Home's.
    expect(parseMagicLinkUrl(whombatLink, UI)).toMatchObject({ token: TOKEN });
    expect(parseMagicLinkUrl(`whombat://auth/verify${fragment}`, UI)).toMatchObject({ token: TOKEN });
    expect(parseMagicLinkUrl(homeLink, UI)).toBeNull();
    expect(parseMagicLinkUrl(`whombat-home://home/auth/verify${fragment}`, UI)).toBeNull();
    expect(readVerifyFragment({ pathname: '/home/auth/verify/', hash: fragment }, 'home')).toMatchObject({
      token: TOKEN,
    });
    expect(readVerifyFragment({ pathname: '/home/auth/verify', hash: fragment })).toBeNull();
  });

  it('a QR sign-in opens only the app its handoff was made for', () => {
    const box = { device: 'dev_7KQ2M4XD', peerId: fakePeerId('office') };
    const forHome = phoneSignInLink(
      'https://app.whombat.com/',
      { token: TOKEN, key: KEY, appliance: null },
      'home',
    );
    expect(forHome).toBe(`https://app.whombat.com/home/auth/phone#t=${TOKEN}&k=${KEY}`);
    expect(parsePhoneSignInLink(forHome, UI, 'home')).toEqual({ token: TOKEN, key: KEY, appliance: null });
    expect(parsePhoneSignInLink(forHome, UI)).toBeNull();
    const forWhombat = phoneSignInLink('https://app.whombat.com', { token: TOKEN, key: KEY, appliance: box });
    expect(parsePhoneSignInLink(forWhombat, UI)).toMatchObject({ appliance: box });
    expect(parsePhoneSignInLink(forWhombat, UI, 'home')).toBeNull();
    expect(
      parsePhoneSignInLink(`whombat-home://home/auth/phone#t=${TOKEN}&k=${KEY}`, UI, 'home'),
    ).toMatchObject({ token: TOKEN });
    expect(parsePhoneSignInLink(`whombat://home/auth/phone#t=${TOKEN}&k=${KEY}`, UI, 'home')).toBeNull();
  });

  it('an app’s own scheme is read only by that app', () => {
    expect(uiLinkParts('whombat://auth/phone#t=1', UI)?.path).toBe('/auth/phone');
    expect(uiLinkParts('whombat-home://auth/phone#t=1', UI)).toBeNull();
    expect(uiLinkParts('whombat-home://home/auth/phone#t=1', UI, 'whombat-home')?.path).toBe(
      '/home/auth/phone',
    );
    expect(uiLinkParts('whombat://home/auth/phone#t=1', UI, 'whombat-home')).toBeNull();
  });
});
