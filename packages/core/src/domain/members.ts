/**
 * People on a shared Whombat and the channels they talk in (Whombat members-channels.md, session minor 24). A Whombat
 * has one owner, the person who claimed it, and may have members the owner invited; channels are rooms the owner makes
 * that everyone on the Whombat shares, threaded like Chat. Pure: the server, the web app and the phone app share it.
 */
import { z } from 'zod';
import { ConversationId, InviteId, PrincipalId } from '../ids.js';
import { AgentLookRead } from './agent-look.js';
import { Count, HexColor, Timestamp } from './common.js';
import { NotifyLevel } from './conversation.js';

/** The most members a Whombat has besides its owner: a handful of colleagues or a family, never a directory. */
export const MEMBERS_MAX = 20;

/** An invitation link works for a week and only once. */
export const INVITE_TTL_DAYS = 7;

/**
 * The domain of a member's account email: `<account id>@member.whombat.invalid`. Accounts need a unique email, but a
 * member never signs in to control, so a real address would only be a privacy risk; it is never shown or mailed.
 */
export const MEMBER_ACCOUNT_EMAIL_DOMAIN = 'member.whombat.invalid';

/** A member's account email, made from the account's id. */
export function memberAccountEmail(accountId: string): string {
  return `${accountId}@${MEMBER_ACCOUNT_EMAIL_DOMAIN}`;
}

/** Whether an account email is a member's made-up one: such an address is never shown and never mailed. */
export function isMemberAccountEmail(email: string): boolean {
  return email.toLowerCase().endsWith(`@${MEMBER_ACCOUNT_EMAIL_DOMAIN}`);
}

/**
 * What a member may do with the assistant: `talk` chats with the people and the assistant doesn't answer them; `ask`
 * gets answers, and every change the assistant would make waits for the owner's yes; `work` has the assistant work for
 * them as it does for the owner. New invites start at `ask`.
 */
export const MEMBER_ACCESS = ['talk', 'ask', 'work'] as const;
export const MemberAccess = z.enum(MEMBER_ACCESS);
export type MemberAccess = z.infer<typeof MemberAccess>;

/** What an invitation gives unless the owner picks something else. */
export const DEFAULT_MEMBER_ACCESS: MemberAccess = 'ask';

/** The owner (who claimed the Whombat) or a member (someone the owner invited). */
export const PersonRole = z.enum(['owner', 'member']);
export type PersonRole = z.infer<typeof PersonRole>;

/**
 * A member's role on the Whombat (session minor 26): a `member` sees the channels open to everyone and those they were
 * picked for; an `admin` sees every channel, makes and changes channels, and invites members. Only the owner makes an
 * admin. Sent as its own field (`admin`, `role` on a member or invitation), never in `PersonRole`, so an older app still
 * reads every answer.
 */
export const MEMBER_ROLES = ['member', 'admin'] as const;
export const MemberRole = z.enum(MEMBER_ROLES);
export type MemberRole = z.infer<typeof MemberRole>;

/** What an admin may give someone they invite: never `work`, which only the owner gives. */
export const ADMIN_INVITE_ACCESS: readonly MemberAccess[] = ['talk', 'ask'];

/**
 * Who sees a channel (session minor 26): `everyone` on the Whombat, also people invited later; or only the members the
 * owner or an admin `picked`. The owner and admins see every channel either way.
 */
export const CHANNEL_VISIBILITY = ['everyone', 'picked'] as const;
export const ChannelVisibility = z.enum(CHANNEL_VISIBILITY);
export type ChannelVisibility = z.infer<typeof ChannelVisibility>;

/** The most channels one member or invitation is picked for in one request. */
export const CHANNEL_PICKS_MAX = 200;

/**
 * When the assistant answers in a channel: `mentions` — a message that names it, or a reply in a thread whose previous
 * message is its own; `all` — every message (the channel's “answers everything here”).
 */
export const AssistantListens = z.enum(['mentions', 'all']);
export type AssistantListens = z.infer<typeof AssistantListens>;

/** A channel's name, shown as `# name`: 1–40 characters on one line. */
export const CHANNEL_NAME_MAX = 40;
export const ChannelName = z
  .string()
  .trim()
  .min(1)
  .max(CHANNEL_NAME_MAX)
  .regex(/^[^\r\n\u2028\u2029]+$/, 'One line only.');
export type ChannelName = z.infer<typeof ChannelName>;

/** What a channel is about, under its name. */
export const CHANNEL_TOPIC_MAX = 200;
export const ChannelTopic = z.string().trim().max(CHANNEL_TOPIC_MAX);
export type ChannelTopic = z.infer<typeof ChannelTopic>;

/**
 * A channel as everyone on the Whombat sees it (`channels.list`). `unread` counts its open threads with something new
 * for the viewer and `mentions` the messages that name them, both the viewer's own.
 */
