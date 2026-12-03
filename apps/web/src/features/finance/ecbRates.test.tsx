/**
 * An invoice in another currency than its euro books, against the fixture world (docs/architecture/finance.md, “ECB
 * rates”): without a draft its page names the ECB rate it is booked at instead of asking one, and a linked credit note's
 * page its invoice's; on the draft the rate is shown with where it comes from, and Change rate takes the owner's or the
 * ECB's again, from the ECB rates minor.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DraftReadyNote, FinanceDossier, FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_ECB_RATES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { fixtureEcbRate } from '../../app/financeFixtureFx';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { mockedServices, renderApp } from '../../test/renderApp';
import { fxRateText } from './format';
import { draftRateOf, rateInput } from './fxRate';
import { readyNoteText } from './lookWords';
import { refusalKey } from './model';

// pdf.js needs a real browser; the page beside the booking isn't what these tests are about.
vi.mock('../messaging/pdf', () => ({
  openPdf: async () => ({ numPages: 1, destroy: async () => {} }),
}));

const f = api.finance;
const burrow = 'burrow-hq';
const params = { burrow, dossierId: 'fds_fxcafe' };
/** The fixture world's made-up ECB rate for pounds (`financeFixtureFx.ts`). */
const GBP_ECB = '1.1990407674';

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

/**
 * The fixture world at `protocolMinor`, every REST call it answers kept; `page` changes the café's document page as the
 * box would give it.
 */
function world(
  protocolMinor = FINANCE_ECB_RATES_MINOR,
  page?: (body: Record<string, unknown>) => Record<string, unknown>,
) {
  const answer = createWebFixtureFetch({ finance: 'seeded' });
  const sent: { method: string; path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(url, init);
    const text = req.method === 'GET' ? '' : await req.clone().text();
    sent.push({
      method: req.method,
      path: url.pathname.replace('/api/v1', ''),
      body: text ? JSON.parse(text) : undefined,
    });
    const res = await answer(req);
    if (!page || req.method !== 'GET' || !url.pathname.endsWith(`/dossiers/${params.dossierId}`)) return res;
    return new Response(JSON.stringify(page(await res.json())), { status: res.status, headers: res.headers });
  });
  return { services: mockedServices(fetch, { protocolMinor }), sent };
}

/** The café's invoice in pounds. */
async function inPounds(services: AppServices): Promise<FinanceDossier> {
  const { dossier } = (await call(services, f.dossiersGet, { params })) as { dossier: FinanceDossier };
  const out = await call(services, f.dossiersUpdateFields, {
    params,
    body: { expectedVersion: dossier.version, fields: { ...dossier.fields, currency: 'GBP' } },
  });
  return out.dossier as FinanceDossier;
}

async function draftOf(services: AppServices): Promise<FinanceProposal> {
  const { proposals } = (await call(services, f.proposalsList, {
    params: { burrow },
    query: { dossierId: 'fds_fxcafe', status: 'draft' },
  })) as { proposals: FinanceProposal[] };
  const [draft] = proposals;
  if (!draft) throw new Error('no draft');
  return draft;
}

/** The café's draft with every amount in pounds at the owner's rate of 1. */
async function draftInPounds(services: AppServices): Promise<FinanceProposal> {
  await inPounds(services);
  const draft = await draftOf(services);
  const lines = draft.lines.map((l) => ({
    ...l,
    sourceCurrency: 'GBP',
    sourceAmount: l.debit || l.credit,
    fxRate: '1',
    fxSource: 'manual' as const,
  }));
  const out = await call(services, f.proposalsUpdate, {
    params: { burrow, proposalId: draft.id },
    body: { expectedVersion: draft.version, lines },
  });
  return out.proposal as FinanceProposal;
}

/** The café's invoice in pounds with its draft rejected: the page offers to propose it again. */
async function rejectedInPounds(services: AppServices): Promise<FinanceDossier> {
  await inPounds(services);
  const draft = await draftOf(services);
  await call(services, f.proposalsReject, {
    params: { burrow, proposalId: draft.id },
    body: { expectedVersion: draft.version },
  });
  const { dossier } = (await call(services, f.dossiersGet, { params })) as { dossier: FinanceDossier };
  return dossier;
}
const proposed = (sent: ReturnType<typeof world>['sent']) =>
  sent.find((c) => c.method === 'POST' && c.path.endsWith('/dossiers/fds_fxcafe/act'))?.body;

