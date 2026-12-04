/**
 * Whombat Finance's Opgaaf ICP and the EU thresholds against real Postgres: the ICP and threshold settings with their
 * dated history, the ICP listing (each supply in the period it was supplied, credits of an earlier filing as
 * corrections, VAT id formats, box 3b compared over the same period), the €50,000 schedule and the yearly permit, the
 * EU-KOR quarterly report with the €10,000 placement per sale, older apps, the period package's `icp` section and the
 * assistant's reports.
 *
 * Needs Postgres: booked entries, reversals and sales documents are read through the report snapshots, the settings
 * history from `finance_admin_changes`, and the period package is streamed from them.
 */
import { FinancePackageManifest } from '@whombat/core';
import { FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeAdministrations } from '../db/schema/index';
import { callTool } from '../mcp/server';
import { TEST_BURROW_ID } from '../seed/test-world';
import { type saleLine, salesKit, taxedSale, untaxedSale } from '../test/finance-sales';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { readZipEntries } from '../test/zip';
import { financeArchive } from './archive';
import { financeCsv } from './reports/csv';
import { icpPackageSection } from './reports/icp-package';
import { streamPeriodPackage } from './reports/package';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall: rawApiCall, ownerTurn, adminBody, versionOf, seedParty, seedDossier } = kit;
const { postSale, revenueAccount } = salesKit(t, key);
const apiCall: typeof rawApiCall = (id, input, minor = FINANCE_ICP_MINOR) => rawApiCall(id, input, minor);

beforeAll(() => kit.init());

const sale = (amount: number, vatCode: Parameters<typeof saleLine>[2], party: string) =>
  untaxedSale(amount, vatCode, party);

async function adminRowOf(adminId: string) {
  const [row] = await db()
    .select()
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  if (!row) throw new Error('missing administration');
  return row;
}

async function packageOf(adminId: string, period: string) {
  const chunks: Buffer[] = [];
  for await (const chunk of streamPeriodPackage(
    db(),
    financeArchive(t.services),
    TEST_BURROW_ID,
    await adminRowOf(adminId),
    period,
    '2026-12-01',
    'Europe/Amsterdam',
    { extraSections: [icpPackageSection] },
  )) {
    chunks.push(Buffer.from(chunk));
  }
  const entries = readZipEntries(Buffer.concat(chunks));
  const manifest = FinancePackageManifest.parse(
    JSON.parse(entries.get('manifest.json')?.bytes.toString('utf8') as string),
  );
  const icp = [...entries.keys()].filter((k) => k.startsWith('icp/')).sort();
  return { entries, manifest, icp };
}

const icpOf = (adminId: string, period: string, minor?: number) =>
  apiCall('finance.reportsIcp', { query: { administrationId: adminId, period } }, minor);

describe('ICP and threshold settings', () => {
  it('checks the permit and EU-KOR countries, keeps foreign VAT apart from the choice, and hides both from older apps', async () => {
    await expect(
      apiCall('finance.administrationsCreate', { body: adminBody('BadYearlyIcp', { icpPeriod: 'year' }) }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      apiCall('finance.administrationsCreate', {
        body: adminBody('BadEuKorNl', { euKor: true, euKorCountries: ['NL', 'DE'] }),
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('IcpSettingsOk', {
        vatPeriod: 'year',
        icpPeriod: 'year',
        icpYearlyPermit: true,
        icpYearlyPermitDue: '2027-03-15',
        euKor: true,
        euKorCountries: ['DE', 'BE', 'DE'],
        distanceSalesOptedForeign: true,
      }),
    });
    const adminId = created.administration.id as string;
    // Choosing the customer's country's VAT below €10,000 means charging it.
    expect(created.administration).toMatchObject({
      icpYearlyPermitDue: '2027-03-15',
      euKorCountries: ['BE', 'DE'],
      distanceSalesForeignVat: true,
      distanceSalesOptedForeign: true,
    });
    // No longer charging it ends the choice too.
    const changed = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: await versionOf(adminId), changes: { distanceSalesForeignVat: false } },
    });
    expect(changed.administration).toMatchObject({
      distanceSalesForeignVat: false,
      distanceSalesOptedForeign: false,
    });

    const older = await apiCall(
      'finance.administrationsGet',
      { params: { administrationId: adminId } },
      FINANCE_ICP_MINOR - 1,
    );
    expect(older.administration.icpPeriod).toBeUndefined();
    expect(older.administration.distanceSalesForeignVat).toBeUndefined();
    expect(
      older.changes.some((c: { changed: Record<string, unknown> }) => 'distanceSalesForeignVat' in c.changed),
    ).toBe(false);
  });
});

