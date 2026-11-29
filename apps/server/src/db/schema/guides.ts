/**
 * Guided setup in the personal assistant's DM (docs/decisions/assistant-guides.md AG-04, AG-07, AG-10, AG-11):
 * what the assistant already did for the person in a burrow (the welcome, the last suggestion). Written by the guide
 * engine (`guides/`) through the commit pipeline's transactions.
 */
import type { KnownGuideTopic } from '@whombat/core';
import { index, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { principals } from './principals';
import { accounts, burrows } from './tenancy';

/** The person in a burrow: the welcome (once) and the last suggestion. */
export const assistantStates = pgTable(
  'assistant_states',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The welcome was posted (or skipped because the DM already had messages) at this time: never again (AG-04). */
    welcomedAt: ts('welcomed_at'),
    /** The last occasional suggestion (AG-11) and its topic. */
    suggestedAt: ts('suggested_at'),
    suggestedTopic: text('suggested_topic').$type<KnownGuideTopic>(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.burrowId, t.personId] }),
    index('assistant_states_account_idx').on(t.accountId),
  ],
);
