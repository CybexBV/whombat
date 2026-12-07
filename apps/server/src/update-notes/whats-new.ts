/**
 * `whombat_whats_new`: the What’s new list built into the release this box runs (`docs/changelog.md`, the same file
 * the update notes read), for the assistant to answer “what's new?” and “was that fixed?”. Without words the days
 * within `days` of today, newest first; with words every point that has all of them, from the whole list. The answer
 * is capped so a long list can't fill the turn. Read-only.
 */
import {
  WHATS_NEW_DAYS_DEFAULT,
  WHATS_NEW_POINT_MAX,
  WHATS_NEW_POINTS_MAX,
  type WhatsNewDay,
  type WhombatWhatsNewInput,
  type WhombatWhatsNewOutput,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { burrows } from '../db/schema/index';
import type { ToolContext } from '../mcp/tools';
import { buildInfo } from '../version';
import { type ChangelogDay, changelogDays } from './changelog';

type Input = z.output<typeof WhombatWhatsNewInput>;

/** Text folded for matching: case and accents aside. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The words of a query, folded. */
export function queryWords(query: string | undefined): string[] {
  return query
    ? fold(query)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
    : [];
}

/** Whether a point has every word (case and accents aside). */
export function pointMatches(point: string, words: readonly string[]): boolean {
  if (!words.length) return true;
  const text = fold(point);
  return words.every((w) => text.includes(w));
}

/** `YYYYMMDD` of `now` in `timeZone` (UTC when the zone is unknown). */
export function dateIn(now: Date, timeZone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
  } catch {
    return now.toISOString().slice(0, 10).replaceAll('-', '');
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}${get('month')}${get('day')}`;
}

/** `YYYYMMDD` `n` days before `date`. */
function daysBefore(date: string, n: number): string {
  const ms = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));
  return new Date(ms - n * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** What the agent hears (English, to the agent only). */
export const WHATS_NEW_TEXT = {
  unread: 'This Whombat’s What’s new list couldn’t be read. Say you can’t look it up right now.',
  noMatch: (query: string) =>
    `No point in What’s new has all of “${query}”. Try fewer or other words, or say you found nothing about it.`,
  nothingLately: (days: number, newest: string | null) =>
    newest
      ? `Nothing new in the last ${days} days; the newest change is from ${newest}. Ask with more days to see it.`
      : `Nothing new in the last ${days} days.`,
  cut: 'More points matched than fit: these are the newest. Narrow it with words or fewer days.',
} as const;

/**
 * The answer's days (pure): with words, the points that have them all, from every day; without, the days from
 * `days - 1` days before `today` up to today. Newest first, at most `WHATS_NEW_POINTS_MAX` points, each cut at
 * `WHATS_NEW_POINT_MAX` characters.
 */
export function whatsNewFrom(
  list: readonly ChangelogDay[],
  input: { query?: string | undefined; days?: number | undefined },
  today: string,
): Pick<WhombatWhatsNewOutput, 'days' | 'cut' | 'note'> {
  if (!list.length) return { days: [], note: WHATS_NEW_TEXT.unread };
  const words = queryWords(input.query);
  const days = input.days ?? WHATS_NEW_DAYS_DEFAULT;
  const from = daysBefore(today, days - 1);
  const sorted = [...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const picked = words.length ? sorted : sorted.filter((d) => d.date >= from && d.date <= today);
  const out: WhatsNewDay[] = [];
  let left = WHATS_NEW_POINTS_MAX;
  let cut = false;
  for (const d of picked) {
    const points = d.points.filter((p) => p.length > 0 && pointMatches(p, words));
    if (!points.length) continue;
    if (left <= 0) {
      cut = true;
      break;
    }
    if (points.length > left) cut = true;
    out.push({ day: d.day, points: points.slice(0, left).map((p) => clip(p, WHATS_NEW_POINT_MAX)) });
    left -= Math.min(points.length, left);
  }
  if (!out.length) {
    if (words.length) return { days: [], note: WHATS_NEW_TEXT.noMatch(input.query?.trim() ?? '') };
    const newest = sorted.find((d) => d.date <= today && d.points.length > 0)?.day ?? null;
    return { days: [], note: WHATS_NEW_TEXT.nothingLately(days, newest) };
  }
  return cut ? { days: out, cut: true, note: WHATS_NEW_TEXT.cut } : { days: out };
}

export async function whombatWhatsNewTool(ctx: ToolContext, input: Input): Promise<WhombatWhatsNewOutput> {
  const [burrow] = await ctx.services.db
    .select({ timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, ctx.burrowId));
  const today = dateIn(ctx.services.clock(), burrow?.timeZone ?? 'UTC');
  const release = ctx.services.config.WHOMBAT_RELEASE_ID?.trim();
  const version = buildInfo().version;
  return {
    ...(version ? { version } : {}),
    ...(release ? { release } : {}),
    ...whatsNewFrom(changelogDays(), input, today),
  };
}
