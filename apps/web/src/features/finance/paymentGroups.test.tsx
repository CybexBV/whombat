/**
 * Payment groups, the owner's rules and the money-in answers on screen (Whombat finance.md, “Payment groups and rules”),
 * against the fixture world with its payment rules switch: a group answers in one press with the party's last answer
 * for the payments still ticked, and names the ones it couldn't; the answer menu for a customer's payments asks the VAT;
 * “Also for new payments from …” is off until ticked and then keeps the rule; what Whombat booked by itself (the rules'
 * answers, a payment paired with its invoice and a tax payment on its sure answer) opens with *Undo*;
 * Settings lists the rules with *Stop*. A box below the payment rules minor gets none of it. Facts (which call, which
 * body, which marker), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_PAYMENT_RULES_MINOR, FINANCE_SAME_WAY_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openMore, openTodoFolds, press } from './todoTestKit';

pinMockDate();

// The owner opened To do's folded sections once on this browser.
beforeEach(() => openTodoFolds());

/** The fixture world with its payment groups, recording each change; `answer` may stand in for the box's reply. */
function open(
  path: string,
  options: {
    minor?: number;
    answer?: (call: RecordedCall) => Response | null;
    read?: (url: URL) => Response | null;
  } = {},
) {
  const world = createWebFixtureFetch({ finance: 'seeded', financePaymentRules: true });
  const calls: RecordedCall[] = [];
  const reads: URL[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    if (req.method === 'GET') {
      reads.push(parsed);
      const own = options.read?.(parsed);
      if (own) return own;
    } else {
      const text = await req.clone().text();
      const call = {
        method: req.method,
        path: parsed.pathname.replace('/api/v1', ''),
        body: text ? JSON.parse(text) : undefined,
      };
      calls.push(call);
      const own = options.answer?.(call);
      if (own) return own;
    }
    return world(req);
  });
  renderApp(path, mockedServices(fetch, { protocolMinor: options.minor ?? FINANCE_PAYMENT_RULES_MINOR }));
  return { calls, reads, sent: (end: string) => calls.filter((c) => c.path.endsWith(end)) };
}

const card = (party: string) =>
  waitFor(() => {
    const el = [...document.querySelectorAll<HTMLElement>('[data-payment-group]')].find((g) =>
      g.dataset.paymentGroup?.includes(party),
    );
    if (!el) throw new Error(`no group for ${party} yet`);
    return el;
  });

