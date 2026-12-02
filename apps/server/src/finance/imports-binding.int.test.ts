/**
 * What binds an import to what the owner saw (docs/architecture/finance.md, Imports): a CSV goes only into the business
 * it was uploaded for; running it and each of its chunks needs the business as its preview read it; an opening balance
 * that failed starts over, so another opening of the same day never mixes in; the accountant's VAT return is kept only
 * for one of the business's own periods; a payroll run changed under the same reference is said, not passed off as a
 * repeat. Needs Postgres: imports run through the commit pipeline in chunks, post through the journal's triggers, and
 * the business's version, the document's sources and the posted openings are rows read under the box's lock.
 */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { burrows, financeImports, principals } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeFailImport, financeRunImport } from './commands/imports';
import { runImport } from './imports/runner';
import { financeUploadTarget } from './uploads';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const fixture = (name: string) => readFileSync(new URL(`./formats/fixtures/${name}`, import.meta.url));
const as = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
let owner = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

async function administration(
  name: string,
  startDate: string,
  extra: { baseCurrency?: string; vatId?: string | null } = {},
): Promise<{ id: string; version: number }> {
  const made = await call('POST', '/administrations', {
    name,
    legalName: `${name} Voorbeeld B.V.`,
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: extra.vatId ?? null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: extra.baseCurrency ?? 'EUR',
    fiscalYearStartMonth: 1,
    startDate,
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  return made.json().administration;
}

/** A change to the business's facts: its version goes up, as any settings change does. */
async function touch(adminId: string, legalForm: string): Promise<void> {
  const [row] = (await t.services
    .sql`select version from finance_administrations where id = ${adminId}`) as unknown as {
    version: number;
  }[];
  const res = await call('PATCH', `/administrations/${adminId}`, {
    expectedVersion: row?.version,
    changes: { legalForm },
  });
  expect(res.statusCode, res.body).toBe(200);
}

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

async function preview(body: Record<string, unknown>) {
  const res = await call('POST', '/imports', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().import;
}

async function run(importId: string) {
  const res = await call('POST', `/imports/${importId}/run`);
  await t.services.background.settle();
  return { res, import: (await call('GET', `/imports/${importId}`)).json().import };
}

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

const statusOf = async (id: string) =>
  (await t.services.db.select().from(financeImports).where(eq(financeImports.id, id)))[0];

const where = (problems: { code: string; at: string | null }[]) => problems.map((p) => `${p.code} @ ${p.at}`);

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const on = await call('PUT', '/enabled', { enabled: true });
  expect(on.statusCode, on.body).toBe(200);
});

describe('a CSV, which names no business', () => {
  it('goes only into the business it was uploaded for, on the preview and when it runs', async () => {
    const mine = await administration('Uploaded in', '2027-01-01');
    const other = await administration('Not uploaded in', '2027-01-01');
    const doc = await upload('beginbalans-a.csv', fixture('opening-balance-nl.csv'), mine.id);
    const wrong = await preview({ administrationId: other.id, kind: 'opening_csv', documentId: doc });
    expect(where(wrong.preview.problems)).toContain('other_administration @ upload');
    const refused = await run(wrong.id);
    expect(refused.res.json().error.details.code).toBe('import_problems');
    expect(await booksOn(other.id, '2027-01-01')).toEqual({});
    // Uploaded without a business, or as a document to book, it goes nowhere.
    const loose = await upload(
      'beginbalans-los.csv',
      Buffer.from('code;debet;credit\n1100;1,00;\n0500;;1,00\n'),
    );
    const none = await preview({ administrationId: mine.id, kind: 'opening_csv', documentId: loose });
    expect(where(none.preview.problems)).toContain('other_administration @ upload');
    const right = await preview({ administrationId: mine.id, kind: 'opening_csv', documentId: doc });
    expect(right.preview.problems).toEqual([]);
    expect((await run(right.id)).import.status).toBe('done');
  });
});

describe('an import bound to its preview', () => {
  it('runs only while the business is as the preview read it, and reads it again after a change', async () => {
    const admin = await administration('Changed before run', '2027-01-01');
    const doc = await upload('beginbalans-b.csv', fixture('opening-balance-nl.csv'), admin.id);
    const first = await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: doc });
    await touch(admin.id, 'N.V.');
    const refused = await run(first.id);
    expect(refused.res.statusCode).toBe(409);
    expect(refused.res.json().error.details.code).toBe('stale');
    expect(refused.import.status).toBe('previewed');
    const again = await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: doc });
    expect(again.id).toBe(first.id);
    expect((await run(again.id)).import.status).toBe('done');
  });

  it('stops a run whose business changes between two chunks, and previews it again', async () => {
    const admin = await administration('Changed mid-run', '2027-01-01');
    const doc = await upload('beginbalans-c.csv', fixture('opening-balance-nl.csv'), admin.id);
    const previewed = await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: doc });
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: previewed.id, chunkRows: 1, start: false },
      as,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.id, { maxChunks: 1 })).toBe('stopped');
    await touch(admin.id, 'N.V.');
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.id)).toBe('failed');
    expect((await statusOf(previewed.id))?.error).toMatchObject({ code: 'stale' });
    // The same file again reads a new preview of the changed business, which runs to the end.
    const again = await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: doc });
    expect(again).toMatchObject({ id: previewed.id, status: 'previewed' });
    expect((await run(again.id)).import.status).toBe('done');
    expect(await booksOn(admin.id, '2027-01-01')).toEqual({
      '0100': 500000,
      '0500': -821000,
      '1100': 200000,
      '1300': 121000,
    });
  });
});

