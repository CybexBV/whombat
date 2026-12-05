/**
 * “Which business?” in bulk (docs/architecture/finance.md, To do):
 * - To do groups the questions by the person they are addressed to (none of the businesses), else by supplier, each
 *   document once, and an older app hears of none;
 * - answering a group answers each listed document that is still as shown and still in that group, as answering it
 *   alone would, also the one left of a group of two whose other was answered alone; one changed since, or in another
 *   group now, is left as it is and counted; an addressee group's
 *   *Private* never marks a supplier, a supplier's *Private* for all it had waiting does;
 * - *Private*, *Not an invoice* and *Duplicate* let Whombat's own draft go and still refuse one someone made or
 *   changed, and *Private* takes an invoice out of the business it was routed to;
 * - a document's page names the business whose account paid an invoice that waits for “Which business?”.
 * Needs Postgres: what waits is dossiers and questions read together, and each answer goes through the commit
 * pipeline under the write lock.
 */
import { type FinanceBusinessGroup, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_BUSINESS_GROUPS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeCounterparties,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, adminBody, seedParty, seedDossier, draftForDossier, seedBankLine } = kit;
const MINOR = FINANCE_BUSINESS_GROUPS_MINOR;
// biome-ignore lint/suspicious/noExplicitAny: the answers are checked against the contract by `apiCall`
const apiCall = <R = any>(id: Parameters<typeof kit.apiCall>[0], input: object, minor = MINOR) =>
  kit.apiCall<R>(id, input, minor);

const HOME = { street: 'Voorbeeldstraat 12', postcode: '1234 AB', city: 'Voorbeeld', country: 'NL' };
const OWN_IBAN = 'NL91ABNA0417164300';

let holding = '';
let trading = '';
let bankAccountId = '';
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
  bankAccountId = (
    await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: trading },
      body: { iban: OWN_IBAN, name: 'Checking', currency: 'EUR', accountCode: '1100' },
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
    invoiceNumber: `WB-${seq}`,
    supplier: { ...emptyInvoiceFields().supplier, name: supplier },
    buyer: { ...emptyInvoiceFields().buyer, ...buyer },
    totalNet: 1_000 + seq,
    totalVat: 0,
    totalGross: 1_000 + seq,
    amountDue: 1_000 + seq,
  };
}

/** A document from `party` waiting in no business for “Which business?”, addressed to `buyer`, a second apart. */
async function waiting(
  party: { id: string; name: string },
  buyer: Partial<InvoiceFields['buyer']> = { name: 'Sam de Vries', address: HOME },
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

async function dossier(id: string) {
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (!row) throw new Error(`missing dossier ${id}`);
  return row;
}

async function supplierPrivate(id: string) {
  const [row] = await db()
    .select({ privateAt: financeCounterparties.privateAt })
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, id));
  return row?.privateAt !== null && row?.privateAt !== undefined;
}

const groups = async (minor = MINOR) =>
  ((await apiCall('finance.todo', { query: { limit: 100, group: 'choice' } }, minor)).businessGroups ??
    null) as FinanceBusinessGroup[] | null;

const groupOf = (list: FinanceBusinessGroup[] | null, dossierId: string) =>
  list?.find((g) => g.dossiers.some((d) => d.id === dossierId)) ?? null;

/** The answer for `group`, sent as the web sends it: the documents it showed, each at its version. */
const answerGroup = (group: FinanceBusinessGroup | null, answer: object, keep?: (id: string) => boolean) => {
  if (!group) throw new Error('no group');
  return apiCall('finance.dossiersAnswerGroup', {
    body: {
      by: group.by,
      key: group.key,
      answer,
      dossiers: group.dossiers
        .filter((d) => keep?.(d.id) ?? true)
        .map((d) => ({ id: d.id, version: d.version })),
    },
  });
};