describe('a party’s waiting payments as one group on To do', () => {
  it('answers the ones still ticked with the party’s last answer in one press, off the rule until ticked', async () => {
    const user = userEvent.setup();
    const { sent } = open('/finance/todo');
    const group = await card('iban:NL02ABNA0123456789');
    expect(group.querySelector('[data-payment-hint]')?.textContent).toContain('Phone and internet');
    expect(group.querySelector('[data-remember-rule]')?.getAttribute('data-remember-rule')).toBe('off');

    // “Untick” only where the ticks show.
    const untick = EN_FINANCE['fin.pr.untick'];
    expect(group.querySelectorAll('[data-group-line] input[type="checkbox"]')).toHaveLength(0);
    expect(group.textContent).not.toContain(untick);
    // Open the list and leave the oldest out.
    await user.click(within(group).getByRole('button', { name: /Show all/ }));
    const ticks = within(group).getAllByRole('checkbox');
    expect(group.textContent).toContain(untick);
    const lines = [...group.querySelectorAll<HTMLElement>('[data-group-line]')].map(
      (l) => l.dataset.groupLine,
    );
    await user.click(ticks[0] as HTMLElement);
    await user.click(within(group).getByRole('button', { name: 'Phone and internet' }));

    await waitFor(() => expect(sent('/group-answer')).toHaveLength(1));
    const call = sent('/group-answer')[0];
    expect(call?.path).toContain(`/bank/lines/${lines.at(-1)}/group-answer`);
    expect(call?.body).toEqual({
      body: { answer: 'no_receipt_kind', accountCode: '4400', expectedDraft: null },
      bankLineIds: lines.slice(1),
    });
  });

  it('keeps the rule when ticked, and names the payments it couldn’t answer with why', async () => {
    const user = userEvent.setup();
    const { sent } = open('/finance/todo', {
      answer: (c) =>
        c.path.endsWith('/group-answer')
          ? jsonAnswer({
              done: 2,
              refused: [
                {
                  bankLineId: (c.body as { bankLineIds: string[] }).bankLineIds[0],
                  code: 'not_ready',
                  reason: 'document_fits',
                },
              ],
              rule: null,
            })
          : null,
    });
    const group = await card('iban:NL02ABNA0123456789');
    await user.click(
      within(group).getByRole('checkbox', { name: /Also for new payments from Voorbeeld Telecom/ }),
    );
    await user.click(within(group).getByRole('button', { name: 'Phone and internet' }));
    await waitFor(() => expect(sent('/group-answer')).toHaveLength(1));
    expect(sent('/group-answer')[0]?.body).toMatchObject({ remember: true });
    const refused = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-group-refused]');
      if (!el) throw new Error('no refusal yet');
      return el;
    });
    expect(refused.dataset.groupRefused).toBe('1');
    expect(refused.querySelector('[data-refused-why]')?.getAttribute('data-refused-why')).toBe(
      'document_fits',
    );
    expect(refused.textContent).toContain(EN_FINANCE['fin.pr.why.document_fits']);
  });

  it('asks the VAT on a customer’s payments, never as a rule, and sends it for the group', async () => {
    const user = userEvent.setup();
    const { sent } = open('/finance/todo');
    const group = await card('iban:NL16BUNQ2034567890');
    expect(group.dataset.groupDirection).toBe('in');
    // A customer's payments can't be kept as a rule: the card offers no tick; the dialog has it beside an answer that can.
    expect(group.querySelector('[data-remember-rule]')).toBeNull();
    await user.click(within(group).getByRole('button', { name: /What were these for/ }));
    const dialog = await screen.findByRole('dialog');
    const first = await waitFor(() => {
      const el = dialog.querySelector<HTMLElement>('[data-answer-choice]');
      if (!el) throw new Error('no choices yet');
      return el;
    });
    expect(first.dataset.answerChoice).toBe('customer_paid');
    expect(dialog.querySelector('[data-remember-rule]')).toBeTruthy();
    await user.click(within(first).getByRole('button', { name: /A customer paid/ }));
    // A customer's payment is never kept as a rule: its open panel hides the tick.
    expect(dialog.querySelector('[data-remember-rule]')).toBeNull();
    await user.click(dialog.querySelector('[data-customer-paid-rate="9"]') as HTMLElement);
    await user.click(dialog.querySelector('[data-answer-submit="customer_paid"]') as HTMLElement);
    await waitFor(() => expect(sent('/group-answer')).toHaveLength(1));
    expect(sent('/group-answer')[0]?.body).toMatchObject({
      body: { answer: 'customer_paid', vatRate: '9', expectedDraft: null },
    });
    expect(sent('/group-answer')[0]?.body).toMatchObject({
      bankLineIds: [expect.any(String), expect.any(String)],
    });
  });

  it('opens everything Whombat booked by itself, however long ago, and takes one back', async () => {
    const user = userEvent.setup();
    const { sent, reads } = open('/finance/todo');
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-rule-booked]');
      if (!el) throw new Error('no rules line yet');
      return el;
    });
    // The rule's three, the card payment Whombat paired with its invoice and the VAT refund it booked.
    expect(line.dataset.ruleBooked).toBe('5');
    expect(line.textContent).toContain(EN_FINANCE['fin.pr.selfBooked'].other.split(' {n}')[0]);
    // One payment waits for its invoice: its link says “it”; the five, “them”.
    const waits = document.querySelector<HTMLElement>('[data-invoice-waits]') as HTMLElement;
    expect(waits.dataset.invoiceWaits).toBe('1');
    expect(within(waits).getByRole('button').textContent).toBe(EN_FINANCE['fin.pr.seeThem'].one);
    await user.click(within(line).getByRole('button', { name: EN_FINANCE['fin.pr.seeThem'].other }));
    const dialog = await screen.findByRole('dialog');
    // It says the list is everything they booked, beside the line's recent count.
    expect(dialog.textContent).toContain(EN_FINANCE['fin.pr.bookedLine']);
    const undo = await waitFor(() => {
      const buttons = dialog.querySelectorAll<HTMLButtonElement>('[data-rule-undo]');
      if (buttons.length !== 5) throw new Error('not listed yet');
      return buttons[0] as HTMLButtonElement;
    });
    // The pair names the invoice it paid.
    const pair = [...dialog.querySelectorAll<HTMLElement>('[data-rule-booking]')].find((li) =>
      li.textContent?.includes('VS-2026-118'),
    );
    expect(pair?.querySelector('[data-rule-undo]')).toBeTruthy();
    // The tax payment says what it was booked as, with its quarter, and can be taken back too.
    const refundWords = EN_FINANCE['fin.pr.sure.vatRefund'].split(' {')[0] as string;
    const tax = [...dialog.querySelectorAll<HTMLElement>('[data-rule-booking]')].find((li) =>
      li.textContent?.includes(refundWords),
    );
    expect(tax?.textContent).toContain('Belastingdienst');
    expect(tax?.textContent).toMatch(/Q[1-4] \d{4}/);
    expect(tax?.querySelector('[data-rule-undo]')).toBeTruthy();
    // The list starts at no day: a booking older than the line's count keeps its Undo while its month is open.
    const listed = reads.filter((u) => u.pathname.endsWith('/bank/rules/booked'));
    expect(listed.length).toBeGreaterThan(0);
    for (const u of listed) expect(u.searchParams.has('since')).toBe(false);
    await user.click(undo);
    await waitFor(() => expect(sent('/undo')).toHaveLength(1));
    const call = sent('/undo')[0];
    expect(call?.path).toContain(`/bank/rules/booked/${undo.dataset.ruleUndo}/undo`);
    expect(call?.body).toEqual({ idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/) });
  });

  it('asks for a missing invoice in the payment’s row, with its three answers', async () => {
    const user = userEvent.setup();
    open('/finance/todo');
    const row = await waitFor(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-todo-row]')].find((r) =>
        r.textContent?.includes('No invoice from Voorbeeld Hosting'),
      );
      if (!el) throw new Error('no asking row yet');
      return el;
    });
    // *Add the invoice* is the row's main button (it most likely exists); the other two wait under ⋯.
    expect(within(row).getByRole('button', { name: EN_FINANCE['fin.pr.addInvoice'] })).toBeTruthy();
    const more = await openMore(user, row);
    expect(within(more).getByRole('menuitem', { name: EN_FINANCE['fin.pr.noInvoice'] })).toBeTruthy();
    expect(within(more).getByRole('menuitem', { name: EN_FINANCE['fin.ans.for_accountant'] })).toBeTruthy();
  });

  it('offers “no invoice” first in its menu for a missing invoice, and keeps the rule after one answer when ticked', async () => {
    const user = userEvent.setup();
    const { sent } = open('/finance/todo');
    const row = await waitFor(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-todo-row]')].find((r) =>
        r.textContent?.includes('No invoice from Voorbeeld Hosting'),
      );
      if (!el) throw new Error('no asking row yet');
      return el;
    });
    await press(user, row, EN_FINANCE['fin.pr.noInvoice']);
    const dialog = await screen.findByRole('dialog');
    const first = await waitFor(() => {
      const el = dialog.querySelector<HTMLElement>('[data-answer-choice]');
      if (!el) throw new Error('no choices yet');
      return el;
    });
    expect(first.dataset.answerChoice).toBe('no_receipt_kind');
    await user.click(
      within(dialog).getByRole('checkbox', { name: /Also for new payments from Voorbeeld Hosting/ }),
    );
    await user.click(within(first).getByRole('button', { name: /No receipt for this kind/ }));
    await user.selectOptions(within(first).getByRole('combobox'), '4500');
    await user.click(dialog.querySelector('[data-answer-submit="no_receipt_kind"]') as HTMLElement);
    await waitFor(() => expect(sent('/bank/rules')).toHaveLength(1));
    const answered = sent('/answer');
    expect(answered).toHaveLength(1);
    expect(sent('/bank/rules')[0]?.body).toEqual({
      bankLineId: answered[0]?.path.split('/').at(-2),
      answer: { answer: 'no_receipt_kind', accountCode: '4500' },
    });
  });

  it('shows none of it to a box below the payment rules minor', async () => {
    const user = userEvent.setup();
    open('/finance/todo', { minor: FINANCE_SAME_WAY_MINOR });
    const menu = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-todo-action="quick_answer"]');
      if (!el) throw new Error('no answer menu yet');
      return el;
    });
    expect(document.querySelector('[data-payment-groups]')).toBeNull();
    await user.click(menu);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('[data-answer-choice]')).toBeTruthy());
    expect(dialog.querySelector('[data-remember-rule]')).toBeNull();
  });
});

