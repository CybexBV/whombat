/**
 * One plain choice per supplier, end to end through the commit pipeline:
 * - a supplier whose invoices wait on the suspense account gets one card in To do (from session minor 89), and the
 *   drafts it covers leave the list; below minor 89 there is no card and the drafts stay;
 * - the choice teaches the supplier's account, VAT and reverse-charge rate, redrafts its untouched drafts at once and
 *   they are ready to book; an edited draft is left alone;
 * - the card keeps the choice, can change it until something is booked with it, and refuses a stale press;
 * - a Dutch supplier's 21% stays on its suspense draft, so choosing the account is the only question left, and each of
 *   its invoices keeps its own Dutch rate after the choice;
 * - a press is stale when the card showed another choice or another account for *Something else…*;
 * - the answer counts as ready only what To do puts in *Ready*;
 * - *Let my accountant decide* keeps reverse charge for a supplier that is also a customer;
 * - a card names no account of the chart that isn't open on its invoices' days, as the choice adds one then, and
 *   suggests none from another business either;
 * - a reverse-charge booking teaches its rate, so the supplier's next invoice drafts complete;
 * - a choice that learned EU reverse charge from most invoices leaves a Swiss one's VAT to the owner;
 * - a choice that taught no VAT leaves each invoice asking about it, whatever the account's own default says, until a
 *   booking teaches a code; a supplier without a choice still takes the account's default;
 * - a stopped business's card leaves out what it holds after its stop day (routing moves it), and the choice too, and
 *   once chosen shows beside no period after the stop.
 * Needs Postgres: the choice runs `learnDefaults`'s store, the redraft and To do's snapshot together in one
 * transaction, and the card reads what was booked since through the journal.
 */
import { type FinanceTodoList, newId, type ProposalLine, type SupplierChoiceKey } from '@whombat/core';
import { FINANCE_SUPPLIER_CHOICE_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeAdministrations,
  financeCounterparties,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeUpdateProposal } from '../commands/booking';
import { withProblems } from './proposals';
import { financeSupplierChoice } from './supplier-choice';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall, adminBody, seedParty, seedDossier, draftForDossier, pendingDraftOf } = kit;

beforeAll(() => kit.init());

async function business(name: string) {
  const made = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, { vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }] }),
  });
  return made.administration.id as string;
}

async function todo(adminId: string, minor = FINANCE_SUPPLIER_CHOICE_MINOR): Promise<FinanceTodoList> {
  return apiCall<FinanceTodoList>(
    'finance.todo',
    { query: { administrationId: adminId, limit: 100 } },
    minor,
  );
}

/** The drafts and documents To do lists on their own. */
const listed = (list: FinanceTodoList) =>
  new Set(list.items.flatMap((i) => [i.proposal?.id, i.dossier?.id].filter((x): x is string => !!x)));

/** What a card showed as chosen: the choice and its account. */
type Shown = { choice: SupplierChoiceKey; accountCode: string | null } | null;
const shown = (choice: SupplierChoiceKey, accountCode: string | null): Shown => ({ choice, accountCode });

function choose(
  adminId: string,
  counterpartyId: string,
  choice: SupplierChoiceKey,
  expected: Shown,
  { actor = IDS.mara, accountCode }: { actor?: string; accountCode?: string } = {},
) {
  return t.commit(actor, financeSupplierChoice, {
    counterpartyId,
    body: { administrationId: adminId, choice, expected, ...(accountCode ? { accountCode } : {}) },
  });
}

const refused = (code: string) => ({ extra: { details: { code } } });

async function problemsOf(dossierId: string) {
  const row = await pendingDraftOf(dossierId);
  if (!row) throw new Error(`no draft for ${dossierId}`);
  const [checked] = await withProblems(db(), [row]);
  return checked?.problems ?? [];
}

async function partyRow(id: string) {
  const [row] = await db().select().from(financeCounterparties).where(eq(financeCounterparties.id, id));
  if (!row) throw new Error(`missing party ${id}`);
  return row;
}

const brief = (lines: readonly ProposalLine[]) => lines.map((l) => [l.accountCode, l.vatCode]);

