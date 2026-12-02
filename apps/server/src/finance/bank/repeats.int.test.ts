/**
 * A bank line without a reference that says what a stored line says is that line again only when its statement can't
 * have left that one out (docs/architecture/finance.md, Imports): two statements that run on keep two movements, an
 * exact re-import and an extract inside a longer statement add nothing, and what can't be told is refused in the
 * preview and again under the lock.
 * Needs Postgres: the preview reads the stored lines and statements, and each chunk decides under the box's lock against
 * the rows an earlier chunk or import committed. The Bank tab's queue pages the stored lines by their status.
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
import { camtChunks, previewCamt, readCamt } from './camt';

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

/** The same statements with their days only: the bank's times left out. */
const daysOnly = (bytes: Buffer) =>
  Buffer.from(
    bytes
      .toString('utf8')
      .replace(/<FrDtTm>(\d{4}-\d{2}-\d{2})T[^<]*<\/FrDtTm>/g, '<FrDt>$1</FrDt>')
      .replace(/<ToDtTm>(\d{4}-\d{2}-\d{2})T[^<]*<\/ToDtTm>/g, '<ToDt>$1</ToDt>'),
  );

/** The account's statements as the Bank card reads them: refs in the order given, and whether the last is told. */
async function statementsShown(adminId: string) {
  const res = await call('GET', `/bank/statements?administrationId=${adminId}`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().statements as { statementRef: string; orderUnknown?: boolean }[]).map((s) => ({
    ref: s.statementRef,
    unknown: s.orderUnknown ?? false,
  }));
}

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
      'PM1',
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
    for (const [name, iban, shape] of [
      ['Three coffees', 'NL44INGB0001234523', (b: Buffer) => b],
      ['Three coffees, days only', 'NL27INGB0001234538', daysOnly],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
      const part = (id: string, hours: [string, string], balances: [string, string]) =>
        shape(statement(iban, id, [`2026-01-05T${hours[0]}`, `2026-01-05T${hours[1]}`], balances, coffee));
      const morning = part('AM-1', ['00:00:00', '11:59:59'], ['100.00', '90.00']);
      const afternoon = part('PM1', ['12:00:00', '17:59:59'], ['90.00', '80.00']);
      const evening = part('EV-1', ['18:00:00', '23:59:59'], ['80.00', '70.00']);
      for (const [file, bytes] of [
        ['am.xml', morning],
        ['ev.xml', evening],
        ['pm.xml', afternoon],
      ] as const) {
        const imp = await preview(adminId, file, bytes);
        // By the bank's times the morning ends before the evening starts: the afternoon's €10 is missing between them.
        expect(imp.preview.problems, `${name} ${file}`).toEqual(
          file === 'ev.xml' && shape !== daysOnly
            ? [{ code: 'balance_mismatch', at: 'statement EV-1 opening', blocking: false }]
            : [],
        );
        expect(imp.preview.counts.bankLinesNew, `${name} ${file}`).toBe(1);
        expect((await run(imp.id)).import.status, `${name} ${file}`).toBe('done');
      }
      expect(await stored(adminId), name).toEqual({ statements: 3, lines: 3 });
      const again = await preview(adminId, 'day.xml', together(morning, afternoon, evening));
      expect(again.preview.problems, name).toEqual([]);
      expect(again.preview.counts, name).toMatchObject({
        bankLines: 3,
        bankLinesNew: 0,
        bankLinesRepeated: 0,
      });
      expect(again.preview.bank, name).toMatchObject({
        opening: 10000,
        closing: 7000,
        linesOut: 3,
        addsUp: true,
      });
    }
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
      'EXPA',
      ['2026-01-01T00:00:00', '2026-01-10T23:59:59'],
      ['100.00', '80.00'],
      plain('10.00', 'DBIT', '2026-01-05', 'Lunch') + tenth,
    );
    // From the start of the 10th: it opens at €90, before the coffee both exports hold.
    const second = statement(
      iban,
      'EXPB',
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

  it('keeps every line each export held: a third export of the day from the same start adds only what is new', async () => {
    for (const [name, iban, shape] of [
      ['Growing exports', 'NL22INGB0001234531', (b: Buffer) => b],
      ['Growing exports, days only', 'NL92INGB0001234532', daysOnly],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
      const lunch = plain('20.00', 'DBIT', '2026-01-05', 'Lunch');
      const taxi = plain('5.00', 'DBIT', '2026-01-05', 'Taxi');
      const upTo = (id: string, until: string, closing: string, entries: string) =>
        shape(
          statement(iban, id, ['2026-01-05T00:00:00', `2026-01-05T${until}`], ['100.00', closing], entries),
        );
      const exports = [
        upTo('GROW-A', '09:00:00', '90.00', coffee),
        upTo('GROW-B', '13:00:00', '70.00', coffee + lunch),
        upTo('GROW-C', '18:00:00', '65.00', coffee + lunch + taxi),
      ];
      for (const [i, bytes] of exports.entries()) {
        const imp = await preview(adminId, `grow-${i}.xml`, bytes);
        expect(imp.preview.problems, `${name} ${i}`).toEqual([]);
        expect(imp.preview.counts.bankLinesNew, `${name} ${i}`).toBe(1);
        expect((await run(imp.id)).import.summary, `${name} ${i}`).toMatchObject({ bankLines: 1 });
      }
      expect(await stored(adminId), name).toEqual({ statements: 3, lines: 3 });
      // The Bank card: the bank's times say the last export ends last; without them, which does can't be told.
      const shown = await statementsShown(adminId);
      if (shape === daysOnly)
        expect(
          shown.every((s) => s.unknown),
          name,
        ).toBe(true);
      else expect(shown[0], name).toEqual({ ref: 'GROW-C', unknown: false });
    }
  });

  it('can’t tell where a smaller set of the lines both hold makes the money too, and stores nothing', async () => {
    const adminId = await administration('Fee and refunds');
    const iban = 'NL65INGB0001234533';
    await bankAccount(adminId, iban);
    // A €10 fee both exports hold, and on each side of it a €5 debit and its refund that read alike.
    const fee = plain('10.00', 'DBIT', '2026-01-05', 'Kosten');
    const pair =
      plain('5.00', 'DBIT', '2026-01-05', 'Parkeren') + plain('5.00', 'CRDT', '2026-01-05', 'Parkeren terug');
    const first = statement(
      iban,
      'FEE-A',
      ['2026-01-05T00:00:00', '2026-01-05T12:00:00'],
      ['100.00', '90.00'],
      pair + fee,
    );
    const second = statement(
      iban,
      'FEE-B',
      ['2026-01-05T10:00:00', '2026-01-05T23:59:59'],
      ['100.00', '90.00'],
      fee + pair,
    );
    expect((await run((await preview(adminId, 'fee-a.xml', first)).id)).import.status).toBe('done');
    const imp = await preview(adminId, 'fee-b.xml', second);
    expect(blocking(imp).map((p) => (p as unknown as { code: string }).code)).toEqual([
      'unclear_repeat',
      'unclear_repeat',
      'unclear_repeat',
    ]);
    expect((await run(imp.id)).status).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 3 });
  });

  it('is refused under the lock when a statement came in between the one it matched and it', async () => {
    const adminId = await administration('Top-up between');
    const iban = 'NL38INGB0001234534';
    await bankAccount(adminId, iban);
    const day = (id: string, balances: [string, string], entries: string) =>
      daysOnly(statement(iban, id, ['2026-01-05T00:00:00', '2026-01-05T23:59:59'], balances, entries));
    const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
    expect(
      (await run((await preview(adminId, 'am.xml', day('TOP-AM', ['100.00', '90.00'], coffee))).id)).import
        .status,
    ).toBe('done');
    // A second €100 → €90 coffee statement: alone beside the morning, it reads as the morning again.
    const evening = day('TOP-PM', ['100.00', '90.00'], coffee);
    const late = await preview(adminId, 'pm.xml', evening);
    expect(late.preview.problems).toEqual([]);
    expect(late.preview.counts.bankLinesNew).toBe(0);
    await t.services.pipeline.commit(financeRunImport, { importId: late.id, start: false }, AS);
    const decided = await previewCamt(t.services.db, TEST_BURROW_ID, adminId, late.documentId, evening);
    const { file } = readCamt(evening);
    const [chunk] = file ? camtChunks(file, 2000, decided.decided) : [];
    if (!chunk) throw new Error('no chunk');
    // The €10 top-up from €90 to €100 comes in before the chunk is written: the two coffees may be two now.
    const topUp = day('TOP-UP', ['90.00', '100.00'], plain('10.00', 'CRDT', '2026-01-05', 'Opwaardering'));
    expect((await run((await preview(adminId, 'top-up.xml', topUp)).id)).import.status).toBe('done');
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
    // Run again, it reads everything anew and can't tell either.
    expect(await runImport(t.services, TEST_BURROW_ID, late.id)).toBe('failed');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });

  it('opens and closes a file at the statements the bank’s times or balances put first and last', async () => {
    for (const [name, iban, shape] of [
      ['Afternoon first', 'NL11INGB0001234535', (b: Buffer) => b],
      ['Afternoon first, days only', 'NL81INGB0001234536', daysOnly],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const { morning, afternoon } = morningAndAfternoon(iban);
      const imp = await preview(adminId, 'day.xml', shape(together(afternoon, morning)));
      expect(imp.preview.problems, name).toEqual([]);
      expect(imp.preview.bank, name).toMatchObject({
        opening: 10000,
        closing: 8000,
        linesOut: 2,
        addsUp: true,
      });
      expect((await run(imp.id)).import.summary, name).toMatchObject({ statements: 2, bankLines: 2 });
      expect((await statementsShown(adminId))[0], name).toEqual({ ref: 'PM1', unknown: false });
    }
  });

  it('says so when statements of one day can’t be ordered, and nothing adds up', async () => {
    const adminId = await administration('Unordered day');
    const iban = 'NL54INGB0001234537';
    await bankAccount(adminId, iban);
    const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
    const lunch = plain('20.00', 'DBIT', '2026-01-05', 'Lunch');
    const upTo = (id: string, closing: string, entries: string) =>
      daysOnly(
        statement(iban, id, ['2026-01-05T00:00:00', '2026-01-05T23:59:59'], ['100.00', closing], entries),
      );
    const imp = await preview(
      adminId,
      'both.xml',
      together(upTo('UN-B', '70.00', coffee + lunch), upTo('UN-A', '90.00', coffee)),
    );
    expect(imp.preview.bank).toMatchObject({ unordered: true, addsUp: false, opening: 0, closing: 0 });
  });
});

