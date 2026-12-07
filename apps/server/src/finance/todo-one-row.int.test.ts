/**
 * One payment in one row, for the cards above To do's groups:
 * - a payment of an invoice a supplier's card stands for waits under that card, counted on it, beside the period filter
 *   only when the card shows there, and an older app keeps its row;
 * - a “Which business?” group's card stands for its questions, also those past the documents it lists: they leave the
 *   list and its counts beside everything and beside that question's own filter, where the card shows, and stay rows,
 *   counted, where the list is narrowed to another question or to one return's period, and for an older app.
 * Needs Postgres: the cards, the drafts the commit pipeline made, the questions and the payments are read together in
 * To do's one snapshot.
 */
import {
  FINANCE_BUSINESS_GROUP_MAX,
  type FinanceTodoItem,
  type FinanceTodoList,
  type InvoiceFields,
  newId,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_ONE_PAYMENT_ROW_MINOR } from '@whombat/protocol/session';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers, financeQuestions } from '../db/schema/index';
import { TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeTodo } from './todo';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, apiCall, adminBody, seedParty, seedDossier, draftForDossier, seedBankLine } = kit;
const MINOR = FINANCE_ONE_PAYMENT_ROW_MINOR;
const TODAY = '2026-12-05';

beforeAll(() => kit.init());

async function business(name: string) {
  const made = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, { vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }] }),
  });
  return made.administration.id as string;
}

const todo = (query: Record<string, unknown> = {}, minor = MINOR): Promise<FinanceTodoList> =>
  financeTodo(db(), TEST_BURROW_ID, { limit: 100, ...query }, minor, true, TODAY);

const keys = (list: FinanceTodoList) => list.items.map((i) => i.key);

describe('a payment behind a supplier’s card', () => {
  it('waits under the card, counted there, as the period filter shows the card', async () => {
    const admin = await business('CardPayments');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const invoice = await seedDossier({
      adminId: admin,
      counterpartyId: cloud,
      issueDate: '2026-09-28',
      invoiceNumber: 'IE-P1',
      net: 10_000,
      vat: 0,
      vatRate: '0',
      supplierName: 'Example Cloud Ltd',
      supplierVatId: 'IE0000000AB',
    });
    await draftForDossier(invoice);
    const bank = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: admin },
      body: { iban: 'NL91ABNA0417164300', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    });
    const payment = await seedBankLine({
      adminId: admin,
      bankAccountId: bank.bankAccount.id,
      amount: -10_000,
      bookingDate: '2026-10-05',
      counterpartyName: 'Example Cloud Ltd',
      description: 'Invoice IE-P1',
    });
    const card = (list: FinanceTodoList) => list.supplierCards?.find((c) => c.counterpartyId === cloud);

    const all = await todo({ administrationId: admin });
    expect(card(all)).toMatchObject({ documents: 1, payments: 1 });
    expect(keys(all)).not.toContain(`b:${payment}`);

    // Q3 holds the invoice: the card shows, the payment under it.
    const q3 = await todo({ administrationId: admin, period: '2026-Q3' });
    expect(card(q3)?.payments).toBe(1);
    expect(keys(q3)).not.toContain(`b:${payment}`);
    // Q4 holds only the payment: no card there, so the payment has its own row.
    const q4 = await todo({ administrationId: admin, period: '2026-Q4' });
    expect(card(q4)).toBeUndefined();
    expect(keys(q4)).toEqual([`b:${payment}`]);

    // An older app counts no payments on the card and keeps the payment's row.
    const older = await todo({ administrationId: admin }, MINOR - 1);
    expect(card(older)).toBeTruthy();
    expect(card(older)?.payments).toBeUndefined();
    expect(keys(older)).toContain(`b:${payment}`);
  });
});

const HOME = { street: 'Voorbeeldstraat 12', postcode: '1234 AB', city: 'Voorbeeld', country: 'NL' };
let seq = 0;

