/**
 * A recurring report's numbers and the chart Whombat draws from them (Whombat report-threads.md). The agent sends each
 * run's numbers with the `schedule` tool (action `record`); Whombat keeps them on the schedule and draws the same chart
 * every time on the report's card, the first message of its thread. Pure: the numbers' shape, merging a run's numbers
 * in, which ones the chart shows, and the chart itself as a small page (an SVG under a legend, in the theme's colours).
 *
 * A chart has one series of bars (a day's value: green above zero, red below) and at most one line (a running value,
 * such as the month so far). A daily report shows its newest calendar month, one slot per day; any other shows its
 * last points.
 */
import { z } from 'zod';
import { formatLocaleOf } from '../i18n/locale.js';
import { monthName, shortMonthName } from '../text/time.js';
import { Timestamp } from './common.js';

/** Points a report keeps (more than a year of days); the oldest go first. */
export const REPORT_POINTS_MAX = 400;
/** Points one `record` may send (a month and a half: a first run may bring the month's earlier days). */
export const REPORT_RECORD_POINTS_MAX = 62;
/** Points a report that isn't daily shows. */
export const REPORT_RECENT_POINTS = 12;
/** Points a report turn is given back of what earlier runs recorded. */
export const REPORT_CONTEXT_POINTS = 14;

/** One series: its name as the reader sees it (“Saved that day”) and its unit (`€`, `kWh`, `%`; empty: none). */
export const ReportSeries = z.object({
  name: z.string().trim().min(1).max(40),
  unit: z.string().trim().max(8).default(''),
});
export type ReportSeries = z.infer<typeof ReportSeries>;

/** A calendar day, `2026-12-15`. */
export const ReportDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.')
  .refine(
    (d) =>
      !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d),
    {
      message: 'That day doesn’t exist.',
    },
  );

/** One run's numbers: its day, the bar's value and the line's (absent or null: no line that day). */
export const ReportPoint = z.object({
  day: ReportDay,
  bar: z.number().finite(),
  line: z.number().finite().nullable().optional(),
});
export type ReportPoint = z.infer<typeof ReportPoint>;

/** What a report keeps: its series and its points, oldest first, one per day. */
export const ReportNumbers = z.object({
  bars: ReportSeries,
  line: ReportSeries.nullable(),
  points: z.array(ReportPoint).max(REPORT_POINTS_MAX),
  updatedAt: Timestamp,
});
export type ReportNumbers = z.infer<typeof ReportNumbers>;

/** What one `record` sends. */
export interface ReportRecord {
  bars: ReportSeries;
  line?: ReportSeries | null;
  points: readonly ReportPoint[];
}

/**
 * The report's numbers with a run's merged in: a day sent again replaces the kept one, the series take the newest
 * names, and only the newest `REPORT_POINTS_MAX` days stay.
 */
export function mergeReportNumbers(
  kept: ReportNumbers | null,
  record: ReportRecord,
  now: Date | string,
): ReportNumbers {
  const byDay = new Map<string, ReportPoint>();
  for (const p of kept?.points ?? []) byDay.set(p.day, p);
  for (const p of record.points)
    byDay.set(p.day, { day: p.day, bar: p.bar, ...(p.line == null ? {} : { line: p.line }) });
  const points = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-REPORT_POINTS_MAX);
  return {
    bars: record.bars,
    line: record.line === undefined ? (kept?.line ?? null) : record.line,
    points,
    updatedAt: typeof now === 'string' ? now : now.toISOString(),
  };
}

