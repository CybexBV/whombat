/**
 * Finance settings that would change what the books already said (docs/architecture/finance.md, Settings): an account
 * with lines keeps its type, and the roles reports read stay with the lines they read; a role change reaches a closed
 * month also through the balances it carries; the books' first day stays once something is booked; no month closes
 * while an opening balance is half imported; a bank account with statements keeps its IBAN, currency and ledger
 * account, is booked on a bank asset, and a change made from an older screen is refused as stale.
 * Needs Postgres: entries, lines, imports and statements are rows, the journal's guards are triggers, and every change
 * goes through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { newId } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { burrows, financeAccounts, financeDocuments, principals } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeFailImport, financeRunImport } from './commands/imports';
import { runImport } from './imports/runner';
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

const fixture = (name: string) => readFileSync(new URL(`./formats/fixtures/${name}`, import.meta.url));

/** A made-up business whose books start on `startDate`, with the template's chart. */
async function business(name: string, startDate = '2027-01-01'): Promise<string> {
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
    startDate,
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  return made.json().administration.id;
}

async function accountIds(adminId: string): Promise<Map<string, string>> {
  const rows = await t.services.db.select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId));
  return new Map(rows.map((r) => [r.code, r.id]));
}

/** A balanced entry written straight into the journal, as a booking posted earlier left it. */
async function entry(
  adminId: string,
  day: string,
  lines: { code: string; debit: number; credit: number; itemRef?: string }[],
): Promise<void> {
  const ids = await accountIds(adminId);
  const entryId = newId('financeEntry');
  await t.services.sql.begin(async (tx) => {
    const [{ next }] = (await tx`
      select coalesce(max(number), 0) + 1 as next from finance_entries where admin_id = ${adminId}
    `) as unknown as [{ next: number }];
    await tx`
      insert into finance_entries (id, burrow_id, admin_id, number, entry_date, kind, description, line_count, at)
      values (${entryId}, ${TEST_BURROW_ID}, ${adminId}, ${next}, ${day}, 'memorial', 'Test', ${lines.length}, now())
    `;
    for (const [i, l] of lines.entries())
      await tx`
        insert into finance_lines
          (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description, item_ref)
        values (${newId('financeLine')}, ${TEST_BURROW_ID}, ${entryId}, ${adminId}, ${i + 1},
          ${ids.get(l.code) as string}, ${l.debit}, ${l.credit}, 'Test', ${l.itemRef ?? null})
      `;
  });
}

async function chartVersion(adminId: string): Promise<number> {
  return (await call('GET', `/administrations/${adminId}/accounts?limit=1`)).json().administrationVersion;
}

async function saveAccount(adminId: string, account: Record<string, unknown>) {
  return call('PUT', `/administrations/${adminId}/accounts`, {
    expectedVersion: await chartVersion(adminId),
    accounts: [account],
  });
}

const refusal = (res: { json: () => { error?: { details?: Record<string, unknown> } } }) =>
  res.json().error?.details ?? {};

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
});

