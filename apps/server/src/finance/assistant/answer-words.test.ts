/**
 * Every answer the assistant may put on its answers card has words in both languages: each supplier choice, each way a
 * receipt was paid and each payment answer the tool takes goes through the card's lines without failing and without a
 * message key showing.
 */
import { FinanceProposedPaymentAnswer, ItemAnswer, PayrollPart, SupplierChoiceKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { answerCardLines, type FinanceAnswerBatch } from './answers';

type Answer = FinanceAnswerBatch['answers'][number];

const SHOWN = { party: 'Voorbeeld Tankstation B.V.', date: '2026-11-04', amount: -4_250, currency: 'EUR' };
const BIZ = 'adm_1';
const NAMES = { businesses: { [BIZ]: 'Voorbeeld Studio' }, categories: { [`${BIZ}|4300`]: 'Autokosten' } };

const supplier = (choice: SupplierChoiceKey): Answer => ({
  kind: 'supplier',
  counterpartyId: 'cp_1',
  body: {
    administrationId: BIZ,
    choice,
    ...(choice === 'other' ? { accountCode: '4300' } : {}),
    ...(choice === 'private'
      ? {
          dossiers: [
            { id: 'dos_1', version: 1 },
            { id: 'dos_2', version: 3 },
          ],
        }
      : {}),
    expected: null,
  },
  shown: { ...SHOWN, date: null, amount: null, currency: null },
});

const receipt = (answer: Exclude<ItemAnswer, 'not_receipt'>): Answer => ({
  kind: 'receipt',
  body: { administrationId: BIZ, dossierId: 'dos_1', itemRef: 'item_1', answer, open: 4_250 },
  shown: SHOWN,
});

/** One payment answer of each kind the tool takes, with what it needs. */
function payments(): FinanceProposedPaymentAnswer[] {
  const out: FinanceProposedPaymentAnswer[] = [];
  for (const option of FinanceProposedPaymentAnswer.options) {
    const answer = option.shape.answer.value;
    switch (answer) {
      case 'vat':
        out.push({ answer, vatPeriod: '2026-Q3' });
        break;
      case 'vpb':
        out.push({ answer, fiscalYear: { from: '2025-01-01', to: '2025-12-31' } });
        break;
      case 'payroll':
        for (const part of PayrollPart.options) out.push({ answer, part, period: '2026-10' });
        break;
      case 'receipt_lost':
      case 'no_receipt_kind':
        out.push({ answer, accountCode: '4300' });
        break;
      default:
        out.push({ answer });
    }
  }
  return out;
}

const payment = (answer: FinanceProposedPaymentAnswer): Answer => ({
  kind: 'payment',
  bankLineId: 'bl_1',
  administrationId: BIZ,
  direction: 'out',
  body: { ...answer, expectedDraft: null } as never,
  shown: SHOWN,
});

describe('the answers card’s words', () => {
  const all: [string, Answer][] = [
    ...SupplierChoiceKey.options.map((c): [string, Answer] => [`supplier ${c}`, supplier(c)]),
    ...ItemAnswer.exclude(['not_receipt']).options.map((a): [string, Answer] => [`receipt ${a}`, receipt(a)]),
    ...payments().map((p): [string, Answer] => [`payment ${p.answer}`, payment(p)]),
  ];

  it.each(['en-GB', 'nl-NL'])('names every answer the assistant may propose (%s)', (locale) => {
    for (const [what, answer] of all) {
      const lines = answerCardLines([answer], NAMES, locale);
      expect(lines.length, what).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line, what).not.toMatch(/finance\.card|undefined|\{/);
        expect(line.trim(), what).not.toBe('');
      }
    }
  });

  it('says how many invoices Private sets aside, and from whom', () => {
    const [line] = answerCardLines([supplier('private')], NAMES, 'en-GB');
    expect(line).toContain('2');
    expect(line).toContain('Voorbeeld Tankstation');
    expect(line).toContain('Voorbeeld Studio');
  });
});
