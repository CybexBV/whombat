/**
 * A Whombat Home box in the managed fake world (`VITE_WHOMBAT_FAKE=1`: development and the browser journeys,
 * docs/decisions/home.md). The fake world's Whombats answer their own Home calls from this record, and the Home box
 * itself runs in the page and speaks Home API 2 as a real one does (the secure channel, the letters' proof, the sealed
 * session through a Whombat's tunnel), so the journeys run the apps' own code from the name menu to People.
 *
 * This file is what the parts share: the record the fake world keeps (in `localStorage` under
 * `FAKE_WORLD_HOME_STORAGE_KEY`, so a reload keeps who joined), the scenarios a journey starts from, what each person
 * and each Whombat may read of it, and the controls a journey drives it with (`FakeWorldHomeControls`, on
 * `window.__WHOMBAT_FAKE__.homeBox`). The reads follow Home API 2's own rules and come out as its own shapes, so the
 * fake can't show someone more than a real Home box would: nobody sees another person's Whombats.
 */
import {
  AssistantChoice,
  AssistantChoiceRevision,
  Boxes,
  BoxHandle,
  Fingerprint,
  type GivenRole,
  HOME_INVITES_MAX,
  HOME_JOINS_WAITING_MAX,
  HOME_PASSKEY_DEVICES_MAX,
  HOME_PEOPLE_MAX,
  HOME_WAYS_MAX,
  HomeRole,
  InviteId,
  InviteRow,
  JoinFindOutput,
  JoinId,
  JoinRow,
  type LinkedBox,
  LinkJobs,
  type Migration,
  Name,
  PairLetters,
  PeerIdString,
  People,
  PersonId,
  type PersonRow,
  Timestamp,
  WayInId,
  You,
} from '@whombat/home-api/v2';
import { z } from 'zod';
import {
  FAKE_MIGRATION_SCENARIOS,
  type FakeMigrationScenario,
  FakeMigrationSnapshot,
} from '../homeBox/fakeMigration';
import { joinCodeOf } from './join';

export { FAKE_MIGRATION_SCENARIOS, type FakeMigrationScenario } from '../homeBox/fakeMigration';

/** Where the fake world keeps its Home box, beside its own record (`whombat:fake-world`). */
export const FAKE_WORLD_HOME_STORAGE_KEY = 'whombat:fake-world:homebox';

/**
 * What a journey starts from. `none`: no Home box (the default, so every other journey keeps its world). `fresh`: a
 * Home box nobody claimed, on the home network of every Whombat the account has: the first to prove its letters owns
 * it. `shared`: Linden Lane, owned by Ines from her phone only (a Home-only person) with Teo as a member through two
 * Whombats of his and a browser, on the same home network: the account's person joins it and waits for Ines's yes.
 * `new`: as `fresh`, on a home nobody has set up yet (its rooms only: no device, routine or scene), for a household's
 * first use without Home Assistant.
 */
export const FakeWorldHomeScenario = z.enum(['none', 'fresh', 'shared', 'new']);
export type FakeWorldHomeScenario = z.infer<typeof FakeWorldHomeScenario>;

/** The home's name in every scenario, as the mockups have it. */
export const FAKE_WORLD_HOME_NAME = 'Linden Lane';
/** The letters its screen shows first; they change after each wrong try, as a real Home box's do. */
export const FAKE_WORLD_HOME_LETTERS = 'KXQMTR';
/** Its address on the home network, from the range fixtures use. */
export const FAKE_WORLD_HOME_ADDRESS = '10.100.20.40';
/**
 * Its own address while its own Link is on (`wss://<host>/<channel>`): the fake world answers this host in the page,
 * so a browser opens the Home box straight there, as it does a real one.
 */
export const FAKE_WORLD_HOME_HOST = 'linden-lane.whombat.app';

