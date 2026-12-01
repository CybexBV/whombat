/**
 * The last of Finance's web forms and lists against the fixture world (Whombat finance.md): open invoices count and add
 * up every page, not the first 200; the document page's field form and its rejection save against what they opened; a
 * chart longer than Whombat reads says so where an account is chosen.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier, FinanceProposal, OpenItem } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';

pinMockDate();

// A document's page draws its PDF with pdf.js, which jsdom can't run; these tests read the forms beside it.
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

/** Holding's draft for Acme's invoice, with its dossier. */
async function acmeDraft(services: AppServices): Promise<FinanceProposal> {
  const out = await call(services, f.proposalsList, {
    query: { administrationId: HOLD, status: 'draft', limit: 200 },
  });
  return (out.proposals as FinanceProposal[]).find(
    (p) => p.dossierId && p.description.startsWith('Acme'),
  ) as FinanceProposal;
}

/** The version of an object as the page last read it. */
function cachedVersion(services: AppServices, endpointId: string, id: string): number | undefined {
  const read = services.queryClient.getQueriesData<Record<string, { id: string; version: number }>>({
    predicate: (q) => q.queryKey[1] === endpointId,
  });
  return read.flatMap(([, d]) => (d ? Object.values(d) : [])).find((o) => o?.id === id)?.version;
}

const item = (side: OpenItem['side'], n: number, open: number): OpenItem => ({
  itemRef: `fcp_example:${side}${String(n).padStart(4, '0')}`,
  side,
  counterpartyId: null,
  counterpartyName: 'Example Customer B.V.',
  invoiceNumber: `VH-${n}`,
  entryDate: '2026-01-05',
  original: open,
  open,
  dossierId: null,
  dueDate: null,
});

describe('open invoices', () => {
  it('counts and adds up every page of them', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    // 250 receivables of €1 and one payable of €50, given 200 at a time as the box does.
    const all = [
      ...Array.from({ length: 250 }, (_, i) => item('receivable', i, 100)),
      item('payable', 1, 5000),
    ];
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.reportsOpenItems.id) return call(ep, input, options);
      const query = input.query as { cursor?: string; limit: number };
      const from = query.cursor ? Number(query.cursor) : 0;
      const items = all.slice(from, from + query.limit);
      const next = from + query.limit < all.length ? String(from + query.limit) : null;
      return { status: 200, body: { items, nextCursor: next }, requestId: 'req_open' };
    });

    renderApp(`/finance/reports?report=open&admin=${HOLD}`, services);
    const owed = await screen.findByText(/^250 · /);
    expect(owed.textContent).toContain('250.00');
    await waitFor(() =>
      expect(document.querySelector('[data-open-items="payable"]')?.textContent).toContain('1 · €50.00'),
    );
    expect(document.querySelector('[data-open-items-truncated]')).toBeNull();
  });
});

describe('the document page’s forms', () => {
  it('saves the fields against the document as the form opened it', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const dossierId = (await acmeDraft(services)).dossierId as string;
    renderApp(`/finance/documents/${dossierId}`, services);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog');

    // Another device corrects the payment reference; this page reads it again while the form is open.
    const before = (await call(services, f.dossiersGet, { params: { dossierId } })).dossier as FinanceDossier;
    await call(services, f.dossiersUpdateFields, {
      params: { dossierId },
      body: {
        expectedVersion: before.version,
        fields: { ...before.fields, paymentReference: 'RF18 0000 0000 0001' },
      },
    });
    void services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(cachedVersion(services, f.dossiersGet.id, dossierId)).toBe(before.version + 1),
    );

    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByText(/changed/i)).toBeTruthy();
    const now = (await call(services, f.dossiersGet, { params: { dossierId } })).dossier as FinanceDossier;
    expect(now.fields.paymentReference).toBe('RF18 0000 0000 0001');
  });

  it('rejects the draft the owner looked at, not a newer one', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const acme = await acmeDraft(services);
    renderApp(`/finance/documents/${acme.dossierId}`, services);
    await user.click(await screen.findByRole('button', { name: 'More choices' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reject the booking' }));
    const form = await screen.findByRole('dialog');

    await call(services, f.proposalsUpdate, {
      params: { proposalId: acme.id },
      body: { expectedVersion: acme.version, description: 'Changed elsewhere' },
    });
    void services.queryClient.invalidateQueries();
    await waitFor(() => expect(cachedVersion(services, f.proposalsGet.id, acme.id)).toBe(acme.version + 1));

    await user.click(within(form).getByRole('button', { name: 'Reject the booking' }));
    expect(await within(form).findByText(/changed/i)).toBeTruthy();
    const now = (await call(services, f.proposalsGet, { params: { proposalId: acme.id } }))
      .proposal as FinanceProposal;
    expect(now.status).toBe('draft');
  });
});

describe('a chart longer than Whombat reads', () => {
  it('says so where an account is chosen', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // After the chart's own first page, the box always has one more: Whombat stops at its most pages.
    const real = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id !== f.accountsList.id) return real(ep, input, options);
      const cursor = (input.query as { cursor?: string }).cursor;
      if (!cursor) {
        const first = await real(ep, input, options);
        return { ...first, body: { ...(first.body as object), nextCursor: 'p1' } };
      }
      const n = Number(cursor.slice(1));
      const account = {
        id: `fac_${String(n).padStart(20, '0')}`,
        administrationId: HOLD,
        code: `9${String(n).padStart(3, '0')}`,
        name: `Project ${n}`,
        type: 'expense',
        rgsCode: null,
        defaultVatCode: null,
        role: null,
        activeFrom: null,
        activeUntil: null,
      };
      return {
        status: 200,
        body: { administrationVersion: 1, accounts: [account], nextCursor: `p${n + 1}` },
        requestId: 'req_chart',
      };
    });

    renderApp(`/finance/journal?admin=${HOLD}`, services);
    const draft = await waitFor(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-draft]')].find((el) =>
        el.textContent?.includes('Office costs'),
      );
      expect(row).toBeTruthy();
      return row as HTMLElement;
    });
    await user.click(within(draft).getByRole('button', { name: 'Change' }));
    const form = await screen.findByRole('dialog');
    await waitFor(() => expect(form.querySelector('[data-chart-cut]')).toBeTruthy());
  });
});
