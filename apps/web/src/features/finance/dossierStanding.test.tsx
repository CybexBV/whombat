/**
 * Where a document stands, first on its page (docs/architecture/finance.md, the document page), against the fixture
 * world: a booked invoice whose payment isn't in the statements says so before anything else, naming the amount, the
 * supplier and the statements' last day, with To do's answers right under it (own money, cash, *Later*), and an answer
 * goes as To do's does; a booked invoice the bank shows a card payment of offers *Yes, that's it*, which books the two.
 * Facts (which state, which answers, which call), not sentences.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { addMonths, monthOf } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { ITEM_PAID } from '../../app/financeFixtureItemPayment';
import { ITEM_UNPAID } from '../../app/financeFixtureStanding';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { dayMonth } from './format';

pinMockDate();

function open(key: string) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded', financeItemPayment: true });
  renderApp(`/finance/documents/fds_fx${key}`, mockedServices(fetch));
  return { calls };
}

const standingOf = (kind: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-dossier-standing="${kind}"]`);
    if (!el) throw new Error(`no ${kind} standing yet`);
    return el;
  });

/** Whether `a` comes before `b` in the page. */
const before = (a: Element, b: Element) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('a booked invoice whose payment isn’t in the statements', () => {
  it('says so first, with the amount, supplier and the statements’ last day, and To do’s answers', async () => {
    const user = userEvent.setup();
    const { calls } = open(ITEM_UNPAID.key);
    const standing = await standingOf('how_paid');
    expect(standing.textContent).toContain(ITEM_UNPAID.shop);
    expect(standing.textContent).toContain('41.50');
    // The fixture's statements end on the 10th of last month.
    const today = new Date().toISOString().slice(0, 10);
    const lastMonth = addMonths(monthOf(today), -1);
    expect(standing.textContent).toContain(dayMonth(`${lastMonth}-10`, 'en-GB'));

    // Before everything else the page shows: its notices, the fields and what the read found.
    const fields = await waitFor(() => {
      const el = document.querySelector('[data-finance-fields]');
      if (!el) throw new Error('no fields yet');
      return el;
    });
    expect(before(standing, fields)).toBe(true);
    const subline = document.querySelector('[data-dossier-subline]');
    expect(subline && before(subline, standing)).toBe(true);

    const answers = within(standing).getAllByRole('button');
    expect(answers.map((b) => b.getAttribute('data-answer'))).toEqual(
      expect.arrayContaining(['own_money', 'cash', 'later']),
    );

    const own = answers.find((b) => b.getAttribute('data-answer') === 'own_money');
    if (!own) throw new Error('no own money answer');
    await user.click(own);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/finance/items/answer'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/finance/items/answer'))).toMatchObject({
      method: 'POST',
      body: { itemRef: expect.stringContaining(ITEM_UNPAID.no), answer: 'own_money' },
    });
  });
});

describe('a booked invoice the bank shows a card payment of', () => {
  it('names the payment and books the two with Yes, that’s it', async () => {
    const user = userEvent.setup();
    const { calls } = open(ITEM_PAID.key);
    const standing = await standingOf('looks_paid');
    expect(standing.textContent).toContain('363.00');

    const [yes] = within(standing).getAllByRole('button');
    expect(yes?.getAttribute('data-todo-action')).toBe('book_pair');
    if (!yes) throw new Error('no answer');
    await user.click(yes);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/book-pair'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/book-pair'))).toMatchObject({
      path: expect.stringContaining(`/finance/bank/lines/${ITEM_PAID.line}/book-pair`),
      body: { proposal: null, item: { side: 'payable', open: ITEM_PAID.gross } },
    });
    // Booked, the page says it was paid and that nothing is left.
    await standingOf('paid');
  });
});
