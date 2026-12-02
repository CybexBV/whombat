/**
 * The draft and bank screens against the fixture world (Whombat finance.md): every account of a long chart can be
 * chosen, a form saves against the draft it opened (a newer one makes it stale), a bank draft keeps its line on the bank
 * account, a refused Book offers the other ways out, a booking reads its month by the fiscal year, and an import's
 * figures are in their own currency.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { monthOf } from '@whombat/core/finance';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

pinMockDate();

// A document's page draws its PDF with pdf.js, which jsdom can't run; these tests read the booking beside it.
vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

/** A call to the fixture world, as another device would make it. */
async function call<E extends Parameters<AppServices['client']['request']>[0]>(
  services: AppServices,
  ep: E,
  input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
) {
  const result = await services.client.request(ep, {
    ...input,
    params: { burrow: BURROW, ...(input.params ?? {}) },
  } as never);
  if (result.status !== 'ok') throw new Error(`${ep.id}: ${result.status}`);
  return result.data as Record<string, unknown>;
}

async function drafts(services: AppServices, administrationId: string): Promise<FinanceProposal[]> {
  const out = await call(services, f.proposalsList, {
    query: { administrationId, status: 'draft', limit: 200 },
  });
  return out.proposals as FinanceProposal[];
}

/** The version of a draft as the page last read it. */
function cachedVersion(services: AppServices, proposalId: string): number | undefined {
  const read = services.queryClient.getQueriesData<{ proposal: FinanceProposal }>({
    predicate: (q) => q.queryKey[1] === f.proposalsGet.id,
  });
  return read.map(([, d]) => d?.proposal).find((p) => p?.id === proposalId)?.version;
}

const rowOf = (selector: string, text: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.includes(text));

