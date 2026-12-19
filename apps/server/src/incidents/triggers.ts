/**
 * Published incident-trigger table operations owned by `incidents` for the automation trigger engine.
 * All writes run in the caller's transaction so claims commit or roll back atomically with the automation cursor.
 */
import { and, asc, eq, gt, isNotNull, lte } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { events, incidents, incidentTriggers } from '../db/schema/index';

export type IncidentTriggerRow = typeof incidentTriggers.$inferSelect;

/** Incident triggers whose delay has elapsed, paired with their signed event, oldest first. */
export async function listDueIncidentTriggers(db: Db | Tx, burrowId: string, now: Date) {
  return db
    .select({ pending: incidentTriggers, event: events })
    .from(incidentTriggers)
    .innerJoin(events, eq(events.id, incidentTriggers.eventId))
    .where(and(eq(incidentTriggers.burrowId, burrowId), lte(incidentTriggers.dueAt, now)))
    .orderBy(asc(incidentTriggers.dueAt))
    .limit(500);
}

/** Removes one pending delayed incident trigger inside the caller's transaction. */
export async function deleteIncidentTrigger(
  tx: Tx,
  pending: Pick<IncidentTriggerRow, 'automationId' | 'incidentId'>,
): Promise<void> {
  await tx
    .delete(incidentTriggers)
    .where(
      and(
        eq(incidentTriggers.automationId, pending.automationId),
        eq(incidentTriggers.incidentId, pending.incidentId),
      ),
    );
}

/**
 * Ends an automation's delayed incident starts still waiting for their time (switched off, or listening again): they
 * belong to how it listened before. A claim that already started keeps the incident from starting it twice.
 */
export async function deleteWaitingIncidentTriggers(tx: Tx, automationId: string): Promise<void> {
  await tx
    .delete(incidentTriggers)
    .where(and(eq(incidentTriggers.automationId, automationId), isNotNull(incidentTriggers.dueAt)));
}

/** Reads whether an incident is still open and whether it is suppressed by another cause. */
export async function incidentTriggerState(
  db: Db | Tx,
  burrowId: string,
  incidentId: string,
): Promise<{ endedAt: Date | null; cause: string | null } | null> {
  const [row] = await db
    .select({ endedAt: incidents.endedAt, cause: incidents.causeThing })
    .from(incidents)
    .where(and(eq(incidents.id, incidentId), eq(incidents.burrowId, burrowId)));
  return row ?? null;
}

/**
 * Claims or brings forward an automation's trigger on `incidentId` inside `tx`.
 * Returns true when the claim was written or updated.
 */
export async function upsertIncidentTriggerClaim(
  tx: Tx,
  input: {
    automationId: string;
    incidentId: string;
    burrowId: string;
    version: number;
    eventId: string;
    dueAt: Date | null;
    bringForwardBefore: Date;
  },
): Promise<boolean> {
  const [claim] = await tx
    .insert(incidentTriggers)
    .values({
      automationId: input.automationId,
      incidentId: input.incidentId,
      burrowId: input.burrowId,
      version: input.version,
      eventId: input.eventId,
      dueAt: input.dueAt,
    })
    .onConflictDoUpdate({
      target: [incidentTriggers.automationId, incidentTriggers.incidentId],
      set: { eventId: input.eventId, dueAt: input.dueAt },
      setWhere: and(
        eq(incidentTriggers.version, input.version),
        isNotNull(incidentTriggers.dueAt),
        gt(incidentTriggers.dueAt, input.bringForwardBefore),
      ),
    })
    .returning({ automationId: incidentTriggers.automationId });
  return !!claim;
}
