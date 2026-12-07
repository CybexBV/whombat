/**
 * Finance's guided start, To do's setup rows, Settings → Finance and Reports saying plain things and working
 * (docs/architecture/finance.md, docs/decisions/finance.md FIN-2484, FIN-2500, FIN-2502, FIN-2600, FIN-2601): the VAT
 * question reaches the accountant email, a mid-year start imports a CSV, an owner who keeps the books gets no
 * accountant email, the start reads every business's setup and waits for it, the end card counts only documents still
 * being read, a new B.V. saves as shown, account numbers stay hidden with the switch off, and the VAT return shows one
 * package button and one guesses notice. Checks facts (ids, links, counts, attributes), never long sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  FinanceAdministration,
  FinanceSetupFact,
  FinanceTodoList,
  FinanceVatFilingView,
} from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { setAccountNumbersShown } from './accountNames';
import { openTodoFolds } from './todoTestKit';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

function must<T>(value: T | null | undefined, label = 'element'): T {
  if (value == null) throw new Error(`missing ${label}`);
  return value;
}

const opening = (startDate: string): FinanceSetupFact => ({
  kind: 'opening_balance',
  administrationId: HOLD,
  key: 'opening_balance',
  startDate,
});

type Answer = (call: RecordedCall, res: Response, url: URL) => Response | Promise<Response>;

/**
 * The seeded world, its answers changed by `answer`, which also gets the address (To do's business filter is in its
 * query). Every guided-start step but the accountant's is done there, so setup facts decide whether Set up shows.
 */
function open(path: string, answer?: Answer, protocolMinor?: number) {
  const world = recordingWorld({ finance: 'seeded' });
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const res = await world.fetch(input, init);
    if (!answer) return res;
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    return answer({ method, path: url.pathname.replace('/api/v1', ''), body: undefined }, res, url);
  });
  const app = renderApp(path, mockedServices(fetch, protocolMinor ? { protocolMinor } : {}));
  return { app, calls: world.calls };
}

/** Changes the businesses as the box lists them. */
async function admins(res: Response, change: (a: FinanceAdministration) => FinanceAdministration) {
  const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
  return jsonAnswer({ ...data, administrations: data.administrations.map(change) });
}

/** To do's first page with these setup facts (as the box: only the filtered business's when filtered). */
async function todoWith(
  res: Response,
  url: URL,
  setup: FinanceSetupFact[],
  extra: Partial<FinanceTodoList> = {},
) {
  const data = (await res.clone().json()) as FinanceTodoList;
  const only = url.searchParams.get('administrationId');
  return jsonAnswer({
    ...data,
    ...extra,
    setup: setup.filter((f) => !only || f.administrationId === only),
  });
}

const isGet = (call: RecordedCall, end: string) => call.method === 'GET' && call.path.endsWith(end);

const stepState = (id: string) =>
  document.querySelector<HTMLElement>(`[data-start-step="${id}"]`)?.dataset.startState;

afterEach(() => {
  setAccountNumbersShown(false);
});

