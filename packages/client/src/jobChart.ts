/**
 * The numbers in a job's report (docs/app/decisions/job-result.md), read from the lines T3 Code is asked for so the web
 * and the phone draw the same chart from them: “Before and after” (`- Find a flight number: 1.3 s -> 0.02 s`, under
 * the goal when the person gave one) as bars, “Over time” (`- 1 Dec: 4.2 s`) as a line. Every bar is a share of its own
 * row's larger value, as rows with other units can't share a scale. A line that isn't in that shape makes no row; the
 * caller keeps the report's own text for it. Pure.
 */

/** At most this many rows show; the report's own text keeps the rest. */
export const JOB_ROWS_MAX = 6;
/** A line needs this many points to be one, and shows at most the newest `JOB_TREND_MAX`. */
const TREND_MIN = 3;
export const JOB_TREND_MAX = 60;
/** A change smaller than this share of the first value reads as the same. */
const SAME = 0.02;

/** One row of “Before and after”. */
export interface JobMeasure {
  label: string;
  /** The values as T3 Code wrote them. */
  before: string;
  after: string;
  /** The bars' lengths, 0 to 1. */
  beforeShare: number;
  afterShare: number;
  /** Where the person's goal is on this row's scale; null without one. */
  goalShare: number | null;
  change: 'better' | 'worse' | 'same';
}

/** The goal the person gave: this many percent less (or more). */
export interface JobGoal {
  percent: number;
  less: boolean;
}

export interface JobMeasures {
  rows: JobMeasure[];
  goal: JobGoal | null;
  /** What the report says of the numbers (how they were measured). */
  note: string | null;
  /** Lines were left out: too many, or not a before and after. */
  partial: boolean;
}

export interface JobTrend {
  /** Oldest first; `share` is the height, 0 to 1. */
  points: { label: string; value: string; share: number }[];
  note: string | null;
  partial: boolean;
}

/** What turns a unit into the smallest of its kind; units that aren't here compare only with themselves. */
const UNITS: Readonly<Record<string, readonly [kind: string, factor: number]>> = {
  µs: ['time', 0.001],
  ms: ['time', 1],
  s: ['time', 1000],
  sec: ['time', 1000],
  second: ['time', 1000],
  seconds: ['time', 1000],
  min: ['time', 60_000],
  minute: ['time', 60_000],
  minutes: ['time', 60_000],
  h: ['time', 3_600_000],
  hour: ['time', 3_600_000],
  hours: ['time', 3_600_000],
  b: ['size', 1],
  bytes: ['size', 1],
  kb: ['size', 1e3],
  kib: ['size', 1024],
  mb: ['size', 1e6],
  mib: ['size', 1024 ** 2],
  gb: ['size', 1e9],
  gib: ['size', 1024 ** 3],
  tb: ['size', 1e12],
};

interface Value {
  text: string;
  n: number;
  unit: string;
}

/** `1,304` is a thousand and more, `1,3` a Dutch one point three. */
function numberOf(raw: string): number {
  const s = raw.replace(/[\s\u00a0\u202f]/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ''));
  return Number(s.replace(',', '.'));
}

const VALUE = '([€$£]?)\\s?(\\d[\\d.,]*)\\s?(%|[a-zA-Zµ][a-zA-Zµ/]*)?';

function readValue(currency: string | undefined, digits: string | undefined, unit: string | undefined) {
  const clean = (digits ?? '').replace(/[.,]+$/, '');
  const n = numberOf(clean);
  if (!clean || !Number.isFinite(n)) return null;
  const spaced = unit && unit !== '%' ? ` ${unit}` : (unit ?? '');
  return { text: `${currency ?? ''}${clean}${spaced}`, n, unit: currency || (unit ?? '') } satisfies Value;
}

/** The two on one scale, or null when their units don't compare. */
function onOneScale(a: Value, b: Value): [number, number] | null {
  const ua = UNITS[a.unit.toLowerCase()];
  const ub = UNITS[b.unit.toLowerCase()];
  if (ua && ub) return ua[0] === ub[0] ? [a.n * ua[1], b.n * ub[1]] : null;
  return a.unit === b.unit ? [a.n, b.n] : null;
}

