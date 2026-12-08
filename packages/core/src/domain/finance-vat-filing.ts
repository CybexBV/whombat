/**
 * A VAT return marked *Filed* (session minor `FINANCE_VAT_FILED_MINOR`; Whombat finance.md, “VAT return: filed,
 * settled, paid”). Whombat files nothing: *Filed* records that the owner or the accountant filed the return, freezes
 * its figures and the journal's cut-off, and drafts the settlement the owner approves. Kept in a file of its own so
 * `domain/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  AccountCode,
  AccountRole,
  DossierStatus,
  FinanceAdministrationId,
  FinanceBankAccountId,
  FinanceDate,
  FinanceDossierId,
  FinanceEntryId,
  FinanceProposalId,
  MinorAmount,
  NonNegativeAmount,
  PeriodKey,
  VatRubric,
  VatRubricRow,
} from './finance.js';
import { FinancePeriodReadiness } from './finance-money-picture.js';
import { FinanceTaxAssessmentKind } from './finance-set-aside.js';

const Name = z.string().trim().min(1).max(200);
const Text = (max: number) => z.string().max(max);
/** An amount on the return as filed: whole euros, in cents. */
const WholeEuros = MinorAmount.refine((n) => n % 100 === 0, 'whole euros');

/** Who filed the return: the owner themselves, or their accountant. */
export const VatFiledBy = z.enum(['owner', 'accountant']);
export type VatFiledBy = z.infer<typeof VatFiledBy>;

/**
 * The boxes Whombat doesn't work out, typed in from the return as filed: 3c the turnover, 5d, 5e and 5f the VAT. The
 * filed 5g already holds them; they are kept so the frozen return reads as filed.
 */
export const VatManualRubric = z.enum(['3c', '5d', '5e', '5f']);
export type VatManualRubric = z.infer<typeof VatManualRubric>;

export const VatManualFigure = z.object({ rubric: VatManualRubric, amount: WholeEuros });
export type VatManualFigure = z.infer<typeof VatManualFigure>;

/** Why a period can't be marked *Filed* in Whombat. */
export const VatFilingUnavailable = z.enum([
  /** The cash scheme (kasstelsel): the return counts payments, which the books' VAT accounts don't show. */
  'cash_scheme',
  /** Books not kept in euros. */
  'not_eur',
  /** A fiscal unity files one return for all its members. */
  'unity',
  /** No regular return for this period (KOR or exempt, or the VAT filing isn't confirmed yet). */
  'no_regular_return',
  /** Not a period of the VAT cadence the business had then. */
  'not_vat_period',
  /** The period ends before the business's first day. */
  'before_start',
  /** The period hasn't ended yet. */
  'not_ended',
  /** A return marked filed for a period of another cadence already holds some of its days. */
  'overlaps',
  /**
   * A return of another period that holds some of its days was marked not filed after all while its settlement stays
   * in the books: that settlement is reversed first, so the same days are never settled twice.
   */
  'settled_undone',
]);
export type VatFilingUnavailable = z.infer<typeof VatFilingUnavailable>;

