/**
 * Finance's year-end checklist on the web (session minor 48): To do names each business's open year with how much is
 * answered and opens Reports → For your accountant for that year; the checklist there asks a BV's questions, saves the
 * owner's answers (empty ones as null) with the version it read, and goes to the accountant with one button; an
 * older box (minor 47) shows neither.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import type { RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

// In the last quarter of the fixture world's first fiscal year, so its checklist is open.
pinMockDate(new Date('2026-11-16T09:22:00.000Z'));

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

const HOLD = 'fad_fxholding';

function withProtocolMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const origState = session.state.bind(session);
  let lastRaw: ReturnType<typeof origState> | null = null;
  let lastWrapped: ReturnType<typeof origState> | null = null;
  session.state = () => {
    const raw = origState();
    if (raw === lastRaw && lastWrapped) return lastWrapped;
    lastRaw = raw;
    lastWrapped =
      raw.status === 'open'
        ? { ...raw, info: { ...raw.info, protocol: { major: raw.info.protocol.major, minor } } }
        : raw;
    return lastWrapped;
  };
  return services;
}

function open(url: string, minor = FINANCE_YEAR_END_MINOR) {
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const calls: RecordedCall[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    if (req.method !== 'GET') {
      const text = await req.clone().text();
      calls.push({
        method: req.method,
        path: parsed.pathname.replace('/api/v1', ''),
        body: text ? JSON.parse(text) : undefined,
      });
    }
    return world(req);
  });
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls };
}

const saves = (calls: RecordedCall[]) => calls.filter((c) => c.path.endsWith('/finance/year-end'));

describe('the year-end checklist', () => {
  it('names each business’s open year on To do and opens it in Reports', async () => {
    const user = userEvent.setup();
    open('/finance/todo');
    const row = await waitFor(() => {
      const el = document.querySelector(`[data-todo-row="year_end:${HOLD}:2026"]`);
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(document.querySelectorAll('[data-todo-group="year_end"] [data-todo-row]')).toHaveLength(2);
    expect(row.textContent).toContain('0');
    expect(row.textContent).toContain('6');
    await user.click(within(row).getAllByRole('link')[0] as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-year-end="2026"]')).not.toBeNull());
  });

  it('asks a BV’s questions, saves the answers with the version read, and hands it over', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance/reports?report=accountant&admin=${HOLD}&period=2026`);
    const card = await waitFor(() => {
      const el = document.querySelector('[data-year-end="2026"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(card.querySelector('[data-year-end-field="dgaSalary"]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-field="currentAccountLoan"]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-field="hours"]')).toBeNull();
    expect(card.querySelector('[data-year-end-current-account]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress')).toBe(
      '0/6',
    );

    // A business car asks its private kilometres; another car doesn't.
    const car = card.querySelector('[data-year-end-field="car"]') as HTMLElement;
    await user.click(car.querySelector('[data-choice="business"]') as HTMLElement);
    expect(card.querySelector('[data-year-end-field="carPrivateKm"]')).not.toBeNull();
    await user.click(car.querySelector('[data-choice="none"]') as HTMLElement);
    expect(card.querySelector('[data-year-end-field="carPrivateKm"]')).toBeNull();
    await user.type(card.querySelector('[data-year-end-field="dgaSalary"]') as HTMLElement, '58000');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);

    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    const body = saves(calls)[0]?.body as {
      administrationId: string;
      fiscalYear: number;
      answers: Record<string, unknown>;
      expectedVersion: number;
      handedOver?: boolean;
    };
    expect(body).toMatchObject({ administrationId: HOLD, fiscalYear: 2026, expectedVersion: 0 });
    expect(body.answers).toMatchObject({ car: 'none', dgaSalary: 5_800_000, dividend: null });
    // A BV isn't asked about hours, so the save doesn't carry them.
    expect('hours' in body.answers).toBe(false);
    expect(body.handedOver).toBeUndefined();
    await waitFor(() =>
      expect(card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress')).toBe(
        '2/6',
      ),
    );

    await user.click(card.querySelector('[data-year-end-hand="hand"]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(saves(calls)[1]?.body).toMatchObject({ expectedVersion: 1, handedOver: true });
    await waitFor(() => expect(card.querySelector('[data-year-end-hand="reopen"]')).not.toBeNull());
  });

  it('refuses an amount it can’t read without saving', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance/reports?report=accountant&admin=${HOLD}&period=2026`);
    const card = await waitFor(() => {
      const el = document.querySelector('[data-year-end="2026"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await user.type(card.querySelector('[data-year-end-field="dgaSalary"]') as HTMLElement, 'lots');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    expect(await screen.findByText('Type an amount, such as 1250.00.')).toBeTruthy();
    expect(saves(calls)).toHaveLength(0);
  });

  it('shows neither on an older box', async () => {
    open(`/finance/reports?report=accountant&admin=${HOLD}&period=2026`, FINANCE_YEAR_END_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-report="accountant"]')).not.toBeNull());
    expect(document.querySelector('[data-year-end]')).toBeNull();
    const { app } = open('/finance/todo', FINANCE_YEAR_END_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-todo-group]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="year_end"]')).toBeNull();
    app.unmount();
  });
});
