/**
 * Finance's rows as the apps see them (`@whombat/core` `domain/finance.ts`): one converter per object, and loaders
 * for the objects that are built from several tables (an entry with its lines). Reads only.
 */
import type {
  AccountRole,
  DraftLookReason,
  DraftLookReasonCode,
  DraftOrigin,
  DraftReadyNote,
  FinanceAccount,
  FinanceAdministration,
  FinanceBankAccount,
  FinanceEntry,
  FinanceLine,
  FinancePeriod,
  FinanceProposal,
  FormKind,
  ProposalItemInfo,
  ProposalProblem,
  RoutingRule,
  VatFiling,
} from '@whombat/core';
import {
  FINANCE_ADDRESS_MATCH_MINOR,
  FINANCE_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_ECB_RATES_MINOR,
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_NUMBERLESS_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_YEAR_END_MINOR,
} from '@whombat/protocol/session';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAccounts,
  type financeAdministrations,
  type financeBankAccounts,
  financeEntries,
  financeLines,
  financePostings,
  type financeProposals,
} from '../db/schema/index';
import { maskSkippedRoles } from './roles';

export type AdministrationRow = typeof financeAdministrations.$inferSelect;
export type AccountRow = typeof financeAccounts.$inferSelect;
export type BankAccountRow = typeof financeBankAccounts.$inferSelect;
export type ProposalRow = typeof financeProposals.$inferSelect;
export type EntryRow = typeof financeEntries.$inferSelect;

/** Whether a session at `minor` reads release B's legal form, VAT filing, roles, strip and own-transfer fields. */
export const readsFinanceForms = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_FORMS_MINOR;

/** Whether a session at `minor` reads release C1's quick answers, accountant report, waiting reminder and look reasons. */
export const readsFinanceAnswers = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ANSWERS_MINOR;

/** Whether a session at `minor` reads eenmanszaak's private roles, template and *Money to/from you* quick answers. */
export const readsFinanceEenmanszaak = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_EENMANSZAAK_MINOR;

/** Whether a session at `minor` reads a business's `matchByAddress` and the routing rule `buyer_address`. */
export const readsAddressMatch = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ADDRESS_MATCH_MINOR;

/** A routing as a session at `minor` reads it: a rule it doesn't know is sent as none (the decision stays). */
export function routingFor<R extends { rule: RoutingRule | null } | null>(
  routing: R,
  minor: number | undefined,
): R {
  if (!routing || readsAddressMatch(minor) || routing.rule !== 'buyer_address') return routing;
  return { ...routing, rule: null };
}

/** Whether the caller reads the year-end checklist: To do's `yearEnd` (an internal call reads everything). */
export const readsFinanceYearEnd = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_YEAR_END_MINOR;

/** Whether a session at `minor` reads the ECB rates: a draft's `fxDate`, its `ecb_rate` note, a dossier's `ecbRate`. */
export const readsEcbRates = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ECB_RATES_MINOR;

/** Whether a session at `minor` reads Finance overdue sales invoices and tax/KVK/handover deadlines. */
export const readsFinanceDeadlines = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_DEADLINES_MINOR;

/** Whether a session at `minor` reads stage 1c's receipts with their payment and own money. */
export const readsFinanceReceipts = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_RECEIPTS_MINOR;

const RELEASE_B_LOOK_REASONS: ReadonlySet<DraftLookReasonCode> = new Set([
  'vat_unconfirmed',
  'vat_no_returns',
  'vat_before_returns',
  'vat_unity',
  'vat_cash_scheme',
  'transfer_already_booked',
  'transfer_other_leg_booked',
]);

const RELEASE_C1_LOOK_REASONS: ReadonlySet<DraftLookReasonCode> = new Set([
  'document_unbooked',
  'invoice_booked_use_pays',
  'vat_not_eur',
  'vat_no_returns_answer',
  'vat_period_before_start',
  'vat_incomplete',
  'vat_already_paid',
  'vat_amount_differs',
  'current_account_limit',
  'payroll_exceeds_balance',
  'payroll_another_draft_first',
  'payroll_period_paid',
  'payroll_period_exceeds',
]);