/** What stands in the way of *Filed*: the return isn't whole until each is resolved. */
export const VatFilingBlock = z.discriminatedUnion('kind', [
  z.object({
    /**
     * Days of the period one bank account's statements leave unknown: strictly between `after` and `before` (null for
     * the period's own edge).
     */
    kind: z.literal('statements'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: Text(80),
    gap: z.enum(['no_statements', 'before', 'between', 'after']),
    after: FinanceDate.nullable(),
    before: FinanceDate.nullable(),
    /**
     * No statement runs to the period's end (none at all, or they start only after it): the owner can import one or
     * confirm the account had no movement, which is kept with the filing up to the last day a statement covered in the
     * period, or the period's own last day.
     */
    confirmable: z.boolean(),
    /**
     * A statement file of this account for some of these days is still being imported, or its import stopped: its
     * lines may not all be in, so its days don't count as covered and the owner can't confirm them as quiet.
     */
    incompleteImport: z.boolean().optional(),
  }),
  /**
   * Documents not booked yet whose booking day falls in the period: by their invoice date, a late purchase by the day
   * it arrived, one without an invoice date by its arrival, and one whose arrival the owner still gives in its range.
   */
  z.object({ kind: z.literal('documents'), count: z.number().int().min(1) }),
  /** Lines the return can't place yet. */
  z.object({ kind: z.literal('review'), count: z.number().int().min(1) }),
  /** The settlement needs an account with this role. */
  z.object({ kind: z.literal('role'), role: AccountRole }),
]);
export type VatFilingBlock = z.infer<typeof VatFilingBlock>;

/** One VAT account's balance. */
export const VatAccountBalance = z.object({ accountCode: AccountCode, balance: MinorAmount });
export type VatAccountBalance = z.infer<typeof VatAccountBalance>;

/** One line of a settlement, drafted or as it would be drafted. */
export const VatSettlementPreviewLine = z.object({
  accountCode: AccountCode,
  accountName: Name.nullable(),
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  part: z.enum(['vat', 'settlement', 'rounding', 'difference']),
});
export type VatSettlementPreviewLine = z.infer<typeof VatSettlementPreviewLine>;

/**
 * A purchase document dated in a period that arrived after it ended, or whose arrival the owner is still asked for:
 * its invoice date, the day it arrived and the day it is booked on, for the accountant to check.
 */
export const VatLateDocument = z.object({
  dossierId: FinanceDossierId,
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  /** The invoice's own date. */
  issueDate: FinanceDate,
  /** The day it arrived (the owner's, the mail's), or while the owner is still asked, the day Whombat stored it. */
  arrivedOn: FinanceDate,
  /** The owner is still asked which day it arrived. */
  asked: z.boolean(),
  /** Arrived in a later fiscal year: it stays in its own on its invoice date, and the accountant places its VAT. */
  nextYear: z.boolean().optional(),
  status: DossierStatus,
  /** The day it is booked on, or would be (its draft's day, or the rule's); null while the owner is still asked. */
  entryDate: FinanceDate.nullable(),
});
export type VatLateDocument = z.infer<typeof VatLateDocument>;

/** A filed return whose figures changed since: what the tax office's rule asks. */
export const VatFilingCorrection = z.object({
  /** 5g in whole euros as filed (as Whombat computed it then) and as the books give it now, in cents. */
  filedFiveG: MinorAmount,
  liveFiveG: MinorAmount,
  /**
   * `liveFiveG - filedFiveG`, less what later returns marked filed took in of it (rounded to whole euros): positive is
   * VAT paid too little, negative too much.
   */
  difference: MinorAmount,
  /** The day the first booking after filing that changed its figures was made; null when no booking explains it. */
  foundOn: FinanceDate.nullable(),
  /** `next_return` up to €1,000; `suppletie` above it; `too_late` past five years. */
  rule: z.enum(['next_return', 'suppletie', 'too_late']),
  /** For a suppletie: eight weeks after `foundOn` (null when that day isn't known). */
  deadline: FinanceDate.nullable(),
  /** The last day the period can be corrected. */
  lastDay: FinanceDate,
});
export type VatFilingCorrection = z.infer<typeof VatFilingCorrection>;

/** A return marked *Filed*, its figures as frozen then and how far settling and paying it got. */
export const VatFilingRecord = z.object({
  filedOn: FinanceDate,
  filedBy: VatFiledBy,
  /** 5g as filed, in whole-euro cents; null when the return was marked filed without one (nothing is drafted). */
  fiveG: WholeEuros.nullable(),
  /** 5g as Whombat computed it when filed, in whole-euro cents. */
  computedFiveG: MinorAmount.nullable(),
  manual: z.array(VatManualFigure).max(4),
  /** The return's boxes as they stood when filed. */
  rubrics: z.array(VatRubricRow).max(30),
  /** The journal's cut-off: the last entry number the frozen figures include. */
  cutoffEntryNumber: z.number().int().min(0),
  recordedAt: z.string(),
  /**
   * The settlement drafted when filed: `none` when nothing was needed, `rejected` when the owner rejected the draft,
   * `reversed` when it was posted and reversed since.
   */
  settlement: z.object({
    state: z.enum(['none', 'draft', 'posted', 'rejected', 'reversed']),
    proposalId: FinanceProposalId.nullable(),
    entryId: FinanceEntryId.nullable(),
    entryDate: FinanceDate.nullable(),
    lines: z.array(VatSettlementPreviewLine).max(10),
  }),
  /** Paid (or received back) on `vat_settlement` for this period through the tax answers, net, in the 5g's sign. */
  paid: MinorAmount,
  /** `unknown` without a 5g; `nothing` when it is zero; `open`, `part` or `paid` by what the bank lines cover. */
  payment: z.enum(['unknown', 'nothing', 'open', 'part', 'paid']),
  /** The books have the period's VAT settled (as they stand now, reversals counted) and the payment covers the 5g. */
  settled: z.boolean(),
  /** Bank accounts the owner confirmed had no movement up to the period's end when marking it filed. */
  quietAccounts: z
    .array(
      z.object({
        bankAccountId: FinanceBankAccountId,
        bankAccountName: Text(80),
        /** The last day a statement covered, or null without any. */
        lastDay: FinanceDate.nullable(),
      }),
    )
    .max(20),
});
export type VatFilingRecord = z.infer<typeof VatFilingRecord>;

/** `finance.vatFiling`: what *Filed* needs for one period, or how the filed return stands. */
export const FinanceVatFilingView = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  from: FinanceDate,
  to: FinanceDate,
  unavailable: VatFilingUnavailable.nullable(),
  blocks: z.array(VatFilingBlock).max(60),
  /** 5g as the books give it now, in cents and in whole euros (in cents); null when the return has none. */
  fiveG: MinorAmount.nullable(),
  fiveGWhole: MinorAmount.nullable(),
  /** The accountant's 5g for the period, when imported or typed in. */
  reference5g: MinorAmount.nullable(),
  /** Sent back with *Filed*: refused when the books changed since this was read. */
  figuresKey: z.string().min(1).max(128),
  /** Boxes Whombat works out only in part, with lines or without: the owner checks them. */
  checkYourself: z.array(VatRubric).max(20),
  /** “For your accountant” items dated in the period. */
  accountantItems: z.number().int().min(0),
  /**
   * Balance on the VAT accounts from before the first period filed in Whombat, for the accountant to settle: shown
   * whenever any of them holds one, with each account's own balance (they can cancel out in the total).
   */
  openingBalance: z
    .object({
      asOf: FinanceDate,
      balance: MinorAmount,
      accountCodes: z.array(AccountCode).min(1).max(20),
      accounts: z.array(VatAccountBalance).min(1).max(20),
    })
    .nullable(),
  /** Settlements booked by hand that already moved this period's VAT: *Filed* settles only the rest. */
  handSettlements: z
    .array(
      z.object({ entryId: FinanceEntryId, entryNumber: z.number().int().min(1), entryDate: FinanceDate }),
    )
    .max(50),
  /** The day the settlement is booked on. */
  settlementDay: FinanceDate,
  /** What *Filed* drafts at the computed 5g. */
  preview: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('nothing') }),
    z.object({ kind: z.literal('missing'), role: AccountRole }),
    z.object({
      kind: z.literal('lines'),
      lines: z.array(VatSettlementPreviewLine).max(10),
      rounding: MinorAmount,
      difference: MinorAmount,
    }),
  ]),
  /** Purchase documents dated in the period that arrived after it. */
  lateDocuments: z.array(VatLateDocument).max(200),
  /** The live filing, or null. */
  filing: VatFilingRecord.nullable(),
  /**
   * The business's VAT periods, newest first: each by the cadence its days had (so a quarter stays one after a switch
   * to months) and every period with a return marked filed, for the period pickers.
   */
  periods: z.array(PeriodKey).max(240),
  /** For a filed return whose 5g changed since. */
  correction: VatFilingCorrection.nullable(),
  /** Short accountant-readiness checklist for this period (omitted below FINANCE_MONEY_PICTURE_MINOR). */
  readiness: FinancePeriodReadiness.optional(),
  /**
   * For a return not marked filed yet: the corrections of earlier returns marked filed (up to €1,000 net, in cents)
   * that no other return took in yet, which this one may take in. `foundOn` is the day the change was found: one found
   * after the day the return was filed can't be in it.
   */
  eligibleCorrections: z
    .array(z.object({ period: PeriodKey, vat: MinorAmount, foundOn: FinanceDate.nullable() }))
    .max(40)
    .optional(),
});
export type FinanceVatFilingView = z.infer<typeof FinanceVatFilingView>;

