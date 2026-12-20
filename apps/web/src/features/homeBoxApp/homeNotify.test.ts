/** Browser messages from a Home box: what this browser keeps, and which Home box a tapped message opens. */
import { pushFromCode } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  forgetHomeWebPushes,
  holdHomePushTap,
  homeNotificationCounts,
  homePushCodes,
  homePushTapOf,
  openHomePushTap,
  readHomePushes,
  syncHomePushCodes,
  takeHomePushTap,
} from './homeNotify';

function memory(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const ENDPOINT = 'https://push.example.com/send/abcdefghijklmnop';
const REF = 'r'.repeat(22);

describe('browser messages from a Home box', () => {
  it('opens a tap from a Home box this browser gave its subscription, and nothing else', () => {
    const storage = memory({
      'whombat:home-push': JSON.stringify({
        'box-a': { endpoint: ENDPOINT, device: 'dev_home_a' },
        'box-b': { endpoint: ENDPOINT },
      }),
    });
    expect(Object.keys(readHomePushes(storage))).toEqual(['box-a', 'box-b']);
    const from = pushFromCode(ENDPOINT, 'dev_home_a');
    expect(homePushTapOf(`?push=run&ref=${REF}&from=${from}`, storage)).toEqual({
      box: 'box-a',
      kind: 'run',
      ref: REF,
    });
    const whombat = pushFromCode(ENDPOINT, 'dev_whombat');
    expect(homePushTapOf(`?push=message&ref=${REF}&from=${whombat}`, storage)).toBeNull();
    expect(homePushTapOf(`?push=run&ref=${REF}`, storage)).toBeNull();
  });

  it('chooses the exact home, rejects duplicate senders and drops a cancelled tap', () => {
    const from = pushFromCode(ENDPOINT, 'dev_home_b');
    const saved = { endpoint: ENDPOINT, device: 'dev_home_b' };
    const storage = memory({ 'whombat:home-push': JSON.stringify({ 'box-a': saved, 'box-b': saved }) });
    const search = `?push=run&ref=${REF}&from=${from}`;
    expect(homePushTapOf(search, storage)).toBeNull();
    localStorage.setItem(
      'whombat:home-push',
      JSON.stringify({
        'box-a': { ...saved, device: 'dev_home_a' },
        'box-b': saved,
      }),
    );
    window.history.replaceState({}, '', `/homebox${search}`);
    expect(openHomePushTap()).toBe(true);
    expect(location.pathname).toBe('/homebox/box-b');
    window.history.replaceState({}, '', '/homebox/box-a');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(takeHomePushTap('box-b')).toBeNull();
    localStorage.removeItem('whombat:home-push');
    history.replaceState({}, '', '/');
  });

  it('hands a tap with its ref only to the Home box it came from, once', () => {
    holdHomePushTap({ box: 'box-a', kind: 'run', ref: REF });
    expect(takeHomePushTap('box-b')).toBeNull();
    expect(takeHomePushTap('box-a')).toEqual({ kind: 'run', ref: REF });
    expect(takeHomePushTap('box-a')).toBeNull();
  });

  it('tells the service worker which codes are homes’, and that there are none once it forgets them', async () => {
    const postMessage = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
    const storage = memory({
      'whombat:home-push': JSON.stringify({
        'box-a': { endpoint: ENDPOINT, device: 'dev_home_a' },
        // Its own Link was off when it took the browser: control doesn't know it, so its pushes carry no code yet.
        'box-b': { endpoint: ENDPOINT },
      }),
    });
    const code = pushFromCode(ENDPOINT, 'dev_home_a');
    expect(homePushCodes(storage)).toEqual([code]);
    syncHomePushCodes(storage);
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'homes', homes: [code] });
    await forgetHomeWebPushes(storage);
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'homes', homes: [] });
  });

  it('counts what waits on each home from the notifications it sent that still show', async () => {
    const storage = memory({
      'whombat:home-push': JSON.stringify({
        'box-a': { endpoint: ENDPOINT, device: 'dev_home_a' },
        'box-b': { endpoint: ENDPOINT, device: 'dev_home_b' },
      }),
    });
    const at = (device: string, kind = 'backup') => ({
      data: { path: `/?push=${kind}&ref=${REF}&from=${pushFromCode(ENDPOINT, device)}` },
    });
    const shown = async () => [
      at('dev_home_a'),
      at('dev_home_a', 'generic'),
      at('dev_home_b'),
      // A Whombat's, one without a code and one of the box's own: none of them a home's.
      at('dev_whombat', 'message'),
      { data: { path: `/?push=message&ref=${REF}` } },
      { data: { path: '/c/general' } },
    ];
    await expect(homeNotificationCounts(storage, shown)).resolves.toEqual({ 'box-a': 2, 'box-b': 1 });
    await expect(homeNotificationCounts(memory(), shown)).resolves.toEqual({});
    await expect(
      homeNotificationCounts(storage, () => Promise.reject(new Error('no worker'))),
    ).resolves.toEqual({});
  });

  it('reads nothing from a broken record', () => {
    expect(readHomePushes(memory({ 'whombat:home-push': '[1]' }))).toEqual({});
    expect(readHomePushes(memory({ 'whombat:home-push': '{' }))).toEqual({});
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
