/**
 * Tolerant decoding for the ECB rates (minor `FINANCE_ECB_RATES_MINOR`) against the schemas of the minor before it
 * (Finance quick answers): an older app reads a draft that holds an ECB rate (`fxDate`, the `ecb_rate` ready note) and a
 * dossier answer with `ecbRate`, a credit note's `invoiceRate` or `rateRefused` without failing the whole answer, and an
 * older box refuses a rate change it doesn't know, which is why the web sends `fxRate` only from the new minor.
 */

import { FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeTolerant } from './tolerant.js';
import { FINANCE_ANSWERS_MINOR, FINANCE_ECB_RATES_MINOR } from './version.js';

/** The ready notes before the ECB rates minor. */
const DraftReadyNoteBefore = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('unseen_account'),
    side: z.enum(['receivable', 'payable']),
    direction: z.enum(['to', 'from']),
  }),
  z.object({
    code: z.literal('current_account_balance'),
    before: z.number().int(),
    after: z.number().int(),
    currency: z.string(),
    interestNote: z.boolean(),
  }),
  z.object({ code: z.literal('incoming_not_counted_vat') }),
]);

const ProposalBefore = FinanceProposal.omit({ fxDate: true, readyNotes: true }).extend({
  readyNotes: z.array(DraftReadyNoteBefore).optional(),
});

const DossierAnswerBefore = api.finance.dossiersGet.response.omit({
  ecbRate: true,
  invoiceRate: true,
  rateRefused: true,
});
const UpdateBodyBefore = api.finance.proposalsUpdate.body.omit({ fxRate: true });

const line = (extra: Record<string, unknown>) => ({
  accountCode: '4500',
  debit: 0,
  credit: 0,
  description: 'Example Tools Inc.',
  vatCode: null,
  vatRate: null,
  vatBase: null,
  sourceCurrency: 'USD',
  sourceAmount: 12100,
  fxRate: '0.9236168837',
  fxSource: 'ecb',
  counterpartyId: null,
  itemRef: null,
  documentId: null,
  bankLineId: null,
  ...extra,
});

const ecbDraft = {
  id: 'fpp_ecb00000001',
  administrationId: 'fad_hold00000001',
  dossierId: 'fds_usd00000001',
  bankLineId: null,
  kind: 'purchase',
  status: 'draft',
  version: 1,
  entryDate: '2026-12-03',
  description: 'Example Tools Inc. 2026-1001',
  counterpartyId: null,
  invoiceNumber: '2026-1001',
  lines: [line({ debit: 11176 }), line({ accountCode: '1600', credit: 11176 })],
  madeBy: 'rule',
  origin: null,
  edited: false,
  fxDate: '2026-12-03',
  lookReasons: [],
  readyNotes: [
    { code: 'incoming_not_counted_vat' },
    { code: 'ecb_rate', currency: 'USD', rate: '0.9236168837', date: '2026-12-03' },
  ],
  refuses: false,
  problems: [],
  approvedAt: null,
  entryId: null,
  createdAt: '2026-12-03T16:30:00Z',
  updatedAt: '2026-12-03T16:30:00Z',
};

describe('ECB rates against the schemas of the minor before them', () => {
  it('comes after the quick answers', () => {
    expect(FINANCE_ECB_RATES_MINOR).toBeGreaterThan(FINANCE_ANSWERS_MINOR);
  });

  it('reads a draft at the ECB rate whole today and without the new note on an older app', () => {
    const today = decodeTolerant(FinanceProposal, ecbDraft);
    expect(today.ok && today.skipped).toEqual([]);
    expect(today.ok && today.data.fxDate).toBe('2026-12-03');

    const older = decodeTolerant(ProposalBefore, ecbDraft);
    expect(older.ok).toBe(true);
    if (!older.ok) return;
    expect(older.data.readyNotes).toEqual([{ code: 'incoming_not_counted_vat' }]);
    expect(older.skipped).toEqual([{ path: ['readyNotes', 1], value: 'ecb_rate', action: 'dropped' }]);
    expect(older.data.lines).toHaveLength(2);
  });

  it('reads a dossier answer’s ECB rate today, and an older app’s answer leaves it out', () => {
    const ecbRate = { currency: 'USD', rate: '0.9236168837', date: '2026-12-03' };
    expect(api.finance.dossiersGet.response.shape.ecbRate.parse(ecbRate)).toEqual(ecbRate);
    // The answer is an object that drops a key it doesn't know: the older app reads the dossier and its payment.
    const older = DossierAnswerBefore.omit({ dossier: true });
    expect(older.parse({ payment: null, ecbRate })).toEqual({ payment: null });
  });

  it('reads a credit note’s invoice rate today, optional, and an older app’s answer leaves it out', () => {
    const invoiceRate = { currency: 'USD', rate: '0.9126585744' };
    const answer = api.finance.dossiersGet.response.omit({ dossier: true });
    expect(answer.parse({ payment: null, invoiceRate })).toEqual({ payment: null, invoiceRate });
    expect(answer.parse({ payment: null })).toEqual({ payment: null });
    expect(DossierAnswerBefore.omit({ dossier: true }).parse({ payment: null, invoiceRate })).toEqual({
      payment: null,
    });
  });

  it('reads why a document’s own rate can’t book it today, optional, and an older app’s answer leaves it out', () => {
    const answer = api.finance.dossiersGet.response.omit({ dossier: true });
    const refused = { payment: null, ecbRate: null, invoiceRate: null, rateRefused: 'fx_too_small' };
    expect(answer.parse(refused)).toEqual(refused);
    expect(answer.safeParse({ ...refused, rateRefused: 'fx_not_a_rate' }).success).toBe(false);
    expect(DossierAnswerBefore.omit({ dossier: true }).parse(refused)).toEqual({ payment: null });
  });

  it('is refused by an older box when the web would send a rate change', () => {
    expect(UpdateBodyBefore.safeParse({ expectedVersion: 1, fxRate: '0.95' }).success).toBe(false);
    expect(api.finance.proposalsUpdate.body.safeParse({ expectedVersion: 1, fxRate: '0.95' }).success).toBe(
      true,
    );
  });
});