describe('the Opgaaf ICP', () => {
  it('lists each supply in the period it was supplied, credits of an earlier filing apart, and checks VAT ids', async () => {
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('EuTraderBV', {
        startDate: '2025-01-01',
        icpPeriod: 'quarter',
        euKor: true,
        euKorCountries: ['BE', 'DE'],
      }),
    });
    const adminId = created.administration.id as string;
    const de = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE 123.456.789', country: 'DE' });
    const xi = await seedParty(adminId, 'Belfast Parts Ltd', { vatId: 'XI987654321', country: 'GB' });
    const el = await seedParty(adminId, 'Athena Studio AE', { vatId: 'EL999999999', country: 'GR' });
    const be = await seedParty(adminId, 'Voorbeeld Diensten BV', { vatId: 'BE0123456789', country: 'BE' });
    const frNone = await seedParty(adminId, 'Missing Vat SARL', { vatId: null, country: 'FR' });
    const frBad = await seedParty(adminId, 'Format Faux SARL', { vatId: 'FR12345', country: 'FR' });

    const november = await postSale(adminId, '2025-11-10', sale(300_000, 'eu_goods', de), de);
    await postSale(adminId, '2026-01-15', sale(3_000_000, 'eu_goods', de), de);
    await postSale(adminId, '2026-02-10', sale(2_500_000, 'eu_goods', xi), xi);
    // November's goods credited in March: a correction of the fourth quarter of 2025, not this quarter's figure.
    await apiCall('finance.entriesReverse', {
      params: { entryId: november.entryId },
      body: { entryDate: '2026-03-05', reason: 'Returned', idempotencyKey: key() },
    });
    await postSale(adminId, '2026-02-20', sale(500_000, 'eu_services', el), el);
    await postSale(adminId, '2026-02-21', sale(100_000, 'eu_services', xi), xi);
    await postSale(adminId, '2026-02-22', sale(150_000, 'eu_services', frNone), frNone);
    await postSale(adminId, '2026-02-23', sale(50_000, 'eu_services', frBad), frBad);
    // A service supplied on 29 March and invoiced on 2 April belongs to the first quarter.
    const invoice = await seedDossier({
      adminId,
      kind: 'sales_invoice',
      counterpartyId: be,
      issueDate: '2026-04-02',
      invoiceNumber: 'V-2026-040',
      net: 200_000,
      vat: 0,
      vatRate: null,
      buyerName: 'Voorbeeld Diensten BV',
    });
    // The owner sets the day on the invoice's dossier before it is booked.
    const { dossier } = await apiCall('finance.dossiersGet', { params: { dossierId: invoice } });
    await apiCall('finance.dossiersUpdateFields', {
      params: { dossierId: invoice },
      body: { expectedVersion: dossier.version, fields: { ...dossier.fields, supplyDate: '2026-03-29' } },
    });
    await postSale(adminId, '2026-04-02', sale(200_000, 'eu_services', be), be, invoice);

    const q1 = await icpOf(adminId, '2026-Q1');
    expect(q1.goods).toEqual([
      expect.objectContaining({ vatId: 'DE123456789', amount: 3_000_000, lineCount: 1 }),
      expect.objectContaining({ vatId: 'XI987654321', amount: 2_500_000 }),
    ]);
    expect(q1.services.map((r: { vatId: string; amount: number }) => [r.vatId, r.amount])).toEqual([
      ['BE0123456789', 200_000],
      ['EL999999999', 500_000],
    ]);
    expect(q1.corrections).toEqual([
      expect.objectContaining({
        vatId: 'DE123456789',
        kind: 'goods',
        amount: -300_000,
        correctsFrom: '2025-10-01',
        correctsTo: '2025-12-31',
      }),
    ]);
    expect(q1.issues.map((i: { reason: string }) => i.reason).sort()).toEqual([
      'invalid_eu_vat_id',
      'missing_vat_id',
      'xi_service_not_eu',
    ]);
    expect(q1.listedHere).toEqual([
      expect.objectContaining({ icpDate: '2026-03-29', entryDate: '2026-04-02' }),
    ]);
    expect(q1.servicesDatedByInvoice).toBe(4);
    // Box 3b counts by booking day: the difference is the lines with an issue and the service booked in April.
    expect(q1.box3b).toMatchObject({
      box3bBase: 6_000_000,
      icpTotalBase: 6_200_000,
      icpCorrectionsBase: -300_000,
      unassignedBase: 300_000,
      timingBase: 200_000,
      differenceCents: -100_000,
      matchesBox3b: false,
    });
    const q2 = await icpOf(adminId, '2026-Q2');
    expect(q2.listedElsewhere).toEqual([expect.objectContaining({ icpDate: '2026-03-29' })]);
    expect(q2.box3b).toMatchObject({ box3bBase: 200_000, icpTotalBase: 0, timingBase: -200_000 });

    // Goods passed €50,000 in February: January and February are one filing, March its own.
    expect(q1.cadence.crossingQuarter).toMatchObject({ quarter: '2026-Q1', crossedInMonth: 2 });
    expect(q1.cadence.periodIsFiling).toBe(false);
    expect(q1.cadence.filings).toEqual([
      { kind: 'two_months', from: '2026-01-01', to: '2026-02-28', due: '2026-03-31' },
      { kind: 'month', from: '2026-03-01', to: '2026-03-31', due: '2026-04-30' },
    ]);
    // A month inside the combined filing points to it; March is a filing of its own.
    const feb = await icpOf(adminId, '2026-02');
    expect(feb.cadence).toMatchObject({ periodIsFiling: false, due: null });
    expect(feb.cadence.filings).toEqual([expect.objectContaining({ kind: 'two_months', due: '2026-03-31' })]);
    const march = await icpOf(adminId, '2026-03');
    expect(march.cadence).toMatchObject({ periodIsFiling: true, due: '2026-04-30' });
    // The quarters after it are filed per month, each by the end of the month after.
    expect((await icpOf(adminId, '2026-Q2')).cadence.filings.map((f: { due: string }) => f.due)).toEqual([
      '2026-05-31',
      '2026-06-30',
      '2026-07-31',
    ]);

    // The CSV says the same: its filings first, then the rows.
    const row = await adminRowOf(adminId);
    const csv = await financeCsv(db(), row, { report: 'icp', period: '2026-Q1' }, '2026-04-15');
    expect(csv.csv).toContain('two_months 2026-01-01 to 2026-02-28');
    expect(csv.csv).toContain('2025-10-01');

    // A year package picks each quarter's files as the quarter package does, and reads them once.
    const quarter = await packageOf(adminId, '2026-Q1');
    expect(quarter.icp).toEqual([
      'icp/eu-kor.csv',
      'icp/icp-2026-01.csv',
      'icp/icp-2026-02.csv',
      'icp/icp-2026-03.csv',
    ]);
    const year = await packageOf(adminId, '2026');
    for (const month of ['2026-01', '2026-02', '2026-03']) {
      expect(year.entries.get(`icp/icp-${month}.csv`)?.bytes.toString('utf8')).toBe(
        quarter.entries.get(`icp/icp-${month}.csv`)?.bytes.toString('utf8'),
      );
    }
    expect(year.icp).toContain('icp/icp-2026-04.csv');
    expect(year.icp.filter((p) => p.startsWith('icp/eu-kor-'))).toHaveLength(4);

    // The assistant reads the same reports.
    const auth = await ownerTurn();
    const mcpIcp = await callTool(t.services, auth, 'finance_report', {
      administrationId: adminId,
      report: 'icp',
      period: '2026-Q1',
    });
    expect(mcpIcp.isError, JSON.stringify(mcpIcp)).not.toBe(true);
    expect(
      (mcpIcp.structuredContent as { icp: { box3b: { icpTotalBase: number } } }).icp.box3b.icpTotalBase,
    ).toBe(6_200_000);
  });

  it('gives a yearly filing only when the books meet the permit’s conditions, and asks for its date', async () => {
    // Quarterly VAT returns: the permit's conditions aren't met, so every quarter is filed as usual.
    const failing = await apiCall('finance.administrationsCreate', {
      body: adminBody('PermitFailsBiz', {
        vatPeriod: 'quarter',
        icpPeriod: 'year',
        icpYearlyPermit: true,
        icpYearlyPermitDue: '2027-03-15',
      }),
    });
    const failId = failing.administration.id as string;
    const party = await seedParty(failId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(failId, '2026-02-10', sale(100_000, 'eu_goods', party), party);
    const failed = await icpOf(failId, '2026');
    expect(failed.cadence.yearlyPermit).toMatchObject({ hasPermit: true, eligible: false, vatYearly: false });
    expect(failed.cadence.filings.map((f: { kind: string }) => f.kind)).toEqual([
      'quarter',
      'quarter',
      'quarter',
      'quarter',
    ]);

    // Yearly returns and small EU supplies: one filing for the year, with no date until it is entered.
    const blank = await apiCall('finance.administrationsCreate', {
      body: adminBody('PermitNoDateBiz', { vatPeriod: 'year', icpPeriod: 'year', icpYearlyPermit: true }),
    });
    const blankId = blank.administration.id as string;
    const customer = await seedParty(blankId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(blankId, '2026-02-10', sale(100_000, 'eu_goods', customer), customer);
    const yearly = await icpOf(blankId, '2026');
    expect(yearly.cadence).toMatchObject({ periodIsFiling: true, due: null });
    expect(yearly.cadence.yearlyPermit).toMatchObject({ eligible: true, dateMissing: true });
  });

  it('reads an earlier period with the settings that applied then', async () => {
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('DatedIcpBiz', { startDate: '2025-01-01', icpPeriod: 'quarter' }),
    });
    const adminId = created.administration.id as string;
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2025-11-10', sale(100_000, 'eu_goods', party), party);
    // Monthly from today on.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: await versionOf(adminId), changes: { icpPeriod: 'month' } },
    });
    const q4 = await icpOf(adminId, '2025-Q4');
    expect(q4.cadence).toMatchObject({ chosen: 'quarter', periodIsFiling: true, due: '2026-01-31' });
    expect((await packageOf(adminId, '2025')).icp).toEqual(['icp/icp-2025-Q4.csv']);
  });

  it('is refused to apps before it, like the CSV, and read from its minor on', async () => {
    const created = await apiCall('finance.administrationsCreate', { body: adminBody('IcpMinorBiz') });
    const adminId = created.administration.id as string;
    const older = FINANCE_ICP_MINOR - 1;
    const refused = { code: 'unavailable', extra: { details: { code: 'update_app' } } };
    await expect(icpOf(adminId, '2026-Q1', older)).rejects.toMatchObject(refused);
    await expect(
      apiCall('finance.reportsThresholds', { query: { administrationId: adminId, year: 2026 } }, older),
    ).rejects.toMatchObject(refused);
    await expect(
      rawApiCall(
        'finance.exportsCsv',
        { query: { administrationId: adminId, report: 'icp', period: '2026-Q1' } },
        older,
      ),
    ).rejects.toMatchObject(refused);
    expect((await icpOf(adminId, '2026-Q1')).hasSupplies).toBe(false);
    await apiCall('finance.reportsThresholds', { query: { administrationId: adminId, year: 2026 } });
  });
});

