/**
 * Finance fits the owner it is for: *Yours to spend*'s *Why?* describes only the businesses in its sum and asks for
 * statements only where an account lacks them, keeping the way to newer ones for an old balance; an owner who keeps the
 * books meets no accountant-only lines in *Ready to file*, the Overview's footer, a supplier card or the VAT notes;
 * *See them* shows the payments it counts (a yearly return's on its calendar year), each with a way to its booking,
 * above a year-end form not due yet; Settings and the guided start offer “I'll ask my accountant” only while an
 * accountant keeps the books, Settings presses “I don't know yet” only while it gives the books' first day, and step 4
 * follows step 1's choice at once; the accountant email asks for VAT returns only from a business that files them; and
 * the Overview's card says each thing once, with no line led by a dot. Checks facts (ids, links, attributes, short key
 * words), never long sentences.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  FinanceAdministration,
  FinanceBusinessFigures,
  FinancePeriodReadiness,
  FinanceSetupFact,
  FinanceTodoList,
} from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

// In the last quarter of the fixture world's first fiscal year, so its year-end checklist is open, and early.
pinMockDate(new Date('2026-11-16T09:22:00.000Z'));

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

function must<T>(value: T | null | undefined, label = 'element'): T {
  if (value == null) throw new Error(`missing ${label}`);
  return value;
}

type Answer = (call: RecordedCall, res: Response, url: URL) => Response | Promise<Response>;

/** The seeded world, its answers changed by `answer`; `urls` keeps every address the app read, with its query. */
function open(path: string, answer?: Answer) {
  const base = recordingWorld({ finance: 'seeded' });
  const urls: URL[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    urls.push(url);
    const res = await base.fetch(input, init);
    if (!answer) return res;
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    return answer({ method, path: url.pathname.replace('/api/v1', ''), body: undefined }, res, url);
  });
  const app = renderApp(path, mockedServices(fetch));
  return { app, calls: base.calls, urls };
}

const isGet = (call: RecordedCall, end: string) => call.method === 'GET' && call.path.endsWith(end);

/** Changes the businesses as the box lists them. */
async function admins(res: Response, change: (a: FinanceAdministration) => FinanceAdministration) {
  const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
  return jsonAnswer({ ...data, administrations: data.administrations.map(change) });
}

/** Changes each business's Overview figures. */
async function figures(
  res: Response,
  change: (b: FinanceBusinessFigures) => FinanceBusinessFigures,
): Promise<Response> {
  const body = (await res.clone().json()) as { businesses: FinanceBusinessFigures[] };
  return jsonAnswer({ ...body, businesses: body.businesses.map(change) });
}

const readiness = (over: Partial<FinancePeriodReadiness>): FinancePeriodReadiness => ({
  period: '2026-Q3',
  from: '2026-07-01',
  to: '2026-09-30',
  due: '2026-10-31',
  packagePeriod: '2026-Q3',
  filed: false,
  statementsCovered: true,
  statementGapsCount: 0,
  noBankAccounts: false,
  unexplainedPayments: 0,
  setAsidePayments: 0,
  waitingDocuments: 0,
  unroutedDocuments: 0,
  reviewLines: 0,
  hasAccountantFigures: false,
  differencesOpen: 0,
  vatGuesses: 2,
  ready: true,
  ...over,
});

async function found(selector: string): Promise<HTMLElement> {
  return waitFor(() => must(document.querySelector<HTMLElement>(selector), selector));
}

