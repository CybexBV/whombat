/**
 * Whombat Finance dated VAT scheme (KOR and wholly exempt) web tests:
 * - BusinessForm dated VAT scheme periods editor: gated at `FINANCE_VAT_SCHEME_MINOR`, edits end dates, adds new
 *   periods, refuses overlapping dates inline, syncs `vatFiling`, and sends `vatSchemes` on save.
 * - Overview VAT tile replaces due date with KOR/exempt period note at `FINANCE_VAT_SCHEME_MINOR` (including incidental
 *   return notice when VAT is owed, and €20,000 KOR limit note).
 * - Reports → VAT & Profit & Loss read dated `vatScheme` (earlier standard period keeps due date and hides KOR warning;
 *   KOR period hides due date and shows gross/incidental/€10,000/€20,000 note; a changed period shows its note).
 * - A first KOR or exempt answer asks the day it counts from (the books' first day unless the owner names one), the
 *   filing buttons and the period editor never disagree, and no period starts or ends after today.
 * - `lookWords` and `model.ts` reverse-charge editing with `noInputVat: true` (adds/updates/removes cost VAT + due).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAccount, FinanceAdministration, FinanceTodoStrip, ProposalLine } from '@whombat/core';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { lookReasonText, readyNoteText } from './lookWords';
import { chooseVatLines, draftRows, rowsWithAmount, rowsWithVat, vatDueOf } from './model';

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
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const minor = options.protocolMinor ?? FINANCE_VAT_SCHEME_MINOR;
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, options.answer);
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls };
}

describe('Settings BusinessForm dated VAT scheme periods', () => {
  it('hides the dated VAT scheme editor below FINANCE_VAT_SCHEME_MINOR', async () => {
    open(`/settings?tab=finance&admin=${HOLD}`, { protocolMinor: FINANCE_VAT_SCHEME_MINOR - 1 });
    await waitFor(() => expect(document.querySelector('[data-business-vat-filing]')).toBeTruthy());
    expect(document.querySelector('[data-business-vat-schemes]')).toBeNull();
  });

  it('edits end date, refuses overlaps, adds KOR period, syncs vatFiling, and saves vatSchemes', async () => {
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
              vatFiling: 'returns',
              vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
            },
          });
        }
        return res;
      },
    });

    const section = await waitFor(() => {
      const el = document.querySelector('[data-business-vat-schemes]') as HTMLElement | null;
      if (!el) throw new Error('vat schemes field not rendered');
      return el;
    });
    expect(section.querySelector('[data-vat-scheme-row="0"]')?.getAttribute('data-vat-scheme')).toBe(
      'standard',
    );

    // Trying to add a second period while the first is ongoing triggers overlap error inline.
    await user.click(section.querySelector('[data-vat-scheme-add]') as HTMLElement);
    const addBox = section.querySelector('[data-vat-scheme-editor="new"]') as HTMLElement;
    await user.type(within(addBox).getByLabelText('Starts on'), '2026-04-01');
    await user.click(addBox.querySelector('[data-vat-scheme-commit]') as HTMLElement);
    expect(section.querySelector('[data-vat-scheme-error="overlap"]')).toBeTruthy();
    await user.click(within(addBox).getByRole('button', { name: 'Cancel' }));

    // Edit first period to end on 2026-03-31, then add KOR starting 2026-04-01.
    await user.click(section.querySelector('[data-vat-scheme-edit="0"]') as HTMLElement);
    const editBox = section.querySelector('[data-vat-scheme-editor="0"]') as HTMLElement;
    await user.type(within(editBox).getByLabelText('Ends on (optional)'), '2026-03-31');
    await user.click(editBox.querySelector('[data-vat-scheme-commit]') as HTMLElement);

    await user.click(section.querySelector('[data-vat-scheme-add]') as HTMLElement);
    const addBox2 = section.querySelector('[data-vat-scheme-editor="new"]') as HTMLElement;
    await user.selectOptions(within(addBox2).getByLabelText('VAT scheme'), 'kor');
    await user.type(within(addBox2).getByLabelText('Starts on'), '2026-04-01');
    await user.click(addBox2.querySelector('[data-vat-scheme-commit]') as HTMLElement);

    // Both rows render, vatFiling synced to KOR, and the updated KOR note (not release B warning) shows.
    expect(section.querySelectorAll('[data-vat-scheme-row]').length).toBe(2);
    expect(document.querySelector('[data-vat-filing="kor"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-biz-kor-warn]')?.textContent).toContain('€20,000');

    // Saving sends dated `vatSchemes` and synced `vatFiling` without asking redundant leave timing.
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.path.includes(`/administrations/${HOLD}`))).toBe(
        true,
      ),
    );
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.includes(`/administrations/${HOLD}`));
    expect(patch?.body).toMatchObject({
      changes: {
        vatFiling: 'kor',
        vatSchemes: [
          { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
          { startsOn: '2026-04-01', endsOn: null, scheme: 'kor' },
        ],
      },
    });
  });
});

/** HOLD's details as the box gives them, with `patch` over them. */
function withHold(patch: Partial<FinanceAdministration>) {
  return async (call: RecordedCall, res: Response) => {
    if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}`)) {
      const data = (await res.clone().json()) as {
        administration: FinanceAdministration;
        changes: unknown[];
      };
      return jsonAnswer({ ...data, administration: { ...data.administration, ...patch } });
    }
    if (call.method === 'GET' && call.path.endsWith('/administrations')) {
      const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
      return jsonAnswer({
        administrations: data.administrations.map((a) => (a.id === HOLD ? { ...a, ...patch } : a)),
      });
    }
    return res;
  };
}

const patchOf = (calls: RecordedCall[]) =>
  calls.find((c) => c.method === 'PATCH' && c.path.includes(`/administrations/${HOLD}`));

describe('Settings and the strip: from which day a VAT scheme counts', () => {
  it('dates a first KOR answer in Settings from the books’ first day unless a day is named', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: withHold({ startDate: '2026-01-01', formKind: 'bv', vatFiling: null, vatSchemes: [] }),
    });
    await waitFor(() => expect(document.querySelector('[data-vat-filing="kor"]')).toBeTruthy());
    await user.click(document.querySelector('[data-vat-filing="kor"]') as HTMLElement);
    expect(document.querySelector('[data-vat-first-timing]')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchOf(calls)).toBeTruthy());
    expect(patchOf(calls)?.body).toMatchObject({
      changes: { vatFiling: 'kor' },
      effectiveFrom: '2026-01-01',
    });
  });

  it('asks on the strip from which day a first KOR answer counts', async () => {
    const user = userEvent.setup();
    const strip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Holding',
      needsForm: true,
      vatHeldCount: 0,
      missingRoles: [],
      rolesReady: true,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: null,
    };
    const admin = withHold({ startDate: '2026-01-01', formKind: null, vatFiling: null, vatSchemes: [] });
    const { calls } = open('/finance/todo', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          return jsonAnswer({
            counts: { ready: 0, choice: 0, look: 0, reading: 0 },
            items: [],
            strips: [strip],
            nextCursor: null,
          });
        }
        return admin(call, res);
      },
    });
    const stripEl = await waitFor(() => {
      const el = document.querySelector(`[data-finance-strip="${HOLD}"]`) as HTMLElement | null;
      if (!el) throw new Error('strip not rendered');
      return el;
    });
    await user.click(stripEl.querySelector('[data-strip-form="eenmanszaak"]') as HTMLElement);
    await user.click(stripEl.querySelector('[data-strip-vat="kor"]') as HTMLElement);
    expect(stripEl.querySelector('[data-strip-vat-from-start]')?.getAttribute('aria-pressed')).toBe('true');
    await user.click(stripEl.querySelector('[data-strip-confirm]') as HTMLElement);
    await waitFor(() => expect(patchOf(calls)).toBeTruthy());
    expect(patchOf(calls)?.body).toMatchObject({
      changes: { formKind: 'eenmanszaak', vatFiling: 'kor' },
      effectiveFrom: '2026-01-01',
    });
  });

  it('drops unsaved period edits when a VAT answer is picked, so the save never disagrees with itself', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: withHold({
        startDate: '2026-01-01',
        vatFiling: 'returns',
        vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
      }),
    });
    const section = await waitFor(() => {
      const el = document.querySelector('[data-business-vat-schemes]') as HTMLElement | null;
      if (!el) throw new Error('vat schemes field not rendered');
      return el;
    });
    await user.click(section.querySelector('[data-vat-scheme-edit="0"]') as HTMLElement);
    const editBox = section.querySelector('[data-vat-scheme-editor="0"]') as HTMLElement;
    await user.selectOptions(within(editBox).getByLabelText('VAT scheme'), 'kor');
    await user.click(editBox.querySelector('[data-vat-scheme-commit]') as HTMLElement);
    expect(document.querySelector('[data-vat-filing="kor"]')?.getAttribute('aria-pressed')).toBe('true');

    await user.click(document.querySelector('[data-vat-filing="mixed"]') as HTMLElement);
    expect(section.querySelector('[data-vat-scheme-row="0"]')?.getAttribute('data-vat-scheme')).toBe(
      'standard',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchOf(calls)).toBeTruthy());
    const body = patchOf(calls)?.body as { changes: Record<string, unknown> };
    expect(body.changes).toMatchObject({ vatFiling: 'mixed' });
    expect(body.changes.vatSchemes).toBeUndefined();
  });

  it('refuses a period that ends on or after today', async () => {
    const user = userEvent.setup();
    open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: withHold({
        startDate: '2026-01-01',
        vatFiling: 'returns',
        vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
      }),
    });
    const section = await waitFor(() => {
      const el = document.querySelector('[data-business-vat-schemes]') as HTMLElement | null;
      if (!el) throw new Error('vat schemes field not rendered');
      return el;
    });
    // MOCK_NOW is 2026-09-23: a period ending on 30 September changes the scheme after today.
    await user.click(section.querySelector('[data-vat-scheme-edit="0"]') as HTMLElement);
    const editBox = section.querySelector('[data-vat-scheme-editor="0"]') as HTMLElement;
    await user.type(within(editBox).getByLabelText('Ends on (optional)'), '2026-09-30');
    await user.click(editBox.querySelector('[data-vat-scheme-commit]') as HTMLElement);
    expect(section.querySelector('[data-vat-scheme-error="future"]')).toBeTruthy();
  });
});

describe('Overview and Reports dated VAT scheme display', () => {
  it('keeps the minus of VAT owed back in a KOR period and hides what belongs to a regular return', async () => {
    open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/overview')) {
          const data = (await res.clone().json()) as {
            businesses: { administrationId: string; vat: Record<string, unknown> | null }[];
          };
          return jsonAnswer({
            ...data,
            businesses: data.businesses.map((b) =>
              b.administrationId === HOLD
                ? {
                    ...b,
                    vat: {
                      period: '2026-Q3',
                      amount: -2100,
                      toReview: 0,
                      scheme: 'kor',
                      incomingWaiting: 2,
                      incomingOtherAnswers: 1,
                    },
                  }
                : b,
            ),
          });
        }
        return withHold({
          vatFiling: 'kor',
          vatCashScheme: true,
          vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
        })(call, res);
      },
    });
    const sub = await waitFor(() => {
      const el = document.querySelector('[data-overview-vat-scheme="kor"]') as HTMLElement | null;
      if (!el) throw new Error('kor overview tile not rendered');
      return el;
    });
    const tile = sub.closest('[data-finance-tile="vat"]') as HTMLElement;
    expect(tile.textContent).toMatch(/[−-]/);
    expect(sub.textContent).toContain(EN_FINANCE['fin.fig.vatKorIncidental']);
    expect(sub.textContent).not.toContain(EN_FINANCE['fin.fig.vatCashNote']);
    expect(tile.querySelector('[data-vat-incoming-waiting]')).toBeNull();
    expect(tile.querySelector('[data-vat-incoming-other]')).toBeNull();
  });

  it('replaces VAT due date with KOR/exempt note on Overview and shows incidental return wording when VAT is owed', async () => {
    open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD
                ? {
                    ...a,
                    vatFiling: 'kor',
                    vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
                  }
                : {
                    ...a,
                    vatFiling: 'exempt',
                    vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'exempt' }],
                  },
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/overview')) {
          const data = (await res.clone().json()) as {
            businesses: { administrationId: string; vat: Record<string, unknown> | null }[];
          };
          return jsonAnswer({
            ...data,
            businesses: data.businesses.map((b) =>
              b.administrationId === HOLD
                ? { ...b, vat: { period: '2026-Q4', amount: 2100, toReview: 0, scheme: 'kor' } }
                : { ...b, vat: { period: '2026-Q4', amount: 0, toReview: 0, scheme: 'exempt' } },
            ),
          });
        }
        return res;
      },
    });

    const korSub = await waitFor(() => {
      const el = document.querySelector('[data-overview-vat-scheme="kor"]') as HTMLElement | null;
      if (!el) throw new Error('kor overview tile not rendered');
      return el;
    });
    expect(korSub.textContent).toContain('incidental');
    expect(document.querySelector('[data-overview-vat-note="kor"]')?.textContent).toContain('€20,000');

    const exemptSub = document.querySelector('[data-overview-vat-scheme="exempt"]') as HTMLElement | null;
    expect(exemptSub).toBeTruthy();
    expect(exemptSub?.textContent).toContain('no regular VAT return');
  });

  it('keeps due date on an earlier standard quarter of a now-KOR business, and shows KOR note on a KOR quarter', async () => {
    const schemes = [
      { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' as const },
      { startsOn: '2026-04-01', endsOn: null, scheme: 'kor' as const },
    ];
    const intercept = async (call: RecordedCall, res: Response) => {
      if (call.method === 'GET' && call.path.endsWith('/administrations')) {
        const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
        return jsonAnswer({
          administrations: data.administrations.map((a) =>
            a.id === HOLD ? { ...a, vatFiling: 'kor', vatSchemes: schemes } : a,
          ),
        });
      }
      if (call.method === 'GET' && call.path.endsWith('/reports/vat')) {
        const data = (await res.clone().json()) as { period: string };
        return jsonAnswer({
          ...data,
          vatScheme: data.period === '2026-Q1' ? 'standard' : 'kor',
        });
      }
      return res;
    };

    // Earlier standard period (2026-Q1) still has its due date and NO KOR banner.
    const { app } = open(`/finance/reports?report=vat&admin=${HOLD}&period=2026-Q1`, { answer: intercept });
    await waitFor(() => expect(document.querySelector('[data-vat-due="2026-04-30"]')).toBeTruthy());
    expect(document.querySelector('[data-vat-no-returns-note]')).toBeNull();
    app.unmount();

    // KOR period (2026-Q2) hides the due date and explains gross drafting, incidental returns, €10,000 EU goods & €20,000 KOR limit.
    open(`/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`, { answer: intercept });
    const note = await waitFor(() => {
      const el = document.querySelector('[data-vat-no-returns-note="kor"]') as HTMLElement | null;
      if (!el) throw new Error('vat kor note not rendered');
      return el;
    });
    expect(document.querySelector('[data-vat-due]')).toBeNull();
    expect(note.textContent).toContain('€10,000');
    expect(note.textContent).toContain('€20,000');
  });

  it('hides Profit & Loss KOR warning for an earlier standard period of a now-KOR business', async () => {
    // MOCK_NOW is 2026-09-23, so HOLD's seeded entries sit in August 2026 (2026-08).
    open(`/finance/reports?report=profit_loss&admin=${HOLD}&from=2026-07-01&to=2026-08-31`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            administrations: data.administrations.map((a) =>
              a.id === HOLD
                ? {
                    ...a,
                    vatFiling: 'kor',
                    vatSchemes: [
                      { startsOn: '2026-01-01', endsOn: '2026-08-31', scheme: 'standard' },
                      { startsOn: '2026-09-01', endsOn: null, scheme: 'kor' },
                    ],
                  }
                : a,
            ),
          });
        }
        return res;
      },
    });
    await waitFor(() => expect(document.querySelector('[data-profit-loss]')).toBeTruthy());
    expect(document.querySelector('[data-pl-no-returns-note]')).toBeNull();
  });
});

describe('VAT scheme pure helpers: lookWords, vatDueOf, and noInputVat draft editing', () => {
  const t = (key: string) => {
    const val = (EN_FINANCE as Record<string, unknown>)[key];
    return typeof val === 'string' ? val : key;
  };

  it('renders plain copy for all new look reasons and incidental_vat_return ready note', () => {
    expect(lookReasonText({ code: 'vat_sale_in_no_returns', vatScheme: 'kor' }, t)).toContain('KOR');
    expect(lookReasonText({ code: 'vat_sale_in_no_returns', vatScheme: 'exempt' }, t)).toContain('exempt');
    expect(lookReasonText({ code: 'vat_eu_goods_threshold', vatScheme: 'kor' }, t)).toContain('€10,000');
    expect(lookReasonText({ code: 'vat_gross_in_returns' }, t)).toBe(
      EN_FINANCE['fin.look.vat_gross_in_returns'],
    );
    expect(
      lookReasonText({ code: 'vat_credit_note_scheme', vatScheme: 'kor', why: 'booked_with_vat' }, t),
    ).toContain('split VAT');
    expect(
      lookReasonText({ code: 'vat_credit_note_scheme', vatScheme: 'kor', why: 'unknown_invoice' }, t),
    ).toContain('credit note');
    expect(
      readyNoteText({ code: 'incidental_vat_return', vatScheme: 'kor', kind: 'reverse_charge' }, t),
    ).toContain('incidental');
  });

  it('computes vatDueOf from periodScheme when present', () => {
    expect(vatDueOf('2026-Q1', 'quarter', 'kor', 'standard')).toBe('2026-04-30');
    expect(vatDueOf('2026-Q2', 'quarter', 'kor', 'kor')).toBeNull();
    expect(vatDueOf('2026-Q2', 'quarter', 'returns', 'exempt')).toBeNull();
    expect(vatDueOf('2026-Q1', 'quarter', 'unity', 'standard')).toBeNull();
  });

  it('adds, recalculates, and removes non-deductible VAT cost + VAT due rows when editing reverse charge with noInputVat', () => {
    const accounts: FinanceAccount[] = [
      {
        id: 'a1',
        administrationId: HOLD,
        code: '4400',
        name: 'Software',
        type: 'expense',
        rgsCode: null,
        defaultVatCode: null,
        role: null,
        activeFrom: null,
        activeUntil: null,
      },
      {
        id: 'a2',
        administrationId: HOLD,
        code: '1530',
        name: 'VAT reverse charge',
        type: 'liability',
        rgsCode: null,
        defaultVatCode: null,
        role: 'vat_reverse_charge',
        activeFrom: null,
        activeUntil: null,
      },
      {
        id: 'a3',
        administrationId: HOLD,
        code: '1600',
        name: 'Payables',
        type: 'liability',
        rgsCode: null,
        defaultVatCode: null,
        role: 'payables',
        activeFrom: null,
        activeUntil: null,
      },
    ];
    const baseLines: ProposalLine[] = [
      {
        accountCode: '4400',
        debit: 10_000,
        credit: 0,
        description: 'Cloud',
        vatCode: 'review',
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
      {
        accountCode: '1600',
        debit: 0,
        credit: 10_000,
        description: 'Payables',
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
    ];

    // chooseVatLines with noInputVat works even with NO vat_receivable account in chart!
    const chosen = chooseVatLines(baseLines, 0, 'eu_services', accounts, '21', true);
    expect(chosen.ok).toBe(true);
    if (chosen.ok) {
      expect(chosen.lines).toHaveLength(4);
      expect(chosen.lines[1]).toMatchObject({ accountCode: '4400', debit: 2100, vatCode: 'none' });
      expect(chosen.lines[2]).toMatchObject({ accountCode: '1530', credit: 2100, vatCode: 'eu_services' });
    }

    // rowsWithVat -> rowsWithAmount -> rowsWithVat('none') cleanly adds, updates, and removes both companion rows.
    const rows = draftRows(baseLines, null, 'en-GB');
    const rc = rowsWithVat(rows, 1, 'eu_services', accounts, 'en-GB', 2, true);
    expect(rc).toHaveLength(4);
    expect(rc[1]).toMatchObject({ account: '4400', debit: '21.00', vatCode: 'none' });
    expect(rc[2]).toMatchObject({ account: '1530', credit: '21.00', vatCode: 'eu_services' });

    const resized = rowsWithAmount(rc, 1, { debit: '200.00' }, accounts, 'en-GB', 2, true);
    expect(resized).toHaveLength(4);
    expect(resized[1]?.debit).toBe('42.00');
    expect(resized[2]?.credit).toBe('42.00');

    const cleared = rowsWithVat(resized, 1, 'none', accounts, 'en-GB', 2, true);
    expect(cleared).toHaveLength(2);
  });
});
