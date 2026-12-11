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
