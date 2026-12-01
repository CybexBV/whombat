/**
 * Finance's reports read one moment of the books (docs/architecture/finance.md, Reports): a trial balance's sums and
 * the accounts they are shown under, a ledger page's opening and lines, the chart and the version a change is sent
 * with, and everything in a CSV file. A booking or a chart change that lands while a report reads is in all of it or
 * in none. A ledger file holds every line of the span, or is refused when there are more than one file holds.
 * Needs Postgres: the reports add up journal lines in SQL inside repeatable-read transactions, and the test lands a
 * write between two of a report's reads through the real database client.
 */
import { newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { drizzleFor, type Sql } from '../../db/client';
import { burrows, financeAccounts, financeAdministrations, principals } from '../../db/schema/index';
import type { HandlerContext } from '../../routes/define';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeRoutes } from '../routes/index';
import type { AdministrationRow } from '../views';
import { generalLedger, trialBalance } from './balances';
import { financeCsv } from './csv';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let adminId = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

async function administration(): Promise<AdministrationRow> {
  const [row] = await t.services.db
    .select()
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  if (!row) throw new Error('no administration');
  return row;
}

async function account(code: string) {
  const [row] = await t.services.db
    .select()
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, code)));
  return row ?? null;
}

/** Balanced entries written straight into the journal in one transaction, as one posting run leaves them. */
async function entries(
  list: { day: string; lines: { code: string; debit: number; credit: number }[] }[],
): Promise<void> {
  const ids = new Map(
    (await t.services.db.select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId))).map(
      (a) => [a.code, a.id],
    ),
  );
  await t.services.sql.begin(async (tx) => {
    for (const { day, lines } of list) {
      const entryId = newId('financeEntry');
      const [{ next }] = (await tx`
        select coalesce(max(number), 0) + 1 as next from finance_entries where admin_id = ${adminId}
      `) as unknown as [{ next: number }];
      await tx`
        insert into finance_entries (id, burrow_id, admin_id, number, entry_date, kind, description, line_count, at)
        values (${entryId}, ${TEST_BURROW_ID}, ${adminId}, ${next}, ${day}, 'memorial', 'Test', ${lines.length},
          now())
      `;
      for (const [i, l] of lines.entries())
        await tx`
          insert into finance_lines (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description)
          values (${newId('financeLine')}, ${TEST_BURROW_ID}, ${entryId}, ${adminId}, ${i + 1},
            ${ids.get(l.code) as string}, ${l.debit}, ${l.credit}, 'Test')
        `;
    }
  });
}

const pair = (day: string, debit: string, credit: string, amount: number) => ({
  day,
  lines: [
    { code: debit, debit: amount, credit: 0 },
    { code: credit, debit: 0, credit: amount },
  ],
});

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', {
    name: 'Snapshot',
    legalName: 'Voorbeeld Holding B.V.',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2027-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  adminId = made.json().administration.id;
  await entries([
    pair('2027-01-10', '4200', '1100', 10000),
    pair('2027-02-10', '4200', '1100', 20000),
    pair('2027-02-20', '1100', '8000', 50000),
  ]);
});

