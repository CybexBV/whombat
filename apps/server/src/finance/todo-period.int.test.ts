/**
 * To do beside the filter to one VAT period (*Only what Q4 needs*), and the next return's line that counts what that
 * filter lists:
 * - a supplier's card shows only when an invoice it stands for books in that period;
 * - documents from before the books (their own group, or someone's draft of one in *Needs a look*) never show beside
 *   it, nor count on the next return's line;
 * - a payment waits under its invoice only when the period holds the invoice, else it has a row of its own there, and
 *   the next return's line counts it so;
 * - an invoice a card covers counts once on that line, also when a question about it is a row of the list;
 * - a question about one business's payment of another's invoice is dated by the payment;
 * - a payment of an invoice from before the books never waits for that invoice.
 * Needs Postgres: the cards, the drafts the commit pipeline made, the documents' booking days and the payments' pairs
 * are read together in To do's one snapshot.
 */
import { type FinanceTodoList, newId, type SupplierChoiceRecord } from '@whombat/core';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeTodo, TODO_SCAN } from './todo';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, apiCall, adminBody, seedParty, seedDossier, draftForDossier, seedBankLine } = kit;

/** The box's day: Q4 2026's return is the next one. */
const TODAY = '2026-12-05';

beforeAll(() => kit.init());

async function business(name: string) {
  const made = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, { vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }] }),
  });
  return made.administration.id as string;
}

const todo = (administrationId: string, query: Record<string, unknown> = {}): Promise<FinanceTodoList> =>
  financeTodo(
    db(),
    TEST_BURROW_ID,
    { administrationId, limit: 100, ...query },
    SESSION_PROTOCOL.minor,
    true,
    TODAY,
  );

const keys = (list: FinanceTodoList) => list.items.map((i) => i.key);
const cardsOf = (list: FinanceTodoList) => (list.supplierCards ?? []).map((c) => c.counterpartyId).sort();

/** A supplier's invoice from abroad without VAT, drafted by Whombat on the suspense account. */
async function draftedInvoice(adminId: string, counterpartyId: string, issueDate: string, n: string) {
  const id = await seedDossier({
    adminId,
    counterpartyId,
    issueDate,
    invoiceNumber: `IE-${n}`,
    net: 10_000,
    vat: 0,
    vatRate: '0',
    supplierName: 'Example Cloud Ltd',
    supplierVatId: 'IE0000000AB',
  });
  await draftForDossier(id);
  return id;
}

