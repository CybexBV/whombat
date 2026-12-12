/**
 * A home's problems in All Whombats' Inbox (multi-box.md): its rows from its health, the Inbox with them among the
 * Whombats' rows, when a home is read again, and Search across Whombats.
 */
import type { NeedsYouItem, SearchResult } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import type { HomeHealth } from '../boxHealth';
import { needsYouListView } from '../home/needsYouList';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import type { HomeConnectionState } from '../homeBoxApp/connection';
import { allSearchView, askDeviceOf, type BoxSearchRead } from './allSearch';
import { homeHealthChanged, homeInboxRows, homeStandIn } from './homeRows';
import { watchHomeHealth } from './homeWatch';
import { mergeInboxViews } from './merge';

const LINDEN = { box: 'hb_linden', name: 'Linden' };
const NOW = new Date('2026-12-11T15:00:00.000Z');
const TZ = 'Europe/Amsterdam';

const fine: HomeHealth = { devices: { notResponding: 0, batteryLow: 0 }, joinsWaiting: 0, paused: null };

describe('a home’s rows in the Inbox', () => {
  it('says nothing for a home that is fine or can’t say', () => {
    expect(homeInboxRows(LINDEN, null)).toEqual([]);
    expect(homeInboxRows(LINDEN, fine)).toEqual([]);
    // Below Home API 2.8 the overview has no health counts.
    expect(homeInboxRows(LINDEN, { ...fine, devices: null })).toEqual([]);
  });

  it('counts devices not responding and with a low battery in one row, the split on its second line', () => {
    const [row, ...rest] = homeInboxRows(LINDEN, { ...fine, devices: { notResponding: 1, batteryLow: 1 } });
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ key: 'home:hb_linden:devices', kind: 'devices', group: 'you', path: '' });
    expect(row?.title).toContain('2');
    expect(row?.body).toContain('1');
    expect(row?.body).toContain('·');
    expect(row?.label).toContain('Linden');
    expect(row?.hint).toContain('Linden');
  });

  it('names the one person waiting when it knows them, and counts several', () => {
    const one = homeInboxRows(LINDEN, { ...fine, joinsWaiting: 1, joinNames: ['Noor'] });
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ kind: 'joins', group: 'you', path: '/people' });
    expect(one[0]?.title).toContain('Noor');
    const nameless = homeInboxRows(LINDEN, { ...fine, joinsWaiting: 1 });
    expect(nameless[0]?.title).not.toContain('Noor');
    const two = homeInboxRows(LINDEN, { ...fine, joinsWaiting: 2, joinNames: ['Noor', 'Sam'] });
    expect(two[0]?.title).toContain('2');
    expect(two[0]?.title).not.toContain('Noor');
  });

  it('makes a pause a heads-up with since when and by whom', () => {
    const [row] = homeInboxRows(
      LINDEN,
      { ...fine, paused: { since: '2026-12-11T13:02:00.000Z', by: 'Mara' } },
      { now: NOW, timeZone: TZ, locale: 'en' },
    );
    expect(row).toMatchObject({ kind: 'paused', group: 'fyi', at: '2026-12-11T13:02:00.000Z', path: '' });
    expect(row?.title).toContain('14:02');
    expect(row?.body).toContain('Mara');
  });

  it('keeps one row per kind, in the order devices, joins, pause, in Dutch too', () => {
    const health: HomeHealth = {
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 3,
      paused: { since: null, by: null },
    };
    expect(homeInboxRows(LINDEN, health).map((r) => r.kind)).toEqual(['devices', 'joins', 'paused']);
    const nl = homeInboxRows(LINDEN, health, { locale: 'nl' });
    expect(nl.map((r) => r.title)).not.toEqual(homeInboxRows(LINDEN, health).map((r) => r.title));
    expect(nl[0]?.label).toContain('Linden');
  });

  it('tells the owner of late backups in Needs you, opening Settings; none yet and an update gone back stay out', () => {
    const late = homeInboxRows(
      LINDEN,
      {
        ...fine,
        box: { backup: { state: 'late', lastAt: '2026-12-08T02:10:00.000Z' }, updateWentBack: true },
      },
      { now: NOW, timeZone: TZ, locale: 'en' },
    );
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({
      key: 'home:hb_linden:backup',
      kind: 'backup',
      group: 'you',
      tone: 'warn',
      path: '/settings',
      hint: 'Opens Settings on Linden',
    });
    expect(late[0]?.body).toContain('8 December');
    for (const backup of [
      { state: 'ok', lastAt: '2026-12-11T02:10:00.000Z' },
      { state: 'none', lastAt: null },
    ] as const)
      expect(homeInboxRows(LINDEN, { ...fine, box: { backup, updateWentBack: true } })).toEqual([]);
  });

  it('stands in a group with no buttons, by its key', () => {
    const [row] = homeInboxRows(LINDEN, { ...fine, joinsWaiting: 1 });
    if (!row) throw new Error('no row');
    const standIn = homeStandIn(row);
    expect(standIn.id).toBe(row.key);
    expect(standIn.buttons).toEqual([]);
    expect(standIn.href).toBeNull();
  });
});

