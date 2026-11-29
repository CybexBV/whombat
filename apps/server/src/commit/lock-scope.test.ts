import { describe, expect, it } from 'vitest';
import { assertOutsideLock, holdsBurrowLock, underBurrowLock } from './lock-scope';

describe('outside calls and the burrow lock', () => {
  it('refuses a call under the lock in development, only logs it in production, and allows it outside', async () => {
    const warned: string[] = [];
    const dev = { production: false, warn: (m: string) => warned.push(m) };
    const prod = { production: true, warn: (m: string) => warned.push(m) };
    assertOutsideLock('Google', dev);
    await underBurrowLock(async () => {
      expect(holdsBurrowLock()).toBe(true);
      expect(() => assertOutsideLock('Google', dev)).toThrow(/Google/);
      assertOutsideLock('Google', prod);
    });
    expect(holdsBurrowLock()).toBe(false);
    expect(warned).toHaveLength(1);
  });
});

describe('the burrow lock ends with its transaction', () => {
  it('isn’t held by work started inside it that runs after it ended', async () => {
    let release = () => {};
    const later = new Promise<void>((resolve) => {
      release = resolve;
    });
    let after: Promise<boolean> | undefined;
    await underBurrowLock(async () => {
      after = later.then(() => holdsBurrowLock());
    });
    release();
    expect(await after).toBe(false);
  });
});
