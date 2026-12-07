/**
 * The "For your accountant" report (`finance.reportsAccountant`, CSV `'accountant'`, MCP `finance_report` kind
 * `'accountant'`, docs/architecture/finance.md, release C1).
 *
 * Read in a single repeatable-read snapshot over `[from, to]`:
 * - Leaves out reversed entries and their reversals, and imported opening balances and their reversals;
 * - Classifies bank-line posted lines by `origin` ONLY when posted from an unedited version-1 quick answer or own
 *   transfer (`finance_postings.proposal_version === 1 && !proposal.edited`); every other bank-line posting is
 *   classified by its counter-account's role;
 * - Lists open suspense lines, unpaired clearing memorials, zero-suspense hint, posted answers / `bank_fee` that a
 *   booked open document now fits, tax/payroll/current-account/private movements (with payment references masked to
 *   their last four characters), payroll & tax debit balances, left-behind / BV-on-eenmanszaak balances, unpaired
 *   transit legs & non-bank transit amounts, uncovered ignored own-account lines, look-alike document pairs, stale
 *   open-item anomalies, statement balance gaps, closed-month `new` lines and stale foreign-currency `new` lines.
 */
import type {
  AccountantReportItem,
  DraftAnswer,
  DraftOrigin,
  FinanceAccountantReport,
  FinanceDate,
  FormKind,
  OfficialFiler,
  PayrollPart,
  VatFiling,
} from '@whombat/core';
import {
  documentFitsBankLine,
  extractTaxPaymentReference,
  isCostAnswer,
  maskPaymentReference,
  purchasePairOf,
  rangeIncludesKor,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { ownBankAccounts } from '../bank/own-accounts';
import {
  ALL_PAYROLL_PARTS,
  NOT_IMPORTED_OPENING_SQL,
  NOT_REVERSED_ENTRY_SQL,
  type PayrollChartAccount,
  resolvePayrollLiabilityAccount,
} from '../booking/answers-payroll';
import { openItems } from '../booking/facts';
import { type IbanHolders, ibanHoldersOf, pairDocumentOf, pairLineFacts } from '../booking/pairs';
import { isSuspenseUnclearedAsOf, loadSuspenseClearing } from '../booking/suspense-clearing';
import { inSnapshot } from '../ledger/snapshot';
import { vatAccountantItems } from '../vat-filing/accountant';
import { loadAdminVatSchemes } from '../vat-schemes';
import {
  type AdministrationRow,
  isMoneyInAnswer,
  readsFinanceDocumentGuesses,
  readsFinancePaymentRules,
  readsFinanceReceipts,
  readsFinanceRematch,
  readsFinanceVatFiled,
} from '../views';
import {
  checkAccountantBalances,
  checkAccountantDocsAnomaliesAndGaps,
  checkAccountantTransitAndIgnored,
  monthEndsInSpan,
} from './accountant-checks';
import { purchasePairItems } from './accountant-pairs';
import { receiptCheckItems } from './accountant-receipts';
import { exactCents } from './balances';

type Reader = Db | Tx;

const DOC_FIT_ELIGIBLE_ANSWERS: ReadonlySet<DraftAnswer> = new Set([
  'for_accountant',
  'decide_later',
  'money_to_you',
  'money_from_you',
  'current_account',
  'receipt_lost',
  'no_receipt_kind',
]);

/** Builds the "For your accountant" report for `admin` over `[from, to]` in one repeatable-read snapshot. */
export async function accountantReport(
  db: Reader,
  burrowId: string,
  admin: AdministrationRow,
  from: FinanceDate,
  to: FinanceDate,
  today: FinanceDate,
  protocolMinor?: number,
): Promise<FinanceAccountantReport> {
  return inSnapshot(db, (snap) =>
    readAccountantReport(snap, burrowId, admin, from, to, today, protocolMinor),
  );
}

async function readAccountantReport(
  db: Reader,
  burrowId: string,
  admin: AdministrationRow,
  from: FinanceDate,
  to: FinanceDate,
  today: FinanceDate,
  protocolMinor?: number,
): Promise<FinanceAccountantReport> {
  const accountRows = await db
    .select({
      id: financeAccounts.id,
      code: financeAccounts.code,
      name: financeAccounts.name,
      type: financeAccounts.type,
      role: financeAccounts.role,
      activeFrom: financeAccounts.activeFrom,
      activeUntil: financeAccounts.activeUntil,
    })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, admin.id));

  const chart: PayrollChartAccount[] = accountRows.map((a) => ({
    id: a.id,
    code: a.code,
    name: a.name,
    type: a.type,
    role: a.role,
    activeFrom: a.activeFrom,
    activeUntil: a.activeUntil,
  }));

  const [
    suspense,
    bankLineItems,
    balanceItems,
    transitItems,
    docAnomalyGapItems,
    receiptItems,
    pairItems,
    vatSchemes,
    vatFiled,
  ] = await Promise.all([
    loadSuspenseClearing(db, admin.id),
    classifyBankLineEntries(db, admin, chart, from, to, protocolMinor),
    checkAccountantBalances(db, admin, chart, from, to, protocolMinor),
    checkAccountantTransitAndIgnored(db, burrowId, admin, chart, from, to, today),
    checkAccountantDocsAnomaliesAndGaps(db, admin, from, to, today),
    readsFinanceReceipts(protocolMinor) ? receiptCheckItems(db, admin.id, from, to) : [],
    readsFinanceRematch(protocolMinor) ? purchasePairItems(db, admin.id, from, to) : [],
    loadAdminVatSchemes(db, admin),
    // Filed returns' items, for an app that reads them.
    readsFinanceVatFiled(protocolMinor) ? vatAccountantItems(db, burrowId, admin, from, to, today) : null,
  ]);

  const items: AccountantReportItem[] = [];

  // 1. Open suspense lines dated in `[from, to]` still uncleared as of `to`.
  const openSuspenseInPeriod = suspense.entries.filter(
    (e) => e.entryDate >= from && e.entryDate <= to && isSuspenseUnclearedAsOf(e, to),
  );
  // A booking whose VAT was taken from the document while its account waits says so, and is counted (an app that reads it).
  const guessesOn = readsFinanceDocumentGuesses(protocolMinor);
  // An app from before the money-in answers doesn't know *A customer paid* (parked here for “I don't know”).
  const moneyInOn = readsFinancePaymentRules(protocolMinor);
  const vatGuesses = new Set(openSuspenseInPeriod.flatMap((e) => (e.vatGuess ? [e.entryId] : []))).size;
  for (const e of openSuspenseInPeriod) {
    items.push({
      kind: 'suspense_open',
      entryId: e.entryId,
      entryNumber: e.entryNumber,
      entryDate: e.entryDate,
      bankLineId: e.bankLineId,
      accountCode: e.accountCode,
      accountName: e.accountName,
      debit: e.net > 0 ? e.net : 0,
      credit: e.net < 0 ? -e.net : 0,
      counterpartyName: e.counterpartyName,
      description: e.description,
      answer: isMoneyInAnswer(e.answer) && !moneyInOn ? null : e.answer,
      isFallback: e.isFallback,
      ...(guessesOn && e.vatGuess ? { vatGuess: true as const } : {}),
    });
  }

  // 2. Unpaired clearing memorials dated in `[from, to]`. A filed return's settlement takes no part in pairing and
  // lists its difference on suspense as its own item; an app from before that sees its lines here.
  for (const m of vatFiled
    ? suspense.unpairedMemorials
    : [...suspense.unpairedMemorials, ...suspense.vatSettlementLines]) {
    if (m.entryDate < from || m.entryDate > to) continue;
    items.push({
      kind: 'suspense_unpaired_memorial',
      entryId: m.entryId,
      entryNumber: m.entryNumber,
      entryDate: m.entryDate,
      lineId: m.lineId,
      accountCode: m.accountCode,
      accountName: m.accountName,
      debit: m.signed > 0 ? m.signed : 0,
      credit: m.signed < 0 ? -m.signed : 0,
      description: m.description,
    });
  }

  // 3. Zero-suspense hint: closing suspense balance is 0 at a month end in `[from, to]` while open lines are counted.
  let suspenseZeroHint = false;
  if (openSuspenseInPeriod.length > 0 && suspense.suspenseAccountIds.length > 0) {
    const suspenseMovements = await db
      .select({
        entryDate: financeEntries.entryDate,
        delta: sql<string>`(${financeLines.debit} - ${financeLines.credit})::text`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, admin.id),
          inArray(financeLines.accountId, suspense.suspenseAccountIds),
          lte(financeEntries.entryDate, to),
        ),
      );
    for (const end of monthEndsInSpan(from, to)) {
      const hasOpenAtEnd = suspense.entries.some(
        (e) => e.entryDate <= end && isSuspenseUnclearedAsOf(e, end),
      );
      if (!hasOpenAtEnd) continue;
      let closing = 0;
      for (const m of suspenseMovements) {
        if (m.entryDate <= end) closing += exactCents(m.delta);
      }
      if (closing === 0) {
        suspenseZeroHint = true;
        break;
      }
    }
  }

  const suspensePairedByAmount = suspense.entries.some(
    (e) => e.clearedOn !== null && e.entryDate >= from && e.entryDate <= to,
  );

  items.push(
    ...bankLineItems,
    ...balanceItems,
    ...transitItems,
    ...docAnomalyGapItems,
    ...receiptItems,
    // A refund booked back on a cost is listed (its credit note's VAT to check) only for an app that knows the answer.
    ...(moneyInOn
      ? pairItems
      : pairItems.filter((i) => !(i.kind === 'cost_answer' && isMoneyInAnswer(i.answer)))),
    ...(vatFiled?.items ?? []),
  );

  return {
    administrationId: admin.id,
    from,
    to,
    currency: admin.baseCurrency,
    formKind: (admin.formKind as FormKind | null) ?? null,
    vatFiling: (admin.vatFiling as VatFiling | null) ?? null,
    officialFiler: admin.officialFiler as OfficialFiler,
    suspenseZeroHint,
    suspensePairedByAmount,
    korTurnoverNote: rangeIncludesKor(
      vatSchemes,
      from,
      to,
      (admin.vatFiling as VatFiling | null) ?? null,
      admin.startDate,
    ),
    items,
    ...(guessesOn ? { vatGuesses } : {}),
  };
}

