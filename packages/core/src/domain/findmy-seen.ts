/**
 * How old a location in Find My is. Find My gives no time of day, only words (“Now”, “5 minutes ago”, “vor 2 Std.”),
 * and they say it as of the moment its row was read: kept as they are, a “Now” from this morning would still say
 * “Now” tonight. With the row's own time the words become a time, which stays true however long it is kept. Pure.
 */
import { z } from 'zod';
import { Timestamp } from './common.js';

/**
 * When Find My last had someone's location: at `at`, or up to `withinS` seconds before it, since Find My rounds
 * (“1 hour ago” is an hour to two).
 */
export const FindMySeen = z.object({ at: Timestamp, withinS: z.number().int().nonnegative() });
export type FindMySeen = z.infer<typeof FindMySeen>;

/** “Now” in the languages Find My is likely to speak, and “Live”, its word while someone's phone keeps sending. */
const NOW: ReadonlySet<string> = new Set([
  'now',
  'just now',
  'live',
  'nu',
  'zojuist',
  'jetzt',
  'gerade eben',
  'maintenant',
  "à l'instant",
  'en direct',
  'ahora',
  'ahora mismo',
  'en directo',
  'en vivo',
  'ora',
  'adesso',
  'in diretta',
  'agora',
  'agora mesmo',
]);

/** One of something, in words (“an hour ago”, “vor einer Stunde”, “il y a une heure”). */
const ONE = '(?:an?|one|een|één|ein(?:e[mnr]?)?|une?|una?|uno|uma?)';
const BEFORE = '(?:(?:vor|il y a|hace|há) )?';
const AFTER = '(?: (?:ago|geleden|fa|atrás))?';

const UNITS: readonly { s: number; words: string }[] = [
  {
    s: 1,
    words: 's|secs?|seconds?|seconden?|sekunden?|sek|secondes?|segundos?|segs?|second[oi]',
  },
  { s: 60, words: 'm|mins?|minutes?|minuut|minuten|minutos?|minut[oi]' },
  { s: 3600, words: 'h|hrs?|hours?|uur|uren|u|std|stunden?|heures?|horas?|or[ae]' },
  { s: 86_400, words: 'd|days?|dag(?:en)?|tag(?:en)?|jours?|j|días?|dias?|giorn[oi]' },
];

const PATTERNS = UNITS.map(({ s, words }) => ({
  s,
  re: new RegExp(`^${BEFORE}(?:(\\d{1,3})|${ONE}) ?(?:${words})\\.?${AFTER}$`, 'u'),
}));

/**
 * What Find My's words say about a location's age: at least `minS` seconds, and less than `withinS` more. Null for words
 * that name no age (“Yesterday”, “Paused”) or a language Whombat doesn't know: then only the words themselves are said.
 */
export function findMyAge(when: string | null | undefined): { minS: number; withinS: number } | null {
  if (!when) return null;
  const words = when
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s\u00a0\u202f]+/g, ' ')
    .replaceAll('’', "'")
    .trim();
  if (NOW.has(words)) return { minS: 0, withinS: 60 };
  for (const { s, re } of PATTERNS) {
    const m = re.exec(words);
    if (m) return { minS: (m[1] === undefined ? 1 : Number(m[1])) * s, withinS: Math.max(s, 1) };
  }
  return null;
}

/** Find My's words, read at `rowAt` (ms), as a time that stays true; null when they name no age. */
export function findMySeen(when: string | null | undefined, rowAt: number): FindMySeen | null {
  const age = findMyAge(when);
  return age ? { at: new Date(rowAt - age.minS * 1000).toISOString(), withinS: age.withinS } : null;
}

/** A row of Find My's as far as its news goes: where, and how old the location is. */
export interface FindMyNews {
  place: string | null;
  address: string | null;
  when: string | null;
}

/** A house number, in front of its street or behind it (“12 Main St, …”, “Kade 12a, …”). */
const HOUSE_NUMBER = /^\d+\p{L}?\s+|\s+\d[\d\s/–-]*\p{L}?(?=,)/u;

/** Whether two streets can be one: the same words, or one of them without the number, which Find My leaves out at times. */
function sameStreet(a: string, b: string): boolean {
  if (a === b) return true;
  const bare = (s: string) => s.replace(HOUSE_NUMBER, '');
  return HOUSE_NUMBER.test(a) !== HOUSE_NUMBER.test(b) && bare(a) === bare(b);
}

/**
 * Whether Find My has a newer location in `next` than it had in `last`, `elapsedMs` later: other words for where, or an
 * age that got younger. The same words again, however much later, or an older age are the location it already had: a
 * read alone is never news, and Find My may be slow to say that a minute went by.
 */
export function findMyIsNewer(last: FindMyNews, next: FindMyNews, elapsedMs: number): boolean {
  if (!next.place && !next.address) return false;
  if (last.place !== next.place) return true;
  // A street that only appears, or gets its number, is a row that was chosen since; another street is another location.
  if (last.address && next.address && !sameStreet(last.address, next.address)) return true;
  if (last.when === next.when) return false;
  const was = findMyAge(last.when);
  const is = findMyAge(next.when);
  if (!is) return false;
  // “Yesterday” or “Paused” and then “Now”: whatever age those words meant, this is younger.
  if (!was) return is.minS === 0;
  // How old the last location is by now, at least: younger than that is a newer one.
  return is.minS + is.withinS <= was.minS + Math.floor(elapsedMs / 1000);
}