const RELEASE_C1_READY_NOTES: ReadonlySet<DraftReadyNote['code']> = new Set([
  'current_account_balance',
  'incoming_not_counted_vat',
]);

/** Filters `DraftLookReason` items down to what a caller's session minor knows. */
export function filterLookReasonsForMinor(
  reasons: readonly DraftLookReason[],
  protocolMinor?: number,
): DraftLookReason[] {
  const knowsNumberless = protocolMinor === undefined || protocolMinor >= FINANCE_NUMBERLESS_MINOR;
  const knowsForms = readsFinanceForms(protocolMinor);
  const knowsPaysItem = readsFinancePaysItem(protocolMinor);
  const knowsAnswers = readsFinanceAnswers(protocolMinor);
  const knowsEcb = readsEcbRates(protocolMinor);
  const knowsReceipts = readsFinanceReceipts(protocolMinor);
  if (knowsPaysItem && knowsNumberless && knowsForms && knowsAnswers && knowsEcb && knowsReceipts)
    return [...reasons];
  return reasons
    .filter((r) => {
      if (!knowsPaysItem && MINOR_37_LOOK_CODES.has(r.code)) return false;
      if (!knowsNumberless && r.code === 'pending_twin') return false;
      if (!knowsForms && RELEASE_B_LOOK_REASONS.has(r.code)) return false;
      if (!knowsAnswers && RELEASE_C1_LOOK_REASONS.has(r.code)) return false;
      if (!knowsEcb && r.code === 'invoice_not_booked') return false;
      return true;
    })
    .map((r) => {
      if (knowsReceipts || r.code !== 'item_not_in_books' || r.waitsFor === undefined) return r;
      const { waitsFor: _, ...rest } = r;
      return rest;
    });
}

/** A draft's origin as a caller's session minor reads it: an own-money answer is unknown below receipts. */
export function originForMinor(origin: DraftOrigin | null, protocolMinor?: number): DraftOrigin | null {
  return origin?.kind === 'item_answer' && !readsFinanceReceipts(protocolMinor) ? null : origin;
}

/** Filters `DraftReadyNote` items down to what a caller's session minor knows. */
export function filterReadyNotesForMinor(
  notes: readonly DraftReadyNote[],
  protocolMinor?: number,
): DraftReadyNote[] {
  if (!readsFinancePaysItem(protocolMinor)) return [];
  if (readsEcbRates(protocolMinor)) return [...notes];
  const knowsAnswers = readsFinanceAnswers(protocolMinor);
  return notes.filter((n) => n.code !== 'ecb_rate' && (knowsAnswers || !RELEASE_C1_READY_NOTES.has(n.code)));
}

