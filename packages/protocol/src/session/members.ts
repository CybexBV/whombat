/**
 * Members of a shared Whombat (session minor 24; Whombat members-channels.md): the owner's invitations, the people they
 * let in, and what a member's session may ask for at all. Session-native ops like `enrollment.ts`'s; the appliance
 * dispatches them like `api.*` operations (see `operations.ts`).
 *
 * An invitation is a one-time link on the box's own page (`LocalLinkKind` `invite`, `/join#s=…&p=…`), good for
 * `INVITE_TTL_DAYS` and used once:
 *
 * 1. The owner, in Settings → People: `members.invite {name, access}` → `{invite, link, secret}` (a `secret` op: shown
 *    once, never in a receipt). Refused with `members_full` at `MEMBERS_MAX` members (unused invitations count), and
 *    with `link_unavailable` while the box has no direct way to put in a link.
 * 2. On the invited person's device, which pins the PeerId from the link and connects on one of its ways (enrollment
 *    channel): `enroll.invite.check {secret}` → who invites them to which Whombat, to show before they say their name.
 * 3. `enroll.invite.accept {secret, name, endpoint}` → `EnrolledOutput`: a new account and a member with the
 *    invitation's access, and this device (`via: 'invite'`). The invitation is used up in the same commit.
 *
 * Refusals of both: `invite_invalid`, `invite_used` (used or withdrawn), `invite_expired`, and the unenrolled budget
 * (`rate_limited`, failed attempts count). The secret is a bearer secret: whoever opens the link first joins.
 */
import {
  CHANNEL_PICKS_MAX,
  MEMBERS_MAX,
  Member,
  MemberAccess,
  MemberInvite,
  MemberRole,
  PersonName,
  Timestamp,
} from '@whombat/core/domain';
import { ConversationId, InviteId, PrincipalId } from '@whombat/core/ids';
import { z } from 'zod';
import { NewEndpoint } from './enrollment.js';
import { LocalLink, LocalLinkSecret } from './local-links.js';
import type { OperationName } from './operations.js';

/** An invitation's one-time secret, carried in the link's fragment; the box keeps only its hash. */
export const InviteSecret = LocalLinkSecret;
export type InviteSecret = z.infer<typeof InviteSecret>;

/* Joining by an invitation (enrollment channel) ------------------------------------------------------------- */

export const EnrollInviteCheckInput = z.strictObject({ secret: InviteSecret });
/** What the invited person sees before they join: the Whombat, who invites them, and the name the owner gave them. */
export const EnrollInviteCheckOutput = z.object({
  whombatName: z.string().min(1).max(120),
  ownerName: z.string().min(1).max(120),
  /** The name the owner gave the invitation: offered as theirs, which they may change. */
  name: z.string().min(1).max(80),
  expiresAt: Timestamp,
});
export type EnrollInviteCheckOutput = z.infer<typeof EnrollInviteCheckOutput>;

/** Join: the name they go by on this Whombat, and this device. Answered like `enroll.link.accept` (`EnrolledOutput`). */
export const EnrollInviteAcceptInput = z.strictObject({
  secret: InviteSecret,
  name: PersonName,
  endpoint: NewEndpoint,
});
export type EnrollInviteAcceptInput = z.infer<typeof EnrollInviteAcceptInput>;

/* Settings → People (the owner's) ---------------------------------------------------------------------------- */

export const MembersListInput = z.strictObject({});
/**
 * The members (not the removed ones), newest last; the invitations not used, withdrawn or expired (an admin's list: only
 * those the admin made, the ones they may withdraw); the most there may be.
 */
export const MembersListOutput = z.object({
  members: z.array(Member).max(MEMBERS_MAX),
  invites: z.array(MemberInvite).max(MEMBERS_MAX),
  max: z.number().int().positive(),
});
export type MembersListOutput = z.infer<typeof MembersListOutput>;