describe('The accountant email and the starting figures', () => {
  it('asks about VAT filing in the email when the owner chose “I’ll ask my accountant”', async () => {
    open('/finance/setup', async (call, res, url) => {
      if (isGet(call, `${FIN}/administrations`)) return admins(res, (a) => ({ ...a, vatFiling: null }));
      if (isGet(call, `${FIN}/todo`)) return todoWith(res, url, [opening('2026-01-01')]);
      return res;
    });
    await waitFor(() => expect(stepState('accountant')).toBe('now'));
    const email = must(document.querySelector<HTMLElement>('[data-accountant-email]'));
    expect(email.textContent).toMatch(/how often/);
  });

  it('leaves the VAT question out once the business’s VAT filing is known', async () => {
    open('/finance/setup', async (call, res, url) => {
      if (isGet(call, `${FIN}/administrations`)) return admins(res, (a) => ({ ...a, vatFiling: 'returns' }));
      if (isGet(call, `${FIN}/todo`)) return todoWith(res, url, [opening('2026-01-01')]);
      return res;
    });
    await waitFor(() => expect(stepState('accountant')).toBe('now'));
    expect(must(document.querySelector<HTMLElement>('[data-accountant-email]')).textContent).not.toMatch(
      /how often/,
    );
  });

  it('imports a mid-year start’s starting figures as a CSV, in step 4 and in To do', async () => {
    const answer: Answer = async (call, res, url) => {
      if (isGet(call, `${FIN}/administrations`))
        return admins(res, (a) => (a.id === HOLD ? { ...a, startDate: '2026-10-01' } : a));
      if (isGet(call, `${FIN}/todo`)) return todoWith(res, url, [opening('2026-10-01')]);
      return res;
    };
    const first = open('/finance/setup', answer);
    await waitFor(() => expect(stepState('accountant')).toBe('now'));
    const link = must(document.querySelector<HTMLAnchorElement>('[data-start-import-accountant]'));
    expect(link.dataset.startImportAccountant).toBe('opening_csv');
    expect(link.getAttribute('href')).toContain('kind=opening_csv');
    first.app.unmount();

    openTodoFolds();
    open('/finance/todo', answer);
    const row = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-setup="opening_balance"]')),
    );
    expect(within(row).getByRole('link').getAttribute('href')).toContain('kind=opening_csv');
  });

  it('keeps the auditfile import for books starting on the fiscal year’s first day', async () => {
    open('/finance/setup', async (call, res, url) => {
      if (isGet(call, `${FIN}/todo`)) return todoWith(res, url, [opening('2026-01-01')]);
      return res;
    });
    await waitFor(() => expect(stepState('accountant')).toBe('now'));
    expect(
      must(document.querySelector<HTMLElement>('[data-start-import-accountant]')).dataset
        .startImportAccountant,
    ).toBe('xaf');
  });

  it('gives an owner who keeps the official books their own starting figures, without an accountant email', async () => {
    const answer: Answer = async (call, res, url) => {
      if (isGet(call, `${FIN}/administrations`))
        return admins(res, (a) => ({ ...a, officialFiler: 'whombat' }));
      if (isGet(call, `${FIN}/todo`)) return todoWith(res, url, [opening('2026-01-01')]);
      return res;
    };
    const first = open('/finance/setup', answer);
    await waitFor(() => expect(stepState('accountant')).toBe('now'));
    const step = must(document.querySelector<HTMLElement>('[data-start-step="accountant"]'));
    expect(step.querySelector('[data-start-own-books]')).toBeTruthy();
    expect(step.querySelector('[data-accountant-email]')).toBeNull();
    expect(step.textContent).toMatch(/starting figures/i);
    first.app.unmount();

    openTodoFolds();
    open('/finance/todo', answer);
    const row = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-setup="opening_balance"]')),
    );
    expect(row.querySelector('[data-setup-email]')).toBeNull();
  });
});

describe('The guided start reads every business and waits for it', () => {
  it('keeps Set up while another business is chosen in the header', async () => {
    open(`/finance?admin=${TRADE}`, async (call, res, url) => {
      if (isGet(call, `${FIN}/todo`)) return todoWith(res, url, [opening('2026-01-01')]);
      return res;
    });
    // Once To do for the chosen business is in (its count beside the tab), Set up still shows Holding's open step.
    await waitFor(() => expect(document.querySelector('[data-finance-tab="todo"] small')).toBeTruthy());
    await waitFor(() => {
      expect(document.querySelector('[data-finance-tab="todo"] small')).toBeTruthy();
      expect(document.querySelector('[data-finance-tab="setup"]')).toBeTruthy();
    });
  });

  it('shows no step as done until To do’s setup facts are in', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    open('/finance/setup', async (call, res, url) => {
      if (isGet(call, `${FIN}/todo`)) {
        await held;
        return todoWith(res, url, [opening('2026-01-01')]);
      }
      return res;
    });
    await waitFor(() => expect(document.querySelector('[data-start-loading]')).toBeTruthy());
    expect(document.querySelector('[data-start-step]')).toBeNull();
    expect(document.querySelector('[data-start-end]')).toBeNull();
    release();
    await waitFor(() => expect(stepState('accountant')).toBe('now'));
    expect(document.querySelector('[data-start-loading]')).toBeNull();
  });

  it('counts only the documents still being read, and names what already waits in To do', async () => {
    open('/finance/setup', async (call, res, url) => {
      if (isGet(call, `${FIN}/todo`)) {
        const data = (await res.clone().json()) as FinanceTodoList;
        return todoWith(res, url, [], { counts: { ...data.counts, reading: 0 } });
      }
      return res;
    });
    const end = await waitFor(() => must(document.querySelector<HTMLElement>('[data-start-reading]')));
    // The seeded books have documents read and waiting for review: they are To do's, not “being read”.
    expect(end.dataset.startReading).toBe('0');
    const waiting = Number(end.dataset.startTodo);
    expect(waiting).toBeGreaterThan(0);
    expect(end.textContent).toContain(String(waiting));
  });
});

