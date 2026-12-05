/**
 * An import writes what its preview showed, and its traces keep the books honest (docs/architecture/finance.md,
 * Imports and Settings): a bank statement is known by what it says whole, so one stopped after its first chunk goes on
 * and another under the same reference is refused under the lock; the bank accounts and the opening a preview read must
 * still be so when it runs and at each chunk; a part of the opening left half posted, or not started while the other
 * posted, keeps months closed to closing until that same part is whole; a ledger account a bank account is booked on
 * stays a bank asset; a CSV that names its company or its day is checked against them; a corrected payroll run is known
 * by the run's own fingerprint and said by its full reference, and one imported after the preview is compared under the
 * lock; an opening run again corrects only what its own entries came after.
 * What binds an import to what the owner saw: a CSV goes only into the business it was uploaded for; running it and each
 * of its chunks needs the business as its preview read it; an opening balance that failed starts over, so another
 * opening of the same day never mixes in; the accountant's VAT return is kept only for one of the business's own
 * periods.
 * Needs Postgres: imports commit in chunks through the pipeline, statements, entries and half-posted parts are rows
 * read under the box's lock, and the journal's guards are triggers.
 */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { burrows, financeImports, principals } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { camtChunks, readCamt } from './bank/camt';
import { financeFailImport, financeImportChunk, financeRunImport } from './commands/imports';
import { runImport } from './imports/runner';
import { importNext } from './imports/work';
import { financeUploadTarget } from './uploads';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const AS = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
const fixture = (name: string) => readFileSync(new URL(`./formats/fixtures/${name}`, import.meta.url));
let owner = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const refusal = (res: { json: () => { error?: { details?: Record<string, unknown> } } }) =>
  res.json().error?.details ?? {};

