/**
 * VAT at 21% and 9% that fits what it is on (docs/architecture/finance.md): a sale whose VAT isn't its rate of the
 * turnover is saved with VAT to review and refused at posting, while a correct sale, a credit note, an invoice whose
 * lines each had their VAT rounded and the codes without VAT post as before. The VAT return lists a sale like that
 * posted before this check, and a purchase whose input VAT doesn't fit. A reversal and the entry it undoes cancel out
 * only in a return that holds them both; one that falls in a return on its own is listed there when what it undoes
 * didn't fit, measured by that entry's invoice. Needs Postgres: drafts, dossiers and the journal are rows, and the posting checks and the return read them.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeLines,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { draftReadyDossiers } from '../booking/dossiers';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let customer = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const db = () => t.services.db;
const now = () => new Date();

function line(
  accountCode: string,
  debit: number,
  credit: number,
  vatCode: ProposalLine['vatCode'] = null,
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: 'Test',
    vatCode,
    vatRate: null,
    vatBase: null,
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

async function draft(entryDate: string, lines: ProposalLine[]) {
  const res = await call('POST', '/proposals', {
    administrationId: holding,
    kind: 'memorial',
    entryDate,
    description: 'Test',
    lines,
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json().proposal as { id: string; version: number; problems: string[] };
}

const approve = (id: string, expectedVersion: number) =>
  call('POST', `/proposals/${id}/approve`, { expectedVersion, idempotencyKey: `approve-${id}` });

/** Drafts and posts; the entry's id. */
async function post(entryDate: string, lines: ProposalLine[]): Promise<string> {
  const made = await draft(entryDate, lines);
  expect(made.problems).toEqual([]);
  const res = await approve(made.id, made.version);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().entry.id as string;
}

/** Reverses a posted entry on a day; the reversal's id. */
async function reverse(entryId: string, entryDate: string): Promise<string> {
  const res = await call('POST', `/entries/${entryId}/reverse`, {
    entryDate,
    reason: 'Booked wrong',
    idempotencyKey: `undo-${entryId}`,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reversal.id as string;
}

const vat = async (period: string) => {
  const res = await call('GET', `/reports/vat?administrationId=${holding}&period=${period}`);
  expect(res.statusCode, res.body).toBe(200);
  const report = res.json() as {
    rubrics: { rubric: string; base: number | null; vat: number | null }[];
    toReview: { lineId: string; entryId: string; reason: string }[];
  };
  const row = (r: string) => report.rubrics.find((x) => x.rubric === r);
  return {
    '1a': [row('1a')?.base, row('1a')?.vat],
    '1b': [row('1b')?.base, row('1b')?.vat],
    '1e': row('1e')?.base,
    '5b': row('5b')?.vat,
    toReview: report.toReview.map((r) => [r.entryId, r.reason]),
  };
};

/**
 * An entry written straight into the journal, as one posted before posting checked a sale's VAT against its turnover;
 * its id.
 */
async function writtenBefore(entryDate: string, lines: [string, number, number, string | null][]) {
  const accounts = await db()
    .select({ id: financeAccounts.id, code: financeAccounts.code })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, holding));
  const idOf = new Map(accounts.map((a) => [a.code, a.id]));
  const entryId = newId('financeEntry');
  await db().transaction(async (tx) => {
    const [last] = await tx
      .select({ number: sql<number>`coalesce(max(${financeEntries.number}), 0)::int` })
      .from(financeEntries)
      .where(eq(financeEntries.adminId, holding));
    await tx.insert(financeEntries).values({
      id: entryId,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      postingId: null,
      number: (last?.number ?? 0) + 1,
      entryDate,
      kind: 'memorial',
      description: 'Test',
      lineCount: lines.length,
      at: now(),
    });
    await tx.insert(financeLines).values(
      lines.map(([code, debit, credit, vatCode], i) => ({
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId: holding,
        lineNo: i + 1,
        accountId: idOf.get(code) as string,
        debit,
        credit,
        description: 'Test',
        vatCode: vatCode as ProposalLine['vatCode'],
      })),
    );
  });
  return entryId;
}

/** A sales invoice the documents part made ready, with its PDF. */
async function seedSale(fields: InvoiceFields): Promise<string> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: 'factuur.pdf',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const dossierId = newId('financeDossier');
  await db().insert(financeDossiers).values({
    id: dossierId,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    kind: 'sales_invoice',
    status: 'ready',
    fields,
    counterpartyId: customer,
    createdAt: now(),
    updatedAt: now(),
  });
  await db().insert(financeDossierDocuments).values({
    burrowId: TEST_BURROW_ID,
    dossierId,
    documentId,
    role: 'pdf',
    createdAt: now(),
  });
  return dossierId;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = (
    await call('POST', '/administrations', {
      name: 'Holding',
      legalName: 'Voorbeeld Holding B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: '12345678',
      vatId: 'NL000099998B57',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    })
  ).json().administration.id;
  customer = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: customer,
      burrowId: TEST_BURROW_ID,
      name: 'Example Trading B.V.',
      nameNorm: 'example trading',
      country: 'NL',
      defaultAccountCode: { [holding]: '8000' },
      createdAt: now(),
      updatedAt: now(),
    });
});

