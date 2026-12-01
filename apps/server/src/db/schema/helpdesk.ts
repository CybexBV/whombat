import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { catalogConnections } from './connections-catalog';
import { burrows } from './tenancy';

/**
 * Where the box is in reading a Freshdesk or Freshservice connection that a live automation listens to
 * (docs/decisions/freshworks.md): tickets updated since `since`, read page by page until every one is looked at, with
 * the ones already looked at so a ticket isn't looked at twice, the baseline before which nothing fires, and how far a
 * long ticket's conversations were read. Kept only while something listens. Bookkeeping of the poller, written outside
 * the commit pipeline.
 */
export const helpdeskCursors = pgTable('helpdesk_cursors', {
  connectionId: text('connection_id')
    .primaryKey()
    .references(() => catalogConnections.id, { onDelete: 'cascade' }),
  burrowId: text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  /**
   * When the first automation on it began listening, by the help desk's clock (to the second): a ticket made or an
   * answer written before it never fires. Null while the first read hasn't worked yet (its wait is kept all the same).
   */
  baselineAt: timestamp('baseline_at', { withTimezone: true }),
  /**
   * The baseline by the box's own clock: until a cycle could sign (`succeeded_at`), a day without one is counted from
   * here, never from the help desk's clock.
   */
  baselineBoxAt: timestamp('baseline_box_at', { withTimezone: true }),
  /**
   * The tickets updated from here on (less a little overlap, as the help desk rounds to the second) are the list the
   * poller reads now: it stays put until every page of it is read and every ticket on them looked at.
   */
  since: timestamp('since', { withTimezone: true }).notNull(),
  /**
   * Tickets already looked at since `since`, by id, with the update time they were looked at for; `~` before it when
   * the ticket is looked at once more, as it was read in the same second it changed and could change again in it. The
   * newest updates only, two thousand at most.
   */
  seen: jsonb('seen').$type<Record<string, string>>().notNull().default({}),
  /**
   * The tickets looked at on the reads around `position`, as in `seen` but kept whatever their update, so the work on a
   * read isn't forgotten before the list goes past it.
   */
  done: jsonb('done').$type<Record<string, string>>().notNull().default({}),
  /**
   * The newest update of each ticket any read showed, by id (the list's, a ticket's own, a ticket kept apart's): the
   * help desk's copies of a ticket can lag behind one another, so nothing is decided on an older one. Those updated
   * since `since` (less the overlap), two thousand at most, and every ticket kept apart.
   */
  newest: jsonb('newest').$type<Record<string, string>>().notNull().default({}),
  /**
   * How many of that list's tickets, from where it starts now, are looked at. Each read past the start overlaps the
   * last one and must show one of its tickets unchanged (`anchors`), or the list shifted and is read from its start.
   */
  position: integer('position').notNull().default(0),
  /**
   * The help desk's clock when the list's first page was read: where `since` goes once the whole list is read, as a
   * ticket can change after its page was. Null before the first page.
   */
  nextSince: timestamp('next_since', { withTimezone: true }),
  /**
   * Freshdesk: where the list being read starts now. Its list is in order of update and moves on past each page read
   * whole, so the reader stays on its first pages. Null: where the list began (`since`, less the overlap).
   */
  listSince: timestamp('list_since', { withTimezone: true }),
  /** The tickets the last read showed, by id, with their update: what the next read must show one of. */
  anchors: jsonb('anchors').$type<Record<string, string>>(),
  /**
   * How often the list was read again from its start because a read showed none of them: after a few it goes on
   * without that proof (the help desk lists tickets with the same time in another order on each page).
   */
  restarts: integer('restarts').notNull().default(0),
  /**
   * The list went on by position through tickets that share one time (their order may change): whether another pass
   * over it must show none was passed by, and the passes made for that.
   */
  ties: jsonb('ties').$type<{ checks: number; open: boolean }>(),
  /** A ticket whose conversations are being read across cycles, and the page of them to read next. */
  thread: jsonb('thread').$type<{ ticketId: string; page: number }>(),
  /**
   * Tickets the help desk wouldn't show in full or as they are now (a later page of their conversations, a 403 on the
   * ticket or its group, a copy older than one already seen): tried again apart, backing off, so the list goes on
   * meanwhile; given up after a few tries.
   */
  retries: jsonb('retries')
    .$type<
      {
        ticketId: string;
        page: number;
        tries: number;
        nextAt: string;
        windowStart: string;
        reason?: 'forbidden' | 'group' | 'lagging';
      }[]
    >()
    .notNull()
    .default([]),
  /** No read before this: how long a 429 asked to wait, or the back-off after a failure, also across a restart. */
  waitUntil: timestamp('wait_until', { withTimezone: true }),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  succeededAt: timestamp('succeeded_at', { withTimezone: true }),
  /** What keeps the last cycle from going as it should now: a failed read, or a clock it can't tell. */
  problemCode: text('problem_code'),
  problem: text('problem'),
  /**
   * What a cycle couldn't do as it should, said for a day (`notice_until`) whatever the cycles after it do: tickets it
   * may have passed by (`incomplete`), and tickets or groups the key's agent isn't let see (`access`, `group`). A newer
   * one replaces it, except that one of tickets passed by isn't replaced by another kind while it lasts.
   */
  noticeCode: text('notice_code'),
  notice: text('notice'),
  noticeUntil: timestamp('notice_until', { withTimezone: true }),
  /** How many tickets the notice is about, where it says a number (`access`, `group`). */
  noticeCount: integer('notice_count'),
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
    /**
     * When the ticket was made or the answer written, by the box's clock: the help desk's time less the difference
     * measured between the clocks.
     */
    happenedAt: timestamp('happened_at', { withTimezone: true }).notNull(),
    mirroredAt: timestamp('mirrored_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('helpdesk_items_connection_key_idx').on(t.connectionId, t.key),
    index('helpdesk_items_burrow_idx').on(t.burrowId, t.mirroredAt),
  ],
);
