/**
 * Supplier cards with good first guesses, end to end through the commit pipeline:
 * - a card suggests from Whombat's list of well-known suppliers, else from the words on the invoices, and says where
 *   the suggestion comes from; an app below session minor 108 gets neither (only the owner's own choice elsewhere);
 * - *Use all suggestions* makes each ticked card's choice as its own command does, and names a card that refuses;
 * - the newer choices book on their template account (added when the chart lacks it), bank costs on the bank-costs
 *   account; an older app sees such a choice as *Something else…* on that account and may still change it;
 * - a newer choice is stored as the release before it reads it (*Something else…* on its account), and read back as
 *   itself;
 * - *Private* takes the invoices the card listed out of the business and marks the supplier; one that came after the
 *   card was shown stays, and one listed that changed since (gone from the card, or read again and still on it)
 *   refuses the choice; *Use all suggestions* never takes *Private*;
 * - *Let my accountant decide* books with the invoice's VAT, and the VAT return and the accountant's list count it as
 *   a guess to check, on screen and in their files.
 * Needs Postgres: the cards read the waiting drafts, the parties and the charts in one snapshot, and the choices
 * redraft and put documents aside in the same transaction.
 */
import { randomBytes } from 'node:crypto';
import {
  type FinanceSupplierCard,
  type FinanceTodoList,
  newId,
  SUPPLIER_CHOICE_KEYS_BEFORE_MORE,
  type SupplierChoiceKey,
} from '@whombat/core';
import { FINANCE_DOCUMENT_GUESSES_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeAdministrations,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeCsv } from '../reports/csv';
import { financeSupplierChoice, financeSupplierChoices } from './supplier-choice';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, apiCall, adminBody, seedParty, seedDossier, draftForDossier, pendingDraftOf } = kit;

beforeAll(() => kit.init());

const OLDER = FINANCE_DOCUMENT_GUESSES_MINOR - 1;

async function business(name: string) {
  const made = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, { vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }] }),
  });
  return made.administration.id as string;
}

async function cards(
  adminId: string,
  minor = FINANCE_DOCUMENT_GUESSES_MINOR,
): Promise<FinanceSupplierCard[]> {
  const list = await apiCall<FinanceTodoList>(
    'finance.todo',
    { query: { administrationId: adminId, limit: 100 } },
    minor,
  );
  return list.supplierCards ?? [];
}

const cardOf = (list: readonly FinanceSupplierCard[], counterpartyId: string) =>
  list.find((c) => c.counterpartyId === counterpartyId);

/** A Dutch supplier's invoice at 21%, drafted on the suspense account as Whombat doesn't know what it is for. */
async function invoice(adminId: string, counterpartyId: string, name: string, n: number, line = 'Diensten') {
  const id = await seedDossier({
    adminId,
    counterpartyId,
    issueDate: `2026-05-1${n}`,
    invoiceNumber: `${name.slice(0, 3).toUpperCase()}-${n}`,
    net: 10000,
    vat: 2100,
    vatRate: '21',
    supplierName: name,
    lineDescription: line,
  });
  await draftForDossier(id);
  return id;
}

/** The dossier's PDF, as intake keeps it: its booking's lines point to it. */
async function withDocument(dossierId: string) {
  const id = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const at = new Date();
  await db()
    .insert(financeDocuments)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 2048,
      mediaType: 'application/pdf',
      originalName: 'factuur.pdf',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: at,
      textExtracted: true,
      createdAt: at,
      updatedAt: at,
    });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId: id, role: 'original', createdAt: at });
}

/** What a command did, or why it failed. */
function okOf<T>(out: { status: string; result?: T }): T {
  if (out.status !== 'ok' || out.result === undefined) throw new Error(`failed: ${JSON.stringify(out)}`);
  return out.result;
}

async function choose(
  adminId: string,
  counterpartyId: string,
  choice: SupplierChoiceKey,
  accountCode?: string,
) {
  return okOf(
    await t.commit(IDS.mara, financeSupplierChoice, {
      counterpartyId,
      body: { administrationId: adminId, choice, expected: null, ...(accountCode ? { accountCode } : {}) },
    }),
  );
}

