/**
 * The obvious bank answer first and the same answer for the rest, end to end through the commit pipeline:
 * - To do's `sureAnswer` on a waiting bank line (a VAT payment's and a refund's period), omitted below session minor 100;
 * - payroll tax no payroll run covers goes to the accountant with its own month, also paid during that month, and the
 *   press drafts it by its tax and month; omitted below minor 115;
 * - the answer's reply offers the party's other waiting lines (`sameWay`): the same tax with each line's own period,
 *   the same account, never the other direction, an unreadable line or one a document fits, and a salary word that is
 *   the party's own name (“Van Loon”) makes none of its payments a salary; omitted below minor 100;
 * - the owner's yes (`finance.bankAnswerSame`) drafts the listed lines, leaves the rest for the next offer, and is
 *   refused once the answer was taken back;
 * - a new line between two of the business's own accounts is drafted once through transit, and not at all when the
 *   other side's booking already books this account.
 * Needs Postgres: bank lines, drafts, entries and the write lock all run against real rows and the commit pipeline.
 */
import { betalingskenmerkCheckDigit, DUTCH_TAX_OFFICE_IBANS } from '@whombat/core/finance';
import { FINANCE_PAYROLL_TAX_SURE_MINOR, FINANCE_SAME_WAY_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeBankLines, financeProposals } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';
import { matchStoredBankLines } from './bank-lines';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, apiCall } = kit;
const MINOR = FINANCE_SAME_WAY_MINOR;
const TAX = DUTCH_TAX_OFFICE_IBANS[0] as string;

/** A made-up VAT return reference: tax 1, the year's last digit, the period code (21, 24, 27, 30 for Q1…Q4). */
function vatReference(yearDigit: number, periodCode: string): string {
  const fifteen = `123456781${yearDigit}00${periodCode}0`;
  return `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;
}

/** A made-up payroll tax reference (tax 6) for a month. */
function payrollReference(yearDigit: number, month: string): string {
  const fifteen = `123456786${yearDigit}01${month}0`;
  return `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;
}

async function business(name: string) {
  const created = await apiCall('finance.administrationsCreate', { body: kit.adminBody(name) }, MINOR);
  return created.administration.id as string;
}

async function bankAccount(adminId: string, iban: string, name: string, accountCode = '1100') {
  if (accountCode !== '1100') {
    await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await kit.versionOf(adminId),
          accounts: [{ code: accountCode, name, type: 'asset', role: 'bank' }],
        },
      },
      MINOR,
    );
  }
  const res = await apiCall(
    'finance.bankAccountsUpsert',
    { params: { administrationId: adminId }, body: { iban, name, currency: 'EUR', accountCode } },
    MINOR,
  );
  return res.bankAccount.id as string;
}

async function draftOf(bankLineId: string) {
  const rows = await db().select().from(financeProposals).where(eq(financeProposals.bankLineId, bankLineId));
  return rows.find((r) => r.status === 'draft') ?? null;
}

async function statusOf(bankLineId: string) {
  const [row] = await db()
    .select({ status: financeBankLines.status })
    .from(financeBankLines)
    .where(eq(financeBankLines.id, bankLineId));
  return row?.status;
}

beforeAll(async () => {
  await kit.init();
});

describe('the obvious answer first', () => {
  it('puts a VAT payment’s and a refund’s answer on To do’s bank row, only from minor 100', async () => {
    const adminId = await business('Sure Answer Biz');
    const bank = await bankAccount(adminId, 'NL76INGB0007770001', 'Checking');
    const paid = await kit.seedBankLine({
      adminId,
      bankAccountId: bank,
      amount: -10_000,
      bookingDate: '2026-07-20',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX,
      description: vatReference(6, '24'),
    });
    const refund = await kit.seedBankLine({
      adminId,
      bankAccountId: bank,
      amount: 8_000,
      bookingDate: '2026-05-12',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX,
      description: 'TERUGGAAF NR. 000000000 OB.1EKWART26 (VOORBEELD)',
    });
    // Payroll tax with no payroll run booked: an app at this minor reads no sure answer for it (from minor 115 it is
    // the accountant's).
    const payroll = await kit.seedBankLine({
      adminId,
      bankAccountId: bank,
      amount: -3_000,
      bookingDate: '2026-11-28',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX,
      description: payrollReference(6, '10'),
    });
    type Item = { bankLine?: { id: string } | null; sureAnswer?: unknown };
    const rowOf = (items: Item[], id: string) => items.find((i) => i.bankLine?.id === id);

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(rowOf(todo.items, paid)?.sureAnswer).toEqual({
      answer: 'vat',
      vatPeriod: '2026-Q2',
      refund: false,
    });
    expect(rowOf(todo.items, refund)?.sureAnswer).toEqual({
      answer: 'vat',
      vatPeriod: '2026-Q1',
      refund: true,
    });
    expect(rowOf(todo.items, payroll)).toBeDefined();
    expect(rowOf(todo.items, payroll)).not.toHaveProperty('sureAnswer');

    const older = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR - 1);
    expect(rowOf(older.items, paid)).toBeDefined();
    expect(rowOf(older.items, paid)).not.toHaveProperty('sureAnswer');
  });
});

