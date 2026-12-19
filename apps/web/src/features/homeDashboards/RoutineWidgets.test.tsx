/**
 * Temporary changes on the web when a live hold and a rehearsed one are listed together: each hold's Resume and Home's
 * question about it stay with that hold, in either order, and only the rehearsed hold says it switches nothing. The
 * holds are invented; what they hold and what Resume sends is tested in `@whombat/client` (`dashRoutinesReact.test.tsx`).
 */
import { render } from '@testing-library/react';
import {
  type DashHoldRow,
  dashRoutinesWords,
  fillWords,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import { FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import type { DashHoldConfirm } from '@whombat/client/home-box-app/react';
import { describe, expect, it, vi } from 'vitest';
import type { DashCtx } from './dashboardSections';
import { RoutineWidgets } from './RoutineWidgets';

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
  link: () => ({ to: '/', search: {} }),
  homeLights: null,
  canSwitch: true,
};

function draw(rows: DashHoldRow[], ask: DashHoldConfirm | null = null) {
  holds.rows = rows;
  holds.ask = ask;
  const { container } = render(<RoutineWidgets widget={{ kind: 'holds' }} ctx={ctx} />);
  const card = container.querySelector('[data-dash-widget="holds"]') as HTMLElement;
  const row = (r: DashHoldRow) => card.querySelector(`[data-dash-hold="${r.key}"]`) as HTMLElement;
  const resume = (r: DashHoldRow) =>
    card.querySelector(`[data-dash-hold-resume="${r.key}"]`) as HTMLElement | null;
  const question = () => card.querySelectorAll('[data-dash-hold-ask]');
  const rehearsalNotes = () => (card.textContent ?? '').split(W.rehearsal).length - 1;
  return { card, row, resume, question, rehearsalNotes };
}

/** Whether `a` comes before `b` on the page. */
const before = (a: Element | null, b: Element | null) =>
  !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe('Temporary changes with a live hold and a rehearsed one', () => {
  it('keeps the first hold’s Resume and Home’s question with it, above the rehearsed hold', () => {
    const shown = draw([LAMP, GARAGE]);
    expect(before(shown.row(LAMP), shown.resume(LAMP))).toBe(true);
    expect(before(shown.resume(LAMP), shown.row(GARAGE))).toBe(true);
    // Only the rehearsed hold says so; the live one doesn't, and there is no note for the whole card.
    expect(shown.row(GARAGE).textContent).toContain(W.rehearsal);
    expect(shown.row(LAMP).textContent).not.toContain(W.rehearsal);
    expect(shown.rehearsalNotes()).toBe(1);
    const note = shown.resume(GARAGE)?.getAttribute('aria-describedby');
    expect(note && shown.card.querySelector(`[id="${note}"]`)?.textContent).toBe(W.rehearsal);
    expect(shown.resume(LAMP)?.hasAttribute('aria-describedby')).toBe(false);
  });

  it('asks about the first hold right under it, once, in place of its Resume', () => {
    const shown = draw([LAMP, GARAGE], askAbout(LAMP));
    const asked = shown.question();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.textContent).toContain('Reading lamp');
    expect(before(shown.row(LAMP), asked[0] ?? null)).toBe(true);
    expect(before(asked[0] ?? null, shown.row(GARAGE))).toBe(true);
    expect(shown.resume(LAMP)).toBeNull();
    expect(shown.resume(GARAGE)).not.toBeNull();
    expect(shown.card.querySelectorAll('button')).toHaveLength(3);
  });

  it('marks a rehearsed first hold and asks about the live one under its own row', () => {
    const garageFirst = { ...GARAGE, ends: 0, until: 'For 5 min more' };
    const shown = draw([garageFirst, LAMP], askAbout(LAMP));
    expect(shown.row(garageFirst).textContent).toContain(W.rehearsal);
    expect(shown.row(LAMP).textContent).not.toContain(W.rehearsal);
    expect(shown.rehearsalNotes()).toBe(1);
    expect(before(shown.resume(garageFirst), shown.row(LAMP))).toBe(true);
    const asked = shown.question();
    expect(asked).toHaveLength(1);
    expect(before(shown.row(LAMP), asked[0] ?? null)).toBe(true);
    expect(shown.resume(LAMP)).toBeNull();
  });

  it('keeps one note for a card of rehearsed holds only, and none for a live hold alone', () => {
    const rehearsed = draw([GARAGE]);
    expect(rehearsed.rehearsalNotes()).toBe(1);
    expect(rehearsed.row(GARAGE).textContent).not.toContain(W.rehearsal);
    const note = rehearsed.resume(GARAGE)?.getAttribute('aria-describedby');
    expect(note && rehearsed.card.querySelector(`[id="${note}"]`)?.textContent).toContain(W.rehearsal);
    const live = draw([LAMP], askAbout(LAMP));
    expect(live.rehearsalNotes()).toBe(0);
    expect(live.question()).toHaveLength(1);
    expect(live.resume(LAMP)).toBeNull();
  });

  it('never puts a vanished hold’s question under another device', () => {
    const shown = draw([GARAGE, LAMP], askAbout({ ...LAMP, key: 'target:ht_gone' }));
    expect(shown.question()).toHaveLength(0);
    expect(shown.resume(LAMP)).not.toBeNull();
    expect(shown.resume(GARAGE)).not.toBeNull();
  });
});
