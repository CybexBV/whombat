/**
 * People on a Home box, as the apps show them (docs/decisions/home.md): the person themselves with their ways in, who
 * else is there (with each one's ways in only for the owner, by kind and date, never another person's Whombat), who
 * waits to join, and the open invites. What each person may do here follows their role on the Home box, never their
 * role on a Whombat. Pure, so the web and the phone show the same.
 */
import {
  type GivenRole,
  type HomeRole,
  INVITE_DAYS_DEFAULT,
  INVITE_DAYS_MAX,
  type InviteRow,
  type JoinRow,
  LINK_JOBS,
  type LinkJob,
  type OtherWayIn,
  type OwnWayIn,
  type PersonRow,
  roleMay,
  type WayInKind,
  type You,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeSince } from '../homeBox/views';
import { fillWords, homeBoxAppWords } from './words';

export type PeopleViewOptions = HomeViewOptions;

/** A role's name and the line under it (“Admin” · “Sets the home up”). */
export function homeRoleView(role: HomeRole, locale?: string | null): { label: string; line: string } {
  const w = homeBoxAppWords(locale).roles;
  return { label: w[role], line: w[`${role}Line`] };
}

/** A way in's kind, as a word. */
export function wayKindLabel(kind: WayInKind, locale?: string | null): string {
  return homeBoxAppWords(locale).kinds[kind];
}

export interface JobView {
  job: LinkJob;
  label: string;
  line: string;
  on: boolean;
}

/** Every job a link may have, in order, each on or off. */
export function jobsView(jobs: readonly LinkJob[], locale?: string | null): JobView[] {
  const w = homeBoxAppWords(locale).jobs;
  return LINK_JOBS.map((job) => ({ job, label: w[job], line: w[`${job}Line`], on: jobs.includes(job) }));
}

/** The jobs that are on, joined for one line (“Backups, Screens”); null for none. */
export function jobsLine(jobs: readonly LinkJob[], locale?: string | null): string | null {
  const on = jobsView(jobs, locale).filter((j) => j.on);
  return on.length > 0 ? on.map((j) => j.label).join(', ') : null;
}

export interface WayRowView {
  way: string;
  kind: WayInKind;
  kindLabel: string;
  /** What its person called it; null where another person's way shows (only its kind). */
  name: string | null;
  /** “since 9 December · seen 14:32”. */
  line: string;
  /** The way this session came in. */
  thisOne: boolean;
  /** A Whombat's jobs, each on or off; null for a phone, browser or passkey. */
  jobs: JobView[] | null;
  /** The jobs that are on, or that it only carries sessions. */
  jobsLine: string | null;
  /** May be removed here: never the way this session came in by. */
  removable: boolean;
}

function wayLine(
  since: string,
  lastSeen: string | null,
  o: PeopleViewOptions,
  w: ReturnType<typeof homeBoxAppWords>['people'],
): string {
  return [
    fillWords(w.since, { date: homeSince(since, o) }),
    lastSeen ? fillWords(w.seen, { when: homeSince(lastSeen, o) }) : w.neverSeen,
  ].join(' · ');
}

function wayRow(way: OwnWayIn | OtherWayIn, o: PeopleViewOptions, yours: boolean): WayRowView {
  const words = homeBoxAppWords(o.locale);
  const w = words.people;
  const own = 'name' in way ? way : null;
  const thisOne = own?.thisOne ?? false;
  const whombat = way.kind === 'whombat';
  return {
    way: way.way,
    kind: way.kind,
    kindLabel: wayKindLabel(way.kind, o.locale),
    name: own?.name ?? null,
    line: wayLine(way.since, way.lastSeen, o, w),
    thisOne,
    jobs: whombat ? jobsView(way.jobs, o.locale) : null,
    jobsLine: whombat
      ? (jobsLine(way.jobs, o.locale) ?? (yours ? words.jobs.noneYours : words.jobs.none))
      : null,
    removable: !thisOne,
  };
}

export interface YouView {
  person: string;
  name: string;
  role: HomeRole;
  roleLabel: string;
  roleLine: string;
  ways: WayRowView[];
  /** Everyone but the owner may leave: there is always one owner. */
  canLeave: boolean;
}

export function youView(you: You, o: PeopleViewOptions = {}): YouView {
  const role = homeRoleView(you.role, o.locale);
  return {
    person: you.person,
    name: you.name,
    role: you.role,
    roleLabel: role.label,
    roleLine: role.line,
    ways: you.ways.map((way) => wayRow(way, o, true)),
    canLeave: you.role !== 'owner',
  };
}

