/**
 * The Chat tab's rooms on the phone (members-channels.md): their order, when Chat opens on their list, which room shows,
 * a room's menu, the tab's count, the hint.
 */
import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  channelHint,
  chatPlace,
  chatTabTotal,
  listsRooms,
  NEW_CHANNEL,
  PRIVATE_ROOM,
  parseRoomPick,
  type RoomEntry,
  roomEntries,
  roomLabel,
  roomLinkPath,
  roomMenu,
} from './rooms';

const channel = (name: string, extra: Partial<Channel> = {}): Channel => ({
  id: `cnv_${name}`,
  slug: name,
  name,
  topic: '',
  assistantListens: 'mentions',
  archived: false,
  createdAt: '2026-09-20T09:00:00.000Z',
  lastMessageAt: null,
  unread: 0,
  mentions: 0,
  visibility: 'everyone',
  memberIds: [],
  working: false,
  notify: 'all',
  ...extra,
});

describe('roomEntries', () => {
  it('puts Private first, the channels by name, New channel last for the owner', () => {
    const rooms = roomEntries({
      role: 'owner',
      privateUnread: 2,
      channels: [channel('shop'), channel('General'), channel('old', { archived: true })],
    });
    expect(rooms.map((r) => r.key)).toEqual([PRIVATE_ROOM, 'cnv_General', 'cnv_shop', NEW_CHANNEL]);
    expect(rooms[0]).toMatchObject({ label: 'Private', unread: 2 });
    expect(rooms[1]?.label).toBe('# General');
  });

  it('gives a member only the channels', () => {
    const rooms = roomEntries({ role: 'member', privateUnread: 3, channels: [channel('shop')] });
    expect(rooms.map((r) => r.kind)).toEqual(['channel']);
  });

  it('gives an admin New channel, and the owner and admins the lock of a picked channel', () => {
    const channels = [channel('ops', { visibility: 'picked', memberIds: ['prn_sam'] }), channel('shop')];
    const admin = roomEntries({ role: 'member', admin: true, privateUnread: 0, channels });
    expect(admin.map((r) => r.kind)).toEqual(['channel', 'channel', 'new']);
    const locked = (rooms: typeof admin) =>
      rooms.flatMap((r) => (r.kind === 'channel' && r.locked ? [r.key] : []));
    expect(locked(admin)).toEqual(['cnv_ops']);
    expect(locked(roomEntries({ role: 'owner', privateUnread: 0, channels }))).toEqual(['cnv_ops']);
    expect(locked(roomEntries({ role: 'member', privateUnread: 0, channels }))).toEqual([]);
  });

  it('says where the assistant works', () => {
    const rooms = roomEntries({
      role: 'member',
      privateUnread: 0,
      channels: [channel('ops', { working: true }), channel('shop')],
    });
    expect(rooms.map((r) => r.working)).toEqual([true, false]);
  });

  it('offers no New channel on a Whombat that doesn’t answer its channels', () => {
    const rooms = roomEntries({ role: 'owner', privateUnread: 0, channels: null });
    expect(rooms.map((r) => r.kind)).toEqual(['private']);
    expect(roomEntries({ role: 'owner', privateUnread: 0, channels: [] }).map((r) => r.kind)).toEqual([
      'private',
      'new',
    ]);
  });

  it('speaks Dutch', () => {
    const rooms = roomEntries({ role: 'owner', privateUnread: 0, channels: [], locale: 'nl' });
    expect(rooms[0]?.label).toBe('Privé');
  });
});

describe('chatPlace', () => {
  const owner = (channels: Channel[] | null) => roomEntries({ role: 'owner', privateUnread: 0, channels });

  it('opens on the list once there is a channel, and on the room chosen while it is there', () => {
    const rooms = owner([channel('shop')]);
    expect(listsRooms(rooms)).toBe(true);
    expect(chatPlace(rooms, null)).toEqual({ kind: 'list' });
    expect(chatPlace(rooms, 'cnv_gone')).toEqual({ kind: 'list' });
    expect(chatPlace(rooms, NEW_CHANNEL)).toEqual({ kind: 'list' });
    const shop = chatPlace(rooms, 'cnv_shop');
    expect(shop.kind === 'room' && shop.room.key).toBe('cnv_shop');
    const mine = chatPlace(rooms, PRIVATE_ROOM);
    expect(mine.kind === 'room' && mine.room.key).toBe(PRIVATE_ROOM);
  });

  it('opens straight into Private without a channel, New channel or not, and an archived one doesn’t count', () => {
    for (const channels of [null, [], [channel('old', { archived: true })]]) {
      const rooms = owner(channels);
      expect(listsRooms(rooms)).toBe(false);
      const place = chatPlace(rooms, null);
      expect(place.kind === 'room' && place.room.key).toBe(PRIVATE_ROOM);
    }
  });

  it('shows a member their list, and nothing without channels', () => {
    const member = (channels: Channel[]) => roomEntries({ role: 'member', privateUnread: 0, channels });
    expect(chatPlace(member([channel('shop')]), null)).toEqual({ kind: 'list' });
    expect(chatPlace(member([]), null)).toEqual({ kind: 'none' });
    expect(
      chatPlace(roomEntries({ role: 'member', admin: true, privateUnread: 0, channels: [] }), null),
    ).toEqual({
      kind: 'none',
    });
  });
});