async function administration(
  name: string,
  startDate: string,
  extra: { vatId?: string | null; baseCurrency?: string } = {},
): Promise<string> {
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
  return made.json().administration.id;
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

const statusOf = async (id: string) =>
  (await t.services.db.select().from(financeImports).where(eq(financeImports.id, id)))[0];

const where = (problems: { code: string; at: string | null }[]) => problems.map((p) => `${p.code} @ ${p.at}`);

/** A refused command's Finance code, or `ok`. */
async function commitCode(...args: Parameters<typeof t.services.pipeline.commit>): Promise<string> {
  try {
    await t.services.pipeline.commit(...args);
    return 'ok';
  } catch (error) {
    return ((error as { extra?: { details?: { code?: string } } }).extra?.details?.code ?? 'error') as string;
  }
}

async function bankAccount(adminId: string, iban: string, accountCode: string, extra: object = {}) {
  const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    iban,
    name: `Rekening ${iban.slice(-4)}`,
    accountCode,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().bankAccount as { id: string; iban: string; currency: string };
}

async function chartVersion(adminId: string): Promise<number> {
  return (await call('GET', `/administrations/${adminId}/accounts?limit=1`)).json().administrationVersion;
}

async function saveAccounts(adminId: string, accounts: Record<string, unknown>[]) {
  return call('PUT', `/administrations/${adminId}/accounts`, {
    expectedVersion: await chartVersion(adminId),
    accounts,
  });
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

/* Statement files ---------------------------------------------------------------------------------------------- */

const entry = (
  amount: string,
  side: 'CRDT' | 'DBIT',
  day: string,
  ref: string,
  info: string,
  ccy = 'EUR',
) => `
      <Ntry>
        <Amt Ccy="${ccy}">${amount}</Amt><CdtDbtInd>${side}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef><AddtlNtryInf>${info}</AddtlNtryInf>
      </Ntry>`;

function camt(iban: string, id: string, day: string, open: string, close: string, entries: string): Buffer {
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
  <GrpHdr><MsgId>${id}-MSG</MsgId><CreDtTm>${day}T06:00:00</CreDtTm></GrpHdr>
  <Stmt>
    <Id>${id}</Id>
    <FrToDt><FrDtTm>${day}T00:00:00</FrDtTm><ToDtTm>${day}T23:59:59</ToDtTm></FrToDt>
    <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
    <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${open}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
    <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${close}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
    ${entries}
  </Stmt>
</BkToCstmrStmt></Document>`);
}

/** The statement from noon on: the part of its day after the morning. */
const afternoon = (bytes: Buffer) =>
  Buffer.from(bytes.toString('utf8').replace(/T00:00:00<\/FrDtTm>/, 'T12:00:00</FrDtTm>'));

/** A statement from one day to another, in a currency of choice. */
function statement(
  iban: string,
  id: string,
  days: [string, string],
  balances: [string, string],
  entries: string,
  ccy = 'EUR',
): Buffer {
  const [from, to] = days;
  const balance = (code: string, amount: string) =>
    `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="${ccy}">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
  <GrpHdr><MsgId>${id}-MSG</MsgId><CreDtTm>${to}T06:00:00</CreDtTm></GrpHdr>
  <Stmt>
    <Id>${id}</Id>
    <FrToDt><FrDtTm>${from}T00:00:00</FrDtTm><ToDtTm>${to}T23:59:59</ToDtTm></FrToDt>
    <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>${ccy}</Ccy></Acct>
    ${balance('OPBD', balances[0])}
    ${balance('CLBD', balances[1])}
    ${entries}
  </Stmt>
</BkToCstmrStmt></Document>`);
}

/** The statements of several files as one file, in the order given. */
const together = (...parts: Buffer[]) => {
  const stmt = (xml: string) => xml.slice(xml.indexOf('<Stmt>'), xml.indexOf('</Stmt>') + '</Stmt>'.length);
  const [head, ...rest] = parts.map((p) => p.toString('utf8'));
  return Buffer.from((head ?? '').replace('</Stmt>', `</Stmt>\n  ${rest.map(stmt).join('\n  ')}`));
};

/** The first chunk the runner would cut from a file, as a runner that planned before a change holds it. */
function firstChunk(bytes: Buffer) {
  const { file } = readCamt(bytes);
  if (!file) throw new Error('unreadable statement');
  const [chunk] = camtChunks(file, 2000);
  if (!chunk) throw new Error('no chunk');
  return chunk;
}

/** How many lines of the books name an open item. */
async function itemLines(adminId: string): Promise<number> {
  const [row] = (await t.services.sql`
    select count(*)::int as n from finance_lines where admin_id = ${adminId} and item_ref is not null
  `) as unknown as [{ n: number }];
  return row.n;
}

async function stored(adminId: string) {
  const [row] = (await t.services.sql`
    select (select count(*)::int from finance_bank_statements where admin_id = ${adminId}) as statements,
           (select count(*)::int from finance_bank_lines where admin_id = ${adminId}) as lines
  `) as unknown as [{ statements: number; lines: number }];
  return row;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
});

describe('a bank statement known by what it says whole', () => {
  it('goes on after a restart that stopped it after its first chunk', async () => {
    const adminId = await administration('Statement resumed', '2026-01-01');
    await bankAccount(adminId, 'NL56INGB0001234501', '1100');
    const file = camt(
      'NL56INGB0001234501',
      'RESUME-1',
      '2026-12-02',
      '100.00',
      '70.00',
      entry('10.00', 'DBIT', '2026-12-02', 'R-1', 'Koffie') +
        entry('10.00', 'DBIT', '2026-12-02', 'R-2', 'Thee') +
        entry('10.00', 'DBIT', '2026-12-02', 'R-3', 'Water'),
    );
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('r.xml', file),
    });
    expect(imp.preview.problems).toEqual([]);
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 2, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });
    // The server starts again: the statement half stored is this file's own, so its last line goes in.
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 3 });
    expect((await statusOf(imp.id))?.summary).toMatchObject({ statements: 1, bankLines: 3 });
  });

  it('counts the statement and lines it stored before a re-preview as its own, not as there already', async () => {
    const adminId = await administration('Statement previewed again', '2026-01-01');
    await bankAccount(adminId, 'NL91ABNA0417164300', '1100');
    const file = camt(
      'NL91ABNA0417164300',
      'AGAIN-1',
      '2026-12-02',
      '100.00',
      '70.00',
      entry('10.00', 'DBIT', '2026-12-02', 'A-1', 'Koffie') +
        entry('10.00', 'DBIT', '2026-12-02', 'A-2', 'Thee') +
        entry('10.00', 'DBIT', '2026-12-02', 'A-3', 'Water'),
    );
    const documentId = await upload('again.xml', file);
    const imp = await preview({ administrationId: adminId, kind: 'camt053', documentId });
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 2, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });
    // The chart changes before the second chunk, which is refused; a new preview starts the import's counts over.
    expect(
      (await saveAccounts(adminId, [{ code: '4999', name: 'Diverse kosten', type: 'expense' }])).statusCode,
    ).toBe(200);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('failed');
    const again = await preview({ administrationId: adminId, kind: 'camt053', documentId });
    expect(again).toMatchObject({ id: imp.id, status: 'previewed' });
    expect((await run(imp.id)).import).toMatchObject({
      status: 'done',
      summary: { statements: 1, statementsSkipped: 0, bankLines: 3, bankLinesSkipped: 0 },
    });
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 3 });
  });

  it('counts a line a second statement of the file repeats once, in a chunk of its own', async () => {
    const adminId = await administration('Statement repeated line', '2026-01-01');
    await bankAccount(adminId, 'NL20INGB0001234567', '1100');
    const first = camt(
      'NL20INGB0001234567',
      'TWICE-1',
      '2026-12-02',
      '100.00',
      '70.00',
      entry('10.00', 'DBIT', '2026-12-02', 'T-1', 'Koffie') +
        entry('10.00', 'DBIT', '2026-12-02', 'T-2', 'Thee') +
        entry('10.00', 'DBIT', '2026-12-02', 'T-3', 'Water'),
    ).toString('utf8');
    // A second statement of the same day in the same file, the afternoon's part of the first: it repeats the first
    // one's last line, and closes where it closes.
    const second = afternoon(
      camt(
        'NL20INGB0001234567',
        'TWICE-2',
        '2026-12-02',
        '80.00',
        '70.00',
        entry('10.00', 'DBIT', '2026-12-02', 'T-3', 'Water'),
      ),
    ).toString('utf8');
    const stmt = (xml: string) => xml.slice(xml.indexOf('<Stmt>'), xml.indexOf('</Stmt>') + '</Stmt>'.length);
    const file = Buffer.from(first.replace('</Stmt>', `</Stmt>\n  ${stmt(second)}`));
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('twice.xml', file),
    });
    expect(imp.preview.problems.filter((p: { blocking: boolean }) => p.blocking)).toEqual([]);
    // Four lines in the file, one of them in both statements: three would be new, as the run brings in.
    expect(imp.preview.counts).toMatchObject({ statements: 2, bankLines: 4, bankLinesNew: 3 });
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 3, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 3 });
    expect((await statusOf(imp.id))?.summary).toMatchObject({
      statements: 2,
      bankLines: 3,
      bankLinesSkipped: 1,
    });
  });

  it('refuses under the lock another statement with the same reference and figures but other lines', async () => {
    const adminId = await administration('Statement twin', '2026-01-01');
    await bankAccount(adminId, 'NL29INGB0001234502', '1100');
    // The same reference, days, balances, line count and total; the two lines are each other's amounts.
    const a = camt(
      'NL29INGB0001234502',
      'TWIN-1',
      '2026-12-03',
      '100.00',
      '70.00',
      entry('10.00', 'DBIT', '2026-12-03', 'T-1', 'Huur') +
        entry('20.00', 'DBIT', '2026-12-03', 'T-2', 'Porti'),
    );
    const b = camt(
      'NL29INGB0001234502',
      'TWIN-1',
      '2026-12-03',
      '100.00',
      '70.00',
      entry('20.00', 'DBIT', '2026-12-03', 'T-1', 'Huur') +
        entry('10.00', 'DBIT', '2026-12-03', 'T-2', 'Porti'),
    );
    const first = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('a.xml', a),
    });
    const second = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('b.xml', b),
    });
    expect(second.preview.problems).toEqual([]);
    // B's runner planned its chunk before A came in; A then runs to the end.
    await t.services.pipeline.commit(financeRunImport, { importId: second.id, start: false }, AS);
    const late = firstChunk(b);
    expect((await run(first.id)).import.status).toBe('done');
    const code = await commitCode(
      financeImportChunk,
      { importId: second.id, chunk: 0, total: late.rows, rows: late.rows, work: late.work },
      AS,
    );
    expect(code).toBe('import_problems');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });
  });

  /** A file holding the statements of `parts` (each `camt`'s own `<Stmt>`) one after the other. */
  it('counts a line two statements of the file hold once among the new ones', async () => {
    const adminId = await administration('Statements share a line', '2026-01-01');
    await bankAccount(adminId, 'NL98INGB0001234521', '1100');
    const shared = entry('10.00', 'DBIT', '2026-12-02', 'S-2', 'Thee');
    const file = together(
      camt(
        'NL98INGB0001234521',
        'SHARE-1',
        '2026-12-02',
        '100.00',
        '80.00',
        entry('10.00', 'DBIT', '2026-12-02', 'S-1', 'Koffie') + shared,
      ),
      // The afternoon's part of the first, holding its last line and closing where it closes.
      afternoon(camt('NL98INGB0001234521', 'SHARE-2', '2026-12-02', '90.00', '80.00', shared)),
    );
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('share.xml', file),
    });
    expect(imp.preview.counts).toMatchObject({ statements: 2, bankLines: 3, bankLinesNew: 2 });
    expect((await run(imp.id)).import.summary).toMatchObject({ bankLines: 2, bankLinesSkipped: 1 });
  });

  it('stores a statement the file holds twice once, and counts its copy as there already', async () => {
    const adminId = await administration('Statement twice in a file', '2026-01-01');
    await bankAccount(adminId, 'NL71INGB0001234522', '1100');
    const once = camt(
      'NL71INGB0001234522',
      'COPY-1',
      '2026-12-02',
      '100.00',
      '90.00',
      entry('10.00', 'DBIT', '2026-12-02', 'C-1', 'Koffie'),
    );
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('copy.xml', together(once, once)),
    });
    // The copy follows on from nothing: it is the same statement, so no gap is said either.
    expect(imp.preview.problems).toEqual([]);
    // Its line is a repeat in the file, not one imported before, and the money out between €100 and €90 is €10 once.
    expect(imp.preview.counts).toMatchObject({
      statements: 2,
      bankLines: 2,
      bankLinesNew: 1,
      bankLinesRepeated: 1,
    });
    expect(imp.preview.totals).toEqual({ debit: 0, credit: 1000, currency: 'EUR' });
    expect(imp.preview.bank).toMatchObject({ opening: 10000, closing: 9000, linesIn: 0, linesOut: 1 });
    // A chunk per line, so the copy comes in a chunk after the statement's own.
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 1, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 1 });
    expect((await statusOf(imp.id))?.summary).toMatchObject({
      statements: 1,
      statementsSkipped: 1,
      bankLines: 1,
      bankLinesSkipped: 1,
    });
  });

  it('says a line a copy of a statement couldn’t read, and refuses the file', async () => {
    const adminId = await administration('Statement copy with a bad line', '2026-01-01');
    await bankAccount(adminId, 'NL17INGB0001234524', '1100');
    const once = (extra: string) =>
      camt(
        'NL17INGB0001234524',
        'BAD-1',
        '2026-12-02',
        '100.00',
        '90.00',
        entry('10.00', 'DBIT', '2026-12-02', 'B-1', 'Koffie') + extra,
      );
    // The copy has one more booked entry whose amount can't be read: the parser leaves it out of the lines.
    const file = together(once(''), once(entry('1O.00', 'DBIT', '2026-12-02', 'B-2', 'Thee')));
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('bad-copy.xml', file),
    });
    expect(imp.preview.problems).toContainEqual({
      code: 'unreadable',
      at: 'statement BAD-1 line 2',
      blocking: true,
    });
    expect((await call('POST', `/imports/${imp.id}/run`)).statusCode).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 0, lines: 0 });
  });

  it('says a bad line of a statement stored before, and of one this file stored part of', async () => {
    const adminId = await administration('Statement stored with a bad line', '2026-01-01');
    await bankAccount(adminId, 'NL87INGB0001234525', '1100');
    const good = camt(
      'NL87INGB0001234525',
      'KEPT-1',
      '2026-12-02',
      '100.00',
      '90.00',
      entry('10.00', 'DBIT', '2026-12-02', 'K-1', 'Koffie'),
    );
    expect(
      (
        await run(
          (
            await preview({
              administrationId: adminId,
              kind: 'camt053',
              documentId: await upload('kept.xml', good),
            })
          ).id,
        )
      ).import.status,
    ).toBe('done');
    const bad = camt(
      'NL87INGB0001234525',
      'KEPT-1',
      '2026-12-02',
      '100.00',
      '90.00',
      entry('10.00', 'DBIT', '2026-12-02', 'K-1', 'Koffie') +
        entry('1O.00', 'DBIT', '2026-12-02', 'K-2', 'Thee'),
    );
    const again = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('kept-bad.xml', bad),
    });
    expect(again.preview.problems).toContainEqual({
      code: 'unreadable',
      at: 'statement KEPT-1 line 2',
      blocking: true,
    });
    expect((await call('POST', `/imports/${again.id}/run`)).statusCode).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 1 });
  });

  it('refuses at the preview two different statements a file holds under one reference', async () => {
    const adminId = await administration('Two statements one reference', '2026-01-01');
    await bankAccount(adminId, 'NL44INGB0001234523', '1100');
    const day = (amount: string, ref: string) =>
      camt(
        'NL44INGB0001234523',
        'SAME-1',
        '2026-12-02',
        '100.00',
        '90.00',
        entry(amount, 'DBIT', '2026-12-02', ref, 'Huur'),
      );
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('same-ref.xml', together(day('10.00', 'D-1'), day('10.00', 'D-2'))),
    });
    expect(imp.preview.problems).toContainEqual({
      code: 'duplicate',
      at: 'statement SAME-1',
      blocking: true,
    });
    expect((await call('POST', `/imports/${imp.id}/run`)).statusCode).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 0, lines: 0 });
  });
});

describe('a bank statement file’s figures', () => {
  it('opens with the statement that starts first, closes with the one that ends last, and adds up only then', async () => {
    const adminId = await administration('Statement and extract', '2026-01-01');
    const iban = 'NL70INGB0001234540';
    await bankAccount(adminId, iban, '1100');
    const tea = entry('10.00', 'DBIT', '2026-01-07', 'J-2', 'Thee');
    // 1 to 10 January, €100 to €70; an extract of 6 to 8 January inside it repeats its €10 of the 7th.
    const month = statement(
      iban,
      'JAN-1',
      ['2026-01-01', '2026-01-10'],
      ['100.00', '70.00'],
      entry('10.00', 'DBIT', '2026-01-02', 'J-1', 'Koffie') +
        tea +
        entry('10.00', 'DBIT', '2026-01-09', 'J-3', 'Lunch'),
    );
    const extract = statement(iban, 'JAN-X', ['2026-01-06', '2026-01-08'], ['90.00', '80.00'], tea);
    const both = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('january-and-extract.xml', together(month, extract)),
    });
    // The extract overlaps the month, so it doesn't follow on from it: no gap is said.
    expect(both.preview.problems).toEqual([]);
    expect(both.preview).toMatchObject({ from: '2026-01-01', to: '2026-01-10' });
    expect(both.preview.counts).toMatchObject({ bankLines: 4, bankLinesNew: 3, bankLinesRepeated: 1 });
    expect(both.preview.totals).toEqual({ debit: 0, credit: 3000, currency: 'EUR' });
    expect(both.preview.bank).toMatchObject({ opening: 10000, closing: 7000, linesOut: 3, addsUp: true });

    // A gap between two statements that each add up: €100 less €40 isn't the €40 shown as the closing.
    const later = statement(
      iban,
      'JAN-3',
      ['2026-01-20', '2026-01-31'],
      ['50.00', '40.00'],
      entry('10.00', 'DBIT', '2026-01-25', 'J-4', 'Taxi'),
    );
    const gap = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('january-with-gap.xml', together(month, later)),
    });
    expect(gap.preview.problems).toEqual([
      { code: 'balance_mismatch', at: 'statement JAN-3 opening', blocking: false },
    ]);
    expect(gap.preview.bank).toMatchObject({ opening: 10000, closing: 4000, addsUp: false });
  });

  it('counts the repeats of several accounts and gives their totals in their own currency, never across two', async () => {
    const adminId = await administration('Two dollar accounts', '2026-01-01');
    const [first, second, euros] = ['NL43INGB0001234541', 'NL16INGB0001234542', 'NL86INGB0001234543'];
    const saved = await saveAccounts(adminId, [
      { code: '1110', name: 'Rekening dollar', type: 'asset', role: 'bank' },
      { code: '1120', name: 'Rekening euro', type: 'asset', role: 'bank' },
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    await bankAccount(adminId, first, '1100', { currency: 'USD' });
    await bankAccount(adminId, second, '1110', { currency: 'USD' });
    await bankAccount(adminId, euros, '1120');
    const day: [string, string] = ['2026-01-05', '2026-01-05'];
    const paid = statement(
      first,
      'USD-1',
      day,
      ['100.00', '90.00'],
      entry('10.00', 'DBIT', '2026-01-05', 'U-1', 'Koffie', 'USD'),
      'USD',
    );
    const received = statement(
      second,
      'USD-2',
      day,
      ['50.00', '75.00'],
      entry('25.00', 'CRDT', '2026-01-05', 'U-2', 'Advies', 'USD'),
      'USD',
    );
    const dollars = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('two-dollar-accounts.xml', together(paid, paid, received)),
    });
    expect(dollars.preview.problems).toEqual([]);
    expect(dollars.preview.bank).toBeNull();
    expect(dollars.preview.counts).toMatchObject({
      statements: 3,
      bankLines: 3,
      bankLinesNew: 2,
      bankLinesRepeated: 1,
    });
    expect(dollars.preview.totals).toEqual({ debit: 2500, credit: 1000, currency: 'USD' });

    // A euro account beside a dollar account: no one total.
    const kept = statement(
      euros,
      'EUR-1',
      day,
      ['10.00', '15.00'],
      entry('5.00', 'CRDT', '2026-01-05', 'E-1', 'Rente'),
    );
    const mixed = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('dollars-and-euros.xml', together(paid, kept)),
    });
    expect(mixed.preview.problems).toEqual([]);
    expect(mixed.preview.totals).toEqual({ debit: 0, credit: 0, currency: null });
  });
});

describe('an import bound to the bank accounts its preview read', () => {
  it('asks for a new preview when the ledger account changed before it runs', async () => {
    const adminId = await administration('Bank moved', '2026-01-01');
    const bank = await bankAccount(adminId, 'NL02INGB0001234503', '1000');
    const file = camt(
      'NL02INGB0001234503',
      'MOVED-1',
      '2026-12-04',
      '100.00',
      '90.00',
      entry('10.00', 'DBIT', '2026-12-04', 'M-1', 'Huur'),
    );
    const doc = await upload('moved.xml', file);
    const imp = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    await bankAccount(adminId, 'NL02INGB0001234503', '1100', { id: bank.id });
    const refused = await run(imp.id);
    expect(refused.res.statusCode, refused.res.body).toBe(409);
    expect(refusal(refused.res)).toMatchObject({ code: 'stale' });
    expect(await stored(adminId)).toEqual({ statements: 0, lines: 0 });
    // The preview read again is of the bank account as it is now, and runs.
    const again = await preview({ administrationId: adminId, kind: 'camt053', documentId: doc });
    expect(again.id).toBe(imp.id);
    expect((await run(again.id)).import.status).toBe('done');
  });

  it('stores no statement in a currency its bank account no longer has', async () => {
    const adminId = await administration('Bank currency', '2026-01-01');
    const bank = await bankAccount(adminId, 'NL72INGB0001234504', '1100');
    const file = camt(
      'NL72INGB0001234504',
      'CCY-1',
      '2026-12-05',
      '100.00',
      '90.00',
      entry('10.00', 'DBIT', '2026-12-05', 'C-1', 'Huur'),
    );
    const imp = await preview({
      administrationId: adminId,
      kind: 'camt053',
      documentId: await upload('c.xml', file),
    });
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, start: false }, AS);
    // The runner cut its chunk; then the account's currency changes before the chunk is stored.
    const chunk = firstChunk(file);
    await bankAccount(adminId, 'NL72INGB0001234504', '1100', { id: bank.id, currency: 'USD' });
    const code = await commitCode(
      financeImportChunk,
      { importId: imp.id, chunk: 0, total: chunk.rows, rows: chunk.rows, work: chunk.work },
      AS,
    );
    expect(code).toBe('stale');
    expect(await stored(adminId)).toEqual({ statements: 0, lines: 0 });
  });
});

describe('a CSV, which names no business', () => {
  it('goes only into the business it was uploaded for, on the preview and when it runs', async () => {
    const mine = await administration('Uploaded in', '2027-01-01');
    const other = await administration('Not uploaded in', '2027-01-01');
    const doc = await upload('beginbalans-a.csv', fixture('opening-balance-nl.csv'), mine);
    const wrong = await preview({ administrationId: other, kind: 'opening_csv', documentId: doc });
    expect(where(wrong.preview.problems)).toContain('other_administration @ upload');
    const refused = await run(wrong.id);
    expect(refused.res.json().error.details.code).toBe('import_problems');
    expect(await booksOn(other, '2027-01-01')).toEqual({});
    // Uploaded without a business, or as a document to book, it goes nowhere.
    const loose = await upload(
      'beginbalans-los.csv',
      Buffer.from('code;debet;credit\n1100;1,00;\n0500;;1,00\n'),
    );
    const none = await preview({ administrationId: mine, kind: 'opening_csv', documentId: loose });
    expect(where(none.preview.problems)).toContain('other_administration @ upload');
    const right = await preview({ administrationId: mine, kind: 'opening_csv', documentId: doc });
    expect(right.preview.problems).toEqual([]);
    expect((await run(right.id)).import.status).toBe('done');
  });
});

describe('an import bound to its preview', () => {
  it('runs only while the business is as the preview read it, and reads it again after a change', async () => {
    const admin = await administration('Changed before run', '2027-01-01');
    const doc = await upload('beginbalans-b.csv', fixture('opening-balance-nl.csv'), admin);
    const first = await preview({ administrationId: admin, kind: 'opening_csv', documentId: doc });
    await touch(admin, 'N.V.');
    const refused = await run(first.id);
    expect(refused.res.statusCode).toBe(409);
    expect(refused.res.json().error.details.code).toBe('stale');
    expect(refused.import.status).toBe('previewed');
    const again = await preview({ administrationId: admin, kind: 'opening_csv', documentId: doc });
    expect(again.id).toBe(first.id);
    expect((await run(again.id)).import.status).toBe('done');
  });

  it('stops a run whose business changes between two chunks, and previews it again', async () => {
    const admin = await administration('Changed mid-run', '2027-01-01');
    const doc = await upload('beginbalans-c.csv', fixture('opening-balance-nl.csv'), admin);
    const previewed = await preview({ administrationId: admin, kind: 'opening_csv', documentId: doc });
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: previewed.id, chunkRows: 1, start: false },
      AS,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.id, { maxChunks: 1 })).toBe('stopped');
    await touch(admin, 'N.V.');
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.id)).toBe('failed');
    expect((await statusOf(previewed.id))?.error).toMatchObject({ code: 'stale' });
    // The same file again reads a new preview of the changed business, which runs to the end.
    const again = await preview({ administrationId: admin, kind: 'opening_csv', documentId: doc });
    expect(again).toMatchObject({ id: previewed.id, status: 'previewed' });
    expect((await run(again.id)).import.status).toBe('done');
    expect(await booksOn(admin, '2027-01-01')).toEqual({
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
    const docA = await upload('opening-a.csv', provisional, admin);
    const a = await preview({ administrationId: admin, kind: 'opening_csv', documentId: docA });
    await t.services.pipeline.commit(financeRunImport, { importId: a.id, chunkRows: 1, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, a.id, { maxChunks: 1 })).toBe('stopped');
    await t.services.pipeline.commit(financeFailImport, { importId: a.id, code: 'internal' }, AS);
    const b = await preview({
      administrationId: admin,
      kind: 'opening_csv',
      documentId: await upload('opening-b.csv', definitive, admin),
    });
    expect((await run(b.id)).import.status).toBe('done');
    expect((await booksOn(admin, '2027-01-01'))['0100']).toBe(400000);
    // A's preview compared its file with the day before B: it asks to be looked at again first.
    expect((await run(a.id)).res.json().error.details.code).toBe('stale');
    // Import again: A starts over, so the day is A's whole, not A's first account and B's rest.
    expect(await preview({ administrationId: admin, kind: 'opening_csv', documentId: docA })).toMatchObject({
      id: a.id,
      status: 'previewed',
    });
    expect((await run(a.id)).import.status).toBe('done');
    expect(await booksOn(admin, '2027-01-01')).toEqual(fromProvisional);
  });

  it('never mix: one stopped mid-run is refused once another posted the day, and runs whole again', async () => {
    const admin = await administration('Two openings stopped', '2027-01-01');
    const docA = await upload('opening-a2.csv', provisional, admin);
    const a = await preview({ administrationId: admin, kind: 'opening_csv', documentId: docA });
    await t.services.pipeline.commit(financeRunImport, { importId: a.id, chunkRows: 1, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, a.id, { maxChunks: 1 })).toBe('stopped');
    const b = await preview({
      administrationId: admin,
      kind: 'opening_csv',
      documentId: await upload('opening-b2.csv', definitive, admin),
    });
    expect((await run(b.id)).import.status).toBe('done');
    // A goes on where it stopped (a restart): another opening came in since, so it stops rather than mix.
    expect(await runImport(t.services, TEST_BURROW_ID, a.id)).toBe('failed');
    expect((await statusOf(a.id))?.error).toMatchObject({ code: 'stale' });
    expect((await booksOn(admin, '2027-01-01'))['0100']).toBe(400000);
    await preview({ administrationId: admin, kind: 'opening_csv', documentId: docA });
    expect((await run(a.id)).import.status).toBe('done');
    expect(await booksOn(admin, '2027-01-01')).toEqual(fromProvisional);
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
    const doc = await upload('aangifte-periodes.csv', vat, admin);
    expect(where((await forPeriod(admin, doc, '2026-Q1')).preview.problems)).toEqual([
      'before_start @ period 2026-Q1',
    ]);
    expect(where((await forPeriod(admin, doc, '2026-05')).preview.problems)).toEqual([
      'wrong_format @ period 2026-05',
    ]);
    expect((await forPeriod(admin, doc, '2026-Q2')).preview.problems).toEqual([]);
    const dollars = await administration('Return in dollars', '2026-01-01', { baseCurrency: 'USD' });
    const usd = await upload('aangifte-usd.csv', vat, dollars);
    expect(where((await forPeriod(dollars, usd, '2026-Q1')).preview.problems)).toContain(
      'other_currency @ currency USD',
    );
    // Typed in by hand, the same.
    const typed = await call('PUT', '/reference/vat', {
      administrationId: admin,
      period: '2026-Q1',
      rubrics: [],
    });
    expect(typed.statusCode).toBe(400);
    const usdTyped = await call('PUT', '/reference/vat', {
      administrationId: dollars,
      period: '2026-Q1',
      rubrics: [],
    });
    expect(usdTyped.json().error.details.code).toBe('vat_not_eur');
  });

  it('must be for the period and the business a file names itself', async () => {
    const admin = await administration('Return names', '2026-01-01', { vatId: 'NL000099995B12' });
    const named = await upload(
      'aangifte-genoemd.csv',
      Buffer.from('Periode;Btw-nummer;Rubriek;Omzet;Btw\n2026-Q1;NL000099995B12;1a;1.000;210\n'),
      admin,
    );
    expect(where((await forPeriod(admin, named, '2026-Q2')).preview.problems)).toEqual([
      'wrong_format @ file period 2026-Q1',
    ]);
    expect((await forPeriod(admin, named, '2026-Q1')).preview.problems).toEqual([]);
    const another = await upload(
      'aangifte-ander.csv',
      Buffer.from('Tijdvak;Btw-nummer;Rubriek;Omzet;Btw\nQ1 2026;NL000099991B11;1a;1.000;210\n'),
      admin,
    );
    expect(where((await forPeriod(admin, another, '2026-Q1')).preview.problems)).toEqual([
      'other_administration @ company VAT id',
    ]);
  });
});

describe('an opening balance and a reversal of it dated later', () => {
  const cash = (amount: string) =>
    Buffer.from(`Rekening;Omschrijving;Debet;Credit\n1000;Kas;${amount};\n0500;Eigen vermogen;;${amount}\n`);
  /** Account 1000's opening, movement and closing in each month, as the trial balance says them. */
  async function cashByMonth(adminId: string, months: [string, string][]) {
    const out: Record<string, [number, number, number, number]> = {};
    for (const [from, to] of months) {
      const res = await call(
        'GET',
        `/reports/trial-balance?administrationId=${adminId}&from=${from}&to=${to}`,
      );
      expect(res.statusCode, res.body).toBe(200);
      const row = res.json().rows.find((r: { code: string }) => r.code === '1000');
      out[from.slice(0, 7)] = [row?.opening ?? 0, row?.debit ?? 0, row?.credit ?? 0, row?.closing ?? 0];
    }
    return out;
  }
  const quarter: [string, string][] = [
    ['2026-01-01', '2026-01-31'],
    ['2026-02-01', '2026-02-28'],
    ['2026-03-01', '2026-03-31'],
  ];

  async function openedThenReversed(name: string, reversedOn: string) {
    const adminId = await administration(name, '2026-01-01');
    const first = await preview({
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: await upload(`kas-100-${adminId}.csv`, cash('100,00'), adminId),
    });
    const done = await run(first.id);
    expect(done.import).toMatchObject({ status: 'done', summary: { entries: 1 } });
    const reversed = await call('POST', `/entries/${done.import.summary.entryIds[0]}/reverse`, {
      entryDate: reversedOn,
      reason: 'Opening booked on the wrong account',
      idempotencyKey: `reverse-opening-${adminId}`,
    });
    expect(reversed.statusCode, reversed.body).toBe(200);
    return { adminId, firstId: first.id as string };
  }

  it('posts only the difference on the opening day, and the reversal stays a movement of its own month', async () => {
    const { adminId, firstId } = await openedThenReversed('Opening reversed in March', '2026-03-01');
    expect(await cashByMonth(adminId, quarter)).toEqual({
      '2026-01': [0, 10000, 0, 10000],
      '2026-02': [10000, 0, 0, 10000],
      '2026-03': [10000, 0, 10000, 0],
    });
    const second = await preview({
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: await upload('kas-120.csv', cash('120,00'), adminId),
    });
    expect(second.preview.counts.entries).toBe(1);
    const done = await run(second.id);
    // The file corrects the first import's opening, which the day still holds.
    expect(done.import).toMatchObject({ status: 'done', summary: { entries: 1, corrects: [firstId] } });
    const difference = (await call('GET', `/entries/${done.import.summary.entryIds[0]}`)).json().entry;
    expect(difference.entryDate).toBe('2026-01-01');
    expect(
      difference.lines
        .filter((l: { accountCode: string }) => l.accountCode === '1000')
        .map((l: { debit: number; credit: number }) => l.debit - l.credit),
    ).toEqual([2000]);
    expect(await cashByMonth(adminId, quarter)).toEqual({
      '2026-01': [0, 12000, 0, 12000],
      '2026-02': [12000, 0, 0, 12000],
      '2026-03': [12000, 0, 10000, 2000],
    });
  });

  it('posts the whole file when the reversal is dated on the opening day itself', async () => {
    const { adminId } = await openedThenReversed('Opening reversed on its day', '2026-01-01');
    const second = await preview({
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: await upload('kas-120-dag.csv', cash('120,00'), adminId),
    });
    const done = await run(second.id);
    // Nothing of the first import is left on the day, so the file corrects nothing.
    expect(done.import).toMatchObject({ status: 'done', summary: { entries: 1, corrects: [] } });
    expect(await cashByMonth(adminId, quarter)).toEqual({
      '2026-01': [0, 22000, 10000, 12000],
      '2026-02': [12000, 0, 0, 12000],
      '2026-03': [12000, 0, 0, 12000],
    });
  });
});

describe('a month and half an opening', () => {
  const close = (adminId: string, month: string) =>
    call('POST', `/administrations/${adminId}/periods/${month}/close`);

  /** A balance file whose first one-account chunk posted, and which then failed. */
  async function halfBalances(adminId: string): Promise<{ importId: string; documentId: string }> {
    const documentId = await upload(`half-${adminId}.csv`, fixture('opening-balance-nl.csv'), adminId);
    const imp = await preview({ administrationId: adminId, kind: 'opening_csv', documentId });
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 1, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
    await t.services.pipeline.commit(financeFailImport, { importId: imp.id, code: 'internal' }, AS);
    return { importId: imp.id, documentId };
  }

  it('says every entry it posted when it starts over, those of the run that stopped included', async () => {
    const adminId = await administration('Half then whole', '2027-01-01');
    const { importId } = await halfBalances(adminId);
    const done = await run(importId);
    expect(done.import.status).toBe('done');
    const posted = (await t.services.sql`
      select id from finance_entries where import_id = ${importId} order by number
    `) as unknown as { id: string }[];
    expect(posted).toHaveLength(2);
    expect(done.import.summary).toMatchObject({ entries: 2, entryIds: posted.map((r) => r.id) });
  });

  it('names as corrected only what its own entries came after, not a file that made the day whole after them', async () => {
    const adminId = await administration('Half then another file', '2027-01-01');
    const { importId, documentId } = await halfBalances(adminId);
    // Another file with the same full opening finishes it: its difference corrects the half file's entry.
    const other = await preview({
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: await upload(
        `heel-${adminId}.csv`,
        Buffer.concat([fixture('opening-balance-nl.csv'), Buffer.from('\n')]),
        adminId,
      ),
    });
    expect((await run(other.id)).import).toMatchObject({ status: 'done', summary: { corrects: [importId] } });
    // The half file again finds the day as it says: it posts nothing, so it corrects nothing new.
    const again = await preview({ administrationId: adminId, kind: 'opening_csv', documentId });
    expect(again).toMatchObject({ id: importId, status: 'previewed', preview: { counts: { entries: 0 } } });
    expect((await run(importId)).import).toMatchObject({
      status: 'done',
      summary: { entries: 1, corrects: [] },
    });
  });

  it('stays closed to closing when an import of the other part finishes', async () => {
    const adminId = await administration('Half balances', '2027-01-01');
    const { importId } = await halfBalances(adminId);
    const items = await preview({
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: await upload('posten.csv', fixture('open-items.csv'), adminId),
    });
    expect(items.preview.problems.filter((p: { blocking: boolean }) => p.blocking)).toEqual([]);
    expect((await run(items.id)).import.status).toBe('done');
    // The open items are whole; the balances are still half the failed file's.
    const refused = await close(adminId, '2027-01');
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refusal(refused)).toMatchObject({ code: 'import_unfinished', importId, part: 'balances' });
    // A balance file run to the end makes the balances whole.
    const whole = await preview({
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: await upload('balans-heel.csv', fixture('opening-balance-en.csv'), adminId),
    });
    expect((await run(whole.id)).import.status).toBe('done');
    expect((await close(adminId, '2027-01')).statusCode).toBe(200);
  });

  it('stays closed to closing when an audit file stops between its balances and its open items', async () => {
    const adminId = await administration('Half audit file', '2026-01-01', { vatId: 'NL000099998B57' });
    // The made-up audit file with two open invoices of its customer behind the receivables balance.
    const items = Buffer.from(
      fixture('xaf32-opening-two-journals.xaf')
        .toString('utf8')
        .replace(
          '</openingBalance>',
          '<obSubledgers><obSubledger><sbType>C</sbType>' +
            '<sbLine><nr>1</nr><obLineNr>3</obLineNr><custSupID>D1001</custSupID><invRef>INV-2025-0098</invRef>' +
            '<invPurSalTp>S</invPurSalTp><amnt>605.00</amnt><amntTp>D</amntTp></sbLine>' +
            '<sbLine><nr>2</nr><obLineNr>3</obLineNr><custSupID>D1001</custSupID><invRef>INV-2025-0099</invRef>' +
            '<invPurSalTp>S</invPurSalTp><amnt>605.00</amnt><amntTp>D</amntTp></sbLine>' +
            '</obSubledger></obSubledgers></openingBalance>',
        ),
    );
    const documentId = await upload('auditfile-half.xaf', items);
    const imp = await preview({ administrationId: adminId, kind: 'xaf', documentId });
    expect(imp.preview.problems.filter((p: { blocking: boolean }) => p.blocking)).toEqual([]);
    expect(imp.preview.counts).toMatchObject({ openItems: 2 });
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 2, start: false }, AS);
    // Chunk by chunk until the balances are whole: the next chunk is the open items' first.
    const balancesWhole = async () => {
      const books = await booksOn(adminId, '2026-01-01');
      return books['0100'] === 500000 && books['1100'] === 200000 && books['1300'] === 121000;
    };
    for (let step = 0; step < 20 && !(await balancesWhole()); step++)
      expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
    expect(await balancesWhole()).toBe(true);
    expect(await itemLines(adminId)).toBe(0);
    // The chart changes before the open items' chunk, which is refused, so the import stops there.
    expect(
      (await saveAccounts(adminId, [{ code: '4999', name: 'Diverse kosten', type: 'expense' }])).statusCode,
    ).toBe(200);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('failed');
    expect(await itemLines(adminId)).toBe(0);
    const refused = await close(adminId, '2026-01');
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refusal(refused)).toMatchObject({ code: 'import_unfinished', importId: imp.id, part: 'items' });
    // A new preview of the file leaves it so; running it to the end makes the open items whole.
    const again = await preview({ administrationId: adminId, kind: 'xaf', documentId });
    expect(again).toMatchObject({ id: imp.id, status: 'previewed' });
    expect((await close(adminId, '2026-01')).statusCode).toBe(409);
    expect((await run(imp.id)).import.status).toBe('done');
    expect(await itemLines(adminId)).toBeGreaterThan(0);
    expect((await close(adminId, '2026-01')).statusCode).toBe(200);
  });

  it('stays closed to closing when the failed file is previewed again', async () => {
    const adminId = await administration('Half previewed', '2027-01-01');
    const { importId, documentId } = await halfBalances(adminId);
    // The business changes, so dropping the same file again reads a new preview of it.
    const version = (await call('GET', `/administrations/${adminId}`)).json().administration.version;
    await call('PATCH', `/administrations/${adminId}`, {
      expectedVersion: version,
      changes: { legalForm: 'N.V.' },
    });
    const again = await preview({ administrationId: adminId, kind: 'opening_csv', documentId });
    expect(again).toMatchObject({ id: importId, status: 'previewed' });
    const refused = await close(adminId, '2027-01');
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refusal(refused)).toMatchObject({ code: 'import_unfinished', importId });
    expect((await run(importId)).import.status).toBe('done');
    expect((await close(adminId, '2027-01')).statusCode).toBe(200);
  });
});

describe('a ledger account a bank account is booked on', () => {
  it('stays an asset with the bank role or none, booked or not', async () => {
    const adminId = await administration('Bank mapped', '2027-01-01');
    await bankAccount(adminId, 'NL45INGB0001234505', '1000');
    const asExpense = await saveAccounts(adminId, [{ code: '1000', name: 'Kas', type: 'expense' }]);
    expect(asExpense.statusCode, asExpense.body).toBe(409);
    expect(refusal(asExpense)).toMatchObject({ code: 'in_use', accountCode: '1000', field: 'type' });
    // The suspense role moves to it in one save: refused for the bank account's sake, not for the role.
    const asSuspense = await saveAccounts(adminId, [
      { code: '1990', name: 'Vraagposten', type: 'asset', role: null },
      { code: '1000', name: 'Kas', type: 'asset', role: 'suspense' },
    ]);
    expect(asSuspense.statusCode, asSuspense.body).toBe(409);
    expect(refusal(asSuspense)).toMatchObject({ code: 'in_use', accountCode: '1000', field: 'role' });
    const asBank = await saveAccounts(adminId, [{ code: '1000', name: 'Kas', type: 'asset', role: 'bank' }]);
    expect(asBank.statusCode, asBank.body).toBe(200);
    // An account no bank account is booked on changes as before.
    const other = await saveAccounts(adminId, [{ code: '1400', name: 'Vooruitbetaald', type: 'expense' }]);
    expect(other.statusCode, other.body).toBe(200);
  });
});

describe('a CSV that names its company or its day', () => {
  const balances = (header: string, extra: string) =>
    Buffer.from(
      `Rekening;Omschrijving;Debet;Credit;${header}\n0100;Inventaris;5.000,00;;${extra}\n0500;Kapitaal;;5.000,00;${extra}\n`,
    );
  let adminId = '';
  let files = 0;
  const problems = async (bytes: Buffer, kind = 'opening_csv') =>
    (
      await preview({
        administrationId: adminId,
        kind,
        documentId: await upload(`genoemd-${++files}.csv`, bytes, adminId),
      })
    ).preview.problems.map((p: { code: string; at: string | null }) => `${p.code} @ ${p.at}`);

  beforeAll(async () => {
    adminId = await administration('Named CSV', '2027-01-01', { vatId: 'NL000099998B57' });
  });

  it('is refused for another day than the books’ first', async () => {
    expect(await problems(balances('Datum', '31-12-2026'))).toContain('opening_date @ 2026-12-31');
  });

  it('is refused for another company by its name', async () => {
    expect(await problems(balances('Bedrijf', 'Example Trading B.V.'))).toContain(
      'other_administration @ company name',
    );
  });

  it('is refused for another company by its VAT id, a balance file and a payroll file alike', async () => {
    expect(await problems(balances('Btw-nummer', 'NL000099991B11'))).toContain(
      'other_administration @ company VAT id',
    );
    const payroll = Buffer.from(
      fixture('payroll.csv')
        .toString('utf8')
        .split('\n')
        .map((line, i) => (line ? `${line};${i === 0 ? 'Btw-nummer' : 'NL000099991B11'}` : line))
        .join('\n'),
    );
    expect(await problems(payroll, 'payroll_csv')).toContain('other_administration @ company VAT id');
  });

  it('says nothing when it names the business itself and its first day', async () => {
    expect(await problems(balances('Bedrijf;Datum', 'Named CSV Voorbeeld B.V.;01-01-2027'))).toEqual([]);
  });
});

describe('a payroll run corrected under its reference', () => {
  const original = fixture('payroll.csv');
  const corrected = Buffer.from(
    original
      .toString('utf8')
      .replace('4.000,00;;\nLR2026/01', '4.100,00;;\nLR2026/01')
      .replace(';;3.500,00;E001', ';;3.600,00;E001'),
  );
  const runsOf = async (adminId: string) =>
    (await t.services.sql`
      select run_ref as "runRef", import_id as "importId" from finance_payroll_runs where admin_id = ${adminId}
      order by run_ref
    `) as unknown as { runRef: string; importId: string }[];
  const problemsOf = (imp: { preview: { problems: { code: string; at: string | null }[] } }) =>
    imp.preview.problems.map((p) => `${p.code} @ ${p.at}`);

  it('is refused, not skipped, when the original was imported after the correction’s preview', async () => {
    const adminId = await administration('Payroll late original', '2026-01-01');
    const first = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-a.csv', original, adminId),
    });
    const docB = await upload('loon-b.csv', corrected, adminId);
    const second = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId: docB });
    // Both read before either ran: each says its runs are new.
    expect(problemsOf(second)).toEqual([]);
    expect((await run(first.id)).import.status).toBe('done');
    // The correction runs from its old preview: under the lock its first run is there with other figures.
    const late = await run(second.id);
    expect(late.import).toMatchObject({
      status: 'failed',
      error: {
        code: 'stale',
        problems: [{ code: 'duplicate', at: 'run LR2026/01 changed', blocking: true }],
      },
    });
    expect(await runsOf(adminId)).toEqual([
      { runRef: 'LR2026/01', importId: first.id },
      { runRef: 'LR2026/02', importId: first.id },
    ]);
    // Running it again asks for the new preview, which says the run changed; then it runs, skipping it as said.
    const again = await run(second.id);
    expect(again.res.statusCode, again.res.body).toBe(409);
    expect(refusal(again.res)).toMatchObject({ code: 'stale' });
    const fresh = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId: docB });
    expect(fresh).toMatchObject({ id: second.id, status: 'previewed' });
    expect(problemsOf(fresh)).toEqual(['duplicate @ run LR2026/01 changed']);
    // Said, not blocking: the owner may run it, the changed run left as it was.
    expect(fresh.preview.problems[0]?.blocking).toBe(false);
    expect((await run(second.id)).import).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 0, payrollRunsSkipped: 1, payrollRunsChanged: 1 },
    });
    expect((await runsOf(adminId)).map((r) => r.importId)).toEqual([first.id, first.id]);
    // The original sent again unchanged passes as a repeat, with nothing to say.
    const same = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-a-kopie.csv', Buffer.concat([original, Buffer.from('\n')]), adminId),
    });
    expect(problemsOf(same)).toEqual([]);
  });

  it('skips a repeat whose original was imported after its preview', async () => {
    const adminId = await administration('Payroll late repeat', '2026-01-01');
    const first = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-c.csv', original, adminId),
    });
    const copy = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-c-kopie.csv', Buffer.concat([original, Buffer.from('\n')]), adminId),
    });
    expect((await run(first.id)).import.status).toBe('done');
    expect((await run(copy.id)).import).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 0, payrollRunsSkipped: 2 },
    });
  });

  it('is said however many runs the earlier import stored', async () => {
    const adminId = await administration('Payroll kept', '2026-01-01');
    const first = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon.csv', original, adminId),
    });
    expect((await run(first.id)).import.status).toBe('done');
    // As an import past the most fingerprints it kept in its progress: none of them there.
    await t.services.sql`
      update finance_imports set progress = progress #- '{next,runHashes}' where id = ${first.id}
    `;
    const again = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-gecorrigeerd.csv', corrected, adminId),
    });
    expect(problemsOf(again)).toEqual(['duplicate @ run LR2026/01 changed']);
  });
});

describe('a payroll file with changed runs among many warnings', () => {
  /** A payroll file of one-line-pair runs: reference, period and amount (`1.000,00`). */
  const payrollFile = (runs: readonly (readonly [string, string, string])[]) =>
    Buffer.from(
      [
        'Run;Periode;Rekening;Omschrijving;Debet;Credit;Werknemer',
        ...runs.flatMap(([ref, period, amount]) => [
          `${ref};${period};4000;Brutolonen;${amount};;`,
          `${ref};${period};1610;Netto lonen;;${amount};E001`,
        ]),
        '',
      ].join('\n'),
    );
  const numbered = (prefix: string, n: number, period: string, amount: string) =>
    Array.from(
      { length: n },
      (_, i) => [`${prefix}${String(i + 1).padStart(3, '0')}`, period, amount] as const,
    );
  const said = async (importId: string) =>
    importNext((await statusOf(importId))?.progress.next).depends?.payrollSaid;
  const problemsOf = (imp: { preview: { problems: { code: string; at: string | null }[] } }) =>
    imp.preview.problems.map((p) => `${p.code} @ ${p.at}`);

  async function imported(adminId: string, name: string, bytes: Buffer) {
    const imp = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload(name, bytes, adminId),
    });
    expect((await run(imp.id)).import.status).toBe('done');
    return imp;
  }

  it('says the changed run before 200 routine warnings, and leaves only that one as it was', async () => {
    const adminId = await administration('Payroll warnings first', '2026-01-01');
    await imported(adminId, 'loon-origineel.csv', payrollFile([['LR-CHANGED', '2026-01', '1.000,00']]));
    // 200 runs from before the books' first day, each a routine warning, then the correction.
    const file = payrollFile([
      ...numbered('LR2025/', 200, '2025-06', '100,00'),
      ['LR-CHANGED', '2026-01', '1.100,00'],
    ]);
    const imp = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-veel.csv', file, adminId),
    });
    const problems = problemsOf(imp);
    expect(problems).toHaveLength(200);
    expect(problems[0]).toBe('duplicate @ run LR-CHANGED changed');
    expect(problems.filter((p) => p.startsWith('before_start'))).toHaveLength(199);
    expect(await said(imp.id)).toEqual(['LR-CHANGED']);
    expect((await run(imp.id)).import).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 200, payrollRunsSkipped: 0, payrollRunsChanged: 1, proposals: 200 },
    });
  });

  it('is refused as too large when its changed runs don’t all fit in the list', async () => {
    const adminId = await administration('Payroll many changed', '2026-01-01');
    await imported(adminId, 'loon-201.csv', payrollFile(numbered('LR', 201, '2026-01', '100,00')));
    const imp = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload(
        'loon-201-gecorrigeerd.csv',
        payrollFile(numbered('LR', 201, '2026-01', '110,00')),
        adminId,
      ),
    });
    expect(imp.preview.problems[0]).toEqual({
      code: 'too_large',
      at: 'payroll runs changed',
      blocking: true,
    });
    // What it kept names exactly the runs the list shows.
    const shown = problemsOf(imp).filter((p) => p.startsWith('duplicate'));
    expect(shown).toHaveLength(199);
    expect(await said(imp.id)).toEqual(numbered('LR', 199, '2026-01', '').map(([ref]) => ref));
    const refused = await run(imp.id);
    expect(refused.res.statusCode, refused.res.body).toBe(409);
    expect(refusal(refused.res)).toMatchObject({ code: 'import_problems' });
  });

  it('refuses a changed run its preview kept but didn’t show', async () => {
    const adminId = await administration('Payroll kept unseen', '2026-01-01');
    await imported(adminId, 'loon-a.csv', payrollFile([['LR-CHANGED', '2026-01', '1.000,00']]));
    const imp = await preview({
      administrationId: adminId,
      kind: 'payroll_csv',
      documentId: await upload('loon-b.csv', payrollFile([['LR-CHANGED', '2026-01', '1.100,00']]), adminId),
    });
    expect(await said(imp.id)).toEqual(['LR-CHANGED']);
    // As a preview an earlier release kept: the run in what it kept, its warning cut off the list.
    await t.services.sql`
      update finance_imports
      set preview = jsonb_set(preview, '{problems}', '[]'::jsonb),
          progress = jsonb_set(progress, '{next,depends}', '{"payrollChanged":["LR-CHANGED"]}'::jsonb)
      where id = ${imp.id}
    `;
    expect((await run(imp.id)).import).toMatchObject({
      status: 'failed',
      error: {
        code: 'stale',
        problems: [{ code: 'duplicate', at: 'run LR-CHANGED changed', blocking: true }],
      },
    });
  });

  /** Two references of the most a run's reference holds, alike in their first 76 characters. */
  const LONG_A = `${'LR2026/'.padEnd(76, 'X')}0001`;
  const LONG_B = `${'LR2026/'.padEnd(76, 'X')}0002`;
  /** A changed-run warning for the run that starts on `line`: named by its reference's start, the line beside it. */
  const changedOnLine = (line: number, blocking = false) => ({
    code: 'duplicate',
    at: expect.stringMatching(/^run LR2026\/X+… changed$/),
    line,
    blocking,
  });

  it('tells two long references apart, and leaves as it was only the one its preview said', async () => {
    const adminId = await administration('Payroll long references', '2026-01-01');
    await imported(adminId, 'loon-lang-a.csv', payrollFile([[LONG_A, '2026-01', '1.000,00']]));
    const documentId = await upload(
      'loon-lang-ab.csv',
      payrollFile([
        [LONG_A, '2026-01', '1.100,00'],
        [LONG_B, '2026-02', '1.100,00'],
      ]),
      adminId,
    );
    const imp = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId });
    expect(imp.preview.problems).toEqual([changedOnLine(2)]);
    expect(await said(imp.id)).toEqual([LONG_A]);
    // The look-alike's original comes in after the preview: under the lock it is named as itself, never as said.
    await imported(adminId, 'loon-lang-b.csv', payrollFile([[LONG_B, '2026-02', '1.000,00']]));
    expect((await run(imp.id)).import).toMatchObject({
      status: 'failed',
      error: {
        code: 'stale',
        problems: [changedOnLine(4, true)],
      },
    });
    const fresh = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId });
    expect(fresh.preview.problems).toEqual([changedOnLine(2), changedOnLine(4)]);
    expect(await said(imp.id)).toEqual([LONG_A, LONG_B]);
    expect((await run(imp.id)).import).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 0, payrollRunsSkipped: 0, payrollRunsChanged: 2 },
    });
  });

  it('asks for a new preview when an earlier preview said two long references in the same words', async () => {
    const adminId = await administration('Payroll earlier words', '2026-01-01');
    const runs = (amount: string) =>
      payrollFile([
        [LONG_A, '2026-01', amount],
        [LONG_B, '2026-02', amount],
      ]);
    await imported(adminId, 'loon-lang-1.csv', runs('1.000,00'));
    const documentId = await upload('loon-lang-2.csv', runs('1.100,00'), adminId);
    const imp = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId });
    // As a preview an earlier release kept: both runs in what it kept, one warning in the words they share.
    const words = `${`run ${LONG_A}`.slice(0, 80)} changed`.slice(0, 80);
    await t.services.sql`
      update finance_imports
      set preview = jsonb_set(preview, '{problems}', ${JSON.stringify([{ code: 'duplicate', at: words, blocking: false }])}::jsonb),
          progress = jsonb_set(progress, '{next,depends}', ${JSON.stringify({ payrollChanged: [LONG_A, LONG_B] })}::jsonb)
      where id = ${imp.id}
    `;
    const refused = await run(imp.id);
    expect(refused.res.statusCode, refused.res.body).toBe(409);
    expect(refusal(refused.res)).toMatchObject({ code: 'stale' });
    expect(refused.import.status).toBe('previewed');
    const fresh = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId });
    expect(fresh).toMatchObject({ id: imp.id, status: 'previewed' });
    expect(fresh.preview.problems).toEqual([changedOnLine(2), changedOnLine(4)]);
    expect((await run(imp.id)).import).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 0, payrollRunsChanged: 2 },
    });
  });

  it('counts the runs and drafts it made before a re-preview as its own, not as repeats', async () => {
    const adminId = await administration('Payroll stopped midway', '2026-01-01');
    const file = payrollFile([
      ...numbered('LR', 50, '2026-01', '100,00'),
      ['LR-LATE', '2026-02', '1.100,00'],
    ]);
    const documentId = await upload('loon-51.csv', file, adminId);
    const imp = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId });
    // The 51st run's original comes in after the preview: the first chunk makes 50 runs, the second stops on it.
    await imported(adminId, 'loon-laat.csv', payrollFile([['LR-LATE', '2026-02', '1.000,00']]));
    expect((await run(imp.id)).import).toMatchObject({ status: 'failed', error: { code: 'stale' } });
    const again = await preview({ administrationId: adminId, kind: 'payroll_csv', documentId });
    expect(again).toMatchObject({ id: imp.id, status: 'previewed' });
    expect(problemsOf(again)).toEqual(['duplicate @ run LR-LATE changed']);
    expect((await run(imp.id)).import).toMatchObject({
      status: 'done',
      summary: { payrollRuns: 50, proposals: 50, payrollRunsSkipped: 0, payrollRunsChanged: 1 },
    });
  });
});
