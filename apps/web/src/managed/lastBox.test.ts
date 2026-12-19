/**
 * Where the web app opens (docs/decisions/multi-box.md): this browser keeps whether the box used last was a home, a
 * Whombat's page hands the record back to the registry, and the page that opened at `/` moves once, never on a way back.
 */
import { homeBoxHandleOf, homeBoxPath, type OwnHomeBox } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OWN_HOME_BOXES_KEY } from '../features/homeBoxApp/stores';
import { noteWebLastBox, readWebLastBox, webHomeAtOpen, webStartPath } from './lastBox';

const HOME = FAKE_HOME_BOX.key;
const own: OwnHomeBox = {
  box: HOME,
  fingerprint: FAKE_HOME_BOX.fingerprint,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(FAKE_HOME_BOX.fingerprint),
  address: null,
  ownLink: true,
  joined: '2026-12-09T10:00:00+01:00',
};
const known = (device: string): KnownAppliance => ({
  device,
  orgId: '',
  name: device,
  peerId: `12D3KooW${device.padEnd(44, 'A')}`,
  pinSource: 'claim',
  enrolled: true,
  kitPending: false,
});

function registry(devices: string[], last: string | null = null) {
  const setLastUsed = vi.fn();
  const reg = {
    list: () => devices.map(known),
    lastUsed: () => last,
    setLastUsed,
  } as unknown as ApplianceRegistry;
  return { reg, setLastUsed };
}

const keepHomes = (boxes: OwnHomeBox[]) =>
  window.localStorage.setItem(OWN_HOME_BOXES_KEY, JSON.stringify({ v: 1, boxes }));

afterEach(() => window.localStorage.clear());

describe('the box used last on the web', () => {
  it('opens at `/` in the home used last, once: coming back to `/` stays', () => {
    keepHomes([own]);
    window.localStorage.setItem('whombat:last-box', JSON.stringify({ kind: 'home', box: HOME }));
    const { reg } = registry(['dev_one']);
    noteWebLastBox('/');
    expect(webHomeAtOpen(reg)).toBe(homeBoxPath(HOME));
    // Signed out, only a home used last moves it: the account's Whombats would show after signing in.
    expect(webHomeAtOpen(registry([]).reg, true)).toBe(homeBoxPath(HOME));
    noteWebLastBox(homeBoxPath(HOME));
    expect(readWebLastBox()).toEqual({ kind: 'home', box: HOME });
    // The page has left `/`: the start's rule doesn't move it again.
    expect(webHomeAtOpen(reg)).toBeNull();
    expect(webStartPath(reg)).toBe(homeBoxPath(HOME));
  });

  it('hands the record back to the registry on a Whombat’s page, and keeps it on the account’s', () => {
    keepHomes([own]);
    noteWebLastBox(homeBoxPath(HOME, '/people'));
    noteWebLastBox('/account');
    noteWebLastBox('/whombats');
    expect(readWebLastBox()).toEqual({ kind: 'home', box: HOME });
    noteWebLastBox('/', '?box=dev_one');
    expect(readWebLastBox()).toBeNull();
    noteWebLastBox(homeBoxPath(HOME));
    noteWebLastBox('/settings', '?tab=appliance&box=12D3KooWdev_one');
    expect(readWebLastBox()).toBeNull();
    noteWebLastBox(homeBoxPath(HOME));
    noteWebLastBox('/chat');
    expect(readWebLastBox()).toBeNull();
  });

  it('starts in All Whombats with two Whombats, in the one Whombat used last, or in the only home', () => {
    keepHomes([own]);
    noteWebLastBox(homeBoxPath(HOME));
    expect(webStartPath(registry(['dev_one', 'dev_two']).reg)).toBe('/all');
    noteWebLastBox('/chat');
    const one = registry(['dev_one']);
    expect(webStartPath(one.reg)).toBe('/');
    expect(one.setLastUsed).toHaveBeenCalledWith('dev_one');
    expect(webStartPath(registry([]).reg)).toBe(homeBoxPath(HOME));
    window.localStorage.clear();
    expect(webStartPath(registry([]).reg)).toBe('/');
  });
});

