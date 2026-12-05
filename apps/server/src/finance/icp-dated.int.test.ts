/**
 * Whombat Finance's Opgaaf ICP and the EU thresholds against real Postgres: the ICP and threshold settings, the ICP
 * listing (each supply in the period it was supplied, credits of an earlier filing as corrections, VAT id formats, box
 * 3b compared over the same period), the €50,000 schedule and the yearly permit, the EU-KOR quarterly report with the
 * €10,000 placement per sale, older apps, the period package's `icp` section and the assistant's reports.
 *
 * And over time: settings changed partway through a year (EU-KOR left in
 * May, a monthly cadence from 1 March, a yearly permit dropped in April or ended the next year, a permit date entered in
 * January or cleared, a December service invoiced in January), corrections booked later (a reversal of December's
 * goods, a credit of an earlier shipment abroad, a credit that brings the year under €10,000 after a sale passed it), a
 * customer edited after posting, an empty period, and an older app reading and editing a sales invoice (also when its
 * edit is stale).
 *
 * Needs Postgres: the reports read booked entries, reversals and documents through their snapshots, the settings
 * history from `finance_admin_changes`, and the period package is streamed from them.
 */
import { FinancePackageManifest } from '@whombat/core';
import { FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeAdministrations, financeCounterparties } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { callTool } from '../mcp/server';
import { TEST_BURROW_ID } from '../seed/test-world';
import { receivableLine, saleLine, salesKit, taxedSale, untaxedSale } from '../test/finance-sales';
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

const goods = (amount: number, party: string) => untaxedSale(amount, 'eu_goods', party);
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

async function business(name: string, over: Record<string, unknown> = {}) {
  const created = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, { startDate: '2025-01-01', ...over }),
  });
  return created.administration.id as string;
}

const change = async (adminId: string, changes: Record<string, unknown>, effectiveFrom: string) =>
  apiCall('finance.administrationsUpdate', {
    params: { administrationId: adminId },
    body: { expectedVersion: await versionOf(adminId), changes, effectiveFrom },
  });

const icpOf = (adminId: string, period: string, minor?: number) =>
  apiCall('finance.reportsIcp', { query: { administrationId: adminId, period } }, minor);

const icpCsvOf = async (adminId: string, period: string) =>
  (await financeCsv(db(), await adminRowOf(adminId), { report: 'icp', period }, '2026-08-01')).csv;

const thresholdsOf = (adminId: string, quarter: string) =>
  apiCall('finance.reportsThresholds', { query: { administrationId: adminId, quarter } });

