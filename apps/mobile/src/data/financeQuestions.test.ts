/**
 * Finance's questions on the phone: which To do items the phone answers in place and with which commands, which go to
 * the web, the order it asks them in (the web's walk), *Book all*, a business's receipts at once, a party's payments at
 * once, a payment's last answer first, and the box's offers. Built over the demo world's To do, so the cards are
 * checked against data that parses with the contract.
 */
import { reviewEntries, reviewOrder } from '@whombat/client/finance/review';
import type {
  FinanceBankAnswers,
  FinanceInvoiceGroup,
  FinanceItemAsk,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinancePaymentRuleWait,
  FinanceReceiptGroup,
  FinanceTodoItem,
} from '@whombat/core';
import { api } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { beforeAll, describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { DEMO_HOLDING, DEMO_TRADING } from '../fixtures/finance';
import { createFixtureServer } from '../fixtures/fixture-server';
import { mobileTranslator } from '../i18n/translate';
import { createClock } from '../lib/time';
import { financeDayMonth, financeMoney } from './financeFormat';
import { invoiceGroupRefusals } from './financeItemGroups';
import { orderFinanceQuestions } from './financeQuestionOrder';
import {
  bookAllCount,
  bookAllSteps,
  financeQuestionCards,
  paymentGroupRefusals,
  type QuestionCard,
  type QuestionInput,
  quickAnswerButtons,
  runBookAll,
  sameSupplierCard,
  sameSupplierChanged,
  sameWayCard,
  sureAnswerBody,
  sureAnswerLabel,
  suspenseAnswer,
  withQuickAnswers,
} from './financeQuestions';

const burrow = 'burrow-hq';
const { t, tp } = mobileTranslator('en');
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
    receiptGroups: todo.data.receiptGroups,
    invoiceGroups: todo.data.invoiceGroups,
    paymentGroups: todo.data.paymentGroups,
    vatLines: todo.data.vatLines,
    // The demo world is today's box: receipts' cards, the business card and a supplier's invoices' card.
    cardOn: true,
    invoiceGroupsOn: true,
    businesses: admins.data.administrations,
    today: now().toISOString().slice(0, 10),
    locale: 'en',
  };
});

const byKind = (cards: QuestionCard[], kind: QuestionCard['kind']) => cards.filter((c) => c.kind === kind);
const kinds = (card: QuestionCard | undefined) => card?.answers.map((a) => a.answer.kind);

