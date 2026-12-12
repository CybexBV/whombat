/**
 * Finance's rows as the apps see them (`@whombat/core` `domain/finance.ts`): one converter per object, and loaders
 * for the objects that are built from several tables (an entry with its lines). Reads only.
 */
import {
  type AccountRole,
  DEFAULT_FINANCE_AI_READING,
  type DraftLookReason,
  type DraftLookReasonCode,
  type DraftOrigin,
  type DraftReadyNote,
  type FinanceAccount,
  type FinanceAdministration,
  type FinanceBankAccount,
  type FinanceEntry,
  type FinanceLine,
  type FinancePeriod,
  type FinanceProposal,
  type FinanceSureAnswer,
  type FormKind,
  type ProposalItemInfo,
  type ProposalProblem,
  type RoutingRule,
  type VatFiling,
  type VatPeriod,
  type VatSchemePeriod,
} from '@whombat/core';
import { isCostAnswer, korReasonBlocksBook, vatFilingFromSchemes } from '@whombat/core/finance';
import {
  FINANCE_ADDRESS_MATCH_MINOR,
  FINANCE_AI_READING_MINOR,
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_ANSWERS_MINOR,
  FINANCE_ARRIVAL_LOOKUP_MINOR,
  FINANCE_BUSINESS_STOP_MINOR,
  FINANCE_COST_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_DOCUMENT_STANDING_MINOR,
  FINANCE_ECB_RATES_MINOR,
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FOCUSED_REVIEW_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_INVOICE_GROUPS_MINOR,
  FINANCE_MONEY_PICTURE_MINOR,
  FINANCE_NAME_MATCH_MINOR,
  FINANCE_NO_DRAFT_REASON_MINOR,
  FINANCE_NUMBERLESS_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_PAYMENT_PAIRS_MINOR,
  FINANCE_PAYMENT_RULES_MINOR,
  FINANCE_PAYROLL_TAX_SURE_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_REMATCH_MINOR,
  FINANCE_SALARY_TRANSFER_SURE_MINOR,
  FINANCE_SAME_WAY_MINOR,
  FINANCE_SETUP_LATER_MINOR,
  FINANCE_SUPPLIER_CHOICE_MINOR,
  FINANCE_SUPPLIER_HINT_MINOR,
  FINANCE_SURE_PAIRS_MINOR,
  FINANCE_SURE_TAXES_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  FINANCE_VAT_FILED_MINOR,
  FINANCE_VAT_SCHEME_MINOR,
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

/** Whether a session at `minor` reads a business's `matchByAddress`. */
export const readsAddressMatch = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ADDRESS_MATCH_MINOR;

/** The routing rules added after Finance's first minor, each with the minor apps know it from. */
const RULE_SINCE: Partial<Record<RoutingRule, number>> = {
  buyer_address: FINANCE_ADDRESS_MATCH_MINOR,
  buyer_legal_name: FINANCE_NAME_MATCH_MINOR,
};

/** A routing as a session at `minor` reads it: a rule it doesn't know is sent as none (the decision stays). */
export function routingFor<R extends { rule: RoutingRule | null } | null>(
  routing: R,
  minor: number | undefined,
): R {
  const since = routing?.rule ? RULE_SINCE[routing.rule] : undefined;
  if (!routing || minor === undefined || since === undefined || minor >= since) return routing;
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

/** Whether a session at `minor` reads dated VAT schemes, Overview scheme notes and minor-61 VAT look/ready notes. */
export const readsFinanceVatScheme = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_VAT_SCHEME_MINOR;

/** Whether a session at `minor` reads the double check on costs and the cost answers' names (releases A2 and C2). */
export const readsFinanceRematch = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_REMATCH_MINOR;

/** Whether a session at `minor` reads and sends the cost answers *Receipt lost* and *No receipt for this kind*. */
export const readsFinanceCostAnswers = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_COST_ANSWERS_MINOR;

/** Whether a session at `minor` reads opt-in per-business AI reading fields and `'ai'` field evidence. */
export const readsFinanceAiReading = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_AI_READING_MINOR;
/** Whether a session at `minor` reads shared-mail AI consent, waiting counts and *Read waiting documents*. */
export const readsFinanceAiSharedMail = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_AI_SHARED_MAIL_MINOR;
/** Whether a session at `minor` reads a VAT return marked filed, *Set aside*, a payment reference's reading and the VAT accountant items. */
export const readsFinanceVatFiled = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_VAT_FILED_MINOR;
/** Whether a session at `minor` reads ICP listing, EU-KOR / distance-sales settings, Overview threshold notes and `kor_threshold_crossed`. */
export const readsFinanceIcp = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ICP_MINOR;
/** Whether a session at `minor` reads To do's `noDraftReason` on a `ready` dossier without a draft. */
export const readsFinanceNoDraftReason = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_NO_DRAFT_REASON_MINOR;

/** Whether the caller reads To do's payment pairs (`pair`, `paidFrom`) and may book one (`finance.bookPair`). */
export const readsFinancePaymentPairs = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_PAYMENT_PAIRS_MINOR;

/**
 * Whether the caller reads a purchase whose mail's own date Finance still looks up (`looking_up`, To do's
 * `arrival_lookup`) and an arrival question with no day filled in.
 */
export const readsFinanceArrivalLookup = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ARRIVAL_LOOKUP_MINOR;

/**
 * Whether the caller reads one payment in one row of To do: a payment under the item that points to it or the supplier
 * card that stands for its invoice, and a group of “Which business?” in place of its rows.
 */
export const readsFinanceOnePaymentRow = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ONE_PAYMENT_ROW_MINOR;

/** The money-in answers, which an app below `FINANCE_PAYMENT_RULES_MINOR` doesn't know. */
export const isMoneyInAnswer = (answer: string | null | undefined): boolean =>
  answer === 'customer_paid' || answer === 'supplier_refund';

/**
 * Whether the caller reads payment groups, the owner's rules, a waiting payment's hint and the money-in answers.
 */
export const readsFinancePaymentRules = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_PAYMENT_RULES_MINOR;

/**
 * Whether the caller reads the payments Whombat paired with their invoice by itself: in the list and count of what it
 * booked by itself, and a draft's `pairedBy`.
 */
export const readsFinanceSurePairs = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SURE_PAIRS_MINOR;

/**
 * Whether the caller reads the tax payments Whombat booked by itself on their sure answer: in the list and count of
 * what it booked by itself (`sure`), and a draft's `bookedBy`.
 */
export const readsFinanceSureTaxes = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SURE_TAXES_MINOR;

/**
 * Whether the caller reads a bank line's sure answer in To do (`sureAnswer`), the offer after an answer (`sameWay`) and
 * may send the yes (`finance.bankAnswerSame`).
 */
export const readsFinanceSameWay = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SAME_WAY_MINOR;

/**
 * Whether the caller reads payroll tax for the accountant as a bank line's sure answer (`sureAnswer` with
 * `tax: 'payroll_tax'`); an older app reads only dividend tax there, so such a line gets none.
 */
export const readsFinancePayrollTaxSure = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_PAYROLL_TAX_SURE_MINOR;

/**
 * Whether the caller reads a net salary for the accountant (`tax: 'net_salary'`) and an own transfer as a sure answer, in
 * To do and on what Whombat booked by itself.
 */
export const readsFinanceSalaryTransferSure = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SALARY_TRANSFER_SURE_MINOR;

/** A sure answer as a caller's session minor reads it: null for one its contract doesn't know yet. */
export function sureAnswerForMinor(
  sure: FinanceSureAnswer,
  minor: number | undefined,
): FinanceSureAnswer | null {
  if (sure.answer === 'own_transfer' || ('tax' in sure && sure.tax === 'net_salary'))
    return readsFinanceSalaryTransferSure(minor) ? sure : null;
  // An older app reads only dividend tax as the accountant's sure answer.
  if ('tax' in sure && sure.tax === 'payroll_tax') return readsFinancePayrollTaxSure(minor) ? sure : null;
  return sure;
}

/**
 * Whether the caller reads To do's supplier cards (`supplierCards`) and may answer one (`finance.supplierChoice`): only
 * then does To do leave the drafts a card covers out of its list.
 */
export const readsFinanceSupplierChoice = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SUPPLIER_CHOICE_MINOR;

/**
 * Whether the caller reads who a purchase is from when its text doesn't say: evidence from its payment or its mail, and
 * the suggestion on To do and the document's page.
 */
export const readsFinanceSupplierHint = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SUPPLIER_HINT_MINOR;

/**
 * Whether the caller reads Finance's better first guesses and answers in bulk: the newer supplier choices and where a
 * suggestion comes from, the receipts' group and *Business card*, how a receipt was paid, “Which business?” reasons and
 * the count of VAT left as a guess.
 */
export const readsFinanceDocumentGuesses = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_DOCUMENT_GUESSES_MINOR;

/**
 * Whether the caller reads a supplier's invoices asked together (`invoiceGroups`) and answers them with
 * `finance.itemAnswers`: only then does To do leave their rows out while the card shows them.
 */
export const readsFinanceInvoiceGroups = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_INVOICE_GROUPS_MINOR;

/**
 * Whether the caller reads where a document stands: a booked document's `item` on its page and the statements' last day
 * on an item's question (`statementsThrough`).
 */
export const readsFinanceDocumentStanding = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_DOCUMENT_STANDING_MINOR;

/** Whether the caller reads a business's `endedOn` date (stopping a business from a day). */
export const readsFinanceBusinessStop = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_BUSINESS_STOP_MINOR;

export const readsFinanceFocusedReview = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_FOCUSED_REVIEW_MINOR;

/**
 * Whether the caller reads To do's setup list, the next return's line and its period filter, a payment under its
 * invoice (`paymentsHere`) and the overview bank's accounts without statements.
 */
export const readsFinanceTodoSetup = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_TODO_SETUP_MINOR;

/**
 * Whether the caller knows *Later* on To do's setup list: the day a fact put off asks again (`until`) and whether a
 * `statements_stop` fact's period is over (`periodEnded`).
 */
export const readsFinanceSetupLater = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_SETUP_LATER_MINOR;

/** Whether the caller reads foreign-receipt rate suggestions (`suggestedRate`) and grouped pre-start documents (`beforeStart`). */
export const readsFinanceRatesBeforeStart = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_RATES_BEFORE_START_MINOR;

/**
 * Whether the caller reads Finance's money picture, complete-up-to, period readiness, foreign bank balances and rough
 * tax estimate (`payableDueSoon`, `completeUpTo`, `periodReadiness`, `hasEuB2bSales`, `bank.otherCurrencies`,
 * `setAside.estimate`, and `readiness` on `finance.vatFiling`).
 */
export const readsFinanceMoneyPicture = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_MONEY_PICTURE_MINOR;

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

/** Minor-43 reasons that hold a draft's approval, which older apps read as `draft_outdated`. */
const STANDARD_DAY_VAT_LOOK_REASONS: ReadonlySet<DraftLookReasonCode> = new Set([
  'vat_gross_in_returns',
  'vat_credit_note_booking',
]);

const VAT_SCHEME_READY_NOTES: ReadonlySet<DraftReadyNote['code']> = new Set(['incidental_vat_return']);

/**
 * The KOR day's own sale notes a KOR crossing takes the place of: from the crossing sale on KOR ends, so “under KOR,
 * don't charge VAT” no longer holds. A sale before a later crossing (`later`) is still under KOR and keeps them.
 */
function withoutNotesTheCrossingReplaces(reasons: readonly DraftLookReason[]): DraftLookReason[] {
  const crossing = reasons.some((r) => r.code === 'kor_threshold_crossed' && r.crossing !== 'later');
  return crossing
    ? reasons.filter((r) => r.code !== 'vat_sale_in_no_returns' && r.code !== 'vat_no_returns')
    : [...reasons];
}

/** `business_stopped` as `draft_outdated`, once. */
function stoppedAsOutdated(reasons: readonly DraftLookReason[]): DraftLookReason[] {
  if (!reasons.some((r) => r.code === 'business_stopped')) return [...reasons];
  const rest = reasons.filter((r) => r.code !== 'business_stopped' && r.code !== 'draft_outdated');
  return [{ code: 'draft_outdated' }, ...rest];
}

/** Filters `DraftLookReason` items down to what a caller's session minor knows. */
export function filterLookReasonsForMinor(
  given: readonly DraftLookReason[],
  protocolMinor?: number,
): DraftLookReason[] {
  const knowsNumberless = protocolMinor === undefined || protocolMinor >= FINANCE_NUMBERLESS_MINOR;
  const knowsForms = readsFinanceForms(protocolMinor);
  const knowsPaysItem = readsFinancePaysItem(protocolMinor);
  const knowsAnswers = readsFinanceAnswers(protocolMinor);
  const knowsEcb = readsEcbRates(protocolMinor);
  const knowsVatScheme = readsFinanceVatScheme(protocolMinor);
  const knowsIcp = readsFinanceIcp(protocolMinor);
  const knowsReceipts = readsFinanceReceipts(protocolMinor);
  const knowsPairs = readsFinanceRematch(protocolMinor);
  // Older apps know no words for a business that stopped: approval refuses its draft as one that no longer fits.
  const reasons = readsFinanceBusinessStop(protocolMinor) ? given : stoppedAsOutdated(given);
  if (
    knowsPaysItem &&
    knowsNumberless &&
    knowsForms &&
    knowsAnswers &&
    knowsEcb &&
    knowsVatScheme &&
    knowsIcp &&
    knowsReceipts &&
    knowsPairs
  )
    return withoutNotesTheCrossingReplaces(reasons);
  const out: DraftLookReason[] = [];
  let hasVatNoReturns = false;
  let hasDraftOutdated = false;
  for (const r of reasons) {
    // Older apps know no words for a full-amount draft on a standard VAT day, nor for a credit note booked unlike its
    // invoice. Approval refuses both, as a draft that no longer fits: they read it so (making it again settles it).
    if (!knowsVatScheme && STANDARD_DAY_VAT_LOOK_REASONS.has(r.code)) {
      if (!hasDraftOutdated) out.push({ code: 'draft_outdated' });
      hasDraftOutdated = true;
      continue;
    }
    if (r.code === 'draft_outdated') {
      if (!hasDraftOutdated) out.push(r);
      hasDraftOutdated = true;
      continue;
    }
    if (!knowsPaysItem && MINOR_37_LOOK_CODES.has(r.code)) continue;
    if (!knowsNumberless && r.code === 'pending_twin') continue;
    if (!knowsForms && (RELEASE_B_LOOK_REASONS.has(r.code) || VAT_SCHEME_LOOK_REASONS.has(r.code))) continue;
    if (!knowsAnswers && RELEASE_C1_LOOK_REASONS.has(r.code)) continue;
    // Older apps know no words for the KOR's end. A sale held for VAT (untaxed from the crossing on, or after KOR
    // ended) shows as `draft_outdated`, a reason every app knows and refuses to book. Any other crossing reason is left
    // out: the KOR day's own note stays beside it, `vat_sale_in_no_returns` only when the draft charges Dutch VAT.
    if (
      !knowsIcp &&
      (r.code === 'kor_ended_no_vat' || (r.code === 'kor_threshold_crossed' && korReasonBlocksBook(r)))
    ) {
      if (!hasDraftOutdated) out.push({ code: 'draft_outdated' });
      hasDraftOutdated = true;
      continue;
    }
    if (!knowsIcp && r.code === 'kor_threshold_crossed') continue;
    if (!knowsEcb && r.code === 'invoice_not_booked') continue;
    if (!knowsPairs && r.code === 'same_purchase') continue;
    if (!knowsVatScheme && VAT_SCHEME_LOOK_REASONS.has(r.code)) {
      if (!hasVatNoReturns && 'vatScheme' in r) {
        out.push({ code: 'vat_no_returns', vatFiling: r.vatScheme });
        hasVatNoReturns = true;
      }
      continue;
    }
    if (r.code === 'vat_no_returns') hasVatNoReturns = true;
    // What the receipts' own question waits for is unknown below them.
    if (!knowsReceipts && r.code === 'item_not_in_books' && r.waitsFor !== undefined) {
      const { waitsFor: _, ...rest } = r;
      out.push(rest);
      continue;
    }
    out.push(r);
  }
  return out;
}

/**
 * A draft's origin as a caller's session minor reads it: an own-money answer is unknown below receipts, a cost answer
 * (*Receipt lost*, *No receipt for this kind*) below the double check on costs, a pair Whombat booked by itself is the
 * owner's *Pays an invoice* below the sure pairs, and a tax answer it booked by itself is the owner's own answer below
 * the sure taxes.
 */
export function originForMinor(origin: DraftOrigin | null, protocolMinor?: number): DraftOrigin | null {
  if (origin?.kind === 'item_answer' && !readsFinanceReceipts(protocolMinor)) return null;
  if (origin?.kind === 'answer' && isMoneyInAnswer(origin.answer) && !readsFinancePaymentRules(protocolMinor))
    return null;
  if (origin?.kind === 'answer' && isCostAnswer(origin.answer) && !readsFinanceRematch(protocolMinor))
    return null;
  // A pair Whombat booked by itself reads as the owner's *Pays an invoice* in an app that doesn't know it.
  if (origin?.kind === 'pays_item' && origin.pairedBy && !readsFinanceSurePairs(protocolMinor))
    return { kind: 'pays_item' };
  // A tax answer Whombat booked by itself reads as the owner's own answer in an app that doesn't know it.
  if (origin?.kind === 'answer' && origin.bookedBy && !readsFinanceSureTaxes(protocolMinor)) {
    const { bookedBy: _bookedBy, ...own } = origin;
    return own;
  }
  return origin;
}

/** Filters `DraftReadyNote` items down to what a caller's session minor knows. */
export function filterReadyNotesForMinor(
  notes: readonly DraftReadyNote[],
  protocolMinor?: number,
): DraftReadyNote[] {
  if (!readsFinancePaysItem(protocolMinor)) return [];
  const knowsAnswers = readsFinanceAnswers(protocolMinor);
  const knowsEcb = readsEcbRates(protocolMinor);
  const knowsVatScheme = readsFinanceVatScheme(protocolMinor);
  if (knowsAnswers && knowsEcb && knowsVatScheme) return [...notes];
  return notes.filter((n) => {
    if (!knowsAnswers && RELEASE_C1_READY_NOTES.has(n.code)) return false;
    if (!knowsEcb && n.code === 'ecb_rate') return false;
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
    ...(readsFinanceBusinessStop(protocolMinor) ? { endedOn: row.endedOn ?? null } : {}),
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
    ...(readsAddressMatch(protocolMinor) ? { matchByAddress: row.matchByAddress ?? false } : {}),
    ...(readsFinanceVatScheme(protocolMinor) && vatSchemes !== undefined
      ? { vatSchemes: [...vatSchemes] }
      : {}),
    ...(readsFinanceAiReading(protocolMinor)
      ? { aiReading: row.aiReading ?? DEFAULT_FINANCE_AI_READING }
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
    revenueKind: row.revenueKind,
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
