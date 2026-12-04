/**
 * Finance's Opgaaf ICP and VAT limits in the web app:
 * - Reports → Opgaaf ICP from `FINANCE_ICP_MINOR`: goods and services, box 3b, the filings a period goes in, and the
 *   default period on the business's own ICP cadence.
 * - Reports → VAT return → the limits panel from `FINANCE_ICP_MINOR`: KOR, EU-KOR with its own quarter picker and €0
 *   rows, goods sent to private EU customers, and End KOR through `finance.korEnd` after the owner confirms.
 * - Overview notes opening today's period.
 * - Settings: the ICP, EU-KOR and foreign VAT fields, with the day a change counts from.
 * - The words of a sales draft held at the KOR limit.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration, VatThresholdsReport } from '@whombat/core';
import { FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { lookReasonText } from './lookWords';
import { euKorFirstQuarter } from './VatThresholds';

pinMockDate();

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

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
  options: {
    protocolMinor?: number;
    answer?: (call: RecordedCall, res: Response) => Response | Promise<Response>;
  } = {},
) {
  const minor = options.protocolMinor ?? FINANCE_ICP_MINOR;
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, options.answer);
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls };
}

describe('Reports → Opgaaf ICP', () => {
  it('hides the ICP segment below FINANCE_ICP_MINOR and renders goods, services, box 3b match & crossing quarter at FINANCE_ICP_MINOR', async () => {
    open(`/finance/reports?admin=${TRADE}&report=icp`, { protocolMinor: FINANCE_ICP_MINOR - 1 });
    await waitFor(() => expect(document.querySelector('[data-finance-report="profit_loss"]')).toBeTruthy());
    expect(document.querySelector('[data-report="icp"]')).toBeNull();
  });

  it('shows goods, services, box 3b match and the crossing quarter schedule on Reports → ICP', async () => {
    open(`/finance/reports?admin=${TRADE}&report=icp&period=2026-Q1`);
    await waitFor(() => expect(document.querySelector('[data-icp-hero]')).toBeTruthy());
    expect(document.querySelector('[data-icp-box3b-match="yes"]')).toBeTruthy();
    expect(document.querySelector('[data-icp-crossing-quarter="2026-Q1"]')).toBeTruthy();
    expect(document.querySelector('[data-icp-row="DE123456789"]')).toBeTruthy();
    expect(document.querySelector('[data-icp-row="XI987654321"]')).toBeTruthy();
    expect(document.querySelector('[data-icp-row="BE0456789012"]')).toBeTruthy();
    // The quarter isn't one filing: January and February go in one, March in its own, each with its date.
    const filings = [...document.querySelectorAll('[data-icp-filing]')].map((el) => [
      el.getAttribute('data-icp-filing'),
      el.getAttribute('data-icp-filing-due'),
    ]);
    expect(filings).toEqual([
      ['two_months', '2026-03-31'],
      ['month', '2026-04-30'],
    ]);
    expect(document.querySelector('[data-icp-due]')?.getAttribute('data-icp-due')).toBe('');
  });

  it('opens on the last period of the business’s own ICP cadence that is over', async () => {
    open(`/finance/reports?admin=${TRADE}&report=icp`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            ...data,
            administrations: data.administrations.map((a) =>
              a.id === TRADE ? { ...a, startDate: '2026-07-15', icpPeriod: 'quarter' } : a,
            ),
          });
        }
        return res;
      },
    });
    // Started this quarter: the quarter itself, not one of its months.
    await waitFor(() =>
      expect(document.querySelector('[data-icp-hero]')?.getAttribute('data-icp-period')).toBe('2026-Q3'),
    );
  });

  it('opens on the newest filing that is over once €50,000 made a quarterly filer file per month', async () => {
    open(`/finance/reports?admin=${TRADE}&report=icp`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            ...data,
            administrations: data.administrations.map((a) =>
              a.id === TRADE ? { ...a, startDate: '2025-01-01', icpPeriod: 'quarter' } : a,
            ),
          });
        }
        if (call.method === 'GET' && call.path.endsWith('/reports/icp')) {
          const data = (await res.clone().json()) as { period: string; cadence: object };
          // The quarter after one that passed €50,000 is filed per month; Settings still says quarterly.
          if (data.period !== '2026-Q3') return res;
          return jsonAnswer({
            ...data,
            cadence: {
              ...data.cadence,
              periodIsFiling: false,
              filings: [
                { kind: 'month', from: '2026-07-01', to: '2026-07-31', due: '2026-08-31' },
                { kind: 'month', from: '2026-08-01', to: '2026-08-31', due: '2026-09-30' },
                { kind: 'month', from: '2026-09-01', to: '2026-09-30', due: '2026-10-31' },
              ],
            },
          });
        }
        return res;
      },
    });
    // Today is 23 September: August is the newest filing that is over.
    await waitFor(() =>
      expect(document.querySelector('[data-icp-hero]')?.getAttribute('data-icp-period')).toBe('2026-08'),
    );
  });

  it('gives an empty period no date to file by', async () => {
    open(`/finance/reports?admin=${TRADE}&report=icp&period=2026-Q1`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/reports/icp')) {
          const data = (await res.clone().json()) as { hasSupplies: boolean; cadence: object };
          return jsonAnswer({
            ...data,
            hasSupplies: false,
            cadence: { ...data.cadence, periodIsFiling: true, due: '2026-04-30' },
          });
        }
        return res;
      },
    });
    await waitFor(() => expect(document.querySelector('[data-icp-hero]')).toBeTruthy());
    expect(document.querySelector('[data-icp-due]')?.getAttribute('data-icp-due')).toBe('');
    expect(document.querySelector('[data-icp-filings]')).toBeNull();
  });

  const emptyWith = (period: string, filings: object[]) =>
    open(`/finance/reports?admin=${TRADE}&report=icp&period=${period}`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/reports/icp')) {
          const data = (await res.clone().json()) as { hasSupplies: boolean; cadence: object };
          return jsonAnswer({
            ...data,
            hasSupplies: false,
            cadence: { ...data.cadence, periodIsFiling: false, due: null, filings },
          });
        }
        return res;
      },
    });

  it('lists no filings for an empty quarter filed per month', async () => {
    emptyWith('2026-Q2', [
      { kind: 'month', from: '2026-04-01', to: '2026-04-30', due: '2026-05-31' },
      { kind: 'month', from: '2026-05-01', to: '2026-05-31', due: '2026-06-30' },
      { kind: 'month', from: '2026-06-01', to: '2026-06-30', due: '2026-07-31' },
    ]);
    await waitFor(() => expect(document.querySelector('[data-icp-hero]')).toBeTruthy());
    expect(document.querySelector('[data-icp-filings]')).toBeNull();
  });

  it('keeps the filing an empty month lies inside', async () => {
    emptyWith('2026-05', [{ kind: 'quarter', from: '2026-04-01', to: '2026-06-30', due: '2026-07-31' }]);
    await waitFor(() => expect(document.querySelector('[data-icp-filings="1"]')).toBeTruthy());
    expect(document.querySelector('[data-icp-filing-due]')?.getAttribute('data-icp-filing-due')).toBe(
      '2026-07-31',
    );
  });
});

describe('Reports → VAT return thresholds & owner-confirmed End KOR', () => {
  it('hides VAT thresholds below FINANCE_ICP_MINOR', async () => {
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q1`, {
      protocolMinor: FINANCE_ICP_MINOR - 1,
    });
    await waitFor(() => expect(document.querySelector('[data-vat-hero]')).toBeTruthy());
    expect(document.querySelector('[data-vat-thresholds]')).toBeNull();
  });

  it('shows KOR, EU-KOR quarterly table (incl. €0 country), distance sales, and requires owner confirmation to End KOR', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance/reports?admin=${TRADE}&report=vat&period=2026-Q1`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/reports/thresholds')) {
          const data = (await res.clone().json()) as VatThresholdsReport;
          return jsonAnswer({
            ...data,
            kor: {
              ...data.kor,
              korActiveOnCrossing: true,
              korActiveToday: true,
              crossingSale: {
                entryId: 'fen_fx99',
                entryNumber: 42,
                entryDate: '2026-02-18',
                amount: 120_000,
                taxed: true,
              },
            },
            euKor: {
              ...data.euKor,
              enabled: true,
              quarterReport: { ...data.euKor.quarterReport, required: true },
            },
          });
        }
        return res;
      },
    });

    const card = await waitFor(() => {
      const el = document.querySelector('[data-vat-thresholds]') as HTMLElement | null;
      if (!el) throw new Error('thresholds card not rendered');
      return el;
    });
    expect(card.querySelector('[data-threshold-kor="exceeded"]')).toBeTruthy();
    expect(card.querySelector('[data-eu-kor-country="NL"]')).toBeTruthy();
    expect(card.querySelector('[data-eu-kor-country="DE"]')).toBeTruthy();
    expect(card.querySelector('[data-threshold-distance-sales]')).toBeTruthy();

    // Pressing End KOR opens the confirmation without ending anything yet.
    await user.click(card.querySelector('[data-kor-end-btn]') as HTMLElement);
    expect(calls.filter((c) => c.path.endsWith('/kor-end'))).toHaveLength(0);

    const confirmBtn = await waitFor(() => {
      const el = document.querySelector('[data-kor-end-confirm]') as HTMLElement | null;
      if (!el) throw new Error('confirm button missing');
      return el;
    });
    await user.click(confirmBtn);

    // KOR ends through its own command, from the crossing sale's day; the VAT setting isn't touched.
    await waitFor(() => {
      const end = calls.find(
        (c) => c.method === 'POST' && c.path.endsWith(`/administrations/${TRADE}/kor-end`),
      );
      expect(end?.body).toMatchObject({ crossingDay: '2026-02-18' });
    });
    expect(
      calls.filter((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${TRADE}`)),
    ).toHaveLength(0);
  });

  it('picks the EU-KOR quarter on its own and downloads that quarter’s CSV', async () => {
    const user = userEvent.setup();
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q3`);
    const card = await waitFor(() => {
      const el = document.querySelector('[data-eu-kor-quarter-table]') as HTMLElement | null;
      if (!el) throw new Error('EU-KOR table not rendered');
      return el;
    });
    expect(card.getAttribute('data-eu-kor-quarter-table')).toBe('2026-Q3');
    await user.selectOptions(
      document.querySelector('[data-eu-kor-quarter] select') as HTMLElement,
      '2026-Q2',
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-eu-kor-quarter-table]')?.getAttribute('data-eu-kor-quarter-table'),
      ).toBe('2026-Q2'),
    );
    // The VAT return itself stays on its own period.
    expect(document.querySelector('[data-vat-thresholds]')?.getAttribute('data-vat-thresholds')).toBe('2026');
  });

  it('keeps the quarters EU-KOR applied in after it ends, with their reports', async () => {
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q2`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/reports/thresholds')) {
          const data = (await res.clone().json()) as VatThresholdsReport;
          return jsonAnswer({
            ...data,
            euKor: {
              ...data.euKor,
              enabled: false,
              appliedQuarters: ['2026-Q1', '2026-Q2'],
              quarterReport: { ...data.euKor.quarterReport, required: true },
            },
          });
        }
        return res;
      },
    });
    await waitFor(() =>
      expect(
        document.querySelector('[data-eu-kor-quarter-table]')?.getAttribute('data-eu-kor-quarter-table'),
      ).toBe('2026-Q2'),
    );
    expect(document.querySelector('[data-eu-kor-ended]')).toBeTruthy();
    expect(document.querySelector('[data-eu-kor-csv]')).toBeTruthy();
    const options = [...document.querySelectorAll('[data-eu-kor-quarter] option')].map((o) =>
      o.getAttribute('value'),
    );
    expect(options).toEqual(['2026-Q1', '2026-Q2']);
  });

  it('opens a yearly filer’s EU-KOR report on the latest quarter that has ended', () => {
    expect(euKorFirstQuarter('2026', '2026-09-23')).toBe('2026-Q2');
    expect(euKorFirstQuarter('2026', '2026-02-10')).toBe('2026-Q1');
    expect(euKorFirstQuarter('2025', '2026-09-23')).toBe('2025-Q4');
    expect(euKorFirstQuarter('2026-08', '2026-09-23')).toBe('2026-Q3');
  });

  it('lists exempt sales and EU sales to check, and doesn’t say none were sold while some wait', async () => {
    const toCheck = {
      count: 1,
      amount: 180_000,
      entries: [{ entryId: 'fen_fx98', entryNumber: 41, entryDate: '2026-02-11', amount: 180_000 }],
    };
    open(`/finance/reports?admin=${HOLD}&report=vat&period=2026-Q1`, {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/reports/thresholds')) {
          const data = (await res.clone().json()) as VatThresholdsReport;
          return jsonAnswer({
            ...data,
            kor: {
              ...data.kor,
              exemptToCheck: toCheck,
              incomeToCheck: { ...toCheck, accounts: [{ code: '8900', name: 'Other income' }] },
            },
            distanceSales: {
              ...data.distanceSales,
              thisYear: 0,
              status: 'ok',
              optedForeign: false,
              foreignVat: false,
              byCountry: [],
              toCheck,
            },
          });
        }
        return res;
      },
    });
    await waitFor(() => expect(document.querySelector('[data-kor-exempt-to-check="1"]')).toBeTruthy());
    expect(document.querySelector('[data-distance-to-check="1"]')).toBeTruthy();
    // A list about an account names it and says where to tell what it holds.
    expect(document.querySelector('[data-kor-income-to-check="1"]')?.textContent).toContain(
      '8900 Other income',
    );
    expect(document.querySelector('[data-kor-income-to-check="1"]')?.textContent).toContain(
      'Settings → Finance → Accounts',
    );
    expect(document.querySelector('[data-distance-note]')?.getAttribute('data-distance-note')).toBe('ok');
  });
});

describe('Overview threshold notes & Settings BusinessForm ICP/EU-KOR fields', () => {
  it('shows calm threshold notes on Overview, each opening today’s period', async () => {
    open('/finance');
    await waitFor(() => expect(document.querySelector('[data-overview-thresholds]')).toBeTruthy());
    const link = (kind: string) =>
      document.querySelector(`[data-overview-threshold="${kind}"] a`)?.getAttribute('href') ?? '';
    expect(link('distance_sales')).toContain('period=2026-Q3');
    expect(link('distance_sales')).toContain('report=vat');
    expect(link('icp_goods')).toContain('report=icp');
    expect(link('icp_goods')).toContain('period=2026-Q3');
  });

  it('says when last year set off an EU-KOR or €10,000 note', async () => {
    open('/finance', {
      answer: async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/finance/overview')) {
          const data = (await res.clone().json()) as { businesses: { thresholds?: unknown[] }[] };
          const lastYear = { status: 'exceeded', amount: 0, year: 2026, previousYearExceeded: true };
          return jsonAnswer({
            ...data,
            businesses: data.businesses.map((b) =>
              b.thresholds
                ? {
                    ...b,
                    thresholds: [
                      { kind: 'eu_kor', limit: 10_000_000, ...lastYear },
                      { kind: 'distance_sales', limit: 1_000_000, ...lastYear },
                    ],
                  }
                : b,
            ),
          });
        }
        return res;
      },
    });
    await waitFor(() => expect(document.querySelector('[data-overview-threshold="eu_kor"]')).toBeTruthy());
    const text = (kind: string) => document.querySelector(`[data-overview-threshold="${kind}"]`)?.textContent;
    expect(text('eu_kor')).toContain('last year');
    expect(text('distance_sales')).toContain('last year');
  });

  it('hides ICP/EU-KOR fields in Settings below FINANCE_ICP_MINOR and saves them at FINANCE_ICP_MINOR', async () => {
    open(`/settings?tab=finance&admin=${HOLD}`, { protocolMinor: FINANCE_ICP_MINOR - 1 });
    await waitFor(() => expect(document.querySelector('[data-business-vat-schemes]')).toBeTruthy());
    expect(document.querySelector('[data-business-icp-kor]')).toBeNull();
  });

  it('edits ICP cadence, yearly permit, EU-KOR countries and distance-sales opt-in in Settings', async () => {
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
              icpPeriod: 'quarter',
              icpYearlyPermit: false,
              icpYearlyPermitDue: null,
              euKor: false,
              euKorCountries: [],
              distanceSalesForeignVat: false,
              distanceSalesOptedForeign: false,
            },
          });
        }
        return res;
      },
    });

    await waitFor(() => expect(document.querySelector('[data-business-icp-kor]')).toBeTruthy());
    await user.click(document.querySelector('[data-icp-yearly-permit]') as HTMLElement);
    await user.selectOptions(document.querySelector('[data-icp-period]') as HTMLElement, 'year');
    await user.type(document.querySelector('[data-icp-yearly-permit-due]') as HTMLElement, '2027-02-15');
    await user.click(document.querySelector('[data-eu-kor]') as HTMLElement);
    const countriesBox = await waitFor(() => {
      const el = document.querySelector('[data-eu-kor-countries]') as HTMLElement | null;
      if (!el) throw new Error('eu-kor countries box missing');
      return el;
    });
    await user.click(within(countriesBox).getByRole('button', { name: 'DE' }));
    // The choice below €10,000 is asked only once the business charges the customer's country's VAT.
    expect(document.querySelector('[data-distance-sales-opted]')).toBeNull();
    await user.click(document.querySelector('[data-distance-sales-foreign]') as HTMLElement);
    await user.click(document.querySelector('[data-distance-sales-opted]') as HTMLElement);
    await user.click(document.querySelector('button[type="submit"]') as HTMLElement);

    await waitFor(() => {
      const patch = calls.find((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${HOLD}`));
      expect(patch).toBeTruthy();
      expect(patch?.body).toMatchObject({
        changes: {
          icpPeriod: 'year',
          icpYearlyPermit: true,
          icpYearlyPermitDue: '2027-02-15',
          euKor: true,
          euKorCountries: ['DE'],
          distanceSalesForeignVat: true,
          distanceSalesOptedForeign: true,
        },
        // Kept with the day it counts from, so earlier periods keep the settings they had.
        effectiveFrom: '2026-09-23',
      });
    });
  });
});

describe('Settings → Accounts: what a revenue account holds', () => {
  const editAccount = async (code: string) => {
    const user = userEvent.setup();
    const group = (await screen.findByRole('heading', { name: 'Accounts' })).parentElement as HTMLElement;
    const row = (await within(group).findByText('Voorbeeld Holding B.V.')).closest('div')
      ?.parentElement as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByText(code));
    return { user, dialog };
  };

  it('asks for a revenue account at FINANCE_ICP_MINOR and saves the choice', async () => {
    const { calls } = open(`/settings?tab=finance`);
    const { user, dialog } = await editAccount('8000');
    const holds = within(dialog).getByLabelText('What it holds') as HTMLSelectElement;
    expect(holds.value).toBe('');
    expect([...holds.options].map((o) => o.value)).toEqual([
      '',
      'goods',
      'services',
      'digital_services',
      'rent',
      'financial',
      'not_sale',
    ]);
    await user.selectOptions(holds, 'goods');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const put = calls.find(
        (c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`),
      );
      expect(put?.body).toMatchObject({ accounts: [{ code: '8000', revenueKind: 'goods' }] });
    });
  });

  it('doesn’t ask below FINANCE_ICP_MINOR, and sends nothing for it', async () => {
    const { calls } = open(`/settings?tab=finance`, { protocolMinor: FINANCE_ICP_MINOR - 1 });
    const { user, dialog } = await editAccount('8000');
    expect(within(dialog).queryByLabelText('What it holds')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const put = calls.find(
        (c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`),
      );
      expect(put).toBeTruthy();
      expect((put?.body as { accounts: object[] } | undefined)?.accounts[0]).not.toHaveProperty(
        'revenueKind',
      );
    });
  });
});

describe('the words of a sales draft held at the KOR limit', () => {
  const t = (key: string, values?: Record<string, string | number>) => {
    let text = String((EN_FINANCE as Record<string, unknown>)[key] ?? key);
    for (const [k, v] of Object.entries(values ?? {})) text = text.replaceAll(`{${k}}`, String(v));
    return text;
  };
  const fmt = {
    money: (cents: number) => `€${(cents / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`,
    day: (date: string) => `day ${date}`,
  };
  const base = {
    code: 'kor_threshold_crossed' as const,
    turnoverBefore: 1_975_000,
    saleAmount: 50_000,
    limit: 2_000_000,
    effectiveFrom: '2026-09-16',
  };

  it('says what to do for the crossing sale, a later sale and an earlier one, with amounts and days as the page shows them', () => {
    const taxed = lookReasonText({ ...base, taxed: true, crossing: 'this' }, t, fmt);
    const untaxed = lookReasonText({ ...base, taxed: false, crossing: 'this' }, t, fmt);
    const after = lookReasonText(
      { ...base, taxed: false, crossing: 'after', crossingEntryNumber: 7 },
      t,
      fmt,
    );
    const later = lookReasonText({ ...base, taxed: true, crossing: 'later', crossingEntryNumber: 7 }, t, fmt);
    expect(taxed).toContain('€20,000');
    expect(taxed).toContain('day 2026-09-16');
    expect(taxed).toContain('End KOR');
    expect(untaxed).toContain('VAT');
    expect(untaxed).not.toContain('End KOR');
    expect(after).toContain('day 2026-09-16');
    expect(later).toContain('7');
    expect(new Set([taxed, untaxed, after, later]).size).toBe(4);
  });

  it('says a sale after KOR ended needs VAT', () => {
    const text = lookReasonText({ code: 'kor_ended_no_vat', endedOn: '2026-03-02' }, t, fmt);
    expect(text).toContain('day 2026-03-02');
    expect(text).toContain('VAT');
  });
});
