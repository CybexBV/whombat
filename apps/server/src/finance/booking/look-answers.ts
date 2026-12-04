/**
 * Live `look` evaluation and batched snapshot loader for release C1's quick answers and document rule
 * (docs/architecture/finance.md):
 * - Document rule both ways: `document_unbooked` on answer & `bank_fee` drafts; `invoice_booked_use_pays` on unedited
 *   answer drafts when a live booked document's open item fits the line (on a cost answer only for a document the
 *   double check on costs doesn't hold it against, such as one paid after its window: the check's own hold for the
 *   draft decides, so the two never disagree); a document comes to its total, else its amount due;
 * - VAT 5g comparison on *VAT* answers: `vat_unconfirmed`, `vat_no_returns_answer`, `vat_not_eur`,
 *   `vat_period_before_start`, `vat_incomplete`, `vat_already_paid`, `vat_amount_differs`;
 * - Current-account balance before/after (`current_account_balance` readyNote with €17,500 interest note) and
 *   90% excessive-borrowing limit (`current_account_limit` look reason);
 * - Payroll bound & per-period comparison (`payroll_exceeds_balance` refusal, `payroll_another_draft_first`,
 *   `payroll_period_paid`, `payroll_period_exceeds`);
 * - Incoming non-VAT note (`incoming_not_counted_vat` readyNote on incoming suspense/current-account/private answers).
 *
 * Kept in its own file so `booking/look.ts` stays well under the 1,500-line cap.
 */
import type {
  DraftLookReason,
  DraftReadyNote,
  FinanceDate,
  PeriodKey,
  VatFiling,
  VatSchemePeriod,
} from '@whombat/core';
import {
  CURRENT_ACCOUNT_INTEREST_NOTE_CENTS,
  currentAccountLimitForYear,
  currentAccountLimitTriggerCents,
  documentFitsBankLine,
  documentGross,
  isCostAnswer,
  isNoVatScheme,
  periodRange,
  rangeFilesRegularReturn,
  vatSchemeForRange,
  vatSchemeOfFiling,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeReferenceVat,
} from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import { vatReport } from '../reports/vat';
import { filedFiveGs } from '../vat-filing/facts';
import { uniqueOpenRoleAccount } from './answers';
import {
  evaluatePayrollDraftLook,
  loadPayrollLookSnapshot,
  NOT_REVERSED_ENTRY_SQL,
  netAccountDebit,
  type PayrollChartAccount,
  type PayrollLookSnapshot,
} from './answers-payroll';
import { isUnedited } from './drafts';
import type { OpenItemRow } from './facts';
import type { LookBankLine, LookDraft, LookSnapshot } from './look-types';
import { draftDateCanPost, PENDING_PROPOSAL_STATUSES } from './reservations';

type Reader = Db | Tx;

export interface LookFittingDocument {
  id: string;
  administrationId: string;
  kind:
    | 'purchase_invoice'
    | 'sales_invoice'
    | 'purchase_credit_note'
    | 'sales_credit_note'
    | 'receipt'
    | 'other';
  status: 'new' | 'needs_review' | 'ready' | 'proposed' | 'booked' | 'duplicate' | 'not_invoice' | 'error';
  setAside: boolean;
  invoiceNumber: string | null;
  counterpartyName: string | null;
  counterpartyIbans: readonly string[];
  totalGross: number | null;
  currency: string | null;
  issueDate: FinanceDate | null;
  paymentReference: string | null;
  createdAt: string;
  /** Non-null when this document is booked and has an open item in the journal. */
  openItem?: {
    itemRef: string;
    side: 'receivable' | 'payable';
    open: number;
  } | null;
}

export interface VatAnswerPeriodState {
  adminId: string;
  period: PeriodKey;
  /** Expected 5g in cents (signed: >0 to pay, <0 refund), or null when incomplete (lines to review / estimates). */
  expected5g: number | null;
  /** True when the period starts before `admin.startDate`. */
  beforeStart: boolean;
  /** Net posted (`debit - credit`) on `vat_settlement` from non-reversed posted VAT answers for this period. */
  postedNet: number;
  /** Pending VAT answer drafts for this period that can post, ordered oldest-first (`createdAt ASC, id ASC`). */
  pendingDrafts: readonly {
    proposalId: string;
    net: number;
  }[];
}