function fields(supplier: string): InvoiceFields {
  seq++;
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    currency: 'EUR',
    issueDate: '2026-11-02',
    invoiceNumber: `GR-${seq}`,
    supplier: { ...emptyInvoiceFields().supplier, name: supplier },
    buyer: { ...emptyInvoiceFields().buyer, name: 'Sam de Vries', address: HOME },
    totalNet: 2_000 + seq,
    totalVat: 0,
    totalGross: 2_000 + seq,
    amountDue: 2_000 + seq,
  };
}

/** A document waiting in no business for “Which business?”, addressed to a person, a second apart. */
async function waiting(party: { id: string; name: string }): Promise<string> {
  const id = newId('financeDossier');
  const at = new Date(Date.UTC(2026, 10, 2) + seq * 1000);
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: null,
      kind: 'purchase_invoice',
      status: 'needs_review',
      fields: fields(party.name),
      counterpartyId: party.id,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      routing: { decision: 'ask', rule: null, evidence: [], candidates: [], reason: 'no_evidence' },
      createdAt: at,
      updatedAt: at,
    });
  await db()
    .insert(financeQuestions)
    .values({
      id: newId('financeQuestion'),
      burrowId: TEST_BURROW_ID,
      dossierId: id,
      adminId: null,
      reason: 'choose_administration',
      status: 'open',
      dossierVersion: 1,
      createdAt: at,
    });
  return id;
}

describe('a “Which business?” group’s card', () => {
  it('stands for its questions in the list and the counts where it shows, not where the list is narrowed', async () => {
    const holding = await business('GroupHolding');
    const party = { id: await seedParty(holding, 'Voorbeeld Energie B.V.'), name: 'Voorbeeld Energie B.V.' };
    const grouped = [await waiting(party), await waiting(party)];
    const asks = (items: readonly FinanceTodoItem[]) =>
      items.filter((i) => i.dossier && grouped.includes(i.dossier.id)).length;

    const all = await todo();
    const group = all.businessGroups?.find((g) => g.dossiers.some((d) => d.id === grouped[0]));
    expect(group?.dossiers.map((d) => d.id)).toEqual(grouped);
    expect(asks(all.items)).toBe(0);
    const older = await todo({}, MINOR - 1);
    expect(asks(older.items)).toBe(2);
    // The app counts the group's card as one choice in place of its questions.
    expect(older.counts.choice - all.counts.choice).toBe(2);

    // Beside that question's own filter the card shows, and stands for them there too.
    const which = await todo({ reason: 'choose_administration' });
    expect(which.businessGroups?.some((g) => g.dossiers.some((d) => d.id === grouped[0]))).toBe(true);
    expect(asks(which.items)).toBe(0);
    expect(which.counts.choice).toBe(all.counts.choice);
    // Narrowed to another question, or to a return's period, no card shows: the questions are rows, counted.
    for (const narrowed of [await todo({ reason: 'unreadable' }), await todo({ period: '2026-Q4' })]) {
      expect(narrowed.businessGroups).toBeUndefined();
      expect(narrowed.counts.choice - all.counts.choice).toBe(2);
    }
    expect(asks((await todo({ period: '2026-Q4' })).items)).toBe(2);
  });

  it('stands for all it counts: a document past the bound is on the card, not a row as well', async () => {
    const holding = await business('BoundHolding');
    const party = { id: await seedParty(holding, 'Voorbeeld Water B.V.'), name: 'Voorbeeld Water B.V.' };
    const ids: string[] = [];
    for (let i = 0; i <= FINANCE_BUSINESS_GROUP_MAX; i++) ids.push(await waiting(party));
    const all = await todo();
    const group = all.businessGroups?.find((g) => g.dossiers.some((d) => d.id === ids[0]));
    expect(group?.dossiers).toHaveLength(FINANCE_BUSINESS_GROUP_MAX);
    expect(group?.waiting).toBeGreaterThan(FINANCE_BUSINESS_GROUP_MAX);
    expect(all.items.filter((i) => i.dossier && ids.includes(i.dossier.id))).toHaveLength(0);
  });
});