describe('Settings → Finance → What Whombat does by itself', () => {
  it('lists each rule with its uses, and stops one without undoing anything', async () => {
    const user = userEvent.setup();
    const { sent } = open('/settings?tab=finance');
    const rule = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-bank-rule="frl_fxenergy"]');
      if (!el) throw new Error('no rule yet');
      return el;
    });
    expect(rule.dataset.ruleState).toBe('on');
    expect(rule.textContent).toContain('Energy');
    expect(document.querySelector('[data-bank-rule="frl_fxparking"]')?.getAttribute('data-rule-state')).toBe(
      'stopped',
    );
    await user.click(within(rule).getByRole('button', { name: EN_FINANCE['fin.pr.stop'] }));
    await waitFor(() => expect(sent('/stop')).toHaveLength(1));
    expect(sent('/stop')[0]?.path).toContain('/bank/rules/frl_fxenergy/stop');
    expect(sent('/undo')).toHaveLength(0);
  });

  it('opens what the rules booked whenever there is something, even when no listed rule used itself', async () => {
    const user = userEvent.setup();
    // The rules listed (the newest 500) booked nothing; an older, stopped rule's bookings are still in the list.
    open('/settings?tab=finance', {
      read: (url) => {
        if (!url.pathname.endsWith('/bank/rules')) return null;
        return jsonAnswer({ rules: [{ ...UNUSED_RULE }] });
      },
    });
    await waitFor(() => {
      if (!document.querySelector('[data-bank-rule]')) throw new Error('no rule yet');
    });
    const link = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-bank-rules] [data-rule-booked-open]');
      if (!el) throw new Error('no link yet');
      return el;
    });
    await user.click(link);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelectorAll('[data-rule-booking]').length).toBeGreaterThan(0));
  });
});

/** A rule that booked nothing yet. */
const UNUSED_RULE = {
  id: 'frl_fxunused',
  administrationId: 'fad_fxtrading',
  partyIban: null,
  name: 'Voorbeeld Koffie B.V.',
  direction: 'out',
  currency: 'EUR',
  answer: { answer: 'no_receipt_kind', accountCode: '4300' },
  accountName: 'Energy',
  largest: 1_000,
  madeAt: '2026-11-01T10:00:00.000Z',
  uses: 0,
  lastUsedAt: null,
  stoppedAt: null,
};
