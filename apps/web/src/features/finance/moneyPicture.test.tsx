/**
 * Web tests for Finance's money picture row, *Why?* breakdown, foreign-currency-only bank balance, fixture per-business
 * *Keep aside*, *Complete up to {day}*, *Ready for your accountant* checklist with visible package download, and
 * Reports in 4 views with accountant sub-views, EU B2B ICP gating, VAT details fold, 70 % threshold hiding and
 * zero-net P&L line omission.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceBusinessFigures, FinanceVatFilingView, VatThresholdsReport } from '@whombat/core';
import { FINANCE_FOCUSED_REVIEW_MINOR, FINANCE_MONEY_PICTURE_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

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
  minor = FINANCE_MONEY_PICTURE_MINOR,
  answer?: (call: RecordedCall, response: Response) => Response | Promise<Response>,
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, answer);
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls, services };
}

describe('Overview money picture, completeness, foreign bank balances and per-business Keep aside', () => {
  it('shows Yours to spend, Keep aside (with rough tax estimate) and Coming in across all businesses, unfolds Why?, and fixes Trading Keep aside', async () => {
    const user = userEvent.setup();
    open('/finance');

    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-money-picture]');
      if (!el) throw new Error('money picture not rendered');
      return el;
    });

    const spendable = row.querySelector('[data-money-spendable]');
    const keepAside = row.querySelector('[data-money-keep-aside]');
    const comingIn = row.querySelector('[data-money-cell="comingIn"]') as HTMLAnchorElement | null;
    expect(spendable).toBeTruthy();
    expect(Number(keepAside?.getAttribute('data-money-keep-aside'))).toBeGreaterThan(0);
    expect(row.querySelector('[data-money-estimated]')).toBeTruthy();
    expect(comingIn?.getAttribute('href')).toContain('/finance/reports');
    expect(comingIn?.getAttribute('href')).toContain('report=open');

    // Why? unfolds the plain arithmetic lines.
    expect(row.querySelector('[data-money-why-panel]')).toBeNull();
    await user.click(row.querySelector('[data-money-why]') as HTMLButtonElement);
    const panel = row.querySelector('[data-money-why-panel]') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.querySelector('[data-money-why-row="bank"]')).toBeTruthy();
    expect(panel.querySelector('[data-money-why-row="vat"]')).toBeTruthy();
    expect(panel.querySelector('[data-money-why-row="tax-estimate"]')).toBeTruthy();
    expect(panel.querySelector('[data-money-why-row="bills"]')).toBeTruthy();
    expect(panel.querySelector('[data-money-why-row="total"]')).toBeTruthy();

    // Fixture bug fix: Example Trading shows €0 to keep aside + €214 VAT refund, never Holding's €1,361.
    const tradeCard = document.querySelector(`[data-finance-business="${TRADE}"]`) as HTMLElement;
    const tradeAside = tradeCard.querySelector('[data-set-aside]') as HTMLElement;
    expect(tradeAside.getAttribute('data-set-aside')).toBe('0');
    expect(tradeCard.querySelector('[data-set-aside-refund="21400"]')).toBeTruthy();

    // Holding shows Complete up to {day}; Trading shows Not complete yet with its one-line blocker.
    const holdCard = document.querySelector(`[data-finance-business="${HOLD}"]`) as HTMLElement;
    const holdComplete = holdCard.querySelector('[data-complete-up-to]');
    expect(holdComplete?.getAttribute('data-complete-up-to')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const tradeComplete = tradeCard.querySelector('[data-complete-up-to]');
    expect(tradeComplete?.getAttribute('data-complete-up-to')).toBe('none');
    expect(tradeComplete?.getAttribute('data-complete-blocker')).toBeTruthy();
  });

  it('shows No euro balance and the foreign currency balance on a EUR business with only a USD bank account', async () => {
    open(`/finance?admin=${HOLD}`, FINANCE_MONEY_PICTURE_MINOR, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
        const body = (await res.json()) as { businesses: FinanceBusinessFigures[] };
        return jsonAnswer({
          businesses: body.businesses.map((b) =>
            b.administrationId === HOLD
              ? {
                  ...b,
                  bank: {
                    amount: 0,
                    at: null,
                    accounts: 0,
                    unexplained: null,
                    withoutStatements: 0,
                    otherCurrencies: [
                      {
                        currency: 'USD',
                        amount: 125_000,
                        at: '2026-09-10',
                        accounts: 1,
                        withoutStatements: 0,
                      },
                    ],
                  },
                }
              : b,
          ),
        });
      }
      return res;
    });

    const bankTile = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-bank-foreign-only]');
      if (!el) throw new Error('foreign-only bank tile not rendered');
      return el;
    });
    expect(bankTile.textContent).toMatch(/No euro balance/i);
    expect(bankTile.textContent).toContain('1,250.00');
    expect(document.querySelector('[data-money-foreign-only]')?.textContent).toMatch(/No euro balance/i);
  });

  it('shows stale bank balance warning when statements are older than 7 days and renders Ready for your accountant on Overview', async () => {
    open(`/finance?admin=${HOLD}`, FINANCE_MONEY_PICTURE_MINOR, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
        const body = (await res.json()) as { businesses: FinanceBusinessFigures[] };
        return jsonAnswer({
          businesses: body.businesses.map((b) =>
            b.administrationId === HOLD
              ? {
                  ...b,
                  bank: {
                    amount: 2_841_250,
                    at: '2026-08-10',
                    accounts: 1,
                    unexplained: null,
                    withoutStatements: 0,
                  },
                  periodReadiness: {
                    period: '2026-Q3',
                    from: '2026-07-01',
                    to: '2026-09-30',
                    due: '2026-10-31',
                    packagePeriod: '2026-Q3',
                    filed: false,
                    statementsCovered: true,
                    statementGapsCount: 0,
                    noBankAccounts: false,
                    unexplainedPayments: 2,
                    waitingDocuments: 1,
                    reviewLines: 0,
                    hasAccountantFigures: true,
                    differencesOpen: 1,
                    vatGuesses: 3,
                    ready: false,
                  },
                }
              : b,
          ),
        });
      }
      return res;
    });

    // The balance's day sits with the spending figure, which drops its cents while the balance is old.
    const figure = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-money-figure]');
      if (!el?.querySelector('[data-money-stale="2026-08-10"]'))
        throw new Error('no stale day by the figure');
      return el;
    });
    expect(figure.querySelector('[data-money-spendable]')?.textContent).not.toMatch(/[.,]\d{2}$/);
    const readiness = document.querySelector('[data-period-readiness="2026-Q3"]') as HTMLElement;
    expect(readiness).toBeTruthy();
    expect(
      readiness.querySelector('[data-readiness-item="statements"]')?.getAttribute('data-readiness-ok'),
    ).toBe('1');
    expect(readiness.querySelector('[data-readiness-item="payments"]')?.textContent).toContain('2');
    expect(readiness.querySelector('[data-readiness-item="documents"]')?.textContent).toContain('1');
    expect(readiness.querySelector('[data-readiness-item="differences"]')?.textContent).toContain('1');
    expect(readiness.querySelector('[data-readiness-item="vat-guesses"]')?.textContent).toContain('3');
    expect(readiness.querySelector('[data-export-package="2026-Q3"]')).toBeTruthy();
  });

  it('opens the payment that stops a particular business before the next day', async () => {
    open('/finance', FINANCE_FOCUSED_REVIEW_MINOR, async (call, res) => {
      if (!call.path.endsWith('/finance/overview')) return res;
      const body = (await res.json()) as { businesses: FinanceBusinessFigures[] };
      return jsonAnswer({
        businesses: body.businesses.map((b) =>
          b.administrationId === HOLD
            ? {
                ...b,
                completeUpTo: {
                  upTo: '2026-03-14',
                  blocker: { kind: 'unexplained_payments', count: 1, firstDay: '2026-03-15' },
                },
                nextAction: { kind: 'payment', bankLineId: 'fbn_stopped' },
              }
            : b,
        ),
      });
    });
    const link = await waitFor(() => {
      const el = document.querySelector<HTMLAnchorElement>('[data-complete-up-to="2026-03-14"] a');
      if (!el) throw new Error('missing payment link');
      return el;
    });
    expect(link.href).toContain('admin=' + HOLD);
    expect(link.href).toContain('payment=fbn_stopped');
    await userEvent.setup().click(link);
    await waitFor(() => expect(document.querySelector('[data-finance-bank]')).toBeTruthy());
  });

  it.each(['missing', 'waiting', 'ready'])(
    'checks the return even with no questions left (%s)',
    async (state) => {
      open(
        '/finance/todo/review?admin=' + HOLD + '&needs=2026-Q1',
        FINANCE_FOCUSED_REVIEW_MINOR,
        async (call, res) => {
          if (call.path.endsWith('/finance/todo'))
            return jsonAnswer({
              items: [],
              nextCursor: null,
              counts: { ready: 0, look: 0, choice: 0, reading: 0 },
            });
          if (!call.path.endsWith('/finance/vat/filings')) return res;
          return jsonAnswer({
            ...(await res.json()),
            readiness: {
              period: '2026-Q1',
              from: '2026-01-01',
              to: '2026-03-31',
              due: '2026-04-30',
              packagePeriod: '2026-Q1',
              filed: false,
              statementsCovered: state === 'ready',
              statementGapsCount: state === 'ready' ? 0 : 1,
              noBankAccounts: false,
              unexplainedPayments: 0,
              waitingDocuments: 0,
              reviewLines: 0,
              hasAccountantFigures: false,
              differencesOpen: 0,
              vatGuesses: 0,
              ready: state === 'ready',
              ...(state === 'missing'
                ? {
                    missingStatement: {
                      bankAccountId: 'fbk_main',
                      name: 'Current',
                      from: '2026-03-25',
                      to: '2026-03-31',
                    },
                  }
                : {}),
              ...(state === 'waiting' ? { waitingForBank: true } : {}),
            },
          });
        },
      );
      const check = await waitFor(() => {
        const el = document.querySelector<HTMLElement>(
          '[data-review-done] [data-period-readiness="2026-Q1"]',
        );
        if (!el) throw new Error('checklist missing');
        return el;
      });
      expect(check.dataset.readinessReady).toBe(state === 'ready' ? '1' : '0');
      const link = check.querySelector<HTMLAnchorElement>('[data-readiness-item="statements"] a');
      if (state === 'missing') {
        const query = new URLSearchParams(link?.search);
        expect(Object.fromEntries(query)).toMatchObject({
          admin: HOLD,
          needs: '2026-Q1',
          bank: 'fbk_main',
          since: '2026-03-25',
          until: '2026-03-31',
        });
      } else expect(link).toBeNull();
      if (state === 'waiting') expect(check.querySelector('[data-tone="warn"]')).toBeNull();
    },
  );
  it('names payments set aside for the accountant and documents asking which business, never “every payment explained”', async () => {
    open(`/finance?admin=${HOLD}`, FINANCE_MONEY_PICTURE_MINOR, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
        const body = (await res.json()) as { businesses: FinanceBusinessFigures[] };
        return jsonAnswer({
          businesses: body.businesses.map((b) =>
            b.administrationId === HOLD
              ? {
                  ...b,
                  completeUpTo: {
                    upTo: null,
                    blocker: { kind: 'set_aside_payments', count: 2, firstDay: '2026-07-01' },
                  },
                  periodReadiness: {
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
                    setAsidePayments: 2,
                    waitingDocuments: 0,
                    unroutedDocuments: 4,
                    reviewLines: 0,
                    hasAccountantFigures: true,
                    differencesOpen: 0,
                    vatGuesses: 0,
                    ready: false,
                  },
                }
              : b,
          ),
        });
      }
      return res;
    });

    const readiness = await waitFor(() => {
      const el = document.querySelector('[data-period-readiness="2026-Q3"]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const payments = readiness.querySelector('[data-readiness-item="payments"]');
    expect(payments?.textContent).toContain('2');
    expect(payments?.textContent).toContain('accountant');
    expect(payments?.textContent).not.toContain('explained');
    // They can be seen on the accountant's list of the period.
    const seeThem = payments?.querySelector('a')?.getAttribute('href') ?? '';
    expect(seeThem).toContain('report=accountant');
    expect(seeThem).toContain('period=2026-Q3');
    const unrouted = readiness.querySelector('[data-readiness-item="unrouted-documents"]');
    expect(unrouted?.textContent).toContain('4');
    expect(unrouted?.querySelector('a')?.getAttribute('href')).toContain('admin=staging');
    // No “No documents waiting” tick above documents that still wait for a business.
    expect(readiness.querySelector('[data-readiness-item="documents"]')).toBeNull();
    const strip = document.querySelector('[data-complete-blocker="set_aside_payments"]');
    expect(strip?.textContent).toContain('accountant');
  });

  it('holds an own-books owner’s checklist up on payments left to decide, under a heading without an accountant', async () => {
    open(`/finance?admin=${HOLD}`, FINANCE_MONEY_PICTURE_MINOR, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/finance/administrations')) {
        const data = (await res.clone().json()) as { administrations: { id: string }[] };
        return jsonAnswer({
          ...data,
          administrations: data.administrations.map((a) =>
            a.id === HOLD ? { ...a, officialFiler: 'whombat' } : a,
          ),
        });
      }
      if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
        const body = (await res.json()) as { businesses: FinanceBusinessFigures[] };
        return jsonAnswer({
          businesses: body.businesses.map((b) =>
            b.administrationId === HOLD
              ? {
                  ...b,
                  periodReadiness: {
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
                    setAsidePayments: 2,
                    waitingDocuments: 0,
                    unroutedDocuments: 0,
                    reviewLines: 0,
                    hasAccountantFigures: false,
                    differencesOpen: 0,
                    vatGuesses: 0,
                    ready: false,
                  },
                }
              : b,
          ),
        });
      }
      return res;
    });

    const readiness = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-period-readiness="2026-Q3"]');
      if (!el?.querySelector('[data-readiness-heading="own"]')) throw new Error('no own-books heading');
      return el;
    });
    expect(readiness.textContent).not.toContain('Ready for your accountant');
    const payments = readiness.querySelector('[data-readiness-item="payments"]');
    expect(payments?.getAttribute('data-readiness-ok')).toBe('0');
    expect(payments?.textContent).toContain('decide');
    expect(payments?.querySelector('a')?.getAttribute('href')).toContain('report=accountant');
  });
});

/** The seeded overview with one business's bank replaced. */
function withBank(admin: string, bank: FinanceBusinessFigures['bank']) {
  return async (call: RecordedCall, res: Response) => {
    if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
      const body = (await res.json()) as { businesses: FinanceBusinessFigures[] };
      return jsonAnswer({
        businesses: body.businesses.map((b) => (b.administrationId === admin ? { ...b, bank } : b)),
      });
    }
    return res;
  };
}