type Shown = NonNullable<FinanceSupplierCard['dossiers']>;

/** *Private* on the card as shown: the documents it listed, at the versions it showed. */
function choosePrivate(adminId: string, counterpartyId: string, dossiers: Shown) {
  return t.commit(IDS.mara, financeSupplierChoice, {
    counterpartyId,
    body: { administrationId: adminId, choice: 'private', expected: null, dossiers: [...dossiers] },
  });
}

/** The ids of the documents a card lists. */
const idsOf = (docs: Shown | undefined) => (docs ?? []).map((d) => d.id);

/** The supplier's stored choice in a business, as the database holds it. */
async function storedChoice(counterpartyId: string, adminId: string) {
  const [party] = await db()
    .select({ choice: financeCounterparties.supplierChoice })
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, counterpartyId));
  return party?.choice[adminId];
}

async function mainAccountOf(dossierId: string) {
  const draft = await pendingDraftOf(dossierId);
  return draft?.lines.find((l) => l.debit > 0 && l.vatBase !== null)?.accountCode ?? null;
}

describe('a supplier card’s first guess', () => {
  it('comes from the list of well-known suppliers, else the invoices’ words, and only for a newer app', async () => {
    const admin = await business('GuessA');
    const kpn = await seedParty(admin, 'KPN B.V.');
    const studio = await seedParty(admin, 'Voorbeeld Studio');
    const plain = await seedParty(admin, 'Voorbeeld Diensten');
    await invoice(admin, kpn, 'KPN B.V.', 1);
    await invoice(admin, studio, 'Voorbeeld Studio', 2, 'Jaarlicentie ontwerpprogramma');
    await invoice(admin, plain, 'Voorbeeld Diensten', 3, 'Werkzaamheden mei');

    const now = await cards(admin);
    expect(cardOf(now, kpn)).toMatchObject({ suggested: 'phone_internet', suggestedFrom: 'known_supplier' });
    expect(cardOf(now, studio)).toMatchObject({
      suggested: 'software',
      suggestedFrom: 'invoice_words',
      suggestedWord: 'jaarlicentie',
    });
    expect(cardOf(now, plain)?.suggested).toBeNull();
    expect(cardOf(now, plain)?.options.map((o) => o.choice)).toEqual(
      expect.arrayContaining(['car', 'marketing', 'bank_costs', 'private', 'for_accountant']),
    );

    const older = await cards(admin, OLDER);
    for (const card of older) {
      expect(card.suggested).toBeNull();
      expect(card).not.toHaveProperty('suggestedFrom');
      expect(card.options.map((o) => o.choice)).not.toContain('car');
      expect(card.options.map((o) => o.choice)).not.toContain('private');
    }
  });
});

describe('Use all suggestions', () => {
  it('makes each ticked card’s choice and names the card that refuses', async () => {
    const admin = await business('GuessB');
    const kpn = await seedParty(admin, 'KPN B.V.');
    const hosting = await seedParty(admin, 'Voorbeeld Hosting');
    const other = await seedParty(admin, 'Voorbeeld Advies');
    const dKpn = await invoice(admin, kpn, 'KPN B.V.', 1);
    const dHost = await invoice(admin, hosting, 'Voorbeeld Hosting', 2, 'Webhosting pakket M');
    await invoice(admin, other, 'Voorbeeld Advies', 3);

    const done = okOf(
      await t.commit(IDS.mara, financeSupplierChoices, {
        choices: [
          { administrationId: admin, counterpartyId: kpn, choice: 'phone_internet', expected: null },
          { administrationId: admin, counterpartyId: hosting, choice: 'hosting', expected: null },
          // Shown as chosen already, which it isn't: the card refuses and the rest go on.
          {
            administrationId: admin,
            counterpartyId: other,
            choice: 'office',
            expected: { choice: 'software', accountCode: '4220' },
          },
        ],
      }),
    );
    expect(done).toMatchObject({ done: 2, redrafted: 2, private: 0 });
    expect(done.refused).toEqual([
      { administrationId: admin, counterpartyId: other, code: 'stale', reason: null },
    ]);
    expect(await mainAccountOf(dKpn)).toBe('4210');
    expect(await mainAccountOf(dHost)).toBe('4220');
    const left = await cards(admin);
    expect(cardOf(left, other)?.chosen).toBeNull();
    expect(cardOf(left, kpn)?.chosen).toMatchObject({ choice: 'phone_internet', accountCode: '4210' });
  });
});