/** An Irish supplier's invoice without VAT, as a cloud service bills a Dutch business. */
function irishInvoice(adminId: string, counterpartyId: string, n: number) {
  return seedDossier({
    adminId,
    counterpartyId,
    issueDate: `2026-05-0${n}`,
    invoiceNumber: `IE-${n}`,
    net: 10000,
    vat: 0,
    vatRate: '0',
    supplierName: 'Example Cloud Ltd',
    supplierVatId: 'IE0000000AB',
  });
}

describe('a supplier card', () => {
  it('teaches the supplier at once and makes its waiting drafts ready, leaving an edited one alone', async () => {
    const admin = await business('ChoiceA');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const d1 = await irishInvoice(admin, cloud, 1);
    const d2 = await irishInvoice(admin, cloud, 2);
    const dEdited = await irishInvoice(admin, cloud, 3);
    const p1 = await draftForDossier(d1);
    const p2 = await draftForDossier(d2);
    const pEdited = await draftForDossier(dEdited);
    // On the suspense account, and VAT from abroad waits for the choice too.
    for (const p of [p1, p2, pEdited])
      expect(p.lines.find((l) => l.accountCode === '1990')).toMatchObject({
        placeholder: true,
        vatCode: 'review',
      });
    // The owner moves one draft by hand: it is theirs now.
    const edited = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pEdited.id,
      expectedVersion: pEdited.version,
      lines: pEdited.lines.map((l) => {
        if (l.accountCode !== '1990') return l;
        const { placeholder: _, ...rest } = l;
        return { ...rest, accountCode: '4300' };
      }),
    });
    expect(edited.status).toBe('ok');

    // From minor 89 one card covers the two untouched drafts; below it they stay in the list as they were.
    const before = await todo(admin);
    const card = before.supplierCards?.find((c) => c.counterpartyId === cloud);
    expect(card).toMatchObject({ administrationId: admin, documents: 2, chosen: null, suggested: null });
    expect(card?.options.map((o) => o.choice)).toContain('for_accountant');
    expect(card?.options.find((o) => o.choice === 'software')?.accountCode).toBe('4220');
    for (const id of [p1.id, p2.id, d1, d2]) expect(listed(before).has(id)).toBe(false);
    expect(listed(before).has(pEdited.id)).toBe(true);
    const older = await todo(admin, FINANCE_SUPPLIER_CHOICE_MINOR - 1);
    expect(older.supplierCards).toBeUndefined();
    expect(listed(older).has(p1.id)).toBe(true);
    expect(older.counts.look).toBeGreaterThan(before.counts.look);

    const done = await choose(admin, cloud, 'software', null);
    if (done.status !== 'ok') throw new Error(`choice failed: ${JSON.stringify(done)}`);
    expect(done.result).toMatchObject({ redrafted: 2, ready: 2 });
    expect(done.result.card?.chosen).toMatchObject({ choice: 'software', accountCode: '4220' });

    // Learned where a booking teaches it, with the reverse-charge rate.
    const party = await partyRow(cloud);
    expect(party.defaultAccountCode[admin]).toBe('4220');
    expect(party.defaultVatCode[admin]).toBe('eu_services');
    expect(party.defaultVatRate[admin]).toBe('21');
    expect(party.supplierChoice[admin]?.choice).toBe('software');

    for (const [dossierId, old] of [
      [d1, p1],
      [d2, p2],
    ] as const) {
      const next = await pendingDraftOf(dossierId);
      expect(next?.id).not.toBe(old.id);
      expect(next?.madeBy).toBe('rule');
      expect(brief(next?.lines ?? [])).toEqual([
        ['4220', 'eu_services'],
        ['1520', 'eu_services'],
        ['1530', 'eu_services'],
        ['1600', null],
      ]);
      expect(await problemsOf(dossierId)).toEqual([]);
    }
    const stillEdited = await pendingDraftOf(dEdited);
    expect(stillEdited?.id).toBe(pEdited.id);
    expect(stillEdited?.lines.some((l) => l.accountCode === '4300')).toBe(true);

    // The card stays with the choice made, the drafts are back in the list, ready.
    const after = await todo(admin);
    expect(after.supplierCards?.find((c) => c.counterpartyId === cloud)?.chosen?.choice).toBe('software');
    const readyIds = new Set(
      after.items.filter((i) => i.group === 'ready').flatMap((i) => i.proposal?.id ?? []),
    );
    const n1 = await pendingDraftOf(d1);
    expect(n1 && readyIds.has(n1.id)).toBe(true);

    // A press on what the card showed before is refused; a change from what it shows now goes through.
    await expect(choose(admin, cloud, 'hosting', null)).rejects.toMatchObject(refused('stale'));
    // The assistant gets no say in it.
    await expect(
      choose(admin, cloud, 'hosting', shown('software', '4220'), { actor: IDS.dusty }),
    ).rejects.toMatchObject(refused('owner_only'));
    const changed = await choose(admin, cloud, 'accountant', shown('software', '4220'));
    if (changed.status !== 'ok') throw new Error('change failed');
    expect((await partyRow(cloud)).defaultAccountCode[admin]).toBe('4600');
    expect(brief((await pendingDraftOf(d1))?.lines ?? [])[0]).toEqual(['4600', 'eu_services']);

    // Once something is booked with it, the choice is the supplier's and the card goes.
    const toBook = await pendingDraftOf(d1);
    if (!toBook) throw new Error('no draft to book');
    const booked = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: toBook.id,
      expectedVersion: toBook.version,
      idempotencyKey: key(),
    });
    expect(booked.status).toBe('ok');
    const later = await todo(admin);
    expect(later.supplierCards?.some((c) => c.counterpartyId === cloud)).toBe(false);
    await expect(choose(admin, cloud, 'software', shown('accountant', '4600'))).rejects.toMatchObject(
      refused('stale'),
    );
  });

  it('suggests the choice made for the supplier in another business without applying it', async () => {
    const first = await business('ChoiceFirst');
    const second = await business('ChoiceSecond');
    const telco = await seedParty(first, 'Voorbeeld Telecom B.V.', {
      country: 'NL',
      vatId: 'NL001122337B01',
    });
    const dutch = (adminId: string, n: number) =>
      seedDossier({
        adminId,
        counterpartyId: telco,
        issueDate: `2026-06-0${n}`,
        invoiceNumber: `TC-${adminId.slice(-4)}-${n}`,
        net: 10000,
        vat: 2100,
        vatRate: '21',
        supplierName: 'Voorbeeld Telecom B.V.',
        supplierVatId: 'NL001122337B01',
      });
    const a1 = await dutch(first, 1);
    const b1 = await dutch(second, 2);
    const pa = await draftForDossier(a1);
    await draftForDossier(b1);
    // A Dutch rate stays on the suspense draft: only the account is left to choose.
    expect(pa.lines.find((l) => l.accountCode === '1990')?.vatCode).toBe('nl_high');
    expect(await problemsOf(a1)).toEqual(['choose_account']);

    const done = await choose(first, telco, 'phone_internet', null);
    if (done.status !== 'ok') throw new Error('choice failed');
    expect(done.result.ready).toBe(1);
    expect((await partyRow(telco)).defaultVatCode[first]).toBe('nl_high');

    const elsewhere = (await todo(second)).supplierCards?.find((c) => c.counterpartyId === telco);
    expect(elsewhere).toMatchObject({ suggested: 'phone_internet', chosen: null });
    expect((await partyRow(telco)).defaultAccountCode[second]).toBeUndefined();
  });

  it('suggests an account picked in another business only while it is open on the card’s days here', async () => {
    const first = await business('SuggestFirst');
    const second = await business('SuggestSecond');
    const ads = await seedParty(first, 'Voorbeeld Reclame B.V.', { country: 'NL', vatId: 'NL001122343B01' });
    const invoice = (adminId: string, n: number) =>
      seedDossier({
        adminId,
        counterpartyId: ads,
        issueDate: `2026-06-0${n}`,
        invoiceNumber: `AD-${adminId.slice(-4)}-${n}`,
        net: 10000,
        vat: 2100,
        vatRate: '21',
        supplierName: 'Voorbeeld Reclame B.V.',
        supplierVatId: 'NL001122343B01',
      });
    await draftForDossier(await invoice(first, 1));
    await draftForDossier(await invoice(second, 2));
    // *Something else…* in the first business, on the advertising account both charts have.
    const done = await choose(first, ads, 'other', null, { accountCode: '4500' });
    if (done.status !== 'ok') throw new Error('choice failed');
    const cardHere = async () => (await todo(second)).supplierCards?.find((c) => c.counterpartyId === ads);
    expect(await cardHere()).toMatchObject({ suggested: 'other', suggestedAccountCode: '4500' });

    // The second business closed that account before its invoice: the picker leaves it out, so nothing is suggested.
    await db()
      .update(financeAccounts)
      .set({ activeUntil: '2026-05-31' })
      .where(and(eq(financeAccounts.adminId, second), eq(financeAccounts.code, '4500')));
    expect(await cardHere()).toMatchObject({ suggested: null, suggestedAccountCode: null, chosen: null });
  });

  it('books on the suspense account on purpose when the accountant decides', async () => {
    const admin = await business('ChoiceAccountant');
    const shop = await seedParty(admin, 'Voorbeeld Winkel B.V.', { country: 'NL', vatId: 'NL001122338B01' });
    const d1 = await seedDossier({
      adminId: admin,
      counterpartyId: shop,
      issueDate: '2026-06-10',
      invoiceNumber: 'WK-1',
      net: 10000,
      vat: 900,
      vatRate: '9',
      supplierName: 'Voorbeeld Winkel B.V.',
      supplierVatId: 'NL001122338B01',
    });
    await draftForDossier(d1);
    const done = await choose(admin, shop, 'for_accountant', null);
    if (done.status !== 'ok') throw new Error('choice failed');
    expect(done.result).toMatchObject({ redrafted: 1, ready: 1 });
    const next = await pendingDraftOf(d1);
    const main = next?.lines.find((l) => l.accountCode === '1990');
    expect(main?.placeholder).toBeFalsy();
    expect(main?.vatCode).toBe('nl_low');
    // Suspense is never a learned account.
    expect((await partyRow(shop)).defaultAccountCode[admin]).toBeUndefined();
  });

  it('keeps each Dutch invoice’s own rate when the choice learns the rate most of them show', async () => {
    const admin = await business('ChoiceRates');
    const telco = await seedParty(admin, 'Voorbeeld Telecom B.V.', {
      country: 'NL',
      vatId: 'NL001122339B01',
    });
    // As a PDF reads them: the rate without a VAT code.
    const invoice = (n: number, rate: '21' | '9') =>
      seedDossier({
        adminId: admin,
        counterpartyId: telco,
        issueDate: `2026-06-0${n}`,
        invoiceNumber: `TR-${n}`,
        net: 10000,
        vat: rate === '21' ? 2100 : 900,
        vatRate: rate,
        supplierName: 'Voorbeeld Telecom B.V.',
        supplierVatId: 'NL001122339B01',
      });
    const dossiers = [await invoice(1, '21'), await invoice(2, '21'), await invoice(3, '9')];
    for (const d of dossiers) await draftForDossier(d);

    const done = await choose(admin, telco, 'phone_internet', null);
    if (done.status !== 'ok') throw new Error('choice failed');
    expect(done.result).toMatchObject({ redrafted: 3, ready: 3 });
    expect((await partyRow(telco)).defaultVatCode[admin]).toBe('nl_high');
    const low = await pendingDraftOf(dossiers[2] as string);
    expect(brief(low?.lines ?? []).slice(0, 2)).toEqual([
      ['4210', 'nl_low'],
      ['1520', 'nl_low'],
    ]);
    expect(await problemsOf(dossiers[2] as string)).toEqual([]);
  });

  it('refuses a press when another screen changed the account of something else since', async () => {
    const admin = await business('ChoiceOther');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    for (const n of [1, 2]) await draftForDossier(await irishInvoice(admin, cloud, n));

    const first = await choose(admin, cloud, 'other', null, { accountCode: '4600' });
    if (first.status !== 'ok') throw new Error('choice failed');
    expect(first.result.card?.chosen).toMatchObject({ choice: 'other', accountCode: '4600' });
    // A second screen moves it to another account, from what both screens showed.
    const second = await choose(admin, cloud, 'other', shown('other', '4600'), { accountCode: '4210' });
    expect(second.status).toBe('ok');
    // The first screen still shows the old account: the same choice, but not what the card shows now.
    await expect(
      choose(admin, cloud, 'other', shown('other', '4600'), { accountCode: '4220' }),
    ).rejects.toMatchObject(refused('stale'));
    expect((await partyRow(cloud)).defaultAccountCode[admin]).toBe('4210');
    const fresh = await choose(admin, cloud, 'other', shown('other', '4210'), { accountCode: '4220' });
    expect(fresh.status).toBe('ok');
  });

  it('counts as ready only the drafts To do puts in Ready', async () => {
    const admin = await business('ChoiceReady');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const free = await irishInvoice(admin, cloud, 1);
    const asked = await irishInvoice(admin, cloud, 2);
    for (const d of [free, asked]) await draftForDossier(d);
    // A question about one of the documents holds its draft back until it is answered.
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: asked,
        adminId: admin,
        reason: 'possible_duplicate',
        status: 'open',
        dossierVersion: 1,
        createdAt: new Date(),
      });

    const done = await choose(admin, cloud, 'software', null);
    if (done.status !== 'ok') throw new Error('choice failed');
    expect(done.result).toMatchObject({ redrafted: 2, ready: 1 });
    const readyIds = new Set(
      (await todo(admin)).items.filter((i) => i.group === 'ready').flatMap((i) => i.proposal?.id ?? []),
    );
    const mine = await Promise.all([free, asked].map(pendingDraftOf));
    expect(mine.filter((p) => p && readyIds.has(p.id))).toHaveLength(done.result.ready);
  });

  it('keeps reverse charge on purpose for a supplier the business also sells to', async () => {
    const admin = await business('ChoiceBothSides');
    // A sale to the same company taught a revenue account and its VAT.
    const cloud = await seedParty(admin, 'Example Cloud Ltd', {
      country: 'IE',
      vatId: 'IE0000000AB',
      accountCode: '8000',
      vatCode: 'eu_services',
    });
    const d1 = await irishInvoice(admin, cloud, 1);
    await draftForDossier(d1);
    const done = await choose(admin, cloud, 'for_accountant', null);
    if (done.status !== 'ok') throw new Error('choice failed');
    expect(done.result).toMatchObject({ redrafted: 1, ready: 1 });
    const next = await pendingDraftOf(d1);
    expect(brief(next?.lines ?? [])).toEqual([
      ['1990', 'eu_services'],
      ['1520', 'eu_services'],
      ['1530', 'eu_services'],
      ['1600', null],
    ]);
    expect(next?.lines[0]?.placeholder).toBeFalsy();
    expect((await partyRow(cloud)).defaultAccountCode[admin]).toBe('8000');

    // The VAT a sale taught is no purchase's: a Dutch invoice whose rate nothing names asks for it.
    const shop = await seedParty(admin, 'Voorbeeld Klant B.V.', {
      country: 'NL',
      vatId: 'NL001122341B01',
      accountCode: '8000',
      vatCode: 'nl_high',
    });
    const d2 = await seedDossier({
      adminId: admin,
      counterpartyId: shop,
      issueDate: '2026-06-12',
      invoiceNumber: 'VK-1',
      net: 10000,
      vat: 2000,
      vatRate: null,
      vatCode: null,
      supplierName: 'Voorbeeld Klant B.V.',
      supplierVatId: 'NL001122341B01',
    });
    await draftForDossier(d2);
    const asked = await choose(admin, shop, 'for_accountant', null);
    if (asked.status !== 'ok') throw new Error('choice failed');
    expect((await pendingDraftOf(d2))?.lines[0]).toMatchObject({ accountCode: '1990', vatCode: 'review' });
  });

  it('names no account of the chart that opens only after its invoices, as the choice adds one then', async () => {
    const admin = await business('ChoiceLater');
    const telco = await seedParty(admin, 'Voorbeeld Telecom B.V.', {
      country: 'NL',
      vatId: 'NL001122342B01',
    });
    const d1 = await seedDossier({
      adminId: admin,
      counterpartyId: telco,
      issueDate: '2026-06-01',
      invoiceNumber: 'TL-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Telecom B.V.',
      supplierVatId: 'NL001122342B01',
    });
    await draftForDossier(d1);
    // The chart's own phone account is used only from the autumn on.
    await db()
      .update(financeAccounts)
      .set({ activeFrom: '2026-09-01' })
      .where(and(eq(financeAccounts.adminId, admin), eq(financeAccounts.code, '4210')));

    const card = (await todo(admin)).supplierCards?.find((c) => c.counterpartyId === telco);
    expect(card?.options.find((o) => o.choice === 'phone_internet')?.accountCode).toBeNull();
    const done = await choose(admin, telco, 'phone_internet', null);
    if (done.status !== 'ok') throw new Error('choice failed');
    expect(done.result.card?.chosen?.accountCode).not.toBe('4210');
    expect(brief((await pendingDraftOf(d1))?.lines ?? [])[0]?.[0]).toBe(
      done.result.card?.chosen?.accountCode,
    );
  });
});