describe('Yours to spend describes only the businesses in it', () => {
  it('leaves a business without statements out of Why?, with its VAT refund and later bills', async () => {
    const user = userEvent.setup();
    open('/finance', async (call, res) => {
      if (!isGet(call, `${FIN}/overview`)) return res;
      return figures(res, (b) => {
        const aside = b.setAside ?? { amount: 0, vat: 0, vatRefund: 0, assessments: [] };
        return b.administrationId === TRADE
          ? {
              ...b,
              bank: { amount: 0, at: null, accounts: 1, unexplained: null, withoutStatements: 1 },
              setAside: { ...aside, vatRefund: 21_400 },
              payable: { amount: 400_000, invoices: 3, counterparties: 1 },
              payableDueSoon: { amount: 100_000, invoices: 1, counterparties: 1 },
            }
          : {
              ...b,
              setAside: { ...aside, vatRefund: 0 },
              payable: b.payableDueSoon ?? b.payable,
            };
      });
    });
    const row = (await found('[data-money-not-counted]')).closest('[data-money-picture]') as HTMLElement;
    await user.click(must(row.querySelector<HTMLButtonElement>('[data-money-why]')));
    const panel = must(row.querySelector<HTMLElement>('[data-money-why-panel]'));
    expect(panel.querySelector('[data-money-why-note="no_statements"]')?.textContent).toContain(
      'Example Trading',
    );
    // Trading's refund and later bills aren't the sum's.
    expect(panel.querySelector('[data-money-why-note="vat-refund"]')).toBeNull();
    expect(panel.querySelector('[data-money-why-note="bills-later"]')).toBeNull();
    expect(panel.textContent).not.toContain('214');
  });

  it('asks for statements only where an account lacks them', async () => {
    const usd = {
      amount: 0,
      at: null,
      accounts: 0,
      unexplained: null,
      withoutStatements: 0,
      otherCurrencies: [
        { currency: 'USD' as const, amount: 125_000, at: '2026-11-10', accounts: 1, withoutStatements: 0 },
      ],
    };
    // One business without a bank account, the other with only a dollar one: no balance in euros, nothing to add.
    const first = open('/finance', async (call, res) => {
      if (!isGet(call, `${FIN}/overview`)) return res;
      return figures(res, (b) => ({ ...b, bank: b.administrationId === HOLD ? null : usd }));
    });
    const cell = (await found('[data-money-foreign-only]')).closest('[data-money-cell]') as HTMLElement;
    expect(cell.querySelector('[data-money-no-statements]')).toBeNull();
    expect(cell.querySelector('a[href*="/finance/import"]')).toBeNull();
    first.app.unmount();

    // One counted, the other without a bank account: named as left out, without a way to statements it can't have.
    open('/finance', async (call, res) => {
      if (!isGet(call, `${FIN}/overview`)) return res;
      return figures(res, (b) => (b.administrationId === TRADE ? { ...b, bank: null } : b));
    });
    const left = await found('[data-money-not-counted]');
    expect(left.getAttribute('data-money-not-counted')).toBe(TRADE);
    expect(left.querySelector('a[href*="/finance/import"]')).toBeNull();
  });

  it('keeps the way to newer statements for an old balance beside a business without a bank account', async () => {
    open('/finance', async (call, res) => {
      if (!isGet(call, `${FIN}/overview`)) return res;
      return figures(res, (b) =>
        b.administrationId === TRADE
          ? { ...b, bank: null }
          : { ...b, bank: b.bank ? { ...b.bank, at: '2026-10-01', withoutStatements: 0 } : b.bank },
      );
    });
    const cell = (await found('[data-money-not-counted]')).closest('[data-money-cell]') as HTMLElement;
    expect(cell.querySelector('a[href*="/finance/import"]')).not.toBeNull();
  });
});

