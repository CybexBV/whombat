import { pushFromCode } from '@whombat/client/managed';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { WhombatLive } from '../../modules/whombat-live';
import { secretHomePhonePushStore } from '../homeBoxApp/notify';
import { deferred } from '../test/deferred';
import {
  loadLegacyHomeSenders,
  marked,
  pushAddress,
  resetPushSenders,
  useElsewhere,
  usePushHomes,
} from './elsewhereStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../modules/whombat-live', () => ({ WhombatLive: { setPushHomes: vi.fn() } }));
vi.mock('../product', () => ({ PRODUCT: 'whombat' }));
vi.mock('../homeBoxApp/device', () => ({
  useHomeDevice() {
    throw new Error('Whombat has no Home device');
  },
}));

it('filters old household alerts without a Home provider and preserves native sender codes during startup', async () => {
  const token = 'this-install';
  const home = pushFromCode(token, 'dev_home');
  const work = pushFromCode(token, 'dev_work');
  pushAddress.set(token);
  marked.set([home, work].map((from) => ({ from, tag: from, ref: from, kind: 'generic', postedAt: 1 })));
  let finish!: (value: string) => void;
  const store = {
    get: vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    ),
    set: vi.fn(),
    remove: vi.fn(),
  };
  const pending = loadLegacyHomeSenders(secretHomePhonePushStore(store).senders());
  const totals: number[] = [];
  function Reader() {
    usePushHomes();
    totals.push(useElsewhere('dev_here').total);
    return null;
  }

  let reader!: ReturnType<typeof create>;
  await act(async () => {
    reader = create(<Reader />);
  });
  expect(totals.at(-1)).toBe(0);
  expect(WhombatLive.setPushHomes).not.toHaveBeenCalled();
  await act(async () => {
    finish(JSON.stringify({ hbx_linden: { device: 'dev_home' }, hbx_cabin: { off: true } }));
    expect(await pending).toEqual([{ device: 'dev_home', box: 'hbx_linden' }]);
  });
  expect(totals.at(-1)).toBe(1);
  expect(totals).not.toContain(2);
  expect(WhombatLive.setPushHomes).toHaveBeenCalledExactlyOnceWith([home]);
  expect(store.get).toHaveBeenCalledExactlyOnceWith('whombat.home-push.v1');
  expect(store.set).not.toHaveBeenCalled();
  expect(store.remove).not.toHaveBeenCalled();
  const cleared = deferred<void>();
  const send = vi.mocked(WhombatLive.setPushHomes);
  send.mockClear();
  let resetting!: Promise<void>;
  await act(async () => {
    resetting = resetPushSenders(cleared.promise, false);
  });
  expect(send).not.toHaveBeenCalled();
  await act(async () => {
    cleared.resolve();
    await resetting;
  });
  expect(send).toHaveBeenCalledExactlyOnceWith([home]);
  send.mockClear();
  await act(async () => resetPushSenders(Promise.resolve(), true));
  expect(pushAddress.get()).toBeNull();
  expect(send).not.toHaveBeenCalled();
  await act(async () => pushAddress.set(token));
  expect(send).toHaveBeenCalledExactlyOnceWith([home]);
  await act(async () => reader.unmount());
  pushAddress.set(null);
});
