import { describe, expect, it } from 'vitest';
import { PASSKEY_ANDROID_ORIGINS } from './passkeys.js';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  isPersonalPasskeyRpId,
  PERSONAL_PASSKEY_APP_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  PersonalPasskeyLinkItems,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyNonce,
  personalPasskeyNonceTime,
  personalPasskeyOrigins,
  personalPasskeyRegisterChallengeBase64url,
  personalPasskeyRpIdFor,
} from './personal-passkey.js';

const NOT_A_PEER = 'dev_1';
const peer = (c: string) => `12D3KooW${c.repeat(44)}`;
const nonce = (c: string) => c.repeat(64);

describe('your passkey (one-passkey.md)', () => {
  it('lives under app.whombat.com on the unified entry point and whombat.app on own addresses', () => {
    expect(HOSTED_APP_RP_ID).toBe('app.whombat.com');
    expect(PERSONAL_PASSKEY_RP_ID).toBe('whombat.app');
    expect(isPersonalPasskeyRpId('app.whombat.com')).toBe(true);
    expect(isPersonalPasskeyRpId('whombat.app')).toBe(true);
    expect(isPersonalPasskeyRpId('other.example')).toBe(false);
    expect(personalPasskeyRpIdFor('app.whombat.com')).toBe('app.whombat.com');
    expect(personalPasskeyRpIdFor('gusto-sphinx.whombat.app')).toBe('whombat.app');
    expect(personalPasskeyRpIdFor('home.box.whombat.app')).toBe('whombat.app');
    expect(personalPasskeyRpIdFor('Home.Whombat.App')).toBe('whombat.app');
    expect(personalPasskeyRpIdFor('whombat.app')).toBeNull();
    expect(personalPasskeyRpIdFor('box.whombat.app')).toBeNull();
    expect(personalPasskeyRpIdFor('home.tail1234.ts.net')).toBeNull();
    expect(personalPasskeyRpIdFor('localhost')).toBeNull();
    expect(personalPasskeyRpIdFor(null)).toBeNull();
  });

  it('is accepted from the box’s own addresses, app.whombat.com and the apps, never another box’s page', () => {
    const origins = personalPasskeyOrigins(['home.whombat.app', 'old-home.box.whombat.app']);
    expect(origins).toContain('https://home.whombat.app');
    expect(origins).toContain('https://old-home.box.whombat.app');
    expect(origins).toContain(HOSTED_APP_ORIGIN);
    expect(origins).toContain(PERSONAL_PASSKEY_IOS_ORIGIN);
    expect(PERSONAL_PASSKEY_APP_ORIGINS).not.toContain(HOSTED_APP_ORIGIN);
    for (const o of PASSKEY_ANDROID_ORIGINS) expect(origins).toContain(o);
    expect(origins).not.toContain('https://other.whombat.app');
    expect(() => personalPasskeyOrigins(['app.whombat.com'])).toThrow();
  });

  it('links several Whombats with one challenge, whatever order the device sends them in', () => {
    const items = [
      { appliance: peer('b'), nonce: nonce('2') },
      { appliance: peer('a'), nonce: nonce('1') },
    ];
    const endpoint = peer('e');
    const one = personalPasskeyLinkChallengeBase64url({ items, endpoint });
    expect(personalPasskeyLinkChallengeBase64url({ items: [...items].reverse(), endpoint })).toBe(one);
    expect(personalPasskeyLinkChallengeBase64url({ items, endpoint: peer('f') })).not.toBe(one);
    expect(
      personalPasskeyLinkChallengeBase64url({
        items: [
          { appliance: peer('b'), nonce: nonce('2') },
          { appliance: peer('a'), nonce: nonce('3') },
        ],
        endpoint,
      }),
    ).not.toBe(one);
    expect(PersonalPasskeyLinkItems.safeParse([items[0], items[0]]).success).toBe(false);
    expect(PersonalPasskeyLinkItems.safeParse([]).success).toBe(false);
  });

  it('binds a new passkey to the box, its nonce and the device', () => {
    const base = { nonce: nonce('1'), appliance: peer('a'), endpoint: peer('e') };
    const one = personalPasskeyRegisterChallengeBase64url(base);
    expect(one).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(personalPasskeyRegisterChallengeBase64url({ ...base, endpoint: peer('f') })).not.toBe(one);
    expect(personalPasskeyRegisterChallengeBase64url({ ...base, appliance: peer('b') })).not.toBe(one);
    expect(() => personalPasskeyRegisterChallengeBase64url({ ...base, appliance: NOT_A_PEER })).toThrow();
  });

  it('a begin’s nonce carries its time, in the form every passkey nonce has', () => {
    const at = Date.parse('2026-11-30T11:00:00Z');
    const nonce = personalPasskeyNonce(at, new Uint8Array(24).fill(171));
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(personalPasskeyNonceTime(nonce)).toBe(at);
    expect(personalPasskeyNonceTime('zz')).toBeNull();
    expect(() => personalPasskeyNonce(at, new Uint8Array(8))).toThrow();
  });
});