/** `finance.vatFile`: mark the period's return as filed. */
export const FinanceVatFileBody = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  filedOn: FinanceDate,
  filedBy: VatFiledBy,
  fiveG: WholeEuros.nullable(),
  manual: z
    .array(VatManualFigure)
    .max(4)
    .refine((m) => new Set(m.map((f) => f.rubric)).size === m.length, 'one figure per box'),
  figuresKey: z.string().min(1).max(128),
  /** Bank accounts whose missing statements the owner confirms as no movement up to the period's end. */
  quietAccounts: z.array(FinanceBankAccountId).max(20).optional(),
  /**
   * The periods of `eligibleCorrections` the owner says went into this return. Left out (older apps), every eligible
   * correction found by the day it was filed counts as taken in.
   */
  includedCorrectionPeriods: z.array(PeriodKey).max(40).optional(),
});
export type FinanceVatFileBody = z.infer<typeof FinanceVatFileBody>;

export const FinanceVatFileResult = z.object({
  /** The settlement drafted for the owner's approval; null when nothing was needed. */
  settlementProposalId: FinanceProposalId.nullable(),
});
export type FinanceVatFileResult = z.infer<typeof FinanceVatFileResult>;

/** `finance.vatFilingUndo`: take *Filed* back (a settlement still in draft goes with it). */
export const FinanceVatFilingUndoBody = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
});
export type FinanceVatFilingUndoBody = z.infer<typeof FinanceVatFilingUndoBody>;

