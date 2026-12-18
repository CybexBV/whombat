/**
 * Each app signs in as itself: the Home app asks control for Home's own link and redeems it as Home's, and the Whombat
 * app's requests stay exactly what they were.
 */
import { describe, expect, it, vi } from 'vitest';
import { requestProductSignInLink, signInAppOptions, verifyProductSignIn } from './signInProduct';

describe('signing in as this app', () => {
  it('tells control it is Home only in the Home app', () => {
    expect(signInAppOptions('home')).toEqual({ app: 'home' });
    expect(signInAppOptions('whombat')).toBeUndefined();
  });

  it('asks for Home’s own email link, and Whombat’s with the same arguments as before', async () => {
    const control = { requestSignInLink: vi.fn(async () => {}) };
    await requestProductSignInLink(control, { email: 'mara@example.com', next: '/x' }, 'home');
    await requestProductSignInLink(control, { email: 'mara@example.com', code: 'C0DE' }, 'whombat');
    expect(control.requestSignInLink.mock.calls).toEqual([
      ['mara@example.com', '/x', undefined, { app: 'home' }],
      ['mara@example.com', undefined, 'C0DE'],
    ]);
  });

  it('redeems an email link as this app’s', async () => {
    const verifySignIn = vi.fn(async () => ({ account: { accountId: 'acc_1' }, orgs: [] }));
    const env = { control: { verifySignIn } } as unknown as Parameters<typeof verifyProductSignIn>[0];
    await verifyProductSignIn(env, 'tok_home_0123456789abcdef', 'home');
    await verifyProductSignIn(env, 'tok_work_0123456789abcdef', 'whombat');
    expect(verifySignIn.mock.calls).toEqual([
      ['tok_home_0123456789abcdef', { app: 'home' }],
      ['tok_work_0123456789abcdef'],
    ]);
  });
});
