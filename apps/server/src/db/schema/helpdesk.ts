import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { catalogConnections } from './connections-catalog';
import { burrows } from './tenancy';

/**
 * Where the box is in reading a Freshdesk or Freshservice connection that a live automation listens to
 * (docs/decisions/freshworks.md): tickets updated since `since`, with the ones seen at the edge so a ticket isn't
 * looked at twice, and the baseline before which nothing fires. Kept only while something listens. Bookkeeping of the
 * poller, written outside the commit pipeline.
 */
export const helpdeskCursors = pgTable('helpdesk_cursors', {
  connectionId: text('connection_id')
    .primaryKey()
    .references(() => catalogConnections.id, { onDelete: 'cascade' }),
  burrowId: text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  /** The help desk's own time of its first read: a ticket made or an answer written before it never fires. */
  baselineAt: timestamp('baseline_at', { withTimezone: true }).notNull(),
  /** Tickets updated from here on are read next (less a little overlap, as the help desk rounds to the second). */
  since: timestamp('since', { withTimezone: true }).notNull(),
  /** Tickets already looked at near `since`, by id, with the update time they were looked at for. */
  seen: jsonb('seen').$type<Record<string, string>>().notNull().default({}),
  /**
   * The page of the listing from `since` to read first: past 1 only while more tickets than a cycle reads share the
   * same window (a bulk change), so the next cycle goes on where this one stopped.
   */
  page: integer('page').notNull().default(1),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  succeededAt: timestamp('succeeded_at', { withTimezone: true }),
  problemCode: text('problem_code'),
  problem: text('problem'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A new ticket or a customer's answer that a live help desk automation listens to: deduplicated on
 * `(connection_id, key)` (`created:<ticket>`, `reply:<conversation>`), so each fires once, across restarts too. The
 * signed `helpdesk.*` event carries only the row id; what the customer wrote (`excerpt`) is cleared once the
 * automations' scan read it.
 */
export const helpdeskItems = pgTable(
  'helpdesk_items',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    /** `ticket_created` or `requester_replied`. */
    event: text('event').notNull(),
    /** `freshdesk` or `freshservice`. */
    product: text('product').notNull(),
    ticketId: text('ticket_id').notNull(),
    subject: text('subject').notNull(),
    requester: text('requester').notNull(),
    /** The help desk's numbers (1–4 priority, 2–5 status and an account's own above). */
    priority: integer('priority'),
    status: integer('status'),
    ticketType: text('ticket_type'),
    groupId: text('group_id'),
    groupName: text('group_name'),
    /** What the customer wrote, cut short; emptied once read. */
    excerpt: text('excerpt').notNull(),
    url: text('url').notNull(),
    /** When the ticket was made or the answer written, by the help desk's clock. */
    happenedAt: timestamp('happened_at', { withTimezone: true }).notNull(),
    mirroredAt: timestamp('mirrored_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('helpdesk_items_connection_key_idx').on(t.connectionId, t.key),
    index('helpdesk_items_burrow_idx').on(t.burrowId, t.mirroredAt),
  ],
);