describe('a supplier’s card beside the period filter', () => {
  it('keeps ready counts and individual supplier drafts within one business and return', async () => {
    const admin = await business('ReviewOne');
    const other = await business('ReviewTwo');
    const party = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const second = await seedParty(other, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const wanted = await draftedInvoice(admin, party, '2026-05-04', 'R1');
    await draftedInvoice(admin, party, '2026-11-04', 'R2');
    await draftedInvoice(other, second, '2026-05-04', 'R3');
    const review = await todo(admin, { period: '2026-Q2', individual: true });
    expect(cardsOf(review)).toEqual([]);
    expect(review.items.map((i) => i.dossier?.id)).toEqual([wanted]);
    expect(review.counts.ready + review.counts.choice + review.counts.look).toBe(1);
    expect(review.setup).toBeUndefined();
    expect(review.vatLines).toBeUndefined();
    expect(cardsOf(await todo(admin, { period: '2026-Q2' }))).toEqual([party]);
  });
  it('shows only when an invoice it stands for books in that period', async () => {
    const admin = await business('PeriodCards');
    const spring = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const autumn = await seedParty(admin, 'Example Hosting Ltd', { country: 'IE', vatId: 'IE0000000CD' });
    await draftedInvoice(admin, spring, '2026-05-04', 'S1');
    await draftedInvoice(admin, spring, '2026-05-05', 'S2');
    await draftedInvoice(admin, autumn, '2026-11-03', 'A1');

    expect(cardsOf(await todo(admin))).toEqual([spring, autumn].sort());
    expect(cardsOf(await todo(admin, { period: '2026-Q4' }))).toEqual([autumn]);
    expect(cardsOf(await todo(admin, { period: '2026-Q2' }))).toEqual([spring]);

    // Once chosen, the card stands for the supplier's drafts made from the choice, back in the list.
    const record: SupplierChoiceRecord = {
      choice: 'software',
      accountCode: '4220',
      vatCode: null,
      reverseChargeRate: null,
      at: new Date().toISOString(),
    };
    await db()
      .update(financeCounterparties)
      .set({ supplierChoice: { [admin]: record } })
      .where(eq(financeCounterparties.id, spring));
    const q2 = await todo(admin, { period: '2026-Q2' });
    expect(q2.supplierCards?.find((c) => c.counterpartyId === spring)?.chosen?.choice).toBe('software');
    expect(cardsOf(await todo(admin, { period: '2026-Q4' }))).toEqual([autumn]);
  });
});

describe('documents from before the books beside the period filter', () => {
  it('leave their group out, as they book in none of the books’ returns', async () => {
    const admin = await business('PeriodBefore');
    const party = await seedParty(admin, 'Voorbeeld Leverancier B.V.');
    const old = await seedDossier({
      adminId: admin,
      counterpartyId: party,
      issueDate: '2025-12-10',
      invoiceNumber: 'OLD-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const all = await todo(admin);
    expect(all.beforeStart?.map((g) => [g.administrationId, g.count])).toEqual([[admin, 1]]);
    const q4 = await todo(admin, { period: '2026-Q4' });
    expect(q4.beforeStart).toBeUndefined();
    expect(keys(q4)).not.toContain(`d:${old}`);
  });

  it('leave out one whose draft someone dated in the period, which stays in Needs a look without it', async () => {
    const admin = await business('PeriodBeforeDraft');
    const party = await seedParty(admin, 'Voorbeeld Leverancier B.V.');
    const old = await seedDossier({
      adminId: admin,
      counterpartyId: party,
      issueDate: '2026-11-02',
      invoiceNumber: 'OLD-2',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const draft = await draftForDossier(old);
    // The invoice turns out to be from before the books; someone's draft of it is dated in Q4.
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, old));
    if (!row) throw new Error('no dossier');
    await db()
      .update(financeDossiers)
      .set({ fields: { ...row.fields, issueDate: '2025-12-28' } })
      .where(eq(financeDossiers.id, old));
    await db()
      .update(financeProposals)
      .set({ madeBy: 'person', edited: true, entryDate: '2026-11-05' })
      .where(eq(financeProposals.id, draft.id));

    // Without the filter it stays theirs, in Needs a look, not in the group to set aside.
    const all = await todo(admin);
    expect(all.items.find((i) => i.key === `p:${draft.id}`)?.group).toBe('look');
    expect(all.beforeStart ?? []).toEqual([]);
    expect(all.vatLines?.find((l) => l.administrationId === admin)).toMatchObject({
      period: '2026-Q4',
      documents: 0,
    });
    const q4 = await todo(admin, { period: '2026-Q4' });
    expect(q4.items.filter((i) => i.key === `p:${draft.id}` || i.dossier?.id === old)).toEqual([]);
  });
});

describe('a payment in another period than its invoice', () => {
  it('waits under the invoice only where the period holds the invoice, and the next return counts it', async () => {
    const admin = await business('PeriodPayment');
    const party = await seedParty(admin, 'Voorbeeld Leverancier B.V.');
    const invoice = await seedDossier({
      adminId: admin,
      counterpartyId: party,
      issueDate: '2026-09-20',
      invoiceNumber: 'SEP-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    await db().update(financeDossiers).set({ status: 'needs_review' }).where(eq(financeDossiers.id, invoice));
    const bank = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: admin },
      body: { iban: 'NL91ABNA0417164300', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    });
    const payment = await seedBankLine({
      adminId: admin,
      bankAccountId: bank.bankAccount.id,
      amount: -12_100,
      bookingDate: '2026-10-05',
      counterpartyName: 'Voorbeeld Leverancier B.V.',
      description: 'Factuur SEP-1',
    });

    const all = await todo(admin);
    expect(keys(all)).not.toContain(`b:${payment}`);
    expect(all.items.find((i) => i.key === `d:${invoice}`)?.paymentsHere).toBe(1);

    // Q4 holds the payment and not the invoice: the payment has its own row there.
    const q4 = await todo(admin, { period: '2026-Q4' });
    expect(keys(q4)).toEqual([`b:${payment}`]);
    expect(q4.counts).toEqual(all.counts);
    expect(all.vatLines?.find((l) => l.administrationId === admin)).toMatchObject({
      period: '2026-Q4',
      documents: 0,
      bankLines: 1,
    });

    // Q3 holds the invoice: the payment waits under it as without a filter.
    const q3 = await todo(admin, { period: '2026-Q3' });
    expect(keys(q3)).toEqual([`d:${invoice}`]);
    expect(q3.items[0]?.paymentsHere).toBe(1);
    const review = await todo(admin, { period: '2026-Q3', individual: true });
    expect(keys(review)).toEqual([`d:${invoice}`]);
    expect(review.items[0]?.paymentsHere ?? 0).toBe(0);
    expect(review.items[0]?.pair).toBeUndefined();
  });
});

describe('the next return’s line', () => {
  it('counts an invoice a card covers once, also when a question about it is a row', async () => {
    const admin = await business('PeriodOnce');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const asked = await draftedInvoice(admin, cloud, '2026-11-03', 'O1');
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: asked,
        adminId: admin,
        reason: 'amounts_mismatch',
        status: 'open',
        dossierVersion: 1,
        createdAt: new Date(),
      });
    const list = await todo(admin);
    expect(list.supplierCards?.find((c) => c.counterpartyId === cloud)?.documents).toBe(1);
    expect(list.items.filter((i) => i.dossier?.id === asked)).toHaveLength(1);
    expect(list.vatLines?.find((l) => l.administrationId === admin)?.documents).toBe(1);
  });
});

async function bankAccount(adminId: string, iban: string) {
  const made = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: { iban, name: 'Checking', currency: 'EUR', accountCode: '1100' },
  });
  return made.bankAccount.id as string;
}

