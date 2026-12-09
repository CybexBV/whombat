import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { type HomeBoxEntry, homeBoxEntries, type OwnHomeBox } from '../homeBox/v2/boxes';
import { homeSince } from '../homeBox/when';
import { homeBoxFrame, manageHomeRows } from './menu';
import {
  homeBoxHandleOf,
  homeBoxOwnHost,
  homeOwnLinkView,
  inviteWithHost,
  ownHomeBoxWithLink,
  ownLinkAccountLines,
  ownLinkHostOf,
} from './ownLink';
import { homeBoxAppWords } from './words';

const NOW = new Date('2026-12-12T19:42:00+01:00');
const FP = HOME_BOX.fingerprint;
const known: OwnHomeBox = {
  box: HOME_BOX.key,
  fingerprint: FP,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(FP),
  address: null,
  ownLink: false,
  joined: '2026-12-09T10:00:00+01:00',
};
const entryOf = (own: OwnHomeBox): HomeBoxEntry => {
  const [entry] = homeBoxEntries({ whombats: [], own: [own], app: 'web' });
  if (!entry) throw new Error('no entry');
  return entry;
};

describe('the own Link row', () => {
  it('says off, then on with its state and address, and asks to finish on the screen until it has one', () => {
    expect(homeOwnLinkView(undefined)).toMatchObject({ on: false, note: null, finish: null });
    const off = homeOwnLinkView({ on: false, state: 'off', since: null });
    expect(off).toMatchObject({ on: false, note: null, finish: null });
    const waiting = homeOwnLinkView({ on: true, state: 'connecting', since: '2026-12-12T19:40:00+01:00' });
    expect(waiting.on).toBe(true);
    expect(waiting.finish).not.toBeNull();
    const up = homeOwnLinkView({
      on: true,
      state: 'connected',
      since: '2026-12-12T19:41:00+01:00',
      host: 'linden.whombat.app',
    });
    expect(up.note).toContain('linden.whombat.app');
    expect(up.finish).toBeNull();
    expect(homeOwnLinkView({ on: true, state: 'unreachable', since: null }).finish).toBeNull();
    expect(homeOwnLinkView(undefined, 'nl').label).not.toBe(homeOwnLinkView(undefined, 'en').label);
  });
});

describe('what the device keeps of the own Link', () => {
  it('keeps the address, so the device reaches the Home box straight; off keeps it for next time', () => {
    const on = ownHomeBoxWithLink(known, known, { on: true, host: 'Linden.Whombat.App' }, NOW);
    expect(on).toMatchObject({ ownLink: true, host: 'linden.whombat.app' });
    expect(entryOf(on as OwnHomeBox).reach).toEqual([{ route: 'own_link', host: 'linden.whombat.app' }]);
    expect(ownHomeBoxWithLink(on, known, { on: true, host: 'linden.whombat.app' }, NOW)).toBeNull();
    const off = ownHomeBoxWithLink(on, known, { on: false }, NOW);
    expect(off).toMatchObject({ ownLink: false, host: 'linden.whombat.app' });
    expect(entryOf(off as OwnHomeBox).reach).toEqual([]);
  });

  it('makes a record for a Home box the device reached only through a Whombat, never for one whose Link is off', () => {
    const entry = { box: HOME_BOX.key, fingerprint: FP, name: 'Linden Lane' };
    expect(ownHomeBoxWithLink(null, entry, { on: false }, NOW)).toBeNull();
    const made = ownHomeBoxWithLink(null, entry, { on: true, host: 'linden.whombat.app' }, NOW);
    expect(made).toMatchObject({
      box: HOME_BOX.key,
      handle: homeBoxHandleOf(FP),
      ownLink: true,
      host: 'linden.whombat.app',
      joined: NOW.toISOString(),
    });
  });

  it('opens only a hostname: no address, port, path or login', () => {
    expect(ownLinkHostOf('linden.whombat.app')).toBe('linden.whombat.app');
    for (const bad of [
      '10.100.20.40',
      'linden.whombat.app:443',
      'linden.whombat.app/app',
      'a@b.app',
      'localhost',
    ])
      expect(ownLinkHostOf(bad)).toBeNull();
  });
});