describe('the draft and bank screens', () => {
  it('offers every account of a chart of 450, not only the first 200', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const chart = await call(services, f.accountsList, { params: { administrationId: HOLD }, query: {} });
    let version = chart.administrationVersion as number;
    const extra = 450 - (chart.accounts as unknown[]).length;
    for (let from = 0; from < extra; from += 200) {
      const accounts = Array.from({ length: Math.min(200, extra - from) }, (_, i) => ({
        code: `9${String(from + i).padStart(3, '0')}`,
        name: `Project ${from + i}`,
        type: 'expense',
        rgsCode: null,
        defaultVatCode: null,
        role: null,
        activeFrom: null,
        activeUntil: null,
      }));
      const out = await call(services, f.accountsUpsert, {
        params: { administrationId: HOLD },
        body: { expectedVersion: version, accounts },
      });
      version = out.administrationVersion as number;
    }
    const last = `9${String(extra - 1).padStart(3, '0')}`;

    renderApp('/finance/journal', services);
    await waitFor(() => expect(rowOf('[data-draft]', 'Office costs')).toBeTruthy());
    const draft = rowOf('[data-draft]', 'Office costs') as HTMLElement;
    await user.click(within(draft).getByRole('button', { name: 'Change' }));
    const form = await screen.findByRole('dialog');
    const first = form.querySelector('[data-draft-row="1"]') as HTMLElement;
    const account = within(first).getByRole('combobox', { name: 'Account' }) as HTMLSelectElement;
    await waitFor(() => expect(account.querySelector(`option[value="${last}"]`)).toBeTruthy());
    expect(account.querySelectorAll('option').length).toBeGreaterThanOrEqual(450);
  });

  it('refuses the document page’s change as stale once the draft changed elsewhere', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const acme = (await drafts(services, HOLD)).find(
      (p) => p.dossierId && p.description.startsWith('Acme'),
    ) as FinanceProposal;
    renderApp(`/finance/documents/${acme.dossierId}`, services);
    await user.click(await screen.findByRole('button', { name: 'Change' }));
    const form = await screen.findByRole('dialog');

    // Another device changes the draft; this page reads it again while the form is open.
    await call(services, f.proposalsUpdate, {
      params: { proposalId: acme.id },
      body: { expectedVersion: acme.version, description: 'Changed elsewhere' },
    });
    void services.queryClient.invalidateQueries();
    await waitFor(() => expect(cachedVersion(services, acme.id)).toBe(acme.version + 1));

    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText(/changed/i)).toBeTruthy();
    const now = (await drafts(services, HOLD)).find((p) => p.id === acme.id) as FinanceProposal;
    expect(now.description).toBe('Changed elsewhere');
  });

  it('refuses Choose VAT as stale once the draft’s lines moved elsewhere', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const cafe = (await drafts(services, TRADE)).find(
      (p) => p.invoiceNumber === '2026-2291',
    ) as FinanceProposal;
    renderApp(`/finance/documents/${cafe.dossierId}`, services);
    const choose = await screen.findAllByRole('button', { name: 'Choose VAT' });
    await user.click(choose[0] as HTMLElement);
    const form = await screen.findByRole('dialog');

    // Another device puts the payable line first: the line the owner chose for is no longer the first.
    await call(services, f.proposalsUpdate, {
      params: { proposalId: cafe.id },
      body: { expectedVersion: cafe.version, lines: [...cafe.lines].reverse() },
    });
    void services.queryClient.invalidateQueries();
    await waitFor(() => expect(cachedVersion(services, cafe.id)).toBe(cafe.version + 1));

    await user.click(within(form).getByRole('radio', { name: /^High 21/ }));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText(/changed/i)).toBeTruthy();
    const now = (await drafts(services, TRADE)).find((p) => p.id === cafe.id) as FinanceProposal;
    expect(now.lines.some((l) => l.vatCode === 'review')).toBe(true);
  });

  it('keeps a bank draft’s line on the bank account as the bank gave it', async () => {
    const user = userEvent.setup();
    renderApp('/finance/bank', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(rowOf('[data-bank-line]', 'Transfer')).toBeTruthy());
    const row = () => rowOf('[data-bank-line]', 'Transfer') as HTMLElement;
    await user.click(within(row()).getByRole('button', { name: 'Choose…' }));
    await user.click(within(row()).getByRole('menuitem', { name: 'Propose a booking' }));
    await waitFor(() =>
      expect(within(row()).getByText('Waits: the booking has something to fix')).toBeTruthy(),
    );
    await user.click(within(row()).getByRole('button', { name: 'Choose…' }));
    await user.click(within(row()).getByRole('menuitem', { name: 'Change the booking' }));
    const form = await screen.findByRole('dialog');

    await waitFor(() => expect(form.querySelector('[data-bank-account-line]')).toBeTruthy());
    const bank = form.querySelector('[data-bank-account-line]') as HTMLElement;
    expect((within(bank).getByRole('combobox', { name: 'Account' }) as HTMLSelectElement).value).toBe('1100');
    for (const name of ['Account', 'VAT'])
      expect((within(bank).getByRole('combobox', { name }) as HTMLSelectElement).disabled).toBe(true);
    for (const name of ['Debit', 'Credit'])
      expect((within(bank).getByRole('textbox', { name }) as HTMLInputElement).disabled).toBe(true);
    expect(within(bank).queryByRole('button')).toBeNull();
    // The other line is still the owner's to place.
    const parked = form.querySelector('[data-draft-row][data-unchosen]') as HTMLElement;
    expect((within(parked).getByRole('combobox', { name: 'Account' }) as HTMLSelectElement).disabled).toBe(
      false,
    );
  });

  it('offers Change, Reject and Not something to book beside a refused Book', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    renderApp('/finance/bank', services);
    await waitFor(() => expect(document.querySelector('[data-bank-line] [data-book]')).toBeTruthy());
    const row = (document.querySelector('[data-book]') as HTMLElement).closest(
      '[data-bank-line]',
    ) as HTMLElement;
    const id = row.dataset.bankLine as string;
    const line = () => document.querySelector(`[data-bank-line="${id}"]`) as HTMLElement;
    // As drawn: Book alone.
    expect(within(line()).queryByRole('button', { name: 'Choose…' })).toBeNull();

    // The month closes elsewhere, so Book is refused.
    const lines = await call(services, f.bankLines, { query: { limit: 200 } });
    const bankLine = (lines.lines as { id: string; bookingDate: string; administrationId: string }[]).find(
      (l) => l.id === id,
    );
    await call(services, f.periodsClose, {
      params: {
        administrationId: bankLine?.administrationId as string,
        period: monthOf(bankLine?.bookingDate as string),
      },
      body: {},
    });
    await user.click(within(line()).getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(within(line()).getByRole('alert')).toBeTruthy());

    await user.click(within(line()).getByRole('button', { name: 'Choose…' }));
    const menu = within(line()).getByRole('menu');
    for (const name of ['Change the booking', 'Reject the booking', 'Not something to book'])
      expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
    await user.click(within(menu).getByRole('menuitem', { name: 'Reject the booking' }));
    // Without its draft the line points at the invoice it pays, which isn't booked yet.
    await waitFor(() => expect(within(line()).getByText(/Probably invoice 2026-0412/)).toBeTruthy());
  });

  it('reads the booking’s month in its fiscal year', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const acme = (await drafts(services, HOLD)).find(
      (p) => p.dossierId && p.description.startsWith('Acme'),
    ) as FinanceProposal;
    const month = monthOf(acme.entryDate);
    // A fiscal year that starts the month after the booking's: that month is in the year before the calendar's.
    const startMonth = (Number(month.slice(5, 7)) % 12) + 1;
    expect(startMonth).toBeGreaterThan(1);
    await call(services, f.administrationsUpdate, {
      params: { administrationId: HOLD },
      body: { expectedVersion: 1, changes: { fiscalYearStartMonth: startMonth } },
    });
    await call(services, f.periodsClose, { params: { administrationId: HOLD, period: month }, body: {} });

    renderApp(`/finance/documents/${acme.dossierId}`, services);
    await waitFor(() =>
      expect(
        within(document.querySelector('[data-finance-booking]') as HTMLElement).getByText(/is closed/),
      ).toBeTruthy(),
    );
  });

  it('shows an import’s figures in the business’s own currency', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await call(services, f.administrationsUpdate, {
      params: { administrationId: TRADE },
      body: { expectedVersion: 1, changes: { baseCurrency: 'GBP' } },
    });
    renderApp(`/finance/import?kind=xaf&admin=${TRADE}`, services);
    await waitFor(() => expect(document.querySelector('input[type="file"]')).toBeTruthy());
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['<auditfile/>'], 'books.xaf', { type: 'application/xml' }));
    await waitFor(() => expect(document.querySelector('[data-import-status]')).toBeTruthy());
    const card = document.querySelector('[data-import-status]') as HTMLElement;
    await waitFor(() => expect(within(card).getAllByText(/GBP/).length).toBeGreaterThan(0));
    expect(within(card).queryByText(/€/)).toBeNull();
  });
});
