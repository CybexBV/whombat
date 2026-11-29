/**
 * Dusty's day off (docs/decisions/painted-dusty.md): when nothing in the Inbox needs the person, it shows Dusty doing
 * something fun, a different painting each day, as a small reward for clearing it. Pure and self-contained, so the web,
 * the phones and their tests all agree on today's picture.
 */

/** The paintings any day of the year can show. */
export const DAILY_EVERYDAY = [
  'fishing',
  'juggling',
  'banjo',
  'kite',
  'campfire',
  'telescope',
  'easel',
  'knitting',
  'skateboard',
  'carrot',
  'baking',
  'yoga',
  'dancing',
  'deckchair',
  'bubbles',
  'plane',
  'unicycle',
  'birdhouse',
  'birdie',
  'hoop',
] as const;

/** The seasonal paintings, by the months (1–12) they join the others in. */
export const DAILY_SEASONAL = {
  snowman: [12, 1, 2],
  sandcastle: [6, 7, 8],
  leaves: [9, 10, 11],
  pumpkin: [10],
} as const satisfies Record<string, readonly number[]>;

export type DailyEveryday = (typeof DAILY_EVERYDAY)[number];
export type DailySeasonal = keyof typeof DAILY_SEASONAL;
export type DailyFigure = DailyEveryday | DailySeasonal;

/** Every daily painting, everyday ones first. */
export const DAILY_FIGURES = [
  ...DAILY_EVERYDAY,
  ...(Object.keys(DAILY_SEASONAL) as DailySeasonal[]),
] as const satisfies readonly DailyFigure[];

/** A calendar day: the year, the month (1–12) and the day of the month (1–31). */
export interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

/** The paintings a month shows, in a fixed order. */
export function dailyFiguresIn(month: number): DailyFigure[] {
  const seasonal = (Object.keys(DAILY_SEASONAL) as DailySeasonal[]).filter((name) =>
    (DAILY_SEASONAL[name] as readonly number[]).includes(month),
  );
  return [...DAILY_EVERYDAY, ...seasonal];
}

/** A small seeded random number generator (mulberry32): the same seed always gives the same order. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A number for a short text (FNV-1a), to seed the order with. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The order of one round of a month's paintings: every one once, shuffled by the month and the round. */
function round(year: number, month: number, index: number): DailyFigure[] {
  const order = dailyFiguresIn(month);
  const next = random(hash(`dusty-daily:${year}-${month}:${index}`));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j] as DailyFigure, order[i] as DailyFigure];
  }
  return order;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * A day's painting within its month, before a new month's first round is checked against the month before. Each month
 * goes through its paintings in rounds, so every one shows before any shows again; when a round starts with the one
 * the round before ended on, its first two change places, so no painting shows two days running.
 */
function inMonth(
  year: number,
  month: number,
  day: number,
): { order: DailyFigure[]; at: number; round: number } {
  const count = dailyFiguresIn(month).length;
  const index = Math.floor((day - 1) / count);
  const at = (day - 1) % count;
  const order = round(year, month, index);
  if (index > 0 && order[0] === round(year, month, index - 1)[count - 1]) {
    [order[0], order[1]] = [order[1] as DailyFigure, order[0] as DailyFigure];
  }
  return { order, at, round: index };
}

/** The painting a calendar day shows: the same for everyone that day, on every device. */
export function dailyFigureOn({ year, month, day }: CalendarDay): DailyFigure {
  const here = inMonth(year, month, day);
  // A month's first round starts after the month before ended: not with the painting shown the evening before.
  if (here.round === 0 && here.at <= 1) {
    const before = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
    const last = inMonth(before.year, before.month, daysInMonth(before.year, before.month));
    if (here.order[0] === last.order[last.at]) {
      [here.order[0], here.order[1]] = [here.order[1] as DailyFigure, here.order[0] as DailyFigure];
    }
  }
  return here.order[here.at] as DailyFigure;
}

/** Today's painting on the device's own clock; it changes at the device's midnight. */
export function dailyFigureAt(now: Date): DailyFigure {
  if (Number.isNaN(now.getTime())) return DAILY_EVERYDAY[0];
  return dailyFigureOn({ year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() });
}