describe('a sale at 21% or 9%', () => {
  it('is held back without its VAT, or with VAT that isn’t its rate of the turnover', async () => {
    // €100 of turnover at 21% and €100 receivable, then the same with €10.50 of VAT.
    for (const lines of [
      [line('1300', 10000, 0), line('8000', 0, 10000, 'nl_high')],
      [line('1300', 11050, 0), line('8000', 0, 10000, 'nl_high'), line('1500', 0, 1050, 'nl_high')],
      // 9% turnover with 21% of VAT, and 21% turnover whose VAT line has no code (1a would count none of it).
      [line('1300', 12100, 0), line('8010', 0, 10000, 'nl_low'), line('1500', 0, 2100, 'nl_low')],
      [line('1300', 12100, 0), line('8000', 0, 10000, 'nl_high'), line('1500', 0, 2100)],
    ]) {
      const made = await draft('2027-01-15', lines);
      expect(made.problems).toContain('vat_review');
      const refused = await approve(made.id, made.version);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().error.details).toMatchObject({ code: 'proposal_problems' });
      expect(refused.json().error.details.problems).toContain('vat_review');
    }
    // Nothing of them reached the return.
    expect(await vat('2027-Q1')).toMatchObject({ '1a': [0, 0], '1b': [0, 0], toReview: [] });
  });

  it('posts with its VAT, as a credit note, with each line rounded on its own, and without VAT where none is due', async () => {
    await post('2027-02-01', [
      line('1300', 12100, 0),
      line('8000', 0, 10000, 'nl_high'),
      line('1500', 0, 2100, 'nl_high'),
    ]);
    await post('2027-02-02', [
      line('1300', 10900, 0),
      line('8010', 0, 10000, 'nl_low'),
      line('1500', 0, 900, 'nl_low'),
    ]);
    // A credit note of €49.99 at 21%: €10.4979 of VAT, rounded to €10.50.
    await post('2027-02-03', [
      line('8000', 4999, 0, 'nl_high'),
      line('1500', 1050, 0, 'nl_high'),
      line('1300', 0, 6049),
    ]);
    // Ten lines of €123.40 at 21%, each with €25.91 of VAT: four cents under 21% of their €1,234.00.
    await post('2027-02-04', [
      line('1300', 149310, 0),
      ...Array.from({ length: 10 }, () => line('8000', 0, 12340, 'nl_high')),
      ...Array.from({ length: 10 }, () => line('1500', 0, 2591, 'nl_high')),
    ]);
    for (const code of ['nl_zero', 'nl_exempt', 'nl_reverse_charge'] as const)
      await post('2027-02-05', [line('1300', 10000, 0), line('8000', 0, 10000, code)]);
    expect(await vat('2027-Q1')).toEqual({
      '1a': [10000 - 4999 + 123400, 2100 - 1050 + 25910],
      '1b': [10000, 900],
      '1e': 20000,
      '5b': 0,
      toReview: [],
    });
  });

  it('posts as Whombat drafted it from an invoice whose lines each had their VAT rounded', async () => {
    const fields: InvoiceFields = {
      ...emptyInvoiceFields(),
      documentType: 'invoice',
      invoiceNumber: 'V-2027-031',
      issueDate: '2027-03-01',
      currency: 'EUR',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' },
      buyer: { ...emptyInvoiceFields().buyer, name: 'Example Trading B.V.' },
      totalNet: 123400,
      totalVat: 25910,
      totalGross: 149310,
      vat: [{ vatCode: null, rate: '21', base: 123400, vat: 25910 }],
      lines: Array.from({ length: 10 }, (_, i) => ({
        description: `Uren week ${i + 1}`,
        quantity: '1',
        net: 12340,
        rate: '21',
      })),
    };
    const dossierId = await seedSale(fields);
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [row] = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId));
    if (!row) throw new Error('no draft');
    // One turnover line and one VAT line, four cents under 21%: the invoice's ten lines account for them.
    expect(row.lines.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode])).toEqual([
      ['8000', 0, 123400, 'nl_high'],
      ['1500', 0, 25910, 'nl_high'],
      ['1300', 149310, 0, null],
    ]);
    const shown = await call('GET', `/proposals/${row.id}`);
    expect(shown.json().proposal, shown.body).toMatchObject({ problems: [] });
    const posted = await approve(row.id, row.version);
    expect(posted.statusCode, posted.body).toBe(200);
    // The same lines by hand, with no invoice behind them, are four cents more than one line's rounding.
    const byHand = await draft(
      '2027-03-01',
      row.lines.map((l) => ({ ...l, itemRef: null, counterpartyId: null, documentId: null })),
    );
    expect(byHand.problems).toEqual(['vat_review']);
    expect((await vat('2027-Q1')).toReview).toEqual([]);
  });
});

