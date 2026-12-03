/**
 * What a draft may book under reverse charge and on the bank, at saving and at posting, and what the VAT return counts
 * of it (docs/architecture/finance.md): a foreign purchase's VAT pair at the purchase's own rate and on its booked
 * euros, every account a bank account books on taken for the bank whatever role the chart gives it, and no account
 * made the bank once the return counts something on it. A statement line is booked only on a ledger account that is
 * still money in the bank. Needs Postgres: drafts, the chart, bank accounts, closed months and the journal are rows,
 * and the return, the settings and the posting checks read them.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeBankLines,
  financeBankStatements,
  financeDocuments,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
/** The first bank account, on the chart's bank account. */
let mainBank = '';
/** A bank account booked on a role-less asset nothing is booked on, as settings allow. */
let cashBank = '';
/** The role-less asset `cashBank` books on. */
const CASH = '1400';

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
  extra: Partial<ProposalLine> = {},
): ProposalLine {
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
    ...extra,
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

const saveBankAccount = (iban: string, accountCode: string, id?: string) =>
  call('PUT', `/administrations/${holding}/bank-accounts`, {
    ...(id ? { id } : {}),
    iban,
    name: `Rekening ${accountCode}`,
    accountCode,
  });

const bankAccount = async (iban: string, accountCode: string) => {
  const res = await saveBankAccount(iban, accountCode);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().bankAccount.id as string;
};

/** Adds or changes one account of the chart, against the chart as it is now. */
const chartEdit = async (account: { code: string; name: string; type: string; role: string | null }) => {
  const chart = await call('GET', `/administrations/${holding}/accounts?limit=200`);
  return call('PUT', `/administrations/${holding}/accounts`, {
    expectedVersion: chart.json().administrationVersion,
    accounts: [account],
  });
};

/** Gives an asset of the chart the bank role. */
const bankRole = (code: string, name: string) => chartEdit({ code, name, type: 'asset', role: 'bank' });

const vat = async (period: string) => {
  const res = await call('GET', `/reports/vat?administrationId=${holding}&period=${period}`);
  expect(res.statusCode, res.body).toBe(200);
  const report = res.json() as {
    rubrics: { rubric: string; base: number | null; vat: number | null }[];
    toReview: { lineId: string; reason: string }[];
  };
  const row = (r: string) => report.rubrics.find((x) => x.rubric === r);
  return {
    '4b': [row('4b')?.base, row('4b')?.vat],
    '5b': row('5b')?.vat,
    toReview: report.toReview,
    closed: (report as { closed?: boolean }).closed,
  };
};

/** A purchase of an EU service under reverse charge, booked on `code`. */
const euService = (code: string) => {
  const rc = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 10000 };
  return [
    line(code, 10000, 0, rc),
    line('1520', 2100, 0, rc),
    line('1530', 0, 2100, rc),
    line('1600', 0, 10000),
  ];
};

/** One statement with one line on a bank account, as an import stores it. */
async function seedBankLine(bankAccountId: string, amount: number): Promise<string> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: 'afschrift.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    bankAccountId,
    documentId,
    statementRef: statementId,
    fromDate: '2027-05-03',
    toDate: '2027-05-03',
    openingBalance: 0,
    closingBalance: amount,
    currency: 'EUR',
    createdAt: now(),
  });
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId: holding,
      bookingDate: '2027-05-03',
      amount,
      currency: 'EUR',
      counterpartyName: null,
      counterpartyIban: null,
      description: 'Overboeking',
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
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
  mainBank = await bankAccount('NL91ABNA0417164300', '1100');
});

describe('a foreign purchase under reverse charge', () => {
  /** $100 at 0.90 is €90.00; its $21 VAT pair at `rate`. */
  const usd = (rate: string) => {
    const fx = (amount: number, at: string) => ({
      sourceCurrency: 'USD',
      sourceAmount: amount,
      fxRate: at,
      fxSource: 'manual' as const,
    });
    const rc = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 9000 };
    const pair = Math.round(2100 * Number(rate));
    return [
      line('4500', 9000, 0, { ...rc, ...fx(10000, '0.90') }),
      line('1520', pair, 0, { ...rc, ...fx(2100, rate) }),
      line('1530', 0, pair, { ...rc, ...fx(2100, rate) }),
      line('1600', 0, 9000, fx(10000, '0.90')),
    ];
  };

  it('is saved with VAT to review and isn’t posted when its pair is at another rate', async () => {
    const other = await draft('2027-04-10', usd('1.00'));
    expect(other.problems).toContain('vat_review');
    const refused = await approve(other.id, other.version);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'proposal_problems',
      problems: ['vat_review'],
    });
    // At the purchase's rate it posts, and the return shows the €18.90 the purchase's rate makes of $21.
    const own = await draft('2027-04-10', usd('0.90'));
    expect(own.problems).toEqual([]);
    expect((await approve(own.id, own.version)).statusCode).toBe(200);
    expect(await vat('2027-Q2')).toMatchObject({ '4b': [9000, 1890], '5b': 1890 });
  });

  it('is charged on its booked euros when its pair is kept in euros, whatever base its lines name', async () => {
    // $100 at 0.90 books €90.00; the lines say the base is €100.00 and the pair names no dollars.
    const named = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 10000 };
    const fx = { sourceCurrency: 'USD', sourceAmount: 10000, fxRate: '0.90', fxSource: 'manual' as const };
    const purchase = (vat: number) => [
      line('4500', 9000, 0, { ...named, ...fx }),
      line('1520', vat, 0, named),
      line('1530', 0, vat, named),
      line('1600', 0, 9000, fx),
    ];
    const claimed = await draft('2027-07-10', purchase(2100));
    expect(claimed.problems).toContain('vat_review');
    const refused = await approve(claimed.id, claimed.version);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'proposal_problems',
      problems: ['vat_review'],
    });
    // 21% of the €90.00 it books posts, and the return's base is those euros, not the base the lines name.
    const booked = await draft('2027-07-10', purchase(1890));
    expect(booked.problems).toEqual([]);
    expect((await approve(booked.id, booked.version)).statusCode).toBe(200);
    expect(await vat('2027-Q3')).toMatchObject({ '4b': [9000, 1890], '5b': 1890 });
  });
});

