/**
 * Integration tests for Finance's period package (`finance.exportsPackage`), beside `package.int.test.ts`:
 * - one set of dates for every file of a fiscal year that starts in July (VAT returns by quarter inside it);
 * - differences as Compare shows them now: resolved ones gone, a period's new ones found without opening Compare, an
 *   explanation beside the figures it was given for, and a half-done import of the accountant's figures waiting;
 * - a year's entries read without one query parameter per entry (Postgres takes at most 65,535 in one query);
 * - file names and sources only from the business the package is for;
 * - originals that can't be read or cleaned listed as left out, and a file only a line cites in `other`;
 * - an app from before the package refused, while its CSV exports go on working.
 *
 * Needs Postgres: postings, Compare's stored differences, imports and documents are read in the package's snapshot,
 * and the package streams over a real session.
 */
import { randomBytes } from 'node:crypto';
import { truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FinancePackageManifest, newId } from '@whombat/core';
import { FINANCE_PERIOD_PACKAGE_MINOR } from '@whombat/protocol/session';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../db/client';
import * as schema from '../../db/schema/index';
import {
  financeAccounts,
  financeAdministrations,
  financeDifferences,
  financeDocumentSources,
  financeDocuments,
  financeEntries,
  financeImports,
  financeLines,
  financeReferenceBalances,
} from '../../db/schema/index';
import { STREAM_RESET } from '../../managed/ports';
import { TEST_WAYS, type TestSessionClient } from '../../managed/testing';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { makeJpeg } from '../../test/feedback';
import { B, line, must, type Ok, packageKit } from '../../test/finance-package';
import { useManagedRuntime } from '../../test/managed';
import { readZipEntries } from '../../test/zip';
import { financeArchive } from '../archive';
import { openItems } from '../booking/facts';
import { inSnapshot } from './balances';
import { streamPeriodPackage } from './package';
import { loadPackageOriginals } from './package-originals';

const m = useManagedRuntime({ seed: true });
let owner: TestSessionClient;
const kit = packageKit(m, () => owner);
const { switchTo, upload, post, exportCsv, downloadPackage, archivePathOf, linkDossier } = kit;

// A business's name is unique, and a test run again after a failure makes its businesses again in the same database.
let made = 0;
const createAdmin: typeof kit.createAdmin = (name, options) => kit.createAdmin(`${name} ${++made}`, options);

function manifestOf(entries: ReturnType<typeof readZipEntries>) {
  return FinancePackageManifest.parse(
    JSON.parse(must(entries.get('manifest.json'), 'manifest').bytes.toString('utf8')),
  );
}

/** The rows of `accountant/differences.csv` as objects by column. */
function differences(entries: ReturnType<typeof readZipEntries>): Record<string, string>[] {
  const text = must(entries.get('accountant/differences.csv'), 'differences').bytes.toString('utf8');
  const [head, ...rows] = text.trimEnd().split('\r\n');
  const columns = must(head, 'header').split(',');
  // The test's own values hold no commas or quotes.
  return rows.map((r) => Object.fromEntries(r.split(',').map((v, i) => [columns[i] ?? String(i), v])));
}

/** The rows of a `reports/comparison*.csv` as objects by column. */
function comparisonCsv(entries: ReturnType<typeof readZipEntries>, path: string): Record<string, string>[] {
  const text = must(entries.get(path), path).bytes.toString('utf8');
  const [head, ...rows] = text.trimEnd().split('\r\n');
  const columns = must(head, 'header').split(',');
  return rows.map((r) => Object.fromEntries(r.split(',').map((v, i) => [columns[i] ?? String(i), v])));
}

async function setReferenceVat(administrationId: string, period: string, rubrics: unknown[]): Promise<void> {
  expect(
    await owner.request('finance.referenceSetVat', {
      params: B,
      body: { administrationId, period, rubrics },
    }),
  ).toMatchObject({ t: 'result' });
}

/** Opens Compare for a period, as the owner would (it keeps the stored differences up to date). */
async function compare(administrationId: string, period: string) {
  const cmp = (await owner.request('finance.reportsComparison', {
    params: B,
    query: { administrationId, period },
  })) as unknown as Ok;
  expect(cmp, JSON.stringify(cmp)).toMatchObject({ t: 'result' });
  return cmp.output.rows as {
    scope: string;
    key: string;
    ours: number;
    theirs: number | null;
    differenceId: string | null;
  }[];
}

const sale = (amount: number) => [
  line('1300', amount + (amount * 21) / 100, 0),
  line('8000', 0, amount, { vatCode: 'nl_high', vatBase: amount }),
  line('1500', 0, (amount * 21) / 100, { vatCode: 'nl_high', vatBase: amount }),
];

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(await m.enroll(IDS.mara));
  await switchTo(true);
});

