import { describe, expect, it } from 'vitest';
import {
  LINK_BACKUP_INCLUDED_GB,
  LINK_BACKUP_TRIAL_GB,
  LINK_BOXES_INCLUDED,
  LINK_EXTRA_BOX_CENTS,
  LINK_EXTRA_BOX_YEAR_CENTS,
  LINK_OFFER_TEXT,
  LINK_PRICE_CENTS,
  LINK_PRICE_TEXT,
  LINK_PRICE_YEAR_CENTS,
  LINK_PRICE_YEAR_TEXT,
  LINK_TRIAL_BOXES_MAX,
  LINK_TRIAL_TEXT,
  LinkCode,
  linkOfferText,
  NativePushToken,
  nativePushTokenComplete,
  normalizeLinkCode,
} from './link.js';
import { ASSISTANT_SETTINGS } from './session/assistant-settings/index.js';
import { APP_ERROR_CODES } from './session/errors.js';
import { SESSION_OPERATIONS } from './session/operations.js';
import { LINK_ERROR_CODES } from './session/reach.js';

describe('Whombat Link', () => {
  it('writes the code in the claim alphabet, upper case, 4 + 4', () => {
    expect(LinkCode.safeParse('KXQM-TRVW').success).toBe(true);
    expect(LinkCode.safeParse('KXQMTRVW').success).toBe(false);
    expect(LinkCode.safeParse('KXQM-TRVO').success).toBe(false);
  });

  it('reads a code the way people type it', () => {
    expect(normalizeLinkCode('kxqm trvw')).toBe('KXQM-TRVW');
    expect(normalizeLinkCode(' KXQM-TRVW ')).toBe('KXQM-TRVW');
    expect(normalizeLinkCode('kx-qm-tr-vw')).toBe('KXQM-TRVW');
    expect(normalizeLinkCode('KXQM-TRV')).toBeNull();
    expect(normalizeLinkCode('KXQM-TRVWX')).toBeNull();
    expect(normalizeLinkCode('KXQM-TRV0')).toBeNull();
    // Only a–z is upper-cased, as for a claim code: a ligature never turns into two letters.
    expect(normalizeLinkCode('abcdef\ufb00')).toBeNull();
    for (const typed of ['kxqm trvw', 'KXQMTRVW'])
      expect(LinkCode.safeParse(normalizeLinkCode(typed)).success).toBe(true);
  });

  it('words the prices it charges, in one offer sentence after the free month', () => {
    // The words are written by hand beside the amounts: they must say what is charged.
    expect(LINK_PRICE_TEXT).toContain(`€${LINK_PRICE_CENTS / 100}`);
    expect(LINK_PRICE_YEAR_TEXT).toContain(`€${LINK_PRICE_YEAR_CENTS / 100}`);
    expect(LINK_OFFER_TEXT.startsWith(LINK_TRIAL_TEXT)).toBe(true);
    expect(LINK_OFFER_TEXT).toContain(LINK_PRICE_TEXT);
    expect(LINK_OFFER_TEXT).toContain(`${LINK_BOXES_INCLUDED} Whombats`);
    expect(linkOfferText('en')).toBe(LINK_OFFER_TEXT);
    expect(linkOfferText('nl')).toContain('€4 per maand');
    expect(linkOfferText('nl')).toContain(`${LINK_BOXES_INCLUDED} Whombats`);
  });

  it('prices an account: the boxes it includes, a box beyond them, the year as ten months', () => {
    expect(LINK_TRIAL_BOXES_MAX).toBe(LINK_BOXES_INCLUDED);
    expect(LINK_PRICE_YEAR_CENTS).toBe(10 * LINK_PRICE_CENTS);
    expect(LINK_EXTRA_BOX_YEAR_CENTS).toBe(10 * LINK_EXTRA_BOX_CENTS);
    expect(LINK_EXTRA_BOX_CENTS).toBeLessThan(LINK_PRICE_CENTS);
    expect(LINK_BACKUP_TRIAL_GB).toBeLessThan(LINK_BACKUP_INCLUDED_GB);
  });

  it('takes APNs, FCM, and Web Push tokens and validates platform completeness', () => {
    const native = { platform: 'apns' as const, token: 'f'.repeat(64), appId: 'com.whombat.mobile' };
    expect(NativePushToken.safeParse(native).success).toBe(true);
    expect(nativePushTokenComplete(native)).toBe(true);
    const webPush = {
      platform: 'webpush' as const,
      token: 'https://push.example/sub/abcdef0123456789',
      appId: 'webpush',
      webPush: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22), expirationTime: null },
    };
    expect(NativePushToken.safeParse(webPush).success).toBe(true);
    expect(nativePushTokenComplete(webPush)).toBe(true);
    expect(nativePushTokenComplete({ ...webPush, webPush: undefined })).toBe(false);
    expect(nativePushTokenComplete({ ...webPush, token: 'http://insecure.example/sub/12345' })).toBe(false);
    expect(nativePushTokenComplete({ ...native, webPush: webPush.webPush })).toBe(false);
    expect(NativePushToken.safeParse({ ...native, platform: 'sms' }).success).toBe(false);
  });

  it('adds the session ops, switched by the owner or on their yes', () => {
    const ops = [
      'reach.get',
      'link.on',
      'link.off',
      'link.whombats',
      'updates.channel.get',
      'updates.channel.set',
      'push.token.set',
      'push.token.clear',
    ];
    for (const op of ops) expect(SESSION_OPERATIONS.get(op)?.channel, op).toBe('app');
    expect(SESSION_OPERATIONS.get('reach.get')?.mutating).toBe(false);
    expect(SESSION_OPERATIONS.get('link.whombats')?.mutating).toBe(false);
    expect(SESSION_OPERATIONS.get('link.on')?.mutating).toBe(true);
    // The assistant switches them only after the owner's yes on a card.
    for (const op of ['link.on', 'link.off', 'updates.channel.set'])
      expect(ASSISTANT_SETTINGS[op as keyof typeof ASSISTANT_SETTINGS].access, op).toBe('ask');
    for (const code of [...LINK_ERROR_CODES, 'update_channel_unavailable'])
      expect(APP_ERROR_CODES, code).toHaveProperty(code);
  });
});
