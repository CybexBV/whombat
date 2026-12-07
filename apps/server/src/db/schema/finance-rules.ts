/**
 * The owner's rules for a party's payments (docs/architecture/finance.md, “Payment groups and rules”): “Also for new
 * payments from {party}”. New payments of that party in that business and direction take the answer and are booked by
 * themselves by Finance's signer, each booking naming its rule in its draft's origin. Written only through the commit
 * pipeline (`finance.bankAnswerGroup`, `finance.bankRuleAdd`, `finance.bankRuleStop`, and the rules' own run).
 */
import type { FinanceSameWayAnswer } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { bigint, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { financeAdministrations } from './finance';
import { principals } from './principals';
import { burrows } from './tenancy';

/**
 * One rule. `party_key` is core's `paymentPartyKey` (`iban:NL…`, else `name:…`); `largest` the largest payment the
 * owner answered for it (positive cents; never one it booked itself), so one more than twice as large waits for the owner. A stopped rule stays for its
 * bookings' trail; one party, business, direction and currency has at most one active rule.
 */
export const financeBankRules = pgTable(
  'finance_bank_rules',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    partyKey: text('party_key').notNull(),
    partyIban: text('party_iban'),
    name: text('name'),
    direction: text('direction').$type<'out' | 'in'>().notNull(),
    currency: text('currency').notNull(),
    answer: jsonb('answer').$type<FinanceSameWayAnswer>().notNull(),
    largest: bigint('largest', { mode: 'number' }).notNull(),
    uses: integer('uses').notNull().default(0),
    lastUsedAt: ts('last_used_at'),
    madeAt: ts('made_at').notNull(),
    madeBy: text('made_by').references(() => principals.id, { onDelete: 'set null' }),
    stoppedAt: ts('stopped_at'),
    stoppedBy: text('stopped_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('finance_bank_rules_active_idx')
      .on(t.adminId, t.partyKey, t.direction, t.currency)
      .where(sql`${t.stoppedAt} is null`),
    index('finance_bank_rules_burrow_idx').on(t.burrowId),
  ],
);