describe('an account a bank account books on', () => {
  it('isn’t made the bank once the return counts a purchase on it, closed months or not', async () => {
    // A purchase booked on an asset without a role, which is a purchase's base while no bank account books on it.
    const before = await draft('2027-02-10', euService('1000'));
    expect(before.problems).toEqual([]);
    const posted = await approve(before.id, before.version);
    expect(posted.statusCode, posted.body).toBe(200);
    for (const month of ['2027-01', '2027-02', '2027-03'])
      expect((await call('POST', `/administrations/${holding}/periods/${month}/close`)).statusCode).toBe(200);
    const closed = await vat('2027-Q1');
    expect(closed).toMatchObject({ '4b': [10000, 2100], '5b': 2100, toReview: [], closed: true });
    // A new bank account on it, the first one moved onto it, or the chart's bank role: each would take the purchase
    // out of a closed return.
    const added = await saveBankAccount('NL02RABO0123456789', '1000');
    const moved = await saveBankAccount('NL91ABNA0417164300', '1000', mainBank);
    const role = await bankRole('1000', 'Kas');
    for (const [res, field] of [
      [added, 'accountCode'],
      [moved, 'accountCode'],
      [role, 'role'],
    ] as const) {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().error.details).toMatchObject({
        code: 'in_use',
        accountCode: '1000',
        field,
        vatBooked: true,
      });
    }
    expect(await vat('2027-Q1')).toEqual(closed);
    const [kas] = await db()
      .select({ role: financeAccounts.role })
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, '1000')));
    expect(kas?.role).toBeNull();
  });

  it('is made the bank while nothing the return counts is booked on it', async () => {
    cashBank = await bankAccount('NL02RABO0123456789', CASH);
    // A payment booked on an account isn't something the return counts: the chart's bank role may come to it.
    const paid = await draft('2027-04-12', [line('4100', 5000, 0), line('1450', 0, 5000)]);
    expect((await approve(paid.id, paid.version)).statusCode).toBe(200);
    const role = await bankRole('1450', 'Nog te ontvangen bedragen');
    expect(role.statusCode, role.body).toBe(200);
    // And it stops being the bank freely: nothing on it is VAT.
    const back = await chartEdit({
      code: '1450',
      name: 'Nog te ontvangen bedragen',
      type: 'asset',
      role: null,
    });
    expect(back.statusCode, back.body).toBe(200);
  });

  it('stays the bank while the return would start counting what is booked on it', async () => {
    // Turnover the chart put on an account with the bank role: the return counts the bank nowhere.
    const added = await chartEdit({ code: '8500', name: 'Ontvangsten', type: 'revenue', role: 'bank' });
    expect(added.statusCode, added.body).toBe(200);
    const sold = await draft('2027-06-01', [line('1300', 5000, 0), line('8500', 0, 5000)]);
    expect((await approve(sold.id, sold.version)).statusCode).toBe(200);
    const before = await vat('2027-Q2');
    const off = await chartEdit({ code: '8500', name: 'Ontvangsten', type: 'revenue', role: null });
    expect(off.statusCode, off.body).toBe(409);
    expect(off.json().error.details).toMatchObject({
      code: 'in_use',
      accountCode: '8500',
      field: 'role',
      vatBooked: true,
      bank: false,
    });
    expect(await vat('2027-Q2')).toEqual(before);
  });

  it('takes no VAT-coded purchase at saving or posting, whatever role the chart gives it', async () => {
    const saved = await draft('2027-05-10', euService(CASH));
    expect(saved.problems).toContain('vat_review');
    const refused = await approve(saved.id, saved.version);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'proposal_problems' });
    // A plain payment from it is no VAT matter.
    const paid = await draft('2027-05-10', [line('4100', 5000, 0), line(CASH, 0, 5000)]);
    expect(paid.problems).toEqual([]);
  });

  it('books a statement line only while the account is still money in the bank', async () => {
    const first = await seedBankLine(cashBank, -2500);
    const asked = await call('POST', `/bank/lines/${first}/act`, { action: 'propose' });
    expect(asked.statusCode, asked.body).toBe(200);
    const asDrafted = asked.json().proposal as { id: string; version: number };
    // The owner chose the account: a draft nothing else keeps from posting.
    const chosen = await call('PATCH', `/proposals/${asDrafted.id}`, {
      expectedVersion: asDrafted.version,
      lines: [line('4100', 2500, 0), line(CASH, 0, 2500, { bankLineId: first })],
    });
    expect(chosen.statusCode, chosen.body).toBe(200);
    const proposal = chosen.json().proposal as { id: string; version: number; problems: string[] };
    expect(proposal.problems).toEqual([]);
    // The chart changed under the statement: the account is an expense now.
    await db()
      .update(financeAccounts)
      .set({ type: 'expense' })
      .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, CASH)));
    const refused = await approve(proposal.id, proposal.version);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({ code: 'bank_line_mismatch' });
    const [after] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, first));
    expect(after?.status).toBe('proposed');
    // No new draft is made on it either.
    const second = await seedBankLine(cashBank, -1500);
    const none = await call('POST', `/bank/lines/${second}/act`, { action: 'propose' });
    expect(none.statusCode, none.body).toBe(409);
    expect(none.json().error.details).toMatchObject({ missing: ['role:bank'] });
  });
});
