/**
 * The same answer for a supplier's other invoices (docs/architecture/finance.md): after the owner answers “Which
 * business?” for one invoice, the answer lists the other invoices from that supplier still waiting for it, and the
 * owner's yes gives exactly those the same answer, as if each was answered alone, except that a yes to *Private* never
 * marks the supplier. Another supplier's, a sale to that supplier, and ones set aside, private, copies, in a business
 * already, answered before, filled in by the assistant or naming another business stay as they are; one placed since
 * the offer is left alone and one arrived since waits for its own yes; a yes to an invoice whose answer or supplier
 * changed since is refused; past the bound the answer says how many are left; an older app and a sale hear of none. A
 * yes after the answer was taken back (set aside, a copy, another's choice, read as a sale) is refused too. From minor
 * 108 the offer carries each invoice's version and the yes sends them back: one read again since is left as it is and
 * offered again as it is now; an app before it is offered no *Private*, and a *Private* yes without them is refused.
 * Needs Postgres: what waits is dossiers and questions read together under the write lock, and each answer goes through the
 * commit pipeline.
 */
import {
  type FinanceRouting,
  type FinanceSameSupplier,
  type FinanceSameSupplierDone,
  type InvoiceFields,
  newId,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_DOCUMENT_GUESSES_MINOR, FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeCounterparties, financeDossiers, financeQuestions } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeSameSupplier, sameSupplierOffer } from './same-supplier';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, adminBody, seedParty } = kit;
const MINOR = FINANCE_DOCUMENT_GUESSES_MINOR;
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

/** The yes to `offer`, sent as the web sends it: everything the offer named, its versions unless `over` lists others. */
const yes = (dossierId: string, offer: FinanceSameSupplier | null | undefined, over: object = {}) => {
  if (!offer) throw new Error('no offer');
  const { counterpartyId, answer, dossierIds, versions } = offer;
  return apiCall<FinanceSameSupplierDone>('finance.dossiersSameSupplier', {
    params: { dossierId },
    body: { counterpartyId, answer, dossierIds, ...('dossierIds' in over ? {} : { versions }), ...over },
  });
};

