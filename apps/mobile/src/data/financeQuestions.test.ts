/**
 * Finance's questions on the phone: which To do items the phone answers in place and with which commands, which go to
 * the web, the order it asks them in, *Book all*, and the box's offers. Built over the demo world's To do, so the
 * cards are checked against data that parses with the contract.
 */
import type { FinanceBankAnswers, FinanceTodoItem } from '@whombat/core';
import { api } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { beforeAll, describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { DEMO_HOLDING, DEMO_TRADING } from '../fixtures/finance';
import { createFixtureServer } from '../fixtures/fixture-server';
import { createClock } from '../lib/time';
import { orderFinanceQuestions } from './financeQuestionOrder';
import {
  bookAllCount,
  bookAllSteps,
  financeQuestionCards,
  type QuestionCard,
  type QuestionInput,
  quickAnswerButtons,
  runBookAll,
  sameSupplierCard,
  sameWayCard,
  sureAnswerBody,
  suspenseAnswer,
  withQuickAnswers,
} from './financeQuestions';

const burrow = 'burrow-hq';
let input: QuestionInput;

beforeAll(async () => {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({ inner: createFixtureFetch(), now, assistant: false, finance: true });
  const client = demoClient(server.fetch, { validateResponses: true });
  const todo = await client.request(api.finance.todo, { params: { burrow }, query: {} });
  const admins = await client.request(api.finance.administrationsList, { params: { burrow } });
  if (todo.status !== 'ok' || admins.status !== 'ok') throw new Error('demo world');
  input = {
    items: todo.data.items,
    supplierCards: todo.data.supplierCards,
    businessGroups: todo.data.businessGroups,
    businesses: admins.data.administrations,
    today: now().toISOString().slice(0, 10),
    locale: 'en',
  };
});

const byKind = (cards: QuestionCard[], kind: QuestionCard['kind']) => cards.filter((c) => c.kind === kind);
const kinds = (card: QuestionCard | undefined) => card?.answers.map((a) => a.answer.kind);

describe('the phone’s Finance questions', () => {
  it('asks what is ready first, then the cards that settle the most, then the rest oldest first', () => {
    const cards = financeQuestionCards(input);
    const stages = cards.map((c) => c.stage);
    expect(stages.indexOf('card')).toBeGreaterThan(stages.lastIndexOf('ready'));
    expect(stages.indexOf('rest')).toBeGreaterThan(stages.lastIndexOf('card'));
    const cardClears = cards.filter((c) => c.stage === 'card').map((c) => c.clears);
    expect(cardClears).toEqual([...cardClears].sort((a, b) => b - a));
    const restDays = cards.filter((c) => c.stage === 'rest').map((c) => c.date ?? '9999');
    expect(restDays).toEqual([...restDays].sort());
  });

  it('answers the simple kinds in place and sends the rest to the web', () => {
    const cards = financeQuestionCards(input);
    expect(byKind(cards, 'ready')).toHaveLength(3);
    expect(byKind(cards, 'which_business')).toHaveLength(1);
    expect(byKind(cards, 'business_group')).toHaveLength(1);
    expect(byKind(cards, 'supplier')).toHaveLength(1);
    expect(byKind(cards, 'how_paid')).toHaveLength(1);
    expect(byKind(cards, 'payment')).toHaveLength(2);
    const web = byKind(cards, 'web');
    expect(web).toHaveLength(1);
    expect(web[0]?.native).toBe(false);
    expect(web[0]?.answers[0]?.answer).toEqual({ kind: 'web', path: '/finance/documents/fds_demolease' });
  });

  it('books a ready suggestion in one press, with Book all beside it naming every booking', () => {
    const ready = byKind(financeQuestionCards(input), 'ready');
    const first = ready[0];
    expect(kinds(first)).toEqual(['book', 'book_all']);
    // Three suggestions, and the payment that waits for Acme's invoice.
    expect(first?.answers[1]?.label).toContain('4');
    expect(bookAllCount(bookAllSteps(input.items))).toBe(4);
  });

  it('asks “Which business?” with the likeliest first, Private and Not an invoice', () => {
    const [which] = byKind(financeQuestionCards(input), 'which_business');
    expect(which?.answers.map((a) => a.id)).toEqual([
      `route:${DEMO_HOLDING}`,
      `route:${DEMO_TRADING}`,
      'private',
      'not_invoice',
    ]);
    expect(which?.answers[0]?.main).toBe(true);
  });

  it('answers a group of documents with one business for all of them', () => {
    const [group] = byKind(financeQuestionCards(input), 'business_group');
    const first = group?.answers[0]?.answer;
    expect(first?.kind).toBe('group');
    if (first?.kind === 'group') expect(first.body.dossiers).toHaveLength(3);
    expect(group?.answers.at(-1)?.answer).toMatchObject({
      kind: 'group',
      body: { answer: { to: 'private' } },
    });
  });

  it('offers a supplier card’s suggestion first and the plain choices behind Something else', () => {
    const [card] = byKind(financeQuestionCards(input), 'supplier');
    expect(card?.answers).toHaveLength(1);
    expect(card?.answers[0]?.answer).toMatchObject({
      kind: 'supplier',
      counterpartyId: 'fcp_democloud',
      body: { choice: 'hosting', expected: null },
    });
    expect(card?.more.map((m) => m.id)).not.toContain('supplier:hosting');
    expect(card?.more.length).toBeGreaterThan(0);
    expect(card?.clears).toBe(5);
  });

  it('asks how a receipt was paid with the answers the box offers for it', () => {
    const [paid] = byKind(financeQuestionCards(input), 'how_paid');
    expect(paid?.answers.map((a) => a.id)).toEqual([
      'item:own_money',
      'item:cash',
      'item:not_receipt',
      'item:later',
    ]);
  });

  it('puts a payment’s sure answer first, then the answers that need no form', () => {
    const payments = byKind(financeQuestionCards(input), 'payment');
    const tax = payments.find((p) => p.answers[0]?.id === 'sure');
    expect(tax?.answers[0]?.answer).toMatchObject({ kind: 'bank', body: { answer: 'vat' } });
    const own = payments.find((p) => p !== tax);
    expect(own?.answers.map((a) => a.id)).toEqual(['bank:own_transfer', 'bank:for_accountant']);
  });

  it('takes the box’s own quick answers once read, keeping the sure answer first', () => {
    const payments = byKind(financeQuestionCards(input), 'payment');
    const tax = payments.find((p) => p.answers[0]?.id === 'sure') as QuestionCard;
    const answers: Pick<
      FinanceBankAnswers,
      'bankLineId' | 'administrationName' | 'currentDraft' | 'choices'
    > = {
      bankLineId: tax.bankLineId as string,
      administrationName: 'Voorbeeld Holding',
      currentDraft: null,
      choices: [
        {
          answer: 'own_transfer',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: null,
          accountName: null,
        },
        {
          answer: 'vpb',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: null,
          accountName: null,
          defaultFiscalYear: { from: '2026-01-01', to: '2026-12-31' },
          fiscalYears: [],
        },
        {
          answer: 'decide_later',
          available: false,
          missingRole: null,
          skippedRole: false,
          accountCode: null,
          accountName: null,
        },
        {
          answer: 'current_account',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: null,
          accountName: null,
          balanceBefore: 0,
          balanceAfter: 0,
          interestNote: false,
          limitWarning: null,
        },
      ],
    };
    // A period or a year to pick is a form; an answer the box can't take now isn't offered.
    expect(quickAnswerButtons(answers).map((a) => a.id)).toEqual([
      'bank:own_transfer',
      'bank:current_account',
    ]);
    expect(quickAnswerButtons(answers)[1]?.label).toContain('Voorbeeld Holding');
    const merged = withQuickAnswers(tax, answers);
    expect(merged.answers.map((a) => a.id)).toEqual(['sure', 'bank:own_transfer', 'bank:current_account']);
    expect(merged.answers.filter((a) => a.main).map((a) => a.id)).toEqual(['sure']);
  });

  it('sends a payment before the books start, or in another currency, to the web', () => {
    const own = input.items.find((i) => i.kind === 'bank_line' && !i.sureAnswer) as FinanceTodoItem;
    const line = own.bankLine as NonNullable<FinanceTodoItem['bankLine']>;
    const before = {
      ...own,
      bankLine: { ...line, notes: [{ code: 'before_start' as const, canChangeStartDate: false }] },
    };
    const foreign = { ...own, key: 'b:usd', bankLine: { ...line, currency: 'USD' } };
    const cards = financeQuestionCards({
      ...input,
      items: [before as FinanceTodoItem, foreign],
      supplierCards: [],
      businessGroups: [],
    });
    expect(cards.map((c) => c.kind)).toEqual(['web', 'web']);
  });

  it('asks the accountant’s answer only of a business an accountant files for', () => {
    expect(suspenseAnswer('accountant')).toBe('for_accountant');
    expect(suspenseAnswer('whombat')).toBe('decide_later');
    expect(sureAnswerBody({ answer: 'decide_later', tax: 'dividend_tax', period: '2026-05' })).toEqual({
      answer: 'decide_later',
      expectedDraft: null,
    });
  });

  it('offers the same answer for the rest, with No sending nothing', () => {
    const way = sameWayCard({
      bankLineId: 'fbn_x',
      name: 'Example Trading B.V.',
      answer: { answer: 'own_transfer' },
      tax: null,
      bankLineIds: ['fbn_a', 'fbn_b'],
      waiting: 2,
    });
    expect(way?.title).toContain('Example Trading B.V.');
    expect(kinds(way ?? undefined)).toEqual(['same_way', 'no']);
    const supplier = sameSupplierCard('fds_x', {
      counterpartyId: 'fcp_x',
      name: null,
      answer: { to: 'private' },
      dossierIds: ['fds_y'],
      waiting: 1,
    });
    expect(kinds(supplier ?? undefined)).toEqual(['same_supplier', 'no']);
    expect(
      sameWayCard({
        bankLineId: 'fbn_x',
        name: null,
        answer: { answer: 'vat' },
        tax: 'vat',
        bankLineIds: [],
        waiting: 1,
      } as never),
    ).toBeNull();
  });

  it('reads in Dutch', () => {
    const cards = financeQuestionCards({ ...input, locale: 'nl' });
    expect(byKind(cards, 'which_business')[0]?.answers.find((a) => a.id === 'private')?.label).toBe('Privé');
  });
});

describe('Book all on the phone', () => {
  const steps = [
    {
      key: 'a',
      name: 'A',
      proposal: { id: 'fpp_a', version: 1 },
      after: [{ id: 'fpp_a2', version: 1, description: '' }],
    },
    { key: 'b', name: 'B', proposal: { id: 'fpp_b', version: 1 }, after: [] },
    { key: 'c', name: 'C', proposal: { id: 'fpp_c', version: 1 }, after: [] },
  ];

  it('books each with the payments after it, passing over one that now needs a look', async () => {
    const booked: string[] = [];
    const out = await runBookAll(
      steps,
      async (p) => {
        if (p.id === 'fpp_b') throw new Error('look');
        booked.push(p.id);
      },
      (e) => e instanceof Error && e.message === 'look',
    );
    expect(booked).toEqual(['fpp_a', 'fpp_a2', 'fpp_c']);
    expect(out).toEqual({ booked: 3, skipped: 1, stopped: null });
  });

  it('stops at a refusal it can’t pass over', async () => {
    const out = await runBookAll(
      steps,
      async (p) => {
        if (p.id === 'fpp_b') throw new Error('closed');
      },
      () => false,
    );
    expect(out.booked).toBe(2);
    expect(out.stopped?.name).toBe('B');
  });
});

describe('the order of the phone’s questions', () => {
  it('keeps ties in the order they came', () => {
    const cards = [
      { key: 'r1', stage: 'rest' as const, clears: 1, date: '2026-03-01' },
      { key: 'c1', stage: 'card' as const, clears: 2, date: null },
      { key: 'r0', stage: 'rest' as const, clears: 1, date: null },
      { key: 'c2', stage: 'card' as const, clears: 2, date: null },
      { key: 'y', stage: 'ready' as const, clears: 1, date: '2026-04-01' },
      { key: 'r2', stage: 'rest' as const, clears: 1, date: '2026-02-01' },
    ];
    expect(orderFinanceQuestions(cards).map((c) => c.key)).toEqual(['y', 'c1', 'c2', 'r2', 'r1', 'r0']);
  });
});
