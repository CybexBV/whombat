/**
 * Reading mail connections, listened mail triggers and mirrored mail items for automations.
 */
import type { AutomationDefinition, ConnectorProvider, MailTrigger } from '@whombat/core';
import { and, eq, inArray, isNull, or, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import { normalizeRfcMessageId } from '../connectors/types';
import type { Db, Tx } from '../db/client';
import {
  automationCursors,
  automations,
  automationVersions,
  connections,
  events,
  mailTriggerItems,
} from '../db/schema/index';
import { thePersonAccountId } from '../domain/the-person';
import type { MirroredMailItem } from './items';

export type MailConnectionRow = typeof connections.$inferSelect;

/** All `mail` triggers on a definition. */
export function mailTriggersOf(definition: AutomationDefinition | null | undefined): MailTrigger[] {
  return (definition?.triggers ?? []).filter((t): t is MailTrigger => t.kind === 'mail');
}

/**
 * Loads a connected mailbox belonging to the burrow's person that has the `mail` service enabled;
 * returns null if it does not exist, belongs to another account, or lacks mail.
 */
export async function mailConnectionRow(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
): Promise<MailConnectionRow | null> {
  const accountId = await thePersonAccountId(db, burrowId);
  if (!accountId) return null;
  const [row] = await db
    .select()
    .from(connections)
    .where(and(eq(connections.id, connectionId), eq(connections.accountId, accountId)));
  if (!row?.services.includes('mail')) return null;
  return row;
}

/** Every connected mailbox of the burrow's person (for `automation_read`'s `mailConnections`). */
export async function personMailConnections(db: Db | Tx, burrowId: string): Promise<MailConnectionRow[]> {
  const accountId = await thePersonAccountId(db, burrowId);
  if (!accountId) return [];
  const rows = await db.select().from(connections).where(eq(connections.accountId, accountId));
  return rows.filter((r) => r.services.includes('mail'));
}

export interface ListenedMailEntry {
  automationId: string;
  automationName: string;
  trigger: MailTrigger;
  activeAt: Date;
}

export interface ListenedMailbox {
  burrowId: string;
  /** Earliest activation time among live automations watching this mailbox. */
  since: Date;
  triggers: MailTrigger[];
  entries: ListenedMailEntry[];
}

/**
 * Every mailbox watched by at least one live (published, non-deleted) automation, together with all active
 * `mail` triggers listening to it so the watcher can match headers before fetching any message body.
 */
export async function listenedMailConnections(db: Db): Promise<Map<string, ListenedMailbox>> {
  const rows = await db
    .select({
      automationId: automations.id,
      automationName: automations.name,
      burrowId: automations.burrowId,
      mailActiveAt: automations.mailActiveAt,
      publishedAt: automationVersions.publishedAt,
      definition: automationVersions.definition,
    })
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
        eq(automations.status, 'published'),
        isNull(automations.deletedAt),
        sql`exists (select 1 from jsonb_array_elements(${automationVersions.definition} -> 'triggers') as t
          where t ->> 'kind' = 'mail')`,
      ),
    );
  const out = new Map<string, ListenedMailbox>();
  for (const { automationId, automationName, burrowId, mailActiveAt, publishedAt, definition } of rows) {
    const activeAt = mailActiveAt ?? publishedAt;
    for (const trigger of mailTriggersOf(definition)) {
      const entry: ListenedMailEntry = { automationId, automationName, trigger, activeAt };
      const existing = out.get(trigger.connectionId);
      if (existing) {
        existing.triggers.push(trigger);
        existing.entries.push(entry);
        if (activeAt < existing.since) existing.since = activeAt;
      } else {
        out.set(trigger.connectionId, { burrowId, since: activeAt, triggers: [trigger], entries: [entry] });
      }
    }
  }
  return out;
}

/**
 * Checks whether an incoming email has already been mirrored for this mailbox by provider id or RFC 5322 Message-ID
 * (avoids duplicate full reads when a message moves folders or IMAP reassigns its UID).
 */
