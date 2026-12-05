import { describe, expect, it } from 'vitest';
import { verifyOnce } from './magic-link';

describe('verifying a one-use token', () => {
  it('sends one request however many times it is asked (StrictMode)', async () => {
    let calls = 0;
    const env = {
      control: {
        verifySignIn: async () => {
          calls += 1;
          return { account: { accountId: 'acc_1', email: 'a@b.c', name: null }, orgs: [] };
        },
      },
    } as never;
    const [a, b] = await Promise.all([verifyOnce(env, 'tok_once'), verifyOnce(env, 'tok_once')]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
  });
});
