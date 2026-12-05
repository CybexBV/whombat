/**
 * The box's ECB rates (docs/architecture/finance.md, “ECB rates”): the rate an invoice in another currency than its
 * euro books takes (`takesEcbRate`), the rate suggested for a foreign receipt (`receiptSuggestedRate`, linked bank line
 * first else stored ECB rate, applied only when the owner taps), the currencies waiting invoices and receipts are in
 * (`wantsEcbRates`), and `finance_store_fx_rates`, the command Finance's signer stores what the ECB answered with.
 * A receipt never drafts automatically at the ECB rate, yet a waiting foreign receipt counts as ECB demand so the box
 * stores rates for a currency only receipts use.
 */
import {
  CurrencyCode,
  type DossierKind,
  FinanceDate,
  type FinanceEcbRate,
  type FinanceSuggestedRate,
} from '@whombat/core';
import {
  addDays,
  ECB_RATE_MAX_AGE_DAYS,
  type EcbQuote,
  invertEcbRate,
  isKnownCurrency,
  pickEcbRate,
  type ReceiptBankLineFact,
  suggestReceiptRate,
} from '@whombat/core/finance';
import { and, asc, between, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankLines,
  financeDossiers,
  financeFxCurrencies,
  financeFxRates,
} from '../../db/schema/index';
import type { DossierRow } from '../documents/views';
import { financeCommand, publishFinanceChanged } from '../module';

/** The ECB's rates are against the euro: only euro books take them. */
export const ECB_BOOKS_CURRENCY = 'EUR';

/**
 * The documents that draft automatically at the ECB's rate: invoices and credit notes. A receipt in another currency
 * never drafts at the ECB rate without the owner's tap (it is offered as a one-tap suggestion instead).
 */
export const ECB_RATE_KINDS: readonly DossierKind[] = [
  'purchase_invoice',
  'sales_invoice',
  'purchase_credit_note',
  'sales_credit_note',
];

/**
 * The documents whose waiting currencies make the box ask the ECB for rates: invoices, credit notes and receipts
 * (receipts use the stored rate only as a one-tap suggestion, never for automatic drafting).
 */
export const ECB_DEMAND_KINDS: readonly DossierKind[] = [...ECB_RATE_KINDS, 'receipt'];

/**
 * Whether a document drafts automatically at the ECB's rate: an invoice or credit note in a currency other than its
 * euro books whose decimals Whombat knows (one it doesn't would be drafted at a guess and never fit).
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

/**
 * Whether a waiting document creates ECB rate demand for its currency: euro books, an invoice, credit note or receipt,
 * and a known currency other than the euro.
 */
export function wantsEcbRates(input: {
  kind: string | null;
  currency: string | null;
  booksCurrency: string;
}): boolean {
  return (
    input.booksCurrency === ECB_BOOKS_CURRENCY &&
    !!input.kind &&
    (ECB_DEMAND_KINDS as readonly string[]).includes(input.kind) &&
    !!input.currency &&
    input.currency !== ECB_BOOKS_CURRENCY &&
    isKnownCurrency(input.currency)
  );
}

/** Quotes per command, so a currency's whole history goes in a few short transactions. */
export const FX_STORE_CHUNK = 2000;

export type FxCurrencyRow = typeof financeFxCurrencies.$inferSelect;

/** Stored ECB quotes for `currency` covering `[day - ECB_RATE_MAX_AGE_DAYS, day]`, or empty when unknown. */
async function storedEcbQuotes(
  db: Db | Tx,
  burrowId: string,
  currency: string,
  day: string,
): Promise<EcbQuote[]> {
  const [state] = await db
    .select({ state: financeFxCurrencies.state })
    .from(financeFxCurrencies)
    .where(and(eq(financeFxCurrencies.burrowId, burrowId), eq(financeFxCurrencies.currency, currency)));
  if (state?.state !== 'known') return [];
  return db
    .select({ day: financeFxRates.day, quote: financeFxRates.quote })
    .from(financeFxRates)
    .where(
      and(
        eq(financeFxRates.burrowId, burrowId),
        eq(financeFxRates.currency, currency),
        between(financeFxRates.day, addDays(day, -ECB_RATE_MAX_AGE_DAYS), day),
      ),
    )
    .orderBy(asc(financeFxRates.day));
}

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
  const quotes = await storedEcbQuotes(db, burrowId, currency, invoiceDate);
  const picked = pickEcbRate(quotes, invoiceDate);
  const rate = picked ? invertEcbRate(picked.quote) : null;
  return picked && rate ? { currency, rate, date: picked.day } : null;
}

