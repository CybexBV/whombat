import { type RecurringProblem, Timestamp } from '@whombat/core';
import type { ThingChangeRow } from '../db/schema/index';
import { arr, obj, str } from '../hosts/map';
import { hasServerMessage, type ServerMessageKey, tServer } from '../i18n/catalog';
import type { ProblemReport } from '../looks/recurring-history';
import { displayWords, MONTH_MS, type Pattern } from './detection';

/** A time to look back, never evidence of a cause. */
export const LEAD_MS = 2 * 60 * 60_000;

export interface Backup {
  thingId: string;
  start: number;
  end: number;
}

/** A schedule or an open-ended task doesn't establish that a backup ran during an outage. */
export function backupIntervals(server: string, raw: unknown, now: Date): Backup[] {
  const intervals: Backup[] = [];
  for (const item of arr(obj(raw).items).slice(0, 100)) {
    const task = obj(item);
    if (!str(task.id) || !['vzdump', 'backup', 'Creating instance backup'].includes(str(task.type) ?? ''))
      continue;
    if (!['ok', 'warning', 'error'].includes(str(task.status) ?? '')) continue;
    const from = Timestamp.safeParse(task.started);
    const to = Timestamp.safeParse(task.ended);
    if (!from.success || !to.success) continue;
    const start = Date.parse(from.data);
    const end = Date.parse(to.data);
    if (start >= now.getTime() - MONTH_MS && end > start && end <= now.getTime())
      intervals.push({ thingId: server, start, end });
  }
  return intervals;
}

export interface ChangeEvidence {
  changes: readonly (Pick<ThingChangeRow, 'thingId' | 'kind' | 'seenAt'> &
    Partial<Pick<ThingChangeRow, 'fact'>>)[];
  backups: readonly Backup[];
  locale: string;
}

interface Evidence extends ChangeEvidence {
  reports: readonly ProblemReport[];
  server?: string;
  now: Date;
}

/**
 * Each observation belongs to the first episode after it, and each category counts just once per episode.
 * The only words about settings, targets and task details that leave here are names of categories.
 */
export function nearbyChanges({ episodes }: Pattern, evidence: ChangeEvidence) {
  const categories = new Map<ServerMessageKey, { matches: Set<number>; latest: number }>();
  const record = (kind: ServerMessageKey, at: number, until: number) => {
    const episode = episodes.findIndex((e) => e.start > at);
    const next = episodes[episode];
    if (!next || next.start > until || (episodes[episode - 1]?.end ?? 0) >= at) return;
    const bucket = categories.get(kind) ?? { matches: new Set<number>(), latest: at };
    bucket.matches.add(next.start);
    bucket.latest = Math.max(at, bucket.latest);
    categories.set(kind, bucket);
  };
  for (const change of evidence.changes) {
    const at = change.seenAt.getTime();
    // Two changes to the firewall are stronger evidence than one to the firewall and one to the users.
    if (change.fact?.k === 'settings' && change.fact.parts.length) {
      for (const { part } of change.fact.parts) {
        const key = `changes.part.${part}`;
        record(hasServerMessage(key) ? key : 'changes.part.other', at, at + LEAD_MS);
      }
    } else
      record(change.kind === 'restart' ? 'changes.restart' : `changes.near.${change.kind}`, at, at + LEAD_MS);
  }
  for (const backup of evidence.backups) {
    record('changes.near.backup', backup.start, backup.end - 1);
  }
  const top = [...categories]
    .sort(([, a], [, b]) => b.matches.size - a.matches.size || b.latest - a.latest)
    .slice(0, 3);
  return {
    lastEpisode: Math.max(...top.flatMap(([, bucket]) => [...bucket.matches])),
    changes: top.map(([kind, { matches, latest }]) => ({
      words: kind.startsWith('changes.part.')
        ? `${tServer(evidence.locale, 'changes.near.settings')} · ${tServer(evidence.locale, kind)}`
        : tServer(evidence.locale, kind),
      count: matches.size,
      lastAt: new Date(latest).toISOString(),
    })),
  };
}

/** A proposed plan or an unrelated repair on the same host isn't a fix for this line. */
export function withReports(pattern: Pattern, evidence: Pick<Evidence, 'reports' | 'now'>): RecurringProblem {
  const { problem } = pattern;
  const rank = problem.nature === 'down' ? 0 : 1;
  const started = Date.parse(problem.firstAt);
  const reports = evidence.reports.filter(
    (r) =>
      r.lookKey === problem.thingId &&
      r.checkId === problem.check &&
      r.subject === problem.subject &&
      r.rank === rank &&
      r.startedAt <= evidence.now &&
      (!r.reportedAt || r.reportedAt <= evidence.now) &&
      (r.reportedAt ?? r.startedAt).getTime() >= started,
  );
  const fixes = reports
    .flatMap((r) => {
      if (r.state !== 'fixed' || !r.reportedAt) return [];
      const words = displayWords(r.summary || r.title || '');
      return words ? [{ words, at: r.reportedAt.toISOString() }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 3);
  const threadRootId = reports[0]?.threadRootId;
  return { ...problem, fixes, ...(threadRootId ? { threadRootId } : {}) };
}

export function withEvidence(pattern: Pattern, evidence: Evidence): RecurringProblem {
  const { problem } = pattern;
  const involved = ({ thingId }: { thingId: string }) =>
    thingId === problem.thingId || thingId === evidence.server;
  return {
    ...withReports(pattern, evidence),
    changes: nearbyChanges(pattern, {
      locale: evidence.locale,
      changes: evidence.changes.filter(involved),
      backups: evidence.backups.filter(involved),
    }).changes,
  };
}
