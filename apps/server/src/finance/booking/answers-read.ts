/**
 * Quick-answer read endpoint (`finance.bankAnswers`) and batched eligibility flags (`computeBankAnswerFlags`)
 * (docs/architecture/finance.md, release C1):
 * - Determines which bank lines offer quick answers (`canAnswer`) and which open `paid_by_other` lines offer
 *   *For my accountant* / *Decide later* (`paidByOtherAnswer`);
 * - Reads ordered quick-answer choices for one bank line in a single repeatable-read snapshot, including VAT 5g
 *   match detection, payroll recent-activity gating and part rooms, current-account balance preview and notes,
 *   unbooked-document detection, missing/skipped roles and payment reference extraction; a payment between the business
 *   and an account of its own outside Finance (core's `readOwnAccountOutside`) has *Between my own accounts* first.
 */
import type {
  AccountRole,
  BankAnswerChoice,
  FinanceBankAnswers,
  FinanceDate,
  FormKind,
  OfficialFiler,
  PeriodKey,
  ProposalLine,
  VatFiling,
  VatPeriod,
} from '@whombat/core';
import {
  addDays,
  CURRENT_ACCOUNT_INTEREST_NOTE_CENTS,
  canHoldBankAccount,
  currentAccountLimitForYear,
  currentAccountLimitTriggerCents,
  customerPaidAccount,
  documentFitsBankLine,
  extractTaxPaymentReference,
  fiscalYearOf,
  fiscalYearRange,
  isTaxOfficeIban,
  normalizeIban,
  orderBankAnswers,
  paymentPartyKind,
  periodRange,
  rangeFilesRegularReturn,
  readOwnAccountOutside,
  readVatRefundQuarter,
  suspenseAnswerFor,
  taxReferencePick,
  vatSchemeForRange,
  vpbFiscalYearChoices,
} from '@whombat/core/finance';
import { and, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financePeriods,
  financePostings,
  financeProposals,
  financeQuestions,
  financeReferenceVat,
} from '../../db/schema/index';
import { conflict, notFound } from '../../lib/errors';
import { isOwnAccountLine, type OwnBankAccount, ownBankAccounts } from '../bank/own-accounts';
import type { BankLineRow } from '../bank/views';
import { dayIn } from '../dates';
import { inSnapshot } from '../ledger/snapshot';
import { exactCents } from '../reports/balances';
import { vatReport } from '../reports/vat';
import { maskAccountRole } from '../roles';
import { isOwnPeriod, periodBefore, periodOn, vatCadence, vatPeriodsBack } from '../vat-filing/cadence';
import { filedFiveGs, liveFilings } from '../vat-filing/facts';
import { loadAdminVatSchemes } from '../vat-schemes';
import {
  type ProposalRow,
  readsFinanceCostAnswers,
  readsFinanceEenmanszaak,
  readsFinancePaymentRules,
  readsFinanceVatFiled,
} from '../views';
import { type AnswerChartAccount, uniqueOpenRoleAccount } from './answers';
import { costAnswerChoice, readCostAnswerSetup, usualAccountCode } from './answers-cost';
import type { MoneyInChartAccount } from './answers-money-in';
import {
  hasRecentPayroll,
  NOT_REVERSED_ENTRY_SQL,
  netAccountDebit,
  type PayrollChartAccount,
  readPayrollPartOptions,
} from './answers-payroll';
import {
  referenceFirst,
  referenceFiscalYear,
  referencePayrollPart,
  referencePayrollParts,
  referenceReading,
  referenceVatPeriod,
} from './answers-reference';
import { isUnedited } from './drafts';
import { dayBlockedReason, type PostingBounds, postingBounds } from './facts';
import { draftDateCanPost, PENDING_PROPOSAL_STATUSES } from './reservations';

/** How many VAT periods the *VAT* answer offers back from today, by today's cadence: about three years. */
const VAT_ANSWER_PERIODS: Record<VatPeriod, number> = { month: 36, quarter: 16, year: 6 };

type Reader = Db | Tx;

type ReplaceableFallbackFacts = Pick<
  ProposalRow,
  'status' | 'origin' | 'edited' | 'version' | 'madeBy' | 'lines'
>;

/**
 * Whether a live draft on a bank line is an unedited `fallback` placeholder (or pre-A1 2-line bank+suspense
 * placeholder) that a quick answer may supersede in place in the same command.
 */
