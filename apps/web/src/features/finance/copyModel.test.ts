/**
 * The copy question on a document's page (`copyModel.ts`): what it compares of the page's document, and whether *Not a
 * duplicate* and *Reopen* show when the other document can't be loaded. Facts, not sentences.
 */
import type { FinanceDossier } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { copyFactsOf, copyQuestion, offersKeepBoth } from './copyModel';

const fmt = { dayShort: (d: string) => d, money: (c: number) => String(c) };

const page = (over: Partial<FinanceDossier> = {}): FinanceDossier =>
  ({
    id: 'fds_1',
    administrationId: 'fad_hold',
    kind: 'purchase_invoice',
    status: 'duplicate',
    counterpartyId: 'fcp_1',
    fields: {
      invoiceNumber: 'INV-0012',
      issueDate: '2027-04-09',
      totalGross: 18000,
      amountDue: null,
      currency: 'EUR',
    },
    createdAt: '2027-04-09T09:00:00Z',
    ...over,
  }) as FinanceDossier;

describe('a copy’s page', () => {
  it('compares the supplier and the business as the page has them', () => {
    const original = page({ id: 'fds_0', status: 'ready' });
    expect(copyQuestion(copyFactsOf(page()), copyFactsOf(original), fmt)).toMatchObject({
      key: 'fin.todo.dupLine',
      keepBoth: false,
    });
    expect(
      copyQuestion(copyFactsOf(page()), copyFactsOf({ ...original, administrationId: 'fad_trade' }), fmt),
    ).toMatchObject({ key: 'fin.todo.dupLine', keepBoth: true });
    expect(
      copyQuestion(copyFactsOf(page()), copyFactsOf({ ...original, counterpartyId: 'fcp_2' }), fmt),
    ).toMatchObject({ key: 'fin.todo.dupLineMaybe', keepBoth: true });
    // Once the other one is no invoice of its own, the box takes both.
    expect(
      copyQuestion(copyFactsOf(page()), copyFactsOf({ ...original, status: 'not_invoice' }), fmt).keepBoth,
    ).toBe(true);
  });

  it('counts a side without a supplier as another supplier', () => {
    const original = page({ id: 'fds_0', status: 'ready' });
    const nobody = { counterpartyId: null };
    for (const [copy, other] of [
      [page(nobody), original],
      [page(), page({ ...original, ...nobody })],
    ] as const)
      expect(copyQuestion(copyFactsOf(copy), copyFactsOf(other), fmt)).toMatchObject({
        key: 'fin.todo.dupLineMaybe',
        keepBoth: true,
      });
  });

  it('offers Not a duplicate and Reopen when the other one can’t be loaded: the box decides', () => {
    expect(offersKeepBoth(null, true)).toBe(true);
    // Still loading: nothing yet.
    expect(offersKeepBoth(null, false)).toBe(false);
    const refused = copyQuestion(
      copyFactsOf(page()),
      copyFactsOf(page({ id: 'fds_0', status: 'ready' })),
      fmt,
    );
    expect(offersKeepBoth(refused, false)).toBe(false);
  });
});
