/**
 * The box's ECB rates (docs/architecture/finance.md, “ECB rates”): the rate an invoice in another currency than its
 * euro books takes, the currencies its waiting invoices are in, and `finance_store_fx_rates`, the command Finance's
 * signer stores what the ECB answered with. One rule says which documents take the ECB's rate (`takesEcbRate`): the
 * currency scan, the drafter and the document page all read it, so a receipt never makes the box ask the ECB.
 */
import { CurrencyCode, type DossierKind, FinanceDate, type FinanceEcbRate } from '@whombat/core';
import {
  addDays,
  ECB_RATE_MAX_AGE_DAYS,
  invertEcbRate,
  isKnownCurrency,
  pickEcbRate,
} from '@whombat/core/finance';
import { and, asc, between, eq, gt, inArray, ne, sql } from 'drizzle-orm';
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

/**
 * The documents that take the ECB's rate: invoices and credit notes. A receipt in another currency keeps the owner's
 * question, as the plan's item 12 says (invoices only).
 */
export const ECB_RATE_KINDS: readonly DossierKind[] = [
  'purchase_invoice',
  'sales_invoice',
  'purchase_credit_note',
  'sales_credit_note',
];

/**
 * Whether a document takes the ECB's rate: an invoice or credit note in a currency other than its euro books whose
 * decimals Whombat knows (one it doesn't would be drafted at a guess and never fit).
 */
export function takesEcbRate(input: {
  kind: string | null;
  currency: string | null;
  booksCurrency: string;
}): boolean {
  return (
    input.booksCurrency === ECB_BOOKS_CURRENCY &&
    !!input.kind &&
    (ECB_RATE_KINDS as readonly string[]).includes(input.kind) &&
    !!input.currency &&
    input.currency !== ECB_BOOKS_CURRENCY &&
    isKnownCurrency(input.currency)
  );
}

/** Quotes per command, so a currency's whole history goes in a few short transactions. */
export const FX_STORE_CHUNK = 2000;

export type FxCurrencyRow = typeof financeFxCurrencies.$inferSelect;

/**
 * The ECB rate an invoice of `kind` in `currency` dated `invoiceDate` takes in books kept in `booksCurrency`: the quote
 * of that day or, across days the ECB publishes nothing on, the last one before it (core's `pickEcbRate`), inverted to
 * euros per unit (`invertEcbRate`). Null for a document that takes none (`takesEcbRate`), for a currency the ECB
 * doesn't quote or hasn't answered for yet, and for a working day whose quote isn't stored.
 */
export async function ecbRateFor(
  db: Db | Tx,
  burrowId: string,
  input: { kind: string | null; currency: string | null; booksCurrency: string; invoiceDate: string | null },
): Promise<FinanceEcbRate | null> {
  const { currency, invoiceDate } = input;
  if (!currency || !takesEcbRate(input)) return null;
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
  const picked = pickEcbRate(quotes, invoiceDate);
  const rate = picked ? invertEcbRate(picked.quote) : null;
  return picked && rate ? { currency, rate, date: picked.day } : null;
}

/** The books' currency of a business, or null for one that isn't there. */
export async function booksCurrencyOf(db: Db | Tx, adminId: string | null): Promise<string | null> {
  if (!adminId) return null;
  const [admin] = await db
    .select({ baseCurrency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  return admin?.baseCurrency ?? null;
}

/** Dossiers still on their way to the books: their currency is one the box needs rates for. */
const WAITING = ['new', 'needs_review', 'ready', 'proposed'] as const;

/**
 * The currencies other than the euro that invoices still waiting in the box's euro businesses are in (`takesEcbRate`),
 * sorted. Empty when there are none: then the box asks the ECB nothing.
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
        inArray(financeDossiers.kind, [...ECB_RATE_KINDS]),
        ne(currency, ECB_BOOKS_CURRENCY),
      ),
    );
  return rows
    .map((r) => r.currency)
    .filter(
      (c): c is string => typeof c === 'string' && CurrencyCode.safeParse(c).success && isKnownCurrency(c),
    )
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
 * each currency named (`currencies`), as Finance's signer, with when the request went out (`askedAt`). An answer to a
 * request older than one already stored for a currency never overwrites it: its quotes only fill days the box lacks,
 * and the currency's state stays as the newer answer left it. Nothing else: the drafts that wait for a rate are drafted
 * by booking afterwards.
 */
export const financeStoreFxRates = financeCommand({
  name: 'finance_store_fx_rates',
  schema: z.object({
    askedAt: z.iso.datetime(),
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
    const askedAt = new Date(input.askedAt);
    const named = [
      ...new Set([...input.quotes.map((q) => q.currency), ...input.currencies.map((c) => c.currency)]),
    ];
    const newer =
      named.length === 0
        ? new Set<string>()
        : new Set(
            (
              await tx
                .select({ currency: financeFxCurrencies.currency })
                .from(financeFxCurrencies)
                .where(
                  and(
                    eq(financeFxCurrencies.burrowId, ctx.burrow.id),
                    inArray(financeFxCurrencies.currency, named),
                    gt(financeFxCurrencies.checkedAt, askedAt),
                  ),
                )
            ).map((r) => r.currency),
          );
    const rows = (quotes: typeof input.quotes) => quotes.map((q) => ({ burrowId: ctx.burrow.id, ...q }));
    const fresh = input.quotes.filter((q) => !newer.has(q.currency));
    const late = input.quotes.filter((q) => newer.has(q.currency));
    if (fresh.length > 0)
      await tx
        .insert(financeFxRates)
        .values(rows(fresh))
        .onConflictDoUpdate({
          target: [financeFxRates.burrowId, financeFxRates.currency, financeFxRates.day],
          set: { quote: sql`excluded.quote` },
        });
    if (late.length > 0) await tx.insert(financeFxRates).values(rows(late)).onConflictDoNothing();
    for (const c of input.currencies) {
      if (newer.has(c.currency)) continue;
      await tx
        .insert(financeFxCurrencies)
        .values({ burrowId: ctx.burrow.id, ...c, checkedAt: askedAt })
        .onConflictDoUpdate({
          target: [financeFxCurrencies.burrowId, financeFxCurrencies.currency],
          set: {
            state: c.state,
            // What the box knew was complete stays known: a later answer never takes a day back.
            coveredThrough:
              c.state === 'known'
                ? sql`greatest(${financeFxCurrencies.coveredThrough}, ${c.coveredThrough}::date)`
                : null,
            checkedAt: askedAt,
          },
        });
    }
    return { quotes: input.quotes.length, currencies: input.currencies.length };
  },
});