describe('two opening balances of one day', () => {
  const provisional = fixture('opening-balance-nl.csv');
  const definitive = Buffer.from(
    provisional.toString('utf8').replace('5.000,00', '4.000,00').replace('8.210,00', '7.210,00'),
  );
  const fromProvisional = { '0100': 500000, '0500': -821000, '1100': 200000, '1300': 121000 };

  it('never mix: a failed one run again starts over and makes the day all its own', async () => {
    const admin = await administration('Two openings', '2027-01-01');
    const docA = await upload('opening-a.csv', provisional, admin.id);
    const a = await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: docA });
    await t.services.pipeline.commit(financeRunImport, { importId: a.id, chunkRows: 1, start: false }, as);
    expect(await runImport(t.services, TEST_BURROW_ID, a.id, { maxChunks: 1 })).toBe('stopped');
    await t.services.pipeline.commit(financeFailImport, { importId: a.id, code: 'internal' }, as);
    const b = await preview({
      administrationId: admin.id,
      kind: 'opening_csv',
      documentId: await upload('opening-b.csv', definitive, admin.id),
    });
    expect((await run(b.id)).import.status).toBe('done');
    expect((await booksOn(admin.id, '2027-01-01'))['0100']).toBe(400000);
    // A's preview compared its file with the day before B: it asks to be looked at again first.
    expect((await run(a.id)).res.json().error.details.code).toBe('stale');
    // Import again: A starts over, so the day is A's whole, not A's first account and B's rest.
    expect(
      await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: docA }),
    ).toMatchObject({
      id: a.id,
      status: 'previewed',
    });
    expect((await run(a.id)).import.status).toBe('done');
    expect(await booksOn(admin.id, '2027-01-01')).toEqual(fromProvisional);
  });

  it('never mix: one stopped mid-run is refused once another posted the day, and runs whole again', async () => {
    const admin = await administration('Two openings stopped', '2027-01-01');
    const docA = await upload('opening-a2.csv', provisional, admin.id);
    const a = await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: docA });
    await t.services.pipeline.commit(financeRunImport, { importId: a.id, chunkRows: 1, start: false }, as);
    expect(await runImport(t.services, TEST_BURROW_ID, a.id, { maxChunks: 1 })).toBe('stopped');
    const b = await preview({
      administrationId: admin.id,
      kind: 'opening_csv',
      documentId: await upload('opening-b2.csv', definitive, admin.id),
    });
    expect((await run(b.id)).import.status).toBe('done');
    // A goes on where it stopped (a restart): another opening came in since, so it stops rather than mix.
    expect(await runImport(t.services, TEST_BURROW_ID, a.id)).toBe('failed');
    expect((await statusOf(a.id))?.error).toMatchObject({ code: 'stale' });
    expect((await booksOn(admin.id, '2027-01-01'))['0100']).toBe(400000);
    await preview({ administrationId: admin.id, kind: 'opening_csv', documentId: docA });
    expect((await run(a.id)).import.status).toBe('done');
    expect(await booksOn(admin.id, '2027-01-01')).toEqual(fromProvisional);
  });
});

