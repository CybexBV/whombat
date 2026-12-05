/**
 * One payment in one row, against the fixture world: a booked invoice's card payment waits under the invoice's row,
 * which names the card's day and books the two in one press (`finance.bookPair` with the invoice's item); the payment
 * has no row of its own; the Bank tab names a card payment the bank gave no name by its shop. Facts (which row, which
 * call, which body), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ITEM_PAID } from '../../app/financeFixtureItemPayment';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

const ROW = `i:fds_fx${ITEM_PAID.key}`;
const rowOf = (key: string) => document.querySelector<HTMLElement>(`[data-todo-row="${key}"]`);

function open(url: string) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded', financeItemPayment: true });
  renderApp(url, mockedServices(fetch));
  return { calls };
}

describe('a booked invoice and its one payment in To do', () => {
  it('shows one row with the card’s day, and Book payment books both', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo');
    const row = await waitFor(() => {
      const el = rowOf(ROW);
      if (!el) throw new Error('no item row yet');
      return el;
    });
    expect(row.textContent).toContain('Paid by card on');
    expect(rowOf(`b:${ITEM_PAID.line}`)).toBeNull();

    await user.click(within(row).getByRole('button', { name: 'Book payment' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/book-pair'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/book-pair'))).toMatchObject({
      method: 'POST',
      path: expect.stringContaining(`/finance/bank/lines/${ITEM_PAID.line}/book-pair`),
      body: {
        proposal: null,
        item: { itemRef: expect.stringContaining(ITEM_PAID.no), side: 'payable', open: ITEM_PAID.gross },
      },
    });
    await waitFor(() => expect(rowOf(ROW)).toBeNull());
  });

  it('names the card payment by its shop in the Bank tab', async () => {
    open('/finance/bank');
    await screen.findAllByRole('row');
    await waitFor(() =>
      expect(document.querySelector(`[data-bank-line="${ITEM_PAID.line}"]`)?.textContent).toContain(
        'VOORBEELD PRINT UTRECHT',
      ),
    );
  });
});
