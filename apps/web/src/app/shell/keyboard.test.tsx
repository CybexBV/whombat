import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../test/renderApp';

async function ready() {
  await screen.findByRole('complementary', { name: 'Sidebar' });
}

describe('global keyboard', () => {
  it('opens search with Ctrl K and ⌘K, Esc goes back to where it was opened, and Settings with Ctrl , and ⌘,', async () => {
    const user = userEvent.setup();
    const app = renderApp('/chat');
    await ready();

    await user.keyboard('{Control>}k{/Control}');
    await waitFor(() => expect(app.location()).toBe('/search'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(app.location()).toBe('/chat'));
    await user.keyboard('{Meta>}k{/Meta}');
    await waitFor(() => expect(app.location()).toBe('/search'));

    await user.keyboard('{Control>},{/Control}');
    await waitFor(() => expect(app.location()).toBe('/settings'));
    await user.click(screen.getByRole('link', { name: 'Chat' }));
    await waitFor(() => expect(app.location()).toBe('/chat'));
    await user.keyboard('{Meta>},{/Meta}');
    await waitFor(() => expect(app.location()).toBe('/settings'));
  });

  it('focuses the search field when search is already open', async () => {
    const user = userEvent.setup();
    renderApp('/search?q=vat');
    const input = await screen.findByRole('textbox', { name: 'Search everything' });
    await waitFor(() => expect(document.activeElement).toBe(input));
    input.blur();
    await user.keyboard('{Control>}k{/Control}');
    expect(document.activeElement).toBe(input);
  });
});