export interface CurrentAccountLookState {
  adminId: string;
  accountCode: string;
  /** Posted `debit - credit` balance over all dates. */
  postedBalance: number;
  /** Pending drafts (that can post) touching `current_account`, ordered oldest-first (`createdAt ASC, id ASC`). */
  pendingDeltas: readonly {
    proposalId: string;
    delta: number;
  }[];
}

export interface AnswerLookSnapshot {
  /** Unbooked live documents per adminId (loaded when any draft is an answer or `bank_fee`). */
  unbookedDocsByAdmin: ReadonlyMap<string, readonly LookFittingDocument[]>;
  /** Booked live documents that currently have an open item, per adminId (for `invoice_booked_use_pays`). */
  bookedOpenDocsByAdmin: ReadonlyMap<string, readonly LookFittingDocument[]>;
  /** Keyed by `${adminId}\0${period}` for pending VAT answer drafts. */
  vatByAdminPeriod: ReadonlyMap<string, VatAnswerPeriodState>;
  /** Keyed by `adminId` for administrations with pending current-account answer drafts. */
  currentAccountByAdmin: ReadonlyMap<string, CurrentAccountLookState>;
  /** Payroll look snapshot when any draft is a `payroll` answer. */
  payroll?: PayrollLookSnapshot | undefined;
  /** Chart accounts with id, per adminId. */
  payrollAccountsByAdmin: ReadonlyMap<string, readonly PayrollChartAccount[]>;
}

/**
 * Loads only the C1 look facts actually required by `drafts` in a single batched pass.
 * Returns `undefined` when no draft in `drafts` is an answer or `bank_fee` draft (zero extra queries on non-answer reads).
 */
