/**
 * A dossier whose draft the owner rejected, against the fixture world (Whombat finance.md): its page offers Propose a
 * booking, which hands the dossier back to booking; a dossier that isn't ready offers nothing.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier, FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { fixtureServices, renderApp } from '../../test/renderApp';

// pdf.js needs a real browser; the page beside the booking isn't what these tests are about.
vi.mock('../messaging/pdf', () => ({
  openPdf: async () => ({ numPages: 1, destroy: async () => {} }),
}));

const booking = () => document.querySelector('[data-finance-booking]') as HTMLElement;

/** A call to the fixture world, as another device would make it. */
async function call(
  services: AppServices,
  ep: Parameters<AppServices['client']['request']>[0],
  input: object,
) {
  const out = await services.client.request(ep, input as never);
  if (out.status !== 'ok') throw new Error(`${ep.id}: ${out.status}`);
  return out.data as Record<string, unknown>;
}

describe('a booking proposed again', () => {
  it('offers Propose a booking once the owner rejected the draft', async () => {
    const user = userEvent.setup();
    renderApp('/finance/documents/fds_fxcafe', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('draft'));
    expect(booking().querySelector('[data-propose]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More choices' }));
    await user.click(screen.getByRole('menuitem', { name: 'Reject the booking' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Reject the booking' }));

    const propose = await within(booking()).findByRole('button', { name: 'Propose a booking' });
    expect(booking().dataset.financeBooking).toBe('none');
    await user.click(propose);
    await waitFor(() => expect((propose as HTMLButtonElement).disabled).toBe(false));
    expect(within(booking()).queryByRole('alert')).toBeNull();
    expect(document.querySelector('[data-finance-dossier]')?.getAttribute('data-status')).toBe('ready');
  });

  it('asks the exchange rate of an invoice in another currency, and sends it with Propose a booking', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const f = api.finance;
    const params = { burrow: 'burrow-hq', dossierId: 'fds_fxcafe' };
    // The café's invoice in dollars, its draft rejected: booking waits for a rate.
    const { dossier } = (await call(services, f.dossiersGet, { params })) as { dossier: FinanceDossier };
    await call(services, f.dossiersUpdateFields, {
      params,
      body: { expectedVersion: dossier.version, fields: { ...dossier.fields, currency: 'USD' } },
    });
    const { proposals } = (await call(services, f.proposalsList, {
      params: { burrow: 'burrow-hq' },
      query: { dossierId: 'fds_fxcafe', status: 'draft' },
    })) as { proposals: FinanceProposal[] };
    for (const p of proposals)
      await call(services, f.proposalsReject, {
        params: { burrow: 'burrow-hq', proposalId: p.id },
        body: { expectedVersion: p.version },
      });
    const sent = vi.spyOn(services.client, 'request');
    renderApp('/finance/documents/fds_fxcafe', services);

    const rate = await screen.findByRole('textbox', { name: 'EUR for 1 USD' });
    const propose = within(booking()).getByRole('button', { name: 'Propose a booking' }) as HTMLButtonElement;
    expect(propose.disabled).toBe(true);
    await user.type(rate, '0,92');
    expect(propose.disabled).toBe(false);
    await user.click(propose);
    await waitFor(() =>
      expect(sent.mock.calls.find(([ep]) => ep.id === f.dossiersAct.id)?.[1]).toMatchObject({
        body: { action: 'ready', fxRate: '0.92' },
      }),
    );
  });

  it('offers nothing on a document still waiting for its questions', async () => {
    renderApp('/finance/documents/fds_fxlease', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('none'));
    expect(within(booking()).queryByRole('button', { name: 'Propose a booking' })).toBeNull();
  });
});
