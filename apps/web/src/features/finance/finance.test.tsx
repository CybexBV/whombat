/**
 * Finance in the whole app, against the fixture world (Whombat finance.md): its place in the sidebar once it is on,
 * Settings → Finance where it is turned on, and the Inbox's link to the documents that wait for a business.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const navIds = () =>
  [...document.querySelectorAll<HTMLElement>('nav [data-nav]')].map((el) => el.dataset.nav);

describe('Finance in the app', () => {
  it('shows both businesses, its place right after Automations', async () => {
    renderApp('/finance', fixtureServices({ finance: 'seeded' }));
    expect((await screen.findAllByText('Voorbeeld Holding B.V.')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Example Trading B.V.').length).toBeGreaterThan(0);
    await waitFor(() => expect(navIds()).toContain('finance'));
    expect(navIds().indexOf('finance')).toBe(navIds().indexOf('automations') + 1);
  });

  it('is turned on in Settings → Finance, which the sidebar then shows', async () => {
    const user = userEvent.setup();
    renderApp('/settings?tab=finance', fixtureServices({ finance: 'new' }));
    const toggle = await screen.findByRole('switch', { name: 'Keep books in Whombat' });
    expect(document.querySelector('[data-settings-row="finance"]')).toBeTruthy();
    expect(navIds()).not.toContain('finance');
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    await user.click(toggle);
    await waitFor(() => expect(navIds()).toContain('finance'));
    expect(await screen.findByRole('link', { name: 'Add a business' })).toBeTruthy();
  });

  it('opens an Inbox item’s old address on To do, with only the documents that wait for a business', async () => {
    const app = renderApp(
      '/finance/questions?admin=staging&reason=choose_administration',
      fixtureServices({ finance: 'seeded' }),
    );
    await waitFor(() =>
      expect(app.location()).toBe('/finance/todo?admin=staging&reason=choose_administration'),
    );
    const choice = await screen.findByRole('region', { name: 'Questions for you' });
    await waitFor(() => expect(within(choice).getAllByRole('link').length).toBe(3));
    for (const supplier of ['Acme Cloud B.V.', 'Voorbeeld Telecom B.V.', 'Example Print B.V.'])
      expect(within(choice).getByRole('link', { name: new RegExp(supplier) })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs a look' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show everything' })).toBeTruthy();
  });

  it('asks where an audit file goes, and which period the accountant’s VAT figures cover', async () => {
    const user = userEvent.setup();
    renderApp('/finance/import?kind=xaf', fixtureServices({ finance: 'seeded' }));
    const target = await screen.findByRole('group', { name: 'Use it for' });
    const reference = within(target).getByRole('button', { name: 'Your accountant’s figures, to compare' });
    await user.click(reference);
    expect(reference.getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: /Accountant’s VAT figures/ }));
    const period = await screen.findByRole('combobox', { name: 'The period it covers' });
    expect((period as HTMLSelectElement).options.length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', { name: 'Use it for' })).toBeNull();
  });
});