/**
 * Classifies non-bank lines of entries posted from a bank line in `[from, to]`:
 * - Uses `origin` ONLY when posted from an unedited version-1 answer or own transfer;
 * - Otherwise classifies by counter-account role (`vat_settlement`, `vpb_payable`, `current_account`,
 *   `private_withdrawals`, `private_deposits`, and payroll liability accounts via `payrollAccount`);
 * - Also checks posted answers (`for_accountant`, `decide_later`, `money_to_you`, `money_from_you`, `current_account`,
 *   and the cost answers `receipt_lost` and `no_receipt_kind`) and posted `bank_fee` entries whose bank line now fits
 *   a live booked document with enough open balance. A document the double check on costs pairs with a cost answer by
 *   its party is the check's, never listed here; below the check's minor a cost answer's name is left out.
 */
async function classifyBankLineEntries(
  db: Reader,
  admin: AdministrationRow,
  chart: readonly PayrollChartAccount[],
  from: FinanceDate,
  to: FinanceDate,
  protocolMinor?: number,
): Promise<AccountantReportItem[]> {
  // Every active (non-reversed, non-reversal, non-opening) entry in `[from, to]` linked to a bank line, kept in SQL: a
  // busy year has more of them than one query can carry as parameters.
  const bankEntries = db
    .selectDistinct({ entryId: financeLines.entryId })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, admin.id),
        sql`${financeLines.bankLineId} is not null`,
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
        isNull(financeEntries.reversesEntryId),
        NOT_REVERSED_ENTRY_SQL,
        NOT_IMPORTED_OPENING_SQL,
      ),
    );
  const rows = await db
    .select({
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      entryDescription: financeEntries.description,
      lineId: financeLines.id,
      lineNo: financeLines.lineNo,
      accountId: financeLines.accountId,
      accountCode: financeAccounts.code,
      accountName: financeAccounts.name,
      accountRole: financeAccounts.role,
      debit: financeLines.debit,
      credit: financeLines.credit,
      bankLineId: financeLines.bankLineId,
      postingVersion: financePostings.proposalVersion,
      proposalOrigin: financeProposals.origin,
      proposalEdited: financeProposals.edited,
      blId: financeBankLines.id,
      blBankAccountId: financeBankLines.bankAccountId,
      blBookingDate: financeBankLines.bookingDate,
      blAmount: financeBankLines.amount,
      blCurrency: financeBankLines.currency,
      blCounterpartyName: financeBankLines.counterpartyName,
      blCounterpartyIban: financeBankLines.counterpartyIban,
      blDescription: financeBankLines.description,
      blEndToEndId: financeBankLines.endToEndId,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeBankLines, eq(financeBankLines.id, financeLines.bankLineId))
    .where(inArray(financeLines.entryId, bankEntries))
    .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number), asc(financeLines.lineNo));
  if (rows.length === 0) return [];
  const [ownAccountsMap, allOpenItems] = await Promise.all([
    ownBankAccounts(db, [admin.id]),
    openItems(db, [admin.id]),
  ]);

  // Preload live booked dossiers that still have an open item (for the posted-answer-fits-document check), as one array
  // rather than a parameter each: a busy business has more open invoices than one query can carry as parameters.
  const openByDossier = new Map<string, (typeof allOpenItems)[number]>();
  for (const oi of allOpenItems) {
    if (oi.open !== 0 && oi.dossierId && !openByDossier.has(oi.dossierId)) {
      openByDossier.set(oi.dossierId, oi);
    }
  }
  const bookedOpenDossiers =
    openByDossier.size === 0
      ? []
      : await db
          .select({
            id: financeDossiers.id,
            burrowId: financeDossiers.burrowId,
            adminId: financeDossiers.adminId,
            kind: financeDossiers.kind,
            status: financeDossiers.status,
            version: financeDossiers.version,
            setAsideAt: financeDossiers.setAsideAt,
            fields: financeDossiers.fields,
            createdAt: financeDossiers.createdAt,
            counterpartyId: financeDossiers.counterpartyId,
            cpName: financeCounterparties.name,
            cpIbans: financeCounterparties.ibans,
          })
          .from(financeDossiers)
          .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
          .where(
            and(
              sql`${financeDossiers.id} = any(${sql.param([...openByDossier.keys()])}::text[])`,
              eq(financeDossiers.status, 'booked'),
            ),
          );

  const ownIbans = new Map((ownAccountsMap.get(admin.id) ?? []).map((a) => [a.id, a.iban]));
  const payrollPartByAccountId = new Map<string, PayrollPart>();
  for (const part of ALL_PAYROLL_PARTS) {
    const acc = resolvePayrollLiabilityAccount(part, chart, to);
    if (acc) payrollPartByAccountId.set(acc.id, part);
  }

  const byEntry = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byEntry.get(r.entryId) ?? [];
    list.push(r);
    byEntry.set(r.entryId, list);
  }

  const items: AccountantReportItem[] = [];
  // Who else is known to hold a cost answer's IBAN, read once when the first one is checked (as the double check reads it).
  let holders: IbanHolders | undefined;

  for (const [entryId, entryRows] of byEntry) {
    const first = entryRows[0];
    const bankRow = entryRows.find((r) => r.bankLineId !== null && r.blId !== null);
    if (!first || !bankRow) continue;

    const counterLines = entryRows.filter((r) => r.bankLineId === null);
    const uneditedV1 = first.postingVersion === 1 && !first.proposalEdited;
    const origin = (first.proposalOrigin as DraftOrigin | null) ?? null;
    const useOrigin = uneditedV1 && (origin?.kind === 'answer' || origin?.kind === 'own_transfer');
    const maskedRef = maskPaymentReference(
      extractTaxPaymentReference({
        description: bankRow.blDescription ?? '',
        endToEndId: bankRow.blEndToEndId,
      }),
    );

    let checkDocFitAnswer: DraftAnswer | null = null;
    let checkDocFitBankFee = false;

    if (uneditedV1 && origin?.kind === 'bank_fee') {
      checkDocFitBankFee = true;
    }

    if (useOrigin && origin?.kind === 'answer') {
      const mainCounter = counterLines[0];
      if (!mainCounter) continue;
      switch (origin.answer) {
        case 'vat':
          items.push({
            kind: 'tax_answer',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: mainCounter.accountCode,
            accountName: mainCounter.accountName,
            tax: 'vat',
            vatPeriod: origin.vatPeriod ?? null,
            fiscalYear: null,
            debit: mainCounter.debit,
            credit: mainCounter.credit,
            maskedReference: maskedRef,
            description: first.entryDescription,
          });
          break;
        case 'vpb':
          items.push({
            kind: 'tax_answer',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: mainCounter.accountCode,
            accountName: mainCounter.accountName,
            tax: 'vpb',
            vatPeriod: null,
            fiscalYear: origin.fiscalYear ?? null,
            debit: mainCounter.debit,
            credit: mainCounter.credit,
            maskedReference: maskedRef,
            description: first.entryDescription,
          });
          break;
        case 'payroll':
          if (origin.payroll) {
            const payrollCounter = counterLines.find((l) => l.accountRole !== 'rounding') ?? mainCounter;
            items.push({
              kind: 'payroll_answer',
              entryId,
              entryNumber: first.entryNumber,
              entryDate: first.entryDate,
              bankLineId: bankRow.bankLineId,
              accountCode: payrollCounter.accountCode,
              accountName: payrollCounter.accountName,
              part: origin.payroll.part,
              period: origin.payroll.period,
              debit: payrollCounter.debit,
              credit: payrollCounter.credit,
              maskedReference: maskedRef,
              description: first.entryDescription,
            });
          }
          break;
        case 'current_account':
          checkDocFitAnswer = 'current_account';
          items.push({
            kind: 'current_account',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: mainCounter.accountCode,
            accountName: mainCounter.accountName,
            debit: mainCounter.debit,
            credit: mainCounter.credit,
            counterpartyName: bankRow.blCounterpartyName,
            description: first.entryDescription,
          });
          break;
        case 'money_to_you':
        case 'money_from_you':
          checkDocFitAnswer = origin.answer;
          items.push({
            kind: 'private_movement',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: mainCounter.accountCode,
            accountName: mainCounter.accountName,
            direction: origin.answer === 'money_to_you' ? 'to_you' : 'from_you',
            debit: mainCounter.debit,
            credit: mainCounter.credit,
            description: first.entryDescription,
          });
          break;
        case 'for_accountant':
        case 'decide_later':
          checkDocFitAnswer = origin.answer;
          // Open suspense itself is already listed by `suspense_open` above.
          break;
        case 'receipt_lost':
        case 'no_receipt_kind':
          // Listed as `cost_answer` with the double check's items; here only a document booked after it is looked for.
          checkDocFitAnswer = origin.answer;
          break;
        case 'supplier_refund':
          // Listed as `cost_answer` with the double check's items: the credit note's VAT is for the accountant to check.
          break;
        case 'own_transfer':
          // Handled by `transit_unpaired` when unpaired >5d.
          break;
      }
    } else if (!useOrigin) {
      // Classify each non-bank line by its account's role (or template 1760/1770 for payroll).
      for (const cl of counterLines) {
        if (cl.accountRole === 'vat_settlement') {
          items.push({
            kind: 'tax_answer',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: cl.accountCode,
            accountName: cl.accountName,
            tax: 'vat',
            vatPeriod: origin?.kind === 'answer' ? (origin.vatPeriod ?? null) : null,
            fiscalYear: null,
            debit: cl.debit,
            credit: cl.credit,
            maskedReference: maskedRef,
            description: first.entryDescription,
          });
        } else if (cl.accountRole === 'vpb_payable') {
          items.push({
            kind: 'tax_answer',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: cl.accountCode,
            accountName: cl.accountName,
            tax: 'vpb',
            vatPeriod: null,
            fiscalYear: origin?.kind === 'answer' ? (origin.fiscalYear ?? null) : null,
            debit: cl.debit,
            credit: cl.credit,
            maskedReference: maskedRef,
            description: first.entryDescription,
          });
        } else if (cl.accountRole === 'private_withdrawals' || cl.accountRole === 'private_deposits') {
          const dir: 'to_you' | 'from_you' = cl.debit > cl.credit ? 'to_you' : 'from_you';
          checkDocFitAnswer = dir === 'to_you' ? 'money_to_you' : 'money_from_you';
          items.push({
            kind: 'private_movement',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: cl.accountCode,
            accountName: cl.accountName,
            direction: dir,
            debit: cl.debit,
            credit: cl.credit,
            description: first.entryDescription,
          });
        } else if (
          cl.accountRole === 'current_account' ||
          (admin.formKind === 'eenmanszaak' &&
            admin.chartTemplate === 'nl_small_business' &&
            cl.accountCode === '0700' &&
            cl.accountRole === null)
        ) {
          checkDocFitAnswer = 'current_account';
          items.push({
            kind: 'current_account',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: cl.accountCode,
            accountName: cl.accountName,
            debit: cl.debit,
            credit: cl.credit,
            counterpartyName: bankRow.blCounterpartyName,
            description: first.entryDescription,
          });
        } else if (payrollPartByAccountId.has(cl.accountId)) {
          const part = payrollPartByAccountId.get(cl.accountId) as PayrollPart;
          items.push({
            kind: 'payroll_answer',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.bankLineId,
            accountCode: cl.accountCode,
            accountName: cl.accountName,
            part,
            period: origin?.kind === 'answer' && origin.payroll?.part === part ? origin.payroll.period : null,
            debit: cl.debit,
            credit: cl.credit,
            maskedReference: maskedRef,
            description: first.entryDescription,
          });
        } else if (cl.accountRole === 'suspense') {
          checkDocFitAnswer = admin.officialFiler === 'accountant' ? 'for_accountant' : 'decide_later';
        } else if (cl.accountRole === 'bank_costs') {
          checkDocFitBankFee = true;
        }
      }
    }

    // Check whether a posted answer (`for_accountant`, `decide_later`, `money_*`, `current_account`) or `bank_fee`
    // now fits a booked document whose item is open in the line's direction by at least the document's total.
    if (
      (checkDocFitBankFee || (checkDocFitAnswer && DOC_FIT_ELIGIBLE_ANSWERS.has(checkDocFitAnswer))) &&
      bookedOpenDossiers.length > 0 &&
      bankRow.blBookingDate &&
      bankRow.blAmount !== null &&
      bankRow.blCurrency
    ) {
      const lineInput = {
        id: bankRow.blId as string,
        administrationId: admin.id,
        bankAccountId: bankRow.blBankAccountId as string,
        bookingDate: bankRow.blBookingDate,
        amount: bankRow.blAmount,
        currency: bankRow.blCurrency,
        counterpartyName: bankRow.blCounterpartyName,
        counterpartyIban: bankRow.blCounterpartyIban,
        description: bankRow.blDescription ?? '',
        endToEndId: bankRow.blEndToEndId,
      };
      const costAnswer = isCostAnswer(checkDocFitAnswer);
      if (costAnswer && !holders) {
        holders = await ibanHoldersOf(
          db,
          rows.flatMap((r) => {
            const o = r.proposalOrigin as DraftOrigin | null;
            return r.blId !== null && o?.kind === 'answer' && isCostAnswer(o.answer)
              ? [{ burrowId: admin.burrowId, counterpartyIban: r.blCounterpartyIban }]
              : [];
          }),
        );
      }
      for (const d of bookedOpenDossiers) {
        const oi = openByDossier.get(d.id);
        if (!oi) continue;
        const gross = d.fields.totalGross ?? d.fields.amountDue ?? Math.abs(oi.original);
        const settles = oi.side === 'receivable' ? lineInput.amount : -lineInput.amount;
        if (settles === 0 || Math.sign(settles) !== Math.sign(oi.open)) continue;
        if (Math.abs(oi.open) < Math.abs(gross)) continue;
        // A document of the cost's party with its amount in the check's window is the double check's: held, answered,
        // or on `possibly_same_purchase`.
        if (costAnswer) {
          const doc = pairDocumentOf(d);
          if (doc && purchasePairOf(pairLineFacts(lineInput, holders), doc.facts) === 'party') continue;
        }
        const fits = documentFitsBankLine(
          lineInput,
          {
            id: d.id,
            administrationId: d.adminId,
            kind: d.kind as
              | 'purchase_invoice'
              | 'sales_invoice'
              | 'purchase_credit_note'
              | 'sales_credit_note'
              | 'receipt'
              | 'other',
            status: 'booked',
            setAside: d.setAsideAt !== null,
            invoiceNumber: d.fields.invoiceNumber ?? oi.invoiceNumber ?? null,
            counterpartyName:
              d.cpName ?? oi.counterpartyName ?? d.fields.supplier?.name ?? d.fields.buyer?.name ?? null,
            counterpartyIbans: [
              ...(d.cpIbans ?? []),
              ...(oi.counterpartyIbans ?? []),
              ...(d.fields.supplier?.iban ? [d.fields.supplier.iban] : []),
              ...(d.fields.buyer?.iban ? [d.fields.buyer.iban] : []),
            ],
            totalGross: gross,
            currency: d.fields.currency ?? oi.currency,
            issueDate: d.fields.issueDate ?? oi.documentDate ?? oi.entryDate,
            paymentReference: d.fields.paymentReference ?? oi.paymentReference ?? null,
            createdAt: d.createdAt.toISOString(),
          },
          { ownIbans, allowBooked: true },
        );
        if (fits) {
          items.push({
            kind: 'answer_fits_document',
            entryId,
            entryNumber: first.entryNumber,
            entryDate: first.entryDate,
            bankLineId: bankRow.blId as string,
            amount: lineInput.amount,
            counterpartyName: bankRow.blCounterpartyName,
            description: first.entryDescription,
            // An app below the double check's minor doesn't know the cost answers' names.
            answer: costAnswer && !readsFinanceRematch(protocolMinor) ? null : checkDocFitAnswer,
            isBankFee: checkDocFitBankFee,
            dossierId: d.id,
            invoiceNumber: d.fields.invoiceNumber ?? oi.invoiceNumber ?? null,
            documentDate: d.fields.issueDate ?? oi.documentDate ?? null,
            itemRef: oi.itemRef,
          });
          break;
        }
      }
    }
  }

  return items;
}
