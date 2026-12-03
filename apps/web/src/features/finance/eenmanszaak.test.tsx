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
import { invalidateFinance } from '@whombat/client/query';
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
import { fixtureAccountantReport, fixtureApplyBankAnswer } from '../../app/financeFixtureAnswers';
import { addEntry, line as fixtureLine, seedWorld } from '../../app/financeFixtureWorld';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { LOCALE_OVERRIDE_KEY } from '../../i18n/locale';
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
    expect([...wSelect.options].some((o) => o.value === 'pick:0555')).toBe(true);
    expect([...dSelect.options].some((o) => o.value === 'pick:0555')).toBe(true);

    // Once one row picks 0555 Privé, it is taken out of the other row's choices so one account can't take both roles.
    await user.selectOptions(wSelect, 'pick:0555');
    expect([...dSelect.options].some((o) => o.value === 'pick:0555')).toBe(false);
    // Changing back to add_template restores 0555 in the other row's choices.
    await user.selectOptions(wSelect, 'add_template');
    expect([...dSelect.options].some((o) => o.value === 'pick:0555')).toBe(true);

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

  it('reserves generated add_new codes across rows when 0560–0570 are all taken', async () => {
    const user = userEvent.setup();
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

    const wSelect = await waitFor(() => {
      const sel = document.querySelector(
        `[data-finance-strip="${HOLD}"] [data-strip-role="private_withdrawals"] select`,
      ) as HTMLSelectElement | null;
      if (!sel || sel.disabled) throw new Error('options not loaded');
      return sel;
    });
    const dSelect = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
    ) as HTMLSelectElement;

    const wAddNew = [...wSelect.options].find((o) => o.value.startsWith('add_new:'));
    const dAddNew = [...dSelect.options].find((o) => o.value.startsWith('add_new:'));
    expect(wAddNew?.value).toBe('add_new:0571');
    expect(dAddNew?.value).toBe('add_new:0572');

    await user.selectOptions(wSelect, 'add_new:0571');
    await user.selectOptions(dSelect, 'add_new:0572');
    await user.click(
      document.querySelector(`[data-finance-strip="${HOLD}"] [data-strip-roles-save]`) as HTMLElement,
    );
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(2),
    );
    const puts = calls.filter(
      (c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`),
    );
    expect(puts[0]?.body).toMatchObject({
      accounts: [{ code: '0571', type: 'equity', role: 'private_withdrawals' }],
    });
    expect(puts[1]?.body).toMatchObject({
      accounts: [{ code: '0572', type: 'equity', role: 'private_deposits' }],
    });
  });

  it('keeps a chosen add_new code across refresh while still free, and clears + disables Save when it is taken', async () => {
    const user = userEvent.setup();
    let missingRoles: FinanceTodoStrip['missingRoles'] = ['private_withdrawals', 'private_deposits'];
    let chartVersion = 12;
    let extraTaken: FinanceAccount[] = [];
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

    const buildAnswer = () => async (call: RecordedCall & { search: URLSearchParams }, res: Response) => {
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
        const extraCodes = new Set([...occupied, ...extraTaken].map((o) => o.code));
        return jsonAnswer({
          administrationVersion: chartVersion,
          accounts: [...data.accounts.filter((a) => !extraCodes.has(a.code)), ...occupied, ...extraTaken],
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
        return jsonAnswer({
          ...data,
          strips: [
            {
              administrationId: HOLD,
              name: 'Studio Refresh',
              needsForm: false,
              vatHeldCount: 0,
              missingRoles,
              rolesReady: true,
              bankMappedCodes: ['1100'],
              vatBlockedCodes: [],
              balance0700: 0,
            } satisfies FinanceTodoStrip,
          ],
        });
      }
      return res;
    };

    // Case 1: Withdrawals resolved on another device; chosen add_new:0572 for deposits is still free -> kept & saved.
    const { app, calls } = open('/finance/todo', { answer: buildAnswer() });
    const wSelect = await waitFor(() => {
      const sel = document.querySelector(
        `[data-finance-strip="${HOLD}"] [data-strip-role="private_withdrawals"] select`,
      ) as HTMLSelectElement | null;
      if (!sel || sel.disabled) throw new Error('options not loaded');
      return sel;
    });
    const dSelect = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
    ) as HTMLSelectElement;
    await user.selectOptions(wSelect, 'add_new:0571');
    await user.selectOptions(dSelect, 'add_new:0572');

    // Another device assigns private_withdrawals to an existing account; refresh queries.
    missingRoles = ['private_deposits'];
    chartVersion += 1;
    await invalidateFinance(app.services.queryClient);

    await waitFor(() => {
      expect(
        document.querySelector(`[data-finance-strip="${HOLD}"] [data-strip-role="private_withdrawals"]`),
      ).toBeNull();
    });
    const dSelectAfter = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
    ) as HTMLSelectElement;
    expect(dSelectAfter.value).toBe('add_new:0572');
    const saveBtn = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-roles-save]`,
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    await user.click(saveBtn);
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(1),
    );
    expect(
      calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`))?.body,
    ).toMatchObject({
      accounts: [{ code: '0572', type: 'equity', role: 'private_deposits' }],
    });
    app.unmount();

    // Case 2: Another device resolves withdrawals AND occupies 0572 -> selection clears, Save disables until re-chosen.
    missingRoles = ['private_withdrawals', 'private_deposits'];
    extraTaken = [];
    const { app: app2, calls: calls2 } = open('/finance/todo', { answer: buildAnswer() });
    const wSelect2 = await waitFor(() => {
      const sel = document.querySelector(
        `[data-finance-strip="${HOLD}"] [data-strip-role="private_withdrawals"] select`,
      ) as HTMLSelectElement | null;
      if (!sel || sel.disabled) throw new Error('options not loaded');
      return sel;
    });
    const dSelect2 = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
    ) as HTMLSelectElement;
    await user.selectOptions(wSelect2, 'add_new:0571');
    await user.selectOptions(dSelect2, 'add_new:0572');

    missingRoles = ['private_deposits'];
    extraTaken = [
      {
        id: newId('financeAccount'),
        administrationId: HOLD,
        code: '0572',
        name: 'Taken by other device',
        type: 'asset',
        rgsCode: null,
        defaultVatCode: null,
        role: null,
        activeFrom: null,
        activeUntil: null,
      },
    ];
    chartVersion += 1;
    await invalidateFinance(app2.services.queryClient);

    await waitFor(() => {
      const sel = document.querySelector(
        `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
      ) as HTMLSelectElement | null;
      if (sel?.value !== '') throw new Error('selection not cleared yet');
      return sel;
    });
    const dSelect2After = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
    ) as HTMLSelectElement;
    expect([...dSelect2After.options].some((o) => o.value === 'add_new:0571')).toBe(true);
    expect([...dSelect2After.options].some((o) => o.value === 'add_new:0572')).toBe(false);
    const saveBtn2 = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-roles-save]`,
    ) as HTMLButtonElement;
    expect(saveBtn2.disabled).toBe(true);

    await user.selectOptions(dSelect2After, 'add_new:0571');
    expect(saveBtn2.disabled).toBe(false);
    await user.click(saveBtn2);
    await waitFor(() =>
      expect(
        calls2.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(1),
    );
    expect(
      calls2.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`))?.body,
    ).toMatchObject({
      accounts: [{ code: '0571', type: 'equity', role: 'private_deposits' }],
    });
    app2.unmount();
  });

  it('keeps a cleared strip selection blank on refresh even when an exact template match becomes available', async () => {
    const user = userEvent.setup();
    let chartVersion = 20;
    let renamed0570 = false;
    let taken0572 = false;
    const baseOccupied: FinanceAccount[] = Array.from({ length: 12 }, (_, idx) => ({
      id: newId('financeAccount'),
      administrationId: HOLD,
      code: String(560 + idx).padStart(4, '0'),
      name: idx === 10 ? 'Overig eigen vermogen' : `Occupied ${560 + idx}`,
      type: idx === 10 ? 'equity' : 'asset',
      rgsCode: null,
      defaultVatCode: null,
      role: null,
      activeFrom: null,
      activeUntil: null,
    }));

    const { app, calls } = open('/finance/todo', {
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
          const custom = baseOccupied.map((a) =>
            a.code === '0570' && renamed0570 ? { ...a, name: 'Privé-stortingen' } : a,
          );
          if (taken0572) {
            custom.push({
              id: newId('financeAccount'),
              administrationId: HOLD,
              code: '0572',
              name: 'Taken by other device',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            });
          }
          const customCodes = new Set(custom.map((a) => a.code));
          return jsonAnswer({
            administrationVersion: chartVersion,
            accounts: [...data.accounts.filter((a) => !customCodes.has(a.code)), ...custom],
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
          return jsonAnswer({
            ...data,
            strips: [
              {
                administrationId: HOLD,
                name: 'Studio Exact Match Refresh',
                needsForm: false,
                vatHeldCount: 0,
                missingRoles: ['private_deposits'],
                rolesReady: true,
                bankMappedCodes: ['1100'],
                vatBlockedCodes: [],
                balance0700: 0,
              } satisfies FinanceTodoStrip,
            ],
          });
        }
        return res;
      },
    });

    const dSelect = await waitFor(() => {
      const sel = document.querySelector(
        `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
      ) as HTMLSelectElement | null;
      if (!sel || sel.disabled) throw new Error('options not loaded');
      return sel;
    });
    expect(dSelect.value).toBe('');
    await user.selectOptions(dSelect, 'add_new:0572');
    expect(dSelect.value).toBe('add_new:0572');

    // Another device creates 0572 AND renames unassigned equity 0570 to exact template match "Privé-stortingen".
    taken0572 = true;
    renamed0570 = true;
    chartVersion += 1;
    await invalidateFinance(app.services.queryClient);

    await waitFor(() => {
      const sel = document.querySelector(
        `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
      ) as HTMLSelectElement | null;
      if (!sel || [...sel.options].some((o) => o.value === 'add_new:0572'))
        throw new Error('refreshed chart not applied yet');
      return sel;
    });
    const dSelectAfter = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-role="private_deposits"] select`,
    ) as HTMLSelectElement;
    // Must stay blank (never auto-pick 0570 for the owner) and keep Save disabled until the owner picks again.
    expect(dSelectAfter.value).toBe('');
    expect([...dSelectAfter.options].some((o) => o.value === 'pick:0570')).toBe(true);
    expect([...dSelectAfter.options].some((o) => o.value === 'add_new:0573')).toBe(true);
    const saveBtn = document.querySelector(
      `[data-finance-strip="${HOLD}"] [data-strip-roles-save]`,
    ) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    // Owner explicitly picks add_new:0573 -> Save enables and submits 0573 (never 0570).
    await user.selectOptions(dSelectAfter, 'add_new:0573');
    expect(saveBtn.disabled).toBe(false);
    await user.click(saveBtn);
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`)),
      ).toHaveLength(1),
    );
    expect(
      calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`))?.body,
    ).toMatchObject({
      accounts: [{ code: '0573', type: 'equity', role: 'private_deposits' }],
    });
    app.unmount();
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
    const { app } = open('/finance/todo', {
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
    app.unmount();

    // Same for a gated strip whose waiting roles contain no private role.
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
          return jsonAnswer({ ...data, strips: [{ ...nonPrivateStrip, rolesReady: false }] });
        }
        return res;
      },
    });
    const gatedEl = await waitFor(() => {
      const el = document.querySelector(`[data-finance-strip="${HOLD}"]`) as HTMLElement | null;
      if (el?.dataset.stripStep !== 'roles' || !('stripGated' in el.dataset))
        throw new Error('gated strip not ready');
      return el;
    });
    expect(gatedEl.querySelector('[data-strip-private-note]')).toBeNull();
  });
});

describe('Eenmanszaak settings: BusinessForm, FinanceSettingsPage, and AccountsModal', () => {
  it('offers only the chosen form’s template plus empty in BusinessForm, saves the chosen chart, and gates minor 40', async () => {
    const user = userEvent.setup();
    const { app, calls } = open('/settings?tab=finance&admin=new', {
      protocolMinor: FINANCE_EENMANSZAAK_MINOR,
    });

    const chartSelect = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    // Before choosing Eenmanszaak (unconfirmed or B.V.), only nl_small_business and empty are offered.
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
    expect(chartSelect.value).toBe('nl_small_business');

    // Choosing B.V. never offers nl_eenmanszaak.
    const bvBtn = document.querySelector('[data-form-kind="bv"]') as HTMLButtonElement;
    await user.click(bvBtn);
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
    expect(chartSelect.value).toBe('nl_small_business');

    // Choosing Eenmanszaak offers only nl_eenmanszaak and empty, and selects nl_eenmanszaak automatically.
    const ezBtn = document.querySelector('[data-form-kind="eenmanszaak"]') as HTMLButtonElement;
    await user.click(ezBtn);
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_eenmanszaak', 'empty']);
    expect(chartSelect.value).toBe('nl_eenmanszaak');

    // Picking empty survives switching form and saves `chart: 'empty'`.
    await user.selectOptions(chartSelect, 'empty');
    await user.click(bvBtn);
    expect([...chartSelect.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
    expect(chartSelect.value).toBe('empty');
    await user.click(ezBtn);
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

    // Saving a new eenmanszaak with Empty chart preserves `chart: 'empty'`.
    const { app: emptyApp, calls: emptyCalls } = open('/settings?tab=finance&admin=new', {
      protocolMinor: FINANCE_EENMANSZAAK_MINOR,
    });
    const emptyChartSel = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    await user.click(document.querySelector('[data-form-kind="eenmanszaak"]') as HTMLButtonElement);
    await user.selectOptions(emptyChartSel, 'empty');
    await user.type(screen.getByLabelText(/Legal name/i), 'Studio Leeg');
    await user.click(document.querySelector('[data-vat-filing="returns"]') as HTMLButtonElement);
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() =>
      expect(emptyCalls.some((c) => c.method === 'POST' && c.path.endsWith('/administrations'))).toBe(true),
    );
    expect(
      emptyCalls.find((c) => c.method === 'POST' && c.path.endsWith('/administrations'))?.body,
    ).toMatchObject({ formKind: 'eenmanszaak', chart: 'empty' });
    emptyApp.unmount();

    // At minor 40, nl_eenmanszaak stays hidden even after choosing Eenmanszaak.
    open('/settings?tab=finance&admin=new', { protocolMinor: FINANCE_ANSWERS_MINOR });
    const chartSelect40 = (await screen.findByLabelText(/Accounts to start with/i)) as HTMLSelectElement;
    await user.click(document.querySelector('[data-form-kind="eenmanszaak"]') as HTMLButtonElement);
    expect([...chartSelect40.options].map((o) => o.value)).toEqual(['nl_small_business', 'empty']);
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

  it('stores the resolved template id on fixture administrationsCreate when chart is omitted', async () => {
    const world = createWebFixtureFetch({ finance: 'seeded' });
    const res = await world(
      new Request('http://whombat.test/api/v1/burrows/burrow-hq/finance/administrations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Fixture Eenmanszaak',
          legalName: 'Fixture Eenmanszaak',
          legalForm: 'Eenmanszaak',
          formKind: 'eenmanszaak',
          country: 'NL',
          registrationId: null,
          vatId: null,
          vatTaxNumber: null,
          tradeNames: [],
          addresses: [],
          formerNames: [],
          baseCurrency: 'EUR',
          fiscalYearStartMonth: 1,
          startDate: '2026-01-01',
          vatPeriod: 'quarter',
          vatFiling: 'returns',
          officialFiler: 'accountant',
          officialFilerNote: null,
        }),
      }),
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as { administration: FinanceAdministration };
    expect(created.administration.chartTemplate).toBe('nl_eenmanszaak');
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

    // Payroll button itself renders data-payroll-eenmanszaak-note for an eenmanszaak at minor 42.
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

  it('hides the eenmanszaak payroll note on older boxes below FINANCE_EENMANSZAAK_MINOR', async () => {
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
      description: 'Loonheffing',
      endToEndId: null,
      status: 'new',
      proposalId: null,
      canPaysItem: true,
      canAnswer: true,
    };
    const answers: FinanceBankAnswers = {
      bankLineId: lineId,
      administrationId: HOLD,
      administrationName: 'Studio Older Box',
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
          answer: 'payroll',
          available: true,
          defaultPart: 'payroll_tax',
          parts: [
            {
              part: 'payroll_tax',
              accountCode: '1760',
              accountName: 'Te betalen loonheffing',
              room: 95_000,
              roundingAllowed: true,
              canTap: true,
              disabledReason: null,
              draftRunPeriod: null,
              defaultPeriod: '2026-04',
              periods: ['2026-04'],
              matched: true,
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

    open('/finance/todo', {
      protocolMinor: FINANCE_ANSWERS_MINOR,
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
        return res;
      },
    });

    const quickBtns = await screen.findAllByRole('button', { name: /Quick answer/i });
    const firstBtn = quickBtns[0];
    if (!firstBtn) throw new Error('quick answer button not found');
    await user.click(firstBtn);
    const list = await waitFor(() => {
      const el = document.querySelector('[data-answer-list]') as HTMLElement | null;
      if (!el?.querySelector('[data-answer-choice="payroll"]')) throw new Error('modal not loaded');
      return el;
    });
    expect(list.querySelector('[data-payroll-eenmanszaak-note]')).toBeNull();
    expect(list.querySelector('[data-answer-choice="payroll"]')?.textContent).not.toContain('Money to you');
    expect(list.querySelector('[data-answer-choice="payroll"]')?.textContent).toContain(
      'What does this pay?',
    );
  });

  it('renders BankAnswerModal on an incoming line and submits money_from_you, formats draftOriginSubtitle, renders AccountantReport private_movement, and shows or hides beforeCorporateTax on Overview', async () => {
    const user = userEvent.setup();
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
    const inQuickBtns = await screen.findAllByRole('button', { name: /Quick answer/i });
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
    await screen.findByText(/Private · Money to you/);
    await screen.findByText(/Private · Money from you/);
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
    expect(document.querySelector('[data-result-before-vpb]')).not.toBeNull();
    expect(screen.getAllByText(/before corporate tax/i).length).toBeGreaterThan(0);
  });

  it('mirrors server bank-linked private direction in fixtureAccountantReport and scrubs BV current_account in fixtureApplyBankAnswer', () => {
    const world = seedWorld(Date.now(), 'seeded');
    const admin = world.admins[0];
    if (!admin) throw new Error('missing seeded admin');
    const bank = world.banks.find((b) => b.administrationId === admin.id);
    if (!bank) throw new Error('missing seeded bank');
    world.accounts.push(
      {
        id: newId('financeAccount'),
        administrationId: admin.id,
        code: '0560',
        name: 'Privé-opnamen',
        type: 'equity',
        rgsCode: null,
        defaultVatCode: null,
        role: 'private_withdrawals',
        activeFrom: null,
        activeUntil: null,
      },
      {
        id: newId('financeAccount'),
        administrationId: admin.id,
        code: '0570',
        name: 'Privé-stortingen',
        type: 'equity',
        rgsCode: null,
        defaultVatCode: null,
        role: 'private_deposits',
        activeFrom: null,
        activeUntil: null,
      },
    );

    // Split incoming sale (€120 sale, €100 to bank, €20 kept by owner on 0560 debit) -> Money to you (`to_you`),
    // and split outgoing bill (€120 bill, €100 from bank, €20 paid privately on 0570 credit) -> Money from you (`from_you`).
    const splitBankLineId = newId('financeBankLine');
    const splitOutBankLineId = newId('financeBankLine');
    world.lines.push(
      {
        id: splitBankLineId,
        administrationId: admin.id,
        bankAccountId: bank.id,
        statementId: newId('financeStatement'),
        bookingDate: '2026-05-10',
        valueDate: '2026-05-10',
        amount: 10_000,
        currency: 'EUR',
        counterpartyName: 'Klant BV',
        counterpartyIban: null,
        description: 'Split',
        endToEndId: null,
        status: 'booked',
        proposalId: null,
      },
      {
        id: splitOutBankLineId,
        administrationId: admin.id,
        bankAccountId: bank.id,
        statementId: newId('financeStatement'),
        bookingDate: '2026-05-10',
        valueDate: '2026-05-10',
        amount: -10_000,
        currency: 'EUR',
        counterpartyName: 'Leverancier BV',
        counterpartyIban: null,
        description: 'Split out',
        endToEndId: null,
        status: 'booked',
        proposalId: null,
      },
    );
    const splitEntry = addEntry(world, admin.id, '2026-05-10', 'bank', 'Split incoming', [
      { ...fixtureLine(bank.accountCode, 10_000, 'none'), bankLineId: splitBankLineId },
      fixtureLine('8000', -12_000, 'none'),
      fixtureLine('0560', 2_000, 'none'),
    ]);
    const splitOutEntry = addEntry(world, admin.id, '2026-05-10', 'bank', 'Split outgoing', [
      { ...fixtureLine(bank.accountCode, -10_000, 'none'), bankLineId: splitOutBankLineId },
      fixtureLine('4200', 12_000, 'none'),
      fixtureLine('0570', -2_000, 'none'),
    ]);

    // Memorial without a bank line touching 0560/0570 stays absent from private_movement, like the server.
    const memEntry = addEntry(
      world,
      admin.id,
      '2026-05-11',
      'memorial',
      'Close private accounts into equity',
      [fixtureLine('0560', -5_000, 'none'), fixtureLine('0570', 5_000, 'none')],
    );

    const rep = fixtureAccountantReport(world, admin.id, '2026-01-01', '2026-12-31');
    const splitPriv = rep?.items.find((i) => i.kind === 'private_movement' && i.entryId === splitEntry.id);
    expect(splitPriv).toMatchObject({
      accountCode: '0560',
      direction: 'to_you',
      debit: 2_000,
      credit: 0,
      bankLineId: splitBankLineId,
    });
    const splitOutPriv = rep?.items.find(
      (i) => i.kind === 'private_movement' && i.entryId === splitOutEntry.id,
    );
    expect(splitOutPriv).toMatchObject({
      accountCode: '0570',
      direction: 'from_you',
      debit: 0,
      credit: 2_000,
      bankLineId: splitOutBankLineId,
    });
    expect(rep?.items.filter((i) => i.kind === 'private_movement' && i.entryId === memEntry.id)).toEqual([]);

    // Fixture BV current_account answer always uses fixed BSN-safe descriptions even without an IBAN.
    if (!world.accounts.some((a) => a.administrationId === admin.id && a.role === 'current_account')) {
      world.accounts.push({
        id: newId('financeAccount'),
        administrationId: admin.id,
        code: '0700',
        name: 'Rekening-courant directie',
        type: 'liability',
        rgsCode: null,
        defaultVatCode: null,
        role: 'current_account',
        activeFrom: null,
        activeUntil: null,
      });
    }
    const caNoIbanId = newId('financeBankLine');
    world.lines.push({
      id: caNoIbanId,
      administrationId: admin.id,
      bankAccountId: bank.id,
      statementId: newId('financeStatement'),
      bookingDate: '2026-05-12',
      valueDate: '2026-05-12',
      amount: -14_000,
      currency: 'EUR',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: null,
      description: 'BSN 112233445 aanslag 9988776655',
      endToEndId: null,
      status: 'new',
      proposalId: null,
    });
    const caRes = fixtureApplyBankAnswer(world, caNoIbanId, {
      answer: 'current_account',
      expectedDraft: null,
    });
    expect(caRes.status).toBe(200);
    if (caRes.status === 200) {
      expect(caRes.data.proposal.description).toBe('Current account');
      expect(caRes.data.proposal.description).not.toContain('112233445');
    }
  });

  it('renders distinct own-account refusal copy for the picker, approval refusal, and To do row in EN and NL', async () => {
    const user = userEvent.setup();
    const cases = [
      {
        locale: 'en-GB',
        quickAnswerBtn: /Quick answer/i,
        bookBtn: 'Book',
        pickerExpected: 'Choose Own transfer or Not to book',
        pickerForbidden: 'Reject this draft',
        approveExpected: 'Reject this draft, then choose Own transfer or Not to book',
        lookExpected: 'reject this draft, then choose Own transfer or Not to book',
        lookForbidden: 'Make a booking',
        fixIbanHint: 'Settings',
      },
      {
        locale: 'nl-NL',
        quickAnswerBtn: /Snel antwoord/i,
        bookBtn: 'Boeken',
        pickerExpected: 'Kies Eigen overboeking of Niet boeken',
        pickerForbidden: 'Wijs dit concept af',
        approveExpected: 'Wijs dit concept af, en kies daarna Eigen overboeking of Niet boeken',
        lookExpected: 'wijs dit concept af, en kies daarna Eigen overboeking of Niet boeken',
        lookForbidden: 'Boeking maken',
        fixIbanHint: 'Instellingen',
      },
    ] as const;

    for (const tc of cases) {
      sessionStorage.setItem(LOCALE_OVERRIDE_KEY, tc.locale);
      try {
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

        const { app } = open('/finance/todo', {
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

        // 2. Approval refusal on a stale draft keeps "Reject this draft, then choose Own transfer or Not to book".
        const readyRow = document.querySelector(`[data-todo-row="p:${readyPropId}"]`) as HTMLElement;
        await user.click(within(readyRow).getByRole('button', { name: tc.bookBtn }));
        await waitFor(() => {
          expect(readyRow.textContent).toContain(tc.approveExpected);
        });

        // 3. Picker refusal (no draft yet) shows "Choose Own transfer or Not to book" without "Reject this draft".
        const pickerRow = document.querySelector(`[data-todo-row="b:${pickerLineId}"]`) as HTMLElement;
        await user.click(within(pickerRow).getByRole('button', { name: tc.quickAnswerBtn }));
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
        expect(refusalEl.textContent).not.toContain(tc.pickerForbidden);

        app.unmount();
      } finally {
        sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
      }
    }
  });
});
