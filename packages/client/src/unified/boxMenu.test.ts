/**
 * The name menu's one model (multi-box.md): All Whombats with two or more Whombats, the Whombats, the homes with what
 * was just seen of them, each box's count on its own row and the name button's count as those rows added up.
 */
import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeBoxEntries, type OwnHomeBox } from '../homeBox/v2/boxes';
import { homeBoxHandleOf } from '../homeBoxApp/ownLink';
import { type BoxMenuInput, boxMenu, nameButtonLabel, showsSwitchHint } from './boxMenu';
import type { WhombatPoolSnapshot } from './types';

const NOW = Date.parse('2026-12-12T18:42:00.000Z');

function box(device: string, over: Partial<WhombatPoolSnapshot> = {}): WhombatPoolSnapshot {
  return {
    device,
    name: device,
    burrowSlug: device,
    purpose: null,
    accent: 'green',
    isolationRisk: 'standard',
    host: null,
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: null,
    error: null,
    focused: false,
    ...over,
  };
}

const own = (patch: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(HOME_BOX.fingerprint),
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  joined: new Date(NOW).toISOString(),
  ...patch,
});

const whombats = [
  box('burrow', { name: 'Burrow HQ', waitingCount: 1 }),
  box('riverside', { name: 'Riverside', waitingCount: 2 }),
];
const homes = homeBoxEntries({ own: [own()], app: 'phone' });

const input = (over: Partial<BoxMenuInput> = {}): BoxMenuInput => ({
  whombats,
  homes,
  place: { kind: 'whombat', device: 'burrow' },
  app: 'phone',
  allAvailable: true,
  can: { add: true, addHome: true, manage: true, account: true },
  homeWaiting: () => 3,
  locale: 'en',
  now: NOW,
  ...over,
});

describe('the name menu', () => {
  it('lists All Whombats, the Whombats and the homes, the open Whombat ticked', () => {
    const menu = boxMenu(input());
    expect(menu.all?.here).toBe(false);
    expect(menu.whombats.map((r) => [r.device, r.here, r.waiting])).toEqual([
      ['burrow', true, 1],
      ['riverside', false, 2],
    ]);
    expect(menu.homes.map((r) => [r.box, r.here, r.waiting])).toEqual([[HOME_BOX.key, false, 3]]);
    expect(menu.whombats[1]?.line).toBe('Online');
    expect(menu.whombats[1]?.label).toContain('2');
  });

  it('offers All Whombats only with two or more Whombats, and where the app can open it', () => {
    expect(boxMenu(input({ whombats: whombats.slice(0, 1) })).all).toBeNull();
    expect(boxMenu(input({ allAvailable: false })).all).toBeNull();
    // One still to set up on this device isn't gathered there.
    const unset = box('cabin', { name: 'Cabin', status: 'unenrolled' });
    expect(boxMenu(input({ whombats: [whombats[0] as WhombatPoolSnapshot, unset] })).all).toBeNull();
  });

  it('counts on the name button what waits on every other box, homes included', () => {
    expect(boxMenu(input()).button).toMatchObject({ kind: 'whombat', name: 'Burrow HQ', count: 2 + 3 });
    // In a home every Whombat counts, and the home itself doesn't.
    const inHome = boxMenu(input({ place: { kind: 'home', box: HOME_BOX.key } }));
    expect(inHome.button).toMatchObject({ kind: 'home', name: 'Linden Lane', count: 1 + 2 });
    expect(inHome.whombats.some((r) => r.here)).toBe(false);
    expect(inHome.homes[0]?.here).toBe(true);
    // All Whombats lists every Whombat's own: only the homes count beside its name.
    const all = boxMenu(input({ place: { kind: 'all' } }));
    expect(all.all?.here).toBe(true);
    expect(all.button.count).toBe(3);
    expect(all.button.label).toContain('3');
  });

  it('says “Manage your boxes” and “Add a box” with both kinds, the Whombat words with Whombats only', () => {
    const both = boxMenu(input());
    const whombatsOnly = boxMenu(input({ homes: [], can: { add: true, manage: true } }));
    const homesOnly = boxMenu(input({ whombats: [], place: { kind: 'home', box: HOME_BOX.key } }));
    expect(new Set([both.actions.manage, whombatsOnly.actions.manage, homesOnly.actions.manage]).size).toBe(
      3,
    );
    expect(both.actions.add).not.toBe(whombatsOnly.actions.add);
    expect(boxMenu(input({ can: {} })).actions).toEqual({ add: null, manage: null, account: null });
  });

  it('uses a source’s own words for a Whombat the app holds no session with', () => {
    const offline = box('riverside', { name: 'Riverside', status: 'offline' });
    const menu = boxMenu(
      input({ whombats: [whombats[0] as WhombatPoolSnapshot, { ...offline, line: 'Seen 2 h ago' }] }),
    );
    expect(menu.whombats[1]?.line).toBe('Seen 2 h ago');
  });

  it('draws a home from what was just seen of it', () => {
    const seen = boxMenu(input({ seen: () => ({ phase: 'open', route: 'home_network' }) }));
    expect(seen.homes[0]).toMatchObject({ reach: 'home_network', dot: 'on' });
    const unseen = boxMenu(input());
    expect(unseen.homes[0]).toMatchObject({ reach: 'unknown', dot: 'off' });
  });

  it('says a Whombat’s health while it answers', () => {
    const menu = boxMenu(
      input({
        whombats: [
          box('home', { name: 'Home', healthTone: 'warn' }),
          box('lab', { name: 'Lab', healthTone: 'bad' }),
          box('cabin', { name: 'Cabin', status: 'offline', healthTone: 'bad' }),
        ],
        place: { kind: 'whombat', device: 'home' },
      }),
    );
    expect(menu.whombats.map((r) => r.health)).toEqual(['warn', 'bad', 'bad']);
    expect(menu.whombats[0]?.label).toContain('Needs attention');
    expect(menu.whombats[1]?.label).toContain('Has a problem');
    expect(menu.whombats[2]?.label).not.toContain('Has a problem');
  });

  it('speaks Dutch', () => {
    const nl = boxMenu(input({ locale: 'nl-NL' }));
    expect(nl.all?.label).toBe('Alle Whombats');
    expect(nl.whombats[0]?.line).toContain('Deze Whombat');
  });
});

describe('the name button’s spoken name', () => {
  it('says boxes once there are homes, the Whombat words without', () => {
    const boxes = nameButtonLabel({ name: 'Linden Lane', count: 2, boxes: true, locale: 'en' });
    const whombatsOnly = nameButtonLabel({ name: 'Burrow HQ', count: 2, boxes: false, locale: 'en' });
    expect(boxes).toContain('Linden Lane');
    expect(boxes).toContain('2');
    expect(boxes).not.toBe(whombatsOnly.replace('Burrow HQ', 'Linden Lane'));
    expect(nameButtonLabel({ name: 'Burrow HQ', count: 0, boxes: false, locale: 'en' })).not.toContain('0');
  });
});

describe('the hint under the name', () => {
  it('shows once in All Whombats with two or more Whombats', () => {
    expect(showsSwitchHint({ whombats: 2, place: { kind: 'all' }, seen: false })).toBe(true);
    expect(showsSwitchHint({ whombats: 2, place: { kind: 'all' }, seen: true })).toBe(false);
    expect(showsSwitchHint({ whombats: 1, place: { kind: 'all' }, seen: false })).toBe(false);
    expect(showsSwitchHint({ whombats: 2, place: { kind: 'whombat', device: 'x' }, seen: false })).toBe(
      false,
    );
  });
});
