/**
 * The people a Home box knows, kept on the Home box alone: who they are, what they may do, and the ways each of them
 * gets in. Nobody else keeps this list: not a Whombat, not Whombat's cloud.
 *
 * A person has one role (owner, admin, member) and up to `HOME_WAYS_MAX` ways in: a linked Whombat, the phone app on
 * a phone, the web app in a browser, or a passkey. A phone's or a browser's way in is that app's own key, which opens
 * the sealed app session (`app-session.ts`); a passkey lets the person add a new phone or browser by themselves; a
 * linked Whombat carries the person's sealed sessions and does the jobs the owner allows it (`LinkJob`). Each link is
 * one person's, never everyone's on that Whombat.
 *
 * There is one owner: the person who claimed the Home box by its letters (or got it back with its recovery code). The
 * owner says who joins, gives roles, makes invites, removes people and their ways in, and sets each link's jobs. An
 * admin also sets the home up (what Home reads, Compare, Bring in). A member uses the home.
 *
 * What one person sees of another is their name, role and, for owners, their ways in by kind and date: never another
 * person's Whombat, its key, its address or its name (`OtherWayIn`).
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import { PeerIdString } from '../pairing.js';
import { OwnLinkHost } from './tunnel.js';

const boxId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z2-7]{16}$`));

/** The Home box's own id for a person: random, kept for the life of the person on that Home box. */
export const PersonId = boxId('hp');
export type PersonId = z.infer<typeof PersonId>;
/** The Home box's own id for one way in. */
export const WayInId = boxId('hw');
export type WayInId = z.infer<typeof WayInId>;
export const InviteId = boxId('hi');
export type InviteId = z.infer<typeof InviteId>;
/** A join that waits for the owner's yes. */
export const JoinId = boxId('hj');
export type JoinId = z.infer<typeof JoinId>;

export const HOME_PEOPLE_MAX = 32;
export const HOME_WAYS_MAX = 16;
/** At most this many phones and browsers one person's passkeys let in (2.5), besides their `HOME_WAYS_MAX` ways in. */
export const HOME_PASSKEY_DEVICES_MAX = 32;
export const HOME_INVITES_MAX = 16;
/** Joins waiting for the owner's yes at once; a new one past it is `full`. */
export const HOME_JOINS_WAITING_MAX = 4;

/* Roles ---------------------------------------------------------------------------------------------------------- */

export const HomeRole = z.enum(['owner', 'admin', 'member']);
export type HomeRole = z.infer<typeof HomeRole>;
/** A role given to someone else: there is one owner, and handing the home over is not part of major 2. */
export const GivenRole = z.enum(['admin', 'member']);
export type GivenRole = z.infer<typeof GivenRole>;

const RANK: Record<HomeRole, number> = { member: 0, admin: 1, owner: 2 };

/** Whether `role` may do what needs `need`: an owner may do all an admin may, an admin all a member may. */
export function roleMay(role: HomeRole, need: HomeRole): boolean {
  return RANK[role] >= RANK[need];
}

/* Ways in -------------------------------------------------------------------------------------------------------- */

/**
 * `whombat`: a linked Whombat, by its key. `phone`: the phone app, by its key. `browser`: the web app, by its key; a
 * browser reaches the Home box only through a Whombat or the Home box's own Link. `passkey`: a passkey, by its
 * credential, to add a phone or browser.
 */
export const WayInKind = z.enum(['whombat', 'phone', 'browser', 'passkey']);
export type WayInKind = z.infer<typeof WayInKind>;

/**
 * What a linked Whombat may do for its person, each on only when the owner allows it. Carrying the person's sealed
 * sessions, the Home box asking it the time and telling the owner of a waiting join need no job. Home Assistant is no
 * job: the Home box reads it itself (`homeAssistant.set`), so a home without a Whombat works the same.
 *
 * - `backups`: keep the Home box's sealed backups, unread (`backup.*`).
 * - `updates`: fetch Home's signed updates, unread (`update.*`).
 * - `screens`: show Home widgets on that Whombat's screens (`widget`, as a locked screen).
 * - `agents`: let that Whombat's assistant read Home for its person, with no more than the person's role.
 */
export const LinkJob = z.enum(['backups', 'updates', 'screens', 'agents']);
export type LinkJob = z.infer<typeof LinkJob>;
export const LINK_JOBS = LinkJob.options;
/** The jobs the owner's own first Whombat starts with; every other link starts with none. */
export const CLAIM_JOBS: readonly LinkJob[] = LINK_JOBS;

export const LinkJobs = z
  .array(LinkJob)
  .max(LINK_JOBS.length)
  .refine((jobs) => new Set(jobs).size === jobs.length, 'each job once');

/** One of the person's own ways in, as they see it: its name and key are theirs to see. */
export const OwnWayIn = z.discriminatedUnion('kind', [
  z.object({
    way: WayInId,
    kind: z.enum(['whombat', 'phone', 'browser']),
    /** What the person called it (“Office Whombat”, “Noor’s iPhone”). */
    name: Name,
    key: PeerIdString,
    since: Timestamp,
    lastSeen: Timestamp.nullable(),
    /** A Whombat's jobs; empty for a phone or browser. */
    jobs: LinkJobs,
    /** The way this session came in. */
    thisOne: z.boolean(),
    /** From 2.5: the passkey that let this phone or browser in; it doesn't count towards `HOME_WAYS_MAX`. */
    via: WayInId.optional(),
  }),
  z.object({
    way: WayInId,
    kind: z.literal('passkey'),
    name: Name,
    since: Timestamp,
    lastSeen: Timestamp.nullable(),
    jobs: z.array(LinkJob).max(0),
    thisOne: z.boolean(),
    /** From 2.5: your passkey of Whombat's (its RP ID); absent for a passkey made for this Home box alone. */
    rpId: z.enum(['app.whombat.com', 'whombat.app']).optional(),
  }),
]);
export type OwnWayIn = z.infer<typeof OwnWayIn>;