describe('the newer choices', () => {
  it('book on their template account, adding it when the chart lacks it, bank costs on the bank-costs account', async () => {
    const admin = await business('GuessC');
    const car = await seedParty(admin, 'Voorbeeld Garage');
    const course = await seedParty(admin, 'Voorbeeld Academie');
    const psp = await seedParty(admin, 'Voorbeeld Payments');
    const dCar = await invoice(admin, car, 'Voorbeeld Garage', 1);
    const dCourse = await invoice(admin, course, 'Voorbeeld Academie', 2);
    const dPsp = await invoice(admin, psp, 'Voorbeeld Payments', 3);
    // This chart came without a training account.
    await db()
      .delete(financeAccounts)
      .where(and(eq(financeAccounts.adminId, admin), eq(financeAccounts.code, '4040')));

    await choose(admin, car, 'car');
    expect(await mainAccountOf(dCar)).toBe('4300');
    // Stored as the release before the newer choices reads it, should the box go back to it: Something else… on the
    // account; this release reads it back as Car and fuel.
    const stored = await storedChoice(car, admin);
    expect(stored).toMatchObject({ choice: 'other', plain: 'car', accountCode: '4300' });
    expect(SUPPLIER_CHOICE_KEYS_BEFORE_MORE.has(stored?.choice as SupplierChoiceKey)).toBe(true);
    expect(cardOf(await cards(admin), car)?.chosen).toMatchObject({ choice: 'car', accountCode: '4300' });
    const trained = await choose(admin, course, 'training');
    expect(trained.redrafted).toBe(1);
    expect(await mainAccountOf(dCourse)).toBe('4040');
    const [added] = await db()
      .select({ name: financeAccounts.name, role: financeAccounts.role })
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, admin), eq(financeAccounts.code, '4040')));
    expect(added).toEqual({ name: 'Opleidingskosten', role: null });
    await choose(admin, psp, 'bank_costs');
    expect(await mainAccountOf(dPsp)).toBe('4900');
    expect(await storedChoice(psp, admin)).toMatchObject({ choice: 'other', plain: 'bank_costs' });

    // An older app reads the car choice as Something else… on its account, and its press with that isn't stale.
    const older = cardOf(await cards(admin, OLDER), car);
    expect(older?.chosen).toMatchObject({ choice: 'other', accountCode: '4300' });
    const again = okOf(
      await t.commit(IDS.mara, financeSupplierChoice, {
        counterpartyId: car,
        body: {
          administrationId: admin,
          choice: 'office',
          expected: { choice: 'other', accountCode: '4300' },
        },
      }),
    );
    expect(again.card?.chosen?.choice).toBe('office');
    // A choice the release before knows is stored as itself.
    expect(await storedChoice(car, admin)).not.toHaveProperty('plain');
    expect(await storedChoice(car, admin)).toMatchObject({ choice: 'office' });
  });

  it('Private takes the invoices the card listed out of the business and marks the supplier', async () => {
    const admin = await business('GuessD');
    const shop = await seedParty(admin, 'Albert Heijn B.V.');
    const d1 = await invoice(admin, shop, 'Albert Heijn B.V.', 1);
    const d2 = await invoice(admin, shop, 'Albert Heijn B.V.', 2);
    const shown = cardOf(await cards(admin), shop);
    expect(shown).toMatchObject({ suggested: 'private', suggestedFrom: 'known_supplier' });
    expect(idsOf(shown?.dossiers)).toEqual([d1, d2]);
    // An older app never gets the list (nor Private).
    expect(cardOf(await cards(admin, OLDER), shop)).not.toHaveProperty('dossiers');
    // Private names what it takes out.
    await expect(choose(admin, shop, 'private')).rejects.toThrow();

    // Another invoice comes in while the card is open: it isn't one the owner saw.
    const d3 = await invoice(admin, shop, 'Albert Heijn B.V.', 3);
    const done = okOf(await choosePrivate(admin, shop, shown?.dossiers ?? []));
    expect(done).toMatchObject({ privateCount: 2 });
    expect(done.card).toMatchObject({ documents: 1, chosen: null });
    expect(idsOf(done.card?.dossiers)).toEqual([d3]);
    const rows = await db()
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        privateAt: financeDossiers.privateAt,
      })
      .from(financeDossiers)
      .where(eq(financeDossiers.counterpartyId, shop));
    for (const r of rows.filter((x) => x.id !== d3))
      expect(r).toMatchObject({ adminId: null, privateAt: expect.any(Date) });
    expect(rows.find((r) => r.id === d3)).toMatchObject({ adminId: admin, privateAt: null });
    expect(await pendingDraftOf(d1)).toBeNull();
    expect(await pendingDraftOf(d2)).toBeNull();
    expect(await pendingDraftOf(d3)).not.toBeNull();
    const [party] = await db()
      .select({ privateAt: financeCounterparties.privateAt, choice: financeCounterparties.supplierChoice })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, shop));
    expect(party?.privateAt).toBeInstanceOf(Date);
    expect(party?.choice[admin]).toBeUndefined();
    const left = cardOf(await cards(admin), shop)?.dossiers;
    expect(idsOf(left)).toEqual([d3]);

    // A listed invoice that no longer waits on the card (set aside already) refuses the choice; nothing changes.
    const listed = [...(shown?.dossiers ?? []).slice(0, 1), ...(left ?? [])];
    await expect(choosePrivate(admin, shop, listed)).rejects.toMatchObject({
      extra: { details: { code: 'stale' } },
    });
    expect(await pendingDraftOf(d3)).not.toBeNull();
  });

  it('Private refuses an invoice read again since, even when it still waits on the card', async () => {
    const admin = await business('GuessF');
    const shop = await seedParty(admin, 'Albert Heijn B.V.');
    const d1 = await invoice(admin, shop, 'Albert Heijn B.V.', 1);
    const d2 = await invoice(admin, shop, 'Albert Heijn B.V.', 2);
    const shown = cardOf(await cards(admin), shop)?.dossiers ?? [];
    expect(idsOf(shown)).toEqual([d1, d2]);
    const was = shown[1]?.version ?? 0;
    // Read again after the card was shown: the same supplier and business, so it stays on the card, but it is another
    // version of the invoice than the one the owner saw.
    await db()
      .update(financeDossiers)
      .set({ version: was + 1 })
      .where(eq(financeDossiers.id, d2));
    expect(cardOf(await cards(admin), shop)?.dossiers).toEqual([shown[0], { id: d2, version: was + 1 }]);

    await expect(choosePrivate(admin, shop, shown)).rejects.toMatchObject({
      extra: { details: { code: 'stale' } },
    });
    // Nothing was taken out, and the supplier isn't marked.
    expect(await pendingDraftOf(d1)).not.toBeNull();
    expect(await pendingDraftOf(d2)).not.toBeNull();
    const [party] = await db()
      .select({ privateAt: financeCounterparties.privateAt })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, shop));
    expect(party?.privateAt).toBeNull();

    // The card as it is now takes both out.
    const again = cardOf(await cards(admin), shop)?.dossiers ?? [];
    expect(okOf(await choosePrivate(admin, shop, again))).toMatchObject({ privateCount: 2 });
  });

  it('Use all suggestions never takes Private', async () => {
    const admin = await business('GuessG');
    const shop = await seedParty(admin, 'Albert Heijn B.V.');
    const kpn = await seedParty(admin, 'KPN B.V.');
    await invoice(admin, shop, 'Albert Heijn B.V.', 1);
    await invoice(admin, kpn, 'KPN B.V.', 2);
    const shown = await cards(admin);
    expect(cardOf(shown, shop)?.suggested).toBe('private');
    const use = t.commit(IDS.mara, financeSupplierChoices, {
      choices: [
        { administrationId: admin, counterpartyId: kpn, choice: 'phone_internet', expected: null },
        {
          administrationId: admin,
          counterpartyId: shop,
          choice: 'private',
          expected: null,
          dossiers: cardOf(shown, shop)?.dossiers ?? [],
        },
      ],
    });
    await expect(use).rejects.toThrow();
    // Nothing was used: the supplier keeps its card and isn't marked.
    expect(cardOf(await cards(admin), kpn)?.chosen).toBeNull();
    const [party] = await db()
      .select({ privateAt: financeCounterparties.privateAt })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, shop));
    expect(party?.privateAt).toBeNull();
  });
});

