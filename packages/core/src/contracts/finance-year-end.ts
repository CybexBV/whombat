/**
 * Finance's year-end checklist (session minor 48, plan item 18): reading the checklists Reports shows for a business,
 * and saving the owner's answers. Owner only, with no assistant form: the owner states these facts themselves.
 */
import { z } from 'zod';
import { CurrencyCode, FinanceAdministrationId, FinanceDate, FormKind } from '../domain/finance.js';
import {
  FinanceYearEnd,
  FinanceYearEndList,
  YearEndAnswersInput,
  YearEndFiscalYear,
} from '../domain/finance-year-end.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

export const FinanceYearEndQuery = z.object({
  administrationId: FinanceAdministrationId,
  /** Reports' period: a checklist whose fiscal year's last quarter it reaches into shows too, handed over or not. */
  from: FinanceDate.optional(),
  to: FinanceDate.optional(),
});
export type FinanceYearEndQuery = z.infer<typeof FinanceYearEndQuery>;

export const FinanceYearEndSaveBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  fiscalYear: YearEndFiscalYear,
  /** The fields to change; a field left out keeps its answer, null clears it. */
  answers: YearEndAnswersInput,
  /** True: handed to the accountant now (kept when it already was); false: not yet; left out: as it is. */
  handedOver: z.boolean().optional(),
  /** True: also clears the answers stored from another legal form for this year (`otherFormTopics`). */
  clearOtherForms: z.boolean().optional(),
  /** The checklist's version as read; 0 when nothing was stored yet. */
  expectedVersion: z.number().int().min(0),
  /**
   * The legal form whose questions the owner saw (the checklist's `formKind` as read): a form changed in Settings since
   * then refuses the save as stale, as a newer version does, so an answer that no longer fits is never dropped unseen.
   */
  expectedFormKind: FormKind.nullable(),
  /**
   * The currency and the fiscal year's first day the owner saw (the checklist's `currency` and `from` as read): either
   * changed in Settings since then refuses the save as stale too, so an amount or a date never lands in other money or
   * another year.
   */
  expectedCurrency: CurrencyCode,
  expectedFrom: FinanceDate,
});
export type FinanceYearEndSaveBody = z.infer<typeof FinanceYearEndSaveBody>;

export const FinanceYearEndAnswer = z.object({ checklist: FinanceYearEnd });
export type FinanceYearEndAnswer = z.infer<typeof FinanceYearEndAnswer>;

export const financeYearEndEndpoints = {
  yearEnd: endpoint({
    id: 'finance.yearEnd',
    method: 'GET',
    path: `${P}/year-end`,
    summary:
      'A business’s year-end checklists: the open ones not yet handed to the accountant, and those whose last quarter the period reaches into (session minor 48).',
    params: B,
    query: FinanceYearEndQuery,
    response: FinanceYearEndList,
  }),
  yearEndSave: endpoint({
    id: 'finance.yearEndSave',
    method: 'POST',
    path: `${P}/year-end`,
    summary:
      'Saves the owner’s year-end answers for a business and fiscal year, and whether it went to the accountant (owner only, session minor 48).',
    params: B,
    body: FinanceYearEndSaveBody,
    response: FinanceYearEndAnswer,
  }),
} as const;