export const Channel = z.object({
  id: ConversationId,
  slug: z.string().min(1).max(60),
  name: ChannelName,
  topic: ChannelTopic,
  assistantListens: AssistantListens,
  archived: z.boolean(),
  createdAt: Timestamp,
  lastMessageAt: Timestamp.nullable(),
  unread: Count,
  mentions: Count,
  /** Who sees it (minor 26); an older box sends none: everyone. */
  visibility: ChannelVisibility.default('everyone'),
  /** The members picked for a `picked` channel (admins and the owner see it anyway); empty for `everyone`. */
  memberIds: z.array(PrincipalId).max(MEMBERS_MAX).default([]),
  /** The assistant has a turn going in one of its threads (minor 26). */
  working: z.boolean().default(false),
  /**
   * What the viewer hears about it (minor 27): every new message and reply (`all`, the default), only mentions and
   * replies in threads they wrote in (`mentions`), or nothing (`none`). Their own choice, nobody else's; an older box
   * sends none.
   */
  notify: NotifyLevel.default('all'),
});
export type Channel = z.infer<typeof Channel>;

/**
 * Whether someone sees a channel: the owner and admins every one, a member one open to everyone or one they were picked
 * for. The box decides this for every read; apps use it only to draw what the box already sent.
 */
export function seesChannel(
  channel: Pick<Channel, 'visibility' | 'memberIds'>,
  viewer: { principalId: string; role: 'owner' | MemberRole },
): boolean {
  if (viewer.role !== 'member') return true;
  return channel.visibility === 'everyone' || channel.memberIds.includes(viewer.principalId);
}

/**
 * Someone a channel's messages can come from, with their name and face (`channels.people`): the owner, every member
 * (also one who was removed, so their messages keep their name) and the assistant. `role` is null for the assistant,
 * `access` null for the owner and the assistant.
 */
export const ChannelPerson = z.object({
  id: PrincipalId,
  kind: z.enum(['person', 'agent']),
  name: z.string().min(1).max(80),
  shortName: z.string().min(1).max(40),
  initials: z.string().min(1).max(3),
  tone: HexColor,
  avatarUrl: z.string().min(1).max(300).nullable(),
  role: PersonRole.nullable(),
  access: MemberAccess.nullable(),
  /**
   * A member the owner removed: kept so their old messages still carry their name, but never shown among the people in
   * a channel or offered as a mention. Absent: still on the Whombat.
   */
  removed: z.boolean().optional(),
  /** An admin (minor 26): sees every channel. Absent for a member, the owner and the assistant. */
  admin: z.boolean().optional(),
  /** The assistant's look, so a member sees the same character as the owner (minor 101). Absent for people. */
  look: AgentLookRead.optional(),
});
export type ChannelPerson = z.infer<typeof ChannelPerson>;

/** A member as the owner sees them in Settings → People (`members.list`): their devices count, when last seen. */
export const Member = z.object({
  principalId: PrincipalId,
  name: z.string().min(1).max(80),
  initials: z.string().min(1).max(3),
  tone: HexColor,
  avatarUrl: z.string().min(1).max(300).nullable(),
  access: MemberAccess,
  joinedAt: Timestamp,
  devices: Count,
  lastSeenAt: Timestamp.nullable(),
  /** Member or admin (minor 26); an older box sends none: a member. */
  role: MemberRole.default('member'),
  /** The `picked` channels they see (not archived); the channels open to everyone aren't listed. Empty for an admin. */
  channelIds: z.array(ConversationId).max(CHANNEL_PICKS_MAX).default([]),
});
export type Member = z.infer<typeof Member>;

/** An invitation not used yet: the name the owner gave it, what it gives, and until when it works. */
export const MemberInvite = z.object({
  id: InviteId,
  name: z.string().min(1).max(80),
  access: MemberAccess,
  createdAt: Timestamp,
  expiresAt: Timestamp,
  /** The role the invited person gets (minor 26). */
  role: MemberRole.default('member'),
  /** The `picked` channels they will see once they join (minor 26); empty for an admin. */
  channelIds: z.array(ConversationId).max(CHANNEL_PICKS_MAX).default([]),
});
export type MemberInvite = z.infer<typeof MemberInvite>;

/**
 * Whether a person's message may wake the assistant: the owner's (`null`) and an `ask` or `work` member's do; a `talk`
 * member's never does, not even when it names the assistant.
 */
export function memberWakesAssistant(access: MemberAccess | null): boolean {
  return access !== 'talk';
}

/** Whether a turn a person asked for is capped: only an `ask` member's, whose changes all wait for the owner's yes. */
export function memberTurnCapped(access: MemberAccess | null): boolean {
  return access === 'ask';
}

/** The longest channel slug. */
export const CHANNEL_SLUG_MAX = 40;

/**
 * A channel's slug from its name: lower case, accents dropped, anything but letters and digits as one `-`, at most 40
 * characters (“Algemeen overleg” → `algemeen-overleg`). A name with no letter or digit gives `channel`; the server makes
 * a taken slug unique.
 */
export function channelSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, CHANNEL_SLUG_MAX)
    .replace(/-+$/, '');
  return slug || 'channel';
}