export interface PersonView {
  person: string;
  name: string;
  role: HomeRole;
  roleLabel: string;
  isYou: boolean;
  /** Their ways in by kind and date: the owner's to see; null for everyone else. */
  ways: WayRowView[] | null;
  /** The owner may give anyone else admin or member, and remove them. */
  canChangeRole: boolean;
  canRemove: boolean;
  /** The role the owner's one button gives (the other one). */
  otherRole: GivenRole | null;
}

/** Everyone on the Home box, the person first, then the owner, admins and members, each by name. */
export function peopleView(
  people: { you: string; people: readonly PersonRow[] },
  yourRole: HomeRole,
  o: PeopleViewOptions = {},
): PersonView[] {
  const rank: Record<HomeRole, number> = { owner: 0, admin: 1, member: 2 };
  const owner = yourRole === 'owner';
  const collator = new Intl.Collator(o.locale ?? undefined, { sensitivity: 'base' });
  return [...people.people]
    .sort(
      (a, b) =>
        Number(b.person === people.you) - Number(a.person === people.you) ||
        rank[a.role] - rank[b.role] ||
        collator.compare(a.name, b.name),
    )
    .map((p) => {
      const isYou = p.person === people.you;
      const decidable = owner && !isYou && p.role !== 'owner';
      return {
        person: p.person,
        name: p.name,
        role: p.role,
        roleLabel: homeRoleView(p.role, o.locale).label,
        isYou,
        ways: owner && p.ways ? p.ways.map((way) => wayRow(way, o, isYou)) : null,
        canChangeRole: decidable,
        canRemove: decidable,
        otherRole: decidable ? (p.role === 'admin' ? 'member' : 'admin') : null,
      };
    });
}

export interface JoinView {
  join: string;
  name: string;
  /** “Browser · until 19:41”. */
  line: string;
  /** “Code OVY6U 23KBC 4NJRO”: what the joiner's screen shows, for the owner to check. */
  code: string;
  /** “Brings a Whombat”, or null. */
  brings: string | null;
}

export function joinsView(joins: readonly JoinRow[], o: PeopleViewOptions = {}): JoinView[] {
  const w = homeBoxAppWords(o.locale).people;
  return joins.map((j) => ({
    join: j.join,
    name: j.name,
    line: fillWords(w.joinLine, { kind: wayKindLabel(j.kind, o.locale), time: homeSince(j.until, o) }),
    code: fillWords(w.joinCode, { code: j.fingerprint }),
    brings: j.link ? w.joinWhombat : null,
  }));
}

export interface InviteView {
  invite: string;
  person: string;
  /** “For Teo Lindqvist · a Whombat · until 18 December”. */
  line: string;
}

export function invitesView(invites: readonly InviteRow[], o: PeopleViewOptions = {}): InviteView[] {
  const w = homeBoxAppWords(o.locale).people;
  return invites.map((i) => ({
    invite: i.invite,
    person: i.person,
    line: fillWords(w.inviteLine, {
      name: i.personName,
      kind: i.kind === 'whombat' ? w.inviteKindWhombat : w.inviteKindApp,
      date: homeSince(i.until, o),
    }),
  }));
}

/** The invite form's choices: who, what kind, and how long (a week unless changed). */
export function inviteChoices(
  people: readonly PersonRow[],
  o: PeopleViewOptions = {},
): {
  people: { person: string; name: string }[];
  kinds: { kind: 'whombat' | 'app'; label: string }[];
  days: { days: number; label: string }[];
  defaultDays: number;
} {
  const w = homeBoxAppWords(o.locale).people;
  const dayChoices = [1, 3, INVITE_DAYS_DEFAULT, INVITE_DAYS_MAX];
  return {
    people: people.map((p) => ({ person: p.person, name: p.name })),
    kinds: [
      { kind: 'app', label: w.inviteKindApp },
      { kind: 'whombat', label: w.inviteKindWhombat },
    ],
    days: dayChoices.map((days) => ({ days, label: w.days(days) })),
    defaultDays: INVITE_DAYS_DEFAULT,
  };
}

/** What a role may do on the People page and in Home's settings. */
export function homePowers(role: HomeRole): {
  /** Set the home up: what it reads, Compare, Bring in, Home Assistant. */
  setUp: boolean;
  /** Decide who comes in: roles, removing, invites, joins, link jobs, the pause, the recovery code, own Link. */
  decide: boolean;
} {
  return { setUp: roleMay(role, 'admin'), decide: role === 'owner' };
}
