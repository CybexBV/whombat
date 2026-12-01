/**
 * Bounded summariser input that samples a long conversation evenly.
 *
 * When the transcript of the part being summarised is longer than the summariser may read, keeping only its
 * start and end hides everything in the middle, which on a long chat is most of the work. Instead the records
 * (one per message) are taken in a few evenly spaced runs from start to end, each run the same size, with a
 * marker where records were left out. The newest record is always kept. Ported from Hermes's lean compression.
 */

/** Number of evenly spaced runs taken from an oversized transcript (about 20k characters each at 160k). */
export const SUMMARY_SAMPLE_SLICES = 8;

const SEPARATOR = '\n\n';

function gapMarker(first: number, last: number, chars: number): string {
  return `${SEPARATOR}[... records ${first}-${last} left out here (${chars} characters) ...]${SEPARATOR}`;
}

/** Shortens one record to `limit` characters, keeping its start and end around a marker. */
export function elideMiddle(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = `\n[... ${text.length - limit} characters left out ...]\n`;
  if (limit <= marker.length) return text.slice(0, Math.max(0, limit));
  const room = limit - marker.length;
  const head = Math.ceil(room / 2);
  const tail = room - head;
  return `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(text.length - tail) : ''}`;
}

type Slice = [start: number, end: number];

function mergeSlices(slices: readonly Slice[]): Slice[] {
  const out: Slice[] = [];
  for (const [s, e] of slices) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      out.push([s, e]);
    }
  }
  return out;
}

/**
 * Joins `records` with blank lines when they fit in `maxChars`; otherwise keeps whole records from `slices`
 * evenly spaced runs (the last one ending at the newest record) and marks each left-out stretch. The result
 * never exceeds `maxChars`.
 */
export function sampleSummaryRecords(
  records: readonly string[],
  maxChars: number,
  slices = SUMMARY_SAMPLE_SLICES,
): string {
  const n = records.length;
  if (n === 0) return '';
  const rawTotal = records.reduce((sum, r) => sum + r.length, 0) + SEPARATOR.length * (n - 1);
  if (rawTotal <= maxChars) return records.join(SEPARATOR);

  const sliceCount = Math.max(1, Math.min(Math.floor(slices), n));
  const markerLen = gapMarker(n, n, rawTotal).length;
  const budget = Math.max(maxChars - markerLen * (sliceCount - 1), 1);
  const target = Math.max(1, Math.floor(budget / sliceCount));

  // A record larger than one run's share is shortened so it can't take the other runs' room.
  const display = records.map((r) => elideMiddle(r, target));

  const rawPrefix = [0];
  const shownPrefix = [0];
  for (let i = 0; i < n; i += 1) {
    rawPrefix.push((rawPrefix[i] as number) + (records[i] as string).length);
    shownPrefix.push((shownPrefix[i] as number) + (display[i] as string).length);
  }
  const rawBetween = (s: number, e: number) => (rawPrefix[e] as number) - (rawPrefix[s] as number);
  const shownBetween = (s: number, e: number) => (shownPrefix[e] as number) - (shownPrefix[s] as number);

  const gapChars = (cursor: number, s: number) =>
    rawBetween(cursor, s) + SEPARATOR.length * (cursor === 0 ? s - cursor : s - cursor + 1);

  const renderedLength = (selected: readonly Slice[]): number => {
    let len = 0;
    let cursor = 0;
    for (const [s, e] of selected) {
      if (s > cursor) len += gapMarker(cursor + 1, s, gapChars(cursor, s)).length;
      len += shownBetween(s, e) + SEPARATOR.length * (e - s - 1);
      cursor = e;
    }
    return len;
  };

  const selected: Slice[] = [];
  for (let index = 0; index < sliceCount; index += 1) {
    let start = Math.round((index * n) / sliceCount);
    let end: number;
    if (index === sliceCount - 1) {
      // The last run always ends at the newest record and grows backwards.
      end = n;
      start = n - 1;
      let size = (display[start] as string).length;
      while (start > 0 && size + SEPARATOR.length + (display[start - 1] as string).length <= target) {
        start -= 1;
        size += SEPARATOR.length + (display[start] as string).length;
      }
    } else {
      end = start;
      let size = 0;
      while (end < n && (size === 0 || size + (display[end] as string).length + SEPARATOR.length <= target)) {
        size += (display[end] as string).length + (end > start ? SEPARATOR.length : 0);
        end += 1;
      }
    }
    if (end > start) selected.push([start, end]);
  }
  const runs = mergeSlices(selected);

  // Each greedy run stops up to one record short of its share; spend what's left on neighbouring records,
  // one per run per round so every part of the chat keeps an even share.
  let length = renderedLength(runs);
  let grew = true;
  while (grew) {
    grew = false;
    for (let idx = runs.length - 1; idx >= 0; idx -= 1) {
      const [s, e] = runs[idx] as Slice;
      const isLast = idx === runs.length - 1;
      const next = isLast ? s - 1 : e;
      if (isLast) {
        if (next < (idx > 0 ? (runs[idx - 1] as Slice)[1] : 0)) continue;
      } else if (next >= (runs[idx + 1] as Slice)[0]) {
        continue;
      }
      if (length + SEPARATOR.length + (display[next] as string).length > maxChars) continue;
      runs[idx] = isLast ? [s - 1, e] : [s, e + 1];
      const grownLength = renderedLength(mergeSlices(runs));
      if (grownLength > maxChars) {
        runs[idx] = [s, e];
        continue;
      }
      length = grownLength;
      grew = true;
    }
  }
  const merged = mergeSlices(runs);

  const parts: string[] = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) parts.push(gapMarker(cursor + 1, s, gapChars(cursor, s)));
    parts.push(display.slice(s, e).join(SEPARATOR));
    cursor = e;
  }
  return parts.join('');
}
