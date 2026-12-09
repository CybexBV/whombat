/** Home API 2.5: your passkey of Whombat's on the Home box (`passkeys.ts`). */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import {
  AppFrame,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_MIGRATION_MINOR,
  HOME_PASSKEY_DEVICES_MAX,
  HOME_PASSKEY_MINOR,
  HOME_WAYS_MAX,
  You,
} from '../src/v2/index.js';

const PHONE_PEER = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

const PASSKEY_CALLS = [
  'personalPasskey.begin',
  'personalPasskey.link',
  'personalPasskey.record',
  'personalPasskey.register',
] as const;

describe('Home API 2.5: your passkey', () => {
  it('is 2.5, after the move, and its calls are your passkey’s, for everyone on the Home box', () => {
    expect(HOME_API).toEqual({ major: 2, minor: HOME_PASSKEY_MINOR });
    expect(HOME_PASSKEY_MINOR).toBe(HOME_MIGRATION_MINOR + 1);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_PASSKEY_MINOR).sort()).toEqual([
      ...PASSKEY_CALLS,
    ]);
    for (const name of PASSKEY_CALLS) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(HOME_CALLS[name].need, name).toBe('member');
      expect(HOME_CALLS[name].input.safeParse(CALL_EXAMPLES[name].input).success, name).toBe(true);
      expect(HOME_CALLS[name].output.safeParse(CALL_EXAMPLES[name].output).success, name).toBe(true);
    }
  });

  it('carries the nonce of Whombat’s sign-in in the hello, and only a nonce of its form', () => {
    const hello = {
      t: 'app_hello',
      api: HOME_API,
      lang: 'en',
      app: { kind: 'phone', version: '3.300.0' },
      passkeyNonce: 'ab'.repeat(32),
    };
    expect(AppFrame.safeParse(hello).success).toBe(true);
    expect(AppFrame.safeParse({ ...hello, passkeyNonce: 'AB'.repeat(32) }).success).toBe(false);
  });

  it('lists the phones and browsers a passkey let in beyond the ways in that count', () => {
    const way = (i: number) => ({
      // Ids are 16 of `a-z2-7`: two letters for the index.
      way: `hw_${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)).padStart(16, 'a')}`,
      kind: 'phone',
      name: 'Phone',
      key: PHONE_PEER,
      since: '2026-12-10T10:00:00+01:00',
      lastSeen: null,
      jobs: [],
      thisOne: false,
    });
    const you = (n: number) => ({
      person: `hp_${'mara'.padEnd(16, 'a')}`,
      name: 'Mara',
      role: 'owner',
      since: '2026-12-10T10:00:00+01:00',
      ways: Array.from({ length: n }, (_, i) => way(i)),
    });
    expect(You.safeParse(you(HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX)).success).toBe(true);
    expect(You.safeParse(you(HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX + 1)).success).toBe(false);
  });
});
