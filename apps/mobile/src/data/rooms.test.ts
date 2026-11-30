/** The Chat tab's rooms on the phone (members-channels.md): their order, which shows, the tab's count, the hint. */
import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  channelHint,
  chatTabTotal,
  NEW_CHANNEL,
  PRIVATE_ROOM,
  roomEntries,
  roomLabel,
  shownRoom,
  showsRooms,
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
    expect(showsRooms(rooms)).toBe(false);
    expect(showsRooms(roomEntries({ role: 'owner', privateUnread: 0, channels: [] }))).toBe(true);
  });

  it('speaks Dutch', () => {
    const rooms = roomEntries({ role: 'owner', privateUnread: 0, channels: [], locale: 'nl' });
    expect(rooms[0]?.label).toBe('Privé');
  });
});

describe('shownRoom', () => {
  const rooms = roomEntries({ role: 'owner', privateUnread: 0, channels: [channel('shop')] });

  it('keeps the chosen room while it is there, else the first', () => {
    expect(shownRoom(rooms, 'cnv_shop')?.key).toBe('cnv_shop');
    expect(shownRoom(rooms, 'cnv_gone')?.key).toBe(PRIVATE_ROOM);
    expect(shownRoom(rooms, NEW_CHANNEL)?.key).toBe(PRIVATE_ROOM);
  });

  it('is none for a member without channels', () => {
    expect(shownRoom(roomEntries({ role: 'member', privateUnread: 0, channels: [] }), null)).toBeNull();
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
