/**
 * Whombat Finance's copy of the ECB's euro reference rates (docs/architecture/finance.md, “ECB rates”), kept per box
 * for the currencies its euro books' documents are in. Written only by Finance's signer through the commit pipeline
 * (`finance_store_fx_rates`); a draft that took a rate holds it on its own lines, so nothing here changes a draft.
 */
import { date, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { burrows } from './tenancy';

const burrowId = () =>
  text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' });

/** One day's quote of one currency, as the ECB published it. */
export const financeFxRates = pgTable(
  'finance_fx_rates',
  {
    burrowId: burrowId(),
    currency: text('currency').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    /** Units of the currency per euro, the ECB's own decimal (`1.0827`); a draft holds its inverse. */
    quote: text('quote').notNull(),
  },
  (t) => [primaryKey({ columns: [t.burrowId, t.currency, t.day] })],
);

/** What the box knows of a currency at the ECB: whether it quotes it, and up to which day the quotes are complete. */
export const financeFxCurrencies = pgTable(
  'finance_fx_currencies',
  {
    burrowId: burrowId(),
    currency: text('currency').notNull(),
    /** `known`: the ECB quotes it and its history is stored; `missing`: the ECB answered it has no such rate. */
    state: text('state').$type<'known' | 'missing'>().notNull(),
    /**
     * The last day through which every working day's quote is stored, weekends and holidays counting as they come; what
     * the next request starts from. Null when missing.
     */
    coveredThrough: date('covered_through', { mode: 'string' }),
    /** When the ECB last answered for it. */
    checkedAt: ts('checked_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.burrowId, t.currency] })],
);
