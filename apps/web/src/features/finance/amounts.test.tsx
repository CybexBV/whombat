/**
 * Amounts the owner types, against the fixture world (Whombat finance.md): every form reads them in the notation it
 * shows them in, the page's language, so an amount left as it was saves as it was, also with three decimals; and the
 * document's field form keeps the amounts when the owner corrects the invoice's currency.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier, FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import { EN_FINANCE } from '../../i18n/en-finance';
import { NL_FINANCE } from '../../i18n/nl-finance';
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

afterEach(() => {
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
});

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

/** Holding's dossier for Acme's invoice, its fields changed to `fields`. */
async function acmeDossier(services: AppServices, fields: Partial<FinanceDossier['fields']>) {
  const out = await call(services, f.proposalsList, {
    query: { administrationId: HOLD, status: 'draft', limit: 200 },
  });
  const draft = (out.proposals as FinanceProposal[]).find(
    (p) => p.dossierId && p.description.startsWith('Acme'),
  ) as FinanceProposal;
  const dossierId = draft.dossierId as string;
  const before = (await call(services, f.dossiersGet, { params: { dossierId } })).dossier as FinanceDossier;
  await call(services, f.dossiersUpdateFields, {
    params: { dossierId },
    body: { expectedVersion: before.version, fields: { ...before.fields, ...fields } },
  });
  return dossierId;
}

const dossierNow = async (services: AppServices, dossierId: string) =>
  (await call(services, f.dossiersGet, { params: { dossierId } })).dossier as FinanceDossier;

const LANGUAGES = [
  { locale: 'en-GB', words: EN_FINANCE, shown: '12.500' },
  { locale: 'nl-NL', words: NL_FINANCE, shown: '12,500' },
] as const;

describe('three decimals left as they were', () => {
  for (const { locale, words, shown } of LANGUAGES) {
    it(`saves the field form’s amounts unchanged in ${locale}`, async () => {
      sessionStorage.setItem(LOCALE_OVERRIDE_KEY, locale);
      const user = userEvent.setup();
      const services = fixtureServices({ finance: 'seeded' });
      const dossierId = await acmeDossier(services, {
        currency: 'KWD',
        totalNet: 12500,
        totalVat: 0,
        totalGross: 12500,
        amountDue: 12500,
        vat: [],
      });
      renderApp(`/finance/documents/${dossierId}`, services);
      await user.click(await screen.findByRole('button', { name: words['fin.edit'] }));
      const form = await screen.findByRole('dialog');
      expect((within(form).getByLabelText(words['fin.f.net']) as HTMLInputElement).value).toBe(shown);
      // Only the payment reference changes; the amounts go back as they came.
      await user.type(within(form).getByLabelText(words['fin.f.reference']), 'X');
      await user.click(within(form).getByRole('button', { name: words['fin.save'] }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const now = await dossierNow(services, dossierId);
      expect(now.fields).toMatchObject({ currency: 'KWD', totalNet: 12500, totalGross: 12500 });
    });

    it(`makes a new journal entry of the amount typed in ${locale}`, async () => {
      sessionStorage.setItem(LOCALE_OVERRIDE_KEY, locale);
      const user = userEvent.setup();
      const services = fixtureServices({ finance: 'seeded' });
      await call(services, f.administrationsUpdate, {
        params: { administrationId: HOLD },
        body: { expectedVersion: 1, changes: { baseCurrency: 'KWD' } },
      });
      const sent = vi.spyOn(services.client, 'request');
      renderApp(`/finance/journal?admin=${HOLD}`, services);
      await user.click(await screen.findByRole('button', { name: words['fin.jr.new'] }));
      const form = await screen.findByRole('dialog');
      await user.type(within(form).getByLabelText(words['fin.jr.newWhat']), 'Correction');
      const [debit] = within(form).getAllByRole('textbox', { name: words['fin.jr.lineDebit'] });
      const credits = within(form).getAllByRole('textbox', { name: words['fin.jr.lineCredit'] });
      await user.type(debit as HTMLElement, shown);
      await user.type(credits[1] as HTMLElement, shown);
      await user.click(within(form).getByRole('button', { name: words['fin.jr.makeDraft'] }));
      const created = () => sent.mock.calls.find(([ep]) => ep.id === f.proposalsCreate.id);
      await waitFor(() => expect(created()).toBeTruthy());
      const made = created();
      if (!made) throw new Error('no draft made');
      const { body } = made[1] as { body: FinanceProposal };
      expect(body.lines.map((l) => [l.debit, l.credit])).toEqual([
        [12500, 0],
        [0, 12500],
      ]);
    });
  }
});

describe('the invoice’s currency, corrected', () => {
  it('keeps the amounts when the owner says a guess read in euros is in yen', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // A PDF read in euros' two decimals: ¥1,500 became 150000 cents.
    const dossierId = await acmeDossier(services, {
      currency: 'EUR',
      totalNet: 150000,
      totalVat: 0,
      totalGross: 150000,
      amountDue: 150000,
      vat: [{ vatCode: null, rate: '0', base: 150000, vat: 0 }],
    });
    renderApp(`/finance/documents/${dossierId}`, services);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog');
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Currency' }), 'JPY');
    expect((within(form).getByLabelText('Total') as HTMLInputElement).value).toBe('1500');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const now = await dossierNow(services, dossierId);
    expect(now.fields).toMatchObject({
      currency: 'JPY',
      totalNet: 1500,
      totalGross: 1500,
      amountDue: 1500,
      vat: [{ base: 1500, vat: 0 }],
    });
  });
});