describe('the bank lines still to book', () => {
  it('pages only the lines not booked, with true counts and their drafts, behind any number of booked ones', async () => {
    const adminId = await administration('Bank queue');
    const iban = 'NL97INGB0001234539';
    await bankAccount(adminId, iban);
    const newer = Array.from({ length: 200 }, (_, i) =>
      plain('1.00', 'CRDT', '2026-01-20', `Betaling ${i}`),
    ).join('');
    const january = statement(
      iban,
      'QUEUE-1',
      ['2026-01-01T00:00:00', '2026-01-31T23:59:59'],
      ['0.00', '201.00'],
      plain('1.00', 'CRDT', '2026-01-02', 'Oudste betaling') + newer,
    );
    expect((await run((await preview(adminId, 'queue.xml', january)).id)).import.status).toBe('done');
    await t.services.sql`
      update finance_bank_lines set status = 'booked' where admin_id = ${adminId} and booking_date = '2026-01-20'
    `;
    const page = async (query: string) => {
      const res = await call('GET', `/bank/lines?administrationId=${adminId}&${query}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    // The newest 200 of every status are all booked: the old line waits behind them.
    expect(
      (await page('limit=200')).lines.some((l: { bookingDate: string }) => l.bookingDate === '2026-01-02'),
    ).toBe(false);
    const open = await page('open=true&limit=200');
    expect(open.lines.map((l: { bookingDate: string }) => l.bookingDate)).toEqual(['2026-01-02']);
    expect(open.waiting).toEqual([{ bankAccountId: open.lines[0].bankAccountId, count: 1 }]);
    expect(open.nextCursor).toBeNull();

    // Its draft comes with the page, whatever other drafts there are.
    const made = await call('POST', `/bank/lines/${open.lines[0].id}/act`, { action: 'propose' });
    expect(made.statusCode, made.body).toBe(200);
    const drafted = await page('open=true&limit=200');
    expect(drafted.proposals.map((p: { id: string }) => p.id)).toEqual([made.json().proposal.id]);

    // More waiting than a page: the next page holds the rest, and the count is all of them.
    await t.services
      .sql`update finance_bank_lines set status = 'new' where admin_id = ${adminId} and status = 'booked'`;
    const first = await page('open=true&limit=200');
    expect(first.lines).toHaveLength(200);
    expect(first.waiting[0].count).toBe(201);
    const second = await page(`open=true&limit=200&cursor=${first.nextCursor}`);
    expect(second.lines.map((l: { bookingDate: string }) => l.bookingDate)).toEqual(['2026-01-02']);
  });
});

/** A booked line with the bank's own reference, the payer's end-to-end id, or both. */
const referenced = (
  amount: string,
  side: 'CRDT' | 'DBIT',
  day: string,
  info: string,
  refs: { bank?: string; payer?: string },
) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${side}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        ${refs.bank ? `<AcctSvcrRef>${refs.bank}</AcctSvcrRef>` : ''}
        <NtryDtls><TxDtls>${refs.payer ? `<Refs><EndToEndId>${refs.payer}</EndToEndId></Refs>` : ''}
          <RmtInf><Ustrd>${info}</Ustrd></RmtInf></TxDtls></NtryDtls>
      </Ntry>`;

/** The statement without the bank's id: the importer makes its reference from what it says. */
const withoutId = (bytes: Buffer, id: string) =>
  Buffer.from(bytes.toString('utf8').replace(`<Id>${id}</Id>`, ''));

/** The statement with its times on its opening and closing balance instead of in `FrToDt`. */
const timesOnBalances = (bytes: Buffer) => {
  const xml = bytes.toString('utf8');
  const [, from, to] = /<FrToDt><FrDtTm>([^<]*)<\/FrDtTm><ToDtTm>([^<]*)<\/ToDtTm><\/FrToDt>/.exec(xml) ?? [];
  return Buffer.from(
    xml
      .replace(/<FrToDt>.*?<\/FrToDt>/, '')
      .replace(
        '<CdtDbtInd>CRDT</CdtDbtInd></Bal>',
        `<CdtDbtInd>CRDT</CdtDbtInd><Dt><DtTm>${from}</DtTm></Dt></Bal>`,
      )
      .replace(
        /(<Cd>CLBD<\/Cd><\/CdOrPrtry><\/Tp><Amt Ccy="EUR">[^<]*<\/Amt><CdtDbtInd>CRDT<\/CdtDbtInd>)<\/Bal>/,
        `$1<Dt><DtTm>${to}</DtTm></Dt></Bal>`,
      ),
  );
};

/** Commits a chunk by hand, as a runner that cut it earlier would; the refusal's code, or `ok`. */
async function commitChunk(importId: string, index: number, chunk: { rows: number; work: unknown }) {
  try {
    await t.services.pipeline.commit(
      financeImportChunk,
      { importId, chunk: index, total: chunk.rows, rows: chunk.rows, work: chunk.work as never },
      AS,
    );
    return 'ok';
  } catch (error) {
    return (error as { extra?: { details?: { code?: string } } }).extra?.details?.code ?? 'error';
  }
}

const DAY5: [string, string] = ['2026-01-05T00:00:00', '2026-01-05T23:59:59'];
const AM: [string, string] = ['2026-01-05T00:00:00', '2026-01-05T11:59:59'];
const PM: [string, string] = ['2026-01-05T12:00:00', '2026-01-05T23:59:59'];

describe('a bank line with the bank’s own reference', () => {
  it('is the movement that reference names, whatever words a re-export adds', async () => {
    const adminId = await administration('Re-exported reference');
    const iban = 'NL51RABO0123456760';
    await bankAccount(adminId, iban);
    const rent = (info: string, payer?: string) =>
      referenced('10.00', 'DBIT', '2026-01-05', info, { bank: 'BANK-77', ...(payer ? { payer } : {}) });
    const first = statement(iban, 'REF-1', DAY5, ['100.00', '90.00'], rent('Huur'));
    expect((await run((await preview(adminId, 'ref-1.xml', first)).id)).import.status).toBe('done');
    // Another statement id, the payer's id and a longer text: the same movement.
    const again = statement(
      iban,
      'REF-2',
      DAY5,
      ['100.00', '90.00'],
      rent('Huur januari, kenmerk 42', 'E2E-9'),
    );
    const imp = await preview(adminId, 'ref-2.xml', again);
    expect(imp.preview.problems).toEqual([]);
    expect(imp.preview.counts).toMatchObject({ bankLines: 1, bankLinesNew: 0 });
    expect((await run(imp.id)).import.summary).toMatchObject({ bankLines: 0, bankLinesSkipped: 1 });
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 1 });
  });

  it('is refused under another day or amount, stored before, in the same file, or under the lock', async () => {
    const adminId = await administration('Reference with other figures');
    const iban = 'NL24RABO0123456761';
    await bankAccount(adminId, iban);
    const day = (id: string, date: string, amount: string, ref: string) =>
      statement(
        iban,
        id,
        [`${date}T00:00:00`, `${date}T23:59:59`],
        ['100.00', (100 - Number(amount)).toFixed(2)],
        referenced(amount, 'DBIT', date, 'Huur', { bank: ref }),
      );
    expect(
      (await run((await preview(adminId, 'c-1.xml', day('C-1', '2026-01-05', '10.00', 'BANK-1'))).id)).import
        .status,
    ).toBe('done');
    const other = await preview(adminId, 'c-2.xml', day('C-2', '2026-01-06', '12.00', 'BANK-1'));
    expect(blocking(other)).toEqual([{ code: 'duplicate', at: 'statement C-2 line 1', blocking: true }]);
    const inFile = await preview(
      adminId,
      'c-3.xml',
      together(day('C-3', '2026-01-07', '10.00', 'BANK-3'), day('C-4', '2026-01-08', '15.00', 'BANK-3')),
    );
    expect(blocking(inFile)).toEqual([{ code: 'duplicate', at: 'statement C-4 line 1', blocking: true }]);

    // Cut before a file with the same reference on another day came in: refused when its chunk is stored.
    const late = day('C-5', '2026-01-09', '10.00', 'BANK-5');
    const imp = await preview(adminId, 'c-5.xml', late);
    expect(blocking(imp)).toEqual([]);
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, start: false }, AS);
    const decided = await previewCamt(t.services.db, TEST_BURROW_ID, adminId, imp.documentId, late);
    const { file } = readCamt(late);
    const [chunk] = file ? camtChunks(file, 2000, decided.decided) : [];
    if (!chunk) throw new Error('no chunk');
    expect(
      (await run((await preview(adminId, 'c-6.xml', day('C-6', '2026-01-12', '20.00', 'BANK-5'))).id)).import
        .status,
    ).toBe('done');
    expect(await commitChunk(imp.id, 0, chunk)).toBe('import_problems');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });
});

describe('two statements of one day told apart by their times', () => {
  it('keeps two movements the payer gave one end-to-end id', async () => {
    const adminId = await administration('One payer id, twice');
    const iban = 'NL94RABO0123456762';
    await bankAccount(adminId, iban);
    const fee = referenced('10.00', 'DBIT', '2026-01-05', 'Contributie', { payer: 'LID-2026' });
    // The balances alone would take the afternoon for the morning again: both open at €100 and close at €90.
    const morning = statement(iban, 'PAY-AM', AM, ['100.00', '90.00'], fee);
    const afternoon = statement(iban, 'PAY-PM', PM, ['100.00', '90.00'], fee);
    const both = await preview(adminId, 'both.xml', together(morning, afternoon));
    expect(both.preview.counts).toMatchObject({ bankLines: 2, bankLinesNew: 2, bankLinesRepeated: 0 });
    expect((await run((await preview(adminId, 'am.xml', morning)).id)).import.status).toBe('done');
    const second = await preview(adminId, 'pm.xml', afternoon);
    // The morning, before it by the bank's times, closed at €90: a gap is said, nothing is refused.
    expect(second.preview.problems).toEqual([
      { code: 'balance_mismatch', at: 'statement PAY-PM opening', blocking: false },
    ]);
    expect(second.preview.counts.bankLinesNew).toBe(1);
    expect((await run(second.id)).import.summary).toMatchObject({ bankLines: 1 });
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });

  it('keeps two exports without the bank’s ids apart, and an exact re-export adds nothing', async () => {
    // A €10 debit and its refund in the same words, morning and afternoon, each €100 to €100.
    const pair =
      plain('10.00', 'DBIT', '2026-01-05', 'Parkeren') + plain('10.00', 'CRDT', '2026-01-05', 'Parkeren');
    for (const [name, iban, oneFile] of [
      ['No ids, one file', 'NL67RABO0123456763', true],
      ['No ids, two files', 'NL40RABO0123456764', false],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const morning = withoutId(statement(iban, 'NOID-AM', AM, ['100.00', '100.00'], pair), 'NOID-AM');
      const afternoon = withoutId(statement(iban, 'NOID-PM', PM, ['100.00', '100.00'], pair), 'NOID-PM');
      if (oneFile) {
        const imp = await preview(adminId, 'day.xml', together(morning, afternoon));
        expect(imp.preview.problems, name).toEqual([]);
        expect(imp.preview.counts, name).toMatchObject({
          statements: 2,
          bankLinesNew: 4,
          bankLinesRepeated: 0,
        });
        expect((await run(imp.id)).import.status, name).toBe('done');
      } else
        for (const [file, bytes] of [
          ['am.xml', morning],
          ['pm.xml', afternoon],
        ] as const) {
          const imp = await preview(adminId, file, bytes);
          expect(imp.preview.problems, `${name} ${file}`).toEqual([]);
          expect(imp.preview.counts.bankLinesNew, `${name} ${file}`).toBe(2);
          expect((await run(imp.id)).import.status, `${name} ${file}`).toBe('done');
        }
      expect(await stored(adminId), name).toEqual({ statements: 2, lines: 4 });
      const again = await preview(adminId, 'again.xml', reexported(morning));
      expect(blocking(again), name).toEqual([]);
      expect(again.preview.counts.bankLinesNew, name).toBe(0);
    }
  });

  it('reads the times on the balances, and two exports told apart by them stay two', async () => {
    const adminId = await administration('Times on balances');
    const iban = 'NL13RABO0123456765';
    await bankAccount(adminId, iban);
    const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
    const morning = timesOnBalances(statement(iban, 'BAL-AM', AM, ['100.00', '90.00'], coffee));
    const afternoon = timesOnBalances(statement(iban, 'BAL-PM', PM, ['100.00', '90.00'], coffee));
    expect((await run((await preview(adminId, 'am.xml', morning)).id)).import.status).toBe('done');
    const second = await preview(adminId, 'pm.xml', afternoon);
    expect(blocking(second)).toEqual([]);
    expect(second.preview.counts.bankLinesNew).toBe(1);
    expect((await run(second.id)).import.status).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
    const times = (await t.services.sql`
      select statement_ref as ref, from_at is not null and to_at is not null as timed
      from finance_bank_statements where admin_id = ${adminId} order by statement_ref
    `) as unknown as { ref: string; timed: boolean }[];
    expect(times).toEqual([
      { ref: 'BAL-AM', timed: true },
      { ref: 'BAL-PM', timed: true },
    ]);
  });

  it('refuses a reused bank id whose times differ from the statement stored under it', async () => {
    const adminId = await administration('Reused statement id');
    const iban = 'NL83RABO0123456766';
    await bankAccount(adminId, iban);
    const coffee = plain('10.00', 'DBIT', '2026-01-05', 'Koffie');
    expect(
      (
        await run(
          (
            await preview(adminId, 'am.xml', statement(iban, 'SAME', AM, ['100.00', '90.00'], coffee))
          ).id,
        )
      ).import.status,
    ).toBe('done');
    const imp = await preview(adminId, 'pm.xml', statement(iban, 'SAME', PM, ['100.00', '90.00'], coffee));
    expect(blocking(imp)).toEqual([{ code: 'duplicate', at: 'statement SAME', blocking: true }]);
  });
});

describe('the statement before a file', () => {
  it('is the day’s last statement by times or balances, whichever came in first', async () => {
    for (const [name, iban, shape] of [
      ['Before by times', 'NL56RABO0123456767', (b: Buffer) => b],
      ['Before by balances', 'NL29RABO0123456768', daysOnly],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const { morning, afternoon } = morningAndAfternoon(iban);
      // The afternoon came in first: the morning is the newest stored, but the afternoon ends the day.
      for (const [file, bytes] of [
        ['pm.xml', shape(afternoon)],
        ['am.xml', shape(morning)],
      ] as const)
        expect((await run((await preview(adminId, file, bytes)).id)).import.status, `${name} ${file}`).toBe(
          'done',
        );
      const next = shape(
        statement(
          iban,
          'NEXT',
          ['2026-01-06T00:00:00', '2026-01-06T23:59:59'],
          ['80.00', '70.00'],
          plain('10.00', 'DBIT', '2026-01-06', 'Koffie'),
        ),
      );
      const imp = await preview(adminId, 'next.xml', next);
      expect(imp.preview.problems, name).toEqual([]);
      expect(imp.preview.bank, name).toMatchObject({ followsOn: true });
      expect(imp.preview.bank?.beforeUnknown, name).toBeUndefined();
    }
  });

  it('says it can’t be told when the day’s statements close elsewhere in no known order, and says no gap', async () => {
    const adminId = await administration('Before unknown');
    const iban = 'NL02RABO0123456769';
    await bankAccount(adminId, iban);
    const day = (id: string, closing: string, entries: string) =>
      daysOnly(statement(iban, id, DAY5, ['100.00', closing], entries));
    for (const [file, bytes] of [
      ['a.xml', day('UNB-A', '90.00', plain('10.00', 'DBIT', '2026-01-05', 'Koffie'))],
      ['b.xml', day('UNB-B', '70.00', plain('30.00', 'DBIT', '2026-01-05', 'Lunch'))],
    ] as const)
      expect((await run((await preview(adminId, file, bytes)).id)).import.status, file).toBe('done');
    const next = daysOnly(
      statement(
        iban,
        'UNB-NEXT',
        ['2026-01-06T00:00:00', '2026-01-06T23:59:59'],
        ['90.00', '80.00'],
        plain('10.00', 'DBIT', '2026-01-06', 'Koffie'),
      ),
    );
    const imp = await preview(adminId, 'next.xml', next);
    expect(imp.preview.problems).toEqual([]);
    expect(imp.preview.bank).toMatchObject({ followsOn: null, beforeUnknown: true });
  });
});

describe('a statement file whose run an earlier release started', () => {
  it('goes on in the order that release cut its chunks in', async () => {
    const adminId = await administration('Run before the times');
    const iban = 'NL72RABO0123456770';
    await bankAccount(adminId, iban);
    const { morning, afternoon } = morningAndAfternoon(iban);
    // The afternoon first in the file: by days only it was cut first; by times the morning comes first.
    const bytes = together(afternoon, morning);
    const imp = await preview(adminId, 'day.xml', bytes);
    expect(imp.preview.problems).toEqual([]);
    // A preview made before the order was kept says none.
    await t.services.sql`
      update finance_imports
      set progress = jsonb_set(progress, '{next,depends}', (progress #> '{next,depends}') - 'statementOrder')
      where id = ${imp.id}
    `;
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, chunkRows: 1, start: false }, AS);
    // That release committed its first chunk and stopped: by days only, the afternoon's head and line, then the
    // morning's head. Made here from the chunks cut by times (morning first), as that release had them.
    const decided = await previewCamt(t.services.db, TEST_BURROW_ID, adminId, imp.documentId, bytes);
    const { file } = readCamt(bytes);
    type Bank = { statements: object[]; lines: object[] };
    const timed = file ? camtChunks(file, 1, decided.decided).map((c) => c.work as unknown as Bank) : [];
    const [amHead, pmHead] = timed[0]?.statements ?? [];
    const pmLine = timed[1]?.lines[0];
    if (!amHead || !pmHead || !pmLine) throw new Error('no chunk');
    const first = {
      rows: 1,
      work: { type: 'bank', statements: [pmHead, amHead], lines: [{ ...pmLine, statement: 0 }] },
    };
    expect(await commitChunk(imp.id, 0, first)).toBe('ok');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 1 });
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    expect(await stored(adminId)).toEqual({ statements: 2, lines: 2 });
  });
});

