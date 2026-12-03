/**
 * The bank link (docs/architecture/finance.md, “The bank link”), against Ponto's recorded answers (`test/fake-ponto.ts`,
 * no network): a settled day comes in as a statement through the import path; a line booked late goes into its own day
 * while that day is open; a balance that doesn't add up stores nothing and says the account is behind; a box that was
 * off reads the days it missed; past a consent's end the days stop and the owner is asked; a token that may pay is
 * refused; days a statement file brought already are never read again, and a statement file over the link's days is
 * refused while the link's lines carry no bank reference.
 * Needs Postgres: the link's days go through the commit pipeline into statements, lines and imports, and the import's
 * guards read the statements stored over each day under the box's lock.
 */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { FinanceTodoQuery, newId } from '@whombat/core';
import { and, eq, isNotNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  burrows,
  financeBankLines,
  financeBankLinks,
  financeBankStatements,
  financeDocuments,
  financeProposals,
  principals,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { FakePonto, type FakePontoAccount, type FakePontoLine } from '../test/fake-ponto';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeArchive } from './archive';
import { statementFingerprint } from './bank/camt';
import { readBankLinkFile } from './bank-link/envelope';
import { setBankLinkReach } from './bank-link/provider';
import { financeBankLinkReaderFor } from './bank-link/reader';
import { bankLinkView } from './bank-link/views';
import { financeRunImport } from './commands/imports';
import { runImport } from './imports/runner';
import { financeNeedsYou } from './inbox';
import { financeTodo } from './todo';
import { financeUploadTarget } from './uploads';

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

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
});

/* The books ---------------------------------------------------------------------------------------------------- */

let ibans = 0;
/** A made-up Dutch IBAN with a valid check, new for each test. */
function nextIban(): string {
  const bban = `VOOR${String(1_000 + ++ibans).padStart(10, '0')}`;
  const digits = [...`${bban}NL00`].map((c) => Number.parseInt(c, 36)).join('');
  return `NL${String(98 - Number(BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
}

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
  return made.json().administration.id;
}

async function bankAccount(adminId: string, iban: string): Promise<string> {
  const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    iban,
    name: `Rekening ${iban.slice(-4)}`,
    accountCode: '1100',
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().bankAccount.id;
}

const entry = (amount: string, side: 'CRDT' | 'DBIT', day: string, ref: string, info: string) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${side}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef><AddtlNtryInf>${info}</AddtlNtryInf>
      </Ntry>`;

function camt(iban: string, id: string, days: [string, string], balances: [string, string], entries: string) {
  const balance = (code: string, amount: string) =>
    `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
  <GrpHdr><MsgId>${id}-MSG</MsgId><CreDtTm>${days[1]}T06:00:00</CreDtTm></GrpHdr>
  <Stmt>
    <Id>${id}</Id>
    <FrToDt><FrDtTm>${days[0]}T00:00:00</FrDtTm><ToDtTm>${days[1]}T23:59:59</ToDtTm></FrToDt>
    <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
    ${balance('OPBD', balances[0])}
    ${balance('CLBD', balances[1])}
    ${entries}
  </Stmt>
</BkToCstmrStmt></Document>`);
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
    {
      size: bytes.length,
    },
  );
  await writeFile(target.path, bytes);
  return (await target.complete(undefined)).document.id;
}

