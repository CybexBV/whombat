import { describe, expect, it } from 'vitest';
import {
  type CalendarDay,
  DAILY_EVERYDAY,
  DAILY_FIGURES,
  DAILY_SEASONAL,
  dailyFigureAt,
  dailyFigureOn,
  dailyFiguresIn,
} from './daily';

/** Every calendar day from the first to the last year, in order. */
function days(from: number, to: number): CalendarDay[] {
  const out: CalendarDay[] = [];
  for (let t = Date.UTC(from, 0, 1); t < Date.UTC(to + 1, 0, 1); t += 86_400_000) {
    const d = new Date(t);
    out.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
  }
  return out;
}

const YEARS = days(2026, 2036);

describe('daily Dusty', () => {
  it('lists every painting once', () => {
    expect(new Set(DAILY_FIGURES).size).toBe(DAILY_FIGURES.length);
    expect(DAILY_FIGURES.length).toBe(DAILY_EVERYDAY.length + Object.keys(DAILY_SEASONAL).length);
  });

  it('shows a seasonal painting only in its months', () => {
    expect(dailyFiguresIn(12)).toContain('snowman');
    expect(dailyFiguresIn(7)).not.toContain('snowman');
    expect(dailyFiguresIn(10)).toEqual(expect.arrayContaining(['pumpkin', 'leaves']));
    for (const day of YEARS) {
      expect(dailyFiguresIn(day.month)).toContain(dailyFigureOn(day));
    }
  });

  it('never shows the same painting two days running', () => {
    for (let i = 1; i < YEARS.length; i++) {
      const before = YEARS[i - 1] as CalendarDay;
      const day = YEARS[i] as CalendarDay;
      expect(dailyFigureOn(day), `${day.year}-${day.month}-${day.day}`).not.toBe(dailyFigureOn(before));
    }
  });

  it('shows every painting of a month before any shows again', () => {
    for (const day of YEARS.filter((d) => d.day === 1)) {
      const count = dailyFiguresIn(day.month).length;
      const first = Array.from({ length: count }, (_, i) => dailyFigureOn({ ...day, day: i + 1 }));
      expect(new Set(first).size).toBe(count);
    }
  });

  it('gives everyone the same painting on a day, and another order each month', () => {
    expect(dailyFigureOn({ year: 2026, month: 11, day: 29 })).toBe(
      dailyFigureOn({ year: 2026, month: 11, day: 29 }),
    );
    const month = (m: number) =>
      Array.from({ length: 10 }, (_, i) => dailyFigureOn({ year: 2027, month: m, day: i + 1 }));
    expect(month(3)).not.toEqual(month(4));
  });

  it('follows the device clock, and survives a broken date', () => {
    expect(dailyFigureAt(new Date(2026, 10, 29, 23, 59))).toBe(
      dailyFigureOn({ year: 2026, month: 11, day: 29 }),
    );
    expect(DAILY_FIGURES).toContain(dailyFigureAt(new Date(Number.NaN)));
  });
});
