/**
 * Stopping a business from a date on the web (Whombat finance.md):
 * - Settings → BusinessForm offers “Stopped on” from minor 90, explains plainly what setting or clearing it does,
 *   saves `endedOn` (and clears it via *Clear date*), and shows it in History;
 * - below minor 90 the field is hidden and never sent;
 * - Settings → Finance shows a calm stopped badge in the Businesses list and caps `bookYears` at `endedOn`;
 * - Finance → Overview shows the stopped business with a calm stopped badge and no threshold alarms.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_BUSINESS_STOP_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { bookYears } from './FinanceSettingsPage';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

pinMockDate();

function atMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const state = session.state.bind(session);
  let raw: ReturnType<typeof state> | null = null;
  let wrapped: ReturnType<typeof state> | null = null;
  session.state = () => {
    const now = state();
    if (now === raw && wrapped) return wrapped;
    raw = now;
    wrapped =
      now.status === 'open'
        ? { ...now, info: { ...now.info, protocol: { major: now.info.protocol.major, minor } } }
        : now;
    return wrapped;
  };
  return services;
}

async function request<E extends Parameters<AppServices['client']['request']>[0]>(
  services: AppServices,
  ep: E,
  input: { params?: Record<string, string>; body?: unknown },
) {
  const result = await services.client.request(ep, {
    ...input,
    params: { burrow: BURROW, ...(input.params ?? {}) },
  } as never);
  if (result.status !== 'ok') throw new Error(`${ep.id}: ${result.status}`);
  return result.data as Record<string, unknown>;
}

async function stopBusiness(services: AppServices, adminId: string, endedOn: string | null) {
  const before = (await request(services, f.administrationsGet, { params: { administrationId: adminId } }))
    .administration as FinanceAdministration;
  await request(services, f.administrationsUpdate, {
    params: { administrationId: adminId },
    body: { expectedVersion: before.version, changes: { endedOn } },
  });
}

describe('stopping a business on the web', () => {
  it('sets and clears Stopped on in BusinessForm with a plain explanation and history', async () => {
    const user = userEvent.setup();
    const services = atMinor(fixtureServices({ finance: 'seeded' }), FINANCE_BUSINESS_STOP_MINOR);
    const sent: { changes: Partial<FinanceAdministration> }[] = [];
    const session = services.client.session;
    const call = session.call.bind(session);
    vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.administrationsUpdate.id) sent.push(input.body as never);
      return call(ep, input, options);
    });

    renderApp(`/settings?tab=finance&admin=${TRADE}`, services);
    const input = (await screen.findByLabelText('Stopped on')) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(document.querySelector('[data-business-ended-explain]')).toBeNull();

    // Setting a date explains what stopping does before saving.
    fireEvent.change(input, { target: { value: '2025-12-31' } });
    const explain = document.querySelector('[data-business-ended-explain]');
    expect(explain?.textContent).toMatch(/2025/);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ changes: { endedOn: '2025-12-31' } });

    // History names Stopped on after saving.
    await waitFor(() => {
      const historyItems = screen.getAllByText(/Stopped on/);
      expect(historyItems.length).toBeGreaterThanOrEqual(2);
    });

    // Clearing the date via Clear date explains undoing and sends null.
    const clearBtn = await screen.findByRole('button', { name: 'Clear date' });
    await user.click(clearBtn);
    expect(document.querySelector('[data-business-ended-explain]')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ changes: { endedOn: null } });
  });

  it('hides Stopped on and never sends endedOn below minor 90', async () => {
    const user = userEvent.setup();
    const services = atMinor(fixtureServices({ finance: 'seeded' }), FINANCE_BUSINESS_STOP_MINOR - 1);
    const sent: { changes: Partial<FinanceAdministration> }[] = [];
    const session = services.client.session;
    const call = session.call.bind(session);
    vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.administrationsUpdate.id) sent.push(input.body as never);
      return call(ep, input, options);
    });

    renderApp(`/settings?tab=finance&admin=${TRADE}`, services);
    await screen.findByLabelText('Books start on');
    expect(screen.queryByLabelText('Stopped on')).toBeNull();

    // Saving another field never includes endedOn.
    const shortName = screen.getByLabelText('Short name');
    await user.clear(shortName);
    await user.type(shortName, 'Trading Co');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect('endedOn' in (sent[0]?.changes ?? {})).toBe(false);
  });

  it('shows a calm stopped badge on Settings and Overview, and caps bookYears', async () => {
    const services = atMinor(fixtureServices({ finance: 'seeded' }), FINANCE_BUSINESS_STOP_MINOR);
    await stopBusiness(services, TRADE, '2025-12-31');

    // Settings → Finance shows stopped badge on Example Trading B.V.
    const settingsView = renderApp('/settings?tab=finance', services);
    const badge = await waitFor(() => {
      const el = document.querySelector('[data-business-stopped="2025-12-31"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(badge.textContent).toMatch(/Stopped/i);
    settingsView.unmount();

    // Overview shows the calm stopped badge on Example Trading B.V. and no badge on Voorbeeld Holding B.V.
    renderApp('/finance', services);
    const tradeCard = await waitFor(() => {
      const el = document.querySelector(`[data-finance-business="${TRADE}"]`);
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const ovBadge = tradeCard.querySelector('[data-business-stopped="2025-12-31"]');
    expect(ovBadge).not.toBeNull();
    expect(ovBadge?.textContent).toMatch(/Stopped/i);
    expect(tradeCard.querySelector('[data-overview-thresholds]')).toBeNull();

    const holdCard = document.querySelector(`[data-finance-business="${HOLD}"]`) as HTMLElement;
    expect(holdCard).not.toBeNull();
    expect(holdCard.querySelector('[data-business-stopped]')).toBeNull();
    expect(within(tradeCard).queryByText(/VAT every/i)).toBeNull();

    // bookYears stops at endedOn's fiscal year.
    expect(
      bookYears({ startDate: '2024-01-01', fiscalYearStartMonth: 1, endedOn: '2025-12-31' }, '2027-02-10'),
    ).toEqual([2025, 2024]);
  });
});