describe('payroll tax without a payroll run', () => {
  it('goes to the accountant with its own month, paid during that month too, from minor 115', async () => {
    const adminId = await business('Payroll Tax Biz');
    const bank = await bankAccount(adminId, 'NL22INGB0007770009', 'Checking');
    const tax = (bookingDate: string, description: string) =>
      kit.seedBankLine({
        adminId,
        bankAccountId: bank,
        amount: -186_420,
        bookingDate,
        counterpartyName: 'Belastingdienst',
        counterpartyIban: TAX,
        description,
      });
    // June's paid with the salaries on 22 June, before the month ended; May's paid on 9 June.
    const june = await tax('2026-06-22', payrollReference(6, '06'));
    const may = await tax('2026-06-09', payrollReference(6, '05'));
    type Item = { bankLine?: { id: string } | null; sureAnswer?: { answer: string } };
    const rowOf = (items: Item[], id: string) => items.find((i) => i.bankLine?.id === id);
    const query = { query: { administrationId: adminId } };

    const todo = await apiCall('finance.todo', query, FINANCE_PAYROLL_TAX_SURE_MINOR);
    expect(rowOf(todo.items, june)?.sureAnswer).toEqual({
      answer: 'for_accountant',
      tax: 'payroll_tax',
      period: '2026-06',
    });
    expect(rowOf(todo.items, may)?.sureAnswer).toEqual({
      answer: 'for_accountant',
      tax: 'payroll_tax',
      period: '2026-05',
    });

    // An older app reads only dividend tax there: no sure answer rather than one it can't read.
    const older = await apiCall('finance.todo', query, FINANCE_PAYROLL_TAX_SURE_MINOR - 1);
    expect(rowOf(older.items, june)).toBeDefined();
    expect(rowOf(older.items, june)).not.toHaveProperty('sureAnswer');

    // The press drafts it for the accountant by its tax and month, never with the reference.
    const pressed = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: june }, body: { answer: 'for_accountant', expectedDraft: null } },
      FINANCE_PAYROLL_TAX_SURE_MINOR,
    );
    const draft = await draftOf(june);
    expect(draft?.origin).toMatchObject({ kind: 'answer', answer: 'for_accountant' });
    expect(draft?.description).toContain('2026-06');
    expect(draft?.description).not.toContain(payrollReference(6, '06'));
    // May's payroll tax waits with the same tax and is offered the same answer.
    expect(pressed.sameWay).toMatchObject({ tax: 'payroll_tax', bankLineIds: [may], waiting: 1 });
  });
});

