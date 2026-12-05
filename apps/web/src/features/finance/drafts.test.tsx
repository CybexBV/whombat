/**
 * Changing a draft booking in the web, against the fixture world (Whombat finance.md): a bank line's draft that Whombat
 * put on the suspense account waits until the owner chooses an account, from the line's own menu; a draft in the
 * journal takes another account and a new line; a reversal names the entry it undoes.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const rowOf = (selector: string, text: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.includes(text));

describe('a draft booking the owner changes', () => {
  it('holds a bank line’s guess on suspense back until the owner chooses its account, its bank line as the bank gave it', async () => {
    const user = userEvent.setup();
    renderApp('/finance/bank', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(rowOf('[data-bank-line]', 'Transfer')).toBeTruthy());
    const row = () => rowOf('[data-bank-line]', 'Transfer') as HTMLElement;
    await user.click(within(row()).getByRole('button', { name: 'Choose…' }));
    await user.click(within(row()).getByRole('menuitem', { name: 'Propose a booking' }));
    // Whombat's guess can't be booked as it is.
    await waitFor(() =>
      expect(within(row()).getByText('Waits: the booking has something to fix')).toBeTruthy(),
    );
    expect(row().querySelector('[data-book]')).toBeNull();

    await user.click(within(row()).getByRole('button', { name: 'Choose…' }));
    await user.click(within(row()).getByRole('menuitem', { name: 'Change the booking' }));
    const form = await screen.findByRole('dialog');
    // The line on the bank account stays as the bank gave it.
    await waitFor(() => expect(form.querySelector('[data-bank-account-line]')).toBeTruthy());
    const bank = form.querySelector('[data-bank-account-line]') as HTMLElement;
    expect((within(bank).getByRole('combobox', { name: 'Account' }) as HTMLSelectElement).value).toBe('1100');
    for (const name of ['Account', 'VAT'])
      expect((within(bank).getByRole('combobox', { name }) as HTMLSelectElement).disabled).toBe(true);
    for (const name of ['Debit', 'Credit'])
      expect((within(bank).getByRole('textbox', { name }) as HTMLInputElement).disabled).toBe(true);
    expect(within(bank).queryByRole('button')).toBeNull();
    // The other line is still the owner's to place.
    const parked = form.querySelector('[data-draft-row][data-unchosen]') as HTMLElement;
    const account = within(parked).getByRole('combobox', { name: 'Account' }) as HTMLSelectElement;
    expect(account.disabled).toBe(false);
    expect(account.value).toBe('');
    await waitFor(() => expect(within(account).getByRole('option', { name: /^1800/ })).toBeTruthy());
    await user.selectOptions(account, '1800');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(row().querySelector('[data-book]')).toBeTruthy());
  });

  it('changes a journal draft’s account and adds a line, and names the entry a reversal undoes', async () => {
    const user = userEvent.setup();
    renderApp('/finance/journal', fixtureServices({ finance: 'seeded' }));
    // The Acme invoice's draft, on office costs (its payment's draft has the same words).
    await waitFor(() => expect(rowOf('[data-draft]', 'Office costs')).toBeTruthy());
    const id = (rowOf('[data-draft]', 'Office costs') as HTMLElement).dataset.draft;
    const draft = () => document.querySelector(`[data-draft="${id}"]`) as HTMLElement;
    expect(within(draft()).queryByText(/Printing and paper/)).toBeNull();
    await user.click(within(draft()).getByRole('button', { name: 'Change' }));
    const form = await screen.findByRole('dialog');
    const first = form.querySelector('[data-draft-row="1"]') as HTMLElement;
    await user.selectOptions(within(first).getByRole('combobox', { name: 'Account' }), '4500');
    await user.click(within(form).getByRole('button', { name: 'Add a line' }));
    const added = form.querySelector('[data-draft-row="4"]') as HTMLElement;
    await user.selectOptions(within(added).getByRole('combobox', { name: 'Account' }), '4610');
    await user.type(within(added).getByRole('textbox', { name: 'Debit' }), '1');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(draft()).getByText(/Printing and paper, .*Bank costs/)).toBeTruthy());
    // Out of balance by the euro just added: it waits.
    expect(within(draft()).getByText(/isn’t in balance/)).toBeTruthy();

    expect(await screen.findByText(/^Reverses \d+$/)).toBeTruthy();
  });
});
