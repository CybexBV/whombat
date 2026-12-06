/**
 * Finance's imports (docs/architecture/finance.md, Imports): the same file into the same place again changes nothing;
 * an opening balance posts only its difference with what earlier imports posted; an audit file's month-end balances
 * tie to the books posted from it to the cent; the same bank statements twice store nothing twice and are checked;
 * a payroll run is stored once with one draft; an import stopped mid-run goes on where it stopped; events carry no
 * amounts, names or IBANs; members and admins are refused. Needs Postgres: imports run through the commit pipeline in
 * chunks, the books they post are held to the journal's triggers, and statements, lines, payroll runs and reference
 * figures are rows kept unique by their keys.
 */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { newId } from '@whombat/core';
import { proposalLine } from '@whombat/core/finance';
import { and, count, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { drizzleFor, type Sql } from '../db/client';
import {
  burrows,
  events,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeEntries,
  financeImports,
  financePayrollRuns,
  financeProposals,
  financeReferenceBalances,
  financeReferenceVat,
  principals,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeFailImport, financeImportChunk, financeRunImport } from './commands/imports';
import { parseOpenItemsCsv } from './formats/opening-csv';
import { parsePayrollCsv } from './formats/payroll-csv';
import { parseXaf } from './formats/xaf';
import { resumeFinanceImports, runImport } from './imports/runner';
import { compareFigures } from './reports/comparison';
import { financeUploadTarget } from './uploads';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const fixture = (name: string) => readFileSync(new URL(`./formats/fixtures/${name}`, import.meta.url));
/** The fixtures' own run references and invoice numbers, which must never reach an event. */
const payrollRuns = parsePayrollCsv(fixture('payroll.csv'), 'EUR').runs;
const openItems = parseOpenItemsCsv(fixture('open-items.csv'), 'EUR').rows;
let owner = '';
let member = '';
let adminCookie = '';

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

/** The made-up company the audit-file fixture is the export of. */
const FIXTURE_COMPANY = { registrationId: '00099998', vatId: 'NL000099998B57' };

/** A made-up administration whose books start on `startDate`, with the template's chart. */
async function administration(
  name: string,
  startDate: string,
  ids: { registrationId?: string | null; vatId?: string | null; baseCurrency?: string } = {},
): Promise<string> {
  const made = await call('POST', '/administrations', {
    name,
    legalName: `${name} Voorbeeld B.V.`,
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: ids.registrationId ?? null,
    vatId: ids.vatId ?? null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: ids.baseCurrency ?? 'EUR',
    fiscalYearStartMonth: 1,
    startDate,
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  return made.json().administration.id;
}

/**
 * Uploads a file for an import, as the apps do: the archive keeps one document per content. The Import tab uploads in
 * the business it imports into, which a CSV (whose file names none) must have been uploaded for.
 */
async function upload(name: string, bytes: Buffer, administrationId?: string): Promise<string> {
  const reserved = await call('POST', '/document-uploads', {
    name,
    size: bytes.length,
    purpose: 'import',
    ...(administrationId ? { administrationId } : {}),
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed');
  const target = await financeUploadTarget(
    t.services,
    { burrow, principal: person },
    reserved.json().upload.id,
    { size: bytes.length },
  );
  await writeFile(target.path, bytes);
  return (await target.complete(undefined)).document.id;
}

interface Preview {
  administrationId: string;
  kind: string;
  documentId: string;
  target?: 'books' | 'reference';
  period?: string;
}

async function preview(body: Preview) {
  const res = await call('POST', '/imports', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().import;
}

/** Runs an import and waits for the runner to finish it. */
async function run(importId: string) {
  const res = await call('POST', `/imports/${importId}/run`);
  expect(res.statusCode, res.body).toBe(200);
  await t.services.background.settle();
  return (await call('GET', `/imports/${importId}`)).json().import;
}

/** Each account's balance in the books on a day (debit positive), without the accounts that stand at nothing. */
async function booksOn(adminId: string, day: string): Promise<Record<string, number>> {
  const rows = (await t.services.sql`
    select a.code, sum(l.debit - l.credit)::bigint as balance
    from finance_lines l
    join finance_entries e on e.id = l.entry_id
    join finance_accounts a on a.id = l.account_id
    where l.admin_id = ${adminId} and e.entry_date <= ${day}
    group by a.code
  `) as unknown as { code: string; balance: string }[];
  return Object.fromEntries(
    rows.filter((r) => Number(r.balance) !== 0).map((r) => [r.code, Number(r.balance)]),
  );
}

const entriesOf = async (adminId: string) =>
  (
    await t.services.db.select({ n: count() }).from(financeEntries).where(eq(financeEntries.adminId, adminId))
  )[0]?.n ?? 0;

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const memberId = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const adminId = await addTestMember(t, 'Ada', 'work', IDS.mara);
  await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, adminId));
  member = (await sessionFor(t.services, memberId)).cookie;
  adminCookie = (await sessionFor(t.services, adminId)).cookie;
  const on = await call('PUT', '/enabled', { enabled: true });
  expect(on.statusCode, on.body).toBe(200);
});

describe('an opening balance', () => {
  let adminId = '';
  let provisional = '';

  beforeAll(async () => {
    adminId = await administration('Opening', '2027-01-01');
  });

  it('posts a provisional balance once, however often the same file comes in', async () => {
    const doc = await upload('beginbalans-voorlopig.csv', fixture('opening-balance-nl.csv'), adminId);
    const first = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    expect(first).toMatchObject({ status: 'previewed', preview: { counts: { entries: 1, lines: 4 } } });
    expect(first.preview.problems).toEqual([]);
    const done = await run(first.id);
    expect(done).toMatchObject({ status: 'done', summary: { entries: 1, corrects: [] } });
    provisional = first.id;
    expect(await booksOn(adminId, '2027-01-01')).toEqual({
      '0100': 500000,
      '0500': -821000,
      '1100': 200000,
      '1300': 121000,
    });
    // The same document again answers with the import made of it, and running that changes nothing.
    const again = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    expect(again).toMatchObject({ id: first.id, status: 'done' });
    expect(await run(first.id)).toMatchObject({ id: first.id, status: 'done' });
    expect(await entriesOf(adminId)).toBe(1);
  });

  it('posts nothing for another file with the same figures', async () => {
    const doc = await upload('opening.csv', fixture('opening-balance-en.csv'), adminId);
    const same = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    expect(same.preview.counts).toMatchObject({ entries: 0, lines: 0 });
    expect(await run(same.id)).toMatchObject({ status: 'done', summary: { entries: 0 } });
    expect(await entriesOf(adminId)).toBe(1);
  });

  it('posts only the difference for the definitive balance, linked to the import it corrects', async () => {
    const definitive = Buffer.from(
      'Rekening;Omschrijving;Debet;Credit\n0100;Inventaris;5.000,00;\n1100;Bank;2.500,00;\n1300;Debiteuren;1.210,00;\n0500;Eigen vermogen;;8.710,00\n',
    );
    const doc = await upload('beginbalans-definitief.csv', definitive, adminId);
    const next = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    expect(next.preview.counts).toMatchObject({ entries: 1, lines: 2 });
    const done = await run(next.id);
    expect(done).toMatchObject({ status: 'done', summary: { entries: 1, corrects: [provisional] } });
    const [entry] = await t.services.db
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.id, done.summary.entryIds[0]));
    expect(entry).toMatchObject({ kind: 'opening', importId: next.id, entryDate: '2027-01-01' });
    expect(await booksOn(adminId, '2027-01-01')).toEqual({
      '0100': 500000,
      '0500': -871000,
      '1100': 250000,
      '1300': 121000,
    });
    expect(await entriesOf(adminId)).toBe(2);
  });

  it('splits the receivables and payables into open items without changing their balances', async () => {
    const doc = await upload('openstaande-posten.csv', fixture('open-items.csv'), adminId);
    const items = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    expect(items.preview.counts).toMatchObject({ openItems: 3, entries: 1 });
    expect(await run(items.id)).toMatchObject({ status: 'done', summary: { entries: 1, openItems: 3 } });
    const refs = (await t.services.sql`
      select a.code, l.item_ref, l.counterparty_id from finance_lines l
      join finance_accounts a on a.id = l.account_id
      where l.admin_id = ${adminId} and l.item_ref is not null order by a.code, l.item_ref
    `) as unknown as { code: string; item_ref: string; counterparty_id: string }[];
    expect(refs.map((r) => r.code)).toEqual(['1300', '1600', '1600']);
    for (const r of refs) expect(r.item_ref.startsWith(`${r.counterparty_id}:`)).toBe(true);
    const [made] = await t.services.db
      .select({ n: count() })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.burrowId, TEST_BURROW_ID));
    expect(made?.n).toBeGreaterThanOrEqual(2);
    // The receivables keep their balance; the payables, which the balance file didn't name, stay at nothing.
    expect(await booksOn(adminId, '2027-01-01')).toEqual({
      '0100': 500000,
      '0500': -871000,
      '1100': 250000,
      '1300': 121000,
    });
  });
});