describe('Let my accountant decide', () => {
  it('books with the invoice’s VAT, counted as a guess on the VAT return and the accountant’s list', async () => {
    const admin = await business('GuessE');
    const party = await seedParty(admin, 'Voorbeeld Twijfel');
    const id = await invoice(admin, party, 'Voorbeeld Twijfel', 1);
    await withDocument(id);
    await choose(admin, party, 'for_accountant');
    const draft = await pendingDraftOf(id);
    if (!draft) throw new Error('no draft');
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: draft.id },
      body: { expectedVersion: draft.version, idempotencyKey: `guess-${draft.id}` },
    });

    // Booked on the day it reached the books: the return and the list are read for that day's quarter.
    const [entry] = await db()
      .select({ day: financeEntries.entryDate })
      .from(financeEntries)
      .where(eq(financeEntries.adminId, admin));
    const day = entry?.day ?? '';
    const quarter = Math.ceil(Number(day.slice(5, 7)) / 3);
    const query = { administrationId: admin, period: `${day.slice(0, 4)}-Q${quarter}` };
    const now = FINANCE_DOCUMENT_GUESSES_MINOR;
    expect((await apiCall('finance.reportsVat', { query }, now)).vatGuesses).toBe(1);
    expect(await apiCall('finance.reportsVat', { query }, OLDER)).not.toHaveProperty('vatGuesses');
    const range = {
      administrationId: admin,
      from: `${day.slice(0, 4)}-01-01`,
      to: `${day.slice(0, 4)}-12-31`,
    };
    const list = await apiCall('finance.reportsAccountant', { query: range }, now);
    expect(list.vatGuesses).toBe(1);
    expect(list.items.find((i: { kind: string }) => i.kind === 'suspense_open')).toMatchObject({
      vatGuess: true,
    });
    const older = await apiCall('finance.reportsAccountant', { query: range }, OLDER);
    expect(older).not.toHaveProperty('vatGuesses');
    expect(older.items.find((i: { kind: string }) => i.kind === 'suspense_open')).not.toHaveProperty(
      'vatGuess',
    );

    // The files the accountant gets say so too: a count on the VAT return's, a count and the row on the list's.
    const [row] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, admin));
    if (!row) throw new Error('no business');
    const today = await kit.serverToday();
    const vatCsv = (await financeCsv(db(), row, { report: 'vat', period: query.period }, today)).csv;
    expect(vatCsv).toMatch(/vat guesses,+1,/);
    const listCsv = (
      await financeCsv(db(), row, { report: 'accountant', from: range.from, to: range.to }, today)
    ).csv;
    const guessed = listCsv.split('\n').filter((l) => l.includes('VAT is a guess'));
    expect(guessed.map((l) => l.split(',')[0])).toEqual(['open suspense']);
    expect(listCsv).toMatch(/^note,.*1 booking has VAT that is a guess/m);
  });
});
