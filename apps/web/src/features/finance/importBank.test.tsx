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

const previewed = (documentId: string, counts: ImportPreview['counts']): FinanceImport => ({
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
  },
  progress: { done: 0, total: 0 },
  error: null,
  summary: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  finishedAt: null,
});

async function cardWith(counts: ImportPreview['counts']) {
  const user = userEvent.setup();
  const services = fixtureServices({ finance: 'seeded' });
  const call = services.client.session.call.bind(services.client.session);
  vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id === f.importsPreview.id) {
      const imp = previewed((input as { body: { documentId: string } }).body.documentId, counts);
      return { status: 201, body: { import: imp }, requestId: 'req_preview' };
    }
    return call(ep, input, options);
  });
  renderApp(`/finance/import?kind=camt053&admin=${HOLD}`, services);
  await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeTruthy());
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(['<Document/>'], 'afschrift.xml', { type: 'text/xml' }));
  await waitFor(() => expect(document.querySelector('[data-preview-bank]')).toBeTruthy());
  return document.querySelector('[data-import-status]') as HTMLElement;
}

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
});
