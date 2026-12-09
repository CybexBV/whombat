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
import { type HomeViewOptions, homeSince } from '../homeBox/when';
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
  /** The row's title: its name, or its kind where another person's way shows. */
  title: string;
  /** “since 9 December · seen 14:32”. */
  line: string;
  /** The line under the title: the kind first for the person's own ways (“Whombat · since …”), else `line`. */
  meta: string;
  /** The way this session came in. */
  thisOne: boolean;
  /** A Whombat's jobs, each on or off; null for a phone, browser or passkey. */
  jobs: JobView[] | null;
  /** “Does: Backups, Screens”, or that it only carries sessions. */
  jobsLine: string | null;
  /** May be removed here: never the way this session came in by. */
  removable: boolean;
  /**
   * For a passkey: the phones and browsers it signed in, listed under it rather than beside it (they don't count
   * towards the ways a person may have). Empty for every other way.
   */
  devices: WayRowView[];
  /** “Signed in 2 phones or browsers”, for a passkey that did; null otherwise. */
  devicesLine: string | null;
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
  const kindLabel = wayKindLabel(way.kind, o.locale);
  const line = wayLine(way.since, way.lastSeen, o, w);
  const does = whombat ? jobsLine(way.jobs, o.locale) : null;
  return {
    way: way.way,
    kind: way.kind,
    kindLabel,
    name: own?.name ?? null,
    title: own?.name ?? kindLabel,
    line,
    meta: own ? `${kindLabel} · ${line}` : line,
    thisOne,
    jobs: whombat ? jobsView(way.jobs, o.locale) : null,
    jobsLine: whombat
      ? does
        ? fillWords(w.does, { jobs: does })
        : yours
          ? words.jobs.noneYours
          : words.jobs.none
      : null,
    removable: !thisOne,
    devices: [],
    devicesLine: null,
  };
}

/**
 * A person's ways in as rows: each passkey once, with the phones and browsers it signed in under it (`via`); a device
 * whose passkey is gone (removing a passkey keeps its devices) stands on its own.
 */
export function wayRows(
  ways: readonly (OwnWayIn | OtherWayIn)[],
  o: PeopleViewOptions,
  yours: boolean,
): WayRowView[] {
  const passkeys = new Set(ways.filter((w) => w.kind === 'passkey').map((w) => w.way));
  const viaOf = (w: OwnWayIn | OtherWayIn): string | null =>
    'via' in w && w.via && passkeys.has(w.via) ? w.via : null;
  const w = homeBoxAppWords(o.locale).people;
  const top: WayRowView[] = [];
  const under = new Map<string, WayRowView[]>();
  for (const way of ways) {
    const row = wayRow(way, o, yours);
    const via = viaOf(way);
    if (via) under.set(via, [...(under.get(via) ?? []), row]);
    else top.push(row);
  }
  return top.map((row) => {
    const devices = under.get(row.way) ?? [];
    return devices.length > 0
      ? { ...row, devices, devicesLine: w.signedIn(devices.length, { count: devices.length }) }
      : row;
  });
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
    ways: wayRows(you.ways, o, true),
    canLeave: you.role !== 'owner',
  };
}

export interface PersonView {
  person: string;
  name: string;
  role: HomeRole;
  roleLabel: string;
  /** The line under the name: “You · Owner”, for the owner “Admin · seen 12 December”, else the role. */
  line: string;
  isYou: boolean;
  /** Their ways in by kind and date: the owner's to see; null for everyone else. */
  ways: WayRowView[] | null;
  /** The owner may give anyone else admin or member, and remove them. */
  canChangeRole: boolean;
  canRemove: boolean;
  /** The role the owner's one button gives (the other one). */
  otherRole: GivenRole | null;
}

/** When any of a person's ways was last seen, or null. */
function lastSeenOf(ways: readonly (OwnWayIn | OtherWayIn)[] | null): string | null {
  let last: string | null = null;
  for (const way of ways ?? []) if (way.lastSeen && (!last || way.lastSeen > last)) last = way.lastSeen;
  return last;
}

