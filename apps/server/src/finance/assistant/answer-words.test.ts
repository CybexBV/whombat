/**
 * Every answer the assistant may put on its answers card has words in both languages: each supplier choice, each way a
 * receipt was paid and each payment answer the tool takes goes through the card's lines without failing and without a
 * message key showing. A group lists each of its items once, in its own line, in the owner's second person; *Private*
 * for a supplier says what it does to the supplier's later invoices too.
 */
import { FinanceProposedPaymentAnswer, ItemAnswer, PayrollPart, SupplierChoiceKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { answerCardLines, type FinanceAnswerBatch } from './answers';

type Answer = FinanceAnswerBatch['answers'][number];
type Of<K extends Answer['kind']> = Extract<Answer, { kind: K }>;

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

const receipt = (answer: Exclude<ItemAnswer, 'not_receipt'>): Of<'receipt'> => ({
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

const payment = (answer: FinanceProposedPaymentAnswer): Of<'payment'> => ({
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

  it.each(['en-GB', 'nl-NL'])(
    'says how many invoices Private sets aside, from whom, and what follows (%s)',
    (locale) => {
      const lines = answerCardLines([supplier('private')], NAMES, locale);
      expect(lines).toHaveLength(2);
      const [line, later] = lines;
      expect(line).toContain('2');
      expect(line).toContain('Voorbeeld Tankstation');
      expect(line).toContain('Voorbeeld Studio');
      // The supplier's later mail is left alone too: said on the card, naming the supplier.
      expect(later).toContain('Voorbeeld Tankstation');
      expect(later).toContain('Whombat');
      // A plain choice says nothing of later invoices.
      expect(answerCardLines([supplier('software')], NAMES, locale)).toHaveLength(1);
    },
  );

  it('lists each item of a group once, in the group’s own line', () => {
    const own = receipt('own_money');
    const answers: Answer[] = [
      payment({ answer: 'for_accountant' }),
      {
        ...payment({ answer: 'for_accountant' }),
        bankLineId: 'bl_2',
        shown: { ...SHOWN, date: '2026-12-04' },
      },
      own,
      { ...own, body: { ...own.body, dossierId: 'dos_2' }, shown: { ...SHOWN, party: 'Voorbeeld Bakkerij' } },
    ];
    const lines = answerCardLines(answers, NAMES, 'en-GB');
    // One line per group, no list of the items after them.
    expect(lines).toHaveLength(2);
    const [payments, receipts] = lines;
    expect(payments).toMatch(/^2 /);
    expect(payments).toContain('4 November 2026');
    expect(payments).toContain('4 December 2026');
    // The party is in the line once, not again for each payment.
    expect(payments?.split('Voorbeeld Tankstation')).toHaveLength(2);
    expect(receipts).toContain('Voorbeeld Bakkerij');
    // The owner's own words, said to them: “your”, never “my”.
    expect(receipts).toContain('your own money');
    expect(lines.join(' ')).not.toMatch(/\bmy\b/i);
    expect(answerCardLines(answers, NAMES, 'nl-NL')[1]).toContain('je eigen geld');
  });
});
