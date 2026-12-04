/**
 * Finance items 11 & 13 web tests:
 * - `todoModel` rows for `overdue_invoice` and `deadline` (amounts, weekend pay-before note, targets, Mark done).
 * - To do `only=overdue` and `only=deadlines` filter banners, Mark done mutation, and older-minor omission.
 * - Overview next-deadline line (upcoming, weekend VAT, overdue), overdue sales link, and older-minor hiding.
 * - Settings → Finance → business Tax and filing dates: obligation order (VAT & handover first), BV applicability,
 *   verified KVK rule facts, changing who files, entering/clearing a VAT notice date and its kept note, and marking
 *   done (FIN-05).
 * - Settings offering *Add date* for the last return before KOR, and a first return period for books that start later.
 * - VAT return showing an owner-entered notice date and weekend pay-before reminder, read for its own period, and the
 *   report's picker offering the periods there were (an annual return from before a switch to quarters, a KOR
 *   business's later quarters), a period carried in from Balances checked first, and the box's day.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDeadlineReminder, FinanceOverdueInvoice, FinanceTodoItem } from '@whombat/core';
import { FINANCE_DEADLINES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { todoRow } from './todoModel';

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
  const minor = options.protocolMinor ?? FINANCE_DEADLINES_MINOR;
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

const SAMPLE_OVERDUE: FinanceOverdueInvoice = {
  administrationId: HOLD,
  itemRef: 'fcp_1:VH-2026-014',
  dossierId: null,
  counterpartyName: 'Example Studio B.V.',
  invoiceNumber: 'VH-2026-014',
  issueDate: '2026-07-05',
  dueDate: '2026-08-04',
  daysOverdue: 50,
  currency: 'EUR',
  open: 96_800,
  original: 96_800,
};

const SAMPLE_DEADLINE: FinanceDeadlineReminder = {
  administrationId: HOLD,
  kind: 'vat',
  period: '2026-Q3',
  dueDate: '2026-10-31',
  dateSource: 'standard',
  filer: 'accountant',
  weekend: true,
  payByDate: '2026-10-30',
  overdue: false,
  daysUntil: 10,
};

function todoStub(fields: Partial<FinanceTodoItem>): FinanceTodoItem {
  return {
    key: 'test:key',
    group: 'look',
    kind: 'question',
    administrationId: HOLD,
    date: '2026-09-23',
    question: null,
    dossier: null,
    bankLine: null,
    proposal: null,
    difference: null,
    checksOk: null,
    suggestedAdministrationId: null,
    duplicateOf: null,
    related: null,
    ...fields,
  };
}

describe('todoModel for overdue sales invoices and deadlines', () => {
  const ctx = {
    t: (key: string, values?: Record<string, string | number>) =>
      values ? `${key}(${JSON.stringify(values)})` : key,
    tp: (key: string, count: number, values?: Record<string, string | number>) =>
      `${key}[${count}](${JSON.stringify(values ?? {})})`,
    dayShort: (d: string) => d,
    money: (c: number, cur?: string | null) => `${cur ?? 'EUR'} ${(c / 100).toFixed(2)}`,
    period: (p: string) => p,
    admins: [
      { id: HOLD, name: 'Voorbeeld Holding', legalName: 'Voorbeeld Holding B.V.', baseCurrency: 'EUR' },
    ],
    assistant: 'Neo',
    deadlinesOn: true,
  };

  it('builds an overdue_invoice row with amount and Open items target', () => {
    const row = todoRow(
      todoStub({
        key: `overdue:${HOLD}:${SAMPLE_OVERDUE.itemRef}`,
        kind: 'overdue_invoice',
        date: SAMPLE_OVERDUE.dueDate,
        overdueInvoice: { ...SAMPLE_OVERDUE, open: 50_000, original: 96_800 },
      }),
      ctx,
    );
    expect(row.chip).toBe('invoice');
    expect(row.title).toContain('Example Studio B.V.');
    expect(row.title).toContain('VH-2026-014');
    expect(row.amount).toEqual({ cents: 50_000, currency: 'EUR' });
    expect(row.line).toContain('fin.todo.overduePart');
    expect(row.target).toEqual({ tab: 'reports', search: { admin: HOLD, report: 'open' } });
  });

  it('builds a deadline row with NO amount, weekend pay-before note, and Mark done action', () => {
    const row = todoRow(
      todoStub({
        key: `deadline:${HOLD}:vat:2026-Q3`,
        kind: 'deadline',
        date: SAMPLE_DEADLINE.dueDate,
        deadline: SAMPLE_DEADLINE,
      }),
      ctx,
    );
    expect(row.chip).toBe('deadline');
    expect(row.amount).toBeNull();
    expect(row.line).toContain('fin.todo.deadlineWeekend');
    expect(row.line).toContain('2026-10-30');
    expect(row.actions[0]).toEqual({
      kind: 'deadline_done',
      administrationId: HOLD,
      deadlineKind: 'vat',
      period: '2026-Q3',
    });
    expect(row.target).toEqual({
      tab: 'reports',
      search: { admin: HOLD, report: 'vat', period: '2026-Q3' },
    });
  });

  it('formats broken fiscal years on VPB/KVK and omits filer label on handover rows', () => {
    const brokenCtx = {
      ...ctx,
      admins: [
        {
          id: HOLD,
          name: 'Voorbeeld Holding',
          legalName: 'Voorbeeld Holding B.V.',
          baseCurrency: 'EUR',
          fiscalYearStartMonth: 7,
        },
      ],
    };
    const vpbRow = todoRow(
      todoStub({
        key: `deadline:${HOLD}:vpb:2025`,
        kind: 'deadline',
        date: '2026-11-30',
        deadline: {
          ...SAMPLE_DEADLINE,
          kind: 'vpb',
          period: '2025',
          dueDate: '2026-11-30',
          dateSource: 'notice',
          weekend: false,
          payByDate: '2026-11-30',
        },
      }),
      brokenCtx,
    );
    expect(vpbRow.title).toContain('2025/2026');

    const handoverRow = todoRow(
      todoStub({
        key: `deadline:${HOLD}:handover:2026-Q3`,
        kind: 'deadline',
        date: '2026-10-10',
        deadline: {
          ...SAMPLE_DEADLINE,
          kind: 'handover',
          period: '2026-Q3',
          dueDate: '2026-10-10',
          dateSource: 'notice',
          weekend: false,
          payByDate: '2026-10-10',
        },
      }),
      brokenCtx,
    );
    expect(handoverRow.line).not.toContain('fin.filer.');
  });
});

describe('To do filters and Mark done', () => {
  it('filters To do with only=overdue and only=deadlines and sends deadlinesSet on Mark done', async () => {
    const user = userEvent.setup();
    const overdueRow = todoStub({
      key: `overdue:${HOLD}:${SAMPLE_OVERDUE.itemRef}`,
      kind: 'overdue_invoice',
      date: SAMPLE_OVERDUE.dueDate,
      overdueInvoice: SAMPLE_OVERDUE,
    });
    const deadlineRow = todoStub({
      key: `deadline:${HOLD}:vat:2026-Q3`,
      kind: 'deadline',
      date: SAMPLE_DEADLINE.dueDate,
      deadline: SAMPLE_DEADLINE,
    });

    const { calls, urls } = open(`/finance/todo?admin=${HOLD}&only=deadlines`, {
      answer: (call, res) => {
        if (
          call.method === 'GET' &&
          call.path.endsWith('/finance/todo') &&
          call.search.get('group') === 'look'
        ) {
          const only = call.search.get('only');
          const items =
            only === 'overdue'
              ? [overdueRow]
              : only === 'deadlines'
                ? [deadlineRow]
                : [overdueRow, deadlineRow];
          return jsonAnswer({
            items,
            nextCursor: null,
            counts: { ready: 0, choice: 0, look: items.length, reading: 0 },
            strips: [],
          });
        }
        return res;
      },
    });

    await waitFor(() => expect(document.querySelector('[data-todo-only="deadlines"]')).toBeTruthy());
    expect(urls.some((u) => u.includes('only=deadlines'))).toBe(true);
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-todo-row="${deadlineRow.key}"]`);
      if (!el) throw new Error('missing deadline row');
      return el;
    });
    // Never shows an amount on a deadline row.
    expect(row.textContent).not.toContain('€');
    await user.click(within(row).getByRole('button', { name: 'Mark done' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/deadlines`))?.body,
      ).toEqual({ kind: 'vat', period: '2026-Q3', done: true }),
    );
  });

  it('omits only=overdue from finance.todo requests below FINANCE_DEADLINES_MINOR', async () => {
    const { urls } = open(`/finance/todo?admin=${HOLD}&only=overdue`, {
      protocolMinor: FINANCE_DEADLINES_MINOR - 1,
    });
    await waitFor(() => expect(urls.some((u) => u.includes('/finance/todo'))).toBe(true));
    expect(urls.some((u) => u.includes('only=overdue'))).toBe(false);
  });
});

describe('Overview deadlines and overdue sales', () => {
  it('shows next deadline line and overdue sales link at FINANCE_DEADLINES_MINOR and hides them below', async () => {
    const current = open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
          const body = (await res.json()) as { businesses: Array<Record<string, unknown>> };
          body.businesses[0] = {
            ...body.businesses[0],
            overdueSalesCount: 2,
            nextDeadline: {
              kind: 'vat',
              period: '2026-Q3',
              dueDate: '2026-10-31',
              dateSource: 'standard',
              filer: 'accountant',
              weekend: true,
              payByDate: '2026-10-30',
              overdue: false,
              daysUntil: 38,
            },
          };
          return jsonAnswer(body);
        }
        return res;
      },
    });
    const hold = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-finance-business="${HOLD}"]`);
      if (!el?.querySelector('[data-overview-deadline]')) throw new Error('not yet');
      return el;
    });
    const dlBar = hold.querySelector('[data-overview-deadline="vat"]') as HTMLElement;
    expect(dlBar.textContent).toContain('31 Oct');
    expect(dlBar.textContent?.toLowerCase()).toContain('weekend');
    const manageLink = within(dlBar).getByRole('link');
    expect(manageLink.getAttribute('href')).toBe(`/settings?tab=finance&admin=${HOLD}`);
    const overdue = hold.querySelector('[data-owed-overdue="2"]') as HTMLElement;
    expect(overdue.textContent).toContain('2');
    current.app.unmount();

    // Below FINANCE_DEADLINES_MINOR: hides the deadline line and overdue sales note.
    open('/finance', { protocolMinor: FINANCE_DEADLINES_MINOR - 1 });
    await waitFor(() => expect(document.querySelector(`[data-finance-business="${HOLD}"]`)).toBeTruthy());
    await waitFor(() =>
      expect(
        document.querySelector(`[data-finance-business="${HOLD}"]`)?.querySelectorAll('[data-finance-tile]')
          .length,
      ).toBe(4),
    );
    expect(document.querySelector('[data-overview-deadline]')).toBeNull();
    expect(document.querySelector('[data-owed-overdue]')).toBeNull();
  });

  it('shows broken fiscal year labels on VPB and omits filer on handover in Overview', async () => {
    const vpbOverview = open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/administrations')) {
          const body = (await res.json()) as { administrations: Array<Record<string, unknown>> };
          body.administrations = body.administrations.map((a) =>
            a.id === HOLD ? { ...a, fiscalYearStartMonth: 7 } : a,
          );
          return jsonAnswer(body);
        }
        if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
          const body = (await res.json()) as { businesses: Array<Record<string, unknown>> };
          body.businesses[0] = {
            ...body.businesses[0],
            nextDeadline: {
              kind: 'vpb',
              period: '2025',
              dueDate: '2026-11-30',
              dateSource: 'notice',
              filer: 'accountant',
              weekend: false,
              payByDate: '2026-11-30',
              overdue: false,
              daysUntil: 20,
            },
          };
          return jsonAnswer(body);
        }
        return res;
      },
    });
    const vpbBar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-finance-business="${HOLD}"] [data-overview-deadline="vpb"]`,
      );
      if (!el) throw new Error('not yet');
      return el;
    });
    expect(vpbBar.textContent).toContain('2025/2026');
    vpbOverview.app.unmount();

    const handoverOverview = open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
          const body = (await res.json()) as { businesses: Array<Record<string, unknown>> };
          body.businesses[0] = {
            ...body.businesses[0],
            nextDeadline: {
              kind: 'handover',
              period: '2026-Q3',
              dueDate: '2026-10-10',
              dateSource: 'notice',
              filer: 'accountant',
              weekend: false,
              payByDate: '2026-10-10',
              overdue: false,
              daysUntil: 10,
            },
          };
          return jsonAnswer(body);
        }
        return res;
      },
    });
    const handoverBar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-finance-business="${HOLD}"] [data-overview-deadline="handover"]`,
      );
      if (!el) throw new Error('not yet');
      return el;
    });
    expect(handoverBar.textContent?.toLowerCase()).toContain('10 oct');
    expect(handoverBar.textContent?.toLowerCase()).not.toMatch(/10 oct.*(accountant|whombat|someone else)/i);
    handoverOverview.app.unmount();
  });
});

describe('Settings → Finance → Business deadlines', () => {
  it('lists VAT and handover first, shows KVK rule facts, edits notice date, marks done, and changes filer', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/settings?tab=finance&admin=${HOLD}`);

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-deadlines]');
      if (!el?.querySelector('[data-deadline-kind="vat"]')) throw new Error('not loaded');
      return el;
    });

    // Obligations ordered with VAT and handover first, then IB, VPB, KVK.
    const kinds = [...card.querySelectorAll<HTMLElement>('[data-deadline-kind]')].map(
      (el) => el.dataset.deadlineKind,
    );
    expect(kinds).toEqual(['vat', 'handover', 'ib', 'vpb', 'kvk']);
    expect(card.querySelector('[data-deadline-kind="ib"]')?.getAttribute('data-applicability')).toBe(
      'not_applicable',
    );
    expect(card.querySelector('[data-deadline-kind="kvk"]')?.getAttribute('data-applicability')).toBe(
      'applies',
    );

    // Verified KVK rule carries key Dutch statutory facts.
    const kvkRule = card.querySelector('[data-deadline-rule="kvk"]')?.textContent ?? '';
    expect(kvkRule).toContain('2:210(5)');
    expect(kvkRule).toContain('31 October');
    expect(kvkRule).toContain('8 November');
    expect(kvkRule).toContain('31 July');

    // Changing per-obligation filer calls deadlineFilerSet.
    const vpbFiler = card.querySelector('[data-deadline-filer="vpb"]') as HTMLSelectElement;
    await user.selectOptions(vpbFiler, 'other');
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/deadline-filers`))
          ?.body,
      ).toEqual({ kind: 'vpb', filer: 'other' }),
    );

    // Enter a VAT notice date -> editor starts empty for a standard row, then overrides standard date.
    const editVat = card.querySelector('[data-deadline-edit="vat:2026-Q3"]') as HTMLButtonElement;
    await user.click(editVat);
    const editor = card.querySelector('[data-deadline-editor="vat"]') as HTMLElement;
    const dueInput = editor.querySelector('[data-deadline-input="dueDate"]') as HTMLInputElement;
    expect(dueInput.value).toBe('');
    // Nothing entered on a standard row: nothing to save.
    expect((editor.querySelector('[data-deadline-save]') as HTMLButtonElement).disabled).toBe(true);
    const noteInput = editor.querySelector('[data-deadline-input="note"]') as HTMLInputElement;
    await user.type(dueInput, '2026-10-20');
    await user.type(noteInput, 'Extension letter');
    await user.click(editor.querySelector('[data-deadline-save]') as HTMLButtonElement);
    await waitFor(() =>
      expect(
        calls.find(
          (c) =>
            c.method === 'PUT' &&
            c.path.endsWith(`/administrations/${HOLD}/deadlines`) &&
            (c.body as { kind?: string }).kind === 'vat',
        )?.body,
      ).toMatchObject({ kind: 'vat', period: '2026-Q3', dueDate: '2026-10-20', note: 'Extension letter' }),
    );
    await waitFor(() =>
      expect(
        card
          .querySelector('[data-deadline-row="vat:2026-Q3"] [data-deadline-source]')
          ?.getAttribute('data-deadline-source'),
      ).toBe('notice'),
    );

    // Use standard date reverts to standard while keeping the saved note.
    const clearBtn = card.querySelector('[data-deadline-clear="vat:2026-Q3"]') as HTMLButtonElement;
    await user.click(clearBtn);
    await waitFor(() =>
      expect(
        calls.filter(
          (c) =>
            c.method === 'PUT' &&
            c.path.endsWith(`/administrations/${HOLD}/deadlines`) &&
            (c.body as { dueDate?: unknown }).dueDate === null,
        )[0]?.body,
      ).toEqual({ kind: 'vat', period: '2026-Q3', dueDate: null }),
    );
    await waitFor(() =>
      expect(
        card
          .querySelector('[data-deadline-row="vat:2026-Q3"] [data-deadline-source]')
          ?.getAttribute('data-deadline-source'),
      ).toBe('standard'),
    );
    expect(card.querySelector('[data-deadline-row="vat:2026-Q3"]')?.textContent).toContain(
      'Extension letter',
    );

    // The kept note can be cleared on the standard row: the date stays empty and the standard date stays.
    await user.click(card.querySelector('[data-deadline-edit="vat:2026-Q3"]') as HTMLButtonElement);
    const again = card.querySelector('[data-deadline-editor="vat"]') as HTMLElement;
    expect((again.querySelector('[data-deadline-input="dueDate"]') as HTMLInputElement).value).toBe('');
    const save = again.querySelector('[data-deadline-save]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.clear(again.querySelector('[data-deadline-input="note"]') as HTMLInputElement);
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() =>
      expect(
        calls.filter(
          (c) =>
            c.method === 'PUT' &&
            c.path.endsWith(`/administrations/${HOLD}/deadlines`) &&
            (c.body as { note?: unknown }).note === null,
        )[0]?.body,
      ).toMatchObject({ kind: 'vat', period: '2026-Q3', dueDate: null, note: null }),
    );
    await waitFor(() =>
      expect(card.querySelector('[data-deadline-row="vat:2026-Q3"]')?.textContent).not.toContain(
        'Extension letter',
      ),
    );
    expect(
      card
        .querySelector('[data-deadline-row="vat:2026-Q3"] [data-deadline-source]')
        ?.getAttribute('data-deadline-source'),
    ).toBe('standard');

    // Mark a deadline done (shadow only: never says File).
    await user.click(card.querySelector('[data-deadline-toggle-done="vat:2026-Q3"]') as HTMLButtonElement);
    await waitFor(() =>
      expect(card.querySelector('[data-deadline-row="vat:2026-Q3"] [data-deadline-done]')).toBeTruthy(),
    );
  });

  it('hides the deadlines card below FINANCE_DEADLINES_MINOR', async () => {
    open(`/settings?tab=finance&admin=${HOLD}`, { protocolMinor: FINANCE_DEADLINES_MINOR - 1 });
    await waitFor(() => expect(screen.getByDisplayValue('Voorbeeld Holding')).toBeTruthy());
    expect(document.querySelector('[data-finance-deadlines]')).toBeNull();
  });

  it('offers only in-force VAT periods, shows Remove on inapplicable/cadence-changed rows, labels broken years, and shows read errors', async () => {
    const user = userEvent.setup();
    const { app, calls } = open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith(`/finance/administrations/${HOLD}`)) {
          const body = (await res.json()) as {
            administration: Record<string, unknown>;
            changes: unknown[];
          };
          body.administration = {
            ...body.administration,
            formKind: 'eenmanszaak',
            fiscalYearStartMonth: 7,
            vatPeriod: 'quarter',
            startDate: '2026-01-01',
          };
          // The switch to quarters is older than the newest settings saves this screen gets: only the box has it.
          body.changes = [];
          return jsonAnswer(body);
        }
        if (call.method === 'GET' && call.path.endsWith('/finance/deadlines')) {
          return jsonAnswer({
            today: '2027-03-10',
            businesses: [
              {
                administrationId: HOLD,
                obligations: [
                  { kind: 'vat', applicability: 'applies', filer: 'accountant', filerCustom: false },
                  { kind: 'handover', applicability: 'optional', filer: 'accountant', filerCustom: false },
                  { kind: 'ib', applicability: 'applies', filer: 'accountant', filerCustom: false },
                  { kind: 'vpb', applicability: 'not_applicable', filer: 'accountant', filerCustom: false },
                  { kind: 'kvk', applicability: 'not_applicable', filer: 'accountant', filerCustom: false },
                ],
                deadlines: [
                  {
                    id: 'fdl_oldvat',
                    administrationId: HOLD,
                    kind: 'vat',
                    period: '2026',
                    dueDate: '2027-03-31',
                    standardDueDate: null,
                    noticeDueDate: '2027-03-31',
                    dateSource: 'notice',
                    filer: 'accountant',
                    weekend: false,
                    payByDate: '2027-03-31',
                    note: 'Prior yearly notice',
                    doneAt: null,
                    reminded: true,
                    overdue: false,
                    daysUntil: 21,
                  },
                  {
                    id: 'fdl_oldvpb',
                    administrationId: HOLD,
                    kind: 'vpb',
                    period: '2025',
                    dueDate: null,
                    standardDueDate: null,
                    noticeDueDate: '2026-11-30',
                    dateSource: 'none',
                    filer: 'accountant',
                    weekend: false,
                    payByDate: null,
                    note: 'Saved before form fix',
                    doneAt: null,
                    reminded: false,
                    overdue: false,
                    daysUntil: null,
                  },
                ],
                vatPeriods: [
                  ...['2028-Q4', '2028-Q3', '2028-Q2', '2028-Q1', '2027-Q4', '2027-Q3', '2027-Q2', '2027-Q1'],
                  '2026',
                ],
              },
            ],
          });
        }
        return res;
      },
    });

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-deadlines]');
      if (!el?.querySelector('[data-deadline-row="vat:2026"]')) throw new Error('not loaded');
      return el;
    });

    // Prior-cadence stored VAT notice row shows Remove (not Use standard date).
    const oldVatRemove = card.querySelector('[data-deadline-clear="vat:2026"]') as HTMLButtonElement;
    expect(oldVatRemove.textContent).toBe('Remove');

    // Stored row under not_applicable VPB shows broken fiscal year 2025/2026 and Remove (no Add button).
    const vpbSection = card.querySelector('[data-deadline-kind="vpb"]') as HTMLElement;
    expect(vpbSection.textContent).toContain('2025/2026');
    expect(vpbSection.querySelector('[data-deadline-add="vpb"]')).toBeNull();
    const removeVpb = vpbSection.querySelector('[data-deadline-clear="vpb:2025"]') as HTMLButtonElement;
    await user.click(removeVpb);
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/deadlines`))?.body,
      ).toEqual({ kind: 'vpb', period: '2025', dueDate: null, note: null, done: false }),
    );

    // Add date on VAT offers the box's periods of the cadence in force for each (2026 yearly, 2027-Q1 quarterly).
    await user.click(card.querySelector('[data-deadline-add="vat"]') as HTMLButtonElement);
    const periodSelect = card.querySelector(
      '[data-deadline-editor="vat"] select[data-deadline-input="period"]',
    ) as HTMLSelectElement;
    const optionValues = [...periodSelect.options].map((o) => o.value);
    expect(optionValues).toContain('2026');
    expect(optionValues).toContain('2027-Q1');
    expect(optionValues).not.toContain('2026-Q4');
    expect(optionValues).not.toContain('2027-03');
    app.unmount();

    // Failed deadlines read shows an error state rather than a blank card.
    const failed = open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: (call, res) =>
        call.method === 'GET' && call.path.endsWith('/finance/deadlines')
          ? jsonAnswer({ error: { code: 'internal', message: 'Boom' } }, 500)
          : res,
    });
    await waitFor(() => expect(document.querySelector('[data-deadlines-error]')).toBeTruthy());
    failed.app.unmount();
  });
});

describe('a completed VAT return after the obligation stops', () => {
  it('keeps the completed row’s resolved due date in Settings', async () => {
    // A monthly filer did its December 2025 return and joined KOR on 1 February 2026; on 1 April nothing applies.
    open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith(`/finance/administrations/${HOLD}`)) {
          const body = (await res.json()) as { administration: Record<string, unknown> };
          body.administration = { ...body.administration, vatFiling: 'kor', vatPeriod: 'month' };
          return jsonAnswer(body);
        }
        if (call.method === 'GET' && call.path.endsWith('/finance/deadlines')) {
          return jsonAnswer({
            today: '2026-04-01',
            businesses: [
              {
                administrationId: HOLD,
                obligations: [
                  { kind: 'vat', applicability: 'not_applicable', filer: 'accountant', filerCustom: false },
                  { kind: 'handover', applicability: 'optional', filer: 'accountant', filerCustom: false },
                  { kind: 'ib', applicability: 'not_applicable', filer: 'accountant', filerCustom: false },
                  { kind: 'vpb', applicability: 'applies', filer: 'accountant', filerCustom: false },
                  { kind: 'kvk', applicability: 'applies', filer: 'accountant', filerCustom: false },
                ],
                deadlines: [
                  {
                    id: 'fdl_dec',
                    administrationId: HOLD,
                    kind: 'vat',
                    period: '2025-12',
                    dueDate: '2026-01-31',
                    standardDueDate: '2026-01-31',
                    noticeDueDate: null,
                    dateSource: 'standard',
                    filer: 'accountant',
                    weekend: true,
                    payByDate: '2026-01-30',
                    note: null,
                    doneAt: '2026-01-20T10:00:00.000Z',
                    reminded: false,
                    overdue: false,
                    daysUntil: -60,
                  },
                ],
                vatPeriods: ['2026-01', '2025-12'],
              },
            ],
          });
        }
        return res;
      },
    });
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-deadline-row="vat:2025-12"]');
      if (!el) throw new Error('not loaded');
      return el;
    });
    expect(document.querySelector('[data-deadline-kind="vat"]')?.getAttribute('data-applicability')).toBe(
      'not_applicable',
    );
    expect(row.querySelector('[data-deadline-due="2026-01-31"]')?.textContent).toContain('31');
    expect(row.querySelector('[data-deadline-done]')).toBeTruthy();
  });
});

describe('adding a VAT date when no return is due now', () => {
  /** Settings for the business with the box's deadlines answer: its day, VAT applicability and return periods. */
  function openSettings(answer: { today: string; vat: string; vatPeriods: string[]; vatFiling?: string }) {
    return open(`/settings?tab=finance&admin=${HOLD}`, {
      answer: async (call, res) => {
        if (
          call.method === 'GET' &&
          call.path.endsWith(`/finance/administrations/${HOLD}`) &&
          answer.vatFiling
        ) {
          const body = (await res.json()) as { administration: Record<string, unknown> };
          body.administration = { ...body.administration, vatFiling: answer.vatFiling, vatPeriod: 'month' };
          return jsonAnswer(body);
        }
        if (call.method === 'GET' && call.path.endsWith('/finance/deadlines')) {
          const obligation = (kind: string, applicability: string) => ({
            kind,
            applicability,
            filer: 'accountant',
            filerCustom: false,
          });
          return jsonAnswer({
            today: answer.today,
            businesses: [
              {
                administrationId: HOLD,
                obligations: [
                  obligation('vat', answer.vat),
                  obligation('handover', 'optional'),
                  obligation('ib', 'not_applicable'),
                  obligation('vpb', 'applies'),
                  obligation('kvk', 'applies'),
                ],
                deadlines: [],
                vatPeriods: answer.vatPeriods,
              },
            ],
          });
        }
        return res;
      },
    });
  }
  const vatSection = () =>
    waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-deadline-kind="vat"]');
      if (!el) throw new Error('not loaded');
      return el;
    });

  it('takes a notice for the last return before KOR and keeps the KOR message', async () => {
    // A monthly filer on KOR since 1 February, on 20 April, with a notice moving January's return to 30 April.
    const user = userEvent.setup();
    const { calls } = openSettings({
      today: '2026-04-20',
      vat: 'not_applicable',
      vatFiling: 'kor',
      vatPeriods: ['2026-01', '2025-12', '2025-11'],
    });
    const vat = await vatSection();
    expect(vat.getAttribute('data-applicability')).toBe('not_applicable');
    expect(vat.textContent).toContain('KOR');
    await user.click(vat.querySelector('[data-deadline-add="vat"]') as HTMLButtonElement);
    const editor = vat.querySelector('[data-deadline-editor="vat"]') as HTMLElement;
    const period = editor.querySelector('[data-deadline-input="period"]') as HTMLSelectElement;
    expect([...period.options].map((o) => o.value)).toEqual(['2025-11', '2025-12', '2026-01']);
    expect(period.value).toBe('2026-01');
    await user.type(
      editor.querySelector('[data-deadline-input="dueDate"]') as HTMLInputElement,
      '2026-04-30',
    );
    await user.click(editor.querySelector('[data-deadline-save]') as HTMLButtonElement);
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/deadlines`))?.body,
      ).toMatchObject({ kind: 'vat', period: '2026-01', dueDate: '2026-04-30' }),
    );
  });

  it('starts a business set up ahead of its books on its first return period', async () => {
    const user = userEvent.setup();
    openSettings({
      today: '2026-12-04',
      vat: 'applies',
      vatPeriods: ['2027-Q4', '2027-Q3', '2027-Q2', '2027-Q1'],
    });
    const vat = await vatSection();
    await user.click(vat.querySelector('[data-deadline-add="vat"]') as HTMLButtonElement);
    const period = vat.querySelector('[data-deadline-input="period"]') as HTMLSelectElement;
    expect(period.value).toBe('2027-Q1');
  });
});

describe('VAT return deadline display', () => {
  it('shows the weekend pay-before reminder on a Saturday VAT due date', async () => {
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q3`);
    await waitFor(() => expect(document.body.textContent).toContain('31 Oct'));
    expect(document.body.textContent?.toLowerCase()).toContain('weekend');
  });

  it('shows an owner-entered notice override and per-obligation VAT filer on the VAT return', async () => {
    const view = open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q3`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/deadlines')) {
          const body = (await res.json()) as {
            today: string;
            businesses: Array<{
              administrationId: string;
              obligations: Array<Record<string, unknown>>;
              deadlines: Array<Record<string, unknown>>;
            }>;
          };
          const biz = body.businesses.find((b) => b.administrationId === HOLD);
          if (biz) {
            biz.obligations = biz.obligations.map((o) =>
              o.kind === 'vat' ? { ...o, filer: 'whombat', filerCustom: true } : o,
            );
            biz.deadlines = [
              ...biz.deadlines.filter((d) => !(d.kind === 'vat' && d.period === '2026-Q3')),
              {
                id: 'fdl_notice',
                administrationId: HOLD,
                kind: 'vat',
                period: '2026-Q3',
                dueDate: '2026-11-16',
                standardDueDate: '2026-10-31',
                noticeDueDate: '2026-11-16',
                dateSource: 'notice',
                filer: 'whombat',
                weekend: false,
                payByDate: '2026-11-16',
                note: null,
                doneAt: null,
                reminded: false,
                overdue: false,
                daysUntil: 54,
              },
            ];
          }
          return jsonAnswer(body);
        }
        return res;
      },
    });
    const dueEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-vat-due="2026-11-16"]');
      if (!el) throw new Error('notice date not rendered yet');
      return el;
    });
    expect(dueEl.textContent).toContain('16 Nov');
    expect(dueEl.textContent?.toLowerCase()).not.toContain('weekend');
    expect(dueEl.getAttribute('data-vat-filer')).toBe('whombat');
    expect(dueEl.textContent?.toLowerCase()).toContain('you file it');
    // The report asks for its own period's deadline, not the capped Settings list.
    const asked = view.urls.map((u) => new URL(u)).filter((u) => u.pathname.endsWith('/finance/deadlines'));
    expect(asked.map((u) => u.searchParams.get('period'))).toContain('2026-Q3');
    view.app.unmount();
  });

  it('opens on the last return there was and offers the annual return from before a switch to quarters', async () => {
    // A yearly filer that files quarterly from 1 January 2027, on 10 March 2027.
    vi.setSystemTime(new Date('2027-03-10T10:00:00.000Z'));
    const user = userEvent.setup();
    const view = open(`/finance/reports?admin=${HOLD}&report=vat`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/deadlines') && !call.search.get('period')) {
          const body = (await res.json()) as {
            businesses: Array<{ administrationId: string; reportPeriods?: string[] }>;
          };
          for (const biz of body.businesses)
            if (biz.administrationId === HOLD) biz.reportPeriods = ['2027-Q1', '2026', '2025'];
          return jsonAnswer(body);
        }
        return res;
      },
    });
    const vatPeriodsAsked = () =>
      view.urls
        .map((u) => new URL(u))
        .filter((u) => u.pathname.endsWith('/finance/reports/vat'))
        .map((u) => u.searchParams.get('period'));
    await waitFor(() => expect(vatPeriodsAsked()).toContain('2026'));
    expect(vatPeriodsAsked()).not.toContain('2026-Q4');
    const picker = screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement;
    const offered = [...picker.options].map((o) => o.value);
    expect(offered).toEqual(['2027-Q1', '2026', '2025']);
    await user.selectOptions(picker, '2025');
    await waitFor(() => expect(vatPeriodsAsked()).toContain('2025'));
    view.app.unmount();
  });

  it('checks a period carried in from Balances against the VAT report’s before reading or saving it', async () => {
    // Sol's case: on 10 March 2027, 2026 Q4 chosen in Balances for a business that filed yearly in 2026.
    vi.setSystemTime(new Date('2027-03-10T10:00:00.000Z'));
    const user = userEvent.setup();
    const view = open(`/finance/reports?admin=${HOLD}&report=trial&period=2026-Q4`, {
      answer: datedLists({ reportPeriods: ['2027-Q1', '2026', '2025'] }),
    });
    await waitFor(() => expect(document.querySelector('[data-report="vat"]')).toBeTruthy());
    await user.click(document.querySelector('[data-report="vat"]') as HTMLButtonElement);
    await waitFor(() => expect(asked(view.urls, '/finance/reports/vat')).toContain('2026'));
    expect(asked(view.urls, '/finance/reports/vat')).not.toContain('2026-Q4');
    expect((screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement).value).toBe('2026');
    const report = document.querySelector('[data-finance-report="vat"]') as HTMLElement;
    await user.click(within(report).getByRole('button', { name: 'More' }));
    await user.click(document.querySelector('[data-export-csv]') as HTMLButtonElement);
    await waitFor(() => expect(asked(view.urls, '/finance/exports/csv')).toEqual(['2026']));
    view.app.unmount();
  });

  it('lets a business on KOR since February open its later quarters, on the last one over', async () => {
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));
    const view = open(`/finance/reports?admin=${HOLD}&report=vat`, {
      answer: datedLists({
        vatPeriods: ['2026-Q1', '2025-Q4'],
        reportPeriods: ['2026-Q4', '2026-Q3', '2026-Q2', '2026-Q1', '2025-Q4'],
      }),
    });
    await waitFor(() => expect(asked(view.urls, '/finance/reports/vat')).toContain('2026-Q3'));
    const picker = screen.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement;
    expect([...picker.options].map((o) => o.value)).toEqual([
      '2026-Q4',
      '2026-Q3',
      '2026-Q2',
      '2026-Q1',
      '2025-Q4',
    ]);
    view.app.unmount();
  });

  it('opens on the last period over by the box’s day, not the device’s', async () => {
    // The device is still on 31 March; the box is on 1 April, where the first quarter is over.
    vi.setSystemTime(new Date('2027-03-31T10:00:00.000Z'));
    const view = open(`/finance/reports?admin=${HOLD}&report=vat`, {
      answer: datedLists({ today: '2027-04-01', reportPeriods: ['2027-Q2', '2027-Q1', '2026', '2025'] }),
    });
    await waitFor(() => expect(asked(view.urls, '/finance/reports/vat')).toContain('2027-Q1'));
    expect(asked(view.urls, '/finance/reports/vat')).not.toContain('2026');
    view.app.unmount();
  });
});

/** The periods the app asked for on `path` (`period` in the query), in order. */
function asked(urls: readonly string[], path: string): (string | null)[] {
  return urls
    .map((u) => new URL(u))
    .filter((u) => u.pathname.endsWith(path))
    .map((u) => u.searchParams.get('period'));
}

/** The deadlines list as a box answers it, with its day and the business's dated period lists set. */
function datedLists(over: { today?: string; vatPeriods?: string[]; reportPeriods?: string[] }) {
  return async (call: RecordedCall & { search: URLSearchParams }, res: Response) => {
    if (call.method !== 'GET' || !call.path.endsWith('/finance/deadlines') || call.search.get('period'))
      return res;
    const body = (await res.json()) as {
      today: string;
      businesses: Array<{ administrationId: string; vatPeriods?: string[]; reportPeriods?: string[] }>;
    };
    if (over.today) body.today = over.today;
    for (const biz of body.businesses)
      if (biz.administrationId === HOLD) {
        if (over.vatPeriods) biz.vatPeriods = over.vatPeriods;
        if (over.reportPeriods) biz.reportPeriods = over.reportPeriods;
      }
    return jsonAnswer(body);
  };
}
