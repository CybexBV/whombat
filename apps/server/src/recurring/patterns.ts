/** Evidence for the Infrastructure page and automatic looks, read from the same burrow's history. */
import type { RecurringProblem } from '@whombat/core';
import { changesSince } from '../changes/store';
import { thePerson } from '../domain/the-person';
import { burrowLocale } from '../i18n/locale';
import { problemHistory } from '../looks/recurring-history';
import type { Services } from '../services';
import { quietNow } from '../things/quiet/defaults';
import { quietBook } from '../things/quiet/store';
import { holdOf } from '../things/quiet/windows';
import { LEAD_MS, withEvidence } from './evidence';
import { history, RECENT_LIMIT } from './history';
import { serverEvidence } from './servers';

const PROBLEM_LIMIT = 16;

export async function recurringProblems(services: Services, burrowId: string): Promise<RecurringProblem[]> {
  const { db } = services;
  const now = services.clock();
  const { patterns, servers } = await history(db, burrowId, now);
  if (!patterns.length) return [];
  const person = await thePerson(db, burrowId);
  if (!person?.accountId) return [];
  const book = await quietBook(db, [burrowId, person.accountId]);
  const shown = patterns
    .filter(({ problem: p }) => {
      const quiet = book.of(p.thingId);
      return p.check ? !quietNow(quiet, p.check, p.subject, now) : !holdOf(quiet, now);
    })
    .slice(0, PROBLEM_LIMIT);
  if (!shown.length) return [];
  const things = [...new Set(shown.map(({ problem }) => problem.thingId))];
  const related = [...new Set(things.map((t) => servers.get(t) ?? t).concat(things))];
  const from = new Date(Math.min(...shown.map(({ problem }) => Date.parse(problem.firstAt))));
  const [locale, changes, reports, hosts] = await Promise.all([
    burrowLocale(services, burrowId),
    changesSince(db, burrowId, new Date(from.getTime() - LEAD_MS), related, RECENT_LIMIT),
    problemHistory(db, burrowId, person.id, things, from),
    serverEvidence(services, burrowId, related, now),
  ]);
  return shown
    .filter(({ problem }) => hosts.watched(problem))
    .map((pattern) =>
      withEvidence(pattern, {
        locale,
        now,
        changes,
        reports,
        server: servers.get(pattern.problem.thingId),
        backups: hosts.backups,
      }),
    );
}