const item = (id: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  id,
  kind: 'hint',
  ref: { kind: 'hint', id },
  severity: 'warn',
  title: id,
  body: '',
  at: '2026-12-11T09:00:00.000Z',
  actions: [],
  nature: 'you',
  group: 'you',
  ...over,
});

const view = (assistant: string, items: NeedsYouItem[]) =>
  needsYouListView({ needsYou: items, needsYouList: items }, { now: NOW, timeZone: TZ, assistant });

describe('the Inbox with homes', () => {
  const homes = homeInboxRows(LINDEN, {
    devices: { notResponding: 1, batteryLow: 0 },
    joinsWaiting: 0,
    paused: { since: '2026-12-11T13:02:00.000Z', by: 'Mara' },
  });

  it('puts a home’s rows in their groups, after what isn’t working, and counts what needs the person', () => {
    const work = view('Dusty', [
      item('refund', { title: 'Refund?' }),
      item('down', { title: 'Mail is down', severity: 'bad', nature: 'problem' }),
    ]);
    const merged = mergeInboxViews([{ device: 'work', assistant: 'Dusty', view: work }], 'en', homes);
    const you = merged.groups.find((g) => g.key === 'you');
    expect(you?.entries.map((e) => e.key)).toEqual(['work:down', 'home:hb_linden:devices', 'work:refund']);
    // The Whombats' rows keep their own list.
    expect(you?.rows.map((r) => r.key)).toEqual(['work:down', 'work:refund']);
    expect(you?.homes.map((h) => h.kind)).toEqual(['devices']);
    expect(you?.count).toBe(work.count + 1);
    const fyi = merged.groups.find((g) => g.key === 'fyi');
    expect(fyi?.entries.map((e) => e.key)).toEqual(['home:hb_linden:paused']);
    expect(fyi?.folded).toBe(true);
    // A heads-up never counts.
    expect(merged.count).toBe(work.count + 1);
    expect(merged.empty).toBe(false);
    expect(merged.groups.at(-1)?.key).toBe('settled');
  });

  it('shows a home’s rows when no Whombat has anything', () => {
    const quiet = view('Dusty', []);
    const merged = mergeInboxViews([{ device: 'work', assistant: 'Dusty', view: quiet }], 'en', homes);
    expect(merged.empty).toBe(false);
    expect(merged.groups.map((g) => g.key)).toEqual(['you', 'fyi', 'settled']);
    expect(merged.groups[0]?.label).toBeTruthy();
    expect(mergeInboxViews([{ device: 'work', assistant: 'Dusty', view: quiet }]).empty).toBe(true);
  });
});

describe('when a home is read again', () => {
  const message = (m: Extract<HomeLiveEvent, { type: 'message' }>['message']): HomeLiveEvent => ({
    type: 'message',
    seq: 1,
    message: m,
  });

  it('reads again on health, joins, people, a pause or a new session, never on readings', () => {
    expect(homeHealthChanged({ type: 'read_again', why: 'reopened' })).toBe(true);
    expect(homeHealthChanged(message({ kind: 'changed', what: ['health'] }))).toBe(true);
    expect(homeHealthChanged(message({ kind: 'changed', what: ['joins'] }))).toBe(true);
    expect(homeHealthChanged(message({ kind: 'changed', what: ['rules', 'scenes'] }))).toBe(false);
    expect(
      homeHealthChanged(
        message({ kind: 'control', paused: true, since: '2026-12-11T13:02:00.000Z', by: 'Mara' }),
      ),
    ).toBe(true);
    expect(homeHealthChanged(message({ kind: 'join_waiting', join: 'hj_1' as never, name: 'Noor' }))).toBe(
      true,
    );
    expect(homeHealthChanged(message({ kind: 'values', changes: [] } as never))).toBe(false);
    // The home's own backups and updates: its settings changed, or the box said its update or last backup.
    expect(homeHealthChanged(message({ kind: 'changed', what: ['settings'] }))).toBe(true);
    expect(
      homeHealthChanged(
        message({ kind: 'box', version: '0.1.23', updates: 'went_back', lastBackup: null } as never),
      ),
    ).toBe(true);
  });
});