describe('an invoice from before the books', () => {
  it('stays off the supplier’s card', async () => {
    const admin = await business('ChoiceEarly');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const inside = await irishInvoice(admin, cloud, 1);
    const early = await irishInvoice(admin, cloud, 2);
    for (const d of [inside, early]) await draftForDossier(d);
    // Its draft was made before Finance stopped drafting such invoices; the kit's books start on 1 Jan 2026.
    await db()
      .update(financeDossiers)
      .set({ fields: sql`jsonb_set(${financeDossiers.fields}, '{issueDate}', '"2025-12-15"')` })
      .where(eq(financeDossiers.id, early));
    const card = (await todo(admin, SESSION_PROTOCOL.minor)).supplierCards?.find(
      (c) => c.counterpartyId === cloud,
    );
    expect(card?.documents).toBe(1);
  });
});

describe('the next return’s line', () => {
  it('counts the invoices a supplier card stands for', async () => {
    const admin = await business('ChoiceLine');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    // Dated today, so they book in the return that comes next.
    const today = new Date().toISOString().slice(0, 10);
    for (const n of [1, 2]) {
      const d = await seedDossier({
        adminId: admin,
        counterpartyId: cloud,
        issueDate: today,
        invoiceNumber: `IE-L${n}`,
        net: 10000,
        vat: 0,
        vatRate: '0',
        supplierName: 'Example Cloud Ltd',
        supplierVatId: 'IE0000000AB',
      });
      await draftForDossier(d);
    }
    const list = await todo(admin, SESSION_PROTOCOL.minor);
    expect(list.supplierCards?.find((c) => c.counterpartyId === cloud)?.documents).toBe(2);
    expect(list.vatLines?.find((l) => l.administrationId === admin)?.documents).toBe(2);
  });
});