/** Another person's way in, as the owner sees it to remove it or set its jobs: its kind and dates, never its name. */
export const OtherWayIn = z.object({
  way: WayInId,
  kind: WayInKind,
  since: Timestamp,
  lastSeen: Timestamp.nullable(),
  jobs: LinkJobs,
  /** From 2.5: the passkey that let this phone or browser in. */
  via: WayInId.optional(),
});
export type OtherWayIn = z.infer<typeof OtherWayIn>;

/** The person this session is, with all their ways in. */
export const You = z.object({
  person: PersonId,
  name: Name,
  role: HomeRole,
  since: Timestamp,
  /** From 2.5 also the phones and browsers a passkey let in, beyond `HOME_WAYS_MAX` (an older app hears at most that). */
  ways: z
    .array(OwnWayIn)
    .min(1)
    .max(HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX),
});
export type You = z.infer<typeof You>;

/** Someone on the Home box, as another person sees them. `ways` only for the owner, null for everyone else. */
export const PersonRow = z.object({
  person: PersonId,
  name: Name,
  role: HomeRole,
  since: Timestamp,
  ways: z
    .array(OtherWayIn)
    .max(HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX)
    .nullable(),
});
export type PersonRow = z.infer<typeof PersonRow>;

/* Invites -------------------------------------------------------------------------------------------------------- */

/**
 * An invite's secret: 16 random bytes, unpadded base64url. The Home box keeps only its SHA-256, takes it once, and
 * forgets it at `until`.
 */
export const InviteCode = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export type InviteCode = z.infer<typeof InviteCode>;

/** How long an invite lasts, in days; the owner picks, a week unless they change it. */
export const INVITE_DAYS_MAX = 14;
export const INVITE_DAYS_DEFAULT = 7;

/**
 * What the owner hands over: the Home box's key and the code, so the new way in talks only to that Home box, and its own
 * address when its own Link has one (`host`), so the invite works from anywhere: an app or a Whombat away from home
 * opens the invite straight at that address. As a link it is `https://app.whombat.com/home/join#<box>.<code>`, with
 * `.<host>` after the code when there is one: the part after `#` never reaches a server.
 */
export const HomeInvite = z.object({ box: PeerIdString, code: InviteCode, host: OwnLinkHost.optional() });
export type HomeInvite = z.infer<typeof HomeInvite>;

export const HOME_INVITE_LINK_BASE = 'https://app.whombat.com/home/join';

export function homeInviteLink(invite: HomeInvite): string {
  const { box, code, host } = HomeInvite.parse(invite);
  return `${HOME_INVITE_LINK_BASE}#${box}.${code}${host ? `.${host}` : ''}`;
}

/**
 * An invite link as pasted or opened (the address or just the part after `#`), or null. The key and the code hold no
 * dot, so whatever follows the code's dot is the Home box's own address.
 */
export function readHomeInviteLink(text: string): HomeInvite | null {
  const trimmed = text.trim();
  const fragment = trimmed.startsWith(HOME_INVITE_LINK_BASE)
    ? trimmed.slice(HOME_INVITE_LINK_BASE.length).replace(/^#/, '')
    : trimmed;
  const [box, code, ...rest] = fragment.split('.');
  if (box === undefined || code === undefined) return null;
  const host = rest.join('.').toLowerCase();
  const parsed = HomeInvite.safeParse({ box, code, ...(host && { host }) });
  return parsed.success ? parsed.data : null;
}

/**
 * An invite as the owner sees it in People. An invite is for a person already on the Home box, to add a way in from
 * anywhere. `whombat`: the joining app names a Whombat as a new link (their Whombat at the office); `app`: a new phone or
 * browser only. A new person's first way in is made at home, by the letters.
 */
export const InviteRow = z.object({
  invite: InviteId,
  person: PersonId,
  personName: Name,
  kind: z.enum(['whombat', 'app']),
  made: Timestamp,
  until: Timestamp,
});
export type InviteRow = z.infer<typeof InviteRow>;

/* Joins waiting for the owner ------------------------------------------------------------------------------------ */

/** Someone who proved the letters and waits for the owner's yes. */
export const JoinRow = z.object({
  join: JoinId,
  /** The name they gave, the app they joined with, and whether a Whombat of theirs comes along as a link. */
  name: Name,
  kind: z.enum(['phone', 'browser']),
  link: z.boolean(),
  /** The app's key's fingerprint, short, so the owner can check it against the joiner's screen. */
  fingerprint: z.string().regex(/^[A-Z2-7]{5}(?: [A-Z2-7]{5}){2}$/),
  at: Timestamp,
  until: Timestamp,
});
export type JoinRow = z.infer<typeof JoinRow>;

/** How long a join waits for the owner's yes. */
export const JOIN_WAIT_SECONDS = 600;
