/** A recurrence needs three confirmed, separate incidents of the same line in the last month. */
import { isIP } from 'node:net';
import { type RecurringProblem, redactActivitySecrets, zonedParts } from '@whombat/core';
import type { IncidentRow } from '../db/schema/index';

export const MONTH_MS = 30 * 24 * 60 * 60_000;
const MIN_OCCURRENCES = 3;
const SHOWN_TIMES = 12;

export type Observation = Pick<
  IncidentRow,
  | 'id'
  | 'burrowId'
  | 'thingId'
  | 'name'
  | 'checkId'
  | 'subject'
  | 'nature'
  | 'words'
  | 'startedAt'
  | 'endedAt'
  | 'downSince'
  | 'downStretches'
  | 'causeThing'
>;

/** Only display words reach the page. A look's instructions, configuration and task logs stay out. */
export function displayWords(text: string): string {
  return redactActivitySecrets(text)
    .replace(
      /\b[a-z][\w+.-]*:\/\/\S+|\S+@\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[\da-f]{2}[:-]){5}[\da-f]{2}/gi,
      '…',
    )
    .replace(/[\da-f:]{2,}/gi, (s) => (isIP(s) === 6 ? '…' : s))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export interface Episode {
  start: number;
  end: number | null;
}

export interface Pattern {
  problem: RecurringProblem;
  /** Oldest first, including those before the short list of times shown to the person. */
  episodes: Episode[];
}

/** A flurry during a single night says nothing about a particular hour on other nights. */
function usualHour(episodes: readonly Episode[], timeZone: string): number | undefined {
  const hours = new Map<number, { count: number; dates: Set<number> }>();
  for (const { start } of episodes) {
    const { year, month, day, hour } = zonedParts(start, timeZone);
    const bucket = hours.get(hour) ?? { count: 0, dates: new Set<number>() };
    bucket.count++;
    bucket.dates.add(Date.UTC(year, month - 1, day));
    hours.set(hour, bucket);
  }
  for (const [hour, bucket] of hours) {
    if (bucket.dates.size >= MIN_OCCURRENCES && bucket.count * 3 >= episodes.length * 2) return hour;
  }
  return undefined;
}

/** A problem can turn into an outage. Only the time it actually stopped answering belongs to that pattern. */
export function incidentStart(row: Observation): number {
  return (row.nature === 'down' ? (row.downSince ?? row.startedAt) : row.startedAt).getTime();
}

export function patternGroups(rows: readonly Observation[], now: Date, timeZone: string): Pattern[] {
  const from = now.getTime() - MONTH_MS;
  const groups = new Map<string, { latest: Observation; episodes: Episode[] }>();
  const seen = new Set<string>();
  for (const row of [...rows].sort((a, b) => incidentStart(a) - incidentStart(b))) {
    // A checkless outage still means “not answering”. Two unspecified problems needn't be related.
    if (row.causeThing || (!row.checkId && row.nature !== 'down') || seen.has(row.id)) continue;
    const start = incidentStart(row);
    const end = row.endedAt?.getTime() ?? null;
    if (!(start >= from && start <= now.getTime()) || (end !== null && !(end >= start))) continue;
    seen.add(row.id);
    const key = JSON.stringify([row.burrowId, row.thingId, row.checkId, row.subject, row.nature]);
    const group = groups.get(key) ?? { latest: row, episodes: [] as Episode[] };
    const last = group.episodes.at(-1);
    // An update, overlapping history, or another stretch inside one incident isn't a new failure.
    if (last && (last.end === null || start <= last.end)) {
      if (last.end === null || (end !== null && end <= last.end)) continue;
      last.end = end;
    } else group.episodes.push({ start, end });
    group.latest = row;
    groups.set(key, group);
  }

  const patterns: Pattern[] = [];
  for (const { latest, episodes } of groups.values()) {
    const first = episodes[0];
    const last = episodes.at(-1);
    if (!first || !last || episodes.length < MIN_OCCURRENCES) continue;
    // The subject is an opaque key shared with the watcher. Don't silently change its identity.
    if (displayWords(latest.subject) !== latest.subject) continue;
    const name = displayWords(latest.name);
    const words = displayWords(latest.words);
    if (!name || !words) continue;
    const hour = usualHour(episodes, timeZone);
    const problem: RecurringProblem = {
      thingId: latest.thingId,
      name,
      check: latest.checkId,
      subject: latest.subject,
      nature: latest.nature,
      words,
      count: episodes.length,
      firstAt: new Date(first.start).toISOString(),
      lastAt: new Date(last.start).toISOString(),
      active: last.end === null && (latest.nature !== 'down' || !latest.downStretches.at(-1)?.to),
      occurrences: episodes
        .slice(-SHOWN_TIMES)
        .reverse()
        .map(({ start }) => new Date(start).toISOString()),
      ...(hour === undefined ? {} : { hour }),
      changes: [],
      fixes: [],
    };
    patterns.push({ problem, episodes });
  }
  return patterns.sort(
    ({ problem: a }, { problem: b }) =>
      Number(b.active) - Number(a.active) ||
      b.lastAt.localeCompare(a.lastAt) ||
      a.thingId.localeCompare(b.thingId),
  );
}

export function detectPatterns(
  rows: readonly Observation[],
  now: Date,
  timeZone: string,
): RecurringProblem[] {
  return patternGroups(rows, now, timeZone).map(({ problem }) => problem);
}
