/**
 * Triggers (bp-automations BP-C05): each burrow's signed `events` after its durable cursor become runs of the live
 * automations they match (deduped by automation + version + event), and the cursor moves past them, in one transaction.
 */
import { triggerMatches, upsTrigger } from '@whombat/core';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { applyContext, loadBurrowRow } from '../../commit/pipeline';
import type { TxSession } from '../../commit/types';
import { MAIL_SINCE_SKEW_MS } from '../../connectors/types';
import type { Db } from '../../db/client';
import {
  automationCursors,
  automationRuns,
  automations,
  automationVersions,
  events,
} from '../../db/schema/index';
import {
  consumeHelpdeskItemContent,
  HELPDESK_EVENT_TYPES,
  HELPDESK_SKEW_MS,
} from '../../helpdesk-triggers/items';
import { tServer } from '../../i18n/catalog';
import { burrowLocale } from '../../i18n/locale';
import { iso } from '../../lib/time';
import { consumeMailTriggerContent } from '../../mail-triggers/index';
import { inBurrow } from '../../read/conversations';
import { loadPrincipalRow, toActor } from '../../read/principals';
import type { Services } from '../../services';
import { LIMITED_WORDS, tellLimited } from '../../trackers/stuck';
import { publisherCheck } from '../authority';
import { itemThread } from '../github-items';
import { smartHomeTriggersFor } from '../home-triggers';
import { listensFromEvent } from '../listening';
import { burrowRunsLastHour, createRun, runsToday } from '../runs';
import { postInRunThread } from '../steps/thread';
import { ACTIVE_RUN_STATUSES, type AutomationRunRow, listensToEvents, readsEvents } from '../store';
import { EVENT_TYPES, eventCause, eventFacts } from './event-facts';
import {
  claimDueHomeWait,
  claimHomeChange,
  coolingDown,
  dropHomeWait,
  dueHomeWaits,
  type HomeNow,
} from './home-waits';
import {
  claimIncidentTrigger,
  dropIncidentTrigger,
  dueIncidentTriggers,
  liveChecks,
} from './incident-triggers';
import type { EngineOptions } from './options';

/** The engine's limits a scan applies, read as they are at each event (the engine's own options). */
export type TriggerLimits = Pick<EngineOptions, 'maxCausalDepth' | 'burrowRunsPerHour'>;

/**
 * Burrows with a live automation that reads events (a message, reaction or GitHub trigger in its current version).
 * Only those are scanned (SV-03): a burrow whose automations only run on schedules, webhooks or by hand takes no lock
 * and moves no cursor; publishing or switching one on that reads events starts its cursor at the latest event
 * (`listenFrom`).
 */
export async function eventBurrows(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ burrowId: automationCursors.burrowId })
    .from(automationCursors)
    .innerJoin(automations, eq(automations.burrowId, automationCursors.burrowId))
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(
      and(
        eq(automations.status, 'published'),
        isNull(automations.deletedAt),
        listensToEvents(automationVersions.definition),
      ),
    );
  return rows.map((r) => r.burrowId);
}

async function liveAutomations(db: Db, burrowId: string) {
  const rows = await db
    .select({ a: automations, v: automationVersions })
    .from(automations)
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(
      and(
        eq(automations.burrowId, burrowId),
        eq(automations.status, 'published'),
        isNull(automations.deletedAt),
      ),
    );
  return rows;
}

