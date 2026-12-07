/**
 * To do's digest names a payment's sure answer so the assistant can tell a salary the accountant books and money with
 * the business's own account from any other answer, within the contract's 40 characters, and without a period, so a
 * party's payments of other months read alike. Each payment group names the card that asks it: To do's own group, or a
 * payment on its own by its row; payments To do asks one by one have none. A question about documents names them: a
 * “Which business?” group with its first documents, who they are from and Whombat's reasons; a supplier card with its
 * newest invoices and what they are for.
 */
import {
  type FinanceBusinessGroup,
  FinanceDigestPaymentGroup,
  type FinancePaymentGroup,
  type FinanceSupplierCard,
  type FinanceSureAnswer,
  FinanceTodoDigestOutput,
  type FinanceTodoItem,
  newId,
} from '@whombat/core';
import { groupEntryKey, paymentGroupEntryKey, supplierEntryKey } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  aboutOf,
  cardDocuments,
  type DossierRead,
  digestGroup,
  fromPaymentGroup,
  paymentGroups,
  sureWords,
} from './digest';

describe('a payment group’s sure answer in the digest', () => {
  it('names the answer and, for a salary, a tax or an own transfer, what it is', () => {
    const cases: [FinanceSureAnswer, string][] = [
      [{ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' }, 'net salary'],
      [{ answer: 'decide_later', tax: 'net_salary', period: '2026-06' }, 'decide_later'],
      [{ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' }, 'payroll tax'],
      [{ answer: 'payroll', part: 'net_salary', period: '2026-06' }, 'payroll'],
      [{ answer: 'own_transfer' }, 'own account'],
    ];
    for (const [sure, fact] of cases) {
      const words = sureWords(sure);
      expect(words).toContain(fact);
      expect(words).toContain(sure.answer);
      expect(words).not.toContain('2026');
      expect(FinanceDigestPaymentGroup.shape.sure.safeParse(words).success).toBe(true);
    }
    expect(sureWords(undefined)).toBeNull();
  });
});

const BIZ = newId('financeAdministration');

/** A payment waiting on its own in To do's choices. */
function waiting(id: string, party: string, amount: number): FinanceTodoItem {
  return {
    key: `b:${id}`,
    group: 'choice',
    kind: 'bank_line',
    administrationId: BIZ,
    dossier: null,
    bankLine: {
      id,
      administrationId: BIZ,
      bookingDate: '2026-03-02',
      amount,
      currency: 'EUR',
      counterpartyName: party,
      counterpartyIban: null,
      description: `${party} subscription`,
    },
  } as unknown as FinanceTodoItem;
}

describe('the card a payment group names', () => {
  it('names a payment on its own by its row, and none for payments To do asks one by one', () => {
    const [a, b, c] = [newId('financeBankLine'), newId('financeBankLine'), newId('financeBankLine')];
    const groups = paymentGroups([
      waiting(a, 'Voorbeeld Telecom B.V.', -6000),
      waiting(b, 'Voorbeeld Telecom B.V.', -6500),
      waiting(c, 'Voorbeeld Kantoor B.V.', -2500),
    ]);
    const card = (party: string) => groups.find((g) => g.party === party)?.card;
    expect(card('Voorbeeld Telecom B.V.')).toBeNull();
    expect(card('Voorbeeld Kantoor B.V.')).toBe(`b:${c}`);
    for (const g of groups) expect(FinanceDigestPaymentGroup.safeParse(g).success).toBe(true);
  });

  it('names To do’s own group by its key', () => {
    const group = {
      key: 'fad_biz|out|EUR|name:voorbeeld energie',
      administrationId: 'fad_biz',
      name: 'Voorbeeld Energie B.V.',
      direction: 'out',
      currency: 'EUR',
      waiting: 2,
      total: -9000,
      from: '2026-03-01',
      to: '2026-04-01',
      line: { description: 'Voorbeeld Energie B.V. termijn' },
      lines: [
        { id: 'fbl_4', bookingDate: '2026-03-01', amount: -4500, description: 'termijn maart' },
        { id: 'fbl_5', bookingDate: '2026-04-01', amount: -4500, description: 'termijn april' },
      ],
    } as unknown as FinancePaymentGroup;
    const digested = fromPaymentGroup(group);
    expect(digested.card).toBe(paymentGroupEntryKey(group));
    expect(digested.bankLineIds).toEqual(['fbl_4', 'fbl_5']);
  });
});

const WhichGroup = FinanceTodoDigestOutput.shape.whichBusiness.shape.groups.element;
const SupplierCard = FinanceTodoDigestOutput.shape.suppliers.shape.cards.element;

const read = (over: Partial<DossierRead> = {}): DossierRead => ({
  date: '2026-05-01',
  total: 4_200,
  currency: 'EUR',
  invoiceNumber: 'F2026001',
  lines: [],
  ...over,
});

describe('what a question’s documents are for', () => {
  it('takes the first line that says something, in one line of at most 80 characters', () => {
    expect(aboutOf([null, '  ', '-', 'Internet  en\nTV, mei'])).toBe('Internet en TV, mei');
    expect(aboutOf([])).toBeNull();
    expect(aboutOf([42, null])).toBeNull();
    const long = aboutOf(['Stroom '.repeat(30)]);
    expect(long?.length).toBe(80);
    expect(long?.endsWith('…')).toBe(true);
  });
});

describe('a “Which business?” group in the digest', () => {
  const home = newId('financeAdministration');
  const energy = 'Voorbeeld Energie B.V.';
  const internet = 'Voorbeeld Internet B.V.';
  const dossiers = Array.from({ length: 12 }, (_, n) => ({
    id: newId('financeDossier'),
    version: 1,
    counterpartyId: null,
    supplierName: n < 7 ? energy : n < 11 ? internet : null,
    invoiceNumber: `F202600${n}`,
    issueDate: `2026-0${1 + (n % 9)}-01`,
    totalGross: 5_000 + n,
    currency: 'EUR',
    paidFromAdministrationId: n === 0 ? home : null,
  }));
  const group: FinanceBusinessGroup = {
    by: 'addressee',
    key: 'addressee:example',
    name: 'Mara Voorbeeld',
    dossiers,
    waiting: 14,
    why: {
      reasons: [
        { administrationId: null, why: 'addressed_to_person', count: 12 },
        { administrationId: home, why: 'paid_from', count: 1 },
      ],
      likely: { to: 'private' },
    },
  };

  it('names its first documents oldest first, who they are from with how many, and Whombat’s reasons', () => {
    const first = dossiers[0]?.id as string;
    const out = digestGroup(group, new Map([[first, read({ lines: ['Stroom en gas, januari'] })]]));
    expect(WhichGroup.safeParse(out).success).toBe(true);
    expect(out.card).toBe(groupEntryKey(group));
    expect(out.waiting).toBe(14);
    expect(out.documents?.map((d) => d.dossierId)).toEqual(dossiers.slice(0, 8).map((d) => d.id));
    expect(out.documents?.[0]).toMatchObject({
      party: energy,
      invoiceNumber: 'F2026000',
      paidFrom: home,
      about: 'Stroom en gas, januari',
      administrationId: null,
    });
    expect(out.documents?.[1]).toMatchObject({ paidFrom: null, about: null });
    expect(out.suppliers).toEqual([
      { name: energy, count: 7 },
      { name: internet, count: 4 },
      { name: null, count: 1 },
    ]);
    expect(out.why).toEqual(group.why);
  });

  it('leaves out reasons To do doesn’t have', () => {
    const { why: _, ...bare } = group;
    expect(digestGroup(bare, new Map())).not.toHaveProperty('why');
  });
});

describe('a supplier card in the digest', () => {
  const ids = Array.from({ length: 7 }, () => newId('financeDossier'));
  const card: FinanceSupplierCard = {
    administrationId: newId('financeAdministration'),
    counterpartyId: newId('financeCounterparty'),
    name: 'Voorbeeld Water B.V.',
    documents: 7,
    dossiers: ids.map((id) => ({ id, version: 1 })),
    firstDay: '2026-01-15',
    lastDay: '2026-07-15',
    chosen: null,
    suggested: 'energy',
    suggestedAccountCode: null,
    options: [{ choice: 'energy', accountCode: '4100', accountName: 'Energy' }],
  };

  it('names its newest five invoices oldest first, its first and last day, and what the newest that says is for', () => {
    const reads = new Map(
      ids.map((id, n) => [
        id,
        read({
          date: `2026-0${n + 1}-15`,
          total: 3_000 + n,
          invoiceNumber: `F202610${n}`,
          lines: n === 4 ? ['Waterlevering Q2'] : n === 6 ? [''] : ['Vastrecht'],
        }),
      ]),
    );
    const out = cardDocuments(card, reads);
    expect(out.samples.map((s) => s.dossierId)).toEqual(ids.slice(2));
    expect(out.samples[0]).toMatchObject({ date: '2026-03-15', total: 3_002, invoiceNumber: 'F2026102' });
    expect(out).toMatchObject({ first: '2026-01-15', last: '2026-07-15', about: 'Vastrecht' });
    expect(
      cardDocuments(card, new Map([[ids[4] as string, read({ lines: ['Waterlevering Q2'] })]])).about,
    ).toBe('Waterlevering Q2');
    const digestCard = {
      administrationId: card.administrationId,
      counterpartyId: card.counterpartyId,
      name: card.name,
      invoices: card.documents,
      chosen: null,
      suggested: card.suggested,
      choices: ['energy', 'other'],
      ...out,
      card: supplierEntryKey(card),
    };
    expect(SupplierCard.safeParse(digestCard).success).toBe(true);
  });

  it('names nothing it couldn’t read, and nothing for a card without its documents', () => {
    const out = cardDocuments(card, new Map());
    expect(out).toMatchObject({ samples: [], about: null });
    const { dossiers: _, ...older } = card;
    expect(cardDocuments(older, new Map(ids.map((id) => [id, read()]))).samples).toEqual([]);
  });
});