describe('Yours to spend says what it leaves out', () => {
  it('works it out only from businesses whose bank is known and names the one left out', async () => {
    const user = userEvent.setup();
    open(
      '/finance',
      FINANCE_MONEY_PICTURE_MINOR,
      withBank(TRADE, { amount: 0, at: null, accounts: 1, unexplained: null, withoutStatements: 1 }),
    );
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-money-not-counted]');
      if (!el) throw new Error('no line naming the business left out');
      return el.closest('[data-money-picture]') as HTMLElement;
    });
    const left = row.querySelector('[data-money-not-counted]') as HTMLElement;
    expect(left.getAttribute('data-money-not-counted')).toBe(TRADE);
    expect(left.textContent).toContain('Example Trading');
    expect(left.querySelector('a[href*="/finance/import"]')).toBeTruthy();

    // Why? adds up only Holding's money, tax and bills, and says Trading isn't in it.
    await user.click(row.querySelector('[data-money-why]') as HTMLButtonElement);
    const panel = row.querySelector('[data-money-why-panel]') as HTMLElement;
    const spendable = Number(
      row.querySelector('[data-money-spendable]')?.getAttribute('data-money-spendable'),
    );
    const total = panel.querySelector('[data-money-why-row="total"]')?.textContent ?? '';
    expect(total.replace(/[^\d]/g, '')).toBe(String(Math.abs(spendable)));
    expect(panel.querySelector('[data-money-why-note="no_statements"]')?.textContent).toContain(
      'Example Trading',
    );
  });

  it('says when an account without statements isn’t counted, for one business', async () => {
    open(
      `/finance?admin=${TRADE}`,
      FINANCE_MONEY_PICTURE_MINOR,
      withBank(TRADE, {
        amount: 3_500_000,
        at: '2026-09-20',
        accounts: 2,
        unexplained: null,
        withoutStatements: 1,
        fromBooks: 500_000,
      }),
    );
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-money-accounts-not-counted]');
      if (!el) throw new Error('no line about the account without statements');
      return el;
    });
    expect(line.getAttribute('data-money-accounts-not-counted')).toBe('1');
    expect(line.querySelector('a[href*="/finance/import"]')).toBeTruthy();
    // The books' part never reaches Yours to spend.
    const spendable = Number(
      document.querySelector('[data-money-spendable]')?.getAttribute('data-money-spendable'),
    );
    expect(spendable).toBeLessThanOrEqual(3_000_000);
    // The bank tile says which part of its figure the books give.
    const tile = document.querySelector(`[data-finance-business="${TRADE}"] [data-finance-tile="bank"]`);
    expect(tile?.textContent).toContain('from the books');
  });

  it('keeps the books’ part on the bank tile beside a difference nobody explained', async () => {
    open(
      `/finance?admin=${TRADE}`,
      FINANCE_MONEY_PICTURE_MINOR,
      withBank(TRADE, {
        amount: 677_400,
        at: '2026-09-20',
        accounts: 2,
        unexplained: 4_500,
        withoutStatements: 1,
        fromBooks: 500_000,
      }),
    );
    const tile = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-finance-business="${TRADE}"] [data-finance-tile="bank"]`,
      );
      if (!el?.textContent?.includes('unexplained')) throw new Error('no unexplained line');
      return el;
    });
    expect(tile.textContent).toContain('5,000');
    expect(tile.textContent).toContain('from the books');
  });
});

describe('Simpler Reports: 4 views, accountant sub-views, ICP gating, VAT details fold, 70% thresholds and P&L zero-net', () => {
  it('shows 4 top-level report views, omits €0.00 P&L rows, and shows Opgaaf ICP only for EU B2B businesses', async () => {
    const user = userEvent.setup();
    const first = open(`/finance/reports?admin=${HOLD}`);

    const topNav = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-report-top-nav]');
      if (!el) throw new Error('top nav missing');
      return el;
    });
    const topButtons = within(topNav).getAllByRole('button');
    expect(topButtons).toHaveLength(4);

    // Profit and loss omits 4500 Printing and paper which netted to €0.00.
    await waitFor(() => expect(document.querySelector('[data-account="8000"]')).toBeTruthy());
    expect(document.querySelector('[data-account="4500"]')).toBeNull();

    // Open invoices labels sections "Money coming in" and "Bills to pay".
    await user.click(topNav.querySelector('[data-report="open"]') as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector('[data-open-items="receivable"]')).toBeTruthy());
    expect(document.querySelector('[data-open-items="receivable"]')?.textContent).toMatch(/Money coming in/i);
    expect(document.querySelector('[data-open-items="payable"]')?.textContent).toMatch(/Bills to pay/i);

    // For your accountant on Holding (no EU B2B sales): shows 4 sub-views and hides Opgaaf ICP.
    await user.click(topNav.querySelector('[data-report-group="accountant"]') as HTMLButtonElement);
    const subNav = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-accountant-subnav]');
      if (!el) throw new Error('subnav missing');
      return el;
    });
    expect(subNav.querySelector('[data-report-sub="accountant"]')).toBeTruthy();
    expect(subNav.querySelector('[data-report-sub="trial"]')).toBeTruthy();
    expect(subNav.querySelector('[data-report-sub="bookings"]')).toBeTruthy();
    expect(subNav.querySelector('[data-report-sub="compare"]')).toBeTruthy();
    await waitFor(() => expect(subNav.querySelector('[data-report-sub="icp"]')).toBeNull());
    first.app.unmount();

    // For your accountant on Trading (has EU B2B sales): shows Opgaaf ICP.
    open(`/finance/reports?admin=${TRADE}&report=accountant`);
    await waitFor(() =>
      expect(document.querySelector('[data-accountant-subnav] [data-report-sub="icp"]')).toBeTruthy(),
    );
  });

  it('keeps old report URLs working (?report=trial, ?report=compare, /finance/journal)', async () => {
    const a = open(`/finance/reports?admin=${HOLD}&report=trial`);
    await waitFor(() => expect(document.querySelector('[data-finance-report="trial"]')).toBeTruthy());
    expect(
      document
        .querySelector('[data-accountant-subnav] [data-report-sub="trial"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
    a.app.unmount();

    open(`/finance/journal?admin=${HOLD}`);
    await waitFor(() => expect(document.querySelector('[data-finance-report="bookings"]')).toBeTruthy());
  });

  it('shows Ready for your accountant checklist on VAT return, folds debit/credit preview behind Accounting details, and hides thresholds below 70%', async () => {
    const user = userEvent.setup();
    open(
      `/finance/reports?admin=${HOLD}&report=vat&period=2026-Q2`,
      FINANCE_MONEY_PICTURE_MINOR,
      async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/reports/thresholds')) {
          const data = (await res.json()) as VatThresholdsReport;
          return jsonAnswer({
            ...data,
            kor: {
              ...data.kor,
              thisYear: 500_000, // 25 % of €20,000 -> hidden
              status: 'ok',
              thisYearExceeded: false,
              previousYearExceeded: false,
              crossingSale: null,
              korEndedOn: null,
              needsVat: { count: 0, amount: 0, entries: [] },
              exemptToCheck: { count: 0, amount: 0, entries: [] },
              incomeToCheck: { count: 0, amount: 0, entries: [] },
              toReview: { count: 0, amount: 0, entries: [] },
            },
            euKor: {
              ...data.euKor,
              enabled: false,
              appliedQuarters: [],
              thisYear: 0,
              status: 'ok',
              thisYearExceeded: false,
              previousYearExceeded: false,
            },
            distanceSales: {
              ...data.distanceSales,
              thisYear: 100_000, // 10 % of €10,000 -> hidden
              status: 'ok',
              thisYearExceeded: false,
              previousYearExceeded: false,
              optedForeign: false,
              foreignVat: false,
              toCheck: { count: 0, amount: 0, entries: [] },
            },
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/finance/vat/filings')) {
          const view = (await res.json()) as FinanceVatFilingView;
          return jsonAnswer({
            ...view,
            readiness: {
              period: '2026-Q2',
              from: '2026-04-01',
              to: '2026-06-30',
              due: '2026-07-31',
              packagePeriod: '2026-Q2',
              filed: false,
              statementsCovered: true,
              statementGapsCount: 0,
              noBankAccounts: false,
              unexplainedPayments: 0,
              waitingDocuments: 0,
              reviewLines: 0,
              hasAccountantFigures: true,
              differencesOpen: 0,
              vatGuesses: 1,
              ready: true,
            },
          });
        }
        return res;
      },
    );

    const readiness = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-period-readiness="2026-Q2"]');
      if (!el) throw new Error('readiness card missing');
      return el;
    });
    expect(readiness.getAttribute('data-readiness-ready')).toBe('1');
    expect(readiness.querySelector('[data-readiness-item="vat-guesses"]')?.textContent).toContain('1');
    // One Download package for the period: the page's bar has it, so the checklist doesn't repeat it.
    expect(readiness.querySelector('[data-export-package]')).toBeNull();
    expect(document.querySelectorAll('[data-export-package="2026-Q2"]')).toHaveLength(1);

    // Debit/credit table is folded until Accounting details is clicked.
    const filingCard = document.querySelector('[data-vat-filing="open"]') as HTMLElement;
    expect(filingCard.querySelector('[data-vat-preview="lines"]')).toBeNull();
    await user.click(filingCard.querySelector('[data-vat-accounting-details]') as HTMLButtonElement);
    expect(filingCard.querySelector('[data-vat-preview="lines"]')).toBeTruthy();

    // All three thresholds are below 70 % and have no warnings -> threshold card stays hidden.
    expect(document.querySelector('[data-vat-thresholds]')).toBeNull();
  });
});