describe('an account with bookings', () => {
  it('keeps its type, closed month or not, and an account without bookings may change it', async () => {
    const adminId = await business('Kinds');
    await entry(adminId, '2027-02-10', [
      { code: '4200', debit: 10000, credit: 0 },
      { code: '1100', debit: 0, credit: 10000 },
    ]);
    // No month is closed: a new type would still change every report of February.
    const kind = await saveAccount(adminId, { code: '4200', name: 'Kantoor', type: 'asset' });
    expect(kind.statusCode, kind.body).toBe(409);
    expect(refusal(kind)).toMatchObject({ code: 'in_use', accountCode: '4200', field: 'type' });
    const name = await saveAccount(adminId, { code: '4200', name: 'Kantoor', type: 'expense' });
    expect(name.statusCode, name.body).toBe(200);
    const unused = await saveAccount(adminId, { code: '4310', name: 'Brandstof', type: 'asset' });
    expect(unused.statusCode, unused.body).toBe(200);
  });

  it('keeps the receivables role while it holds open items, and a VAT role while it has lines', async () => {
    const adminId = await business('Roles');
    await entry(adminId, '2027-02-10', [
      { code: '1300', debit: 12100, credit: 0, itemRef: 'fcp_aaaaaaaaaaaa:2027-001' },
      { code: '8000', debit: 0, credit: 10000 },
      { code: '1500', debit: 0, credit: 2100 },
    ]);
    const open = await call('GET', `/reports/open-items?administrationId=${adminId}&at=2027-02-28`);
    expect(open.json().items).toHaveLength(1);
    // Taking the role away would empty open items of an invoice that is still open.
    const away = await saveAccount(adminId, { code: '1300', name: 'Debiteuren', type: 'asset', role: null });
    expect(refusal(away)).toMatchObject({ code: 'in_use', accountCode: '1300', field: 'role' });
    const vat = await saveAccount(adminId, { code: '1500', name: 'Te betalen btw', type: 'liability' });
    expect(refusal(vat)).toMatchObject({ code: 'in_use', accountCode: '1500', field: 'role' });
    const after = await call('GET', `/reports/open-items?administrationId=${adminId}&at=2027-02-28`);
    expect(after.json().items).toHaveLength(1);
    // A role nothing reads back may move: the bank role to a second bank account.
    const bank = await saveAccount(adminId, {
      code: '1110',
      name: 'Spaarrekening',
      type: 'asset',
      role: 'bank',
    });
    expect(bank.statusCode, bank.body).toBe(200);
  });

  it('keeps retained earnings where an ended year’s result went', async () => {
    const adminId = await business('Result', '2025-01-01');
    await entry(adminId, '2025-06-30', [
      { code: '1100', debit: 50000, credit: 0 },
      { code: '8000', debit: 0, credit: 50000 },
    ]);
    // 0550 holds the role from the template; 2025's result is on it in every trial balance of 2026.
    const moved = await saveAccount(adminId, {
      code: '0550',
      name: 'Overige reserves',
      type: 'equity',
      role: null,
    });
    expect(refusal(moved)).toMatchObject({ code: 'in_use', accountCode: '0550', field: 'role' });
  });

  it('keeps its role once a closed month carries its balance, though its lines are earlier', async () => {
    const adminId = await business('Carried');
    await entry(adminId, '2027-01-15', [
      { code: '4200', debit: 10000, credit: 0 },
      { code: '1100', debit: 0, credit: 10000 },
    ]);
    // February is closed, January isn't: February's trial balance opens with January's lines.
    expect((await call('POST', `/administrations/${adminId}/periods/2027-02/close`)).statusCode).toBe(200);
    const role = await saveAccount(adminId, {
      code: '4200',
      name: 'Kantoorbenodigdheden',
      type: 'expense',
      defaultVatCode: 'nl_high',
      role: 'bank',
    });
    expect(role.statusCode, role.body).toBe(409);
    expect(refusal(role)).toMatchObject({
      code: 'account_in_closed_month',
      accountCode: '4200',
      month: '2027-02',
    });
    await call('POST', `/administrations/${adminId}/periods/2027-02/reopen`, {
      reason: 'A second bank account',
    });
    const reopened = await saveAccount(adminId, {
      code: '4200',
      name: 'Kantoorbenodigdheden',
      type: 'expense',
      defaultVatCode: 'nl_high',
      role: 'bank',
    });
    expect(reopened.statusCode, reopened.body).toBe(200);
  });
});

