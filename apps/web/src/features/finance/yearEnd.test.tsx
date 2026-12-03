/**
 * Finance's year-end checklist on the web (session minor 48): To do names each business's open year with how much is
 * answered and opens Reports → For your accountant for that year; the checklist there asks a BV's questions, saves
 * only the owner's changes with the version it started from, keeps the owner's typing and says so when another device
 * saved first, reads numbers as typed (and checks only those on screen), and goes to the accountant with one button;
 * an older box (minor 47) shows neither and is never asked.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '@whombat/core/contracts';
import { FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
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
const BURROW = 'burrow-hq';
// Reports' period as the router writes it: a string, quoted in the search.
const REPORTS = `/finance/reports?report=accountant&admin=${HOLD}&period=%222026%22`;

afterEach(() => {
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
});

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
    const text = req.method === 'GET' ? '' : await req.clone().text();
    calls.push({
      method: req.method,
      path: parsed.pathname.replace('/api/v1', ''),
      body: text ? JSON.parse(text) : undefined,
    });
    return world(req);
  });
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls, services };
}

type SaveBody = {
  administrationId: string;
  fiscalYear: number;
  answers: Record<string, unknown>;
  expectedVersion: number;
  handedOver?: boolean;
};
const saves = (calls: RecordedCall[]) =>
  calls.filter((c) => c.method === 'POST' && c.path.endsWith('/finance/year-end'));
const sent = (calls: RecordedCall[], n: number) => saves(calls)[n]?.body as SaveBody;

async function card2026(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector('[data-year-end="2026"]');
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
}
const field = (card: HTMLElement, key: string) =>
  card.querySelector(`[data-year-end-field="${key}"]`) as HTMLElement;
const choose = (card: HTMLElement, key: string, value: string) =>
  field(card, key).querySelector(`[data-choice="${value}"]`) as HTMLElement;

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

  it('asks a BV’s questions, saves the owner’s changes with the version read, and hands it over', async () => {
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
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
    const body = sent(calls, 0);
    expect(body).toMatchObject({ administrationId: HOLD, fiscalYear: 2026, expectedVersion: 0 });
    // Only what the owner changed goes: not the questions left alone, and not hours, which a BV isn't asked.
    expect(body.answers).toEqual({ car: 'none', dgaSalary: 5_800_000 });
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

  it('keeps the owner’s typing when another device saved first, says so, and saves only their change', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'note'), 'Moved office in May');

    // Another device answers the dividend while this one is typing, and this page reads the checklist again.
    const other = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { dividend: true, dividendDate: '2026-06-01', dividendAmount: 1_000_000 },
        expectedVersion: 0,
      },
    } as never);
    expect(other.status).toBe('ok');
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress')).toBe(
        '1/6',
      ),
    );
    expect((field(card, 'note') as HTMLTextAreaElement).value).toBe('Moved office in May');

    // Saving goes against the version the form started from, with the note only: refused, the typing kept.
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    expect(sent(calls, 1)).toMatchObject({ expectedVersion: 0, answers: { note: 'Moved office in May' } });
    expect(Object.keys(sent(calls, 1).answers)).toEqual(['note']);
    expect((field(card, 'note') as HTMLTextAreaElement).value).toBe('Moved office in May');
    // The other device's answer shows now, under the owner's own.
    expect(choose(card, 'dividend', 'true').getAttribute('aria-pressed')).toBe('true');

    // Saved again knowingly: both answers stay.
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(sent(calls, 2)).toMatchObject({ expectedVersion: 1, answers: { note: 'Moved office in May' } });
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).toBeNull());
    expect(choose(card, 'dividend', 'true').getAttribute('aria-pressed')).toBe('true');
  });

  it('follows a legal form changed elsewhere while nobody is typing', async () => {
    const { services } = open(REPORTS);
    const card = await card2026();
    const request = (endpoint: unknown, input: unknown) =>
      services.client.request(endpoint as never, input as never);
    const setForm = async (formKind: 'bv' | 'eenmanszaak') => {
      const got = await request(api.finance.administrationsGet, {
        params: { burrow: BURROW, administrationId: HOLD },
      });
      if (got.status !== 'ok') throw new Error('no administration');
      const { version } = (got.data as { administration: { version: number } }).administration;
      const changed = await request(api.finance.administrationsUpdate, {
        params: { burrow: BURROW, administrationId: HOLD },
        body: { expectedVersion: version, changes: { formKind } },
      });
      expect(changed.status).toBe('ok');
    };
    // Elsewhere, as an eenmanszaak for a while, the owner gave their hours and car; then the business was a BV again.
    await setForm('eenmanszaak');
    const saved = await request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { hours: 1400, car: 'none' },
        expectedVersion: 0,
      },
    });
    expect(saved.status).toBe('ok');
    await setForm('bv');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(choose(card, 'car', 'none').getAttribute('aria-pressed')).toBe('true'));
    expect(field(card, 'hours')).toBeNull();

    // Back to an eenmanszaak: the checklist's version stays, its answers change with the form, and the form follows.
    await setForm('eenmanszaak');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect((field(card, 'hours') as HTMLInputElement | null)?.value).toBe('1400'));
  });

  it('refuses an amount it can’t read or below zero, on the field, without saving', async () => {
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), 'lots');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-error="dgaSalary"]')).not.toBeNull());
    await user.clear(field(card, 'dgaSalary'));
    await user.type(field(card, 'dgaSalary'), '-500');
    expect(card.querySelector('[data-year-end-error="dgaSalary"]')).toBeNull();
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-error="dgaSalary"]')).not.toBeNull());
    expect(saves(calls)).toHaveLength(0);
  });

  it('keeps a Dutch “122,5” as typed and says it isn’t a whole number; a hidden amount never blocks a save', async () => {
    sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    await user.click(choose(card, 'car', 'business'));
    await user.type(field(card, 'carPrivateKm'), '122,5');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-error="carPrivateKm"]')).not.toBeNull());
    expect((field(card, 'carPrivateKm') as HTMLInputElement).value).toBe('122,5');
    expect(saves(calls)).toHaveLength(0);
    await user.clear(field(card, 'carPrivateKm'));
    await user.type(field(card, 'carPrivateKm'), '1.225');

    // A dividend amount typed and then hidden by answering no: not checked, not sent.
    await user.click(choose(card, 'dividend', 'true'));
    await user.type(field(card, 'dividendAmount'), 'veel');
    await user.click(choose(card, 'dividend', 'false'));
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(sent(calls, 0).answers).toEqual({ car: 'business', carPrivateKm: 1225, dividend: false });
  });

  it('shows neither on an older box, and never asks it', async () => {
    const reports = open(REPORTS, FINANCE_YEAR_END_MINOR - 1);
    // The list for your accountant has come: the checklist would have been asked before it.
    await waitFor(() =>
      expect(reports.calls.some((c) => c.path.endsWith('/finance/reports/accountant'))).toBe(true),
    );
    await waitFor(() => expect(document.querySelector('[data-report="accountant"]')).not.toBeNull());
    expect(document.querySelector('[data-year-end]')).toBeNull();
    expect(reports.calls.some((c) => c.path.endsWith('/finance/year-end'))).toBe(false);
    reports.app.unmount();
    const { app } = open('/finance/todo', FINANCE_YEAR_END_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-todo-group]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="year_end"]')).toBeNull();
    app.unmount();
  });
});
