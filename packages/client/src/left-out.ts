import type { SkippedItem } from '@whombat/protocol/session';

/**
 * What the answers on screen left out: list items only a newer app can show (`items`) and whether a strictly decoded
 * answer didn't match (`needsNewer`).
 */
export interface LeftOut {
  items: number;
  needsNewer: boolean;
}

const hiddenBySource = new Map<string, number>();
const strictFailures = new Set<string>();
const leftOutListeners = new Set<() => void>();
let leftOutNow: LeftOut = { items: 0, needsNewer: false };

function publishLeftOut() {
  let items = 0;
  for (const n of hiddenBySource.values()) items += n;
  const needsNewer = strictFailures.size > 0;
  if (items === leftOutNow.items && needsNewer === leftOutNow.needsNewer) return;
  leftOutNow = { items, needsNewer };
  for (const l of [...leftOutListeners]) l();
}

export const leftOut = {
  get: (): LeftOut => leftOutNow,
  subscribe(listener: () => void): () => void {
    leftOutListeners.add(listener);
    return () => {
      leftOutListeners.delete(listener);
    };
  },
  /** Leaving the screen that asked: a security view it couldn't read belongs to that screen. */
  clearStrict() {
    if (strictFailures.size === 0) return;
    strictFailures.clear();
    publishLeftOut();
  },
  /** Leaving a Whombat: nothing it sent counts any more. */
  reset() {
    hiddenBySource.clear();
    strictFailures.clear();
    publishLeftOut();
  },
};

/**
 * A tolerantly decoded answer from `source`: how many list items it left out (0 clears the source).
 */
export function noteSkipped(source: string, skipped: readonly SkippedItem[]): void {
  const dropped = skipped.filter((s) => s.action === 'dropped');
  const n = dropped.length;
  if (n > 0) {
    if (hiddenBySource.get(source) !== n)
      console.warn(
        `whombat: left out ${n} item${n === 1 ? '' : 's'} of ${source} this app can't read`,
        dropped.map((s) => `${s.path.join('.')} = ${JSON.stringify(s.value)}`),
      );
    hiddenBySource.set(source, n);
  } else if (!hiddenBySource.delete(source)) return;
  publishLeftOut();
}

/** A strictly decoded answer from `source`: whether it didn't match. */
export function noteStrict(source: string, failed: boolean): void {
  if (failed) {
    if (strictFailures.has(source)) return;
    strictFailures.add(source);
  } else if (!strictFailures.delete(source)) return;
  publishLeftOut();
}
