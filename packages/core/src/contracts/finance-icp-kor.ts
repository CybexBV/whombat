/**
 * Contracts for Finance's ICP listing (`finance.reportsIcp`) and VAT threshold counters (`finance.reportsThresholds`,
 * covering KOR €20,000, EU-KOR €100,000 + quarterly turnover report, €10,000 EU distance sales, and €50,000 ICP goods).
 * Kept in its own file so `finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  FinanceAdministrationId,
  IcpReport,
  PeriodKey,
  QuarterKey,
  VatThresholdsReport,
} from '../domain/finance.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** Query for `finance.reportsIcp`: one administration and one month, quarter or year. */
export const FinanceIcpQuery = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
});
export type FinanceIcpQuery = z.infer<typeof FinanceIcpQuery>;

/** Query for `finance.reportsThresholds`: one administration, optional calendar year and quarter. */
export const FinanceThresholdsQuery = z.object({
  administrationId: FinanceAdministrationId,
  year: z.coerce.number().int().min(1900).max(2999).optional(),
  quarter: QuarterKey.optional(),
});
export type FinanceThresholdsQuery = z.infer<typeof FinanceThresholdsQuery>;

export const financeIcpEndpoints = {
  reportsIcp: endpoint({
    id: 'finance.reportsIcp',
    method: 'GET',
    path: `${P}/reports/icp`,
    summary:
      'The Dutch ICP listing (Opgaaf ICP) per EU customer VAT id, goods and services apart, matched to VAT return box 3b, with cadence and €50,000 / yearly-permit checks.',
    params: B,
    query: FinanceIcpQuery,
    response: IcpReport,
  }),
  reportsThresholds: endpoint({
    id: 'finance.reportsThresholds',
    method: 'GET',
    path: `${P}/reports/thresholds`,
    summary:
      'Dutch and EU VAT threshold counters for one business: national KOR (€20,000), EU-KOR (€100,000 and quarterly turnover report), EU distance sales (€10,000) and ICP goods (€50,000/quarter).',
    params: B,
    query: FinanceThresholdsQuery,
    response: VatThresholdsReport,
  }),
} as const;
