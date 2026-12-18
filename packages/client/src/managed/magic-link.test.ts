import { describe, expect, it } from 'vitest';
import type { ControlAppOptions } from './control';
import { verifyOnce } from './magic-link';

describe('verifying a one-use token', () => {
  it('keeps a wrong-app refusal separate from the successful exchange', async () => {
    const session = { account: { accountId: 'acc_1', email: 'mara@example.com', name: null }, orgs: [] };
    const control = {
      async verifySignIn(_token: string, options?: ControlAppOptions) {
        if (options?.app !== 'home') throw new Error('link_invalid');
        return session;
      },
    };
    const refused = verifyOnce({ control }, 'home_token');
    await expect(refused).rejects.toThrow('link_invalid');
    await expect(verifyOnce({ control }, 'home_token', { app: 'home' })).resolves.toBe(session);
    expect(verifyOnce({ control }, 'home_token', { app: 'whombat' })).toBe(refused);
  });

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
