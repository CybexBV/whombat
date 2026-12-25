import { describe, expect, it, vi } from 'vitest';
import type { AppUpdateSource } from './appUpdate';
import { updateCheckFor } from './appUpdate';
import { type AppUpdate, createSmallUpdates, type FoundUpdate, type SmallUpdater } from './smallUpdate';

vi.mock('../product', () => ({ IS_HOME: false, PRODUCT: 'whombat', APP_ID: 'com.whombat.mobile' }));

const found = (versionCode: number, said: Record<string, unknown> = {}): FoundUpdate => {
  const version = `3.${Math.floor((versionCode % 1_000_000) / 1000)}.${versionCode % 1000}`;
  return {
    id: `id-${versionCode}`,
    createdAt: '2026-12-24T21:00:00Z',
    extra: { whombat: { app: 'whombat', version, versionCode, size: 11_000_000, ...said } },
  };
};
const whole = (versionCode: number): AppUpdate => ({
  app: 'whombat',
  version: `3.${Math.floor((versionCode % 1_000_000) / 1000)}.${versionCode % 1000}`,
  versionCode,
  size: 66_000_000,
  sha256: 'ab'.repeat(32),
  publishedAt: '2026-12-24T21:03:00Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat.apk',
});

/** A phone that runs `own`; `kept` is what it wrote down before it started. */
function phone(own: number, newest: FoundUpdate | null = null, kept: string | null = null) {
  const file = { text: kept };
  const updater = {
    check: vi.fn<SmallUpdater['check']>(async () => newest),
    fetch: vi.fn<SmallUpdater['fetch']>(async (onProgress) => onProgress(0.5)),
    restart: vi.fn(async () => {}),
  };
  const store = {
    read: () => file.text,
    write(text: string) {
      file.text = text;
    },
  };
  return { updater, file, small: createSmallUpdates(updater, store, () => own) };
}

describe('which update is offered', () => {
  const offered = async (p: ReturnType<typeof phone>, apk: AppUpdate | null) => {
    const control = { androidDownload: async () => apk } as unknown as AppUpdateSource;
    return updateCheckFor(control, p.small).get();
  };

  it('the small one of the newest version, before and after its whole app is there', async () => {
    const p = phone(3_423_000, found(3_424_000));
    expect(await offered(p, whole(3_423_000))).toMatchObject({ versionCode: 3_424_000, small: true });
    expect(await offered(p, whole(3_424_000))).toMatchObject({ versionCode: 3_424_000, small: true });
    expect(p.updater.check).toHaveBeenCalledWith({ channel: 'production', build: 3_423_000 });
  });

  it('the whole app when a newer version needs one, and without a small one', async () => {
    expect(await offered(phone(3_423_000, found(3_424_000)), whole(3_425_000))).toEqual(whole(3_425_000));
    expect(await offered(phone(3_423_000), whole(3_424_000))).toEqual(whole(3_424_000));
  });

  it('a server that can’t be asked for small ones doesn’t hide the whole app', async () => {
    const p = phone(3_423_000);
    p.updater.check.mockRejectedValue(new Error('offline'));
    expect(await offered(p, whole(3_424_000))).toEqual(whole(3_424_000));
  });

  it('never another app’s, nor one that doesn’t add up', async () => {
    for (const said of [{ app: 'home' }, { versionCode: 3_999_000 }, { size: 0 }, { version: null }])
      expect(await offered(phone(3_423_000, found(3_424_000, said)), null)).toBeNull();
  });

  it('one that wouldn’t come in makes way for its whole app', async () => {
    const p = phone(3_423_000, found(3_424_000));
    const small = await p.small.find('beta');
    if (!small) throw new Error('expected one');
    p.small.giveUp(small);
    expect(await offered(p, whole(3_424_000))).toEqual(whole(3_424_000));
  });
});

describe('a version that doesn’t start', () => {
  it('is left out in both forms, until a newer one is there', async () => {
    const before = phone(3_423_000, found(3_424_000));
    const update = await before.small.find('beta');
    if (!update) throw new Error('expected one');
    const progress = vi.fn();
    await before.small.fetch(update, progress);
    expect(progress).toHaveBeenLastCalledWith({ received: 5_500_000, total: 11_000_000 });
    // It went back to 3.423 by itself.
    const after = phone(3_423_000, null, before.file.text);
    expect(after.small.best(whole(3_424_000), null)).toBeNull();
    expect(after.small.best(whole(3_425_000), null)).toEqual(whole(3_425_000));
    // It started: nothing is wrong with it.
    expect(phone(3_424_000, null, before.file.text).small.best(whole(3_425_000), null)).not.toBeNull();
  });

  it('is told once, and stays known until a newer version runs', () => {
    const p = phone(3_423_000, null, '3424000');
    expect([p.small.failed, p.small.untold()]).toEqual([3_424_000, true]);
    p.small.told();
    expect(p.small.untold()).toBe(false);
    const later = phone(3_423_000, null, p.file.text);
    expect([later.small.failed, later.small.untold()]).toEqual([3_424_000, false]);
    expect(later.small.best(whole(3_424_000), null)).toBeNull();
    const newer = phone(3_425_000, null, p.file.text);
    expect([newer.small.failed, newer.small.untold()]).toEqual([null, false]);
  });

  it('a damaged or missing note is no failed version', () => {
    for (const kept of [null, '', 'x', '-1'])
      expect(phone(3_423_000, null, kept).small.best(whole(3_424_000), null)).toEqual(whole(3_424_000));
  });
});
