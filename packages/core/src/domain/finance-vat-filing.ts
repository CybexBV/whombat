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
  /** Not one of the business's own VAT periods. */
  'not_vat_period',
  /** The period ends before the business's first day. */
  'before_start',
  /** The period hasn't ended yet. */
  'not_ended',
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
  }),
  /** Documents dated in the period that aren't booked yet. */
  z.object({ kind: z.literal('documents'), count: z.number().int().min(1) }),
  /** Lines the return can't place yet. */
  z.object({ kind: z.literal('review'), count: z.number().int().min(1) }),
  /** The settlement needs an account with this role. */
  z.object({ kind: z.literal('role'), role: AccountRole }),
]);
export type VatFilingBlock = z.infer<typeof VatFilingBlock>;

/** One line of a settlement, drafted or as it would be drafted. */
export const VatSettlementPreviewLine = z.object({
  accountCode: AccountCode,
  accountName: Name.nullable(),
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  part: z.enum(['vat', 'settlement', 'rounding', 'difference']),
});
export type VatSettlementPreviewLine = z.infer<typeof VatSettlementPreviewLine>;

/** A purchase document dated in a period that arrived after it ended, for the accountant to place. */
export const VatLateDocument = z.object({
  dossierId: FinanceDossierId,
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  /** The invoice's own date. */
  issueDate: FinanceDate,
  /** The day it first reached Whombat (upload or mail), in the box's time zone. */
  arrivedOn: FinanceDate,
  status: DossierStatus,
  /** The day it is booked on; null while it isn't. */
  entryDate: FinanceDate.nullable(),
});
export type VatLateDocument = z.infer<typeof VatLateDocument>;

/** A filed return whose figures changed since: what the tax office's rule asks. */
export const VatFilingCorrection = z.object({
  /** 5g in whole euros as filed (as Whombat computed it then) and as the books give it now, in cents. */
  filedFiveG: MinorAmount,
  liveFiveG: MinorAmount,
  /** `liveFiveG - filedFiveG`: positive is VAT paid too little, negative too much. */
  difference: MinorAmount,
  /** The day the first change after the cut-off was booked. */
  foundOn: FinanceDate,
  /** `next_return` up to €1,000; `suppletie` above it; `too_late` past five years. */
  rule: z.enum(['next_return', 'suppletie', 'too_late']),
  /** For a suppletie: eight weeks after `foundOn`. */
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
  /** The settlement drafted when filed: `none` when nothing was needed. */
  settlement: z.object({
    state: z.enum(['none', 'draft', 'posted', 'rejected']),
    proposalId: FinanceProposalId.nullable(),
    entryId: FinanceEntryId.nullable(),
    entryDate: FinanceDate.nullable(),
    lines: z.array(VatSettlementPreviewLine).max(10),
  }),
  /** Paid (or received back) on `vat_settlement` for this period through the tax answers, net, in the 5g's sign. */
  paid: MinorAmount,
  /** `nothing` when 5g is zero or unknown; `open`, `part` or `paid` by what the bank lines cover. */
  payment: z.enum(['nothing', 'open', 'part', 'paid']),
  /** The settlement is booked (or wasn't needed) and the payment covers the filed 5g. */
  settled: z.boolean(),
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
  /** Boxes with lines that Whombat works out only in part: the owner checks them. */
  checkYourself: z.array(VatRubric).max(20),
  /** “For your accountant” items dated in the period. */
  accountantItems: z.number().int().min(0),
  /** Balance on the VAT accounts from before the first period filed in Whombat, for the accountant to settle. */
  openingBalance: z
    .object({ asOf: FinanceDate, balance: MinorAmount, accountCodes: z.array(AccountCode).min(1).max(20) })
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
  /** For a filed return whose 5g changed since. */
  correction: VatFilingCorrection.nullable(),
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
  /** The years offered: this one, the one before and the one after. */
  years: z.array(z.object({ from: FinanceDate, to: FinanceDate })).max(5),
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
