/**
 * People on a shared Whombat and its channels, as the web and the phone show them (Whombat members-channels.md): who
 * the viewer is there (the owner or a member, and what a member may do with the assistant), the words for each kind of
 * access, the channels in their order, and what a refused invitation says. Pure; the hooks are in `react/channels.ts`
 * and `react/members.ts`.
 */
import {
  CHANNEL_NAME_MAX,
  type Channel,
  MEMBER_ACCESS,
  type MemberAccess,
  type MeResponse,
  type PersonRole,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from './i18n/catalog';
import { MEMBERS_WORDS } from './i18n/messages/members';

/** Who the viewer is on a Whombat: its owner, or a member with what they may do with the assistant. */
export type MyRole = { role: 'owner'; access: null } | { role: 'member'; access: MemberAccess };

const OWNER: MyRole = { role: 'owner', access: null };

/**
 * The viewer's role on the Whombat with this slug, from `me.get`'s memberships. A Whombat from before members says no
 * role: its one person is its owner. A member without a known access counts as asking, the most a new member gets.
 */
export function myRoleIn(me: Pick<MeResponse, 'memberships'> | null | undefined, burrow: string): MyRole {
  const m = me?.memberships.find((x) => x.burrowSlug === burrow || x.burrowId === burrow);
  const role: PersonRole = m?.role ?? 'owner';
  return role === 'owner' ? OWNER : { role: 'member', access: m?.access ?? 'ask' };
}

/** The words of members and channels, in a locale (English when none). */
export function membersWords(locale?: string | null) {
  return clientTree(locale, MEMBERS_WORDS);
}

/** A kind of access as the owner picks it: its name and what it means, with the assistant's name in it. */
export interface AccessChoice {
  access: MemberAccess;
  label: string;
  hint: string;
}

/** The three kinds of access in their order (talk, ask, work), for Settings → People's picker. */
export function accessChoices(assistant: string, locale?: string | null): AccessChoice[] {
  const w = membersWords(locale).access;
  return MEMBER_ACCESS.map((access) => ({
    access,
    label: w[access].label,
    hint: interpolate(w[access].hint, { assistant }),
  }));
}

/** A channel's name as rooms list it: `# general`. */
export function channelLabel(name: string, locale?: string | null): string {
  return interpolate(membersWords(locale).channelName, { name });
}

/** The name the owner's first channel is offered with (“general”, “algemeen”), within a channel name's length. */
export function firstChannelName(locale?: string | null): string {
  return membersWords(locale).firstChannel.slice(0, CHANNEL_NAME_MAX);
}

/** Channels as the rooms list shows them: by name, as people read it, the same in every language. */
export function sortChannels(channels: readonly Channel[]): Channel[] {
  return [...channels].sort(
    (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id),
  );
}

/** How many of the channels have something new for the viewer: the Chat tab's badge for the channels. */
export function channelsUnread(channels: readonly Channel[]): number {
  return channels.reduce((n, c) => n + (c.archived ? 0 : c.unread), 0);
}

const ERROR_CODES = [
  'invite_invalid',
  'invite_used',
  'invite_expired',
  'members_full',
  'owner_only',
] as const;
type MembersErrorCode = (typeof ERROR_CODES)[number];

/** What a refused invitation or People change says, from the error's code; anything else is a plain “didn’t work”. */
export function membersErrorText(error: unknown, locale?: string | null): string {
  const w = membersWords(locale).errors;
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : null;
  return typeof code === 'string' && (ERROR_CODES as readonly string[]).includes(code)
    ? w[code as MembersErrorCode]
    : w.failed;
}