describe('reverse charge learns its rate', () => {
  it('drafts the supplier’s next invoice complete after one is booked at 21%', async () => {
    const admin = await business('ReverseRate');
    // Known from before the rate was learned: an account and reverse charge, but no rate.
    const cloud = await seedParty(admin, 'Example Cloud Ltd', {
      country: 'IE',
      vatId: 'IE0000000AB',
      accountCode: '4220',
      vatCode: 'eu_services',
    });
    const d1 = await irishInvoice(admin, cloud, 1);
    const p1 = await draftForDossier(d1);
    const main = p1.lines.find((l) => l.accountCode === '4220');
    expect(main?.vatCode).toBe('review');
    const payable = p1.lines.find((l) => l.accountCode === '1600');
    if (!main || !payable) throw new Error('unexpected draft');

    // The owner books it under reverse charge at 21%.
    const rc = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 10000 };
    const lines: ProposalLine[] = [
      { ...main, ...rc },
      { ...main, ...rc, accountCode: '1520', debit: 2100, credit: 0 },
      { ...main, ...rc, accountCode: '1530', debit: 0, credit: 2100 },
      payable,
    ];
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: p1.id,
      expectedVersion: p1.version,
      lines,
    });
    if (moved.status !== 'ok') throw new Error(`edit failed: ${JSON.stringify(moved)}`);
    const booked = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: p1.id,
      expectedVersion: moved.result.version,
      idempotencyKey: key(),
    });
    expect(booked.status).toBe('ok');
    expect((await partyRow(cloud)).defaultVatRate[admin]).toBe('21');

    const d2 = await irishInvoice(admin, cloud, 2);
    const p2 = await draftForDossier(d2);
    expect(brief(p2.lines)).toEqual([
      ['4220', 'eu_services'],
      ['1520', 'eu_services'],
      ['1530', 'eu_services'],
      ['1600', null],
    ]);
    expect(await problemsOf(d2)).toEqual([]);
    const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, p2.id));
    expect(row?.status).toBe('draft');
  });
});

