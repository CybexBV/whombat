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
  unifiedSwitchMenu,
  unreachableNames,
  waitingElsewhere,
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

  it('counts the other Whombats beside the open one, and nothing in All Whombats', () => {
    const boxes = [box('home', { waitingCount: 1 }), box('support', { waitingCount: 2 }), box('lab')];
    expect(waitingElsewhere(boxes, 'home')).toBe(2);
    expect(waitingElsewhere(boxes, 'support')).toBe(1);
    expect(waitingElsewhere(boxes, null)).toBe(0);
  });

  it('draws a letter and a short count', () => {
    expect(whombatLetter('  support')).toBe('S');
    expect(whombatLetter('')).toBe('W');
    expect(shortCount(7)).toBe('7');
    expect(shortCount(120)).toBe('99+');
  });
});

describe('the name’s menu', () => {
  const boxes = [
    box('home', { name: 'Home', waitingCount: 1 }),
    box('support', { name: 'Support', waitingCount: 2 }),
    box('lab', { name: 'Lab', status: 'offline' }),
  ];

  it('puts All Whombats first, then each Whombat with its state and what waits there', () => {
    const menu = unifiedSwitchMenu(boxes, 'home');
    expect(menu.all.here).toBe(false);
    expect(menu.all.waiting).toBe(3);
    expect(menu.rows.map((r) => [r.device, r.here, r.waiting, r.online])).toEqual([
      ['home', true, 1, true],
      ['support', false, 2, true],
      ['lab', false, 0, false],
    ]);
    expect(menu.rows[0]?.line).toContain('This Whombat');
    expect(menu.rows[0]?.line).toContain('1 waiting for you');
    expect(menu.rows[2]?.line).toBe('Offline');
    // Another Whombat's count is beside its row: its line says the state alone, its label says both.
    expect(menu.rows[1]?.line).toBe('Online');
    expect(menu.rows[1]?.label).toContain('2 waiting for you');
    expect(menu.elsewhere).toBe(2);
    expect(menu.buttonLabel).toContain('Home');
    expect(menu.buttonLabel).toContain('2');
    const nl = unifiedSwitchMenu(boxes, 'home', 'nl-NL');
    expect(nl.all.label).toBe('Alle Whombats');
    expect(nl.rows[0]?.line).toContain('Deze Whombat');
  });

  it('ticks All Whombats while it is open, with nothing elsewhere', () => {
    const menu = unifiedSwitchMenu(boxes, null);
    expect(menu.all.here).toBe(true);
    expect(menu.elsewhere).toBe(0);
    expect(menu.rows.some((r) => r.here)).toBe(false);
    expect(menu.all.line).toContain('3');
  });

  it('names the Whombats that can’t be read now', () => {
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

  it('derives sidebar health tones from home.overview.things and reflects them in the switcher menu', () => {
    expect(healthToneFromThings(undefined)).toBeNull();
    expect(healthToneFromThings([])).toBe('ok');
    expect(healthToneFromThings([{ status: 'ok' }, { status: 'learning' }])).toBe('ok');
    expect(healthToneFromThings([{ status: 'ok' }, { status: 'warn' }])).toBe('warn');
    expect(healthToneFromThings([{ status: 'warn' }, { status: 'offline' }])).toBe('bad');
    expect(healthToneFromThings([{ status: 'bad' }])).toBe('bad');

    const menu = unifiedSwitchMenu(
      [
        box('home', { name: 'Home', healthTone: 'warn' }),
        box('lab', { name: 'Lab', healthTone: 'bad' }),
        box('cabin', { name: 'Cabin', status: 'offline', healthTone: 'bad' }),
      ],
      'home',
    );
    expect(menu.rows[0]?.health).toBe('warn');
    expect(menu.rows[0]?.label).toContain('Needs attention');
    expect(menu.rows[1]?.health).toBe('bad');
    expect(menu.rows[1]?.label).toContain('Has a problem');
    expect(menu.rows[2]?.online).toBe(false);
    expect(menu.rows[2]?.label).not.toContain('Has a problem');
  });
});