/**
 * One way in as the fake Home box keeps it: what Home API 2's `OwnWayIn` shows its person, and `device`, the fake
 * world's own device id when the way is one of the world's Whombats (null for a made-up person's). `from` says whether
 * it came from the app under test or from a control (`otherJoins`), so the controls can act for the others only.
 */
const WaySince = { way: WayInId, name: Name, since: Timestamp, lastSeen: Timestamp.nullable() };
export const FakeWorldWay = z.discriminatedUnion('kind', [
  z.object({
    ...WaySince,
    kind: z.literal('whombat'),
    key: PeerIdString,
    device: z.string().min(1).max(64).nullable(),
    jobs: LinkJobs,
  }),
  z.object({
    ...WaySince,
    kind: z.enum(['phone', 'browser']),
    key: PeerIdString,
    /** The passkey that let it in (2.5): listed under it, outside the 16 ways in. */
    via: WayInId.optional(),
  }),
  z.object({
    ...WaySince,
    kind: z.literal('passkey'),
    credential: z.string().regex(/^[A-Za-z0-9_-]{1,1364}$/),
    /** Your passkey of Whombat's (2.5): its RP ID. */
    rpId: z.enum(['app.whombat.com', 'whombat.app']).optional(),
  }),
]);
export type FakeWorldWay = z.infer<typeof FakeWorldWay>;

export const FakeWorldPerson = z.object({
  person: PersonId,
  name: Name,
  role: HomeRole,
  since: Timestamp,
  ways: z
    .array(FakeWorldWay)
    .min(1)
    .max(HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX),
  from: z.enum(['app', 'other']),
});
export type FakeWorldPerson = z.infer<typeof FakeWorldPerson>;

/** Someone who proved the letters and waits for the owner's yes, with the key they joined with. */
export const FakeWorldJoin = z.object({
  join: JoinId,
  name: Name,
  kind: z.enum(['phone', 'browser']),
  key: PeerIdString,
  /** The Whombat they named as their link, by its key; null when none came along. */
  link: PeerIdString.nullable(),
  at: Timestamp,
  until: Timestamp,
  from: z.enum(['app', 'other']),
});
export type FakeWorldJoin = z.infer<typeof FakeWorldJoin>;

/** An open invite; the fake keeps the code's SHA-256 only, as a real Home box does. */
export const FakeWorldInvite = z.object({
  invite: InviteId,
  person: PersonId,
  kind: z.enum(['whombat', 'app']),
  codeHash: z.string().regex(/^[0-9a-f]{64}$/),
  made: Timestamp,
  until: Timestamp,
});
export type FakeWorldInvite = z.infer<typeof FakeWorldInvite>;

