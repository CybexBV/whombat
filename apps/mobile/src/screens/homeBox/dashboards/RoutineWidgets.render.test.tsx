/**
 * Temporary changes on the phone when a live hold and a rehearsed one are listed together, as on the web: each hold's
 * Resume and Home's question about it stay with that hold, in either order, and only the rehearsed hold says it switches
 * nothing. The holds are invented; what they hold and what Resume sends is tested in `@whombat/client`
 * (`dashRoutinesReact.test.tsx`).
 */
import {
  type DashHoldRow,
  dashRoutinesWords,
  fillWords,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import { FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import type { DashHoldConfirm } from '@whombat/client/home-box-app/react';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { RoutineWidgets } from './RoutineWidgets';
import type { DashCtx } from './sections';

const W = dashRoutinesWords('en').holds;

const holds = vi.hoisted(() => ({ rows: [] as DashHoldRow[], ask: null as DashHoldConfirm | null }));
vi.mock('@whombat/client/home-box-app/react', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDashHolds: () => ({
    status: 'ready',
    rows: holds.rows,
    rehearsal: holds.rows.some((row) => row.rehearsal),
    busy: null,
    notice: null,
    ask: holds.ask,
    press: () => {},
    confirm: async () => {},
    cancel: () => {},
    dismiss: () => {},
  }),
}));

const LAMP: DashHoldRow = {
  key: 'target:ht_lamp',
  name: 'Reading lamp',
  glyph: 'light',
  lit: false,
  line: 'Kept by someone else',
  until: 'For 20 min more',
  resumes: 'Automatic control resumes in 20 min',
  ends: 1,
  resume: { source: 'target', kind: 'resume', request: {} as never },
  extend: null,
  rehearsal: false,
};
const GARAGE: DashHoldRow = {
  key: 'charging:garage::takeover',
  name: 'Garage',
  glyph: 'charging',
  lit: false,
  line: 'Charging · Taken over by a person',
  until: 'While this visit lasts',
  resumes: null,
  ends: null,
  resume: { source: 'workflow' } as never,
  extend: null,
  rehearsal: true,
};
const askAbout = (row: DashHoldRow): DashHoldConfirm => ({
  key: `${row.key}:resume`,
  text: fillWords(W.review.resume, { name: row.name }),
  confirm: W.review.confirm,
  cancel: W.review.cancel,
});

const ctx: DashCtx = {
  view: FAKE_TWO_CHANNEL_DASHBOARD,
  o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
  w: homeDashboardWords('en'),
  app: null as never,
  api: null as never,
  act: () => {},
  press: null,
  open: () => {},
  still: false,
};

const resumeOf = (row: DashHoldRow) => fillWords(W.resumeOf, { name: row.name });

/** The card on the phone: its lines and its buttons, each in the order a screen reader meets them. */
async function draw(rows: DashHoldRow[], ask: DashHoldConfirm | null = null) {
  holds.rows = rows;
  holds.ask = ask;
  const screen = await renderOnPhone(<RoutineWidgets widget={{ kind: 'holds' }} ctx={ctx} />);
  const texts = screen.texts();
  const at = (text: string) => texts.indexOf(text);
  const buttons = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'button');
  const labels = buttons.map((n) => String(n.props.accessibilityLabel));
  const hint = (label: string) =>
    buttons.find((n) => n.props.accessibilityLabel === label)?.props.accessibilityHint;
  return { screen, texts, at, labels, hint };
}

const count = (texts: string[], text: string) => texts.filter((t) => t === text).length;

describe('Temporary changes with a live hold and a rehearsed one, on the phone', () => {
  it('keeps the first hold’s Resume with it, above the rehearsed hold, which alone says it rehearses', async () => {
    const { screen, texts, at, labels, hint } = await draw([LAMP, GARAGE]);
    expect(labels).toEqual([resumeOf(LAMP), resumeOf(GARAGE)]);
    // The first Resume's words come before the rehearsed hold's name.
    expect(texts.indexOf(W.resume)).toBeGreaterThan(at(LAMP.name));
    expect(texts.indexOf(W.resume)).toBeLessThan(at(GARAGE.name));
    expect(count(texts, W.rehearsal)).toBe(1);
    expect(at(W.rehearsal)).toBeGreaterThan(at(GARAGE.name));
    expect(hint(resumeOf(GARAGE))).toBe(W.rehearsal);
    expect(hint(resumeOf(LAMP))).toBeUndefined();
    await screen.unmount();
  });

  it('asks about the first hold right under it, once, in place of its Resume', async () => {
    const asked = askAbout(LAMP);
    const { screen, texts, at, labels } = await draw([LAMP, GARAGE], asked);
    expect(count(texts, asked.text)).toBe(1);
    expect(at(asked.text)).toBeGreaterThan(at(LAMP.name));
    expect(at(asked.text)).toBeLessThan(at(GARAGE.name));
    expect(labels).toEqual([W.review.confirm, W.review.cancel, resumeOf(GARAGE)]);
    await screen.unmount();
  });

  it('marks a rehearsed first hold and asks about the live one under its own row', async () => {
    const garageFirst = { ...GARAGE, ends: 0, until: 'For 5 min more' };
    const asked = askAbout(LAMP);
    const { screen, texts, at, labels } = await draw([garageFirst, LAMP], asked);
    expect(count(texts, W.rehearsal)).toBe(1);
    expect(at(W.rehearsal)).toBeGreaterThan(at(GARAGE.name));
    expect(at(W.rehearsal)).toBeLessThan(at(LAMP.name));
    expect(count(texts, asked.text)).toBe(1);
    expect(at(asked.text)).toBeGreaterThan(at(LAMP.name));
    expect(labels).toEqual([resumeOf(GARAGE), W.review.confirm, W.review.cancel]);
    await screen.unmount();
  });

  it('keeps one note for a card of rehearsed holds only, and none for a live hold alone', async () => {
    const rehearsed = await draw([GARAGE]);
    expect(count(rehearsed.texts, W.rehearsal)).toBe(1);
    expect(rehearsed.hint(resumeOf(GARAGE))).toBe(W.rehearsal);
    await rehearsed.screen.unmount();
    const asked = askAbout(LAMP);
    const live = await draw([LAMP], asked);
    expect(count(live.texts, W.rehearsal)).toBe(0);
    expect(count(live.texts, asked.text)).toBe(1);
    expect(live.labels).toEqual([W.review.confirm, W.review.cancel]);
    await live.screen.unmount();
  });

  it('never puts a vanished hold’s question under another device', async () => {
    const asked = askAbout({ ...LAMP, key: 'target:ht_gone' });
    const { screen, texts, labels } = await draw([GARAGE, LAMP], asked);
    expect(count(texts, asked.text)).toBe(0);
    expect(labels).toEqual([resumeOf(GARAGE), resumeOf(LAMP)]);
    await screen.unmount();
  });
});
