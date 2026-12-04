/**
 * A sales invoice's supply date on its dossier: shown beside the invoice date, and set or changed through the field
 * form before the invoice is booked (the Opgaaf ICP dates a supply by it).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier, FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { EN_FINANCE_ICP_KOR } from '../../i18n/en-finance-icp-kor';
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

const dossierNow = async (services: AppServices, dossierId: string) =>
  (await call(services, f.dossiersGet, { params: { dossierId } })).dossier as FinanceDossier;

/** A draft dossier of the seeded world made a sales invoice with `supplyDate`. */
async function saleWithSupplyDate(services: AppServices, supplyDate: string | null) {
  const out = await call(services, f.proposalsList, {
    query: { administrationId: HOLD, status: 'draft', limit: 200 },
  });
  const draft = (out.proposals as FinanceProposal[]).find(
    (p) => p.dossierId && p.description.startsWith('Acme'),
  ) as FinanceProposal;
  const dossierId = draft.dossierId as string;
  const before = await dossierNow(services, dossierId);
  await call(services, f.dossiersUpdateFields, {
    params: { dossierId },
    body: {
      expectedVersion: before.version,
      kind: 'sales_invoice',
      fields: { ...before.fields, supplyDate },
    },
  });
  return dossierId;
}

const label = EN_FINANCE_ICP_KOR['fin.f.supplyDate'];

describe('a sales invoice’s supply date', () => {
  it('shows the date read from the invoice and saves the one the owner sets', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const dossierId = await saleWithSupplyDate(services, '2026-03-29');
    renderApp(`/finance/documents/${dossierId}`, services);
    expect(await screen.findByText(label)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog');
    const input = within(form).getByLabelText(label) as HTMLInputElement;
    expect(input.value).toBe('2026-03-29');
    await user.clear(input);
    await user.type(input, '2026-03-27');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await dossierNow(services, dossierId)).fields.supplyDate).toBe('2026-03-27');
  });

  it('asks for it when the invoice doesn’t say', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const dossierId = await saleWithSupplyDate(services, null);
    renderApp(`/finance/documents/${dossierId}`, services);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog');
    expect((within(form).getByLabelText(label) as HTMLInputElement).value).toBe('');
    await user.type(within(form).getByLabelText(label), '2026-04-01');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await dossierNow(services, dossierId)).fields.supplyDate).toBe('2026-04-01');
  });
});
