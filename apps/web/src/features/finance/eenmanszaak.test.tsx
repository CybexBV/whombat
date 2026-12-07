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
import { screen, waitFor, within } from '@testing-library/react';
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
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { draftOriginSubtitle } from './lookWords';

pinMockDate();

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
    const user = userEvent.setup({ delay: null });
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

    // Both eenmanszaak notes appear on the strip, with no role dropdowns for the owner.
    expect(stripEl.querySelector('[data-strip-private-note]')).not.toBeNull();
    expect(stripEl.querySelector('[data-strip-balance0700]')?.textContent).toContain('0700');
    expect(stripEl.querySelectorAll('select')).toHaveLength(0);

    const saveBtn = stripEl.querySelector<HTMLButtonElement>('[data-strip-roles-save]');
    if (!saveBtn) throw new Error('missing save button');
    await waitFor(() => expect(saveBtn.disabled).toBe(false));
    await user.click(saveBtn);

    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(1),
    );
    const put = calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`));
    expect(put?.body).toMatchObject({
      accounts: [
        { code: '0560', type: 'equity', role: 'private_withdrawals' },
        { code: '0570', type: 'equity', role: 'private_deposits' },
      ],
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

  it('reserves generated add_new codes across rows when 0560–0570 are all taken', async () => {
    const user = userEvent.setup({ delay: null });
    const rolesStrip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Studio Full Equity',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['private_withdrawals', 'private_deposits'],
      rolesReady: true,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: 0,
    };
    let chartVersion = 12;
    const occupied: FinanceAccount[] = Array.from({ length: 11 }, (_, idx) => ({
      id: newId('financeAccount'),
      administrationId: HOLD,
      code: String(560 + idx).padStart(4, '0'),
      name: `Occupied ${560 + idx}`,
      type: 'asset',
      rgsCode: null,
      defaultVatCode: null,
      role: null,
      activeFrom: null,
      activeUntil: null,
    }));
    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD
                ? { ...a, formKind: 'eenmanszaak', vatFiling: 'returns', version: chartVersion }
                : a,
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          const data = (await res.clone().json()) as { accounts: FinanceAccount[] };
          const takenCodes = new Set(occupied.map((o) => o.code));
          return jsonAnswer({
            administrationVersion: chartVersion,
            accounts: [...data.accounts.filter((a) => !takenCodes.has(a.code)), ...occupied],
            nextCursor: null,
          });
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

    const saveBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        `[data-finance-strip="${HOLD}"] [data-strip-roles-save]`,
      );
      if (!btn || btn.disabled) throw new Error('chart not loaded');
      return btn;
    });
    await user.click(saveBtn);
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(1),
    );
    const put = calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`));
    expect(put?.body).toMatchObject({
      accounts: [
        { code: '0571', type: 'equity', role: 'private_withdrawals' },
        { code: '0572', type: 'equity', role: 'private_deposits' },
      ],
    });
  });

  it('hides the private-accounts note when no private role is on the strip', async () => {
    const nonPrivateStrip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Studio Transit Only',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['transit', 'vat_settlement'],
      rolesReady: true,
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
          return jsonAnswer({ ...data, strips: [nonPrivateStrip] });
        }
        return res;
      },
    });
    const stripEl = await waitFor(() => {
      const el = document.querySelector(`[data-finance-strip="${HOLD}"]`) as HTMLElement | null;
      if (el?.dataset.stripStep !== 'roles') throw new Error('roles strip not ready');
      return el;
    });
    expect(stripEl.querySelector('[data-strip-private-note]')).toBeNull();
    expect(stripEl.querySelector('[data-strip-balance0700]')?.textContent).toContain('0700');
  });
});