describe('open items, page by page', () => {
  it('lists every item once, also a receivable and a payable with the same number at a page boundary', async () => {
    const adminId = await administration('Pages', '2027-01-01');
    const csv = [
      'Relatie;Factuurnummer;Factuurdatum;Vervaldatum;Bedrag;Soort',
      'Example Trading B.V.;X1;15-12-2026;;100,00;debiteur',
      'Example Trading B.V.;X1;15-12-2026;;40,00;crediteur',
      'Example Trading B.V.;X2;16-12-2026;;10,00;debiteur',
    ].join('\n');
    const doc = await upload('openstaande-posten-pages.csv', Buffer.from(csv), adminId);
    const items = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    expect(await run(items.id)).toMatchObject({ status: 'done', summary: { openItems: 3 } });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const query = `administrationId=${adminId}&at=2027-12-31&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await call('GET', `/reports/open-items?${query}`);
      expect(res.statusCode, res.body).toBe(200);
      for (const i of res.json().items) seen.push(`${i.side} ${i.invoiceNumber}`);
      cursor = res.json().nextCursor;
      if (!cursor) break;
    }
    expect(seen.sort()).toEqual(['payable X1', 'receivable X1', 'receivable X2']);
  });
});

describe('an opening balance’s open invoice corrected', () => {
  it('says what it came to after the correction, and only a payment as paid', async () => {
    const adminId = await administration('Corrected item', '2027-01-01');
    const itemsFile = (amount: string) =>
      Buffer.from(
        [
          'Relatie;Factuurnummer;Factuurdatum;Vervaldatum;Bedrag;Soort',
          `Example Trading B.V.;C1;15-12-2026;;${amount};debiteur`,
        ].join('\n'),
      );
    for (const [name, amount] of [
      ['provisional', '100,00'],
      ['definitive', '80,00'],
    ] as const) {
      const doc = await upload(`openstaande-posten-${name}.csv`, itemsFile(amount), adminId);
      const imp = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
      expect(await run(imp.id), name).toMatchObject({ status: 'done' });
    }
    const item = async () => {
      const res = await call('GET', `/reports/open-items?administrationId=${adminId}&at=2027-12-31`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().items[0];
    };
    // Corrected from €100 to €80 by the second file: nothing of it was paid.
    const corrected = await item();
    expect(corrected).toMatchObject({ invoiceNumber: 'C1', open: 8000, original: 8000 });

    // €30 of it paid in cash: that is paid, and the rest stays open.
    const made = await call('POST', '/proposals', {
      administrationId: adminId,
      kind: 'memorial',
      entryDate: '2027-02-01',
      description: 'Paid in cash',
      lines: [
        { ...cashLine('1000', 3000, 0) },
        {
          ...cashLine('1300', 0, 3000),
          itemRef: corrected.itemRef,
          counterpartyId: corrected.counterpartyId,
        },
      ],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const id = made.json().proposal.id as string;
    const approved = await call('POST', `/proposals/${id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `approve-${id}`,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await item()).toMatchObject({ open: 5000, original: 8000 });
  });

  it('comes to the first amount again when the correction is reversed, and only a payment reads as paid', async () => {
    const adminId = await administration('Correction undone', '2027-01-01');
    const itemsFile = (amount: string) =>
      Buffer.from(
        [
          'Relatie;Factuurnummer;Factuurdatum;Vervaldatum;Bedrag;Soort',
          `Example Trading B.V.;R1;15-12-2026;;${amount};debiteur`,
        ].join('\n'),
      );
    let correction = '';
    for (const [name, amount] of [
      ['first', '100,00'],
      ['corrected', '80,00'],
    ] as const) {
      const doc = await upload(`openstaande-posten-undo-${name}.csv`, itemsFile(amount), adminId);
      const imp = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
      expect(await run(imp.id), name).toMatchObject({ status: 'done' });
      correction = imp.id;
    }
    const item = async () => {
      const res = await call('GET', `/reports/open-items?administrationId=${adminId}&at=2027-12-31`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().items[0];
    };
    const [entry] = await t.services.db
      .select({ id: financeEntries.id })
      .from(financeEntries)
      .where(eq(financeEntries.importId, correction));
    if (!entry) throw new Error('the correction posted no entry');
    const reversed = await call('POST', `/entries/${entry.id}/reverse`, {
      entryDate: '2027-01-10',
      reason: 'Wrong file',
      idempotencyKey: `undo-${entry.id}`,
    });
    expect(reversed.statusCode, reversed.body).toBe(200);
    const undone = await item();
    expect(undone).toMatchObject({ invoiceNumber: 'R1', open: 10000, original: 10000 });

    // €30 of it paid in cash: €30 paid of €100, €70 open.
    const made = await call('POST', '/proposals', {
      administrationId: adminId,
      kind: 'memorial',
      entryDate: '2027-02-01',
      description: 'Paid in cash',
      lines: [
        { ...cashLine('1000', 3000, 0) },
        { ...cashLine('1300', 0, 3000), itemRef: undone.itemRef, counterpartyId: undone.counterpartyId },
      ],
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const id = made.json().proposal.id as string;
    const approved = await call('POST', `/proposals/${id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `approve-${id}`,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await item()).toMatchObject({ open: 7000, original: 10000 });
  });
});

/** A plain journal line for a proposal of the test's own. */
function cashLine(accountCode: string, debit: number, credit: number) {
  return {
    accountCode,
    debit,
    credit,
    description: 'Test',
    vatCode: null,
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

describe('an audit file', () => {
  it('ties a closed month of the accountant’s balances to the books, to the cent', async () => {
    const adminId = await administration('Audit', '2026-01-01', FIXTURE_COMPANY);
    const bytes = fixture('xaf32-opening-two-journals.xaf');
    const doc = await upload('auditfile-2026.xaf', bytes);
    const books = await preview({ administrationId: adminId, kind: 'xaf', documentId: doc });
    expect(books.preview.counts).toMatchObject({ accountsNew: 1, entries: 1 });
    expect(await run(books.id)).toMatchObject({ status: 'done', summary: { accountsAdded: 1, entries: 1 } });

    // The year's bookings as the owner approves them.
    const xaf = parseXaf(bytes);
    for (const journal of xaf.journals)
      for (const tr of journal.transactions) {
        const id = newId('financeProposal');
        await t.services.db.insert(financeProposals).values({
          id,
          burrowId: TEST_BURROW_ID,
          adminId,
          kind: 'memorial',
          status: 'draft',
          version: 1,
          entryDate: tr.date ?? '2026-01-01',
          description: tr.nr,
          lines: tr.lines.map((l) => proposalLine(l.accountCode, l.debit - l.credit, { description: tr.nr })),
          madeBy: 'person',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const approved = await call('POST', `/proposals/${id}/approve`, {
          expectedVersion: 1,
          idempotencyKey: `approve-audit-${tr.nr}`,
        });
        expect(approved.statusCode, approved.body).toBe(200);
      }
    const closed = await call('POST', `/administrations/${adminId}/periods/2026-01/close`);
    expect(closed.statusCode, closed.body).toBe(200);

    const reference = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: doc,
      target: 'reference',
    });
    expect(reference.id).not.toBe(books.id);
    const done = await run(reference.id);
    expect(done.status).toBe('done');
    expect(done.summary.referenceRows).toBeGreaterThan(0);
    for (const periodEnd of ['2026-01-31', '2026-02-28']) {
      const rows = await t.services.db
        .select()
        .from(financeReferenceBalances)
        .where(
          and(
            eq(financeReferenceBalances.adminId, adminId),
            eq(financeReferenceBalances.periodEnd, periodEnd),
          ),
        );
      const accountant = Object.fromEntries(
        rows.filter((r) => r.balance !== 0).map((r) => [r.accountCode, r.balance]),
      );
      expect(Object.keys(accountant).length).toBeGreaterThan(3);
      expect(await booksOn(adminId, periodEnd), periodEnd).toEqual(accountant);
    }
    // The same audit file as the accountant's figures again: the import made of it.
    const again = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: doc,
      target: 'reference',
    });
    expect(again).toMatchObject({ id: reference.id, status: 'done' });
  });

  it('takes an audit file opening on the books’ first day (including opBalDate one day before) and refuses the prior year’s file', async () => {
    const adminId = await administration('OpeningDateCheck', '2026-01-01', FIXTURE_COMPANY);
    const base = fixture('xaf32-opening-two-journals.xaf').toString('utf8');

    // A 2025 export (the year before) opens on 2025-01-01 and is refused with opening_date.
    const priorYear = Buffer.from(
      base
        .replace('<fiscalYear>2026</fiscalYear>', '<fiscalYear>2025</fiscalYear>')
        .replace('<startDate>2026-01-01</startDate>', '<startDate>2025-01-01</startDate>')
        .replace('<endDate>2026-12-31</endDate>', '<endDate>2025-12-31</endDate>')
        .replace('<opBalDate>2026-01-01</opBalDate>', '<opBalDate>2025-01-01</opBalDate>'),
    );
    const bad = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-2025.xaf', priorYear),
    });
    expect(bad.preview.problems).toContainEqual({
      code: 'opening_date',
      at: '2025-01-01',
      blocking: true,
    });
    expect((await call('POST', `/imports/${bad.id}/run`)).statusCode).toBe(409);

    // A 2026 export whose package dates opBalDate on 2025-12-31 (the day before 2026-01-01) opens on 2026-01-01 and imports cleanly.
    const dayBefore = Buffer.from(
      base.replace('<opBalDate>2026-01-01</opBalDate>', '<opBalDate>2025-12-31</opBalDate>'),
    );
    const ok = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-2026-day-before.xaf', dayBefore),
    });
    expect(ok.preview.problems).toEqual([]);
    expect(await run(ok.id)).toMatchObject({ status: 'done', summary: { entries: 1 } });
  });
});

describe('an audit file that isn’t the business’s own', () => {
  const xaf = () => fixture('xaf32-opening-two-journals.xaf');
  const refusedFor = (imp: { preview: { problems: unknown[] } }) =>
    imp.preview.problems.filter((p) => (p as { blocking: boolean }).blocking);

  it('refuses another business’s file, into the books and as the accountant’s figures', async () => {
    const own = await administration('Own company', '2026-01-01', FIXTURE_COMPANY);
    const other = await administration('Other company', '2026-01-01', { registrationId: '00099997' });
    const doc = await upload('auditfile-holding.xaf', xaf());
    const fits = await preview({ administrationId: own, kind: 'xaf', documentId: doc });
    expect(refusedFor(fits)).toEqual([]);
    for (const target of ['books', 'reference'] as const) {
      const wrong = await preview({ administrationId: other, kind: 'xaf', documentId: doc, target });
      expect(refusedFor(wrong), target).toEqual([
        { code: 'other_administration', at: 'company registration id', blocking: true },
      ]);
      const refused = await call('POST', `/imports/${wrong.id}/run`);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.details.code).toBe('import_problems');
    }
    expect(await entriesOf(other)).toBe(0);
  });

  it('refuses a file that names nothing to compare', async () => {
    const plain = xaf()
      .toString('utf8')
      .replace('<companyIdent>00099998</companyIdent>', '')
      .replace('<companyName>Voorbeeld Holding B.V.</companyName>', '')
      .replace('<taxRegIdent>NL000099998B57</taxRegIdent>', '');
    const nameless = await preview({
      administrationId: await administration('Any company', '2026-01-01', FIXTURE_COMPANY),
      kind: 'xaf',
      documentId: await upload('auditfile-nameless.xaf', Buffer.from(plain)),
    });
    expect(refusedFor(nameless)).toEqual([{ code: 'missing_field', at: 'company', blocking: true }]);
    expect((await call('POST', `/imports/${nameless.id}/run`)).statusCode).toBe(409);
  });

  it('refuses a currency given empty for both targets, never taking it for euros', async () => {
    const blank = Buffer.from(xaf().toString('utf8').replace('<curCode>EUR</curCode>', '<curCode/>'));
    for (const target of ['books', 'reference'] as const) {
      const adminId = await administration(`Blank currency ${target}`, '2026-01-01', FIXTURE_COMPANY);
      const imp = await preview({
        administrationId: adminId,
        kind: 'xaf',
        documentId: await upload(`auditfile-blank-currency-${target}.xaf`, blank, adminId),
        ...(target === 'reference' ? { target } : {}),
      });
      const refused = { code: 'unreadable', at: 'header currency', blocking: true };
      expect(refusedFor(imp), target).toEqual([refused]);
      expect((await call('POST', `/imports/${imp.id}/run`)).statusCode, target).toBe(409);
      // A preview kept from before the check: running it reads the file again and refuses before anything is written.
      await t.services.db
        .update(financeImports)
        .set({ preview: { ...imp.preview, problems: [] } })
        .where(eq(financeImports.id, imp.id));
      const ran = await run(imp.id);
      expect(ran.status, target).toBe('failed');
      expect(ran.error.problems, target).toContainEqual(refused);
      expect(await entriesOf(adminId), target).toBe(0);
      const kept = await t.services.db
        .select({ n: count() })
        .from(financeReferenceBalances)
        .where(eq(financeReferenceBalances.adminId, adminId));
      expect(kept[0]?.n, target).toBe(0);
    }
  });

  it('checks again when it runs, so a business changed since the preview gets nothing', async () => {
    const adminId = await administration('Changed company', '2026-01-01', FIXTURE_COMPANY);
    const imp = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-changed.xaf', xaf()),
      target: 'reference',
    });
    expect(refusedFor(imp)).toEqual([]);
    await t.services.db
      .update(financeAdministrations)
      .set({ registrationId: '00099997' })
      .where(eq(financeAdministrations.id, adminId));
    const done = await run(imp.id);
    expect(done).toMatchObject({ status: 'failed', error: { code: 'import_problems' } });
    expect(done.error.problems).toEqual([
      { code: 'other_administration', at: 'company registration id', blocking: true },
    ]);
    const rows = await t.services.db
      .select({ n: count() })
      .from(financeReferenceBalances)
      .where(eq(financeReferenceBalances.adminId, adminId));
    expect(rows[0]?.n).toBe(0);
  });

  it('asks for the receivables role on the account the file keeps its open invoices on', async () => {
    const adminId = await administration('Own receivables', '2026-01-01', FIXTURE_COMPANY);
    // The file keeps its customers on 1310, an account the business doesn't have; its own receivables are on 1300.
    const items = Buffer.from(
      xaf()
        .toString('utf8')
        .replaceAll('<accID>1300</accID>', '<accID>1310</accID>')
        .replace(
          '</openingBalance>',
          '<obSubledgers><obSubledger><sbType>C</sbType><sbLine><nr>1</nr><obLineNr>3</obLineNr>' +
            '<custSupID>D1001</custSupID><invRef>INV-2025-0099</invRef><invPurSalTp>S</invPurSalTp>' +
            '<amnt>1210.00</amnt><amntTp>D</amntTp></sbLine></obSubledger></obSubledgers></openingBalance>',
        ),
    );
    const imp = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-1310.xaf', items),
    });
    expect(imp.preview.counts).toMatchObject({ openItems: 1 });
    expect(refusedFor(imp)).toEqual([{ code: 'missing_field', at: 'account 1310 role', blocking: true }]);
    const refused = await call('POST', `/imports/${imp.id}/run`);
    expect(refused.statusCode).toBe(409);
    expect(await entriesOf(adminId)).toBe(0);
  });
});

describe('an audit file with account codes Whombat’s own chart can’t take', () => {
  /** The fixture with its sales account under another code, as some packages write theirs. */
  const recoded = (from: string, to: string) =>
    Buffer.from(
      fixture('xaf32-opening-two-journals.xaf')
        .toString('utf8')
        .replaceAll(`<accID>${from}</accID>`, `<accID>${to}</accID>`),
    );
  const blockingOf = (imp: { preview: { problems: { blocking: boolean }[] } }) =>
    imp.preview.problems.filter((p) => p.blocking);
  const referenceRows = async (adminId: string, periodEnd?: string) =>
    t.services.db
      .select()
      .from(financeReferenceBalances)
      .where(
        and(
          eq(financeReferenceBalances.adminId, adminId),
          periodEnd ? eq(financeReferenceBalances.periodEnd, periodEnd) : undefined,
        ),
      );

  it('keeps every balance it previews as the accountant’s figures, and the comparison shows each account', async () => {
    const adminId = await administration('Slashed sales', '2026-01-01', FIXTURE_COMPANY);
    const imp = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-slashed.xaf', recoded('8000', '80/00')),
      target: 'reference',
    });
    expect(imp.preview.problems).toEqual([]);
    const done = await run(imp.id);
    expect(done).toMatchObject({ status: 'done', summary: { referenceRows: imp.preview.counts.lines } });
    expect((await referenceRows(adminId)).length).toBe(imp.preview.counts.lines);
    const january = await referenceRows(adminId, '2026-01-31');
    expect(january.find((r) => r.accountCode === '80/00')?.balance).toBe(-50000);
    // The books are empty: the accountant's sales balance stands beside nothing, not left out.
    const compared = (
      await call('GET', `/reports/comparison?administrationId=${adminId}&period=2026-01`)
    ).json();
    expect(compared.rows.find((r: { key: string }) => r.key === '80/00')).toMatchObject({
      ours: 0,
      theirs: -50000,
      status: 'open',
    });
    expect(compared.rows.find((r: { key: string }) => r.key === '1100')).toMatchObject({ ours: 0 });
  });

  it('refuses at the preview a code the comparison can’t hold, and leaves the accountant’s figures as they were', async () => {
    const adminId = await administration('Overlong code', '2026-01-01', FIXTURE_COMPANY);
    const first = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-before.xaf', fixture('xaf32-opening-two-journals.xaf')),
      target: 'reference',
    });
    expect((await run(first.id)).status).toBe('done');
    const before = await referenceRows(adminId);
    const code = `8000-${'A'.repeat(40)}`;
    const refused = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-overlong.xaf', recoded('8000', code)),
      target: 'reference',
    });
    expect(blockingOf(refused)).toEqual([
      { code: 'unreadable', at: `account ${code}`.slice(0, 80), blocking: true },
    ]);
    expect((await call('POST', `/imports/${refused.id}/run`)).statusCode).toBe(409);
    expect(await referenceRows(adminId)).toEqual(before);
  });

  it('says into the books each account of its chart it can’t add, and refuses one that holds a balance', async () => {
    const adminId = await administration('Slashed chart', '2026-01-01', FIXTURE_COMPANY);
    const said = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-slashed-books.xaf', recoded('8000', '80/00')),
    });
    expect(said.preview.problems).toEqual([
      { code: 'unknown_account', at: 'account 80/00', blocking: false },
    ]);
    const held = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-slashed-opening.xaf', recoded('0100', '01/00')),
    });
    expect(blockingOf(held)).toEqual([{ code: 'unknown_account', at: 'account 01/00', blocking: true }]);
    expect(held.preview.problems).not.toContainEqual(expect.objectContaining({ blocking: false }));
  });

  it('says an overlong receivables code and its open items within the place a problem has', async () => {
    const adminId = await administration('Overlong receivables', '2026-01-01', FIXTURE_COMPANY);
    const code = `1300-${'D'.repeat(85)}`;
    // Its one open invoice is €1,000 of the account's €1,210, so the items don't add up to the balance.
    const bytes = Buffer.from(
      recoded('1300', code)
        .toString('utf8')
        .replace(
          '</openingBalance>',
          '<obSubledgers><obSubledger><sbType>C</sbType><sbLine><nr>1</nr><obLineNr>3</obLineNr>' +
            '<custSupID>D1001</custSupID><invRef>INV-2025-0099</invRef><invPurSalTp>S</invPurSalTp>' +
            '<amnt>1000.00</amnt><amntTp>D</amntTp></sbLine></obSubledger></obSubledgers></openingBalance>',
        ),
    );
    const imp = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-overlong-receivables.xaf', bytes),
    });
    const problems = imp.preview.problems as { code: string; at: string; blocking: boolean }[];
    expect(problems.every((p) => p.at.length <= 80)).toBe(true);
    expect(blockingOf(imp)).toContainEqual(
      expect.objectContaining({ code: 'unknown_account', at: expect.stringMatching(/^account 1300-D+…$/) }),
    );
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: 'balance_mismatch',
        at: expect.stringMatching(/^account 1300-D+… open items$/),
        blocking: false,
      }),
    );
  });
});

describe('the accountant’s balances from two exports of one year', () => {
  const as = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
  const statusOf = async (id: string) =>
    (await t.services.db.select().from(financeImports).where(eq(financeImports.id, id)))[0];
  /** Which import each of the year's rows came from, and how many rows. */
  const rowsByImport = async (adminId: string) => {
    const rows = await t.services.db
      .select({ importId: financeReferenceBalances.importId })
      .from(financeReferenceBalances)
      .where(eq(financeReferenceBalances.adminId, adminId));
    const by: Record<string, number> = {};
    for (const r of rows) by[r.importId ?? ''] = (by[r.importId ?? ''] ?? 0) + 1;
    return by;
  };

  /** Two exports of the same year (the second made a month later), A cut in small chunks and stopped after one. */
  async function aHalfway(name: string) {
    const adminId = await administration(name, '2026-01-01', FIXTURE_COMPANY);
    const bytes = fixture('xaf32-opening-two-journals.xaf');
    const later = Buffer.from(
      bytes.toString('utf8').replace('<dateCreated>2026-03-01', '<dateCreated>2026-04-01'),
    );
    const a = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-march.xaf', bytes),
      target: 'reference',
    });
    const b = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-april.xaf', later),
      target: 'reference',
    });
    await t.services.pipeline.commit(financeRunImport, { importId: a.id, chunkRows: 10, start: false }, as);
    expect(await runImport(t.services, TEST_BURROW_ID, a.id, { maxChunks: 1 })).toBe('stopped');
    return { adminId, a: a.id, b: b.id };
  }

  it('starts a failed import over when it runs again after the other came in, so one export is kept whole', async () => {
    const { adminId, a, b } = await aHalfway('Two exports failed');
    await t.services.pipeline.commit(financeFailImport, { importId: a, code: 'internal' }, as);
    const replaced = await run(b);
    expect(replaced.status).toBe('done');
    const total = replaced.summary.referenceRows;
    expect(total).toBeGreaterThan(10);
    expect(await rowsByImport(adminId)).toEqual({ [b]: total });

    expect(await run(a)).toMatchObject({ status: 'done', summary: { referenceRows: total } });
    expect(await rowsByImport(adminId)).toEqual({ [a]: total });
  });

  it('compares nothing while the year is half replaced, and keeps the differences until the import is done', async () => {
    const adminId = await administration('Two exports compared', '2026-01-01', FIXTURE_COMPANY);
    const bytes = fixture('xaf32-opening-two-journals.xaf');
    const later = Buffer.from(
      bytes.toString('utf8').replace('<dateCreated>2026-03-01', '<dateCreated>2026-05-01'),
    );
    const first = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-first.xaf', bytes),
      target: 'reference',
    });
    expect((await run(first.id)).status).toBe('done');
    const compare = () => call('GET', `/reports/comparison?administrationId=${adminId}&period=2026-02`);
    const before = (await compare()).json();
    expect(before.waiting ?? null).toBeNull();
    // The books are empty, so every account the accountant has a balance on is a difference, kept until explained.
    const kept = before.rows.filter((r: { status: string }) => r.status === 'open').length;
    expect(kept).toBeGreaterThan(3);
    const differences = async () =>
      (
        await t.services.sql`select count(*)::int as n from finance_differences where admin_id = ${adminId}`
      )[0]?.n;
    expect(await differences()).toBe(kept);

    // The next export's first chunk clears the year, then the import stops.
    const second = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-second.xaf', later),
      target: 'reference',
    });
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: second.id, chunkRows: 10, start: false },
      as,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, second.id, { maxChunks: 1 })).toBe('stopped');
    const half = await compare();
    expect(half.statusCode, half.body).toBe(200);
    expect(half.json()).toMatchObject({ waiting: { importId: second.id, status: 'running' }, rows: [] });
    expect(await differences()).toBe(kept);
    const csv = await call(
      'GET',
      `/exports/csv?administrationId=${adminId}&report=comparison&period=2026-02`,
    );
    expect(csv.statusCode, csv.body).toBe(200);
    expect(csv.body.trim().split(/\r?\n/).slice(1)).toEqual([`import,${second.id},,,,,import_running`]);

    // Failed halfway, it still waits; run to the end, the comparison is back.
    await t.services.pipeline.commit(financeFailImport, { importId: second.id, code: 'internal' }, as);
    expect((await compare()).json().waiting).toEqual({ importId: second.id, status: 'failed' });
    expect((await run(second.id)).status).toBe('done');
    const after = (await compare()).json();
    expect(after.waiting ?? null).toBeNull();
    expect(after.rows.filter((r: { status: string }) => r.status === 'open')).toHaveLength(kept);
    expect(await differences()).toBe(kept);
  });

  it('compares the months a later export replaced, while a failed export of the year still holds the rest', async () => {
    const adminId = await administration('Half a year again', '2026-01-01', FIXTURE_COMPANY);
    const bytes = fixture('xaf32-opening-two-journals.xaf');
    const year = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-whole-year.xaf', bytes),
      target: 'reference',
    });
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: year.id, chunkRows: 10, start: false },
      as,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, year.id, { maxChunks: 1 })).toBe('stopped');
    await t.services.pipeline.commit(financeFailImport, { importId: year.id, code: 'internal' }, as);
    // An export of July to December only, done; the failed one keeps its rows of January.
    const secondHalf = Buffer.from(
      bytes.toString('utf8').replace('<startDate>2026-01-01', '<startDate>2026-07-01'),
    );
    const half = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-july.xaf', secondHalf),
      target: 'reference',
    });
    expect(half.preview.from).toBe('2026-07-01');
    expect((await run(half.id)).status).toBe('done');
    expect(Object.keys(await rowsByImport(adminId)).sort()).toEqual([half.id, year.id].sort());

    const compare = async (period: string) =>
      (await call('GET', `/reports/comparison?administrationId=${adminId}&period=${period}`)).json();
    for (const period of ['2026-12', '2026-Q4', '2026']) {
      const whole = await compare(period);
      expect(whole.waiting ?? null, period).toBeNull();
      expect(whole.hasReference.balances, period).toBe(true);
    }
    // March: the failed export cleared it and never brought it back.
    expect((await compare('2026-03')).waiting).toEqual({ importId: year.id, status: 'failed' });
  });

  it('asks whether it waits and reads the figures in one snapshot', async () => {
    const adminId = await administration('One snapshot', '2026-01-01', FIXTURE_COMPANY);
    const bytes = fixture('xaf32-opening-two-journals.xaf');
    const first = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-snapshot.xaf', bytes),
      target: 'reference',
    });
    expect((await run(first.id)).status).toBe('done');
    const next = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload(
        'auditfile-snapshot-next.xaf',
        Buffer.from(bytes.toString('utf8').replace('<dateCreated>2026-03-01', '<dateCreated>2026-06-01')),
      ),
      target: 'reference',
    });
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: next.id, chunkRows: 10, start: false },
      as,
    );
    const [admin] = await t.services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!admin) throw new Error('administration');
    const before = await compareFigures(t.services.db, admin, '2026-02');
    expect(before.waiting).toBeNull();
    expect(before.hasReference.balances).toBe(true);

    // The next export's first chunk (it clears the year) commits right after the comparison asked whether to wait.
    const paused = drizzleFor(
      afterFirst(
        t.services.sql,
        (query) => query.includes('"finance_imports"'),
        async () => {
          expect(await runImport(t.services, TEST_BURROW_ID, next.id, { maxChunks: 1 })).toBe('stopped');
        },
      ),
    );
    expect(await compareFigures(paused, admin, '2026-02')).toEqual(before);
    expect((await compareFigures(t.services.db, admin, '2026-02')).waiting).toEqual({
      importId: next.id,
      status: 'running',
    });
    // Not left running, so the restart test below counts only its own.
    await t.services.pipeline.commit(financeFailImport, { importId: next.id, code: 'internal' }, as);
  });

  it('keeps each month end one export’s when a replacement ends before the month does', async () => {
    const adminId = await administration('Mid-month replacement', '2026-01-01', FIXTURE_COMPANY);
    const text = fixture('xaf32-opening-two-journals.xaf').toString('utf8');
    const ending = (day: string) => text.replace('<endDate>2026-12-31', `<endDate>${day}`);
    const march = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-to-march.xaf', Buffer.from(ending('2026-03-31'))),
      target: 'reference',
    });
    expect(march.preview.problems).toEqual([]);
    expect((await run(march.id)).status).toBe('done');
    // Made halfway through March, with the general costs under another code: the old export's 4000 is left out.
    const mid = Buffer.from(ending('2026-03-15').replaceAll('<accID>4000</accID>', '<accID>4001</accID>'));
    const replacement = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-mid-march.xaf', mid),
      target: 'reference',
    });
    expect(replacement.preview.problems.filter((p: { blocking: boolean }) => p.blocking)).toEqual([]);
    expect((await run(replacement.id)).status).toBe('done');

    const rows = await t.services.db
      .select({ periodEnd: financeReferenceBalances.periodEnd, importId: financeReferenceBalances.importId })
      .from(financeReferenceBalances)
      .where(eq(financeReferenceBalances.adminId, adminId));
    const byMonthEnd: Record<string, string[]> = {};
    for (const r of rows)
      byMonthEnd[r.periodEnd] = [...new Set([...(byMonthEnd[r.periodEnd] ?? []), r.importId ?? ''])];
    expect(byMonthEnd).toEqual({
      '2026-01-31': [replacement.id],
      '2026-02-28': [replacement.id],
      '2026-03-31': [march.id],
    });
    // March compares the first export alone; February the replacement alone.
    const accounts = async (period: string) =>
      (await call('GET', `/reports/comparison?administrationId=${adminId}&period=${period}`))
        .json()
        .rows.filter((r: { scope: string }) => r.scope === 'account')
        .map((r: { key: string }) => r.key);
    expect(await accounts('2026-03')).toContain('4000');
    expect(await accounts('2026-03')).not.toContain('4001');
    expect(await accounts('2026-02')).toContain('4001');
    expect(await accounts('2026-02')).not.toContain('4000');

    // A file of the first half of March only covers no month end: refused before anything is replaced.
    const kept = await rowsByImport(adminId);
    const none = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload(
        'auditfile-early-march.xaf',
        Buffer.from(ending('2026-03-15').replace('<startDate>2026-01-01', '<startDate>2026-03-01')),
      ),
      target: 'reference',
    });
    expect(none.preview.problems).toEqual([{ code: 'missing_field', at: 'month end', blocking: true }]);
    expect((await call('POST', `/imports/${none.id}/run`)).statusCode).toBe(409);
    expect(await rowsByImport(adminId)).toEqual(kept);
  });

  it('refuses an export whose opening balance is dated after its first day, before it replaces anything', async () => {
    const adminId = await administration('Later opening', '2026-01-01', FIXTURE_COMPANY);
    const text = fixture('xaf32-opening-two-journals.xaf').toString('utf8');
    const good = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-opening-january.xaf', Buffer.from(text)),
      target: 'reference',
    });
    expect((await run(good.id)).status).toBe('done');
    const figures = async () =>
      (
        await t.services.db
          .select({
            periodEnd: financeReferenceBalances.periodEnd,
            accountCode: financeReferenceBalances.accountCode,
            balance: financeReferenceBalances.balance,
            importId: financeReferenceBalances.importId,
          })
          .from(financeReferenceBalances)
          .where(eq(financeReferenceBalances.adminId, adminId))
      ).sort((a, b) => `${a.periodEnd} ${a.accountCode}`.localeCompare(`${b.periodEnd} ${b.accountCode}`));
    const before = await figures();
    expect(before.length).toBeGreaterThan(0);

    // The same export with its opening balance dated 1 March: January and February would start from it.
    const later = Buffer.from(text.replace('<opBalDate>2026-01-01', '<opBalDate>2026-03-01'));
    const refused = { code: 'opening_date', at: 'opening 2026-03-01 after 2026-01-01', blocking: true };
    const bad = await preview({
      administrationId: adminId,
      kind: 'xaf',
      documentId: await upload('auditfile-opening-march.xaf', later),
      target: 'reference',
    });
    expect(bad.preview.problems).toContainEqual(refused);
    expect((await call('POST', `/imports/${bad.id}/run`)).statusCode).toBe(409);
    // A preview kept from before the check: running it reads the file again and refuses before the first chunk clears.
    await t.services.db
      .update(financeImports)
      .set({ preview: { ...bad.preview, problems: [] } })
      .where(eq(financeImports.id, bad.id));
    const ran = await run(bad.id);
    expect(ran.status).toBe('failed');
    expect(ran.error).toMatchObject({ code: 'import_problems' });
    expect(ran.error.problems).toContainEqual(refused);
    expect(await figures()).toEqual(before);

    // Into the books of a business that starts on its opening day, it is refused all the same.
    const march = await administration('Later opening books', '2026-03-01', FIXTURE_COMPANY);
    const books = await preview({
      administrationId: march,
      kind: 'xaf',
      documentId: await upload('auditfile-opening-march-books.xaf', later, march),
    });
    expect(books.preview.problems).toContainEqual(refused);
    expect((await call('POST', `/imports/${books.id}/run`)).statusCode).toBe(409);
    expect(await entriesOf(march)).toBe(0);
  });

  it('refuses an opening date it can’t read for both targets, in the preview and when it runs', async () => {
    // Read as its first ten characters, this was 1 January. Other unreadable dates are the reader's own tests; this
    // one shows the refusal reaches the preview and the run.
    const unreadable = Buffer.from(
      fixture('xaf32-opening-two-journals.xaf')
        .toString('utf8')
        .replace('<opBalDate>2026-01-01', '<opBalDate>2026-01-01broken'),
    );
    const refused = { code: 'unreadable', at: 'opening date', blocking: true };
    for (const target of ['books', 'reference'] as const) {
      const adminId = await administration(`Unreadable ${target}`, '2026-01-01', FIXTURE_COMPANY);
      const imp = await preview({
        administrationId: adminId,
        kind: 'xaf',
        documentId: await upload(`auditfile-unreadable-${target}.xaf`, unreadable, adminId),
        ...(target === 'reference' ? { target } : {}),
      });
      expect(imp.preview.problems, target).toContainEqual(refused);
      expect((await call('POST', `/imports/${imp.id}/run`)).statusCode, target).toBe(409);
      // A preview kept from before the check: running it reads the file again and refuses before anything is written.
      await t.services.db
        .update(financeImports)
        .set({ preview: { ...imp.preview, problems: [] } })
        .where(eq(financeImports.id, imp.id));
      const ran = await run(imp.id);
      expect(ran.status, target).toBe('failed');
      expect(ran.error.problems, target).toContainEqual(refused);
      expect(await entriesOf(adminId), target).toBe(0);
      expect(await rowsByImport(adminId), target).toEqual({});
    }
  });

  it('refuses a stopped import that goes on after the other replaced its year', async () => {
    const { adminId, a, b } = await aHalfway('Two exports stopped');
    const replaced = await run(b);
    expect(replaced.status).toBe('done');
    expect(await runImport(t.services, TEST_BURROW_ID, a)).toBe('failed');
    expect((await statusOf(a))?.error?.code).toBe('stale');
    expect(await rowsByImport(adminId)).toEqual({ [b]: replaced.summary.referenceRows });
  });
});

describe('bank statements', () => {
  let adminId = '';
  const camt = fixture('camt053-two-statements.xml');

  beforeAll(async () => {
    adminId = await administration('Bank', '2026-01-01');
    const bank = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      iban: 'NL20INGB0001234567',
      name: 'Zakelijke rekening',
      accountCode: '1100',
    });
    expect(bank.statusCode, bank.body).toBe(200);
  });

  const stored = async () => ({
    statements:
      (
        await t.services.db
          .select({ n: count() })
          .from(financeBankStatements)
          .where(eq(financeBankStatements.adminId, adminId))
      )[0]?.n ?? 0,
    lines:
      (
        await t.services.db
          .select({ n: count() })
          .from(financeBankLines)
          .where(eq(financeBankLines.adminId, adminId))
      )[0]?.n ?? 0,
  });

  it('stores the statements and their lines, each balanced', async () => {
    const doc = await upload('afschrift.xml', camt);
    const first = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    expect(first.preview.problems).toEqual([]);
    expect(first.preview.counts.statements).toBe(2);
    // One account's statements: their balances are the preview's figures; nothing is stored before them.
    expect(first.preview.bank).toMatchObject({
      iban: 'NL20INGB0001234567',
      opening: 100000,
      closing: 36790,
      followsOn: null,
      addsUp: true,
    });
    expect(first.preview.bank.linesIn + first.preview.bank.linesOut).toBe(first.preview.counts.bankLines);
    const done = await run(first.id);
    expect(done).toMatchObject({ status: 'done', summary: { statements: 2, statementsSkipped: 0 } });
    expect(done.summary.bankLines).toBe(first.preview.counts.bankLinesNew);
    expect(await stored()).toEqual({ statements: 2, lines: done.summary.bankLines });
    const list = await call('GET', `/bank/statements?administrationId=${adminId}`);
    expect(list.statusCode, list.body).toBe(200);
    const statements = list.json().statements as { statementRef: string; balanced: boolean }[];
    expect(statements.map((s) => [s.statementRef, s.balanced])).toEqual([
      ['STMT-20261203', true],
      ['STMT-20261202', true],
    ]);
    const lines = await call('GET', `/bank/lines?administrationId=${adminId}&limit=100`);
    expect(lines.json().lines).toHaveLength(done.summary.bankLines);
  });

  it('stores nothing twice when the same statements come in again', async () => {
    const before = await stored();
    // The same bytes are the same document: the import made of it.
    const same = await upload('afschrift (1).xml', camt);
    const again = await preview({ administrationId: adminId, kind: 'camt053', documentId: same });
    expect(again.status).toBe('done');
    // A copy that differs only in its bytes is a new document with nothing new in it.
    const copy = await upload('afschrift-kopie.xml', Buffer.concat([camt, Buffer.from('\n<!-- copy -->\n')]));
    const second = await preview({ administrationId: adminId, kind: 'camt053', documentId: copy });
    expect(second.id).not.toBe(again.id);
    expect(second.preview.counts.bankLinesNew).toBe(0);
    const done = await run(second.id);
    expect(done).toMatchObject({
      status: 'done',
      summary: { statements: 0, statementsSkipped: 2, bankLines: 0 },
    });
    expect(await stored()).toEqual(before);
  });

  it('balances a statement by its own lines when an earlier one brought some, and names a gap', async () => {
    // An export of 3 and 4 December, whose 3 December lines came in before, then one of 10 December that opens
    // €45.00 below where 4 December closed.
    const entry = (amount: string, side: 'CRDT' | 'DBIT', day: string, ref: string | null, info: string) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${side}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        ${ref ? `<AcctSvcrRef>${ref}</AcctSvcrRef>` : ''}<AddtlNtryInf>${info}</AddtlNtryInf>
      </Ntry>`;
    const statement = (id: string, from: string, to: string, open: string, close: string, lines: string) => `
    <Stmt>
      <Id>${id}</Id>
      <FrToDt><FrDtTm>${from}T00:00:00</FrDtTm><ToDtTm>${to}T23:59:59</ToDtTm></FrToDt>
      <Acct><Id><IBAN>NL20INGB0001234567</IBAN></Id><Ccy>EUR</Ccy></Acct>
      <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${open}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${close}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
      ${lines}
    </Stmt>`;
    // The batch line of 3 December, as the first file says it, with its two parts.
    const batch =
      camt.toString('utf8').match(/<Ntry>\s*<Amt Ccy="EUR">200\.00<\/Amt>[\s\S]*?<\/Ntry>/)?.[0] ?? '';
    expect(batch).not.toBe('');
    const coffee = entry('2.80', 'DBIT', '2026-12-03', null, 'Koffie Voorbeeldcafe');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
  <GrpHdr><MsgId>STMT-20261210-001</MsgId><CreDtTm>2026-12-10T06:00:00</CreDtTm></GrpHdr>
  ${statement(
    'STMT-20261204',
    '2026-12-03',
    '2026-12-04',
    '173.50',
    '317.90',
    coffee + coffee + batch + entry('50.00', 'DBIT', '2026-12-04', 'BANK-0005', 'Huur december'),
  )}
  ${statement('STMT-20261210', '2026-12-10', '2026-12-10', '272.90', '262.90', entry('10.00', 'DBIT', '2026-12-10', 'BANK-0006', 'Porti'))}
</BkToCstmrStmt></Document>`;
    const doc = await upload('afschrift-december.xml', Buffer.from(xml));
    const imp = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    expect(imp.preview.counts).toMatchObject({ statements: 2, bankLines: 5, bankLinesNew: 2 });
    // The file's first statement opens where 2 December closed. Each statement adds up, but the figures shown don't:
    // the €45.00 the gap leaves out isn't among the lines between the opening and the closing.
    expect(imp.preview.bank).toMatchObject({
      opening: 17350,
      closing: 26290,
      followsOn: true,
      addsUp: false,
    });
    expect(imp.preview.bank.linesIn + imp.preview.bank.linesOut).toBe(5);
    // The gap is only said: it doesn't keep the import from running.
    expect(imp.preview.problems).toEqual([
      { code: 'balance_mismatch', at: 'statement STMT-20261210 opening', blocking: false },
    ]);
    expect(await run(imp.id)).toMatchObject({ status: 'done', summary: { statements: 2, bankLines: 2 } });
    const list = await call('GET', `/bank/statements?administrationId=${adminId}`);
    const byRef = new Map(
      (list.json().statements as { statementRef: string }[]).map((s) => [s.statementRef, s] as const),
    );
    expect(byRef.get('STMT-20261204')).toMatchObject({
      balanced: true,
      lineCount: 1,
      linesInFile: 4,
      gap: null,
    });
    expect(byRef.get('STMT-20261210')).toMatchObject({
      balanced: true,
      lineCount: 1,
      linesInFile: 1,
      gap: { amount: -4500, after: '2026-12-04' },
    });
  });

  it('refuses a corrected statement under a reference imported before, and skips only the same one', async () => {
    // The bank sends 3 December again under its id with one coffee less: other lines, another closing balance.
    const corrected = camt
      .toString('utf8')
      .replace('<Amt Ccy="EUR">367.90</Amt>', '<Amt Ccy="EUR">370.70</Amt>')
      .replace(/<Ntry>\s*<Amt Ccy="EUR">2\.80<\/Amt>[\s\S]*?<\/Ntry>/, '');
    const doc = await upload('afschrift-gecorrigeerd.xml', Buffer.from(corrected));
    const imp = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    expect(imp.preview.problems).toEqual([
      { code: 'duplicate', at: 'statement STMT-20261203', blocking: true },
    ]);
    const refused = await call('POST', `/imports/${imp.id}/run`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details.code).toBe('import_problems');
  });

  it('refuses a statement whose amounts aren’t all in the account’s currency', async () => {
    const yen = camt.toString('utf8').replace('<Amt Ccy="EUR">3.50</Amt>', '<Amt Ccy="JPY">350</Amt>');
    const doc = await upload('afschrift-yen.xml', Buffer.from(yen));
    const imp = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    expect(imp.preview.problems).toContainEqual(
      expect.objectContaining({
        code: 'other_currency',
        at: expect.stringMatching(/^statement STMT-20261202 line/),
        blocking: true,
      }),
    );
    expect((await call('POST', `/imports/${imp.id}/run`)).statusCode).toBe(409);
  });

  it('refuses statements of an account the administration doesn’t have', async () => {
    const other = Buffer.from(
      camt
        .toString('utf8')
        .replaceAll('NL20INGB0001234567', 'NL02RABO0123456789')
        .replaceAll('NL20 INGB 0001 2345 67', 'NL02 RABO 0123 4567 89'),
    );
    const doc = await upload('onbekend.xml', other);
    const unknown = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    expect(unknown.preview.problems).toContainEqual(
      expect.objectContaining({ code: 'unknown_account', blocking: true }),
    );
    const refused = await call('POST', `/imports/${unknown.id}/run`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details.code).toBe('import_problems');
  });
});

describe('payroll runs', () => {
  it('stores each run once, with one draft booking', async () => {
    const adminId = await administration('Payroll', '2026-01-01');
    const doc = await upload('loonjournaal.csv', fixture('payroll.csv'), adminId);
    const first = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId: doc });
    expect(first.preview.counts.payrollRuns).toBe(2);
    expect(await run(first.id)).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 2, payrollRunsSkipped: 0, proposals: 2 },
    });
    const copy = await upload(
      'loonjournaal-kopie.csv',
      Buffer.concat([fixture('payroll.csv'), Buffer.from('\n')]),
      adminId,
    );
    const second = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId: copy });
    expect(await run(second.id)).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 0, payrollRunsSkipped: 2, proposals: 0 },
    });
    const runs = await call('GET', `/payroll-runs?administrationId=${adminId}`);
    expect(runs.statusCode, runs.body).toBe(200);
    const list = runs.json().runs as { runRef: string; period: string; proposalId: string | null }[];
    // Newest period first.
    expect(list.map((r) => [r.runRef, r.period])).toEqual(
      payrollRuns.map((r) => [r.runRef, r.period]).reverse(),
    );
    const drafts = await t.services.db
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.adminId, adminId), eq(financeProposals.kind, 'payroll')));
    expect(drafts).toHaveLength(2);
    expect(drafts.every((d) => d.status === 'draft' && d.madeBy === 'import')).toBe(true);
    expect(list.map((r) => r.proposalId).sort()).toEqual(drafts.map((d) => d.id).sort());
    const [stored] = await t.services.db
      .select({ n: count() })
      .from(financePayrollRuns)
      .where(eq(financePayrollRuns.adminId, adminId));
    expect(stored?.n).toBe(2);
  });
});

describe('the accountant’s VAT return', () => {
  it('needs its period, and replaces an earlier import of the same period', async () => {
    const adminId = await administration('Return', '2026-01-01');
    const doc = await upload('aangifte-q1.csv', fixture('reference-vat.csv'), adminId);
    const books = await preview({ administrationId: adminId, kind: 'reference_vat_csv', documentId: doc });
    expect(books.preview.problems).toContainEqual(expect.objectContaining({ code: 'wrong_format' }));
    const without = await preview({
      administrationId: adminId,
      kind: 'reference_vat_csv',
      documentId: doc,
      target: 'reference',
    });
    expect(without.preview.problems).toContainEqual(
      expect.objectContaining({ code: 'missing_field', at: 'period' }),
    );
    const first = await preview({
      administrationId: adminId,
      kind: 'reference_vat_csv',
      documentId: doc,
      target: 'reference',
      period: '2026-Q1',
    });
    // A period is part of what the import is: the one without stays apart, blocked.
    expect(first.id).not.toBe(without.id);
    expect(first.preview.problems).toEqual([]);
    expect(await run(first.id)).toMatchObject({ status: 'done', summary: { referenceRows: 8 } });
    const fewer = await upload(
      'aangifte-q1-gecorrigeerd.csv',
      Buffer.from('Rubriek;Omzet;Btw\n1a;10.000;2.100\n'),
      adminId,
    );
    const second = await preview({
      administrationId: adminId,
      kind: 'reference_vat_csv',
      documentId: fewer,
      target: 'reference',
      period: '2026-Q1',
    });
    expect(await run(second.id)).toMatchObject({ status: 'done', summary: { referenceRows: 1 } });
    const rows = await t.services.db
      .select()
      .from(financeReferenceVat)
      .where(and(eq(financeReferenceVat.adminId, adminId), eq(financeReferenceVat.periodKey, '2026-Q1')));
    expect(rows.map((r) => [r.rubric, r.base, r.vat, r.importId])).toEqual([
      ['1a', 1000000, 210000, second.id],
    ]);
  });

  it('runs for the period it was previewed for, and the same file can be another period’s', async () => {
    const adminId = await administration('Periods', '2026-01-01');
    const doc = await upload('aangifte.csv', fixture('reference-vat.csv'), adminId);
    const forPeriod = (period: string) =>
      preview({
        administrationId: adminId,
        kind: 'reference_vat_csv',
        documentId: doc,
        target: 'reference',
        period,
      });
    // Two screens preview the same file: one for Q1, then one for Q2. Run on the first runs Q1.
    const q1 = await forPeriod('2026-Q1');
    const q2 = await forPeriod('2026-Q2');
    expect(q2.id).not.toBe(q1.id);
    expect(q1.preview).toMatchObject({ from: '2026-01-01', to: '2026-03-31' });
    expect(await run(q1.id)).toMatchObject({ status: 'done', summary: { referenceRows: 8 } });
    const periodsOf = async () =>
      (
        await t.services.db
          .select({ period: financeReferenceVat.periodKey })
          .from(financeReferenceVat)
          .where(eq(financeReferenceVat.adminId, adminId))
      ).map((r) => r.period);
    expect(new Set(await periodsOf())).toEqual(new Set(['2026-Q1']));
    // The comparison names the import that stored the period's figures, not the newer preview of another quarter.
    const sourceOf = async (period: string) => {
      const res = await call('GET', `/reports/comparison?administrationId=${adminId}&period=${period}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().sources;
    };
    expect(await sourceOf('2026-Q1')).toEqual({
      vat: { importId: q1.id, documentId: doc, importedAt: expect.any(String) },
      balances: null,
    });
    expect(await sourceOf('2026-Q2')).toEqual({ vat: null, balances: null });
    // The done Q1 import doesn't stand in for Q2.
    const again = await forPeriod('2026-Q2');
    expect(again).toMatchObject({ id: q2.id, status: 'previewed' });
    expect(await run(q2.id)).toMatchObject({ status: 'done' });
    expect(new Set(await periodsOf())).toEqual(new Set(['2026-Q1', '2026-Q2']));
    expect(await forPeriod('2026-Q1')).toMatchObject({ id: q1.id, status: 'done' });
    expect((await sourceOf('2026-Q1')).vat.importId).toBe(q1.id);
    expect((await sourceOf('2026-Q2')).vat.importId).toBe(q2.id);
    // A figure typed in beside the imported ones: no one file holds them all.
    const typed = await t.services.db
      .select()
      .from(financeReferenceVat)
      .where(and(eq(financeReferenceVat.adminId, adminId), eq(financeReferenceVat.periodKey, '2026-Q1')));
    await t.services.db
      .update(financeReferenceVat)
      .set({ source: 'manual', importId: null })
      .where(
        and(
          eq(financeReferenceVat.adminId, adminId),
          eq(financeReferenceVat.periodKey, '2026-Q1'),
          eq(financeReferenceVat.rubric, typed[0]?.rubric ?? ''),
        ),
      );
    expect((await sourceOf('2026-Q1')).vat).toBeNull();
  });
});

describe('an import stopped mid-run', () => {
  it('goes on where it stopped when the server starts again', async () => {
    const adminId = await administration('Restart', '2027-01-01');
    const doc = await upload('beginbalans.csv', fixture('opening-balance-nl.csv'), adminId);
    const previewed = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    const as = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
    // One account per chunk, and the runner stops after the first, as a restart would stop it.
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: previewed.id, chunkRows: 1, start: false },
      as,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.id, { maxChunks: 1 })).toBe('stopped');
    const [halfway] = await t.services.db
      .select()
      .from(financeImports)
      .where(eq(financeImports.id, previewed.id));
    expect(halfway?.status).toBe('running');
    expect(halfway?.progress.next).toMatchObject({ chunk: 1 });
    expect(await entriesOf(adminId)).toBe(1);
    // A chunk that comes late (its runner was stopped) changes nothing.
    const late = await t.services.pipeline.commit(
      financeImportChunk,
      { importId: previewed.id, chunk: 0, total: 4, rows: 1, work: { type: 'counterparties', facts: [] } },
      as,
    );
    expect(late.status === 'ok' && late.result.skipped).toBe(true);

    expect(await resumeFinanceImports(t.services)).toBe(1);
    await t.services.background.settle();
    const [done] = await t.services.db
      .select()
      .from(financeImports)
      .where(eq(financeImports.id, previewed.id));
    expect(done?.status).toBe('done');
    expect(done?.summary).toMatchObject({ entries: 4 });
    expect(await entriesOf(adminId)).toBe(4);
    expect(await booksOn(adminId, '2027-01-01')).toEqual({
      '0100': 500000,
      '0500': -821000,
      '1100': 200000,
      '1300': 121000,
    });
  });
});

