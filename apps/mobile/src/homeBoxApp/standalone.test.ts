/**
 * A Whombat Home on its own on the phone: where its own pages start, the stand-ins they stand on (a Whombat session
 * that never opens, a burrow of the person alone), which homes Your Whombats opens there and the Whombats it lends them
 * for the last way in, which way Add a Whombat Home takes first and who is offered the own Link after it, which Home box
 * on the Wi-Fi the person's passkey may sign in at, what the own
 * Link's part says about the person's account, and how control's link calls become the account's.
 */
import type { OwnHomeBox } from '@whombat/client/home-box/v2';
import { homeBoxAppWords, manageHomeRows } from '@whombat/client/home-box-app';
import type { KnownAppliance } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { describe, expect, it, vi } from 'vitest';
import { manageHomeWhombats, NO_REACH } from '../managed/manageWhombats';
import { homeAccountOf, ownLinkAccountView } from './account';
import { addSourceOf, addSourceOrder, knownNearbyPeer, offersOwnLink, PHONE_SOURCE } from './addFlow';
import {
  homeOnlyBurrow,
  homeOnlyFirstRoute,
  homeOnlyRoutes,
  noWhombatClient,
  noWhombatSession,
} from './homeOnly';

const S = homeBoxAppWords('en').standalone.phone;
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const own = (patch: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
  box: BOX,
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  name: 'Linden Lane',
  handle: 'nhzrp4zb',
  address: '192.168.1.40',
  ownLink: false,
  joined: '2026-12-09T19:30:00+01:00',
  ...patch,
});
const PENDING = {
  code: 'KXQM-TRVW',
  url: 'https://app.whombat.com/link',
  expiresAt: '2026-12-09T20:00:00+01:00',
};

describe('the Home-only pages', () => {
  it('start at Add a Whombat Home (with its invite) or at one Home box’s Home page', () => {
    expect(homeOnlyFirstRoute({ screen: 'add' })).toEqual({ name: 'HomeBoxAdd', params: undefined });
    expect(homeOnlyFirstRoute({ screen: 'add', invite: 'app.whombat.com/home/join#a.b' })).toEqual({
      name: 'HomeBoxAdd',
      params: { invite: 'app.whombat.com/home/join#a.b' },
    });
    expect(homeOnlyFirstRoute({ screen: 'box', box: BOX })).toEqual({
      name: 'HomeBox',
      params: { box: BOX },
    });
  });

  it('open a Home box’s Settings or People over its Home page, so back goes there', () => {
    expect(homeOnlyRoutes({ screen: 'box', box: BOX, page: 'people' })).toEqual([
      { name: 'HomeBox', params: { box: BOX } },
      { name: 'HomeBoxPeople', params: { box: BOX } },
    ]);
    expect(homeOnlyRoutes({ screen: 'add' })).toEqual([{ name: 'HomeBoxAdd', params: undefined }]);
  });

  it('have no Whombat: its session never opens and every call is refused at once', async () => {
    const session = noWhombatSession();
    expect(session.state().status).toBe('closed');
    session.connect();
    expect(session.state().status).toBe('closed');
    await expect(session.invoke('me.get', {})).rejects.toThrow();
    await expect(noWhombatClient().me.get()).rejects.toThrow();
  });

  it('give the Home screens a burrow of the person alone: their name, the clock and a time zone', () => {
    const at = new Date('2026-12-09T19:30:00+01:00');
    const burrow = homeOnlyBurrow({ name: 'Noor', clock: () => at, locale: 'en' });
    expect(burrow.base.me.name).toBe('Noor');
    expect(burrow.base.clock()).toBe(at);
    expect(burrow.base.timeZone.length).toBeGreaterThan(0);
    expect(burrow.base.people.agent).toBeUndefined();
    expect(burrow.base.currentBootstrap().burrow.id).toBeTruthy();
  });
});

describe('Your Whombats’ homes', () => {
  const rows = (list: OwnHomeBox[]) =>
    manageHomeRows({ whombats: [], own: list, app: 'phone', prefer: null, locale: 'en' });

  it('opens a home the phone reaches on the home network or through its own Link, on its own pages', () => {
    expect(rows([own()]).map((r) => [r.box, r.opens, r.openIn])).toEqual([[BOX, true, null]]);
    expect(rows([own({ address: null, ownLink: true, host: 'linden.whombat.app' })])[0]?.opens).toBe(true);
  });

  it('doesn’t open one nothing reaches', () => {
    expect(rows([own({ address: null, ownLink: false })])[0]?.opens).toBe(false);
  });

  it('lends the home’s pages the Whombats it holds: what each links, and its session only while open', () => {
    const session = {} as ApplianceSession;
    const known = (device: string, patch: Partial<KnownAppliance> = {}) =>
      ({
        device,
        orgId: 'org',
        name: null,
        peerId: `peer-${device}`,
        enrolled: true,
        ...patch,
      }) as KnownAppliance;
    const linked = [{ box: BOX, state: 'linked' }] as never;
    const reach = {
      dev_home: { ...NO_REACH, open: true, owner: true, homes: linked },
      dev_away: { ...NO_REACH, open: false, owner: true, homes: null },
    } as Record<string, typeof NO_REACH>;
    const whombats = manageHomeWhombats({
      known: [
        known('dev_home', { name: 'Home Whombat' }),
        known('dev_away'),
        known('dev_new', { enrolled: false }),
      ],
      reach: (device) => reach[device],
      session: () => session,
      fallbackName: 'Your Whombat',
    });
    expect(whombats).toEqual([
      {
        device: 'dev_home',
        name: 'Home Whombat',
        session,
        peerId: 'peer-dev_home',
        owner: true,
        speaks: true,
        online: true,
        boxes: linked,
      },
      {
        device: 'dev_away',
        name: 'Your Whombat',
        session: null,
        peerId: 'peer-dev_away',
        owner: true,
        speaks: false,
        online: false,
        boxes: null,
      },
    ]);
  });
});