/** A chunk cut and decided as the runner would before something else came in. */
async function chunkOf(adminId: string, documentId: string, bytes: Buffer, size = 2000) {
  const decided = await previewCamt(t.services.db, TEST_BURROW_ID, adminId, documentId, bytes);
  const { file } = readCamt(bytes);
  const [chunk] = file ? camtChunks(file, size, decided.decided) : [];
  if (!chunk) throw new Error('no chunk');
  return chunk;
}

const codes = (imp: { preview: { problems: { code: string; at: string | null; blocking: boolean }[] } }) =>
  imp.preview.problems.filter((p) => p.blocking).map((p) => `${p.code} ${p.at}`);

describe('a re-export that says its lines in other words', () => {
  // A €10 debit and its refund, without the bank's reference, and the same two exported again with longer words.
  const pair =
    plain('10.00', 'DBIT', '2026-01-05', 'Parkeren') + plain('10.00', 'CRDT', '2026-01-05', 'Parkeren terug');
  const longer =
    plain('10.00', 'DBIT', '2026-01-05', 'Parkeren Voorbeeldstraat, ticket 42') +
    plain('10.00', 'CRDT', '2026-01-05', 'Parkeren terug, ticket 42');
  const unclear = ['unclear_repeat statement REX-2 line 1', 'unclear_repeat statement REX-2 line 2'];

  it('keeps the file from running, in one file and across files, timed or with days only', async () => {
    for (const [name, ibans, shape] of [
      ['Re-export, timed', ['NL64ABNA0417164301', 'NL37ABNA0417164302'], (b: Buffer) => b],
      ['Re-export, days only', ['NL10ABNA0417164303', 'NL80ABNA0417164304'], daysOnly],
    ] as const) {
      const [oneIban, twoIban] = ibans;
      const one = await administration(`${name}, one file`);
      await bankAccount(one, oneIban);
      const same = (iban: string, id: string, entries: string) =>
        shape(statement(iban, id, DAY5, ['100.00', '100.00'], entries));
      const both = await preview(
        one,
        'both.xml',
        together(same(oneIban, 'REX-1', pair), same(oneIban, 'REX-2', longer)),
      );
      expect(codes(both), name).toEqual(unclear);
      expect(both.preview.bank?.addsUp, name).toBe(false);

      const two = await administration(`${name}, two files`);
      await bankAccount(two, twoIban);
      expect(
        (await run((await preview(two, 'rex-1.xml', same(twoIban, 'REX-1', pair))).id)).import.status,
        name,
      ).toBe('done');
      const again = await preview(two, 'rex-2.xml', same(twoIban, 'REX-2', longer));
      expect(codes(again), name).toEqual(unclear);
      expect(again.preview.bank?.addsUp, name).toBe(false);
      expect((await run(again.id)).status, name).toBe(409);
      expect(await stored(two), name).toEqual({ statements: 1, lines: 2 });
    }
  });

  it('is refused under the lock when the first export came in after the chunk was cut', async () => {
    const adminId = await administration('Re-export under the lock');
    const iban = 'NL53ABNA0417164305';
    await bankAccount(adminId, iban);
    const again = statement(iban, 'REX-2', DAY5, ['100.00', '100.00'], longer);
    const late = await preview(adminId, 'rex-2.xml', again);
    expect(late.preview.problems).toEqual([]);
    await t.services.pipeline.commit(financeRunImport, { importId: late.id, start: false }, AS);
    const chunk = await chunkOf(adminId, late.documentId, again);
    const first = statement(iban, 'REX-1', DAY5, ['100.00', '100.00'], pair);
    expect((await run((await preview(adminId, 'rex-1.xml', first)).id)).import.status).toBe('done');
    expect(await commitChunk(late.id, 0, chunk)).toBe('import_problems');
    // Run again, it reads both anew and can't tell.
    expect(await runImport(t.services, TEST_BURROW_ID, late.id)).toBe('failed');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });
  });

  it('keeps a line in other words a movement of its own where the two statements can’t share it', async () => {
    for (const [name, iban, shape] of [
      ['Other words apart, timed', 'NL26ABNA0417164306', (b: Buffer) => b],
      ['Other words apart, days only', 'NL96ABNA0417164307', daysOnly],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const morning = statement(
        iban,
        'OW-AM',
        AM,
        ['100.00', '90.00'],
        plain('10.00', 'DBIT', '2026-01-05', 'Koffie'),
      );
      const afternoon = statement(
        iban,
        'OW-PM',
        PM,
        ['90.00', '80.00'],
        plain('10.00', 'DBIT', '2026-01-05', 'Koffie bij de bakker'),
      );
      expect((await run((await preview(adminId, 'am.xml', shape(morning))).id)).import.status, name).toBe(
        'done',
      );
      const imp = await preview(adminId, 'pm.xml', shape(afternoon));
      expect(imp.preview.problems, name).toEqual([]);
      expect(imp.preview.counts.bankLinesNew, name).toBe(1);
    }
  });
});

