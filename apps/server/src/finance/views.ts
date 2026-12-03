/**
 * Finance's rows as the apps see them (`@whombat/core` `domain/finance.ts`): one converter per object, and loaders
 * for the objects that are built from several tables (an entry with its lines). Reads only.
 */
import type {
  AccountRole,
  DraftLookReason,
  DraftLookReasonCode,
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
  VatFiling,
  VatPeriod,
  VatSchemePeriod,
} from '@whombat/core';
import { korReasonBlocksBook, vatFilingFromSchemes } from '@whombat/core/finance';
import {
  FINANCE_ANSWERS_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_NUMBERLESS_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_VAT_SCHEME_MINOR,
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

/** Whether a session at `minor` reads dated VAT schemes, Overview scheme notes and minor-43 VAT look/ready notes. */
export const readsFinanceVatScheme = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_VAT_SCHEME_MINOR;

/** Whether a session at `minor` reads ICP listing, EU-KOR / distance-sales settings, Overview threshold notes and `kor_threshold_crossed`. */
export const readsFinanceIcp = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ICP_MINOR;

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

const VAT_SCHEME_LOOK_REASONS: ReadonlySet<DraftLookReasonCode> = new Set([
  'vat_sale_in_no_returns',
  'vat_eu_goods_threshold',
  'vat_credit_note_scheme',
]);

const VAT_SCHEME_READY_NOTES: ReadonlySet<DraftReadyNote['code']> = new Set(['incidental_vat_return']);

/** Filters `DraftLookReason` items down to what a caller's session minor knows. */
export function filterLookReasonsForMinor(
  reasons: readonly DraftLookReason[],
  protocolMinor?: number,
): DraftLookReason[] {
  const knowsNumberless = protocolMinor === undefined || protocolMinor >= FINANCE_NUMBERLESS_MINOR;
  const knowsForms = readsFinanceForms(protocolMinor);
  const knowsPaysItem = readsFinancePaysItem(protocolMinor);
  const knowsAnswers = readsFinanceAnswers(protocolMinor);
  const knowsVatScheme = readsFinanceVatScheme(protocolMinor);
  const knowsIcp = readsFinanceIcp(protocolMinor);
  if (knowsPaysItem && knowsNumberless && knowsForms && knowsAnswers && knowsVatScheme && knowsIcp) {
    return [...reasons];
  }
  const out: DraftLookReason[] = [];
  let hasVatNoReturns = false;
  let hasVatSaleInNoReturns = false;
  let hasOutdated = false;
  for (const r of reasons) {
    if (!knowsPaysItem && MINOR_37_LOOK_CODES.has(r.code)) continue;
    if (!knowsNumberless && r.code === 'pending_twin') continue;
    if (!knowsForms && (RELEASE_B_LOOK_REASONS.has(r.code) || VAT_SCHEME_LOOK_REASONS.has(r.code))) continue;
    if (!knowsAnswers && RELEASE_C1_LOOK_REASONS.has(r.code)) continue;
    // Older apps know no words for the KOR's end. A sale held for VAT (untaxed from the crossing on, or after KOR
    // ended) shows as `draft_outdated`, a reason every app knows and refuses to book; a taxed crossing sale falls back
    // to `vat_sale_in_no_returns` / `vat_no_returns`; a sale before a later crossing is left out.
    if (
      !knowsIcp &&
      (r.code === 'kor_ended_no_vat' || (r.code === 'kor_threshold_crossed' && korReasonBlocksBook(r)))
    ) {
      if (!hasOutdated) {
        out.push({ code: 'draft_outdated' });
        hasOutdated = true;
      }
      continue;
    }
    if (!knowsIcp && r.code === 'kor_threshold_crossed') {
      if (r.taxed) {
        if (knowsVatScheme) {
          if (!hasVatSaleInNoReturns) {
            out.push({ code: 'vat_sale_in_no_returns', vatScheme: 'kor' });
            hasVatSaleInNoReturns = true;
          }
        } else if (knowsForms && !hasVatNoReturns) {
          out.push({ code: 'vat_no_returns', vatFiling: 'kor' });
          hasVatNoReturns = true;
        }
      }
      continue;
    }
    // Older apps know no words for a full-amount draft on a standard VAT day: *Book all* still skips it.
    if (!knowsVatScheme && r.code === 'vat_gross_in_returns') continue;
    if (!knowsVatScheme && VAT_SCHEME_LOOK_REASONS.has(r.code)) {
      if (!hasVatNoReturns && 'vatScheme' in r) {
        out.push({ code: 'vat_no_returns', vatFiling: r.vatScheme });
        hasVatNoReturns = true;
      }
      continue;
    }
    if (r.code === 'draft_outdated') {
      if (hasOutdated) continue;
      hasOutdated = true;
    }
    if (r.code === 'vat_no_returns') hasVatNoReturns = true;
    if (r.code === 'vat_sale_in_no_returns') hasVatSaleInNoReturns = true;
    out.push(r);
  }
  return out;
}

/** Filters `DraftReadyNote` items down to what a caller's session minor knows. */
export function filterReadyNotesForMinor(
  notes: readonly DraftReadyNote[],
  protocolMinor?: number,
): DraftReadyNote[] {
  if (!readsFinancePaysItem(protocolMinor)) return [];
  const knowsAnswers = readsFinanceAnswers(protocolMinor);
  const knowsVatScheme = readsFinanceVatScheme(protocolMinor);
  if (knowsAnswers && knowsVatScheme) return [...notes];
  return notes.filter((n) => {
    if (!knowsAnswers && RELEASE_C1_READY_NOTES.has(n.code)) return false;
    if (!knowsVatScheme && VAT_SCHEME_READY_NOTES.has(n.code)) return false;
    return true;
  });
}

export function toFinanceAdministration(
  row: AdministrationRow,
  protocolMinor?: number,
  vatSchemes?: readonly VatSchemePeriod[],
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
          // Read from the dated schemes when they are known, so it never falls behind them.
          vatFiling:
            vatSchemes !== undefined
              ? vatFilingFromSchemes((row.vatFiling as VatFiling | null) ?? null, vatSchemes)
              : ((row.vatFiling as VatFiling | null) ?? null),
          vatCashScheme: row.vatCashScheme ?? false,
          skippedRoles: maskSkippedRoles(row.skippedRoles ?? [], protocolMinor),
        }
      : {}),
    ...(readsFinanceVatScheme(protocolMinor) && vatSchemes !== undefined
      ? { vatSchemes: [...vatSchemes] }
      : {}),
    ...(readsFinanceIcp(protocolMinor)
      ? {
          icpPeriod: (row.icpPeriod as VatPeriod | null) ?? null,
          icpYearlyPermit: row.icpYearlyPermit ?? false,
          icpYearlyPermitDue: row.icpYearlyPermitDue ?? null,
          euKor: row.euKor ?? false,
          euKorCountries: row.euKorCountries ?? [],
          distanceSalesForeignVat: row.distanceSalesForeignVat ?? false,
          distanceSalesOptedForeign: row.distanceSalesOptedForeign ?? false,
        }
      : {}),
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
          origin: row.origin,
          edited: row.edited,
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
