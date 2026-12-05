/**
 * A bank statement file's preview on the import card (Whombat finance.md, Imports): the money in and out between its
 * balances, the lines imported before, and apart from those the lines the file itself holds twice.
 */
import { waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceImport, ImportPreview } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { previewCurrency } from './ImportTab';

const f = api.finance;
const HOLD = 'fad_fxholding';

/** Two copies of one €10 debit statement, €100 to €90, into an empty account. */
const twice: ImportPreview['counts'] = {
  accounts: 0,
  accountsNew: 0,
  entries: 0,
  lines: 0,
  openItems: 0,
  statements: 2,
  bankLines: 2,
  bankLinesNew: 1,
  bankLinesRepeated: 1,
  payrollRuns: 0,
};

const previewed = (
  documentId: string,
  counts: ImportPreview['counts'],
  change: Partial<ImportPreview> = {},
): FinanceImport => ({
  id: 'fim_fxbank',
  administrationId: HOLD,
  kind: 'camt053',
  target: 'books',
  status: 'previewed',
  documentId,
  preview: {
    from: '2026-12-02',
    to: '2026-12-02',
    counts,
    totals: { debit: 0, credit: 1000 },
    problems: [],
    bank: {
      iban: 'NL91ABNA0417164300',
      opening: 10000,
      closing: 9000,
      linesIn: 0,
      linesOut: 1,
      followsOn: null,
      addsUp: true,
    },
    ...change,
  },
  progress: { done: 0, total: 0 },
  error: null,
  summary: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  finishedAt: null,
});

async function cardWith(counts: ImportPreview['counts'], change: Partial<ImportPreview> = {}) {
  const user = userEvent.setup();
  const services = fixtureServices({ finance: 'seeded' });
  const call = services.client.session.call.bind(services.client.session);
  vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id === f.importsPreview.id) {
      const imp = previewed((input as { body: { documentId: string } }).body.documentId, counts, change);
      return { status: 201, body: { import: imp }, requestId: 'req_preview' };
    }
    return call(ep, input, options);
  });
  renderApp(`/finance/import?kind=camt053&admin=${HOLD}`, services);
  await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeTruthy());
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(['<Document/>'], 'afschrift.xml', { type: 'text/xml' }));
  await waitFor(() => expect(document.querySelector('[data-import-status]')).toBeTruthy());
  return document.querySelector('[data-import-status]') as HTMLElement;
}

/** Two lines new and two that may be lines imported before and can't be told. */
const counted: ImportPreview['counts'] = { ...twice, bankLines: 4, bankLinesNew: 2, bankLinesRepeated: 0 };
const unclear: Partial<ImportPreview> = {
  problems: [
    { code: 'unclear_repeat', at: 'statement REX-2 line 1', blocking: true },
    { code: 'unclear_repeat', at: 'statement REX-2 line 2', blocking: true },
  ],
};

/** Statements of two dollar accounts, one of them twice: €-free totals of $25 in and $10 out. */
const twoAccounts: ImportPreview['counts'] = { ...twice, statements: 3, bankLines: 3, bankLinesNew: 2 };

