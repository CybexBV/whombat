/**
 * Contracts for Finance tax and filing deadlines (item 13, session minor `FINANCE_DEADLINES_MINOR`):
 * - `finance.deadlinesList` (what applies, who files, standard VAT dates and owner-entered dates per business);
 * - `finance.deadlinesSet` (enter/clear a notice or handover date, add a note, or mark a period done);
 * - `finance.deadlineFilerSet` (set or reset who files a specific obligation for a business).
 *
 * Owner-only; no assistant MCP tool; Whombat never files anything.
 */
import { z } from 'zod';
import {
  FINANCE_ADMINISTRATIONS_MAX,
  FinanceAdministrationId,
  FinanceDate,
  OfficialFiler,
  PeriodKey,
} from '../domain/finance.js';
import {
  DeadlineKind,
  FINANCE_DEADLINES_MAX,
  FinanceDeadlineItem,
  FinanceObligation,
  VAT_RETURN_PERIODS_MAX,
} from '../domain/finance-deadlines.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';
const Text = (max: number) => z.string().trim().min(1).max(max);

export const FinanceDeadlinesQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  /**
   * One period's rows only (`2026-Q4`, `2026-11`, `2026`): its standard VAT date and any stored row, read apart from
   * the capped list, as the VAT report asks for its own period.
   */
  period: PeriodKey.optional(),
});
export type FinanceDeadlinesQuery = z.infer<typeof FinanceDeadlinesQuery>;

export const FinanceBusinessDeadlines = z.object({
  administrationId: FinanceAdministrationId,
  /** What applies and who files each obligation (VAT and accountant handover first). */
  obligations: z.array(FinanceObligation).max(10),
  /** Active standard VAT periods plus open and recent completed deadlines for this business. */
  deadlines: z.array(FinanceDeadlineItem).max(FINANCE_DEADLINES_MAX),
  /**
   * The business's VAT return periods, newest first, each by the cadence and filing in force for it (from the end of
   * next year back to the books' first day): what the Settings editor offers. Sent by the list without `period`.
   */
  vatPeriods: z.array(PeriodKey).max(VAT_RETURN_PERIODS_MAX).optional(),
  /**
   * The periods the VAT report offers, newest first: each begun by today, back to the books' first day, by the cadence
   * in force for it, whatever the VAT filing. Sent by the list without `period`.
   */
  reportPeriods: z.array(PeriodKey).max(VAT_RETURN_PERIODS_MAX).optional(),
});
export type FinanceBusinessDeadlines = z.infer<typeof FinanceBusinessDeadlines>;

export const FinanceDeadlinesResponse = z.object({
  today: FinanceDate,
  businesses: z.array(FinanceBusinessDeadlines).max(FINANCE_ADMINISTRATIONS_MAX),
});
export type FinanceDeadlinesResponse = z.infer<typeof FinanceDeadlinesResponse>;

export const FinanceDeadlineSetBody = z.object({
  kind: DeadlineKind,
  period: PeriodKey,
  /** Date from the tax office notice / KVK / handover agreement; null clears the entered date. Absent keeps current. */
  dueDate: FinanceDate.nullable().optional(),
  /** Optional short owner note (never in Inbox, pushes or signed events); null clears. Absent keeps current. */
  note: Text(200).nullable().optional(),
  /** Mark this deadline handled (`true`) or open again (`false`). Absent keeps current. */
  done: z.boolean().optional(),
});
export type FinanceDeadlineSetBody = z.infer<typeof FinanceDeadlineSetBody>;

export const FinanceDeadlineSetAnswer = z.object({
  deadline: FinanceDeadlineItem,
});
export type FinanceDeadlineSetAnswer = z.infer<typeof FinanceDeadlineSetAnswer>;

export const FinanceDeadlineFilerSetBody = z.object({
  kind: DeadlineKind,
  /** Who files this obligation; null resets to the business's default `officialFiler`. */
  filer: OfficialFiler.nullable(),
});
export type FinanceDeadlineFilerSetBody = z.infer<typeof FinanceDeadlineFilerSetBody>;

export const FinanceDeadlineFilerSetAnswer = z.object({
  obligation: FinanceObligation,
});
export type FinanceDeadlineFilerSetAnswer = z.infer<typeof FinanceDeadlineFilerSetAnswer>;

export const financeDeadlineEndpoints = {
  deadlinesList: endpoint({
    id: 'finance.deadlinesList',
    method: 'GET',
    path: `${P}/deadlines`,
    summary:
      'What applies to each business, who files it, standard VAT dates and owner-entered tax, KVK and handover dates.',
    params: B,
    query: FinanceDeadlinesQuery,
    response: FinanceDeadlinesResponse,
  }),
  deadlinesSet: endpoint({
    id: 'finance.deadlinesSet',
    method: 'PUT',
    path: `${P}/administrations/:administrationId/deadlines`,
    summary:
      'Enter or clear a notice, KVK or handover date, add a short note, or mark a filing period done (Whombat files nothing).',
    params: B.extend({ administrationId: FinanceAdministrationId }),
    body: FinanceDeadlineSetBody,
    response: FinanceDeadlineSetAnswer,
  }),
  deadlineFilerSet: endpoint({
    id: 'finance.deadlineFilerSet',
    method: 'PUT',
    path: `${P}/administrations/:administrationId/deadline-filers`,
    summary: 'Set or reset who files a specific obligation for a business.',
    params: B.extend({ administrationId: FinanceAdministrationId }),
    body: FinanceDeadlineFilerSetBody,
    response: FinanceDeadlineFilerSetAnswer,
  }),
};