/** The times of a business's stored statements, as hours of the day in UTC (null where none is stored). */
const timesOf = async (adminId: string) =>
  (await t.services.sql`
    select to_char(from_at at time zone 'UTC', 'HH24:MI:SS') as "from",
           to_char(to_at at time zone 'UTC', 'HH24:MI:SS') as "to"
    from finance_bank_statements where admin_id = ${adminId} order by statement_ref
  `) as unknown as { from: string | null; to: string | null }[];

describe('copies of one statement in a file', () => {
  const pair =
    plain('10.00', 'DBIT', '2026-01-05', 'Parkeren') + plain('10.00', 'CRDT', '2026-01-05', 'Parkeren terug');

  it('refuses copies whose times differ, also beside a copy that gives only days', async () => {
    const adminId = await administration('Copies with other times');
    const iban = 'NL69ABNA0417164308';
    await bankAccount(adminId, iban);
    const at = (times: [string, string]) => statement(iban, 'COPY', times, ['100.00', '100.00'], pair);
    // The copy with days only sorts first; the morning and the afternoon are each compared with all that is known.
    const imp = await preview(adminId, 'copies.xml', together(at(AM), daysOnly(at(DAY5)), at(PM)));
    expect(codes(imp)).toEqual(['duplicate statement COPY']);
    expect((await run(imp.id)).status).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 0, lines: 0 });

    // A copy with days only and one with the hours are one statement, stored once with those hours.
    const fine = await preview(adminId, 'fine.xml', together(at(AM), daysOnly(at(DAY5))));
    expect(blocking(fine)).toEqual([]);
    expect(fine.preview.counts).toMatchObject({ statements: 2, bankLinesNew: 2, bankLinesRepeated: 2 });
    expect((await run(fine.id)).import.summary).toMatchObject({ statements: 1, bankLines: 2 });
    const [row] = (await t.services.sql`
      select from_at is not null and to_at is not null as timed from finance_bank_statements where admin_id = ${adminId}
    `) as unknown as { timed: boolean }[];
    expect(row?.timed).toBe(true);
  });

  it('weighs every time the file gives against the statement stored under the id, and fills each end it lacks', async () => {
    const adminId = await administration('Copies against a stored one');
    const iban = 'NL42ABNA0417164309';
    await bankAccount(adminId, iban);
    const at = (times: [string, string]) => statement(iban, 'HIDE', times, ['100.00', '100.00'], pair);
    expect((await run((await preview(adminId, 'day.xml', daysOnly(at(DAY5)))).id)).import.status).toBe(
      'done',
    );
    // The days-only copy first in the file and the morning's hours behind it: the stored statement gets those hours.
    const morning = await preview(adminId, 'morning.xml', together(daysOnly(at(DAY5)), at(AM)));
    expect(blocking(morning)).toEqual([]);
    expect((await run(morning.id)).import.status).toBe('done');
    expect(await timesOf(adminId)).toEqual([{ from: '00:00:00', to: '11:59:59' }]);
    // The afternoon's copy under the same id is another statement now.
    const afternoon = await preview(adminId, 'afternoon.xml', together(daysOnly(at(DAY5)), at(PM)));
    expect(codes(afternoon)).toEqual(['duplicate statement HIDE']);

    // Stored with its start only, a copy that gives its end fills that end.
    const other = await administration('One end stored');
    const otherIban = 'NL15ABNA0417164310';
    await bankAccount(other, otherIban);
    const startOnly = Buffer.from(
      statement(otherIban, 'HALF', AM, ['100.00', '100.00'], pair)
        .toString('utf8')
        .replace(/<ToDtTm>[^<]*<\/ToDtTm>/, ''),
    );
    expect((await run((await preview(other, 'half.xml', startOnly)).id)).import.status).toBe('done');
    const whole = await preview(
      other,
      'whole.xml',
      statement(otherIban, 'HALF', AM, ['100.00', '100.00'], pair),
    );
    expect(blocking(whole)).toEqual([]);
    expect((await run(whole.id)).import.status).toBe('done');
    expect(await timesOf(other)).toEqual([{ from: '00:00:00', to: '11:59:59' }]);
  });
});

