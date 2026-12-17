/* Today's line --------------------------------------------------------------------------------------------------- */

/** Today's line in a box of 0–1 each way: the points read so far, and where the day has got to. */
export interface DashSpark {
  points: readonly (readonly [number, number])[];
  /** How far the day is (0–1): the rest is drawn dotted. */
  now: number;
}

/** A day's series as a sparkline: nulls skipped, scaled to its own low and high. Null with fewer than two points. */
export function dashSpark(series: readonly (number | null)[], length: number): DashSpark | null {
  const read: [number, number][] = [];
  series.forEach((v, i) => {
    if (v !== null && Number.isFinite(v)) read.push([i, v]);
  });
  if (read.length < 2) return null;
  const span = Math.max(1, length - 1);
  const values = read.map(([, v]) => v);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const range = hi - lo || 1;
  const last = read[read.length - 1]?.[0] ?? 0;
  return {
    points: read.map(([i, v]) => [i / span, (v - lo) / range] as const),
    now: Math.min(1, last / span),
  };
}