describe('an import the switch stopped', () => {
  const as = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
  const statusOf = async (id: string) =>
    (await t.services.db.select().from(financeImports).where(eq(financeImports.id, id)))[0]?.status;

  /** An opening balance cut in one-account chunks whose runner stopped after the first. */
  async function halfway(name: string): Promise<{ adminId: string; importId: string }> {
    const adminId = await administration(name, '2027-01-01');
    const doc = await upload('beginbalans.csv', fixture('opening-balance-nl.csv'), adminId);
    const previewed = await preview({ administrationId: adminId, kind: 'opening_csv', documentId: doc });
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: previewed.id, chunkRows: 1, start: false },
      as,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.id, { maxChunks: 1 })).toBe('stopped');
    return { adminId, importId: previewed.id };
  }

  it('goes on when Finance is turned on again', async () => {
    const { adminId, importId } = await halfway('Switch');
    expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
    // Off refuses the next chunk and the failure alike: the import is left running with nobody running it.
    await runImport(t.services, TEST_BURROW_ID, importId);
    expect(await statusOf(importId)).toBe('running');
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    await t.services.background.settle();
    expect(await statusOf(importId)).toBe('done');
    expect(await entriesOf(adminId)).toBe(4);
  });

  it('goes on when the owner presses Run again', async () => {
    const { adminId, importId } = await halfway('Run again');
    expect(await run(importId)).toMatchObject({ status: 'done', summary: { entries: 4 } });
    expect(await entriesOf(adminId)).toBe(4);
  });
});

