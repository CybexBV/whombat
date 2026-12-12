/**
 * A calm To do against the fixture world (Whombat finance.md, “A calm To do”): grouped work folded to a heading and a
 * count, opened once per browser, five cards and “Show all”; the setup and the VAT returns not due yet in one line, each
 * opening its rows; a return due within two weeks open on top; and To do one card at a time (`/finance/todo/review`):
 * what is ready as one *Book all* first, *Skip* and *Back*, how far it is, and the end with what is left. Facts (which
 * card, which call, which count), not sentences.
 */
import { cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { afterAcmeArrived } from './todoTestKit';

pinMockDate();

const groupsShown = () =>
  [...document.querySelectorAll<HTMLElement>('[data-todo-group]')]
    .filter((g) => !g.parentElement?.closest('[data-todo-group]'))
    .map((g) => g.dataset.todoGroup);

type TodoBody = Record<string, unknown> & {
  supplierCards?: { counterpartyId: string; documents: number }[];
  vatLines?: { administrationId: string; due: string | null }[];
};

/**
 * The seeded world after the owner said when Acme's invoice arrived (its draft is one of the three ready to book), its
 * To do's first page changed by `todo`.
 */
function open(url: string, todo?: (body: TodoBody) => TodoBody) {
  const world = recordingWorld({ finance: 'seeded' }, async (call, res) => {
    if (!todo || call.method !== 'GET' || !call.path.endsWith('/finance/todo')) return res;
    return jsonAnswer(todo((await res.json()) as TodoBody));
  });
  const app = renderApp(url, mockedServices(afterAcmeArrived(world.fetch)));
  return { ...world, app };
}

describe('a calm To do', () => {
  it('folds the suppliers to a heading and a count, opens them, and keeps them open on this browser', async () => {
    const user = userEvent.setup();
    open('/finance/todo');
    const fold = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-group="suppliers"]');
      if (!el) throw new Error('no suppliers yet');
      return el;
    });
    expect(fold.dataset.todoFold).toBe('closed');
    expect(fold.querySelector('[data-supplier-card]')).toBeNull();
    const toggle = fold.querySelector('[data-todo-fold-toggle]') as HTMLElement;
    // The heading counts the suppliers and their invoices.
    expect(toggle.textContent).toMatch(/3\D+\d+/);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    expect(fold.dataset.todoFold).toBe('open');
    expect(fold.querySelectorAll('[data-supplier-card]').length).toBe(3);
    expect(localStorage.getItem(`whombat:finance-todo-open:${burrow.slug}`)).toContain('suppliers');

    // Opened again later on the same browser, it is still open.
    cleanup();
    open('/finance/todo');
    await waitFor(() =>
      expect(document.querySelector('[data-todo-group="suppliers"]')?.getAttribute('data-todo-fold')).toBe(
        'open',
      ),
    );
  });

  it('shows five cards of a long section until all are asked for', async () => {
    const user = userEvent.setup();
    open('/finance/todo', (body) => {
      const card = body.supplierCards?.[0];
      if (!card) return body;
      const more = Array.from({ length: 6 }, (_, i) => ({ ...card, counterpartyId: `fcp_more${i}` }));
      return { ...body, supplierCards: [...(body.supplierCards ?? []), ...more] };
    });
    const toggle = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-fold-toggle="suppliers"]');
      if (!el) throw new Error('no suppliers yet');
      return el;
    });
    await user.click(toggle);
    const fold = document.querySelector('[data-todo-group="suppliers"]') as HTMLElement;
    expect(fold.querySelectorAll('[data-supplier-card]').length).toBe(5);
    const all = fold.querySelector('[data-todo-fold-all]') as HTMLElement;
    expect(all.textContent).toContain('9');
    await user.click(all);
    expect(fold.querySelectorAll('[data-supplier-card]').length).toBe(9);
  });

  it('puts the setup and the next returns in one line, each opening its rows', async () => {
    const user = userEvent.setup();
    open('/finance/todo');
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-group="up_next"]');
      if (!el) throw new Error('no line yet');
      return el;
    });
    const setup = line.querySelector('[data-todo-up-next="setup"]') as HTMLElement;
    const vat = line.querySelector('[data-todo-up-next="vat_return"]') as HTMLElement;
    expect(setup.textContent).toContain('2');
    expect(vat).not.toBeNull();
    expect(line.querySelector('[data-setup]')).toBeNull();
    expect(line.querySelector('[data-vat-line-only]')).toBeNull();

    await user.click(setup);
    expect(line.querySelectorAll('[data-setup]').length).toBe(2);
    await user.click(vat);
    expect(line.querySelector('[data-vat-line-only]')).not.toBeNull();
    await user.click(setup);
    expect(line.querySelector('[data-setup]')).toBeNull();
  });

  it('keeps a return due within two weeks open on top, and leaves the others in the line', async () => {
    let first = '';
    open('/finance/todo', (body) => {
      const lines = body.vatLines ?? [];
      first = lines[0]?.administrationId ?? '';
      // Today is 23 September: one return is due in a week, the other in a month.
      return {
        ...body,
        vatLines: lines.map((l, i) => ({ ...l, due: i === 0 ? '2026-09-30' : '2026-10-31' })),
      };
    });
    await waitFor(() => expect(groupsShown()).toContain('vat_return'));
    expect(groupsShown().slice(0, 3)).toEqual(['bank_link', 'vat_return', 'up_next']);
    const top = document.querySelector('[data-todo-group="vat_return"]') as HTMLElement;
    expect(top.querySelector(`[data-todo-row^="vat_return:${first}:"]`)).not.toBeNull();
  });
});