describe('adding a Whombat Home', () => {
  it('takes this phone first when it can look and join, with the person’s Whombats after it as a choice', () => {
    expect(addSourceOf({ picked: null, phone: true, whombats: ['dev_home'] })).toBe(PHONE_SOURCE);
    expect(addSourceOrder({ phone: true, whombats: ['dev_home', 'dev_2'] })).toEqual([
      PHONE_SOURCE,
      'dev_home',
      'dev_2',
    ]);
    expect(addSourceOf({ picked: 'dev_home', phone: true, whombats: ['dev_home'] })).toBe('dev_home');
  });

  it('takes a Whombat only when this phone can’t, and nothing with no way at all', () => {
    expect(addSourceOf({ picked: null, phone: false, whombats: ['dev_home'] })).toBe('dev_home');
    expect(addSourceOf({ picked: PHONE_SOURCE, phone: false, whombats: ['dev_home'] })).toBe('dev_home');
    // A Whombat picked that went (offline, no longer the person's): this phone again.
    expect(addSourceOf({ picked: 'dev_gone', phone: true, whombats: [] })).toBe(PHONE_SOURCE);
    expect(addSourceOf({ picked: null, phone: false, whombats: [] })).toBeNull();
    expect(addSourceOrder({ phone: false, whombats: ['dev_home'] })).toEqual(['dev_home']);
  });

  it('offers the own Link only to the owner', () => {
    expect(offersOwnLink('owner')).toBe(true);
    expect(offersOwnLink('admin')).toBe(false);
    expect(offersOwnLink('member')).toBe(false);
    expect(offersOwnLink(null)).toBe(false);
  });

  it('offers the passkey only at a Home box on the Wi-Fi whose key this phone already knows', () => {
    const OTHER = '12D3KooWAbCdEfGhJkLmNpQrStUvWxYz123456789aBcDeFgHiJk';
    const found = { box: 'nhzrp4zb', address: '192.168.1.40' };
    expect(knownNearbyPeer(found, [OTHER, BOX])).toBe(BOX);
    expect(knownNearbyPeer({ ...found, box: 'NHZRP4ZB' }, [BOX])).toBe(BOX);
    // A key nobody here knows, an address typed in, nothing chosen: no passkey there.
    expect(knownNearbyPeer(found, [OTHER])).toBeNull();
    expect(knownNearbyPeer({ ...found, typed: true }, [BOX])).toBeNull();
    expect(knownNearbyPeer(null, [BOX])).toBeNull();
    // The same key twice (the list and the phone's own Home list) is one.
    expect(knownNearbyPeer(found, [BOX, BOX])).toBe(BOX);
  });
});

describe('the own Link and the person’s account', () => {
  const on = { on: true, state: 'connecting' as const, since: null, pending: PENDING };

  it('shows the code while the Link waits for the account, and offers to add it where the phone may sell Link', () => {
    const view = ownLinkAccountView(on, { carried: true, account: true, offerLink: true, locale: 'en' });
    expect(view.pending?.code).toBe('KXQM-TRVW');
    expect(view.canAdd).toBe(true);
    expect(view.getUpdates).toBeNull();
    // The iPhone shows the code but no sign-up; neither does a phone with no account.
    expect(ownLinkAccountView(on, { carried: true, account: true, offerLink: false }).canAdd).toBe(false);
    expect(ownLinkAccountView(on, { carried: true, account: false, offerLink: true }).canAdd).toBe(false);
  });

  it('shows no code once the account has it, or while the Link is off', () => {
    const connected = { on: true, state: 'connected' as const, since: null, pending: null };
    expect(
      ownLinkAccountView(connected, { carried: false, account: true, offerLink: true }).pending,
    ).toBeNull();
    const off = { on: false, state: 'off' as const, since: null, pending: PENDING };
    expect(ownLinkAccountView(off, { carried: true, account: true, offerLink: true }).pending).toBeNull();
  });

  it('says to turn the Link on for updates only while it’s off and no Whombat carries the Home box', () => {
    const off = { on: false, state: 'off' as const, since: null };
    expect(ownLinkAccountView(off, { carried: false, account: false, offerLink: true }).getUpdates).toBe(
      S.getUpdates,
    );
    expect(ownLinkAccountView(off, { carried: true, account: false, offerLink: true }).getUpdates).toBeNull();
    expect(ownLinkAccountView(on, { carried: false, account: false, offerLink: true }).getUpdates).toBeNull();
    expect(
      ownLinkAccountView(undefined, { carried: false, account: false, offerLink: true }).getUpdates,
    ).toBeNull();
  });

  it('is control’s link lookup and confirm, with the terms; none where control has neither', async () => {
    expect(homeAccountOf(null)).toBeNull();
    expect(homeAccountOf({})).toBeNull();
    const linkConfirm = vi.fn(async () => ({}) as never);
    const linkLookup = vi.fn(async () => ({}) as never);
    const account = homeAccountOf({ linkLookup, linkConfirm });
    await account?.lookup('KXQM-TRVW');
    await account?.confirm('KXQM-TRVW', { version: '2026-11' });
    expect(linkLookup).toHaveBeenCalledWith('KXQM-TRVW');
    expect(linkConfirm).toHaveBeenCalledWith('KXQM-TRVW', { version: '2026-11' });
  });
});
