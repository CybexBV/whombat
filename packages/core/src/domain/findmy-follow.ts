/**
 * Following one person in Find My (docs/decisions/findmy-follow.md): the box keeps Find My open on the Mac with that
 * person chosen and looks at it every few seconds, so whoever watches sees Find My's own map move as Find My moves it.
 * Nothing here is a live position: Find My decides when it has a new one, and every picture and row carries the time it
 * was read and how old Find My said the location was.
 *
 * A person starts it and it ends by itself: after five minutes unless they ask for more, once nobody looks, and the
 * moment someone uses the Mac. What it shows lives in the box's memory while it runs, and is never an arrival, a place
 * on a timeline or anything a watch or an automation sees.
 */
import { z } from 'zod';
import { Timestamp } from './common.js';
import { FindMySeen } from './findmy-seen.js';
import { FindMyPersonId, HostFindMyProblem } from './hosts-findmy.js';
import { HOST_SCREEN_IMAGE_MAX } from './hosts-screen.js';

/** One press of Follow (or Keep following) follows this long (ms). */
export const FIND_MY_FOLLOW_MS = 5 * 60_000;

/** The longest it goes on in one go, however often someone asks for more (ms). */
export const FIND_MY_FOLLOW_MAX_MS = 30 * 60_000;

/** An app that hasn't asked for this long isn't looking any more (ms). */
export const FIND_MY_FOLLOW_LEASE_MS = 30_000;

/** The apps ask for the state this often while someone looks (ms): the box's memory, not the Mac. */
export const FIND_MY_FOLLOW_POLL_MS = 2500;

/** Without a look at Find My for this long, what is shown is old and says so (ms). */
export const FIND_MY_FOLLOW_STALE_MS = 20_000;

/** Who looks: one id per open view, made up by the app. */
export const FindMyViewerId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/**
 * Why following ended. `stopped`: the person stopped it; `left`: nobody looked any more; `time`: its time was up;
 * `switched`: another view follows someone else now; `in_use`: someone started using the Mac; `locked`: the Mac is
 * locked and Follow is only for an unlocked one, or it locked meanwhile; `covered`: another app came in front of Find My;
 * `gone`: Find My has no location for them; `off`: Follow was switched off or the connection changed; `resting`: Whombat
 * unlocked this Mac for following a few times in a short while (`again`: when it does so again); `closing`: Whombat
 * restarts; `failed`: the Mac's own reason, in `problem`.
 */
export const FIND_MY_FOLLOW_ENDS = [
  'stopped',
  'left',
  'time',
  'switched',
  'in_use',
  'locked',
  'covered',
  'gone',
  'off',
  'resting',
  'closing',
  'failed',
] as const;
export type FindMyFollowEnd = (typeof FIND_MY_FOLLOW_ENDS)[number];

/** Find My's row of the person followed, read at `at`. */
export const HostFindMyFollowRow = z.object({
  place: z.string().max(300).nullable(),
  address: z.string().max(300).nullable(),
  when: z.string().max(100).nullable(),
  seen: FindMySeen.nullable(),
  at: Timestamp,
});
export type HostFindMyFollowRow = z.infer<typeof HostFindMyFollowRow>;

/**
 * Following as one view sees it (`hosts.findMyFollow`, `hosts.findMyFollowing`, `hosts.findMyUnfollow`): `none` for a view
 * that follows nobody (the box may have restarted), `opening` until the first look, `following`, and `ended` with why.
 */
export const HostFindMyFollow = z.object({
  server: z.string().min(1).max(200),
  /** The box's clock when it answered: every time here counts from it, whatever the phone's own clock says. */
  asOf: Timestamp,
  state: z.enum(['none', 'opening', 'following', 'ended']),
  person: z.object({ id: FindMyPersonId, name: z.string().min(1).max(200) }).nullable(),
  startedAt: Timestamp.nullable(),
  /** When it ends by itself, and whether asking again still gives more time. */
  until: Timestamp.nullable(),
  more: z.boolean(),
  row: HostFindMyFollowRow.nullable(),
  /** Find My's map: `n` counts the pictures that differ, `at` is the last look that showed this one. */
  map: z.object({ n: z.number().int().positive(), at: Timestamp }).nullable(),
  /**
   * What Find My had that was newer than before (another place or street, or a younger age), since it began: how often,
   * when last and about how many seconds apart. Looking again and finding the same is not in it.
   */
  news: z.object({
    count: z.number().int().nonnegative(),
    at: Timestamp.nullable(),
    everyS: z.number().nonnegative().nullable(),
  }),
  end: z
    .object({
      code: z.enum(FIND_MY_FOLLOW_ENDS).catch('failed'),
      at: Timestamp,
      problem: HostFindMyProblem.nullable(),
      again: Timestamp.nullable(),
    })
    .nullable(),
});
export type HostFindMyFollow = z.infer<typeof HostFindMyFollow>;

/** `hosts.findMyFollow`'s body: whom to follow, for which view. Asking again for the same person gives more time. */
export const HostFindMyFollowBody = z.strictObject({ person: FindMyPersonId, viewer: FindMyViewerId });
export type HostFindMyFollowBody = z.infer<typeof HostFindMyFollowBody>;

/** `hosts.findMyFollowing`'s query: which view asks (it still looks, so following goes on). */
export const HostFindMyFollowingQuery = z.object({ viewer: FindMyViewerId });
export type HostFindMyFollowingQuery = z.infer<typeof HostFindMyFollowingQuery>;

/** `hosts.findMyUnfollow`'s body: which view stops looking. */
export const HostFindMyUnfollowBody = z.strictObject({ viewer: FindMyViewerId });
export type HostFindMyUnfollowBody = z.infer<typeof HostFindMyUnfollowBody>;

/** `hosts.findMyFollowMap`'s query: which view asks, and the picture it read about (the answer is that one or a newer). */
export const HostFindMyFollowMapQuery = z.object({
  viewer: FindMyViewerId,
  n: z.coerce.number().int().positive(),
});
export type HostFindMyFollowMapQuery = z.infer<typeof HostFindMyFollowMapQuery>;

/** `hosts.findMyFollowMap`: Find My's map as the Mac last showed it for the person followed. */
export const HostFindMyFollowMap = z.object({
  server: z.string().min(1).max(200),
  person: FindMyPersonId,
  n: z.number().int().positive(),
  imageB64: z.string().max(HOST_SCREEN_IMAGE_MAX),
  format: z.enum(['png', 'jpeg']),
  w: z.number().int().nonnegative(),
  h: z.number().int().nonnegative(),
  at: Timestamp,
});
export type HostFindMyFollowMap = z.infer<typeof HostFindMyFollowMap>;
