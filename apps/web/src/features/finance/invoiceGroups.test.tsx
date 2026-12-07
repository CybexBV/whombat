/**
 * A supplier's invoices asked together, against the fixture world (session minor 113): one card per supplier and
 * business, which answers the ticked invoices in one call and names one that changed meanwhile; an older box shows no
 * card. Facts (which call, which body, which invoice), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceItemAnswersDone } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';
import { FINANCE_INVOICE_GROUPS_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

pinMockDate();

// The owner opened To do's folded sections once on this browser.
beforeEach(() => openTodoFolds());

const FIN = `/burrows/${burrow.slug}/finance`;
const HOSTING = 'invoice_group:fad_fxholding|fcp_fxhosting';

function open(
  options: {
    minor?: number;
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded', financeInvoiceGroups: true }, options.answer);
  renderApp(
    '/finance/todo',
    mockedServices(fetch, options.minor === undefined ? {} : { protocolMinor: options.minor }),
  );
  return calls;
}

const found = (selector: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el;
  });

type AnswersBody = { answer: string; items: { administrationId: string; dossierId: string; open: number }[] };
const answersOf = (calls: RecordedCall[]) =>
  calls.filter((c) => c.path === `${FIN}/items/answers`).map((c) => c.body as AnswersBody);

describe('a supplier’s invoices’ card', () => {
  it('names the supplier and its business, and answers the ticked invoices with own money in one call', async () => {
    const user = userEvent.setup();
    const calls = open();
    const card = await found(`[data-invoice-group="${HOSTING}"]`);
    const heading = within(card).getByRole('heading', { level: 3 }).textContent ?? '';
    expect(heading).toContain('Voorbeeld Hosting GmbH');
    expect(heading).toContain('7');
    expect(card.textContent).toContain('Holding');
    expect(card.querySelectorAll('[data-invoice-item]')).toHaveLength(3);
    // No cash box in Holding: one press never adds one for many invoices.
    expect(
      [...card.querySelectorAll<HTMLElement>('[data-invoice-answer]')].map((b) => b.dataset.invoiceAnswer),
    ).toEqual(['own_money', 'later']);

    await user.click(within(card).getByRole('button', { name: 'Show all 7' }));
    const items = [...card.querySelectorAll<HTMLElement>('[data-invoice-item]')];
    expect(items).toHaveLength(7);
    const second = items[1] as HTMLElement;
    await user.click(within(second).getByRole('checkbox'));
    expect(card.querySelector('[data-invoice-ticked]')?.getAttribute('data-invoice-ticked')).toBe('6');
    await user.click(card.querySelector('[data-invoice-answer="own_money"]') as HTMLElement);

    await waitFor(() => expect(answersOf(calls)).toHaveLength(1));
    const [body] = answersOf(calls);
    expect(body?.answer).toBe('own_money');
    expect(body?.items).toHaveLength(6);
    expect(body?.items.map((i) => i.dossierId)).not.toContain(second.dataset.invoiceItem);
    expect(body?.items[0]).toMatchObject({ administrationId: 'fad_fxholding', open: 3025 });
    // One invoice left asks on its own: the card goes.
    await waitFor(() => expect(document.querySelector(`[data-invoice-group="${HOSTING}"]`)).toBeNull());
  });

  it('names an invoice that changed meanwhile', async () => {
    const user = userEvent.setup();
    let refusedId = '';
    open({
      answer: async (call, res) => {
        if (call.path !== `${FIN}/items/answers`) return res;
        const body = call.body as AnswersBody;
        refusedId = body.items[0]?.dossierId ?? '';
        const out: FinanceItemAnswersDone = {
          done: body.items.length - 1,
          drafted: 0,
          refused: [{ dossierId: refusedId, code: 'conflict', reason: 'paid_by_line' }],
        };
        return jsonAnswer(out);
      },
    });
    const card = await found(`[data-invoice-group="${HOSTING}"]`);
    const first = card.querySelector<HTMLElement>('[data-invoice-item]');
    const number = first?.textContent?.match(/VH-\d{6}-\d{3}/)?.[0] ?? '';
    expect(number).not.toBe('');
    await user.click(card.querySelector('[data-invoice-answer="later"]') as HTMLElement);
    // The toast names it by its number.
    const toasts = () =>
      screen
        .getAllByRole('status')
        .map((s) => s.textContent ?? '')
        .join(' ');
    await waitFor(() => expect(toasts()).toContain(number));
    expect(refusedId).toBe(first?.dataset.invoiceItem);
  });

  it('shows no card on an older box', async () => {
    open({ minor: FINANCE_INVOICE_GROUPS_MINOR - 1 });
    await found('[data-todo-group="ready"]');
    expect(document.querySelector('[data-invoice-group]')).toBeNull();
  });
});
