/**
 * The obvious bank answer first and the same answer for the rest (Whombat finance.md, “Quick answers”): a waiting bank
 * line's sure answer is its row's first button, with the menu beside it (a dividend tax answer for the accountant
 * takes the plain one's place); pressing it sends that answer once; the reply's offer shows where the row was with the
 * box's count; *Yes* sends the offer back as shown and names what couldn't be answered; *No* only closes it. Facts
 * (which call, which body, which count, which catalog key), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type FinanceBankLine, type FinanceSureAnswer, type FinanceTodoItem, newId } from '@whombat/core';
import { FINANCE_SAME_WAY_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { sureAnswerLabel, surePeriod } from './SameWayOffer';
import { type TodoContext, todoRow } from './todoModel';

pinMockDate();

const HOLD = 'fad_fxholding';
const LINE: FinanceBankLine = {
  id: newId('financeBankLine'),
  administrationId: HOLD,
  bankAccountId: newId('financeBankAccount'),
  statementId: newId('financeStatement'),
  bookingDate: '2026-07-20',
  valueDate: '2026-07-20',
  amount: -145_000,
  currency: 'EUR',
  counterpartyName: 'Belastingdienst',
  counterpartyIban: 'NL04RABO0200112244',
  description: 'Betalingskenmerk',
  endToEndId: null,
  status: 'new',
  proposalId: null,
  canPaysItem: false,
  canAnswer: true,
};
const VAT: FinanceSureAnswer = { answer: 'vat', vatPeriod: '2026-Q2', refund: false };
const OTHERS = [newId('financeBankLine'), newId('financeBankLine'), newId('financeBankLine')];

function bankItem(sureAnswer?: FinanceSureAnswer): FinanceTodoItem {
  return {
    key: `b:${LINE.id}`,
    group: 'choice',
    kind: 'bank_line',
    administrationId: HOLD,
    date: LINE.bookingDate,
    question: null,
    dossier: null,
    bankLine: LINE,
    proposal: null,
    difference: null,
    checksOk: null,
    suggestedAdministrationId: null,
    duplicateOf: null,
    related: null,
    ...(sureAnswer ? { sureAnswer } : {}),
  };
}

describe('the sure answer on To do’s bank row', () => {
  const ctx: TodoContext = {
    t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
    dayShort: (d) => d,
    money: (c) => String(c),
    period: (p) => p,
    admins: [
      {
        id: HOLD,
        name: 'Voorbeeld Holding',
        legalName: 'Voorbeeld Holding B.V.',
        baseCurrency: 'EUR',
        officialFiler: 'accountant',
      },
    ],
    assistant: 'Dusty',
    answersOn: true,
  };
  const kinds = (sure?: FinanceSureAnswer) => todoRow(bankItem(sure), ctx).actions.map((a) => a.kind);

  it('comes first with the menu beside it, and only when the box gives one', () => {
    expect(kinds(VAT).slice(0, 2)).toEqual(['sure_answer', 'quick_answer']);
    expect(kinds(VAT)).toContain('suspense_answer');
    expect(kinds()).not.toContain('sure_answer');
    // Dividend tax for the accountant takes the plain For my accountant button's place.
    expect(kinds({ answer: 'for_accountant', tax: 'dividend_tax', period: '2026-01' })).not.toContain(
      'suspense_answer',
    );
    // So does payroll tax no payroll run covers.
    const payroll = kinds({ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' });
    expect(payroll[0]).toBe('sure_answer');
    expect(payroll).not.toContain('suspense_answer');
    // And a salary where no payroll runs in Whombat; an own transfer keeps it beside.
    expect(kinds({ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' })).not.toContain(
      'suspense_answer',
    );
    const own = kinds({ answer: 'own_transfer' });
    expect(own[0]).toBe('sure_answer');
    expect(own).toContain('suspense_answer');
  });

  it('names the tax and its own period in short', () => {
    const words = {
      t: (key: string, values?: Record<string, string | number>) =>
        `${key}|${values?.period ?? values?.n ?? ''}`,
      period: (key: string) => `period:${key}`,
      monthShort: (key: string) => `m${key.slice(5, 7)}`,
    };
    expect(sureAnswerLabel(VAT, words)).toBe('fin.sure.vat|period:2026-Q2');
    expect(sureAnswerLabel({ ...VAT, refund: true }, words)).toBe('fin.sure.vatRefund|period:2026-Q2');
    expect(sureAnswerLabel({ answer: 'payroll', part: 'payroll_tax', period: '2026-10' }, words)).toBe(
      'fin.sure.payroll_tax|m10 2026',
    );
    expect(surePeriod('2026-P03', words)).toBe('fin.sure.fourWeeks|3');
    expect(
      sureAnswerLabel({ answer: 'vpb', fiscalYear: { from: '2025-01-01', to: '2025-12-31' } }, words),
    ).toBe('fin.sure.vpb|2025');
    expect(sureAnswerLabel({ answer: 'decide_later', tax: 'dividend_tax', period: '2026-05' }, words)).toBe(
      'fin.sure.dividend.decide_later|m05 2026',
    );
    expect(sureAnswerLabel({ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' }, words)).toBe(
      'fin.sure.payrollTax.for_accountant|m06 2026',
    );
    expect(sureAnswerLabel({ answer: 'decide_later', tax: 'payroll_tax', period: '2026-P03' }, words)).toBe(
      'fin.sure.payrollTax.decide_later|fin.sure.fourWeeks|3',
    );
    expect(sureAnswerLabel({ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' }, words)).toBe(
      'fin.sure.netSalary.for_accountant|m06 2026',
    );
    expect(sureAnswerLabel({ answer: 'decide_later', tax: 'net_salary', period: '2026-06' }, words)).toBe(
      'fin.sure.netSalary.decide_later|m06 2026',
    );
    expect(sureAnswerLabel({ answer: 'own_transfer' }, words)).toBe('fin.ans.own_transfer|');
  });
});

type Done = {
  done: number;
  refused: { bankLineId: string; code: string; reason: string | null }[];
  left: number;
};

function open(done: Done) {
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const calls: RecordedCall[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    const path = parsed.pathname.replace('/api/v1', '');
    const text = req.method === 'GET' ? '' : await req.clone().text();
    const call = { method: req.method, path, body: text ? JSON.parse(text) : undefined };
    if (req.method !== 'GET') calls.push(call);
    if (path.endsWith('/finance/todo')) {
      const group = parsed.searchParams.get('group');
      const answered = calls.some((c) => c.path.endsWith(`/bank/lines/${LINE.id}/answer`));
      return jsonAnswer({
        items: group === 'choice' && !answered ? [bankItem(VAT)] : [],
        nextCursor: null,
        counts: { ready: 0, choice: answered ? 0 : 1, look: 0, reading: 0 },
        strips: [],
      });
    }
    if (path.endsWith(`/bank/lines/${LINE.id}/answer`)) {
      return jsonAnswer({
        line: { ...LINE, status: 'proposed' },
        proposal: null,
        sameWay: {
          bankLineId: LINE.id,
          name: 'Belastingdienst',
          answer: { answer: 'vat' },
          tax: 'vat',
          bankLineIds: OTHERS,
          waiting: OTHERS.length,
        },
      });
    }
    if (path.endsWith(`/bank/lines/${LINE.id}/same-way`)) return jsonAnswer(done);
    return world(req);
  });
  renderApp('/finance/todo', mockedServices(fetch, { protocolMinor: FINANCE_SAME_WAY_MINOR }));
  return {
    calls,
    answers: () => calls.filter((c) => c.path.endsWith('/answer')),
    yeses: () => calls.filter((c) => c.path.endsWith('/same-way')),
  };
}

const offerEl = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-same-way]');
    if (!el) throw new Error('no offer yet');
    return el;
  });

describe('To do’s same answer for the rest', () => {
  it('presses the sure answer once, offers the others where the row was, and names what couldn’t be answered', async () => {
    const user = userEvent.setup();
    const { answers, yeses } = open({
      done: 2,
      refused: [{ bankLineId: OTHERS[2] as string, code: 'closed_period', reason: 'closed_period' }],
      left: 0,
    });
    const button = await waitFor(() => {
      const b = document.querySelector<HTMLButtonElement>('[data-todo-action="sure_answer"]');
      if (!b) throw new Error('no sure answer yet');
      return b;
    });
    const rowEl = button.closest<HTMLElement>('[data-todo-row]') as HTMLElement;
    // The row's main button, the other answers under ⋯ beside it.
    const acts = [...rowEl.querySelectorAll<HTMLElement>('[data-todo-action]')].map(
      (b) => b.dataset.todoAction,
    );
    expect(acts).toEqual(['sure_answer']);
    expect(rowEl.querySelector('[data-todo-more]')).not.toBeNull();
    expect(button.textContent).toContain('Q2 2026');

    await user.click(button);
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]?.body).toEqual({ answer: 'vat', vatPeriod: '2026-Q2', expectedDraft: null });

    const offer = await offerEl();
    expect(offer.dataset.sameWay).toBe(LINE.id);
    const yes = within(offer).getByRole('button', { name: /3/ });
    expect(yes.dataset.sameWayYes).toBe('3');
    await user.click(yes);
    await waitFor(() => expect(yeses()).toHaveLength(1));
    expect(yeses()[0]?.body).toEqual({ answer: { answer: 'vat' }, bankLineIds: OTHERS });

    const refused = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-same-way-refused]');
      if (!el) throw new Error('no refusal line yet');
      return el;
    });
    expect(refused.dataset.sameWayRefused).toBe('1');
    expect(refused.textContent).toContain(EN_FINANCE['fin.err.closed_month']);
    await user.click(within(await offerEl()).getByRole('button', { name: EN_FINANCE['fin.close'] }));
    await waitFor(() => expect(document.querySelector('[data-same-way]')).toBeNull());
    expect(yeses()).toHaveLength(1);
  });

  it('closes on No without answering the others', async () => {
    const user = userEvent.setup();
    const { yeses } = open({ done: 3, refused: [], left: 0 });
    const button = await screen.findByRole('button', { name: /Q2 2026/ });
    await user.click(button);
    const offer = await offerEl();
    await user.click(within(offer).getByRole('button', { name: EN_FINANCE['fin.sameWay.no'] }));
    await waitFor(() => expect(document.querySelector('[data-same-way]')).toBeNull());
    expect(yeses()).toHaveLength(0);
  });
});