describe('an invoice the ECB has a rate for', () => {
  it('names the ECB’s rate and its day instead of asking one, and Propose a booking sends no rate', async () => {
    const user = userEvent.setup();
    const { services, sent } = world();
    const dossier = await rejectedInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);

    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('none'));
    const propose = (await within(booking()).findByRole('button', {
      name: 'Propose a booking',
    })) as HTMLButtonElement;
    const note = booking().querySelector('[data-ecb-rate]');
    expect(note?.getAttribute('data-ecb-rate')).toBe(dossier.fields.issueDate);
    expect(note?.textContent).toContain('1.19904');
    expect(propose.disabled).toBe(false);
    await user.click(propose);
    await waitFor(() =>
      expect(proposed(sent)).toEqual({ action: 'ready', expectedVersion: dossier.version }),
    );
  });

  it('takes the owner’s own rate after they rejected the draft at the ECB’s', async () => {
    const user = userEvent.setup();
    const { services, sent } = world();
    const dossier = await rejectedInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);

    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('none'));
    const own = await within(booking()).findByRole('textbox', { name: 'EUR for 1 GBP' });
    const propose = within(booking()).getByRole('button', { name: 'Propose a booking' }) as HTMLButtonElement;
    await user.type(own, 'abc');
    expect(propose.disabled).toBe(true);
    await user.clear(own);
    await user.type(own, '1.17');
    await user.click(propose);
    await waitFor(() =>
      expect(proposed(sent)).toEqual({ action: 'ready', expectedVersion: dossier.version, fxRate: '1.17' }),
    );
  });
});

describe('a credit note that takes its invoice’s rate', () => {
  /** The page as the box gives it for a credit note whose invoice holds a rate: that rate, and no ECB one. */
  const INVOICE_RATE = '1.17';
  const linked = (body: Record<string, unknown>) => ({
    ...body,
    ecbRate: null,
    invoiceRate: { currency: 'GBP', rate: INVOICE_RATE },
  });

  it('names its invoice’s rate after a rejected draft, and Propose a booking sends no rate', async () => {
    const user = userEvent.setup();
    const { services, sent } = world(FINANCE_ECB_RATES_MINOR, linked);
    const dossier = await rejectedInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);

    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('none'));
    const propose = (await within(booking()).findByRole('button', {
      name: 'Propose a booking',
    })) as HTMLButtonElement;
    expect(booking().querySelector('[data-invoice-rate]')?.getAttribute('data-invoice-rate')).toBe(
      INVOICE_RATE,
    );
    expect(booking().querySelector('[data-ecb-rate]')).toBeNull();
    expect(propose.disabled).toBe(false);
    await user.click(propose);
    await waitFor(() =>
      expect(proposed(sent)).toEqual({ action: 'ready', expectedVersion: dossier.version }),
    );
  });

  it('takes a rate the owner types instead, as theirs', async () => {
    const user = userEvent.setup();
    const { services, sent } = world(FINANCE_ECB_RATES_MINOR, linked);
    const dossier = await rejectedInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);

    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('none'));
    const own = await within(booking()).findByRole('textbox', { name: 'EUR for 1 GBP' });
    await user.type(own, '1.2');
    await user.click(within(booking()).getByRole('button', { name: 'Propose a booking' }));
    await waitFor(() =>
      expect(proposed(sent)).toEqual({ action: 'ready', expectedVersion: dossier.version, fxRate: '1.2' }),
    );
  });
});

