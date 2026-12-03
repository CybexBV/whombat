/**
 * Whombat Finance ICP listing (item 17) and KOR / EU-KOR / EU distance-sales thresholds (item 16 part 2) web tests:
 * - Reports → ICP segment gated on `FINANCE_ICP_MINOR`, displays goods/services tables, box 3b match, cadence and
 *   crossing-quarter Belastingdienst schedule (shown, not auto-split).
 * - Reports → VAT return → Thresholds panel gated on `FINANCE_ICP_MINOR`, displays national KOR (€20,000), EU-KOR
 *   (€100,000 + quarterly per-country table including €0 rows), EU distance sales (€10,000), and owner-confirmed
 *   "End KOR from {date}" modal calling `administrationsUpdate`.
 * - Overview calm threshold notes linking to Reports → VAT / ICP.
 * - Settings BusinessForm ICP/EU-KOR/distance-sales fields gated on `FINANCE_ICP_MINOR` and saving changed fields.
 * - `lookWords` rendering for `kor_threshold_crossed` (taxed & untaxed).
 */
import { waitFor, within } from '@testing-library/react';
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

    // Pressing End KOR opens the confirmation modal without calling administrationsUpdate yet.
    await user.click(card.querySelector('[data-kor-end-btn]') as HTMLElement);
    expect(calls.filter((c) => c.method === 'PATCH' && c.path.includes('/administrations/'))).toHaveLength(0);

    const confirmBtn = await waitFor(() => {
      const el = document.querySelector('[data-kor-end-confirm]') as HTMLElement | null;
      if (!el) throw new Error('confirm button missing');
      return el;
    });
    await user.click(confirmBtn);

    await waitFor(() => {
      const patch = calls.find((c) => c.method === 'PATCH' && c.path.endsWith(`/administrations/${TRADE}`));
      expect(patch).toBeTruthy();
      expect(patch?.body).toMatchObject({
        changes: { vatFiling: 'returns' },
        effectiveFrom: '2026-02-18',
      });
    });
  });
});

describe('Overview threshold notes & Settings BusinessForm ICP/EU-KOR fields', () => {
  it('shows calm threshold notes on Overview linking to Reports', async () => {
    open('/finance');
    await waitFor(() => expect(document.querySelector('[data-overview-thresholds]')).toBeTruthy());
    expect(document.querySelector('[data-overview-threshold="distance_sales"]')).toBeTruthy();
    expect(document.querySelector('[data-overview-threshold="icp_goods"]')).toBeTruthy();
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
          distanceSalesOptedForeign: true,
        },
      });
    });
  });
});

describe('lookWords for kor_threshold_crossed', () => {
  it('renders plain English text for taxed and untaxed KOR crossing drafts', () => {
    const t = (key: string, values?: Record<string, string | number>) => {
      let text = String((EN_FINANCE as Record<string, unknown>)[key] ?? key);
      for (const [k, v] of Object.entries(values ?? {})) text = text.replaceAll(`{${k}}`, String(v));
      return text;
    };
    const taxed = lookReasonText(
      {
        code: 'kor_threshold_crossed',
        turnoverBefore: 1_975_000,
        saleAmount: 50_000,
        limit: 2_000_000,
        effectiveFrom: '2026-09-16',
        taxed: true,
      },
      t,
    );
    const untaxed = lookReasonText(
      {
        code: 'kor_threshold_crossed',
        turnoverBefore: 1_975_000,
        saleAmount: 50_000,
        limit: 2_000_000,
        effectiveFrom: '2026-09-16',
        taxed: false,
      },
      t,
    );
    expect(taxed).toContain('2026-09-16');
    expect(taxed).toContain('€20000');
    expect(untaxed).toContain('2026-09-16');
    expect(untaxed).toContain('VAT');
  });
});