/**
 * The one-tap rate suggestion for a foreign receipt: its linked euro bank line's implied rate first, otherwise the
 * box's stored ECB rate of the receipt's day or the last published day before it. Null when the dossier isn't a
 * foreign receipt, or neither source gives a usable rate.
 */
export async function receiptSuggestedRate(
  db: Db | Tx,
  burrowId: string,
  dossier: Pick<DossierRow, 'adminId' | 'kind' | 'fields' | 'receipt'>,
  booksCurrency: string,
): Promise<FinanceSuggestedRate | null> {
  if (dossier.kind !== 'receipt' || !dossier.adminId) return null;
  const currency = dossier.fields.currency;
  const gross = dossier.fields.totalGross ?? dossier.fields.amountDue;
  const date = dossier.fields.issueDate;
  if (!currency || currency === booksCurrency || !isKnownCurrency(currency)) return null;

  let bankLine: ReceiptBankLineFact | null = null;
  const bankLineId = dossier.receipt?.bankLineId ?? null;
  if (bankLineId) {
    const [row] = await db
      .select({
        id: financeBankLines.id,
        amount: financeBankLines.amount,
        currency: financeBankLines.currency,
        status: financeBankLines.status,
      })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.id, bankLineId),
          eq(financeBankLines.burrowId, burrowId),
          eq(financeBankLines.adminId, dossier.adminId),
        ),
      );
    if (row && row.status !== 'ignored') {
      bankLine = { id: row.id, amount: row.amount, currency: row.currency };
    }
  }
  const fromBank = suggestReceiptRate({ currency, gross, date, booksCurrency, bankLine });
  if (fromBank) return fromBank;

  if (booksCurrency !== ECB_BOOKS_CURRENCY || !date || !FinanceDate.safeParse(date).success) return null;
  const ecbQuotes = await storedEcbQuotes(db, burrowId, currency, date);
  return suggestReceiptRate({ currency, gross, date, booksCurrency, ecbQuotes });
}

/**
 * Whether a waiting foreign receipt should trigger an ECB rate fetch (`ratesWanted`): true when euro books lack a
 * stored ECB quote for its day and the box hasn't already marked that currency missing or covered through that day.
 */
export async function receiptNeedsEcbFetch(
  db: Db | Tx,
  burrowId: string,
  dossier: Pick<DossierRow, 'kind' | 'fields'>,
  booksCurrency: string,
): Promise<boolean> {
  const currency = dossier.fields.currency;
  const date = dossier.fields.issueDate;
  if (
    dossier.kind !== 'receipt' ||
    !currency ||
    !wantsEcbRates({ kind: dossier.kind, currency, booksCurrency })
  )
    return false;
  if (!date || !FinanceDate.safeParse(date).success) return false;
  const [state] = await db
    .select()
    .from(financeFxCurrencies)
    .where(and(eq(financeFxCurrencies.burrowId, burrowId), eq(financeFxCurrencies.currency, currency)));
  if (!state) return true;
  if (state.state === 'missing') return false;
  const quotes = await db
    .select({ day: financeFxRates.day, quote: financeFxRates.quote })
    .from(financeFxRates)
    .where(
      and(
        eq(financeFxRates.burrowId, burrowId),
        eq(financeFxRates.currency, currency),
        between(financeFxRates.day, addDays(date, -ECB_RATE_MAX_AGE_DAYS), date),
      ),
    )
    .orderBy(asc(financeFxRates.day));
  if (pickEcbRate(quotes, date) !== null) return false;
  return !state.coveredThrough || state.coveredThrough < date;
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
 * The currencies other than the euro that invoices, credit notes or receipts still waiting in the box's euro
 * businesses are in (`wantsEcbRates`), excluding documents dated before their business's first day, sorted.
 * Empty when there are none: then the box asks the ECB nothing.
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
        inArray(financeDossiers.kind, [...ECB_DEMAND_KINDS]),
        ne(currency, ECB_BOOKS_CURRENCY),
        // A document dated before its business's first day can't be booked and needs no ECB fetch.
        or(
          sql`${financeDossiers.fields}->>'issueDate' is null`,
          sql`not (${financeDossiers.fields}->>'issueDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')`,
          sql`${financeDossiers.fields}->>'issueDate' >= ${financeAdministrations.startDate}::text`,
        ),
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
 * by booking afterwards, and open screens are notified so waiting receipts show their newly stored suggestion.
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
  async apply(tx, ctx, input, { ownerId }) {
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
    if (input.quotes.length > 0) publishFinanceChanged(ctx, ownerId, null, ['dossiers']);
    return { quotes: input.quotes.length, currencies: input.currencies.length };
  },
});