describe('the VAT return', () => {
  it('lists a sale posted before the check and a purchase whose VAT doesn’t fit, until each is reversed', async () => {
    const sale = await writtenBefore('2027-04-10', [
      ['1300', 10000, 0, null],
      ['8000', 0, 10000, 'nl_high'],
    ]);
    // A purchase's VAT is what its supplier charged: posted, and listed to look at.
    const purchase = await post('2027-04-12', [
      line('4220', 10000, 0, 'nl_high'),
      line('1520', 2000, 0, 'nl_high'),
      line('1600', 0, 12000),
    ]);
    await post('2027-04-14', [
      line('4220', 5000, 0, 'nl_high'),
      line('1520', 1050, 0, 'nl_high'),
      line('1600', 0, 6050),
    ]);
    expect(await vat('2027-Q2')).toEqual({
      '1a': [10000, 0],
      '1b': [0, 0],
      '1e': 0,
      '5b': 3050,
      toReview: [
        [sale, 'vat_mismatch'],
        [purchase, 'vat_mismatch'],
      ],
    });
    // Reversed, the sale is corrected: neither it nor its reversal is listed, and they cancel out.
    await reverse(sale, '2027-04-20');
    expect(await vat('2027-Q2')).toMatchObject({ '1a': [0, 0], toReview: [[purchase, 'vat_mismatch']] });
  });

  it('keeps a quarter’s warning when the entry is reversed in a later one, and lists the reversal where it lands', async () => {
    // €20 of input VAT on a €100 purchase at 21%, and a sale posted before the check without its VAT.
    const purchase = await post('2028-01-15', [
      line('4220', 10000, 0, 'nl_high'),
      line('1520', 2000, 0, 'nl_high'),
      line('1600', 0, 12000),
    ]);
    const sale = await writtenBefore('2028-01-20', [
      ['1300', 10000, 0, null],
      ['8000', 0, 10000, 'nl_high'],
    ]);
    const purchaseUndone = await reverse(purchase, '2028-04-10');
    const saleUndone = await reverse(sale, '2028-04-11');
    // The first quarter still counts both as they were booked, so it still lists them.
    expect(await vat('2028-Q1')).toMatchObject({
      '1a': [10000, 0],
      '5b': 2000,
      toReview: [
        [purchase, 'vat_mismatch'],
        [sale, 'vat_mismatch'],
      ],
    });
    // The second counts only their undoing, which doesn't fit either.
    expect(await vat('2028-Q2')).toMatchObject({
      '1a': [-10000, 0],
      '5b': -2000,
      toReview: [
        [purchaseUndone, 'vat_mismatch'],
        [saleUndone, 'vat_mismatch'],
      ],
    });
    // The year's return holds both sides of each, which cancel out.
    expect(await vat('2028')).toMatchObject({ '1a': [0, 0], '5b': 0, toReview: [] });
  });

  it('lists neither side when an entry and its reversal fall in the same quarter', async () => {
    const purchase = await post('2028-07-15', [
      line('4220', 10000, 0, 'nl_high'),
      line('1520', 2000, 0, 'nl_high'),
      line('1600', 0, 12000),
    ]);
    await reverse(purchase, '2028-08-10');
    expect(await vat('2028-Q3')).toMatchObject({ '5b': 0, toReview: [] });
  });

  it('lists neither quarter when an invoice whose lines each had their VAT rounded is reversed in the next', async () => {
    const dossierId = await seedSale({
      ...emptyInvoiceFields(),
      documentType: 'invoice',
      invoiceNumber: 'V-2028-101',
      issueDate: '2028-11-02',
      currency: 'EUR',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' },
      buyer: { ...emptyInvoiceFields().buyer, name: 'Example Trading B.V.' },
      totalNet: 123400,
      totalVat: 25910,
      totalGross: 149310,
      vat: [{ vatCode: null, rate: '21', base: 123400, vat: 25910 }],
      lines: Array.from({ length: 10 }, (_, i) => ({
        description: `Uren week ${i + 1}`,
        quantity: '1',
        net: 12340,
        rate: '21',
      })),
    });
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [row] = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId));
    if (!row) throw new Error('no draft');
    const posted = await approve(row.id, row.version);
    expect(posted.statusCode, posted.body).toBe(200);
    // One turnover line four cents off 21%: the invoice's ten lines account for it, on either side of the new year.
    await reverse(posted.json().entry.id as string, '2029-01-08');
    expect(await vat('2028-Q4')).toMatchObject({ '1a': [123400, 25910], toReview: [] });
    expect(await vat('2029-Q1')).toMatchObject({ '1a': [-123400, -25910], toReview: [] });
  });
});
