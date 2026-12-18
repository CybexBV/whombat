import { describe, expect, it, vi } from 'vitest';
import { readVerifyFragment, requestAddLink } from './ManagedRoot';

describe('the magic link fragment', () => {
  it('reads control’s #token=…&next=… on /auth/verify only', () => {
    expect(
      readVerifyFragment({ pathname: '/auth/verify', hash: '#token=abc123&next=%2Fappliances%2Fclaim' }),
    ).toEqual({
      token: 'abc123',
      next: '/appliances/claim',
    });
    expect(readVerifyFragment({ pathname: '/auth/verify', hash: '#token=abc' })).toEqual({
      token: 'abc',
      next: '/',
    });
    expect(readVerifyFragment({ pathname: '/auth/verify', hash: '' })).toBeNull();
    expect(readVerifyFragment({ pathname: '/', hash: '#token=abc' })).toBeNull();
  });

  it('never follows next off this app', () => {
    for (const next of ['https://evil.example', '//evil.example/x', 'javascript:alert(1)'])
      expect(
        readVerifyFragment({ pathname: '/auth/verify', hash: `#token=t&next=${encodeURIComponent(next)}` })
          ?.next,
      ).toBe('/');
  });

  it('reads Whombat Home’s link on its own page, and goes back to Home', () => {
    expect(
      readVerifyFragment({ pathname: '/home/auth/verify', hash: '#token=abc&next=%2Fhomebox%2Fhomes' }),
    ).toEqual({ token: 'abc', next: '/homebox/homes', app: 'home' });
    expect(readVerifyFragment({ pathname: '/home/auth/verify', hash: '#token=abc' })?.next).toBe('/homebox');
    expect(readVerifyFragment({ pathname: '/auth/verify', hash: '#token=abc' })?.app).toBeUndefined();
  });

  it('signed out, a code typed on Home’s Add a home asks for Home’s link, which comes back to Home’s adding page', async () => {
    const requestSignInLink = vi.fn(async () => {});
    await requestAddLink({ requestSignInLink }, '?code=KXQM-TRVW&app=home', 'a@b.example', 'KXQM-TRVW');
    expect(requestSignInLink).toHaveBeenCalledWith('a@b.example', '/add?code=KXQM-TRVW&app=home', undefined, {
      app: 'home',
    });
    // The link it mails opens on Home's own page and goes back to that adding page, still Home's.
    const next = encodeURIComponent('/add?code=KXQM-TRVW&app=home');
    expect(readVerifyFragment({ pathname: '/home/auth/verify', hash: `#token=abc&next=${next}` })).toEqual({
      token: 'abc',
      next: '/add?code=KXQM-TRVW&app=home',
      app: 'home',
    });
    // Whombat's adding page asks for Whombat's link, as before.
    requestSignInLink.mockClear();
    await requestAddLink({ requestSignInLink }, '?code=KXQM-TRVW', 'a@b.example', 'KXQM-TRVW');
    expect(requestSignInLink).toHaveBeenCalledWith('a@b.example', '/add?code=KXQM-TRVW');
  });
});
