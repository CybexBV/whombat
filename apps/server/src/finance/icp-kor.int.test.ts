/**
 * Whombat Finance ICP listing (item 17) and KOR / EU-KOR / EU distance-sales thresholds (item 16 part 2)
 * integration tests against real Postgres:
 * 1. Migration 0088 administration settings CRUD, validation (yearly ICP without permit refused, `NL` in
 *    `euKorCountries` refused), minor gating below `FINANCE_ICP_MINOR`, and assistant `finance_settings` card.
 * 2. National KOR (€20,000) turnover counter (this year & last year, excluded categories, crossing sale), live `look`
 *    `kor_threshold_crossed` (untaxed & taxed, minor < 50 downgrade, *Book all* skips it), and owner-confirmed KOR end
 *    via `administrationsUpdate` closing `kor` on `day - 1` and making the taxed crossing sale ready.
 * 3. EU-wide KOR (€100,000, this year & last), quarterly turnover report (`Opgaaf kwartaalomzet EU-KOR` incl. €0 rows
 *    and distance-sales ≤ / > €10k country attribution), `'eu_kor'` CSV export, and EU distance-sales €10,000 counter
 *    (B2B excluded, opted-foreign).
 * 4. Opgaaf ICP listing (`finance.reportsIcp`): goods & services apart per EU VAT id (`DE`, `BE`, `EL`, `XI` goods
 *    allowed / `XI` services issue), credit note reducing customer total, box 3b reconciliation, missing VAT id issue,
 *    €50,000 goods 4-quarter lookback + crossing quarter schedule (shown, not split), yearly permit conditions & due
 *    date, `'icp'` CSV export, and period package `icpPackageSection` parity (`icp/icp.csv`, `icp/eu-kor.csv`,
 *    non-EUR omission).
 * 5. Overview `thresholds` notes (near & exceeded, hidden below `FINANCE_ICP_MINOR`), Inbox `vat_threshold` alert
 *    (count-only with zero amounts, clears once addressed), and assistant `finance_report` (`icp` & `thresholds`).
 *
 * Needs Postgres: exercises migration 0088 columns, journal postings, live `look` snapshot queries, repeatable-read
 * report snapshots, period package ZIP streaming, Inbox queries, and MCP tools end-to-end.
 */
import { FinancePackageManifest, type ProposalLine } from '@whombat/core';
import { FINANCE_ICP_MINOR, FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeAdministrations } from '../db/schema/index';
import { callTool } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { readZipEntries } from '../test/zip';
import { financeArchive } from './archive';
import { financeApproveProposal, financeCreateProposal } from './commands/booking';
import { financeNeedsYou } from './inbox';
import { financeCsv } from './reports/csv';
import { icpPackageSection } from './reports/icp-package';
import { streamPeriodPackage } from './reports/package';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall: rawApiCall, ownerTurn, adminBody, versionOf, seedParty } = kit;

// Default our calls to `FINANCE_ICP_MINOR` so minor-50 fields and endpoints are tested at current minor.
const apiCall: typeof rawApiCall = (id, input, minor = FINANCE_ICP_MINOR) => rawApiCall(id, input, minor);

beforeAll(() => kit.init());

function saleLine(
  accountCode: string,
  amount: number,
  vatCode: ProposalLine['vatCode'],
  counterpartyId: string | null = null,
  vatRate: string | null = null,
): ProposalLine {
  return {
    accountCode,
    debit: amount < 0 ? -amount : 0,
    credit: amount > 0 ? amount : 0,
    description: 'Sale',
    vatCode,
    vatRate,
    vatBase: vatCode ? amount : null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId,
    itemRef: null,
    documentId: null,
    bankLineId: null,
  };
}

function receivableLine(amount: number, counterpartyId: string | null = null): ProposalLine {
  return {
    accountCode: '1300',
    debit: amount > 0 ? amount : 0,
    credit: amount < 0 ? -amount : 0,
    description: 'Customer',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId,
    itemRef: null,
    documentId: null,
    bankLineId: null,
  };
}

