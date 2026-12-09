/**
 * Who sees which channel, on the phone (Whombat members-channels.md; app members-channels.md): the rows of a channel's
 * Who can see it, of the channels checklist when inviting someone or changing a member's, the access an inviter may give,
 * what an invitation sends, how many people a channel's head counts, and whether a channel a member had open was taken
 * from them. Only drawn for a box that knows `picked` channels and admins; the box decides who sees what. Pure.
 */

import { sortChannels } from '@whombat/client';
import {
  ADMIN_INVITE_ACCESS,
  type Channel,
  type ChannelPerson,
  type ChannelVisibility,
  type MemberAccess,
  type MemberRole,
} from '@whombat/core';

/** Who sees a channel: open to everyone, or only the members picked. */
export interface ChannelAccessShape {
  visibility: ChannelVisibility;
  memberIds: readonly string[];
}

/** Someone in a channel's people list: they see it whatever the switches say, it is open to all, or a switch. */
export type ChannelPersonRow =
  | { person: ChannelPerson; kind: 'always' }
  | { person: ChannelPerson; kind: 'everyone' }
  | { person: ChannelPerson; kind: 'switch'; on: boolean };

/**
 * The people of a channel's Who can see it, the owner first, then admins and members by name: the owner and admins
 * “Always”, a member “Everyone” while it is open to all, else a switch that says whether they were picked. The assistant
 * and removed members aren't listed.
 */
export function channelPeopleRows(
  access: ChannelAccessShape,
  people: readonly ChannelPerson[],
): ChannelPersonRow[] {
  const persons = people.filter((p) => p.kind === 'person' && !p.removed);
  const rank = (p: ChannelPerson) => (p.role === 'owner' ? 0 : p.admin ? 1 : 2);
  return [...persons]
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map((person): ChannelPersonRow => {
      if (person.role === 'owner' || person.admin) return { person, kind: 'always' };
      if (access.visibility === 'everyone') return { person, kind: 'everyone' };
      return { person, kind: 'switch', on: access.memberIds.includes(person.id) };
    });
}

/** The members of a picked channel with one switched on or off: the whole list, as the box wants it. */
export function withMemberPicked(memberIds: readonly string[], id: string, on: boolean): string[] {
  const rest = memberIds.filter((m) => m !== id);
  return on ? [...rest, id] : rest;
}

/**
 * The members a channel shows to once it changes to People you pick: everyone who sees it now, so nobody loses it until
 * they are switched off one by one. Admins and the owner see it anyway and aren't listed.
 */
export function pickedFromEveryone(people: readonly ChannelPerson[]): string[] {
  return people
    .filter((p) => p.kind === 'person' && !p.removed && p.role === 'member' && !p.admin)
    .map((p) => p.id);
}

/** How many people see a channel: the owner, admins, and the members it is open to. */
export function channelPeopleCount(
  access: ChannelAccessShape,
  people: readonly ChannelPerson[] | undefined,
): number {
  if (!people) return 0;
  return channelPeopleRows(access, people).filter((r) => r.kind !== 'switch' || r.on).length;
}

/** A channel in a checklist of channels: fixed and checked when the person sees it anyway, else whether it is picked. */
export interface ChannelCheckRow {
  channel: Channel;
  on: boolean;
  /** Open to everyone, or the person is an admin: checked and can't be changed. */
  fixed: boolean;
}

/**
 * The channels to pick for someone, by name, archived ones left out: open-to-everyone ones checked and fixed, and every
 * one for an admin (who sees them all, also the ones made later).
 */
export function channelCheckRows(
  channels: readonly Channel[],
  role: MemberRole,
  picked: readonly string[],
): ChannelCheckRow[] {
  return sortChannels(channels.filter((c) => !c.archived)).map((channel) => {
    const fixed = role === 'admin' || channel.visibility === 'everyone';
    return { channel, fixed, on: fixed || picked.includes(channel.id) };
  });
}

/** What the inviter may give someone: the owner every kind, an admin only Talk only and Ask. */
export function inviteAccessOptions<C extends { access: MemberAccess }>(
  choices: readonly C[],
  inviterAdmin: boolean,
): C[] {
  return inviterAdmin ? choices.filter((c) => ADMIN_INVITE_ACCESS.includes(c.access)) : [...choices];
}

/**
 * What an invitation sends: the name and access, and only to a box that knows them the role and the picked channels (an
 * older box refuses fields it doesn't know). An admin has no list: they see every channel.
 */
export function inviteInput(input: {
  name: string;
  access: MemberAccess;
  role: MemberRole;
  channelIds: readonly string[];
  channelAccess: boolean;
}): { name: string; access: MemberAccess; role?: MemberRole; channelIds?: string[] } {
  const { name, access, role, channelIds, channelAccess } = input;
  if (!channelAccess) return { name, access };
  return { name, access, role, channelIds: role === 'admin' ? [] : [...channelIds] };
}

/**
 * Whether the channel of an open thread was taken from a member: their channels answered and it isn't among them. The
 * owner and admins see every channel, so it never is for them.
 */
export function channelTakenAway(input: {
  manages: boolean;
  channels: readonly Channel[] | undefined;
  conversationId: string | null;
}): boolean {
  const { manages, channels, conversationId } = input;
  if (manages || !channels || !conversationId) return false;
  return !channels.some((c) => c.id === conversationId);
}

/** What tapping an archived channel offers: bring it back, and delete it for good. */
export type ArchivedChannelChoice = 'restore' | 'delete';

/**
 * The choices on an archived channel in Settings → People: the owner and admins bring it back; only the owner deletes
 * it for good, and only on a box that deletes channels (an older one has no such request). A member sees none.
 */
export function archivedChannelChoices(input: {
  owner: boolean;
  manages: boolean;
  canDelete: boolean;
}): ArchivedChannelChoice[] {
  if (!input.manages) return [];
  return input.owner && input.canDelete ? ['restore', 'delete'] : ['restore'];
}
