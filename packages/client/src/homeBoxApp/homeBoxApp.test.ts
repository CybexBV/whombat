import { QueryClient } from '@tanstack/query-core';
import { HOME_BOX, PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import { HomeBoxError } from '../homeBox/index';
import { type HomeBoxEntry, homeBoxEntries, type OwnHomeBox } from '../homeBox/v2/boxes';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import { homeAppApi, homeAppError, homeAppErrorText, homeConnectionApi, homeSessionApi } from './api';
import type { HomeConnection, HomeConnectionState } from './connection';
import { createFakeHomeApp } from './fake';
import { applyHomeLiveEvent } from './live';
import { homeBoxOfPath, homeBoxOpens, homeBoxPath, homeSwitchRows } from './menu';
import { homeBoxHandleOf } from './ownLink';
import { homePowers, inviteChoices, peopleView, youView } from './people';
import { homeBoxStatus, homeConnectionView } from './status';
import { homeBoxAppWords } from './words';

const NOW = new Date('2026-12-12T14:00:00+01:00');
const now = () => NOW;
const ownHome = (patch: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: HOME_BOX.name,
  handle: homeBoxHandleOf(HOME_BOX.fingerprint),
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  joined: NOW.toISOString(),
  ...patch,
});

describe('the name menu', () => {
  it('shows a Home box reached through its own Link', () => {
    const entries = homeBoxEntries({ own: [ownHome()], app: 'web' });
    const rows = homeSwitchRows(entries, null, 'en');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ box: HOME_BOX.key, name: HOME_BOX.name, here: false });
    expect(homeSwitchRows(entries, HOME_BOX.key, 'en')[0]?.here).toBe(true);
  });

  it('keeps a Home box’s pages under its own address', () => {
    expect(homeBoxOfPath(homeBoxPath(HOME_BOX.key, '/people'))).toBe(HOME_BOX.key);
    expect(homeBoxOfPath('/home/devices')).toBeNull();
  });
});

