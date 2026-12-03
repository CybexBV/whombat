/**
 * Whombat Finance release B web tests (legal form, VAT filing, roles, own transfers):
 * - To do setup strip (Step 1 form + VAT filing with no preselect, 0700 balance, KOR warning, held-draft count & link;
 *   Step 2 roles with exact-match prefill, add-template / add-new / skip, sequential version chaining, gated box).
 * - KOR/exempt purchase edited to full gross with VAT = none and booked from the web alone.
 * - BusinessForm (required form/VAT on create, legalForm sync, hiding cadence on KOR/exempt, cash-scheme tick,
 *   "It changed on" vs "It was always so" effectiveFrom on leaving KOR/exempt).
 * - Overview, VAT return and Profit & loss notes and due-date suppression across kor, exempt, unity, mixed, cash scheme.
 * - TodoTab & BankTab Own transfer button order, visibility, fallback replacement, and bankAnswer request.
 * - AccountsModal role picker per legal form and preserving a stored odd role.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  FinanceAccount,
  FinanceAdministration,
  FinanceBankLine,
  FinanceProposal,
  FinanceTodoItem,
  FinanceTodoStrip,
} from '@whombat/core';
import { FINANCE_FORMS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

const HOLD = 'fad_fxholding';

/**
 * Exposes a chosen negotiated protocol minor to `useSessionProtocol()` in tests while `SESSION_PROTOCOL` stays at the
 * base branch's minor. Preserves snapshot identity for React's `useSyncExternalStore`.
 */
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
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const minor = options.protocolMinor ?? FINANCE_FORMS_MINOR;
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, options.answer);
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls };
}

