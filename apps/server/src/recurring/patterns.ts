/** Evidence for the Infrastructure page and automatic looks, read from the same burrow's history. */
import type { InfrastructureGraph, RecurringProblem } from '@whombat/core';
import { changesSince } from '../changes/store';
import { thePerson } from '../domain/the-person';
import { burrowLocale } from '../i18n/locale';
import { recurringTopology } from '../infrastructure/topology';
import { problemHistory } from '../looks/recurring-history';
import type { Services } from '../services';
import { quietNow } from '../things/quiet/defaults';
import { quietBook } from '../things/quiet/store';
import { holdOf } from '../things/quiet/windows';
import { LEAD_MS, withEvidence, withReports } from './evidence';
import { history, RECENT_LIMIT } from './history';
import { serverEvidence } from './servers';
import { sharedHistory } from './shared';

const PROBLEM_LIMIT = 16;

/** A page supplies its live reading. A new investigation takes one. The watcher uses null for eligibility only. */
export async function recurringProblems(
  services: Services,
  burrowId: string,
  graph?: Promise<InfrastructureGraph> | null,
): Promise<RecurringProblem[]> {
  const { db } = services;
  const now = services.clock();
  const reading = graph?.catch(() => null);
  const { patterns, servers, recent } = await history(db, burrowId, now);
  if (!patterns.length) return [];
  const person = await thePerson(db, burrowId);
  if (!person?.accountId) return [];
  const book = await quietBook(db, [burrowId, person.accountId]);
  const watched = (thing: string, check: string | null, subject: string) => {
    const quiet = book.of(thing);
    return check ? !quietNow(quiet, check, subject, now) : !holdOf(quiet, now);
  };
  const shown = patterns
    .filter(({ problem: p }) => watched(p.thingId, p.check, p.subject))
    .slice(0, PROBLEM_LIMIT);
  if (!shown.length) return [];
  const things = [...new Set(shown.map(({ problem }) => problem.thingId))];
  const from = new Date(Math.min(...shown.map(({ problem }) => Date.parse(problem.firstAt))));
  if (graph === null) {
    const [reports, hosts] = await Promise.all([
      problemHistory(db, burrowId, person.id, things, from),
      serverEvidence(services, burrowId, things, now, { backups: false }),
    ]);
    return shown
      .filter(({ problem }) => hosts.watched(problem))
      .map((pattern) => withReports(pattern, { reports, now }));
  }
  const map = await (reading ?? recurringTopology(services, burrowId).catch(() => null));
  const shared =
    map &&
    sharedHistory(
      map,
      shown,
      recent.filter((row) => watched(row.thingId, row.checkId, row.subject)),
      book,
      now,
    );
  const machines = things.flatMap((thing) => servers.get(thing) ?? []);
  const related = [...new Set([...things, ...machines, ...(shared?.upstream ?? [])])];
  const [locale, changes, reports, hosts] = await Promise.all([
    burrowLocale(services, burrowId),
    changesSince(db, burrowId, new Date(from.getTime() - LEAD_MS), related, RECENT_LIMIT),
    problemHistory(db, burrowId, person.id, things, from),
    serverEvidence(services, burrowId, [...things, ...(shared?.watch ?? [])], now, { backupThings: related }),
  ]);
  const evidence = { locale, now, changes, reports, backups: hosts.backups };
  return shown
    .filter(({ problem }) => hosts.watched(problem))
    .map((pattern) => {
      const clues = shared?.clues(pattern, evidence, hosts);
      // A named server's changes already appear with its clue. Don't also attribute them to the service.
      const host = servers.get(pattern.problem.thingId);
      const server = clues?.some((clue) => clue.nodeId === host) ? undefined : host;
      const problem = withEvidence(pattern, { ...evidence, server });
      return clues?.length ? { ...problem, shared: clues } : problem;
    });
}