describe('An owner who keeps the books', () => {
  const ownBooks =
    (filer: 'whombat' | 'accountant', over: Partial<FinancePeriodReadiness>): Answer =>
    async (call, res) => {
      if (isGet(call, `${FIN}/administrations`))
        return admins(res, (a) => (a.id === HOLD ? { ...a, officialFiler: filer } : a));
      if (isGet(call, `${FIN}/overview`))
        return figures(res, (b) =>
          b.administrationId === HOLD ? { ...b, periodReadiness: readiness(over) } : b,
        );
      return res;
    };

  it('meets no accountant-only lines in Ready to file', async () => {
    const first = open(`/finance?admin=${HOLD}`, ownBooks('whombat', {}));
    const list = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-period-readiness="2026-Q3"]');
      if (!el?.querySelector('[data-readiness-heading="own"]')) throw new Error('no own-books heading');
      return el;
    });
    // No accountant's figures and nothing different: no row about them.
    expect(list.querySelector('[data-readiness-item="differences"]')).toBeNull();
    const guesses = must(list.querySelector<HTMLElement>('[data-readiness-item="vat-guesses"]'));
    expect(guesses.textContent).toMatch(/\b2\b/);
    expect(guesses.textContent).not.toMatch(/accountant/i);
    first.app.unmount();

    // Differences found still show, and an accountant's business keeps its row and words.
    const second = open(`/finance?admin=${HOLD}`, ownBooks('whombat', { differencesOpen: 1, ready: false }));
    expect((await found('[data-readiness-item="differences"]')).dataset.readinessOk).toBe('0');
    second.app.unmount();
    open(`/finance?admin=${HOLD}`, ownBooks('accountant', {}));
    expect((await found('[data-readiness-item="differences"]')).textContent).toMatch(/accountant/i);
    expect(document.querySelector('[data-readiness-item="vat-guesses"]')?.textContent).toMatch(/accountant/i);
  });

  it('meets no accountant on the Overview, a supplier card or the VAT pages, unlike an owner with one', async () => {
    const user = userEvent.setup();
    openTodoFolds();
    for (const filer of ['whombat', 'accountant'] as const) {
      const words = filer === 'whombat' ? /^(?!.*accountant)/is : /accountant/i;
      const own: Answer = async (call, res) => {
        if (isGet(call, `${FIN}/administrations`))
          return admins(res, (a) => ({ ...a, officialFiler: filer }));
        if (isGet(call, '/reports/accountant') || isGet(call, '/reports/vat'))
          return jsonAnswer({ ...(await res.clone().json()), vatGuesses: 2 });
        if (isGet(call, '/vat/filings')) {
          const { readiness: _, ...view } = await res.clone().json();
          return jsonAnswer({ ...view, accountantItems: 2 });
        }
        return res;
      };
      // The Overview's footer.
      let app = open(`/finance?admin=${HOLD}`, own).app;
      await waitFor(() =>
        expect(document.querySelector('[data-overview-shadow]')?.textContent).toMatch(words),
      );
      app.unmount();
      // A supplier card's choice left to sort out, as a payment of that business names it, and what it does.
      app = open('/finance/todo', own).app;
      const card = await found(`[data-supplier-card="${TRADE}:fcp_fxcloud"]`);
      const later = must(card.querySelector<HTMLElement>('[data-supplier-choice="for_accountant"]'));
      expect(later.textContent).toMatch(words);
      await user.click(later);
      const effect = must(card.querySelector('[data-supplier-effect]')).textContent ?? '';
      expect(effect).toMatch(words);
      // Nothing asks about a supplier's invoices again, so its effect promises no later decision.
      expect(effect).not.toMatch(/until you decide/);
      app.unmount();
      // The accountant's list and the VAT return say who checks the guessed VAT; the return's items too.
      app = open(`/finance/reports?admin=${HOLD}&report=accountant&period=2026-Q3`, own).app;
      expect((await found('[data-acct-vat-guesses]')).textContent).toMatch(words);
      app.unmount();
      app = open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q3`, own).app;
      expect((await found('[data-vat-guesses]')).textContent).toMatch(words);
      expect((await found('[data-vat-accountant-items]')).textContent).toMatch(words);
      app.unmount();
    }
  });

  it('offers “I’ll ask my accountant” for VAT in Settings only while an accountant keeps the books', async () => {
    const user = userEvent.setup();
    const { calls } = open('/settings?tab=finance&admin=new');
    await user.type(await screen.findByLabelText(/Legal name/i), 'Studio Voorbeeld B.V.');
    await user.click(await found('[data-vat-filing="ask"]'));
    const filers = document.querySelectorAll<HTMLInputElement>('input[name="official-filer"]');
    await user.click(must(filers[1], 'You'));
    // Nobody to ask once the owner files: the choice goes, and the plain default is chosen again.
    expect(document.querySelector('[data-vat-filing="ask"]')).toBeNull();
    expect(document.querySelector('[data-vat-filing="returns"]')?.getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === `${FIN}/administrations`)).toBe(true),
    );
    const created = calls.find((c) => c.method === 'POST' && c.path === `${FIN}/administrations`);
    expect(created?.body).toMatchObject({ officialFiler: 'whombat', vatFiling: 'returns' });
  });

  it('sees “I don’t know yet” pressed in Settings only while the books start on the day it gives', async () => {
    const user = userEvent.setup();
    open('/settings?tab=finance&admin=new');
    await user.type(await screen.findByLabelText(/Legal name/i), 'Studio Voorbeeld B.V.');
    const unknown = await screen.findByRole('button', { name: /know yet/i });
    expect(unknown.getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText(/Books start on/i), { target: { value: '2026-07-01' } });
    expect(unknown.getAttribute('aria-pressed')).toBe('false');
    await user.click(unknown);
    expect(unknown.getAttribute('aria-pressed')).toBe('true');
  });

  it('sees step 4 about their own starting figures as soon as they pick Me, before the business is saved', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { fetch } = recordingWorld({ finance: 'new' });
    await fetch(`http://whombat.test/api/v1${FIN}/enabled`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    renderApp('/finance', mockedServices(fetch));
    const step4 = await found('[data-start-step="accountant"]');
    expect(step4.textContent).toMatch(/accountant/i);
    const filers = document.querySelectorAll<HTMLInputElement>('input[name="start-official-filer"]');
    await user.click(must(filers[1], 'Me'));
    const after = must(document.querySelector<HTMLElement>('[data-start-step="accountant"]'));
    expect(after.textContent).toMatch(/starting figures/i);
    expect(after.textContent).not.toMatch(/accountant/i);
  });
});