const asking = (reason: FinanceRouting['reason'], candidates: string[]): FinanceRouting => ({
  decision: 'ask',
  rule: null,
  evidence: [],
  candidates,
  reason,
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
    expect(answered.sameSupplier).toEqual({
      counterpartyId: supplier.id,
      name: supplier.name,
      answer: { to: 'business', administrationId: trading },
      dossierIds: [second, third, fourth],
      versions: [1, 1, 1],
      waiting: 3,
    });

    // Meanwhile one of them is placed by hand: the yes leaves it where the owner put it.
    const byHand = await route(second, holding);
    expect(byHand.sameSupplier?.waiting).toBe(2);
    const done = await yes(first, answered.sameSupplier);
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
    expect(await yes(first, answered.sameSupplier)).toEqual({ done: 0, left: 0 });
  });

  it('calls the others private as the single answer does: each put aside, the supplier marked by that answer', async () => {
    const supplier = await party('Voorbeeld Energie B.V.');
    const first = await seed(supplier);
    const second = await seed(supplier, { kind: 'other' });
    const row = await dossier(first);
    const answered = await apiCall('finance.dossiersAct', {
      params: { dossierId: first },
      body: { action: 'private', expectedVersion: row.version },
    });
    expect(answered.dossier).toMatchObject({ status: 'not_invoice', setAside: true, private: true });
    expect(answered.sameSupplier).toMatchObject({
      counterpartyId: supplier.id,
      answer: { to: 'private' },
      dossierIds: [second],
      waiting: 1,
    });
    const [marked] = await db()
      .select({ privateAt: financeCounterparties.privateAt })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, supplier.id));
    expect(marked?.privateAt).not.toBeNull();

    expect(await yes(first, answered.sameSupplier)).toEqual({ done: 1, left: 0 });
    const after = await dossier(second);
    expect(after).toMatchObject({ status: 'not_invoice', adminId: null });
    expect(after.setAsideAt).not.toBeNull();
    expect(after.privateAt).not.toBeNull();
    expect(await businessQuestion(second)).toEqual(['answered']);
  });

  it('never marks the supplier private with a yes: the owner may have taken that back since the offer', async () => {
    const supplier = await party('Voorbeeld Fietsen B.V.');
    const privateMark = async () =>
      (
        await db()
          .select({ privateAt: financeCounterparties.privateAt })
          .from(financeCounterparties)
          .where(eq(financeCounterparties.id, supplier.id))
      )[0]?.privateAt ?? null;
    const act = async (dossierId: string, body: object) =>
      apiCall('finance.dossiersAct', {
        params: { dossierId },
        body: { ...body, expectedVersion: (await dossier(dossierId)).version },
      });
    const earlier = await seed(supplier);
    const first = await seed(supplier);
    const waiting = [await seed(supplier), await seed(supplier)];
    // The owner called an earlier one private, then this one: the supplier is marked and the two others are offered.
    await act(earlier, { action: 'private' });
    const offer = (await act(first, { action: 'private' })).sameSupplier;
    expect(offer?.dossierIds).toEqual(waiting);
    expect(await privateMark()).not.toBeNull();
    // In another tab the owner brings the earlier one back, which takes the supplier's mark off.
    await act(earlier, { action: 'reopen' });
    expect(await privateMark()).toBeNull();
    // The offer still on screen puts the two aside as private and leaves the supplier unmarked: its next mail comes in.
    expect(await yes(first, offer)).toEqual({ done: 2, left: 0 });
    for (const id of waiting) {
      const row = await dossier(id);
      expect(row.privateAt, id).not.toBeNull();
      expect(row.setAsideAt, id).not.toBeNull();
    }
    expect(await privateMark()).toBeNull();
  });

  it('offers nothing for a sale: only what was bought from a supplier', async () => {
    const customer = await party('Voorbeeld Klant B.V.');
    const sale = { kind: 'sales_invoice' as const };
    const first = await seed(customer, sale);
    const waiting = await seed(customer, sale);
    const purchase = await seed(customer);
    const routed = await route(first, trading);
    expect(routed.dossier.administrationId).toBe(trading);
    expect(routed).not.toHaveProperty('sameSupplier');
    const second = await seed(customer, sale);
    const privately = await apiCall('finance.dossiersAct', {
      params: { dossierId: second },
      body: { action: 'private', expectedVersion: (await dossier(second)).version },
    });
    expect(privately).not.toHaveProperty('sameSupplier');
    // A yes made by hand for a sale is refused and moves nothing.
    await expect(
      yes(first, {
        counterpartyId: customer.id,
        name: customer.name,
        answer: { to: 'business', administrationId: trading },
        dossierIds: [waiting, purchase],
        waiting: 2,
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'not_ready', reason: 'same_supplier_changed' } } });
    expect((await dossier(waiting)).adminId).toBeNull();
    expect((await dossier(purchase)).adminId).toBeNull();
  });

  it('answers at most the bound at a time and says how many are left', async () => {
    const supplier = await party('Voorbeeld Telecom B.V.');
    const first = await seed(supplier);
    const rest = [await seed(supplier), await seed(supplier), await seed(supplier)];
    const answer = { to: 'business' as const, administrationId: holding };
    expect((await route(first, holding)).sameSupplier?.waiting).toBe(3);
    // An offer bounded at two lists the oldest two and counts all three.
    const offer = await sameSupplierOffer(db(), TEST_BURROW_ID, first, answer, 2);
    expect(offer).toMatchObject({ dossierIds: rest.slice(0, 2), waiting: 3 });
    const yesTo = (o: FinanceSameSupplier) =>
      t.commit(IDS.mara, financeSameSupplier, {
        dossierId: first,
        counterpartyId: o.counterpartyId,
        answer: o.answer,
        dossierIds: o.dossierIds,
        max: 2,
      });
    const once = await yesTo(offer as FinanceSameSupplier);
    expect(once).toMatchObject({
      status: 'ok',
      result: { done: 2, left: 1, next: { dossierIds: [rest[2]], waiting: 1 } },
    });
    // Oldest first: the newest still waits.
    expect((await dossier(rest[2] ?? '')).adminId).toBeNull();
    const next = (once as { result: FinanceSameSupplierDone }).result.next as FinanceSameSupplier;
    const again = await yesTo(next);
    expect(again).toMatchObject({ status: 'ok', result: { done: 1, left: 0 } });
    expect((again as { result: FinanceSameSupplierDone }).result).not.toHaveProperty('next');
    for (const id of rest) expect((await dossier(id)).adminId).toBe(holding);
  });

  it('answers only what the offer listed: one that arrived since waits for its own yes', async () => {
    const supplier = await party('Voorbeeld Koeriers B.V.');
    const first = await seed(supplier);
    const listed = [await seed(supplier), await seed(supplier)];
    const offer = (await route(first, trading)).sameSupplier;
    expect(offer?.dossierIds).toEqual(listed);
    const late = await seed(supplier);
    const done = await yes(first, offer);
    // The two shown are answered; the new one is offered on its own.
    expect(done).toMatchObject({ done: 2, left: 1, next: { dossierIds: [late], waiting: 1 } });
    for (const id of listed) expect((await dossier(id)).adminId).toBe(trading);
    expect((await dossier(late)).adminId).toBeNull();
  });

  it('leaves an invoice read again since the offer as it is, and offers it again as it is now', async () => {
    const supplier = await party('Voorbeeld Boekhandel B.V.');
    const first = await seed(supplier);
    const kept = await seed(supplier);
    const readAgain = await seed(supplier);
    const newer = FINANCE_DOCUMENT_GUESSES_MINOR;
    const answered = await apiCall(
      'finance.dossiersAct',
      {
        params: { dossierId: first },
        body: { action: 'private', expectedVersion: (await dossier(first)).version },
      },
      newer,
    );
    const offer = answered.sameSupplier as FinanceSameSupplier;
    expect(offer.dossierIds).toEqual([kept, readAgain]);
    expect(offer.versions).toEqual([(await dossier(kept)).version, (await dossier(readAgain)).version]);

    // On the web one is read again while the offer waits: still from this supplier, still asking, naming no business.
    await db()
      .update(financeDossiers)
      .set({ version: (await dossier(readAgain)).version + 1 })
      .where(eq(financeDossiers.id, readAgain));
    const done = await apiCall<FinanceSameSupplierDone>(
      'finance.dossiersSameSupplier',
      {
        params: { dossierId: first },
        body: {
          counterpartyId: offer.counterpartyId,
          answer: offer.answer,
          dossierIds: offer.dossierIds,
          versions: offer.versions,
        },
      },
      newer,
    );
    // The one as shown is set aside; the one read again stays and is offered again at the version it has now.
    expect(done).toMatchObject({
      done: 1,
      left: 1,
      next: { dossierIds: [readAgain], versions: [(await dossier(readAgain)).version] },
    });
    expect((await dossier(kept)).privateAt).not.toBeNull();
    expect(await dossier(readAgain)).toMatchObject({ privateAt: null, setAsideAt: null, adminId: null });

    // An app from before the versions hears of none, in the offer or in what is left.
    const older = await route(readAgain, holding, newer - 1);
    expect(older).not.toHaveProperty('sameSupplier.versions');
    const last = await seed(supplier);
    const another = await seed(supplier);
    const olderOffer = (await route(last, trading, newer - 1)).sameSupplier as FinanceSameSupplier;
    expect(olderOffer.dossierIds).toEqual([another]);
    expect(olderOffer).not.toHaveProperty('versions');
  });

  it('offers an app from before the versions no Private for the others, and refuses a Private yes without them', async () => {
    const supplier = await party('Voorbeeld Kapper B.V.');
    const first = await seed(supplier);
    const second = await seed(supplier);
    const waiting = await seed(supplier);
    const older = FINANCE_DOCUMENT_GUESSES_MINOR - 1;
    const answered = await apiCall(
      'finance.dossiersAct',
      {
        params: { dossierId: first },
        body: { action: 'private', expectedVersion: (await dossier(first)).version },
      },
      older,
    );
    expect(answered.dossier).toMatchObject({ private: true });
    expect(answered).not.toHaveProperty('sameSupplier');

    // An offer an older app still shows (it came before the update) can't set aside what it can't show as it is now.
    const offer = (
      await apiCall(
        'finance.dossiersAct',
        {
          params: { dossierId: second },
          body: { action: 'private', expectedVersion: (await dossier(second)).version },
        },
        FINANCE_DOCUMENT_GUESSES_MINOR,
      )
    ).sameSupplier as FinanceSameSupplier;
    expect(offer.dossierIds).toEqual([waiting]);
    await expect(
      apiCall(
        'finance.dossiersSameSupplier',
        {
          params: { dossierId: second },
          body: { counterpartyId: offer.counterpartyId, answer: offer.answer, dossierIds: offer.dossierIds },
        },
        older,
      ),
    ).rejects.toMatchObject({ extra: { details: { code: 'stale', reason: 'same_supplier_unseen' } } });
    expect(await dossier(waiting)).toMatchObject({ privateAt: null, setAsideAt: null });
  });

  it('refuses a yes when the answered invoice’s answer or supplier changed since the offer', async () => {
    const supplier = await party('Voorbeeld Drukwerk B.V.');
    const other = await party('Voorbeeld Papier B.V.');
    const first = await seed(supplier);
    const waiting = await seed(supplier);
    const otherWaiting = await seed(other);
    const offer = (await route(first, trading)).sameSupplier;
    expect(offer?.dossierIds).toEqual([waiting]);
    const refused = { extra: { details: { code: 'not_ready', reason: 'same_supplier_changed' } } };

    // Another tab moves it to another business: the offer on screen no longer holds.
    await route(first, holding);
    await expect(yes(first, offer)).rejects.toMatchObject(refused);
    // Back where it was, but another tab corrects its supplier: the offer's supplier is no longer its own.
    await route(first, trading);
    await db().update(financeDossiers).set({ counterpartyId: other.id }).where(eq(financeDossiers.id, first));
    await expect(yes(first, offer)).rejects.toMatchObject(refused);
    // Neither supplier's waiting invoice got the answer.
    expect((await dossier(waiting)).adminId).toBeNull();
    expect((await dossier(otherWaiting)).adminId).toBeNull();
  });

  describe('refuses a yes once the answer no longer holds on the answered invoice', () => {
    const refused = { extra: { details: { code: 'not_ready', reason: 'same_supplier_changed' } } };
    const act = async (dossierId: string, body: object) =>
      apiCall('finance.dossiersAct', {
        params: { dossierId },
        body: { ...body, expectedVersion: (await dossier(dossierId)).version },
      });
    const setRow = (id: string, values: Partial<typeof financeDossiers.$inferInsert>) =>
      db().update(financeDossiers).set(values).where(eq(financeDossiers.id, id));
    const ways: [string, (first: string, other: string) => Promise<unknown>][] = [
      // Not an invoice and private instead also put it aside: one case covers them.
      ['set aside', (first) => setRow(first, { setAsideAt: new Date() })],
      ['made a copy of another', (first, other) => act(first, { action: 'duplicate', of: other })],
      [
        'placed by someone else’s choice',
        (first) =>
          setRow(first, {
            routing: {
              decision: 'assigned',
              rule: 'assistant',
              evidence: [],
              candidates: [trading],
              reason: null,
            },
          }),
      ],
      ['read as a sale', (first) => setRow(first, { kind: 'sales_invoice' })],
    ];
    it.each(ways)('a business answer, then %s', async (_, change) => {
      const supplier = await party('Voorbeeld Installatie B.V.');
      const first = await seed(supplier);
      const waiting = await seed(supplier);
      const elsewhere = await seed(await party('Voorbeeld Groothandel B.V.'));
      const offer = (await route(first, trading)).sameSupplier;
      expect(offer?.dossierIds).toEqual([waiting]);
      await change(first, elsewhere);
      await expect(yes(first, offer)).rejects.toMatchObject(refused);
      expect((await dossier(waiting)).adminId).toBeNull();
    });
    it('a private answer, then brought back and placed in a business', async () => {
      const supplier = await party('Voorbeeld Sportschool B.V.');
      const first = await seed(supplier);
      const waiting = await seed(supplier);
      const offer = (await act(first, { action: 'private' })).sameSupplier;
      expect(offer?.dossierIds).toEqual([waiting]);
      await act(first, { action: 'reopen' });
      await expect(yes(first, offer)).rejects.toMatchObject(refused);
      await route(first, holding);
      await expect(yes(first, offer)).rejects.toMatchObject(refused);
      const after = await dossier(waiting);
      expect(after.privateAt).toBeNull();
      expect(after.setAsideAt).toBeNull();
    });
  });

  it('never places an invoice whose own evidence names another business', async () => {
    const supplier = await party('Voorbeeld Advies B.V.');
    const first = await seed(supplier, { routing: asking('weak_only', [holding]) });
    const fits = await seed(supplier, { routing: asking('no_evidence', [holding, trading]) });
    const several = await seed(supplier, { routing: asking('several', [holding, trading]) });
    const namesOther = await seed(supplier, { routing: asking('conflict', [holding]) });
    const offer = (await route(first, trading)).sameSupplier;
    expect(offer?.dossierIds).toEqual([fits, several]);
    // Even listed by hand, the one that names only another business stays where it is.
    expect(await yes(first, offer, { dossierIds: [fits, several, namesOther] })).toEqual({
      done: 2,
      left: 0,
    });
    expect((await dossier(fits)).adminId).toBe(trading);
    expect((await dossier(several)).adminId).toBe(trading);
    expect((await dossier(namesOther)).adminId).toBeNull();
  });

  it('calls private only those that name no business at all', async () => {
    const supplier = await party('Voorbeeld Webwinkel B.V.');
    const first = await seed(supplier);
    const plain = await seed(supplier, { routing: asking('not_ours', [holding, trading]) });
    const weak = await seed(supplier, { routing: asking('weak_only', [holding]) });
    const answered = await apiCall('finance.dossiersAct', {
      params: { dossierId: first },
      body: { action: 'private', expectedVersion: (await dossier(first)).version },
    });
    expect(answered.sameSupplier?.dossierIds).toEqual([plain]);
    const versions = [(await dossier(plain)).version, (await dossier(weak)).version];
    expect(await yes(first, answered.sameSupplier, { dossierIds: [plain, weak], versions })).toEqual({
      done: 1,
      left: 0,
    });
    expect((await dossier(plain)).privateAt).not.toBeNull();
    const kept = await dossier(weak);
    expect(kept.privateAt).toBeNull();
    expect(kept.setAsideAt).toBeNull();
  });

  it('never counts or moves a receipt held as a copy of its invoice from the same mail', async () => {
    const supplier = await party('Voorbeeld Hosting B.V.');
    const first = await seed(supplier);
    const invoices = [await seed(supplier), await seed(supplier)];
    const receipts = [];
    for (const invoice of [first, ...invoices])
      receipts.push(await seed(supplier, { kind: 'receipt', status: 'duplicate', duplicateOf: invoice }));
    const before = new Map(
      await Promise.all(receipts.map(async (id) => [id, (await dossier(id)).version] as const)),
    );
    const offer = (await route(first, holding)).sameSupplier;
    expect(offer).toMatchObject({ dossierIds: invoices, waiting: 2 });
    expect(await yes(first, offer, { dossierIds: [...invoices, ...receipts] })).toEqual({ done: 2, left: 0 });
    for (const id of invoices) expect((await dossier(id)).adminId).toBe(holding);
    for (const [id, version] of before) {
      const row = await dossier(id);
      expect(row.version, id).toBe(version);
      expect(row).toMatchObject({ status: 'duplicate', adminId: null });
    }
  });

  it('offers nothing to an older app, nor after an answer to another question, and only the owner says yes', async () => {
    const supplier = await party('Voorbeeld Water B.V.');
    const first = await seed(supplier);
    const waiting = await seed(supplier);
    // An app from before the offer gets the answer as it always did.
    const older = await route(first, holding, FINANCE_SAME_SUPPLIER_MINOR - 1);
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
        counterpartyId: supplier.id,
        answer: { to: 'business', administrationId: trading },
        dossierIds: [waiting],
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
    expect((await dossier(waiting)).adminId).toBeNull();
  });
});