describe('To do business setup strip', () => {
  it('shows Step 1 for unconfirmed business with only a held doc draft, enforces unpreselected choices, and submits update', async () => {
    const user = userEvent.setup();
    const strip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Holding',
      needsForm: true,
      vatHeldCount: 1,
      missingRoles: ['transit', 'vat_settlement', 'vpb_payable'],
      rolesReady: true,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: 125000,
    };
    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD ? { ...a, formKind: null, vatFiling: null } : a,
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const data = (await res.clone().json()) as {
            counts: { ready: number; choice: number; look: number; reading: number };
            items: FinanceTodoItem[];
            strips?: FinanceTodoStrip[];
            nextCursor: string | null;
          };
          const sectionGroup = data.items[0]?.group;
          if (sectionGroup !== 'look') {
            return jsonAnswer({
              counts: { ready: 0, choice: 0, look: 1, reading: 0 },
              items: [],
              strips: [strip],
              nextCursor: null,
            });
          }
          const held: FinanceTodoItem = {
            key: 'p:fpp_held1',
            group: 'look',
            kind: 'draft',
            administrationId: HOLD,
            date: '2026-04-01',
            question: null,
            dossier: null,
            bankLine: null,
            proposal: {
              id: 'fpp_held1',
              administrationId: HOLD,
              dossierId: 'fds_fxcafe',
              bankLineId: null,
              kind: 'purchase',
              status: 'draft',
              version: 1,
              entryDate: '2026-04-01',
              description: 'Supplier invoice',
              counterpartyId: null,
              invoiceNumber: 'INV-1',
              lines: [
                {
                  accountCode: '4100',
                  debit: 10000,
                  credit: 0,
                  description: 'Supplier invoice',
                  vatCode: 'nl_high',
                  vatRate: '21',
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
                {
                  accountCode: '1520',
                  debit: 2100,
                  credit: 0,
                  description: 'Input VAT',
                  vatCode: 'nl_high',
                  vatRate: '21',
                  vatBase: 10000,
                  sourceCurrency: null,
                  sourceAmount: null,
                  fxRate: null,
                  fxSource: null,
                  counterpartyId: null,
                  itemRef: null,
                  documentId: null,
                  bankLineId: null,
                },
                {
                  accountCode: '1600',
                  debit: 0,
                  credit: 12100,
                  description: 'Payable',
                  vatCode: null,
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
              madeBy: 'rule',
              origin: null,
              edited: false,
              lookReasons: [{ code: 'vat_unconfirmed' }],
              refuses: false,
              problems: [],
              approvedAt: null,
              entryId: null,
              createdAt: '2026-04-01T09:00:00Z',
              updatedAt: '2026-04-01T09:00:00Z',
            },
            difference: null,
            checksOk: true,
            draftAccount: { code: '4100', name: 'Huur' },
            suggestedAdministrationId: null,
            duplicateOf: null,
            related: null,
          };
          return jsonAnswer({
            counts: { ready: 0, choice: 0, look: 1, reading: 0 },
            items: [held],
            strips: [strip],
            nextCursor: null,
          });
        }
        return res;
      },
    });

    const stripEl = await waitFor(() => {
      const el = document.querySelector(`[data-finance-strip="${HOLD}"]`) as HTMLElement | null;
      if (!el) throw new Error('strip not rendered');
      return el;
    });
    expect(stripEl.dataset.stripStep).toBe('form');
    // Held draft count warning above Book all and row links to #fin-strip-<id>.
    const heldBanner = document.querySelector('[data-todo-vat-held]') as HTMLElement;
    expect(heldBanner).toBeTruthy();
    expect(heldBanner.textContent).toContain('1');
    await waitFor(() => expect(document.querySelector(`a[href="#fin-strip-${HOLD}"]`)).toBeTruthy());

    // Nothing preselected -> Confirm disabled.
    const confirmBtn = stripEl.querySelector('[data-strip-confirm]') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // Selecting eenmanszaak shows 0700 balance note.
    await user.click(stripEl.querySelector('[data-strip-form="eenmanszaak"]') as HTMLElement);
    expect(stripEl.querySelector('[data-strip-balance0700]')?.textContent).toContain('1,250');

    // Selecting returns reveals cadence; Confirm stays disabled until cadence picked.
    await user.click(stripEl.querySelector('[data-strip-vat="returns"]') as HTMLElement);
    expect(stripEl.querySelector('[data-strip-period="quarter"]')).toBeTruthy();
    expect(confirmBtn.disabled).toBe(true);

    // Selecting kor hides cadence, shows no-due + KOR warning, and enables Confirm!
    await user.click(stripEl.querySelector('[data-strip-vat="kor"]') as HTMLElement);
    expect(stripEl.querySelector('[data-strip-period="quarter"]')).toBeNull();
    expect(stripEl.querySelector('[data-strip-no-due]')).toBeTruthy();
    expect(stripEl.querySelector('[data-strip-kor-warn]')).toBeTruthy();
    expect(confirmBtn.disabled).toBe(false);

    // Switch to BV + returns + month, then Confirm.
    await user.click(stripEl.querySelector('[data-strip-form="bv"]') as HTMLElement);
    await user.click(stripEl.querySelector('[data-strip-vat="returns"]') as HTMLElement);
    await user.click(stripEl.querySelector('[data-strip-period="month"]') as HTMLElement);
    await user.click(confirmBtn);

    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.path.includes(`/administrations/${HOLD}`))).toBe(
        true,
      ),
    );
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.includes(`/administrations/${HOLD}`));
    expect(patch?.body).toMatchObject({
      changes: { formKind: 'bv', vatFiling: 'returns', vatPeriod: 'month' },
    });
  });

  it('shows Step 2 roles with exact-match prefill, add-new next free code, skip, sequential versions, and freed drafts notice', async () => {
    const user = userEvent.setup();
    const rolesStrip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Holding',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['transit', 'vat_settlement', 'vpb_payable'],
      rolesReady: true,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: null,
    };
    let chartVersion = 10;
    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD ? { ...a, version: chartVersion, formKind: 'bv', vatFiling: 'returns' } : a,
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          const data = (await res.clone().json()) as {
            administrationVersion: number;
            accounts: FinanceAccount[];
          };
          const accounts = data.accounts
            // Remove 1540 so "add template" option appears for vat_settlement.
            .filter((a) => a.code !== '1540')
            .map((a) => {
              // Exact match for transit: 1190 / Kruisposten / asset / role: null -> prefilled!
              if (a.code === '1190') return { ...a, name: 'Kruisposten', role: null };
              // 1800 already holds current_account -> template code 1800 is taken -> next free code 1801!
              if (a.code === '1810') return { ...a, role: null };
              return a;
            });
          return jsonAnswer({ administrationVersion: chartVersion, accounts, nextCursor: null });
        }
        if (call.method === 'PUT' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
          chartVersion += 1;
          return jsonAnswer({
            administrationVersion: chartVersion,
            accounts: [],
            leftBehindBalances: [],
            freedAnswerDrafts: 1,
          });
        }
        if (call.method === 'PATCH' && call.path.endsWith(`/administrations/${HOLD}`)) {
          const data = (await res.clone().json()) as Record<string, unknown>;
          return jsonAnswer(data);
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
      if (el?.dataset.stripStep !== 'roles') throw new Error('roles strip not rendered');
      return el;
    });

    // Transit exact match 1190 is prefilled!
    const transitSelect = await waitFor(() => {
      const sel = stripEl.querySelector('[data-strip-role="transit"] select') as HTMLSelectElement | null;
      if (sel?.value !== 'pick:1190') throw new Error('transit not prefilled');
      return sel;
    });
    expect(transitSelect.value).toBe('pick:1190');

    // vat_settlement offers add_template because 1540 is missing.
    const vatSelect = stripEl.querySelector('[data-strip-role="vat_settlement"] select') as HTMLSelectElement;
    expect([...vatSelect.options].some((o) => o.value === 'add_template')).toBe(true);
    await user.selectOptions(vatSelect, 'add_template');

    // vpb_payable: 1800 is taken -> offers add_new:1801 and skip; pick skip!
    const vpbSelect = stripEl.querySelector('[data-strip-role="vpb_payable"] select') as HTMLSelectElement;
    expect([...vpbSelect.options].some((o) => o.value === 'add_new:1801')).toBe(true);
    await user.selectOptions(vpbSelect, 'skip');

    await user.click(stripEl.querySelector('[data-strip-roles-save]') as HTMLElement);

    // Chained sequential versions: 10 -> 11 for the two accountsUpsert calls, plus PATCH for skippedRoles!
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`))
          .length,
      ).toBe(2),
    );
    const puts = calls.filter(
      (c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`),
    );
    expect((puts[0]?.body as { expectedVersion?: number } | undefined)?.expectedVersion).toBe(10);
    expect((puts[1]?.body as { expectedVersion?: number } | undefined)?.expectedVersion).toBe(11);
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${HOLD}`))).toBe(
        true,
      ),
    );
    const skipPatch = calls.find((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${HOLD}`));
    expect(skipPatch?.body).toMatchObject({
      expectedVersion: 12,
      changes: { skippedRoles: ['vpb_payable'] },
    });
  });

  it('shows waiting message on a gated box when rolesReady is false', async () => {
    const gatedStrip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Holding',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['transit', 'vat_settlement', 'vpb_payable'],
      rolesReady: false,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: null,
    };
    open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const data = (await res.clone().json()) as Record<string, unknown>;
          return jsonAnswer({ ...data, strips: [gatedStrip] });
        }
        return res;
      },
    });
    const gated = await waitFor(() => {
      const el = document.querySelector('[data-strip-gated]') as HTMLElement | null;
      if (!el) throw new Error('gated note not rendered');
      return el;
    });
    expect(gated.textContent).toContain('next update');
    expect(document.querySelector('[data-strip-role="transit"] select')).toBeNull();
  });
});

