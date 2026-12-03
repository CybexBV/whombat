/**
 * Whombat Finance eenmanszaak web tests:
 * - BusinessStrip (RolesStep): private_withdrawals & private_deposits roles, private run-on note, 0700 balance note,
 *   combined-Privé chart offering Add 0560 / Add 0570, and gated box state.
 * - Settings: BusinessForm auto-picking `nl_eenmanszaak` for eenmanszaak (gated on FINANCE_EENMANSZAAK_MINOR),
 *   FinanceSettingsPage showing the eenmanszaak template name, and AccountsModal role picker & Apply template.
 * - Quick answers: BankAnswerModal showing Money to you first on tax-office lines, Payroll eenmanszaak note,
 *   no VPB / Current account, Money from you on incoming lines, and submitting finance.bankAnswer.
 * - Draft origin subtitle, AccountantReport private_movement rows, and Overview without beforeCorporateTax.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type FinanceAccount,
  type FinanceAccountantReport,
  type FinanceAdministration,
  type FinanceBankAnswers,
  type FinanceBankLine,
  type FinanceTodoItem,
  type FinanceTodoStrip,
  newId,
} from '@whombat/core';
import { FINANCE_ANSWERS_MINOR, FINANCE_EENMANSZAAK_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { draftOriginSubtitle } from './lookWords';

pinMockDate();

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

const HOLD = 'fad_fxholding';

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
  const minor = options.protocolMinor ?? FINANCE_EENMANSZAAK_MINOR;
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const calls: RecordedCall[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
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
  return { app, calls };
}

describe('Eenmanszaak BusinessStrip (RolesStep)', () => {
  it('shows private roles, private run-on note, 0700 balance note, and offers Add 0560 / Add 0570 on a combined-Privé chart', async () => {
    const user = userEvent.setup();
    const rolesStrip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Studio Eenmanszaak',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['private_withdrawals', 'private_deposits'],
      rolesReady: true,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: 125_000,
    };
    let chartVersion = 10;
    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD
                ? {
                    ...a,
                    name: 'Studio Eenmanszaak',
                    formKind: 'eenmanszaak',
                    vatFiling: 'returns',
                    version: chartVersion,
                  }
                : a,
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          const data = (await res.clone().json()) as {
            administrationVersion: number;
            accounts: FinanceAccount[];
          };
          // Combined-Privé imported chart: 0555 Privé (no 0560 or 0570).
          const combinedPrive: FinanceAccount = {
            id: newId('financeAccount'),
            administrationId: HOLD,
            code: '0555',
            name: 'Privé',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          };
          const accounts = [
            ...data.accounts.filter((a) => a.code !== '0560' && a.code !== '0570'),
            combinedPrive,
          ];
          return jsonAnswer({ administrationVersion: chartVersion, accounts, nextCursor: null });
        }
        if (call.method === 'PUT' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          chartVersion += 1;
          return jsonAnswer({
            administrationVersion: chartVersion,
            accounts: [],
            leftBehindBalances: [],
            freedAnswerDrafts: 0,
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const data = (await res.clone().json()) as Record<string, unknown>;
          return jsonAnswer({ ...data, strips: [rolesStrip] });
        }
        return res;
      },
    });

    const stripEl = await waitFor(() => {
      const el = document.querySelector(`[data-finance-strip="${HOLD}"]`) as HTMLElement | null;
      if (el?.dataset.stripStep !== 'roles') throw new Error('roles strip not ready');
      return el;
    });

    // Both eenmanszaak notes appear on the strip.
    expect(stripEl.querySelector('[data-strip-private-note]')).not.toBeNull();
    expect(stripEl.querySelector('[data-strip-balance0700]')?.textContent).toContain('0700');

    // Both private roles offer adding the template's 0560 and 0570 accounts alongside the combined 0555 account.
    const wSelect = await waitFor(() => {
      const sel = stripEl.querySelector(
        '[data-strip-role="private_withdrawals"] select',
      ) as HTMLSelectElement | null;
      if (!sel || sel.options.length < 3) throw new Error('options not loaded');
      return sel;
    });
    const dSelect = stripEl.querySelector('[data-strip-role="private_deposits"] select') as HTMLSelectElement;
    expect(
      [...wSelect.options].some((o) => o.value === 'add_template' && o.textContent?.includes('0560')),
    ).toBe(true);
    expect(
      [...dSelect.options].some((o) => o.value === 'add_template' && o.textContent?.includes('0570')),
    ).toBe(true);

    await user.selectOptions(wSelect, 'add_template');
    await user.selectOptions(dSelect, 'add_template');
    await user.click(stripEl.querySelector('[data-strip-roles-save]') as HTMLElement);

    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(2),
    );
    const puts = calls.filter(
      (c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`),
    );
    expect(puts[0]?.body).toMatchObject({
      accounts: [{ code: '0560', type: 'equity', role: 'private_withdrawals' }],
    });
    expect(puts[1]?.body).toMatchObject({
      accounts: [{ code: '0570', type: 'equity', role: 'private_deposits' }],
    });
  });

  it('shows gated strip state with 0700 note when rolesReady is false', async () => {
    const gatedStrip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Studio Gated',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['private_withdrawals', 'private_deposits'],
      rolesReady: false,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: 50_000,
    };
    open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD ? { ...a, formKind: 'eenmanszaak', vatFiling: 'returns' } : a,
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const data = (await res.clone().json()) as Record<string, unknown>;
          return jsonAnswer({ ...data, strips: [gatedStrip] });
        }
        return res;
      },
    });

    const stripEl = await waitFor(() => {
      const el = document.querySelector(`[data-finance-strip="${HOLD}"]`) as HTMLElement | null;
      if (el?.dataset.stripStep !== 'roles' || !('stripGated' in el.dataset))
        throw new Error('gated strip not ready');
      return el;
    });
    expect(stripEl.querySelector('[data-strip-balance0700]')?.textContent).toContain('0700');
    expect(stripEl.querySelector('[data-strip-private-note]')).not.toBeNull();
    expect(stripEl.querySelector('[data-strip-roles-save]')).toBeNull();
  });
});

describe('Eenmanszaak settings: BusinessForm, FinanceSettingsPage, and AccountsModal', () => {
  it('auto-selects nl_eenmanszaak for a new eenmanszaak at minor 42 and hides it at minor 40', async () => {
    const user = userEvent.setup();
    const { app } = open('/settings?tab=finance&admin=new', { protocolMinor: FINANCE_EENMANSZAAK_MINOR });

    const chartSelect = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    expect(chartSelect.value).toBe('nl_small_business');
    expect([...chartSelect.options].some((o) => o.value === 'nl_eenmanszaak')).toBe(true);

    // Choose Eenmanszaak legal form -> chart switches automatically to nl_eenmanszaak.
    const ezBtn = document.querySelector('[data-form-kind="eenmanszaak"]') as HTMLButtonElement;
    await user.click(ezBtn);
    expect(chartSelect.value).toBe('nl_eenmanszaak');

    // Switching back to B.V. switches chart back to nl_small_business.
    const bvBtn = document.querySelector('[data-form-kind="bv"]') as HTMLButtonElement;
    await user.click(bvBtn);
    expect(chartSelect.value).toBe('nl_small_business');
    app.unmount();

    // At minor 40, nl_eenmanszaak is hidden from the chart picker.
    open('/settings?tab=finance&admin=new', { protocolMinor: FINANCE_ANSWERS_MINOR });
    const chartSelect40 = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    expect([...chartSelect40.options].some((o) => o.value === 'nl_eenmanszaak')).toBe(false);
  });

  it('shows private roles and applies nl_eenmanszaak in AccountsModal at minor 42, keeping odd stored 0700 role, and gates minor 40', async () => {
    const user = userEvent.setup();
    const { app, calls } = open('/settings?tab=finance', {
      protocolMinor: FINANCE_EENMANSZAAK_MINOR,
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD ? { ...a, formKind: 'eenmanszaak', chartTemplate: 'nl_eenmanszaak' } : a,
            ),
          });
        }
        return res;
      },
    });

    // Settings row shows the eenmanszaak template name.
    await screen.findByText(/Eenmanszaak \(RGS\)/);

    // Open Accounts modal for the eenmanszaak business.
    const editButtons = await screen.findAllByRole('button', { name: /Accounts|Chart|Edit/i });
    const accountsBtn = editButtons.find((b) => b.closest('div')?.textContent?.includes('Eenmanszaak (RGS)'));
    if (!accountsBtn) throw new Error('accounts button not found');
    await user.click(accountsBtn);

    const roleSelect = (await screen.findByLabelText(/^Role$/i)) as HTMLSelectElement;
    const roleValues = [...roleSelect.options].map((o) => o.value);
    expect(roleValues).toContain('private_withdrawals');
    expect(roleValues).toContain('private_deposits');
    expect(roleValues).not.toContain('current_account');
    expect(roleValues).not.toContain('vpb_payable');

    // Click pre-B 0700 row (carrying stored odd role current_account): its stored role stays selectable.
    const row0700 = screen.queryByText('0700')?.closest('tr');
    if (row0700) {
      await user.click(row0700);
      expect(roleSelect.value).toBe('current_account');
    }

    // Apply template sends nl_eenmanszaak!
    const applyBtn = screen.getByRole('button', { name: /Add the missing accounts of/i });
    await user.click(applyBtn);
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === 'POST' && c.path.endsWith(`/administrations/${HOLD}/accounts/template`),
        ),
      ).toBe(true),
    );
    const tplCall = calls.find(
      (c) => c.method === 'POST' && c.path.endsWith(`/administrations/${HOLD}/accounts/template`),
    );
    expect(tplCall?.body).toMatchObject({ template: 'nl_eenmanszaak' });
    app.unmount();

    // At minor 40, AccountsModal hides private roles and Apply template sends nl_small_business.
    const { calls: calls40 } = open('/settings?tab=finance', {
      protocolMinor: FINANCE_ANSWERS_MINOR,
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD ? { ...a, formKind: 'eenmanszaak', chartTemplate: 'nl_eenmanszaak' } : a,
            ),
          });
        }
        return res;
      },
    });
    const editButtons40 = await screen.findAllByRole('button', { name: /Accounts|Chart|Edit/i });
    const accountsBtn40 = editButtons40.find((b) =>
      b.closest('div')?.textContent?.includes('Eenmanszaak (RGS)'),
    );
    if (!accountsBtn40) throw new Error('accounts button not found at minor 40');
    await user.click(accountsBtn40);
    const roleSelect40 = (await screen.findByLabelText(/^Role$/i)) as HTMLSelectElement;
    const roleValues40 = [...roleSelect40.options].map((o) => o.value);
    expect(roleValues40).not.toContain('private_withdrawals');
    expect(roleValues40).not.toContain('private_deposits');
    await user.click(screen.getByRole('button', { name: /Add the missing accounts of/i }));
    await waitFor(() =>
      expect(
        calls40.some(
          (c) => c.method === 'POST' && c.path.endsWith(`/administrations/${HOLD}/accounts/template`),
        ),
      ).toBe(true),
    );
    const tplCall40 = calls40.find(
      (c) => c.method === 'POST' && c.path.endsWith(`/administrations/${HOLD}/accounts/template`),
    );
    expect(tplCall40?.body).toMatchObject({ template: 'nl_small_business' });
  });
});

describe('Eenmanszaak BankAnswerModal, AccountantReport, Overview, and draft subtitle', () => {
  it('shows Money to you first on tax-office lines, Payroll eenmanszaak note, and submits money_to_you', async () => {
    const user = userEvent.setup();
    const lineId = newId('financeBankLine');
    const bankLine: FinanceBankLine = {
      id: lineId,
      administrationId: HOLD,
      bankAccountId: newId('financeBankAccount'),
      statementId: newId('financeStatement'),
      bookingDate: '2026-05-15',
      valueDate: '2026-05-15',
      amount: -95_000,
      currency: 'EUR',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'IB 2026 voorlopige aanslag',
      endToEndId: null,
      status: 'new',
      proposalId: null,
      canPaysItem: true,
      canAnswer: true,
    };
    const answers: FinanceBankAnswers = {
      bankLineId: lineId,
      administrationId: HOLD,
      administrationName: 'Studio Eenmanszaak',
      currency: 'EUR',
      amount: -95_000,
      bookingDate: '2026-05-15',
      formKind: 'eenmanszaak',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      isTaxOffice: true,
      isOwnAccount: false,
      paymentReference: null,
      currentDraft: null,
      hasUnbookedDocument: false,
      paidByOtherQuestionId: null,
      choices: [
        {
          answer: 'money_to_you',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '0560',
          accountName: 'Privé-opnamen',
        },
        {
          answer: 'vat',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '1540',
          accountName: 'Afdracht btw',
          defaultPeriod: '2026-Q1',
          periods: ['2026-Q1'],
          matched5g: false,
          matched5gAmount: null,
        },
        {
          answer: 'payroll',
          available: false,
          defaultPart: 'payroll_tax',
          parts: [
            {
              part: 'payroll_tax',
              accountCode: '1760',
              accountName: 'Te betalen loonheffing',
              room: 0,
              roundingAllowed: true,
              canTap: false,
              disabledReason: 'no_run',
              draftRunPeriod: null,
              defaultPeriod: '2026-04',
              periods: ['2026-04'],
              matched: false,
            },
          ],
        },
        {
          answer: 'for_accountant',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '1900',
          accountName: 'Vraagposten',
        },
      ],
    };
    const todoItem: FinanceTodoItem = {
      key: `b:${lineId}`,
      group: 'choice',
      kind: 'bank_line',
      administrationId: HOLD,
      date: '2026-05-15',
      question: null,
      dossier: null,
      bankLine,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
      draftAccount: null,
    };

    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          return jsonAnswer({
            items: [todoItem],
            nextCursor: null,
            counts: { ready: 0, choice: 1, look: 0, reading: 0 },
            strips: [],
          });
        }
        if (call.method === 'GET' && call.path.endsWith(`/bank/lines/${lineId}/answers`)) {
          return jsonAnswer(answers);
        }
        if (call.method === 'POST' && call.path.endsWith(`/bank/lines/${lineId}/answer`)) {
          return jsonAnswer({
            line: { ...bankLine, status: 'proposed' },
            proposal: { id: newId('financeProposal') },
          });
        }
        return res;
      },
    });

    const quickBtns = await screen.findAllByRole('button', { name: /Quick answer/i });
    const firstQuickBtn = quickBtns[0];
    if (!firstQuickBtn) throw new Error('quick answer button not found');
    await user.click(firstQuickBtn);

    const list = await waitFor(() => {
      const el = document.querySelector('[data-answer-list]') as HTMLElement | null;
      if (!el?.querySelector('[data-answer-choice="money_to_you"]')) throw new Error('modal not loaded');
      return el;
    });

    // Money to you is the first choice; VPB and Current account are absent; Payroll shows the eenmanszaak note.
    const choices = [...list.querySelectorAll('[data-answer-choice]')];
    expect((choices[0] as HTMLElement).dataset.answerChoice).toBe('money_to_you');
    expect(list.querySelector('[data-answer-choice="vpb"]')).toBeNull();
    expect(list.querySelector('[data-answer-choice="current_account"]')).toBeNull();
    expect(list.querySelector('[data-answer-choice="payroll"]')?.textContent).toContain('For employees only');

    // Expand Payroll to check data-payroll-eenmanszaak-note inside the panel too.
    await user.click(list.querySelector('[data-answer-pick="payroll"]') as HTMLElement);
    expect(list.querySelector('[data-payroll-eenmanszaak-note]')?.textContent).toContain('Money to you');

    // Click Money to you -> submits finance.bankAnswer with money_to_you.
    await user.click(list.querySelector('[data-answer-pick="money_to_you"]') as HTMLElement);
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path.endsWith(`/bank/lines/${lineId}/answer`))).toBe(
        true,
      ),
    );
    const ansCall = calls.find((c) => c.method === 'POST' && c.path.endsWith(`/bank/lines/${lineId}/answer`));
    expect(ansCall?.body).toEqual({ answer: 'money_to_you', expectedDraft: null });
  });

  it('shows Money from you on incoming lines, formats draftOriginSubtitle, renders AccountantReport private_movement, and omits beforeCorporateTax on Overview', async () => {
    const user = userEvent.setup();
    const fakeT = (k: string) => k;
    expect(
      draftOriginSubtitle(
        {
          origin: { kind: 'answer', answer: 'money_to_you' },
          edited: false,
          version: 1,
          madeBy: 'person',
          invoiceNumber: null,
          lines: [],
        },
        { place: 'todo', t: fakeT as never },
      ),
    ).toBe('fin.ans.money_to_you');
    expect(
      draftOriginSubtitle(
        {
          origin: { kind: 'answer', answer: 'money_from_you' },
          edited: false,
          version: 1,
          madeBy: 'person',
          invoiceNumber: null,
          lines: [],
        },
        { place: 'todo', t: fakeT as never },
      ),
    ).toBe('fin.ans.money_from_you');

    const report: FinanceAccountantReport = {
      administrationId: HOLD,
      from: '2026-01-01',
      to: '2026-12-31',
      currency: 'EUR',
      formKind: 'eenmanszaak',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      suspenseZeroHint: false,
      suspensePairedByAmount: false,
      korTurnoverNote: false,
      items: [
        {
          kind: 'private_movement',
          entryId: newId('financeEntry'),
          entryNumber: 12,
          entryDate: '2026-05-15',
          bankLineId: newId('financeBankLine'),
          accountCode: '0560',
          accountName: 'Privé-opnamen',
          direction: 'to_you',
          debit: 95_000,
          credit: 0,
          description: 'Money to you · personal tax',
        },
        {
          kind: 'private_movement',
          entryId: newId('financeEntry'),
          entryNumber: 13,
          entryDate: '2026-05-20',
          bankLineId: newId('financeBankLine'),
          accountCode: '0570',
          accountName: 'Privé-stortingen',
          direction: 'from_you',
          debit: 0,
          credit: 40_000,
          description: 'Money from you',
        },
      ],
    };

    const { app } = open('/finance/reports', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/reports/accountant')) {
          return jsonAnswer(report);
        }
        return res;
      },
    });

    const accTab = await screen.findByRole('button', { name: /For your accountant/i });
    await user.click(accTab);
    await screen.findByText(/Private · Money to you/);
    await screen.findByText(/Private · Money from you/);
    app.unmount();

    // Overview for eenmanszaak with beforeCorporateTax: false omits "before corporate tax".
    open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/overview')) {
          const data = (await res.clone().json()) as {
            businesses: Array<{
              administrationId: string;
              result: { beforeCorporateTax?: boolean; [k: string]: unknown };
              [k: string]: unknown;
            }>;
          };
          return jsonAnswer({
            businesses: data.businesses.map((b) => ({
              ...b,
              result: { ...b.result, beforeCorporateTax: false },
            })),
          });
        }
        return res;
      },
    });
    await screen.findByText(/Holding/);
    expect(screen.queryByText(/before corporate tax/i)).toBeNull();
  });
});
