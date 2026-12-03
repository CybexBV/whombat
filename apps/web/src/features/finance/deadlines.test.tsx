/**
 * Finance items 11 & 13 web tests:
 * - `todoModel` rows for `overdue_invoice` and `deadline` (amounts, weekend pay-before note, targets, Mark done).
 * - To do `only=overdue` and `only=deadlines` filter banners, Mark done mutation, and older-minor omission.
 * - Overview next-deadline line (upcoming, weekend VAT, overdue), overdue sales link, and older-minor hiding.
 * - Settings → Finance → business Tax and filing dates: obligation order (VAT & handover first), BV applicability,
 *   verified KVK rule facts, changing who files, entering/clearing a VAT notice date, and marking done (FIN-05).
 * - VAT return showing an owner-entered notice date and weekend pay-before reminder.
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

    // Enter a VAT notice date -> overrides standard date.
    const editVat = card.querySelector('[data-deadline-edit="vat:2026-Q3"]') as HTMLButtonElement;
    await user.click(editVat);
    const editor = card.querySelector('[data-deadline-editor="vat"]') as HTMLElement;
    const dueInput = editor.querySelector('[data-deadline-input="dueDate"]') as HTMLInputElement;
    await user.clear(dueInput);
    await user.type(dueInput, '2026-10-20');
    await user.click(editor.querySelector('[data-deadline-save]') as HTMLButtonElement);
    await waitFor(() =>
      expect(
        calls.find(
          (c) =>
            c.method === 'PUT' &&
            c.path.endsWith(`/administrations/${HOLD}/deadlines`) &&
            (c.body as { kind?: string }).kind === 'vat',
        )?.body,
      ).toMatchObject({ kind: 'vat', period: '2026-Q3', dueDate: '2026-10-20' }),
    );
    await waitFor(() =>
      expect(
        card
          .querySelector('[data-deadline-row="vat:2026-Q3"] [data-deadline-source]')
          ?.getAttribute('data-deadline-source'),
      ).toBe('notice'),
    );

    // Clear the notice date back to standard.
    const clearBtn = card.querySelector('[data-deadline-clear="vat:2026-Q3"]') as HTMLButtonElement;
    await user.click(clearBtn);
    await waitFor(() =>
      expect(
        card
          .querySelector('[data-deadline-row="vat:2026-Q3"] [data-deadline-source]')
          ?.getAttribute('data-deadline-source'),
      ).toBe('standard'),
    );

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
});

describe('VAT return deadline display', () => {
  it('shows the weekend pay-before reminder on a Saturday VAT due date', async () => {
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q3`);
    await waitFor(() => expect(document.body.textContent).toContain('31 Oct'));
    expect(document.body.textContent?.toLowerCase()).toContain('weekend');
  });
});
