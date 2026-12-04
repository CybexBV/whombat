/**
 * Contracts for Finance's ICP listing (`finance.reportsIcp`) and VAT threshold counters (`finance.reportsThresholds`,
 * covering KOR €20,000, EU-KOR €100,000 + quarterly turnover report, €10,000 EU distance sales, and €50,000 ICP goods).
 * Kept in its own file so `finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  FinanceAdministration,
  FinanceAdministrationId,
  FinanceDate,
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

/** Body of `finance.korEnd`: end KOR from the day of the sale that passes €20,000. */
export const FinanceKorEndBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  /** The day of the sale that passes €20,000, as the app showed it: refused when the crossing is another day now. */
  crossingDay: FinanceDate,
});
export type FinanceKorEndBody = z.infer<typeof FinanceKorEndBody>;

export const FinanceKorEndAnswer = z.object({
  administration: FinanceAdministration,
  /** Purchase drafts nobody changed that were made again with the VAT that can now be claimed back. */
  redraftedDrafts: z.number().int().min(0),
});
export type FinanceKorEndAnswer = z.infer<typeof FinanceKorEndAnswer>;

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
  korEnd: endpoint({
    id: 'finance.korEnd',
    method: 'POST',
    path: `${P}/administrations/:administrationId/kor-end`,
    summary:
      'End KOR from the day of the sale that passes €20,000: KOR stays until the day before and standard VAT applies from that day. Refused when KOR doesn’t apply that day, a later VAT period or a closed month is in the way, or the crossing changed.',
    params: B.extend({ administrationId: FinanceAdministrationId }),
    body: FinanceKorEndBody,
    response: FinanceKorEndAnswer,
  }),
} as const;
