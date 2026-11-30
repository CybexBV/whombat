import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { channelsSidebar } from './channelsSidebar';
import type { ShellLocation } from './location';

const channel = (id: string, name: string, o: Partial<Channel> = {}): Channel =>
  ({
    id,
    name,
    topic: '',
    archived: false,
    unread: 0,
    mentions: 0,
    assistantListens: 'mentions',
    visibility: 'everyone',
    memberIds: [],
    working: false,
    ...o,
  }) as Channel;

const base = {
  unreadWords: (n: number) => `${n} unread`,
  newChannel: 'New channel',
  locale: 'en',
  assistant: 'Neo',
};
const at = (location: ShellLocation) => location;

describe('the rooms under Chat', () => {
  const channels = [
    channel('cnv_b', 'launch', { unread: 2 }),
    channel('cnv_a', 'general'),
    channel('cnv_o', 'ops', {
      unread: 3,
      mentions: 1,
      working: true,
      visibility: 'picked',
      memberIds: ['prn_sam'],
    }),
    channel('cnv_x', 'old', { archived: true }),
  ];

  it('gives the owner Private first, then the channels by name, then New channel, nested under Chat', () => {
    const s = channelsSidebar({
      ...base,
      channels,
      location: at({ kind: 'room', room: 'chat' }),
      viewer: 'owner',
      privateUnread: 3,
    });
    expect(s?.nested).toBe(true);
    expect(s?.rows.map((r) => [r.kind, r.label])).toEqual([
      ['private', 'Private'],
      ['channel', 'general'],
      ['channel', 'launch'],
      ['channel', 'ops'],
    ]);
    expect(s?.rows[0]).toMatchObject({ selected: true, unread: null, href: '/chat' });
    expect(s?.rows[2]).toMatchObject({ unread: 2, fresh: true, ariaLabel: '# launch, 2 unread' });
    expect(s?.create).toBe('New channel');
    // Private is open, so Chat's count is what waits in the channels.
    expect(s?.total).toBe(5);
  });

  it('shows a mention in the count’s place, the working dot and, for the owner, the lock of a picked channel', () => {
    const s = channelsSidebar({ ...base, channels, location: at({ kind: 'other' }), viewer: 'owner' });
    const ops = s?.rows.find((r) => r.id === 'cnv_o');
    expect(ops).toMatchObject({ mentions: 1, unread: null, working: true, picked: true, fresh: true });
    expect(ops?.ariaLabel).toContain('mentioned you once');
    expect(ops?.ariaLabel).toContain('Neo is working');
    expect(s?.rows.find((r) => r.id === 'cnv_a')).toMatchObject({
      picked: false,
      working: false,
      fresh: false,
    });
  });

  it('gives the open room no count, and keeps its working dot', () => {
    const s = channelsSidebar({
      ...base,
      channels,
      location: at({ kind: 'channel', id: 'cnv_o' }),
      viewer: 'owner',
      privateUnread: 1,
    });
    const ops = s?.rows.find((r) => r.id === 'cnv_o');
    expect(ops).toMatchObject({ selected: true, unread: null, mentions: null, working: true, fresh: false });
    expect(s?.total).toBe(3);
  });

  it('gives a member their channels only, without Private, New channel or locks', () => {
    const s = channelsSidebar({
      ...base,
      channels,
      location: at({ kind: 'channel', id: 'cnv_b' }),
      viewer: 'member',
    });
    expect(s?.rows.map((r) => r.id)).toEqual(['cnv_a', 'cnv_b', 'cnv_o']);
    expect(s?.rows[1]).toMatchObject({ selected: true, unread: null });
    expect(s?.rows.some((r) => r.picked)).toBe(false);
    expect(s?.create).toBeNull();
  });

  it('gives an admin every channel with its lock and New channel, also before the first channel', () => {
    const s = channelsSidebar({ ...base, channels, location: at({ kind: 'other' }), viewer: 'admin' });
    expect(s?.rows.map((r) => r.kind)).not.toContain('private');
    expect(s?.rows.find((r) => r.id === 'cnv_o')?.picked).toBe(true);
    expect(s?.create).toBe('New channel');
    const none = channelsSidebar({ ...base, channels: [], location: at({ kind: 'other' }), viewer: 'admin' });
    expect(none).toMatchObject({ nested: true, rows: [], create: 'New channel' });
  });

  it('leaves the owner’s Chat as it was before the first channel, and shows nothing before the Whombat answers', () => {
    const none = channelsSidebar({ ...base, channels: [], location: at({ kind: 'other' }), viewer: 'owner' });
    expect(none).toMatchObject({ nested: false, rows: [], total: null });
    expect(
      channelsSidebar({ ...base, channels: undefined, location: at({ kind: 'other' }), viewer: 'owner' }),
    ).toBeNull();
  });
});