/** A connection the test opens, closes and speaks through. */
function fakeConnection(role: 'owner' | 'member' = 'owner') {
  let state: HomeConnectionState = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const live = new Set<(event: HomeLiveEvent) => void>();
  const retry = vi.fn();
  const open: HomeConnectionState = {
    phase: 'open',
    you: { person: 'hp_1', name: 'Mara', role } as never,
    route: 'own_link' as never,
    api: { major: 2, minor: 8 } as never,
    reach: null,
  };
  return {
    retry,
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    session: () => null,
    onLive(listener: (event: HomeLiveEvent) => void) {
      live.add(listener);
      return () => live.delete(listener);
    },
    set(next: 'open' | 'closed') {
      state =
        next === 'open'
          ? open
          : { phase: 'closed', why: 'unreachable', since: NOW.toISOString(), retryAt: null };
      for (const l of [...listeners]) l();
    },
    say(event: HomeLiveEvent) {
      for (const l of [...live]) l(event);
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('watching a home while the Inbox shows', () => {
  it('reads when the session opens, again on what changed, once for a burst, and stops', async () => {
    const connection = fakeConnection();
    let answer: HomeHealth | null = fine;
    const read = vi.fn(async (_api: unknown, _o: { owner: boolean }) => answer);
    const heard: HomeHealth[] = [];
    const watch = watchHomeHealth(connection, (h) => heard.push(h), { read });
    expect(read).not.toHaveBeenCalled();
    connection.set('open');
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[1].owner).toBe(true);
    // Readings say nothing new; a burst of changes is read once more after the read that runs.
    connection.say({ type: 'message', seq: 2, message: { kind: 'values', changes: [] } as never });
    connection.say({ type: 'message', seq: 3, message: { kind: 'changed', what: ['health'] } });
    connection.say({ type: 'message', seq: 4, message: { kind: 'changed', what: ['joins'] } });
    await flush();
    await flush();
    expect(read).toHaveBeenCalledTimes(3);
    // A read that couldn't say leaves the last answer standing.
    answer = null;
    watch.refresh();
    await flush();
    expect(heard).toHaveLength(3);
    watch.stop();
    connection.say({ type: 'read_again', why: 'gap' });
    await flush();
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('asks for joins only as the owner, and tries a closed session again on refresh', async () => {
    const connection = fakeConnection('member');
    const read = vi.fn(async (_api: unknown, _o: { owner: boolean }) => fine);
    const watch = watchHomeHealth(connection, () => {}, { read });
    watch.refresh();
    expect(connection.retry).toHaveBeenCalledTimes(1);
    connection.set('open');
    await flush();
    expect(read.mock.calls[0]?.[1].owner).toBe(false);
    // A drop and a new session read again.
    connection.set('closed');
    connection.set('open');
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    watch.stop();
  });
});

const result = (id: string, createdAt: string): SearchResult => ({
  id,
  type: 'MESSAGE',
  where: '#general',
  authorId: 'pr_1' as never,
  snippet: id,
  citedAs: null,
  link: { kind: 'thread', id } as never,
  createdAt,
  status: null,
});

describe('Search across Whombats', () => {
  const read = (device: string, over: Partial<BoxSearchRead<string>> = {}): BoxSearchRead<string> => ({
    device,
    results: [],
    things: [],
    loading: false,
    failed: false,
    ...over,
  });

  it('puts chats newest first across Whombats and things in the Whombats’ order, each tagged', () => {
    const reads = new Map([
      ['work', read('work', { results: [result('a', '2026-12-10T10:00:00Z')], things: ['pve-02'] })],
      ['home', read('home', { results: [result('b', '2026-12-11T10:00:00Z')], things: ['router'] })],
    ]);
    const v = allSearchView({ q: 'pve', order: ['work', 'home'], reads, keyOf: (t) => t });
    expect(v.state).toBe('results');
    expect(v.chats.map((c) => c.key)).toEqual(['home:b', 'work:a']);
    expect(v.things.map((t) => t.key)).toEqual(['work:pve-02', 'home:router']);
    expect(v.total).toBe(4);
  });

  it('says empty, loading, nothing found, and which Whombats failed', () => {
    const reads = new Map([
      ['work', read('work', { loading: true })],
      ['home', read('home', { failed: true })],
    ]);
    expect(allSearchView({ q: ' ', order: ['work'], reads, keyOf: String }).state).toBe('empty');
    const loading = allSearchView({ q: 'x', order: ['work', 'home'], reads, keyOf: String });
    expect(loading.state).toBe('loading');
    expect(loading.failed).toEqual(['home']);
    const done = new Map([['work', read('work')]]);
    expect(allSearchView({ q: 'x', order: ['work'], reads: done, keyOf: String }).state).toBe('none');
    // A read for the words before is still searching for these, and what it found then doesn't show.
    const behind = new Map([['work', { ...read('work'), q: 'pv', results: [result('m1', '2026-12-10')] }]]);
    const lag = allSearchView({ q: 'pve', order: ['work'], reads: behind, keyOf: String });
    expect([lag.state, lag.total]).toEqual(['loading', 0]);
  });

  it('asks the Whombat picked, else the one new chats go to, else the first', () => {
    expect(askDeviceOf(['work', 'home'], 'home', 'work')).toBe('home');
    expect(askDeviceOf(['work', 'home'], 'gone', 'home')).toBe('home');
    expect(askDeviceOf(['work', 'home'], null, null)).toBe('work');
    expect(askDeviceOf([], null, null)).toBeNull();
  });
});
