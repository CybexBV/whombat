/**
 * Stopping a business from a date on the web (Whombat finance.md):
 * - Settings → BusinessForm offers “Stopped on” from minor 92, explains plainly what setting or clearing it does,
 *   saves `endedOn` (and clears it via *Clear date*), and shows it in History;
 * - below minor 92 the field is hidden and never sent;
 * - Settings → Finance shows a calm stopped badge in the Businesses list and caps `bookYears` at `endedOn`;
 * - Finance → Overview shows the stopped business with a calm stopped badge and no threshold alarms;
 * - Reports offers and opens periods up to the stop day only (the Opgaaf ICP too), and none before the books when the
 *   business stopped before they began.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_BUSINESS_STOP_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer } from '../../test/recordingWorld';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';
import { bookYears } from './FinanceSettingsPage';
import { latestFinishedFiling, reportsLastDay } from './model';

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

  it('hides Stopped on and never sends endedOn below minor 92', async () => {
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

/**
 * Reports for Example Trading with its books' first day and stop day set as the box sends them, and the deadlines list's
 * report periods as the box gives them for such a business. Records every address asked.
 */
function openStopped(url: string, over: { startDate: string; endedOn: string; reportPeriods?: string[] }) {
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const urls: URL[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    urls.push(parsed);
    const req = input instanceof Request ? input : new Request(parsed, init);
    const res = await world(req);
    if (req.method !== 'GET') return res;
    if (parsed.pathname.endsWith('/finance/administrations')) {
      const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
      return jsonAnswer({
        ...data,
        administrations: data.administrations.map((a) =>
          a.id === TRADE ? { ...a, startDate: over.startDate, endedOn: over.endedOn } : a,
        ),
      });
    }
    if (over.reportPeriods && parsed.pathname.endsWith('/finance/deadlines')) {
      const data = (await res.clone().json()) as {
        businesses: { administrationId: string; reportPeriods?: string[] }[];
      };
      for (const b of data.businesses) if (b.administrationId === TRADE) b.reportPeriods = over.reportPeriods;
      return jsonAnswer(data);
    }
    return res;
  });
  const minor = FINANCE_BUSINESS_STOP_MINOR;
  const app = renderApp(url, atMinor(mockedServices(fetch, { protocolMinor: minor }), minor));
  const asked = (path: string) =>
    urls.filter((u) => u.pathname.endsWith(path)).map((u) => u.searchParams.get('period'));
  const offered = () =>
    [...(screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement).options].map((o) => o.value);
  return { app, asked, offered };
}

/** The first day of a period key (a year, a quarter or a month). */
const firstDay = (p: string) =>
  /^\d{4}$/.test(p)
    ? `${p}-01-01`
    : /-Q\d$/.test(p)
      ? `${p.slice(0, 4)}-${String((Number(p.slice(-1)) - 1) * 3 + 1).padStart(2, '0')}-01`
      : `${p}-01`;

describe('Reports for a stopped business', () => {
  it('works out the last day Reports offers, and leaves out ICP filings after the stop', () => {
    expect(reportsLastDay({ startDate: '2026-01-01', endedOn: null }, '2026-09-23')).toBe('2026-09-23');
    expect(reportsLastDay({ startDate: '2026-01-01', endedOn: '2026-03-15' }, '2026-09-23')).toBe(
      '2026-03-15',
    );
    expect(reportsLastDay({ startDate: '2026-01-01', endedOn: '2025-12-31' }, '2026-09-23')).toBeNull();
    const months = ['01', '02', '03'].map((m) => ({
      kind: 'month',
      from: `2026-${m}-01`,
      to: `2026-${m}-28`,
    }));
    expect(latestFinishedFiling(months, '2026-09-23', '2026-01-01')).toBe('2026-03');
    expect(latestFinishedFiling(months, '2026-09-23', '2026-01-01', '2026-02-10')).toBe('2026-02');
  });

  it('opens the Opgaaf ICP on a period up to the stop day, and offers none after it', async () => {
    // Today is 23 September 2026; the business stopped on 15 March.
    const view = openStopped(`/finance/reports?admin=${TRADE}&report=icp`, {
      startDate: '2026-01-01',
      endedOn: '2026-03-15',
    });
    const hero = await waitFor(() => {
      const el = document.querySelector('[data-icp-hero]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const opened = hero.getAttribute('data-icp-period') as string;
    expect(firstDay(opened) <= '2026-03-15').toBe(true);
    for (const p of view.asked('/finance/reports/icp'))
      expect(firstDay(p as string) <= '2026-03-15').toBe(true);
    expect(view.offered()).toContain(opened);
    expect(view.offered().filter((p) => firstDay(p) > '2026-03-15')).toEqual([]);
    view.app.unmount();
  });

  it('offers nothing before the books when the business stopped before they began', async () => {
    // Stopped at the end of 2025; its books start on 1 January 2026.
    const stop = { startDate: '2026-01-01', endedOn: '2025-12-31', reportPeriods: [] };
    const pl = openStopped(`/finance/reports?admin=${TRADE}`, stop);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Period' })).toBeTruthy());
    expect(pl.offered()).toEqual(['2026']);
    pl.app.unmount();

    const vat = openStopped(`/finance/reports?admin=${TRADE}&report=vat`, stop);
    await waitFor(() => expect(vat.asked('/finance/reports/vat').length).toBeGreaterThan(0));
    for (const p of [...vat.asked('/finance/reports/vat'), ...vat.offered()])
      expect(firstDay(p as string) >= '2026-01-01').toBe(true);
    vat.app.unmount();

    const icp = openStopped(`/finance/reports?admin=${TRADE}&report=icp`, stop);
    await waitFor(() => expect(icp.asked('/finance/reports/icp').length).toBeGreaterThan(0));
    for (const p of [...icp.asked('/finance/reports/icp'), ...icp.offered()])
      expect(firstDay(p as string) >= '2026-01-01').toBe(true);
    icp.app.unmount();
  });
});
