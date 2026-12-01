/**
 * The Chat tab's rooms on the phone (Whombat members-channels.md; app members-channels.md): the owner's own
 * Chat as “Private” first, then the channels by name, then New channel for the owner and admins; a member sees only the
 * channels they were given. Whether Chat opens on their list, which room shows, a room's menu, the Chat tab's count and
 * what a room's row says to a screen reader. Pure.
 */
import {
  channelLabel,
  channelsUnread,
  chatLinkPath,
  membersWords,
  sortChannels,
  withBurrow,
} from '@whombat/client';
import type { Channel } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { mobileTranslator } from '../i18n/translate';
import { type NativeMenuSpec, plainMenu } from './nativeMenu';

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

/** A room that opens: Private or a channel (not New channel). */
export type OpenableRoom = Exclude<RoomEntry, { kind: 'new' }>;

/**
 * Whether Chat opens on the list of its rooms: once there is a channel. Without one there is nothing to choose
 * between, so Chat opens straight into the owner's own chat.
 */
export function listsRooms(rooms: readonly RoomEntry[]): boolean {
  return rooms.some((r) => r.kind === 'channel');
}

/**
 * What the Chat tab shows: with a channel the list of rooms until one is chosen, then that room while it is still there;
 * without one the owner's Private, or nothing for a member (a Whombat without channels, or none given to them yet).
 */
export type ChatPlace = { kind: 'list' } | { kind: 'room'; room: OpenableRoom } | { kind: 'none' };

export function chatPlace(rooms: readonly RoomEntry[], chosen: string | null): ChatPlace {
  const open = rooms.filter((r): r is OpenableRoom => r.kind !== 'new');
  if (listsRooms(rooms)) {
    const room = open.find((r) => r.key === chosen);
    return room ? { kind: 'room', room } : { kind: 'list' };
  }
  const first = open[0];
  return first ? { kind: 'room', room: first } : { kind: 'none' };
}

/** What a room's menu offers: reading all of it, copying its link, what the viewer hears about it, its settings. */
export type RoomMenuAction = 'read' | 'link' | 'notify' | 'settings';

const ROOM_MENU_SYMBOLS: Record<RoomMenuAction, string> = {
  read: 'envelope.open',
  link: 'link',
  notify: 'bell',
  settings: 'gearshape',
};

/**
 * A room's menu, from a long press on its row: Mark all as read while something in it is new, Copy link where the
 * Whombat has a web address (not in the demo world), a channel's Notifications for everyone who sees it where the
 * Whombat lets each person choose (`notify`), and its settings for the owner and admins. Null when it would be empty,
 * so the row has no menu then.
 */
export function roomMenu(
  room: RoomEntry,
  input: { manages: boolean; canLink: boolean; notify?: boolean },
  locale?: string | null,
): NativeMenuSpec | null {
  if (room.kind === 'new') return null;
  const { t } = mobileTranslator(locale);
  const item = (id: RoomMenuAction, title: string) => ({ id, title, icon: ROOM_MENU_SYMBOLS[id] });
  const sections = [
    room.unread > 0 || room.mentions > 0 ? [item('read', t('rooms.markAllRead'))] : [],
    input.canLink ? [item('link', t('data.common.copyLink'))] : [],
    [
      ...(room.kind === 'channel' && input.notify ? [item('notify', t('channel.notifications'))] : []),
      ...(room.kind === 'channel' && input.manages ? [item('settings', t('channel.settings'))] : []),
    ],
  ];
  const menu = plainMenu(sections, room.label);
  return menu.sections.length ? menu : null;
}

/** A room menu's pick, or null for an id it never sent. */
export function parseRoomPick(id: string): RoomMenuAction | null {
  return id === 'read' || id === 'link' || id === 'notify' || id === 'settings' ? id : null;
}

/** Where a room's link goes on the web: the owner's Chat, or the channel. */
export function roomLinkPath(room: OpenableRoom, burrow: string): string {
  const path =
    room.kind === 'channel'
      ? chatLinkPath({ place: 'channel', id: room.channel.id, thread: null, message: null })
      : chatLinkPath({ place: 'room', room: 'chat', thread: null, message: null });
  return withBurrow(path, burrow);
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
 * What a screen reader hears for a room's row: its name, then what is new or how often the viewer was mentioned, that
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