describe('each product’s own start on the web', () => {
  /** A fresh copy of the module: the page counts as just opened at `/`. */
  const fresh = async () => {
    vi.resetModules();
    return import('./lastBox');
  };
  const KEY_TWO = `12D3KooW${'B'.repeat(44)}`;
  const other: OwnHomeBox = { ...own, box: KEY_TWO, name: 'Second home' };

  afterEach(() => vi.unstubAllGlobals());

  it('keeps the home used last while a Whombat is used, and Whombat’s own pick never opens a home', async () => {
    const lb = await fresh();
    keepHomes([other, own]);
    lb.noteWebLastBox(homeBoxPath(HOME));
    lb.noteWebLastBox('/chat');
    expect(lb.readWebLastBox()).toBeNull();
    expect(lb.readWebLastHome()).toBe(HOME);
    expect(lb.homeEntryTarget(true)).toBe(homeBoxPath(HOME));
    const one = registry(['dev_one']);
    expect(lb.whombatStartPath(one.reg)).toBe('/');
    expect(one.setLastUsed).toHaveBeenCalledWith('dev_one');
    expect(lb.whombatStartPath(registry(['dev_one', 'dev_two']).reg)).toBe('/all');
    expect(lb.whombatStartPath(registry([]).reg)).toBe('/whombats');
  });

  it('sends Home’s front door to its list or its welcome without a home here, and skips its own pages', async () => {
    const lb = await fresh();
    expect(lb.homeEntryTarget(true)).toBe('/homebox/homes');
    expect(lb.homeEntryTarget(false)).toBe('/homebox/welcome');
    keepHomes([other]);
    window.localStorage.setItem('whombat:last-home', HOME);
    // The home used last is gone from this browser: the first it keeps.
    expect(lb.homeEntryTarget(false)).toBe(homeBoxPath(KEY_TWO));
    lb.noteWebLastBox(homeBoxPath(KEY_TWO));
    lb.noteWebLastBox('/homebox/homes');
    lb.noteWebLastBox('/homebox/add');
    expect(lb.readWebLastBox()).toEqual({ kind: 'home', box: KEY_TWO });
  });

  it('opens the product the person chose at `/`, and where they were last until they choose', async () => {
    const lb = await fresh();
    keepHomes([own]);
    const two = registry(['dev_one', 'dev_two']).reg;
    expect(lb.readWebStartProduct()).toBeNull();
    expect(lb.webStartPath(two)).toBe('/all');
    lb.writeWebStartProduct('home');
    expect(lb.webStartPath(two)).toBe(homeBoxPath(HOME));
    expect(lb.webHomeAtOpen(two)).toBe(homeBoxPath(HOME));
    lb.writeWebStartProduct('whombat');
    lb.noteWebLastBox(homeBoxPath(HOME));
    expect(lb.webStartPath(registry(['dev_one']).reg)).toBe('/');
    expect(lb.webStartPath(registry([]).reg)).toBe('/');
    lb.writeWebStartProduct(null);
    expect(lb.readWebStartProduct()).toBeNull();
  });

  it('opens Home’s front door for a Home default with no home here yet, also signed out', async () => {
    const lb = await fresh();
    lb.writeWebStartProduct('home');
    expect(lb.webHomeAtOpen(registry([]).reg, true)).toBe('/homebox');
    expect(lb.webStartPath(registry([]).reg)).toBe('/homebox');
  });

  it('keeps opening Whombat in its installed window, whatever the browser’s default', async () => {
    vi.stubGlobal(
      'matchMedia',
      (query: string) => ({ matches: query === '(display-mode: standalone)' }) as MediaQueryList,
    );
    const lb = await fresh();
    keepHomes([own]);
    lb.writeWebStartProduct('home');
    expect(lb.webStartPath(registry(['dev_one', 'dev_two']).reg)).toBe('/all');
    expect(lb.webHomeAtOpen(registry(['dev_one']).reg)).toBeNull();
  });
});