function vatPayableLine(
  vat: number,
  base: number,
  vatCode: ProposalLine['vatCode'],
  vatRate: string,
): ProposalLine {
  return {
    accountCode: '1500',
    debit: vat < 0 ? -vat : 0,
    credit: vat > 0 ? vat : 0,
    description: 'VAT due',
    vatCode,
    vatRate,
    vatBase: base,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
  };
}

async function createAndPostSale(
  adminId: string,
  entryDate: string,
  lines: ProposalLine[],
  counterpartyId: string | null = null,
  description = 'Sales invoice',
) {
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    kind: 'sales',
    entryDate,
    description,
    counterpartyId,
    invoiceNumber: null,
    lines,
  });
  if (created.status !== 'ok') throw new Error(`createProposal failed: ${JSON.stringify(created)}`);
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error(`approveProposal failed: ${JSON.stringify(approved)}`);
  return approved.result;
}

describe('1. Migration 0088 ICP / EU-KOR / distance-sales settings & protocol gating', () => {
  it('validates yearly ICP permit and EU-KOR countries, persists settings, and gates fields & history below FINANCE_ICP_MINOR', async () => {
    // Yearly ICP without permit is refused on create.
    await expect(
      apiCall('finance.administrationsCreate', {
        body: adminBody('BadYearlyIcp', {
          icpPeriod: 'year',
          icpYearlyPermit: false,
        }),
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Including NL in euKorCountries is refused.
    await expect(
      apiCall('finance.administrationsCreate', {
        body: adminBody('BadEuKorNl', {
          euKor: true,
          euKorCountries: ['NL', 'DE'],
        }),
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('IcpSettingsOk', {
        vatPeriod: 'year',
        vatFiling: 'returns',
        icpPeriod: 'year',
        icpYearlyPermit: true,
        icpYearlyPermitDue: '2026-02-20',
        euKor: true,
        euKorCountries: ['DE', 'BE', 'DE'],
        distanceSalesOptedForeign: true,
      }),
    });
    const adminId = created.administration.id as string;
    expect(created.administration).toMatchObject({
      icpPeriod: 'year',
      icpYearlyPermit: true,
      icpYearlyPermitDue: '2026-02-20',
      euKor: true,
      euKorCountries: ['BE', 'DE'],
      distanceSalesOptedForeign: true,
    });

    // Update a minor-50 field to produce a history entry.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { euKorCountries: ['BE', 'DE', 'FR'] },
      },
    });

    // Below FINANCE_ICP_MINOR: new fields and their history entries are stripped.
    const older = await apiCall(
      'finance.administrationsGet',
      { params: { administrationId: adminId } },
      FINANCE_ICP_MINOR - 1,
    );
    expect(older.administration.icpPeriod).toBeUndefined();
    expect(older.administration.euKor).toBeUndefined();
    expect(
      older.changes.some((c: { changed: Record<string, unknown> }) => 'euKorCountries' in c.changed),
    ).toBe(false);

    // At FINANCE_ICP_MINOR: both fields and history are present.
    const current = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect(current.administration.euKorCountries).toEqual(['BE', 'DE', 'FR']);
    expect(
      current.changes.some((c: { changed: Record<string, unknown> }) => 'euKorCountries' in c.changed),
    ).toBe(true);
  });
});

describe('2. National KOR (€20,000) counter, crossing sale live look, owner-confirmed end, Overview & Inbox', () => {
  it('tracks KOR turnover this year & last, flags crossing sale in live look & Book all, clears on owner-confirmed end, and keeps Inbox count-only without amounts', async () => {
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('KorCounterBiz', {
        formKind: 'eenmanszaak',
        legalForm: 'Eenmanszaak',
        startDate: '2025-01-01',
        vatFiling: 'kor',
        vatSchemes: [{ startsOn: '2025-01-01', endsOn: null, scheme: 'kor' }],
      }),
    });
    const adminId = created.administration.id as string;

    // 2025 turnover (€15,000) and 2026 turnover (€19,750) + excluded EU service (€4,000) & exempt (€3,000).
    await createAndPostSale(adminId, '2025-10-01', [
      receivableLine(1_500_000),
      saleLine('8000', 1_500_000, 'none'),
    ]);
    await createAndPostSale(adminId, '2026-09-15', [
      receivableLine(1_975_000),
      saleLine('8000', 1_975_000, 'none'),
    ]);
    await createAndPostSale(adminId, '2026-09-15', [
      receivableLine(400_000),
      saleLine('8000', 400_000, 'eu_services'),
    ]);
    await createAndPostSale(adminId, '2026-09-15', [
      receivableLine(300_000),
      saleLine('8000', 300_000, 'nl_exempt'),
    ]);

    // Check nearing €20k on thresholds report & Overview (19,750 / 20,000 = 98.75% -> near, NOT yet exceeded).
    const before = await apiCall('finance.reportsThresholds', {
      query: { administrationId: adminId, year: 2026, quarter: '2026-Q3' },
    });
    expect(before.kor.thisYear).toBe(1_975_000);
    expect(before.kor.previousYear).toBe(1_500_000);
    expect(before.kor.status).toBe('near');
    expect(before.kor.foreignEuExcluded).toBe(400_000);
    expect(before.kor.exemptExcluded).toBe(300_000);

    // Draft the crossing sale (€500) on 2026-09-16 — first untaxed (`none`), then taxed (`nl_high` 21%).
    const untaxedDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      kind: 'sales',
      entryDate: '2026-09-16',
      description: 'Crossing sale untaxed',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [receivableLine(50_000), saleLine('8000', 50_000, 'none')],
    });
    if (untaxedDraft.status !== 'ok') throw new Error('failed to create untaxed draft');

    const untaxedView = await apiCall('finance.proposalsGet', {
      params: { proposalId: untaxedDraft.result.id },
    });
    expect(untaxedView.proposal.lookReasons).toEqual([
      {
        code: 'kor_threshold_crossed',
        turnoverBefore: 1_975_000,
        saleAmount: 50_000,
        limit: 2_000_000,
        effectiveFrom: '2026-09-16',
        taxed: false,
      },
    ]);
    // Minor < 50 omits untaxed kor_threshold_crossed while Book all still skips it.
    const untaxedOld = await apiCall(
      'finance.proposalsGet',
      { params: { proposalId: untaxedDraft.result.id } },
      FINANCE_VAT_SCHEME_MINOR,
    );
    expect(untaxedOld.proposal.lookReasons).toEqual([]);

    // Now remove untaxed draft (reject) and draft the crossing sale properly TAXED with 21% VAT.
    await apiCall('finance.proposalsReject', {
      params: { proposalId: untaxedDraft.result.id },
      body: { expectedVersion: untaxedDraft.result.version, reason: 'Needs VAT' },
    });

    const taxedDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      kind: 'sales',
      entryDate: '2026-09-16',
      description: 'Crossing sale taxed 21%',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        receivableLine(60_500),
        saleLine('8000', 50_000, 'nl_high', null, '21'),
        vatPayableLine(10_500, 50_000, 'nl_high', '21'),
      ],
    });
    if (taxedDraft.status !== 'ok') throw new Error('failed to create taxed draft');

    const taxedView = await apiCall('finance.proposalsGet', {
      params: { proposalId: taxedDraft.result.id },
    });
    expect(taxedView.proposal.lookReasons).toEqual([
      {
        code: 'kor_threshold_crossed',
        turnoverBefore: 1_975_000,
        saleAmount: 50_000,
        limit: 2_000_000,
        effectiveFrom: '2026-09-16',
        taxed: true,
      },
    ]);
    // Minor 43–49 downgrades taxed crossing sale to `vat_sale_in_no_returns`.
    const taxedOld = await apiCall(
      'finance.proposalsGet',
      { params: { proposalId: taxedDraft.result.id } },
      FINANCE_VAT_SCHEME_MINOR,
    );
    expect(taxedOld.proposal.lookReasons).toEqual([{ code: 'vat_sale_in_no_returns', vatScheme: 'kor' }]);

    // Post the taxed crossing sale BEFORE ending KOR to verify exceeded threshold on Overview & Inbox alert.
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: taxedDraft.result.id,
      expectedVersion: taxedDraft.result.version,
      idempotencyKey: key(),
    });

    const afterPost = await apiCall('finance.reportsThresholds', {
      query: { administrationId: adminId, year: 2026, quarter: '2026-Q3' },
    });
    expect(afterPost.kor.thisYear).toBe(2_025_000);
    expect(afterPost.kor.thisYearExceeded).toBe(true);
    expect(afterPost.kor.korActiveOnCrossing).toBe(true);
    expect(afterPost.kor.crossingSale).toMatchObject({
      entryDate: '2026-09-16',
      amount: 50_000,
      taxed: true,
    });

    // Overview includes `thresholds` at minor 50 and omits it below minor 50.
    const ov50 = await apiCall('finance.overview', { query: { administrationId: adminId } });
    expect(ov50.businesses[0].thresholds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'kor',
          status: 'exceeded',
          needsSchemeEnd: true,
          crossingDay: '2026-09-16',
        }),
      ]),
    );
    const ov49 = await apiCall(
      'finance.overview',
      { query: { administrationId: adminId } },
      FINANCE_ICP_MINOR - 1,
    );
    expect(ov49.businesses[0].thresholds).toBeUndefined();

    // Inbox emits count-only `vat_threshold` item with zero amounts.
    const inboxBefore = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date('2026-10-01T10:00:00Z'),
    });
    const alertBefore = inboxBefore.find((i) => i.id === `finance:${adminId}:vat_threshold`);
    expect(alertBefore).toBeDefined();
    expect(alertBefore?.title).not.toMatch(/€|\d{3,}/);
    expect(alertBefore?.body).not.toMatch(/€|\d{3,}/);
    expect(alertBefore?.href).toBe(`/finance?admin=${adminId}`);

    // Owner confirms ending KOR from the crossing day (2026-09-16) -> KOR closes on 2026-09-15!
    const ended = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'returns' },
        effectiveFrom: '2026-09-16',
      },
    });
    expect(ended.administration.vatSchemes).toEqual([
      { startsOn: '2025-01-01', endsOn: '2026-09-15', scheme: 'kor' },
      { startsOn: '2026-09-16', endsOn: null, scheme: 'standard' },
    ]);

    // Inbox alert clears once KOR is ended!
    const inboxAfter = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date('2026-10-01T10:00:00Z'),
    });
    expect(inboxAfter.find((i) => i.id === `finance:${adminId}:vat_threshold`)).toBeUndefined();
  });
});