describe('the statement before one of the same day', () => {
  const yesterday = (iban: string) =>
    statement(iban, 'DAY-4', ['2026-01-04T00:00:00', '2026-01-04T23:59:59'], ['100.00', '100.00'], '');

  it('is the same day’s statement that ends by the bank’s times before it starts, with the day before stored', async () => {
    const adminId = await administration('Same day before');
    const iban = 'NL85ABNA0417164311';
    await bankAccount(adminId, iban);
    const { morning, afternoon } = morningAndAfternoon(iban);
    for (const [file, bytes] of [
      ['day-4.xml', yesterday(iban)],
      ['am.xml', morning],
    ] as const)
      expect((await run((await preview(adminId, file, bytes)).id)).import.status, file).toBe('done');
    const imp = await preview(adminId, 'pm.xml', afternoon);
    expect(imp.preview.problems).toEqual([]);
    expect(imp.preview.bank).toMatchObject({ followsOn: true });
    expect((await run(imp.id)).import.status).toBe('done');
    // The Bank card and the statements list: no gap after the morning.
    const res = await call('GET', `/bank/statements?administrationId=${adminId}&latest=true`);
    expect(res.json().statements).toMatchObject([{ statementRef: 'PM1', gap: null }]);
    const listed = (await call('GET', `/bank/statements?administrationId=${adminId}`)).json().statements as {
      statementRef: string;
      gap: unknown;
    }[];
    expect(listed.map((s) => [s.statementRef, s.gap])).toEqual([
      ['PM1', null],
      ['AM-1', null],
      ['DAY-4', null],
    ]);

    // In one file beside the stored day before, the same.
    const other = await administration('Same day before, one file');
    const otherIban = 'NL58ABNA0417164312';
    await bankAccount(other, otherIban);
    expect((await run((await preview(other, 'day-4.xml', yesterday(otherIban))).id)).import.status).toBe(
      'done',
    );
    const day = morningAndAfternoon(otherIban);
    const both = await preview(other, 'day.xml', together(day.afternoon, day.morning));
    expect(both.preview.problems).toEqual([]);
    expect(both.preview.bank).toMatchObject({ followsOn: true, opening: 10000, closing: 8000 });
  });
});

