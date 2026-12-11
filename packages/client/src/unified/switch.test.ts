/**
 * The name's menu and All Whombats' lists when one app holds several Whombats (unified-app.md): what waits where, the
 * menu's rows, the order across Whombats, and the Inbox of every Whombat as one.
 */
import type { NeedsYouItem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { needsYouListView } from '../home/needsYouList';
import { mergeInboxViews } from './merge';
import {
  healthToneFromThings,
  joinNames,
  mergeNewestFirst,
  replyOnPlaceholder,
  shortCount,
  unreachableNames,
  waitingOf,
  whombatLetter,
} from './switch';
import type { WhombatPoolSnapshot } from './types';

const NOW = Date.parse('2026-12-05T10:00:00.000Z');
const TZ = 'Europe/Amsterdam';

function box(device: string, over: Partial<WhombatPoolSnapshot> = {}): WhombatPoolSnapshot {
  return {
    device,
    name: device,
    burrowSlug: device,
    purpose: null,
    accent: 'green',
    isolationRisk: 'standard',
    host: null,
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: null,
    error: null,
    focused: false,
    ...over,
  };
}

const item = (id: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  id,
  kind: 'hint',
  ref: { kind: 'hint', id },
  severity: 'warn',
  title: id,
  body: '',
  at: '2026-12-05T09:00:00.000Z',
  actions: [],
  nature: 'you',
  group: 'you',
  ...over,
});

describe('what waits where', () => {
  it('counts a Whombat’s Needs you from its list, else from what it last said', () => {
    expect(waitingOf(box('home', { waitingCount: 3 }))).toBe(3);
    // A heads-up isn't waiting for the person: only Needs you counts, as the Inbox's badge.
    const needsYou = [item('a'), item('b', { group: 'fyi', nature: 'fyi', severity: 'info' })];
    expect(waitingOf(box('home', { waitingCount: 9, needsYou }))).toBe(1);
  });

  it('draws a letter and a short count', () => {
    expect(whombatLetter('  support')).toBe('S');
    expect(whombatLetter('')).toBe('W');
    expect(shortCount(7)).toBe('7');
    expect(shortCount(120)).toBe('99+');
  });
});

describe('the Whombats that can’t be read now', () => {
  it('names them', () => {
    const boxes = [box('home', { name: 'Home' }), box('lab', { name: 'Lab', status: 'offline' })];
    expect(unreachableNames([...boxes, box('new', { name: 'New', status: 'connecting' })])).toEqual(['Lab']);
  });
});

describe('All Whombats’ lists', () => {
  it('puts several Whombats’ items in one list, newest first, each with its Whombat', () => {
    const merged = mergeNewestFirst(
      [
        { device: 'home', items: [{ id: 'h1', at: '2026-12-05T09:00:00Z' }] },
        {
          device: 'support',
          items: [
            { id: 's1', at: '2026-12-05T09:30:00Z' },
            { id: 's2', at: null },
          ],
        },
      ],
      (i) => i.at,
    );
    expect(merged.map((m) => [m.device, m.item.id])).toEqual([
      ['support', 's1'],
      ['home', 'h1'],
      ['support', 's2'],
    ]);
  });

  it('joins names and says who answers where', () => {
    expect(joinNames(['Dusty'])).toBe('Dusty');
    expect(joinNames(['Dusty', 'Neo', 'Dusty'])).toBe('Dusty and Neo');
    expect(joinNames(['Dusty', 'Neo', 'Banjo'], 'nl')).toBe('Dusty, Neo en Banjo');
    const reply = replyOnPlaceholder('Neo', 'Support');
    expect(reply).toContain('Neo');
    expect(reply).toContain('Support');
  });

  it('makes one Inbox of every Whombat’s, group by group, each row keeping its Whombat', () => {
    const view = (assistant: string, items: NeedsYouItem[]) =>
      needsYouListView({ needsYou: [], needsYouList: items }, { now: NOW, timeZone: TZ, assistant });
    const home = view('Dusty', [
      item('disk', { title: 'Disk full', at: '2026-12-05T08:00:00.000Z' }),
      item('look', { group: 'assistant', title: 'Looking at the router' }),
    ]);
    const support = view('Neo', [
      item('refund', { title: 'Refund?', at: '2026-12-05T09:30:00.000Z' }),
      item('down', {
        title: 'Mail is down',
        severity: 'bad',
        nature: 'problem',
        at: '2026-12-05T07:00:00.000Z',
      }),
      item('ticket', { group: 'assistant', title: 'Answering a ticket' }),
    ]);
    const merged = mergeInboxViews([
      { device: 'home', assistant: 'Dusty', view: home },
      { device: 'support', assistant: 'Neo', view: support },
    ]);
    const you = merged.groups.find((g) => g.key === 'you');
    // What isn't working first, then the newest.
    expect(you?.rows.map((r) => [r.device, r.row.title])).toEqual([
      ['support', 'Mail is down'],
      ['support', 'Refund?'],
      ['home', 'Disk full'],
    ]);
    expect(you?.rows[0]?.key).toBe('support:down');
    expect(merged.count).toBe(home.count + support.count);
    const onIt = merged.groups.find((g) => g.key === 'assistant');
    expect(onIt?.label).toContain('Dusty');
    expect(onIt?.label).toContain('Neo');
    expect(onIt?.rows).toHaveLength(2);
    // Settled is always there, at the end.
    expect(merged.groups.at(-1)?.key).toBe('settled');
    expect(merged.empty).toBe(false);
  });

  it('derives sidebar health tones from home.overview.things', () => {
    expect(healthToneFromThings(undefined)).toBeNull();
    expect(healthToneFromThings([])).toBe('ok');
    expect(healthToneFromThings([{ status: 'ok' }, { status: 'learning' }])).toBe('ok');
    expect(healthToneFromThings([{ status: 'ok' }, { status: 'warn' }])).toBe('warn');
    expect(healthToneFromThings([{ status: 'warn' }, { status: 'offline' }])).toBe('bad');
    expect(healthToneFromThings([{ status: 'bad' }])).toBe('bad');
  });
});