describe('the phone’s Finance questions', () => {
  it('walks To do in the web’s own order, with what it can’t answer in place last', () => {
    const cards = financeQuestionCards(input);
    const web = reviewOrder(
      reviewEntries({
        items: input.items,
        bookAll: null,
        supplierCards: input.supplierCards ?? [],
        businessGroups: input.businessGroups ?? [],
        receiptGroups: input.receiptGroups ?? [],
        invoiceGroups: input.invoiceGroups ?? [],
        paymentGroups: input.paymentGroups ?? [],
      }),
      input.vatLines,
    ).map((e) => e.key);
    const here = cards.filter((c) => c.native).map((c) => c.key);
    expect(here).toEqual(web.filter((key) => here.includes(key)));
    // Ready first, then the cards by how much they clear: a supplier's 5 invoices (the older first) and the supplier
    // (3 invoices, 2 payments), a party's 4 payments and a business's 4 receipts, the 3 documents for one person.
    expect(cards.slice(0, 8).map((c) => c.kind)).toEqual([
      'ready',
      'ready',
      'ready',
      'invoice_group',
      'supplier',
      'payment_group',
      'receipt_group',
      'business_group',
    ]);
    const native = cards.map((c) => c.native);
    expect(native.indexOf(false)).toBeGreaterThan(native.lastIndexOf(true));
  });

  it('leaves out what only a later statement or document settles, as the web’s walk does', () => {
    const overdue = {
      ...(input.items[0] as FinanceTodoItem),
      key: 'o:fds_late',
      kind: 'overdue_invoice',
      group: 'look',
    } as FinanceTodoItem;
    const cards = financeQuestionCards({ ...input, items: [...input.items, overdue] });
    expect(cards.map((c) => c.key)).not.toContain('o:fds_late');
  });

  it('answers the simple kinds in place and sends the rest to the web', () => {
    const cards = financeQuestionCards(input);
    expect(byKind(cards, 'ready')).toHaveLength(3);
    expect(byKind(cards, 'which_business')).toHaveLength(1);
    expect(byKind(cards, 'business_group')).toHaveLength(1);
    expect(byKind(cards, 'supplier')).toHaveLength(1);
    expect(byKind(cards, 'how_paid')).toHaveLength(1);
    expect(byKind(cards, 'payment')).toHaveLength(3);
    expect(byKind(cards, 'payment_group')).toHaveLength(2);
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

  it('offers Private for one document only at the version To do showed, saying what it does to later invoices', () => {
    const [which] = byKind(financeQuestionCards(input), 'which_business');
    const item = input.items.find((i) => i.key === which?.key) as FinanceTodoItem;
    const shown = item.dossier?.version;
    expect(shown).toBeGreaterThan(0);
    expect(which?.answers.find((a) => a.id === 'private')?.answer).toEqual({
      kind: 'private',
      dossierId: item.dossier?.id,
      expectedVersion: shown,
    });
    expect(which?.notes).toEqual([t('finance.which.privateNote')]);
    // A screen reader hears the note with the button, before the press.
    expect(which?.answers.find((a) => a.id === 'private')?.spokenHint).toBe(t('finance.which.privateNote'));
    const cardOf = (dossier: object) =>
      byKind(
        financeQuestionCards({
          ...input,
          items: input.items.map((i) => (i.key === item.key ? ({ ...i, dossier } as FinanceTodoItem) : i)),
        }),
        'which_business',
      )[0];
    // A box that doesn't say the version: Private waits for the document's page on the web, which explains it.
    const { version: _, ...unversioned } = item.dossier as NonNullable<FinanceTodoItem['dossier']>;
    const older = cardOf(unversioned);
    expect(older?.answers.map((a) => a.id)).not.toContain('private');
    expect(older?.notes).toBeUndefined();
    // A sale's Private marks no supplier: no note about later invoices.
    const sale = cardOf({ ...item.dossier, kind: 'sales_invoice' });
    expect(sale?.answers.map((a) => a.id)).toContain('private');
    expect(sale?.notes).toBeUndefined();
    expect(sale?.answers.find((a) => a.id === 'private')?.spokenHint).toBeUndefined();
    // Nor does one whose supplier wasn't read.
    const unread = cardOf({ ...item.dossier, counterpartyName: null });
    expect(unread?.answers.map((a) => a.id)).toContain('private');
    expect(unread?.notes).toBeUndefined();
    expect(unread?.answers.find((a) => a.id === 'private')?.spokenHint).toBeUndefined();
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
    expect(card?.review.clears).toBe(5);
    expect(card?.answers[0]?.hint).toBe(t('finance.supplier.from.invoice_words', { word: 'Hosting' }));
  });

  it('offers Private for a supplier only with the note that its later invoices are left alone too', () => {
    const [supplier] = input.supplierCards ?? [];
    const options = [
      ...(supplier?.options ?? []).filter((o) => o.choice !== 'private'),
      { choice: 'private' as const, accountCode: null, accountName: '' },
    ];
    const dossiers = [
      { id: 'fds_shop1', version: 2 },
      { id: 'fds_shop2', version: 1 },
    ];
    const cardWith = (extra: object) =>
      byKind(
        financeQuestionCards({
          ...input,
          supplierCards: [{ ...supplier, options, dossiers, ...extra } as never],
        }),
        'supplier',
      )[0];
    const note = tp('finance.supplier.privateNote', 2);
    // Private the owner chose for it in another business: its button sends the invoices as shown, by Private's own
    // name, and the note says what it does now and later.
    const suggested = cardWith({ suggested: 'private', suggestedFrom: 'other_business' });
    expect(suggested?.answers[0]).toMatchObject({
      label: t('finance.supplier.c.private'),
      main: true,
      answer: { body: { choice: 'private', dossiers } },
    });
    expect(suggested?.notes).toEqual([note]);
    expect(suggested?.answers[0]?.spokenHint).toBe(note);
    // Private only from Whombat's list of suppliers it knows is no advice: every choice alike, none the main one.
    const guessed = cardWith({ suggested: 'private', suggestedFrom: 'known_supplier' });
    expect(guessed?.answers.map((a) => a.id)).toContain('supplier:private');
    expect(guessed?.answers.some((a) => a.main)).toBe(false);
    expect(guessed?.notes).toEqual([note]);
    // Every choice at once: Private among them, with the note.
    const none = cardWith({ suggested: null, suggestedFrom: undefined });
    expect(none?.answers.map((a) => a.id)).toContain('supplier:private');
    expect(none?.notes).toEqual([note]);
    expect(none?.answers.find((a) => a.id === 'supplier:private')?.spokenHint).toBe(note);
    expect(none?.answers.find((a) => a.id !== 'supplier:private')?.spokenHint).toBeUndefined();
    // Another suggestion first: Private isn't folded under More, where no note would show.
    const other = cardWith({ suggested: 'hosting' });
    expect(other?.more.map((m) => m.id)).not.toContain('supplier:private');
    expect(other?.notes).toBeUndefined();
    // A supplier's documents said private together: the group card says so too; a person's group marks nobody.
    const [base] = input.businessGroups ?? [];
    const groupBy = (by: 'supplier' | 'addressee') =>
      byKind(
        financeQuestionCards({ ...input, businessGroups: [{ ...base, by } as never] }),
        'business_group',
      )[0];
    expect(groupBy('supplier')?.notes).toHaveLength(1);
    expect(groupBy('addressee')?.notes).toBeUndefined();
    const groupPrivate = (by: 'supplier' | 'addressee') =>
      groupBy(by)?.answers.find((a) => a.id === 'group:private')?.spokenHint;
    expect(groupPrivate('supplier')).toBe(groupBy('supplier')?.notes?.[0]);
    expect(groupPrivate('addressee')).toBeUndefined();
  });

  it('names a supplier’s choice left to sort out as a payment of that business does', () => {
    const [supplier] = input.supplierCards ?? [];
    const options = [
      ...(supplier?.options ?? []).filter((o) => o.choice !== 'for_accountant'),
      { choice: 'for_accountant' as const, accountCode: '1990', accountName: 'To sort out' },
    ];
    const labelFor = (officialFiler: 'whombat' | 'accountant') =>
      byKind(
        financeQuestionCards({
          ...input,
          businesses: input.businesses.map((b) =>
            b.id === supplier?.administrationId ? { ...b, officialFiler } : b,
          ),
          supplierCards: [{ ...supplier, options, suggested: null, suggestedFrom: undefined } as never],
        }),
        'supplier',
      )[0]?.answers.find((a) => a.id === 'supplier:for_accountant')?.label;
    expect(labelFor('whombat')).toBe(t('finance.ans.decide_later'));
    expect(labelFor('accountant')).toBe(t('finance.supplier.c.for_accountant'));
  });

  it('says where a supplier’s suggestion comes from, in the web’s words', () => {
    const [supplier] = input.supplierCards ?? [];
    const hint = (extra: object) =>
      byKind(
        financeQuestionCards({ ...input, supplierCards: [{ ...supplier, ...extra } as never] }),
        'supplier',
      )[0]?.answers[0]?.hint;
    expect(hint({ suggestedFrom: 'known_supplier' })).toBe(t('finance.supplier.from.known_supplier'));
    expect(hint({ suggestedFrom: 'other_business' })).toBe(t('finance.supplier.from.other_business'));
    expect(hint({ suggestedFrom: 'invoice_words', suggestedWord: 'Hosting' })).toContain('“Hosting”');
    // An older box's suggestion is the owner's own choice elsewhere.
    expect(hint({ suggestedFrom: undefined, suggestedWord: undefined })).toBe(
      t('finance.supplier.suggested'),
    );
  });

  it('asks how a receipt was paid with the business card first on today’s box', () => {
    const [paid] = byKind(financeQuestionCards(input), 'how_paid');
    expect(paid?.answers.map((a) => a.id)).toEqual([
      'item:card',
      'item:own_money',
      'item:cash',
      'item:not_receipt',
      'item:later',
    ]);
    expect(paid?.answers[0]).toMatchObject({
      main: true,
      answer: { kind: 'item', body: { answer: 'card' } },
    });
    // An older box doesn't know the card.
    const [older] = byKind(financeQuestionCards({ ...input, cardOn: false }), 'how_paid');
    expect(older?.answers.map((a) => a.id)).toEqual([
      'item:own_money',
      'item:cash',
      'item:not_receipt',
      'item:later',
    ]);
  });

  it('puts the answer the owner already gave first, and says so', () => {
    const asked = input.items.find((i) => i.itemAsk) as FinanceTodoItem;
    const said = {
      ...asked,
      itemAsk: { ...(asked.itemAsk as FinanceItemAsk), said: 'cash', fuelVat: 900 },
    } as FinanceTodoItem;
    const [paid] = byKind(financeQuestionCards({ ...input, items: [said] }), 'how_paid');
    expect(paid?.answers.map((a) => a.id)).toEqual([
      'item:cash',
      'item:card',
      'item:own_money',
      'item:own_money:vat',
      'item:not_receipt',
      'item:later',
    ]);
    // The sentence says what the owner said, rather than the statements' last day.
    const [unsaid] = byKind(financeQuestionCards(input), 'how_paid');
    expect(paid?.question).not.toBe(unsaid?.question);
    expect(paid?.question).not.toContain(financeDayMonth(asked.itemAsk?.statementsThrough as string, 'en'));
  });

  it('asks how it was paid in the sentence its page says: the business, amount, shop and statements’ last day', () => {
    const asked = input.items.find((i) => i.itemAsk) as FinanceTodoItem;
    const ask = asked.itemAsk as FinanceItemAsk;
    const business = input.businesses.find((b) => b.id === asked.administrationId)?.name as string;
    const [paid] = byKind(financeQuestionCards(input), 'how_paid');
    const facts = [
      business,
      financeMoney(ask.open, ask.currency, 'en'),
      ask.counterpartyName as string,
      financeDayMonth(ask.statementsThrough as string, 'en'),
    ];
    for (const fact of facts) expect(paid?.question).toContain(fact);
    // A card payment that looks like it: its amount and the card's own day, booked with one press.
    const paidBy = {
      id: 'fbl_x',
      administrationId: asked.administrationId as string,
      bookingDate: '2026-07-28',
      amount: -ask.open,
      currency: ask.currency,
      counterpartyName: null,
      description:
        'EXAMPLE PARKING UTRECHT NLD 26-07-2026 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001',
    };
    const pair = {
      bankLine: paidBy,
      proposal: null,
      item: { itemRef: ask.itemRef, side: 'payable', open: ask.open },
    };
    const looks = { ...asked, itemAsk: { ...ask, paidBy }, pair } as unknown as FinanceTodoItem;
    const [card] = byKind(financeQuestionCards({ ...input, items: [looks] }), 'how_paid');
    expect(card?.question).toContain(financeMoney(ask.open, ask.currency, 'en'));
    expect(card?.question).toContain(financeDayMonth('2026-07-26', 'en'));
    expect(card?.answers.map((a) => a.id)).toEqual(['pair']);
  });

  it('answers a business’s receipts all at once with Business card, My own money or Cash', () => {
    const [card] = byKind(financeQuestionCards(input), 'receipt_group');
    const group = input.receiptGroups?.[0] as FinanceReceiptGroup;
    expect(card?.title).toBe(tp('finance.rg.title', 4));
    expect(card?.answers.map((a) => a.id)).toEqual(['items:card', 'items:own_money', 'items:cash']);
    // The three look alike, as on the web's card: the bank shows no payment, so none of them is advice.
    expect(card?.answers.filter((a) => a.main)).toEqual([]);
    // Every receipt it stands for, each with its item and the open amount shown.
    expect(card?.answers[1]?.answer).toEqual({
      kind: 'items',
      body: {
        answer: 'own_money',
        items: group.receipts.map((r) => ({
          administrationId: group.administrationId,
          dossierId: r.dossierId,
          itemRef: r.itemRef,
          open: r.open,
        })),
      },
    });
    // The first three by name, the fourth behind “and 1 more”, which opens every receipt the answer changes.
    expect(card?.list?.map((r) => r.key)).toEqual(group.receipts.slice(0, 3).map((r) => r.dossierId));
    expect(card?.listMore).toBe(tp('finance.rg.andMore', 1));
    const sent = card?.answers[0]?.answer;
    expect(card?.listAll?.map((r) => r.key)).toEqual(
      sent?.kind === 'items' ? sent.body.items.map((i) => i.dossierId) : [],
    );
    // The fuel receipt's VAT said.
    expect(card?.notes).toContain(tp('finance.rg.fuelVat', 1));
    // Leaving some out is the web's.
    expect(card?.webLabel).toBe(t('finance.rg.web'));
    expect(card?.web).toBe(`/finance/todo?admin=${DEMO_TRADING}`);
  });

  it('counts on a receipts’ card exactly the receipts its answer changes', () => {
    const group = input.receiptGroups?.[0] as FinanceReceiptGroup;
    // A box that counts more than it lists: the title and the question count only what one press answers.
    const [card] = byKind(
      financeQuestionCards({ ...input, receiptGroups: [{ ...group, count: group.receipts.length + 2 }] }),
      'receipt_group',
    );
    expect(card?.title).toBe(tp('finance.rg.title', group.receipts.length));
    expect(card?.listAll).toHaveLength(group.receipts.length);
    expect(card?.notes).toContain(tp('finance.rg.later', 2));
  });

  it('keeps My own money off while one of the receipts can’t take it', () => {
    const group = input.receiptGroups?.[0] as FinanceReceiptGroup;
    const [first, ...rest] = group.receipts;
    const blocked = {
      ...group,
      receipts: [{ ...(first as FinanceItemAsk), ownMoney: null, ownMoneyBlocked: 'no_account' }, ...rest],
    } as FinanceReceiptGroup;
    const [card] = byKind(financeQuestionCards({ ...input, receiptGroups: [blocked] }), 'receipt_group');
    expect(card?.answers.find((a) => a.id === 'items:own_money')?.disabled).toBe(true);
    expect(card?.answers.find((a) => a.id === 'items:card')?.disabled).toBeUndefined();
    expect(card?.notes).toContain(t('finance.paid.blocked.no_account'));
  });

  it('shows no receipts’ card for an older box', () => {
    expect(byKind(financeQuestionCards({ ...input, cardOn: false }), 'receipt_group')).toEqual([]);
  });

  it('asks a supplier’s invoices at once with own money or Not paid yet, naming its business', () => {
    const [card] = byKind(financeQuestionCards(input), 'invoice_group');
    const group = input.invoiceGroups?.[0] as FinanceInvoiceGroup;
    expect(card?.title).toBe(group.name);
    expect(card?.facts.join(' ')).toContain(tp('finance.ig.count', 5));
    expect(card?.facts.join(' ')).toContain('Voorbeeld Holding');
    // No cash box in Holding: one press never adds one for many invoices. None is advice.
    expect(card?.answers.map((a) => a.id)).toEqual(['invoices:own_money', 'invoices:later']);
    expect(card?.answers.filter((a) => a.main)).toEqual([]);
    const sent = card?.answers[0]?.answer;
    expect(sent?.kind).toBe('invoices');
    if (sent?.kind !== 'invoices') return;
    expect(sent.body).toEqual({
      answer: 'own_money',
      items: group.invoices.map((r) => ({
        administrationId: group.administrationId,
        dossierId: r.dossierId,
        itemRef: r.itemRef,
        open: r.open,
      })),
    });
    // The oldest three by number, the rest behind “and 2 more”.
    expect(card?.list?.map((r) => r.name)).toEqual(group.invoices.slice(0, 3).map((r) => r.invoiceNumber));
    expect(card?.listAll).toHaveLength(5);
    expect(sent.names[group.invoices[0]?.dossierId ?? '']).toBe(group.invoices[0]?.invoiceNumber);
    expect(card?.web).toBe(`/finance/todo?admin=${DEMO_HOLDING}`);
    // A row that still names one of them (read between two changes) is asked in the card only.
    const row = input.items.find((i) => i.itemAsk) as FinanceTodoItem;
    const stray = {
      ...row,
      key: 'i:stray',
      itemAsk: { ...(row.itemAsk as FinanceItemAsk), dossierId: group.invoices[0]?.dossierId },
    } as FinanceTodoItem;
    const keys = (items: FinanceTodoItem[]) => financeQuestionCards({ ...input, items }).map((c) => c.key);
    expect(keys([stray])).not.toContain('i:stray');
    expect(keys([{ ...stray, itemAsk: row.itemAsk } as FinanceTodoItem])).toContain('i:stray');
  });

  it('offers the business’s cash only where it has a cash box, and keeps own money off while one can’t take it', () => {
    const group = input.invoiceGroups?.[0] as FinanceInvoiceGroup;
    const [first, ...rest] = group.invoices;
    const cash = { accountCode: '1000', accountName: 'Kas' };
    const changed = {
      ...group,
      invoices: [
        { ...(first as FinanceItemAsk), ownMoney: null, ownMoneyBlocked: 'no_account', cashAccount: cash },
        ...rest.map((r) => ({ ...r, cashAccount: cash })),
      ],
    } as FinanceInvoiceGroup;
    const [card] = byKind(financeQuestionCards({ ...input, invoiceGroups: [changed] }), 'invoice_group');
    expect(card?.answers.map((a) => a.id)).toEqual(['invoices:own_money', 'invoices:cash', 'invoices:later']);
    expect(card?.answers.find((a) => a.id === 'invoices:own_money')?.disabled).toBe(true);
    expect(card?.answers.find((a) => a.id === 'invoices:cash')?.disabled).toBeUndefined();
    expect(card?.notes).toContain(t('finance.paid.blocked.no_account'));
  });

  it('names an invoice that changed meanwhile by its number', () => {
    const group = input.invoiceGroups?.[0] as FinanceInvoiceGroup;
    const [card] = byKind(financeQuestionCards(input), 'invoice_group');
    const sent = card?.answers[1]?.answer;
    if (sent?.kind !== 'invoices') throw new Error('no invoices answer');
    const changed = group.invoices[1] as FinanceItemAsk;
    const said = invoiceGroupRefusals(
      { done: 4, refused: [{ dossierId: changed.dossierId, code: 'conflict', reason: 'paid_by_line' }] },
      'later',
      sent.names,
    );
    expect(said?.title).toBe(tp('finance.ig.laterDone', 4));
    expect(said?.body).toContain(changed.invoiceNumber as string);
    expect(invoiceGroupRefusals({ done: 5, refused: [] }, 'later', sent.names)).toBeNull();
  });

  it('shows no invoices’ card for an older box, and asks its invoices one by one there', () => {
    expect(byKind(financeQuestionCards({ ...input, invoiceGroupsOn: false }), 'invoice_group')).toEqual([]);
  });

  it('puts a payment’s sure answer first, then the answers that need no form', () => {
    const payments = byKind(financeQuestionCards(input), 'payment');
    const tax = payments.find((p) => p.answers[0]?.id === 'sure');
    expect(tax?.answers[0]?.answer).toMatchObject({ kind: 'bank', body: { answer: 'vat' } });
    const own = payments.find((p) => p !== tax && !p.answers.some((a) => a.id === 'last'));
    expect(own?.answers.map((a) => a.id)).toEqual(['bank:own_transfer', 'bank:for_accountant']);
  });

  it('draws no answer as the main one on a payment Whombat knows nothing of', () => {
    const payments = byKind(financeQuestionCards(input), 'payment');
    const own = payments.find(
      (p) => !p.answers.some((a) => a.id === 'sure' || a.id === 'last' || a.id === 'pair'),
    ) as QuestionCard;
    expect(own.answers.length).toBeGreaterThan(1);
    expect(own.answers.filter((a) => a.main)).toEqual([]);
    // Nor once the box's own list is read: its first quick answer is a choice like the others, not advice.
    const choice = (answer: string) => ({
      answer,
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: null,
      accountName: null,
    });
    const read = withQuickAnswers(own, {
      bankLineId: own.bankLineId as string,
      administrationName: 'Voorbeeld Holding',
      currentDraft: null,
      choices: [choice('own_transfer'), choice('money_to_you'), choice('for_accountant')] as never,
    });
    expect(read.answers.map((a) => a.id)).toEqual([
      'bank:own_transfer',
      'bank:money_to_you',
      'bank:for_accountant',
    ]);
    expect(read.answers.filter((a) => a.main)).toEqual([]);
    // The party's last answer, given only as the box lists it, is the main one once it leads the list.
    const known = withQuickAnswers(
      { ...own, suggested: 'money_to_you' },
      {
        bankLineId: own.bankLineId as string,
        administrationName: 'Voorbeeld Holding',
        currentDraft: null,
        choices: [choice('own_transfer'), choice('money_to_you')] as never,
      },
    );
    expect(known.answers.filter((a) => a.main).map((a) => a.id)).toEqual(['bank:money_to_you']);
  });

  it('draws only the invoice a payment pays as the main answer when the rest is on the web', () => {
    const asked = input.items.find((i) => i.kind === 'bank_line' && !i.sureAnswer) as FinanceTodoItem;
    const line = asked.bankLine as NonNullable<FinanceTodoItem['bankLine']>;
    const paired = {
      ...asked,
      paymentHint: null,
      bankLine: { ...line, canAnswer: false },
      pair: {
        bankLine: line,
        proposal: null,
        item: { itemRef: 'fit_x', side: 'payable', open: Math.abs(line.amount) },
        dossier: { id: 'fds_x', invoiceNumber: 'INV-7' },
      },
    } as unknown as FinanceTodoItem;
    const [card] = financeQuestionCards({
      ...input,
      items: [paired],
      supplierCards: [],
      businessGroups: [],
      receiptGroups: [],
      invoiceGroups: [],
      paymentGroups: [],
    });
    expect(card?.answers.map((a) => a.id)).toEqual(['pair', 'web']);
    expect(card?.answers.filter((a) => a.main).map((a) => a.id)).toEqual(['pair']);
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

  it('offers a cost in one press when the box starts it at an account, once and first where the box puts it', () => {
    const cost = (answer: 'receipt_lost' | 'no_receipt_kind', accountCode: string | null) => ({
      answer,
      available: true,
      accountCode,
      accountName: accountCode ? 'Software en abonnementen' : null,
      accounts: [{ code: '4220', name: 'Software en abonnementen' }],
    });
    const own = {
      answer: 'own_transfer' as const,
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: null,
      accountName: null,
    };
    const read = (choices: FinanceBankAnswers['choices']) =>
      quickAnswerButtons({
        bankLineId: 'fbl_x',
        administrationName: 'Voorbeeld Holding',
        currentDraft: null,
        choices,
      });
    const buttons = read([cost('receipt_lost', '4220'), cost('no_receipt_kind', '4220'), own]);
    expect(buttons.map((a) => a.id)).toEqual(['bank:cost', 'bank:own_transfer']);
    expect(buttons[0]).toMatchObject({
      label: 'Software en abonnementen',
      answer: { kind: 'bank', body: { answer: 'receipt_lost', accountCode: '4220' } },
    });
    // Without an account to start at, the account is chosen on the web.
    expect(read([cost('receipt_lost', null), own]).map((a) => a.id)).toEqual(['bank:own_transfer']);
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
      receiptGroups: [],
      invoiceGroups: [],
      paymentGroups: [],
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

  it('names payroll tax for the accountant by its tax and month, not as dividend tax', () => {
    const payroll = { answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' } as const;
    const en = sureAnswerLabel(payroll, 'en');
    expect(en).toContain('Payroll tax');
    expect(en).toContain('2026');
    expect(en).not.toBe(sureAnswerLabel({ ...payroll, tax: 'dividend_tax' }, 'en'));
    expect(en).not.toBe(sureAnswerLabel({ ...payroll, answer: 'decide_later' }, 'en'));
    expect(sureAnswerLabel(payroll, 'nl')).toContain('Loonheffing');
    expect(sureAnswerBody(payroll)).toEqual({ answer: 'for_accountant', expectedDraft: null });
  });

  it('names a salary for the accountant by its month, and an own transfer by the menu’s words', () => {
    const salary = { answer: 'for_accountant', tax: 'net_salary', period: '2026-06' } as const;
    const en = sureAnswerLabel(salary, 'en');
    expect(en).toContain('Net salary');
    expect(en).toContain('2026');
    expect(en).not.toBe(sureAnswerLabel({ ...salary, answer: 'decide_later' }, 'en'));
    expect(sureAnswerLabel(salary, 'nl')).toContain('Nettoloon');
    expect(sureAnswerLabel({ answer: 'own_transfer' }, 'en')).toBe('Between my own accounts');
    expect(sureAnswerBody({ answer: 'own_transfer' })).toEqual({
      answer: 'own_transfer',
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
    const offer = {
      counterpartyId: 'fcp_x',
      name: null,
      answer: { to: 'private' as const },
      dossierIds: ['fds_y'],
      versions: [3],
      waiting: 1,
    };
    const supplier = sameSupplierCard('fds_x', offer);
    expect(kinds(supplier ?? undefined)).toEqual(['same_supplier', 'no']);
    // The yes sends back the version the box listed, so a document read again since is left as it is.
    expect(supplier?.answers[0]?.answer).toMatchObject({ body: { dossierIds: ['fds_y'], versions: [3] } });
    // A box that doesn't say the versions gets no Private for the others; a business still goes.
    const { versions: _versions, ...unversioned } = offer;
    expect(sameSupplierCard('fds_x', unversioned)).toBeNull();
    const business = { ...unversioned, answer: { to: 'business' as const, administrationId: 'fad_x' } };
    expect(kinds(sameSupplierCard('fds_x', business) ?? undefined)).toEqual(['same_supplier', 'no']);
    // A yes that left every invoice it sent because they changed since: the next card says so, not “0 answered”.
    const changed = sameSupplierChanged(['fds_y'], { done: 0, left: 1, next: offer });
    expect(changed).toBe(1);
    expect(sameSupplierCard('fds_x', offer, 'en', changed)?.question).toBe(
      tp('finance.same.supplierChanged', 1),
    );
    expect(sameSupplierCard('fds_x', offer)?.question).toBe(t('finance.same.supplierLine'));
    // One that arrived since, or a yes that did some: as before.
    expect(sameSupplierChanged(['fds_z'], { done: 0, left: 1, next: offer })).toBe(0);
    expect(sameSupplierChanged(['fds_y', 'fds_z'], { done: 1, left: 1, next: offer })).toBe(0);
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

  it('answers a party’s payments at once with its last answer, beside “Also for new payments”', () => {
    const [card] = byKind(financeQuestionCards(input), 'payment_group');
    const group = input.paymentGroups?.[0] as FinancePaymentGroup;
    expect(card?.native).toBe(true);
    expect(card?.title).toBe('Example Mobile B.V.');
    expect(card?.review).toMatchObject({ kind: 'payment_group', clears: 4, date: group.from });
    expect(card?.facts).toContain(t('finance.pg.last', { answer: 'Phone and internet' }));
    expect(card?.facts.some((f) => f.startsWith(tp('finance.pg.count', 4)))).toBe(true);
    // The newest three, the oldest behind “and 1 more”; the one press answers every payment the group lists, and the
    // owner can open them all first.
    expect(card?.list?.map((r) => r.key)).toEqual(group.lines.slice(-3).map((l) => l.id));
    expect(card?.listMore).toBe(tp('finance.pg.andMore', 1));
    expect(card?.listAll?.map((r) => r.key)).toEqual(group.lines.map((l) => l.id));
    expect(card?.answers).toHaveLength(1);
    expect(card?.answers[0]).toMatchObject({
      label: 'Phone and internet',
      main: true,
      answer: {
        kind: 'bank_group',
        bankLineId: group.line.id,
        body: {
          body: { answer: 'no_receipt_kind', accountCode: '4520', expectedDraft: null },
          bankLineIds: group.lines.map((l) => l.id),
        },
      },
    });
    // The rule only by the owner's own switch: nothing in the body until then.
    const first = card?.answers[0]?.answer;
    if (first?.kind === 'bank_group') expect(first.body.remember).toBeUndefined();
    expect(card?.remember?.label).toBe(t('finance.pg.remember', { name: 'Example Mobile B.V.' }));
    expect(card?.webLabel).toBe(t('finance.pg.web'));
    expect(card?.web).toBe(`/finance/todo?admin=${DEMO_TRADING}`);
  });

  it('opens a group on the web when its party has no answer one press gives', () => {
    const cards = byKind(financeQuestionCards(input), 'payment_group');
    const shop = cards.find((c) => !c.native);
    // A card payment's group by its shop and place, in plain capitals.
    expect(shop?.title).toBe('Voorbeeld Bakkerij, Utrecht');
    expect(shop?.answers.map((a) => a.answer)).toEqual([
      { kind: 'web', path: `/finance/todo?admin=${DEMO_HOLDING}` },
    ]);
    expect(shop?.notes).toEqual([t('finance.pg.webOnly')]);
    expect(shop?.remember).toBeUndefined();
    // Each payment by its day and the card's moment.
    expect(shop?.list?.every((r) => r.note?.startsWith('card · '))).toBe(true);
    // A last answer that needs a period (VAT) is a form too.
    const group = input.paymentGroups?.[0] as FinancePaymentGroup;
    const vat = {
      ...group,
      hint: {
        ...group.hint,
        last: { answer: { answer: 'vat' as const }, accountName: null, on: '2026-10-01' },
      },
    };
    const [asked] = byKind(financeQuestionCards({ ...input, paymentGroups: [vat] }), 'payment_group');
    expect(asked?.native).toBe(false);
  });

  it('never offers Decide later as a rule', () => {
    const group = input.paymentGroups?.[0] as FinancePaymentGroup;
    const later = {
      ...group,
      hint: {
        ...group.hint,
        last: { answer: { answer: 'decide_later' as const }, accountName: null, on: '2026-10-01' },
      },
    };
    const [card] = byKind(financeQuestionCards({ ...input, paymentGroups: [later] }), 'payment_group');
    expect(card?.answers[0]?.label).toBe(t('finance.ans.decide_later'));
    expect(card?.remember).toBeUndefined();
  });

  it('draws a group’s answer as the main button only when Whombat knows it, as a single payment’s', () => {
    const group = input.paymentGroups?.[0] as FinancePaymentGroup;
    const mainOf = (hint: Partial<FinancePaymentHint>) =>
      byKind(
        financeQuestionCards({ ...input, paymentGroups: [{ ...group, hint: { ...group.hint, ...hint } }] }),
        'payment_group',
      )[0]?.answers[0]?.main;
    const last = group.hint.last as NonNullable<FinancePaymentHint['last']>;
    const rule = (waits: FinancePaymentRuleWait) => ({
      rule: { id: 'fbr_demo', answer: last.answer, accountName: last.accountName, waits },
    });
    // The party's last answer, and a rule that only came after the payment: advice.
    expect(mainOf({})).toBe(true);
    expect(mainOf(rule('earlier'))).toBe(true);
    // A rule that held the payment back, Decide later, or an invoice that now asks: first, in the plain look.
    expect(mainOf(rule('amount'))).toBe(false);
    expect(mainOf({ last: { ...last, answer: { answer: 'decide_later' } } })).toBe(false);
    expect(mainOf({ invoice: { name: 'Example Mobile', asksOn: input.today } })).toBe(false);
  });

  it('shows no payment groups without them, and asks a grouped payment only in its group', () => {
    expect(byKind(financeQuestionCards({ ...input, paymentGroups: undefined }), 'payment_group')).toEqual([]);
    const group = input.paymentGroups?.[0] as FinancePaymentGroup;
    const row = {
      ...(input.items.find((i) => i.kind === 'bank_line' && !i.sureAnswer) as FinanceTodoItem),
      key: `b:${group.line.id}`,
      bankLine: group.line,
    };
    const cards = financeQuestionCards({ ...input, items: [...input.items, row] });
    expect(cards.map((c) => c.key)).not.toContain(row.key);
  });

  it('names the payments a group’s answer left in To do, each with why', () => {
    const group = input.paymentGroups?.[0] as FinancePaymentGroup;
    const [oldest] = group.lines;
    expect(paymentGroupRefusals({ done: 4, refused: [] }, group.lines, 'EUR', 'en')).toBeNull();
    const told = paymentGroupRefusals(
      {
        done: 2,
        refused: [
          { bankLineId: oldest?.id as string, code: 'not_ready', reason: 'document_fits' },
          { bankLineId: 'fbn_gone', code: 'not_found', reason: null },
          { bankLineId: 'fbn_new', code: 'refused', reason: 'something_new' },
        ],
      },
      group.lines,
      'EUR',
      'en',
    );
    expect(told?.title).toBe(tp('finance.pg.done', 2));
    expect(told?.body).toContain(tp('finance.pg.refusedHead', 3));
    expect(told?.body).toContain(t('finance.pg.why.document_fits'));
    expect(told?.body).toContain(t('finance.pg.why.not_found'));
    expect(told?.body).toContain(t('finance.pg.why.other'));
  });

  it('puts a payment’s last answer first after the sure answer, and says so', () => {
    const payments = byKind(financeQuestionCards(input), 'payment');
    const known = payments.find((p) => p.answers.some((a) => a.id === 'last')) as QuestionCard;
    expect(known.answers.map((a) => a.id)).toEqual(['last', 'bank:own_transfer', 'bank:for_accountant']);
    expect(known.answers[0]).toMatchObject({
      label: 'Software',
      main: true,
      answer: { kind: 'bank', body: { answer: 'no_receipt_kind', accountCode: '4510' } },
    });
    expect(known.facts).toContain(t('finance.pg.last', { answer: 'Software' }));
    // With a sure answer, that stays first.
    const item = input.items.find((i) => i.key === `b:${known.bankLineId}`) as FinanceTodoItem;
    const sure = { ...item, sureAnswer: { answer: 'vat' as const, vatPeriod: '2026-Q3', refund: false } };
    const [both] = byKind(financeQuestionCards({ ...input, items: [sure] }), 'payment');
    expect(both?.answers.map((a) => a.id).slice(0, 2)).toEqual(['sure', 'last']);
  });

  describe('a party’s answer the web leaves neutral stays first but looks like the rest', () => {
    // The demo payment whose party's last answer is a cost (Software), with its hint changed per case.
    const withHint = (change: (hint: FinancePaymentHint) => FinancePaymentHint) => {
      const known = byKind(financeQuestionCards(input), 'payment').find((p) =>
        p.answers.some((a) => a.id === 'last'),
      ) as QuestionCard;
      const item = input.items.find((i) => i.key === `b:${known.bankLineId}`) as FinanceTodoItem;
      const paymentHint = change(item.paymentHint as FinancePaymentHint);
      const [card] = byKind(financeQuestionCards({ ...input, items: [{ ...item, paymentHint }] }), 'payment');
      return card as QuestionCard;
    };
    const mains = (card: QuestionCard) => card.answers.filter((a) => a.main).map((a) => a.id);
    const ruled = (hint: FinancePaymentHint, waits: FinancePaymentRuleWait): FinancePaymentHint => ({
      ...hint,
      rule: {
        id: 'fbr_demo',
        answer: (hint.last as NonNullable<FinancePaymentHint['last']>).answer,
        accountName: 'Software',
        waits,
      },
    });
    // The box's own list once read: the party's answer (a cost on its account) still first, still plain.
    const read = (card: QuestionCard) =>
      withQuickAnswers(card, {
        bankLineId: card.bankLineId as string,
        administrationName: 'Voorbeeld Holding',
        currentDraft: null,
        choices: [
          {
            answer: 'no_receipt_kind',
            available: true,
            accountCode: null,
            accountName: null,
            accounts: [{ code: '4510', name: 'Software' }],
          },
          { answer: 'own_transfer', available: true, missingRole: null, skippedRole: false },
        ] as never,
      });

    it('when the party’s rule held this payment back', () => {
      const held = withHint((h) => ruled(h, 'amount'));
      expect(held.answers[0]?.id).toBe('last');
      expect(mains(held)).toEqual([]);
      expect(mains(read(held))).toEqual([]);
      // A payment from before the rule is one it would have answered: its answer is advice.
      expect(mains(withHint((h) => ruled(h, 'earlier')))).toEqual(['last']);
    });

    it('when the party’s last answer was Decide later', () => {
      const later = withHint((h) => ({
        ...h,
        last: { answer: { answer: 'decide_later' }, accountName: null, on: '2026-10-01' },
      }));
      expect(later.answers[0]).toMatchObject({ id: 'last', label: t('finance.ans.decide_later') });
      expect(mains(later)).toEqual([]);
      expect(mains(read(later))).toEqual([]);
    });

    it('when the party sends invoices and the two weeks for this one’s are over', () => {
      const asks = withHint((h) => ({
        ...h,
        invoice: { name: 'Example Hosting B.V.', asksOn: input.today },
      }));
      expect(asks.answers[0]?.id).toBe('last');
      expect(mains(asks)).toEqual([]);
      expect(mains(read(asks))).toEqual([]);
      // Still inside the two weeks: the invoice doesn't ask yet, and the party's answer is drawn as known.
      const tomorrow = new Date(Date.parse(`${input.today}T00:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10);
      expect(
        mains(withHint((h) => ({ ...h, invoice: { name: 'Example Hosting B.V.', asksOn: tomorrow } }))),
      ).toEqual(['last']);
    });

    it('leads with Add the invoice once it asks, on a box that takes receipts, and keeps it once the box’s list is read', () => {
      const asks = withHint((h) => ({
        ...h,
        invoice: { name: 'Example Hosting B.V.', asksOn: input.today },
      }));
      const item = input.items.find((i) => i.key === `b:${asks.bankLineId}`) as FinanceTodoItem;
      const hinted = {
        ...item,
        paymentHint: {
          ...(item.paymentHint as FinancePaymentHint),
          invoice: { name: 'Example Hosting B.V.', asksOn: input.today },
        },
      };
      const [card] = byKind(financeQuestionCards({ ...input, receiptsOn: true, items: [hinted] }), 'payment');
      expect(card?.answers[0]).toMatchObject({
        id: 'invoice',
        main: true,
        answer: {
          kind: 'add_invoice',
          ask: { bankLineId: asks.bankLineId, clues: { expectedName: 'Example Hosting B.V.' } },
        },
      });
      expect(read(card as QuestionCard).answers[0]?.id).toBe('invoice');
      // An older box can't take it from here: the card stays as it was.
      expect(asks.answers.some((a) => a.id === 'invoice')).toBe(false);
    });
  });

  it('keeps a payment’s last answer next while the box offers it, against the draft as read', () => {
    const payments = byKind(financeQuestionCards(input), 'payment');
    const known = payments.find((p) => p.answers.some((a) => a.id === 'last')) as QuestionCard;
    const choice = (answer: string, available = true) => ({
      answer,
      available,
      missingRole: null,
      skippedRole: false,
      accountCode: null,
      accountName: null,
    });
    const cost = (codes: string[]) => ({
      answer: 'no_receipt_kind' as const,
      available: true,
      accountCode: null,
      accountName: null,
      accounts: codes.map((code) => ({ code, name: code })),
    });
    const read = (choices: unknown[]) =>
      withQuickAnswers(known, {
        bankLineId: known.bankLineId as string,
        administrationName: 'Voorbeeld Holding',
        currentDraft: { proposalId: 'fpp_x', version: 2 },
        choices: choices as FinanceBankAnswers['choices'],
      } as never);
    const kept = read([choice('own_transfer'), cost(['4510']), choice('for_accountant')]);
    expect(kept.answers.map((a) => a.id)).toEqual(['last', 'bank:own_transfer', 'bank:for_accountant']);
    expect(kept.answers[0]?.answer).toMatchObject({ body: { expectedDraft: { proposalId: 'fpp_x' } } });
    // The party's last cost is a cost already: no second button for the one the box starts at an account.
    const started = {
      ...cost(['4510']),
      answer: 'receipt_lost' as const,
      accountCode: '4510',
      accountName: '4510',
    };
    expect(read([started, cost(['4510']), choice('own_transfer')]).answers.map((a) => a.id)).toEqual([
      'last',
      'bank:own_transfer',
    ]);
    // Not on one of the box's accounts any more: the box's own list.
    expect(read([choice('own_transfer'), cost(['4100'])]).answers.map((a) => a.id)).toEqual([
      'bank:own_transfer',
    ]);
    // A last answer the phone gives only from the box's list goes first of it.
    const vat = { ...known, suggested: 'own_transfer' };
    const order = withQuickAnswers(vat, {
      bankLineId: known.bankLineId as string,
      administrationName: 'Voorbeeld Holding',
      currentDraft: null,
      choices: [choice('for_accountant'), choice('own_transfer')] as FinanceBankAnswers['choices'],
    });
    expect(order.answers.map((a) => a.id).slice(-2)).toEqual(['bank:own_transfer', 'bank:for_accountant']);
  });

  it('reads in Dutch, with one name for Private', () => {
    const nl = mobileTranslator('nl');
    const cards = financeQuestionCards({ ...input, locale: 'nl' });
    const label = byKind(cards, 'which_business')[0]?.answers.find((a) => a.id === 'private')?.label;
    expect(label).toBe(nl.t('finance.supplier.c.private'));
    expect(label).toContain('niet voor een bedrijf');
    expect(t('finance.which.private')).toBe(t('finance.supplier.c.private'));
    expect(t('finance.which.private')).toContain('not for a business');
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
  const card = (
    key: string,
    kind: string,
    group: FinanceTodoItem['group'] | null,
    clears: number,
    date: string | null,
    native = true,
  ) => ({ key, native, review: { kind, clears, date, group, administrationId: DEMO_HOLDING } });

  it('is the web’s walk, with the cards it can’t answer moved last', () => {
    const cards = [
      card('look', 'row', 'look', 1, '2026-01-01'),
      card('web', 'row', 'choice', 1, '2026-01-02', false),
      card('q2', 'row', 'choice', 1, '2026-03-01'),
      card('few', 'supplier', null, 2, null),
      card('q1', 'row', 'choice', 1, '2026-02-01'),
      card('many', 'receipt_group', null, 12, '2026-05-01'),
      card('ready', 'row', 'ready', 1, '2026-04-01'),
      card('vat', 'row', 'choice', 1, '2026-08-01'),
    ];
    const vatLines = [{ administrationId: DEMO_HOLDING, period: '2026-Q3', due: '2026-10-31' }];
    expect(orderFinanceQuestions(cards, vatLines).map((c) => c.key)).toEqual([
      'ready',
      'many',
      'few',
      'vat',
      'q1',
      'q2',
      'look',
      'web',
    ]);
  });
});
