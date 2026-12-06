/**
 * Finance for an owner who isn't a bookkeeper (Whombat finance.md, “Plain words”, “The document page”): a document that
 * waits for its business asks only that, its checks read as what was read from it; a booking shows categories by name,
 * numbers only once this browser shows them; *Change* asks category, VAT, date and amount, and books the lines again; a
 * photo added in Finance itself goes as a receipt.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceUploadOptions } from '@whombat/client/finance/react';
import type { ProposalLine } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { setAccountNumbersShown } from './accountNames';

const f = api.finance;
pinMockDate();

const sent = vi.hoisted(() => ({ uploads: [] as { name: string; options: FinanceUploadOptions }[] }));

vi.mock('@whombat/client/finance/react', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/react')>();
  return {
    ...actual,
    useFinanceUpload: () => ({
      upload: async (source: { name: string }, options: FinanceUploadOptions) => {
        sent.uploads.push({ name: source.name, options });
        return { uploadId: `fup_${sent.uploads.length}`, documentId: 'fdc_test', duplicate: false };
      },
    }),
  };
});

// A photo's metadata is taken off in the browser; here the file goes up as it is.
vi.mock('@whombat/client/finance/photo', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/photo')>();
  return { ...actual, financeFileSource: async (file: File) => ({ name: file.name }) };
});

afterEach(() => {
  setAccountNumbersShown(false);
  sent.uploads.length = 0;
});

describe('a document that waits for its business', () => {
  it('asks only for the business: no Looks right, and its checks are what was read from the invoice', async () => {
    renderApp('/finance/documents/fds_fxcloud', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(document.querySelector('[data-waits-business]')).not.toBeNull());
    expect(document.querySelector('[data-looks-right]')).toBeNull();
    expect(document.querySelector('[data-finance-facts]')).not.toBeNull();
    const checks = [...document.querySelectorAll<HTMLElement>('[data-check]')];
    expect(checks.length).toBeGreaterThan(0);
    // Read facts aren't a booking's pass: none says “ok” before there is a booking.
    expect(checks.some((c) => c.dataset.check === 'ok')).toBe(false);
  });
});

describe('a booking on the document page', () => {
  it('names each category without its number, until this browser shows numbers', async () => {
    renderApp('/finance/documents/fds_fxacme', fixtureServices({ finance: 'seeded' }));
    const cost = () => document.querySelector('[data-booked-line="4120"]') as HTMLElement;
    await waitFor(() => expect(cost()?.textContent).toContain('Office costs'));
    expect(cost().textContent).not.toContain('4120');
    setAccountNumbersShown(true);
    await waitFor(() => expect(cost().textContent).toContain('4120'));
  });

  it('changes the VAT in plain words and books the lines again from the amount with VAT', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const calls = vi.spyOn(services.client.session, 'call');
    renderApp('/finance/documents/fds_fxacme', services);
    await waitFor(() => expect(document.querySelector('[data-change-booking="plain"]')).not.toBeNull());
    await user.click(document.querySelector('[data-change-booking]') as HTMLElement);
    const form = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-plain-draft]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // The category by name, 21 % chosen, and the amount with VAT.
    const category = form.querySelector('[data-plain-category]') as HTMLSelectElement;
    expect(category.value).toBe('4120');
    expect([...category.options].some((o) => /^\d{4}/.test(o.text))).toBe(false);
    expect((form.querySelector('[data-plain-amount]') as HTMLInputElement).value).toBe('1391.50');
    await user.click((form.querySelector('[data-plain-vat="9"]') as HTMLElement).closest('label') ?? form);
    expect(form.querySelector('[data-plain-split]')).not.toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.mock.calls.some(([ep]) => ep.id === f.proposalsUpdate.id)).toBe(true));
    const [, input] = calls.mock.calls.find(([ep]) => ep.id === f.proposalsUpdate.id) ?? [];
    const lines = (input as { body: { lines: ProposalLine[] } }).body.lines;
    expect(lines.map((l) => [l.accountCode, l.vatCode])).toEqual([
      ['4120', 'nl_low'],
      ['1520', 'nl_low'],
      ['1600', null],
    ]);
    expect(lines.at(-1)?.credit).toBe(139150);
    const debit = lines.reduce((n, l) => n + l.debit, 0);
    expect(debit).toBe(lines.reduce((n, l) => n + l.credit, 0));
    await waitFor(() => expect(document.querySelector('[data-plain-draft]')).toBeNull());
  });

  it('opens the booking lines for those who want them', async () => {
    const user = userEvent.setup();
    renderApp('/finance/documents/fds_fxacme', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(document.querySelector('[data-change-booking="plain"]')).not.toBeNull());
    await user.click(document.querySelector('[data-change-booking]') as HTMLElement);
    await user.click(await waitFor(() => document.querySelector('[data-plain-lines]') as HTMLElement));
    await waitFor(() => expect(document.querySelector('[data-plain-draft]')).toBeNull());
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(document.querySelector('[data-draft-row]')).not.toBeNull();
  });
});

describe('Show account numbers in Settings → Finance', () => {
  it('is off, and turns numbers on in this browser', async () => {
    const user = userEvent.setup();
    renderApp('/settings?tab=finance', fixtureServices({ finance: 'seeded' }));
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-account-numbers]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(card.dataset.financeAccountNumbers).toBe('off');
    await user.click(within(card).getByRole('switch', { name: 'Show account numbers' }));
    await waitFor(() => expect(card.dataset.financeAccountNumbers).toBe('on'));
  });
});

describe('a file added in Finance itself', () => {
  it('goes up as a receipt when it is a photo, and as an invoice otherwise', async () => {
    const user = userEvent.setup();
    renderApp('/finance/documents', fixtureServices({ finance: 'seeded' }));
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-finance-drop] input[type="file"]');
      expect(el).not.toBeNull();
      return el as HTMLInputElement;
    });
    await user.upload(input, [
      new File(['jpeg'], 'bon.jpg', { type: 'image/jpeg' }),
      new File(['%PDF'], 'factuur.pdf', { type: 'application/pdf' }),
    ]);
    await waitFor(() => expect(sent.uploads).toHaveLength(2));
    const purpose = Object.fromEntries(sent.uploads.map((u) => [u.name, u.options.purpose]));
    expect(purpose).toEqual({ 'bon.jpg': 'receipt', 'factuur.pdf': 'dossier' });
  });
});