describe('a choice for a supplier invoicing from more than one country', () => {
  it('applies the EU reverse charge it learned only to the invoices from elsewhere in the EU', async () => {
    const admin = await business('ChoiceCountries');
    const shop = await seedParty(admin, 'Example Services', { country: 'BE', vatId: 'BE0123456789' });
    const invoice = (n: number, vatId: string) =>
      seedDossier({
        adminId: admin,
        counterpartyId: shop,
        issueDate: `2026-05-1${n}`,
        invoiceNumber: `ES-${n}`,
        net: 10000,
        vat: 0,
        vatRate: '0',
        supplierName: 'Example Services',
        supplierVatId: vatId,
      });
    const belgian = [await invoice(1, 'BE0123456789'), await invoice(2, 'BE0123456789')];
    const swiss = await invoice(3, 'CHE-123.456.789 MWST');
    for (const d of [...belgian, swiss]) await draftForDossier(d);

    const done = await choose(admin, shop, 'software', null);
    if (done.status !== 'ok') throw new Error(`choice failed: ${JSON.stringify(done)}`);
    // Most invoices are Belgian: the supplier learns EU reverse charge, and those two are ready to book.
    expect((await partyRow(shop)).defaultVatCode[admin]).toBe('eu_services');
    expect(done.result).toMatchObject({ redrafted: 3, ready: 2 });
    for (const d of belgian)
      expect(brief((await pendingDraftOf(d))?.lines ?? [])[0]).toEqual(['4220', 'eu_services']);
    // The Swiss one is no EU service (4a, not 4b): its account is chosen, its VAT is the owner's to decide.
    expect(brief((await pendingDraftOf(swiss))?.lines ?? [])[0]).toEqual(['4220', 'review']);
    expect(await problemsOf(swiss)).toContain('vat_review');
  });
});