const plain = (s: string) => s.replace(/\*\*|`/g, '').trim();
const ROW = new RegExp(`^(.+?)\\s*:\\s*${VALUE}\\s*(?:→|->|=>|–>)\\s*${VALUE}\\s*(.*)$`, 'u');
const POINT = new RegExp(`^(.+?)\\s*:\\s*${VALUE}\\s*$`, 'u');
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const GOAL = /^\s*(?:[-*+]\s+)?goal\s*:\s*(.*)$/i;

function goalOf(text: string): JobGoal | null {
  const m =
    /(\d{1,4})\s*%\s*(less|lower|faster|quicker|smaller|fewer|shorter|cheaper|more|higher|larger|longer)/i.exec(
      text,
    );
  if (!m) return null;
  const less = !/more|higher|larger|longer/i.test(m[2] ?? '');
  const percent = Number(m[1]);
  return percent > 0 && (!less || percent <= 100) ? { percent, less } : null;
}

function measureOf(line: string, goal: JobGoal | null): JobMeasure | null {
  const m = ROW.exec(plain(line));
  if (!m?.[1]) return null;
  const first = readValue(m[2], m[3], m[4]);
  const after = readValue(m[5], m[6], m[7]);
  if (!first || !after) return null;
  // “1.3 -> 0.02 s”: the first takes the second's unit.
  const before = first.unit
    ? first
    : { ...first, unit: after.unit, text: readValue(m[5], m[3], m[7])?.text ?? first.text };
  const scaled = onOneScale(before, after);
  if (!scaled) return null;
  const [b, a] = scaled;
  const top = Math.max(b, a);
  const share = (v: number) => (top > 0 ? v / top : 0);
  const higher = /higher is better/i.test(m[8] ?? '');
  const moved = b === 0 ? a !== 0 : Math.abs(a - b) / b >= SAME;
  // A goal of “80% less” says nothing of a row where more is better.
  const target = goal && goal.less !== higher ? b * (1 + (goal.less ? -1 : 1) * (goal.percent / 100)) : null;
  return {
    label: m[1].trim(),
    before: before.text,
    after: after.text,
    beforeShare: share(b),
    afterShare: share(a),
    goalShare: target !== null && top > 0 && target <= top ? share(target) : null,
    change: !moved ? 'same' : a > b === higher ? 'better' : 'worse',
  };
}

/** A section's lines apart: its bullets, its goal and the words around them. */
function linesOf(body: string) {
  const rows: string[] = [];
  const words: string[] = [];
  let goal: JobGoal | null = null;
  for (const line of body.split('\n')) {
    const g = GOAL.exec(line);
    const bullet = BULLET.exec(line);
    if (g) goal = goalOf(g[1] ?? '') ?? goal;
    else if (bullet?.[1]) rows.push(bullet[1]);
    else if (line.trim()) words.push(line.trim());
  }
  return { rows, goal, note: words.join(' ') || null };
}

/** “Before and after” as bars; null when no line is one. */
export function jobMeasures(body: string): JobMeasures | null {
  const { rows, goal, note } = linesOf(body);
  const read = rows.flatMap((r) => measureOf(r, goal) ?? []);
  if (!read.length) return null;
  const shown = read.slice(0, JOB_ROWS_MAX);
  return {
    rows: shown,
    goal: goal && shown.some((r) => r.goalShare !== null) ? goal : null,
    note,
    partial: shown.length < rows.length,
  };
}

/** “Over time” as a line; null with fewer than three points or when their units differ. */
export function jobTrend(body: string): JobTrend | null {
  const { rows, note } = linesOf(body);
  const read = rows.flatMap((r) => {
    const m = POINT.exec(plain(r));
    const value = m ? readValue(m[2], m[3], m[4]) : null;
    return m?.[1] && value ? [{ label: m[1].trim(), value }] : [];
  });
  const first = read[0];
  if (!first || read.length < TREND_MIN) return null;
  const scaled = read.map((p) => onOneScale(first.value, p.value)?.[1] ?? null);
  if (scaled.some((v) => v === null)) return null;
  const from = Math.max(0, read.length - JOB_TREND_MAX);
  const values = (scaled as number[]).slice(from);
  const top = Math.max(...values);
  return {
    points: read.slice(from).map((p, i) => ({
      label: p.label,
      value: p.value.text,
      share: top > 0 ? (values[i] as number) / top : 0,
    })),
    note,
    partial: from > 0 || read.length < rows.length,
  };
}
