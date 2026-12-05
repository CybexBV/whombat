/**
 * The facts of Finance's To do setup list the owner left out for good or put off for a while (docs/decisions/finance.md,
 * “The top of To do”). Written only through the commit pipeline (`finance.setupDismiss`).
 */
import { date, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { financeAdministrations } from './finance';
import { principals } from './principals';
import { burrows } from './tenancy';

const burrowId = () =>
  text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' });

/**
 * A fact of To do's setup list the owner left out, per business, by the fact's key (`no_statements:<bank account>`,
 * `statements_stop:<bank account>:<period>`, `opening_balance`, `earlier_returns:<last period>`): for good while `until`
 * is null, else put off with *Later* until that day (the box's calendar), when it asks again.
 */
export const financeSetupDismissals = pgTable(
  'finance_setup_dismissals',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    key: text('key').notNull(),
    dismissedAt: ts('dismissed_at').notNull(),
    dismissedBy: text('dismissed_by').references(() => principals.id, { onDelete: 'set null' }),
    until: date('until', { mode: 'string' }),
  },
  (t) => [primaryKey({ name: 'finance_setup_dismissals_pk', columns: [t.adminId, t.key] })],
);
