/**
 * A Finance question in Chat on the phone: where it stands in To do (its card, the web, or answered), how each document
 * reads, the first five documents and “Show all”, and a card's own list left out where the documents list the same.
 * Built over the demo world's To do, so the data parses with the contract.
 */
import type { FinanceDossier, FinanceTodoList } from '@whombat/core';
import { api } from '@whombat/core';
import { beforeStartEntryKey, groupEntryKey } from '@whombat/core/finance';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { beforeAll, describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { DEMO_ADDRESSEE_GROUP, DEMO_TRADING } from '../fixtures/finance';
import { createFixtureServer } from '../fixtures/fixture-server';
import { mobileTranslator } from '../i18n/translate';
import { createClock } from '../lib/time';
import {
  CHAT_DOCUMENTS_SHOWN,
  chatQuestionState,
  documentsShown,
  listShownBelow,
  questionDocumentRow,
} from './financeChatQuestion';
import { financeQuestionCards, type QuestionCard } from './financeQuestions';

const burrow = 'burrow-hq';
const { t } = mobileTranslator('en');
let todo: FinanceTodoList;
let cards: QuestionCard[];
let internet: FinanceDossier;

beforeAll(async () => {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({ inner: createFixtureFetch(), now, assistant: false, finance: true });
  const client = demoClient(server.fetch, { validateResponses: true });
  const read = await client.request(api.finance.todo, { params: { burrow }, query: {} });
  const admins = await client.request(api.finance.administrationsList, { params: { burrow } });
  const dossier = await client.request(api.finance.dossiersGet, {
    params: { burrow, dossierId: 'fds_demonet' },
  });
  if (read.status !== 'ok' || admins.status !== 'ok' || dossier.status !== 'ok')
    throw new Error('demo world');
  todo = read.data;
  internet = dossier.data.dossier;
  cards = financeQuestionCards({
    items: todo.items,
    supplierCards: todo.supplierCards,
    businessGroups: todo.businessGroups,
    businesses: admins.data.administrations,
    today: now().toISOString().slice(0, 10),
    locale: 'en',
  });
});

describe('where a question in Chat stands', () => {
  it('is its card while To do asks it', () => {
    const entry = groupEntryKey({ key: DEMO_ADDRESSEE_GROUP.key });
    const state = chatQuestionState(entry, todo, cards, []);
    expect(state.state).toBe('live');
    expect(state.state === 'live' && state.card.kind).toBe('business_group');
  });

  it('opens on the web while To do asks it but the phone has no card for it', () => {
    const entry = beforeStartEntryKey({ administrationId: DEMO_TRADING });
    const held = {
      ...todo,
      beforeStart: [{ administrationId: DEMO_TRADING, startDate: '2026-01-01', count: 2, dossiers: [] }],
    };
    expect(chatQuestionState(entry, held, cards, [])).toEqual({
      state: 'web',
      path: `/finance/todo?admin=${DEMO_TRADING}`,
    });
  });

  it('is answered once To do no longer holds it, unless a row may be on a later page', () => {
    expect(chatQuestionState(groupEntryKey({ key: 'supplier:fcp_gone' }), todo, cards, [])).toEqual({
      state: 'answered',
    });
    expect(chatQuestionState('d:fds_gone', { ...todo, nextCursor: null }, cards, [])).toEqual({
      state: 'answered',
    });
    expect(chatQuestionState('d:fds_gone', { ...todo, nextCursor: 'next' }, cards, [])).toEqual({
      state: 'web',
      path: '/finance/todo',
    });
    // *Book all* is no question.
    expect(chatQuestionState('book_all', todo, cards, []).state).toBe('answered');
  });
});

describe('a document the question is about', () => {
  it('reads as who it is from, its day and number, its amount, with its original', () => {
    const row = questionDocumentRow(internet, 'en');
    expect(row.name).toBe('Example Internet B.V.');
    expect(row.note).toContain('EI-2207');
    expect(row.amount).toBe('€49.95');
    expect(row.original?.id).toBe('fdc_demonet');
    expect(row.label).toContain('Example Internet B.V.');
  });

  it('names the customer of a sale, else the file, else no name', () => {
    const sale: FinanceDossier = {
      ...internet,
      kind: 'sales_invoice',
      fields: { ...internet.fields, buyer: { ...internet.fields.buyer, name: 'Voorbeeld Klant B.V.' } },
    };
    expect(questionDocumentRow(sale, 'en').name).toBe('Voorbeeld Klant B.V.');
    const nameless: FinanceDossier = {
      ...internet,
      fields: { ...internet.fields, supplier: { ...internet.fields.supplier, name: null } },
    };
    expect(questionDocumentRow(nameless, 'en').name).toBe('EI-2207.pdf');
    const bare = questionDocumentRow({ ...nameless, documents: [] }, 'en');
    expect(bare.name).toBe(t('finance.q.unnamed'));
    expect(bare.original).toBeNull();
  });
});

describe('the documents shown', () => {
  const ids = Array.from({ length: CHAT_DOCUMENTS_SHOWN + 2 }, (_, i) => `fds_doc${i}`);

  it('shows the first five, then all once asked', () => {
    expect(documentsShown(ids, false)).toEqual({ ids: ids.slice(0, CHAT_DOCUMENTS_SHOWN), more: 2 });
    expect(documentsShown(ids, true)).toEqual({ ids, more: 0 });
    expect(documentsShown(ids.slice(0, CHAT_DOCUMENTS_SHOWN), false).more).toBe(0);
  });

  it('leaves out a card’s own list only when the documents list the same', () => {
    const row = (key: string) => ({ key, name: key, note: null, amount: '€1.00' });
    expect(listShownBelow({ list: [row('fds_doc0'), row('fds_doc1')] }, ids)).toBe(true);
    // A party's payments are no documents.
    expect(listShownBelow({ list: [row('fbl_line1')] }, ids)).toBe(false);
    expect(listShownBelow({ list: [row('fds_doc0')], listAll: [row('fds_doc0'), row('fds_new')] }, ids)).toBe(
      false,
    );
    expect(listShownBelow({}, ids)).toBe(false);
  });
});
