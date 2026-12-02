/**
 * Finance → Bank's statements as the account cards read them (docs/architecture/finance.md, Bank): each account's latest
 * statement chosen among all of its statements before any paging, and the statement before one chosen by the bank's
 * times and balances, never by which was stored last; what can't be told is said.
 * Needs Postgres: both choices are queries over every stored statement of an account, whatever a page holds.
 */
import { randomBytes } from 'node:crypto';
import { newId } from '@whombat/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeBankStatements, financeDocuments } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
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
  return made.json().administration.id as string;
}

async function bankAccount(adminId: string, iban: string, name: string): Promise<string> {
  const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    iban,
    name,
    accountCode: '1100',
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().bankAccount.id as string;
}

/** A document for statements to point at: what they say is in their rows here. */
async function document(): Promise<string> {
  const id = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const at = new Date();
  await t.services.db.insert(financeDocuments).values({
    id,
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
  return id;
}

interface Stored {
  ref: string;
  from: string;
  to: string;
  /** The bank's times (`2026-01-05T12:00:00Z`), when the file gave them. */
  times?: [string, string];
  balances: [number, number];
  /** When it was stored, in milliseconds after a fixed moment: later is stored later. */
  storedAt?: number;
  id?: string;
}

async function statements(adminId: string, bankAccountId: string, list: Stored[]): Promise<void> {
  const documentId = await document();
  await t.services.db.insert(financeBankStatements).values(
    list.map((s) => ({
      id: s.id ?? newId('financeStatement'),
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      documentId,
      statementRef: s.ref,
      fromDate: s.from,
      toDate: s.to,
      fromAt: s.times ? new Date(s.times[0]) : null,
      toAt: s.times ? new Date(s.times[1]) : null,
      openingBalance: s.balances[0],
      closingBalance: s.balances[1],
      currency: 'EUR',
      linesInFile: 0,
      linesTotal: s.balances[1] - s.balances[0],
      createdAt: new Date(Date.UTC(2026, 1, 1) + (s.storedAt ?? 0)),
    })),
  );
}

type Shown = {
  statementRef: string;
  bankAccountId: string;
  gap?: { amount: number } | null;
  orderUnknown?: boolean;
  beforeUnknown?: boolean;
};

async function shown(query: string): Promise<Shown[]> {
  const res = await call('GET', `/bank/statements?${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().statements as Shown[];
}

/** Two ids, the first one lower: a page by id lists the second first. */
// Two ids in a known order. Random ids differ in case and punctuation, which Postgres's collation orders differently
// from JavaScript's sort, so these share one body and differ only in a last digit.
const twoIds = (): [string, string] => {
  const base = newId('financeStatement').slice(0, -1);
  return [`${base}0`, `${base}1`];
};

describe('each bank account’s latest statement', () => {
  it('is there for every account, also one whose statements all fall past the first page', async () => {
    const adminId = await administration('Two accounts');
    const busy = await bankAccount(adminId, 'NL91ABNA0417164300', 'Busy');
    const quiet = await bankAccount(adminId, 'NL02RABO0123456789', 'Quiet');
    await statements(adminId, busy, [
      { ref: 'busy1', from: '2026-03-01', to: '2026-03-01', balances: [0, 0] },
      { ref: 'busy2', from: '2026-03-02', to: '2026-03-02', balances: [0, 0] },
      { ref: 'busy3', from: '2026-03-03', to: '2026-03-03', balances: [0, 0] },
    ]);
    await statements(adminId, quiet, [
      { ref: 'quiet1', from: '2026-01-01', to: '2026-01-31', balances: [500, 500] },
    ]);
    // A page of two holds only the busy account's.
    expect((await shown(`administrationId=${adminId}&limit=2`)).map((s) => s.statementRef)).toEqual([
      'busy3',
      'busy2',
    ]);
    const latest = await shown(`administrationId=${adminId}&latest=true&limit=2`);
    expect(latest.map((s) => [s.bankAccountId, s.statementRef])).toEqual([
      [busy, 'busy3'],
      [quiet, 'quiet1'],
    ]);
  });

  it('is the one that ends last by the bank’s times, whichever a page by id would give first', async () => {
    const adminId = await administration('Morning and afternoon');
    const account = await bankAccount(adminId, 'NL20INGB0001234567', 'Main');
    const [afternoon, morning] = twoIds();
    await statements(adminId, account, [
      {
        id: afternoon,
        ref: 'PM',
        from: '2026-01-05',
        to: '2026-01-05',
        times: ['2026-01-05T12:00:00Z', '2026-01-05T23:59:59Z'],
        balances: [9000, 8000],
        storedAt: 0,
      },
      {
        id: morning,
        ref: 'AM',
        from: '2026-01-05',
        to: '2026-01-05',
        times: ['2026-01-05T00:00:00Z', '2026-01-05T11:59:59Z'],
        balances: [10000, 9000],
        storedAt: 1000,
      },
    ]);
    expect((await shown(`bankAccountId=${account}&limit=1`)).map((s) => s.statementRef)).toEqual(['AM']);
    const [latest] = await shown(`bankAccountId=${account}&latest=true`);
    expect(latest).toMatchObject({ statementRef: 'PM' });
    expect(latest?.orderUnknown).toBeUndefined();

    // The next day opens where the afternoon closed: no gap, though the morning was stored after the afternoon.
    await statements(adminId, account, [
      { ref: 'NEXT', from: '2026-01-06', to: '2026-01-06', balances: [8000, 8000], storedAt: 2000 },
    ]);
    const [next] = await shown(`bankAccountId=${account}&latest=true`);
    expect(next).toMatchObject({ statementRef: 'NEXT', gap: null });
    expect(next?.beforeUnknown).toBeUndefined();
    const listed = (await shown(`bankAccountId=${account}`)).find((s) => s.statementRef === 'NEXT');
    expect(listed).toMatchObject({ gap: null });
  });

  it('weighs a statement against the same day’s earlier one by the bank’s times, with the day before stored', async () => {
    const adminId = await administration('Same day');
    const account = await bankAccount(adminId, 'NL39RABO0300065264', 'Main');
    await statements(adminId, account, [
      { ref: 'DAY4', from: '2026-01-04', to: '2026-01-04', balances: [10000, 10000] },
      {
        ref: 'AM',
        from: '2026-01-05',
        to: '2026-01-05',
        times: ['2026-01-05T00:00:00Z', '2026-01-05T11:59:59Z'],
        balances: [10000, 9000],
        storedAt: 1000,
      },
      {
        ref: 'PM',
        from: '2026-01-05',
        to: '2026-01-05',
        times: ['2026-01-05T12:00:00Z', '2026-01-05T17:59:59Z'],
        balances: [9000, 8000],
        storedAt: 2000,
      },
    ]);
    const [latest] = await shown(`bankAccountId=${account}&latest=true`);
    expect(latest).toMatchObject({ statementRef: 'PM', gap: null });
    expect((await shown(`bankAccountId=${account}`)).map((s) => [s.statementRef, s.gap])).toEqual([
      ['PM', null],
      ['AM', null],
      ['DAY4', null],
    ]);

    // An evening that opens elsewhere than the afternoon closed: the gap is after the afternoon, that same day.
    await statements(adminId, account, [
      {
        ref: 'EV',
        from: '2026-01-05',
        to: '2026-01-05',
        times: ['2026-01-05T18:00:00Z', '2026-01-05T23:59:59Z'],
        balances: [7500, 7500],
        storedAt: 3000,
      },
    ]);
    const [evening] = await shown(`bankAccountId=${account}&latest=true`);
    expect(evening).toMatchObject({ statementRef: 'EV', gap: { amount: -500, after: '2026-01-05' } });
  });

  it('says when the latest, or the statement before it, can’t be told', async () => {
    const adminId = await administration('Cannot tell');
    const account = await bankAccount(adminId, 'DE89370400440532013000', 'Main');
    // Two statements of one day without times, neither opening where the other closed.
    await statements(adminId, account, [
      { ref: 'ONE', from: '2026-01-05', to: '2026-01-05', balances: [10000, 9000] },
      { ref: 'TWO', from: '2026-01-05', to: '2026-01-05', balances: [10000, 9500], storedAt: 1000 },
    ]);
    const [latest] = await shown(`bankAccountId=${account}&latest=true`);
    expect(latest?.orderUnknown).toBe(true);

    await statements(adminId, account, [
      { ref: 'NEXT', from: '2026-01-06', to: '2026-01-06', balances: [9000, 9000], storedAt: 2000 },
    ]);
    const [next] = await shown(`bankAccountId=${account}&latest=true`);
    expect(next).toMatchObject({ statementRef: 'NEXT', gap: null, beforeUnknown: true });
    expect(next?.orderUnknown).toBeUndefined();
  });
});
