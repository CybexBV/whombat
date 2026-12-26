/** Relate actual incident onsets without turning the same outage into several pieces of evidence. */
import { HEALTH_POINT_MS } from '../things/points';
import { incidentStart, MONTH_MS, type Observation, type Pattern } from './detection';
import { sameIncident } from './progress';

interface Outage {
  row: Observation;
  line: string;
  start: number;
  end: number;
}

/** Some rows stay open after the thing answers again. Only the first stretch belongs to the onset. */
function firstEnd(row: Observation, end: number) {
  const to = row.nature === 'down' && row.downStretches[0]?.to;
  return to ? Math.min(Date.parse(to), end) : end;
}

export function independentIncidents(rows: readonly Observation[], now: Date) {
  const until = now.getTime();
  const seen = new Set<string>();
  const byThing = new Map<string, Outage[]>();
  const lastByLine = new Map<string, Outage>();
  for (const row of [...rows].sort((a, b) => incidentStart(a) - incidentStart(b))) {
    if (row.causeThing || (!row.checkId && row.nature !== 'down') || seen.has(row.id)) continue;
    const start = incidentStart(row);
    const end = row.endedAt?.getTime() ?? until;
    if (!(start >= until - MONTH_MS && start <= end && end <= until && firstEnd(row, end) >= start)) continue;
    seen.add(row.id);
    // A long disk alert must not swallow a separate series of outages on the same server.
    const line = JSON.stringify([row.burrowId, row.thingId, row.nature, row.checkId, row.subject]);
    const last = lastByLine.get(line);
    if (last && last.end >= start) {
      last.end = Math.max(last.end, end);
      continue;
    }
    const outage = { row, line, start, end };
    lastByLine.set(line, outage);
    const episodes = byThing.get(row.thingId) ?? [];
    episodes.push(outage);
    byThing.set(row.thingId, episodes);
  }
  return byThing;
}

export interface Match {
  episode: number;
  row: Observation;
  line: string;
}

/**
 * Allow one health pass of skew. Further apart, require actual overlap and recent starts on both sides.
 * A long incident on a peer can explain at most one episode, the closest one.
 */
export function matchesFor(pattern: Pattern, history: ReadonlyMap<string, Outage[]>) {
  const subject = pattern.problem.thingId;
  const ends = new Map<number, number>();
  for (const { start, end, row } of history.get(subject) ?? []) {
    if (sameIncident(pattern.problem, row)) ends.set(start, firstEnd(row, end));
  }
  const matches = new Map<string, Match[]>();
  for (const [thing, incidents] of history) {
    if (thing === subject) continue;
    const hits: Match[] = [];
    for (const { row, line, start, end } of incidents) {
      let closest: Match | undefined;
      const peerEnd = firstEnd(row, end);
      for (const episode of pattern.episodes) {
        const distance = Math.abs(start - episode.start);
        if (distance > 3 * HEALTH_POINT_MS) continue;
        const subjectEnd = ends.get(episode.start) ?? episode.end ?? Number.POSITIVE_INFINITY;
        if (distance > HEALTH_POINT_MS && (peerEnd <= episode.start || subjectEnd <= start)) continue;
        if (!closest || distance < Math.abs(start - closest.episode))
          closest = { episode: episode.start, row, line };
      }
      if (closest) hits.push(closest);
    }
    if (hits.length) matches.set(thing, hits);
  }
  return matches;
}
