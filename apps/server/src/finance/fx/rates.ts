/**
 * The box's ECB rates (docs/architecture/finance.md, “ECB rates”): the rate an invoice in another currency than its
 * euro books takes, the currencies its waiting documents are in, and `finance_store_fx_rates`, the command Finance's
 * signer stores what the ECB answered with.
 */
import { CurrencyCode, FinanceDate, type FinanceEcbRate } from '@whombat/core';
import { addDays, ECB_RATE_MAX_AGE_DAYS, invertEcbRate, pickEcbRate } from '@whombat/core/finance';
import { and, asc, between, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDossiers,
  financeFxCurrencies,
  financeFxRates,
} from '../../db/schema/index';
import { financeCommand } from '../module';

/** The ECB's rates are against the euro: only euro books take them. */
export const ECB_BOOKS_CURRENCY = 'EUR';

/** Quotes per command, so a currency's whole history goes in a few short transactions. */
export const FX_STORE_CHUNK = 2000;

export type FxCurrencyRow = typeof financeFxCurrencies.$inferSelect;

/**
 * The ECB rate an invoice in `currency` dated `invoiceDate` takes in books kept in `booksCurrency`: the quote of that
 * day or the last one before it (core's `pickEcbRate`), inverted to euros per unit (`invertEcbRate`). Null in books
 * that aren't in euros, for a currency the ECB doesn't quote or hasn't answered for yet, and for a day whose rate may
 * still come.
 */
export async function ecbRateFor(
  db: Db | Tx,
  burrowId: string,
  input: { currency: string | null; booksCurrency: string; invoiceDate: string | null },
): Promise<FinanceEcbRate | null> {
  const { currency, invoiceDate } = input;
  if (input.booksCurrency !== ECB_BOOKS_CURRENCY || !currency || currency === ECB_BOOKS_CURRENCY) return null;
  if (!invoiceDate || !FinanceDate.safeParse(invoiceDate).success) return null;
  const [state] = await db
    .select()
    .from(financeFxCurrencies)
    .where(and(eq(financeFxCurrencies.burrowId, burrowId), eq(financeFxCurrencies.currency, currency)));
  if (state?.state !== 'known') return null;
  const quotes = await db
    .select({ day: financeFxRates.day, quote: financeFxRates.quote })
    .from(financeFxRates)
    .where(
      and(
        eq(financeFxRates.burrowId, burrowId),
        eq(financeFxRates.currency, currency),
        between(financeFxRates.day, addDays(invoiceDate, -ECB_RATE_MAX_AGE_DAYS), invoiceDate),
      ),
    )
    .orderBy(asc(financeFxRates.day));
  const picked = pickEcbRate(quotes, invoiceDate, state.coveredThrough);
  const rate = picked ? invertEcbRate(picked.quote) : null;
  return picked && rate ? { currency, rate, date: picked.day } : null;
}

/** The ECB rate a document's draft would take now: its business's books, currency and invoice date. */
export async function dossierEcbRate(
  db: Db | Tx,
  dossier: Pick<typeof financeDossiers.$inferSelect, 'burrowId' | 'adminId' | 'fields'>,
): Promise<FinanceEcbRate | null> {
  if (!dossier.adminId) return null;
  const [admin] = await db
    .select({ baseCurrency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, dossier.adminId));
  if (!admin) return null;
  return ecbRateFor(db, dossier.burrowId, {
    currency: dossier.fields.currency,
    booksCurrency: admin.baseCurrency,
    invoiceDate: dossier.fields.issueDate,
  });
}

/** Dossiers still on their way to the books: their currency is one the box needs rates for. */
const WAITING = ['new', 'needs_review', 'ready', 'proposed'] as const;

/**
 * The currencies other than the euro that documents still waiting in the box's euro businesses are in, sorted. Empty
 * when there are none: then the box asks the ECB nothing.
 */
export async function fxCurrenciesInUse(db: Db | Tx, burrowId: string): Promise<string[]> {
  const currency = sql<string>`upper(${financeDossiers.fields}->>'currency')`;
  const rows = await db
    .selectDistinct({ currency })
    .from(financeDossiers)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeDossiers.adminId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        eq(financeAdministrations.baseCurrency, ECB_BOOKS_CURRENCY),
        inArray(financeDossiers.status, [...WAITING]),
        ne(currency, ECB_BOOKS_CURRENCY),
      ),
    );
  return rows
    .map((r) => r.currency)
    .filter((c): c is string => typeof c === 'string' && CurrencyCode.safeParse(c).success)
    .sort();
}

/** What the box knows of each currency at the ECB. */
export async function fxCurrencyStates(db: Db | Tx, burrowId: string): Promise<Map<string, FxCurrencyRow>> {
  const rows = await db.select().from(financeFxCurrencies).where(eq(financeFxCurrencies.burrowId, burrowId));
  return new Map(rows.map((r) => [r.currency, r]));
}

const Quote = z.object({
  currency: CurrencyCode,
  day: FinanceDate,
  quote: z.string().regex(/^\d{1,9}(\.\d{1,10})?$/),
});

/**
 * Stores quotes as the ECB answered them (a day already stored takes the newer quote) and what the box now knows of
 * each currency named (`currencies`), as Finance's signer. Nothing else: the drafts that wait for a rate are drafted
 * by booking afterwards.
 */
export const financeStoreFxRates = financeCommand({
  name: 'finance_store_fx_rates',
  schema: z.object({
    quotes: z.array(Quote).max(FX_STORE_CHUNK),
    currencies: z
      .array(
        z.object({
          currency: CurrencyCode,
          state: z.enum(['known', 'missing']),
          coveredThrough: FinanceDate.nullable(),
        }),
      )
      .max(100),
  }),
  async apply(tx, ctx, input) {
    if (input.quotes.length > 0)
      await tx
        .insert(financeFxRates)
        .values(input.quotes.map((q) => ({ burrowId: ctx.burrow.id, ...q })))
        .onConflictDoUpdate({
          target: [financeFxRates.burrowId, financeFxRates.currency, financeFxRates.day],
          set: { quote: sql`excluded.quote` },
        });
    for (const c of input.currencies)
      await tx
        .insert(financeFxCurrencies)
        .values({ burrowId: ctx.burrow.id, ...c, checkedAt: ctx.now })
        .onConflictDoUpdate({
          target: [financeFxCurrencies.burrowId, financeFxCurrencies.currency],
          set: {
            state: c.state,
            // What the box knew was complete stays known: a later answer never takes a day back.
            coveredThrough:
              c.state === 'known'
                ? sql`greatest(${financeFxCurrencies.coveredThrough}, ${c.coveredThrough}::date)`
                : null,
            checkedAt: ctx.now,
          },
        });
    return { quotes: input.quotes.length, currencies: input.currencies.length };
  },
});