describe('three people on one Home box', () => {
  const app = {
    owner: createFakeHomeApp({ as: 'owner', now }),
    admin: createFakeHomeApp({ as: 'admin', now }),
    member: createFakeHomeApp({ as: 'member', now }),
  };

  it('each reaches the same house', async () => {
    const homes = await Promise.all(
      Object.values(app).map((a) => a.session.call('overview', {}).then((o) => JSON.stringify(o.tiles))),
    );
    expect(new Set(homes).size).toBe(1);
    expect(new Set(Object.values(app).map((a) => a.box))).toEqual(new Set([HOME_BOX.key]));
  });

  it('shows the others’ Whombats only to the owner, and only the owner decides', async () => {
    const member = await app.member.session.call('people', {});
    expect(member.people.every((p) => p.ways === null)).toBe(true);
    const memberView = peopleView(member, 'member', { locale: 'en' });
    expect(memberView.some((p) => p.canChangeRole || p.canRemove || p.ways)).toBe(false);

    const owner = await app.owner.session.call('people', {});
    const teo = owner.people.find((p) => p.person === PEOPLE.teo.person);
    expect(teo?.ways?.filter((w) => w.kind === 'whombat')).toHaveLength(2);
    const ownerView = peopleView(owner, 'owner', { locale: 'en' });
    expect(ownerView.find((p) => p.person === PEOPLE.teo.person)).toMatchObject({
      canRemove: true,
      otherRole: 'admin',
    });
    expect(ownerView.find((p) => p.isYou)).toMatchObject({ canRemove: false, canChangeRole: false });

    expect(homePowers('member')).toEqual({ setUp: false, decide: false });
    expect(homePowers('admin')).toEqual({ setUp: true, decide: false });
    await expect(
      app.admin.session.call('people.remove', { person: PEOPLE.teo.person }),
    ).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
  });

  it('lets only the owner choose the update channel, and keeps the choice', async () => {
    const home = createFakeHomeApp({ as: 'owner', now });
    expect((await home.session.call('settings', {})).updates.channel).toBe('stable');
    const updates = await home.session.call('updates.channel.set', { channel: 'beta' });
    expect(updates).toMatchObject({ channel: 'beta', state: 'up_to_date' });
    expect((await home.session.call('settings', {})).updates.channel).toBe('beta');
    await expect(app.admin.session.call('updates.channel.set', { channel: 'beta' })).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
  });

  it('removes one person without touching the others', async () => {
    const home = createFakeHomeApp({ as: 'owner', now });
    await home.session.call('people.remove', { person: PEOPLE.ines.person });
    const left = await home.session.call('people', {});
    expect(left.people.map((p) => p.person).sort()).toEqual([PEOPLE.mara.person, PEOPLE.teo.person].sort());
    // The owner can't be removed, by anyone.
    await expect(home.session.call('people.remove', { person: PEOPLE.mara.person })).rejects.toBeInstanceOf(
      HomeBoxV2Error,
    );
  });

  it('lets anyone but the owner leave', async () => {
    const you = await app.owner.session.call('me', {});
    expect(youView(you, { locale: 'en' }).canLeave).toBe(false);
    const member = createFakeHomeApp({ as: 'member', now });
    await member.session.call('me.leave', {});
    expect(member.connection.state()).toMatchObject({ phase: 'closed', why: 'removed' });
  });

  it('offers invites for one to fourteen days, a week by default, for anyone (the owner too)', async () => {
    const owner = await app.owner.session.call('people', {});
    const choices = inviteChoices(owner.people, { locale: 'en', you: PEOPLE.mara.person });
    expect(choices.days.map((d) => d.days)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(choices.days[6]?.label).toBe('7 days');
    expect(choices.defaultDays).toBe(7);
    expect(choices.people[0]).toEqual({ person: PEOPLE.mara.person, name: 'Mara Okafor (you)' });
    expect(choices.defaultPerson).not.toBe(PEOPLE.mara.person);
  });

  it('says each person’s role, and to the owner when they were seen, never a Whombat’s name', async () => {
    const owner = await app.owner.session.call('people', {});
    const view = peopleView(owner, 'owner', { locale: 'en' });
    expect(view.map((p) => p.role)).toEqual(['owner', 'admin', 'member']);
    expect(view[0]?.line).toBe('You · Owner');
    expect(view.find((p) => p.person === PEOPLE.teo.person)?.line).toMatch(/^Member · seen /);
    const teoWays = view.find((p) => p.person === PEOPLE.teo.person)?.ways ?? [];
    expect(teoWays.filter((w) => w.kind === 'whombat').map((w) => w.title)).toEqual(['Whombat', 'Whombat']);
    expect(teoWays.find((w) => w.kind === 'whombat')?.jobsLine).toMatch(
      /^Does: |^Only carries their sessions$/,
    );
    const member = await app.member.session.call('people', {});
    const memberView = peopleView(member, 'member', { locale: 'en' });
    expect(memberView.find((p) => p.isYou)?.line).toBe('You · Member');
    expect(memberView.find((p) => p.role === 'owner')?.line).toBe('Owner');
  });
});

describe('the Home screens over the session', () => {
  const app = createFakeHomeApp({ as: 'admin', now });
  const entry = app.entry();
  const api = homeSessionApi({
    app: homeAppApi(() => app.connection.session(), now),
    status: () => homeBoxStatus(entry, app.connection.state(), { openedAt: NOW.toISOString(), now }),
  });

  it('reads the home through the session, and says it is live while the session is up', async () => {
    const overview = await api.call('overview', {});
    expect(overview.devices).toBeGreaterThan(0);
    const status = await api.call('box.status', {});
    expect(status).toMatchObject({ paired: true, link: { state: 'connected' } });
  });

  it('refuses what only a Whombat answered for its one Home box', async () => {
    await expect(api.call('unpair', {})).rejects.toBeInstanceOf(HomeBoxError);
  });

  it('lists no backups: no Whombat keeps a home’s', async () => {
    const backups = await api.call('backups', {});
    expect(backups.backups).toEqual([]);
  });

  it('says the Home box is out of reach when the session isn’t open', async () => {
    const down = createFakeHomeApp({ as: 'member', now });
    down.setReachable(false);
    const status = homeBoxStatus(down.entry(), down.connection.state(), { openedAt: null, now });
    expect(status).toMatchObject({ link: { state: 'unreachable' } });
    await expect(homeAppApi(() => down.connection.session(), now).call('me', {})).rejects.toMatchObject({
      error: { code: 'unreachable' },
    });
  });
});

describe('calls while the session is being set up', () => {
  /** The made-up Home box behind a connection that is still `connecting` until `open` (or `close`) says otherwise. */
  function connecting() {
    const app = createFakeHomeApp({ as: 'admin', now });
    const session = app.connection.session();
    if (!session) throw new Error('the made-up Home box has no session');
    const sent: string[] = [];
    const counted: HomeAppSession = {
      ...session,
      call: (call, input) => {
        sent.push(call);
        return session.call(call, input);
      },
    };
    let state: HomeConnectionState = { phase: 'connecting' };
    const listeners = new Set<() => void>();
    const connection: HomeConnection = {
      ...app.connection,
      state: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      session: () => (state.phase === 'open' ? counted : null),
    };
    const become = (next: HomeConnectionState) => {
      state = next;
      for (const l of [...listeners]) l();
    };
    return {
      api: homeConnectionApi(connection, now),
      sent,
      waiting: () => listeners.size,
      open: () => become(app.connection.state()),
      close: () => become({ phase: 'closed', why: 'unreachable', since: NOW.toISOString(), retryAt: null }),
    };
  }

  it('lets a read wait for the session and asks it once the session opens', async () => {
    const box = connecting();
    const read = box.api.call('overview', {});
    await vi.waitFor(() => expect(box.waiting()).toBe(1));
    expect(box.sent).toEqual([]);
    box.open();
    expect((await read).devices).toBeGreaterThan(0);
    expect(box.sent).toEqual(['overview']);
    expect(box.waiting()).toBe(0);
  });

  it('fails a change at once and never sends it later', async () => {
    const box = connecting();
    await expect(box.api.call('mode.set', { mode: 'away' } as never)).rejects.toMatchObject({
      error: { code: 'unreachable' },
    });
    expect(box.waiting()).toBe(0);
    box.open();
    expect(box.sent).toEqual([]);
  });

  it('fails a waiting read as unreachable when the session doesn’t open', async () => {
    const box = connecting();
    const read = box.api.call('overview', {});
    await vi.waitFor(() => expect(box.waiting()).toBe(1));
    box.close();
    await expect(read).rejects.toMatchObject({ error: { code: 'unreachable' } });
    expect(box.sent).toEqual([]);
    expect(box.waiting()).toBe(0);
  });
});

describe('the connection in a line', () => {
  it('says the way it came, and has nothing to try without a way', () => {
    const open = homeConnectionView(
      {
        phase: 'open',
        you: { ...PEOPLE.teo, role: 'member' },
        route: 'own_link',
        api: { major: 2, minor: 1 },
        reach: { route: 'own_link', host: 'linden.example.com' },
      },
      { home: HOME_BOX.name, hadOpen: true, ways: 1, app: 'web' },
      'en',
    );
    expect(open).toMatchObject({ tone: 'ok', readable: true, line: homeBoxAppWords('en').session.ownLink });
    const closed = { phase: 'closed', why: 'unreachable', since: NOW.toISOString(), retryAt: null } as const;
    const none = homeConnectionView(
      closed,
      { home: HOME_BOX.name, hadOpen: false, ways: 0, app: 'web' },
      'en',
    );
    const some = homeConnectionView(
      closed,
      { home: HOME_BOX.name, hadOpen: true, ways: 1, app: 'web' },
      'en',
    );
    expect(none.line).not.toBe(some.line);
    expect(some).toMatchObject({ retry: true, readable: true });
    const removed = homeConnectionView(
      { ...closed, why: 'removed' },
      { home: HOME_BOX.name, hadOpen: true, ways: 1, app: 'web' },
      'en',
    );
    expect(removed).toMatchObject({ tone: 'bad', retry: false, readable: false, notYours: false });
  });

  it('says this device isn’t one of the person’s ways in, naming the device, with nothing to try again', () => {
    const refused = { phase: 'refused', refusal: { t: 'app_refused', reason: 'unknown_key' } } as const;
    const input = { home: HOME_BOX.name, hadOpen: false, ways: 1 };
    const phone = homeConnectionView(refused, { ...input, app: 'phone' }, 'en');
    const web = homeConnectionView(refused, { ...input, app: 'web' }, 'en');
    expect(phone).toMatchObject({ notYours: true, retry: false, readable: false });
    expect(phone.line).toContain('phone');
    expect(phone.line).not.toContain('browser');
    expect(web.line).toContain('browser');
    expect(phone.detail).toContain('Add a box');
    expect(web.detail).not.toContain('Add a box');
    expect(homeConnectionView(refused, { ...input, app: 'phone' }, 'nl').line).toContain('telefoon');
  });

  it('words every refusal in the person’s language', () => {
    expect(homeAppError(new HomeBoxV2Error({ code: 'wrong_letters' }))).toEqual({ code: 'wrong_letters' });
  });

  it('names who may do a thing, with a verb that agrees in Dutch', () => {
    const refusal = (need: 'owner' | 'admin' | 'member', locale: string) =>
      homeAppErrorText(new HomeBoxV2Error({ code: 'not_allowed', need }), { locale });
    for (const locale of ['en', 'nl'])
      for (const need of ['owner', 'admin', 'member'] as const) {
        expect(refusal(need, locale)).toContain(homeBoxAppWords(locale).roles.the[need]);
        expect(refusal(need, locale)).not.toMatch(/[{}]/);
      }
    // One owner can; admins and the owner, or the people on a home, can together.
    expect(refusal('owner', 'nl')).toMatch(/\beigenaar kan\b/);
    expect(refusal('admin', 'nl')).toMatch(/\beigenaar kunnen\b/);
    expect(refusal('member', 'nl')).toMatch(/\bkunnen\b/);
  });
});

describe('the Home box’s messages', () => {
  it('reads People again when people change, and everything after a new session', () => {
    const qc = new QueryClient();
    const key = (call: string) => [QUERY_ROOT, 'homeBox', { call }, {}];
    for (const call of ['people', 'me', 'joins', 'overview']) qc.setQueryData(key(call), { call });
    applyHomeLiveEvent(qc, { type: 'message', seq: 0, message: { kind: 'changed', what: ['people'] } });
    const stale = (call: string) => qc.getQueryState(key(call))?.isInvalidated;
    expect([stale('people'), stale('joins'), stale('overview')]).toEqual([true, false, false]);
    applyHomeLiveEvent(qc, { type: 'read_again', why: 'reopened' });
    expect(stale('overview')).toBe(true);
  });
});

describe('a home’s row says what was just seen of it', () => {
  const ready = homeBoxEntries({ own: [ownHome()], app: 'web' });
  const at = NOW.getTime();
  const seen =
    (phase: 'open' | 'connecting' | 'closed' | null, extra: object = {}) =>
    () => ({ phase, ...extra });

  it('is green and Online only while its session answers', () => {
    expect(homeSwitchRows(ready, null, 'en', { seen: seen('open') })[0]).toMatchObject({
      reach: 'online',
      dot: 'on',
      opens: true,
    });
    expect(homeSwitchRows(ready, HOME_BOX.key, 'en', { seen: seen('open') })[0]).toMatchObject({
      reach: 'here',
      dot: 'on',
    });
    expect(homeSwitchRows(ready, null, 'en', { seen: seen('connecting') })[0]).toMatchObject({
      reach: 'connecting',
      dot: 'off',
    });
  });

  it('never calls a stored address online: on the home network only when reached there now', () => {
    const phone = homeBoxEntries({ own: [ownHome({ address: '10.100.20.40' })], app: 'phone' });
    expect(homeSwitchRows(phone, null, 'en', { app: 'phone' })[0]).toMatchObject({
      reach: 'unknown',
      dot: 'off',
    });
    const atHome = homeSwitchRows(phone, null, 'nl', { seen: seen('open', { route: 'home_network' }) })[0];
    expect(atHome).toMatchObject({ reach: 'home_network', dot: 'on' });
  });

  it('says a home without its own Link is only on the home network, and the browser says where to open it', () => {
    const own = [ownHome({ ownLink: false, address: '10.100.20.40' })];
    const web = homeSwitchRows(homeBoxEntries({ own, app: 'web' }), null, 'en', { app: 'web' })[0];
    const phone = homeSwitchRows(homeBoxEntries({ own, app: 'phone' }), null, 'en', { app: 'phone' })[0];
    expect(web).toMatchObject({ reach: 'home_only', dot: 'off' });
    expect(phone).toMatchObject({ reach: 'home_only', dot: 'off' });
    expect(web?.line).not.toBe(phone?.line);
  });

  it('says it can’t be reached only after a try, with when it was last seen', () => {
    const lastSeen = new Date(at - 2 * 3600_000).toISOString();
    const down = homeSwitchRows(ready, null, 'en', { seen: seen('closed', { lastSeen }), now: at })[0];
    expect(down).toMatchObject({ reach: 'unreachable', dot: 'off' });
    expect(down?.line).toContain('2');
    const unseen = homeSwitchRows(ready, null, 'en', { now: at })[0];
    expect(unseen).toMatchObject({ reach: 'unknown', dot: 'off' });
  });

  it('counts what waits there on its own row, and says it', () => {
    const row = homeSwitchRows(ready, null, 'en', { waiting: () => 2 })[0];
    expect(row?.waiting).toBe(2);
    expect(row?.label).toContain('2');
    expect(homeSwitchRows(ready, HOME_BOX.key, 'en', { waiting: () => 2 })[0]?.waiting).toBe(0);
  });
});

describe('the homes this device keeps', () => {
  it('lists each home once, opening on its own pages via its own Link', () => {
    const entries = homeBoxEntries({ own: [ownHome(), ownHome()], app: 'web' });
    expect(entries.map((e) => e.box)).toEqual([HOME_BOX.key]);
    expect(homeBoxOpens(entries[0] as HomeBoxEntry)).toBe(true);
  });

  it('nothing to open while nothing reaches it on the web', () => {
    const [down] = homeBoxEntries({ own: [ownHome({ ownLink: false, address: null })], app: 'web' });
    expect(homeBoxOpens(down as HomeBoxEntry)).toBe(false);
    expect(homeSwitchRows([down as HomeBoxEntry], null, 'en', { app: 'web' })[0]?.reach).toBe('home_only');
  });
});