export function isReplaceableFallbackForAnswer(
  draft: ReplaceableFallbackFacts,
  bankAccountCode: string | null,
  suspenseAccountCodes: ReadonlySet<string>,
): boolean {
  if (draft.status !== 'draft' || !isUnedited(draft)) return false;
  if (draft.origin?.kind === 'fallback') {
    return draft.lines.some((l) => l.placeholder === true);
  }
  if (draft.origin === null && draft.madeBy === 'person' && draft.lines.length === 2 && bankAccountCode) {
    const isBankLine = (l: ProposalLine) =>
      l.accountCode === bankAccountCode && !l.placeholder && l.itemRef === null;
    const isSuspensePlaceholder = (l: ProposalLine) =>
      suspenseAccountCodes.has(l.accountCode) && l.placeholder === true && l.itemRef === null;
    const [a, b] = draft.lines;
    if (!a || !b) return false;
    return (isBankLine(a) && isSuspensePlaceholder(b)) || (isBankLine(b) && isSuspensePlaceholder(a));
  }
  return false;
}

export interface ComputeBankAnswerFlagsPreloaded {
  boundsByAdmin?: ReadonlyMap<string, PostingBounds> | undefined;
  ownAccounts?: ReadonlyMap<string, readonly OwnBankAccount[]> | undefined;
}

export interface BankAnswerFlags {
  canAnswer: boolean;
  paidByOtherAnswer: boolean;
}

/**
 * Batched computation of `canAnswer` and `paidByOtherAnswer` for a page of bank lines inside the caller's read
 * snapshot (never per line).
 */
export async function computeBankAnswerFlags(
  db: Reader,
  burrowId: string,
  lines: readonly BankLineRow[],
  preloaded: ComputeBankAnswerFlagsPreloaded = {},
): Promise<Map<string, BankAnswerFlags>> {
  const out = new Map<string, BankAnswerFlags>();
  if (lines.length === 0) return out;
  for (const l of lines) out.set(l.id, { canAnswer: false, paidByOtherAnswer: false });

  const candidates = lines.filter((l) => (l.status === 'new' || l.status === 'proposed') && l.amount !== 0);
  if (candidates.length === 0) return out;

  const adminIds = [...new Set(candidates.map((l) => l.adminId))];
  const lineIds = candidates.map((l) => l.id);
  const missingBounds = preloaded.boundsByAdmin
    ? adminIds.filter((id) => !preloaded.boundsByAdmin?.has(id))
    : adminIds;

  const [admins, extraBounds, ownAccounts, openQuestions, liveDrafts, accounts] = await Promise.all([
    db
      .select({ id: financeAdministrations.id, baseCurrency: financeAdministrations.baseCurrency })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, adminIds)),
      ),
    missingBounds.length > 0 ? postingBounds(db, missingBounds) : new Map<string, PostingBounds>(),
    preloaded.ownAccounts ? preloaded.ownAccounts : ownBankAccounts(db, adminIds),
    db
      .select({ bankLineId: financeQuestions.bankLineId, reason: financeQuestions.reason })
      .from(financeQuestions)
      .where(
        and(
          eq(financeQuestions.burrowId, burrowId),
          eq(financeQuestions.status, 'open'),
          inArray(financeQuestions.bankLineId, lineIds),
        ),
      ),
    db
      .select({
        id: financeProposals.id,
        bankLineId: financeProposals.bankLineId,
        status: financeProposals.status,
        origin: financeProposals.origin,
        edited: financeProposals.edited,
        version: financeProposals.version,
        madeBy: financeProposals.madeBy,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.bankLineId, lineIds),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      ),
    db
      .select({
        id: financeAccounts.id,
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(inArray(financeAccounts.adminId, adminIds)),
  ]);

  const boundsByAdmin = new Map<string, PostingBounds>(preloaded.boundsByAdmin ?? []);
  for (const [k, v] of extraBounds) boundsByAdmin.set(k, v);
  const baseCurrencyByAdmin = new Map(admins.map((a) => [a.id, a.baseCurrency]));

  const questionReasonsByLine = new Map<string, string[]>();
  for (const q of openQuestions) {
    if (!q.bankLineId) continue;
    const list = questionReasonsByLine.get(q.bankLineId) ?? [];
    list.push(q.reason);
    questionReasonsByLine.set(q.bankLineId, list);
  }

  const draftsByLine = new Map<string, typeof liveDrafts>();
  for (const d of liveDrafts) {
    if (!d.bankLineId) continue;
    const list = draftsByLine.get(d.bankLineId) ?? [];
    list.push(d);
    draftsByLine.set(d.bankLineId, list);
  }

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const suspenseByAdmin = new Map<string, Set<string>>();
  for (const a of accounts) {
    if (a.role === 'suspense') {
      const set = suspenseByAdmin.get(a.adminId) ?? new Set<string>();
      set.add(a.code);
      suspenseByAdmin.set(a.adminId, set);
    }
  }
  const bankCodeByAccountId = new Map<string, string | null>();
  for (const list of ownAccounts.values()) {
    for (const ba of list) {
      const acct = accountById.get(ba.accountId);
      const code =
        acct && canHoldBankAccount({ type: acct.type, role: acct.role as AccountRole | null })
          ? acct.code
          : null;
      bankCodeByAccountId.set(ba.id, code);
    }
  }

  for (const line of candidates) {
    const baseCurrency = baseCurrencyByAdmin.get(line.adminId);
    if (!baseCurrency) continue;
    if (line.currency.toUpperCase() !== baseCurrency.toUpperCase()) continue;
    const bounds = boundsByAdmin.get(line.adminId);
    if (bounds && dayBlockedReason(line.bookingDate, bounds) !== null) continue;

    const lineDrafts = draftsByLine.get(line.id) ?? [];
    let draftEligible = false;
    if (lineDrafts.length === 0) {
      draftEligible = line.status === 'new' && line.proposalId === null;
    } else if (lineDrafts.length === 1) {
      const d = lineDrafts[0];
      draftEligible = Boolean(
        d &&
          (line.proposalId === null || line.proposalId === d.id) &&
          isReplaceableFallbackForAnswer(
            d,
            bankCodeByAccountId.get(line.bankAccountId) ?? null,
            suspenseByAdmin.get(line.adminId) ?? new Set(),
          ),
      );
    }
    if (!draftEligible) continue;

    const reasons = questionReasonsByLine.get(line.id) ?? [];
    if (reasons.length === 0) {
      out.set(line.id, { canAnswer: true, paidByOtherAnswer: false });
    } else if (reasons.every((r) => r === 'paid_by_other')) {
      out.set(line.id, { canAnswer: false, paidByOtherAnswer: true });
    }
  }
  return out;
}

