import { FINGERPRINTS, HOME_BOX, KEYS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  FAKE_WORLD_HOME_OTHERS,
  type FakeWorldHome,
  FakeWorldHome as FakeWorldHomeSchema,
  fakeWorldHomeBoxes,
  fakeWorldHomeFind,
  fakeWorldHomeInvites,
  fakeWorldHomeJoins,
  fakeWorldHomeMe,
  fakeWorldHomePeople,
  fakeWorldHomeScenario,
  fakeWorldHomeWayOf,
  fakeWorldJoinCode,
} from './fakeWorld';

const NOW = new Date('2026-12-12T19:42:00+01:00');
const KEY = { seed: 'ab'.repeat(32), key: HOME_BOX.key, fingerprint: HOME_BOX.fingerprint };
const NETWORKS = ['dev_7KQ2M4XD', 'dev_6NBX3QWT'];

/** The account's person, Mara, claimed `fresh` from her browser through her first Whombat. */
function claimedByMara(): FakeWorldHome {
  const fresh = fakeWorldHomeScenario('fresh', { now: NOW, key: KEY, networks: NETWORKS });
  if (!fresh) throw new Error('no Home box');
  const at = NOW.toISOString();
  return FakeWorldHomeSchema.parse({
    ...fresh,
    people: [
      {
        person: 'hp_maraokaforaaaaaa',
        name: 'Mara Okafor',
        role: 'owner',
        since: at,
        from: 'app',
        ways: [
          {
            way: 'hw_marabrowseraaaaa',
            kind: 'browser',
            name: 'Firefox at home',
            key: KEYS.maraBrowser,
            since: at,
            lastSeen: at,
          },
          {
            way: 'hw_marawhombataaaaa',
            kind: 'whombat',
            name: 'Burrow HQ',
            key: KEYS.maraWhombat,
            device: NETWORKS[0],
            jobs: ['backups', 'updates', 'screens', 'agents'],
            since: at,
            lastSeen: at,
          },
        ],
      },
      {
        person: 'hp_inesrahmanaaaaaa',
        name: 'Ines Rahman',
        role: 'admin',
        since: at,
        from: 'other',
        ways: [
          {
            way: 'hw_inesphoneaaaaaaa',
            kind: 'phone',
            name: 'Pixel',
            key: KEYS.inesPhone,
            since: at,
            lastSeen: at,
          },
        ],
      },
      {
        person: 'hp_teolindqvistaaaa',
        name: 'Teo Lindqvist',
        role: 'member',
        since: at,
        from: 'other',
        ways: [
          {
            way: 'hw_teohomewhombataa',
            kind: 'whombat',
            name: 'Teo’s Home Whombat',
            key: KEYS.teoHomeWhombat,
            device: null,
            jobs: ['screens'],
            since: at,
            lastSeen: null,
          },
          {
            way: 'hw_teoofficewhombaa',
            kind: 'whombat',
            name: 'Teo’s Office Whombat',
            key: KEYS.teoOfficeWhombat,
            device: null,
            jobs: [],
            since: at,
            lastSeen: null,
          },
        ],
      },
    ],
  });
}

