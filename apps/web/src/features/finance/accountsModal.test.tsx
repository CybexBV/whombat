/**
 * The chart dialog in Settings → Finance (Whombat finance.md) saves an account against the chart it showed: when
 * another device changes the chart while the dialog is open and the page reads it again, saving the row picked earlier
 * is refused as stale rather than overwriting that change. A refusal because a bank account is booked on the account
 * says that, not that something is booked already, and so does one because VAT is booked on an account the chart or a
 * bank account would make the bank.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@whombat/client';
import type { FinanceAccount } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';

pinMockDate();

/** Holding's chart as another device reads it. */
async function chart(services: AppServices) {
  const result = await services.client.request(f.accountsList, {
    params: { burrow: BURROW, administrationId: HOLD },
    query: { limit: 200 },
  } as never);
  if (result.status !== 'ok') throw new Error('no chart');
  return result.data as { administrationVersion: number; accounts: FinanceAccount[] };
}

/** Refuses the change at `endpoint` as the server does when it would make an account with VAT on it the bank. */
function refuseBankVat(services: AppServices, endpoint: unknown, field: 'role' | 'accountCode', bank = true) {
  const request = services.client.request.bind(services.client);
  services.client.request = (async (at: unknown, call: unknown) => {
    if (at === endpoint)
      throw new ApiError(
        409,
        'conflict',
        'in use',
        null,
        'finance.change',
        {},
        { code: 'in_use', accountCode: '1000', field, vatBooked: true, bank },
      );
    return request(at as never, call as never);
  }) as typeof services.client.request;
}

describe('the chart dialog', () => {
  it('saves an account against the chart it showed', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    renderApp('/settings?tab=finance', services);
    const group = (await screen.findByRole('heading', { name: 'Accounts' })).parentElement as HTMLElement;
    const row = (await within(group).findByText('Voorbeeld Holding B.V.')).closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    const before = await chart(services);
    const account = before.accounts[0] as FinanceAccount;
    await user.click(await within(dialog).findByText(account.name));

    // Another device renames the same account; this page reads the chart again while the dialog is open.
    const res = await services.client.request(f.accountsUpsert, {
      params: { burrow: BURROW, administrationId: HOLD },
      body: {
        expectedVersion: before.administrationVersion,
        accounts: [
          {
            code: account.code,
            name: 'Renamed elsewhere',
            type: account.type,
            rgsCode: account.rgsCode,
            defaultVatCode: account.defaultVatCode,
            role: account.role,
            activeFrom: account.activeFrom,
            activeUntil: account.activeUntil,
          },
        ],
      },
    } as never);
    expect(res.status).toBe('ok');
    void services.queryClient.invalidateQueries();
    expect(await within(dialog).findByText('Renamed elsewhere')).toBeTruthy();

    const name = within(dialog).getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Mine');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/changed/i)).toBeTruthy();
    await waitFor(async () =>
      expect((await chart(services)).accounts.find((a) => a.code === account.code)?.name).toBe(
        'Renamed elsewhere',
      ),
    );
  });

  it('says a bank account is booked on the account when that keeps its kind', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const request = services.client.request.bind(services.client);
    // The server's refusal as it comes: the fixture world doesn't map bank accounts to the chart.
    services.client.request = (async (endpoint: unknown, call: unknown) => {
      if (endpoint === f.accountsUpsert)
        throw new ApiError(
          409,
          'conflict',
          'in use',
          null,
          'finance.accountsUpsert',
          {},
          {
            code: 'in_use',
            accountCode: '1100',
            field: 'type',
            bankAccountId: 'fba_example',
          },
        );
      return request(endpoint as never, call as never);
    }) as typeof services.client.request;
    renderApp('/settings?tab=finance', services);
    const group = (await screen.findByRole('heading', { name: 'Accounts' })).parentElement as HTMLElement;
    const row = (await within(group).findByText('Voorbeeld Holding B.V.')).closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    const account = (await chart(services)).accounts[0] as FinanceAccount;
    await user.click(await within(dialog).findByText(account.name));
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'revenue');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(/bank account is booked on this account/);
    expect(alert.textContent).not.toMatch(/booked already/);
  });

  it('says VAT booked on the account keeps it from becoming the bank', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    refuseBankVat(services, f.accountsUpsert, 'role');
    renderApp('/settings?tab=finance', services);
    const group = (await screen.findByRole('heading', { name: 'Accounts' })).parentElement as HTMLElement;
    const row = (await within(group).findByText('Voorbeeld Holding B.V.')).closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    const account = (await chart(services)).accounts[0] as FinanceAccount;
    await user.click(await within(dialog).findByText(account.name));
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'bank');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(/VAT/);
    expect(alert.textContent).toMatch(/can’t become the bank/);
  });

  it('says the bank keeps its role while the VAT return would start counting what is on it', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    refuseBankVat(services, f.accountsUpsert, 'role', false);
    renderApp('/settings?tab=finance', services);
    const group = (await screen.findByRole('heading', { name: 'Accounts' })).parentElement as HTMLElement;
    const row = (await within(group).findByText('Voorbeeld Holding B.V.')).closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    const account = (await chart(services)).accounts[0] as FinanceAccount;
    await user.click(await within(dialog).findByText(account.name));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(/This account is the bank/);
    expect(alert.textContent).not.toMatch(/can’t become the bank/);
  });
});

describe('the bank account dialog', () => {
  it('says VAT booked on the account it books to keeps that account from becoming the bank', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    refuseBankVat(services, f.bankAccountsUpsert, 'accountCode');
    renderApp('/settings?tab=finance', services);
    await user.click(await screen.findByRole('button', { name: 'Add a bank account' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('IBAN'), 'NL91ABNA0417164300');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(/can’t become the bank/);
    expect(alert.textContent).not.toMatch(/booked already/);
  });
});
