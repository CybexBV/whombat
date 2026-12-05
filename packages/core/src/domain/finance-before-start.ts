/**
 * Documents dated before a business's first day, grouped once per business in To do (from
 * `FINANCE_RATES_BEFORE_START_MINOR`).
 */
import { z } from 'zod';
import { FinanceDossierSummary } from './finance.js';
import { FinanceAdministrationId, FinanceDate } from './finance-types.js';

/** Documents dated before a business's first day, grouped once per business in To do (from minor 92). */
export const FinanceTodoBeforeStart = z.object({
  administrationId: FinanceAdministrationId,
  startDate: FinanceDate,
  /** How many waiting documents (without an edited draft) are dated before `startDate`. */
  count: z.number().int().min(1),
  /** The oldest up to 100 of them, to list and open from To do. */
  dossiers: z.array(FinanceDossierSummary).max(100),
});
export type FinanceTodoBeforeStart = z.infer<typeof FinanceTodoBeforeStart>;