describe('one moment of the books', () => {
  it('shows a trial balance’s sums under the accounts as they were when it summed', async () => {
    const before = await trialBalance(t.services.db, await administration(), '2027-02-01', '2027-02-28');
    const version = (await call('GET', `/administrations/${adminId}`)).json().administration.version;
    // The chart changes right after the sums are read: a new name and reporting code for 4200.
    const paused = drizzleFor(
      afterFirst(
        t.services.sql,
        (q) => q.includes('sum(') && q.includes('"finance_lines"'),
        async () => {
          const res = await call('PUT', `/administrations/${adminId}/accounts`, {
            expectedVersion: version,
            accounts: [{ code: '4200', name: 'Kantoor', type: 'expense', rgsCode: 'WBedKanKan' }],
          });
          expect(res.statusCode, res.body).toBe(200);
        },
      ),
    );
    expect(await trialBalance(paused, await administration(), '2027-02-01', '2027-02-28')).toEqual(before);
    const after = await trialBalance(t.services.db, await administration(), '2027-02-01', '2027-02-28');
    expect(after.rows.find((r) => r.code === '4200')).toMatchObject({
      name: 'Kantoor',
      rgsCode: 'WBedKanKan',
    });
  });

  it('adds up a ledger page’s opening and lines from the same moment', async () => {
    const bank = await account('1100');
    if (!bank) throw new Error('no bank account');
    const span = { from: '2027-02-01', to: '2027-02-28', limit: 50 };
    const none = async () => new Map<string, string>();
    const before = await generalLedger(t.services.db, await administration(), bank, span, none);
    // One run posts a January payment (the page's opening) and a February one (its lines) together.
    const paused = drizzleFor(
      afterFirst(
        t.services.sql,
        (q) => q.includes('sum(') && q.includes('"finance_lines"'),
        async () =>
          entries([pair('2027-01-20', '4200', '1100', 7000), pair('2027-02-25', '4200', '1100', 3000)]),
      ),
    );
    expect(await generalLedger(paused, await administration(), bank, span, none)).toEqual(before);
    const after = await generalLedger(t.services.db, await administration(), bank, span, none);
    expect(after.opening).toBe(before.opening - 7000);
    expect(after.rows.at(-1)?.balance).toBe((before.rows.at(-1)?.balance ?? 0) - 10000);
  });

  it('answers the chart with the version it was read at', async () => {
    const route = financeRoutes.find((r) => r.endpoint.id === 'finance.accountsList');
    if (!route) throw new Error('no route');
    const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [principal] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    const list = (services: typeof t.services) =>
      route.handler({
        params: { burrow: 'burrow-hq', administrationId: adminId },
        query: { limit: 200 },
        body: {},
        auth: { account: null },
        access: { burrow, principal },
        services,
      } as unknown as HandlerContext<typeof route.endpoint>);
    const before = (await list(t.services)) as {
      administrationVersion: number;
      accounts: { code: string }[];
    };
    // Another device adds an account right after this one read the version.
    const paused = drizzleFor(
      afterFirst(
        t.services.sql,
        (q) => q.includes('from "finance_administrations"'),
        async () => {
          const res = await call('PUT', `/administrations/${adminId}/accounts`, {
            expectedVersion: before.administrationVersion,
            accounts: [{ code: '4999', name: 'Nieuw', type: 'expense' }],
          });
          expect(res.statusCode, res.body).toBe(200);
        },
      ),
    );
    const read = (await list({ ...t.services, db: paused } as typeof t.services)) as typeof before;
    expect(read).toEqual(before);
    expect(read.accounts.map((a) => a.code)).not.toContain('4999');
  });

  it('writes a CSV file of one moment', async () => {
    const today = '2027-12-31';
    const query = { report: 'ledger' as const, accountCode: '4200', from: '2027-02-01', to: '2027-02-28' };
    const before = await financeCsv(t.services.db, await administration(), query, today);
    const paused = drizzleFor(
      afterFirst(
        t.services.sql,
        (q) => q.includes('sum(') && q.includes('"finance_lines"'),
        async () =>
          entries([pair('2027-01-25', '4200', '1100', 1100), pair('2027-02-26', '4200', '1100', 2200)]),
      ),
    );
    expect(await financeCsv(paused, await administration(), query, today)).toEqual(before);
  });
});

describe('a ledger file', () => {
  it('holds every line of a long ledger', { timeout: 120_000 }, async () => {
    // 50,001 entries of two one-cent lines each on 4310: 100,002 lines, more than the one page the file used to read.
    const [cents] = await t.services.db
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, '4310')));
    const m = 50_001;
    const prefix = newId('financeEntry');
    await t.services.sql.begin(async (tx) => {
      const [{ next }] = (await tx`
        select coalesce(max(number), 0) as next from finance_entries where admin_id = ${adminId}
      `) as unknown as [{ next: number }];
      await tx`
        insert into finance_entries (id, burrow_id, admin_id, number, entry_date, kind, description, line_count, at)
        select ${prefix} || '-' || g, ${TEST_BURROW_ID}, ${adminId}, ${next}::int + g, '2027-03-15', 'memorial',
          'Cent', 2, now()
        from generate_series(1, ${m}::int) as g
      `;
      await tx`
        insert into finance_lines (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description)
        select ${prefix} || '-' || g || '-' || k, ${TEST_BURROW_ID}, ${prefix} || '-' || g, ${adminId}, k,
          ${cents?.id as string}, case when k = 1 then 1 else 0 end, case when k = 2 then 1 else 0 end, 'Cent'
        from generate_series(1, ${m}::int) as g, generate_series(1, 2) as k
      `;
    });
    const query = { report: 'ledger' as const, accountCode: '4310', from: '2027-03-01', to: '2027-03-31' };
    const { csv } = await financeCsv(t.services.db, await administration(), query, '2027-12-31');
    // A header, the opening and every line.
    expect(csv.trimEnd().split(/\r?\n/)).toHaveLength(2 * m + 2);
  });

  it('is refused rather than cut when the span has more lines than a file holds', async () => {
    const query = { report: 'ledger' as const, accountCode: '1100', from: '2027-01-01', to: '2027-02-28' };
    const limits = { pageRows: 2, maxRows: 4 };
    const whole = await financeCsv(t.services.db, await administration(), query, '2027-12-31', {
      pageRows: 2,
      maxRows: 50,
    });
    const rows = whole.csv.trimEnd().split(/\r?\n/).length - 2;
    expect(rows).toBeGreaterThan(4);
    await expect(
      financeCsv(t.services.db, await administration(), query, '2027-12-31', limits),
    ).rejects.toMatchObject({ extra: { details: { code: 'too_large' } } });
    const journal = { report: 'journal' as const, from: '2027-01-01', to: '2027-02-28' };
    await expect(
      financeCsv(t.services.db, await administration(), journal, '2027-12-31', limits),
    ).rejects.toMatchObject({ extra: { details: { code: 'too_large' } } });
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