export const FinanceVatFilingQuery = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
});
export type FinanceVatFilingQuery = z.infer<typeof FinanceVatFilingQuery>;

// ---------------------------------------------------------------------------------------------------------------
// Provisional assessments for *Set aside*
// ---------------------------------------------------------------------------------------------------------------

export const FinanceTaxAssessment = z.object({
  kind: FinanceTaxAssessmentKind,
  /** The year it is for: a fiscal year for corporate tax, a calendar year for income tax. */
  from: FinanceDate,
  to: FinanceDate,
  amount: NonNegativeAmount,
  /** Paid on it: the books' corporate-tax answers for that year, or what the owner entered for income tax. */
  paid: MinorAmount,
  /** True when `paid` comes from the books. */
  paidFromBooks: z.boolean(),
});
export type FinanceTaxAssessment = z.infer<typeof FinanceTaxAssessment>;

export const FinanceTaxAssessments = z.object({
  administrationId: FinanceAdministrationId,
  /** The kind this business can enter: corporate tax for a BV, income tax for an eenmanszaak; null for neither. */
  kind: FinanceTaxAssessmentKind.nullable(),
  /** The years offered: this one, the one before and the one after, and every year with a saved assessment. */
  years: z.array(z.object({ from: FinanceDate, to: FinanceDate })).max(45),
  items: z.array(FinanceTaxAssessment).max(40),
});
export type FinanceTaxAssessments = z.infer<typeof FinanceTaxAssessments>;

export const FinanceTaxAssessmentsQuery = z.object({ administrationId: FinanceAdministrationId });
export type FinanceTaxAssessmentsQuery = z.infer<typeof FinanceTaxAssessmentsQuery>;

/** `finance.taxAssessmentSet`: enter, change or (with `amount` null) remove one year's provisional assessment. */
export const FinanceTaxAssessmentSetBody = z.object({
  administrationId: FinanceAdministrationId,
  kind: FinanceTaxAssessmentKind,
  from: FinanceDate,
  to: FinanceDate,
  amount: NonNegativeAmount.nullable(),
  /** For income tax only: what the owner paid on it so far. */
  paid: NonNegativeAmount.optional(),
});
export type FinanceTaxAssessmentSetBody = z.infer<typeof FinanceTaxAssessmentSetBody>;

// ---------------------------------------------------------------------------------------------------------------
// The day a purchase document arrived
// ---------------------------------------------------------------------------------------------------------------

export const FinanceDossierArrivalQuery = z.object({ dossierId: FinanceDossierId });
export type FinanceDossierArrivalQuery = z.infer<typeof FinanceDossierArrivalQuery>;

/**
 * `finance.dossierArrival`: the day a purchase document reached the business, which decides the VAT return its input
 * VAT goes in. `ask` when Whombat stored it only after its invoice's period ended and nothing says when it came in: the
 * document's page asks the owner. `looking_up` (from FINANCE_ARRIVAL_LOOKUP_MINOR; `unknown` below it) while Finance
 * still looks up in the mailbox when a mail it came in was received: nobody is asked meanwhile.
 */
export const FinanceDossierArrival = z.object({
  dossierId: FinanceDossierId,
  /** False for a document whose arrival doesn't decide its booking day (a sale, one not for a business). */
  applies: z.boolean(),
  state: z.enum(['on_time', 'late', 'ask', 'unknown', 'looking_up']),
  /** The arrival day as known (the mail's day, the owner's), or null while asked. */
  arrivedOn: FinanceDate.nullable(),
  /**
   * When the owner is asked, a day that says when they had it (an upload's, the day known), offered filled in; null
   * when nothing does, such as a mail whose own date the mailbox couldn't give (from FINANCE_ARRIVAL_LOOKUP_MINOR; below
   * it the day Whombat stored it).
   */
  suggested: FinanceDate.nullable(),
  /** Whether the day is the owner's own answer (they can change it while the document isn't booked). */
  byOwner: z.boolean(),
  /** The last day of the VAT period its invoice date falls in, when it has one. */
  periodEnd: FinanceDate.nullable(),
  /** The day it is (or would be) booked on, when known. */
  bookingDay: FinanceDate.nullable(),
});
export type FinanceDossierArrival = z.infer<typeof FinanceDossierArrival>;

/** `finance.dossierArrivalSet`: the owner says on which day a purchase document arrived. */
export const FinanceDossierArrivalSetBody = z.object({
  dossierId: FinanceDossierId,
  arrivedOn: FinanceDate,
});
export type FinanceDossierArrivalSetBody = z.infer<typeof FinanceDossierArrivalSetBody>;
