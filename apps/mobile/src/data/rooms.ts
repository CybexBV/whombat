/**
 * The Chat tab's rooms on the phone (Whombat members-channels.md MC-10…MC-12; app members-channels.md): the owner's own
 * Chat as “Private” first, then the channels by name, then New channel for the owner; a member sees only the channels.
 * Which room shows, the Chat tab's count and what a room's row says to a screen reader. Pure.
 */
import { channelLabel, channelsUnread, membersWords, sortChannels } from '@whombat/client';
import type { Channel } from '@whombat/core';
import { mobileTranslator } from '../i18n/translate';

/** The owner's Chat in the list of rooms. */
export const PRIVATE_ROOM = 'private';
/** The owner's New channel at the end of the list. */
export const NEW_CHANNEL = 'new';

export type RoomEntry =
  | { kind: 'private'; key: typeof PRIVATE_ROOM; label: string; unread: number; mentions: 0 }
  | { kind: 'channel'; key: string; channel: Channel; label: string; unread: number; mentions: number }
  | { kind: 'new'; key: typeof NEW_CHANNEL; label: string; unread: 0; mentions: 0 };

export interface RoomListInput {
  role: 'owner' | 'member';
  /** What is unread in the owner's Chat. */
  privateUnread: number;
  /** The channels (`channels.list`); null while unknown or on a Whombat from before channels. */
  channels: readonly Channel[] | null;
  locale?: string | null;
}

/**
 * The rooms in their order: Private (the owner only), the channels that aren't archived by name, and New channel (the
 * owner only, once the Whombat answered its channels: an older one has none to make).
 */
export function roomEntries(input: RoomListInput): RoomEntry[] {
  const { role, privateUnread, channels, locale } = input;
  const words = membersWords(locale);
  const owner = role === 'owner';
  const rooms: RoomEntry[] = [];
  if (owner)
    rooms.push({
      kind: 'private',
      key: PRIVATE_ROOM,
      label: words.private,
      unread: privateUnread,
      mentions: 0,
    });
  for (const channel of sortChannels((channels ?? []).filter((c) => !c.archived)))
    rooms.push({
      kind: 'channel',
      key: channel.id,
      channel,
      label: channelLabel(channel.name, locale),
      unread: channel.unread,
      mentions: channel.mentions,
    });
  if (owner && channels !== null)
    rooms.push({
      kind: 'new',
      key: NEW_CHANNEL,
      label: mobileTranslator(locale).t('rooms.newChannel'),
      unread: 0,
      mentions: 0,
    });
  return rooms;
}

/**
 * The room that shows: the one chosen while it is still there, else the first (Private for the owner, the first channel
 * for a member); null when there is none (a member on a Whombat without channels).
 */
export function shownRoom(rooms: readonly RoomEntry[], chosen: string | null): RoomEntry | null {
  const open = rooms.filter((r) => r.kind !== 'new');
  return open.find((r) => r.key === chosen) ?? open[0] ?? null;
}

/** Whether the switcher shows at all: only with a channel or the owner's New channel besides Private. */
export function showsRooms(rooms: readonly RoomEntry[]): boolean {
  return rooms.some((r) => r.kind !== 'private');
}

/** The Chat tab's count: the owner's Chat and Feedback, then every channel with something new for the viewer. */
export function chatTabTotal(
  role: 'owner' | 'member',
  chatCount: number,
  channels: readonly Channel[] | null,
): number {
  const inChannels = channels ? channelsUnread(channels) : 0;
  return role === 'owner' ? chatCount + inChannels : inChannels;
}

/** What a screen reader hears for a room's chip: its name, then what is new or that the viewer was mentioned. */
export function roomLabel(room: RoomEntry, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  if (room.mentions > 0) return t('rooms.mentioned', { label: room.label });
  if (room.unread > 0) return t('rooms.unread', { label: room.label, count: room.unread });
  return room.label;
}

/**
 * The quiet line under a channel's box (MC-21): when the assistant answers there — when someone mentions it, or every
 * message when the channel says so — and, to a member who may only talk, that it doesn't answer them.
 */
export function channelHint(
  input: { listens: 'mentions' | 'all'; access: 'talk' | 'ask' | 'work' | null; assistant: string },
  locale?: string | null,
): string {
  const { t } = mobileTranslator(locale);
  const vars = { assistant: input.assistant };
  if (input.access === 'talk') return t('channel.hintTalk', vars);
  return input.listens === 'all' ? t('channel.hintAll', vars) : t('channel.hintMentions', vars);
}