/** The fake world's Home box, as it keeps it between loads. No people: nobody claimed it yet. */
export const FakeWorldHome = z
  .object({
    v: z.literal(1),
    /** Its key's seed (32 bytes, hex), so it keeps its key across reloads; `key` and `fingerprint` come from it. */
    seed: z.string().regex(/^[0-9a-f]{64}$/),
    key: PeerIdString,
    fingerprint: Fingerprint,
    handle: BoxHandle,
    address: z.ipv4(),
    name: Name,
    letters: PairLetters,
    /** Wrong tries in a row; the letters wait after five, as a real Home box's do. */
    tries: z.number().int().min(0).max(1000),
    /** The fake world's Whombats (device ids) whose home network it is on; `join.find` there finds it. */
    networks: z.array(z.string().min(1).max(64)).max(32),
    /** Whether any Whombat reaches it now (`reachable` in the controls). */
    reachable: z.boolean(),
    /** Its own Link is on: it answers at `FAKE_WORLD_HOME_HOST`, and its invites name that address. */
    ownLink: z.boolean().optional(),
    backupLate: z.boolean().optional(),
    /**
     * Nobody has set the home up yet: its rooms only, and what the person adds in this page (scenario `new`). The page
     * keeps what they add, a reload starts the home empty again.
     */
    newHome: z.literal(true).optional(),
    people: z.array(FakeWorldPerson).max(HOME_PEOPLE_MAX),
    /** Private to this made-up Home box. Never returned by the people or box summaries. */
    assistants: z
      .object({
        made: z.number().int().nonnegative(),
        entries: z
          .array(
            z.tuple([PersonId, z.object({ revision: AssistantChoiceRevision, choice: AssistantChoice })]),
          )
          .max(HOME_PEOPLE_MAX),
      })
      .optional(),
    joins: z.array(FakeWorldJoin).max(HOME_JOINS_WAITING_MAX),
    invites: z.array(FakeWorldInvite).max(HOME_INVITES_MAX),
    since: Timestamp,
    /**
     * The move from Home Assistant (Home API 2.4) as the Home box keeps it, so a reload keeps it; or the scenario it
     * starts from on the next load. Absent: not started.
     */
    migration: z
      .union([
        FakeMigrationSnapshot,
        z.object({ v: z.literal(1), scenario: z.enum(FAKE_MIGRATION_SCENARIOS) }),
      ])
      .optional(),
  })
  .superRefine((home, ctx) => {
    const owners = home.people.filter((p) => p.role === 'owner').length;
    if (home.people.length > 0 && owners !== 1)
      ctx.addIssue({ code: 'custom', path: ['people'], message: 'one owner once anyone is on it' });
    const ways = home.people.flatMap((p) => p.ways.map((w) => w.way));
    if (new Set(ways).size !== ways.length)
      ctx.addIssue({ code: 'custom', path: ['people'], message: 'each way in once' });
    const keys = home.people.flatMap((p) => p.ways.flatMap((w) => ('key' in w ? [w.key] : [])));
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({ code: 'custom', path: ['people'], message: 'a key is one person’s way in, once' });
    const people = new Set(home.people.map((p) => p.person));
    if (people.size !== home.people.length)
      ctx.addIssue({ code: 'custom', path: ['people'], message: 'each person once' });
    if (home.invites.some((i) => !people.has(i.person)))
      ctx.addIssue({ code: 'custom', path: ['invites'], message: 'an invite is for someone on it' });
  });
export type FakeWorldHome = z.infer<typeof FakeWorldHome>;

/** What the fake world gives a new Home box: its key, made from a seed it keeps. */
export interface FakeWorldHomeKey {
  seed: string;
  key: string;
  fingerprint: string;
}

