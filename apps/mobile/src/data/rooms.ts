/**
 * The Chat tab's rooms on the phone (Whombat members-channels.md; app members-channels.md): the owner's own
 * Chat as “Private” first, then the channels by name, then New channel for the owner and admins; a member sees only the
 * channels they were given. Which room shows, the Chat tab's count and what a room's row says to a screen reader. Pure.
 */
import { channelLabel, channelsUnread, membersWords, sortChannels } from '@whombat/client';
import type { Channel } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { mobileTranslator } from '../i18n/translate';

/** The owner's Chat in the list of rooms. */
export const PRIVATE_ROOM = 'private';
/** The owner's New channel at the end of the list. */
export const NEW_CHANNEL = 'new';

export type RoomEntry =
  | { kind: 'private'; key: typeof PRIVATE_ROOM; label: string; unread: number; mentions: 0; working: false }
  | {
      kind: 'channel';
      key: string;
      channel: Channel;
      label: string;
      unread: number;
      mentions: number;
      /** The assistant has a turn going in one of its threads. */
      working: boolean;
      /** Only the people picked see it: shown to the owner and admins, who choose them. */
      locked: boolean;
    }
  | { kind: 'new'; key: typeof NEW_CHANNEL; label: string; unread: 0; mentions: 0; working: false };

export interface RoomListInput {
  role: 'owner' | 'member';
  /** A member the owner made an admin: makes channels and sees which ones are picked. */
  admin?: boolean;
  /** What is unread in the owner's Chat. */
  privateUnread: number;
  /** The channels (`channels.list`); null while unknown or on a Whombat from before channels. */
  channels: readonly Channel[] | null;
  locale?: string | null;
}

/**
 * The rooms in their order: Private (the owner only), the channels that aren't archived by name, and New channel (the
 * owner and admins, once the Whombat answered its channels: an older one has none to make).
 */
export function roomEntries(input: RoomListInput): RoomEntry[] {
  const { role, admin = false, privateUnread, channels, locale } = input;
  const words = membersWords(locale);
  const owner = role === 'owner';
  const manages = owner || admin;
  const rooms: RoomEntry[] = [];
  if (owner)
    rooms.push({
      kind: 'private',
      key: PRIVATE_ROOM,
      label: words.private,
      unread: privateUnread,
      mentions: 0,
      working: false,
    });
  for (const channel of sortChannels((channels ?? []).filter((c) => !c.archived)))
    rooms.push({
      kind: 'channel',
      key: channel.id,
      channel,
      label: channelLabel(channel.name, locale),
      unread: channel.unread,
      mentions: channel.mentions,
      working: channel.working,
      locked: manages && channel.visibility === 'picked',
    });
  if (manages && channels !== null)
    rooms.push({
      kind: 'new',
      key: NEW_CHANNEL,
      label: mobileTranslator(locale).t('rooms.newChannel'),
      unread: 0,
      mentions: 0,
      working: false,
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

/**
 * What a screen reader hears for a room's chip: its name, then what is new or how often the viewer was mentioned, that
 * the assistant works there, and that only the people picked see it.
 */
export function roomLabel(room: RoomEntry, locale?: string | null, assistant = ''): string {
  const { t } = mobileTranslator(locale);
  const words = membersWords(locale);
  const head =
    room.mentions > 0
      ? `${room.label}, ${words.mentioned(room.mentions)}`
      : room.unread > 0
        ? t('rooms.unread', { label: room.label, count: room.unread })
        : room.label;
  const parts = [head];
  if (room.working) parts.push(interpolate(words.working, { assistant }));
  if (room.kind === 'channel' && room.locked) parts.push(words.onlyPicked);
  return parts.join(', ');
}

/**
 * The quiet line under a channel's box: when the assistant answers there — when someone mentions it, or every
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