/** The unbooked live documents of a business, as C1's document rule reads them. */
export type FitDocument = Parameters<typeof documentFitsBankLine>[1];

/** Reads the unbooked live documents of `adminId` once, for `fitsAnyDocument`. */
export async function unbookedFitDocuments(db: Reader, adminId: string): Promise<FitDocument[]> {
  const docs = await db
    .select({
      id: financeDossiers.id,
      adminId: financeDossiers.adminId,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      setAsideAt: financeDossiers.setAsideAt,
      fields: financeDossiers.fields,
      counterpartyId: financeDossiers.counterpartyId,
      createdAt: financeDossiers.createdAt,
      cpName: financeCounterparties.name,
      cpIbans: financeCounterparties.ibans,
    })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.adminId, adminId),
        notInArray(financeDossiers.status, ['booked', 'duplicate', 'not_invoice']),
      ),
    );
  return docs.map((d) => {
    const f = d.fields;
    return {
      id: d.id,
      administrationId: d.adminId as string,
      kind: d.kind as FitDocument['kind'],
      status: d.status as FitDocument['status'],
      setAside: d.setAsideAt !== null,
      invoiceNumber: f.invoiceNumber ?? null,
      counterpartyName: d.cpName ?? f.supplier?.name ?? f.buyer?.name ?? null,
      counterpartyIbans: [
        ...(d.cpIbans ?? []),
        ...(f.supplier?.iban ? [f.supplier.iban] : []),
        ...(f.buyer?.iban ? [f.buyer.iban] : []),
      ],
      totalGross: f.totalGross ?? null,
      currency: f.currency ?? null,
      issueDate: f.issueDate ?? null,
      paymentReference: f.paymentReference ?? null,
      createdAt: d.createdAt.toISOString(),
    };
  });
}

/** Whether any of `docs` fits `line` under C1's document rule. */
export function fitsAnyDocument(
  line: BankLineRow,
  docs: readonly FitDocument[],
  ownIbans: ReadonlyMap<string, string>,
): boolean {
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
  return docs.some((doc) => documentFitsBankLine(lineInput, doc, { ownIbans }));
}

/** Checks whether any unbooked live document of `adminId` fits `line` under C1's document rule. */
async function hasFittingUnbookedDocument(
  db: Reader,
  line: BankLineRow,
  ownIbans: ReadonlyMap<string, string>,
): Promise<boolean> {
  return fitsAnyDocument(line, await unbookedFitDocuments(db, line.adminId), ownIbans);
}

/**
 * Reads the ordered quick-answer choices for one bank line in a single repeatable-read snapshot (`finance.bankAnswers`).
 */
