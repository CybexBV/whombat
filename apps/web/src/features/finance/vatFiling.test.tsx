/**
 * Web tests for the VAT return marked filed and *Keep aside for tax* (`FINANCE_VAT_FILED_MINOR`):
 * - Reports → VAT return shows *Mark as filed* with the settlement Whombat will draft, waits while something stands in
 *   the way, sends the figures as read and shows the return as filed; an older box shows none of it;
 * - Overview → a business's card shows what to keep aside, and its assessments dialog sends whole euros as cents;
 * - typed whole euros read the same way everywhere.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_VAT_FILED_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { wholeEurosInput } from './VatFiling';

pinMockDate();

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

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

function open(url: string, minor = FINANCE_VAT_FILED_MINOR) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' });
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls };
}

const panel = async (state: 'open' | 'filed') =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-vat-filing="${state}"]`);
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });

describe('Reports → VAT return: marked filed', () => {
  it('shows the settlement it will draft, sends the figures as read and then shows the return filed', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`);
    const card = await panel('open');
    expect(card.querySelector('[data-settlement-line="settlement"]')).toBeTruthy();
    expect(card.querySelectorAll('[data-settlement-line="vat"]')).toHaveLength(2);
    const mark = card.querySelector<HTMLButtonElement>('[data-vat-mark-filed]');
    expect(mark?.disabled).toBe(false);
    await user.click(mark as HTMLButtonElement);
    const form = await waitFor(() => {
      const el = document.querySelector<HTMLFormElement>('[data-vat-mark-form]');
      expect(el).toBeTruthy();
      return el as HTMLFormElement;
    });
    await user.click(within(form).getByRole('button', { name: /mark as filed/i }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/finance/vat/filings'))).toBe(true));
    const sent = calls.find((c) => c.path.endsWith('/finance/vat/filings'))?.body as Record<string, unknown>;
    expect(sent).toMatchObject({
      administrationId: HOLD,
      period: '2026-Q2',
      fiveG: 136_100,
      figuresKey: expect.any(String),
    });
    expect(sent.filedOn).toBe('2026-09-23');
    const filed = await panel('filed');
    expect(filed.querySelector('[data-vat-settlement="draft"]')).toBeTruthy();

    // Taken back, it can be marked again.
    await user.click(filed.querySelector('[data-vat-filing-undo]') as HTMLButtonElement);
    await panel('open');
    expect(calls.some((c) => c.path.endsWith('/finance/vat/filings/undo'))).toBe(true);
  });

  it('waits while a document of the period isn’t booked', async () => {
    open(`/finance/reports?report=vat&admin=${TRADE}&period=2026-Q2`);
    const card = await panel('open');
    expect(card.querySelector('[data-vat-block="documents"]')).toBeTruthy();
    expect(card.querySelector<HTMLButtonElement>('[data-vat-mark-filed]')?.disabled).toBe(true);
  });

  it('isn’t there on an older box', async () => {
    open(`/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`, FINANCE_VAT_FILED_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-vat-hero]')).toBeTruthy());
    expect(document.querySelector('[data-vat-filing]')).toBeNull();
  });
});

describe('Overview → keep aside for tax', () => {
  it('shows what to keep aside and sends an assessment in cents', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance?admin=${HOLD}`);
    const aside = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-set-aside]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(Number(aside.dataset.setAside)).toBeGreaterThan(0);
    await user.click(aside.querySelector('[data-set-aside-enter]') as HTMLButtonElement);
    const year = await waitFor(() => {
      const el = document.querySelector<HTMLFormElement>('[data-assessment-year="2026-01-01"]');
      expect(el).toBeTruthy();
      return el as HTMLFormElement;
    });
    await user.type(within(year).getAllByRole('textbox')[0] as HTMLElement, '12000');
    await user.click(within(year).getByRole('button'));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/finance/tax-assessments'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/finance/tax-assessments'))?.body).toMatchObject({
      administrationId: HOLD,
      kind: 'vpb',
      from: '2026-01-01',
      amount: 1_200_000,
    });
  });
});

describe('typed whole euros', () => {
  it('reads whole euros as cents, empty as nothing, and refuses cents', () => {
    expect(wholeEurosInput('1.361')).toBe(136_100);
    expect(wholeEurosInput(' −250 ')).toBe(-25_000);
    expect(wholeEurosInput('')).toBeNull();
    expect(wholeEurosInput('12,50')).toBe('invalid');
  });
});