describe('who may import, and what imports sign', () => {
  it('refuses a member and an admin', async () => {
    const body = {
      administrationId: newId('financeAdministration'),
      kind: 'xaf',
      documentId: newId('financeDocument'),
    };
    for (const who of [member, adminCookie])
      for (const [method, path, payload] of [
        ['GET', '/imports', undefined],
        ['POST', '/imports', body],
        ['POST', `/imports/${newId('financeImport')}/run`, undefined],
        ['GET', '/bank/statements', undefined],
        ['GET', '/bank/lines', undefined],
        ['GET', '/payroll-runs', undefined],
      ] as const) {
        const res = await call(method, path, payload, who);
        expect(res.statusCode, `${method} ${path}`).toBe(403);
        expect(res.json().error.details.code).toBe('owner_only');
      }
  });

  it('puts ids and counts in its events, never amounts, names, IBANs or invoice numbers', async () => {
    const rows = await t.services.db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), like(events.type, 'finance.import%')));
    expect(rows.filter((r) => r.type === 'finance.import_chunk').length).toBeGreaterThan(5);
    const said = JSON.stringify(rows.map((r) => r.payload));
    for (const secret of [
      'Example Trading',
      'Acme',
      'Voorbeeld',
      'NL20INGB0001234567',
      'NL20 INGB',
      ...openItems.map((r) => r.invoiceNumber),
      ...payrollRuns.map((r) => r.runRef),
      'Brutolonen',
      '821000',
      '121000',
      '17350',
    ])
      expect(said).not.toContain(secret);
  });
});

