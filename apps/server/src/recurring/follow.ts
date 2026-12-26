/** The incident job supplies the fresh readings. A read of the Infrastructure page never starts or advances a watch. */
import { parseThingId, type RecurringProblem } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { catalogConnections, deviceSkills } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { accountsSeen, type LiveLooks, type Observed, observeThings, rawSeen } from '../incidents/looks';
import { openIncidents } from '../incidents/store';
import { checkFollowUp, followRows, keptQuiet } from '../looks/follow';
import type { Services } from '../services';
import { HEALTH_POINT_MS } from '../things/points';
import { quietBook } from '../things/quiet/store';
import { displayWords } from './detection';
import { type FollowUp, problemKey, sameIncident } from './progress';
import { serverEvidence } from './servers';

/** Only a fresh check of the thing itself can establish coverage. Never count repeatedly reading a cached result. */
function observation(watch: FollowUp, live: LiveLooks, observed: Observed, now: Date, watched: boolean) {
  const { thingId, check } = watch.problem;
  const target = parseThingId(thingId);
  const raw = rawSeen(live, thingId, observed.facts, now, check ? [check] : []);
  const connection = observed.facts.connections.get(thingId);
  const device = observed.facts.devices.get(thingId);
  const server = target?.kind === 'server' ? live.fleet?.rows.get(target.id) : null;
  const heldUntil = observed.heldUntil.get(thingId);
  const held = !watched || raw === 'held' || !!server?.maintenance;
  const unread = check && observed.unread.get(thingId)?.has(check);
  let readAt: Date | null = null;
  if (raw === 'fine' && !held && !unread) {
    if (connection?.status === 'active') readAt = connection.glanceAt;
    else if (device) readAt = device.lastReadAt;
    else if (server?.lastSeen && server.agent.connected && live.fleet?.raw?.has(server.id))
      readAt = new Date(server.lastSeen);
    // For a sign-in check the current account record is the evidence.
    else if (check === 'conn.signin' && observed.facts.accounts.get(thingId) === 'fine') readAt = now;
  }
  return {
    at: now,
    readAt,
    held,
    interrupted: !!unread || (!!heldUntil && heldUntil.getTime() > Date.parse(watch.progress.startedAt)),
    gone: raw === 'gone',
    catalog: !!connection || !!device,
  };
}

/** Run after the incident pass has committed. A fresh failure should be reported on that pass. */
export async function followPass(services: Services, live: LiveLooks, now: Date, bad: ReadonlySet<string>) {
  if (services.maintenance.paused) return;
  const burrowId = live.burrow.id;
  const watches = await followRows(services.db, burrowId, live.person.id, now, { pending: true });
  if (!watches.length) return;
  const hosts = await serverEvidence(
    services,
    burrowId,
    watches.map(({ follow }) => follow.problem.thingId),
    now,
    { backups: false },
  );
  const due = watches.filter(
    ({ follow }) =>
      !follow.lastPassAt ||
      hosts.disabled(follow.problem) ||
      (!follow.gap && !hosts.watched(follow.problem)) ||
      bad.has(follow.problem.thingId) ||
      now.getTime() - Date.parse(follow.lastPassAt) >= HEALTH_POINT_MS ||
      now.getTime() >= Date.parse(follow.progress.until),
  );
  if (!due.length) return;
  const checks = new Map<string, string[]>();
  for (const {
    follow: { problem: p },
  } of due) {
    const list = checks.get(p.thingId) ?? [];
    if (p.check) list.push(p.check);
    checks.set(p.thingId, list);
  }
  const observed = await observeThings(services, burrowId, live, [...checks.keys()], new Map(), now, checks);
  for (const { id, agentId, follow } of due) {
    // observeThings bounds a pass. An item outside that batch hasn't disappeared.
    if (!observed.raw.has(follow.problem.thingId)) continue;
    await services.pipeline
      .commit(
        checkFollowUp,
        {
          id,
          startedAt: follow.progress.startedAt,
          disabled: hosts.disabled(follow.problem),
          ...observation(follow, live, observed, now, hosts.watched(follow.problem)),
        },
        { burrowId, actorId: agentId },
      )
      .catch((err) =>
        services.log.warn(
          { err: String(err), burrowId, researchId: id },
          'incidents: a follow-up will be retried',
        ),
      );
  }
}

