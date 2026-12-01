/**
 * Imports that stop, against the fixture world (Whombat finance.md): the comparison waits while the accountant's
 * figures are half imported, and an import that stopped on its file says why and can be run again.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceComparison, FinanceImport } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const HOLD = 'fad_fxholding';

/** The box answers `endpointId` with `answer`, and everything else as the fixture world does. */
function answering(services: AppServices, endpointId: string, answer: (input: unknown) => unknown) {
  const call = services.client.session.call.bind(services.client.session);
  return vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id !== endpointId) return call(ep, input, options);
    return { status: 200, body: answer(input), requestId: 'req_test' };
  });
}

describe('the comparison while the accountant’s figures come in', () => {
  const waiting =
    (status: 'running' | 'failed') =>
    (input: unknown): FinanceComparison => ({
      administrationId: HOLD,
      period: (input as { query: { period: string } }).query.period,
      hasReference: { balances: true, vat: true },
      waiting: { importId: 'fim_fxhalf', status },
      rows: [],
    });

  it('says they are still coming in, and compares nothing', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    answering(services, f.reportsComparison.id, waiting('running'));
    renderApp(`/finance/reports?report=compare&admin=${HOLD}`, services);
    expect(await screen.findByText(/still coming in/)).toBeTruthy();
    expect(document.querySelector('[data-differences]')).toBeNull();
  });

  it('says their import stopped halfway', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    answering(services, f.reportsComparison.id, waiting('failed'));
    renderApp(`/finance/reports?report=compare&admin=${HOLD}`, services);
    expect(await screen.findByText(/stopped halfway/)).toBeTruthy();
  });
});

/** An audit file's import that stopped when it ran: the file is another business's. */
const failedImport = (documentId: string): FinanceImport => ({
  id: 'fim_fxstopped',
  administrationId: HOLD,
  kind: 'xaf',
  target: 'reference',
  status: 'failed',
  documentId,
  preview: {
    from: '2026-01-01',
    to: '2026-12-31',
    counts: {
      accounts: 8,
      accountsNew: 0,
      entries: 0,
      lines: 40,
      openItems: 0,
      statements: 0,
      bankLines: 0,
      bankLinesNew: 0,
      payrollRuns: 0,
    },
    totals: { debit: 193600, credit: 193600 },
    problems: [],
    bank: null,
  },
  progress: { done: 0, total: 40 },
  error: {
    code: 'import_problems',
    problems: [{ code: 'other_administration', at: 'company registration id', blocking: true }],
  },
  summary: null,
  createdAt: '2026-11-30T10:00:00.000Z',
  finishedAt: '2026-11-30T10:00:01.000Z',
});

describe('an import that stopped on its file', () => {
  it('says why, and runs again', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    let ran = '';
    let stopped: FinanceImport | null = null;
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.importsPreview.id) {
        stopped = failedImport((input as { body: { documentId: string } }).body.documentId);
        return { status: 201, body: { import: stopped }, requestId: 'req_preview' };
      }
      if (ep.id === f.importsRun.id && stopped) {
        ran = String(input.params?.importId);
        const running = { ...stopped, status: 'running' as const, error: null };
        return { status: 200, body: { import: running }, requestId: 'req_run' };
      }
      return call(ep, input, options);
    });

    renderApp(`/finance/import?kind=xaf&admin=${HOLD}`, services);
    await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeTruthy());
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['<auditfile/>'], 'books.xaf', { type: 'application/xml' }));
    await waitFor(() => expect(document.querySelector('[data-import-status="failed"]')).toBeTruthy());
    const card = document.querySelector('[data-import-status]') as HTMLElement;
    expect(within(card).getByText(/belongs to another business · company registration id/)).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Import again' }));
    await waitFor(() => expect(ran).toBe('fim_fxstopped'));
  });
});
