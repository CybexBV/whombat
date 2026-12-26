import type { RecurringProblem } from '@whombat/core';
import { HEALTH_POINT_MS } from '../things/points';
import { incidentStart, type Observation } from './detection';

/** A retained copy keeps the problem identifiable as its oldest occurrences fall out of the month. */
export interface FollowUp {
  problem: RecurringProblem;
  progress: NonNullable<RecurringProblem['followUp']>;
  /** A gap in readings can't be filled by a later successful check. */
  gap?: boolean;
  lastPassAt?: string;
}

export const WEEK_MS = 7 * 24 * 60 * 60_000;
// Allow a late health pass. Longer gaps, including time spent switched off, make a clean week unverifiable.
export const MAX_GAP_MS = 3 * HEALTH_POINT_MS;

export function problemKey(p: RecurringProblem): string {
  return JSON.stringify([p.thingId, p.check, p.subject, p.nature]);
}

export function sameIncident(problem: RecurringProblem, incident: Observation): boolean {
  return (
    !incident.causeThing &&
    incident.thingId === problem.thingId &&
    incident.checkId === problem.check &&
    incident.subject === problem.subject &&
    incident.nature === problem.nature
  );
}

/** A new incident counts even if it ended while the job was stopped. Continuing the original one isn't a return. */
export function followProgress(
  watch: FollowUp,
  now: Date,
  evidence: {
    readAt: Date | null;
    held: boolean;
    interrupted: boolean;
    incidents: readonly Observation[];
  },
): FollowUp {
  const { problem, progress } = watch;
  const start = Date.parse(progress.startedAt);
  const end = Date.parse(progress.until);
  const time = now.getTime();
  const lastPass = Date.parse(watch.lastPassAt ?? progress.startedAt);
  if (progress.state !== 'watching' || time <= lastPass) return watch;
  const matching = evidence.incidents.filter((i) => sameIncident(problem, i));
  const later = matching.find((i) => incidentStart(i) > start && incidentStart(i) <= Math.min(end, time));
  if (!evidence.held && later) {
    return {
      problem,
      progress: { ...progress, state: 'returned', checkedAt: new Date(incidentStart(later)).toISOString() },
    };
  }
  const last = Date.parse(progress.checkedAt ?? progress.startedAt);
  const read = evidence.readAt?.getTime();
  const valid =
    !evidence.held && read !== undefined && read > start && read <= time && time - read <= MAX_GAP_MS;
  const checkedAt = valid && read > last ? new Date(read).toISOString() : progress.checkedAt;
  const gap =
    watch.gap ||
    evidence.interrupted ||
    evidence.held ||
    time - lastPass > MAX_GAP_MS ||
    (valid ? read : time) - last > MAX_GAP_MS;
  // The job can wake before the first health reading of the new week. Give it a chance to arrive.
  const finalReading = valid && read >= end;
  const due = !evidence.held && time >= end && (gap || finalReading || time - end >= MAX_GAP_MS);
  const complete = !gap && finalReading && !matching.some((i) => !i.endedAt);
  return {
    problem,
    progress: {
      ...progress,
      ...(checkedAt ? { checkedAt } : {}),
      state: due ? (complete ? 'quiet' : 'unknown') : 'watching',
    },
    ...(gap ? { gap: true } : {}),
    lastPassAt: now.toISOString(),
  };
}