describe('EU-KOR and the €10,000 for goods sent to private customers', () => {
  it('reports each quarter in the country of its sales: the Netherlands before the crossing sale, the customer’s from it', async () => {
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('EuKorDistanceBiz', {
        startDate: '2025-01-01',
        euKor: true,
        euKorCountries: ['BE', 'DE'],
      }),
    });
    const adminId = created.administration.id as string;
    // Its sales account says it holds goods, which count towards €10,000.
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
    const beConsumer = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    const deConsumer = await seedParty(adminId, 'Anna Beispiel', { vatId: null, country: 'DE' });
    const beBusiness = await seedParty(adminId, 'Voorbeeld BV', { vatId: null, country: 'BE' });
    // Shipments to private customers in other EU countries, correctly booked at Dutch VAT: they count by the customer.
    await postSale(adminId, '2026-01-20', taxedSale(600_000, beConsumer), beConsumer);
    await postSale(adminId, '2026-04-10', taxedSale(500_000, deConsumer), deConsumer);
    // A business invoice marked as EU goods whose VAT id is missing: listed to check, not counted.
    await postSale(adminId, '2026-07-01', sale(100_000, 'eu_goods', beBusiness), beBusiness);

    const q1 = await apiCall('finance.reportsThresholds', {
      query: { administrationId: adminId, quarter: '2026-Q1' },
    });
    expect(q1.distanceSales).toMatchObject({ thisYear: 1_100_000, thisYearExceeded: true });
    expect(q1.distanceSales.crossingSale).toMatchObject({ entryDate: '2026-04-10' });
    expect(q1.distanceSales.toCheck.count).toBe(1);
    // The Belgian sale stays Dutch turnover: the €10,000 wasn't passed yet. Each EU-KOR country has its row, even at €0.
    const amounts = (rows: { country: string; amount: number }[]) => rows.map((r) => [r.country, r.amount]);
    expect(amounts(q1.euKor.quarterReport.rows)).toEqual([
      ['NL', 600_000],
      ['BE', 0],
      ['DE', 0],
    ]);

    const q2 = await apiCall('finance.reportsThresholds', {
      query: { administrationId: adminId, quarter: '2026-Q2' },
    });
    expect(amounts(q2.euKor.quarterReport.rows)).toEqual([
      ['NL', 0],
      ['BE', 0],
      ['DE', 500_000],
    ]);
    const csv = await financeCsv(
      db(),
      await adminRowOf(adminId),
      { report: 'eu_kor', period: '2026-Q2' },
      '2026-07-15',
    );
    expect(csv.csv).toContain('2026-07-31');
  });

  it('takes a broken fiscal year’s EU-KOR quarters in full, with their own bounds in the manifest', async () => {
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('EuKorFebYearBiz', {
        startDate: '2025-02-01',
        fiscalYearStartMonth: 2,
        euKor: true,
        euKorCountries: ['BE'],
      }),
    });
    const adminId = created.administration.id as string;
    const { manifest } = await packageOf(adminId, '2025');
    const euKor = manifest.files
      .filter((f) => f.source?.kind === 'eu_kor')
      .map((f) => [(f.source as { from: string }).from, (f.source as { to: string }).to]);
    expect(euKor[0]).toEqual(['2025-01-01', '2025-03-31']);
    expect(euKor.at(-1)).toEqual(['2026-01-01', '2026-03-31']);
    expect(euKor).toHaveLength(5);
  });
});