async function packageEntries(adminId: string, period: string, locale?: string) {
  const chunks: Buffer[] = [];
  for await (const chunk of streamPeriodPackage(
    db(),
    financeArchive(t.services),
    TEST_BURROW_ID,
    await adminRowOf(adminId),
    period,
    '2026-12-01',
    'Europe/Amsterdam',
    { extraSections: [icpPackageSection], ...(locale ? { locale } : {}) },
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

const packageFiles = async (adminId: string, period: string) => (await packageEntries(adminId, period)).icp;

const rowsOf = (rows: { country: string; amount: number }[]) => rows.map((r) => [r.country, r.amount]);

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
    const quarter = await packageEntries(adminId, '2026-Q1');
    expect(quarter.icp).toEqual([
      'icp/eu-kor.csv',
      'icp/icp-2026-01.csv',
      'icp/icp-2026-02.csv',
      'icp/icp-2026-03.csv',
    ]);
    const year = await packageEntries(adminId, '2026');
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

  it('gives a yearly filing with no date until the permit’s date is entered', async () => {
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
    expect((await packageEntries(adminId, '2025')).icp).toEqual(['icp/icp-2025-Q4.csv']);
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
    const { manifest } = await packageEntries(adminId, '2025');
    const euKor = manifest.files
      .filter((f) => f.source?.kind === 'eu_kor')
      .map((f) => [(f.source as { from: string }).from, (f.source as { to: string }).to]);
    expect(euKor[0]).toEqual(['2025-01-01', '2025-03-31']);
    expect(euKor.at(-1)).toEqual(['2026-01-01', '2026-03-31']);
    expect(euKor).toHaveLength(5);
  });
});

describe('EU-KOR over the year', () => {
  it('reports the quarter it ended in, and keeps the earlier quarters’ reports and downloads', async () => {
    const adminId = await business('EuKorLeftBiz', { euKor: true, euKorCountries: ['BE'] });
    await postSale(adminId, '2026-02-01', taxedSale(100_000));
    await postSale(adminId, '2026-04-15', taxedSale(200_000));
    await change(adminId, { euKor: false }, '2026-05-10');

    const q1 = await thresholdsOf(adminId, '2026-Q1');
    expect(q1.euKor.appliedQuarters).toEqual(['2026-Q1', '2026-Q2']);
    expect(q1.euKor.quarterReport.required).toBe(true);
    const q2 = await thresholdsOf(adminId, '2026-Q2');
    expect(q2.euKor.quarterReport).toMatchObject({ required: true, due: '2026-07-31' });
    expect(rowsOf(q2.euKor.quarterReport.rows)).toEqual([
      ['NL', 200_000],
      ['BE', 0],
    ]);
    expect((await thresholdsOf(adminId, '2026-Q3')).euKor.quarterReport.required).toBe(false);

    for (const [quarter, due] of [
      ['2026-Q1', '2026-04-30'],
      ['2026-Q2', '2026-07-31'],
    ] as const) {
      const csv = await rawApiCall(
        'finance.exportsCsv',
        { query: { administrationId: adminId, report: 'eu_kor', period: quarter } },
        FINANCE_ICP_MINOR,
      );
      expect(String(csv), quarter).toContain(due);
    }
    const files = await packageFiles(adminId, '2026');
    expect(files.filter((f) => f.startsWith('icp/eu-kor'))).toEqual([
      'icp/eu-kor-2026-Q1.csv',
      'icp/eu-kor-2026-Q2.csv',
    ]);
  });

  it('places a credit in the country of the sale it credits', async () => {
    const adminId = await business('EuKorCreditBiz', { euKor: true, euKorCountries: ['BE', 'DE'] });
    // Its sales account says it holds goods, which count towards €10,000.
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
    const be = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    const de = await seedParty(adminId, 'Anna Beispiel', { vatId: null, country: 'DE' });
    const invoice = (issueDate: string, net: number, credits: string | null = null) =>
      seedDossier({
        adminId,
        kind: credits ? 'sales_credit_note' : 'sales_invoice',
        counterpartyId: be,
        issueDate,
        invoiceNumber: `V-${issueDate}`,
        net,
        vat: Math.round(net * 0.21),
        vatRate: '21',
        buyerName: 'Jan Voorbeeld',
        relatedDossierId: credits,
      });
    // February's Belgian shipment stays Dutch (before €10,000); May's passes it and is German.
    const february = await invoice('2026-02-01', 600_000);
    await postSale(adminId, '2026-02-01', taxedSale(600_000, be), be, february);
    await postSale(adminId, '2026-05-01', taxedSale(600_000, de), de);
    // A €1,000 credit in August for February's shipment, linked to its credit note once booked: the report reads the
    // link, not how the draft was made.
    const credit = await invoice('2026-08-01', 100_000, february);
    const booked = await postSale(adminId, '2026-08-01', taxedSale(-100_000, be), be);
    await db().execute(sql`update finance_proposals set dossier_id = ${credit} where id = (select p.proposal_id
      from finance_postings p join finance_entries e on e.posting_id = p.id where e.id = ${booked.entryId})`);
    const q2 = await thresholdsOf(adminId, '2026-Q2');
    expect(rowsOf(q2.euKor.quarterReport.rows)).toEqual([
      ['NL', 0],
      ['BE', 0],
      ['DE', 600_000],
    ]);
    const q3 = await thresholdsOf(adminId, '2026-Q3');
    expect(rowsOf(q3.euKor.quarterReport.rows)).toEqual([
      ['NL', -100_000],
      ['BE', 0],
      ['DE', 0],
    ]);
  });

  it('keeps a sale where it was when it passed €10,000, after a later credit brings the year under it', async () => {
    const adminId = await business('EuKorDatedCrossingBiz', { euKor: true, euKorCountries: ['BE', 'DE'] });
    await revenueAccount(adminId, '8000', 'Omzet hoog tarief', null, 'goods');
    const be = await seedParty(adminId, 'Jan Voorbeeld', { vatId: null, country: 'BE' });
    const de = await seedParty(adminId, 'Anna Beispiel', { vatId: null, country: 'DE' });
    const document = (issueDate: string, net: number, credits: string | null = null) =>
      seedDossier({
        adminId,
        kind: credits ? 'sales_credit_note' : 'sales_invoice',
        counterpartyId: be,
        issueDate,
        invoiceNumber: `V-${issueDate}`,
        net,
        vat: Math.round(net * 0.21),
        vatRate: '21',
        buyerName: 'Jan Voorbeeld',
        relatedDossierId: credits,
      });
    // €6,000 to Belgium in February stays Dutch; €5,000 to Germany in May passes €10,000 and is German.
    const february = await document('2026-02-01', 600_000);
    await postSale(adminId, '2026-02-01', taxedSale(600_000, be), be, february);
    await postSale(adminId, '2026-05-01', taxedSale(500_000, de), de);
    const countryLines = (csv: string) => csv.split(/\r?\n/).filter((l) => /^([^,]*,){4}[A-Z]{2},/.test(l));
    const q2 = async () => ({
      rows: rowsOf((await thresholdsOf(adminId, '2026-Q2')).euKor.quarterReport.rows),
      csv: countryLines(
        (
          await financeCsv(
            db(),
            await adminRowOf(adminId),
            { report: 'eu_kor', period: '2026-Q2' },
            '2026-08-01',
          )
        ).csv,
      ),
    });
    const before = await q2();
    expect(before.rows).toContainEqual(['DE', 500_000]);
    expect(before.csv.length).toBeGreaterThan(0);
    // In July €2,000 of February's shipment comes back: the year is at €9,000.
    const credit = await document('2026-07-01', 200_000, february);
    const booked = await postSale(adminId, '2026-07-01', taxedSale(-200_000, be), be);
    await db().execute(sql`update finance_proposals set dossier_id = ${credit} where id = (select p.proposal_id
      from finance_postings p join finance_entries e on e.posting_id = p.id where e.id = ${booked.entryId})`);
    expect(await q2()).toEqual(before);
  });
});

describe('the ICP cadence', () => {
  it('counts a correction against the filing it amends: February’s €55,000 is still monthly', async () => {
    const adminId = await business('IcpCorrectionCadenceBiz', { icpPeriod: 'quarter' });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    const december = await postSale(adminId, '2025-12-10', goods(1_000_000, party), party);
    await postSale(adminId, '2026-02-10', goods(5_500_000, party), party);
    await apiCall('finance.entriesReverse', {
      params: { entryId: december.entryId },
      body: { entryDate: '2026-03-05', reason: 'Returned', idempotencyKey: key() },
    });

    const q1 = await icpOf(adminId, '2026-Q1');
    expect(q1.cadence.crossingQuarter).toMatchObject({ quarter: '2026-Q1', crossedInMonth: 2 });
    expect(q1.corrections).toEqual([
      expect.objectContaining({ amount: -1_000_000, correctsFrom: '2025-10-01' }),
    ]);
    expect(q1.box3b.icpCorrectionsBase).toBe(-1_000_000);
    // The Overview reads the same: goods passed €50,000 in the first quarter.
    const overview = await apiCall('finance.overview', { query: { administrationId: adminId } });
    expect(overview.businesses[0]?.thresholds).toContainEqual(
      expect.objectContaining({ kind: 'icp_goods', exceededQuarter: '2026-Q1' }),
    );
  });

  it('changes at a filing boundary: a monthly cadence from 1 March leaves the first quarter quarterly', async () => {
    const adminId = await business('IcpMarchMonthlyBiz', { icpPeriod: 'quarter' });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2026-01-15', goods(100_000, party), party);
    await change(adminId, { icpPeriod: 'month' }, '2026-03-01');

    const january = await icpOf(adminId, '2026-01');
    expect(january.cadence).toMatchObject({ chosen: 'quarter', periodIsFiling: false });
    expect(january.cadence.filings).toEqual([
      expect.objectContaining({ kind: 'quarter', from: '2026-01-01', to: '2026-03-31' }),
    ]);
    expect((await icpOf(adminId, '2026-03')).cadence.chosen).toBe('quarter');
    expect((await icpOf(adminId, '2026-04')).cadence).toMatchObject({
      chosen: 'month',
      periodIsFiling: true,
    });
  });

  it('files a year by its permit only when the permit covers the whole year, with no overlapping files', async () => {
    const adminId = await business('IcpPermitDroppedBiz', {
      vatPeriod: 'year',
      icpPeriod: 'year',
      icpYearlyPermit: true,
      icpYearlyPermitDue: '2027-03-15',
    });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2026-02-10', goods(100_000, party), party);
    await postSale(adminId, '2026-08-10', goods(100_000, party), party);
    await change(adminId, { icpYearlyPermit: false, icpPeriod: 'quarter' }, '2026-04-01');

    const year = await icpOf(adminId, '2026');
    expect(year.cadence.filings.map((f: { kind: string }) => f.kind)).toEqual([
      'quarter',
      'quarter',
      'quarter',
      'quarter',
    ]);
    expect(await packageFiles(adminId, '2026')).toEqual(['icp/icp-2026-Q1.csv', 'icp/icp-2026-Q3.csv']);
  });

  it('reads one yearly decision for the whole year: quarterly VAT returns from 1 April end the yearly filing for all of it', async () => {
    const adminId = await business('IcpVatQuarterlyBiz', {
      vatPeriod: 'year',
      icpPeriod: 'year',
      icpYearlyPermit: true,
      icpYearlyPermitDue: '2027-03-15',
    });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2026-02-10', goods(100_000, party), party);
    await postSale(adminId, '2026-08-10', goods(100_000, party), party);
    // Only the VAT return period changes.
    await change(adminId, { vatPeriod: 'quarter' }, '2026-04-01');

    for (const period of ['2026-Q1', '2026-Q3', '2026']) {
      const { cadence } = await icpOf(adminId, period);
      expect(cadence.yearlyPermit.vatYearly).toBe(false);
      expect(cadence.filings.every((f: { kind: string }) => f.kind === 'quarter')).toBe(true);
    }
    expect(await packageFiles(adminId, '2026')).toEqual(['icp/icp-2026-Q1.csv', 'icp/icp-2026-Q3.csv']);
  });

  it('counts a December service invoiced in January towards December’s year for the permit’s €15,000', async () => {
    const adminId = await business('IcpPermitSupplyYearBiz', {
      vatPeriod: 'year',
      icpPeriod: 'year',
      icpYearlyPermit: true,
      icpYearlyPermitDue: '2026-03-31',
    });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    const services = (amount: number) => untaxedSale(amount, 'eu_services', party);
    await postSale(adminId, '2025-06-10', services(1_400_000), party);
    // €2,000 of work on 29 December, invoiced and booked on 2 January: the 2025 listing holds €16,000.
    const late = await seedDossier({
      adminId,
      kind: 'sales_invoice',
      counterpartyId: party,
      issueDate: '2026-01-02',
      supplyDate: '2025-12-29',
      invoiceNumber: 'V-2026-001',
      net: 200_000,
      vat: 0,
      vatRate: null,
      buyerName: 'Beispiel GmbH',
      buyerVatId: 'DE123456789',
    });
    await postSale(adminId, '2026-01-02', services(200_000), party, late);

    const year = await icpOf(adminId, '2025');
    expect(year.box3b.icpTotalBase).toBe(1_600_000);
    expect(year.cadence.yearlyPermit).toMatchObject({ euSuppliesOk: false, eligible: false });
    expect((await icpOf(adminId, '2025-Q2')).cadence.yearlyPermit.eligible).toBe(false);
    expect(await packageFiles(adminId, '2025')).toEqual(['icp/icp-2025-Q2.csv', 'icp/icp-2025-Q4.csv']);
  });

  it('leaves interest and what the owner marked not a sale out of the permit’s €200,000', async () => {
    const adminId = await business('IcpPermitTurnoverBiz', {
      vatPeriod: 'year',
      icpPeriod: 'year',
      icpYearlyPermit: true,
      icpYearlyPermitDue: '2026-03-31',
    });
    await revenueAccount(adminId, '8910', 'Subsidies', null, 'not_sale');
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2025-03-10', taxedSale(19_000_000));
    await postSale(adminId, '2025-06-10', goods(100_000, party), party);
    // €10,000 of bank interest and a €10,000 grant would take the year past €200,000.
    await postSale(adminId, '2025-09-10', [receivableLine(1_000_000), saleLine('8100', 1_000_000, 'none')]);
    await postSale(adminId, '2025-10-10', [
      receivableLine(1_000_000),
      saleLine('8910', 1_000_000, 'nl_exempt'),
    ]);
    const { cadence } = await icpOf(adminId, '2025');
    expect(cadence.yearlyPermit).toMatchObject({ turnoverOk: true, eligible: true });
  });

  it('finds the permit’s date entered in January for the year before', async () => {
    const adminId = await business('IcpPermitDateLateBiz', {
      vatPeriod: 'year',
      icpPeriod: 'year',
      icpYearlyPermit: true,
    });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2025-06-10', goods(100_000, party), party);
    await change(adminId, { icpYearlyPermitDue: '2026-03-15' }, '2026-01-10');
    expect((await icpOf(adminId, '2025')).cadence).toMatchObject({ due: '2026-03-15', dueSource: 'permit' });
  });

  it('forgets a permit date entered by mistake once it is cleared', async () => {
    const adminId = await business('IcpPermitDateClearedBiz', {
      vatPeriod: 'year',
      icpPeriod: 'year',
      icpYearlyPermit: true,
    });
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(adminId, '2025-06-10', goods(100_000, party), party);
    await change(adminId, { icpYearlyPermitDue: '2026-03-15' }, '2026-01-10');
    await change(adminId, { icpYearlyPermitDue: null }, '2026-01-11');
    const { cadence } = await icpOf(adminId, '2025');
    expect(cadence.due).toBeNull();
    expect(cadence.yearlyPermit.dateMissing).toBe(true);
    expect(await icpCsvOf(adminId, '2025')).not.toContain('2026-03-15');
  });

  it('keeps the date of the year the permit covered when the owner ends the permit', async () => {
    // Unticking the permit in Settings clears its date in the same change; a request that only ends the permit has the
    // server clear it.
    const endings = [
      { icpYearlyPermit: false, icpPeriod: 'quarter', icpYearlyPermitDue: null },
      { icpYearlyPermit: false, icpPeriod: 'quarter' },
    ];
    for (const [i, ending] of endings.entries()) {
      const adminId = await business(`IcpPermitEndedBiz_${i}`, {
        vatPeriod: 'year',
        icpPeriod: 'year',
        icpYearlyPermit: true,
        icpYearlyPermitDue: '2026-03-15',
      });
      const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
      await postSale(adminId, '2025-06-10', goods(100_000, party), party);
      await change(adminId, ending, '2026-01-01');
      const { cadence } = await icpOf(adminId, '2025');
      expect(cadence, `ending ${i}`).toMatchObject({ due: '2026-03-15', dueSource: 'permit' });
      expect(await icpCsvOf(adminId, '2025'), `ending ${i}`).toContain('2026-03-15');
    }
  });
});

describe('an ICP row and an empty period', () => {
  it('keeps the booked invoice’s buyer VAT id after the customer is edited', async () => {
    const adminId = await business('IcpBuyerIdBiz');
    const party = await seedParty(adminId, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    const invoice = await seedDossier({
      adminId,
      kind: 'sales_invoice',
      counterpartyId: party,
      issueDate: '2026-02-10',
      invoiceNumber: 'V-2026-010',
      net: 100_000,
      vat: 0,
      vatRate: null,
      buyerName: 'Beispiel GmbH',
      buyerVatId: 'DE123456789',
    });
    await postSale(adminId, '2026-02-10', goods(100_000, party), party, invoice);
    await db()
      .update(financeCounterparties)
      .set({ vatId: 'DE999999999' })
      .where(eq(financeCounterparties.id, party));
    const q1 = await icpOf(adminId, '2026-Q1');
    expect(q1.goods.map((r: { vatId: string }) => r.vatId)).toEqual(['DE123456789']);
  });

  it('gives an empty period no dates to file by, and keeps them for a month inside a filing with supplies', async () => {
    const adminId = await business('IcpEmptyMonthlyBiz', { icpPeriod: 'month' });
    const empty = await icpOf(adminId, '2026-Q2');
    expect(empty.hasSupplies).toBe(false);
    expect(empty.cadence.filings).toHaveLength(3);
    expect(empty.cadence.filings.map((f: { due: string | null }) => f.due)).toEqual([null, null, null]);
    expect(empty.cadence.due).toBeNull();

    // A quarterly filer's empty May lies inside the second quarter's filing, which has April's supply.
    const quarterly = await business('IcpMonthInsideBiz', { icpPeriod: 'quarter' });
    const party = await seedParty(quarterly, 'Beispiel GmbH', { vatId: 'DE123456789', country: 'DE' });
    await postSale(quarterly, '2026-04-10', goods(100_000, party), party);
    const may = await icpOf(quarterly, '2026-05');
    expect(may.hasSupplies).toBe(false);
    expect(may.cadence.filings).toEqual([expect.objectContaining({ kind: 'quarter', due: '2026-07-31' })]);

    // A quarterly filer's empty quarter has a filing date, which its CSV leaves out.
    const quiet = await business('IcpEmptyBiz', { icpPeriod: 'quarter' });
    const emptyQuarter = await icpOf(quiet, '2026-Q2');
    expect(emptyQuarter.hasSupplies).toBe(false);
    expect(await icpCsvOf(quiet, '2026-Q2')).not.toContain(emptyQuarter.cadence.due);
  });
});

describe('the period package in the box’s language', () => {
  it('says in Dutch that nothing went to other EU countries, and why a business in dollars has no ICP files', async () => {
    const empty = await business('IcpPackageDutchBiz');
    const { manifest } = await packageEntries(empty, '2026-Q2', 'nl');
    expect(manifest.sections.icp?.note).toBe(tServer('nl', 'finance.package.icp.none'));
    expect(manifest.sections.icp?.note).not.toBe(tServer('en', 'finance.package.icp.none'));

    const dollars = await business('IcpPackageDollarBiz', { baseCurrency: 'USD' });
    const usd = await packageEntries(dollars, '2026-Q2', 'nl');
    expect(usd.manifest.omitted).toContainEqual(
      expect.objectContaining({
        section: 'icp',
        reason: 'vat_not_eur',
        message: tServer('nl', 'finance.package.icp.notEur'),
      }),
    );
  });
});

describe('an older app and a sales invoice’s supply date', () => {
  it('reads, edits and is refused a stale edit without the date or its evidence, and its edit keeps the date', async () => {
    const adminId = await business('SupplyDateOlderAppBiz');
    const dossierId = await seedDossier({
      adminId,
      kind: 'sales_invoice',
      issueDate: '2026-04-02',
      invoiceNumber: 'V-2026-041',
      net: 100_000,
      vat: 21_000,
      vatRate: '21',
    });
    type Seen = { dossier: { version: number; fields: Record<string, unknown>; evidence: object } };
    const read = async (minor: number) =>
      (await apiCall('finance.dossiersGet', { params: { dossierId } }, minor)) as Seen;
    const edit = (minor: number, expectedVersion: number, fields: Record<string, unknown>) =>
      apiCall(
        'finance.dossiersUpdateFields',
        { params: { dossierId }, body: { expectedVersion, fields } },
        minor,
      ) as Promise<Seen>;
    // The owner sets the day on today's app: it is saved with where it came from.
    const now = await read(FINANCE_ICP_MINOR);
    const dated = await edit(FINANCE_ICP_MINOR, now.dossier.version, {
      ...now.dossier.fields,
      supplyDate: '2026-03-29',
    });
    expect(dated.dossier.evidence).toHaveProperty('supplyDate');
    const without = (d: Seen['dossier']) => {
      expect(d.fields).not.toHaveProperty('supplyDate');
      expect(d.evidence).not.toHaveProperty('supplyDate');
    };

    const older = FINANCE_ICP_MINOR - 1;
    const seen = await read(older);
    without(seen.dossier);
    const edited = await edit(older, seen.dossier.version, { ...seen.dossier.fields, invoiceNumber: 'V-41' });
    without(edited.dossier);
    // An edit made on the version read before that one is refused with the dossier as it is, still without the date.
    const stale = await edit(older, seen.dossier.version, {
      ...seen.dossier.fields,
      invoiceNumber: 'V-42',
    }).catch((err: { extra?: { details?: { current?: Seen['dossier'] } } }) => err);
    const current = (stale as { extra?: { details?: { current?: Seen['dossier'] } } }).extra?.details
      ?.current;
    expect(current?.fields).toMatchObject({ invoiceNumber: 'V-41' });
    without(current as Seen['dossier']);

    expect((await read(FINANCE_ICP_MINOR)).dossier.fields).toMatchObject({
      invoiceNumber: 'V-41',
      supplyDate: '2026-03-29',
    });
  });
});
