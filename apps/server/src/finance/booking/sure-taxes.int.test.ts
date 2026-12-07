/**
 * What Whombat books by itself among the tax payments (`sure-taxes.ts`): a waiting payment to or from the tax office whose
 * own words make its answer certain is answered and booked without the owner's press, as that press and *Book* would,
 * and its booking says Whombat booked it:
 * - a VAT refund of an ended quarter, on import, listed and counted from the sure taxes' minor and never below it;
 * - payroll tax paid within its month by a business that runs no payroll in Whombat, for the accountant with its month,
 *   while a business that does runs its payroll here keeps it for the owner's press;
 * - dividend tax for the accountant;
 * - not *Decide later* (a business that keeps its own books), nor in a closed month;
 * - corporate tax that waited before the update, through the hourly catch-up;
 * - *Undo* takes it back on its own day, and the catch-up leaves that payment to the owner from then on;
 * - a salary where no payroll runs in Whombat, for the accountant by its month, while a business that runs its payroll
 *   here, *Decide later* and a party that sends the business invoices leave it to the owner;
 * - money between the business and its own account outside Finance (its own name with its legal form, a bank's savings
 *   product), as an own transfer, *Between my own accounts* first in the menu once taken back;
 * - an app below the salary and transfer minor reads no such sure answer, and the booking without it.
 * Needs Postgres: the answers read the business's chart, VAT periods, payroll entries and closed months, and book
 * through the ledger, the write lock and matching's own transaction.
 */
import {
  betalingskenmerkCheckDigit,
  DUTCH_DIVIDEND_TAX_IBANS,
  DUTCH_TAX_OFFICE_IBANS,
  proposalLine,
} from '@whombat/core/finance';
import { FINANCE_SALARY_TRANSFER_SURE_MINOR, FINANCE_SURE_TAXES_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeBankAccounts, financeBankLines, financeProposals } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';
import { matchStoredBankLines } from './bank-lines';
import { bookSureEverywhere } from './sure-pairs';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall } = kit;

const MINOR = FINANCE_SALARY_TRANSFER_SURE_MINOR;
const SURE_TAXES = FINANCE_SURE_TAXES_MINOR;
const TAX = DUTCH_TAX_OFFICE_IBANS[0] as string;
const DIVIDEND = DUTCH_DIVIDEND_TAX_IBANS[0] as string;