describe('See them shows the payments it counts', () => {
  it('opens the accountant’s list on the VAT period’s own days, across the fiscal year’s first day', async () => {
    // A fiscal year from May: the second quarter's April belongs to the year before.
    const { urls } = open(
      `/finance/reports?admin=${HOLD}&report=accountant&period=2026-Q2`,
      async (call, res) =>
        isGet(call, `${FIN}/administrations`)
          ? admins(res, (a) => (a.id === HOLD ? { ...a, fiscalYearStartMonth: 5 } : a))
          : res,
    );
    await found('[data-finance-accountant]');
    const read = must(urls.findLast((u) => u.pathname.endsWith('/reports/accountant')));
    expect(read.searchParams.get('from')).toBe('2026-04-01');
    expect(read.searchParams.get('to')).toBe('2026-06-30');
  });

  it('opens a yearly VAT return’s list on its calendar year, not the fiscal year of the same number', async () => {
    const user = userEvent.setup();
    // Yearly VAT returns and a fiscal year from May: the 2026 return counts January to December 2026.
    const { urls } = open(`/finance?admin=${HOLD}`, async (call, res) => {
      if (isGet(call, `${FIN}/administrations`))
        return admins(res, (a) => (a.id === HOLD ? { ...a, fiscalYearStartMonth: 5, vatPeriod: 'year' } : a));
      if (isGet(call, `${FIN}/overview`))
        return figures(res, (b) =>
          b.administrationId === HOLD
            ? {
                ...b,
                periodReadiness: readiness({
                  period: '2026',
                  from: '2026-01-01',
                  to: '2026-12-31',
                  packagePeriod: '2026',
                  setAsidePayments: 1,
                }),
              }
            : b,
        );
      return res;
    });
    await user.click(await found('[data-readiness-set-aside]'));
    await found('[data-finance-accountant]');
    const read = must(urls.findLast((u) => u.pathname.endsWith('/reports/accountant')));
    expect(read.searchParams.get('from')).toBe('2026-01-01');
  });

  it('downloads a yearly VAT return’s package on its calendar year, and names a monthly return’s quarter', async () => {
    const user = userEvent.setup();
    const withReadiness =
      (over: Partial<FinancePeriodReadiness>, vatPeriod: FinanceAdministration['vatPeriod']): Answer =>
      async (call, res) => {
        if (isGet(call, `${FIN}/administrations`))
          return admins(res, (a) => (a.id === HOLD ? { ...a, fiscalYearStartMonth: 5, vatPeriod } : a));
        if (isGet(call, `${FIN}/overview`))
          return figures(res, (b) =>
            b.administrationId === HOLD ? { ...b, periodReadiness: readiness(over) } : b,
          );
        return res;
      };
    const yearly = open(
      `/finance?admin=${HOLD}`,
      withReadiness({ period: '2026', from: '2026-01-01', to: '2026-12-31', packagePeriod: '2026' }, 'year'),
    );
    const opened = vi
      .spyOn(must(yearly.app.services.client.session), 'openResource')
      .mockRejectedValue(new Error('no package here'));
    const button = await found('[data-readiness-package]');
    // The package is the checklist's own year, so the button names no other days.
    expect(button.textContent).not.toContain('–');
    await user.click(button);
    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect(opened.mock.calls[0]?.[0]).toMatchObject({
      op: 'finance.exportsPackage',
      input: { query: { administrationId: HOLD, period: '2026', vatYear: true } },
    });
    yearly.app.unmount();

    open(
      `/finance?admin=${HOLD}`,
      withReadiness(
        { period: '2026-07', from: '2026-07-01', to: '2026-07-31', packagePeriod: '2026-Q3' },
        'month',
      ),
    );
    expect((await found('[data-readiness-package]')).textContent).toContain('30 Sep');
  });

  it('names both years of a fiscal year across two, and forgets a yearly return’s year on another business', async () => {
    const user = userEvent.setup();
    const { app } = open(
      `/finance/reports?admin=${HOLD}&report=accountant&period=%222026%22&vatYear=true`,
      async (call, res) =>
        isGet(call, `${FIN}/administrations`) ? admins(res, (a) => ({ ...a, fiscalYearStartMonth: 5 })) : res,
    );
    await found('[data-finance-accountant]');
    const picker = within(await found('[data-finance-report]')).getByRole('combobox', { name: /period/i });
    const year2025 = must(
      [...(picker as HTMLSelectElement).options].find((o) => o.value === '2025'),
      'fiscal year 2025',
    );
    expect(year2025.textContent).toMatch(/2025.*2026/);

    await user.selectOptions(
      must(document.querySelector<HTMLSelectElement>('[data-business-select]')),
      TRADE,
    );
    await waitFor(() => expect(app.location()).toContain(TRADE));
    expect(app.location()).not.toContain('vatYear');
  });

  it('gives a payment waiting on suspense a way to its booking', async () => {
    open(`/finance/reports?admin=${HOLD}&report=accountant&period=2026-Q3`, async (call, res) => {
      if (!isGet(call, '/reports/accountant')) return res;
      const report = (await res.clone().json()) as { items: unknown[] };
      return jsonAnswer({
        ...report,
        items: [
          {
            kind: 'suspense_open',
            entryId: 'fen_fxwaits',
            entryNumber: 41,
            entryDate: '2026-08-04',
            bankLineId: 'fbn_fxwaits',
            accountCode: '1990',
            accountName: 'To sort out',
            debit: 12_100,
            credit: 0,
            counterpartyName: 'Example Cloud Ltd',
            description: 'Example Cloud Ltd',
            answer: 'decide_later',
            isFallback: false,
          },
        ],
      });
    });
    const row = await found('[data-acct-kind="suspense_open"]');
    const link = must(row.querySelector<HTMLAnchorElement>('a'), 'link');
    expect(link.getAttribute('href')).toContain('report=bookings');
    expect(link.getAttribute('href')).toContain('2026-08');
  });

  it('puts a year-end form that isn’t due yet below the list', async () => {
    open(`/finance/reports?report=accountant&admin=${HOLD}&period=%222026%22`);
    const card = await found('[data-year-end="2026"]');
    expect(card.querySelector('[data-year-end-early]')).not.toBeNull();
    const list = await found('[data-finance-accountant]');
    expect(list.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('The accountant email', () => {
  const opening: FinanceSetupFact = {
    kind: 'opening_balance',
    administrationId: HOLD,
    key: 'opening_balance',
    startDate: '2026-01-01',
  };
  const withVat =
    (vatFiling: FinanceAdministration['vatFiling']): Answer =>
    async (call, res, url) => {
      if (isGet(call, `${FIN}/administrations`))
        return admins(res, (a) => (a.id === HOLD ? { ...a, vatFiling } : a));
      if (isGet(call, `${FIN}/todo`)) {
        const data = (await res.clone().json()) as FinanceTodoList;
        const only = url.searchParams.get('administrationId');
        return jsonAnswer({ ...data, setup: !only || only === HOLD ? [opening] : [] });
      }
      return res;
    };

  it('asks for VAT returns already filed only from a business that files them', async () => {
    const first = open('/finance/setup', withVat('returns'));
    expect((await found('[data-accountant-email]')).textContent).toMatch(/already filed/);
    first.app.unmount();

    const second = open('/finance/setup', withVat('kor'));
    expect((await found('[data-accountant-email]')).textContent).not.toMatch(/already filed/);
    second.app.unmount();

    // To do's setup row writes the same email.
    const user = userEvent.setup();
    openTodoFolds();
    open('/finance/todo', withVat('exempt'));
    const row = await found('[data-setup="opening_balance"]');
    await user.click(must(row.querySelector<HTMLButtonElement>('[data-setup-email]')));
    expect(must(row.querySelector<HTMLElement>('[data-accountant-email]')).textContent).not.toMatch(
      /already filed/,
    );
  });
});

describe('The Overview card says each thing once, with no line led by a dot', () => {
  it('keeps the books’ part on the bank tile, not again under Why?', async () => {
    const user = userEvent.setup();
    open(`/finance?admin=${TRADE}`, async (call, res) =>
      isGet(call, `${FIN}/overview`)
        ? figures(res, (b) =>
            b.administrationId === TRADE
              ? {
                  ...b,
                  bank: {
                    amount: 677_400,
                    at: '2026-11-10',
                    accounts: 2,
                    unexplained: 4_500,
                    withoutStatements: 1,
                    fromBooks: 500_000,
                  },
                  result: { ...b.result, waitingPayments: 1 },
                }
              : b,
          )
        : res,
    );
    const card = (await found(`[data-finance-business="${TRADE}"] [data-finance-tile="bank"]`)).closest(
      `[data-finance-business="${TRADE}"]`,
    ) as HTMLElement;
    expect(card.querySelector('[data-finance-tile="bank"]')?.textContent).toContain('from the books');
    await user.click(must(card.querySelector<HTMLButtonElement>('[data-business-why]')));
    const panel = must(card.querySelector<HTMLElement>('[data-business-why-panel]'));
    expect(panel.textContent).not.toContain('from the books');
  });

  it('puts what follows a dot on a part of its own, so a wrapped line never starts with one', async () => {
    open(`/finance?admin=${HOLD}`, async (call, res) =>
      isGet(call, `${FIN}/overview`)
        ? figures(res, (b) =>
            b.administrationId === HOLD && b.vat
              ? {
                  ...b,
                  vat: { ...b.vat, toReview: 2 },
                  nextDeadline: {
                    kind: 'vat',
                    period: '2026-Q4',
                    dueDate: '2027-01-31',
                    dateSource: 'notice',
                    filer: 'accountant',
                    weekend: true,
                    payByDate: '2027-01-29',
                    overdue: false,
                    daysUntil: 76,
                  },
                }
              : b,
          )
        : res,
    );
    const decide = await found(`[data-finance-business="${HOLD}"] [data-overview-vat-decide]`);
    expect(decide.textContent?.trim()).toMatch(/^2\b/);
    const day = await found(`[data-finance-business="${HOLD}"] [data-overview-deadline-day]`);
    expect(day.textContent?.trim()).toMatch(/^31 Jan/);
    // Inside the day's part, a dot before who files keeps to the end of its line.
    expect(day.textContent).toContain('·');
    expect(day.textContent).not.toMatch(/ ·/);
    // The dots between them are their own, hidden from screen readers, so a phone can drop them.
    const row = must(day.closest<HTMLElement>('[data-overview-deadline]'));
    for (const el of [decide.parentElement, row]) {
      for (const sep of within(must(el)).queryAllByText('·'))
        expect(sep.getAttribute('aria-hidden')).toBe('true');
    }
  });
});

describe('The Overview card’s Why? says whole sentences', () => {
  it('names the figure each line is about, and no accountant for an owner who keeps the books', async () => {
    const user = userEvent.setup();
    for (const filer of ['whombat', 'accountant'] as const) {
      const { app } = open(`/finance?admin=${HOLD}`, async (call, res) => {
        if (isGet(call, `${FIN}/administrations`))
          return admins(res, (a) =>
            a.id === HOLD ? { ...a, officialFiler: filer, vatCashScheme: true } : a,
          );
        if (isGet(call, `${FIN}/overview`))
          return figures(res, (b) =>
            b.administrationId === HOLD && b.vat
              ? {
                  ...b,
                  bank: {
                    amount: 100_000,
                    at: '2026-11-10',
                    accounts: 2,
                    unexplained: 4_500,
                    withoutStatements: 1,
                  },
                  result: { ...b.result, beforeCorporateTax: true, waitingPayments: 2 },
                  vat: { ...b.vat, due: '2027-01-31' },
                }
              : b,
          );
        return res;
      });
      const card = (await found(`[data-finance-business="${HOLD}"] [data-business-why]`)).closest(
        `[data-finance-business="${HOLD}"]`,
      ) as HTMLElement;
      await user.click(must(card.querySelector<HTMLButtonElement>('[data-business-why]')));
      const panel = must(card.querySelector<HTMLElement>('[data-business-why-panel]'));
      const lines = [...panel.querySelectorAll('li')].map((li) => li.textContent?.trim() ?? '');
      // The weekend, the cash scheme, corporate tax and the account without statements, among them.
      expect(lines.length).toBeGreaterThanOrEqual(5);
      for (const line of lines) expect(line, line).toMatch(/^[A-Z0-9].*\.$/);
      expect(lines.some((l) => /weekend/.test(l) && /VAT/.test(l))).toBe(true);
      expect(lines.some((l) => /invoice date/.test(l) && /VAT/.test(l))).toBe(true);
      expect(lines.some((l) => /corporate tax/.test(l) && /result/i.test(l))).toBe(true);
      if (filer === 'whombat')
        expect(lines, lines.join(' | ')).not.toContainEqual(expect.stringMatching(/accountant/i));
      else expect(panel.textContent).toMatch(/accountant/i);
      app.unmount();
    }
  });
});
