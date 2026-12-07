/**
 * “Which business?” says why (docs/architecture/finance.md, To do), end to end: a group's card and a document's page
 * carry Whombat's reasons for each choice from evidence the box has (the business whose account paid them, the
 * business whose own address they are sent to, where the supplier's earlier invoices went, a person who is none of the
 * businesses) and the likely answer; one document's row carries the version To do showed, which its *Private* sends back
 * and is refused with once it changed; an app below session minor 108 gets none of it. Needs Postgres: the reasons read
 * the waiting documents, their payments, the supplier's earlier documents and the businesses in one snapshot.
 */
import { type FinanceBusinessGroup, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_DOCUMENT_GUESSES_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers, financeQuestions } from '../../db/schema/index';
import { TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, adminBody, seedParty, seedDossier, seedBankLine } = kit;
const MINOR = FINANCE_DOCUMENT_GUESSES_MINOR;
// biome-ignore lint/suspicious/noExplicitAny: the answers are checked against the contract by `apiCall`
const apiCall = <R = any>(id: Parameters<typeof kit.apiCall>[0], input: object, minor = MINOR) =>
  kit.apiCall<R>(id, input, minor);

const HOME = { street: 'Voorbeeldstraat 12', postcode: '1234 AB', city: 'Voorbeeld', country: 'NL' };

let holding = '';
let trading = '';
let bankAccountId = '';
let seq = 0;

beforeAll(async () => {
  await kit.init();
  holding = (await apiCall('finance.administrationsCreate', { body: adminBody('Holding') })).administration
    .id;
  // A sole trader's business at the owner's home address.
  trading = (
    await apiCall('finance.administrationsCreate', {
      body: adminBody('Trading', {
        legalName: 'Example Trading B.V.',
        vatId: 'NL000099981B01',
        addresses: [HOME],
      }),
    })
  ).administration.id;
  bankAccountId = (
    await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: trading },
      body: { iban: 'NL91ABNA0417164300', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    })
  ).bankAccount.id;
});

function fields(supplier: string, buyer: Partial<InvoiceFields['buyer']>): InvoiceFields {
  seq++;
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    currency: 'EUR',
    issueDate: '2026-03-02',
    invoiceNumber: `WR-${seq}`,
    supplier: { ...emptyInvoiceFields().supplier, name: supplier },
    buyer: { ...emptyInvoiceFields().buyer, ...buyer },
    totalNet: 2_000 + seq,
    totalVat: 0,
    totalGross: 2_000 + seq,
    amountDue: 2_000 + seq,
  };
}

/** A document from `party` waiting in no business for “Which business?”, addressed to `buyer`. */
async function waiting(party: { id: string; name: string }, buyer: Partial<InvoiceFields['buyer']>) {
  const id = newId('financeDossier');
  const at = new Date(Date.UTC(2026, 2, 2) + seq * 1000);
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: null,
      kind: 'purchase_invoice',
      status: 'needs_review',
      fields: fields(party.name, buyer),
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

async function party(name: string) {
  return { id: await seedParty(holding, name), name };
}

const groups = async (minor = MINOR) =>
  ((await apiCall('finance.todo', { query: { limit: 100, group: 'choice' } }, minor)).businessGroups ??
    []) as FinanceBusinessGroup[];

const groupOf = (list: readonly FinanceBusinessGroup[], dossierId: string) =>
  list.find((g) => g.dossiers.some((d) => d.id === dossierId));

/** Pays a waiting document from Trading's account, as To do pairs a payment with its one invoice. */
async function payFromTrading(id: string, supplier: string) {
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  await seedBankLine({
    adminId: trading,
    bankAccountId,
    amount: -(row?.fields.totalGross ?? 0),
    bookingDate: '2026-03-05',
    counterpartyName: supplier,
    description: row?.fields.invoiceNumber ?? '',
  });
}

describe('“Which business?” for one document', () => {
  it('carries the version To do showed, which Private sends back and is refused with once it changed', async () => {
    const id = await waiting(await party('Voorbeeld Kapper B.V.'), { name: 'Robin Jansen' });
    const rowOf = async (minor = MINOR) =>
      (
        (await apiCall('finance.todo', { query: { limit: 100, group: 'choice' } }, minor)).items as {
          dossier: { id: string; version?: number } | null;
        }[]
      ).find((i) => i.dossier?.id === id);
    expect((await rowOf())?.dossier?.version).toBe(1);
    expect((await rowOf(MINOR - 1))?.dossier).not.toHaveProperty('version');

    // Read again meanwhile: the version the phone showed is stale, and Private changes nothing.
    await db().update(financeDossiers).set({ version: 2 }).where(eq(financeDossiers.id, id));
    await expect(
      apiCall('finance.dossiersAct', {
        params: { dossierId: id },
        body: { action: 'private', expectedVersion: 1 },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'stale' } } });
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
    expect(row?.privateAt).toBeNull();
  });
});

describe('“Which business?” says why', () => {
  it('names who paid and where the supplier’s earlier invoices went, on the group and the page', async () => {
    const energy = await party('Voorbeeld Stroom B.V.');
    // Its earlier invoice went to Holding.
    await seedDossier({
      adminId: holding,
      counterpartyId: energy.id,
      issueDate: '2026-01-10',
      invoiceNumber: 'WR-EARLIER',
      net: 1000,
      vat: 210,
      vatRate: '21',
      supplierName: energy.name,
    });
    const a = await waiting(energy, { name: null });
    const b = await waiting(energy, { name: null });
    await payFromTrading(a, energy.name);

    const group = groupOf(await groups(), a);
    expect(group?.by).toBe('supplier');
    expect(group?.why?.reasons).toEqual(
      expect.arrayContaining([
        { administrationId: trading, why: 'paid_from', count: 1 },
        { administrationId: holding, why: 'earlier_invoices', count: 1 },
      ]),
    );
    // Paid from Trading's account outweighs where an earlier invoice went.
    expect(group?.why?.likely).toEqual({ to: 'business', administrationId: trading });
    expect(groupOf(await groups(MINOR - 1), a)).not.toHaveProperty('why');

    const page = await apiCall('finance.dossiersGet', { params: { dossierId: b } });
    expect(page.businessReasons).toEqual({
      reasons: [{ administrationId: holding, why: 'earlier_invoices', count: 1 }],
      likely: { to: 'business', administrationId: holding },
    });
    const older = await apiCall('finance.dossiersGet', { params: { dossierId: b } }, MINOR - 1);
    expect(older.businessReasons).toBeUndefined();
  });

  it('reads bills to a person at a business’s own address as both that business’s and Private’s reason', async () => {
    const water = await party('Voorbeeld Water B.V.');
    const shop = await party('Voorbeeld Huis B.V.');
    const a = await waiting(water, { name: 'Sam de Vries', address: HOME });
    await waiting(shop, { name: 'Sam de Vries', address: HOME });

    const group = groupOf(await groups(), a);
    expect(group?.by).toBe('addressee');
    expect(group?.why).toEqual({
      reasons: [
        { administrationId: trading, why: 'billed_to', count: 2 },
        { administrationId: null, why: 'addressed_to_person', count: 2 },
      ],
      likely: { to: 'business', administrationId: trading },
    });
  });
});
