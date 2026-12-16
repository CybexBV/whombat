import { describe, expect, it } from 'vitest';
import {
  formatReportValue,
  mergeReportNumbers,
  REPORT_POINTS_MAX,
  type ReportNumbers,
  ReportPoint,
  reportChartPage,
  reportMonthFinished,
  reportSummaryLine,
  reportWindow,
} from './report-numbers';

const bars = { name: 'Saved that day', unit: '€' };
const line = { name: 'December so far', unit: '€' };
const at = '2026-12-15T21:05:00.000Z';

function numbers(points: ReportNumbers['points']): ReportNumbers {
  return { bars, line, points, updatedAt: at };
}

describe('mergeReportNumbers', () => {
  it('replaces a day sent again, keeps the days in order and the newest names', () => {
    const kept = numbers([
      { day: '2026-12-03', bar: 20.25, line: 20.25 },
      { day: '2026-12-04', bar: 7.34, line: 27.59 },
    ]);
    const merged = mergeReportNumbers(
      kept,
      {
        bars: { name: 'Saved', unit: '€' },
        points: [
          { day: '2026-12-05', bar: -0.6, line: 26.99 },
          { day: '2026-12-04', bar: 7, line: 27.25 },
        ],
      },
      at,
    );
    expect(merged.points.map((p) => [p.day, p.bar])).toEqual([
      ['2026-12-03', 20.25],
      ['2026-12-04', 7],
      ['2026-12-05', -0.6],
    ]);
    expect(merged.bars.name).toBe('Saved');
    // A record without a line keeps the line it had.
    expect(merged.line).toEqual(line);
    expect(mergeReportNumbers(kept, { bars, line: null, points: [] }, at).line).toBeNull();
  });

  it('keeps only the newest days', () => {
    const start = Date.UTC(2025, 0, 1);
    const points = Array.from({ length: REPORT_POINTS_MAX + 5 }, (_, i) => ({
      day: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      bar: i,
    }));
    const merged = mergeReportNumbers(null, { bars, points }, at);
    expect(merged.points).toHaveLength(REPORT_POINTS_MAX);
    expect(merged.points[0]?.bar).toBe(5);
  });

  it('refuses a day that doesn’t exist', () => {
    expect(ReportPoint.safeParse({ day: '2026-02-30', bar: 1 }).success).toBe(false);
    expect(ReportPoint.safeParse({ day: '15-12-2026', bar: 1 }).success).toBe(false);
  });
});

describe('what the chart shows', () => {
  it('shows a daily report’s newest month, also after a missed run, and a weekly one’s last points', () => {
    const daily = numbers([
      { day: '2026-11-30', bar: 1 },
      { day: '2026-12-01', bar: 2 },
      { day: '2026-12-02', bar: 3 },
    ]);
    expect(reportWindow(daily)).toMatchObject({ kind: 'month', month: '2026-12' });
    expect(reportWindow(daily).points).toHaveLength(2);
    expect(reportWindow(daily, '2026-11').points).toHaveLength(1);
    const weekly = numbers(
      Array.from({ length: 15 }, (_, i) => ({
        day: new Date(Date.UTC(2026, 8, 7) + i * 7 * 86_400_000).toISOString().slice(0, 10),
        bar: i,
      })),
    );
    expect(reportWindow(weekly)).toMatchObject({ kind: 'recent' });
    expect(reportWindow(weekly).points).toHaveLength(12);
  });

  it('says which month a daily report just finished', () => {
    const november = numbers([
      { day: '2026-11-29', bar: 1 },
      { day: '2026-11-30', bar: 1 },
    ]);
    const december = mergeReportNumbers(november, { bars, points: [{ day: '2026-12-01', bar: 2 }] }, at);
    expect(reportMonthFinished(november, december)).toBe('2026-11');
    expect(reportMonthFinished(december, december)).toBeNull();
    expect(reportMonthFinished(null, december)).toBeNull();
  });
});

describe('formatReportValue', () => {
  it('writes money, units and the minus sign as people do', () => {
    expect(formatReportValue(-2.1, '€', 'en')).toBe('−€2.10');
    expect(formatReportValue(22.57, '€', 'nl')).toBe('€22,57');
    expect(formatReportValue(6.2, 'kWh', 'en')).toBe('6.2 kWh');
    expect(formatReportValue(80, '%', 'en')).toBe('80%');
    expect(formatReportValue(-0.001, '€', 'en')).toBe('€0.00');
    expect(formatReportValue(-10, '€', 'en', { axis: true })).toBe('−€10');
  });
});

describe('the card', () => {
  const december = numbers([
    { day: '2026-12-03', bar: 20.25, line: 20.25 },
    { day: '2026-12-08', bar: 10.52, line: 37.48 },
    { day: '2026-12-14', bar: -2.37, line: 24.67 },
    { day: '2026-12-15', bar: -2.1, line: 22.57 },
  ]);

  it('says the newest day’s values', () => {
    expect(reportSummaryLine(december, 'en')).toBe('15 Dec · Saved that day −€2.10 · December so far €22.57');
    expect(reportSummaryLine(numbers([]), 'en')).toBeNull();
  });

  it('draws a slot for every day of the month in the theme’s colours, with each day’s value on hover', () => {
    const page = reportChartPage(december, { locale: 'en' }) as string;
    expect(page).toContain('December 2026');
    // Drawn twice: for the reply's width and for a phone's.
    expect(page.match(/<rect /g)).toHaveLength(8);
    expect(page).toContain('>€10</text>');
    expect(page).toContain('var(--destructive)');
    expect(page).toContain('<title>15 Dec: −€2.10</title>');
    expect(page).toContain('<polyline');
    expect(page).not.toMatch(/#[0-9a-f]{6}/i);
    expect(reportChartPage(numbers([]))).toBeNull();
  });

  it('escapes the agent’s names', () => {
    const page = reportChartPage({ ...december, bars: { name: '<b>Saved</b>', unit: '€' } }) as string;
    expect(page).not.toContain('<b>');
  });
});