describe('a choice that teaches no VAT', () => {
  it('keeps each invoice asking about its VAT until a booking teaches a code', async () => {
    const admin = await business('ChoiceVatOpen');
    // The chart's software account says VAT-free by default, as an imported chart may.
    await db()
      .update(financeAccounts)
      .set({ defaultVatCode: 'none' })
      .where(and(eq(financeAccounts.adminId, admin), eq(financeAccounts.code, '4220')));
    // Nothing says where either supplier is: no VAT id, no country.
    const nowhere = async (name: string, accountCode?: string) => {
      const id = await seedParty(admin, name, accountCode ? { accountCode } : {});
      await db().update(financeCounterparties).set({ country: null }).where(eq(financeCounterparties.id, id));
      return id;
    };
    const unplaced = await nowhere('Example Tools');
    const invoice = (counterpartyId: string, supplierName: string, n: number) =>
      seedDossier({
        adminId: admin,
        counterpartyId,
        issueDate: `2026-05-1${n}`,
        invoiceNumber: `${supplierName.slice(-5)}-${n}`,
        net: 10000,
        vat: 0,
        vatRate: '0',
        supplierName,
        supplierVatId: null,
      });
    const d1 = await invoice(unplaced, 'Example Tools', 1);
    await draftForDossier(d1);

    const done = await choose(admin, unplaced, 'software', null);
    if (done.status !== 'ok') throw new Error(`choice failed: ${JSON.stringify(done)}`);
    expect((await partyRow(unplaced)).defaultVatCode[admin]).toBeUndefined();
    // The account is chosen; the 0% from a supplier nothing places is still the owner's to decide.
    expect(done.result).toMatchObject({ redrafted: 1, ready: 0 });
    expect(brief((await pendingDraftOf(d1))?.lines ?? [])[0]).toEqual(['4220', 'review']);
    expect(await problemsOf(d1)).toContain('vat_review');

    // A supplier that learned the same account from a booking, not a card, still drafts at the account's default.
    const learned = await nowhere('Example Parts', '4220');
    const other = await invoice(learned, 'Example Parts', 2);
    expect(brief((await draftForDossier(other)).lines)[0]).toEqual(['4220', 'none']);

    // The owner settles the VAT on one invoice and books it: the next one drafts complete.
    const open = await pendingDraftOf(d1);
    if (!open) throw new Error('no draft');
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: open.id,
      expectedVersion: open.version,
      lines: open.lines.map((l) => (l.accountCode === '4220' ? { ...l, vatCode: 'none' as const } : l)),
    });
    if (moved.status !== 'ok') throw new Error(`edit failed: ${JSON.stringify(moved)}`);
    const booked = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: open.id,
      expectedVersion: moved.result.version,
      idempotencyKey: key(),
    });
    expect(booked.status).toBe('ok');
    expect((await partyRow(unplaced)).defaultVatCode[admin]).toBe('none');
    const d3 = await invoice(unplaced, 'Example Tools', 3);
    expect(brief((await draftForDossier(d3)).lines)[0]).toEqual(['4220', 'none']);
    expect(await problemsOf(d3)).toEqual([]);
  });
});

