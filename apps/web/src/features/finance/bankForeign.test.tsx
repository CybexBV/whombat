/**
 * Money in another currency than the books' on the bank screens, against the fixture world (Whombat finance.md): a
 * bank line in dollars is proposed only at the rate the owner gives, and a bank account in dollars stays in dollars
 * when it is changed.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceBankAccount, FinanceBankLine } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const rowOf = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-bank-line]')].find((el) =>
    el.textContent?.includes(text),
  );

describe('money in another currency on the bank screens', () => {
  it('asks the rate of a bank line in dollars, and sends it with Propose a booking', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const request = services.client.request.bind(services.client);
    // The world's transfer, as a statement in dollars would bring it.
    const sent = vi.spyOn(services.client, 'request').mockImplementation(async (ep, input) => {
      const out = await request(ep, input);
      if (ep.id === f.bankLines.id && out.status === 'ok') {
        const data = out.data as { lines: FinanceBankLine[] };
        data.lines = data.lines.map((l) => (l.description === 'Transfer' ? { ...l, currency: 'USD' } : l));
      }
      return out;
    });
    renderApp('/finance/bank', services);
    await waitFor(() => expect(rowOf('Transfer')).toBeTruthy());
    const row = () => rowOf('Transfer') as HTMLElement;
    await user.click(within(row()).getByRole('button', { name: 'Choose…' }));
    await user.click(within(row()).getByRole('menuitem', { name: 'Propose a booking' }));

    const rate = await within(row()).findByRole('textbox', { name: 'EUR for 1 USD' });
    const propose = within(row()).getByRole('button', { name: 'Propose a booking' }) as HTMLButtonElement;
    expect(propose.disabled).toBe(true);
    expect(sent.mock.calls.some(([ep]) => ep.id === f.bankAct.id)).toBe(false);
    await user.type(rate, '0,92');
    await user.click(propose);
    await waitFor(() =>
      expect(sent.mock.calls.find(([ep]) => ep.id === f.bankAct.id)?.[1]).toMatchObject({
        body: { action: 'propose', fxRate: '0.92' },
      }),
    );
  });

  it('keeps a bank account in dollars in dollars when it is changed', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const listed = await services.client.request(f.bankAccountsList, {
      params: { burrow: 'burrow-hq' },
    } as never);
    if (listed.status !== 'ok') throw new Error('no bank accounts');
    const bank = (listed.data as { bankAccounts: FinanceBankAccount[] })
      .bankAccounts[0] as FinanceBankAccount;
    await services.client.request(f.bankAccountsUpsert, {
      params: { burrow: 'burrow-hq', administrationId: bank.administrationId },
      body: { id: bank.id, iban: bank.iban, name: bank.name, currency: 'USD', accountCode: bank.accountCode },
    } as never);
    const sent = vi.spyOn(services.client, 'request');
    renderApp('/settings?tab=finance', services);
    const change = await screen.findAllByRole('button', { name: 'Change' });
    const own = change.find((b) => b.closest('div')?.textContent?.includes(bank.iban.slice(-4))) ?? change[0];
    await user.click(own as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByRole('combobox', { name: 'Currency' }) as HTMLSelectElement).value).toBe(
      'USD',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent.mock.calls.find(([ep]) => ep.id === f.bankAccountsUpsert.id)?.[1]).toMatchObject({
        body: {
          id: bank.id,
          currency: 'USD',
          expected: { iban: bank.iban, currency: 'USD', accountCode: bank.accountCode },
        },
      }),
    );
  });
});
