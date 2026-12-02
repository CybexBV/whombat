/**
 * A bank line without a reference that says what a stored line says is that line again only when its statement can't
 * have left that one out (docs/architecture/finance.md, Imports): two statements that run on keep two movements, an
 * exact re-import and an extract inside a longer statement add nothing, and what can't be told is refused in the
 * preview and again under the lock.
 * Needs Postgres: the preview reads the stored lines and statements, and each chunk decides under the box's lock against
 * the rows an earlier chunk or import committed.
 */
import { writeFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { burrows, principals } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeImportChunk, financeRunImport } from '../commands/imports';
import { runImport } from '../imports/runner';
import { financeUploadTarget } from '../uploads';
import { camtChunks, readCamt } from './camt';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const AS = { burrowId: TEST_BURROW_ID, actorId: IDS.mara };
let owner = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

async function administration(name: string): Promise<string> {
  const made = await call('POST', '/administrations', {
    name,
    legalName: `${name} Voorbeeld B.V.`,
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2026-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  const adminId = made.json().administration.id as string;
  return adminId;
}

async function bankAccount(adminId: string, iban: string) {
  const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    iban,
    name: `Rekening ${iban.slice(-4)}`,
    accountCode: '1100',
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function upload(name: string, bytes: Buffer): Promise<string> {
  const reserved = await call('POST', '/document-uploads', { name, size: bytes.length, purpose: 'import' });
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

async function preview(adminId: string, name: string, bytes: Buffer) {
  const res = await call('POST', '/imports', {
    administrationId: adminId,
    kind: 'camt053',
    documentId: await upload(name, bytes),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().import;
}

async function run(importId: string) {
  const res = await call('POST', `/imports/${importId}/run`);
  await t.services.background.settle();
  return { status: res.statusCode, import: (await call('GET', `/imports/${importId}`)).json().import };
}

async function stored(adminId: string) {
  const [row] = (await t.services.sql`
    select (select count(*)::int from finance_bank_statements where admin_id = ${adminId}) as statements,
           (select count(*)::int from finance_bank_lines where admin_id = ${adminId}) as lines
  `) as unknown as [{ statements: number; lines: number }];
  return row;
}

/** A booked line with no bank reference and no end-to-end id: only its day, amount and words. */
const plain = (amount: string, side: 'CRDT' | 'DBIT', day: string, info: string) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${side}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        <AddtlNtryInf>${info}</AddtlNtryInf>
      </Ntry>`;

/** A statement from one moment to another (`2026-01-05T12:00:00`), with its opening and closing balance. */
function statement(
  iban: string,
  id: string,
  times: [string, string],
  balances: [string, string],
  entries: string,
): Buffer {
  const balance = (code: string, amount: string) =>
    `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
  <GrpHdr><MsgId>${id}-MSG</MsgId><CreDtTm>${times[1]}</CreDtTm></GrpHdr>
  <Stmt>
    <Id>${id}</Id>
    <FrToDt><FrDtTm>${times[0]}</FrDtTm><ToDtTm>${times[1]}</ToDtTm></FrToDt>
    <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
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

/** The same statements exported again: another file (one with the same bytes is the document there already). */
const reexported = (bytes: Buffer) => Buffer.from(bytes.toString('utf8').replace('-MSG<', '-MSG-2<'));

const blocking = (imp: { preview: { problems: { blocking: boolean }[] } }) =>
  imp.preview.problems.filter((p) => p.blocking);

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
});

/** Two statements of one account for the morning and the afternoon of 5 January, each with a €10 coffee. */
function morningAndAfternoon(iban: string) {
  const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
  return {
    morning: statement(
      iban,
      'AM-1',
      ['2026-01-05T00:00:00', '2026-01-05T11:59:59'],
      ['100.00', '90.00'],
      coffee,
    ),
    afternoon: statement(
      iban,
      'PM-1',
      ['2026-01-05T12:00:00', '2026-01-05T23:59:59'],
      ['90.00', '80.00'],
      coffee,
    ),
  };
}

describe('a bank line that says what a line stored before says', () => {
  it('is a movement of its own when its statement runs on from that one, and an exact re-import adds nothing', async () => {
    const adminId = await administration('Two coffees');
    const iban = 'NL91ABNA0417164300';
    await bankAccount(adminId, iban);
    const { morning, afternoon } = morningAndAfternoon(iban);
    expect((await run((await preview(adminId, 'am.xml', morning)).id)).import.status).toBe('done');

    const second = await preview(adminId, 'pm.xml', afternoon);
    expect(second.preview.problems).toEqual([]);
    expect(second.preview.counts).toMatchObject({ bankLines: 1, bankLinesNew: 1 });
    expect(second.preview.bank).toMatchObject({ opening: 9000, closing: 8000, linesOut: 1, addsUp: true });
    expect((await run(second.id)).import).toMatchObject({
      status: 'done',
      summary: { statements: 1, bankLines: 1, bankLinesSkipped: 0 },
    });
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });

    // Each file again, and both together: nothing new, nothing refused.
    for (const [name, bytes] of [
      ['am-again.xml', reexported(morning)],
      ['pm-again.xml', reexported(afternoon)],
      ['both-again.xml', together(morning, afternoon)],
    ] as const) {
      const again = await preview(adminId, name, bytes);
      expect(blocking(again), name).toEqual([]);
      expect(again.preview.counts.bankLinesNew, name).toBe(0);
      expect((await run(again.id)).import.summary, name).toMatchObject({ statements: 0, bankLines: 0 });
    }
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });

  it('is a movement of its own in one file too, where the figures count both', async () => {
    const adminId = await administration('Two coffees in one file');
    const iban = 'NL71INGB0001234522';
    await bankAccount(adminId, iban);
    const { morning, afternoon } = morningAndAfternoon(iban);
    const imp = await preview(adminId, 'day.xml', together(morning, afternoon));
    expect(imp.preview.problems).toEqual([]);
    expect(imp.preview.counts).toMatchObject({ bankLines: 2, bankLinesNew: 2, bankLinesRepeated: 0 });
    expect(imp.preview.totals).toEqual({ debit: 0, credit: 2000, currency: 'EUR' });
    expect(imp.preview.bank).toMatchObject({ opening: 10000, closing: 8000, linesOut: 2, addsUp: true });
    // A chunk per line: the afternoon's coffee is decided under the lock after the morning's is stored.
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 1, start: false }, AS);
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });

  it('is a movement of its own in a third statement of the day, which runs on from the first through the second', async () => {
    const adminId = await administration('Three coffees');
    const iban = 'NL44INGB0001234523';
    await bankAccount(adminId, iban);
    const { morning, afternoon } = morningAndAfternoon(iban);
    const evening = statement(
      iban,
      'EV-1',
      ['2026-01-05T18:00:00', '2026-01-05T23:59:59'],
      ['80.00', '70.00'],
      plain('10.00', 'DBIT', '2026-01-05', 'Koffie'),
    );
    for (const [name, bytes] of [
      ['am.xml', morning],
      ['ev.xml', evening],
      ['pm.xml', afternoon],
    ] as const) {
      const imp = await preview(adminId, name, bytes);
      expect(imp.preview.problems, name).toEqual([]);
      expect(imp.preview.counts.bankLinesNew, name).toBe(1);
      expect((await run(imp.id)).import.status, name).toBe('done');
    }
    expect(await stored(adminId)).toEqual({ statements: 3, lines: 3 });
    const again = await preview(adminId, 'day.xml', together(morning, afternoon, evening));
    expect(again.preview.problems).toEqual([]);
    expect(again.preview.counts).toMatchObject({ bankLines: 3, bankLinesNew: 0, bankLinesRepeated: 0 });
    expect(again.preview.bank).toMatchObject({ opening: 10000, closing: 7000, linesOut: 3, addsUp: true });
  });

  it('is the line again in an extract inside a longer statement', async () => {
    const adminId = await administration('Month and extract');
    const iban = 'NL56INGB0001234501';
    await bankAccount(adminId, iban);
    const tea = plain('10.00', 'DBIT', '2026-01-07', 'Thee');
    const month = statement(
      iban,
      'JAN-1',
      ['2026-01-01T00:00:00', '2026-01-10T23:59:59'],
      ['100.00', '70.00'],
      plain('10.00', 'DBIT', '2026-01-02', 'Koffie') + tea + plain('10.00', 'DBIT', '2026-01-09', 'Lunch'),
    );
    const extract = statement(
      iban,
      'JAN-X',
      ['2026-01-06T00:00:00', '2026-01-08T23:59:59'],
      ['90.00', '80.00'],
      tea,
    );
    const both = await preview(adminId, 'month-and-extract.xml', together(month, extract));
    expect(both.preview.problems).toEqual([]);
    expect(both.preview.counts).toMatchObject({ bankLines: 4, bankLinesNew: 3, bankLinesRepeated: 1 });
    expect(both.preview.bank).toMatchObject({ opening: 10000, closing: 7000, linesOut: 3, addsUp: true });

    expect((await run((await preview(adminId, 'month.xml', month)).id)).import.status).toBe('done');
    const later = await preview(adminId, 'extract.xml', extract);
    expect(later.preview.problems).toEqual([]);
    expect(later.preview.counts).toMatchObject({ bankLines: 1, bankLinesNew: 0 });
    expect((await run(later.id)).import.summary).toMatchObject({ bankLines: 0, bankLinesSkipped: 1 });
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 3 });
  });

  it('is the line again in an export that overlaps on the day one ends and the other starts', async () => {
    const adminId = await administration('Overlapping exports');
    const iban = 'NL20INGB0001234567';
    await bankAccount(adminId, iban);
    const tenth = plain('10.00', 'DBIT', '2026-01-10', 'Koffie');
    const first = statement(
      iban,
      'EXP-1',
      ['2026-01-01T00:00:00', '2026-01-10T23:59:59'],
      ['100.00', '80.00'],
      plain('10.00', 'DBIT', '2026-01-05', 'Lunch') + tenth,
    );
    // From the start of the 10th: it opens at €90, before the coffee both exports hold.
    const second = statement(
      iban,
      'EXP-2',
      ['2026-01-10T00:00:00', '2026-01-20T23:59:59'],
      ['90.00', '70.00'],
      tenth + plain('10.00', 'DBIT', '2026-01-15', 'Taxi'),
    );
    expect((await run((await preview(adminId, 'first.xml', first)).id)).import.status).toBe('done');
    const imp = await preview(adminId, 'second.xml', second);
    expect(blocking(imp)).toEqual([]);
    expect(imp.preview.counts).toMatchObject({ bankLines: 2, bankLinesNew: 1 });
    expect((await run(imp.id)).import.summary).toMatchObject({ bankLines: 1, bankLinesSkipped: 1 });
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 3 });
  });

  it('keeps the file from running where the balances can’t tell, in the preview and under the lock', async () => {
    const adminId = await administration('Can’t tell');
    const iban = 'NL29INGB0001234502';
    await bankAccount(adminId, iban);
    // Money in and out on the 10th that adds up to nothing: the second export opens where the first closed whether it
    // starts after those two lines or before them.
    const tenth =
      plain('10.00', 'CRDT', '2026-01-10', 'Terug') + plain('10.00', 'DBIT', '2026-01-10', 'Koffie');
    const first = statement(
      iban,
      'NIL-1',
      ['2026-01-01T00:00:00', '2026-01-10T23:59:59'],
      ['100.00', '100.00'],
      tenth,
    );
    const second = statement(
      iban,
      'NIL-2',
      ['2026-01-10T00:00:00', '2026-01-20T23:59:59'],
      ['100.00', '90.00'],
      tenth + plain('10.00', 'DBIT', '2026-01-15', 'Taxi'),
    );
    expect((await run((await preview(adminId, 'nil-1.xml', first)).id)).import.status).toBe('done');
    const imp = await preview(adminId, 'nil-2.xml', second);
    expect(blocking(imp)).toEqual([
      { code: 'unclear_repeat', at: 'statement NIL-2 line 1', blocking: true },
      { code: 'unclear_repeat', at: 'statement NIL-2 line 2', blocking: true },
    ]);
    expect((await run(imp.id)).status).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });
  });

  it('is refused under the lock when the statement it runs on from came in after the chunk was cut', async () => {
    const adminId = await administration('Late morning');
    const iban = 'NL98INGB0001234521';
    await bankAccount(adminId, iban);
    const { morning, afternoon } = morningAndAfternoon(iban);
    const late = await preview(adminId, 'pm.xml', afternoon);
    expect(late.preview.problems).toEqual([]);
    // The afternoon's runner cut its chunk before the morning came in: it holds no word of how the two stand.
    await t.services.pipeline.commit(financeRunImport, { importId: late.id, start: false }, AS);
    const { file } = readCamt(afternoon);
    const [chunk] = file ? camtChunks(file, 2000) : [];
    if (!chunk) throw new Error('no chunk');
    expect((await run((await preview(adminId, 'am.xml', morning)).id)).import.status).toBe('done');
    let code = 'ok';
    try {
      await t.services.pipeline.commit(
        financeImportChunk,
        { importId: late.id, chunk: 0, total: chunk.rows, rows: chunk.rows, work: chunk.work },
        AS,
      );
    } catch (error) {
      code = (error as { extra?: { details?: { code?: string } } }).extra?.details?.code ?? 'error';
    }
    expect(code).toBe('import_problems');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 1 });
    // Run again, it reads the file and both statements anew, and the afternoon's coffee goes in.
    expect(await runImport(t.services, TEST_BURROW_ID, late.id)).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });
});
