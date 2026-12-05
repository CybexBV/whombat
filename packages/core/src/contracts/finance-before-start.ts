/**
 * Setting aside documents dated before a business's first day (`FINANCE_RATES_BEFORE_START_MINOR`, session minor 94):
 * To do groups waiting documents dated before the business's `startDate` once per business with *Set aside*, which
 * sets aside every eligible one in one tap (and supersedes any untouched rule-made draft of it, while leaving edited,
 * person-made or assistant-made drafts untouched). They stay in the archive and Files, marked as before the books.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays compact.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import { FinanceAdministrationId, FinanceDate } from '../domain/index.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The most before-start dossiers one request sets aside in one transaction; any left wait for the next tap. */
export const FINANCE_BEFORE_START_MAX = 500;

/** The owner's tap on *Set aside* for a business's pre-start documents, carrying the start date they saw. */
export const FinanceBeforeStartSetAsideBody = z.strictObject({
  expectedStartDate: FinanceDate,
});
export type FinanceBeforeStartSetAsideBody = z.infer<typeof FinanceBeforeStartSetAsideBody>;

/** What *Set aside* did for a business's pre-start documents. */
export const FinanceBeforeStartSetAsideDone = z.object({
  /** Documents set aside as before the books now. */
  setAside: Count,
  /** Untouched rule-made drafts superseded along with them. */
  supersededDrafts: Count,
  /** Pre-start documents left alone because they hold an edited, person-made or assistant-made draft. */
  skippedEdited: Count,
  /** Eligible pre-start documents still left past the batch limit (0 for ordinary businesses). */
  remaining: Count,
});
export type FinanceBeforeStartSetAsideDone = z.infer<typeof FinanceBeforeStartSetAsideDone>;

export const financeBeforeStartEndpoints = {
  dossiersSetAsideBeforeStart: endpoint({
    id: 'finance.dossiersSetAsideBeforeStart',
    method: 'POST',
    path: `${P}/administrations/:administrationId/dossiers/before-start/set-aside`,
    summary:
      'Set aside every waiting document dated before this business’s first day, superseding untouched rule drafts while keeping edited drafts untouched (owner only).',
    params: B.extend({ administrationId: FinanceAdministrationId }),
    body: FinanceBeforeStartSetAsideBody,
    response: FinanceBeforeStartSetAsideDone,
  }),
} as const;
