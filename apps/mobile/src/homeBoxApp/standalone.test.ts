/**
 * A Whombat Home without a Whombat on the phone: where the Home-only pages start, the stand-ins they stand on (a
 * Whombat session that never opens, a burrow of the person alone), which homes Your Whombats opens there, what the own
 * Link's part says about the person's account, and how control's link calls become the account's.
 */
import type { HomeBoxEntry, OwnHomeBox } from '@whombat/client/home-box/v2';
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import { homeBoxAppWords, type ManageHomeRow, manageHomeRows } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { standaloneHomeRows } from '../managed/manageWhombats';
import { homeAccountOf, ownLinkAccountView } from './account';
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

describe('Your Whombats with no Whombat', () => {
  const rows = (list: OwnHomeBox[]) => {
    const whombats: never[] = [];
    const made = manageHomeRows({ whombats, own: list, app: 'phone', prefer: null, locale: 'en' });
    return standaloneHomeRows(made, homeBoxEntries({ whombats, own: list, app: 'phone' }));
  };

  it('opens a home the phone reaches on the home network or through its own Link', () => {
    expect(rows([own()]).map((r) => [r.box, r.opens])).toEqual([[BOX, true]]);
    expect(rows([own({ address: null, ownLink: true, host: 'linden.whombat.app' })])[0]?.opens).toBe(true);
  });

  it('doesn’t open one nothing reaches', () => {
    expect(rows([own({ address: null, ownLink: false })])[0]?.opens).toBe(false);
  });

  it('leaves a waiting join and a home a Whombat opens as they were', () => {
    const waiting = { box: 'b2', state: 'waiting', reach: [] } satisfies Pick<
      HomeBoxEntry,
      'box' | 'state' | 'reach'
    >;
    const opensInWhombat = { box: 'b1', opens: true, openIn: 'dev_home' } as ManageHomeRow;
    const notYet = { box: 'b2', opens: false, openIn: null } as ManageHomeRow;
    expect(standaloneHomeRows([opensInWhombat, notYet], [waiting])).toEqual([opensInWhombat, notYet]);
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