/**
 * The database as `sql` reaches it, except that the first query `matches` accepts waits for `then` once it has its
 * answer: a write that lands between two reads, without a sleep. A transaction's queries wait the same way.
 */
function afterFirst(sql: Sql, matches: (query: string) => boolean, then: () => Promise<void>): Sql {
  let fired = false;
  const waitAfter = async <T>(answer: PromiseLike<T>): Promise<T> => {
    const value = await answer;
    await then();
    return value;
  };
  const wrap = <C extends object>(client: C): C =>
    new Proxy(client, {
      get(target, prop, receiver) {
        const real = Reflect.get(target, prop, receiver);
        if (prop === 'unsafe')
          return (query: string, params?: unknown[]) => {
            const pending = (target as unknown as Sql).unsafe(query, params as never);
            if (fired || !matches(query)) return pending;
            fired = true;
            return {
              values: () => waitAfter(pending.values()),
              // biome-ignore lint/suspicious/noThenProperty: drizzle awaits the query itself
              then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
                waitAfter(pending).then(ok, no),
            };
          };
        if (prop === 'begin')
          return (...args: unknown[]) => {
            const body = args.at(-1) as (tx: object) => unknown;
            return (target as unknown as { begin: (...a: unknown[]) => unknown }).begin(
              ...args.slice(0, -1),
              (tx: object) => body(wrap(tx)),
            );
          };
        return real;
      },
    });
  return wrap(sql);
}
