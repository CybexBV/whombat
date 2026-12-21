/** What the People card says: the answer first, who's home, and where everybody else is. Shared by web and phone. */
import { type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { PEOPLE_CARD_WORDS } from '../i18n/messages/peopleCard';
import type { DashPeopleRow } from './dashPeople';
import { fillWords } from './words';

export function peopleCardWords(locale?: string | null) {
  return clientTree(locale, PEOPLE_CARD_WORDS);
}
export type PeopleCardWords = ReturnType<typeof peopleCardWords>;

/** A phone below this says so on the card: it may stop answering soon. */
export const PEOPLE_BATTERY_LOW = 25;

export interface PeopleCardStatus {
  kind: 'home' | 'arriving' | 'left' | 'place' | 'away' | 'unknown';
  /** The icon that goes with it; a saved place brings its own. */
  icon: 'home' | 'away' | 'unknown' | NonNullable<DashPeopleRow['place']>['icon'];
  /** “School”, “Almost home”, “Left School”. */
  text: string;
  /** The time on its own with the small word before it: “since” 09:42, “about” 15:50. */
  when: { before: string; time: string } | null;
  /** All of it in one line, for the sheet and for a screen reader. */
  line: string;
}

/** How far along the way home, from halfway (0.5) on; null without an estimate. */
export function peopleTripProgress(row: DashPeopleRow, now: number): number | null {
  if (!row.expected) return null;
  const end = Date.parse(row.expected);
  const start = row.leftAt ? Date.parse(row.leftAt) : Number.NaN;
  const done = end > start ? (now - start) / (end - start) : 0.5;
  return Math.min(0.95, Math.max(0.5, done));
}

export function peopleStatus(row: DashPeopleRow, o: HomeViewOptions): PeopleCardStatus {
  const w = peopleCardWords(o.locale);
  if (row.expected) {
    const time = homeClock(row.expected, o);
    return {
      kind: 'arriving',
      icon: row.left?.icon ?? 'away',
      text: w.almost,
      when: { before: w.about, time },
      line: fillWords(w.almostLine, { time }),
    };
  }
  if (row.state === 'unknown')
    return { kind: 'unknown', icon: 'unknown', text: w.unknown, when: null, line: w.unknown };
  const home = row.state === 'home' || row.place?.id === 'home';
  const from = home ? (row.placeSince ?? row.since) : (row.placeSince ?? row.since);
  const time = from ? homeSince(from, o) : null;
  if (row.left && row.leftAt) {
    const time = homeClock(row.leftAt, o);
    const text = fillWords(w.left, { place: row.left.name });
    return {
      kind: 'left',
      icon: 'away',
      text,
      when: { before: w.at, time },
      line: fillWords(w.atLine, { what: text, time }),
    };
  }
  const text = home ? w.home : (row.place?.name ?? w.away);
  return {
    kind: home ? 'home' : row.place ? 'place' : 'away',
    icon: home ? 'home' : (row.place?.icon ?? 'away'),
    text,
    when: time ? { before: w.since, time } : null,
    line: time ? fillWords(w.sinceLine, { what: text, time }) : text,
  };
}

export interface PeopleCard {
  title: string;
  /** Who is almost home, or how many are out. */
  sub: string | null;
  home: DashPeopleRow[];
  out: DashPeopleRow[];
}

/** Only names people share are here, so it never says the house is empty or that it is everybody. */
export function peopleCard(rows: readonly DashPeopleRow[], o: HomeViewOptions): PeopleCard | null {
  if (!rows.length) return null;
  const w = peopleCardWords(o.locale);
  const youLast = (a: DashPeopleRow, b: DashPeopleRow) => Number(a.you) - Number(b.you);
  const home = rows.filter((r) => r.state === 'home').sort(youLast);
  const rank = (r: DashPeopleRow) => (r.expected ? 0 : r.state === 'unknown' ? 2 : 1);
  const out = rows
    .filter((r) => r.state !== 'home')
    .sort(
      (a, b) =>
        youLast(a, b) ||
        rank(a) - rank(b) ||
        (a.expected && b.expected ? Date.parse(a.expected) - Date.parse(b.expected) : 0),
    );
  const known = out.filter((r) => r.state === 'away');
  const arriving = out.filter((r) => r.expected);
  const title = home.length
    ? sentence(home, w.isHome, w)
    : known.length
      ? sentence(known, w.isOut, w)
      : w.unknown;
  return {
    title,
    sub: arriving.length
      ? sentence(arriving, w.isAlmost, w)
      : home.length && known.length
        ? w.out(known.length)
        : null,
    home,
    out,
  };
}

function sentence(
  people: readonly DashPeopleRow[],
  say: { you: string; one: string; more: string },
  w: PeopleCardWords,
): string {
  const [first] = people;
  if (people.length === 1 && first)
    return first.you ? say.you : fillWords(say.one, { name: firstName(first.name) });
  // You first in a sentence: “You and Carla are home”.
  const names = [...people]
    .sort((a, b) => Number(b.you) - Number(a.you))
    .map((r) => (r.you ? w.you : firstName(r.name)));
  const shown = names.length > 3 ? [...names.slice(0, 2), w.others(names.length - 2)] : names;
  // Phones have no Intl.ListFormat.
  const list = fillWords(w.and, { names: shown.slice(0, -1).join(', '), last: shown.at(-1) ?? '' });
  return fillWords(say.more, { names: list });
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}