describe('a bank statement file’s preview', () => {
  it('says a line the file holds twice as a repeat, not as imported before', async () => {
    const card = await cardWith(twice);
    expect(card.querySelector('[data-preview-repeated="1"]')).toBeTruthy();
    expect(card.querySelector('[data-preview-known]')).toBeNull();
  });

  it('says the lines imported before when an older preview didn’t count repeats', async () => {
    const { bankLinesRepeated: _, ...older } = twice;
    const card = await cardWith(older);
    expect(card.querySelector('[data-preview-known="1"]')).toBeTruthy();
    expect(card.querySelector('[data-preview-repeated]')).toBeNull();
  });

  it('says the lines imported before as the server counted them', async () => {
    const found = await cardWith({ ...counted, bankLinesImportedBefore: 2 });
    expect(found.querySelector('[data-preview-known="2"]')).toBeTruthy();
  });

  it('says no lines imported before, never one it can’t tell, for an older preview without the server’s count', async () => {
    const older = await cardWith(counted, unclear);
    expect(older.querySelector('[data-preview-known]')).toBeNull();
  });

  it('says the shown figures add up when the opening, the money in and out and the closing do', async () => {
    const card = await cardWith(twice);
    expect(card.querySelector('[data-preview-bank]')).toBeTruthy();
    expect(card.textContent).toContain('adds up');
  });

  it('says nothing adds up when the figures shown don’t, though an older preview said they did', async () => {
    // A preview kept from before the server checked it: €100 less €10 isn't the €80 shown as the closing.
    const kept = await cardWith(twice, {
      bank: {
        iban: 'NL91ABNA0417164300',
        opening: 10000,
        closing: 8000,
        linesIn: 0,
        linesOut: 1,
        followsOn: null,
        addsUp: true,
      },
    });
    expect(kept.textContent).not.toContain('adds up');
  });

  it('says when the statement before can’t be told, and says neither that it follows on nor that it doesn’t', async () => {
    const card = await cardWith(twice, {
      bank: {
        iban: 'NL91ABNA0417164300',
        opening: 10000,
        closing: 9000,
        linesIn: 0,
        linesOut: 1,
        followsOn: null,
        beforeUnknown: true,
        addsUp: true,
      },
    });
    expect(card.querySelector('[data-preview-bank-before-unknown]')).toBeTruthy();
    expect(card.textContent).not.toContain('same as the last statement');
    expect(card.textContent).not.toContain('not where the last statement closed');
  });

  it('shows no opening or closing when the file’s statements of one day can’t be ordered', async () => {
    const card = await cardWith(twice, {
      bank: {
        iban: 'NL91ABNA0417164300',
        opening: 0,
        closing: 0,
        linesIn: 0,
        linesOut: 1,
        followsOn: null,
        addsUp: false,
        unordered: true,
      },
    });
    expect(card.querySelector('[data-preview-bank-unordered]')).toBeTruthy();
    expect(card.textContent).not.toContain('Opening');
    expect(card.textContent).not.toContain('Closing');
    expect(card.textContent).not.toContain('adds up');
  });

  it('says the counts and the repeats of several accounts, with their totals in their own currency', async () => {
    const card = await cardWith(twoAccounts, {
      bank: null,
      totals: { debit: 2500, credit: 1000, currency: 'USD' },
    });
    expect(card.querySelector('[data-preview-bank]')).toBeNull();
    expect(card.querySelector('[data-preview-repeated="1"]')).toBeTruthy();
    expect(card.querySelector('[data-preview-total="debit"]')?.textContent).toContain('$25.00');
    expect(card.querySelector('[data-preview-total="credit"]')?.textContent).toContain('$10.00');
    expect(card.textContent).not.toContain('€');
    // Money in and out of bank accounts needn't be equal: nothing is said to add up.
    expect(card.textContent).not.toContain('adds up');
  });

  it('shows no total for statements in several currencies', async () => {
    const mixed = await cardWith(twoAccounts, {
      bank: null,
      totals: { debit: 0, credit: 0, currency: null },
    });
    expect(mixed.querySelector('[data-preview-total]')).toBeNull();
    expect(mixed.querySelector('[data-preview-repeated="1"]')).toBeTruthy();
  });

  it('trusts no currency for several accounts previewed before the file said its currency', () => {
    const imp = (change: Partial<ImportPreview>) => previewed('fdc_bank', twoAccounts, change);
    // A file of several accounts that said nothing: no total.
    expect(
      previewCurrency(imp({ bank: null, totals: { debit: 2500, credit: 1000 } }), 'EUR', 'EUR'),
    ).toBeNull();
    // What the file says wins, its null for several currencies too.
    expect(previewCurrency(imp({ totals: { debit: 0, credit: 0, currency: 'USD' } }), 'EUR', 'EUR')).toBe(
      'USD',
    );
    expect(
      previewCurrency(imp({ totals: { debit: 0, credit: 0, currency: null } }), 'EUR', 'EUR'),
    ).toBeNull();
    // One account's statement is in that account's currency.
    expect(previewCurrency(imp({}), 'GBP', 'EUR')).toBe('GBP');
  });
});