/** The burrow's events after its cursor (500 at most): the runs they start, and the cursor after them. */
export async function scanBurrow(
  services: Services,
  limits: TriggerLimits,
  burrowId: string,
): Promise<number> {
  const { result } = await services.pipeline.transact(burrowId, async (session) => {
    const tx = session.tx;
    const [cursor] = await tx
      .select()
      .from(automationCursors)
      .where(eq(automationCursors.burrowId, burrowId))
      .for('update');
    if (!cursor) return 0;
    const live = (await liveAutomations(tx, burrowId)).filter((r) =>
      r.v.definition.triggers.some(readsEvents),
    );
    const batch = await tx
      .select()
      .from(events)
      .where(and(eq(events.burrowId, burrowId), gt(events.seq, cursor.seq)))
      .orderBy(asc(events.seq))
      .limit(500);
    let created = 0;
    const now = services.clock();
    // While the release the box would go back to can't run thing automations, something going down or coming back
    // claims no incident and starts nothing; a delayed start already waiting keeps its time.
    const things = await services.newerAutomations.thingsReady();
    const due = things ? await dueIncidentTriggers(tx, burrowId, now) : [];
    const active = liveChecks(services, burrowId, now);
    // The same for automations that act without AI: Home Assistant and Protect start nothing meanwhile, and a delayed
    // start keeps its time.
    const direct = await services.newerAutomations.directReady();
    const waits = direct ? await dueHomeWaits(tx, burrowId, now) : [];
    // And for help desk automations: a ticket noticed meanwhile starts nothing.
    const helpdesk = await services.newerAutomations.helpdeskReady();
    const homeNow: HomeNow = (connectionId, entity) =>
      smartHomeTriggersFor(services).current(connectionId, entity);
    const work = [
      ...due.map(({ event, pending }) => ({ event, pending, wait: null })),
      ...waits.map(({ event, wait }) => ({ event, pending: null, wait })),
      ...batch
        .filter((event) => EVENT_TYPES.includes(event.type))
        .map((event) => ({ event, pending: null, wait: null })),
    ];
    for (const { event, pending, wait } of work) {
      if (pending) await dropIncidentTrigger(tx, pending);
      const facts = live.length ? await eventFacts(tx, event) : null;
      // A wait of an automation switched off or published again since (its version isn't live any more), of a change
      // from before it last began listening, or of a change Whombat can't read, ends here: nothing else would end it.
      if (
        wait &&
        (facts?.facts.kind !== 'home_state' ||
          !live.some(
            ({ a, v }) =>
              a.id === wait.automationId && v.n === wait.version && !heardBefore(a, event, 'home_state'),
          ))
      ) {
        await dropHomeWait(tx, wait.automationId, wait.key);
        continue;
      }
      if (!facts) continue;
      const cause = await eventCause(tx, event, facts);
      for (const { a, v } of live) {
        if (pending && (pending.automationId !== a.id || pending.version !== v.n)) continue;
        if (wait && wait.automationId !== a.id) continue;
        const kind = facts.facts.kind;
        // Signed before this automation began listening: it was for the others the shared cursor still read for.
        if (heardBefore(a, event, kind)) continue;
        if (kind === 'home_state' || kind === 'protect') {
          // What Home Assistant or Protect saw before this version was published was for another automation.
          if (!direct || event.createdAt < v.publishedAt) continue;
          if (
            kind === 'home_state' &&
            !(wait
              ? await claimDueHomeWait(tx, wait, v.n, v.definition, facts.facts, now, homeNow)
              : await claimHomeChange(tx, a.id, v.n, v.definition, facts.facts, event))
          )
            continue;
        }
        if (!v.definition.triggers.some((t) => triggerMatches(t, facts.facts))) continue;
        // Mail already present when this automation's mail trigger became active must never start it (allow 5 s for
        // provider/box clock skew on freshly arrived mail).
        if (facts.facts.kind === 'mail') {
          const activeAt = a.mailActiveAt ?? v.publishedAt;
          if (
            event.createdAt < activeAt ||
            (facts.receivedAt && facts.receivedAt.getTime() < activeAt.getTime() - MAIL_SINCE_SKEW_MS)
          )
            continue;
        }
        // A change of place noticed before this version was published was for another automation's listening.
        if (facts.facts.kind === 'findmy' && event.createdAt < v.publishedAt) continue;
        // A ticket or an answer from before this automation listened never starts it, also when another automation on
        // the same help desk had it noticed. Its time is by the box's clock already; a few seconds allow for rounding.
        if (facts.facts.kind === 'helpdesk') {
          const activeAt = a.helpdeskActiveAt ?? v.publishedAt;
          if (
            !helpdesk ||
            event.createdAt < activeAt ||
            (facts.receivedAt && facts.receivedAt.getTime() < activeAt.getTime() - HELPDESK_SKEW_MS)
          )
            continue;
        }
        // Loop guards: automation-caused events stop at a small depth, and never trigger their own automation.
        if (
          cause.depth > limits.maxCausalDepth ||
          cause.chain.includes(a.id) ||
          event.actorId === a.principalId
        )
          continue;
        if (facts.facts.kind === 'thing') {
          if (!things || event.createdAt < (a.thingActiveAt ?? v.publishedAt)) continue;
          const triggers = v.definition.triggers.filter((t) => t.kind === 'thing');
          const safety =
            facts.facts.event === 'problem' &&
            triggers.some(upsTrigger) &&
            v.definition.steps.some((s) => s.kind === 'run_action');
          if (!(await claimIncidentTrigger(tx, a.id, v.n, triggers, facts.facts, event, now, active, safety)))
            continue;
        }
        const conversationId = facts.conversationId ?? v.definition.conversationId;
        // The publisher must still be allowed, and still read the room the event happened in (BP-C20): otherwise
        // nothing of it reaches a step. It shows as a Blocked, skipped run (at most one an hour).
        const refused = await triggerRefusal(tx, burrowId, v.publishedById, facts.conversationId);
        if (refused) {
          const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000).toISOString();
          await createRun(session, {
            automation: a,
            definition: v.definition,
            version: v.n,
            publishedById: v.publishedById,
            trigger: facts.info(event),
            triggerKey: `blocked:${hour}`,
            scope: { kind: String(facts.scope.kind ?? 'event'), text: '' },
            conversationId,
            threadRootId: null,
            causalDepth: cause.depth,
            causalChain: [...cause.chain, a.id].slice(-10),
            startedById: null,
            test: false,
            now,
            skippedBecause: refused,
            blocked: true,
          });
          continue;
        }
        // One run at a time per thread: a reply (or a 🐛) in a thread this automation is still working on is part
        // of that run's conversation, not a new report.
        if (facts.threadRootId && (await activeRunInThread(tx, a.id, facts.threadRootId))) continue;
        // One active run at a time per monitoring finding: if the finding reopens while a run is waiting on a
        // Fix it card or still running, note it once in that run's thread and start no second run.
        if (facts.facts.kind === 'tracker' && facts.facts.itemKind === 'finding' && facts.itemKey) {
          const active = await activeRunForItem(tx, a.id, facts.itemKey);
          if (active) {
            if ((facts.reopened ?? 0) > 0 && active.threadRootId) {
              await postFindingReopened(session, burrowId, a.principalId, active, now);
            }
            continue;
          }
        }
        // A sensor that flaps or a doorbell pressed again: one run, then quiet for the automation's cooldown.
        if (await coolingDown(tx, a.id, v.definition, now)) continue;
        const limited =
          (await runsToday(session, a.id, now)) >= v.definition.limits.maxRunsPerDay
            ? 'day'
            : (await burrowRunsLastHour(tx, burrowId, now)) >= limits.burrowRunsPerHour
              ? 'hour'
              : null;
        if (limited) {
          // A customer's report isn't let go quietly (report-trackers.md TA-64): a skipped run keeps it, in the same
          // commit as the cursor that moves past it, and the person hears — now, and from the poll's sweep
          // (`resendLimited`) should this hearing be lost.
          if (facts.scope.kind === 'tracker') {
            const scope = facts.scope;
            await createRun(session, {
              automation: a,
              definition: v.definition,
              version: v.n,
              publishedById: v.publishedById,
              trigger: facts.info(event),
              triggerKey: `limited-${limited}:${event.id}`,
              scope,
              conversationId,
              threadRootId: null,
              causalDepth: cause.depth,
              causalChain: [...cause.chain, a.id].slice(-10),
              startedById: null,
              test: false,
              itemKey: facts.itemKey,
              now,
              skippedBecause: LIMITED_WORDS[limited],
            });
            session.after(() => tellLimited(services, burrowId, scope, limited));
          }
          continue;
        }
        // One issue or pull request, one thread (automation-recipes.md): a later run about it goes on in the thread
        // an earlier run of this automation started in its room.
        const threadRootId =
          facts.threadRootId ??
          (facts.itemKey ? await itemThread(tx, a.id, facts.itemKey, conversationId) : null);
        const runId = await createRun(session, {
          automation: a,
          definition: v.definition,
          version: v.n,
          publishedById: v.publishedById,
          trigger: facts.info(event),
          triggerKey:
            facts.triggerKey ??
            (facts.facts.kind === 'thing'
              ? `incident:${facts.facts.incident.incidentId}`
              : `evt:${event.id}`),
          scope: facts.scope,
          conversationId,
          threadRootId,
          causalDepth: cause.depth,
          causalChain: [...cause.chain, a.id].slice(-10),
          startedById: null,
          test: false,
          itemKey: facts.itemKey,
          now,
        });
        if (runId) created++;
      }
    }
    // Every run that matched has its own scope. Clear the mail cache as the cursor consumes the event, even
    // when the automation was switched off, hit a limit, or otherwise started no run.
    const mailRows = batch.flatMap(({ type, payload }) =>
      type === 'mail.received' && typeof payload.rowId === 'string' ? [payload.rowId] : [],
    );
    await consumeMailTriggerContent(tx, burrowId, mailRows);
    // The same for what a customer wrote on a help desk ticket.
    const ticketRows = batch.flatMap(({ type, payload }) =>
      HELPDESK_EVENT_TYPES.includes(type) && typeof payload.rowId === 'string' ? [payload.rowId] : [],
    );
    await consumeHelpdeskItemContent(tx, burrowId, ticketRows);
    const last = batch[batch.length - 1];
    if (last)
      await tx
        .update(automationCursors)
        .set({ seq: last.seq, updatedAt: now })
        .where(eq(automationCursors.burrowId, burrowId));
    return created;
  });
  return result;
}