export async function readBankLineAnswers(
  db: Db,
  burrowId: string,
  bankLineId: string,
  todayOverride?: FinanceDate,
  protocolMinor?: number,
  /** Whether the release gate allows the cost answers; they are offered only to a session that reads them too. */
  costAnswers = false,
  /** Whether the release gate allows the money-in answers; offered only to a session that reads them too. */
  moneyInAnswers = false,
): Promise<FinanceBankAnswers> {
  const today = todayOverride ?? dayIn(new Date(), 'Europe/Amsterdam');

  return inSnapshot(db, async (snap) => {
    const [line] = await snap
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.id, bankLineId), eq(financeBankLines.burrowId, burrowId)));
    if (!line) throw notFound('Bank line');
    if (line.status === 'booked') throw conflict('That bank line is booked already.');
    if (line.status === 'ignored') throw conflict('Bring the line back before answering it.');
    if (line.amount === 0) throw conflict('This bank line has no amount to book.');

    const [adminRows, boundsMap, ownAccountsMap, openQRows, liveDrafts, accountRows, otherBizRows] =
      await Promise.all([
        snap
          .select()
          .from(financeAdministrations)
          .where(
            and(eq(financeAdministrations.id, line.adminId), eq(financeAdministrations.burrowId, burrowId)),
          ),
        postingBounds(snap, [line.adminId]),
        ownBankAccounts(snap, [line.adminId]),
        snap
          .select({ id: financeQuestions.id, reason: financeQuestions.reason })
          .from(financeQuestions)
          .where(and(eq(financeQuestions.bankLineId, line.id), eq(financeQuestions.status, 'open'))),
        snap
          .select()
          .from(financeProposals)
          .where(
            and(
              eq(financeProposals.burrowId, burrowId),
              eq(financeProposals.bankLineId, line.id),
              inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
            ),
          ),
        snap
          .select({
            id: financeAccounts.id,
            code: financeAccounts.code,
            name: financeAccounts.name,
            type: financeAccounts.type,
            role: financeAccounts.role,
            defaultVatCode: financeAccounts.defaultVatCode,
            activeFrom: financeAccounts.activeFrom,
            activeUntil: financeAccounts.activeUntil,
          })
          .from(financeAccounts)
          .where(eq(financeAccounts.adminId, line.adminId)),
        normalizeIban(line.counterpartyIban)
          ? snap
              .select({ adminId: financeBankAccounts.adminId })
              .from(financeBankAccounts)
              .where(
                and(
                  eq(financeBankAccounts.burrowId, burrowId),
                  ne(financeBankAccounts.adminId, line.adminId),
                  eq(financeBankAccounts.iban, normalizeIban(line.counterpartyIban) as string),
                ),
              )
              .limit(1)
          : [],
      ]);

    const admin = adminRows[0];
    if (!admin) throw notFound('Administration');
    if (line.currency.toUpperCase() !== admin.baseCurrency.toUpperCase()) {
      throw conflict('Quick answers are only for bank lines in this business’s currency.');
    }
    const bounds = boundsMap.get(line.adminId);
    const blocked = bounds ? dayBlockedReason(line.bookingDate, bounds) : null;
    if (blocked === 'before_start') throw conflict('Before this business’s first day.');
    if (blocked === 'closed_period') throw conflict('Month closed.');

    const ownAccounts = ownAccountsMap.get(line.adminId) ?? [];
    const bankAcc = ownAccounts.find((a) => a.id === line.bankAccountId);
    const bankLedger = bankAcc ? accountRows.find((a) => a.id === bankAcc.accountId) : undefined;
    const bankAccountCode =
      bankLedger && canHoldBankAccount({ type: bankLedger.type, role: bankLedger.role as AccountRole | null })
        ? bankLedger.code
        : null;
    const suspenseCodes = new Set(accountRows.filter((a) => a.role === 'suspense').map((a) => a.code));

    let currentDraft: ProposalRow | null = null;
    if (liveDrafts.length > 1) {
      throw conflict('This bank line already has a booking draft.');
    }
    if (liveDrafts.length === 1) {
      const d = liveDrafts[0] as ProposalRow;
      if (!isReplaceableFallbackForAnswer(d, bankAccountCode, suspenseCodes)) {
        throw conflict('This bank line already has a booking draft.');
      }
      currentDraft = d;
    }

    const paidByOtherQ =
      openQRows.length > 0 && openQRows.every((q) => q.reason === 'paid_by_other')
        ? (openQRows[0] ?? null)
        : null;
    if (openQRows.length > 0 && !paidByOtherQ) {
      throw conflict('Answer the open question on this bank line first.');
    }

    const formKind = (admin.formKind as FormKind | null) ?? null;
    const vatFiling = (admin.vatFiling as VatFiling | null) ?? null;
    const officialFiler = admin.officialFiler as OfficialFiler;
    const skippedSet = new Set<string>(admin.skippedRoles ?? []);
    const isOwnAccount = isOwnAccountLine(line, ownAccounts);
    const isOtherBusiness = otherBizRows.length > 0;
    // Money with an account of the business's own that isn't in Finance (its own name, a bank's savings product).
    const ownOutside =
      !isOwnAccount &&
      !isOtherBusiness &&
      readOwnAccountOutside(line, {
        name: admin.name,
        legalName: admin.legalName,
        formKind: (admin.formKind as FormKind | null) ?? null,
        ownIbans: new Set(ownAccounts.map((a) => a.iban)),
        otherBusinessIbans: new Set(),
      });
    const isTaxOffice = isTaxOfficeIban(line.counterpartyIban);
    const ownIbanMap = new Map(ownAccounts.map((a) => [a.id, a.iban]));
    const paymentReference = extractTaxPaymentReference(line);

    const chart: PayrollChartAccount[] = accountRows.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      role: a.role,
      activeFrom: a.activeFrom,
      activeUntil: a.activeUntil,
    }));

    const hasUnbookedDocument = isOwnAccount
      ? false
      : await hasFittingUnbookedDocument(snap, line, ownIbanMap);

    // If this is a `paid_by_other` open question, only *For my accountant* / *Decide later* is offered.
    if (paidByOtherQ) {
      const suspenseAnswer = suspenseAnswerFor(officialFiler);
      const suspenseAcc = uniqueOpenRoleAccount(chart, 'suspense', line.bookingDate, ['asset', 'liability']);
      return {
        bankLineId: line.id,
        administrationId: admin.id,
        administrationName: admin.name,
        currency: admin.baseCurrency,
        amount: line.amount,
        bookingDate: line.bookingDate,
        formKind,
        vatFiling,
        officialFiler,
        isTaxOffice,
        isOwnAccount,
        paymentReference,
        currentDraft: currentDraft ? { id: currentDraft.id, version: currentDraft.version } : null,
        hasUnbookedDocument,
        paidByOtherQuestionId: paidByOtherQ.id,
        choices: [
          {
            answer: suspenseAnswer,
            available: suspenseAcc !== null,
            missingRole: suspenseAcc ? null : maskAccountRole('suspense', protocolMinor),
            skippedRole: !suspenseAcc && skippedSet.has('suspense'),
            accountCode: suspenseAcc?.code ?? null,
            accountName: suspenseAcc?.name ?? null,
          },
        ],
      };
    }

    const refDay = line.bookingDate > today ? line.bookingDate : today;
    // Each day's VAT period by the cadence it had then (a switch to months keeps the quarters before it), with the
    // periods marked filed among the choices, and a payment reference read against them.
    const [cadenceOn, filings] = await Promise.all([vatCadence(snap, admin), liveFilings(snap, admin.id)]);
    const lastEndedVat = periodBefore(periodOn(line.bookingDate, cadenceOn), cadenceOn);
    const vatPeriods = vatPeriodsBack(
      refDay,
      addDays(admin.startDate < today ? admin.startDate : today, -730),
      cadenceOn,
      filings.keys(),
      VAT_ANSWER_PERIODS[admin.vatPeriod as VatPeriod],
    );
    if (!vatPeriods.includes(lastEndedVat)) vatPeriods.unshift(lastEndedVat);
    const isVatPeriod = (period: string) => filings.has(period) || isOwnPeriod(period, cadenceOn);
    const schemes = await loadAdminVatSchemes(snap, admin);
    const lastSpan = periodRange(lastEndedVat);
    const lastScheme = vatSchemeForRange(schemes, lastSpan.from, lastSpan.to, vatFiling, admin.startDate);
    const lastFilesReturns = vatFiling !== 'unity' && rangeFilesRegularReturn(lastScheme);

    // Run independent reads for VAT 5g match, payroll eligibility/rooms, and current-account balance in parallel.
    const offersCosts =
      costAnswers &&
      readsFinanceCostAnswers(protocolMinor) &&
      !isOwnAccount &&
      !isOtherBusiness &&
      !isTaxOffice &&
      line.amount < 0;
    const offersMoneyIn =
      moneyInAnswers &&
      readsFinancePaymentRules(protocolMinor) &&
      !isOwnAccount &&
      !isOtherBusiness &&
      !isTaxOffice &&
      line.amount > 0;
    const moneyIn = offersMoneyIn ? await moneyInChoices(snap, burrowId, line, accountRows) : [];
    const [vatMatchInfo, payrollActive, payrollOptions, currentAccountPreview, costSetup] = await Promise.all(
      [
        !isOwnAccount &&
        lastFilesReturns &&
        admin.baseCurrency.toUpperCase() === 'EUR' &&
        lastSpan.from >= admin.startDate
          ? checkLastEndedVat5gMatch(snap, burrowId, admin, lastEndedVat, line, lastScheme === 'changed')
          : Promise.resolve({ matched: false, amount: null as number | null }),
        !isOwnAccount && line.amount < 0
          ? hasRecentPayroll(snap, admin.id, refDay, chart)
          : Promise.resolve(false),
        !isOwnAccount && line.amount < 0
          ? readPayrollPartOptions(snap, burrowId, admin, chart, line)
          : Promise.resolve(null),
        !isOwnAccount && formKind === 'bv'
          ? loadCurrentAccountPreview(snap, burrowId, admin, chart, line)
          : Promise.resolve(null),
        offersCosts ? readCostAnswerSetup(snap, burrowId, admin.id, line, chart) : Promise.resolve(null),
      ],
    );

    const hasPayroll = payrollActive && Boolean(payrollOptions);
    const payrollRoomMatched = hasPayroll && Boolean(payrollOptions?.matchedPart);

    // The tax office's payment reference names the tax and its period: that answer comes first, picked already.
    // A refund's own text names its quarter the same way (“TERUGGAAF … OB.2EKWART26”).
    const refundQuarter = isTaxOffice && line.amount > 0 ? readVatRefundQuarter(line.description) : null;
    const pick = isTaxOffice
      ? (taxReferencePick(paymentReference, line.bookingDate, isVatPeriod, formKind) ??
        (refundQuarter
          ? {
              tax: 'vat' as const,
              first: 'vat' as const,
              vatPeriod: isVatPeriod(refundQuarter) ? refundQuarter : null,
              payrollPeriod: null,
              year: null,
            }
          : null))
      : null;
    const vatPick = referenceVatPeriod(pick, lastEndedVat, vatPeriods);
    const ordered = orderBankAnswers({
      amount: line.amount,
      formKind,
      officialFiler,
      isOwnAccount,
      isOtherBusiness,
      isTaxOffice,
      hasPayroll,
      vat5gMatched: vatMatchInfo.matched,
      payrollRoomMatched,
      costAnswers: costSetup !== null,
      party: costSetup ? paymentPartyKind(line, costSetup.preferred !== null) : null,
    });

    const roleChoice = (
      role: AccountRole,
      types?: readonly AnswerChartAccount['type'][],
    ): {
      available: boolean;
      missingRole: AccountRole | null;
      skippedRole: boolean;
      accountCode: string | null;
      accountName: string | null;
    } => {
      const acc = uniqueOpenRoleAccount(chart, role, line.bookingDate, types);
      return {
        available: acc !== null,
        missingRole: acc ? null : maskAccountRole(role, protocolMinor),
        skippedRole: !acc && skippedSet.has(role),
        accountCode: acc?.code ?? null,
        accountName: acc?.name ?? null,
      };
    };

    const defaultFy = referenceFiscalYear(
      pick,
      fiscalYearRange(fiscalYearOf(line.bookingDate, admin.fiscalYearStartMonth), admin.fiscalYearStartMonth),
      admin.fiscalYearStartMonth,
    );
    // The year a payment reference names is offered too (next year's provisional assessment paid in December), so the
    // picker shows what it would submit.
    const standardYears = vpbFiscalYearChoices(refDay, admin.fiscalYearStartMonth, admin.startDate);
    const fiscalYears = standardYears.some((fy) => fy.from === defaultFy.from && fy.to === defaultFy.to)
      ? standardYears
      : [defaultFy, ...standardYears].sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));

    // Money in from a customer or a supplier comes first: it is what most money in is.
    const choices: BankAnswerChoice[] = [...moneyIn];
    for (const answer of referenceFirst(ordered, pick)) {
      switch (answer) {
        case 'own_transfer':
          choices.push({ answer: 'own_transfer', ...roleChoice('transit') });
          break;
        case 'vat':
          choices.push({
            answer: 'vat',
            ...roleChoice('vat_settlement'),
            ...vatPick,
            // The match is the last ended period's: it says nothing about another period the reference names.
            matched5g: vatPick.defaultPeriod === lastEndedVat && vatMatchInfo.matched,
            matched5gAmount: vatPick.defaultPeriod === lastEndedVat ? vatMatchInfo.amount : null,
          });
          break;
        case 'vpb':
          choices.push({
            answer: 'vpb',
            ...roleChoice('vpb_payable'),
            defaultFiscalYear: defaultFy,
            fiscalYears,
          });
          break;
        case 'payroll':
          if (payrollOptions) {
            const parts = referencePayrollParts(pick, payrollOptions.parts);
            const defaultPart =
              (referencePayrollPart(pick, parts) ? 'payroll_tax' : null) ??
              payrollOptions.matchedPart ??
              payrollOptions.parts.find((p) => p.canTap)?.part ??
              payrollOptions.parts[0]?.part ??
              'net_salary';
            choices.push({
              answer: 'payroll',
              available: parts.some((p) => p.canTap),
              parts,
              defaultPart,
            });
          }
          break;
        case 'money_to_you':
          if (readsFinanceEenmanszaak(protocolMinor)) {
            choices.push({ answer: 'money_to_you', ...roleChoice('private_withdrawals') });
          }
          break;
        case 'money_from_you':
          if (readsFinanceEenmanszaak(protocolMinor)) {
            choices.push({ answer: 'money_from_you', ...roleChoice('private_deposits') });
          }
          break;
        case 'current_account': {
          const base = roleChoice('current_account');
          choices.push({
            answer: 'current_account',
            ...base,
            balanceBefore: currentAccountPreview?.before ?? null,
            balanceAfter: currentAccountPreview?.after ?? null,
            interestNote: currentAccountPreview?.interestNote ?? false,
            limitWarning: currentAccountPreview?.limitWarning ?? null,
          });
          break;
        }
        case 'for_accountant':
          choices.push({ answer: 'for_accountant', ...roleChoice('suspense', ['asset', 'liability']) });
          break;
        case 'decide_later':
          choices.push({ answer: 'decide_later', ...roleChoice('suspense', ['asset', 'liability']) });
          break;
        case 'receipt_lost':
        case 'no_receipt_kind':
          if (costSetup) choices.push(costAnswerChoice(answer, costSetup));
          break;
        default:
          break;
      }
    }
    // A transfer with the business's own account outside Finance is that, whatever else it could be: it comes first.
    const own = ownOutside ? choices.findIndex((c) => c.answer === 'own_transfer') : -1;
    if (own > 0) choices.unshift(...choices.splice(own, 1));

    return {
      bankLineId: line.id,
      administrationId: admin.id,
      administrationName: admin.name,
      currency: admin.baseCurrency,
      amount: line.amount,
      bookingDate: line.bookingDate,
      formKind,
      vatFiling,
      officialFiler,
      isTaxOffice,
      isOwnAccount,
      paymentReference,
      ...(readsFinanceVatFiled(protocolMinor) ? { reference: referenceReading(pick) } : {}),
      currentDraft: currentDraft ? { id: currentDraft.id, version: currentDraft.version } : null,
      hasUnbookedDocument,
      paidByOtherQuestionId: null,
      choices,
    };
  });
}