describe('the same answer for the rest', () => {
  it('offers the same tax with each line’s own period, and the yes drafts what it listed', async () => {
    const adminId = await business('Same Way Tax Biz');
    const bank = await bankAccount(adminId, 'NL49INGB0007770002', 'Checking');
    const tax = (amount: number, bookingDate: string, description: string) =>
      kit.seedBankLine({
        adminId,
        bankAccountId: bank,
        amount,
        bookingDate,
        counterpartyName: 'Belastingdienst',
        counterpartyIban: TAX,
        description,
      });
    const q1 = await tax(-10_000, '2026-04-20', vatReference(6, '21'));
    const q2 = await tax(-8_000, '2026-07-21', vatReference(6, '24'));
    const q3 = await tax(-5_000, '2026-10-20', vatReference(6, '27'));
    // Not offered: payroll tax, a line whose tax doesn't read, and a refund (money the other way).
    const payroll = await tax(-3_000, '2026-11-28', payrollReference(6, '10'));
    const unread = await tax(-2_000, '2026-08-03', 'Betaling aanslag');
    const refund = await tax(1_000, '2026-08-04', 'TERUGGAAF NR. 000000000 OB.2EKWART26');

    const answered = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: q1 }, body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null } },
      MINOR,
    );
    expect(answered.sameWay).toMatchObject({
      bankLineId: q1,
      answer: { answer: 'vat' },
      tax: 'vat',
      bankLineIds: [q2, q3],
      waiting: 2,
    });

    // The yes listing only one of them drafts that one, and offers the other next.
    const first = await apiCall(
      'finance.bankAnswerSame',
      { params: { bankLineId: q1 }, body: { answer: { answer: 'vat' }, bankLineIds: [q2] } },
      MINOR,
    );
    expect(first).toMatchObject({ done: 1, refused: [], left: 1, next: { bankLineIds: [q3], waiting: 1 } });
    expect((await draftOf(q2))?.origin).toMatchObject({
      kind: 'answer',
      answer: 'vat',
      vatPeriod: '2026-Q2',
    });
    expect((await draftOf(q2))?.description).not.toContain(vatReference(6, '24'));

    const second = await apiCall(
      'finance.bankAnswerSame',
      {
        params: { bankLineId: q1 },
        body: { answer: { answer: 'vat' }, bankLineIds: [q3, payroll, unread, refund] },
      },
      MINOR,
    );
    expect(second).toEqual({ done: 1, refused: [], left: 0 });
    expect((await draftOf(q3))?.origin).toMatchObject({ vatPeriod: '2026-Q3' });
    for (const id of [payroll, unread, refund]) expect(await statusOf(id)).toBe('new');

    // Taken back: the answered line's draft is gone, so an offer still on screen is refused.
    const q1Draft = await draftOf(q1);
    await apiCall(
      'finance.proposalsReject',
      { params: { proposalId: q1Draft?.id as string }, body: { expectedVersion: q1Draft?.version } },
      MINOR,
    );
    await expect(
      apiCall(
        'finance.bankAnswerSame',
        { params: { bankLineId: q1 }, body: { answer: { answer: 'vat' }, bankLineIds: [payroll] } },
        MINOR,
      ),
    ).rejects.toMatchObject({ extra: { details: { reason: 'same_way_changed' } } });
  });

  it('takes the party by account, or by name without one, never a provider’s, nor a line a document fits', async () => {
    const adminId = await business('Same Way Party Biz');
    const bank = await bankAccount(adminId, 'NL22INGB0007770003', 'Checking');
    const pay = (over: { amount?: number; bookingDate: string; name: string; iban: string | null }) =>
      kit.seedBankLine({
        adminId,
        bankAccountId: bank,
        amount: over.amount ?? -1_210,
        bookingDate: over.bookingDate,
        counterpartyName: over.name,
        counterpartyIban: over.iban,
        description: 'Maandelijkse betaling',
      });
    const host = { name: 'Voorbeeld Hosting B.V.', iban: 'NL91ABNA0417164300' };
    const a = await pay({ ...host, bookingDate: '2026-03-05' });
    const b = await pay({ ...host, bookingDate: '2026-04-05' });
    const otherAccount = await pay({ ...host, iban: 'NL39RABO0300065264', bookingDate: '2026-05-05' });
    const moneyIn = await pay({ ...host, amount: 500, bookingDate: '2026-05-06' });
    const fitted = await pay({ ...host, amount: -2_420, bookingDate: '2026-06-05' });
    await kit.seedDossier({
      adminId,
      issueDate: '2026-06-01',
      invoiceNumber: 'VH-2026-06',
      net: 2_000,
      vat: 420,
      vatRate: '21',
      supplierName: host.name,
    });

    const answered = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: a }, body: { answer: 'decide_later', expectedDraft: null } },
      MINOR,
    );
    expect(answered.sameWay).toMatchObject({
      answer: { answer: 'decide_later' },
      tax: null,
      bankLineIds: [b],
    });
    expect(answered.sameWay.bankLineIds).not.toEqual(expect.arrayContaining([otherAccount, moneyIn, fitted]));

    // By name when the line has no account.
    const saving = { name: 'Voorbeeld Spaardoel', iban: null };
    const s1 = await pay({ ...saving, bookingDate: '2026-03-10' });
    const s2 = await pay({ ...saving, bookingDate: '2026-04-10' });
    const withAccount = await pay({ ...saving, iban: 'NL20INGB0001234567', bookingDate: '2026-04-11' });
    const byName = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: s1 }, body: { answer: 'for_accountant', expectedDraft: null } },
      MINOR,
    );
    expect(byName.sameWay?.bankLineIds).toEqual([s2]);
    expect(byName.sameWay?.bankLineIds).not.toContain(withAccount);

    // A provider collected it: whom it was for isn't sure, so no offer.
    const shop = { name: 'Voorbeeld Winkel via Stichting Mollie Payments', iban: 'NL86INGB0002445588' };
    const m1 = await pay({ ...shop, bookingDate: '2026-03-12' });
    await pay({ ...shop, bookingDate: '2026-04-12' });
    const provider = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: m1 }, body: { answer: 'decide_later', expectedDraft: null } },
      MINOR,
    );
    expect(provider).not.toHaveProperty('sameWay');

    // A salary word that is the party's own name makes none of its payments a salary: they go together.
    const loon = { name: 'Van Loon Installatie', iban: 'NL69INGB0123456789' };
    const l1 = await pay({ ...loon, bookingDate: '2026-05-14' });
    const l2 = await kit.seedBankLine({
      adminId,
      bankAccountId: bank,
      amount: -1_210,
      bookingDate: '2026-06-14',
      counterpartyName: loon.name,
      counterpartyIban: loon.iban,
      description: 'Van Loon juni 2026',
    });
    const byLoon = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: l1 }, body: { answer: 'decide_later', expectedDraft: null } },
      MINOR,
    );
    expect(byLoon.sameWay?.bankLineIds).toEqual([l2]);

    // Below minor 100 the reply never carries an offer.
    const older = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: b }, body: { answer: 'decide_later', expectedDraft: null } },
      MINOR - 1,
    );
    expect(older).not.toHaveProperty('sameWay');
  });
});