describe('“Which business?” in groups', () => {
  it('groups by the person addressed first, then by supplier, each document once; older apps hear of none', async () => {
    const energy = await party('Voorbeeld Energie B.V.');
    const shop = await party('Voorbeeld Winkel B.V.');
    const a = await waiting(energy);
    const b = await waiting(shop, { name: 'Dhr. Sam de Vries', address: HOME });
    // Addressed to one of the businesses: never a person's group, but its supplier's.
    const c = await waiting(energy, { name: 'Holding B.V.', vatId: 'NL000099998B57' });
    const d = await waiting(energy, { name: null });
    const lone = await waiting(await party('Voorbeeld Eenling B.V.'), { name: null });

    const list = await groups();
    const person = groupOf(list, a);
    expect(person).toMatchObject({ by: 'addressee', name: 'Dhr. Sam de Vries', waiting: 2 });
    expect(person?.dossiers.map((x) => x.id)).toEqual([a, b]);
    const bySupplier = groupOf(list, c);
    expect(bySupplier).toMatchObject({ by: 'supplier', key: `supplier:${energy.id}`, name: energy.name });
    expect(bySupplier?.dossiers.map((x) => x.id)).toEqual([c, d]);
    expect(groupOf(list, lone)).toBeNull();
    expect(await groups(MINOR - 1)).toBeNull();

    // Answering the person's group for a business answers both, as answering each alone would.
    const done = await answerGroup(person, { to: 'business', administrationId: trading });
    expect(done).toEqual({ done: 2, changed: 0, supplierPrivate: false });
    for (const id of [a, b]) {
      const row = await dossier(id);
      expect(row.adminId).toBe(trading);
      expect(row.routing?.rule).toBe('person');
    }
    expect(groupOf(await groups(), a)).toBeNull();
    // The supplier's group is still there for the rest.
    expect(groupOf(await groups(), c)?.waiting).toBe(2);
  });

  it('leaves alone what changed since To do showed it, and answers the others', async () => {
    const supplier = await party('Voorbeeld Wisselend B.V.');
    const ids = [
      await waiting(supplier, { name: null }),
      await waiting(supplier, { name: null }),
      await waiting(supplier, { name: null }),
      await waiting(supplier, { name: null }),
    ];
    const [placed, edited, ...rest] = ids as [string, string, string, string];
    const group = groupOf(await groups(), placed);
    expect(group?.dossiers.map((d) => d.id)).toEqual(ids);
    // Meanwhile one is answered alone, and another one changes.
    await apiCall('finance.dossiersRoute', {
      params: { dossierId: placed },
      body: { expectedVersion: (await dossier(placed)).version, administrationId: holding },
    });
    await db()
      .update(financeDossiers)
      .set({ version: (await dossier(edited)).version + 1 })
      .where(eq(financeDossiers.id, edited));

    const done = await answerGroup(group, { to: 'business', administrationId: trading });
    expect(done).toEqual({ done: 2, changed: 2, supplierPrivate: false });
    expect((await dossier(placed)).adminId).toBe(holding);
    expect((await dossier(edited)).adminId).toBeNull();
    for (const id of rest) expect((await dossier(id)).adminId).toBe(trading);
  });

  it('answers the one left of a group of two whose other was answered alone meanwhile', async () => {
    const lisa = { name: 'Lisa Bakker', address: { ...HOME, street: 'Voorbeeldweg 3', postcode: '1234 EF' } };
    const pairs = [
      [
        await waiting(await party('Voorbeeld Gas B.V.'), lisa),
        await waiting(await party('Voorbeeld Net B.V.'), lisa),
      ],
      await (async () => {
        const shop = await party('Voorbeeld Tweetal B.V.');
        return [await waiting(shop, { name: null }), await waiting(shop, { name: null })];
      })(),
    ] as [string, string][];
    for (const [first, second] of pairs) {
      const card = groupOf(await groups(), first);
      expect(card?.dossiers.map((d) => d.id)).toEqual([first, second]);
      await apiCall('finance.dossiersRoute', {
        params: { dossierId: first },
        body: { expectedVersion: (await dossier(first)).version, administrationId: holding },
      });
      // A group of one isn't shown any more, yet the card the owner answered showed the other.
      expect(groupOf(await groups(), second)).toBeNull();
      expect(await answerGroup(card, { to: 'business', administrationId: trading })).toEqual({
        done: 1,
        changed: 1,
        supplierPrivate: false,
      });
      expect((await dossier(first)).adminId).toBe(holding);
      expect((await dossier(second)).adminId).toBe(trading);
    }
  });

  it('never marks a supplier for a person’s group; marks it for Private on all a supplier had waiting', async () => {
    const mixed = await party('Voorbeeld Stroom B.V.');
    const other = await party('Voorbeeld Water B.V.');
    const person = [await waiting(mixed), await waiting(other)];
    const personGroup = groupOf(await groups(), person[0] as string);
    expect(personGroup?.by).toBe('addressee');
    expect(await answerGroup(personGroup, { to: 'private' })).toEqual({
      done: 2,
      changed: 0,
      supplierPrivate: false,
    });
    for (const id of person) expect((await dossier(id)).privateAt).not.toBeNull();
    expect(await supplierPrivate(mixed.id)).toBe(false);
    expect(await supplierPrivate(other.id)).toBe(false);

    // A supplier's group with one left out: the supplier keeps its next mail.
    const shop = await party('Voorbeeld Huishouden B.V.');
    const lot = [
      await waiting(shop, { name: null }),
      await waiting(shop, { name: null }),
      await waiting(shop, { name: null }),
    ];
    const shopGroup = groupOf(await groups(), lot[0] as string);
    expect(shopGroup?.by).toBe('supplier');
    const partly = await answerGroup(shopGroup, { to: 'private' }, (id) => id !== lot[2]);
    expect(partly).toEqual({ done: 2, changed: 0, supplierPrivate: false });
    expect(await supplierPrivate(shop.id)).toBe(false);

    // The last one too, on its own row alone (no group of one): now none waits. A group of all of them marks it.
    const again = [await waiting(shop, { name: null })];
    const rest = groupOf(await groups(), lot[2] as string);
    expect(rest?.dossiers.map((d) => d.id)).toEqual([lot[2], ...again]);
    expect(await answerGroup(rest, { to: 'private' })).toEqual({
      done: 2,
      changed: 0,
      supplierPrivate: true,
    });
    expect(await supplierPrivate(shop.id)).toBe(true);
  });

  it('leaves alone an invoice a new bill to the same person took out of its supplier’s group', async () => {
    const shop = await party('Voorbeeld Bezorging B.V.');
    const noor = {
      name: 'Noor Jansen',
      address: { ...HOME, street: 'Voorbeeldlaan 7', postcode: '1234 CD' },
    };
    const household = await waiting(shop, noor);
    const rest = [await waiting(shop, { name: null }), await waiting(shop, { name: null })];
    const card = groupOf(await groups(), household);
    expect(card).toMatchObject({ by: 'supplier', key: `supplier:${shop.id}` });
    expect(card?.dossiers.map((d) => d.id)).toEqual([household, ...rest]);

    // Another supplier's bill to the same person arrives: the first invoice is in that person's group now, unchanged.
    const other = await waiting(await party('Voorbeeld Water Thuis B.V.'), noor);
    const now = await groups();
    expect(groupOf(now, household)).toMatchObject({ by: 'addressee' });
    expect(groupOf(now, other)?.dossiers.map((d) => d.id)).toEqual([household, other]);

    // The supplier's card from before answers its own two, and neither sets the household's bill aside nor marks the
    // supplier while that bill still waits.
    expect(await answerGroup(card, { to: 'private' })).toEqual({
      done: 2,
      changed: 1,
      supplierPrivate: false,
    });
    for (const id of rest) expect((await dossier(id)).privateAt).not.toBeNull();
    expect(await dossier(household)).toMatchObject({ privateAt: null, setAsideAt: null, adminId: null });
    expect(await supplierPrivate(shop.id)).toBe(false);
    expect(groupOf(await groups(), household)?.by).toBe('addressee');
  });

  it('refuses a business that isn’t one of the box’s, changing nothing', async () => {
    const supplier = await party('Voorbeeld Onbekend B.V.');
    const ids = [await waiting(supplier, { name: null }), await waiting(supplier, { name: null })];
    const group = groupOf(await groups(), ids[0] as string);
    await expect(
      answerGroup(group, { to: 'business', administrationId: newId('financeAdministration') }),
    ).rejects.toThrow();
    for (const id of ids) expect((await dossier(id)).adminId).toBeNull();
  });
});

