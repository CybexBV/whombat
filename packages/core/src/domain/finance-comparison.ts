/**
 * Whombat Finance's comparison with the accountant's figures for a period (docs/architecture/finance.md): each balance
 * and VAT rubric beside the accountant's, the differences the owner explains, and the imports the figures came from. Kept
 * in its own file so `finance.ts` stays under the file-size cap. Pure.
 */
import { z } from 'zod';
import {
  FinanceAdministrationId,
  FinanceDifferenceId,
  FinanceDocumentId,
  FinanceImportId,
  MinorAmount,
  PeriodKey,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);

export const FinanceDifference = z.object({
  id: FinanceDifferenceId,
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  scope: z.enum(['account', 'vat_rubric']),
  /** The account code or the rubric (`1a`); the turnover beside a rubric's VAT is `1a.base`. */
  key: Text(40),
  ours: MinorAmount,
  theirs: MinorAmount,
  status: z.enum(['open', 'explained']),
  explanation: Text(500).nullable(),
  explainedAt: z.string().nullable(),
});
export type FinanceDifference = z.infer<typeof FinanceDifference>;

export const ComparisonRow = z.object({
  scope: z.enum(['account', 'vat_rubric']),
  /** The account code, or the rubric (`1a`); the turnover beside a rubric's VAT is `1a.base`. */
  key: Text(40),
  /** Which of a VAT rubric's columns the row compares. */
  column: z.enum(['base', 'vat']).optional(),
  name: Text(200).nullable(),
  ours: MinorAmount,
  theirs: MinorAmount.nullable(),
  difference: MinorAmount,
  differenceId: FinanceDifferenceId.nullable(),
  status: z.enum(['same', 'open', 'explained', 'no_reference']),
  /** The owner's explanation of the difference and when it was given (kept when the difference opens again). */
  explanation: Text(500).nullable().optional(),
  explainedAt: z.string().nullable().optional(),
});
export type ComparisonRow = z.infer<typeof ComparisonRow>;

/** The import that stored one side of the accountant's figures for a period: its file, and when it stored them. */
export const ComparisonSource = z.object({
  importId: FinanceImportId,
  documentId: FinanceDocumentId,
  importedAt: z.string(),
});
export type ComparisonSource = z.infer<typeof ComparisonSource>;

export const FinanceComparison = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  hasReference: z.object({ balances: z.boolean(), vat: z.boolean() }),
  /**
   * An import of the accountant's balances that has replaced part of the period's figures and isn't done (it runs, or
   * stopped or failed): nothing is compared until it is, so `rows` is empty.
   */
  waiting: z
    .object({ importId: FinanceImportId, status: z.enum(['running', 'failed']) })
    .nullable()
    .optional(),
  rows: z.array(ComparisonRow),
  /**
   * The lines the period's VAT return from the books still waits on (to review): while any stay, its figures can still
   * change, also where they match the accountant's now. Absent from older servers and while the comparison waits.
   */
  vatToReview: z.number().int().min(0).optional(),
  /**
   * The import that stored each side of the period's accountant's figures: null for a side with no figures, figures
   * typed in, or figures more than one import stored. Absent from older servers and while the comparison waits.
   */
  sources: z.object({ vat: ComparisonSource.nullable(), balances: ComparisonSource.nullable() }).optional(),
});
export type FinanceComparison = z.infer<typeof FinanceComparison>;