describe('A new business in Settings → Finance', () => {
  it('saves the B.V. it shows, filing VAT returns, without changing the form first', async () => {
    const user = userEvent.setup();
    const { calls } = open('/settings?tab=finance&admin=new');
    await user.type(await screen.findByLabelText(/Legal name/i), 'Studio Voorbeeld B.V.');
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === `${FIN}/administrations`)).toBe(true),
    );
    const created = calls.find((c) => c.method === 'POST' && c.path === `${FIN}/administrations`);
    expect(created?.body).toMatchObject({ legalForm: 'B.V.', formKind: 'bv', vatFiling: 'returns' });
  });
});

describe('Account numbers stay out of sight with Show account numbers off', () => {
  it('names Profit and loss’s categories without their numbers, and with them when the switch is on', async () => {
    const first = open(`/finance/reports?admin=${HOLD}`);
    const row = await waitFor(() => must(document.querySelector<HTMLElement>('[data-account="8000"]')));
    expect(row.textContent).not.toContain('8000');
    expect(row.textContent?.trim()).not.toBe('');
    first.app.unmount();

    setAccountNumbersShown(true);
    open(`/finance/reports?admin=${HOLD}`);
    const numbered = await waitFor(() => must(document.querySelector<HTMLElement>('[data-account="8000"]')));
    expect(numbered.textContent).toContain('8000');
  });

  it('says a bank account’s category by name in Settings and asks for it in the dialog only with numbers on', async () => {
    const user = userEvent.setup();
    const first = open('/settings?tab=finance');
    const bank = await waitFor(() => must(document.querySelector<HTMLElement>('[data-settings-bank]')));
    // The line under the IBAN: business, name and category, by name.
    const line = () => must(bank.querySelector('small')).textContent ?? '';
    await waitFor(() => expect(line()).toMatch(/·.*·/));
    expect(line()).not.toMatch(/\d/);
    await user.click(within(bank).getByRole('button'));
    await waitFor(() => expect(document.querySelector('#fin-bka-iban')).toBeTruthy());
    expect(document.querySelector('#fin-bka-account')).toBeNull();
    first.app.unmount();

    setAccountNumbersShown(true);
    open('/settings?tab=finance');
    const numbered = await waitFor(() => must(document.querySelector<HTMLElement>('[data-settings-bank]')));
    await waitFor(() => expect(must(numbered.querySelector('small')).textContent).toMatch(/\b1\d{3}\b/));
    await user.click(within(numbered).getByRole('button'));
    await waitFor(() => expect(document.querySelector('#fin-bka-account')).toBeTruthy());
  });

  it('saves a new bank account only once its category is known, never with an empty one', async () => {
    const user = userEvent.setup();
    // The chart never comes: Save waits for it.
    const waiting = open('/settings?tab=finance', (call, res) =>
      call.method === 'GET' && /\/administrations\/[^/]+\/accounts$/.test(call.path)
        ? new Promise<Response>(() => undefined)
        : res,
    );
    await user.click(await screen.findByRole('button', { name: 'Add a bank account' }));
    await user.type(
      await waitFor(() => must(document.querySelector<HTMLInputElement>('#fin-bka-iban'))),
      'NL91ABNA0417164300',
    );
    const save = () => must(document.querySelector<HTMLButtonElement>('form button[type="submit"]'));
    expect(save().disabled).toBe(true);
    waiting.app.unmount();

    // No account has the bank's part: the field asks to choose one, and Save waits for it.
    const asked = open('/settings?tab=finance', async (call, res) => {
      if (call.method !== 'GET' || !/\/administrations\/[^/]+\/accounts$/.test(call.path)) return res;
      const data = (await res.clone().json()) as { accounts: { role: string | null }[] };
      return jsonAnswer({
        ...data,
        accounts: data.accounts.map((a) => (a.role === 'bank' ? { ...a, role: null } : a)),
      });
    });
    await user.click(await screen.findByRole('button', { name: 'Add a bank account' }));
    const field = await waitFor(() => must(document.querySelector<HTMLSelectElement>('#fin-bka-account')));
    await user.type(must(document.querySelector<HTMLInputElement>('#fin-bka-iban')), 'NL91ABNA0417164300');
    expect(field.value).toBe('');
    expect(save().disabled).toBe(true);
    const picked = must(field.querySelectorAll('option')[1], 'an account').getAttribute('value') ?? '';
    await user.selectOptions(field, picked);
    await user.click(save());
    await waitFor(() => {
      const saved = asked.calls.find((c) => c.method === 'PUT' && c.path.endsWith('/bank-accounts'));
      expect(saved?.body).toMatchObject({ accountCode: picked });
    });
    expect(picked).not.toBe('');
  });

  it('names the VAT accounts that held amounts before the books by name on the VAT return', async () => {
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q2`, async (call, res) => {
      if (isGet(call, `${FIN}/vat/filings`)) {
        const view = (await res.clone().json()) as FinanceVatFilingView;
        return jsonAnswer({
          ...view,
          filing: null,
          unavailable: null,
          openingBalance: {
            asOf: '2026-01-01',
            balance: 12_000,
            accountCodes: ['1700'],
            accounts: [{ accountCode: '1700', balance: 12_000 }],
          },
        });
      }
      return res;
    });
    const note = await waitFor(() => must(document.querySelector<HTMLElement>('[data-vat-opening]')));
    expect(note.textContent).not.toContain('1700');
  });
});

describe('Reports → VAT return and the Overview’s checklist', () => {
  it('shows one Download package and one VAT-guesses notice on the VAT return', async () => {
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q2`, async (call, res) => {
      if (isGet(call, `${FIN}/reports/vat`)) {
        const data = (await res.clone().json()) as Record<string, unknown>;
        return jsonAnswer({ ...data, vatGuesses: 2 });
      }
      if (isGet(call, `${FIN}/vat/filings`)) {
        const view = (await res.clone().json()) as FinanceVatFilingView;
        if (!view.readiness) throw new Error('the fixture gives the period a checklist');
        return jsonAnswer({ ...view, readiness: { ...view.readiness, vatGuesses: 2 } });
      }
      return res;
    });
    const card = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-period-readiness="2026-Q2"]')),
    );
    expect(card.querySelector('[data-readiness-item="vat-guesses"]')).toBeTruthy();
    expect(document.querySelector('[data-vat-guesses]')).toBeNull();
    expect(document.querySelectorAll('[data-export-package]')).toHaveLength(1);
  });

  it('links the Overview’s checklist to its VAT return, which counts the same VAT lines to decide', async () => {
    const first = open(`/finance?admin=${HOLD}`);
    const card = await waitFor(() => must(document.querySelector<HTMLElement>('[data-period-readiness]')));
    const period = must(card.dataset.periodReadiness);
    const title = must(card.querySelector<HTMLAnchorElement>('[data-readiness-open]'));
    expect(title.getAttribute('href')).toContain('report=vat');
    expect(title.getAttribute('href')).toContain(`period=${period}`);
    const review = must(card.querySelector<HTMLElement>('[data-readiness-item="review"]'));
    expect(within(review).getByRole('link').getAttribute('href')).toContain('report=vat');
    const overviewCount = review.textContent?.match(/\d+/)?.[0];
    first.app.unmount();

    open(`/finance/reports?admin=${HOLD}&report=vat&period=${period}`);
    const onReports = await waitFor(() =>
      must(
        document.querySelector<HTMLElement>(
          `[data-period-readiness="${period}"] [data-readiness-item="review"]`,
        ),
      ),
    );
    expect(onReports.textContent?.match(/\d+/)?.[0]).toBe(overviewCount);
  });
});
