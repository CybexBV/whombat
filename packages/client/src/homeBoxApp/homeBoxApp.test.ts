import { QueryClient } from '@tanstack/query-core';
import { LinkedBox } from '@whombat/home-api/v2';
import { CALL_EXAMPLES, HOME_BOX, PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import { HomeBoxError } from '../homeBox/index';
import { homeBoxEntries, type WhombatLinks } from '../homeBox/v2/boxes';
import { HomeBoxV2Error, type WhombatHomeApi } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import { homeAppApi, homeAppError, homeSessionApi } from './api';
import { createFakeHomeApp, fakeWhombatHomeCall } from './fake';
import { applyHomeLiveEvent } from './live';
import { homeBoxOfPath, homeBoxPath, homeSwitchRows, manageHomeRows, removeManageHome } from './menu';
import { homeBoxHandleOf } from './ownLink';
import { homePowers, inviteChoices, peopleView, youView } from './people';
import { homeBoxStatus, homeConnectionView } from './status';

const NOW = new Date('2026-12-12T14:00:00+01:00');
const now = () => NOW;
const linked = LinkedBox.parse(CALL_EXAMPLES.boxes.output.boxes[0]) as LinkedBox & { state: 'linked' };
const as = (person: (typeof PEOPLE)[keyof typeof PEOPLE], role: 'owner' | 'admin' | 'member'): LinkedBox => ({
  ...linked,
  you: { ...person, role },
});

describe('the name menu', () => {
  it('shows the Home box once, through the open Whombat when it reaches it', () => {
    const teo: WhombatLinks[] = [
      { device: 'dev_home', name: 'Teo at home', online: true, boxes: [as(PEOPLE.teo, 'member')] },
      { device: 'dev_office', name: 'Office', online: true, boxes: [as(PEOPLE.teo, 'member')] },
    ];
    const entries = homeBoxEntries({ whombats: teo, own: [], app: 'web' });
    const rows = homeSwitchRows(entries, null, 'en', 'dev_office');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ box: HOME_BOX.key, name: HOME_BOX.name, via: 'dev_office', here: false });
    expect(rows[0]?.line).toContain('Office');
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
  const backupsApi: WhombatHomeApi = {
    call: vi.fn(async (call, input) => {
      const out = fakeWhombatHomeCall(app, call, input as Record<string, unknown>, { now });
      if (!out.ok) throw new HomeBoxV2Error(out.error);
      return out.output as never;
    }),
  };
  const api = homeSessionApi({
    app: homeAppApi(() => app.connection.session(), now),
    status: () => homeBoxStatus(entry, app.connection.state(), { openedAt: NOW.toISOString(), now }),
    backups: () => ({ api: backupsApi, box: app.box }),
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

  it('asks the Whombat that keeps the backups for them', async () => {
    const backups = await api.call('backups', {});
    expect(backups.backups.length).toBeGreaterThan(0);
    expect(backupsApi.call).toHaveBeenCalledWith('backups', expect.anything());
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

describe('the connection in a line', () => {
  it('names the Whombat it goes through, and has nothing to try without a way', () => {
    const open = homeConnectionView(
      {
        phase: 'open',
        you: { ...PEOPLE.teo, role: 'member' },
        route: 'whombat',
        api: { major: 2, minor: 1 },
        reach: { route: 'whombat', device: 'd' },
      },
      { home: HOME_BOX.name, viaName: () => 'Office', hadOpen: true, ways: 1, app: 'web' },
      'en',
    );
    expect(open).toMatchObject({ tone: 'ok', readable: true });
    expect(open.line).toContain('Office');
    const closed = { phase: 'closed', why: 'unreachable', since: NOW.toISOString(), retryAt: null } as const;
    const none = homeConnectionView(
      closed,
      { home: HOME_BOX.name, viaName: () => null, hadOpen: false, ways: 0, app: 'web' },
      'en',
    );
    const some = homeConnectionView(
      closed,
      { home: HOME_BOX.name, viaName: () => null, hadOpen: true, ways: 1, app: 'web' },
      'en',
    );
    expect(none.line).not.toBe(some.line);
    expect(some).toMatchObject({ retry: true, readable: true });
    const removed = homeConnectionView(
      { ...closed, why: 'removed' },
      { home: HOME_BOX.name, viaName: () => null, hadOpen: true, ways: 1, app: 'web' },
      'en',
    );
    expect(removed).toMatchObject({ tone: 'bad', retry: false, readable: false, notYours: false });
  });

  it('says this device isn’t one of the person’s ways in, naming the device, with nothing to try again', () => {
    const refused = { phase: 'refused', refusal: { t: 'app_refused', reason: 'unknown_key' } } as const;
    const input = { home: HOME_BOX.name, viaName: () => null, hadOpen: false, ways: 1 };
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

describe('a home’s row says how it is reached', () => {
  const ready = homeBoxEntries({
    whombats: [{ device: 'dev_home', name: 'Burrow HQ', online: true, boxes: [as(PEOPLE.mara, 'owner')] }],
    own: [],
    app: 'web',
  });

  it('names the Whombat it goes through, with a green dot', () => {
    expect(homeSwitchRows(ready, null, 'en')[0]).toMatchObject({
      reach: 'whombat',
      dot: 'on',
      opens: true,
      line: 'Through Burrow HQ',
    });
    expect(homeSwitchRows(ready, HOME_BOX.key, 'en')[0]).toMatchObject({ reach: 'here', dot: 'on' });
  });

  it('says the phone reaches it on the home network first', () => {
    const entry = ready[0];
    if (!entry) throw new Error('no entry');
    const phone = [
      {
        ...entry,
        reach: [
          { route: 'home_network' as const, address: '10.100.20.40', handle: 'nhzrp4zb' },
          ...entry.reach,
        ],
      },
    ];
    expect(homeSwitchRows(phone, null, 'en')[0]).toMatchObject({
      reach: 'home_network',
      line: 'On your home network',
    });
    expect(homeSwitchRows(phone, null, 'nl')[0]?.line).toBe('Op je thuisnetwerk');
  });

  it('greys the dot when nothing reaches it, and has none while a join waits', () => {
    const down = homeBoxEntries({
      whombats: [
        {
          device: 'dev_home',
          name: 'Burrow HQ',
          online: true,
          boxes: [
            {
              ...as(PEOPLE.mara, 'owner'),
              link: { state: 'unreachable', since: NOW.toISOString() },
            } as LinkedBox,
          ],
        },
      ],
      own: [],
      app: 'web',
    });
    expect(homeSwitchRows(down, null, 'en')[0]).toMatchObject({
      reach: 'unreachable',
      dot: 'off',
      opens: true,
    });
    const waiting = homeBoxEntries({
      whombats: [
        {
          device: 'dev_home',
          name: 'Burrow HQ',
          online: true,
          boxes: [
            {
              state: 'waiting_approval',
              box: linked.box,
              fingerprint: linked.fingerprint,
              until: new Date(NOW.getTime() + 600_000).toISOString(),
            },
          ],
        },
      ],
      own: [],
      app: 'web',
    });
    expect(homeSwitchRows(waiting, null, 'en')[0]).toMatchObject({
      reach: 'waiting',
      dot: null,
      opens: false,
    });
  });
});

describe('Manage your Whombats lists the homes', () => {
  const whombats: WhombatLinks[] = [
    { device: 'dev_home', name: 'Burrow HQ', online: true, boxes: [as(PEOPLE.mara, 'owner')] },
    { device: 'dev_office', name: 'Office', online: true, boxes: [as(PEOPLE.mara, 'owner')] },
    { device: 'dev_shed', name: 'Shed', online: false, boxes: null },
  ];

  it('each home once, opening on its own pages, a Whombat that carries it only its way in', () => {
    const rows = manageHomeRows({ whombats, own: [], app: 'web', prefer: 'dev_office', locale: 'en' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ box: HOME_BOX.key, opens: true, openIn: null, reach: 'whombat' });
  });

  it('nothing to open while the join waits, or while nothing reaches it on the web', () => {
    const waiting = manageHomeRows({
      whombats: [
        {
          device: 'dev_home',
          name: 'Burrow HQ',
          online: true,
          boxes: [
            {
              state: 'waiting_approval',
              box: linked.box,
              fingerprint: linked.fingerprint,
              until: new Date(NOW.getTime() + 600_000).toISOString(),
            },
          ],
        },
      ],
      own: [],
      app: 'web',
      prefer: null,
    });
    expect(waiting[0]).toMatchObject({ reach: 'waiting', opens: false, openIn: null });
    const down = manageHomeRows({
      whombats: [
        {
          device: 'dev_home',
          name: 'Burrow HQ',
          online: true,
          boxes: [
            {
              ...as(PEOPLE.mara, 'owner'),
              link: { state: 'unreachable', since: NOW.toISOString() },
            } as LinkedBox,
          ],
        },
      ],
      own: [],
      app: 'web',
      prefer: null,
    });
    expect(down[0]).toMatchObject({ reach: 'unreachable', opens: false, openIn: null });
  });

  it('Remove unlinks it on each Whombat that carries it and forgets this device’s copy, saying which couldn’t', async () => {
    const own = [
      {
        box: HOME_BOX.key,
        fingerprint: HOME_BOX.fingerprint,
        name: HOME_BOX.name,
        handle: homeBoxHandleOf(HOME_BOX.fingerprint),
        address: null,
        ownLink: false,
        joined: NOW.toISOString(),
      },
    ];
    const [row] = manageHomeRows({ whombats, own, app: 'web', prefer: null });
    expect(row?.kept).toBe(true);
    expect(row?.linkedBy.map((w) => w.device)).toEqual(['dev_home', 'dev_office']);
    if (!row) return;

    const forget = vi.fn();
    const unlink = vi.fn(async (device: string) => device === 'dev_home');
    expect(await removeManageHome(row, { unlink, forget })).toEqual(['Office']);
    expect(unlink).toHaveBeenCalledWith('dev_home', HOME_BOX.key);
    expect(forget).toHaveBeenCalledWith(HOME_BOX.key);

    // A Whombat that throws counts as not done; one this device never kept isn't forgotten.
    const away = vi.fn(async () => {
      throw new Error('closed');
    });
    const forgetNone = vi.fn();
    expect(await removeManageHome({ ...row, kept: false }, { unlink: away, forget: forgetNone })).toEqual([
      'Burrow HQ',
      'Office',
    ]);
    expect(forgetNone).not.toHaveBeenCalled();
  });
});
