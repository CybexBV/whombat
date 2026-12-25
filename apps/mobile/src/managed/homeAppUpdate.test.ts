import type { OwnHomeBox } from '@whombat/client/home-box/v2';
import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import type { AndroidDownload } from '@whombat/client/managed';
import { expect, it, vi } from 'vitest';
import { WhombatUpdater } from '../../modules/whombat-updater';
import { deferred } from '../test/deferred';
import { currentAppChannel, noteBoxChannel, noteHomeChannel } from './appChannel';
import { newerAppPublished, updateCheckFor } from './appUpdate';
import { UPDATE_URL } from './config';
import { preloadedStorage } from './stores';
import { watchAppUpdates } from './watchAppUpdates';

vi.mock('../product', () => ({ IS_HOME: true, PRODUCT: 'home', APP_ID: 'com.whombat.home' }));
vi.mock('./env', () => ({ PHONE_PLATFORM: 'android', phoneClient: () => ({ buildNumber: 1_000_001 }) }));

const home: AndroidDownload = {
  app: 'home',
  version: '1.0.1',
  versionCode: 1_000_001,
  size: 12,
  sha256: 'ab'.repeat(32),
  publishedAt: '2026-12-18T10:00:00Z',
  url: 'https://example.com/whombat-home-1.0.1.apk',
};

it('Home asks for its own app and rejects even a newer Whombat response from an old control', async () => {
  const { app: _, ...legacy } = home;
  const androidDownload = vi.fn(async (): Promise<AndroidDownload> => home);
  androidDownload.mockResolvedValueOnce(legacy).mockResolvedValueOnce({ ...home, app: 'whombat' });
  const check = updateCheckFor({ androidDownload });
  expect(await check.get()).toBeNull();
  expect(androidDownload).toHaveBeenCalledWith('production', { app: 'home' });
  expect(await check.get(true)).toBeNull();
  expect(newerAppPublished(await check.get(true), 1_000_000)).toBe(true);
  expect(newerAppPublished(home, 1_000_001)).toBe(false);
  expect(newerAppPublished(legacy, 1_000_000)).toBe(false);
  expect(UPDATE_URL).toMatch(/\/mobile\?app=home$/);
});

it('follows saved homes after loading, switches both checks and drops a forgotten home and its late reply', async () => {
  const box: OwnHomeBox = {
    box: '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL',
    fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
    name: 'Linden Lane',
    handle: 'nhzrp4zb',
    address: '10.100.20.40',
    ownLink: false,
    joined: '2026-12-10T19:30:00+01:00',
  };
  const second = { ...box, box: `${box.box.slice(0, -1)}M` };
  const storage = preloadedStorage({ read: () => null, write: vi.fn(), remove: vi.fn() });
  storage.setItem('whombat.box-channels', JSON.stringify({ account: { work: 'development' } }));
  storage.setItem('whombat.home-beta', JSON.stringify([box.box, 'removed']));
  const ready = deferred();
  const homes = { ...memoryOwnHomeBoxStore(), ready: ready.promise };
  const watch = vi.spyOn(WhombatUpdater, 'watchUpdates');
  watchAppUpdates(storage, 'https://example.com', homes);
  noteBoxChannel('account', 'work', 'development', ['work']);
  expect(currentAppChannel()).toBe('production');
  const watched = () => Object.fromEntries(new URL(watch.mock.lastCall?.[0] ?? '').searchParams);
  expect(watched()).toEqual({ app: 'home' });
  homes.put(box);
  homes.put(second);
  ready.resolve();
  await ready.promise;
  expect(watched()).toEqual({ app: 'home', channel: 'beta' });
  const androidDownload = vi.fn(async (): Promise<AndroidDownload | null> => home);
  const check = updateCheckFor({ androidDownload });
  expect(await check.get()).toEqual(home);
  expect(androidDownload).toHaveBeenCalledWith('beta', { app: 'home' });
  noteHomeChannel(second.box, 'beta');
  noteHomeChannel(box.box, 'stable');
  expect(currentAppChannel()).toBe('beta');

  const pending = deferred<AndroidDownload>();
  androidDownload.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'));
  const beta = check.get(true);
  homes.remove(second.box);
  expect(check.state().published).toBeNull();
  expect(watched()).toEqual({ app: 'home' });
  expect(androidDownload).toHaveBeenLastCalledWith('production', { app: 'home' });
  expect(await check.get()).toBeNull();
  pending.resolve(home);
  expect(await beta).toBeNull();
  noteHomeChannel(second.box, 'beta');
  expect(currentAppChannel()).toBe('production');
  expect(storage.getItem('whombat.home-beta')).toBe('[]');
  expect(check.state()).toMatchObject({ published: null, failed: true });
  watch.mockRestore();
});

it('the version a small update brought isn’t announced as a whole app', () => {
  const storage = preloadedStorage({ read: () => null, write: vi.fn(), remove: vi.fn() });
  const mark = vi.spyOn(WhombatUpdater, 'markUpdateSeen').mockImplementation(() => {});
  const seen = vi.spyOn(WhombatUpdater, 'updateSeen');
  // This build can't remember it, a newer one was shown already, and an older one was.
  for (const [was, marked] of [
    [null, 0],
    [1_000_001, 0],
    [1_000_000, 1],
  ] as const) {
    seen.mockReturnValue(was);
    watchAppUpdates(storage, 'https://example.com');
    expect(mark).toHaveBeenCalledTimes(marked);
  }
  expect(mark).toHaveBeenCalledWith(1_000_001);
});