describe('the period package’s periods and differences', () => {
  it('gives every file of a fiscal year from July the same dates, with a VAT return per quarter', async () => {
    const zomer = await createAdmin('Zomer', { fiscalYearStartMonth: 7, startDate: '2027-07-01' });
    await post(zomer, '2027-11-10', sale(100_000), 'sales', 'November sale');
    await post(zomer, '2028-01-15', sale(50_000), 'sales', 'January sale');

    const entries = readZipEntries((await downloadPackage(zomer, '2027')).bytes);
    const manifest = manifestOf(entries);
    expect(manifest.range).toEqual({ from: '2027-07-01', to: '2028-06-30' });
    // Never the calendar year 2027's VAT return: its quarters inside the fiscal year, each named after its own.
    expect(entries.has('reports/vat.csv')).toBe(false);
    for (const q of ['2027-Q3', '2027-Q4', '2028-Q1', '2028-Q2']) {
      expect(entries.has(`reports/vat-${q}.csv`), q).toBe(true);
      expect(entries.has(`reports/comparison-${q}.csv`), q).toBe(true);
    }
    // The January sale is in the journal and in the VAT return of its quarter, as Reports exports it.
    expect(must(entries.get('reports/journal.csv'), 'journal').bytes.toString('utf8')).toContain(
      'January sale',
    );
    expect(must(entries.get('reports/vat-2028-Q1.csv'), 'vat').bytes.toString('utf8')).toBe(
      await exportCsv(zomer, 'vat', { period: '2028-Q1' }),
    );
    expect(must(entries.get('reports/vat-2027-Q4.csv'), 'vat').bytes.toString('utf8')).toBe(
      await exportCsv(zomer, 'vat', { period: '2027-Q4' }),
    );
    // Every file says its dates, and none reaches outside the package's.
    for (const f of manifest.files) {
      const s = f.source as { from?: string; to?: string };
      if (s.from) expect(s.from >= manifest.range.from, f.path).toBe(true);
      if (s.to) expect(s.to <= manifest.range.to, f.path).toBe(true);
      if (f.path.startsWith('reports/vat') || f.path.startsWith('reports/comparison')) {
        expect(s.from, f.path).toBeDefined();
        expect(s.to, f.path).toBeDefined();
      }
    }
    const diffSource = must(
      manifest.files.find((f) => f.path === 'accountant/differences.csv'),
      'differences source',
    ).source as { subPeriods: string[] };
    expect(diffSource.subPeriods).not.toContain('2027');
    expect(diffSource.subPeriods).toContain('2028-Q1');
  });

  it('covers a yearly VAT return’s calendar year when asked (vatYear), with that return in it', async () => {
    const mei = await createAdmin('Mei', {
      fiscalYearStartMonth: 5,
      vatPeriod: 'year',
      startDate: '2026-05-01',
    });
    await post(mei, '2027-02-10', sale(40_000), 'sales', 'February sale');
    await post(mei, '2027-11-10', sale(60_000), 'sales', 'November sale');

    const entries = readZipEntries((await downloadPackage(mei, '2027', { vatYear: true })).bytes);
    expect(manifestOf(entries).range).toEqual({ from: '2027-01-01', to: '2027-12-31' });
    expect(must(entries.get('reports/journal.csv'), 'journal').bytes.toString('utf8')).toContain(
      'February sale',
    );
    // The return itself, as Reports exports it, not the fiscal year's months.
    expect(must(entries.get('reports/vat.csv'), 'vat').bytes.toString('utf8')).toBe(
      await exportCsv(mei, 'vat', { period: '2027' }),
    );
    expect([...entries.keys()].some((p) => p.startsWith('reports/vat-'))).toBe(false);
  });

  it('shows the differences Compare shows now, with explanations beside their figures', async () => {
    const nu = await createAdmin('Nu');
    await post(nu, '2027-01-10', sale(100_000), 'sales', 'Q1 sale');
    await post(nu, '2027-04-10', sale(10_000), 'sales', 'Q2 sale');

    // Q1: the accountant's 1a differs; the owner explains it; then 5b differs too, and the accountant's 5b is fixed
    // later without Compare being opened again.
    await setReferenceVat(nu, '2027-Q1', [
      { rubric: '1a', base: 99_000, vat: 20_800 },
      { rubric: '5b', base: null, vat: 4_000 },
    ]);
    const rows = await compare(nu, '2027-Q1');
    const oneA = must(
      rows.find((r) => r.key === '1a'),
      '1a',
    );
    expect(
      await owner.request('finance.differencesExplain', {
        params: { ...B, differenceId: must(oneA.differenceId, '1a id') },
        body: {
          ours: oneA.ours,
          theirs: must(oneA.theirs, '1a theirs'),
          explanation: 'Rounding at the accountant',
        },
      }),
    ).toMatchObject({ t: 'result' });
    const ours5b = must(
      rows.find((r) => r.key === '5b'),
      '5b',
    ).ours;
    // The accountant's figures change: 5b now agrees, 1a moves away from what was explained.
    await setReferenceVat(nu, '2027-Q1', [
      { rubric: '1a', base: 99_000, vat: 20_700 },
      { rubric: '5b', base: null, vat: ours5b },
    ]);
    // Q2: a difference nobody looked at in Compare yet.
    await setReferenceVat(nu, '2027-Q2', [{ rubric: '1a', base: 10_000, vat: 2_000 }]);

    const year = differences(readZipEntries((await downloadPackage(nu, '2027')).bytes));
    const q1 = year.filter((r) => r.period === '2027-Q1');
    expect(q1.find((r) => r.key === '5b')).toBeUndefined();
    const moved = must(
      q1.find((r) => r.key === '1a'),
      'Q1 1a',
    );
    expect(moved.status).toBe('open');
    expect(moved.explanation).toBe('');
    expect(moved['earlier explanation']).toBe('Rounding at the accountant');
    expect(moved['earlier accountant']).toBe('208.00');
    expect(moved.accountant).toBe('207.00');
    const q2 = must(
      year.find((r) => r.period === '2027-Q2' && r.key === '1a'),
      'Q2 1a',
    );
    expect(q2.status).toBe('open');
    expect([q2.from, q2.to]).toEqual(['2027-04-01', '2027-06-30']);
  });

  it('keeps the figures an explanation was given for even after Compare refreshes through agreement', async () => {
    const seq = await createAdmin('Reeks');
    await post(seq, '2027-01-10', sale(100_000), 'sales', 'Q1 sale');
    // 1. Whombat has €210 VAT in 1a; accountant has €208. Owner opens Compare and explains it.
    await setReferenceVat(seq, '2027-Q1', [{ rubric: '1a', base: 100_000, vat: 20_800 }]);
    const first = await compare(seq, '2027-Q1');
    const oneA = must(
      first.find((r) => r.key === '1a'),
      '1a',
    );
    expect(oneA.ours).toBe(21_000);
    expect(
      await owner.request('finance.differencesExplain', {
        params: { ...B, differenceId: must(oneA.differenceId, '1a id') },
        body: { ours: 21_000, theirs: 20_800, explanation: 'Rounding at €208' },
      }),
    ).toMatchObject({ t: 'result' });

    // 2. Accountant changes 1a to €210 (agrees with Whombat), and Compare is opened (overwriting stored ours/theirs).
    await setReferenceVat(seq, '2027-Q1', [{ rubric: '1a', base: 100_000, vat: 21_000 }]);
    await compare(seq, '2027-Q1');

    // 3. Accountant changes 1a again to €207; download the package BEFORE Compare refreshes again.
    await setReferenceVat(seq, '2027-Q1', [{ rubric: '1a', base: 100_000, vat: 20_700 }]);
    const beforeRefresh = differences(readZipEntries((await downloadPackage(seq, '2027-Q1')).bytes));
    const row = must(
      beforeRefresh.find((r) => r.period === '2027-Q1' && r.key === '1a'),
      '1a before refresh',
    );
    expect(row.status).toBe('open');
    expect(row.explanation).toBe('');
    expect(row['earlier explanation']).toBe('Rounding at €208');
    expect(row['earlier whombat']).toBe('210.00');
    expect(row['earlier accountant']).toBe('208.00');
    expect(row.accountant).toBe('207.00');

    // 4. Even after Compare refreshes again (reopening the stored row), the earlier figures stay €210 / €208.
    await compare(seq, '2027-Q1');
    const afterRefresh = differences(readZipEntries((await downloadPackage(seq, '2027-Q1')).bytes));
    const reopened = must(
      afterRefresh.find((r) => r.period === '2027-Q1' && r.key === '1a'),
      '1a after refresh',
    );
    expect(reopened.status).toBe('open');
    expect(reopened['earlier explanation']).toBe('Rounding at €208');
    expect(reopened['earlier whombat']).toBe('210.00');
    expect(reopened['earlier accountant']).toBe('208.00');
  });

  it('keeps an explanation the release before writes beside its own figures (€208 → €207 → €206)', async () => {
    const back = await createAdmin('Terug');
    await post(back, '2027-01-10', sale(100_000), 'sales', 'Q1 sale');
    // This release explains Whombat's €210 against the accountant's €208.
    await setReferenceVat(back, '2027-Q1', [{ rubric: '1a', base: 100_000, vat: 20_800 }]);
    const oneA = must(
      (await compare(back, '2027-Q1')).find((r) => r.key === '1a'),
      '1a',
    );
    const id = must(oneA.differenceId, '1a id');
    expect(
      await owner.request('finance.differencesExplain', {
        params: { ...B, differenceId: id },
        body: { ours: 21_000, theirs: 20_800, explanation: 'At €208' },
      }),
    ).toMatchObject({ t: 'result' });
    const rowOf = async () =>
      must((await m.t.services.db.select().from(financeDifferences).where(eq(financeDifferences.id, id)))[0]);
    const by = (await rowOf()).explainedBy;

    // The accountant moves to €207, and Compare opens the difference again.
    await setReferenceVat(back, '2027-Q1', [{ rubric: '1a', base: 100_000, vat: 20_700 }]);
    await compare(back, '2027-Q1');
    expect(await rowOf()).toMatchObject({ status: 'open', ours: 21_000, theirs: 20_700 });

    // Rolled back, the release before this one explains it with its own update, which names none of the new columns.
    const at = '2027-04-20T10:00:00.000Z';
    await m.t.services.db.execute(sql`
      update "finance_differences"
      set "status" = 'explained', "explanation" = ${'At €207'}, "explained_at" = ${at}::timestamptz,
        "explained_by" = ${by}, "updated_at" = ${at}::timestamptz
      where "finance_differences"."id" = ${id}`);
    expect(await rowOf()).toMatchObject({ explainedOurs: 21_000, explainedTheirs: 20_700 });

    // Upgraded again, the accountant moves to €206 and Compare reopens it: the €207 words keep their €207.
    await setReferenceVat(back, '2027-Q1', [{ rubric: '1a', base: 100_000, vat: 20_600 }]);
    await compare(back, '2027-Q1');
    const row = must(
      differences(readZipEntries((await downloadPackage(back, '2027-Q1')).bytes)).find((r) => r.key === '1a'),
      '1a',
    );
    expect(row.status).toBe('open');
    expect(row.accountant).toBe('206.00');
    expect(row['earlier explanation']).toBe('At €207');
    expect(row['earlier whombat']).toBe('210.00');
    expect(row['earlier accountant']).toBe('207.00');
  });

  it('shows a period whose accountant’s figures are half imported as waiting, not its old differences', async () => {
    const half = await createAdmin('Half');
    await post(half, '2027-02-10', sale(100_000), 'sales', 'Q1 sale');
    await setReferenceVat(half, '2027-Q1', [{ rubric: '1a', base: 90_000, vat: 18_900 }]);
    expect((await compare(half, '2027-Q1')).some((r) => r.key === '1a' && r.differenceId)).toBe(true);

    // An audit file of the accountant's balances for Q1 stopped half way: Compare waits for Q1.
    const docId = await upload('accountant-q1.xaf', Buffer.from('<auditfile>half</auditfile>\n'), half);
    const importId = newId('financeImport');
    const at = new Date('2027-04-02T10:00:00Z');
    await m.t.services.db.insert(financeImports).values({
      id: importId,
      burrowId: TEST_BURROW_ID,
      adminId: half,
      kind: 'xaf',
      documentId: docId,
      target: 'reference',
      status: 'running',
      preview: { from: '2027-01-01', to: '2027-03-31' } as never,
      createdAt: at,
      updatedAt: at,
    });
    await m.t.services.db.insert(financeReferenceBalances).values({
      burrowId: TEST_BURROW_ID,
      adminId: half,
      importId,
      periodEnd: '2027-01-31',
      accountCode: '1300',
      balance: 1_000,
      createdAt: at,
    });

    const entries = readZipEntries((await downloadPackage(half, '2027-Q1')).bytes);
    const rows = differences(entries);
    expect(rows.filter((r) => r.status === 'open')).toEqual([]);
    expect(rows.map((r) => [r.period, r.status])).toEqual([['2027-Q1', 'waiting']]);
    const source = must(
      manifestOf(entries).files.find((f) => f.path === 'accountant/differences.csv'),
      'differences',
    ).source as { waitingPeriods?: string[] };
    expect(source.waitingPeriods).toEqual(['2027-Q1']);

    // A full-year waiting import reports each quarter once, never duplicating Q4 on the 2027 wrapper or on months.
    await m.t.services.db
      .update(financeImports)
      .set({ preview: { from: '2027-01-01', to: '2027-12-31' } as never })
      .where(eq(financeImports.id, importId));
    const yearEntries = readZipEntries((await downloadPackage(half, '2027')).bytes);
    const yearSource = must(
      manifestOf(yearEntries).files.find((f) => f.path === 'accountant/differences.csv'),
      'year differences',
    ).source as { waitingPeriods?: string[] };
    expect(yearSource.waitingPeriods).toEqual(['2027-Q1', '2027-Q2', '2027-Q3', '2027-Q4']);
  });

  it('lists balance differences once at Compare’s cadence, without repeating them on months or the year wrapper', async () => {
    const cad = await createAdmin('Cadence');
    await post(cad, '2027-01-15', sale(100_000), 'sales', 'Q1 sale');
    await post(cad, '2027-11-15', sale(50_000), 'sales', 'Q4 sale');
    const at = new Date('2028-01-05T10:00:00Z');
    // Reference balances on mid-quarter Jan 31, quarter-end Mar 31, and year-end Dec 31 (as a full-year XAF leaves).
    await m.t.services.db.insert(financeReferenceBalances).values([
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-01-31',
        accountCode: '1300',
        balance: 120_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-03-31',
        accountCode: '1300',
        balance: 116_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-03-31',
        accountCode: '8000',
        balance: -100_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-03-31',
        accountCode: '1500',
        balance: -21_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-12-31',
        accountCode: '1300',
        balance: 175_500,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-12-31',
        accountCode: '8000',
        balance: -150_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: cad,
        periodEnd: '2027-12-31',
        accountCode: '1500',
        balance: -31_500,
        createdAt: at,
      },
    ]);
    // Explain 1300 on 2027-Q1 and 2027-Q4 (the only periods Compare offers a quarterly filer).
    for (const [period, reason] of [
      ['2027-Q1', 'Timing on 31 March'],
      ['2027-Q4', 'Timing on 31 December'],
    ] as const) {
      const cmp = await compare(cad, period);
      const acc = must(
        cmp.find((r) => r.scope === 'account' && r.key === '1300'),
        `${period} 1300`,
      );
      expect(
        await owner.request('finance.differencesExplain', {
          params: { ...B, differenceId: must(acc.differenceId, `${period} id`) },
          body: { ours: acc.ours, theirs: must(acc.theirs, `${period} theirs`), explanation: reason },
        }),
      ).toMatchObject({ t: 'result' });
    }

    const q1Entries = readZipEntries((await downloadPackage(cad, '2027-Q1')).bytes);
    const q1Rows = differences(q1Entries);
    const q1Manifest = manifestOf(q1Entries);
    expect(q1Manifest.summary.openDifferences).toBe(0);
    expect(q1Manifest.summary.explainedDifferences).toBe(1);
    expect(q1Rows.map((r) => [r.period, r.scope, r.key, r.status, r.explanation])).toEqual([
      ['2027-Q1', 'account', '1300', 'explained', 'Timing on 31 March'],
    ]);

    const yEntries = readZipEntries((await downloadPackage(cad, '2027')).bytes);
    const yRows = differences(yEntries);
    const yManifest = manifestOf(yEntries);
    expect(yManifest.summary.openDifferences).toBe(0);
    expect(yManifest.summary.explainedDifferences).toBe(2);
    expect(yRows.map((r) => [r.period, r.scope, r.key, r.status, r.explanation])).toEqual([
      ['2027-Q1', 'account', '1300', 'explained', 'Timing on 31 March'],
      ['2027-Q4', 'account', '1300', 'explained', 'Timing on 31 December'],
    ]);
    // The year's own comparison calls the December balance explained too, as its differences do.
    expect(
      comparisonCsv(yEntries, 'reports/comparison.csv')
        .filter((r) => r.scope === 'account' && r.status !== 'same')
        .map((r) => [r.key, r.status]),
    ).toEqual([['1300', 'explained']]);

    // An annual filer's quarter lists the balance differences its year package would for those days: none on 31 March.
    const jaar = await createAdmin('Jaar', { vatPeriod: 'year' });
    await post(jaar, '2027-01-15', sale(100_000), 'sales', 'Annual Q1 sale');
    await m.t.services.db.insert(financeReferenceBalances).values([
      {
        burrowId: TEST_BURROW_ID,
        adminId: jaar,
        periodEnd: '2027-03-31',
        accountCode: '1300',
        balance: 116_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: jaar,
        periodEnd: '2027-03-31',
        accountCode: '8000',
        balance: -100_000,
        createdAt: at,
      },
      {
        burrowId: TEST_BURROW_ID,
        adminId: jaar,
        periodEnd: '2027-03-31',
        accountCode: '1500',
        balance: -21_000,
        createdAt: at,
      },
    ]);
    const jaarEntries = readZipEntries((await downloadPackage(jaar, '2027-Q1')).bytes);
    expect(differences(jaarEntries)).toEqual([]);
    expect(comparisonCsv(jaarEntries, 'reports/comparison.csv').filter((r) => r.scope === 'account')).toEqual(
      [],
    );
    const jaarYear = readZipEntries((await downloadPackage(jaar, '2027')).bytes);
    expect(differences(jaarYear).filter((r) => r.to === '2027-03-31')).toEqual([]);
  });

  it('keeps an explained balance with its day and account when the business files monthly, and in an annual filer’s Q4', async () => {
    const at = new Date('2028-01-05T10:00:00Z');
    const balances = (adminId: string, periodEnd: string, rows: [string, number][]) =>
      m.t.services.db.insert(financeReferenceBalances).values(
        rows.map(([accountCode, balance]) => ({
          burrowId: TEST_BURROW_ID,
          adminId,
          periodEnd,
          accountCode,
          balance,
          createdAt: at,
        })),
      );
    const explainBalance = async (adminId: string, period: string, explanation: string) => {
      const acc = must(
        (await compare(adminId, period)).find((r) => r.scope === 'account' && r.key === '1300'),
        `${period} 1300`,
      );
      expect(
        await owner.request('finance.differencesExplain', {
          params: { ...B, differenceId: must(acc.differenceId, `${period} id`) },
          body: { ours: acc.ours, theirs: must(acc.theirs, `${period} theirs`), explanation },
        }),
      ).toMatchObject({ t: 'result' });
    };
    const listed = (entries: ReturnType<typeof readZipEntries>) =>
      differences(entries).map((r) => [r.period, r.scope, r.key, r.status, r.explanation]);
    const balance1300 = (entries: ReturnType<typeof readZipEntries>) =>
      must(
        comparisonCsv(entries, 'reports/comparison.csv').find(
          (r) => r.scope === 'account' && r.key === '1300',
        ),
        '1300 in comparison.csv',
      ).status;
    const accountant1300 = (adminId: string, balance: number) =>
      m.t.services.db
        .update(financeReferenceBalances)
        .set({ balance })
        .where(
          and(
            eq(financeReferenceBalances.adminId, adminId),
            eq(financeReferenceBalances.periodEnd, '2027-03-31'),
            eq(financeReferenceBalances.accountCode, '1300'),
          ),
        );
    const filesMonthly = (adminId: string) =>
      m.t.services.db
        .update(financeAdministrations)
        .set({ vatPeriod: 'month' })
        .where(eq(financeAdministrations.id, adminId));

    // Explained on 31 March under Q1 while filing quarterly; then the business files monthly, and March owns the day.
    const vaker = await createAdmin('Vaker');
    await post(vaker, '2027-01-15', sale(100_000), 'sales', 'Q1 sale');
    await balances(vaker, '2027-03-31', [
      ['1300', 116_000],
      ['8000', -100_000],
      ['1500', -21_000],
    ]);
    await explainBalance(vaker, '2027-Q1', 'Timing on 31 March');
    await filesMonthly(vaker);
    const monthly = readZipEntries((await downloadPackage(vaker, '2027-Q1')).bytes);
    expect(listed(monthly)).toEqual([['2027-03', 'account', '1300', 'explained', 'Timing on 31 March']]);
    expect(manifestOf(monthly).summary.openDifferences).toBe(0);
    expect(balance1300(monthly)).toBe('explained');

    // The accountant's balance moves: the explanation shows as an earlier one, with the figures it was given for.
    await accountant1300(vaker, 115_000);
    const moved = differences(readZipEntries((await downloadPackage(vaker, '2027-Q1')).bytes));
    expect(moved.map((r) => [r.period, r.key, r.status, r.accountant])).toEqual([
      ['2027-03', '1300', 'open', '1150.00'],
    ]);
    expect(moved[0]?.['earlier explanation']).toBe('Timing on 31 March');
    expect(moved[0]?.['earlier accountant']).toBe('1160.00');

    // Compare reopens the explained Q1 row when the accountant's balance moves to €1,150; the business then files
    // monthly and the accountant's balance comes back to €1,160: the explanation fits its own figures again.
    const terug = await createAdmin('Terug');
    await post(terug, '2027-01-15', sale(100_000), 'sales', 'Q1 sale');
    await balances(terug, '2027-03-31', [
      ['1300', 116_000],
      ['8000', -100_000],
      ['1500', -21_000],
    ]);
    await explainBalance(terug, '2027-Q1', 'Timing on 31 March');
    await accountant1300(terug, 115_000);
    const refreshed = must(
      (await compare(terug, '2027-Q1')).find((r) => r.scope === 'account' && r.key === '1300'),
      'refreshed 1300',
    );
    const [reopened] = await m.t.services.db
      .select()
      .from(financeDifferences)
      .where(eq(financeDifferences.id, must(refreshed.differenceId, 'refreshed id')));
    expect([reopened?.status, reopened?.theirs, reopened?.explainedTheirs]).toEqual([
      'open',
      115_000,
      116_000,
    ]);
    await filesMonthly(terug);
    await accountant1300(terug, 116_000);
    const back = readZipEntries((await downloadPackage(terug, '2027-Q1')).bytes);
    expect(listed(back)).toEqual([['2027-03', 'account', '1300', 'explained', 'Timing on 31 March']]);
    expect(manifestOf(back).summary.openDifferences).toBe(0);
    expect(balance1300(back)).toBe('explained');

    // An annual filer explains 31 December on its year in Compare, then downloads Q4.
    const jaar = await createAdmin('JaarVier', { vatPeriod: 'year' });
    await post(jaar, '2027-11-15', sale(100_000), 'sales', 'Q4 sale');
    await balances(jaar, '2027-12-31', [
      ['1300', 116_000],
      ['8000', -100_000],
      ['1500', -21_000],
    ]);
    await explainBalance(jaar, '2027', 'Timing on 31 December');
    const q4 = readZipEntries((await downloadPackage(jaar, '2027-Q4')).bytes);
    expect(listed(q4)).toEqual([['2027-Q4', 'account', '1300', 'explained', 'Timing on 31 December']]);
    expect(balance1300(q4)).toBe('explained');
    const year = readZipEntries((await downloadPackage(jaar, '2027')).bytes);
    expect(listed(year)).toEqual([['2027', 'account', '1300', 'explained', 'Timing on 31 December']]);
    expect(balance1300(year)).toBe('explained');
  });
});

