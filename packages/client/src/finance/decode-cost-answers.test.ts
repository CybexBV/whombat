/**
 * Tolerant decoding across the re-matching minor → the cost answers' minor (release C2's answers): what a box sends a
 * session below `FINANCE_COST_ANSWERS_MINOR` decodes cleanly with the re-matching minor's schemas, and what it sends
 * from that minor (*Receipt lost* and *No receipt for this kind* among the quick answers) decodes on such a client
 * through `decodeForUi`, dropping only those two choices.
 */
import { BankAnswerChoice, FinanceBankAnswers, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeForUi } from '../tolerant';

const F = api.finance;
const ADMIN_ID = newId('financeAdministration');
const LINE_ID = newId('financeBankLine');

// The re-matching minor's schemas: no cost answers among the choices.
const BankAnswerChoice51 = z.discriminatedUnion(
  'answer',
  BankAnswerChoice.options.filter(
    (o) => o.shape.answer.value !== 'receipt_lost' && o.shape.answer.value !== 'no_receipt_kind',
  ) as unknown as [(typeof BankAnswerChoice.options)[number], ...(typeof BankAnswerChoice.options)[number][]],
);
const FinanceBankAnswers51 = FinanceBankAnswers.extend({ choices: z.array(BankAnswerChoice51).max(10) });

const suspense = {
  answer: 'for_accountant' as const,
  available: true,
  missingRole: null,
  skippedRole: false,
  accountCode: '2990',
  accountName: 'Vraagposten',
};
const lost = {
  answer: 'receipt_lost' as const,
  available: true,
  accountCode: '4200',
  accountName: 'Kantoorbenodigdheden',
  accounts: [
    { code: '4200', name: 'Kantoorbenodigdheden' },
    { code: '4400', name: 'Reis- en verblijfkosten' },
  ],
};
const answers = (choices: unknown[]) => ({
  bankLineId: LINE_ID,
  administrationId: ADMIN_ID,
  administrationName: 'Example Trading',
  currency: 'EUR',
  amount: -1899,
  bookingDate: '2027-03-10',
  formKind: 'bv',
  vatFiling: 'returns',
  officialFiler: 'accountant',
  isTaxOffice: false,
  isOwnAccount: false,
  paymentReference: null,
  currentDraft: null,
  hasUnbookedDocument: false,
  paidByOtherQuestionId: null,
  choices,
});

describe('Finance cost answers decoded with the re-matching minor’s schemas', () => {
  it('decodes what a box sends below the minor cleanly', () => {
    const below = answers([suspense]);
    expect(FinanceBankAnswers.safeParse(below).success).toBe(true);
    const dec = decodeTolerant(FinanceBankAnswers51, below);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(dec.skipped).toEqual([]);
  });

  it('drops only the cost answers on a client below the minor', () => {
    const from = answers([lost, { ...lost, answer: 'no_receipt_kind' }, suspense]);
    expect(FinanceBankAnswers.safeParse(from).success).toBe(true);
    const dec = decodeForUi(FinanceBankAnswers51, from);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(dec.data.choices.map((c) => c.answer)).toEqual(['for_accountant']);
  });

  it('parses the answer’s body with and without the account', () => {
    const body = { answer: 'receipt_lost', accountCode: '4200', expectedDraft: null };
    expect(F.bankAnswer.body.safeParse(body).success).toBe(true);
    expect(F.bankAnswer.body.safeParse({ answer: 'no_receipt_kind', expectedDraft: null }).success).toBe(
      true,
    );
    expect(F.bankAnswer.body.safeParse({ ...body, accountCode: 'not a code' }).success).toBe(false);
  });
});