describe('a statement file with more statements than one chunk’s command takes', () => {
  it('is cut on the statements too, and runs', async () => {
    const adminId = await administration('Many quiet days');
    const iban = 'NL31ABNA0417164313';
    await bankAccount(adminId, iban);
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const quiet = Array.from({ length: 501 }, (_, i) =>
      statement(iban, `Q-${i}`, [`${day(i)}T00:00:00`, `${day(i)}T23:59:59`], ['100.00', '100.00'], ''),
    );
    const bytes = together(...quiet);
    const imp = await preview(adminId, 'quiet.xml', bytes);
    expect(blocking(imp)).toEqual([]);
    const { file } = readCamt(bytes);
    const chunks = file ? camtChunks(file, 300) : [];
    expect(chunks.map((c) => (c.work as { statements: unknown[] }).statements.length)).toEqual([500, 1]);
    expect((await run(imp.id)).import).toMatchObject({ status: 'done', summary: { statements: 501 } });
  }, 60_000);
});

describe('two statements of the same hours', () => {
  // From 08:00 to 12:00 on 5 January, €100 to €100: a debit and its refund, without the bank's references.
  const HOURS: [string, string] = ['2026-01-05T08:00:00', '2026-01-05T12:00:00'];
  const pair = (amount: string) =>
    plain(amount, 'DBIT', '2026-01-05', 'Parkeren') + plain(amount, 'CRDT', '2026-01-05', 'Parkeren terug');
  const first = (iban: string) => statement(iban, 'SAME-A', HOURS, ['100.00', '100.00'], pair('10.00'));
  // A corrected export of those hours under a new id: €12 both ways.
  const corrected = (iban: string) => statement(iban, 'SAME-B', HOURS, ['100.00', '100.00'], pair('12.00'));
  const conflict = ['unclear_repeat statement SAME-B line 1', 'unclear_repeat statement SAME-B line 2'];

  it('keeps a corrected export with other lines from going in, across files, and an exact re-export adds nothing', async () => {
    const adminId = await administration('Corrected export');
    const iban = 'NL04ABNA0417164314';
    await bankAccount(adminId, iban);
    expect((await run((await preview(adminId, 'a.xml', first(iban))).id)).import.status).toBe('done');
    const imp = await preview(adminId, 'b.xml', corrected(iban));
    expect(codes(imp)).toEqual(conflict);
    expect(imp.preview.bank?.addsUp).toBe(false);
    expect(imp.preview.counts).toMatchObject({ bankLinesNew: 0, bankLinesImportedBefore: 0 });
    expect((await run(imp.id)).status).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });

    // The same lines with another balance at the same moments: the statement disagrees, not a line.
    const otherBalance = statement(iban, 'SAME-C', HOURS, ['110.00', '110.00'], pair('10.00'));
    expect(codes(await preview(adminId, 'c.xml', otherBalance))).toEqual(['unclear_repeat statement SAME-C']);

    const again = await preview(adminId, 'a-again.xml', reexported(first(iban)));
    expect(blocking(again)).toEqual([]);
    expect(again.preview.counts).toMatchObject({ bankLinesNew: 0, bankLinesImportedBefore: 2 });
  });

  it('keeps both from going in when one file holds them', async () => {
    const adminId = await administration('Corrected export, one file');
    const iban = 'NL74ABNA0417164315';
    await bankAccount(adminId, iban);
    const imp = await preview(adminId, 'both.xml', together(first(iban), corrected(iban)));
    expect(codes(imp)).toEqual(conflict);
    expect(imp.preview.bank?.addsUp).toBe(false);
    expect((await run(imp.id)).status).toBe(409);
    expect(await stored(adminId)).toEqual({ statements: 0, lines: 0 });
  });

  it('is refused under the lock when the first export came in after the chunk was cut', async () => {
    const adminId = await administration('Corrected export under the lock');
    const iban = 'NL47ABNA0417164316';
    await bankAccount(adminId, iban);
    const late = await preview(adminId, 'b.xml', corrected(iban));
    expect(late.preview.problems).toEqual([]);
    await t.services.pipeline.commit(financeRunImport, { importId: late.id, start: false }, AS);
    const chunk = await chunkOf(adminId, late.documentId, corrected(iban));
    expect((await run((await preview(adminId, 'a.xml', first(iban))).id)).import.status).toBe('done');
    expect(await commitChunk(late.id, 0, chunk)).toBe('import_problems');
    // Run again, it reads both anew and finds they disagree.
    expect(await runImport(t.services, TEST_BURROW_ID, late.id)).toBe('failed');
    expect(await stored(adminId)).toEqual({ statements: 1, lines: 2 });
  });

  it('keeps an extract that holds a line the longer statement doesn’t from going in', async () => {
    for (const [name, iban, shape] of [
      ['Extract with more, timed', 'NL20ABNA0417164317', (b: Buffer) => b],
      ['Extract with more, days only', 'NL90ABNA0417164318', daysOnly],
    ] as const) {
      const adminId = await administration(name);
      await bankAccount(adminId, iban);
      const month = statement(
        iban,
        'LONG-M',
        ['2026-01-01T00:00:00', '2026-01-10T23:59:59'],
        ['100.00', '90.00'],
        plain('10.00', 'DBIT', '2026-01-07', 'Thee'),
      );
      // The 7th whole, as the longer statement has it too, with a lunch that one doesn't hold.
      const extract = statement(
        iban,
        'LONG-X',
        ['2026-01-06T00:00:00', '2026-01-08T23:59:59'],
        ['100.00', '70.00'],
        plain('10.00', 'DBIT', '2026-01-07', 'Thee') + plain('20.00', 'DBIT', '2026-01-07', 'Lunch'),
      );
      expect((await run((await preview(adminId, 'month.xml', shape(month))).id)).import.status, name).toBe(
        'done',
      );
      const imp = await preview(adminId, 'extract.xml', shape(extract));
      expect(codes(imp), name).toEqual(['unclear_repeat statement LONG-X line 2']);
    }
  });
});

