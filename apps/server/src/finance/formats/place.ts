/**
 * Where an import's problem is (`account 8000 open items`, `statement S-1 line 3`), as the readers say it: at most the
 * characters the contract's `at` holds, so a long code or reference never makes the whole preview fail. The label's
 * own words stay whole and what comes from the file (a code, a reference, a number) is shortened to fit, ending in
 * `…`, the longest first: a long code never pushes out what the label says about it, such as which line. Pure.
 */

/** The most characters a problem's place holds (the contract's). */
export const PLACE_MAX = 80;

const ELLIPSIS = '…';

/** A name cut to `size` characters with `…` at its end, never splitting a character in two. */
function cut(name: string, size: number): string {
  if (name.length <= size) return name;
  let start = name.slice(0, Math.max(size - ELLIPSIS.length, 0));
  if (/[\uD800-\uDBFF]$/.test(start)) start = start.slice(0, -1);
  return `${start}${ELLIPSIS}`;
}

/**
 * A problem's place from a template: the literal words stay, each value is a name from the file. Used as a tag:
 * placeAt`account ${code} open items`.
 */
export function placeAt(words: TemplateStringsArray, ...values: (string | number)[]): string {
  const names = values.map(String);
  const fixed = words.reduce((n, w) => n + w.length, 0);
  const room = PLACE_MAX - fixed;
  const total = names.reduce((n, v) => n + v.length, 0);
  let fitted = names;
  if (total > room) {
    // The largest length every name may keep so that all of them fit: the shorter ones stay whole.
    let cap = 0;
    for (let size = Math.min(Math.max(...names.map((v) => v.length)), room); size > 0; size--)
      if (names.reduce((n, v) => n + Math.min(v.length, size), 0) <= room) {
        cap = size;
        break;
      }
    fitted = names.map((v) => cut(v, cap));
  }
  const place = words.reduce((out, w, i) => `${out}${w}${fitted[i] ?? ''}`, '');
  // Words longer than the room on their own (never the readers' own) are cut like a name.
  return cut(place, PLACE_MAX);
}
