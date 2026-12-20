/** Browser messages from a Home box: what this browser keeps, and which Home box a tapped message opens. */
import { type HomeAppApi, type NotifyRegisterOutput, writeOwnHomeBoxes } from '@whombat/client/home-box-app';
import { pushFromCode } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPushWhombatNames, HOME_PUSH_ICON, syncPushWhombatNames } from '../../managed/webPush';
import {
  disableHomeWebPush,
  forgetHomeWebPushes,
  holdHomePushTap,
  homeNotificationCounts,
  homePushCodes,
  homePushTapOf,
  openHomePushTap,
  readHomePushes,
  refreshHomeWebPush,
  registerHomeSubscription,
  syncHomePushCodes,
  takeHomePushTap,
} from './homeNotify';
import { stopHomePushCodes } from './homePushPeek';
import { OWN_HOME_BOXES_KEY } from './ownHomesPeek';
import { webHubBasics } from './webHub';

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

function registeringHome(device: string, wait?: Promise<void>): HomeAppApi {
  return {
    call: (async (name: string): Promise<NotifyRegisterOutput> => {
      if (name !== 'notify.register') throw new Error(name);
      await wait;
      return { device, registered: true, link: true, way: 'hw_abcdefghijklmnop' };
    }) as HomeAppApi['call'],
  };
}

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
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'homes', homes: [code], names: {} });
    await forgetHomeWebPushes(storage);
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'homes', homes: [], names: {} });
  });

  it('supplies Home alone with current names on reload, a new controller and a refreshed registration', async () => {
    const active = { postMessage: vi.fn() };
    const workers = Object.assign(new EventTarget(), {
      controller: null as typeof active | null,
      getRegistration: vi.fn(async () => ({
        active,
        pushManager: {
          getSubscription: async () => ({
            toJSON: () => ({ endpoint: `${ENDPOINT}/new`, keys: { p256dh: 'public', auth: 'auth' } }),
          }),
        },
      })),
    });
    vi.stubGlobal('navigator', { serviceWorker: workers });
    vi.stubGlobal('PushManager', class {});
    const own = (letter: string, name: string) => ({
      box: `12D3KooW${letter.repeat(44)}`,
      fingerprint: Array(5).fill(letter.repeat(5)).join('-'),
      handle: letter.toLowerCase().repeat(8),
      name,
      // The directory's id is not necessarily the id Home returned at registration.
      device: `directory-${letter}`,
      address: null,
      ownLink: true,
      joined: '2026-12-01T10:00:00Z',
    });
    const house = own('A', 'Linden Lane');
    const cabin = own('B', 'Cabin');
    const other = own('C', 'No alerts');
    localStorage.setItem(OWN_HOME_BOXES_KEY, JSON.stringify(writeOwnHomeBoxes([house, cabin, other])));
    localStorage.setItem(
      'whombat:home-push',
      JSON.stringify({
        [house.box]: { endpoint: ENDPOINT, device: 'dev_house' },
        [cabin.box]: { endpoint: `${ENDPOINT}/cabin`, device: 'dev_cabin' },
        [other.box]: { endpoint: ENDPOINT },
      }),
    );
    const a = pushFromCode(ENDPOINT, 'dev_house');
    const b = pushFromCode(`${ENDPOINT}/cabin`, 'dev_cabin');
    const homes = { type: 'homes', homes: [a, b], names: { [a]: house.name, [b]: cabin.name } };
    const hub = webHubBasics();
    await vi.waitFor(() => expect(active.postMessage).toHaveBeenCalledWith(homes));
    const current = { postMessage: vi.fn() };
    workers.controller = current;
    workers.dispatchEvent(new Event('controllerchange'));
    expect(current.postMessage).toHaveBeenLastCalledWith(homes);
    hub.own?.rename(cabin.box, 'Lake');
    expect(current.postMessage.mock.lastCall?.[0].names[b]).toBe('Lake');
    await refreshHomeWebPush(registeringHome('new_house'), house.box);
    const next = pushFromCode(`${ENDPOINT}/new`, 'new_house');
    expect(current.postMessage).toHaveBeenLastCalledWith({
      type: 'homes',
      homes: [next, b],
      names: { [next]: house.name, [b]: 'Lake' },
    });
    await disableHomeWebPush(null, house.box);
    expect(current.postMessage.mock.lastCall?.[0].homes).toEqual([b]);
    expect(current.postMessage.mock.lastCall?.[0].names).not.toHaveProperty(next);
    // Whombat may still be drawing marks for the original list when Home changes.
    const office = { device: 'dev_office', name: 'Office' };
    const old = { device: 'dev_house', name: house.name, endpoint: ENDPOINT, home: true };
    syncPushWhombatNames(ENDPOINT, [office, old], {});
    expect(current.postMessage).toHaveBeenLastCalledWith({
      type: 'whombats',
      names: { [pushFromCode(ENDPOINT, office.device)]: office.name, [b]: 'Lake' },
      icons: { [b]: HOME_PUSH_ICON },
    });
  });

  it.each(['disable', 'sign out'])('ignores a registration that finishes after %s', async (action) => {
    const box = 'box-a';
    const postMessage = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
    localStorage.setItem(
      'whombat:home-push',
      JSON.stringify({ [box]: { endpoint: ENDPOINT, device: 'old' } }),
    );
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const giving = registerHomeSubscription(registeringHome('new', wait), box, {
      endpoint: ENDPOINT,
      keys: { p256dh: 'public', auth: 'auth' },
    });
    if (action === 'disable') await disableHomeWebPush(null, box);
    else {
      clearPushWhombatNames();
      await forgetHomeWebPushes();
    }
    postMessage.mockClear();
    finish();
    await giving;
    expect(readHomePushes()).toEqual({});
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('does not send Home data from a worker lookup started before sign-out', async () => {
    const active = { postMessage: vi.fn() };
    let finish!: () => void;
    const old = new Promise((resolve) => {
      finish = () => resolve({ active });
    });
    const getRegistration = vi.fn().mockReturnValueOnce(old).mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration } });
    const lookup = syncHomePushCodes(
      memory({
        'whombat:home-push': JSON.stringify({ house: { endpoint: ENDPOINT, device: 'old' } }),
      }),
    );
    clearPushWhombatNames();
    finish();
    await lookup;
    expect(active.postMessage).not.toHaveBeenCalled();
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
  stopHomePushCodes();
  localStorage.clear();
  vi.unstubAllGlobals();
});
