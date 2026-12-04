/**
 * What the copy question says and offers (Whombat finance.md), on To do and the document's page: only what the two
 * documents really share, and what differs when the number is the same but the amount or the day isn't; once their
 * numbers or suppliers differ (one was corrected), only that it may be a copy. *No, keep both* (and *Reopen*) only
 * where the box takes it: two documents of one supplier, kind and number in one business can't both stay while the
 * other one is live, so the owner opens the document to correct its number instead. Pure: the words come from the
 * caller.
 */
import type { FinanceDossier, FinanceDossierSummary } from '@whombat/core';
import { normalizeInvoiceNumber } from '@whombat/core/finance';

/**
 * What the copy question compares of each document; `status`, the supplier (`counterpartyId` on the document's page,
 * `counterpartyName` on To do) and the business when the caller knows them.
 */
export type CopyFacts = Pick<
  FinanceDossierSummary,
  'kind' | 'invoiceNumber' | 'issueDate' | 'totalGross' | 'currency' | 'createdAt'
> & {
  status?: FinanceDossierSummary['status'];
  counterpartyId?: string | null;
  counterpartyName?: string | null;
  administrationId?: string | null;
};

export type CopyLineKey =
  | 'fin.todo.dupLine'
  | 'fin.todo.dupLineMaybe'
  | 'fin.todo.dupLineNoNumber'
  | 'fin.todo.dupLineNumber'
  | 'fin.todo.dupLineOtherAmount'
  | 'fin.todo.dupLineOtherDay';

/** The copy question's line (its words key and values) and whether *No, keep both* is offered. */
export interface CopyQuestion {
  key: CopyLineKey;
  values: Record<string, string>;
  keepBoth: boolean;
}

/** How the line writes a day and an amount, in the page's language. */
export interface CopyFormat {
  dayShort: (date: string) => string;
  money: (cents: number, currency?: string | null) => string;
}

const numberOf = (d: CopyFacts) => normalizeInvoiceNumber(d.invoiceNumber);
const evenName = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();

/** What the copy question compares, from a document as its page has it. */
export function copyFactsOf(d: FinanceDossier): CopyFacts {
  return {
    kind: d.kind,
    invoiceNumber: d.fields.invoiceNumber,
    issueDate: d.fields.issueDate,
    totalGross: d.fields.totalGross ?? d.fields.amountDue,
    currency: d.fields.currency,
    createdAt: d.createdAt,
    status: d.status,
    counterpartyId: d.counterpartyId,
    administrationId: d.administrationId,
  };
}

/** Statuses of a document that is no invoice of its own: another one may take its number. */
const NOT_LIVE: readonly string[] = ['duplicate', 'not_invoice'];

/**
 * Whether the two are from different suppliers, by id where both have one, else by name. One without a supplier can't
 * be said to share it: the box compares suppliers only where both have one.
 */
function otherSupplier(a: CopyFacts, b: CopyFacts): boolean {
  if (a.counterpartyId && b.counterpartyId) return a.counterpartyId !== b.counterpartyId;
  if (a.counterpartyName && b.counterpartyName)
    return evenName(a.counterpartyName) !== evenName(b.counterpartyName);
  return true;
}

/**
 * Whether the box refuses *No, keep both* and *Reopen*: one supplier, kind and number while the other one is live, in
 * one business or one of them still waiting for one, so only one of them can be the invoice. Once the other is a copy
 * itself or no invoice, or in another business, the box takes them.
 */
export function sameKindSameNumber(copy: CopyFacts, original: CopyFacts): boolean {
  const number = numberOf(copy);
  if (original.status !== undefined && NOT_LIVE.includes(original.status)) return false;
  if (otherSupplier(copy, original)) return false;
  if (
    copy.administrationId &&
    original.administrationId &&
    copy.administrationId !== original.administrationId
  )
    return false;
  return number !== null && copy.kind === original.kind && number === numberOf(original);
}

const sameMoney = (a: CopyFacts, b: CopyFacts) =>
  a.totalGross !== null &&
  a.totalGross === b.totalGross &&
  (a.currency ?? '').toUpperCase() === (b.currency ?? '').toUpperCase();

/** The copy question for `copy`, which may be a copy of `original`. */
export function copyQuestion(copy: CopyFacts, original: CopyFacts, fmt: CopyFormat): CopyQuestion {
  const day = fmt.dayShort(original.issueDate ?? original.createdAt);
  const keepBoth = !sameKindSameNumber(copy, original);
  const at = (key: CopyLineKey, values: Record<string, string> = {}): CopyQuestion => ({
    key,
    values: { day, ...values },
    keepBoth,
  });
  const [mine, theirs] = [numberOf(copy), numberOf(original)];
  // Another supplier or number (one of them corrected since): it may still be a copy, and nothing more is said.
  if (otherSupplier(copy, original) || (mine && theirs && mine !== theirs))
    return at('fin.todo.dupLineMaybe');
  // Without a number on one of them, the box compared the amount and the day: said only while those match.
  if (!mine || !theirs) {
    const sameDay = !!copy.issueDate && copy.issueDate === original.issueDate;
    return at(sameMoney(copy, original) && sameDay ? 'fin.todo.dupLineNoNumber' : 'fin.todo.dupLineMaybe');
  }
  if (copy.totalGross === null || original.totalGross === null) return at('fin.todo.dupLineNumber');
  if (!sameMoney(copy, original))
    return at('fin.todo.dupLineOtherAmount', {
      amount: fmt.money(copy.totalGross, copy.currency),
      other: fmt.money(original.totalGross, original.currency),
    });
  if (copy.issueDate && original.issueDate && copy.issueDate !== original.issueDate)
    return at('fin.todo.dupLineOtherDay', { date: fmt.dayShort(copy.issueDate) });
  return at('fin.todo.dupLine');
}

/**
 * Whether a copy's page offers *Not a duplicate* and *Reopen*: as its copy question says, or, when the other document
 * can't be loaded, yes: the box decides, and refuses what it can't take.
 */
export function offersKeepBoth(copy: CopyQuestion | null, otherMissing: boolean): boolean {
  return copy ? copy.keepBoth : otherMissing;
}