describe('the accountant’s VAT return', () => {
  const vat = fixture('reference-vat.csv');
  const forPeriod = async (adminId: string, documentId: string, period: string) =>
    preview({
      administrationId: adminId,
      kind: 'reference_vat_csv',
      documentId,
      target: 'reference',
      period,
    });

  it('is kept only for one of the business’s own periods since its books start, in euros', async () => {
    const admin = await administration('Return periods', '2026-04-01');
    const doc = await upload('aangifte-periodes.csv', vat, admin.id);
    expect(where((await forPeriod(admin.id, doc, '2026-Q1')).preview.problems)).toEqual([
      'before_start @ period 2026-Q1',
    ]);
    expect(where((await forPeriod(admin.id, doc, '2026-05')).preview.problems)).toEqual([
      'wrong_format @ period 2026-05',
    ]);
    expect((await forPeriod(admin.id, doc, '2026-Q2')).preview.problems).toEqual([]);
    const dollars = await administration('Return in dollars', '2026-01-01', { baseCurrency: 'USD' });
    const usd = await upload('aangifte-usd.csv', vat, dollars.id);
    expect(where((await forPeriod(dollars.id, usd, '2026-Q1')).preview.problems)).toContain(
      'other_currency @ currency USD',
    );
    // Typed in by hand, the same.
    const typed = await call('PUT', '/reference/vat', {
      administrationId: admin.id,
      period: '2026-Q1',
      rubrics: [],
    });
    expect(typed.statusCode).toBe(400);
    const usdTyped = await call('PUT', '/reference/vat', {
      administrationId: dollars.id,
      period: '2026-Q1',
      rubrics: [],
    });
    expect(usdTyped.json().error.details.code).toBe('vat_not_eur');
  });

  it('must be for the period and the business a file names itself', async () => {
    const admin = await administration('Return names', '2026-01-01', { vatId: 'NL000099998B57' });
    const named = await upload(
      'aangifte-genoemd.csv',
      Buffer.from('Periode;Btw-nummer;Rubriek;Omzet;Btw\n2026-Q1;NL000099998B57;1a;1.000;210\n'),
      admin.id,
    );
    expect(where((await forPeriod(admin.id, named, '2026-Q2')).preview.problems)).toEqual([
      'wrong_format @ file period 2026-Q1',
    ]);
    expect((await forPeriod(admin.id, named, '2026-Q1')).preview.problems).toEqual([]);
    const another = await upload(
      'aangifte-ander.csv',
      Buffer.from('Tijdvak;Btw-nummer;Rubriek;Omzet;Btw\nQ1 2026;NL000099991B11;1a;1.000;210\n'),
      admin.id,
    );
    expect(where((await forPeriod(admin.id, another, '2026-Q1')).preview.problems)).toEqual([
      'other_administration @ company VAT id',
    ]);
  });
});

describe('a payroll run sent again', () => {
  it('passes as a repeat only when nothing changed, and says so when its lines did', async () => {
    const admin = await administration('Payroll again', '2026-01-01');
    const file = fixture('payroll.csv');
    const first = await preview({
      administrationId: admin.id,
      kind: 'payroll_csv',
      documentId: await upload('loon.csv', file, admin.id),
    });
    expect((await run(first.id)).import.status).toBe('done');
    const same = await preview({
      administrationId: admin.id,
      kind: 'payroll_csv',
      documentId: await upload('loon-kopie.csv', Buffer.concat([file, Buffer.from('\n')]), admin.id),
    });
    expect(same.preview.problems).toEqual([]);
    const corrected = await preview({
      administrationId: admin.id,
      kind: 'payroll_csv',
      documentId: await upload(
        'loon-gecorrigeerd.csv',
        Buffer.from(
          file
            .toString('utf8')
            .replace('4.000,00;;\nLR2026/01', '4.100,00;;\nLR2026/01')
            .replace(';;3.500,00;E001', ';;3.600,00;E001'),
        ),
        admin.id,
      ),
    });
    expect(where(corrected.preview.problems)).toEqual(['duplicate @ run LR2026/01 changed']);
    expect(corrected.preview.problems[0]?.blocking).toBe(false);
  });
});