describe('transfers between the business’s own accounts', () => {
  it('drafts each side once through transit, and not a side the other’s booking already books', async () => {
    const adminId = await business('Own Transfer Biz');
    const checkingIban = 'NL92INGB0007770004';
    const savingsIban = 'NL71ABNA0555000011';
    const checking = await bankAccount(adminId, checkingIban, 'Checking');
    const savings = await bankAccount(adminId, savingsIban, 'Savings', '1110');

    const out = await kit.seedBankLine({
      adminId,
      bankAccountId: checking,
      amount: -50_000,
      bookingDate: '2026-03-10',
      counterpartyName: 'Spaarrekening',
      counterpartyIban: savingsIban,
    });
    const into = await kit.seedBankLine({
      adminId,
      bankAccountId: savings,
      amount: 50_000,
      bookingDate: '2026-03-11',
      counterpartyName: 'Betaalrekening',
      counterpartyIban: checkingIban,
    });
    expect(await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [out] })).toEqual({
      drafts: 1,
      questions: 0,
    });
    expect(await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [into] })).toEqual(
      {
        drafts: 1,
        questions: 0,
      },
    );
    const codes = async (id: string) => {
      const draft = await draftOf(id);
      expect(draft?.origin).toEqual({ kind: 'own_transfer' });
      return draft?.lines.map((l) => [l.accountCode, l.debit, l.credit]);
    };
    expect(await codes(out)).toEqual([
      ['1100', 0, 50_000],
      ['1190', 50_000, 0],
    ]);
    expect(await codes(into)).toEqual([
      ['1110', 50_000, 0],
      ['1190', 0, 50_000],
    ]);
    // Matched again: nothing more.
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [out, into] }),
    ).toEqual({ drafts: 0, questions: 0 });

    // The savings side booked by hand straight against checking: the checking side isn't drafted again.
    const booked = await kit.seedBankLine({
      adminId,
      bankAccountId: savings,
      amount: 20_000,
      bookingDate: '2026-04-02',
      counterpartyIban: checkingIban,
    });
    const created = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      kind: 'bank',
      entryDate: '2026-04-02',
      description: 'Naar spaarrekening',
      bankLineId: booked,
      lines: [{ ...line('1110', 20_000, 0), bankLineId: booked }, line('1100', 0, 20_000)],
    });
    if (created.status !== 'ok') throw new Error(`create failed: ${JSON.stringify(created)}`);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: created.result.id,
      expectedVersion: created.result.version,
      idempotencyKey: kit.key(),
    });
    if (approved.status !== 'ok') throw new Error(`approve failed: ${JSON.stringify(approved)}`);
    const other = await kit.seedBankLine({
      adminId,
      bankAccountId: checking,
      amount: -20_000,
      bookingDate: '2026-04-02',
      counterpartyIban: savingsIban,
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [other] }),
    ).toEqual({
      drafts: 0,
      questions: 0,
    });
    expect(await draftOf(other)).toBeNull();
  });
});

function line(accountCode: string, debit: number, credit: number) {
  return {
    accountCode,
    debit,
    credit,
    description: 'Overboeking',
    vatCode: 'none' as const,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null as string | null,
  };
}
