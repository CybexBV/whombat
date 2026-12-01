/**
 * A dossier whose draft the owner rejected, against the fixture world (Whombat finance.md): its page offers Propose a
 * booking, which hands the dossier back to booking; a dossier that isn't ready offers nothing.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

// pdf.js needs a real browser; the page beside the booking isn't what these tests are about.
vi.mock('../messaging/pdf', () => ({
  openPdf: async () => ({ numPages: 1, destroy: async () => {} }),
}));

const booking = () => document.querySelector('[data-finance-booking]') as HTMLElement;

describe('a booking proposed again', () => {
  it('offers Propose a booking once the owner rejected the draft', async () => {
    const user = userEvent.setup();
    renderApp('/finance/documents/fds_fxcafe', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('draft'));
    expect(booking().querySelector('[data-propose]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More choices' }));
    await user.click(screen.getByRole('menuitem', { name: 'Reject the booking' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Reject the booking' }));

    const propose = await within(booking()).findByRole('button', { name: 'Propose a booking' });
    expect(booking().dataset.financeBooking).toBe('none');
    await user.click(propose);
    await waitFor(() => expect((propose as HTMLButtonElement).disabled).toBe(false));
    expect(within(booking()).queryByRole('alert')).toBeNull();
    expect(document.querySelector('[data-finance-dossier]')?.getAttribute('data-status')).toBe('ready');
  });

  it('offers nothing on a document still waiting for its questions', async () => {
    renderApp('/finance/documents/fds_fxlease', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(booking()?.dataset.financeBooking).toBe('none'));
    expect(within(booking()).queryByRole('button', { name: 'Propose a booking' })).toBeNull();
  });
});
