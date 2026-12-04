/**
 * What the copy question says and offers (Whombat finance.md), on To do and the document's page: only what the two
 * documents really share, and what differs when the number is the same but the amount or the day isn't. *No, keep
 * both* (and *Reopen*) only where the box takes it: two documents of one supplier, kind and number can't both stay
 * while the other one is live, so the owner opens the document to correct its number instead. Pure: the words come
 * from the caller.
 */
import type { FinanceDossier, FinanceDossierSummary } from '@whombat/core';
import { normalizeInvoiceNumber } from '@whombat/core/finance';

/** What the copy question compares of each document; `status` and `counterpartyId` when the caller knows them. */
export type CopyFacts = Pick<
  FinanceDossierSummary,
  'kind' | 'invoiceNumber' | 'issueDate' | 'totalGross' | 'currency' | 'createdAt'
> & {
  status?: FinanceDossierSummary['status'];
  counterpartyId?: string | null;
};

export type CopyLineKey =
  | 'fin.todo.dupLine'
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
  };
}

/** Statuses of a document that is no invoice of its own: another one may take its number. */
const NOT_LIVE: readonly string[] = ['duplicate', 'not_invoice'];

/**
 * Whether the box refuses *No, keep both* and *Reopen*: one supplier, kind and number while the other one is live, so
 * only one of them can be the invoice. Once the other is a copy itself or no invoice, the box takes them.
 */
export function sameKindSameNumber(copy: CopyFacts, original: CopyFacts): boolean {
  const number = numberOf(copy);
  if (original.status !== undefined && NOT_LIVE.includes(original.status)) return false;
  if (copy.counterpartyId && original.counterpartyId && copy.counterpartyId !== original.counterpartyId)
    return false;
  return number !== null && copy.kind === original.kind && number === numberOf(original);
}

/** The copy question for `copy`, which may be a copy of `original`. */
export function copyQuestion(copy: CopyFacts, original: CopyFacts, fmt: CopyFormat): CopyQuestion {
  const day = fmt.dayShort(original.issueDate ?? original.createdAt);
  const keepBoth = !sameKindSameNumber(copy, original);
  const at = (key: CopyLineKey, values: Record<string, string> = {}): CopyQuestion => ({
    key,
    values: { day, ...values },
    keepBoth,
  });
  // Without a number on one of them, the box compared the amount and the day: those match.
  if (!numberOf(copy) || !numberOf(original)) return at('fin.todo.dupLineNoNumber');
  if (copy.totalGross === null || original.totalGross === null) return at('fin.todo.dupLineNumber');
  const sameMoney =
    copy.totalGross === original.totalGross &&
    (copy.currency ?? '').toUpperCase() === (original.currency ?? '').toUpperCase();
  if (!sameMoney)
    return at('fin.todo.dupLineOtherAmount', {
      amount: fmt.money(copy.totalGross, copy.currency),
      other: fmt.money(original.totalGross, original.currency),
    });
  if (copy.issueDate && original.issueDate && copy.issueDate !== original.issueDate)
    return at('fin.todo.dupLineOtherDay', { date: fmt.dayShort(copy.issueDate) });
  return at('fin.todo.dupLine');
}
