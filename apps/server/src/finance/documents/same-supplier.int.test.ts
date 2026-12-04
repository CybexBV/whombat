/**
 * The same answer for a supplier's other invoices (docs/architecture/finance.md): after the owner answers “Which
 * business?” for one invoice, the answer counts the other invoices from that supplier still waiting for it, and the
 * owner's yes gives exactly those the same answer, as if each was answered alone. Another supplier's, a sale to that
 * supplier, and ones set aside, private, copies, in a business already, answered before or filled in by the assistant
 * stay as they are; one placed since the offer is left alone; past the bound the answer says how many are left; an
 * older app hears of none. Needs Postgres: what waits is dossiers and questions read together under the write lock,
 * and each answer goes through the commit pipeline.
 */
import { type FinanceSameSupplierDone, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeCounterparties, financeDossiers, financeQuestions } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeSameSupplier } from './same-supplier';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, adminBody, seedParty } = kit;
const MINOR = FINANCE_SAME_SUPPLIER_MINOR;
// biome-ignore lint/suspicious/noExplicitAny: the answers are checked against the contract by `apiCall`
const apiCall = <R = any>(id: Parameters<typeof kit.apiCall>[0], input: object, minor = MINOR) =>
  kit.apiCall<R>(id, input, minor);

let holding = '';
let trading = '';
let seq = 0;

beforeAll(async () => {
  await kit.init();
  holding = (await apiCall('finance.administrationsCreate', { body: adminBody('Holding') })).administration
    .id;
  trading = (
    await apiCall('finance.administrationsCreate', {
      body: adminBody('Trading', { legalName: 'Example Trading B.V.', vatId: 'NL000099981B01' }),
    })
  ).administration.id;
});

function fields(supplier: string): InvoiceFields {
  seq++;
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    currency: 'EUR',
    issueDate: '2026-03-02',
    invoiceNumber: `SS-${seq}`,
    supplier: { ...emptyInvoiceFields().supplier, name: supplier },
    buyer: { ...emptyInvoiceFields().buyer, name: 'M. de Vries' },
    totalNet: 1_000 + seq,
    totalVat: 0,
    totalGross: 1_000 + seq,
    amountDue: 1_000 + seq,
  };
}

/**
 * A dossier from `party`; by default one waiting in no business for “Which business?”, its question open. Created a
 * second apart, so “oldest first” has an order.
 */
async function seed(
  party: { id: string; name: string },
  over: Partial<typeof financeDossiers.$inferInsert> = {},
  question: 'open' | 'answered_then_open' | 'none' = 'open',
): Promise<string> {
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
      fields: fields(party.name),
      counterpartyId: party.id,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      routing: { decision: 'ask', rule: null, evidence: [], candidates: [], reason: 'no_evidence' },
      createdAt: at,
      updatedAt: at,
      ...over,
    });
  const ask = (status: 'open' | 'answered') =>
    db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: id,
        adminId: over.adminId ?? null,
        reason: 'choose_administration',
        status,
        dossierVersion: 1,
        createdAt: at,
        ...(status === 'answered'
          ? { answeredAt: at, answeredBy: IDS.mara, answer: { action: 'private' } }
          : {}),
      });
  if (question === 'answered_then_open') await ask('answered');
  if (question !== 'none') await ask('open');
  return id;
}

async function party(name: string) {
  return { id: await seedParty(holding, name), name };
}

async function dossier(id: string) {
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (!row) throw new Error(`missing dossier ${id}`);
  return row;
}

async function businessQuestion(id: string) {
  const rows = await db()
    .select({ status: financeQuestions.status, answeredBy: financeQuestions.answeredBy })
    .from(financeQuestions)
    .where(eq(financeQuestions.dossierId, id));
  return rows.map((r) => r.status).sort();
}

const route = (dossierId: string, administrationId: string, minor = MINOR) =>
  dossier(dossierId).then((row) =>
    apiCall(
      'finance.dossiersRoute',
      { params: { dossierId }, body: { expectedVersion: row.version, administrationId } },
      minor,
    ),
  );

const yes = (dossierId: string, answer: object) =>
  apiCall<FinanceSameSupplierDone>('finance.dossiersSameSupplier', {
    params: { dossierId },
    body: { answer },
  });

