import { describe, expect, it } from 'vitest';
import { readVerifyFragment } from './ManagedRoot';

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
});