describe('To do one card at a time', () => {
  const card = () => document.querySelector<HTMLElement>('[data-review-card]');
  const at = () => document.querySelector<HTMLElement>('[data-review-at]');

  it('opens from To do, and starts with what is ready as one Book all, saying how far it is', async () => {
    const user = userEvent.setup();
    const { app, calls } = open('/finance/todo');
    const link = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-review-link]');
      if (!el) throw new Error('no link yet');
      return el;
    });
    await user.click(link);
    await waitFor(() => expect(app.location()).toBe('/finance/todo/review'));
    // Under To do, with the business picker.
    expect(document.querySelector('[data-finance-tab="todo"][aria-current="page"]')).not.toBeNull();
    expect(document.querySelector('[data-business-select]')).not.toBeNull();

    await waitFor(() => expect(card()?.dataset.reviewCard).toBe('book_all'));
    expect(at()?.dataset.reviewAt).toBe('1');
    const about = Number(at()?.dataset.reviewAbout);
    expect(about).toBeGreaterThan(5);
    const bookAll = within(card() as HTMLElement).getByRole('button', { name: /^Book all \d+$/ });
    const n = Number(bookAll.textContent?.match(/\d+/)?.[0]);
    expect(n).toBeGreaterThan(1);
    await user.click(bookAll);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/approve')).length).toBe(n));
    // Then the cards that clear the most: the suppliers'.
    await waitFor(() => expect(card()?.dataset.reviewCard).toBe('supplier'));
    expect(at()?.dataset.reviewAt).toBe('2');
  });

  it('skips and comes back, and ends with what is left for later', async () => {
    const user = userEvent.setup();
    open('/finance/todo/review');
    await waitFor(() => expect(card()?.dataset.reviewCard).toBe('book_all'));
    const back = () => document.querySelector('[data-review-back]') as HTMLButtonElement;
    expect(back().disabled).toBe(true);
    await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    await waitFor(() => expect(card()?.dataset.reviewCard).not.toBe('book_all'));
    expect(back().disabled).toBe(false);
    await user.click(back());
    await waitFor(() => expect(card()?.dataset.reviewCard).toBe('book_all'));

    // Skipping every card ends the walk.
    for (let i = 0; i < 40 && !document.querySelector('[data-review-done]'); i += 1)
      await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    const done = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-review-done]');
      if (!el) throw new Error('not done yet');
      return el;
    });
    expect(within(done).getByRole('link', { name: /list/i }).getAttribute('href')).toBe('/finance/todo');
    // The skipped ones can be gone through again, from the first.
    await user.click(done.querySelector('[data-review-again]') as HTMLElement);
    await waitFor(() => expect(card()?.dataset.reviewCard).toBe('book_all'));
  });

  it('opens Book all in place, books the rest without the one left out and keeps that one for later', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo/review');
    await waitFor(() => expect(card()?.dataset.reviewCard).toBe('book_all'));
    const all = card() as HTMLElement;
    const before = Number(all.querySelector<HTMLElement>('[data-book-all]')?.dataset.bookAll);
    await user.click(all.querySelector('[data-book-all-open]') as HTMLElement);
    const rows = [...all.querySelectorAll<HTMLElement>('[data-book-row]')];
    expect(rows.length).toBeGreaterThan(1);
    // Every row shows with a tick, all ticked: one press still books them all.
    expect(all.querySelectorAll('input[type="checkbox"]:checked').length).toBe(rows.length);
    const last = rows.at(-1) as HTMLElement;
    const key = last.dataset.bookRow;
    await user.click(within(last).getByRole('checkbox'));
    const book = all.querySelector<HTMLElement>('[data-book-all]') as HTMLElement;
    const n = Number(book.dataset.bookAll);
    expect(n).toBeLessThan(before);
    expect(book.textContent).toMatch(new RegExp(`^\\D*${n}\\D*$`));
    expect(all.querySelector<HTMLElement>('[data-book-all-ticked]')?.dataset.bookAllTicked).toBe(
      String(rows.length - 1),
    );
    await user.click(book);
    await waitFor(() => expect(card()?.dataset.reviewCard).not.toBe('book_all'));
    expect(calls.filter((c) => c.path.endsWith('/approve')).length).toBe(n);
    // The one left out waits for later: not shown on the way, counted at the end, back with the skipped ones.
    for (let i = 0; i < 40 && !document.querySelector('[data-review-done]'); i += 1) {
      expect(card()?.dataset.todoRow).not.toBe(key);
      await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    }
    await waitFor(() => expect(document.querySelector('[data-review-again]')).not.toBeNull());
    await user.click(document.querySelector('[data-review-again]') as HTMLElement);
    for (let i = 0; i < 40 && card() && card()?.dataset.todoRow !== key; i += 1)
      await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    expect(card()?.dataset.todoRow).toBe(key);
  });

  it('answers a question in place and moves on', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo/review');
    await waitFor(() => expect(card()).not.toBeNull());
    // To the first row that asks which business.
    for (let i = 0; i < 40 && !card()?.querySelector('[data-todo-action="route"]'); i += 1)
      await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    const row = card() as HTMLElement;
    const key = row.dataset.todoRow;
    const before = at()?.dataset.reviewAt;
    await user.click(row.querySelector('[data-todo-action="route"]') as HTMLElement);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/route'))).toBe(true));
    await waitFor(() => expect(card()?.dataset.todoRow).not.toBe(key));
    expect(Number(at()?.dataset.reviewAt ?? 0)).toBeGreaterThan(Number(before));
  });
});