describe('a drafted invoice called private, not an invoice or a copy', () => {
  async function drafted(invoiceNumber: string) {
    const id = await seedDossier({
      adminId: holding,
      issueDate: '2026-04-01',
      invoiceNumber,
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
      supplierName: 'Voorbeeld Thuis B.V.',
    });
    await db()
      .update(financeDossiers)
      .set({
        routing: {
          decision: 'assigned',
          rule: 'buyer_address',
          evidence: [],
          candidates: [holding],
          reason: null,
        },
      })
      .where(eq(financeDossiers.id, id));
    const draft = await draftForDossier(id);
    expect(draft.madeBy).toBe('rule');
    return { id, draft };
  }

  const act = async (dossierId: string, body: object) =>
    apiCall('finance.dossiersAct', {
      params: { dossierId },
      body: { expectedVersion: (await dossier(dossierId)).version, ...body },
    });

  const draftStatus = async (id: string) =>
    (await db().select().from(financeProposals).where(eq(financeProposals.id, id)))[0]?.status;

  it('Private lets Whombat’s own draft go and takes it out of the business it was routed to', async () => {
    const { id, draft } = await drafted('HH-1');
    expect((await dossier(id)).status).toBe('proposed');
    const answer = await act(id, { action: 'private' });
    expect(answer.dossier).toMatchObject({ status: 'not_invoice', administrationId: null, private: true });
    expect(await draftStatus(draft.id)).toBe('superseded');
  });

  it('Not an invoice and Duplicate let it go too', async () => {
    const first = await drafted('HH-2');
    expect((await act(first.id, { action: 'not_invoice' })).dossier.status).toBe('not_invoice');
    expect(await draftStatus(first.draft.id)).toBe('superseded');

    const original = await drafted('HH-3');
    const copy = await drafted('HH-4');
    const answer = await act(copy.id, { action: 'duplicate', of: original.id });
    expect(answer.dossier).toMatchObject({ status: 'duplicate', duplicateOf: original.id });
    expect(await draftStatus(copy.draft.id)).toBe('superseded');
    expect(await draftStatus(original.draft.id)).toBe('draft');
  });

  it('still asks to reject a draft someone made first, and changes nothing', async () => {
    const { id, draft } = await drafted('HH-5');
    await db().update(financeProposals).set({ madeBy: 'person' }).where(eq(financeProposals.id, draft.id));
    for (const action of ['private', 'not_invoice'])
      await expect(act(id, { action })).rejects.toMatchObject({ extra: { details: { code: 'has_draft' } } });
    const row = await dossier(id);
    expect(row).toMatchObject({ status: 'proposed', adminId: holding, privateAt: null });
    expect(await draftStatus(draft.id)).toBe('draft');
  });

  it('asks to reject Whombat’s draft once the owner changed it, as one of theirs', async () => {
    const original = await drafted('HH-6');
    const { id, draft } = await drafted('HH-7');
    await apiCall('finance.proposalsUpdate', {
      params: { proposalId: draft.id },
      body: { expectedVersion: draft.version, entryDate: '2026-04-02' },
    });
    const [changed] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    expect(changed).toMatchObject({ status: 'draft', edited: true });
    for (const body of [
      { action: 'private' },
      { action: 'not_invoice' },
      { action: 'duplicate', of: original.id },
    ])
      await expect(act(id, body)).rejects.toMatchObject({ extra: { details: { code: 'has_draft' } } });
    expect(await dossier(id)).toMatchObject({ status: 'proposed', adminId: holding, privateAt: null });
    expect(await draftStatus(draft.id)).toBe('draft');
  });
});

describe('the payment on the document’s page', () => {
  it('names the business whose account paid an invoice that waits for “Which business?”', async () => {
    const supplier = await party('Voorbeeld Elektro B.V.');
    const id = await waiting(supplier, { name: null });
    const { totalGross } = (await dossier(id)).fields;
    const lineId = await seedBankLine({
      adminId: trading,
      bankAccountId,
      amount: -(totalGross ?? 0),
      bookingDate: '2026-03-05',
      counterpartyName: supplier.name,
      description: (await dossier(id)).fields.invoiceNumber ?? '',
    });
    const page = await apiCall('finance.dossiersGet', { params: { dossierId: id } });
    expect(page.paidFrom).toMatchObject({ administrationId: trading, bankLine: { id: lineId } });
    const older = await apiCall('finance.dossiersGet', { params: { dossierId: id } }, MINOR - 1);
    expect(older.paidFrom).toBeUndefined();
  });
});