describe('the books’ first day and closing a month', () => {
  async function upload(name: string, bytes: Buffer, administrationId: string): Promise<string> {
    // A CSV goes only into the business it was uploaded for.
    const reserved = await call('POST', '/document-uploads', {
      name,
      size: bytes.length,
      purpose: 'import',
      administrationId,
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

  /** An opening balance cut into one-account chunks, handed to nobody yet. */
  async function openingImport(adminId: string): Promise<string> {
    const doc = await upload(`beginbalans-${adminId}.csv`, fixture('opening-balance-nl.csv'), adminId);
    const res = await call('POST', '/imports', {
      administrationId: adminId,
      kind: 'opening_csv',
      documentId: doc,
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().import.id as string;
    await t.services.pipeline.commit(financeRunImport, { importId: id, chunkRows: 1, start: false }, AS);
    return id;
  }

  const version = async (adminId: string) =>
    (await call('GET', `/administrations/${adminId}`)).json().administration.version as number;

  it('keeps the first day once something is booked', async () => {
    const adminId = await business('First day');
    await entry(adminId, '2027-01-01', [
      { code: '1100', debit: 10000, credit: 0 },
      { code: '0500', debit: 0, credit: 10000 },
    ]);
    const moved = await call('PATCH', `/administrations/${adminId}`, {
      expectedVersion: await version(adminId),
      changes: { startDate: '2027-07-01' },
    });
    expect(moved.statusCode, moved.body).toBe(409);
    expect(refusal(moved)).toMatchObject({ code: 'in_use', field: 'startDate' });
    expect((await call('GET', `/administrations/${adminId}`)).json().administration.startDate).toBe(
      '2027-01-01',
    );
  });

  it('keeps the first day while an opening import waits to run', async () => {
    const adminId = await business('First day waits');
    const importId = await openingImport(adminId);
    const moved = await call('PATCH', `/administrations/${adminId}`, {
      expectedVersion: await version(adminId),
      changes: { startDate: '2027-07-01' },
    });
    expect(refusal(moved)).toMatchObject({ code: 'import_unfinished', importId });
  });

  it('closes no month while an opening balance is half imported, and closes it once that finished', async () => {
    const adminId = await business('Half an opening');
    const importId = await openingImport(adminId);
    expect(await runImport(t.services, TEST_BURROW_ID, importId, { maxChunks: 1 })).toBe('stopped');
    const close = await call('POST', `/administrations/${adminId}/periods/2027-01/close`);
    expect(close.statusCode, close.body).toBe(409);
    expect(refusal(close)).toMatchObject({ code: 'import_unfinished', importId });
    // A later month would carry half of it too.
    const later = await call('POST', `/administrations/${adminId}/periods/2027-03/close`);
    expect(refusal(later)).toMatchObject({ code: 'import_unfinished' });

    // Failed with part of it posted, it still holds the months.
    await t.services.pipeline.commit(financeFailImport, { importId, code: 'internal' }, AS);
    expect(refusal(await call('POST', `/administrations/${adminId}/periods/2027-01/close`))).toMatchObject({
      code: 'import_unfinished',
    });
    const again = await call('POST', `/imports/${importId}/run`);
    expect(again.statusCode, again.body).toBe(200);
    await t.services.background.settle();
    expect((await call('GET', `/imports/${importId}`)).json().import.status).toBe('done');
    const closed = await call('POST', `/administrations/${adminId}/periods/2027-01/close`);
    expect(closed.statusCode, closed.body).toBe(200);
  });
});

describe('a bank account', () => {
  let adminId = '';
  let bankId = '';

  beforeAll(async () => {
    adminId = await business('Bank keeps');
    const made = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      iban: 'NL02RABO0123456789',
      name: 'Zakelijk',
      accountCode: '1100',
    });
    expect(made.statusCode, made.body).toBe(200);
    bankId = made.json().bankAccount.id;
  });

  it('is booked on a bank asset, never on an account with another part', async () => {
    for (const accountCode of ['1300', '4200']) {
      const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
        iban: 'NL91ABNA0417164300',
        name: 'Elders',
        accountCode,
      });
      expect(res.statusCode, `${accountCode}: ${res.body}`).toBe(400);
    }
  });

  it('refuses a change made from an older screen, with the bank account as it is now', async () => {
    const seen = { iban: 'NL02RABO0123456789', name: 'Zakelijk', currency: 'EUR', accountCode: '1100' };
    const renamed = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      id: bankId,
      ...seen,
      name: 'Zakelijke rekening',
      expected: seen,
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const late = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      id: bankId,
      ...seen,
      name: 'Rekening',
      expected: seen,
    });
    expect(late.statusCode, late.body).toBe(409);
    expect(refusal(late)).toMatchObject({
      code: 'stale',
      current: { id: bankId, name: 'Zakelijke rekening' },
    });
  });

  it('keeps its IBAN, currency and ledger account once it has statements, and its name may change', async () => {
    const documentId = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    const at = new Date();
    await t.services.db.insert(financeDocuments).values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: 'afschrift.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      textExtracted: false,
      pageCount: 0,
      receivedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    await t.services.sql`
      insert into finance_bank_statements (id, burrow_id, admin_id, bank_account_id, document_id, statement_ref,
        from_date, to_date, opening_balance, closing_balance, currency, created_at)
      values (${newId('financeStatement')}, ${TEST_BURROW_ID}, ${adminId}, ${bankId}, ${documentId}, 'stmt-1',
        '2027-01-01', '2027-01-31', 0, 0, 'EUR', now())
    `;
    const base = { id: bankId, iban: 'NL02RABO0123456789', name: 'Zakelijke rekening', accountCode: '1100' };
    for (const change of [{ currency: 'USD' }, { accountCode: '1110' }, { iban: 'NL91ABNA0417164300' }]) {
      if ('accountCode' in change)
        await saveAccount(adminId, { code: '1110', name: 'Spaarrekening', type: 'asset', role: 'bank' });
      const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, { ...base, ...change });
      expect(res.statusCode, res.body).toBe(409);
      expect(refusal(res)).toMatchObject({ code: 'in_use', field: Object.keys(change)[0] });
    }
    const named = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      ...base,
      name: 'Hoofdrekening',
    });
    expect(named.statusCode, named.body).toBe(200);
    expect(named.json().bankAccount).toMatchObject({
      currency: 'EUR',
      accountCode: '1100',
      name: 'Hoofdrekening',
    });
  });
});