/** A saved problem may have aged out, or the person may have removed it or pointed it elsewhere. */
async function retainedTargets(
  services: Services,
  burrowId: string,
  owner: LiveLooks['person'],
  things: string[],
  now: Date,
) {
  const ids = (kind: string) =>
    things.flatMap((thing) => {
      const target = parseThingId(thing);
      return target?.kind === kind ? [target.id] : [];
    });
  const connections = ids('connection');
  const devices = ids('device');
  const [catalog, skills, hosts] = await Promise.all([
    connections.length
      ? services.db
          .select({ id: catalogConnections.id, changed: catalogConnections.hubCheckChangedAt })
          .from(catalogConnections)
          .where(and(eq(catalogConnections.burrowId, burrowId), inArray(catalogConnections.id, connections)))
      : [],
    devices.length
      ? services.db
          .select({ id: deviceSkills.connectionId })
          .from(deviceSkills)
          .where(
            and(
              eq(deviceSkills.burrowId, burrowId),
              eq(deviceSkills.status, 'on'),
              inArray(deviceSkills.connectionId, devices),
            ),
          )
      : [],
    serverEvidence(services, burrowId, things, now, { backups: false }),
  ]);
  const targets = new Map(catalog.map((row) => [row.id, row.changed]));
  const accounts = connections.filter((id) => !targets.has(id));
  const present = accounts.length ? await accountsSeen(services, burrowId, owner, accounts) : null;
  return (problem: RecurringProblem) => {
    const target = parseThingId(problem.thingId);
    if (!target) return false;
    if (target.kind === 'server') return hosts.watched(problem);
    if (target.kind === 'device') return skills.some((s) => s.id === target.id);
    const changed = targets.get(target.id);
    return changed === undefined
      ? present?.has(problem.thingId)
      : !changed || changed.getTime() <= Date.parse(problem.firstAt);
  };
}

/** Keep the original incident pattern available for a pending check even as it ages out of the rolling month. */
export async function withFollowUps(
  services: Services,
  burrowId: string,
  problems: RecurringProblem[],
): Promise<RecurringProblem[]> {
  const now = services.clock();
  const owner = await thePerson(services.db, burrowId);
  if (!owner?.accountId) return problems;
  const rows = await followRows(services.db, burrowId, owner.id, now);
  if (!rows.length) return problems;
  const byKey = new Map(problems.map((p) => [problemKey(p), p]));
  const missing = rows.some(({ follow: { problem } }) => !byKey.has(problemKey(problem)));
  // Current server patterns already passed the hub's watch checks. A connection id, however, can be reused.
  const verify = new Set(
    rows.flatMap(({ follow: { problem } }) =>
      problem.thingId.startsWith('server:') && byKey.has(problemKey(problem)) ? [] : [problem.thingId],
    ),
  );
  const [book, open, retained] = await Promise.all([
    quietBook(services.db, [burrowId, owner.accountId]),
    missing ? openIncidents(services.db, burrowId) : [],
    retainedTargets(services, burrowId, owner, [...verify], now),
  ]);
  for (const {
    follow: { problem, progress },
    root,
    summary,
  } of rows) {
    if (keptQuiet(problem, book.of(problem.thingId), now)) continue;
    const key = problemKey(problem);
    const current = byKey.get(key);
    if (verify.has(problem.thingId) && !retained(problem)) continue;
    if (current && Date.parse(current.lastAt) > Date.parse(progress.until)) continue;
    const active = open.some(
      (i) => sameIncident(problem, i) && (i.nature !== 'down' || !i.downStretches.at(-1)?.to),
    );
    const words = displayWords(summary ?? '');
    const fixes = words ? [{ words, at: progress.startedAt }, ...problem.fixes].slice(0, 3) : problem.fixes;
    byKey.set(key, {
      ...(current ?? { ...problem, active, fixes }),
      threadRootId: root,
      followUp: progress,
    });
  }
  return [...byKey.values()];
}