/**
 * A new invitation: the name and what they may do with the assistant; from minor 26 their role and the `picked`
 * channels they will see (an app sends `role` and `channelIds` only to a box at minor 26 or later, which an older one
 * refuses). An admin invites only members, at `talk` or `ask` (`ADMIN_INVITE_ACCESS`); else `owner_only`.
 */
export const MembersInviteInput = z.strictObject({
  name: PersonName,
  access: MemberAccess,
  role: MemberRole.optional(),
  channelIds: z.array(ConversationId).max(CHANNEL_PICKS_MAX).optional(),
});
export type MembersInviteInput = z.input<typeof MembersInviteInput>;
/** The invitation, its link to share (`parseLocalLink` kind `invite`; show it as a QR code) and its secret. */
export const MembersInviteOutput = z.object({ invite: MemberInvite, link: LocalLink, secret: InviteSecret });
export type MembersInviteOutput = z.infer<typeof MembersInviteOutput>;

export const MembersWithdrawInviteInput = z.strictObject({ inviteId: InviteId });
export const MembersWithdrawInviteOutput = z.object({ ok: z.literal(true) });

/** What a member may do with the assistant from now on; it holds from their next turn. */
export const MembersSetAccessInput = z.strictObject({ principalId: PrincipalId, access: MemberAccess });
export const MembersSetAccessOutput = z.object({ member: Member });
export type MembersSetAccessOutput = z.infer<typeof MembersSetAccessOutput>;

/** Make a member an admin or an admin a member again (the owner only, minor 26); it holds at once. */
export const MembersSetRoleInput = z.strictObject({ principalId: PrincipalId, role: MemberRole });
export const MembersSetRoleOutput = z.object({ member: Member });
export type MembersSetRoleOutput = z.infer<typeof MembersSetRoleOutput>;

/**
 * The `picked` channels a member sees (the owner or an admin, minor 26): the whole list, replacing the one before. A
 * channel taken off the list disappears for them at once; an admin sees every channel and has no list.
 */
export const MembersSetChannelsInput = z.strictObject({
  principalId: PrincipalId,
  channelIds: z.array(ConversationId).max(CHANNEL_PICKS_MAX),
});
export const MembersSetChannelsOutput = z.object({ member: Member });
export type MembersSetChannelsOutput = z.infer<typeof MembersSetChannelsOutput>;

/** Remove a member: every device of theirs is signed out in the same commit; their messages stay with their name. */
export const MembersRemoveInput = z.strictObject({ principalId: PrincipalId });
export const MembersRemoveOutput = z.object({
  removed: z.literal(true),
  /** How many of their devices were signed out. */
  devices: z.number().int().nonnegative(),
});
export type MembersRemoveOutput = z.infer<typeof MembersRemoveOutput>;

/* What a member's session resolves ---------------------------------------------------------------------------- */

/**
 * Every op a member's session may ask for; anything else is `unknown_op` to it, as if it didn't exist
 * (`OperationAllowlist.resolve` with `member: true`), the enrollment channel's ops too. A list that names every op can't
 * widen by accident when an op is added. Each op here is checked again on its input on the box: the conversation,
 * message, thread or file it names must be a channel's.
 *
 * - The channels and their threads, read markers, settling and what they hear about each: `channels.*` but making,
 *   renaming and archiving one, which only the owner does.
 * - Messages, reactions and files in them: `messages.*` but pinning, a job's answers and Stop; `uploads.*`.
 * - Their own profile, photo, language and theme: `me.*`.
 * - Their own devices and pushes: `devices.*` that register a device, `endpoints.*`, a device link for one more device
 *   of theirs (`enroll.link.create`), the push handle and token.
 * - Of the enrollment channel only `enroll.invite.accept`: a device whose answer to joining was lost asks again and is
 *   told it is in. Their next device joins by a device link; pairing, claiming and the screen's codes are the owner's.
 * - Plumbing every app asks for that holds nothing of the owner's: `health.get` (alive, the version), `devices.vapidKey`
 *   (the box's public Web Push key) and `devices.reportErrors` (a phone's own crash notes, into the box's log only).
 *
 * Left out on purpose: `conversations.bootstrap` (the owner's rooms, roster and settings; a member's app reads
 * `channels.list`, `channels.people` and `me.get` instead), `appliance.status` and `licence.status` (the owner's
 * backups, recovery and updates), every approval op (only the owner answers a card), and `notifications.*` (the owner's
 * Inbox; a member hears through pushes).
 */