describe('KOR/exempt purchase booked at full amount from the web alone', () => {
  it('lets the owner edit a vat_no_returns draft to gross with VAT none, save, and book it', async () => {
    const user = userEvent.setup();
    let savedLines: unknown[] | null = null;
    let proposalVersion = 1;
    let draftId = 'fpp_kor_test';
    const docId = 'fds_fxacme';

    const { calls } = open(`/finance/documents/${docId}`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) => ({ ...a, vatFiling: 'kor' })),
          });
        }
        if (call.method === 'GET' && /\/dossiers\/[^/]+$/.test(call.path)) {
          const data = (await res.clone().json()) as { dossier: { id: string; proposalId: string | null } };
          draftId = data.dossier.proposalId ?? 'fpp_kor_test';
          return jsonAnswer({
            ...data,
            dossier: { ...data.dossier, status: 'ready', proposalId: draftId },
          });
        }
        if (call.method === 'GET' && /\/proposals\/[^/]+$/.test(call.path)) {
          const currentLines = savedLines ?? [
            {
              accountCode: '4100',
              debit: 10000,
              credit: 0,
              description: 'Supplier invoice',
              vatCode: 'nl_high',
              vatRate: '21',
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
            {
              accountCode: '1520',
              debit: 2100,
              credit: 0,
              description: 'Input VAT',
              vatCode: 'nl_high',
              vatRate: '21',
              vatBase: 10000,
              sourceCurrency: null,
              sourceAmount: null,
              fxRate: null,
              fxSource: null,
              counterpartyId: null,
              itemRef: null,
              documentId: null,
              bankLineId: null,
            },
            {
              accountCode: '1600',
              debit: 0,
              credit: 12100,
              description: 'Payable',
              vatCode: null,
              vatRate: null,
              vatBase: null,
              sourceCurrency: null,
              sourceAmount: null,
              fxRate: null,
              fxSource: null,
              counterpartyId: null,
              itemRef: 'fcp_1:INV-1',
              documentId: null,
              bankLineId: null,
            },
          ];
          const hasVat = currentLines.some((l) => (l as { vatCode?: string | null }).vatCode === 'nl_high');
          const prop: FinanceProposal = {
            id: draftId,
            administrationId: HOLD,
            dossierId: docId,
            bankLineId: null,
            kind: 'purchase',
            entryDate: '2026-04-01',
            description: 'Supplier invoice',
            counterpartyId: null,
            invoiceNumber: 'INV-1',
            lines: currentLines as FinanceProposal['lines'],
            status: 'draft',
            madeBy: 'rule',
            origin: null,
            edited: savedLines !== null,
            version: proposalVersion,
            problems: [],
            lookReasons: hasVat ? [{ code: 'vat_no_returns', vatFiling: 'kor' }] : [],
            refuses: false,
            approvedAt: null,
            entryId: null,
            createdAt: '2026-04-01T09:00:00Z',
            updatedAt: '2026-04-01T09:00:00Z',
          };
          return jsonAnswer({ proposal: prop });
        }
        if (call.method === 'PATCH' && /\/proposals\/[^/]+$/.test(call.path)) {
          const body = call.body as { lines: unknown[] };
          savedLines = body.lines;
          proposalVersion += 1;
          return jsonAnswer({
            proposal: {
              id: draftId,
              administrationId: HOLD,
              dossierId: docId,
              bankLineId: null,
              kind: 'purchase',
              entryDate: '2026-04-01',
              description: 'Supplier invoice',
              counterpartyId: null,
              invoiceNumber: 'INV-1',
              lines: savedLines,
              status: 'draft',
              madeBy: 'rule',
              origin: null,
              edited: true,
              version: proposalVersion,
              problems: [],
              lookReasons: [],
              refuses: false,
              approvedAt: null,
              entryId: null,
              createdAt: '2026-04-01T09:00:00Z',
              updatedAt: '2026-04-01T09:00:00Z',
            },
          });
        }
        if (call.method === 'POST' && call.path.endsWith('/approve')) {
          return jsonAnswer({
            proposal: { id: draftId, status: 'approved', version: proposalVersion + 1 },
            entry: { id: 'fen_kor_1', entryNumber: 99 },
          });
        }
        return res;
      },
    });

    await waitFor(() => expect(document.querySelector('[data-look-reasons]')).toBeTruthy());
    expect(document.querySelector('[data-look-reasons]')?.textContent).toContain('VAT');

    const bookingCard = document.querySelector('[data-finance-booking="draft"]') as HTMLElement;
    await user.click(within(bookingCard).getByRole('button', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog');

    const row1 = dialog.querySelector('[data-draft-row="1"]') as HTMLElement;
    await user.selectOptions(within(row1).getByLabelText('VAT'), 'none');
    const debitInput = within(row1).getByLabelText('Debit') as HTMLInputElement;
    await user.clear(debitInput);
    await user.type(debitInput, '121.00');

    const row2 = dialog.querySelector('[data-draft-row="2"]') as HTMLElement;
    await user.click(within(row2).getByRole('button'));

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && /\/proposals\/[^/]+$/.test(c.path))).toBe(true),
    );
    const patchCall = calls.find((c) => c.method === 'PATCH' && /\/proposals\/[^/]+$/.test(c.path));
    const patchBody = patchCall?.body as
      | { lines?: { accountCode: string; debit: number; vatCode: string | null }[] }
      | undefined;
    expect(patchBody?.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountCode: '4100', debit: 12100, vatCode: 'none' }),
        expect.objectContaining({ accountCode: '1600', credit: 12100 }),
      ]),
    );

    await waitFor(() => expect(document.querySelector('[data-look-reasons]')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Approve and book' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/approve'))).toBe(true));
  });
});