export function toFinanceAdministration(
  row: AdministrationRow,
  protocolMinor?: number,
): FinanceAdministration {
  return {
    id: row.id,
    name: row.name,
    legalName: row.legalName,
    legalForm: row.legalForm,
    country: row.country,
    registrationId: row.registrationId,
    vatId: row.vatId,
    vatTaxNumber: row.vatTaxNumber,
    tradeNames: row.tradeNames,
    addresses: row.addresses,
    formerNames: row.formerNames,
    baseCurrency: row.baseCurrency,
    fiscalYearStartMonth: row.fiscalYearStartMonth,
    startDate: row.startDate,
    vatPeriod: row.vatPeriod,
    ledgerOfRecord: row.ledgerOfRecord,
    officialFiler: row.officialFiler,
    officialFilerNote: row.officialFilerNote,
    chartTemplate: row.chartTemplate,
    ...(readsFinanceForms(protocolMinor)
      ? {
          formKind: (row.formKind as FormKind | null) ?? null,
          vatFiling: (row.vatFiling as VatFiling | null) ?? null,
          vatCashScheme: row.vatCashScheme ?? false,
          skippedRoles: maskSkippedRoles(row.skippedRoles ?? [], protocolMinor),
        }
      : {}),
    ...(readsAddressMatch(protocolMinor) ? { matchByAddress: row.matchByAddress ?? false } : {}),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toFinanceAccount(row: AccountRow): FinanceAccount {
  return {
    id: row.id,
    administrationId: row.adminId,
    code: row.code,
    name: row.name,
    type: row.type,
    rgsCode: row.rgsCode,
    defaultVatCode: row.defaultVatCode,
    role: row.role as AccountRole | null,
    activeFrom: row.activeFrom,
    activeUntil: row.activeUntil,
  };
}

export function toFinanceBankAccount(row: BankAccountRow, accountCode: string): FinanceBankAccount {
  return {
    id: row.id,
    administrationId: row.adminId,
    iban: row.iban,
    name: row.name,
    currency: row.currency,
    accountCode,
  };
}

/** A month as a period: open when no row says otherwise. */
export function toFinancePeriod(
  administrationId: string,
  month: { period: string; startsOn: string; endsOn: string },
  row: {
    status: 'closed' | 'reopened';
    closedAt: Date;
    reopenedAt: Date | null;
    reason: string | null;
  } | null,
): FinancePeriod {
  return {
    administrationId,
    period: month.period,
    startsOn: month.startsOn,
    endsOn: month.endsOn,
    status: row?.status ?? 'open',
    closedAt: row?.closedAt.toISOString() ?? null,
    reopenedAt: row?.reopenedAt?.toISOString() ?? null,
    reason: row?.reason ?? null,
  };
}

/** Whether a session at `minor` reads the bank-line guards fields (`origin`, `edited`); outside a session, it does. */
export const readsFinanceGuards = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_GUARDS_MINOR;

/** Whether a session at `minor` reads *Pays an invoice* fields (`canPaysItem`, `readyNotes`, minor-37 `lookReasons`). */
export const readsFinancePaysItem = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_PAYS_ITEM_MINOR;

/** `DraftLookReason` codes added in session minor 37 (*Pays an invoice*); omitted for sessions below minor 37. */
export const MINOR_37_LOOK_CODES: ReadonlySet<DraftLookReasonCode> = new Set([
  'other_counterparty_name',
  'same_amount_other_item',
  'part_payment_unlinked',
  'overpayment_suspense',
]);

/** Live `look` fields attached to a draft proposal at or above the Finance guards minor. */
export interface ProposalLookFields {
  reasons: readonly DraftLookReason[];
  readyNotes?: readonly DraftReadyNote[] | undefined;
  refuses: boolean;
  items?: readonly ProposalItemInfo[] | undefined;
}

export function toFinanceProposal(
  row: ProposalRow,
  problems: readonly ProposalProblem[],
  protocolMinor?: number,
  look?: ProposalLookFields,
): FinanceProposal {
  const guards = readsFinanceGuards(protocolMinor);
  const lookReasons = look ? filterLookReasonsForMinor(look.reasons, protocolMinor) : undefined;
  const filteredReadyNotes = look?.readyNotes ? filterReadyNotesForMinor(look.readyNotes, protocolMinor) : [];
  const readyNotes = filteredReadyNotes.length > 0 ? filteredReadyNotes : undefined;
  return {
    id: row.id,
    administrationId: row.adminId,
    dossierId: row.dossierId,
    bankLineId: row.bankLineId,
    kind: row.kind as FinanceProposal['kind'],
    status: row.status,
    version: row.version,
    entryDate: row.entryDate,
    description: row.description,
    counterpartyId: row.counterpartyId,
    invoiceNumber: row.invoiceNumber,
    lines: row.lines,
    madeBy: row.madeBy,
    ...(guards
      ? {
          origin: originForMinor(row.origin, protocolMinor),
          edited: row.edited,
          ...(readsEcbRates(protocolMinor) ? { fxDate: row.fxDate } : {}),
          ...(look
            ? {
                lookReasons: lookReasons as DraftLookReason[],
                ...(readyNotes ? { readyNotes } : {}),
                refuses: look.refuses,
                ...(look.items && look.items.length > 0 ? { items: [...look.items] } : {}),
              }
            : {}),
        }
      : {}),
    problems: [...problems],
    rejectReason: row.rejectReason,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    entryId: row.entryId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Journal entries with their lines, the proposal each posted and the entry that reversed each, in the given order. */
export async function loadEntries(db: Db | Tx, ids: readonly string[]): Promise<FinanceEntry[]> {
  if (ids.length === 0) return [];
  const entries = await db
    .select({ entry: financeEntries, proposalId: financePostings.proposalId })
    .from(financeEntries)
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .where(inArray(financeEntries.id, [...ids]));
  const lines = await db
    .select({ line: financeLines, code: financeAccounts.code, name: financeAccounts.name })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(inArray(financeLines.entryId, [...ids]))
    .orderBy(asc(financeLines.entryId), asc(financeLines.lineNo));
  const reversals = await db
    .select({
      id: financeEntries.id,
      number: financeEntries.number,
      reverses: financeEntries.reversesEntryId,
    })
    .from(financeEntries)
    .where(inArray(financeEntries.reversesEntryId, [...ids]));
  const reversedBy = new Map(reversals.map((r) => [r.reverses as string, r]));
  // The entries these undo can be in another month than the list shows, so their numbers come along.
  const undoneIds = [...new Set(entries.flatMap(({ entry }) => entry.reversesEntryId ?? []))];
  const undone =
    undoneIds.length === 0
      ? []
      : await db
          .select({ id: financeEntries.id, number: financeEntries.number })
          .from(financeEntries)
          .where(inArray(financeEntries.id, undoneIds));
  const numberOf = new Map(undone.map((e) => [e.id, e.number]));
  const byEntry = new Map<string, FinanceLine[]>();
  for (const { line, code, name } of lines) {
    const list = byEntry.get(line.entryId) ?? [];
    list.push({
      id: line.id,
      lineNo: line.lineNo,
      accountId: line.accountId,
      accountCode: code,
      accountName: name,
      debit: line.debit,
      credit: line.credit,
      description: line.description,
      vatCode: line.vatCode,
      vatRate: line.vatRate,
      vatBase: line.vatBase,
      sourceCurrency: line.sourceCurrency,
      sourceAmount: line.sourceAmount,
      fxRate: line.fxRate,
      fxSource: line.fxSource as FinanceLine['fxSource'],
      counterpartyId: line.counterpartyId,
      itemRef: line.itemRef,
      documentId: line.documentId,
      bankLineId: line.bankLineId,
    });
    byEntry.set(line.entryId, list);
  }
  const found = new Map(
    entries.map(({ entry, proposalId }) => [
      entry.id,
      {
        id: entry.id,
        administrationId: entry.adminId,
        number: entry.number,
        entryDate: entry.entryDate,
        kind: entry.kind as FinanceEntry['kind'],
        description: entry.description,
        reversesEntryId: entry.reversesEntryId,
        reversedByEntryId: reversedBy.get(entry.id)?.id ?? null,
        reversesNumber: entry.reversesEntryId ? (numberOf.get(entry.reversesEntryId) ?? null) : null,
        reversedByNumber: reversedBy.get(entry.id)?.number ?? null,
        reason: entry.reason,
        proposalId: proposalId ?? null,
        importId: entry.importId,
        createdAt: entry.at.toISOString(),
        lines: byEntry.get(entry.id) ?? [],
      } satisfies FinanceEntry,
    ]),
  );
  return ids.flatMap((id) => {
    const e = found.get(id);
    return e ? [e] : [];
  });
}