describe('the period package’s originals', () => {
  it('reads and exports a year of bank-linked entries and open invoices without a parameter per entry', async () => {
    const big = await createAdmin('Groot');
    const doc = await upload('year-summary.pdf', Buffer.from('%PDF-1.4\n% A whole year\n%%EOF\n'), big);
    const accountOf = async (code: string) => {
      const [account] = await m.t.services.db
        .select({ id: financeAccounts.id })
        .from(financeAccounts)
        .where(sql`${financeAccounts.adminId} = ${big} and ${financeAccounts.code} = ${code}`);
      return must(account, code).id;
    };
    const receivables = await accountOf('1300');
    const costs = await accountOf('4220');
    // Postgres takes at most 65,535 parameters in one query. Rather than write that many entries, every query the
    // reads send is checked to carry far fewer parameters than there are entries: a list of ids would grow with them.
    const COUNT = 600;
    const MAX_PARAMS = 100;
    const series = sql.raw(`from generate_series(1, ${COUNT}) as n`);
    // Each entry books an invoice of its own from a booked document, still open at the year's end, and has a bank line.
    await m.t.services.db.transaction(async (tx) => {
      await tx.execute(sql`
        insert into finance_dossiers (id, burrow_id, admin_id, kind, status, fields, created_at, updated_at)
        select ${`fds_${big}_`}::text || n, ${TEST_BURROW_ID}, ${big}, 'sales_invoice', 'booked', '{}'::jsonb, now(), now()
        ${series}`);
      await tx.execute(sql`
        insert into finance_proposals (id, burrow_id, admin_id, dossier_id, kind, status, entry_date, description, lines,
          made_by, created_at, updated_at)
        select ${`fpr_${big}_`}::text || n, ${TEST_BURROW_ID}, ${big}, ${`fds_${big}_`}::text || n, 'sales', 'posted',
          date '2027-01-01' + (n % 365), 'Scale invoice', '[]'::jsonb, 'person', now(), now()
        ${series}`);
      await tx.execute(sql`
        insert into finance_postings (id, burrow_id, admin_id, proposal_id, proposal_version, ledger_kind, status,
          idempotency_key, at)
        select ${`fpo_${big}_`}::text || n, ${TEST_BURROW_ID}, ${big}, ${`fpr_${big}_`}::text || n, 1, 'whombat',
          'succeeded', ${`scale_${big}_`}::text || n, now()
        ${series}`);
      await tx.execute(sql`
        insert into finance_entries (id, burrow_id, admin_id, posting_id, number, entry_date, kind, description,
          line_count, at)
        select ${`fen_${big}_`}::text || n, ${TEST_BURROW_ID}, ${big}, ${`fpo_${big}_`}::text || n, n,
          date '2027-01-01' + (n % 365), 'memorial', 'Scale entry', 2, now()
        ${series}`);
      await tx.execute(sql`
        insert into finance_lines (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description,
          document_id, bank_line_id, item_ref)
        select ${`fln_${big}_`}::text || n || '_' || side, ${TEST_BURROW_ID}, ${`fen_${big}_`}::text || n, ${big},
          side, case side when 1 then ${receivables} else ${costs} end, case side when 1 then 100 else 0 end,
          case side when 2 then 100 else 0 end, 'Scale line', case side when 1 then ${doc} end,
          case side when 2 then ${`fbl_${big}_`}::text || n end,
          case side when 1 then ${`${big}:INV-`}::text || n end
        ${series} cross join generate_series(1, 2) as side`);
    });
    const params: number[] = [];
    const logged = drizzle(m.t.services.sql, {
      schema,
      logger: { logQuery: (_query, p) => params.push(p.length) },
    }) as unknown as Database;
    const [admin] = await m.t.services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, big));
    const plans = await inSnapshot(logged, (tx) =>
      loadPackageOriginals(
        tx,
        TEST_BURROW_ID,
        must(admin, 'admin'),
        '2027-01-01',
        '2027-12-31',
        ['2027'],
        'UTC',
      ),
    );
    const plan = must(
      plans.find((p) => p.documentId === doc),
      'plan',
    );
    expect(plan.evidence.entries).toHaveLength(COUNT);
    // Cited only on lines, in no dossier, statement or import: it goes in `other`.
    expect(plan.folder).toBe('other');
    // Every invoice is open at the year's end, each from its own booked document.
    const open = await openItems(logged, [big], { at: '2027-12-31' });
    expect(open).toHaveLength(COUNT);
    expect(new Set(open.map((o) => o.dossierId)).size).toBe(COUNT);

    // The year's export reads its figures, its open items (every invoice), its list for the accountant (every entry
    // tied to a bank line, and the booked documents of the items still open) and its originals before the first byte
    // goes out.
    const zip = streamPeriodPackage(
      logged,
      financeArchive(m.t.services),
      TEST_BURROW_ID,
      must(admin, 'admin'),
      '2027',
      '2028-01-15',
      'UTC',
    );
    const first = await zip.next();
    expect(first.done).toBe(false);
    await zip.return(undefined);
    expect(params.length).toBeGreaterThan(5);
    expect(Math.max(...params)).toBeLessThan(MAX_PARAMS);
  });

  it('names and traces a file only through the business the package is for', async () => {
    const alpha = await createAdmin('Alpha');
    const beta = await createAdmin('Beta');
    const bytes = Buffer.from('%PDF-1.4\n% One supplier bill\n%%EOF\n');
    // The same bytes came in for Beta first, under a name that is Beta's business.
    const shared = await upload('beta-client-confidential.pdf', bytes, beta);
    expect(await upload('supplier-bill.pdf', bytes, alpha)).toBe(shared);
    await linkDossier({
      adminId: alpha,
      documentId: shared,
      kind: 'purchase_invoice',
      status: 'booked',
      issueDate: '2027-01-12',
      invoiceNumber: 'SUP-1',
    });
    // Another file only Beta uploaded, that sits in one of Alpha's dossiers.
    const betaOnly = await upload('beta-payroll.pdf', Buffer.from('%PDF-1.4\n% Payroll\n%%EOF\n'), beta);
    await linkDossier({
      adminId: alpha,
      documentId: betaOnly,
      kind: 'purchase_invoice',
      status: 'ready',
      issueDate: '2027-01-20',
      invoiceNumber: 'SUP-2',
    });

    const entries = readZipEntries((await downloadPackage(alpha, '2027-Q1')).bytes);
    const manifest = manifestOf(entries);
    const said = [
      ...entries.keys(),
      must(entries.get('manifest.json'), 'manifest').bytes.toString('utf8'),
    ].join('\n');
    const evidence = must(entries.get('originals/evidence.csv'), 'evidence').bytes.toString('utf8');
    for (const text of [said, evidence]) {
      expect(text).not.toContain('beta-client');
      expect(text).not.toContain('beta-payroll');
    }
    const bill = must(
      manifest.files.find((f) => f.source.kind === 'archive_document' && f.source.documentId === shared),
      'bill',
    );
    expect(bill.path).toBe('originals/purchases/2027-01-12_supplier-bill.pdf');
    expect(bill.source).toMatchObject({ originalName: 'supplier-bill.pdf' });
    expect((bill.source as { sources: { name: string | null }[] }).sources.map((s) => s.name)).toEqual([
      'supplier-bill.pdf',
    ]);
    const cited = must(
      manifest.files.find((f) => f.source.kind === 'archive_document' && f.source.documentId === betaOnly),
      'cited',
    );
    expect(cited.path).toBe('originals/purchases/2027-01-20_document.pdf');
    expect(cited.source).toMatchObject({ firstSource: null, receivedAt: null, sources: [] });
  });

  it('selects and describes a shared original by this business’s own receipt time and source across a quarter boundary', async () => {
    const alpha = await createAdmin('AlphaBoundary');
    const beta = await createAdmin('BetaBoundary');
    const sharedBytes = Buffer.from('%PDF-1.4\n% Undated receipt across quarter boundary\n%%EOF\n');
    const marchAt = new Date('2027-03-28T10:00:00Z');
    const aprilAt = new Date('2027-04-02T14:00:00Z');

    // Beta received the bytes by mail in Q1 (March); Alpha uploads the same bytes in Q2 (April).
    const sharedId = await upload('beta-march-secret.pdf', sharedBytes, beta);
    expect(await upload('alpha-april-receipt.pdf', sharedBytes, alpha)).toBe(sharedId);
    // Pin the archive row and Beta's source to Q1/mail, and Alpha's source to Q2/upload.
    await m.t.services.db
      .update(financeDocuments)
      .set({ firstSource: 'mail', receivedAt: marchAt })
      .where(eq(financeDocuments.id, sharedId));
    const sources = await m.t.services.db
      .select()
      .from(financeDocumentSources)
      .where(eq(financeDocumentSources.documentId, sharedId));
    for (const s of sources) {
      const ref = s.sourceRef as { administrationId?: string };
      if (ref.administrationId === beta) {
        await m.t.services.db
          .update(financeDocumentSources)
          .set({ source: 'mail', seenAt: marchAt })
          .where(eq(financeDocumentSources.id, s.id));
      } else if (ref.administrationId === alpha) {
        await m.t.services.db
          .update(financeDocumentSources)
          .set({ source: 'upload', seenAt: aprilAt })
          .where(eq(financeDocumentSources.id, s.id));
      }
    }
    // Alpha has an unposted undated dossier for this shared document.
    await linkDossier({
      adminId: alpha,
      documentId: sharedId,
      kind: 'receipt',
      status: 'ready',
      issueDate: null,
      createdAt: aprilAt,
    });

    // A second document received only by Beta in March, linked to an undated Alpha dossier in April.
    const betaDossierDoc = await upload(
      'beta-only-dossier.pdf',
      Buffer.from('%PDF-1.4\n% Beta dossier doc\n%%EOF\n'),
      beta,
    );
    await m.t.services.db
      .update(financeDocuments)
      .set({ firstSource: 'mail', receivedAt: marchAt })
      .where(eq(financeDocuments.id, betaDossierDoc));
    await m.t.services.db
      .update(financeDocumentSources)
      .set({ source: 'mail', seenAt: marchAt })
      .where(eq(financeDocumentSources.documentId, betaDossierDoc));
    await linkDossier({
      adminId: alpha,
      documentId: betaDossierDoc,
      kind: 'purchase_invoice',
      status: 'ready',
      issueDate: null,
      createdAt: new Date('2027-04-05T10:00:00Z'),
    });

    // A third document received only by Beta in March, linked only on an Alpha booking line in April.
    const betaOnlyId = await upload(
      'beta-only-march.pdf',
      Buffer.from('%PDF-1.4\n% Beta only\n%%EOF\n'),
      beta,
    );
    await m.t.services.db
      .update(financeDocuments)
      .set({ firstSource: 'mail', receivedAt: marchAt })
      .where(eq(financeDocuments.id, betaOnlyId));
    await m.t.services.db
      .update(financeDocumentSources)
      .set({ source: 'mail', seenAt: marchAt })
      .where(eq(financeDocumentSources.documentId, betaOnlyId));
    const [expAcc] = await m.t.services.db
      .select({ id: financeAccounts.id })
      .from(financeAccounts)
      .where(sql`${financeAccounts.adminId} = ${alpha} and ${financeAccounts.code} = '4220'`);
    const [apAcc] = await m.t.services.db
      .select({ id: financeAccounts.id })
      .from(financeAccounts)
      .where(sql`${financeAccounts.adminId} = ${alpha} and ${financeAccounts.code} = '1600'`);
    const entryId = newId('financeEntry');
    await m.t.services.db.transaction(async (tx) => {
      await tx.insert(financeEntries).values({
        id: entryId,
        burrowId: TEST_BURROW_ID,
        adminId: alpha,
        number: 1,
        entryDate: '2027-04-10',
        kind: 'purchase',
        description: 'April booking citing shared file',
        lineCount: 2,
        at: aprilAt,
      });
      await tx.insert(financeLines).values([
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          adminId: alpha,
          entryId,
          lineNo: 1,
          accountId: must(expAcc, '4220').id,
          description: 'Expense',
          debit: 5_000,
          credit: 0,
          documentId: betaOnlyId,
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          adminId: alpha,
          entryId,
          lineNo: 2,
          accountId: must(apAcc, '1600').id,
          description: 'Payable',
          debit: 0,
          credit: 5_000,
        },
      ]);
    });

    // Alpha's Q1 package must include none of these Q2 files.
    const q1Manifest = manifestOf(readZipEntries((await downloadPackage(alpha, '2027-Q1')).bytes));
    expect(
      q1Manifest.files.some(
        (f) =>
          f.source.kind === 'archive_document' &&
          [sharedId, betaDossierDoc, betaOnlyId].includes(f.source.documentId),
      ),
    ).toBe(false);

    // Alpha's Q2 package includes all three with Alpha's own dates and provenance (never Beta's March date or mail source).
    const q2Entries = readZipEntries((await downloadPackage(alpha, '2027-Q2')).bytes);
    const q2Manifest = manifestOf(q2Entries);
    const sharedFile = must(
      q2Manifest.files.find((f) => f.source.kind === 'archive_document' && f.source.documentId === sharedId),
      'shared Q2 file',
    );
    expect(sharedFile.path).toBe('originals/receipts/2027-04-02_alpha-april-receipt.pdf');
    expect(sharedFile.source).toMatchObject({
      originalName: 'alpha-april-receipt.pdf',
      day: '2027-04-02',
      firstSource: 'upload',
      receivedAt: aprilAt.toISOString(),
    });

    const dossierOnlyFile = must(
      q2Manifest.files.find(
        (f) => f.source.kind === 'archive_document' && f.source.documentId === betaDossierDoc,
      ),
      'dossier-only Q2 file',
    );
    expect(dossierOnlyFile.path).toBe('originals/purchases/2027-04-05_document.pdf');
    expect(dossierOnlyFile.source).toMatchObject({
      originalName: 'document.pdf',
      day: '2027-04-05',
      firstSource: null,
      receivedAt: null,
      sources: [],
    });

    const lineOnlyFile = must(
      q2Manifest.files.find(
        (f) => f.source.kind === 'archive_document' && f.source.documentId === betaOnlyId,
      ),
      'line-only Q2 file',
    );
    expect(lineOnlyFile.path).toBe('originals/other/2027-04-10_document.pdf');
    expect(lineOnlyFile.source).toMatchObject({
      originalName: 'document.pdf',
      day: '2027-04-10',
      firstSource: null,
      receivedAt: null,
      sources: [],
    });
    const manifestText = must(q2Entries.get('manifest.json'), 'q2 manifest').bytes.toString('utf8');
    expect(manifestText).not.toContain('2027-03-28');
    expect(manifestText).not.toContain('beta-march-secret');
    expect(manifestText).not.toContain('beta-only-dossier');
    expect(manifestText).not.toContain('beta-only-march');
  });

  it('lists an original it can’t read or clean as left out, never as an empty or uncleaned file', async () => {
    const gamma = await createAdmin('Gamma');
    // A TIFF photo: Whombat can't take its metadata out.
    const tiff = Buffer.concat([
      Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0, 0, 0]),
      Buffer.from('GPS-TIFF-SECRET'),
    ]);
    const tiffDoc = await upload('scan.tif', tiff, gamma);
    await linkDossier({
      adminId: gamma,
      documentId: tiffDoc,
      kind: 'receipt',
      status: 'ready',
      issueDate: '2027-02-01',
    });
    // A PDF whose file is there but fails as it is read (a stand-in for a disk error, which permissions can't give a
    // test that runs as root).
    const locked = await upload('locked.pdf', Buffer.from('%PDF-1.4\n% Locked\n%%EOF\n'), gamma);
    await linkDossier({
      adminId: gamma,
      documentId: locked,
      kind: 'purchase_invoice',
      status: 'ready',
      issueDate: '2027-02-02',
      invoiceNumber: 'LCK-1',
    });
    const lockedPath = await archivePathOf(locked);
    const archive = financeArchive(m.t.services);
    const open = archive.open.bind(archive);
    const failing = vi.spyOn(archive, 'open').mockImplementation(async (path, range) =>
      path === lockedPath
        ? new Readable({
            read() {
              this.destroy(new Error('read failed'));
            },
          })
        : open(path, range),
    );
    try {
      const { bytes: zip } = await downloadPackage(gamma, '2027-Q1');
      const entries = readZipEntries(zip);
      const manifest = manifestOf(entries);
      expect(zip.includes(Buffer.from('GPS-TIFF-SECRET'))).toBe(false);
      expect([...entries.keys()].some((n) => n.endsWith('scan.tif') || n.endsWith('locked.pdf'))).toBe(false);
      expect(manifest.omitted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ section: 'originals', reason: 'photo_metadata', documentId: tiffDoc }),
          expect.objectContaining({ section: 'originals', reason: 'unreadable', documentId: locked }),
        ]),
      );
      expect(manifest.summary.originals).toBe(0);
    } finally {
      failing.mockRestore();
    }
  });

  it('omits a file truncated on disk before its entry starts and cuts the stream on a short read after it starts', async () => {
    const shortAdmin = await createAdmin('ShortRead');
    const archive = financeArchive(m.t.services);
    const fullBytes = Buffer.concat([
      Buffer.from('%PDF-1.4\n% Full invoice\n'),
      randomBytes(2_048),
      Buffer.from('\n%%EOF\n'),
    ]);
    // 1. Truncated to 0 bytes on disk before the package starts: left out as unreadable, never included as 0 bytes.
    const zeroDoc = await upload(
      'truncated-zero.pdf',
      Buffer.from('%PDF-1.4\n% Zeroed on disk\n%%EOF\n'),
      shortAdmin,
    );
    await linkDossier({
      adminId: shortAdmin,
      documentId: zeroDoc,
      kind: 'purchase_invoice',
      status: 'ready',
      issueDate: '2027-02-01',
      invoiceNumber: 'ZERO-1',
    });
    const zeroPath = await archivePathOf(zeroDoc);
    await truncate(join(archive.root, zeroPath), 0);

    const { bytes: zip1 } = await downloadPackage(shortAdmin, '2027-Q1');
    const entries1 = readZipEntries(zip1);
    const manifest1 = manifestOf(entries1);
    expect([...entries1.keys()].some((n) => n.includes('truncated-zero.pdf'))).toBe(false);
    expect(manifest1.summary.originals).toBe(0);
    expect(manifest1.omitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ section: 'originals', reason: 'unreadable', documentId: zeroDoc }),
      ]),
    );

    // 2. Truncated cleanly AFTER the entry starts (> 64 bytes read, then clean EOF): the stream fails rather than completing.
    const cutAdmin = await createAdmin('CutRead');
    const cutDoc = await upload('truncated-mid.pdf', fullBytes, cutAdmin);
    await linkDossier({
      adminId: cutAdmin,
      documentId: cutDoc,
      kind: 'purchase_invoice',
      status: 'ready',
      issueDate: '2027-02-05',
      invoiceNumber: 'CUT-1',
    });
    const cutPath = await archivePathOf(cutDoc);
    const origOpen = archive.open.bind(archive);
    const shortSpy = vi
      .spyOn(archive, 'open')
      .mockImplementation(async (path, range) =>
        path === cutPath ? Readable.from([fullBytes.subarray(0, 128)]) : origOpen(path, range),
      );
    try {
      const opened = await owner.open({
        kind: 'export',
        op: 'finance.exportsPackage',
        input: { params: B, query: { administrationId: cutAdmin, period: '2027-Q1' } },
      });
      expect(opened.answer).toMatchObject({ t: 'opened' });
      const got = await owner.readStream(opened.stream);
      expect(got.reset).not.toBeNull();
      expect(owner.received.some((x) => x.t === 'stream_done' && x.stream === opened.stream)).toBe(false);
    } finally {
      shortSpy.mockRestore();
    }
  });

  it('stops opening further files and cancels a photo’s first read on a peer RESET', async () => {
    const cancelAdmin = await createAdmin('CancelMid');
    const archive = financeArchive(m.t.services);
    // 1. Multiple large originals: send peer RESET after the first window arrives, check no further file opens and no error logs.
    const docPaths: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const pdf = Buffer.concat([
        Buffer.from(`%PDF-1.4\n% Big file ${i}\n`),
        randomBytes(600 * 1024),
        Buffer.from('\n%%EOF\n'),
      ]);
      const id = await upload(`big-${i}.pdf`, pdf, cancelAdmin);
      await linkDossier({
        adminId: cancelAdmin,
        documentId: id,
        kind: 'purchase_invoice',
        status: 'booked',
        issueDate: `2027-01-1${i}`,
        invoiceNumber: `BIG-${i}`,
      });
      docPaths.push(await archivePathOf(id));
    }

    const origOpen = archive.open.bind(archive);
    const openedPaths: string[] = [];
    let markFirstClosed = () => {};
    const firstClosed = new Promise<void>((r) => {
      markFirstClosed = r;
    });
    const openSpy = vi.spyOn(archive, 'open').mockImplementation(async (path, range) => {
      openedPaths.push(path);
      const stream = await origOpen(path, range);
      if (stream && openedPaths.length === 1) stream.once('close', markFirstClosed);
      return stream;
    });
    const warnSpy = vi.spyOn(m.t.services.log, 'warn');
    owner.autoCredit = false;
    try {
      const opened = await owner.open({
        kind: 'export',
        op: 'finance.exportsPackage',
        input: { params: B, query: { administrationId: cancelAdmin, period: '2027-Q1' } },
      });
      expect(opened.answer).toMatchObject({ t: 'opened' });
      const received = () => (owner.streamData.get(opened.stream) ?? []).reduce((n, c) => n + c.length, 0);
      await vi.waitFor(() => expect(received()).toBeGreaterThan(0));
      owner.frame({ type: 'reset', streamId: opened.stream, code: STREAM_RESET.cancelled });
      await firstClosed;
      expect(openedPaths.length).toBeGreaterThan(0);
      expect(openedPaths.length).toBeLessThan(docPaths.length);
      expect(
        warnSpy.mock.calls.some((args) =>
          args.some((a) => typeof a === 'string' && a.includes('session stream failed')),
        ),
      ).toBe(false);
    } finally {
      owner.autoCredit = true;
      openSpy.mockRestore();
      warnSpy.mockRestore();
    }

    // 2. Peer RESET while a photo's first pass is waiting for bytes: destroys the pass-1 stream and stops.
    const photoAdmin = await createAdmin('CancelPhoto');
    const photoBytes = makeJpeg(16, 16, 'CANCEL-PASS1-GPS');
    const photoDoc = await upload('receipt.jpg', photoBytes, photoAdmin);
    await linkDossier({
      adminId: photoAdmin,
      documentId: photoDoc,
      kind: 'receipt',
      status: 'ready',
      issueDate: '2027-01-10',
    });
    const afterDoc = await upload('after.pdf', Buffer.from('%PDF-1.4\n% After photo\n%%EOF\n'), photoAdmin);
    await linkDossier({
      adminId: photoAdmin,
      documentId: afterDoc,
      kind: 'receipt',
      status: 'ready',
      issueDate: '2027-01-20',
    });
    const photoPath = await archivePathOf(photoDoc);
    const afterPath = await archivePathOf(afterDoc);
    let photoOpens = 0;
    let afterOpens = 0;
    let pass1Destroyed = false;
    let signalWaiting = () => {};
    const pass1Waiting = new Promise<void>((r) => {
      signalWaiting = r;
    });
    const photoSpy = vi.spyOn(archive, 'open').mockImplementation(async (path, range) => {
      if (path === afterPath) {
        afterOpens += 1;
        return origOpen(path, range);
      }
      if (path === photoPath) {
        photoOpens += 1;
        let pushed = false;
        const slow = new Readable({
          read() {
            if (!pushed) {
              pushed = true;
              this.push(photoBytes.subarray(0, 64));
              signalWaiting();
            }
          },
          destroy(err, cb) {
            pass1Destroyed = true;
            cb(err);
          },
        });
        return slow;
      }
      return origOpen(path, range);
    });
    const warnSpy2 = vi.spyOn(m.t.services.log, 'warn');
    try {
      const opened = await owner.open({
        kind: 'export',
        op: 'finance.exportsPackage',
        input: { params: B, query: { administrationId: photoAdmin, period: '2027-Q1' } },
      });
      expect(opened.answer).toMatchObject({ t: 'opened' });
      await pass1Waiting;
      owner.frame({ type: 'reset', streamId: opened.stream, code: STREAM_RESET.cancelled });
      await vi.waitFor(() => expect(pass1Destroyed).toBe(true));
      expect(photoOpens).toBe(1);
      expect(afterOpens).toBe(0);
      expect(
        warnSpy2.mock.calls.some((args) =>
          args.some((a) => typeof a === 'string' && a.includes('session stream failed')),
        ),
      ).toBe(false);
    } finally {
      photoSpy.mockRestore();
      warnSpy2.mockRestore();
    }
  });
});

describe('an app from before the period package', () => {
  it('is refused the package and keeps its CSV exports', async () => {
    const older = await m.client(await m.enroll(IDS.mara), { minor: FINANCE_PERIOD_PACKAGE_MINOR - 1 });
    const delta = await createAdmin('Delta');
    const opened = await older.open({
      kind: 'export',
      op: 'finance.exportsPackage',
      input: { params: B, query: { administrationId: delta, period: '2027-Q1' } },
    });
    expect(opened.answer).toMatchObject({ t: 'error', details: { code: 'update_app' } });
    const csv = await exportCsv(delta, 'profit_loss', { from: '2027-01-01', to: '2027-03-31' }, older);
    expect(csv.length).toBeGreaterThan(0);
  });
});
