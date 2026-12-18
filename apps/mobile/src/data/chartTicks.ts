/**
 * Chart x-axis tick thinning shared by server charts and Home energy/day charts.
 * Kept apart from `data/dashboard.ts` so Home builds do not pull Whombat's host/thing dashboard builders.
 */

/**
 * The words along the bottom that fit a chart `width` wide: the first and the last always, the ones between only
 * where they keep a gap to their neighbours. A word is 6.6 wide a letter (11 DM Mono).
 */
export function fitTicks<T extends { index: number; label: string }>(
  ticks: readonly T[],
  x: (index: number) => number,
  charWidth = 6.6,
  gap = 10,
): T[] {
  if (ticks.length <= 2) return [...ticks];
  const width = (t: T) => t.label.length * charWidth;
  const first = ticks[0] as T;
  const last = ticks[ticks.length - 1] as T;
  const lastLeft = x(last.index) - width(last);
  const kept: T[] = [first];
  let right = x(first.index) + width(first);
  for (const t of ticks.slice(1, -1)) {
    const w = width(t);
    const at = x(t.index) - w / 2;
    if (at >= right + gap && at + w + gap <= lastLeft) {
      kept.push(t);
      right = at + w;
    }
  }
  kept.push(last);
  return kept;
}