export async function hasMirroredMailItem(
  db: Db | Tx,
  connectionId: string,
  externalId: string,
  rfcMessageId?: string | null,
): Promise<boolean> {
  const normalized = normalizeRfcMessageId(rfcMessageId);
  const match = normalized
    ? or(eq(mailTriggerItems.externalId, externalId), eq(mailTriggerItems.messageId, normalized))
    : eq(mailTriggerItems.externalId, externalId);
  const [row] = await db
    .select({ id: mailTriggerItems.id })
    .from(mailTriggerItems)
    .where(and(eq(mailTriggerItems.connectionId, connectionId), match))
    .limit(1);
  return Boolean(row);
}

/** Loads a mirrored matched email row for `eventFacts`; null when missing. */
export async function mirroredMailItem(db: Db | Tx, rowId: string): Promise<MirroredMailItem | null> {
  const [row] = await db.select().from(mailTriggerItems).where(eq(mailTriggerItems.id, rowId));
  if (!row) return null;
  const omittedAttachmentCount = row.attachments.reduce(
    (sum, att) =>
      sum + (typeof att.omittedAfter === 'number' && att.omittedAfter > 0 ? Math.trunc(att.omittedAfter) : 0),
    0,
  );
  return {
    id: row.id,
    burrowId: row.burrowId,
    connectionId: row.connectionId,
    provider: row.provider as ConnectorProvider,
    mailbox: row.mailbox,
    externalId: row.externalId,
    threadId: row.threadId,
    webUrl: row.webUrl,
    fromHeader: row.fromHeader,
    fromAddress: row.fromAddress,
    subject: row.subject,
    snippet: row.snippet,
    body: row.body,
    bodyTruncated: row.bodyTruncated,
    attachments: row.attachments,
    omittedAttachmentCount,
    attachmentIds: row.attachmentIds ?? [],
    receivedAt: row.receivedAt,
  };
}

/**
 * The cached text of a mailbox no live mail automation watches any more. Nothing reads it again: a rule switched back on
 * starts only from mail that arrives after, so it goes whether or not the trigger scanner reached its event (which it
 * stops doing once the last such rule went, when no other automation reads events).
 */
export function unwatchedMailText() {
  return sql`(${mailTriggerItems.body} <> '' or ${mailTriggerItems.snippet} <> '') and not exists (
    select 1 from ${automations} as a
    inner join ${automationVersions} as v on v.automation_id = a.id and v.n = a.current_version
    where a.burrow_id = ${mailTriggerItems.burrowId}
      and a.status = 'published'
      and a.deleted_at is null
      and exists (select 1 from jsonb_array_elements(v.definition -> 'triggers') as t
        where t ->> 'kind' = 'mail' and t ->> 'connectionId' = ${mailTriggerItems.connectionId})
  )`;
}

/** A mail event behind the automation cursor can never supply text to a new run again. */
export function consumedMailText() {
  return sql`(${mailTriggerItems.body} <> '' or ${mailTriggerItems.snippet} <> '') and exists (
    select 1 from ${events} as e
    inner join ${automationCursors} as c on c.burrow_id = e.burrow_id
    where e.burrow_id = ${mailTriggerItems.burrowId}
      and e.type = 'mail.received'
      and e.seq <= c.seq
      and e.payload->>'rowId' = ${mailTriggerItems.id}
  )`;
}

/**
 * Clears cached email text (`body`, `snippet`) for mirrored mail items whose signed `mail.received` events were
 * consumed by the automation cursor. Runs inside the caller's transaction so clearing commits or rolls back atomically
 * with the cursor, even when no run started. No-ops without touching the database when `rowIds` is empty.
 */
export async function consumeMailTriggerContent(
  tx: Tx,
  burrowId: string,
  rowIds: readonly string[],
): Promise<void> {
  if (!rowIds.length) return;
  await tx
    .update(mailTriggerItems)
    .set({ body: '', snippet: '' })
    .where(and(eq(mailTriggerItems.burrowId, burrowId), inArray(mailTriggerItems.id, [...rowIds])));
}

/**
 * SQL predicate that holds while an attachment id is still referenced by a retained `mail_trigger_items` dedup row.
 * Callers sweeping unsent attachments compose it directly into their delete query without extra database calls.
 */
export function mailTriggerRetainsAttachment(attachmentId: SQLWrapper): SQL {
  return sql`exists (select 1 from ${mailTriggerItems} where ${attachmentId} = any(${mailTriggerItems.attachmentIds}))`;
}
