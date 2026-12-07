/**
 * Every answer the assistant may put on its answers card has words in both languages: each supplier choice, each way a
 * receipt was paid and each payment answer the tool takes goes through the card's lines without failing and without a
 * message key showing. A group lists each of its items once, in its own line, in the owner's second person; *Private*
 * for a supplier says what it does to the supplier's later invoices too, and an owner who keeps the books is never sent to
 * an accountant. Each document an answer for several takes is named in its line too. A card carries only as many as its
 * lines show in full, each group's line naming all of its items (the phone's approval shows the lines, not the Details),
 * so a long run of payments goes on several cards; two businesses' payments never share a line, and each line names its
 * business.
 */
import { FinanceProposedPaymentAnswer, ItemAnswer, PayrollPart, SupplierChoiceKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { tServer } from '../../i18n/catalog';
import { answerCardLines, answersShownInFull, type FinanceAnswerBatch } from './answers';

type Answer = FinanceAnswerBatch['answers'][number];
type Of<K extends Answer['kind']> = Extract<Answer, { kind: K }>;

const SHOWN = { party: 'Voorbeeld Tankstation B.V.', date: '2026-11-04', amount: -4_250, currency: 'EUR' };
const BIZ = 'adm_1';
const NAMES = {
  businesses: { [BIZ]: 'Voorbeeld Studio' },
  categories: { [`${BIZ}|4300`]: 'Autokosten' },
  ownBooks: {},
};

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
  ...(choice === 'private' ? { documents: [SHOWN, { ...SHOWN, date: '2026-11-18', amount: 1_999 }] } : {}),
});

/** A “Which business?” group's answer for `count` documents, each from `from(i)`. */
const group = (by: 'addressee' | 'supplier', name: string, count: number, from: (i: number) => string) =>
  ({
    kind: 'business_group',
    body: {
      by,
      key: `${by}:${name}`,
      answer: { to: 'business', administrationId: BIZ },
      dossiers: Array.from({ length: count }, (_, i) => ({ id: `dos_g${i}`, version: 1 })),
    },
    shown: { party: name, date: null, amount: null, currency: null },
    documents: Array.from({ length: count }, (_, i) => ({
      party: from(i),
      date: `2026-10-${String(i + 1).padStart(2, '0')}`,
      amount: 1_000 + i,
      currency: 'EUR',
    })),
  }) satisfies Answer;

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
    'says decide later, not an accountant, when the owner keeps the books (%s)',
    (locale) => {
      const later = tServer(locale, 'finance.card.answers.a.decide_later');
      const [own] = answerCardLines(
        [supplier('for_accountant')],
        { ...NAMES, ownBooks: { [BIZ]: true } },
        locale,
      );
      const [withAccountant] = answerCardLines([supplier('for_accountant')], NAMES, locale);
      expect(own).toContain(later);
      expect(withAccountant).not.toContain(later);
    },
  );

  it.each(['en-GB', 'nl-NL'])(
    'says how many invoices Private sets aside, from whom, and what follows (%s)',
    (locale) => {
      const lines = answerCardLines([supplier('private')], NAMES, locale);
      expect(lines).toHaveLength(2);
      const [line, later] = lines;
      expect(line).toContain('2');
      expect(line).toContain('Voorbeeld Tankstation');
      expect(line).toContain('Voorbeeld Studio');
      // Each invoice it takes out, by its day and amount; the supplier only once.
      expect(line).toContain('42,50');
      expect(line).toContain('19,99');
      expect(line?.split('Voorbeeld Tankstation')).toHaveLength(2);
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

  it('carries only as many as its lines name in full: a long run of payments goes on several cards', () => {
    const many: Answer[] = Array.from({ length: 40 }, (_, i) => ({
      ...payment({ answer: 'for_accountant' }),
      bankLineId: `bl_${i}`,
      shown: { ...SHOWN, date: `2026-${String((i % 12) + 1).padStart(2, '0')}-04`, amount: -7_636 },
    }));
    for (const locale of ['en-GB', 'nl-NL']) {
      let from = 0;
      let cards = 0;
      while (from < many.length) {
        const fits = answersShownInFull(many.slice(from), NAMES, locale);
        expect(fits).toBeGreaterThan(0);
        const lines = answerCardLines(many.slice(from, from + fits), NAMES, locale);
        // One line for the group, within what an approval keeps, naming every payment the yes answers.
        expect(lines).toHaveLength(1);
        expect((lines[0] as string).length).toBeLessThanOrEqual(280);
        expect((lines[0] as string).split('76,36').length - 1).toBe(fits);
        from += fits;
        cards++;
      }
      expect(cards).toBeGreaterThan(2);
    }
    // What fits on its lines is carried whole.
    expect(answersShownInFull(many.slice(0, 2), NAMES, 'en-GB')).toBe(2);
  });

  it('names each document a group’s answer takes, with its supplier where the line doesn’t name it', () => {
    const shops = ['Voorbeeld Stroom B.V.', 'Voorbeeld Water B.V.'];
    const toPerson = group('addressee', 'Sam de Vries', 2, (i) => shops[i] as string);
    const fromShop = group('supplier', 'Voorbeeld Stroom B.V.', 2, () => 'Voorbeeld Stroom B.V.');
    for (const locale of ['en-GB', 'nl-NL']) {
      const [person] = answerCardLines([toPerson], NAMES, locale);
      for (const shop of shops) expect(person).toContain(shop);
      expect(person).toContain('10,00');
      expect(person).toContain('10,01');
      const [shop] = answerCardLines([fromShop], NAMES, locale);
      expect(shop?.split('Voorbeeld Stroom')).toHaveLength(2);
      expect(shop).toContain('10,01');
      expect(answersShownInFull([toPerson, fromShop], NAMES, locale)).toBe(2);
    }
    // More than one line can name, or a card from before it named them: not on a card; the owner answers it in Finance.
    const big = group('addressee', 'Sam de Vries', 30, (i) => `Voorbeeld Winkel ${i} B.V.`);
    expect(answersShownInFull([big], NAMES, 'en-GB')).toBe(0);
    const { documents: _, ...older } = toPerson;
    expect(answersShownInFull([older], NAMES, 'en-GB')).toBe(0);
    expect(answersShownInFull([payment({ answer: 'for_accountant' }), big], NAMES, 'en-GB')).toBe(1);
  });

  it('keeps two businesses’ payments apart, each line naming its business', () => {
    const other = 'adm_2';
    const names = { ...NAMES, businesses: { ...NAMES.businesses, [other]: 'Voorbeeld Holding' } };
    const answers: Answer[] = [
      payment({ answer: 'for_accountant' }),
      { ...payment({ answer: 'for_accountant' }), bankLineId: 'bl_2', administrationId: other },
    ];
    for (const locale of ['en-GB', 'nl-NL']) {
      const lines = answerCardLines(answers, names, locale);
      expect(lines).toHaveLength(2);
      expect(lines.filter((l) => l.includes('Voorbeeld Studio'))).toHaveLength(1);
      expect(lines.filter((l) => l.includes('Voorbeeld Holding'))).toHaveLength(1);
    }
    // One business on the card: its name is the card's, not each line's.
    const one = answerCardLines([answers[0] as Answer], names, 'en-GB');
    expect(one.join(' ')).not.toContain('Voorbeeld Studio');
  });
});