/** A made-up payroll tax reference (tax 6) for a month of 2026. */
function payrollReference(month: string): string {
  const fifteen = `123456786601${month}0`;
  return `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;
}

/** A made-up Dutch account number with fitting check digits. */
function iban(account: number): string {
  const bban = `INGB${String(account).padStart(10, '0')}`;
  const digits = `${bban}NL00`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return `NL${String(98n - (BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
}

/** A made-up corporate tax assessment reference (code 80) for a year ending in `yearDigit`. */
function vpbReference(yearDigit: number): string {
  const fifteen = `123456${yearDigit}18000010`;
  return `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;
}

let seq = 0;

/** A business with its bank account; a BV whose accountant files, unless told otherwise. */
async function business(name: string, over: Record<string, unknown> = {}) {
  const created = await apiCall('finance.administrationsCreate', { body: kit.adminBody(name, over) }, MINOR);
  const adminId = created.administration.id as string;
  seq += 1;
  const bank = await apiCall(
    'finance.bankAccountsUpsert',
    {
      params: { administrationId: adminId },
      body: { iban: iban(7_780_000 + seq), name: 'Checking', currency: 'EUR', accountCode: '1100' },
    },
    MINOR,
  );
  return { adminId, bankAccountId: bank.bankAccount.id as string };
}

type Biz = Awaited<ReturnType<typeof business>>;

/** A payment of the tax office's, stored as a statement stores it (not yet looked at). */
const store = (biz: Biz, amount: number, bookingDate: string, description: string, iban = TAX) =>
  kit.seedBankLine({
    ...biz,
    amount,
    bookingDate,
    counterpartyName: 'Belastingdienst',
    counterpartyIban: iban,
    description,
  });

/** Matching, as an import hands it the lines it stored. */
async function match(...bankLineIds: string[]) {
  await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds });
  await t.services.background.settle();
}

/** A tax payment stored and handed to matching. */
async function imported(biz: Biz, amount: number, bookingDate: string, description: string, iban = TAX) {
  const id = await store(biz, amount, bookingDate, description, iban);
  await match(id);
  return id;
}

async function lineNow(id: string) {
  const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, id));
  if (!line) throw new Error('line');
  const [proposal] = line.proposalId
    ? await db().select().from(financeProposals).where(eq(financeProposals.id, line.proposalId))
    : [];
  return { line, proposal };
}

type Booking = { proposalId: string; sure?: unknown; answer?: unknown; ruleId?: string; undone: boolean };

const booked = async (adminId: string, minor = MINOR) =>
  (await apiCall('finance.bankRuleBooked', { query: { administrationId: adminId } }, minor))
    .bookings as Booking[];

beforeAll(async () => {
  await kit.init();
});

describe('a tax payment whose answer is certain books itself', () => {
  it('books a VAT refund of an ended quarter on import, and lists and counts it from the minor', async () => {
    const biz = await business('Sure Refund');
    // A purchase with €80 of VAT in the third quarter: its return gets that back.
    const party = await kit.seedParty(biz.adminId, 'Voorbeeld Leverancier B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await kit.seedDossier({
      adminId: biz.adminId,
      counterpartyId: party,
      issueDate: '2026-08-10',
      invoiceNumber: 'VL-2026-0810',
      net: 38_095,
      vat: 8_000,
      vatRate: '21',
      supplierName: 'Voorbeeld Leverancier B.V.',
    });
    const purchase = await kit.draftForDossier(dossierId);
    const bought = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: purchase.id,
      expectedVersion: purchase.version,
      idempotencyKey: key(),
    });
    expect(bought.status).toBe('ok');
    const id = await imported(biz, 8_000, '2026-10-12', 'TERUGGAAF NR. 000000000 OB.3EKWART26 (VOORBEELD)');

    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal).toMatchObject({
      status: 'posted',
      madeBy: 'rule',
      description: 'VAT · 2026-Q3',
      origin: { kind: 'answer', answer: 'vat', vatPeriod: '2026-Q3', bookedBy: 'whombat' },
    });

    const listed = (await booked(biz.adminId)).find((b) => b.proposalId === proposal?.id);
    expect(listed).toMatchObject({
      sure: { answer: 'vat', vatPeriod: '2026-Q3', refund: true },
      answer: { answer: 'vat' },
      undone: false,
    });
    expect(listed).not.toHaveProperty('ruleId');
    const query = { query: { administrationId: biz.adminId, limit: 20 } };
    expect((await apiCall('finance.todo', query, MINOR)).ruleBooked).toMatchObject({ count: 1, sure: 1 });

    // An app from before the sure taxes reads neither, and the draft as the owner's own answer.
    const older = SURE_TAXES - 1;
    expect((await booked(biz.adminId, older)).some((b) => b.proposalId === proposal?.id)).toBe(false);
    expect((await apiCall('finance.todo', query, older)).ruleBooked ?? null).toBeNull();
    const asOlder = await apiCall(
      'finance.proposalsGet',
      { params: { proposalId: proposal?.id as string } },
      older,
    );
    expect(asOlder.proposal.origin).toEqual({ kind: 'answer', answer: 'vat', vatPeriod: '2026-Q3' });
  });

  it('books payroll tax paid within its month for the accountant where no payroll runs in Whombat', async () => {
    const biz = await business('Sure Payroll');
    const id = await imported(biz, -186_420, '2026-06-22', payrollReference('06'));

    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal?.origin).toMatchObject({ answer: 'for_accountant', bookedBy: 'whombat' });
    expect(proposal?.description).toBe('Payroll tax · 2026-06');
    expect((await booked(biz.adminId)).find((b) => b.proposalId === proposal?.id)?.sure).toEqual({
      answer: 'for_accountant',
      tax: 'payroll_tax',
      period: '2026-06',
    });
  });

  it('leaves payroll tax no run covers to the owner where payroll runs in Whombat', async () => {
    const biz = await business('Runs Payroll');
    // A payroll run in May booked a little payroll tax: June's run may still come.
    const created = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: biz.adminId,
      kind: 'payroll',
      entryDate: '2026-05-31',
      description: 'Payroll run 2026-05',
      lines: [
        proposalLine('4000', 10_000, { description: 'Wages', vatCode: 'none' }),
        proposalLine('1760', -10_000, { description: 'Payroll tax', vatCode: 'none' }),
      ],
    });
    expect(created.status).toBe('ok');
    if (created.status !== 'ok') return;
    const run = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: created.result.id,
      expectedVersion: created.result.version,
      idempotencyKey: key(),
    });
    expect(run.status).toBe('ok');

    const id = await imported(biz, -186_420, '2026-06-22', payrollReference('06'));
    expect((await lineNow(id)).line.status).toBe('new');
    // To do still offers it in one press.
    const todo = await apiCall(
      'finance.todo',
      { query: { administrationId: biz.adminId, limit: 50 } },
      MINOR,
    );
    const row = (todo.items as { bankLine?: { id: string } | null; sureAnswer?: unknown }[]).find(
      (i) => i.bankLine?.id === id,
    );
    expect(row?.sureAnswer).toMatchObject({ answer: 'for_accountant', tax: 'payroll_tax' });
  });

  it('books dividend tax for the accountant, never with its return number', async () => {
    const biz = await business('Sure Dividend');
    const number = '123456789DIB26051001';
    const id = await imported(biz, -150_000, '2026-06-15', number, DIVIDEND);

    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal?.origin).toMatchObject({ answer: 'for_accountant', bookedBy: 'whombat' });
    expect(proposal?.description).toBe('Dividend tax · 2026-05');
    expect(JSON.stringify(proposal?.lines)).not.toContain(number);
  });

  it('leaves Decide later and a closed month waiting', async () => {
    const own = await business('Own Books', { officialFiler: 'whombat' });
    const later = await imported(own, -186_420, '2026-06-22', payrollReference('06'));
    expect((await lineNow(later)).line.status).toBe('new');

    const closed = await business('Closed Month');
    const done = await apiCall(
      'finance.periodsClose',
      { params: { administrationId: closed.adminId, period: '2026-03' } },
      MINOR,
    );
    expect(done.period).toMatchObject({ status: 'closed' });
    const march = await imported(closed, -186_420, '2026-03-20', payrollReference('03'));
    expect((await lineNow(march)).line.status).toBe('new');

    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(later)).line.status).toBe('new');
    expect((await lineNow(march)).line.status).toBe('new');
  });

  it('books corporate tax that waited before the update through the catch-up, and Undo leaves it to the owner', async () => {
    const biz = await business('Sure Corporate Tax');
    const id = await store(biz, -420_000, '2026-07-31', vpbReference(6));
    // Matched before this release, with nothing to do then: only the catch-up looks at it again.
    await db()
      .update(financeBankLines)
      .set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(financeBankLines.id, id));

    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal?.origin).toMatchObject({
      answer: 'vpb',
      fiscalYear: { from: '2026-01-01', to: '2026-12-31' },
      bookedBy: 'whombat',
    });

    const undo = await apiCall(
      'finance.bankRuleUndo',
      { params: { proposalId: proposal?.id as string }, body: { idempotencyKey: key() } },
      MINOR,
    );
    expect(undo.bankLine).toMatchObject({ id, status: 'new' });
    expect((await booked(biz.adminId)).find((b) => b.proposalId === proposal?.id)).toMatchObject({
      undone: true,
    });

    // The hourly catch-up leaves it where the owner put it, and To do still offers it in one press.
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(id)).line.status).toBe('new');
    const todo = await apiCall(
      'finance.todo',
      { query: { administrationId: biz.adminId, limit: 50 } },
      MINOR,
    );
    const row = (todo.items as { bankLine?: { id: string } | null; sureAnswer?: unknown }[]).find(
      (i) => i.bankLine?.id === id,
    );
    expect(row?.sureAnswer).toMatchObject({ answer: 'vpb' });
  });
});

/** A payment of someone else's, stored as a statement stores it and handed to matching. */
async function paidTo(
  biz: Biz,
  amount: number,
  bookingDate: string,
  party: { name: string; iban: string | null },
  description: string,
) {
  const id = await kit.seedBankLine({
    ...biz,
    amount,
    bookingDate,
    counterpartyName: party.name,
    counterpartyIban: party.iban,
    description,
  });
  await match(id);
  return id;
}

type Row = { bankLine?: { id: string } | null; sureAnswer?: unknown };

/** A line's row in To do, as an app of `minor` reads it. */
async function todoRow(adminId: string, id: string, minor = MINOR) {
  const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } }, minor);
  return (todo.items as Row[]).find((i) => i.bankLine?.id === id);
}

/** Books a payroll run for May with a little payroll tax, as a business that runs its payroll here does. */
async function mayRun(adminId: string) {
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    kind: 'payroll',
    entryDate: '2026-05-31',
    description: 'Payroll run 2026-05',
    lines: [
      proposalLine('4000', 10_000, { description: 'Wages', vatCode: 'none' }),
      proposalLine('1760', -10_000, { description: 'Payroll tax', vatCode: 'none' }),
    ],
  });
  if (created.status !== 'ok') throw new Error(created.status);
  const run = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  expect(run.status).toBe('ok');
}

const SAM = { name: 'Sam Jansen', iban: 'NL20INGB0001234567' };

describe('a salary no payroll run covers', () => {
  it('books itself for the accountant by its month where no payroll runs in Whombat', async () => {
    const biz = await business('Sure Salary');
    const id = await paidTo(biz, -320_000, '2026-06-25', SAM, 'Salaris Juni 2026');

    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal).toMatchObject({
      status: 'posted',
      madeBy: 'rule',
      description: 'Net salary · 2026-06',
      origin: { kind: 'answer', answer: 'for_accountant', bookedBy: 'whombat' },
    });
    const listed = (await booked(biz.adminId)).find((b) => b.proposalId === proposal?.id);
    expect(listed?.sure).toEqual({ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' });
    // An app from before reads the booking by its answer alone.
    const older = (await booked(biz.adminId, MINOR - 1)).find((b) => b.proposalId === proposal?.id);
    expect(older).toMatchObject({ answer: { answer: 'for_accountant' } });
    expect(older).not.toHaveProperty('sure');
  });

  it('stays a question where payroll runs in Whombat', async () => {
    const biz = await business('Salary With Runs');
    await mayRun(biz.adminId);
    const id = await paidTo(biz, -320_000, '2026-06-25', SAM, 'Salaris Juni 2026');
    expect((await lineNow(id)).line.status).toBe('new');
    expect(await todoRow(biz.adminId, id)).not.toHaveProperty('sureAnswer');
  });

  it('waits for the press with Decide later, read only from the minor', async () => {
    const biz = await business('Salary Own Books', { officialFiler: 'whombat' });
    const id = await paidTo(biz, -320_000, '2026-06-25', SAM, 'Salaris Juni 2026');
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(id)).line.status).toBe('new');
    expect((await todoRow(biz.adminId, id))?.sureAnswer).toEqual({
      answer: 'decide_later',
      tax: 'net_salary',
      period: '2026-06',
    });
    // An older app reads no sure answer there rather than one it can't.
    const older = await todoRow(biz.adminId, id, MINOR - 1);
    expect(older).toBeDefined();
    expect(older).not.toHaveProperty('sureAnswer');
  });

  it('never books a salary to a party that sends the business invoices', async () => {
    const biz = await business('Salary Supplier');
    const party = await kit.seedParty(biz.adminId, 'Sam Jansen', { accountCode: '4220', vatCode: 'nl_high' });
    await kit.seedDossier({
      adminId: biz.adminId,
      counterpartyId: party,
      issueDate: '2026-05-10',
      invoiceNumber: 'SJ-0510',
      net: 100_000,
      vat: 21_000,
      vatRate: '21',
      supplierName: 'Sam Jansen',
    });
    const id = await paidTo(biz, -320_000, '2026-06-25', SAM, 'Salaris Juni 2026');
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(id)).line.status).toBe('new');
  });
});

describe('money with the business’s own account outside Finance', () => {
  it('books a deposit from its own name as an own transfer, whatever its words say', async () => {
    const biz = await business('Own Name');
    // Its investment account isn't in Finance; the bank names it by the business's legal name, without an account.
    const id = await paidTo(biz, 4_000_000, '2026-08-18', { name: 'Own Name B.V.', iban: null }, 'Dividend');

    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal).toMatchObject({
      status: 'posted',
      madeBy: 'rule',
      origin: { kind: 'answer', answer: 'own_transfer', bookedBy: 'whombat' },
    });
    const listed = (await booked(biz.adminId)).find((b) => b.proposalId === proposal?.id);
    expect(listed).toMatchObject({ sure: { answer: 'own_transfer' }, answer: { answer: 'own_transfer' } });
    const older = (await booked(biz.adminId, MINOR - 1)).find((b) => b.proposalId === proposal?.id);
    expect(older).toMatchObject({ answer: { answer: 'own_transfer' } });
    expect(older).not.toHaveProperty('sure');

    // Taken back, it waits with its answer first, for the owner alone.
    const undo = await apiCall(
      'finance.bankRuleUndo',
      { params: { proposalId: proposal?.id as string }, body: { idempotencyKey: key() } },
      MINOR,
    );
    expect(undo.bankLine).toMatchObject({ id, status: 'new' });
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(id)).line.status).toBe('new');
    expect((await todoRow(biz.adminId, id))?.sureAnswer).toEqual({ answer: 'own_transfer' });
    expect(await todoRow(biz.adminId, id, MINOR - 1)).not.toHaveProperty('sureAnswer');
    const menu = await apiCall('finance.bankAnswers', { params: { bankLineId: id } }, MINOR);
    expect(menu.choices[0]?.answer).toBe('own_transfer');
  });

  it('books money to a bank’s savings product without an account number, through the catch-up', async () => {
    const biz = await business('Own Savings');
    const savings = { name: 'Zakelijke Oranje Spaarrekening', iban: null };
    const id = await kit.seedBankLine({
      ...biz,
      amount: -2_500_000,
      bookingDate: '2026-09-01',
      counterpartyName: savings.name,
      counterpartyIban: savings.iban,
      description: 'Naar spaarrekening',
    });
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    const { line, proposal } = await lineNow(id);
    expect(line.status).toBe('booked');
    expect(proposal?.origin).toMatchObject({ answer: 'own_transfer', bookedBy: 'whombat' });
  });

  it('leaves money with another business on this Whombat, or under another legal form, to the owner', async () => {
    const biz = await business('Two Forms');
    const other = await business('Two Forms Holding');
    const [otherAccount] = await db()
      .select({ iban: financeBankAccounts.iban })
      .from(financeBankAccounts)
      .where(eq(financeBankAccounts.id, other.bankAccountId));
    const holding = await paidTo(
      biz,
      -500_000,
      '2026-09-02',
      { name: 'Two Forms B.V.', iban: otherAccount?.iban ?? null },
      'Lening',
    );
    const cv = await paidTo(biz, -500_000, '2026-09-03', { name: 'Two Forms C.V.', iban: null }, 'Lening');
    await bookSureEverywhere(t.services, TEST_BURROW_ID);
    expect((await lineNow(holding)).line.status).toBe('new');
    expect((await lineNow(cv)).line.status).toBe('new');
  });
});
