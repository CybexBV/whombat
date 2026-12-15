import type { ThreadRow } from '@whombat/client';
import { type ThingSummary, thingHref } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { phonePagesHere } from '../settings/pages';
import {
  chatLine,
  type SearchEntry,
  searchEntries,
  searchMatches,
  searchSettings,
  searchSuggestions,
  searchView,
} from './search';

const thread = (rootId: string, text: string, extra: Partial<ThreadRow> = {}): ThreadRow => ({
  rootId,
  room: 'chat',
  href: `/chat?thread=${rootId}`,
  authorId: 'prn_mara',
  text,
  subject: null,
  replies: null,
  when: '13:52',
  working: false,
  waiting: false,
  settled: null,
  ...extra,
});

const things: ThingSummary[] = [
  {
    id: 'server:pve-02',
    kind: 'server',
    name: 'pve-02',
    icon: 'proxmox',
    status: 'warn',
    reason: 'Running warm',
    facts: [],
    href: thingHref('server', 'pve-02'),
  },
  {
    id: 'connection:con_ha',
    kind: 'connection',
    catalogId: 'homeassistant',
    name: 'Home Assistant',
    icon: 'home',
    status: 'ok',
    facts: [],
    href: thingHref('connection', 'con_ha'),
  },
];

const settings = searchSettings({
  assistant: 'Neo',
  pages: phonePagesHere({ managed: true, news: false, screens: false }),
  services: true,
});

const entries = searchEntries({
  threads: [
    thread('msg_1', 'Why is pve-02 using so much memory?', { waiting: true, replies: '3 replies' }),
    thread('msg_2', 'Is there new firmware for the access points?', { working: true }),
    thread('msg_3', 'The site is slow', { room: 'feedback', replies: '1 reply' }),
  ],
  things,
  settings,
  assistant: 'Neo',
});

const keys = (rows: readonly SearchEntry[]) => rows.map((r) => r.key);