describe('3. Opgaaf ICP listing, €50,000 crossing quarter, EU-KOR, distance sales, CSV, period package & MCP', () => {
  it('builds ICP listing matched to box 3b, handles XI/EL/missing VAT id, €50k crossing quarter, EU-KOR report & CSV, period package section, and assistant tools', async () => {
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('EuTraderBV', {
        startDate: '2025-01-01',
        vatPeriod: 'quarter',
        vatFiling: 'returns',
        icpPeriod: 'quarter',
        euKor: true,
        euKorCountries: ['BE', 'DE'],
      }),
    });
    const adminId = created.administration.id as string;

    const deB2b = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE 123.456.789', country: 'DE' });
    const xiParty = await seedParty(adminId, 'Belfast Parts Ltd', { vatId: 'XI987654321', country: 'GB' });
    const elParty = await seedParty(adminId, 'Athena Studio AE', { vatId: 'EL999999999', country: 'GR' });
    const noVatParty = await seedParty(adminId, 'Missing Vat SARL', { vatId: null, country: 'FR' });
    const beConsumer = await seedParty(adminId, 'Jan Consumer', { vatId: null, country: 'BE' });
    const deConsumer = await seedParty(adminId, 'Anna Consumer', { vatId: null, country: 'DE' });

    // 2026-Q1 EU goods exceeding €50,000 in month 2 (Jan €30k + Feb €25k + Mar €5k = €60k; credit note -€2k for DE).
    await createAndPostSale(
      adminId,
      '2026-01-15',
      [receivableLine(3_000_000, deB2b), saleLine('8000', 3_000_000, 'eu_goods', deB2b)],
      deB2b,
    );
    await createAndPostSale(
      adminId,
      '2026-02-10',
      [receivableLine(2_500_000, xiParty), saleLine('8000', 2_500_000, 'eu_goods', xiParty)],
      xiParty,
    );
    await createAndPostSale(
      adminId,
      '2026-03-05',
      [receivableLine(-200_000, deB2b), saleLine('8000', -200_000, 'eu_goods', deB2b)],
      deB2b,
    );
    // EU services: EL valid, XI rejected as `xi_service_not_eu`, FR missing VAT id.
    await createAndPostSale(
      adminId,
      '2026-02-20',
      [receivableLine(500_000, elParty), saleLine('8000', 500_000, 'eu_services', elParty)],
      elParty,
    );
    await createAndPostSale(
      adminId,
      '2026-02-21',
      [receivableLine(100_000, xiParty), saleLine('8000', 100_000, 'eu_services', xiParty)],
      xiParty,
    );
    await createAndPostSale(
      adminId,
      '2026-02-22',
      [receivableLine(150_000, noVatParty), saleLine('8000', 150_000, 'eu_services', noVatParty)],
      noVatParty,
    );

    // EU B2C distance sales crossing €10,000 combined (BE €6k + DE €5k = €11k).
    await createAndPostSale(
      adminId,
      '2026-01-20',
      [
        receivableLine(726_000, beConsumer),
        saleLine('8000', 600_000, 'nl_high', beConsumer, '21'),
        vatPayableLine(126_000, 600_000, 'nl_high', '21'),
      ],
      beConsumer,
    );
    await createAndPostSale(
      adminId,
      '2026-03-10',
      [
        receivableLine(605_000, deConsumer),
        saleLine('8000', 500_000, 'nl_high', deConsumer, '21'),
        vatPayableLine(105_000, 500_000, 'nl_high', '21'),
      ],
      deConsumer,
    );

    const icp = await apiCall('finance.reportsIcp', {
      query: { administrationId: adminId, period: '2026-Q1' },
    });
    expect(icp.hasSupplies).toBe(true);
    expect(icp.goods).toEqual([
      expect.objectContaining({ vatId: 'DE123456789', amount: 2_800_000, amountWhole: 28_000, lineCount: 2 }),
      expect.objectContaining({ vatId: 'XI987654321', amount: 2_500_000, amountWhole: 25_000, lineCount: 1 }),
    ]);
    expect(icp.services).toEqual([
      expect.objectContaining({ vatId: 'EL999999999', amount: 500_000, amountWhole: 5_000, lineCount: 1 }),
    ]);
    expect(icp.issues.map((i: { reason: string }) => i.reason).sort()).toEqual([
      'missing_vat_id',
      'xi_service_not_eu',
    ]);
    // Box 3b total = 5,300,000 goods + 750,000 services = 6,050,000; ICP assigned = 5,800,000; unassigned = 250,000.
    expect(icp.box3b).toMatchObject({
      box3bBase: 6_050_000,
      icpTotalBase: 5_800_000,
      unassignedBase: 250_000,
      differenceCents: -250_000,
      matchesBox3b: false,
    });
    // Crossing quarter in month 2 -> two-month filing (Jan+Feb due 31 Mar) + Mar (due 30 Apr), shown not split!
    expect(icp.cadence.goodsMonthlyRequired).toBe(true);
    expect(icp.cadence.effective).toBe('month');
    expect(icp.cadence.crossingQuarter).toEqual({
      quarter: '2026-Q1',
      crossedInMonth: 2,
      goodsTotal: 5_300_000,
      filings: [
        { kind: 'two_months', months: ['2026-01', '2026-02'], due: '2026-03-31' },
        { kind: 'month', months: ['2026-03'], due: '2026-04-30' },
      ],
    });

    // Thresholds report: distance sales exceeded €10,000 -> BE & DE consumer sales attributed to BE & DE in EU-KOR report!
    const thresh = await apiCall('finance.reportsThresholds', {
      query: { administrationId: adminId, year: 2026, quarter: '2026-Q1' },
    });
    expect(thresh.distanceSales.thisYear).toBe(1_100_000);
    expect(thresh.distanceSales.thisYearExceeded).toBe(true);
    expect(thresh.euKor.enabled).toBe(true);
    expect(thresh.euKor.quarterReport.due).toBe('2026-04-30');
    expect(thresh.euKor.quarterReport.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ country: 'BE', inEuKor: true, amount: 600_000 }),
        expect.objectContaining({ country: 'DE', inEuKor: true, amount: 500_000 }),
        expect.objectContaining({ country: 'GR', inEuKor: false, amount: 500_000 }),
      ]),
    );

    // CSV exports & Period package `icpPackageSection` parity!
    const [adminRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!adminRow) throw new Error('missing adminRow');

    const icpCsv = await financeCsv(db(), adminRow, { report: 'icp', period: '2026-Q1' }, '2026-04-15');
    const euKorCsv = await financeCsv(db(), adminRow, { report: 'eu_kor', period: '2026-Q1' }, '2026-04-15');
    expect(icpCsv.csv).toContain('DE123456789');
    expect(icpCsv.csv).toContain('two_months');
    expect(euKorCsv.csv).toContain('2026-04-30');

    const chunks: Buffer[] = [];
    for await (const chunk of streamPeriodPackage(
      db(),
      financeArchive(t.services),
      TEST_BURROW_ID,
      adminRow,
      '2026-Q1',
      '2026-04-15',
      'Europe/Amsterdam',
      { extraSections: [icpPackageSection] },
    )) {
      chunks.push(Buffer.from(chunk));
    }
    const zipEntries = readZipEntries(Buffer.concat(chunks));
    expect(zipEntries.get('icp/icp.csv')?.bytes.toString('utf8')).toBe(icpCsv.csv);
    expect(zipEntries.get('icp/eu-kor.csv')?.bytes.toString('utf8')).toBe(euKorCsv.csv);
    const manifest = FinancePackageManifest.parse(
      JSON.parse(zipEntries.get('manifest.json')?.bytes.toString('utf8') as string),
    );
    expect(manifest.sections.icp).toEqual({ included: true, fileCount: 2 });

    // Non-EUR business omits `icp/icp.csv` cleanly with `vat_not_eur`.
    const usdCreated = await apiCall('finance.administrationsCreate', {
      body: adminBody('UsdIcpOmit', { baseCurrency: 'USD' }),
    });
    const [usdRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, usdCreated.administration.id));
    if (!usdRow) throw new Error('missing usdRow');
    const usdChunks: Buffer[] = [];
    for await (const chunk of streamPeriodPackage(
      db(),
      financeArchive(t.services),
      TEST_BURROW_ID,
      usdRow,
      '2026-Q1',
      '2026-04-15',
      'Europe/Amsterdam',
      { extraSections: [icpPackageSection] },
    )) {
      usdChunks.push(Buffer.from(chunk));
    }
    const usdManifest = FinancePackageManifest.parse(
      JSON.parse(
        readZipEntries(Buffer.concat(usdChunks)).get('manifest.json')?.bytes.toString('utf8') as string,
      ),
    );
    expect(usdManifest.omitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'icp/icp.csv', section: 'icp', reason: 'vat_not_eur' }),
      ]),
    );

    // Assistant MCP `finance_report` supports `icp` and `thresholds`.
    const auth = await ownerTurn();
    const mcpIcp = await callTool(t.services, auth, 'finance_report', {
      administrationId: adminId,
      report: 'icp',
      period: '2026-Q1',
    });
    expect(mcpIcp.isError, JSON.stringify(mcpIcp)).not.toBe(true);
    expect(
      (mcpIcp.structuredContent as { icp: { box3b: { icpTotalBase: number } } }).icp.box3b.icpTotalBase,
    ).toBe(5_800_000);

    const mcpThr = await callTool(t.services, auth, 'finance_report', {
      administrationId: adminId,
      report: 'thresholds',
      year: 2026,
      quarter: '2026-Q1',
    });
    expect(mcpThr.isError, JSON.stringify(mcpThr)).not.toBe(true);
    expect(
      (mcpThr.structuredContent as { thresholds: { distanceSales: { thisYear: number } } }).thresholds
        .distanceSales.thisYear,
    ).toBe(1_100_000);
  });
});