describe('a stopped business’s supplier card', () => {
  it('leaves out the invoices routing moves away, and the choice drafts only the rest', async () => {
    const admin = await business('ChoiceStopped');
    const cloud = await seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    const invoice = (issueDate: string, n: number) =>
      seedDossier({
        adminId: admin,
        counterpartyId: cloud,
        issueDate,
        invoiceNumber: `IE-S${n}`,
        net: 10000,
        vat: 0,
        vatRate: '0',
        supplierName: 'Example Cloud Ltd',
        supplierVatId: 'IE0000000AB',
      });
    const kept = [await invoice('2026-06-01', 1), await invoice('2026-06-20', 2)];
    const after = await invoice('2026-07-15', 3);
    const undated = await invoice('2026-06-10', 4);
    const drafts = new Map<string, string>();
    for (const d of [...kept, after, undated]) drafts.set(d, (await draftForDossier(d)).id);
    // The owner stops the business at the end of June; one document has no day on it.
    await db()
      .update(financeDossiers)
      .set({ fields: sql`jsonb_set(${financeDossiers.fields}, '{issueDate}', 'null'::jsonb)` })
      .where(eq(financeDossiers.id, undated));
    await db()
      .update(financeAdministrations)
      .set({ endedOn: '2026-06-30' })
      .where(eq(financeAdministrations.id, admin));

    const card = (await todo(admin)).supplierCards?.find((c) => c.counterpartyId === cloud);
    expect(card).toMatchObject({ documents: 2, firstDay: '2026-06-01', lastDay: '2026-06-20' });

    const done = await choose(admin, cloud, 'software', null);
    if (done.status !== 'ok') throw new Error(`choice failed: ${JSON.stringify(done)}`);
    expect(done.result.redrafted).toBe(2);
    for (const d of kept) expect((await pendingDraftOf(d))?.id).not.toBe(drafts.get(d));
    // Those routing moves to another business keep Whombat's first draft.
    for (const d of [after, undated]) expect((await pendingDraftOf(d))?.id).toBe(drafts.get(d));

    // Filtered to a quarter, the chosen card shows beside the one its drafts book in, never one after the stop.
    const cardIn = async (period: string) =>
      (
        await apiCall<FinanceTodoList>(
          'finance.todo',
          { query: { administrationId: admin, limit: 100, period } },
          SESSION_PROTOCOL.minor,
        )
      ).supplierCards?.some((c) => c.counterpartyId === cloud);
    expect(await cardIn('2026-Q2')).toBe(true);
    expect(await cardIn('2026-Q3')).toBe(false);
  });
});