describe('the walk’s answers and count', () => {
  const card = () => document.querySelector<HTMLElement>('[data-review-card]');
  const at = () => document.querySelector<HTMLElement>('[data-review-at]');
  const QUIET = ['ignore', 'reject', 'not_invoice', 'private'];

  it('shows the main answer and at most two others big, the ones that set aside under More answers', async () => {
    const user = userEvent.setup();
    open('/finance/todo/review');
    await waitFor(() => expect(card()).not.toBeNull());
    let rows = 0;
    let quietUnder = 0;
    for (let i = 0; i < 40 && !document.querySelector('[data-review-done]'); i += 1) {
      const c = card() as HTMLElement;
      if (c.dataset.reviewCard === 'row') {
        rows += 1;
        const acts = c.querySelector('[data-review-acts]') as HTMLElement;
        const big = [...acts.querySelectorAll<HTMLElement>(':scope > [data-todo-action]')];
        expect(big.length).toBeLessThanOrEqual(3);
        for (const b of big.slice(1)) expect(QUIET).not.toContain(b.dataset.todoAction);
        const more = acts.querySelector<HTMLElement>('[data-todo-more]');
        if (more) {
          // More answers comes last, after Open.
          expect(acts.lastElementChild?.contains(more)).toBe(true);
          await user.click(more);
          const items = within(c).getAllByRole('menuitem');
          quietUnder += items.filter((m) => QUIET.includes(m.dataset.todoAction ?? '')).length;
          await user.keyboard('{Escape}');
        }
      }
      await user.click(document.querySelector('[data-review-skip]') as HTMLElement);
    }
    expect(rows).toBeGreaterThan(3);
    expect(quietUnder).toBeGreaterThan(0);
  });

  it('counts a payment group once', async () => {
    const line = {
      id: 'fbn_walkgroup1',
      administrationId: 'fad_fxholding',
      bankAccountId: 'fbk_walkgroup',
      statementId: 'fsm_walkgroup',
      bookingDate: '2026-09-14',
      valueDate: '2026-09-14',
      amount: -7_636,
      currency: 'EUR',
      counterpartyName: 'Voorbeeld Telecom B.V.',
      counterpartyIban: 'NL02ABNA0123456789',
      description: 'Abonnement',
      endToEndId: null,
      status: 'new',
      proposalId: null,
    };
    const group = {
      key: 'fad_fxholding|out|EUR|iban:NL02ABNA0123456789',
      administrationId: 'fad_fxholding',
      name: 'Voorbeeld Telecom B.V.',
      direction: 'out',
      currency: 'EUR',
      waiting: 2,
      total: -15_272,
      from: '2026-08-14',
      to: '2026-09-14',
      line,
      lines: [
        { id: 'fbn_walkgroup0', bookingDate: '2026-08-14', amount: -7_636, description: 'Abonnement' },
        { id: 'fbn_walkgroup1', bookingDate: '2026-09-14', amount: -7_636, description: 'Abonnement' },
      ],
      hint: { bankLineId: line.id, last: null, rule: null, invoice: null },
    };
    const about = async () => {
      await waitFor(() => expect(at()).not.toBeNull());
      return Number(at()?.dataset.reviewAbout);
    };
    open('/finance/todo/review');
    const without = await about();
    cleanup();
    // The box counts each group as one choice, and sends the group beside its rows.
    open('/finance/todo/review', (body) => {
      const counts = body.counts as { choice: number };
      return { ...body, counts: { ...counts, choice: counts.choice + 1 }, paymentGroups: [group] };
    });
    await waitFor(() => expect(document.querySelector('[data-review-at]')).not.toBeNull());
    expect(await about()).toBe(without + 1);
  });
});

describe('a row’s ⋯ menu', () => {
  it('is named after its row, takes focus, moves with the arrow keys and gives focus back on Escape', async () => {
    const user = userEvent.setup();
    open('/finance/todo');
    const more = await waitFor(() => {
      const all = [...document.querySelectorAll<HTMLElement>('[data-todo-row] [data-todo-more]')];
      if (all.length < 2) throw new Error('no rows yet');
      return all;
    });
    const names = more.map((m) => m.getAttribute('aria-label') ?? '');
    expect(new Set(names).size).toBe(names.length);
    const button = more[0] as HTMLElement;
    const row = button.closest('[data-todo-row]') as HTMLElement;
    const title = row.querySelector('[data-todo-title], b, a')?.textContent ?? '';
    expect(button.getAttribute('aria-label')).toContain(title.trim());

    await user.click(button);
    const items = within(row).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    if (items.length > 1) {
      await user.keyboard('{ArrowDown}');
      expect(document.activeElement).toBe(items[1]);
      await user.keyboard('{ArrowUp}');
      expect(document.activeElement).toBe(items[0]);
      await user.keyboard('{End}');
      expect(document.activeElement).toBe(items.at(-1));
    }
    await user.keyboard('{Escape}');
    expect(within(row).queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
