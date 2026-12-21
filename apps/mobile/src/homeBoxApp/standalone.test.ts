/**
 * A Whombat Home on its own on the phone: where its own pages start, what they stand on (a burrow of the person
 * alone), which homes Your Whombats opens there and the Whombats it lends them
 * for the last way in, which way Add a Whombat Home takes first and who is offered the own Link after it, which Home box
 * on the Wi-Fi the person's passkey may sign in at, what the own
 * Link's part says about the person's account, and how control's link calls become the account's.
 */
import { homeBoxEntries, type OwnHomeBox } from '@whombat/client/home-box/v2';
import { homeBoxAppWords, homeBoxOpens } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { homeAccountOf, ownLinkAccountView } from './account';
import { knownNearbyPeer, offersOwnLink } from './addFlow';
import { homeOnlyBurrow, homeOnlyFirstRoute, homeOnlyRoutes, homeStartStack } from './homeOnly';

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

  it('resumes a selected home, gives a link priority and keeps the tapped home’s dashboard under a notification', () => {
    const start = { screen: 'box', box: BOX } as const;
    expect(homeStartStack(start, true, null).routes).toEqual([
      { name: 'HomeBox', params: { box: BOX, resume: true } },
    ]);
    expect(homeStartStack(start, false, null).routes).toEqual(homeOnlyRoutes(start));
    const people = { ...start, page: 'people' } as const;
    expect(homeStartStack(people, true, null).routes).toEqual(homeOnlyRoutes(people));
    const tap = { box: BOX, joined: 'today', sender: 'registered', kind: 'run', ref: 'n'.repeat(22) };
    expect(homeStartStack(start, true, tap)).toEqual({
      index: 1,
      routes: [
        { name: 'HomeBox', params: { box: BOX } },
        { name: 'HomeNotification', params: tap },
      ],
    });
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

describe('the phone’s homes', () => {
  const opens = (list: OwnHomeBox[]) =>
    homeBoxEntries({ own: list, app: 'phone' }).map((e) => [e.box, homeBoxOpens(e)]);

  it('opens a home the phone reaches on the home network or through its own Link, on its own pages', () => {
    expect(opens([own()])).toEqual([[BOX, true]]);
    expect(opens([own({ address: null, ownLink: true, host: 'linden.whombat.app' })])).toEqual([[BOX, true]]);
  });

  it('doesn’t open one nothing reaches', () => {
    expect(opens([own({ address: null, ownLink: false })])).toEqual([[BOX, false]]);
  });
});

describe('adding a Whombat Home', () => {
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

  it('mentions Link updates only while it’s off and no Whombat carries the Home box', () => {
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