describe('the own Link and the owner’s Whombat account', () => {
  const pending = {
    code: 'KXQM-TRWA',
    url: 'https://app.whombat.com/link',
    expiresAt: '2026-12-12T19:57:00+01:00',
  };
  const w = homeBoxAppWords('en').standalone.phone;

  it('shows the code only while the Link is on and waits for the account', () => {
    const on = ownLinkAccountLines(
      { on: true, state: 'connecting', since: NOW.toISOString(), pending },
      { carried: false, locale: 'en', now: NOW },
    );
    expect(on.pending?.code).toBe('KXQM-TRWA');
    expect(on.pending?.until).toContain(homeSince(pending.expiresAt, { locale: 'en', now: NOW }));
    expect(on.getUpdates).toBeNull();
    const added = ownLinkAccountLines(
      { on: true, state: 'connected', since: NOW.toISOString(), pending: null },
      { carried: false },
    );
    expect(added.pending).toBeNull();
    // A Home box switched off keeps no code, even if an older answer had one.
    expect(
      ownLinkAccountLines({ on: false, state: 'off', since: null, pending }, { carried: true }).pending,
    ).toBeNull();
  });

  it('asks to turn the Link on for updates only when it is off and no Whombat carries the Home box', () => {
    const off = { on: false, state: 'off' as const, since: null };
    expect(ownLinkAccountLines(off, { carried: false }).getUpdates).toBe(w.getUpdates);
    expect(ownLinkAccountLines(off, { carried: true }).getUpdates).toBeNull();
    expect(ownLinkAccountLines(undefined, { carried: false }).getUpdates).toBeNull();
  });
});

describe('invites and frames', () => {
  it('puts the address the device knows in an invite the Home box made without one', () => {
    const entry = entryOf({ ...known, ownLink: true, host: 'linden.whombat.app' });
    const host = homeBoxOwnHost(entry);
    expect(host).toBe('linden.whombat.app');
    const invite = { box: HOME_BOX.key, code: 'qrstuvwxyzABCDEFGHIJKL' };
    expect(inviteWithHost(invite, host)).toEqual({ ...invite, host });
    expect(inviteWithHost({ ...invite, host: 'other.whombat.app' }, host).host).toBe('other.whombat.app');
    expect(inviteWithHost(invite, null)).toEqual(invite);
  });

  it('frames a Home box reached only by its own Link in the Whombat open now, else the person’s first', () => {
    const entry = entryOf({ ...known, ownLink: true, host: 'linden.whombat.app' });
    expect(homeBoxFrame(entry, 'dev_office', ['dev_home', 'dev_office'])).toEqual({
      kind: 'whombat',
      device: 'dev_office',
    });
    expect(homeBoxFrame(entry, null, ['dev_home', 'dev_office'])).toEqual({
      kind: 'whombat',
      device: 'dev_home',
    });
    expect(homeBoxFrame(entryOf(known), 'dev_office', ['dev_office'])).toBeNull();
  });

  it('gives a Home box its own frame when the person has no Whombat, and none when nothing reaches it', () => {
    const entry = entryOf({ ...known, ownLink: true, host: 'linden.whombat.app' });
    expect(homeBoxFrame(entry, null, [])).toEqual({ kind: 'home' });
    expect(homeBoxFrame(entry, 'dev_gone', [])).toEqual({ kind: 'home' });
    expect(homeBoxFrame(entryOf(known), null, [])).toBeNull();
    const rows = manageHomeRows({
      whombats: [],
      own: [{ ...known, ownLink: true, host: 'linden.whombat.app' }],
      app: 'web',
      prefer: null,
    });
    expect(rows[0]).toMatchObject({ box: HOME_BOX.key, opens: true, openIn: null, reach: 'own_link' });
    expect(manageHomeRows({ whombats: [], own: [known], app: 'web', prefer: null })[0]).toMatchObject({
      opens: false,
      openIn: null,
    });
  });
});