const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** Whether the report comes once a day: two of its newest points are a day apart (a missed run doesn't change it). */
export function reportIsDaily(points: readonly Pick<ReportPoint, 'day'>[]): boolean {
  const recent = points.slice(-8);
  if (recent.length < 2) return true;
  for (let i = 1; i < recent.length; i++)
    if (dayMs((recent[i] as ReportPoint).day) - dayMs((recent[i - 1] as ReportPoint).day) <= DAY_MS)
      return true;
  return false;
}

/** What the chart shows: a daily report's month (`2026-12`, one slot per day), or any other's last points. */
export type ReportWindow =
  | { kind: 'month'; month: string; points: ReportPoint[] }
  | { kind: 'recent'; points: ReportPoint[] };

/** The newest window, or that of `month` (`2026-11`) for a daily report's finished month. */
export function reportWindow(numbers: Pick<ReportNumbers, 'points'>, month?: string): ReportWindow {
  const points = numbers.points;
  if (!reportIsDaily(points)) return { kind: 'recent', points: points.slice(-REPORT_RECENT_POINTS) };
  const shown = month ?? points.at(-1)?.day.slice(0, 7) ?? '';
  return { kind: 'month', month: shown, points: points.filter((p) => p.day.startsWith(shown)) };
}

/**
 * The month a daily report just finished, when this run's numbers start a new one (`2026-11` when the newest day was
 * in November and is now in December); null otherwise.
 */
export function reportMonthFinished(
  before: Pick<ReportNumbers, 'points'> | null,
  after: Pick<ReportNumbers, 'points'>,
): string | null {
  const was = before?.points.at(-1)?.day.slice(0, 7);
  const now = after.points.at(-1)?.day.slice(0, 7);
  if (!was || !now || now <= was || !reportIsDaily(after.points)) return null;
  return was;
}

const CURRENCY = new Set(['€', '$', '£', '¥', '₹', 'CHF', 'kr']);

/** A value with its unit as people write it: `€2.10`, `−€2.10` (`€2,10` in Dutch), `6.2 kWh`, `80%`. */
export function formatReportValue(
  value: number,
  unit: string,
  locale?: string | null,
  /** An axis label: whole amounts without cents (`€10`). */
  options: { axis?: boolean } = {},
): string {
  const money = CURRENCY.has(unit);
  const whole = options.axis && Number.isInteger(value);
  const digits = whole ? 0 : money ? 2 : Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  const number = new Intl.NumberFormat(formatLocaleOf(locale), {
    minimumFractionDigits: money && !whole ? 2 : 0,
    maximumFractionDigits: digits,
  }).format(Math.abs(value));
  const rounded = Number(Math.abs(value).toFixed(digits));
  const sign = value < 0 && rounded !== 0 ? '−' : '';
  if (money) return unit.length === 1 ? `${sign}${unit}${number}` : `${sign}${unit} ${number}`;
  if (!unit) return `${sign}${number}`;
  return unit === '%' ? `${sign}${number}%` : `${sign}${number} ${unit}`;
}

/** `15 Dec` (`15 dec` in Dutch). */
function dayWords(day: string, locale?: string | null): string {
  return `${Number(day.slice(8, 10))} ${shortMonthName(Number(day.slice(5, 7)), locale)}`;
}

/** `December 2026` (`december 2026`). */
export function reportMonthWords(month: string, locale?: string | null): string {
  return `${monthName(Number(month.slice(5, 7)), locale)} ${month.slice(0, 4)}`;
}

/**
 * The card's line under the title: the newest day with its values, `15 Dec · Saved that day −€2.10 · December so far
 * €22.57`; null without numbers.
 */
export function reportSummaryLine(
  numbers: Pick<ReportNumbers, 'bars' | 'line' | 'points'>,
  locale?: string | null,
): string | null {
  const last = numbers.points.at(-1);
  if (!last) return null;
  const parts = [
    dayWords(last.day, locale),
    `${numbers.bars.name} ${formatReportValue(last.bar, numbers.bars.unit, locale)}`,
  ];
  if (numbers.line && last.line != null)
    parts.push(`${numbers.line.name} ${formatReportValue(last.line, numbers.line.unit, locale)}`);
  return parts.join(' · ');
}

/** Escapes text for HTML and SVG. */
function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Round steps for an axis: 1, 2, 2.5 or 5 times a power of ten, about four of them from `min` to `max`. */
function axisTicks(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
  const from = Math.floor(min / step) * step;
  const to = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = from; v <= to + step / 1000; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

/** The two drawings: the reply's width, and a phone's (its text stays readable at about 360 px). */
const SIZES = {
  wide: { w: 680, h: 240, left: 52, every: 5 },
  narrow: { w: 360, h: 220, left: 44, every: 10 },
} as const;
const RIGHT = 12;
const TOP = 14;
const BOTTOM = 24;
const n1 = (v: number) => Number(v.toFixed(1));

/** A first letter upper case: `december 2026` → `December 2026` as a heading. */
const capital = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/**
 * The chart as a page for a ```html block: a legend line, then an SVG of the window's bars and line, in the theme's
 * variables (it follows light and dark), drawn once for the reply's width and once for a phone's. Every bar and dot
 * says its day and value on hover. Null without points.
 */
export function reportChartPage(
  numbers: Pick<ReportNumbers, 'bars' | 'line' | 'points'>,
  options: { locale?: string | null; month?: string } = {},
): string | null {
  const { locale } = options;
  const window = reportWindow(numbers, options.month);
  if (!window.points.length) return null;
  const lineShown = Boolean(numbers.line) && window.points.some((p) => p.line != null);
  const swatch = (color: string) =>
    `<span style="display:inline-block;width:10px;height:10px;background:${color};border-radius:2px;margin-right:4px;vertical-align:-1px"></span>`;
  const anyNegative = window.points.some((p) => p.bar < 0);
  const heading =
    window.kind === 'month'
      ? capital(reportMonthWords(window.month, locale))
      : `${dayWords((window.points[0] as ReportPoint).day, locale)} – ${dayWords((window.points.at(-1) as ReportPoint).day, locale)}`;
  const legend = [
    `<span style="color:var(--foreground);font-weight:600">${esc(heading)}</span>`,
    `<span>${swatch('var(--chart-1)')}${anyNegative ? swatch('var(--destructive)') : ''}${esc(numbers.bars.name)}</span>`,
    ...(lineShown && numbers.line
      ? [
          `<span><span style="display:inline-block;width:12px;height:2px;background:var(--chart-2);margin-right:4px;vertical-align:3px"></span>${esc(numbers.line.name)}</span>`,
        ]
      : []),
  ];
  const label = esc(reportSummaryLine({ ...numbers, points: window.points }, locale) ?? '');
  return [
    '<style>.wr-w{display:block}.wr-n{display:none}@media (max-width:480px){.wr-w{display:none}.wr-n{display:block}}</style>',
    `<div style="display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--muted-foreground);margin-bottom:6px">${legend.join('')}</div>`,
    `<svg class="wr-w" viewBox="0 0 ${SIZES.wide.w} ${SIZES.wide.h}" width="100%" role="img" aria-label="${label}" style="font-family:var(--font-sans);font-size:11px">${chartBody(numbers, window, SIZES.wide, locale)}</svg>`,
    `<svg class="wr-n" viewBox="0 0 ${SIZES.narrow.w} ${SIZES.narrow.h}" width="100%" role="img" aria-label="${label}" style="font-family:var(--font-sans);font-size:11px">${chartBody(numbers, window, SIZES.narrow, locale)}</svg>`,
  ].join('\n');
}

/** The SVG's inside at one size: the axis, a bar per point, the line with its newest value, the day labels. */
function chartBody(
  numbers: Pick<ReportNumbers, 'bars' | 'line' | 'points'>,
  window: ReportWindow,
  size: (typeof SIZES)[keyof typeof SIZES],
  locale?: string | null,
): string {
  const { w: W, h: H, left: LEFT } = size;
  const slots =
    window.kind === 'month'
      ? new Date(Date.UTC(Number(window.month.slice(0, 4)), Number(window.month.slice(5, 7)), 0)).getUTCDate()
      : window.points.length;
  const slotOf = (p: ReportPoint, i: number) =>
    window.kind === 'month' ? Number(p.day.slice(8, 10)) - 1 : i;
  const lineValues = numbers.line
    ? window.points.map((p) => p.line).filter((v): v is number => v != null)
    : [];
  const values = [0, ...window.points.map((p) => p.bar), ...lineValues];
  const ticks = axisTicks(Math.min(...values), Math.max(...values));
  const lo = ticks[0] as number;
  const hi = ticks.at(-1) as number;
  const plotW = W - LEFT - RIGHT;
  const plotH = H - TOP - BOTTOM;
  const y = (v: number) => n1(TOP + ((hi - v) / (hi - lo || 1)) * plotH);
  const slotW = plotW / slots;
  const barW = n1(Math.max(2, slotW * 0.68));
  const cx = (slot: number) => n1(LEFT + slotW * slot + slotW / 2);
  const unit = numbers.bars.unit;
  const lineUnit = numbers.line?.unit ?? unit;

  const svg: string[] = [];
  for (const t of ticks) {
    const ty = y(t);
    svg.push(
      `<line x1="${LEFT}" x2="${W - RIGHT}" y1="${ty}" y2="${ty}" stroke="var(--border)" stroke-width="${t === 0 ? 1.5 : 0.6}"/>`,
      `<text x="${LEFT - 6}" y="${n1(ty + 4)}" text-anchor="end" fill="var(--muted-foreground)">${esc(formatReportValue(t, unit, locale, { axis: true }))}</text>`,
    );
  }
  const zero = y(0);
  window.points.forEach((p, i) => {
    const top = y(Math.max(p.bar, 0));
    const height = Math.max(1, n1(Math.abs(y(p.bar) - zero)));
    const fill = p.bar < 0 ? 'var(--destructive)' : 'var(--chart-1)';
    const label = `${dayWords(p.day, locale)}: ${formatReportValue(p.bar, unit, locale)}`;
    svg.push(
      `<rect x="${n1(cx(slotOf(p, i)) - barW / 2)}" y="${p.bar < 0 ? zero : top}" width="${barW}" height="${height}" rx="2" fill="${fill}"><title>${esc(label)}</title></rect>`,
    );
  });
  // Day labels: a month's 1st and every fifth (tenth on a phone) day, whether it has a bar yet or not; the points of
  // any other window, as many as fit.
  if (window.kind === 'month') {
    for (let day = 1; day <= slots; day++)
      if (day === 1 || day % size.every === 0)
        svg.push(
          `<text x="${cx(day - 1)}" y="${H - 7}" text-anchor="middle" fill="var(--muted-foreground)">${day}</text>`,
        );
  } else {
    const step = Math.max(1, Math.ceil((window.points.length * 44) / plotW));
    window.points.forEach((p, i) => {
      if ((window.points.length - 1 - i) % step !== 0) return;
      svg.push(
        `<text x="${cx(i)}" y="${H - 7}" text-anchor="middle" fill="var(--muted-foreground)">${esc(dayWords(p.day, locale))}</text>`,
      );
    });
  }
  const linePoints = numbers.line
    ? window.points.flatMap((p, i) =>
        p.line == null ? [] : [{ x: cx(slotOf(p, i)), v: p.line, day: p.day }],
      )
    : [];
  if (linePoints.length) {
    svg.push(
      `<polyline points="${linePoints.map((p) => `${p.x},${y(p.v)}`).join(' ')}" fill="none" stroke="var(--chart-2)" stroke-width="2" stroke-linejoin="round"/>`,
    );
    for (const p of linePoints)
      svg.push(
        `<circle cx="${p.x}" cy="${y(p.v)}" r="${W < 500 ? 2.5 : 3}" fill="var(--chart-2)"><title>${esc(`${dayWords(p.day, locale)}: ${formatReportValue(p.v, lineUnit, locale)}`)}</title></circle>`,
      );
    const last = linePoints.at(-1) as (typeof linePoints)[number];
    const end = last.x > W - RIGHT - 60;
    svg.push(
      `<text x="${end ? last.x - 6 : last.x + 6}" y="${n1(y(last.v) - 8)}" text-anchor="${end ? 'end' : 'start'}" fill="var(--chart-2)" font-weight="600">${esc(formatReportValue(last.v, lineUnit, locale))}</text>`,
    );
  }
  return svg.join('');
}