/** A statement file's preview: its import, with what keeps it from running. */
async function previewCamt(adminId: string, bytes: Buffer) {
  const res = await call('POST', '/imports', {
    administrationId: adminId,
    kind: 'camt053',
    documentId: await upload('statement.xml', bytes),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().import as { id: string; preview: { problems: { code: string; blocking: boolean }[] } };
}

async function importCamt(adminId: string, bytes: Buffer) {
  const imp = await previewCamt(adminId, bytes);
  expect(imp.preview.problems.filter((p) => p.blocking)).toEqual([]);
  await t.services.pipeline.commit(financeRunImport, { importId: imp.id, start: false }, AS);
  expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
}

const statementsOf = async (bankAccountId: string) =>
  (
    await t.services.db
      .select({
        ref: financeBankStatements.statementRef,
        opening: financeBankStatements.openingBalance,
        closing: financeBankStatements.closingBalance,
      })
      .from(financeBankStatements)
      .where(eq(financeBankStatements.bankAccountId, bankAccountId))
      .orderBy(financeBankStatements.fromDate)
  ).map((s) => [s.ref, s.opening, s.closing]);

const linkLines = async (bankAccountId: string) =>
  (
    await t.services.db
      .select({ id: financeBankLines.providerTxId })
      .from(financeBankLines)
      .where(and(eq(financeBankLines.bankAccountId, bankAccountId), isNotNull(financeBankLines.providerTxId)))
  )
    .map((l) => l.id)
    .sort();

/* The link ----------------------------------------------------------------------------------------------------- */

const line = (
  id: string,
  booked: string,
  amount: string,
  more: Partial<FakePontoLine> = {},
): FakePontoLine => ({
  id,
  booked,
  amount,
  ...more,
});

interface Setup {
  adminId: string;
  iban: string;
  bankAccountId: string;
  ponto: FakePonto;
  account: FakePontoAccount;
  linkId: string;
}

/**
 * A business whose books hold a statement up to 20 November (closing at €1,000.00), and a link to its bank whose
 * account Ponto last fetched on the morning of 30 November.
 */
async function setup(name: string, account: Partial<FakePontoAccount> = {}): Promise<Setup> {
  const adminId = await administration(name);
  const iban = nextIban();
  const bankAccountId = await bankAccount(adminId, iban);
  await importCamt(
    adminId,
    camt(
      iban,
      `${name}-NOV`,
      ['2026-11-20', '2026-11-20'],
      ['900.00', '1000.00'],
      entry('100.00', 'CRDT', '2026-11-20', `${name}-1`, 'Start'),
    ),
  );
  const ponto = new FakePonto();
  const made = ponto.account({
    id: `acc-${ibans}`,
    iban,
    balance: '1000.00',
    synchronizedAt: '2026-11-30T07:31:00.000Z',
    ...account,
  });
  setBankLinkReach(t.services, { fetch: ponto.fetch, base: ponto.base });
  const res = await call('PUT', '/bank-links', {
    provider: 'ponto',
    clientId: 'client-0001',
    clientSecret: 'secret-0001',
  });
  expect(res.statusCode, res.body).toBe(200);
  return { adminId, iban, bankAccountId, ponto, account: made, linkId: res.json().id };
}

const read = (s: Setup, at: string) => financeBankLinkReaderFor(t.services).readLink(s.linkId, new Date(at));

const accountOf = async (s: Setup, at: string) =>
  (await bankLinkView(t.services.db, TEST_BURROW_ID, s.linkId, new Date(at)))?.accounts.find(
    (a) => a.bankAccountId === s.bankAccountId,
  );

const todoLinks = async (s: Setup, at: string) =>
  (
    await financeTodo(
      t.services.db,
      TEST_BURROW_ID,
      FinanceTodoQuery.parse({ administrationId: s.adminId }),
      undefined,
      true,
      new Date(at),
    )
  ).bankLinks ?? [];

const inboxItem = async (s: Setup, at: string) =>
  (
    await financeNeedsYou({
      db: t.services.db,
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: new Date(at),
    })
  ).find((i) => i.ref.id === `${s.adminId}:bank_link`);

describe('the bank link', () => {
  it('stores a settled day as a statement through the import path, its original kept apart', async () => {
    const s = await setup('Link settles');
    s.ponto.book(
      s.account.id,
      line('tx-a', '2026-11-21', '-10.00'),
      line('tx-b', '2026-11-21', '50.00', { counterpartName: 'Voorbeeldklant B.V.' }),
      line('tx-c', '2026-11-23', '-25.00'),
      line('tx-d', '2026-11-27', '50.00'),
    );
    s.account.balance = '1065.00';
    expect(await read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      problem: null,
      statements: 2,
      lines: 3,
    });
    expect(await statementsOf(s.bankAccountId)).toEqual([
      ['Link settles-NOV', 90_000, 100_000],
      ['ponto:2026-11-21', 100_000, 104_000],
      ['ponto:2026-11-23', 104_000, 101_500],
    ]);
    // The provider's own id rides in its own field; the line on the 27th waits until its day is settled.
    expect(await linkLines(s.bankAccountId)).toEqual(['tx-a', 'tx-b', 'tx-c']);
    expect(await accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'current',
      through: '2026-11-25',
      consent: 'ok',
    });

    // The original is Ponto's answer as it came, read again by the link's own reader into the very same statements.
    const [stored] = await t.services.db
      .select({ path: financeDocuments.path, fingerprint: financeBankStatements.fingerprint })
      .from(financeBankStatements)
      .innerJoin(financeDocuments, eq(financeDocuments.id, financeBankStatements.documentId))
      .where(
        and(
          eq(financeBankStatements.bankAccountId, s.bankAccountId),
          eq(financeBankStatements.statementRef, 'ponto:2026-11-21'),
        ),
      );
    const original = readFileSync(`${financeArchive(t.services).root}/${stored?.path}`);
    const envelope = JSON.parse(original.toString('utf8'));
    expect(JSON.parse(envelope.answers.transactions[0]).data.map((d: { id: string }) => d.id)).toContain(
      'tx-a',
    );
    expect(readBankLinkFile(original)?.statements.map(statementFingerprint)).toContain(stored?.fingerprint);

    // It isn't a file the owner imported, and the credentials are sealed.
    const imports = await call('GET', `/imports?administrationId=${s.adminId}`);
    expect(imports.json().imports.map((i: { kind: string }) => i.kind)).toEqual(['camt053']);
    const [row] = await t.services.db
      .select()
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    expect(JSON.stringify(row)).not.toContain('secret-0001');
    expect(
      (await call('GET', '/bank-links')).json().links.find((l: { id: string }) => l.id === s.linkId),
    ).toMatchObject({
      clientIdEnd: '0001',
      lastStored: { statements: 2, lines: 3 },
    });

    // Read again, it stores nothing twice; the bank is never asked to fetch.
    expect(await read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(s.ponto.calls.every((c) => c.startsWith('GET ') || c.includes('/oauth2/token'))).toBe(true);
    expect(s.ponto.calls.some((c) => c.includes('synchronizations'))).toBe(false);
  });

  it('puts a line the bank books late into its own day while that day is open', async () => {
    const s = await setup('Link late line');
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '20.00'));
    s.account.balance = '1020.00';
    await read(s, '2026-11-30T09:00:00.000Z');
    // Two days on, the bank booked a line on the 26th late: that day wasn't settled yet, so it goes in with its day.
    s.ponto.book(s.account.id, line('tx-late', '2026-11-26', '-5.00'));
    s.account.balance = '1015.00';
    s.account.synchronizedAt = '2026-12-02T07:31:00.000Z';
    expect(await read(s, '2026-12-02T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await statementsOf(s.bankAccountId)).toEqual([
      ['Link late line-NOV', 90_000, 100_000],
      ['ponto:2026-11-21', 100_000, 102_000],
      ['ponto:2026-11-26', 102_000, 101_500],
    ]);
  });

  it('stores nothing when the balance doesn’t add up, and says so after a day', async () => {
    const s = await setup('Link mismatch');
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '40.00'));
    s.account.balance = '1040.01';
    expect(await read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 0, lines: 0 });
    expect(await statementsOf(s.bankAccountId)).toHaveLength(1);
    expect(await accountOf(s, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'balance',
    });
    // A read or two may well catch up: nothing is said within the day.
    expect(await todoLinks(s, '2026-11-30T12:00:00.000Z')).toEqual([]);
    expect(await inboxItem(s, '2026-11-30T12:00:00.000Z')).toBeUndefined();
    const [need] = await todoLinks(s, '2026-12-01T12:00:00.000Z');
    expect(need?.behind).toEqual([
      {
        bankAccountId: s.bankAccountId,
        iban: s.iban,
        name: expect.any(String),
        behind: 'balance',
        through: null,
      },
    ]);
    const item = await inboxItem(s, '2026-12-01T12:00:00.000Z');
    expect(item?.href).toBe(`/finance/todo?admin=${s.adminId}&only=bank`);
    expect(`${item?.title} ${item?.body}`).not.toContain(s.iban);
    // The bank's balance agrees again (the missing line came in): the day goes in and the account is current.
    s.account.balance = '1040.00';
    expect(await read(s, '2026-11-30T15:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await accountOf(s, '2026-12-01T12:00:00.000Z')).toMatchObject({ status: 'current' });
    expect(await inboxItem(s, '2026-12-01T12:00:00.000Z')).toBeUndefined();
  });

  it('reads the days a box that was off for a week missed', async () => {
    const s = await setup('Link week off');
    s.ponto.book(s.account.id, line('tx-21', '2026-11-21', '10.00'));
    s.account.balance = '1010.00';
    await read(s, '2026-11-30T09:00:00.000Z');
    const days = ['2026-11-26', '2026-11-28', '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-06'];
    s.ponto.book(s.account.id, ...days.map((d, i) => line(`tx-w${i}`, d, '1.00')));
    s.account.balance = '1016.00';
    s.account.synchronizedAt = '2026-12-08T07:31:00.000Z';
    expect(await read(s, '2026-12-08T09:00:00.000Z')).toMatchObject({ statements: 4, lines: 4 });
    expect((await statementsOf(s.bankAccountId)).map(([ref]) => ref)).toEqual([
      'Link week off-NOV',
      'ponto:2026-11-21',
      'ponto:2026-11-26',
      'ponto:2026-11-28',
      'ponto:2026-11-30',
      'ponto:2026-12-02',
    ]);
    expect(await accountOf(s, '2026-12-08T09:00:00.000Z')).toMatchObject({ through: '2026-12-03' });
  });

  it('stops at the consent’s end and asks the owner to renew it', async () => {
    const s = await setup('Link consent', {
      consentEndsAt: '2026-12-10T09:00:00.000Z',
    });
    // From 15 days before its end, To do and the Inbox say it ends soon.
    await read(s, '2026-11-30T09:00:00.000Z');
    expect((await todoLinks(s, '2026-11-30T09:00:00.000Z'))[0]).toMatchObject({ consent: 'ending' });
    // It ended: Ponto's fetches fail, its last good one stays the morning of 3 December.
    s.ponto.book(s.account.id, line('tx-a', '2026-11-27', '7.00'), line('tx-b', '2026-12-01', '3.00'));
    s.account.balance = '1010.00';
    s.account.synchronizedAt = '2026-12-03T07:31:00.000Z';
    s.account.syncErrors = ['authorizationExpired'];
    s.account.consentEndsAt = '2026-12-03T09:00:00.000Z';
    expect(await read(s, '2026-12-12T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await linkLines(s.bankAccountId)).toEqual(['tx-a']);
    expect(await accountOf(s, '2026-12-12T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'consent',
      consent: 'ended',
      through: '2026-11-28',
    });
    expect((await todoLinks(s, '2026-12-12T09:00:00.000Z'))[0]).toMatchObject({
      consent: 'ended',
      behind: [],
    });
    expect((await inboxItem(s, '2026-12-12T09:00:00.000Z'))?.severity).toBe('warn');
  });

  it('refuses credentials Ponto refuses, and a token that may start payments', async () => {
    const adminId = await administration('Link refused');
    await bankAccount(adminId, nextIban());
    const ponto = new FakePonto();
    setBankLinkReach(t.services, { fetch: ponto.fetch, base: ponto.base });
    const before = await t.services.db.select().from(financeBankLinks);
    const wrong = await call('PUT', '/bank-links', {
      provider: 'ponto',
      clientId: 'client-0001',
      clientSecret: 'nope',
    });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error.details.code).toBe('bank_link_refused');
    ponto.scope = 'ai pi';
    const paying = await call('PUT', '/bank-links', {
      provider: 'ponto',
      clientId: 'client-0001',
      clientSecret: 'secret-0001',
    });
    expect(paying.statusCode).toBe(409);
    expect(paying.json().error.details.code).toBe('bank_link_can_pay');
    expect(await t.services.db.select().from(financeBankLinks)).toHaveLength(before.length);

    // A link whose integration may pay later stops reading and says so.
    const s = await setup('Link pays later');
    s.ponto.scope = 'ai pi';
    s.ponto.calls.length = 0;
    expect(await read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ problem: 'can_pay' });
    expect(s.ponto.calls.some((c) => c.includes('/accounts'))).toBe(false);
  });

  it('starts after the last statement a file brought, never reading those days twice', async () => {
    const s = await setup('Link after file');
    await importCamt(
      s.adminId,
      camt(
        s.iban,
        'Link after file-DEC',
        ['2026-11-21', '2026-11-23'],
        ['1000.00', '1030.00'],
        entry('10.00', 'CRDT', '2026-11-21', 'AF-1', 'Een') +
          entry('20.00', 'CRDT', '2026-11-23', 'AF-2', 'Twee'),
      ),
    );
    s.ponto.book(
      s.account.id,
      line('tx-1', '2026-11-21', '10.00'),
      line('tx-2', '2026-11-23', '20.00'),
      line('tx-3', '2026-11-24', '5.00'),
    );
    s.account.balance = '1035.00';
    expect(await read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ statements: 1, lines: 1 });
    expect(await linkLines(s.bankAccountId)).toEqual(['tx-3']);
  });

  it('keeps a statement file over the link’s days out while the link’s lines carry no bank reference', async () => {
    const s = await setup('Link then file');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-24', '5.00'));
    s.account.balance = '1005.00';
    await read(s, '2026-11-30T09:00:00.000Z');
    const imp = await previewCamt(
      s.adminId,
      camt(
        s.iban,
        'Link then file-LATE',
        ['2026-11-24', '2026-11-24'],
        ['1000.00', '1005.00'],
        entry('5.00', 'CRDT', '2026-11-24', 'LF-1', 'Vijf'),
      ),
    );
    expect(imp.preview.problems.some((p) => p.blocking)).toBe(true);
    expect(await linkLines(s.bankAccountId)).toEqual(['tx-1']);
  });

  it('shows support its state and the counts the first month needs, never an amount or an IBAN', async () => {
    const s = await setup('Link counted');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '-48.40'), line('tx-2', '2026-11-23', '-12.10'));
    s.account.balance = '939.50';
    await read(s, '2026-11-30T09:00:00.000Z');
    // The first line pays an invoice whose booking was made after the line came in: paid before it was booked.
    const [paid] = await t.services.db
      .select({ id: financeBankLines.id, createdAt: financeBankLines.createdAt })
      .from(financeBankLines)
      .where(eq(financeBankLines.providerTxId, 'tx-1'));
    if (!paid) throw new Error('line not stored');
    const later = new Date(paid.createdAt.getTime() + 60_000);
    const proposal = (kind: string, bankLineId: string | null) => ({
      id: newId('financeProposal'),
      burrowId: TEST_BURROW_ID,
      adminId: s.adminId,
      kind,
      status: 'draft' as const,
      entryDate: '2026-11-22',
      description: 'Voorbeeld',
      bankLineId,
      lines: [{ itemRef: 'cp_example:INV-1' }] as never,
      madeBy: 'person' as const,
      createdAt: later,
      updatedAt: later,
    });
    await t.services.db
      .insert(financeProposals)
      .values([proposal('purchase', null), proposal('bank', paid.id)]);

    const answer = await rootAnswer(t.services, 'GET', `/finance/bank-links?burrowId=${TEST_BURROW_ID}`, {});
    expect(answer.status).toBe(200);
    const body = answer.body as { links: { id: string; accounts: unknown[] }[]; months: unknown[] };
    expect(body.links.find((l) => l.id === s.linkId)).toMatchObject({
      problem: null,
      lastStored: { statements: 2, lines: 2, balance: 'booked' },
      accounts: [{ inBooks: true, status: 'current', through: '2026-11-25' }],
    });
    expect(body.months).toContainEqual(expect.objectContaining({ month: '2026-11', paidBeforeBooked: 1 }));
    const text = JSON.stringify(body);
    for (const secret of [s.iban, '48.40', '4840', 'secret-0001', 'client-0001'])
      expect(text).not.toContain(secret);
  });

  it('forgets a link and its credentials, keeping what it brought in', async () => {
    const s = await setup('Link removed');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '5.00'));
    s.account.balance = '1005.00';
    await read(s, '2026-11-30T09:00:00.000Z');
    expect((await call('DELETE', `/bank-links/${s.linkId}`)).statusCode).toBe(200);
    expect(
      await t.services.db.select().from(financeBankLinks).where(eq(financeBankLinks.id, s.linkId)),
    ).toEqual([]);
    expect(await linkLines(s.bankAccountId)).toEqual(['tx-1']);
  });
});