export async function loadAnswerLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  ctx: {
    baseCurrencyByAdmin: ReadonlyMap<string, string>;
    startDateByAdmin: ReadonlyMap<string, FinanceDate>;
    adminVatByAdmin: ReadonlyMap<
      string,
      {
        vatFiling: VatFiling | null;
        vatCashScheme: boolean;
        vatSchemes?: readonly VatSchemePeriod[] | undefined;
        startDate?: string | undefined;
      }
    >;
    payrollAccountsByAdmin: ReadonlyMap<string, readonly PayrollChartAccount[]>;
    closedPeriods: readonly { adminId: string; startsOn: string; endsOn: string }[];
    openItems: readonly OpenItemRow[];
  },
): Promise<AnswerLookSnapshot | undefined> {
  const answerOrFeeDrafts = drafts.filter(
    (d) => d.bankLineId !== null && (d.origin?.kind === 'answer' || d.origin?.kind === 'bank_fee'),
  );
  if (answerOrFeeDrafts.length === 0) return undefined;

  const docCheckAdminIds = [...new Set(answerOrFeeDrafts.map((d) => d.adminId))];
  const uneditedAnswerAdminIds = [
    ...new Set(
      answerOrFeeDrafts.filter((d) => d.origin?.kind === 'answer' && isUnedited(d)).map((d) => d.adminId),
    ),
  ];

  // Collect VAT (adminId, period) pairs to compare (reading the dated VAT scheme for the answered period).
  const vatPairs = new Map<string, { adminId: string; period: PeriodKey; combined: boolean }>();
  for (const d of answerOrFeeDrafts) {
    if (d.origin?.kind === 'answer' && d.origin.answer === 'vat' && d.origin.vatPeriod) {
      const curr = (ctx.baseCurrencyByAdmin.get(d.adminId) ?? 'EUR').toUpperCase();
      const vatInfo = ctx.adminVatByAdmin.get(d.adminId);
      const span = periodRange(d.origin.vatPeriod);
      const periodScheme = vatSchemeForRange(
        vatInfo?.vatSchemes,
        span.from,
        span.to,
        vatInfo?.vatFiling,
        ctx.startDateByAdmin.get(d.adminId),
      );
      const filesReturns = vatInfo?.vatFiling !== 'unity' && rangeFilesRegularReturn(periodScheme);
      // A period wholly before the books has no scheme of its own: it is still named as one before them.
      const startDate = ctx.startDateByAdmin.get(d.adminId);
      const beforeBooks =
        periodScheme === null &&
        !!vatInfo?.vatFiling &&
        vatInfo.vatFiling !== 'unity' &&
        !!startDate &&
        span.to < startDate;
      if (curr === 'EUR' && (filesReturns || beforeBooks)) {
        vatPairs.set(`${d.adminId}\0${d.origin.vatPeriod}`, {
          adminId: d.adminId,
          period: d.origin.vatPeriod,
          combined: periodScheme === 'changed',
        });
      }
    }
  }

  // Collect administrations with current-account drafts.
  const caAdminIds = [
    ...new Set(
      answerOrFeeDrafts
        .filter((d) => d.origin?.kind === 'answer' && d.origin.answer === 'current_account')
        .map((d) => d.adminId),
    ),
  ];

  const [unbookedDocRows, bookedOpenDocsMap, vatByAdminPeriod, currentAccountByAdmin, payrollSnap] =
    await Promise.all([
      loadUnbookedDocs(db, docCheckAdminIds),
      loadBookedOpenDocs(db, uneditedAnswerAdminIds, ctx.openItems),
      loadVatAnswerStates(db, burrowId, [...vatPairs.values()], ctx),
      loadCurrentAccountStates(db, burrowId, caAdminIds, ctx),
      loadPayrollLookSnapshot(
        db,
        burrowId,
        answerOrFeeDrafts,
        ctx.payrollAccountsByAdmin,
        ctx.startDateByAdmin,
        ctx.closedPeriods,
      ),
    ]);

  return {
    unbookedDocsByAdmin: unbookedDocRows,
    bookedOpenDocsByAdmin: bookedOpenDocsMap,
    vatByAdminPeriod,
    currentAccountByAdmin,
    payroll: payrollSnap,
    payrollAccountsByAdmin: ctx.payrollAccountsByAdmin,
  };
}

/**
 * Pure evaluation of C1's live `look` reasons and `readyNotes` for one draft.
 * Appended cleanly to `evaluateDraftLook` in `booking/look.ts`.
 */
