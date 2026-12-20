import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  channelGroups,
  channelGroupWords,
  channelPrefsKey,
  parseChannelPrefs,
  serializeChannelPrefs,
  toggleChannelFavourite,
  toggleChannelGroup,
} from './channelGroups';

function channel(id: string, name: string, unread: number): Channel {
  return {
    id,
    name,
    slug: name,
    unread,
    mentions: 0,
    topic: '',
    assistantListens: 'mentions',
    archived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    lastMessageAt: null,
    visibility: 'everyone',
    memberIds: [],
    working: false,
    notify: 'all',
  };
}

describe('channel preferences', () => {
  it('keeps viewers and Whombats apart and waits for an account', () => {
    const key = channelPrefsKey('lab', 'acc_mara');
    expect(key).toBeTruthy();
    expect(key).not.toBe(channelPrefsKey('support', 'acc_mara'));
    expect(key).not.toBe(channelPrefsKey('lab', 'acc_noor'));
    expect(channelPrefsKey('lab', undefined)).toBeNull();
    expect(channelPrefsKey('lab', 'prn_mara')).toBeNull();
    expect(channelPrefsKey('', 'acc_mara')).toBeNull();
  });

  it('starts expanded without favourites when the saved value is missing or damaged', () => {
    for (const raw of [null, '{', '[]', 'null', 'true', '{"collapsed":"yes","favouriteIds":"cnv_x"}']) {
      expect(parseChannelPrefs(raw)).toEqual({ collapsed: false, favouriteIds: [] });
    }
  });

  it('only reads and writes the flag and distinct conversation ids', () => {
    const local = {
      collapsed: true,
      favouriteIds: ['cnv_ops', 'cnv_ops', 0, null, {}, 'cnv_', 'msg_ops', 'cnv_a b', 'cnv_news'],
      name: 'Lab',
      message: 'Hello',
    };
    const expected = { collapsed: true, favouriteIds: ['cnv_ops', 'cnv_news'] };
    expect(parseChannelPrefs(JSON.stringify(local))).toEqual(expected);
    const extra = { ...local, favouriteIds: ['cnv_ops', 'Lab', 'cnv_news'] };
    expect(JSON.parse(serializeChannelPrefs(extra))).toEqual(expected);
  });

  it('toggles a group and individual favourites independently without changing the saved value', () => {
    const first = toggleChannelFavourite(parseChannelPrefs(), 'cnv_ops');
    const next = toggleChannelFavourite(toggleChannelGroup(first), 'cnv_news');
    const last = toggleChannelFavourite(parseChannelPrefs(serializeChannelPrefs(next)), 'cnv_ops');
    expect(first).toEqual({ collapsed: false, favouriteIds: ['cnv_ops'] });
    expect(next).toEqual({ collapsed: true, favouriteIds: ['cnv_ops', 'cnv_news'] });
    expect(last).toEqual({ collapsed: true, favouriteIds: ['cnv_news'] });
    expect(toggleChannelGroup(last).collapsed).toBe(false);
  });
});

describe('channels in All Whombats', () => {
  it('keeps favourites in their groups and lists them together even when a group is collapsed', () => {
    const news = channel('cnv_news', 'news', 1);
    const help = { ...channel('cnv_help', 'help', 2), mentions: 3, working: true };
    const other = channel('cnv_help', 'help', 4);
    const prefs = { collapsed: true, favouriteIds: [news.id, help.id] };
    const view = channelGroups([
      { device: 'support', channels: [news, help, news], prefs },
      { device: 'lab', channels: [other, news], prefs: { collapsed: false, favouriteIds: [other.id] } },
      { device: 'lab', channels: [other] },
    ]);
    expect(view.groups.map((g) => [g.device, g.collapsed, g.unread])).toEqual([
      ['support', true, 3],
      ['lab', false, 5],
    ]);
    expect(view.groups[0]?.rows.map((r) => r.channel)).toEqual([help, news]);
    expect(view.groups[1]?.rows.map((r) => r.favourite)).toEqual([true, false]);
    expect(view.favourites.map((r) => [r.device, r.channel])).toEqual([
      ['support', help],
      ['support', news],
      ['lab', other],
    ]);
    expect(new Set(view.favourites.map((r) => r.key)).size).toBe(3);
    expect(view.unread).toBe(8);
  });

  it('uses only live rows after renames, archiving, loss of access or an unavailable Whombat', () => {
    const visible = channel('cnv_a', 'renamed', 1);
    const archived = { ...channel('cnv_b', 'old', 6), archived: true };
    const prefs = { collapsed: false, favouriteIds: ['cnv_a', 'cnv_b', 'cnv_gone'] };
    const view = channelGroups([
      { device: 'lab', channels: [archived, visible], prefs },
      { device: 'other', channels: [archived], prefs },
      { device: 'offline', channels: undefined, prefs },
      { device: 'empty', channels: [], prefs },
    ]);
    expect(view.favourites.map((r) => r.channel)).toEqual([visible]);
    expect(view.groups.map((g) => g.device)).toEqual(['lab']);
    expect(view.unread).toBe(1);
    expect(channelGroups([{ device: 'lab', channels: [], prefs }])).toEqual({
      groups: [],
      favourites: [],
      unread: 0,
    });
  });

  it.each(['en', 'nl'])('names the destination on rows, actions and composers in %s', (locale) => {
    const w = channelGroupWords(locale);
    expect(w.favourites).toBe(locale === 'nl' ? 'Favorieten' : 'Favourites');
    expect(w.groupLabel('Lab', true)).toContain('Lab');
    expect(w.groupLabel('Lab', true)).not.toBe(w.groupLabel('Lab', false));
    const add = w.favouriteLabel('news', 'Lab', false);
    const remove = w.favouriteLabel('news', 'Lab', true);
    expect(add).not.toBe(remove);
    for (const label of [
      add,
      remove,
      w.channelOn('news', 'Lab'),
      w.replyIn('news', 'Lab'),
      w.messageIn('news', 'Lab'),
    ]) {
      expect(label).toContain('#news');
      expect(label).toContain('Lab');
      expect(label).not.toContain('{');
    }
  });
});