export const MEMBER_SESSION_OPS = [
  'channels.list',
  'channels.people',
  'channels.threads',
  'channels.unread',
  'channels.readThread',
  'channels.markUnread',
  'channels.settle',
  'channels.setNotify',
  'messages.list',
  'messages.thread',
  'messages.get',
  'messages.send',
  'messages.edit',
  'messages.delete',
  'messages.react',
  'messages.more',
  'messages.ignore',
  'uploads.create',
  'uploads.discard',
  'me.get',
  'me.getPreferences',
  'me.updatePreferences',
  'me.updateProfile',
  'me.setAvatar',
  'devices.register',
  'devices.update',
  'devices.remove',
  'endpoints.list',
  'endpoints.rename',
  'endpoints.revoke',
  'enroll.link.create',
  'enroll.invite.accept',
  'push.handles.set',
  'push.handles.clear',
  'push.token.set',
  'push.token.clear',
  'push.resolve',
  // What they have on screen, so a push for what they read already stays back (minor 27).
  'viewing.set',
  'health.get',
  'devices.vapidKey',
  'devices.reportErrors',
  // Their own passkey (one-passkey.md OPK-10): made, linked, listed and removed for their own account only.
  'personalPasskey.begin',
  'personalPasskey.register',
  'personalPasskey.record',
  'personalPasskey.link',
  'passkeys.list',
  'passkey.remove',
  // Whombat House for members (session minor 46): only what the owner granted them; everything else answers not found.
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.watch',
  'house.act',
  'house.door',
  'house.forYou.set',
  // Presence, alerts and camera stills (session minor 49): their own Home/Away, and what their permissions show.
  'house.presence',
  'house.presence.set',
  'house.image',
  // Their own presence-only key for a locked phone (session minor 81).
  'house.presence.reporter.set',
  // Whombat House history and energy reads (session minor 59): guarded per capability and permission.
  'house.history',
  'house.energy',
  // Scenes they may use (session minor 63): listed and run within their House permissions; only the owner changes them.
  'house.scenes',
  'house.scene.run',
] as const satisfies readonly OperationName[];
export type MemberSessionOp = (typeof MEMBER_SESSION_OPS)[number];

const MEMBER_OPS: ReadonlySet<string> = new Set(MEMBER_SESSION_OPS);

/** Whether a member's session may ask for this op. */
export function memberSessionOp(op: string): boolean {
  return MEMBER_OPS.has(op);
}

/**
 * What an admin's session resolves besides `MEMBER_SESSION_OPS` (minor 26): making and changing channels, and the
 * people they may manage in Settings → People: the list, inviting members, withdrawing an invitation they made and the
 * channels a member sees. Only the owner removes someone, makes an admin or changes what someone may do with the
 * assistant. Each op is checked again on its input on the box (an admin's invitation gives `talk` or `ask` and never
 * `admin`).
 */
export const ADMIN_SESSION_OPS = [
  'channels.create',
  'channels.update',
  'members.list',
  'members.invite',
  'members.withdrawInvite',
  'members.setChannels',
] as const satisfies readonly OperationName[];
export type AdminSessionOp = (typeof ADMIN_SESSION_OPS)[number];

const ADMIN_OPS: ReadonlySet<string> = new Set(ADMIN_SESSION_OPS);

/** Whether an admin's session may ask for this op: a member's, or one of the admin's own. */
export function adminSessionOp(op: string): boolean {
  return MEMBER_OPS.has(op) || ADMIN_OPS.has(op);
}