describe('a question about one business’s payment of another’s invoice', () => {
  it('books in the payment’s period, not the invoice’s', async () => {
    const billed = await business('PaidForBilled');
    const payer = await business('PaidForPayer');
    const party = await seedParty(billed, 'Voorbeeld Leverancier B.V.');
    // A March invoice, booked; the other business paid it in April.
    const invoice = await seedDossier({
      adminId: billed,
      counterpartyId: party,
      issueDate: '2026-03-10',
      invoiceNumber: 'MAR-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    await db().update(financeDossiers).set({ status: 'booked' }).where(eq(financeDossiers.id, invoice));
    const payment = await seedBankLine({
      adminId: payer,
      bankAccountId: await bankAccount(payer, 'NL20INGB0001234567'),
      amount: -12_100,
      bookingDate: '2026-04-08',
      counterpartyName: 'Voorbeeld Leverancier B.V.',
      description: 'Factuur MAR-1',
    });
    const question = newId('financeQuestion');
    await db().insert(financeQuestions).values({
      id: question,
      burrowId: TEST_BURROW_ID,
      dossierId: invoice,
      adminId: billed,
      reason: 'paid_by_other',
      status: 'open',
      dossierVersion: 1,
      bankLineId: payment,
      createdAt: new Date(),
    });
    const key = `q:${question}`;

    // The invoice's business's To do, where the other's line isn't read, and all businesses' date it by the payment.
    expect((await todo(billed)).items.find((i) => i.key === key)?.date).toBe('2026-04-08');
    for (const query of [{ administrationId: billed }, { administrationId: undefined }]) {
      expect(keys(await todo(billed, { ...query, period: '2026-Q2' }))).toContain(key);
      expect(keys(await todo(billed, { ...query, period: '2026-Q1' }))).not.toContain(key);
    }
  });
});

describe('a payment beside the period filter past the oldest lines To do reads', () => {
  it('still shows in its own period', async () => {
    const adminId = await business('ManyLines');
    const bankAccountId = await bankAccount(adminId, 'NL44RABO0123456789');
    const first = await seedBankLine({ adminId, bankAccountId, amount: -100, bookingDate: '2026-01-02' });
    const [held] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, first));
    // More older waiting lines than one read of To do takes.
    const older = Array.from({ length: TODO_SCAN }, (_, i) => ({
      ...(held as typeof financeBankLines.$inferSelect),
      id: newId('financeBankLine'),
      bookingDate: '2026-01-05',
      description: `Older ${i}`,
      lineHash: `older-${adminId}-${i}`,
    }));
    for (let i = 0; i < older.length; i += 1_000)
      await db()
        .insert(financeBankLines)
        .values(older.slice(i, i + 1_000));
    const late = await seedBankLine({ adminId, bankAccountId, amount: -250, bookingDate: '2026-11-10' });
    expect(keys(await todo(adminId, { period: '2026-Q4' }))).toContain(`b:${late}`);
  });
});

describe('a payment of an invoice from before the books', () => {
  it('is a choice of its own, not waiting for an invoice Whombat never books', async () => {
    const admin = await business('BeforePaid');
    const party = await seedParty(admin, 'Voorbeeld Leverancier B.V.');
    // The books start on 1 January; a December invoice paid on 3 January.
    const invoice = await seedDossier({
      adminId: admin,
      counterpartyId: party,
      issueDate: '2025-12-20',
      invoiceNumber: 'DEC-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    await db().update(financeDossiers).set({ status: 'needs_review' }).where(eq(financeDossiers.id, invoice));
    const payment = await seedBankLine({
      adminId: admin,
      bankAccountId: await bankAccount(admin, 'NL02ABNA0123456789'),
      amount: -12_100,
      bookingDate: '2026-01-03',
      counterpartyName: 'Voorbeeld Leverancier B.V.',
      description: 'Factuur DEC-1',
    });

    const all = await todo(admin);
    expect(all.beforeStart?.map((g) => g.count)).toEqual([1]);
    const row = all.items.find((i) => i.key === `b:${payment}`);
    expect(row).toMatchObject({ group: 'choice', related: null });

    // Where the invoice is a row of its own (an Inbox item's filter), it names no payment either.
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: invoice,
        adminId: admin,
        reason: 'amounts_mismatch',
        status: 'open',
        dossierVersion: 1,
        createdAt: new Date(),
      });
    const asked = await todo(admin, { reason: 'amounts_mismatch' });
    expect(asked.items.find((i) => i.dossier?.id === invoice)?.related).toBeNull();
  });
});