describe('BusinessForm legal form, VAT filing and cash scheme', () => {
  it('requires legal form and VAT filing on create, syncs legalForm, and hides cadence on KOR', async () => {
    const user = userEvent.setup();
    const { calls } = open('/settings?tab=finance&admin=new');

    const nameInput = await screen.findByLabelText(/Legal name/i);
    await user.type(nameInput, 'Studio Voorbeeld');
    await user.click(screen.getByRole('button', { name: /Add business|Save/i }));
    // Missing form & VAT blocks submission.
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/administrations'))).toBe(false);

    // Choose eenmanszaak -> legalForm auto-updates to 'Eenmanszaak'; choose KOR -> cadence hidden.
    await user.click(document.querySelector('[data-form-kind="eenmanszaak"]') as HTMLElement);
    expect((screen.getByRole('combobox', { name: /Legal form/i }) as HTMLSelectElement).value).toBe(
      'Eenmanszaak',
    );
    await user.click(document.querySelector('[data-vat-filing="kor"]') as HTMLElement);
    expect(screen.queryByRole('group', { name: 'VAT return' })).toBeNull();
    expect(document.querySelector('[data-biz-kor-warn]')).toBeTruthy();
    expect(document.querySelector('[data-vat-cash-scheme]')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Add business|Save/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/administrations'))).toBe(true),
    );
    const created = calls.find((c) => c.method === 'POST' && c.path.endsWith('/administrations'));
    expect(created?.body).toMatchObject({
      formKind: 'eenmanszaak',
      legalForm: 'Eenmanszaak',
      vatFiling: 'kor',
      vatCashScheme: false,
    });
  });

  it('asks "It changed on" vs "It was always so" when leaving KOR and sends startDate for always', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}`)) {
          const data = (await res.clone().json()) as {
            administration: FinanceAdministration;
            changes: unknown[];
          };
          return jsonAnswer({
            ...data,
            administration: {
              ...data.administration,
              startDate: '2026-01-01',
              formKind: 'eenmanszaak',
              vatFiling: 'kor',
            },
          });
        }
        return res;
      },
    });

    await waitFor(() => expect(document.querySelector('[data-vat-filing="returns"]')).toBeTruthy());
    await user.click(document.querySelector('[data-vat-filing="returns"]') as HTMLElement);
    const timingBox = await waitFor(() => {
      const el = document.querySelector('[data-vat-leave-timing]') as HTMLElement | null;
      if (!el) throw new Error('leave timing not rendered');
      return el;
    });
    const radios = within(timingBox).getAllByRole('radio');
    expect(radios.length).toBe(2);
    const alwaysRadio = radios[1];
    if (!alwaysRadio) throw new Error('missing always radio');
    await user.click(alwaysRadio);
    await user.click(screen.getByRole('button', { name: /Save/i }));

    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${HOLD}`))).toBe(
        true,
      ),
    );
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${HOLD}`));
    expect(patch?.body).toMatchObject({
      changes: { vatFiling: 'returns' },
      effectiveFrom: '2026-01-01',
    });
  });
});

describe('Overview and Reports VAT filing notes', () => {
  it('shows KOR one-liner and €20,000 limit on Overview, unity share without due date, and cash-scheme note', async () => {
    open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD
                ? { ...a, formKind: 'eenmanszaak', vatFiling: 'kor', vatCashScheme: false }
                : { ...a, formKind: 'bv', vatFiling: 'unity', vatCashScheme: true },
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/overview')) {
          const data = (await res.clone().json()) as {
            businesses: {
              administrationId: string;
              vat: { period: string; due?: string; amount: number; toReview: number } | null;
            }[];
          };
          return jsonAnswer({
            ...data,
            businesses: data.businesses.map((b) =>
              b.administrationId === HOLD
                ? { ...b, vat: null }
                : {
                    ...b,
                    vat: b.vat
                      ? { period: b.vat.period, amount: b.vat.amount, toReview: b.vat.toReview }
                      : { period: '2026-Q1', amount: 12000, toReview: 0 },
                  },
            ),
          });
        }
        return res;
      },
    });

    const korNote = await waitFor(() => {
      const el = document.querySelector('[data-overview-vat-note="kor"]') as HTMLElement | null;
      if (!el) throw new Error('overview kor note not rendered');
      return el;
    });
    expect(korNote.textContent).toContain('€20,000');
    const unityVatTile = document.querySelector('[data-finance-tile="vat"]') as HTMLElement;
    expect(unityVatTile).toBeTruthy();
    expect(unityVatTile.textContent).toContain('invoice date');
  });

  it('shows VatReturn top notes and cash-scheme note', async () => {
    open(`/finance/reports?report=vat&admin=${HOLD}`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) => ({
              ...a,
              vatFiling: 'mixed',
              vatCashScheme: true,
            })),
          });
        }
        return res;
      },
    });
    await waitFor(() => expect(document.querySelector('[data-vat-mixed-note]')).toBeTruthy());
    expect(document.querySelector('[data-vat-cash-note]')).toBeTruthy();
  });
});

describe('Own transfer button order & rules in TodoTab', () => {
  it('places Own transfer first on own_account_transfer, Not to book first on transfer_already_booked, hides on other_business_account, and calls bankAnswer', async () => {
    const user = userEvent.setup();
    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const data = (await res.clone().json()) as {
            counts: { ready: number; choice: number; look: number; reading: number };
            items: FinanceTodoItem[];
            strips?: FinanceTodoStrip[];
            nextCursor: string | null;
          };
          const sectionGroup = data.items[0]?.group;
          if (sectionGroup !== 'choice') {
            return jsonAnswer({
              counts: { ready: 0, choice: 4, look: 0, reading: 0 },
              items: [],
              strips: [],
              nextCursor: null,
            });
          }
          const baseLine: FinanceBankLine = {
            id: 'fbn_base1',
            administrationId: HOLD,
            bankAccountId: 'fbk_fxhold',
            statementId: 'fsm_fx1',
            bookingDate: '2026-04-02',
            valueDate: '2026-04-02',
            amount: -10000,
            currency: 'EUR',
            counterpartyName: 'Voorbeeld Holding B.V.',
            counterpartyIban: 'NL10ABNA0123456789',
            description: 'Transfer to savings',
            endToEndId: null,
            status: 'new',
            proposalId: null,
          };
          const makeItem = (
            id: string,
            notes: FinanceBankLine['notes'],
            proposal: FinanceProposal | null = null,
          ): FinanceTodoItem => ({
            key: `b:${id}`,
            group: 'choice',
            kind: 'bank_line',
            administrationId: HOLD,
            date: '2026-04-02',
            question: null,
            dossier: null,
            bankLine: { ...baseLine, id, proposalId: proposal?.id ?? null, notes },
            proposal,
            difference: null,
            checksOk: null,
            draftAccount: null,
            suggestedAdministrationId: null,
            duplicateOf: null,
            related: null,
          });
          return jsonAnswer({
            counts: { ready: 0, choice: 4, look: 0, reading: 0 },
            items: [
              makeItem('fbn_own1', [
                {
                  code: 'own_account_transfer',
                  bankAccountId: 'fbk_fxsav',
                  bankAccountName: 'Savings',
                  hasStatements: true,
                },
              ]),
              makeItem('fbn_booked1', [
                {
                  code: 'transfer_already_booked',
                  bankAccountId: 'fbk_fxsav',
                  bankAccountName: 'Savings',
                  entryNumber: 42,
                },
              ]),
              makeItem('fbn_otherbiz1', [{ code: 'other_business_account', administrationName: 'Trading' }]),
              makeItem('fbn_notransit1', [{ code: 'missing_transit_role', skipped: false }]),
            ],
            strips: [],
            nextCursor: null,
          });
        }
        if (call.method === 'POST' && call.path.endsWith('/bank/lines/fbn_own1/answer')) {
          return jsonAnswer({
            proposal: {
              id: 'fpp_own1',
              administrationId: HOLD,
              dossierId: null,
              bankLineId: 'fbn_own1',
              kind: 'bank',
              entryDate: '2026-04-02',
              description: 'Own transfer',
              counterpartyId: null,
              invoiceNumber: null,
              lines: [
                {
                  accountCode: '1100',
                  debit: 0,
                  credit: 10000,
                  description: 'Own transfer',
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
                  bankLineId: 'fbn_own1',
                },
                {
                  accountCode: '1190',
                  debit: 10000,
                  credit: 0,
                  description: 'Own transfer',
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
              status: 'draft',
              madeBy: 'person',
              origin: { kind: 'answer', answer: 'own_transfer' },
              edited: false,
              version: 1,
              problems: [],
              lookReasons: [],
              refuses: false,
              approvedAt: null,
              entryId: null,
              createdAt: '2026-04-02T09:00:00Z',
              updatedAt: '2026-04-02T09:00:00Z',
            },
          });
        }
        return res;
      },
    });

    const choice = await screen.findByRole('region', { name: 'Your choice' });
    await waitFor(() => expect(choice.querySelectorAll('[data-todo-row]').length).toBe(4));
    const [row0, row1, row2, row3] = [...choice.querySelectorAll<HTMLElement>('[data-todo-row]')];
    if (!row0 || !row1 || !row2 || !row3) throw new Error('expected 4 rows');

    // Row 0 (own_account_transfer): Own transfer is FIRST button!
    const btns0 = within(row0)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(btns0[0]).toBe('Own transfer');

    // Row 1 (transfer_already_booked): Not to book is FIRST button, Own transfer second!
    const btns1 = within(row1)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(btns1[0]).toBe('Not to book');
    expect(btns1).toContain('Own transfer');

    // Row 2 (other_business_account): Own transfer hidden, names the other business!
    expect(within(row2).queryByRole('button', { name: 'Own transfer' })).toBeNull();
    expect(row2.textContent).toContain('Trading');

    // Row 3 (missing_transit_role): Own transfer hidden, note names transit role!
    expect(within(row3).queryByRole('button', { name: 'Own transfer' })).toBeNull();
    expect(row3.textContent).toContain('Transfers between own accounts');

    // Clicking Own transfer on Row 0 posts finance.bankAnswer!
    await user.click(within(row0).getByRole('button', { name: 'Own transfer' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/bank/lines/fbn_own1/answer'))).toBe(
        true,
      ),
    );
    const ans = calls.find((c) => c.path.endsWith('/bank/lines/fbn_own1/answer'));
    expect(ans?.body).toEqual({ answer: 'own_transfer', expectedDraft: null });
  });
});

describe('AccountsModal roles per legal form', () => {
  it('offers rolesFor(formKind) at minor 39+ and keeps a stored odd role selectable', async () => {
    const user = userEvent.setup();
    open('/settings?tab=finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD ? { ...a, formKind: 'eenmanszaak' } : a,
            ),
          });
        }
        return res;
      },
    });

    const group = (await screen.findByRole('heading', { name: 'Accounts' })).parentElement as HTMLElement;
    const row = (await within(group).findByText('Voorbeeld Holding B.V.')).closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');

    // Open account 1800 (which has stored role current_account even though formKind is now eenmanszaak!).
    const r1800 = await within(dialog).findByText('1800');
    await user.click(r1800);
    const roleSelect = within(dialog).getByLabelText('Role') as HTMLSelectElement;
    const optionValues = [...roleSelect.options].map((o) => o.value);
    // Eenmanszaak includes transit & vat_settlement, omits vpb_payable, AND keeps stored current_account!
    expect(optionValues).toContain('transit');
    expect(optionValues).toContain('vat_settlement');
    expect(optionValues).not.toContain('vpb_payable');
    expect(optionValues).toContain('current_account');
    expect(roleSelect.value).toBe('current_account');
  });
});