/**
 * *A customer paid (the invoice isn't in Whombat)* and *A refund from a supplier* for money in: the first with the
 * turnover account this customer's sales usually go to (else the one at 21 %), offered while it or suspense (for *I
 * don't know*) can take it; the second with the cost categories a refund may go back on.
 */
async function moneyInChoices(
  db: Reader,
  burrowId: string,
  line: {
    adminId: string;
    bookingDate: FinanceDate;
    counterpartyIban: string | null;
    counterpartyName: string | null;
    description: string | null;
  },
  accounts: readonly MoneyInChartAccount[],
): Promise<BankAnswerChoice[]> {
  const [usual, setup] = await Promise.all([
    usualAccountCode(db, burrowId, line.adminId, line),
    readCostAnswerSetup(db, burrowId, line.adminId, line, accounts),
  ]);
  const turnover = customerPaidAccount(accounts, line.bookingDate, '21', usual);
  const suspense = uniqueOpenRoleAccount(accounts, 'suspense', line.bookingDate, ['asset', 'liability']);
  const refund = costAnswerChoice('receipt_lost', setup) as Extract<
    BankAnswerChoice,
    { answer: 'receipt_lost' }
  >;
  return [
    {
      answer: 'customer_paid',
      available: turnover !== null || suspense !== null,
      accountName: turnover?.name.slice(0, 200) ?? null,
    },
    {
      answer: 'supplier_refund',
      available: refund.available,
      accountCode: refund.accountCode,
      accountName: refund.accountName,
      accounts: refund.accounts,
    },
  ];
}