describe('the same answer for a supplier’s other invoices', () => {
  it('moves exactly the same supplier’s waiting invoices, and leaves one placed since the offer alone', async () => {
    const supplier = await party('Voorbeeld Leverancier B.V.');
    const other = await party('Acme Supplies B.V.');
    const first = await seed(supplier);
    const second = await seed(supplier);
    const third = await seed(supplier);
    const fourth = await seed(supplier);
    const untouched = {
      otherSupplier: await seed(other),
      sale: await seed(supplier, { kind: 'sales_invoice' }),
      setAside: await seed(supplier, { status: 'not_invoice', setAsideAt: new Date() }, 'none'),
      privateOne: await seed(
        supplier,
        { status: 'not_invoice', setAsideAt: new Date(), privateAt: new Date() },
        'none',
      ),
      copy: await seed(supplier, { status: 'duplicate', duplicateOf: first }),
      inBusiness: await seed(
        supplier,
        {
          adminId: holding,
          status: 'ready',
          routing: {
            decision: 'assigned',
            rule: 'buyer_vat_id',
            evidence: [],
            candidates: [holding],
            reason: null,
          },
        },
        'none',
      ),
      answeredBefore: await seed(supplier, {}, 'answered_then_open'),
      assistantsFields: await seed(supplier, {
        evidence: {
          'buyer.name': { source: 'assistant', documentId: null, page: null, path: null, text: null },
        },
      }),
    };
    const before = new Map(
      await Promise.all(
        Object.values(untouched).map(async (id) => [id, (await dossier(id)).version] as const),
      ),
    );

    // The owner answers one: the answer names the supplier and counts the three others that wait.
    const answered = await route(first, trading);
    expect(answered.dossier.administrationId).toBe(trading);
    expect(answered.sameSupplier).toEqual({ counterpartyId: supplier.id, name: supplier.name, waiting: 3 });

    // Meanwhile one of them is placed by hand: the yes leaves it where the owner put it.
    const byHand = await route(second, holding);
    expect(byHand.sameSupplier?.waiting).toBe(2);
    const done = await yes(first, { to: 'business', administrationId: trading });
    expect(done).toEqual({ done: 2, left: 0 });
    await t.services.background.settle();

    for (const id of [third, fourth]) {
      const row = await dossier(id);
      expect(row.adminId).toBe(trading);
      expect(row.routing?.rule).toBe('person');
      expect(await businessQuestion(id)).toEqual(['answered']);
    }
    expect((await dossier(second)).adminId).toBe(holding);
    for (const [id, version] of before) expect((await dossier(id)).version, id).toBe(version);

    // Nothing waits any more: a second yes does nothing.
    expect(await yes(first, { to: 'business', administrationId: trading })).toEqual({ done: 0, left: 0 });
  });

  it('calls the others private as the single answer does: the supplier marked, each put aside', async () => {
    const supplier = await party('Voorbeeld Energie B.V.');
    const first = await seed(supplier);
    const second = await seed(supplier, { kind: 'other' });
    const row = await dossier(first);
    const answered = await apiCall('finance.dossiersAct', {
      params: { dossierId: first },
      body: { action: 'private', expectedVersion: row.version },
    });
    expect(answered.dossier).toMatchObject({ status: 'not_invoice', setAside: true, private: true });
    expect(answered.sameSupplier).toMatchObject({ counterpartyId: supplier.id, waiting: 1 });
    const [marked] = await db()
      .select({ privateAt: financeCounterparties.privateAt })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, supplier.id));
    expect(marked?.privateAt).not.toBeNull();

    expect(await yes(first, { to: 'private' })).toEqual({ done: 1, left: 0 });
    const after = await dossier(second);
    expect(after).toMatchObject({ status: 'not_invoice', adminId: null });
    expect(after.setAsideAt).not.toBeNull();
    expect(after.privateAt).not.toBeNull();
    expect(await businessQuestion(second)).toEqual(['answered']);
  });

  it('answers at most the bound at a time and says how many are left', async () => {
    const supplier = await party('Voorbeeld Telecom B.V.');
    const first = await seed(supplier);
    const rest = [await seed(supplier), await seed(supplier), await seed(supplier)];
    expect((await route(first, holding)).sameSupplier?.waiting).toBe(3);
    const answer = { to: 'business' as const, administrationId: holding };
    const once = await t.commit(IDS.mara, financeSameSupplier, { dossierId: first, answer, max: 2 });
    expect(once).toMatchObject({ status: 'ok', result: { done: 2, left: 1 } });
    // Oldest first: the newest still waits.
    expect((await dossier(rest[2] ?? '')).adminId).toBeNull();
    const again = await t.commit(IDS.mara, financeSameSupplier, { dossierId: first, answer, max: 2 });
    expect(again).toMatchObject({ status: 'ok', result: { done: 1, left: 0 } });
    for (const id of rest) expect((await dossier(id)).adminId).toBe(holding);
  });

  it('offers nothing to an older app, nor after an answer to another question, and only the owner says yes', async () => {
    const supplier = await party('Voorbeeld Water B.V.');
    const first = await seed(supplier);
    const waiting = await seed(supplier);
    // An app from before the offer gets the answer as it always did.
    const older = await route(first, holding, MINOR - 1);
    expect(older.dossier.administrationId).toBe(holding);
    expect(older).not.toHaveProperty('sameSupplier');
    // Moving an invoice that didn't wait for the question (Choose another) offers nothing either.
    const moved = await route(first, trading);
    expect(moved.dossier.administrationId).toBe(trading);
    expect(moved).not.toHaveProperty('sameSupplier');
    // The assistant can't say yes for the owner.
    await expect(
      t.commit(IDS.dusty, financeSameSupplier, {
        dossierId: first,
        answer: { to: 'business', administrationId: trading },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
    expect((await dossier(waiting)).adminId).toBeNull();
  });
});