/**
 * Whether an event came no later than the latest one when this automation began listening (published, switched on, or
 * given other triggers): the cursor is the burrow's, so it may still read such events for another automation. Mail and
 * help desks go by their own times.
 */
function heardBefore(a: { eventsFromSeq: number | null }, event: { seq: number }, kind: string): boolean {
  return listensFromEvent(kind) && a.eventsFromSeq !== null && event.seq <= a.eventsFromSeq;
}

/** Why an event may not start a run of an automation its publisher can no longer act for (null: it may). */
async function triggerRefusal(
  tx: Db,
  burrowId: string,
  publishedById: string,
  conversationId: string | null,
): Promise<string | null> {
  const who = await publisherCheck(tx, burrowId, publishedById);
  if (!who.ok) return `Blocked: ${who.reason}`;
  if (conversationId && !(await inBurrow(tx, burrowId, conversationId)))
    return 'Blocked: the room this automation listens to is gone, so it can’t act on what happens there.';
  return null;
}

/** Whether this automation has a run going for this thread (a reply in it is part of that run). */
async function activeRunInThread(tx: Db, automationId: string, threadRootId: string): Promise<boolean> {
  // The run's own thread, or the thread of the message that started it: a run posts in its publisher's Chat, away from
  // the thread it was started from (automations/rooms.ts; one-agent.md OA-S103).
  const startedThere = sql`exists (select 1 from messages m where m.id = ${automationRuns.trigger} ->> 'messageId' and coalesce(m.thread_root_id, m.id) = ${threadRootId})`;
  const [row] = await tx
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automationId),
        or(eq(automationRuns.threadRootId, threadRootId), startedThere),
        inArray(automationRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .limit(1);
  return !!row;
}

/** The active run of this automation for `itemKey`, if one is still queued, running or waiting. */
async function activeRunForItem(
  tx: Db,
  automationId: string,
  itemKey: string,
): Promise<AutomationRunRow | null> {
  const [row] = await tx
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automationId),
        eq(automationRuns.itemKey, itemKey),
        inArray(automationRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .orderBy(desc(automationRuns.createdAt))
    .limit(1);
  return row ?? null;
}

/** Posts one short line (“It came back.”) in an active finding run’s thread when its finding reopens. */
async function postFindingReopened(
  session: TxSession,
  burrowId: string,
  principalId: string,
  run: AutomationRunRow,
  now: Date,
): Promise<void> {
  const [burrow, principal] = await Promise.all([
    loadBurrowRow(session.tx, burrowId),
    loadPrincipalRow(session.tx, principalId),
  ]);
  if (!burrow || !principal) return;
  const locale = await burrowLocale(session.services, burrowId);
  const postCtx = applyContext(session, {
    burrow,
    actor: toActor(principal),
    now,
    at: iso(now),
    decision: null,
    requirement: null,
    approvalId: null,
    onBehalfOf: {},
  });
  await postInRunThread(postCtx, run, tServer(locale, 'automations.finding.cameBack'));
}
