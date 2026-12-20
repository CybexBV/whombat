import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  channelFavourites,
  channelGroups,
  channelGroupWords,
  channelPrefsKey,
  parseChannelPrefs,
  serializeChannelPrefs,
  toggleChannelFavourite,
  toggleChannelGroup,
  togglePrivateFavourite,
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

  it('only reads and writes the flags and distinct conversation ids', () => {
    const local = {
      collapsed: true,
      privateFavourite: 'yes',
      favouriteIds: ['cnv_ops', 'cnv_ops', 0, null, {}, 'cnv_', 'msg_ops', 'cnv_a b', 'cnv_news'],
      name: 'Lab',
      message: 'Hello',
    };
    const expected = { collapsed: true, favouriteIds: ['cnv_ops', 'cnv_news'] };
    expect(parseChannelPrefs(JSON.stringify(local))).toEqual(expected);
    const extra = { ...local, privateFavourite: false, favouriteIds: ['cnv_ops', 'Lab', 'cnv_news'] };
    expect(JSON.parse(serializeChannelPrefs(extra))).toEqual(expected);
  });

  it('keeps a private favourite separate from shared ids, including across saves and folds', () => {
    const old = parseChannelPrefs('{"collapsed":false,"favouriteIds":["cnv_private"]}');
    const pinned = togglePrivateFavourite(old);
    expect(pinned).toEqual({ ...old, privateFavourite: true });
    const folded = toggleChannelGroup(toggleChannelFavourite(pinned, 'cnv_ops'));
    const saved = parseChannelPrefs(serializeChannelPrefs(folded));
    expect(saved).toEqual({
      collapsed: true,
      favouriteIds: ['cnv_private', 'cnv_ops'],
      privateFavourite: true,
    });
    expect(parseChannelPrefs(serializeChannelPrefs(togglePrivateFavourite(saved)))).toEqual({
      collapsed: true,
      favouriteIds: ['cnv_private', 'cnv_ops'],
    });
    expect(old).toEqual({ collapsed: false, favouriteIds: ['cnv_private'] });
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
  it('keeps headings in order without granting private access from a saved favourite', () => {
    const prefs = { collapsed: false, favouriteIds: [], privateFavourite: true };
    const shared = channel('cnv_help', 'help', 1);
    const view = channelGroups([
      { device: 'offline', channels: undefined, keepEmpty: true, prefs },
      { device: 'home', channels: [], privateUnread: 0 },
      { device: 'member', channels: [shared], prefs },
      { device: 'empty', channels: [], keepEmpty: true, prefs },
      { device: 'owner', channels: null, privateUnread: 2, prefs },
    ]);
    expect(view.groups.map((g) => [g.device, g.privateRow?.unread, g.rows.length, g.unread])).toEqual([
      ['offline', undefined, 0, 0],
      ['home', 0, 0, 0],
      ['member', undefined, 1, 1],
      ['empty', undefined, 0, 0],
      ['owner', 2, 0, 2],
    ]);
    expect(channelFavourites(view.groups).map((row) => row.device)).toEqual(['owner']);
    expect(view.unread).toBe(1);
  });

  it('counts private and shared unread once per folded group and keeps shortcuts in group order', () => {
    const shared = channel('cnv_private', 'private', 3);
    const prefs = { collapsed: true, favouriteIds: [shared.id], privateFavourite: true };
    const lab = { device: 'lab', channels: [shared, shared], privateUnread: 2, prefs };
    const view = channelGroups([lab, lab, { ...lab, device: 'support', privateUnread: 0 }]);
    expect(view.groups.map((g) => [g.collapsed, g.unread])).toEqual([
      [true, 5],
      [true, 3],
    ]);
    expect(view.unread).toBe(6);
    const [first, second] = view.groups;
    expect(view.favourites).toEqual([first?.rows[0], second?.rows[0]]);
    const shortcuts = channelFavourites(view.groups);
    expect(shortcuts).toEqual([first?.privateRow, first?.rows[0], second?.privateRow, second?.rows[0]]);
    expect(new Set(shortcuts.map((row) => row.key)).size).toBe(4);
    expect(first?.privateRow).toMatchObject({ device: 'lab', unread: 2, favourite: true });
  });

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
      { device: 'empty', channels: [visible], privateUnread: 1, prefs },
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
    expect(w.allPrivateChats).toBe(locale === 'nl' ? 'Alle privéchats' : 'All private chats');
    expect(w.private).toBe(locale === 'nl' ? 'Privé' : 'Private');
    const pin = w.privateFavouriteLabel('Lab', false);
    const unpin = w.privateFavouriteLabel('Lab', true);
    expect(pin).not.toBe(unpin);
    for (const label of [w.privateOn('Lab'), pin, unpin]) {
      expect(label).toContain(w.private);
      expect(label).toContain('Lab');
      expect(label).not.toMatch(/[#{}]/);
    }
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