/** Everyone on the Home box: the owner, admins and members, each by name. */
export function peopleView(
  people: { you: string; people: readonly PersonRow[] },
  yourRole: HomeRole,
  o: PeopleViewOptions = {},
): PersonView[] {
  const w = homeBoxAppWords(o.locale).people;
  const rank: Record<HomeRole, number> = { owner: 0, admin: 1, member: 2 };
  const owner = yourRole === 'owner';
  const collator = new Intl.Collator(o.locale ?? undefined, { sensitivity: 'base' });
  return [...people.people]
    .sort((a, b) => rank[a.role] - rank[b.role] || collator.compare(a.name, b.name))
    .map((p) => {
      const isYou = p.person === people.you;
      const decidable = owner && !isYou && p.role !== 'owner';
      const roleLabel = homeRoleView(p.role, o.locale).label;
      const seen = owner && !isYou ? lastSeenOf(p.ways) : null;
      return {
        person: p.person,
        name: p.name,
        role: p.role,
        roleLabel,
        line: isYou
          ? fillWords(w.youRole, { role: roleLabel })
          : seen
            ? fillWords(w.roleSeen, { role: roleLabel, when: homeSince(seen, o) })
            : roleLabel,
        isYou,
        ways: owner && p.ways ? wayRows(p.ways, o, isYou) : null,
        canChangeRole: decidable,
        canRemove: decidable,
        otherRole: decidable ? (p.role === 'admin' ? 'member' : 'admin') : null,
      };
    });
}

export interface JoinView {
  join: string;
  name: string;
  /** “Browser · until 19:41”, and “ · Brings a Whombat” when one came along. */
  line: string;
  /** “Code OVY6U 23KBC 4NJRO”: what the joiner's screen shows, for the owner to check. */
  code: string;
  /** “Code”, the chip's label, and the code alone (“OVY6U 23KBC 4NJRO”). */
  codeLabel: string;
  fingerprint: string;
  /** “Brings a Whombat”, or null. */
  brings: string | null;
}

export function joinsView(joins: readonly JoinRow[], o: PeopleViewOptions = {}): JoinView[] {
  const w = homeBoxAppWords(o.locale).people;
  return joins.map((j) => {
    const brings = j.link ? w.joinWhombat : null;
    const line = fillWords(w.joinLine, { kind: wayKindLabel(j.kind, o.locale), time: homeSince(j.until, o) });
    return {
      join: j.join,
      name: j.name,
      line: brings ? `${line} · ${brings}` : line,
      code: fillWords(w.joinCode, { code: j.fingerprint }),
      codeLabel: w.codeLabel,
      fingerprint: j.fingerprint,
      brings,
    };
  });
}

export interface InviteView {
  invite: string;
  person: string;
  /** “For Teo Lindqvist”. */
  title: string;
  /** “A Whombat · until 18 December”. */
  meta: string;
  /** Both, for a screen reader. */
  line: string;
}

export function invitesView(invites: readonly InviteRow[], o: PeopleViewOptions = {}): InviteView[] {
  const w = homeBoxAppWords(o.locale).people;
  return invites.map((i) => {
    const title = fillWords(w.inviteFor, { name: i.personName });
    const meta = fillWords(w.inviteMeta, {
      kind: i.kind === 'whombat' ? w.inviteKindWhombat : w.inviteKindApp,
      date: homeSince(i.until, o),
    });
    return { invite: i.invite, person: i.person, title, meta, line: `${title} · ${meta}` };
  });
}

/**
 * The invite form's choices: who (everyone on the Home box, the owner too as “Mara Okafor (you)”, in People's order),
 * what kind, and how long (1 to 14 days, a week unless changed). `defaultPerson` is the first who isn't the asker.
 */
export function inviteChoices(
  people: readonly PersonRow[],
  o: PeopleViewOptions & { you?: string | null } = {},
): {
  people: { person: string; name: string }[];
  defaultPerson: string | null;
  kinds: { kind: 'whombat' | 'app'; label: string }[];
  days: { days: number; label: string }[];
  defaultDays: number;
} {
  const w = homeBoxAppWords(o.locale).people;
  const rank: Record<HomeRole, number> = { owner: 0, admin: 1, member: 2 };
  const collator = new Intl.Collator(o.locale ?? undefined, { sensitivity: 'base' });
  const ordered = [...people].sort((a, b) => rank[a.role] - rank[b.role] || collator.compare(a.name, b.name));
  const dayChoices = Array.from({ length: INVITE_DAYS_MAX }, (_, i) => i + 1);
  return {
    people: ordered.map((p) => ({
      person: p.person,
      name: p.person === o.you ? fillWords(w.makeForYou, { name: p.name }) : p.name,
    })),
    defaultPerson: (ordered.find((p) => p.person !== o.you) ?? ordered[0])?.person ?? null,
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
