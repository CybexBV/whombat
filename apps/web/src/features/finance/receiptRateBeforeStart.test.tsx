/**
 * Foreign receipt rate suggestions (ECB and linked bank line) and invoices from before the books start:
 * - To do offers one-tap ECB and bank-line rate buttons on waiting foreign receipts; tapping sends `fxRate` on `ready`.
 * - A foreign receipt's document page offers the one-tap suggestion above manual entry, and *Change rate* offers it on a draft.
 * - Pre-start documents group once per business in To do with *Set aside* and the list; tapping sets them aside and marks
 *   them as before the books in Documents, Files, and on the document page.
 * - Below `FINANCE_RATES_BEFORE_START_MINOR`, all new suggestions and pre-start grouping stay hidden.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  FinanceDossier,
  FinanceProposal,
  FinanceSuggestedRate,
  FinanceTodoBeforeStart,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_RATES_BEFORE_START_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD } from '../../app/financeFixtureWorld';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

const f = api.finance;
const burrow = 'burrow-hq';
const RECEIPT_ID = 'fds_fxcafe';

async function call(
  services: AppServices,
  ep: Parameters<AppServices['client']['request']>[0],
  input: object,
) {
  const out = await services.client.request(ep, input as never);
  if (out.status !== 'ok') throw new Error(`${ep.id}: ${out.status}`);
  return out.data as Record<string, unknown>;
}

/** Seeded fixture world with optional response hooks for To do, dossiersGet, and set-aside calls. */
function makeWorld(
  protocolMinor = FINANCE_RATES_BEFORE_START_MINOR,
  hooks: {
    todo?: (body: Record<string, unknown>) => Record<string, unknown>;
    dossier?: (dossierId: string, body: Record<string, unknown>) => Record<string, unknown>;
    onSetAside?: () => Record<string, unknown>;
  } = {},
) {
  const answer = createWebFixtureFetch({ finance: 'seeded' });
  const sent: { method: string; path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(url, init);
    const text = req.method === 'GET' ? '' : await req.clone().text();
    const parsedBody = text ? JSON.parse(text) : undefined;
    sent.push({
      method: req.method,
      path: url.pathname.replace('/api/v1', ''),
      body: parsedBody,
    });
    if (
      hooks.onSetAside &&
      req.method === 'POST' &&
      url.pathname.endsWith('/dossiers/before-start/set-aside')
    ) {
      return new Response(JSON.stringify(hooks.onSetAside()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const res = await answer(req);
    if (hooks.todo && req.method === 'GET' && url.pathname.endsWith('/finance/todo')) {
      return new Response(JSON.stringify(hooks.todo(await res.json())), {
        status: res.status,
        headers: res.headers,
      });
    }
    const dossierMatch = url.pathname.match(/\/finance\/dossiers\/([^/]+)$/);
    if (hooks.dossier && req.method === 'GET' && dossierMatch?.[1]) {
      return new Response(JSON.stringify(hooks.dossier(dossierMatch[1], await res.json())), {
        status: res.status,
        headers: res.headers,
      });
    }
    return res;
  });
  return { services: mockedServices(fetch, { protocolMinor }), sent };
}

/** Turn the café fixture dossier into a ready USD receipt without a draft. */
async function readyUsdReceipt(services: AppServices): Promise<FinanceDossier> {
  const { proposals } = (await call(services, f.proposalsList, {
    params: { burrow },
    query: { dossierId: RECEIPT_ID, status: 'draft' },
  })) as { proposals: FinanceProposal[] };
  if (proposals[0]) {
    await call(services, f.proposalsReject, {
      params: { burrow, proposalId: proposals[0].id },
      body: { expectedVersion: proposals[0].version },
    });
  }
  const latest = (await call(services, f.dossiersGet, {
    params: { burrow, dossierId: RECEIPT_ID },
  })) as { dossier: FinanceDossier };
  const updated = (await call(services, f.dossiersUpdateFields, {
    params: { burrow, dossierId: RECEIPT_ID },
    body: {
      expectedVersion: latest.dossier.version,
      kind: 'receipt',
      fields: {
        ...latest.dossier.fields,
        currency: 'USD',
        issueDate: '2026-11-02',
        totalGross: 2000,
        totalNet: 2000,
        totalVat: 0,
      },
    },
  })) as { dossier: FinanceDossier };
  return updated.dossier;
}

// The owner opened To do's folded sections once on this browser.
beforeEach(() => openTodoFolds());

describe('foreign receipt rate suggestions', () => {
  it('offers one-tap ECB and bank-line rate buttons in To do and sends fxRate on tap', async () => {
    const user = userEvent.setup();
    const { services, sent } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      todo: (body) => {
        const items = (body.items as Array<Record<string, unknown>>) ?? [];
        const counts = body.counts as Record<string, number>;
        if (!items.some((i) => i.group === 'look')) return body;
        return {
          ...body,
          counts: { ...counts, look: (counts.look ?? 0) + 2 },
          items: [
            {
              key: 'dossier:fds_fxcafe',
              group: 'look',
              kind: 'dossier',
              administrationId: HOLD,
              date: '2026-11-02',
              question: null,
              dossier: {
                id: RECEIPT_ID,
                administrationId: HOLD,
                kind: 'receipt',
                status: 'ready',
                counterpartyName: 'Example Cloud Coffee',
                invoiceNumber: null,
                issueDate: '2026-11-02',
                totalGross: 4900,
                currency: 'USD',
                openQuestions: 0,
                openReason: null,
                createdAt: '2026-11-02T10:00:00.000Z',
              },
              bankLine: null,
              proposal: null,
              difference: null,
              checksOk: true,
              suggestedAdministrationId: null,
              duplicateOf: null,
              related: null,
              noDraftReason: { code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: false },
              suggestedRate: { source: 'ecb', currency: 'USD', rate: '0.87', date: '2026-11-02' },
            },
            {
              key: 'dossier:fds_fxbankrc',
              group: 'look',
              kind: 'dossier',
              administrationId: HOLD,
              date: '2026-11-03',
              question: null,
              dossier: {
                id: 'fds_fxbankrc',
                administrationId: HOLD,
                kind: 'receipt',
                status: 'ready',
                counterpartyName: 'Airport Taxi',
                invoiceNumber: null,
                issueDate: '2026-11-03',
                totalGross: 2000,
                currency: 'USD',
                openQuestions: 0,
                openReason: null,
                createdAt: '2026-11-03T10:00:00.000Z',
              },
              bankLine: null,
              proposal: null,
              difference: null,
              checksOk: true,
              suggestedAdministrationId: null,
              duplicateOf: null,
              related: null,
              noDraftReason: { code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: false },
              suggestedRate: {
                source: 'bank_line',
                currency: 'USD',
                rate: '0.92',
                bankAmount: 1840,
                bankLineId: 'fbn_eur_1',
              },
            },
            ...items,
          ],
        };
      },
    });
    const dossier = await readyUsdReceipt(services);
    renderApp('/finance/todo', services);

    const ecbBtn = await waitFor(() => {
      const el = document.querySelector('[data-use-rate="ecb"]') as HTMLButtonElement | null;
      expect(el).not.toBeNull();
      return el as HTMLButtonElement;
    });
    expect(ecbBtn.textContent).toContain('ECB');
    expect(ecbBtn.textContent).toContain('USD');
    expect(ecbBtn.textContent).toContain('0.87');

    const bankBtn = document.querySelector('[data-use-rate="bank_line"]') as HTMLButtonElement;
    expect(bankBtn).not.toBeNull();
    expect(bankBtn.textContent).toContain('0.92');
    const bankRow = bankBtn.closest('[data-todo-row]') as HTMLElement;
    expect(bankRow.textContent).toContain('18.40');

    await user.click(ecbBtn);
    await waitFor(() => {
      const act = sent.find((c) => c.method === 'POST' && c.path.endsWith(`/dossiers/${RECEIPT_ID}/act`));
      expect(act?.body).toEqual({ action: 'ready', expectedVersion: dossier.version, fxRate: '0.87' });
    });
  });

  it('offers one-tap rate suggestion on the receipt page above manual entry, and bank-line rate in Change rate', async () => {
    const user = userEvent.setup();
    const bankSuggested: FinanceSuggestedRate = {
      source: 'bank_line',
      currency: 'USD',
      rate: '0.92',
      bankAmount: 1840,
      bankLineId: 'fbn_eur_1',
    };
    const { services, sent } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      dossier: (id, body) =>
        id === RECEIPT_ID ? { ...body, ecbRate: null, suggestedRate: bankSuggested } : body,
    });
    const dossier = await readyUsdReceipt(services);
    renderApp(`/finance/documents/${RECEIPT_ID}`, services);

    const btn = await waitFor(() => {
      const el = document.querySelector('[data-use-suggested-rate="bank_line"]') as HTMLButtonElement | null;
      expect(el).not.toBeNull();
      return el as HTMLButtonElement;
    });
    const section = document.querySelector('[data-finance-booking]') as HTMLElement;
    expect(section.textContent).toContain('18.40');
    // Manual rate input stays visible below the one-tap suggestion.
    expect(within(section).getByLabelText(/EUR.*USD|1 USD/)).toBeTruthy();

    await user.click(btn);
    await waitFor(() => {
      const act = sent.find((c) => c.method === 'POST' && c.path.endsWith(`/dossiers/${RECEIPT_ID}/act`));
      expect(act?.body).toEqual({ action: 'ready', expectedVersion: dossier.version, fxRate: '0.92' });
    });
  });

  it('offers suggested rate fill inside Change rate on a drafted foreign receipt', async () => {
    const user = userEvent.setup();
    const ecbSuggested: FinanceSuggestedRate = {
      source: 'ecb',
      currency: 'USD',
      rate: '0.87',
      date: '2026-11-02',
    };
    const { services } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      dossier: (id, body) =>
        id === RECEIPT_ID ? { ...body, ecbRate: null, suggestedRate: ecbSuggested } : body,
    });
    // Make the café draft a USD receipt draft at manual rate 0.90.
    const { dossier } = (await call(services, f.dossiersGet, {
      params: { burrow, dossierId: RECEIPT_ID },
    })) as { dossier: FinanceDossier };
    await call(services, f.dossiersUpdateFields, {
      params: { burrow, dossierId: RECEIPT_ID },
      body: {
        expectedVersion: dossier.version,
        kind: 'receipt',
        fields: { ...dossier.fields, currency: 'USD' },
      },
    });
    const { proposals } = (await call(services, f.proposalsList, {
      params: { burrow },
      query: { dossierId: RECEIPT_ID, status: 'draft' },
    })) as { proposals: FinanceProposal[] };
    const draft = proposals[0] as FinanceProposal;
    await call(services, f.proposalsUpdate, {
      params: { burrow, proposalId: draft.id },
      body: {
        expectedVersion: draft.version,
        lines: draft.lines.map((l) => ({
          ...l,
          sourceCurrency: 'USD',
          sourceAmount: l.debit || l.credit,
          fxRate: '0.90',
          fxSource: 'manual' as const,
        })),
      },
    });

    renderApp(`/finance/documents/${RECEIPT_ID}`, services);
    const changeBtn = await waitFor(() => {
      const el = document.querySelector('[data-change-rate]') as HTMLButtonElement | null;
      expect(el).not.toBeNull();
      return el as HTMLButtonElement;
    });
    await user.click(changeBtn);

    const fillBtn = await waitFor(() => {
      const el = document.querySelector('[data-fill-suggested-rate="ecb"]') as HTMLButtonElement | null;
      expect(el).not.toBeNull();
      return el as HTMLButtonElement;
    });
    await user.click(fillBtn);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('0.87');
  });
});