describe('Eenmanszaak settings: BusinessForm, FinanceSettingsPage, and AccountsModal', () => {
  it('offers only the chosen form’s template plus empty in BusinessForm, saves the chosen chart, and gates minor 40', async () => {
    const user = userEvent.setup({ delay: null });
    const { app, calls } = open('/settings?tab=finance&admin=new', {
      protocolMinor: FINANCE_EENMANSZAAK_MINOR,
    });

    const chartSelect = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    // Before choosing Eenmanszaak (unconfirmed or B.V.), only nl_small_business and empty are offered.
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
    expect(chartSelect.value).toBe('nl_small_business');

    // Choosing B.V. never offers nl_eenmanszaak.
    const legalForm = screen.getByRole('combobox', { name: /Legal form/i });
    await user.selectOptions(legalForm, 'B.V.');
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
    expect(chartSelect.value).toBe('nl_small_business');

    // Choosing Eenmanszaak offers only nl_eenmanszaak and empty, and selects nl_eenmanszaak automatically.
    await user.selectOptions(legalForm, 'Eenmanszaak');
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_eenmanszaak', 'empty']);
    expect(chartSelect.value).toBe('nl_eenmanszaak');

    // Picking empty survives switching form and saves `chart: 'empty'`.
    await user.selectOptions(chartSelect, 'empty');
    await user.selectOptions(legalForm, 'B.V.');
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
    expect(chartSelect.value).toBe('empty');
    await user.selectOptions(legalForm, 'Eenmanszaak');
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_eenmanszaak', 'empty']);
    expect(chartSelect.value).toBe('empty');

    // Switch back to the eenmanszaak template and save -> sends formKind: 'eenmanszaak' and chart: 'nl_eenmanszaak'.
    await user.selectOptions(chartSelect, 'nl_eenmanszaak');
    await user.type(screen.getByLabelText(/Legal name/i), 'Studio Kijk');
    await user.click(document.querySelector('[data-vat-filing="returns"]') as HTMLButtonElement);
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/administrations'))).toBe(true),
    );
    const ezCreate = calls.find((c) => c.method === 'POST' && c.path.endsWith('/administrations'));
    expect(ezCreate?.body).toMatchObject({ formKind: 'eenmanszaak', chart: 'nl_eenmanszaak' });
    app.unmount();

    // At minor 40, nl_eenmanszaak stays hidden even after choosing Eenmanszaak.
    open('/settings?tab=finance&admin=new', { protocolMinor: FINANCE_ANSWERS_MINOR });
    const chartSelect40 = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    await user.selectOptions(screen.getByRole('combobox', { name: /Legal form/i }), 'Eenmanszaak');
    expect([...chartSelect40.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
  });

  it('shows private roles and applies nl_eenmanszaak in AccountsModal at minor 43, keeping odd stored 0700 role, and gates minor 40', async () => {
    const user = userEvent.setup({ delay: null });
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
        if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          const data = (await res.clone().json()) as {
            administrationVersion: number;
            accounts: FinanceAccount[];
            nextCursor: string | null;
          };
          const acc0700: FinanceAccount = {
            id: newId('financeAccount'),
            administrationId: HOLD,
            code: '0700',
            name: 'Rekening-courant directie',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: 'current_account',
            activeFrom: null,
            activeUntil: null,
          };
          return jsonAnswer({
            ...data,
            accounts: [...data.accounts.filter((a) => a.code !== '0700'), acc0700],
          });
        }
        return res;
      },
    });

    // Settings row shows the eenmanszaak template name inside For your accountant.
    await user.click(await screen.findByRole('button', { name: /For your accountant/ }));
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
    const row0700 = screen.getByText('0700').closest('tr');
    if (!row0700) throw new Error('missing 0700 row');
    await user.click(row0700);
    expect(roleSelect.value).toBe('current_account');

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
        if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          const data = (await res.clone().json()) as {
            administrationVersion: number;
            accounts: FinanceAccount[];
            nextCursor: string | null;
          };
          const acc0700: FinanceAccount = {
            id: newId('financeAccount'),
            administrationId: HOLD,
            code: '0700',
            name: 'Rekening-courant directie',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: 'current_account',
            activeFrom: null,
            activeUntil: null,
          };
          return jsonAnswer({
            ...data,
            accounts: [...data.accounts.filter((a) => a.code !== '0700'), acc0700],
          });
        }
        return res;
      },
    });
    await user.click(await screen.findByRole('button', { name: /For your accountant/ }));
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
    const user = userEvent.setup({ delay: null });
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

    const quickBtns = await screen.findAllByRole('button', { name: /Something else|What was this for/i });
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

    // Payroll button itself renders data-payroll-eenmanszaak-note for an eenmanszaak at minor 43.
    expect(list.querySelector('[data-payroll-eenmanszaak-note]')?.textContent).toContain(
      EN_FINANCE['fin.ans.money_to_you'],
    );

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

  it('renders BankAnswerModal on an incoming line and submits money_from_you, formats draftOriginSubtitle, renders AccountantReport private_movement, and shows or hides beforeCorporateTax on Overview', async () => {
    const user = userEvent.setup({ delay: null });
    const inLineId = newId('financeBankLine');
    const inBankLine: FinanceBankLine = {
      id: inLineId,
      administrationId: HOLD,
      bankAccountId: newId('financeBankAccount'),
      statementId: newId('financeStatement'),
      bookingDate: '2026-06-10',
      valueDate: '2026-06-10',
      amount: 32_500,
      currency: 'EUR',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Teruggaaf IB',
      endToEndId: null,
      status: 'new',
      proposalId: null,
      canPaysItem: true,
      canAnswer: true,
    };
    const inAnswers: FinanceBankAnswers = {
      bankLineId: inLineId,
      administrationId: HOLD,
      administrationName: 'Studio Eenmanszaak',
      currency: 'EUR',
      amount: 32_500,
      bookingDate: '2026-06-10',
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
          answer: 'money_from_you',
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '0570',
          accountName: 'Privé-stortingen',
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
    const inTodoItem: FinanceTodoItem = {
      key: `b:${inLineId}`,
      group: 'choice',
      kind: 'bank_line',
      administrationId: HOLD,
      date: '2026-06-10',
      question: null,
      dossier: null,
      bankLine: inBankLine,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
      draftAccount: null,
    };
    const { app: inApp, calls: inCalls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          return jsonAnswer({
            items: [inTodoItem],
            nextCursor: null,
            counts: { ready: 0, choice: 1, look: 0, reading: 0 },
            strips: [],
          });
        }
        if (call.method === 'GET' && call.path.endsWith(`/bank/lines/${inLineId}/answers`)) {
          return jsonAnswer(inAnswers);
        }
        if (call.method === 'POST' && call.path.endsWith(`/bank/lines/${inLineId}/answer`)) {
          return jsonAnswer({
            line: { ...inBankLine, status: 'proposed' },
            proposal: { id: newId('financeProposal') },
          });
        }
        return res;
      },
    });
    const inQuickBtns = await screen.findAllByRole('button', { name: /Something else|What was this for/i });
    const inQuickBtn = inQuickBtns[0];
    if (!inQuickBtn) throw new Error('incoming quick answer button not found');
    await user.click(inQuickBtn);
    const inList = await waitFor(() => {
      const el = document.querySelector('[data-answer-list]') as HTMLElement | null;
      if (!el?.querySelector('[data-answer-choice="money_from_you"]'))
        throw new Error('incoming modal not loaded');
      return el;
    });
    expect(
      (inList.querySelectorAll('[data-answer-choice]')[0] as HTMLElement | undefined)?.dataset.answerChoice,
    ).toBe('money_from_you');
    expect(inList.querySelector('[data-answer-choice="money_to_you"]')).toBeNull();
    await user.click(inList.querySelector('[data-answer-pick="money_from_you"]') as HTMLElement);
    await waitFor(() =>
      expect(
        inCalls.some((c) => c.method === 'POST' && c.path.endsWith(`/bank/lines/${inLineId}/answer`)),
      ).toBe(true),
    );
    const inAnsCall = inCalls.find(
      (c) => c.method === 'POST' && c.path.endsWith(`/bank/lines/${inLineId}/answer`),
    );
    expect(inAnsCall?.body).toEqual({ answer: 'money_from_you', expectedDraft: null });
    inApp.unmount();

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
    await screen.findByText(`Private · ${EN_FINANCE['fin.ans.money_to_you']}`, { exact: false });
    await screen.findByText(`Private · ${EN_FINANCE['fin.ans.money_from_you']}`, { exact: false });
    app.unmount();

    // Overview hides the corporate-tax note when beforeCorporateTax is false (eenmanszaak), once the result tile loads.
    const { app: ovFalseApp } = open('/finance', {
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
    await waitFor(() => expect(document.querySelector('[data-finance-tile="result"]')).not.toBeNull());
    expect(document.querySelector('[data-result-before-vpb]')).toBeNull();
    expect(screen.queryByText(/before corporate tax/i)).toBeNull();
    ovFalseApp.unmount();

    // Overview still shows the corporate-tax note for a BV when beforeCorporateTax is true.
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
              result: { ...b.result, beforeCorporateTax: true },
            })),
          });
        }
        return res;
      },
    });
    await waitFor(() => expect(document.querySelector('[data-finance-tile="result"]')).not.toBeNull());
    // Small-print caveats move behind the card's Why? fold so each tile stays one line.
    const whyBtn = document.querySelector<HTMLButtonElement>('[data-business-why]');
    expect(whyBtn).not.toBeNull();
    await user.click(whyBtn as HTMLButtonElement);
    expect(document.querySelector('[data-result-before-vpb]')).not.toBeNull();
    expect(screen.getAllByText(/before corporate tax/i).length).toBeGreaterThan(0);
  });

  it('words the own-account refusal apart for the picker, the approval and the To do row', async () => {
    const user = userEvent.setup({ delay: null });
    // Short phrases that tell the refusals apart: a draft must be rejected first, an answer only needs another choice.
    const tc = {
      pickerExpected: EN_FINANCE['fin.ans.own_transfer'],
      reject: 'Reject this suggestion',
      lookExpected: 'reject this suggestion',
      lookForbidden: 'Make a booking',
      fixIbanHint: 'Settings',
    };
    const pickerLineId = newId('financeBankLine');
    const readyPropId = newId('financeProposal');
    const readyLineId = newId('financeBankLine');
    const lookPropId = newId('financeProposal');
    const lookLineId = newId('financeBankLine');
    const lookFixPropId = newId('financeProposal');
    const lookFixLineId = newId('financeBankLine');
    const bankAccId = newId('financeBankAccount');
    const savingsAccId = newId('financeBankAccount');

    const pickerBankLine: FinanceBankLine = {
      id: pickerLineId,
      administrationId: HOLD,
      bankAccountId: bankAccId,
      statementId: newId('financeStatement'),
      bookingDate: '2026-05-15',
      valueDate: '2026-05-15',
      amount: -25_000,
      currency: 'EUR',
      counterpartyName: 'Spaarrekening',
      counterpartyIban: 'NL91ABNA0417164300',
      description: 'Overboeking',
      endToEndId: null,
      status: 'new',
      proposalId: null,
      canPaysItem: true,
      canAnswer: true,
    };
    const readyBankLine: FinanceBankLine = {
      ...pickerBankLine,
      id: readyLineId,
      status: 'proposed',
      proposalId: readyPropId,
      description: 'Stale private draft',
    };
    const lookBankLine: FinanceBankLine = {
      ...pickerBankLine,
      id: lookLineId,
      status: 'proposed',
      proposalId: lookPropId,
      description: 'Own account look row',
    };
    const lookFixBankLine: FinanceBankLine = {
      ...pickerBankLine,
      id: lookFixLineId,
      status: 'proposed',
      proposalId: lookFixPropId,
      description: 'Own account fix IBAN row',
    };

    const answers: FinanceBankAnswers = {
      bankLineId: pickerLineId,
      administrationId: HOLD,
      administrationName: 'Studio Eenmanszaak',
      currency: 'EUR',
      amount: -25_000,
      bookingDate: '2026-05-15',
      formKind: 'eenmanszaak',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      isTaxOffice: false,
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
      ],
    };

    const baseProposal = (
      id: string,
      bankLineId: string,
      lookReasons: NonNullable<FinanceTodoItem['proposal']>['lookReasons'],
      refuses: boolean,
    ): NonNullable<FinanceTodoItem['proposal']> => ({
      id,
      administrationId: HOLD,
      dossierId: null,
      bankLineId,
      kind: 'bank',
      entryDate: '2026-05-15',
      description: 'Money to you',
      counterpartyId: null,
      invoiceNumber: null,
      status: 'draft',
      version: 1,
      madeBy: 'person',
      edited: false,
      origin: { kind: 'answer', answer: 'money_to_you' },
      problems: [],
      lookReasons,
      readyNotes: [],
      refuses,
      lines: [
        {
          accountCode: '1100',
          debit: 0,
          credit: 25_000,
          description: 'Money to you',
          vatCode: 'none',
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: null,
          itemRef: null,
          documentId: null,
          bankLineId,
        },
        {
          accountCode: '0560',
          debit: 25_000,
          credit: 0,
          description: 'Money to you',
          vatCode: 'none',
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: null,
          itemRef: null,
          documentId: null,
          bankLineId: null,
        },
      ],
      approvedAt: null,
      entryId: null,
      createdAt: '2026-05-15T09:00:00Z',
      updatedAt: '2026-05-15T09:00:00Z',
    });

    const todoItems: FinanceTodoItem[] = [
      {
        key: `b:${pickerLineId}`,
        group: 'choice',
        kind: 'bank_line',
        administrationId: HOLD,
        date: '2026-05-15',
        question: null,
        dossier: null,
        bankLine: pickerBankLine,
        proposal: null,
        difference: null,
        checksOk: null,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        draftAccount: null,
      },
      {
        key: `p:${readyPropId}`,
        group: 'ready',
        kind: 'draft',
        administrationId: HOLD,
        date: '2026-05-15',
        question: null,
        dossier: null,
        bankLine: readyBankLine,
        proposal: baseProposal(readyPropId, readyLineId, [], false),
        difference: null,
        checksOk: true,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        draftAccount: { code: '0560', name: 'Privé-opnamen' },
      },
      {
        key: `p:${lookPropId}`,
        group: 'look',
        kind: 'draft',
        administrationId: HOLD,
        date: '2026-05-15',
        question: null,
        dossier: null,
        bankLine: lookBankLine,
        proposal: baseProposal(
          lookPropId,
          lookLineId,
          [
            {
              code: 'own_account_line',
              bankAccountId: savingsAccId,
              bankAccountName: 'Spaarrekening',
              hasStatements: true,
            },
          ],
          true,
        ),
        difference: null,
        checksOk: false,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        draftAccount: { code: '0560', name: 'Privé-opnamen' },
      },
      {
        key: `p:${lookFixPropId}`,
        group: 'look',
        kind: 'draft',
        administrationId: HOLD,
        date: '2026-05-15',
        question: null,
        dossier: null,
        bankLine: lookFixBankLine,
        proposal: baseProposal(
          lookFixPropId,
          lookFixLineId,
          [
            {
              code: 'own_account_line',
              bankAccountId: savingsAccId,
              bankAccountName: 'Spaarrekening',
              hasStatements: false,
            },
          ],
          true,
        ),
        difference: null,
        checksOk: false,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        draftAccount: { code: '0560', name: 'Privé-opnamen' },
      },
    ];

    open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const group = call.search.get('group');
          return jsonAnswer({
            items: group ? todoItems.filter((item) => item.group === group) : todoItems,
            nextCursor: null,
            counts: { ready: 1, choice: 1, look: 2, reading: 0 },
            strips: [],
          });
        }
        if (call.method === 'GET' && call.path.endsWith(`/bank/lines/${pickerLineId}/answers`)) {
          return jsonAnswer(answers);
        }
        if (call.method === 'POST' && call.path.endsWith(`/bank/lines/${pickerLineId}/answer`)) {
          return jsonAnswer(
            {
              error: {
                code: 'conflict',
                message: 'own_account_line',
                details: {
                  code: 'in_use',
                  reason: 'own_account_line',
                  bankLineId: pickerLineId,
                  bankAccountId: savingsAccId,
                  bankAccountName: 'Spaarrekening',
                  hasStatements: true,
                },
              },
            },
            409,
          );
        }
        if (call.method === 'POST' && call.path.endsWith(`/proposals/${readyPropId}/approve`)) {
          return jsonAnswer(
            {
              error: {
                code: 'conflict',
                message: 'own_account_line',
                details: {
                  code: 'draft_outdated',
                  reason: 'own_account_line',
                  bankAccountId: savingsAccId,
                  bankAccountName: 'Spaarrekening',
                  hasStatements: true,
                },
              },
            },
            409,
          );
        }
        return res;
      },
    });

    // 1. To do look rows show the draft-rejection + Own transfer wording (never "Make a booking").
    const lookRow = await waitFor(() => {
      const el = document.querySelector(`[data-todo-row="p:${lookPropId}"]`) as HTMLElement | null;
      if (!el?.textContent?.includes('Spaarrekening')) throw new Error('look row not rendered');
      return el;
    });
    expect(lookRow.textContent).toContain(tc.lookExpected);
    expect(lookRow.textContent).not.toContain(tc.lookForbidden);

    const lookFixRow = document.querySelector(`[data-todo-row="p:${lookFixPropId}"]`) as HTMLElement;
    expect(lookFixRow.textContent).toContain(tc.lookExpected);
    expect(lookFixRow.textContent).toContain(tc.fixIbanHint);
    expect(lookFixRow.textContent).not.toContain(tc.lookForbidden);

    // 2. Approval refusal on a stale draft says to reject it first.
    const readyRow = document.querySelector(`[data-todo-row="p:${readyPropId}"]`) as HTMLElement;
    await user.click(within(readyRow).getByRole('button', { name: 'Book' }));
    await waitFor(() => {
      expect(readyRow.textContent).toContain(tc.reject);
    });

    // 3. Picker refusal (no draft yet) names Own transfer without asking to reject a draft.
    const pickerRow = document.querySelector(`[data-todo-row="b:${pickerLineId}"]`) as HTMLElement;
    await user.click(within(pickerRow).getByRole('button', { name: /Something else|What was this for/i }));
    const pickBtn = await waitFor(() => {
      const el = document.querySelector('[data-answer-pick="money_to_you"]') as HTMLElement | null;
      if (!el) throw new Error('picker button not rendered');
      return el;
    });
    await user.click(pickBtn);
    const refusalEl = await waitFor(() => {
      const el = document.querySelector('[data-refusal="in_use"]') as HTMLElement | null;
      if (!el?.textContent) throw new Error('picker refusal not rendered');
      return el;
    });
    expect(refusalEl.textContent).toContain(tc.pickerExpected);
    expect(refusalEl.textContent).not.toContain(tc.reject);
  });
});
