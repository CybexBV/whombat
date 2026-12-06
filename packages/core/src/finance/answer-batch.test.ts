import { describe, expect, it } from 'vitest';
import { answerSubjectKey, groupAnswerLines, repeatedSubjects } from './answer-batch.js';

describe('answers on one card', () => {
  it('tells each item apart by what it is about', () => {
    expect(answerSubjectKey({ kind: 'payment', bankLineId: 'fbl_1' })).not.toBe(
      answerSubjectKey({ kind: 'receipt', dossierId: 'fbl_1' }),
    );
    // A supplier is one card per business.
    expect(
      answerSubjectKey({ kind: 'supplier', administrationId: 'fad_a', counterpartyId: 'fcp_1' }),
    ).not.toBe(answerSubjectKey({ kind: 'supplier', administrationId: 'fad_b', counterpartyId: 'fcp_1' }));
  });

  it('names every answer to an item answered earlier on the same card', () => {
    expect(
      repeatedSubjects([
        { kind: 'payment', bankLineId: 'fbl_1' },
        { kind: 'payment', bankLineId: 'fbl_2' },
        { kind: 'payment', bankLineId: 'fbl_1' },
        { kind: 'setup_later', administrationId: 'fad_a', key: 'opening_balance' },
        { kind: 'setup_later', administrationId: 'fad_a', key: 'opening_balance' },
        { kind: 'setup_later', administrationId: 'fad_b', key: 'opening_balance' },
      ]),
    ).toEqual([2, 4]);
    expect(repeatedSubjects([])).toEqual([]);
  });

  it('groups lines by answer in the order they came, with counts and totals', () => {
    const groups = groupAnswerLines([
      { group: 'kpn→phone', amount: -6000, currency: 'EUR' },
      { group: 'shell→car', amount: -5000, currency: 'EUR' },
      { group: 'kpn→phone', amount: -6000, currency: 'EUR' },
      { group: 'kpn→phone', amount: -7000, currency: 'EUR' },
    ]);
    expect(groups.map((g) => [g.group, g.count, g.total, g.lines])).toEqual([
      ['kpn→phone', 3, -19000, [0, 2, 3]],
      ['shell→car', 1, -5000, [1]],
    ]);
  });

  it('gives no total over two currencies or over lines without an amount', () => {
    const [twoCurrencies, someWithout, none] = groupAnswerLines([
      { group: 'a', amount: 100, currency: 'EUR' },
      { group: 'a', amount: 100, currency: 'USD' },
      { group: 'b', amount: 100, currency: 'EUR' },
      { group: 'b', amount: null, currency: null },
      { group: 'b', amount: 100, currency: 'EUR' },
      { group: 'c', amount: null, currency: null },
    ]);
    expect(twoCurrencies).toMatchObject({ count: 2, total: null, currency: null });
    expect(someWithout).toMatchObject({ count: 3, total: null });
    expect(none).toMatchObject({ count: 1, total: null });
  });

  it('counts a line that stands for many items as that many', () => {
    const [group] = groupAnswerLines([
      { group: 'to-holding', count: 7, amount: null, currency: null },
      { group: 'to-holding', amount: null, currency: null },
    ]);
    expect(group?.count).toBe(8);
  });
});