export function evaluateAnswerLook(
  draft: LookDraft,
  line: LookBankLine | null,
  snapshot: LookSnapshot,
): { refusals: DraftLookReason[]; notes: DraftLookReason[]; readyNotes: DraftReadyNote[] } {
  const refusals: DraftLookReason[] = [];
  const notes: DraftLookReason[] = [];
  const readyNotes: DraftReadyNote[] = [];

  const ansSnap = snapshot.answerLook;
  if (!ansSnap || !line) return { refusals, notes, readyNotes };

  const origin = draft.origin;
  const isAnswer = origin?.kind === 'answer';
  const isBankFee = origin?.kind === 'bank_fee';
  if (!isAnswer && !isBankFee) return { refusals, notes, readyNotes };

  const ownIbans = new Map<string, string>();
  const adminBankAccounts = snapshot.ownIbansByAdmin.get(draft.adminId);
  if (adminBankAccounts) {
    for (const acc of adminBankAccounts.values()) {
      ownIbans.set(acc.id, acc.iban);
    }
  }

  const lineInput = {
    id: line.id,
    administrationId: line.adminId,
    bankAccountId: line.bankAccountId,
    bookingDate: line.bookingDate,
    amount: line.amount,
    currency: line.currency,
    counterpartyName: line.counterpartyName,
    counterpartyIban: line.counterpartyIban,
    description: line.description,
    endToEndId: line.endToEndId,
  };

  // The document the double check on costs (`pairs.ts`) holds a cost answer's draft against is the check's: it waits
  // for the owner's answer there. So is one the owner answered *Different purchase* for: offering to book the payment
  // on it would ask again what they answered. Only the check says so, as it reads the document's facts; any other
  // document that fits keeps C1's note.
  const costAnswer = isAnswer && isCostAnswer(origin.answer);
  const pairHold = costAnswer ? snapshot.purchasePairs?.get(draft.id) : undefined;
  const different = costAnswer ? snapshot.differentPurchases?.get(draft.id) : undefined;
  const checkHolds = (doc: LookFittingDocument): boolean =>
    pairHold?.dossierId === doc.id || different?.has(doc.id) === true;

  // 1. Document rule: unbooked document fitting this bank line (answers and `bank_fee` drafts).
  const unbookedDocs = ansSnap.unbookedDocsByAdmin.get(draft.adminId) ?? [];
  for (const doc of unbookedDocs) {
    if (!checkHolds(doc) && documentFitsBankLine(lineInput, doc, { ownIbans })) {
      notes.push({
        code: 'document_unbooked',
        dossierId: doc.id,
        counterpartyName: doc.counterpartyName,
        invoiceNumber: doc.invoiceNumber,
      });
      break;
    }
  }

  // 2. Document rule: booked document whose item is open in the line's direction (unedited answer drafts only).
  if (isAnswer && isUnedited(draft)) {
    const bookedDocs = ansSnap.bookedOpenDocsByAdmin.get(draft.adminId) ?? [];
    for (const doc of bookedDocs) {
      if (!doc.openItem) continue;
      const settles = doc.openItem.side === 'receivable' ? line.amount : -line.amount;
      if (settles === 0 || Math.sign(settles) !== Math.sign(doc.openItem.open)) continue;
      if (!checkHolds(doc) && documentFitsBankLine(lineInput, doc, { ownIbans, allowBooked: true })) {
        notes.push({
          code: 'invoice_booked_use_pays',
          itemRef: doc.openItem.itemRef,
          side: doc.openItem.side,
          dossierId: doc.id,
          invoiceNumber: doc.invoiceNumber,
          counterpartyName: doc.counterpartyName,
        });
        break;
      }
    }
  }

  if (!isAnswer) return { refusals, notes, readyNotes };

  const baseCurrency = snapshot.baseCurrencyByAdmin.get(draft.adminId) ?? 'EUR';
  const adminVat = snapshot.adminVatByAdmin?.get(draft.adminId);
  const adminAccounts = ansSnap.payrollAccountsByAdmin.get(draft.adminId) ?? [];

  // 3. *VAT* answer checks (never refusals), reading the dated scheme for the answered period.
  if (origin.answer === 'vat') {
    const vatFiling = adminVat?.vatFiling ?? null;
    const vatCashScheme = adminVat?.vatCashScheme ?? false;
    const schemes = adminVat?.vatSchemes;
    const period = origin.vatPeriod;
    const periodScheme = period
      ? vatSchemeForRange(
          schemes,
          periodRange(period).from,
          periodRange(period).to,
          vatFiling,
          adminVat?.startDate,
        )
      : vatSchemeOfFiling(vatFiling);

    if (periodScheme === null && vatFiling === null) {
      notes.push({ code: 'vat_unconfirmed' });
    } else if (isNoVatScheme(periodScheme)) {
      notes.push({ code: 'vat_no_returns_answer', vatFiling: periodScheme });
    } else if (vatFiling === 'unity') {
      // `vat_unity` is already added by step 9 in `look.ts`.
    } else if (baseCurrency.toUpperCase() !== 'EUR') {
      notes.push({ code: 'vat_not_eur' });
    } else if (period) {
      // When cash scheme is on and no accountant's 5g exists, step 9 in `look.ts` already added `vat_cash_scheme`.
      const cashSchemeWaiting = vatCashScheme && !snapshot.referenceVat5g?.has(`${draft.adminId}\0${period}`);
      if (!cashSchemeWaiting) {
        const vatState = ansSnap.vatByAdminPeriod.get(`${draft.adminId}\0${period}`);
        if (vatState?.beforeStart) {
          notes.push({ code: 'vat_period_before_start', period });
        } else if (vatState) {
          const vatSettleAcc = uniqueOpenRoleAccount(adminAccounts, 'vat_settlement', draft.entryDate);
          const thisNet = vatSettleAcc ? netAccountDebit(draft.lines, vatSettleAcc.code) : 0;
          if (thisNet !== 0 || isUnedited(draft)) {
            if (vatState.expected5g === null) {
              notes.push({ code: 'vat_incomplete', period });
            } else {
              let earlierPending = 0;
              for (const p of vatState.pendingDrafts) {
                if (p.proposalId === draft.id) break;
                earlierPending += p.net;
              }
              const alreadyNet = vatState.postedNet + earlierPending;
              const expected5g = vatState.expected5g;
              const alreadyFull =
                (expected5g > 0 && alreadyNet >= expected5g - 100) ||
                (expected5g < 0 && alreadyNet <= expected5g + 100);
              if (alreadyFull) {
                notes.push({ code: 'vat_already_paid', period });
              } else {
                const remaining = expected5g - alreadyNet;
                const matchesSign = remaining !== 0 && Math.sign(thisNet) === Math.sign(remaining);
                const withinEuro = Math.abs(thisNet - remaining) <= 100;
                if (!matchesSign || !withinEuro) {
                  notes.push({
                    code: 'vat_amount_differs',
                    period,
                    expected: remaining,
                    actual: thisNet,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  // 4. *Current account with you*: balance before → after readyNote (€17,500 interest note) + 90% limit `look`.
  if (origin.answer === 'current_account') {
    const caState = ansSnap.currentAccountByAdmin.get(draft.adminId);
    if (caState) {
      const thisDelta = netAccountDebit(draft.lines, caState.accountCode);
      if (thisDelta !== 0) {
        let before = caState.postedBalance;
        for (const p of caState.pendingDeltas) {
          if (p.proposalId === draft.id) break;
          before += p.delta;
        }
        const after = before + thisDelta;
        const isEur = baseCurrency.toUpperCase() === 'EUR';
        readyNotes.push({
          code: 'current_account_balance',
          before,
          after,
          currency: baseCurrency,
          interestNote: isEur && Math.abs(after) > CURRENT_ACCOUNT_INTEREST_NOTE_CENTS,
        });
        const year = Number(draft.entryDate.slice(0, 4));
        const limit = currentAccountLimitForYear(year);
        const trigger = currentAccountLimitTriggerCents(year);
        if (isEur && after > before && after > trigger) {
          notes.push({
            code: 'current_account_limit',
            limit,
            balanceAfter: after,
            currency: baseCurrency,
          });
        }
      }
    }
  }

  // 5. *Payroll*: posted bound refusal, earlier pending reservation note, and per-period check.
  if (origin.answer === 'payroll' && ansSnap.payroll) {
    const payOut = evaluatePayrollDraftLook(draft, adminAccounts, baseCurrency, ansSnap.payroll);
    refusals.push(...payOut.refusals);
    notes.push(...payOut.notes);
  }

  // 6. Incoming suspense / current-account / private answer: non-blocking VAT sales reminder (reading dated scheme).
  if (
    line.amount > 0 &&
    (origin.answer === 'for_accountant' ||
      origin.answer === 'decide_later' ||
      origin.answer === 'current_account' ||
      origin.answer === 'money_from_you')
  ) {
    const vatFiling = adminVat?.vatFiling ?? null;
    const schemeOnDay = vatSchemeOn(adminVat?.vatSchemes, line.bookingDate, vatFiling);
    if (vatFiling !== 'unity' && (schemeOnDay === null || schemeOnDay === 'standard')) {
      readyNotes.push({ code: 'incoming_not_counted_vat' });
    }
  }

  return { refusals, notes, readyNotes };
}

// ---------------------------------------------------------------------------------------------------------------
// Batched snapshot helpers
// ---------------------------------------------------------------------------------------------------------------

async function loadUnbookedDocs(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, LookFittingDocument[]>> {
  const out = new Map<string, LookFittingDocument[]>();
  if (adminIds.length === 0) return out;
  const rows = await db
    .select({
      id: financeDossiers.id,
      adminId: financeDossiers.adminId,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      setAsideAt: financeDossiers.setAsideAt,
      fields: financeDossiers.fields,
      createdAt: financeDossiers.createdAt,
      cpName: financeCounterparties.name,
      cpIbans: financeCounterparties.ibans,
    })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        inArray(financeDossiers.adminId, [...adminIds]),
        notInArray(financeDossiers.status, ['booked', 'duplicate', 'not_invoice']),
      ),
    );
  for (const d of rows) {
    if (!d.adminId) continue;
    const f = d.fields;
    const list = out.get(d.adminId) ?? [];
    list.push({
      id: d.id,
      administrationId: d.adminId,
      kind: d.kind as LookFittingDocument['kind'],
      status: d.status as LookFittingDocument['status'],
      setAside: d.setAsideAt !== null,
      invoiceNumber: f.invoiceNumber ?? null,
      counterpartyName: d.cpName ?? f.supplier?.name ?? f.buyer?.name ?? null,
      counterpartyIbans: [
        ...(d.cpIbans ?? []),
        ...(f.supplier?.iban ? [f.supplier.iban] : []),
        ...(f.buyer?.iban ? [f.buyer.iban] : []),
      ],
      totalGross: documentGross(f),
      currency: f.currency ?? null,
      issueDate: f.issueDate ?? null,
      paymentReference: f.paymentReference ?? null,
      createdAt: d.createdAt.toISOString(),
    });
    out.set(d.adminId, list);
  }
  return out;
}

async function loadBookedOpenDocs(
  db: Reader,
  adminIds: readonly string[],
  openItemsList: readonly OpenItemRow[],
): Promise<Map<string, LookFittingDocument[]>> {
  const out = new Map<string, LookFittingDocument[]>();
  if (adminIds.length === 0) return out;
  const adminSet = new Set(adminIds);
  const openByDossier = new Map<string, OpenItemRow>();
  for (const item of openItemsList) {
    if (item.open === 0 || !item.dossierId || !adminSet.has(item.administrationId)) continue;
    if (!openByDossier.has(item.dossierId)) openByDossier.set(item.dossierId, item);
  }
  const dossierIds = [...openByDossier.keys()];
  if (dossierIds.length === 0) return out;

  const rows = await db
    .select({
      id: financeDossiers.id,
      adminId: financeDossiers.adminId,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      setAsideAt: financeDossiers.setAsideAt,
      fields: financeDossiers.fields,
      createdAt: financeDossiers.createdAt,
      cpName: financeCounterparties.name,
      cpIbans: financeCounterparties.ibans,
    })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(and(inArray(financeDossiers.id, dossierIds), eq(financeDossiers.status, 'booked')));

  for (const d of rows) {
    if (!d.adminId) continue;
    const item = openByDossier.get(d.id);
    if (!item) continue;
    const f = d.fields;
    const list = out.get(d.adminId) ?? [];
    list.push({
      id: d.id,
      administrationId: d.adminId,
      kind: d.kind as LookFittingDocument['kind'],
      status: 'booked',
      setAside: d.setAsideAt !== null,
      invoiceNumber: f.invoiceNumber ?? item.invoiceNumber ?? null,
      counterpartyName: d.cpName ?? item.counterpartyName ?? f.supplier?.name ?? f.buyer?.name ?? null,
      counterpartyIbans: [
        ...(d.cpIbans ?? []),
        ...(item.counterpartyIbans ?? []),
        ...(f.supplier?.iban ? [f.supplier.iban] : []),
        ...(f.buyer?.iban ? [f.buyer.iban] : []),
      ],
      totalGross: documentGross(f) ?? Math.abs(item.original),
      currency: f.currency ?? item.currency,
      issueDate: f.issueDate ?? item.documentDate ?? item.entryDate,
      paymentReference: f.paymentReference ?? item.paymentReference ?? null,
      createdAt: d.createdAt.toISOString(),
      openItem: { itemRef: item.itemRef, side: item.side, open: item.open },
    });
    out.set(d.adminId, list);
  }
  return out;
}

async function loadVatAnswerStates(
  db: Reader,
  burrowId: string,
  pairs: readonly { adminId: string; period: PeriodKey; combined?: boolean }[],
  ctx: {
    baseCurrencyByAdmin: ReadonlyMap<string, string>;
    startDateByAdmin: ReadonlyMap<string, FinanceDate>;
    payrollAccountsByAdmin: ReadonlyMap<string, readonly PayrollChartAccount[]>;
    closedPeriods: readonly { adminId: string; startsOn: string; endsOn: string }[];
  },
): Promise<Map<string, VatAnswerPeriodState>> {
  const out = new Map<string, VatAnswerPeriodState>();
  if (pairs.length === 0) return out;

  const adminIds = [...new Set(pairs.map((p) => p.adminId))];
  const periods = [...new Set(pairs.map((p) => p.period))];

  const [filed, refRows, postedVatRows, pendingVatRows] = await Promise.all([
    filedFiveGs(db, adminIds, periods),
    db
      .select({
        adminId: financeReferenceVat.adminId,
        periodKey: financeReferenceVat.periodKey,
        vat: financeReferenceVat.vat,
      })
      .from(financeReferenceVat)
      .where(
        and(
          inArray(financeReferenceVat.adminId, adminIds),
          inArray(financeReferenceVat.periodKey, periods),
          eq(financeReferenceVat.rubric, '5g'),
        ),
      ),
    db
      .select({
        adminId: financeEntries.adminId,
        accountId: financeLines.accountId,
        debit: financeLines.debit,
        credit: financeLines.credit,
        vatPeriod: sql<string>`${financeProposals.origin}->>'vatPeriod'`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
      .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
      .where(
        and(
          inArray(financeEntries.adminId, adminIds),
          isNull(financeEntries.reversesEntryId),
          NOT_REVERSED_ENTRY_SQL,
          sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vat'`,
        ),
      ),
    db
      .select({
        id: financeProposals.id,
        adminId: financeProposals.adminId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
        origin: financeProposals.origin,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.adminId, adminIds),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
          sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vat'`,
        ),
      )
      .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id)),
  ]);

  const refByKey = new Map<string, number>();
  for (const r of refRows) {
    if (r.vat !== null) refByKey.set(`${r.adminId}\0${r.periodKey}`, r.vat);
  }

  for (const { adminId, period, combined } of pairs) {
    const key = `${adminId}\0${period}`;
    const startDate = ctx.startDateByAdmin.get(adminId);
    const span = periodRange(period);
    if (startDate && span.from < startDate) {
      out.set(key, {
        adminId,
        period,
        expected5g: null,
        beforeStart: true,
        postedNet: 0,
        pendingDrafts: [],
      });
      continue;
    }

    let expected5g: number | null = null;
    // A return marked filed is compared with its 5g as filed, before the accountant's and the books' own.
    if (filed.has(key)) {
      expected5g = filed.get(key) as number;
    } else if (refByKey.has(key)) {
      expected5g = refByKey.get(key) as number;
    } else if (!combined) {
      // A period whose scheme changed holds standard days and KOR or exempt days: its 5g adds figures of different
      // returns, so only the accountant's own 5g is compared.
      const baseCurrency = ctx.baseCurrencyByAdmin.get(adminId) ?? 'EUR';
      const rep = await vatReport(db, { id: adminId, baseCurrency }, period);
      const fiveG = rep.rubrics.find((r) => r.rubric === '5g');
      if ((rep.toReviewCount ?? rep.toReview.length) === 0 && fiveG && fiveG.vatWhole !== null) {
        expected5g = fiveG.vatWhole * 100;
      }
    }

    const adminAccounts = ctx.payrollAccountsByAdmin.get(adminId) ?? [];
    const vatSettleIds = new Set(adminAccounts.filter((a) => a.role === 'vat_settlement').map((a) => a.id));
    const vatSettleCodes = new Set(
      adminAccounts.filter((a) => a.role === 'vat_settlement').map((a) => a.code),
    );

    let postedNet = 0;
    for (const r of postedVatRows) {
      if (r.adminId === adminId && r.vatPeriod === period && vatSettleIds.has(r.accountId)) {
        postedNet += r.debit - r.credit;
      }
    }

    const adminClosed = ctx.closedPeriods.filter((c) => c.adminId === adminId);
    const adminStart = ctx.startDateByAdmin.get(adminId);
    const pendingDrafts: { proposalId: string; net: number }[] = [];
    for (const p of pendingVatRows) {
      if (p.adminId !== adminId) continue;
      if (p.origin?.kind !== 'answer' || p.origin.answer !== 'vat' || p.origin.vatPeriod !== period) continue;
      if (!draftDateCanPost(p.entryDate, adminStart, adminClosed)) continue;
      let net = 0;
      for (const l of p.lines) {
        if (vatSettleCodes.has(l.accountCode)) net += l.debit - l.credit;
      }
      pendingDrafts.push({ proposalId: p.id, net });
    }

    out.set(key, {
      adminId,
      period,
      expected5g,
      beforeStart: false,
      postedNet,
      pendingDrafts,
    });
  }

  return out;
}

async function loadCurrentAccountStates(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  ctx: {
    startDateByAdmin: ReadonlyMap<string, FinanceDate>;
    payrollAccountsByAdmin: ReadonlyMap<string, readonly PayrollChartAccount[]>;
    closedPeriods: readonly { adminId: string; startsOn: string; endsOn: string }[];
  },
): Promise<Map<string, CurrentAccountLookState>> {
  const out = new Map<string, CurrentAccountLookState>();
  if (adminIds.length === 0) return out;

  const accountByAdmin = new Map<string, PayrollChartAccount>();
  for (const adminId of adminIds) {
    const accounts = ctx.payrollAccountsByAdmin.get(adminId) ?? [];
    const ca = accounts.find((a) => a.role === 'current_account');
    if (ca) accountByAdmin.set(adminId, ca);
  }
  if (accountByAdmin.size === 0) return out;

  const targetAdminIds = [...accountByAdmin.keys()];
  const targetAccountIds = [...accountByAdmin.values()].map((a) => a.id);

  const [postedRows, pendingRows] = await Promise.all([
    db
      .select({
        adminId: financeLines.adminId,
        accountId: financeLines.accountId,
        balance: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
      })
      .from(financeLines)
      .where(
        and(inArray(financeLines.adminId, targetAdminIds), inArray(financeLines.accountId, targetAccountIds)),
      )
      .groupBy(financeLines.adminId, financeLines.accountId),
    db
      .select({
        id: financeProposals.id,
        adminId: financeProposals.adminId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.adminId, targetAdminIds),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      )
      .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id)),
  ]);

  const postedByAdmin = new Map(postedRows.map((r) => [r.adminId, exactCents(r.balance)]));
  for (const [adminId, acc] of accountByAdmin) {
    const adminClosed = ctx.closedPeriods.filter((c) => c.adminId === adminId);
    const adminStart = ctx.startDateByAdmin.get(adminId);
    const pendingDeltas: { proposalId: string; delta: number }[] = [];
    for (const p of pendingRows) {
      if (p.adminId !== adminId) continue;
      if (!draftDateCanPost(p.entryDate, adminStart, adminClosed)) continue;
      const delta = netAccountDebit(p.lines, acc.code);
      if (delta !== 0) pendingDeltas.push({ proposalId: p.id, delta });
    }
    out.set(adminId, {
      adminId,
      accountCode: acc.code,
      postedBalance: postedByAdmin.get(adminId) ?? 0,
      pendingDeltas,
    });
  }

  return out;
}