describe('the fake world’s scenarios', () => {
  it('has no Home box unless a journey asks for one', () => {
    expect(fakeWorldHomeScenario('none', { now: NOW, key: KEY, networks: NETWORKS })).toBeNull();
  });

  it('starts fresh with nobody on it, found on each of the account’s Whombats', () => {
    const fresh = fakeWorldHomeScenario('fresh', { now: NOW, key: KEY, networks: NETWORKS });
    expect(fresh?.people).toEqual([]);
    for (const device of NETWORKS)
      expect(fakeWorldHomeFind(fresh, device)).toEqual([
        expect.objectContaining({ box: fresh?.handle, claimed: false }),
      ]);
    expect(fakeWorldHomeFind(fresh, 'dev_elsewhere')).toEqual([]);
    expect(fakeWorldHomeFind(fresh && { ...fresh, reachable: false }, NETWORKS[0] as string)).toEqual([]);
  });

  it('shares Linden Lane with a Home-only owner and a member with two Whombats', () => {
    const shared = fakeWorldHomeScenario('shared', { now: NOW, key: KEY, networks: NETWORKS });
    if (!shared) throw new Error('no Home box');
    const ines = shared.people.find((p) => p.person === FAKE_WORLD_HOME_OTHERS.ines.person);
    const teo = shared.people.find((p) => p.person === FAKE_WORLD_HOME_OTHERS.teo.person);
    expect(ines).toMatchObject({ role: 'owner' });
    expect(ines?.ways.map((w) => w.kind)).toEqual(['phone']);
    expect(teo?.ways.filter((w) => w.kind === 'whombat')).toHaveLength(2);
    expect(fakeWorldHomeFind(shared, NETWORKS[0] as string)[0]?.claimed).toBe(true);
    // None of the account's Whombats links it yet.
    expect(fakeWorldHomeBoxes(shared, KEYS.maraWhombat, NOW)).toEqual([]);
  });

  it('refuses a record a real Home box couldn’t be in', () => {
    const home = claimedByMara();
    const twoOwners = { ...home, people: home.people.map((p) => ({ ...p, role: 'owner' })) };
    expect(FakeWorldHomeSchema.safeParse(twoOwners).success).toBe(false);
    const [mara, ines] = home.people;
    if (!mara || !ines) throw new Error('people');
    const sharedKey = {
      ...home,
      people: [mara, { ...ines, ways: [{ ...ines.ways[0], key: KEYS.maraBrowser }] }],
    };
    expect(FakeWorldHomeSchema.safeParse(sharedKey).success).toBe(false);
    const strayInvite = {
      ...home,
      invites: [
        {
          invite: 'hi_teoofficeaaaaaaa',
          person: 'hp_somebodyelseaaaa',
          kind: 'app',
          codeHash: '0'.repeat(64),
          made: NOW.toISOString(),
          until: NOW.toISOString(),
        },
      ],
    };
    expect(FakeWorldHomeSchema.safeParse(strayInvite).success).toBe(false);
  });
});