describe('a file whose copies with days only come first', () => {
  it('says each gap between its statements, by their times, and nothing adds up', async () => {
    const adminId = await administration('Gaps behind copies');
    const iban = 'NL63ABNA0417164319';
    await bankAccount(adminId, iban);
    const part = (id: string, hours: [string, string], balances: [string, string], entry: string) =>
      statement(iban, id, [`2026-01-05T${hours[0]}`, `2026-01-05T${hours[1]}`], balances, entry);
    // By the bank's times €100 → €90, then €80 → €60, then €70 → €40: two gaps of €10 that cancel out.
    const early = part(
      'GAP-A',
      ['08:00:00', '10:00:00'],
      ['100.00', '90.00'],
      plain('10.00', 'DBIT', '2026-01-05', 'Koffie'),
    );
    const middle = part(
      'GAP-B',
      ['10:00:00', '14:00:00'],
      ['80.00', '60.00'],
      plain('20.00', 'DBIT', '2026-01-05', 'Lunch'),
    );
    const late = part(
      'GAP-C',
      ['14:00:00', '18:00:00'],
      ['70.00', '40.00'],
      plain('30.00', 'DBIT', '2026-01-05', 'Taxi'),
    );
    const bytes = together(daysOnly(late), daysOnly(middle), early, middle, late);
    const imp = await preview(adminId, 'gaps.xml', bytes);
    expect(imp.preview.problems).toEqual([
      { code: 'balance_mismatch', at: 'statement GAP-B opening', blocking: false },
      { code: 'balance_mismatch', at: 'statement GAP-C opening', blocking: false },
    ]);
    expect(imp.preview.counts).toMatchObject({
      statements: 5,
      bankLines: 5,
      bankLinesNew: 3,
      bankLinesRepeated: 2,
    });
    expect(imp.preview.bank).toMatchObject({ opening: 10000, closing: 4000, addsUp: false });
    // Its run stores each statement once, in the order its chunks are cut.
    expect((await run(imp.id)).import.summary).toMatchObject({ statements: 3, bankLines: 3 });
    expect(await stored(adminId)).toEqual({ statements: 3, lines: 3 });
  });
});
