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
    ...o,
  }) as Channel;

const base = {
  unreadWords: (n: number) => `${n} unread`,
  newChannel: 'New channel',
  locale: 'en',
};
const at = (location: ShellLocation) => location;

describe('the sidebar’s channels', () => {
  const channels = [
    channel('cnv_b', 'launch', { unread: 2 }),
    channel('cnv_a', 'general'),
    channel('cnv_x', 'old', { archived: true }),
  ];

  it('gives the owner Private first, then the channels by name, then New channel', () => {
    const s = channelsSidebar({
      ...base,
      channels,
      location: at({ kind: 'room', room: 'chat' }),
      owner: true,
      privateUnread: 3,
    });
    expect(s?.rows.map((r) => [r.kind, r.label])).toEqual([
      ['private', 'Private'],
      ['channel', 'general'],
      ['channel', 'launch'],
    ]);
    expect(s?.rows[0]).toMatchObject({ selected: true, unread: null, href: '/chat' });
    expect(s?.rows[2]).toMatchObject({ unread: 2, ariaLabel: '# launch, 2 unread' });
    expect(s?.create).toBe('New channel');
  });

  it('gives a member the channels only, the open one without its count', () => {
    const s = channelsSidebar({
      ...base,
      channels,
      location: at({ kind: 'channel', id: 'cnv_b' }),
      owner: false,
    });
    expect(s?.rows.map((r) => r.id)).toEqual(['cnv_a', 'cnv_b']);
    expect(s?.rows[1]).toMatchObject({ selected: true, unread: null });
    expect(s?.create).toBeNull();
  });

  it('shows the owner only New channel before the first channel, and nothing before the Whombat answers', () => {
    const none = channelsSidebar({ ...base, channels: [], location: at({ kind: 'other' }), owner: true });
    expect(none?.rows).toEqual([]);
    expect(none?.create).toBe('New channel');
    expect(
      channelsSidebar({ ...base, channels: undefined, location: at({ kind: 'other' }), owner: true }),
    ).toBeNull();
  });
});