describe('invoices from before the books start', () => {
  const beforeStartGroup: FinanceTodoBeforeStart = {
    administrationId: HOLD,
    startDate: '2026-01-01',
    count: 5,
    dossiers: [
      {
        id: 'fds_old_1',
        administrationId: HOLD,
        kind: 'purchase_invoice',
        status: 'ready',
        counterpartyName: 'Old Cloud B.V.',
        invoiceNumber: 'INV-2025-11',
        issueDate: '2025-12-10',
        totalGross: 12100,
        currency: 'EUR',
        openQuestions: 0,
        openReason: null,
        createdAt: '2025-12-10T09:00:00.000Z',
      },
      {
        id: 'fds_old_2',
        administrationId: HOLD,
        kind: 'purchase_invoice',
        status: 'ready',
        counterpartyName: 'Legacy Hosting B.V.',
        invoiceNumber: 'INV-2025-12',
        issueDate: '2025-12-22',
        totalGross: 24200,
        currency: 'EUR',
        openQuestions: 0,
        openReason: null,
        createdAt: '2025-12-22T09:00:00.000Z',
      },
    ],
  };

  it('groups pre-start invoices per business in To do and sets them aside in one tap', async () => {
    const user = userEvent.setup();
    let cleared = false;
    const { services, sent } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      todo: (body) => (cleared ? body : { ...body, beforeStart: [beforeStartGroup] }),
      onSetAside: () => {
        cleared = true;
        return { setAside: 5, supersededDrafts: 1, skippedEdited: 0, remaining: 0 };
      },
    });
    renderApp('/finance/todo', services);

    const groupEl = await waitFor(() => {
      const el = document.querySelector(`[data-before-start-group="${HOLD}"]`) as HTMLElement | null;
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // Five in all, the two listed and three more.
    expect(groupEl.textContent).toMatch(/(?<!\d)5(?!\d)/);
    expect(groupEl.textContent).toMatch(/(?<!\d)3(?!\d)/);
    expect(groupEl.textContent).toContain('2026');
    expect(groupEl.textContent).toContain('Old Cloud B.V.');
    expect(groupEl.textContent).toContain('Legacy Hosting B.V.');

    const setAsideBtn = groupEl.querySelector(`[data-before-start-set-aside="${HOLD}"]`) as HTMLButtonElement;
    await user.click(setAsideBtn);

    await waitFor(() => {
      const callSent = sent.find(
        (c) =>
          c.method === 'POST' && c.path.endsWith(`/administrations/${HOLD}/dossiers/before-start/set-aside`),
      );
      expect(callSent?.body).toEqual({ expectedStartDate: '2026-01-01' });
    });
    await waitFor(() => expect(document.querySelector(`[data-before-start-group="${HOLD}"]`)).toBeNull());
  });

  it('counts each business’s early documents as one thing to look at, on the tab and the overview’s bar', async () => {
    const { services } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      // Only documents from before the books wait: the box leaves them out of its counts.
      todo: (body) => ({
        ...body,
        items: [],
        counts: { ready: 0, choice: 0, look: 0, reading: 0 },
        supplierCards: [],
        setup: [],
        bankLinks: [],
        beforeStart: [beforeStartGroup],
      }),
    });
    renderApp('/finance', services);
    const bar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-wait]');
      if (!el || el.dataset.financeWait === '0') throw new Error('not yet');
      return el;
    });
    expect(bar.dataset.financeWait).toBe('1');
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-finance-tab="todo"]')];
    expect(tabs.length).toBeGreaterThan(0);
    for (const tab of tabs) expect(tab.textContent).toMatch(/\D1$/);
  });

  it('shows Before the books notice and hides booking on a set-aside before-start document', async () => {
    const { services } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      dossier: (id, body) =>
        id === RECEIPT_ID
          ? {
              ...body,
              dossier: {
                ...(body.dossier as Record<string, unknown>),
                status: 'not_invoice',
                beforeStart: true,
                proposalId: null,
              },
            }
          : body,
    });
    renderApp(`/finance/documents/${RECEIPT_ID}`, services);

    await waitFor(() => expect(document.querySelector('[data-before-start-notice]')).not.toBeNull());
    expect(document.querySelector('[data-finance-booking]')).toBeNull();
    // Which business it is in doesn't change while it is set aside: *Reopen* comes first.
    expect(document.querySelector('[data-finance-business]')).toBeNull();
    expect(document.querySelector('[data-finance-ask]')).toBeNull();
  });

  it('hides Propose a booking and explains why on a waiting document dated before the books start', async () => {
    const { services } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR, {
      dossier: (id, body) => {
        if (id !== RECEIPT_ID) return body;
        const d = body.dossier as FinanceDossier;
        return {
          ...body,
          dossier: {
            ...d,
            status: 'ready',
            proposalId: null,
            fields: { ...d.fields, issueDate: '2025-11-15' },
          },
        };
      },
    });
    renderApp(`/finance/documents/${RECEIPT_ID}`, services);

    const waitMsg = await waitFor(() => {
      const el = document.querySelector('[data-before-start-wait]') as HTMLElement | null;
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(waitMsg.textContent).toContain('Example Trading');
    expect(document.querySelector('[data-propose]')).toBeNull();
  });

  it('hides before-start grouping and suggested rates below the feature minor', async () => {
    const { services } = makeWorld(FINANCE_RATES_BEFORE_START_MINOR - 1, {
      todo: (body) => ({ ...body, beforeStart: [beforeStartGroup] }),
      dossier: (id, body) =>
        id === RECEIPT_ID
          ? {
              ...body,
              ecbRate: null,
              suggestedRate: { source: 'ecb', currency: 'USD', rate: '0.87', date: '2026-11-02' },
            }
          : body,
    });
    const app = renderApp('/finance/todo', services);
    await waitFor(() => expect(document.querySelector('[data-finance-todo]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="before_start"]')).toBeNull();
    app.unmount();

    await readyUsdReceipt(services);
    renderApp(`/finance/documents/${RECEIPT_ID}`, services);
    await waitFor(() => expect(document.querySelector('[data-finance-booking="none"]')).not.toBeNull());
    expect(document.querySelector('[data-use-suggested-rate]')).toBeNull();
  });
});