describe('Search (phone-shell-final.md)', () => {
  it('says what a thread waits on in plain words: waiting, working, its replies', () => {
    expect(chatLine(thread('a', 'x', { waiting: true, working: true }), 'Neo')).toBe('Waiting for you');
    expect(chatLine(thread('a', 'x', { working: true }), 'Neo')).toBe('Neo is working');
    expect(chatLine(thread('a', 'x', { replies: '2 replies' }), 'Neo')).toBe('2 replies');
    expect(chatLine(thread('a', 'x'), 'Neo')).toBe('No replies yet');
    expect(chatLine(thread('a', 'x', { room: 'feedback' }), 'Neo')).toContain('Feedback');
  });

  it('finds a chat and the things by any part of a name, grouped Chats then Things', () => {
    const groups = searchMatches(entries, 'PVE');
    expect(groups.map((g) => g.title)).toEqual(['Chats', 'Things']);
    expect(keys(groups[0]?.rows ?? [])).toEqual(['chat:msg_1']);
    expect(keys(groups[1]?.rows ?? [])).toEqual(['thing:server:pve-02']);
    // The server's line says how it is, its logo comes along.
    expect(groups[1]?.rows[0]?.line).toContain('Running warm');
    expect(groups[1]?.rows[0]?.mark).not.toBeNull();
  });

  it('needs every word, and finds a thing by its kind', () => {
    expect(searchMatches(entries, 'pve memory').flatMap((g) => keys(g.rows))).toEqual(['chat:msg_1']);
    expect(searchMatches(entries, 'homeassistant').flatMap((g) => keys(g.rows))).toEqual([
      'thing:connection:con_ha',
    ]);
  });

  it('finds settings and places, in that order: a page each, Usage a page under AI and model', () => {
    const groups = searchMatches(entries, 'notifications');
    expect(groups.map((g) => g.group)).toEqual(['settings']);
    expect(keys(groups[0]?.rows ?? [])).toContain('setting:notifications');
    expect(groups[0]?.rows.find((r) => r.key === 'setting:notifications')?.open).toEqual({
      kind: 'setting',
      target: { kind: 'page', name: 'SettingsNotifications' },
    });
    const usage = searchMatches(entries, 'usage').flatMap((g) => g.rows);
    expect(usage.find((r) => r.key === 'setting:usage')?.open).toEqual({
      kind: 'setting',
      target: { kind: 'page', name: 'Spend' },
    });
    expect(usage.filter((r) => r.key.startsWith('place:'))).toEqual([]);
    // Search itself and the Overview are no places to find.
    const placeKeys = entries.filter((e) => e.group === 'places').map((e) => e.key);
    expect(placeKeys).not.toContain('place:search');
    expect(placeKeys).not.toContain('place:overview');
    expect(placeKeys).toContain('place:connections');
    // The theme is on Look and language now.
    expect(searchMatches(entries, 'theme')[0]?.rows[0]?.open).toEqual({
      kind: 'setting',
      target: { kind: 'page', name: 'SettingsLook' },
    });
    expect(searchMatches(entries, 'files').map((g) => g.group)).toContain('places');
  });

  it('finds Finance as a place only while the phone shows it', () => {
    const base = { threads: [], things: [], settings: [], assistant: 'Neo' };
    const placeKeys = (found: ReturnType<typeof searchEntries>) =>
      found.filter((e) => e.group === 'places').map((e) => e.key);
    expect(placeKeys(searchEntries(base))).not.toContain('place:finance');
    expect(placeKeys(searchEntries({ ...base, finance: true }))).toContain('place:finance');
  });

  it('finds Projects as a place only while it is a tab', () => {
    const base = { threads: [], things: [], settings: [], assistant: 'Neo' };
    const placeKeys = (found: ReturnType<typeof searchEntries>) =>
      found.filter((e) => e.group === 'places').map((e) => e.key);
    expect(placeKeys(searchEntries(base))).not.toContain('place:projects');
    expect(placeKeys(searchEntries({ ...base, projects: true }))).toContain('place:projects');
  });

  it('finds a page by an older name, and the pages under one by theirs', () => {
    const found = (q: string) =>
      searchMatches(entries, q)
        .filter((g) => g.group === 'settings')
        .flatMap((g) => g.rows.map((r) => r.key));
    // Tailscale is Network and access's; the keys a page under What it may do.
    expect(found('tailscale')).toContain('setting:network');
    expect(found('keys')).toEqual(expect.arrayContaining(['setting:may', 'setting:keys']));
    expect(found('digger')).toEqual(expect.arrayContaining(['setting:ai', 'setting:machine']));
    expect(found('audit')).toContain('setting:audit');
    const keysRow = settings.find((s) => s.key === 'keys');
    expect(keysRow?.target).toEqual({ kind: 'page', name: 'SettingsAdvancedPart', params: { part: 'keys' } });
    expect(keysRow?.icon).toBe('part');
    expect(settings.find((s) => s.key === 'running')?.target).toMatchObject({ params: { part: 'running' } });
  });

  it('names the assistant by its name, and has the pages this Whombat shows', () => {
    expect(searchMatches(entries, 'Neo').some((g) => g.group === 'settings')).toBe(true);
    const demo = searchSettings({
      assistant: 'Neo',
      pages: phonePagesHere({ managed: false, news: false, screens: true }),
    });
    expect(demo.map((s) => s.key)).not.toContain('notifications');
    expect(demo.map((s) => s.key)).not.toContain('links');
    expect(demo.map((s) => s.key)).toContain('screens');
    expect(demo.map((s) => s.key)).not.toContain('news');
    // Running only where the Whombat runs services.
    expect(demo.map((s) => s.key)).not.toContain('running');
    const withNews = searchSettings({
      assistant: 'Neo',
      pages: phonePagesHere({ managed: true, news: true, screens: false }),
    });
    expect(withNews.find((s) => s.key === 'news')?.target).toEqual({ kind: 'page', name: 'SettingsNews' });
    const found = searchEntries({ threads: [], things: [], settings: withNews, assistant: 'Neo' });
    expect(searchMatches(found, 'weather').some((g) => g.group === 'settings')).toBe(true);
    expect(demo.find((s) => s.key === 'status')?.target).toEqual({ kind: 'page', name: 'SettingsStatus' });
    expect(demo.find((s) => s.key === 'status')?.icon).toBe('status');
  });

  it('has an empty, a loading, a failed, a no-results and a results state', () => {
    const base = { entries, loading: false, failed: false };
    expect(searchView({ ...base, query: '  ' })).toEqual({ kind: 'empty' });
    expect(searchView({ ...base, query: 'pve', loading: true })).toEqual({ kind: 'loading', query: 'pve' });
    // A failed read shows what the others found, and the failed state only when nothing was found.
    const partly = searchView({ ...base, query: 'pve', failed: true });
    expect(partly.kind === 'results' && [partly.count, partly.partial]).toEqual([2, true]);
    expect(searchView({ ...base, query: 'garden shed', failed: true })).toEqual({ kind: 'failed' });
    expect(searchView({ ...base, query: 'garden shed' })).toEqual({ kind: 'none', query: 'garden shed' });
    const found = searchView({ ...base, query: 'pve' });
    expect(found.kind === 'results' && found.count).toBe(2);
  });

  it('suggests real names: a thing first, then a setting and a place', () => {
    expect(searchSuggestions(entries)).toEqual(['pve-02', 'Notifications', 'Theme']);
    // Only what finds something: without things or a Notifications setting, the theme and Files.
    const look = settings.filter((s) => s.key === 'look');
    const bare = searchEntries({ threads: [], things: [], settings: look, assistant: 'Neo' });
    expect(searchSuggestions(bare)).toEqual(['Theme', 'Files']);
  });

  it('lists a thread once when both rooms’ lists hold it', () => {
    const twice = searchEntries({
      threads: [thread('msg_1', 'pve'), thread('msg_1', 'pve')],
      things: [],
      settings: [],
      assistant: 'Neo',
    });
    expect(twice.filter((e) => e.group === 'chats')).toHaveLength(1);
  });
});