async function checkLastEndedVat5gMatch(
  db: Reader,
  burrowId: string,
  admin: { id: string; baseCurrency: string; vatCashScheme: boolean | null },
  period: PeriodKey,
  line: { id: string; amount: number },
  /** The period's scheme changed: its 5g adds figures of different returns, so only the accountant's 5g matches. */
  combined = false,
): Promise<{ matched: boolean; amount: number | null }> {
  // Check whether any posted (non-reversed) or pending VAT answer for `period` already exists.
  const [existingPending, existingPosted, refRow] = await Promise.all([
    db
      .select({ id: financeProposals.id, origin: financeProposals.origin })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          eq(financeProposals.adminId, admin.id),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
          sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vat' and ${financeProposals.origin}->>'vatPeriod' = ${period}`,
        ),
      )
      .limit(2),
    db
      .select({ id: financeEntries.id })
      .from(financeEntries)
      .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
      .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
      .where(
        and(
          eq(financeEntries.adminId, admin.id),
          isNull(financeEntries.reversesEntryId),
          NOT_REVERSED_ENTRY_SQL,
          sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vat' and ${financeProposals.origin}->>'vatPeriod' = ${period}`,
        ),
      )
      .limit(1),
    db
      .select({ vat: financeReferenceVat.vat })
      .from(financeReferenceVat)
      .where(
        and(
          eq(financeReferenceVat.adminId, admin.id),
          eq(financeReferenceVat.periodKey, period),
          eq(financeReferenceVat.rubric, '5g'),
        ),
      )
      .limit(1),
  ]);

  if (existingPending.some((p) => p.id !== line.id) || existingPosted.length > 0) {
    return { matched: false, amount: null };
  }

  // A return marked filed is matched with its 5g as filed; otherwise the accountant's 5g when present, else Whombat's own
  // complete 5g unless the business uses the cash scheme.
  const filed = (await filedFiveGs(db, [admin.id], [period])).get(`${admin.id}\0${period}`);
  let expected5g: number | null = null;
  if (filed !== undefined) {
    expected5g = filed;
  } else if (refRow[0]?.vat !== undefined && refRow[0]?.vat !== null) {
    expected5g = refRow[0].vat;
  } else if (!combined && !admin.vatCashScheme) {
    const rep = await vatReport(db, { id: admin.id, baseCurrency: admin.baseCurrency }, period);
    const fiveG = rep.rubrics.find((r) => r.rubric === '5g');
    if ((rep.toReviewCount ?? rep.toReview.length) === 0 && fiveG && fiveG.vatWhole !== null) {
      expected5g = fiveG.vatWhole * 100;
    }
  }

  if (expected5g === null || expected5g === 0) return { matched: false, amount: expected5g };
  const paymentSigned = -line.amount;
  const matched =
    Math.sign(paymentSigned) === Math.sign(expected5g) && Math.abs(paymentSigned - expected5g) <= 100;
  return { matched, amount: expected5g };
}

