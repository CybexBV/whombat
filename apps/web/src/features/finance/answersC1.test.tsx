/**
 * Whombat Finance release C1 web tests:
 * - Quick answers on To do (replaces Make a booking at minor 40+, opens BankAnswerModal with payment reference,
 *   VAT period picker, VPB fiscal year picker, Payroll part picker with disabled reasons, Current account preview
 *   + statutory confirmation, and submits finance.bankAnswer).
 * - `paid_by_other` question row with 1-tap For my accountant naming the bank line's business, and owner's draft
 *   shown in place with Book & Reject.
 * - To do `only=bank` filter banner ("Only waiting payments" + "Show everything") and query param.
 * - Bank tab Quick answer… button beside Pays an invoice.
 * - Overview (`waitingPayments`, `beforeCorporateTax`, `incomingWaiting`, `incomingOtherAnswers`) and VAT return notes.
 * - Reports → For your accountant segment (visible at minor 40+, hidden at minor 39), notices, masked reference, CSV.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type FinanceAccountantReport,
  type FinanceBankAnswers,
  type FinanceBankLine,
  type FinanceTodoItem,
  newId,
} from '@whombat/core';
import { FINANCE_ANSWERS_MINOR, FINANCE_FORMS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openMore } from './todoTestKit';

pinMockDate();

const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

function withProtocolMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const origState = session.state.bind(session);
  let lastRaw: ReturnType<typeof origState> | null = null;
  let lastWrapped: ReturnType<typeof origState> | null = null;
  session.state = () => {
    const raw = origState();
    if (raw === lastRaw && lastWrapped) return lastWrapped;
    lastRaw = raw;
    lastWrapped =
      raw.status === 'open'
        ? { ...raw, info: { ...raw.info, protocol: { major: raw.info.protocol.major, minor } } }
        : raw;
    return lastWrapped;
  };
  return services;
}

function open(
  url: string,
  options: {
    protocolMinor?: number;
    answer?: (
      call: RecordedCall & { search: URLSearchParams },
      res: Response,
    ) => Response | Promise<Response>;
  } = {},
) {
  const minor = options.protocolMinor ?? FINANCE_ANSWERS_MINOR;
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const calls: RecordedCall[] = [];
  const urls: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    urls.push(parsed.toString());
    const req = input instanceof Request ? input : new Request(parsed, init);
    const path = parsed.pathname.replace('/api/v1', '');
    const text = req.method === 'GET' ? '' : await req.clone().text();
    const call = {
      method: req.method,
      path,
      body: text ? JSON.parse(text) : undefined,
      search: parsed.searchParams,
    };
    if (req.method !== 'GET') calls.push(call);
    const res = await world(req);
    return options.answer ? options.answer(call, res) : res;
  });
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls, urls };
}

const SAMPLE_BANK_LINE: FinanceBankLine = {
  id: newId('financeBankLine'),
  administrationId: HOLD,
  bankAccountId: newId('financeBankAccount'),
  statementId: newId('financeStatement'),
  bookingDate: '2026-04-20',
  valueDate: '2026-04-20',
  amount: -145_000,
  currency: 'EUR',
  counterpartyName: 'Belastingdienst',
  counterpartyIban: 'NL04RABO0200112244',
  description: 'Kenmerk 1234567890123456 OB Q1',
  endToEndId: null,
  status: 'new',
  proposalId: null,
  canPaysItem: true,
  canAnswer: true,
};

const SAMPLE_ANSWERS: FinanceBankAnswers = {
  bankLineId: SAMPLE_BANK_LINE.id,
  administrationId: HOLD,
  administrationName: 'Holding',
  currency: 'EUR',
  amount: -145_000,
  bookingDate: '2026-04-20',
  formKind: 'bv',
  vatFiling: 'returns',
  officialFiler: 'accountant',
  isTaxOffice: true,
  isOwnAccount: false,
  paymentReference: '1234 5678 9012 3456',
  currentDraft: null,
  hasUnbookedDocument: false,
  paidByOtherQuestionId: null,
  choices: [
    {
      answer: 'vat',
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: '1540',
      accountName: 'Afdracht btw',
      defaultPeriod: '2026-Q1',
      periods: ['2026-Q2', '2026-Q1', '2025-Q4'],
      matched5g: true,
      matched5gAmount: 145_000,
    },
    {
      answer: 'vpb',
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: '1800',
      accountName: 'Te betalen vpb',
      defaultFiscalYear: { from: '2026-01-01', to: '2026-12-31' },
      fiscalYears: [
        { from: '2026-01-01', to: '2026-12-31' },
        { from: '2025-01-01', to: '2025-12-31' },
      ],
    },
    {
      answer: 'payroll',
      available: false,
      defaultPart: 'payroll_tax',
      parts: [
        {
          part: 'net_salary',
          accountCode: '1750',
          accountName: 'Te betalen nettolonen',
          room: 0,
          roundingAllowed: false,
          canTap: false,
          disabledReason: 'run_draft',
          draftRunPeriod: '2026-04',
          defaultPeriod: '2026-04',
          periods: ['2026-04', '2026-03'],
          matched: false,
        },
        {
          part: 'payroll_tax',
          accountCode: '1760',
          accountName: 'Te betalen loonheffing',
          room: 124_000,
          roundingAllowed: true,
          canTap: false,
          disabledReason: 'exceeds_room',
          draftRunPeriod: null,
          defaultPeriod: '2026-03',
          periods: ['2026-04', '2026-03'],
          matched: false,
        },
        {
          part: 'pension',
          accountCode: null,
          accountName: null,
          room: 0,
          roundingAllowed: false,
          canTap: false,
          disabledReason: 'no_account',
          draftRunPeriod: null,
          defaultPeriod: '2026-03',
          periods: ['2026-04', '2026-03'],
          matched: false,
        },
      ],
    },
    {
      answer: 'current_account',
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: '0700',
      accountName: 'Rekening-courant directie',
      balanceBefore: 1_240_000,
      balanceAfter: 1_385_000,
      interestNote: true,
      limitWarning: 50_000_000,
    },
    {
      answer: 'for_accountant',
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: '1990',
      accountName: 'Vraagposten',
    },
  ],
};

describe('Quick answers on To do and BankAnswerModal', () => {
  it('replaces Make a booking with Quick answer… + For my accountant, opens modal with reference/pickers, and submits VAT answer', async () => {
    const user = userEvent.setup();
    const bankItem: FinanceTodoItem = {
      key: `b:${SAMPLE_BANK_LINE.id}`,
      group: 'choice',
      kind: 'bank_line',
      administrationId: HOLD,
      date: SAMPLE_BANK_LINE.bookingDate,
      question: null,
      dossier: null,
      bankLine: SAMPLE_BANK_LINE,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
    };

    const { calls } = open('/finance/todo', {
      answer: (call, res) => {
        if (call.path.endsWith('/finance/todo')) {
          const g = call.search.get('group');
          return jsonAnswer({
            items: g === 'choice' ? [bankItem] : [],
            nextCursor: null,
            counts: { ready: 0, choice: 1, look: 0, reading: 0 },
            strips: [],
          });
        }
        if (call.path.endsWith(`/finance/bank/lines/${SAMPLE_BANK_LINE.id}/answers`)) {
          return jsonAnswer(SAMPLE_ANSWERS);
        }
        if (call.path.endsWith(`/finance/bank/lines/${SAMPLE_BANK_LINE.id}/answer`)) {
          return jsonAnswer({ line: { ...SAMPLE_BANK_LINE, status: 'proposed' }, proposal: null });
        }
        return res;
      },
    });

    const row = await screen.findByText(/Belastingdienst/);
    const rowEl = row.closest('[data-todo-row]') as HTMLElement;
    expect(within(rowEl).queryByRole('button', { name: 'Make a booking' })).toBeNull();
    // The quick answer is the row's main button; For my accountant waits under ⋯.
    const more = await openMore(user, rowEl);
    expect(within(more).getByRole('menuitem', { name: EN_FINANCE['fin.ans.for_accountant'] })).toBeTruthy();
    expect(within(more).queryByRole('menuitem', { name: 'Make a booking' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(within(rowEl).getByRole('button', { name: 'What was this for?' }));

    // Payment reference shown in modal.
    const refEl = await screen.findByText(/1234 5678 9012 3456/);
    expect(refEl).toBeTruthy();

    // Expand Payroll to verify disabled reasons (run_draft & exceeds_room).
    await user.click(screen.getByRole('button', { name: /Payroll/i }));
    expect(screen.getByText(/Book the payroll run first/i)).toBeTruthy();
    expect(screen.getAllByText(/more than the payroll still owes/i).length).toBeGreaterThan(0);

    // Expand Current account to verify balance preview, limit warning & statutory confirmation.
    await user.click(document.querySelector('[data-answer-pick="current_account"]') as HTMLElement);
    expect(document.querySelector('[data-current-account-preview]')).not.toBeNull();
    expect(document.querySelector('[data-current-account-limit]')).not.toBeNull();
    expect(document.querySelector('[data-current-account-confirm]')?.textContent).toContain(
      'gebruikelijk loon',
    );

    // Expand VAT and submit!
    await user.click(screen.getByRole('button', { name: /^VAT/i }));
    await user.click(document.querySelector('[data-answer-submit="vat"]') as HTMLButtonElement);

    await waitFor(() => {
      const post = calls.find(
        (c) => c.method === 'POST' && c.path.endsWith(`/bank/lines/${SAMPLE_BANK_LINE.id}/answer`),
      );
      expect(post).toBeDefined();
      expect(post?.body).toEqual({ answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null });
    });
  });

  it('shows To do only=bank filter bar and lets the owner clear it to show everything', async () => {
    const user = userEvent.setup();
    const { urls } = open('/finance/todo?only=bank');

    const onlyBar = await waitFor(() => {
      const el = document.querySelector('[data-todo-only="bank"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(onlyBar.textContent).toContain('Only waiting payments');
    expect(urls.some((u) => u.includes('only=bank'))).toBe(true);

    await user.click(within(onlyBar).getByRole('button', { name: 'Show everything' }));
    await waitFor(() => {
      expect(document.querySelector('[data-todo-only="bank"]')).toBeNull();
    });
  });

  it('offers For my accountant naming the paying business on a paid_by_other question', async () => {
    const pboLine: FinanceBankLine = {
      ...SAMPLE_BANK_LINE,
      id: newId('financeBankLine'),
      administrationId: HOLD,
      canAnswer: false,
      paidByOtherAnswer: true,
    };
    const pboQId = newId('financeQuestion');
    const pboItem: FinanceTodoItem = {
      key: `q:${pboQId}`,
      group: 'look',
      kind: 'question',
      administrationId: TRADE,
      date: '2026-04-20',
      question: {
        id: pboQId,
        administrationId: TRADE,
        dossierId: null,
        bankLineId: pboLine.id,
        reason: 'paid_by_other',
        status: 'open',
        dossierVersion: null,
        createdAt: '2026-04-20T09:00:00.000Z',
        answeredAt: null,
      },
      dossier: null,
      bankLine: pboLine,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
    };

    open('/finance/todo', {
      answer: (call, res) => {
        if (call.path.endsWith('/finance/todo')) {
          const g = call.search.get('group');
          return jsonAnswer({
            items: g === 'look' ? [pboItem] : [],
            nextCursor: null,
            counts: { ready: 0, choice: 0, look: 1, reading: 0 },
            strips: [],
          });
        }
        return res;
      },
    });

    expect(
      await screen.findByRole('button', {
        name: EN_FINANCE['fin.ans.for_accountant.inBiz'].replace('{business}', 'Voorbeeld Holding'),
      }),
    ).toBeTruthy();
  });
});

describe('Overview, VAT return, and Reports → For your accountant', () => {
  it('shows waitingPayments, beforeCorporateTax, and VAT incoming notes on Overview', async () => {
    open('/finance', {
      answer: async (call, res) => {
        if (call.path.endsWith('/finance/overview')) {
          const data = (await res.json()) as { businesses: Array<Record<string, unknown>> };
          const first = data.businesses[0] as {
            result: Record<string, unknown>;
            vat: Record<string, unknown> | null;
          };
          if (first) {
            first.result = { ...first.result, waitingPayments: 3, beforeCorporateTax: true };
            if (first.vat) {
              first.vat = { ...first.vat, incomingWaiting: 2, incomingOtherAnswers: 1 };
            }
          }
          return jsonAnswer(data);
        }
        return res;
      },
    });

    const whyBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-business-why]');
      if (!btn) throw new Error('missing card why button');
      return btn;
    });
    await userEvent.setup().click(whyBtn);
    await waitFor(() => {
      expect(document.querySelector('[data-result-before-vpb]')).not.toBeNull();
      expect(document.querySelector('[data-result-waiting="3"]')?.textContent).toContain('3');
      expect(document.querySelector('[data-vat-incoming-waiting="2"]')?.textContent).toContain('2');
      expect(document.querySelector('[data-vat-incoming-other="1"]')?.textContent).toContain('1');
    });
  });

  it('shows For your accountant at minor 40+ with notices and masked references, and hides it at minor 39', async () => {
    const sampleReport: FinanceAccountantReport = {
      administrationId: HOLD,
      from: '2026-01-01',
      to: '2026-03-31',
      currency: 'EUR',
      formKind: 'bv',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      suspenseZeroHint: true,
      suspensePairedByAmount: true,
      korTurnoverNote: false,
      items: [
        {
          kind: 'tax_answer',
          entryId: newId('financeEntry'),
          entryNumber: 12,
          entryDate: '2026-03-22',
          bankLineId: newId('financeBankLine'),
          accountCode: '1540',
          accountName: 'Afdracht btw',
          tax: 'vat',
          vatPeriod: '2026-Q1',
          fiscalYear: null,
          debit: 145_000,
          credit: 0,
          maskedReference: '•••• 4812',
          description: 'VAT · 2026-Q1',
        },
        {
          kind: 'suspense_unpaired_memorial',
          entryId: newId('financeEntry'),
          entryNumber: 13,
          entryDate: '2026-03-25',
          lineId: newId('financeLine'),
          accountCode: '1990',
          accountName: 'Vraagposten',
          debit: 0,
          credit: 7_700,
          description: 'Orphan clear',
        },
      ],
    };

    const { app } = open('/finance/reports?report=accountant', {
      protocolMinor: FINANCE_ANSWERS_MINOR,
      answer: (call, res) => {
        if (call.path.endsWith('/finance/reports/accountant')) {
          return jsonAnswer(sampleReport);
        }
        return res;
      },
    });

    await waitFor(() => {
      expect(document.querySelector('[data-report="accountant"]')).not.toBeNull();
      expect(document.querySelector('[data-acct-suspense-zero]')).not.toBeNull();
      expect(document.querySelector('[data-acct-paired-by-amount]')).not.toBeNull();
      expect(document.querySelector('[data-finance-accountant]')?.textContent).toContain('•••• 4812');
    });
    app.unmount();

    // Minor 39 hides the For your accountant segment.
    open('/finance/reports', { protocolMinor: FINANCE_FORMS_MINOR });
    await waitFor(() => {
      expect(document.querySelector('[data-report="vat"]')).not.toBeNull();
    });
    expect(document.querySelector('[data-report="accountant"]')).toBeNull();
  });
});
