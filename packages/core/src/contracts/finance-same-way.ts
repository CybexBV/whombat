/**
 * The same answer for a party's other bank lines (session minor 100, `FINANCE_SAME_WAY_MINOR`): once the owner answers
 * one bank line, the answer's reply (`finance.bankAnswer`) carries `sameWay`, the other lines of that party that wait
 * with no draft and may take it. `finance.bankAnswerSame` is the owner's yes: it sends the offer back and answers each
 * listed line that still fits as if the owner had answered it alone, each with its own period, and says which it
 * couldn't. Owner only, no assistant form. Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts`
 * stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import { FinanceBankLineId } from '../domain/finance.js';
import { FINANCE_SAME_WAY_MAX, FinanceSameWay, FinanceSameWayAnswer } from '../domain/finance-same-way.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The owner's yes: the offer as it was shown. */
export const FinanceSameWayBody = z.strictObject({
  answer: FinanceSameWayAnswer,
  bankLineIds: z.array(FinanceBankLineId).min(1).max(FINANCE_SAME_WAY_MAX),
});
export type FinanceSameWayBody = z.infer<typeof FinanceSameWayBody>;

/** A listed line the yes didn't answer, and why: the refusal's code and reason, as answering it alone gives them. */
export const FinanceSameWayRefusal = z.object({
  bankLineId: FinanceBankLineId,
  code: z.string().max(60),
  reason: z.string().max(80).nullable(),
});
export type FinanceSameWayRefusal = z.infer<typeof FinanceSameWayRefusal>;

/** What the yes did. Listed lines that changed since the offer (answered, set aside, booked) were left as they are. */
export const FinanceSameWayDone = z.object({
  /** Answered now: each has its draft. */
  done: Count,
  /** Listed lines that still fit but couldn't be answered, each with its refusal; they stay in To do. */
  refused: z.array(FinanceSameWayRefusal).max(FINANCE_SAME_WAY_MAX),
  /** Still waiting for the same answer afterwards (past the bound, or arrived since): another yes answers them. */
  left: Count,
  /** The offer for those left, when there are any. */
  next: FinanceSameWay.optional(),
});
export type FinanceSameWayDone = z.infer<typeof FinanceSameWayDone>;

export const financeSameWayEndpoints = {
  bankAnswerSame: endpoint({
    id: 'finance.bankAnswerSame',
    method: 'POST',
    path: `${P}/bank/lines/:bankLineId/same-way`,
    summary:
      'Give the bank lines an offer listed, of this answered line’s party and still waiting, the same answer, each with its own period (owner only, session minor 100).',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    body: FinanceSameWayBody,
    response: FinanceSameWayDone,
  }),
} as const;