describe('the rate on a draft', () => {
  it('shows where the rate comes from, and Change rate takes the owner’s or the ECB’s again', async () => {
    const user = userEvent.setup();
    const { services, sent } = world();
    const draft = await draftInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);

    await waitFor(() =>
      expect(booking()?.querySelector('[data-draft-rate]')?.getAttribute('data-draft-rate')).toBe('manual'),
    );
    await user.click(within(booking()).getByRole('button', { name: 'Change rate' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: 'EUR for 1 GBP' }) as HTMLInputElement;
    expect(input.value).toBe('1');
    await user.click(within(dialog).getByRole('button', { name: 'Use the ECB’s rate' }));
    expect(input.value).toBe(GBP_ECB);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const patches = sent.filter((c) => c.method === 'PATCH' && c.path.endsWith(`/proposals/${draft.id}`));
    expect(patches.at(-1)?.body).toEqual({
      expectedVersion: draft.version,
      fxRate: GBP_ECB,
    });
    await waitFor(() =>
      expect(booking().querySelector('[data-draft-rate]')?.getAttribute('data-draft-rate')).toBe('ecb'),
    );
    const changed = await draftOf(services);
    expect(changed.fxDate).not.toBeNull();
    // £74.38 at the ECB's rate.
    expect(changed.lines.find((l) => l.accountCode === '4120')?.debit).toBe(8918);
  });

  it('says why the box refused a rate, in the dialog', async () => {
    const user = userEvent.setup();
    const { services } = world();
    await draftInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);
    await waitFor(() => expect(booking()?.querySelector('[data-draft-rate]')).toBeTruthy());
    await user.click(within(booking()).getByRole('button', { name: 'Change rate' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: 'EUR for 1 GBP' });
    await user.clear(input);
    await user.type(input, '0.00001');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    // Every amount would come to nothing: the dialog says so, not that a field is wrong.
    expect(await within(dialog).findByText(/would come to nothing/)).toBeTruthy();
    for (const reason of ['fx_not_a_rate', 'fx_too_large', 'fx_not_faithful'] as const)
      expect(refusalKey({ code: 'bad_request', status: 400, reason })).toBe(`fin.err.${reason}`);
  });

  it('offers no Change rate on a box before the ECB rates minor', async () => {
    const { services } = world(FINANCE_ECB_RATES_MINOR - 1);
    await draftInPounds(services);
    renderApp('/finance/documents/fds_fxcafe', services);
    await waitFor(() =>
      expect(booking()?.querySelector('[data-draft-rate]')?.getAttribute('data-draft-rate')).toBe('manual'),
    );
    expect(within(booking()).queryByRole('button', { name: 'Change rate' })).toBeNull();
  });
});

describe('a rate in words', () => {
  const line = {
    sourceCurrency: 'USD',
    sourceAmount: 12100,
    fxRate: '0.9236168837',
    fxSource: 'ecb',
  } as const;
  const lines = (over: Partial<FinanceProposal['lines'][number]>[]) =>
    over.map((o) => ({ ...line, ...o })) as unknown as FinanceProposal['lines'];

  it('reads the one rate a draft’s lines carry, and the ECB day only for the ECB’s', () => {
    expect(draftRateOf({ lines: lines([{}, {}]), fxDate: '2026-12-03' })).toEqual({
      currency: 'USD',
      rate: '0.9236168837',
      source: 'ecb',
      date: '2026-12-03',
    });
    expect(draftRateOf({ lines: lines([{ fxSource: 'manual' }]), fxDate: '2026-12-03' })?.date).toBeNull();
    expect(draftRateOf({ lines: lines([{}, { fxSource: 'manual' }]), fxDate: null })?.source).toBeNull();
    expect(draftRateOf({ lines: lines([{}, { fxRate: '0.95' }]), fxDate: null })).toBeNull();
    expect(draftRateOf({ lines: lines([{ sourceCurrency: null, fxRate: null }]), fxDate: null })).toBeNull();
  });

  it('writes a rate to six digits in the page’s language, and as the owner types it', () => {
    expect(fxRateText('0.9236168837', 'en')).toBe('0.923617');
    expect(fxRateText('0.9236168837', 'nl')).toBe('0,923617');
    expect(fxRateText('0.0000501842', 'en')).toBe('0.0000501842');
    expect(fxRateText('1.25', 'en')).toBe('1.25');
    expect(rateInput('0.9236168837', 'nl')).toBe('0,9236168837');
    expect(rateInput('0.9236168837', 'en')).toBe('0.9236168837');
  });

  it('names the ECB’s rate and its day on a ready draft in To do', () => {
    const note: DraftReadyNote = {
      code: 'ecb_rate',
      currency: 'USD',
      rate: '0.9236168837',
      date: '2026-12-03',
    };
    const t = (key: string, values?: Record<string, string | number>) => `${key} ${JSON.stringify(values)}`;
    const text = readyNoteText(note, t, { day: () => '3 Dec', rate: () => '0.923617' });
    expect(text).toContain('fin.readyNote.ecb_rate');
    expect(text).toContain('"date":"3 Dec"');
    expect(text).toContain('"rate":"0.923617"');
    expect(text).toContain('"currency":"USD"');
  });
});

describe('the fixture world’s ECB rates', () => {
  it('gives an invoice in pounds its made-up rate, and a receipt none, as the box does', () => {
    const dossier = (kind: string) =>
      ({ kind, fields: { currency: 'GBP', issueDate: '2026-12-02' } }) as unknown as FinanceDossier;
    const books = { baseCurrency: 'EUR' };
    expect(fixtureEcbRate(dossier('purchase_invoice'), books)).toEqual({
      currency: 'GBP',
      rate: GBP_ECB,
      date: '2026-12-02',
    });
    expect(fixtureEcbRate(dossier('receipt'), books)).toBeNull();
  });
});
