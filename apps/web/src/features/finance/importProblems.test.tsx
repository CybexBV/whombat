/**
 * A preview's problems on the import card (Whombat finance.md, Imports): the first few, then every one on request,
 * because running a payroll file leaves as it was each changed run the list names.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceImport, ImportProblem } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const HOLD = 'fad_fxholding';

/** Eleven routine warnings after one changed run. */
const MANY: ImportProblem[] = [
  { code: 'duplicate', at: 'run LR2026/12 changed', blocking: false },
  ...Array.from({ length: 11 }, (_, i) => ({
    code: 'unknown_account' as const,
    at: `run LR2026/${String(i + 1).padStart(2, '0')}`,
    blocking: false,
  })),
];

/** A payroll file's preview with these problems. */
const previewed = (documentId: string, problems = MANY): FinanceImport => ({
  id: 'fim_fxpayroll',
  administrationId: HOLD,
  kind: 'payroll_csv',
  target: 'books',
  status: 'previewed',
  documentId,
  preview: {
    from: '2026-01-01',
    to: '2026-12-31',
    counts: {
      accounts: 0,
      accountsNew: 0,
      entries: 0,
      lines: 24,
      openItems: 0,
      statements: 0,
      bankLines: 0,
      bankLinesNew: 0,
      payrollRuns: 12,
    },
    totals: { debit: 120000, credit: 120000 },
    problems,
    bank: null,
  },
  progress: { done: 0, total: 0 },
  error: null,
  summary: null,
  createdAt: '2026-11-30T10:00:00.000Z',
  finishedAt: null,
});

/** The import card after dropping a payroll file whose preview names these problems. */
async function cardWith(user: ReturnType<typeof userEvent.setup>, problems?: ImportProblem[]) {
  const services = fixtureServices({ finance: 'seeded' });
  const call = services.client.session.call.bind(services.client.session);
  vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id === f.importsPreview.id) {
      const imp = previewed((input as { body: { documentId: string } }).body.documentId, problems);
      return { status: 201, body: { import: imp }, requestId: 'req_preview' };
    }
    return call(ep, input, options);
  });
  renderApp(`/finance/import?kind=payroll_csv&admin=${HOLD}`, services);
  await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeTruthy());
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(['Run;Periode\n'], 'loon.csv', { type: 'text/csv' }));
  await waitFor(() => expect(document.querySelector('[data-import-status="previewed"]')).toBeTruthy());
  return document.querySelector('[data-import-status]') as HTMLElement;
}

describe('the problems a preview names', () => {
  it('names a bank line Whombat can’t tell from one imported before in words, with its place', async () => {
    const user = userEvent.setup();
    const card = await cardWith(user, [
      { code: 'unclear_repeat', at: 'statement PM-1 line 1', blocking: true },
    ]);
    const said = within(card).getByText(/statement PM-1 line 1/);
    expect(said.textContent).not.toMatch(/fin\.imp\./);
    expect(said.textContent).toMatch(/Whombat/);
  });

  it('lists the first few, and every one on request', async () => {
    const user = userEvent.setup();
    const card = await cardWith(user);
    expect(within(card).getByText(/run LR2026\/12 changed/)).toBeTruthy();
    expect(within(card).queryByText(/run LR2026\/11$/)).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Show more' }));
    expect(within(card).getByText(/run LR2026\/11$/)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(screen.getAllByText(/run LR2026\//)).toHaveLength(12);
  });

  it('lists two problems a preview kept before says in the same words, each on its own', async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, 'error');
    const words = { code: 'duplicate' as const, at: `run LR2026/${'X'.repeat(69)}`, blocking: false };
    const card = await cardWith(user, [words, { ...words }]);
    expect(within(card).getAllByText(/run LR2026\/X+/)).toHaveLength(2);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    errors.mockRestore();
  });

  it('says beside each run’s words the line it starts on, so two runs whose words match are told apart', async () => {
    const user = userEvent.setup();
    const at = `run LR2026/${'X'.repeat(64)}…`;
    const card = await cardWith(user, [
      { code: 'duplicate', at, line: 2, blocking: false },
      { code: 'duplicate', at, line: 7, blocking: false },
    ]);
    const rows = within(card).getAllByText(/run LR2026\/X+…/);
    expect(rows.map((row) => row.textContent?.match(/line \d+/)?.[0])).toEqual(['line 2', 'line 7']);
  });
});
