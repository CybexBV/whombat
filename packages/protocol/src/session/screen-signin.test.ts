import { describe, expect, it } from 'vitest';
import {
  EnrollScreenBeginInput,
  EnrollScreenInput,
  EnrollScreenRequestInput,
  EnrollScreenRequestOutput,
  ScreenBackoffDetails,
  ScreenSignInId,
} from './enrollment.js';
import { appErrorCode } from './errors.js';
import { OPERATION_SAFETY } from './operation-safety.js';
import { createOperationAllowlist, SESSION_OPERATIONS } from './operations.js';

const SHARE = 'qhcy9cCZHy7d-p0M6Bu1tqPHYQmEdIkKmpajfgQQdF8';
const TAG = '3v6Bsd46bn5ypK3P7aVRGQAe8EMHV0Zc6O_uojTwRxw';
const T = '2026-10-20T12:05:00.000Z';
const endpoint = { label: 'Pixel 9', platform: 'android' };

describe('the screen sign-in’s ops (CT-622)', () => {
  it('are on the enrollment channel: request and begin ephemeral, enroll.screen never resent', () => {
    const allow = createOperationAllowlist();
    for (const op of ['enroll.screen.request', 'enroll.screen.begin', 'enroll.screen']) {
      expect(allow.resolve(op, { enrolled: false }).ok, op).toBe(true);
      const spec = SESSION_OPERATIONS.get(op);
      expect(spec, op).toMatchObject({ channel: 'enroll', mutating: true, secret: false, retry: 'never' });
      expect(spec?.destructive, op).toBe(false);
    }
    expect(SESSION_OPERATIONS.get('enroll.screen.request')?.ephemeral).toBe(true);
    expect(SESSION_OPERATIONS.get('enroll.screen.begin')?.ephemeral).toBe(true);
    expect(SESSION_OPERATIONS.get('enroll.screen')?.ephemeral).toBe(false);
    expect(OPERATION_SAFETY['enroll.screen']).toEqual(OPERATION_SAFETY['enroll.claim']);
  });

  it('request: the new endpoint only, strict (3.0: no email, CT-1509); answers the sign-in id and when it ends', () => {
    expect(EnrollScreenRequestInput.safeParse({ endpoint }).success).toBe(true);
    expect(EnrollScreenRequestInput.safeParse({}).success).toBe(false);
    // The account is the person's; no email, and the letters never travel.
    for (const extra of [{ email: 'mara@example.com' }, { accountId: 'acc_mara0001' }, { code: 'KXQMTR' }])
      expect(EnrollScreenRequestInput.safeParse({ endpoint, ...extra }).success).toBe(false);
    expect(EnrollScreenRequestOutput.safeParse({ signinId: 'scr_8Hq2mXk3pZ', expiresAt: T }).success).toBe(
      true,
    );
    expect(EnrollScreenRequestOutput.safeParse({ signinId: 'scr_8Hq2mXk3pZ' }).success).toBe(false);
  });

  it('begin and confirm carry the claim’s share and tag shapes and the sign-in id', () => {
    expect(EnrollScreenBeginInput.safeParse({ signinId: 'scr_8Hq2mXk3pZ', share: SHARE }).success).toBe(true);
    expect(
      EnrollScreenBeginInput.safeParse({ signinId: 'scr_8Hq2mXk3pZ', share: SHARE.slice(1) }).success,
    ).toBe(false);
    expect(
      EnrollScreenBeginInput.safeParse({ signinId: 'scr_8Hq2mXk3pZ', share: SHARE, letters: 'KXQMTR' })
        .success,
    ).toBe(false);
    expect(EnrollScreenInput.safeParse({ signinId: 'scr_8Hq2mXk3pZ', confirm: TAG }).success).toBe(true);
    expect(
      EnrollScreenInput.safeParse({ signinId: 'scr_8Hq2mXk3pZ', confirm: TAG, email: 'mara@example.com' })
        .success,
    ).toBe(false);
    for (const id of ['short', 'scr 8Hq2mXk3pZ', 'x'.repeat(65)])
      expect(ScreenSignInId.safeParse(id).success, id).toBe(false);
  });

  it('says when a refused device may try again', () => {
    const details = { code: 'screen_backoff', retryAt: T };
    expect(ScreenBackoffDetails.parse(details)).toEqual(details);
    expect(appErrorCode(details)).toBe('screen_backoff');
    expect(ScreenBackoffDetails.safeParse({ code: 'claim_backoff', retryAt: T }).success).toBe(false);
  });
});
