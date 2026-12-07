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

describe('a document Whombat put aside', () => {
  it('says why, and keeps it with “It’s an invoice”', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const f = api.finance;
    const params = { burrow: 'burrow-hq', dossierId: 'fds_fxcafe' };
    const { dossier } = (await call(services, f.dossiersGet, { params })) as { dossier: FinanceDossier };
    const aside: FinanceDossier = { ...dossier, status: 'not_invoice', kind: 'other', setAside: true };
    const acts: unknown[] = [];
    const real = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.dossiersGet.id)
        return { status: 200, body: { dossier: acts.length ? dossier : aside }, requestId: 'req_get' };
      if (ep.id === f.dossiersAct.id) {
        acts.push(input.body);
        return { status: 200, body: { dossier }, requestId: 'req_act' };
      }
      return real(ep, input, options);
    });
    renderApp('/finance/documents/fds_fxcafe', services);

    await waitFor(() => expect(document.querySelector('[data-set-aside]')).toBeTruthy());
    // Kept with the button beside the title, not reopened from More choices.
    await user.click(screen.getByRole('button', { name: 'More choices' }));
    expect(screen.queryByRole('menuitem', { name: 'Reopen' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'It’s an invoice' }));
    await waitFor(() => expect(acts).toEqual([{ action: 'reopen', expectedVersion: aside.version }]));
    await waitFor(() => expect(document.querySelector('[data-set-aside]')).toBeNull());
  });
});

describe('a private invoice', () => {
  it('is answered Private where the page asks which business, and comes back with “It’s for a business”', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const sent = vi.spyOn(services.client, 'request');
    renderApp('/finance/documents/fds_fxcloud', services);

    const ask = await waitFor(() => {
      const card = document.querySelector('[data-finance-ask]') as HTMLElement | null;
      if (!card) throw new Error('no question yet');
      return card;
    });
    await user.click(within(ask).getByRole('radio', { name: /Private, not for a business/ }));
    await user.click(within(ask).getByRole('button', { name: 'Choose' }));
    await waitFor(() => expect(document.querySelector('[data-set-aside="private"]')).toBeTruthy());
    expect(sent.mock.calls.find(([ep]) => ep.id === api.finance.dossiersAct.id)?.[1]).toMatchObject({
      body: { action: 'private' },
    });

    await user.click(screen.getByRole('button', { name: 'It’s for a business' }));
    await waitFor(() => expect(document.querySelector('[data-set-aside]')).toBeNull());
  });

  it('says its supplier’s next invoices are left alone only where Private marked that supplier', async () => {
    const f = api.finance;
    const params = { burrow: 'burrow-hq', dossierId: 'fds_fxcafe' };
    const later = /next invoices/;
    for (const [change, marks] of [
      [{ kind: 'purchase_invoice', counterpartyId: 'fcp_fxcloud' }, true],
      [{ kind: 'sales_invoice', counterpartyId: 'fcp_fxcloud' }, false],
      [{ kind: 'purchase_invoice', counterpartyId: null }, false],
    ] as const) {
      const services = fixtureServices({ finance: 'seeded' });
      const { dossier } = (await call(services, f.dossiersGet, { params })) as { dossier: FinanceDossier };
      const shown: FinanceDossier = { ...dossier, ...change, setAside: true, private: true };
      const real = services.client.session.call.bind(services.client.session);
      vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) =>
        ep.id === f.dossiersGet.id
          ? { status: 200, body: { dossier: shown }, requestId: 'req_get' }
          : real(ep, input, options),
      );
      const view = renderApp('/finance/documents/fds_fxcafe', services);
      const notice = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[data-set-aside="private"]');
        if (!el) throw new Error('no private notice yet');
        return el;
      });
      expect(later.test(notice.textContent ?? ''), JSON.stringify(change)).toBe(marks);
      view.unmount();
    }
  });
});
