/**
 * The Opgaaf ICP and EU-KOR over time, against real Postgres: settings changed partway through a year (EU-KOR left in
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
const { db, key, apiCall: rawApiCall, adminBody, versionOf, seedParty, seedDossier } = kit;
const { postSale, revenueAccount } = salesKit(t, key);
const apiCall: typeof rawApiCall = (id, input, minor = FINANCE_ICP_MINOR) => rawApiCall(id, input, minor);

beforeAll(() => kit.init());

const goods = (amount: number, party: string) => untaxedSale(amount, 'eu_goods', party);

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

const icpOf = (adminId: string, period: string) =>
  apiCall('finance.reportsIcp', { query: { administrationId: adminId, period } });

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
  return { entries, manifest };
}

async function packageFiles(adminId: string, period: string) {
  const { entries } = await packageEntries(adminId, period);
  return [...entries.keys()].filter((k) => k.startsWith('icp/')).sort();
}

const rowsOf = (rows: { country: string; amount: number }[]) => rows.map((r) => [r.country, r.amount]);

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
      expect(JSON.stringify(csv), quarter).toContain(due);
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

  it('gives an empty period no date to file by in its CSV', async () => {
    const adminId = await business('IcpEmptyBiz', { icpPeriod: 'quarter' });
    const empty = await icpOf(adminId, '2026-Q2');
    expect(empty.hasSupplies).toBe(false);
    const csv = await financeCsv(
      db(),
      await adminRowOf(adminId),
      { report: 'icp', period: '2026-Q2' },
      '2026-08-01',
    );
    expect(csv.csv).not.toContain(empty.cadence.due);
  });

  it('gives an empty quarter of a monthly filer no dates, and keeps them for a month inside a filing with supplies', async () => {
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