/** The made-up people of `shared`, with keys from Home API 2's examples (`@whombat/home-api/v2/examples`). */
export const FAKE_WORLD_HOME_OTHERS = {
  ines: { person: 'hp_inesrahmanaaaaaa', name: 'Ines Rahman' },
  teo: { person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' },
} as const;

const OTHER_KEYS = {
  inesPhone: '12D3KooWAWgatSRuFFmE4zGbaR6Vn3JSPG3HMgh4pf5zAxpwe4oG',
  teoHomeWhombat: '12D3KooWAbi3ckEUDr2dZHpxMMxToHUjAaok27KbiGd1cD48C8LT',
  teoOfficeWhombat: '12D3KooWL4jErXWJbtEJbdTyoaTzWVJKXQqns3QBH5QTczcrH1ci',
  teoBrowser: '12D3KooWAeCaWeGnieqcrRQevNQPAJmvscyuU13TZcKQ7BhuDuX9',
} as const;

/** The handle a Home box announces: the first eight characters of its fingerprint, lower case. */
export function fakeWorldHomeHandle(fingerprint: string): string {
  return fingerprint.replace(/-/g, '').slice(0, 8).toLowerCase();
}

/**
 * A scenario's Home box, or null for `none`. `networks` are the fake world's Whombats whose home network it is on (the
 * account's, so Add a box finds it through any of them).
 */
export function fakeWorldHomeScenario(
  scenario: FakeWorldHomeScenario,
  input: {
    now: Date;
    key: FakeWorldHomeKey;
    networks: readonly string[];
    /** Where the move from Home Assistant starts; not started without it. */
    migration?: FakeMigrationScenario;
    backupLate?: boolean;
  },
): FakeWorldHome | null {
  if (scenario === 'none') return null;
  const at = (daysAgo: number) => new Date(input.now.getTime() - daysAgo * 86_400_000).toISOString();
  const base = {
    v: 1 as const,
    seed: input.key.seed,
    key: input.key.key,
    fingerprint: input.key.fingerprint,
    handle: fakeWorldHomeHandle(input.key.fingerprint),
    address: FAKE_WORLD_HOME_ADDRESS,
    name: FAKE_WORLD_HOME_NAME,
    letters: FAKE_WORLD_HOME_LETTERS,
    tries: 0,
    networks: [...input.networks],
    reachable: true,
    joins: [],
    invites: [],
    since: at(3),
    ...(input.backupLate && { backupLate: true }),
    ...(input.migration && input.migration !== 'not_started'
      ? { migration: { v: 1 as const, scenario: input.migration } }
      : {}),
  };
  if (scenario === 'fresh') return FakeWorldHome.parse({ ...base, people: [] });
  if (scenario === 'new') return FakeWorldHome.parse({ ...base, people: [], newHome: true });
  const { ines, teo } = FAKE_WORLD_HOME_OTHERS;
  return FakeWorldHome.parse({
    ...base,
    // Ines turned its own Link on, so it answers away from home.
    ownLink: true,
    people: [
      {
        ...ines,
        role: 'owner',
        since: at(3),
        from: 'other',
        ways: [
          {
            way: 'hw_inesphoneaaaaaaa',
            kind: 'phone',
            name: 'Ines’s phone',
            key: OTHER_KEYS.inesPhone,
            since: at(3),
            lastSeen: at(0),
          },
        ],
      },
      {
        ...teo,
        role: 'member',
        since: at(2),
        from: 'other',
        ways: [
          {
            way: 'hw_teohomewhombataa',
            kind: 'whombat',
            name: 'Home Whombat',
            key: OTHER_KEYS.teoHomeWhombat,
            device: null,
            jobs: ['screens'],
            since: at(2),
            lastSeen: at(0),
          },
          {
            way: 'hw_teoofficewhombaa',
            kind: 'whombat',
            name: 'Office Whombat',
            key: OTHER_KEYS.teoOfficeWhombat,
            device: null,
            jobs: [],
            since: at(1),
            lastSeen: at(0),
          },
          {
            way: 'hw_teobrowseraaaaaa',
            kind: 'browser',
            name: 'Firefox at the office',
            key: OTHER_KEYS.teoBrowser,
            since: at(2),
            lastSeen: at(0),
          },
        ],
      },
    ],
  });
}

/* What each side may read ------------------------------------------------------------------------------------------ */

/** The person a key is a way in of, with that way; null when the key is nobody's here. */
export function fakeWorldHomeWayOf(
  home: FakeWorldHome,
  key: string,
): { person: FakeWorldPerson; way: FakeWorldWay } | null {
  for (const person of home.people) {
    const way = person.ways.find((w) => 'key' in w && w.key === key);
    if (way) return { person, way };
  }
  return null;
}

/** Home API 2's `me` for the person whose way this session came in by. */
export function fakeWorldHomeMe(home: FakeWorldHome, way: string): You {
  const person = home.people.find((p) => p.ways.some((w) => w.way === way));
  if (!person) throw new Error('no such way in');
  return You.parse({
    person: person.person,
    name: person.name,
    role: person.role,
    since: person.since,
    ways: person.ways.map((w) =>
      w.kind === 'passkey'
        ? {
            way: w.way,
            kind: w.kind,
            name: w.name,
            since: w.since,
            lastSeen: w.lastSeen,
            jobs: [],
            thisOne: false,
            ...(w.rpId && { rpId: w.rpId }),
          }
        : {
            way: w.way,
            kind: w.kind,
            name: w.name,
            key: w.key,
            since: w.since,
            lastSeen: w.lastSeen,
            jobs: w.kind === 'whombat' ? w.jobs : [],
            thisOne: w.way === way,
            ...(w.kind !== 'whombat' && w.via && { via: w.via }),
          },
    ),
  });
}

/**
 * Home API 2's `people` as `asker` sees it: everyone's name and role, and only for the owner each other person's ways
 * in by kind and date, never a name, key or device (`OtherWayIn`).
 */
export function fakeWorldHomePeople(home: FakeWorldHome, asker: string): z.infer<typeof People> {
  const you = home.people.find((p) => p.person === asker);
  if (!you) throw new Error('not on this Home box');
  const owner = you.role === 'owner';
  return People.parse({
    you: you.person,
    people: home.people.map(
      (p): PersonRow => ({
        person: p.person,
        name: p.name,
        role: p.role,
        since: p.since,
        ways: owner
          ? p.ways.map((w) => ({
              way: w.way,
              kind: w.kind,
              since: w.since,
              lastSeen: w.lastSeen,
              jobs: w.kind === 'whombat' ? w.jobs : [],
              ...((w.kind === 'phone' || w.kind === 'browser') && w.via && { via: w.via }),
            }))
          : null,
      }),
    ),
  });
}

/** The joins waiting, as the owner sees them: the joiner's name, kind and short code, and whether a Whombat comes. */
export function fakeWorldHomeJoins(home: FakeWorldHome, now: Date): JoinRow[] {
  return home.joins
    .filter((j) => Date.parse(j.until) > now.getTime())
    .map((j) =>
      JoinRow.parse({
        join: j.join,
        name: j.name,
        kind: j.kind,
        link: j.link !== null,
        fingerprint: fakeWorldJoinCode(j.key),
        at: j.at,
        until: j.until,
      }),
    );
}

/** The open invites, as the owner sees them. */
export function fakeWorldHomeInvites(home: FakeWorldHome, now: Date): InviteRow[] {
  return home.invites
    .filter((i) => Date.parse(i.until) > now.getTime())
    .map((i) =>
      InviteRow.parse({
        invite: i.invite,
        person: i.person,
        personName: home.people.find((p) => p.person === i.person)?.name,
        kind: i.kind,
        made: i.made,
        until: i.until,
      }),
    );
}

/**
 * What one of the fake world's Whombats answers to `boxes`, by its key: the link it is as one person's way in, or the
 * join of that person's app that named it and waits. Never anyone else's: a Whombat sees only its own link.
 */
export function fakeWorldHomeBoxes(home: FakeWorldHome | null, whombat: string, now: Date): LinkedBox[] {
  if (!home) return [];
  const boxes: LinkedBox[] = [];
  const found = fakeWorldHomeWayOf(home, whombat);
  if (found && found.way.kind === 'whombat') {
    boxes.push({
      state: 'linked',
      box: home.key,
      fingerprint: home.fingerprint,
      name: home.name,
      version: '0.2.0',
      api: { major: 2, minor: 0 },
      link: {
        state: home.reachable ? 'connected' : 'unreachable',
        since: found.way.lastSeen ?? found.way.since,
      },
      you: { person: found.person.person, name: found.person.name, role: found.person.role },
      jobs: found.way.jobs,
      since: found.way.since,
    });
  } else {
    const join = home.joins.find((j) => j.link === whombat && Date.parse(j.until) > now.getTime());
    if (join)
      boxes.push({
        state: 'waiting_approval',
        box: home.key,
        fingerprint: home.fingerprint,
        until: join.until,
      });
  }
  return Boxes.parse({ boxes }).boxes;
}

/** What one of the fake world's Whombats answers to `join.find`: the Home box, when it is on that Whombat's network. */
export function fakeWorldHomeFind(
  home: FakeWorldHome | null,
  device: string,
): z.infer<typeof JoinFindOutput>['waiting'] {
  if (!home?.reachable || !home.networks.includes(device)) return [];
  return JoinFindOutput.parse({
    waiting: [
      { box: home.handle, address: home.address, since: home.since, claimed: home.people.length > 0 },
    ],
  }).waiting;
}

/** The code a joiner's screen shows and the owner checks: the first three groups of the key's fingerprint. */
export function fakeWorldJoinCode(key: string): string {
  return joinCodeOf({ peerId: key });
}

/* What a journey drives ------------------------------------------------------------------------------------------- */

/** The fake Home box as a journey checks it: who is on it, with what ways and roles, and who waits. */
export interface FakeWorldHomeSummary {
  name: string;
  letters: string;
  claimed: boolean;
  reachable: boolean;
  people: { name: string; role: HomeRole; ways: { kind: FakeWorldWay['kind']; device: string | null }[] }[];
  joins: { name: string; kind: 'phone' | 'browser'; code: string; from: 'app' | 'other' }[];
  invites: number;
}

/** `window.__WHOMBAT_FAKE__.homeBox`: how a browser journey sets up and drives the fake world's Home box. */
export interface FakeWorldHomeControls {
  /**
   * Puts a scenario in place from the next load (`none` takes the Home box away); the journey reloads after it. With
   * `migration`, the move from Home Assistant starts there (`FAKE_MIGRATION_SCENARIOS`).
   */
  scenario(
    name: FakeWorldHomeScenario,
    options?: { migration?: FakeMigrationScenario; backupLate?: boolean },
  ): void;
  /** The Home box now, or null when there is none. */
  state(): FakeWorldHomeSummary | null;
  /** The six letters its screen shows now (new after each wrong try), or null when there is none. */
  letters(): string | null;
  /**
   * Someone else proves the letters from their own phone or browser and waits for the owner's yes, as `Sanne Visser`
   * does in the mockups. Returns the code their screen shows, which People shows the owner.
   */
  otherJoins(input: { name: string; kind: 'phone' | 'browser' }): Promise<string>;
  /** The owner answers the join waiting from the app under test, from their own phone: yes with a role, or no. */
  ownerAnswers(answer: GivenRole | 'no'): void;
  /**
   * A phone or browser of the person an invite is for opens its link (`/home/join#…`, as People shows it), proves the
   * invite from a key of its own and joins as theirs, as the Home app does. Returns whether the Home box let it in.
   */
  inviteJoins(input: { link: string; kind: 'phone' | 'browser'; device: string }): Promise<boolean>;
  /**
   * Someone on the Home box from their phone (added there with `role` when they aren't yet, as joining at home does)
   * invites a way in for themselves from away, as People does. Returns the invite link (`/home/join#…`) the journey
   * opens; it names the Home box's own address once its own Link is on.
   */
  invite(input: { name: string; role: GivenRole }): Promise<string>;
  /** Takes the Home box out of every Whombat's reach (false) or back (true). */
  reachable(on: boolean): void;
  /** Shadow's good days go on by `n` at once, so a journey reaches “ready to take over” without waiting a week. */
  goodDays(n: number): void;
  /** Where the move from Home Assistant stands, as the owner hears it (`migration`), or null without a Home box. */
  migration(): Migration | null;
}

/** The six letters' state and who is on it, for a journey's checks (`FakeWorldHomeControls.state`). */
export function fakeWorldHomeSummary(home: FakeWorldHome, now: Date): FakeWorldHomeSummary {
  return {
    name: home.name,
    letters: home.letters,
    claimed: home.people.length > 0,
    reachable: home.reachable,
    people: home.people.map((p) => ({
      name: p.name,
      role: p.role,
      ways: p.ways.map((w) => ({ kind: w.kind, device: w.kind === 'whombat' ? w.device : null })),
    })),
    joins: home.joins
      .filter((j) => Date.parse(j.until) > now.getTime())
      .map((j) => ({ name: j.name, kind: j.kind, code: fakeWorldJoinCode(j.key), from: j.from })),
    invites: home.invites.filter((i) => Date.parse(i.until) > now.getTime()).length,
  };
}