describe('what each one reads', () => {
  const home = claimedByMara();

  it('lets the owner see the others’ ways by kind and date only', () => {
    const people = fakeWorldHomePeople(home, 'hp_maraokaforaaaaaa');
    const teo = people.people.find((p) => p.person === 'hp_teolindqvistaaaa');
    expect(teo?.ways).toHaveLength(2);
    const text = JSON.stringify(teo);
    expect(text).not.toContain(KEYS.teoHomeWhombat);
    expect(text).not.toContain('Office Whombat');
    expect(teo?.ways?.[0]).toEqual({
      way: 'hw_teohomewhombataa',
      kind: 'whombat',
      since: NOW.toISOString(),
      lastSeen: null,
      jobs: ['screens'],
    });
  });

  it('shows a member and an admin names and roles only', () => {
    for (const asker of ['hp_teolindqvistaaaa', 'hp_inesrahmanaaaaaa']) {
      const people = fakeWorldHomePeople(home, asker);
      expect(people.you).toBe(asker);
      expect(people.people.every((p) => p.ways === null)).toBe(true);
      expect(JSON.stringify(people)).not.toContain('Whombat');
    }
    expect(() => fakeWorldHomePeople(home, 'hp_somebodyelseaaaa')).toThrow();
  });

  it('gives a person their own ways in, with the one they came in by', () => {
    const me = fakeWorldHomeMe(home, 'hw_marabrowseraaaaa');
    expect(me).toMatchObject({ person: 'hp_maraokaforaaaaaa', role: 'owner' });
    expect(me.ways.map((w) => [w.name, w.thisOne])).toEqual([
      ['Firefox at home', true],
      ['Burrow HQ', false],
    ]);
    expect(fakeWorldHomeWayOf(home, KEYS.teoOfficeWhombat)?.person.name).toBe('Teo Lindqvist');
    expect(fakeWorldHomeWayOf(home, KEYS.maraBrowser.replace('W', 'w'))).toBeNull();
  });

  it('lets each Whombat see only its own link', () => {
    expect(fakeWorldHomeBoxes(home, KEYS.maraWhombat, NOW)).toEqual([
      expect.objectContaining({
        state: 'linked',
        box: HOME_BOX.key,
        name: 'Linden Lane',
        you: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' },
        jobs: ['backups', 'updates', 'screens', 'agents'],
        link: expect.objectContaining({ state: 'connected' }),
      }),
    ]);
    const teo = fakeWorldHomeBoxes(home, KEYS.teoOfficeWhombat, NOW);
    expect(teo).toEqual([
      expect.objectContaining({ you: expect.objectContaining({ role: 'member' }), jobs: [] }),
    ]);
    expect(JSON.stringify(teo)).not.toContain('Mara');
    expect(fakeWorldHomeBoxes({ ...home, reachable: false }, KEYS.maraWhombat, NOW)[0]).toMatchObject({
      link: { state: 'unreachable' },
    });
    expect(fakeWorldHomeBoxes(null, KEYS.maraWhombat, NOW)).toEqual([]);
  });

  it('lists a join waiting with the code the joiner’s screen shows, and its Whombat as waiting', () => {
    const until = new Date(NOW.getTime() + 10 * 60_000).toISOString();
    const waiting = FakeWorldHomeSchema.parse({
      ...home,
      people: home.people.filter((p) => p.person !== 'hp_teolindqvistaaaa'),
      joins: [
        {
          join: 'hj_teojoinsaaaaaaaa',
          name: 'Teo Lindqvist',
          kind: 'browser',
          key: KEYS.teoBrowser,
          link: KEYS.teoHomeWhombat,
          at: NOW.toISOString(),
          until,
          from: 'other',
        },
      ],
    });
    expect(fakeWorldJoinCode(KEYS.teoBrowser)).toBe(FINGERPRINTS.teoBrowser.split('-').slice(0, 3).join(' '));
    expect(fakeWorldHomeJoins(waiting, NOW)).toEqual([
      expect.objectContaining({ name: 'Teo Lindqvist', kind: 'browser', link: true }),
    ]);
    expect(fakeWorldHomeJoins(waiting, NOW)[0]?.fingerprint).toBe('OVY6U 23KBC 4NJRO');
    expect(fakeWorldHomeBoxes(waiting, KEYS.teoHomeWhombat, NOW)).toEqual([
      { state: 'waiting_approval', box: HOME_BOX.key, fingerprint: HOME_BOX.fingerprint, until },
    ]);
    // After ten minutes nobody waits any more.
    const later = new Date(NOW.getTime() + 11 * 60_000);
    expect(fakeWorldHomeJoins(waiting, later)).toEqual([]);
    expect(fakeWorldHomeBoxes(waiting, KEYS.teoHomeWhombat, later)).toEqual([]);
  });

  it('lists open invites with the name of the person they are for', () => {
    const invited = FakeWorldHomeSchema.parse({
      ...home,
      invites: [
        {
          invite: 'hi_teoofficeaaaaaaa',
          person: 'hp_teolindqvistaaaa',
          kind: 'whombat',
          codeHash: 'f'.repeat(64),
          made: NOW.toISOString(),
          until: new Date(NOW.getTime() + 6 * 86_400_000).toISOString(),
        },
      ],
    });
    expect(fakeWorldHomeInvites(invited, NOW)).toEqual([
      expect.objectContaining({ personName: 'Teo Lindqvist', kind: 'whombat' }),
    ]);
    expect(fakeWorldHomeInvites(invited, new Date(NOW.getTime() + 7 * 86_400_000))).toEqual([]);
  });
});