describe('roomMenu', () => {
  const ids = (
    room: RoomEntry | undefined,
    input: { manages: boolean; canLink: boolean; notify?: boolean },
  ) =>
    room
      ? (roomMenu(room, input)
          ?.sections.flat()
          .map((i) => i.id) ?? null)
      : undefined;
  const channels = [channel('quiet'), channel('shop', { unread: 2 }), channel('talk', { mentions: 1 })];
  const owner = roomEntries({ role: 'owner', privateUnread: 3, channels });
  const member = roomEntries({ role: 'member', privateUnread: 0, channels });
  const find = (rooms: RoomEntry[], key: string) => rooms.find((r) => r.key === key);
  const all = { manages: true, canLink: true };

  it('offers Mark all as read only where something is new, a mention too', () => {
    expect(ids(find(owner, 'cnv_shop'), all)).toEqual(['read', 'link', 'settings']);
    expect(ids(find(owner, 'cnv_talk'), all)).toEqual(['read', 'link', 'settings']);
    expect(ids(find(owner, 'cnv_quiet'), all)).toEqual(['link', 'settings']);
    expect(ids(find(owner, PRIVATE_ROOM), all)).toEqual(['read', 'link']);
  });

  it('keeps Channel settings for the owner and admins, and Copy link where there is a web address', () => {
    const asMember = { manages: false, canLink: true };
    expect(ids(find(member, 'cnv_shop'), asMember)).toEqual(['read', 'link']);
    expect(ids(find(member, 'cnv_quiet'), { manages: false, canLink: false })).toBeNull();
    expect(ids(find(owner, 'cnv_quiet'), { manages: true, canLink: false })).toEqual(['settings']);
  });

  it('offers a channel’s Notifications to everyone who sees it, where the Whombat lets each person choose', () => {
    const asMember = { manages: false, canLink: false, notify: true };
    expect(ids(find(member, 'cnv_quiet'), asMember)).toEqual(['notify']);
    expect(ids(find(owner, 'cnv_quiet'), { ...all, notify: true })).toEqual(['link', 'notify', 'settings']);
    expect(ids(find(owner, PRIVATE_ROOM), { ...all, notify: true })).toEqual(['read', 'link']);
  });

  it('gives New channel no menu, and names the room on top', () => {
    expect(ids(find(owner, NEW_CHANNEL), all)).toBeNull();
    const shop = find(owner, 'cnv_shop');
    expect(shop && roomMenu(shop, all)?.title).toBe('# shop');
    expect(shop && roomMenu(shop, all, 'nl')?.sections[0]?.[0]?.title).not.toBe(
      shop && roomMenu(shop, all)?.sections[0]?.[0]?.title,
    );
  });

  it('reads back only the ids it sent', () => {
    expect(['read', 'link', 'notify', 'settings'].map(parseRoomPick)).toEqual([
      'read',
      'link',
      'notify',
      'settings',
    ]);
    expect(parseRoomPick('delete')).toBeNull();
  });

  it('links the owner’s Chat and a channel on this Whombat', () => {
    const shop = find(owner, 'cnv_shop');
    const mine = find(owner, PRIVATE_ROOM);
    if (shop?.kind !== 'channel' || mine?.kind !== 'private') throw new Error('rooms');
    expect(roomLinkPath(shop, 'home')).toContain('/channels/cnv_shop');
    expect(roomLinkPath(shop, 'home')).toContain('burrow=home');
    expect(roomLinkPath(mine, 'home')).toContain('/chat');
  });
});

describe('chatTabTotal', () => {
  const channels = [channel('a', { unread: 2 }), channel('b', { unread: 1, archived: true })];
  it('adds the channels to the owner’s Chat, and is only the channels for a member', () => {
    expect(chatTabTotal('owner', 3, channels)).toBe(5);
    expect(chatTabTotal('member', 3, channels)).toBe(2);
    expect(chatTabTotal('owner', 3, null)).toBe(3);
  });
});

describe('roomLabel and channelHint', () => {
  it('says what is new, a mention first', () => {
    const [room] = roomEntries({
      role: 'member',
      privateUnread: 0,
      channels: [channel('shop', { unread: 2 })],
    });
    expect(room && roomLabel(room)).toContain('# shop');
    expect(room && roomLabel(room)).toContain('2');
    const [named] = roomEntries({
      role: 'member',
      privateUnread: 0,
      channels: [channel('shop', { mentions: 1 })],
    });
    expect(named && roomLabel(named)).not.toBe(named && roomLabel({ ...named, mentions: 0 }));
  });

  it('says the count of mentions, that the assistant works there and that only the people picked see it', () => {
    const [room] = roomEntries({
      role: 'owner',
      privateUnread: 0,
      channels: [channel('ops', { mentions: 2, working: true, visibility: 'picked' })],
    }).filter((r) => r.kind === 'channel');
    const label = room ? roomLabel(room, 'en', 'Dusty') : '';
    expect(label).toContain('# ops');
    expect(label).toContain('2');
    expect(label).toContain('Dusty');
    expect(label).not.toBe(room && roomLabel({ ...room, locked: false }, 'en', 'Dusty'));
    expect(room && roomLabel(room, 'nl', 'Dusty')).not.toBe(label);
  });

  it('names the assistant, and tells a talk-only member it doesn’t answer them', () => {
    const mentions = channelHint({ listens: 'mentions', access: null, assistant: 'Dusty' });
    const all = channelHint({ listens: 'all', access: 'ask', assistant: 'Dusty' });
    const talk = channelHint({ listens: 'all', access: 'talk', assistant: 'Dusty' });
    expect(mentions).toContain('Dusty');
    expect(new Set([mentions, all, talk]).size).toBe(3);
  });
});