async function loadCurrentAccountPreview(
  db: Reader,
  burrowId: string,
  admin: { id: string; baseCurrency: string; startDate: FinanceDate },
  chart: readonly PayrollChartAccount[],
  line: { id: string; bookingDate: FinanceDate; amount: number },
): Promise<{
  before: number;
  after: number;
  interestNote: boolean;
  limitWarning: number | null;
} | null> {
  const acc = uniqueOpenRoleAccount(chart, 'current_account', line.bookingDate);
  if (!acc) return null;

  const [[posted], pendingDrafts, closedPeriodRows] = await Promise.all([
    db
      .select({
        balance: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
      })
      .from(financeLines)
      .where(and(eq(financeLines.adminId, admin.id), eq(financeLines.accountId, acc.id))),
    db
      .select({
        id: financeProposals.id,
        bankLineId: financeProposals.bankLineId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          eq(financeProposals.adminId, admin.id),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      ),
    db
      .select({ startsOn: financePeriods.startsOn, endsOn: financePeriods.endsOn })
      .from(financePeriods)
      .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.status, 'closed'))),
  ]);

  const closedSet = closedPeriodRows.map((p) => ({
    adminId: admin.id,
    startsOn: p.startsOn,
    endsOn: p.endsOn,
  }));

  let before = exactCents(posted?.balance ?? '0');
  for (const d of pendingDrafts) {
    if (d.bankLineId === line.id) continue;
    if (!draftDateCanPost(d.entryDate, admin.startDate, closedSet)) continue;
    before += netAccountDebit(d.lines, acc.code);
  }
  const after = before - line.amount;
  const isEur = admin.baseCurrency.toUpperCase() === 'EUR';
  const year = Number(line.bookingDate.slice(0, 4));
  const limit = currentAccountLimitForYear(year);
  const trigger = currentAccountLimitTriggerCents(year);
  return {
    before,
    after,
    interestNote: isEur && Math.abs(after) > CURRENT_ACCOUNT_INTEREST_NOTE_CENTS,
    limitWarning: isEur && after > before && after > trigger ? limit : null,
  };
}
