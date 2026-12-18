/**
 * The changelog's days an update brought (docs/decisions/update-notes.md): `docs/changelog.md`, built into the runtime,
 * read once, and the days from the earlier release's day up to this release's day (that day's own when both are
 * the same day). Pure but for reading the file.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  UPDATE_NOTE_DAYS_MAX,
  UPDATE_NOTE_POINT_MAX,
  UPDATE_NOTE_POINTS_MAX,
  type UpdateNoteDay,
} from '@whombat/core';

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** A changelog day: its heading as written, its date as `YYYYMMDD`, and its points with their lines joined. */
export interface ChangelogDay {
  day: string;
  date: string;
  points: string[];
}

/** `28 November 2026` → `20261128`, or null. */
export function headingDate(heading: string): string | null {
  const m = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(heading.trim());
  if (!m) return null;
  const month = MONTHS.indexOf((m[2] as string).toLowerCase());
  if (month < 0) return null;
  return `${m[3]}${String(month + 1).padStart(2, '0')}${(m[1] as string).padStart(2, '0')}`;
}

/** The day a release came out (`whombat-20261129.3` → `20261129`), or null for an id without one. */
export function releaseDate(release: string | null | undefined): string | null {
  const m = /^whombat-(\d{8})\.\d+$/.exec(release?.trim() ?? '');
  return m ? (m[1] as string) : null;
}

/** The app a point's tag names (`[Home]`, `[Whombat and Home]`, `[Both]`), or null when its brackets name none. */
function audienceOfTag(tag: string): 'whombat' | 'home' | 'both' | null {
  const words = tag
    .trim()
    .toLowerCase()
    .replace(/\bwhombat\s+home\b/g, 'home')
    .split(/\s*(?:,|&|\+|\/|\band\b)\s*/)
    .filter(Boolean);
  if (!words.length) return null;
  let whombat = false;
  let home = false;
  for (const word of words) {
    if (word === 'both') {
      whombat = true;
      home = true;
    } else if (word === 'whombat') whombat = true;
    else if (word === 'home') home = true;
    else return null;
  }
  return whombat && home ? 'both' : home ? 'home' : 'whombat';
}

/**
 * A point as this Whombat tells it, or null for one about Whombat Home alone. A point may start with the app it is about
 * (`[Home] …` for Whombat Home, `[Whombat and Home] …` or `[Both] …` for both apps); one without a tag, or with
 * `[Whombat]`, is Whombat's, as every point was before Home had an app of its own. The tag itself is never told. Kept in
 * step with the apps' reader (`changelogPointAudience` in `@whombat/client/managed`), which the server doesn't load.
 */
export function whombatPoint(point: string): string | null {
  const tag = /^\[([^\]\n]{1,40})\]\s*/.exec(point);
  const audience = tag ? audienceOfTag(tag[1] as string) : null;
  if (!tag || !audience) return point;
  return audience === 'home' ? null : point.slice(tag[0].length);
}

/**
 * The changelog's days, newest first as written, with the points this Whombat tells (`whombatPoint`). Only the part
 * people read: what follows its first `---` is the note for those who keep it.
 */
export function parseChangelog(markdown: string): ChangelogDay[] {
  const out: ChangelogDay[] = [];
  let current: ChangelogDay | null = null;
  let point: string[] | null = null;
  const endPoint = () => {
    const told = current && point?.length ? whombatPoint(point.join(' ').replace(/\s+/g, ' ').trim()) : null;
    if (current && told) current.points.push(told);
    point = null;
  };
  for (const line of markdown.split('\n')) {
    if (/^---\s*$/.test(line)) break;
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      endPoint();
      const day = heading[1] as string;
      const date = headingDate(day);
      current = date ? { day, date, points: [] } : null;
      if (current) out.push(current);
      continue;
    }
    if (!current) continue;
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      endPoint();
      point = [bullet[1] as string];
    } else if (point && /^\s+\S/.test(line)) point.push(line.trim());
    else if (!line.trim()) endPoint();
  }
  endPoint();
  return out;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/**
 * The days between two releases: from `from`'s day up to `to`'s day, newest first; both on the same day, that day's.
 * `from`'s own day counts too: a day's lines can't tell which release of that day took them, and a release promoted
 * from Beta in the morning would otherwise leave out everything that landed later that day. Without `to`'s day nothing
 * (an id Whombat can't date); without `from`'s day only `to`'s own day.
 */
export function changelogBetween(
  days: readonly ChangelogDay[],
  from: string | null,
  to: string,
): UpdateNoteDay[] {
  const end = releaseDate(to);
  if (!end) return [];
  const start = releaseDate(from);
  const picked =
    start && start < end
      ? days.filter((d) => d.date >= start && d.date <= end)
      : days.filter((d) => d.date === end);
  return [...picked]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, UPDATE_NOTE_DAYS_MAX)
    .flatMap((d) => {
      const points = d.points
        .filter((p) => p.length > 0)
        .slice(0, UPDATE_NOTE_POINTS_MAX)
        .map((p) => clip(p, UPDATE_NOTE_POINT_MAX));
      return points.length ? [{ day: d.day.slice(0, 40), points }] : [];
    });
}

/** Where the changelog is: beside the bundles in a packaged release (`$WHOMBAT_APP_DIR/app/changelog.md`), else the checkout's own. */
export function changelogPath(env: Record<string, string | undefined> = process.env): string {
  const app = env.WHOMBAT_APP_DIR?.trim();
  return app
    ? join(app, 'app', 'changelog.md')
    : resolve(import.meta.dirname, '../../../../docs/changelog.md');
}

let cached: ChangelogDay[] | null = null;

/** The changelog this runtime was built with, read once; empty when it can't be read. */
export function changelogDays(): ChangelogDay[] {
  if (cached) return cached;
  try {
    cached = parseChangelog(readFileSync(changelogPath(), 'utf8'));
  } catch {
    cached = [];
  }
  return cached;
}
