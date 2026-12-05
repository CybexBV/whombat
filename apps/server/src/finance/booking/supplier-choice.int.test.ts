/**
 * One plain choice per supplier, end to end through the commit pipeline:
 * - a supplier whose invoices wait on the suspense account gets one card in To do (from session minor 88), and the
 *   drafts it covers leave the list; below minor 88 there is no card and the drafts stay;
 * - the choice teaches the supplier's account, VAT and reverse-charge rate, redrafts its untouched drafts at once and
 *   they are ready to book; an edited draft is left alone;
 * - the card keeps the choice, can change it until something is booked with it, and refuses a stale press;
 * - a Dutch supplier's 21% stays on its suspense draft, so choosing the account is the only question left;
 * - a reverse-charge booking teaches its rate, so the supplier's next invoice drafts complete.
 * Needs Postgres: the choice runs `learnDefaults`'s store, the redraft and To do's snapshot together in one
 * transaction, and the card reads what was booked since through the journal.
 */
import type { FinanceTodoList, ProposalLine, SupplierChoiceKey } from '@whombat/core';
import { FINANCE_SUPPLIER_CHOICE_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeCounterparties, financeDossiers, financeProposals } from '../../db/schema/index';
import { IDS } from '../../seed/test-world';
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

function choose(
  adminId: string,
  counterpartyId: string,
  choice: SupplierChoiceKey,
  expected: SupplierChoiceKey | null,
  actor: string = IDS.mara,
) {
  return t.commit(actor, financeSupplierChoice, {
    counterpartyId,
    body: { administrationId: adminId, choice, expected },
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

    // From minor 88 one card covers the two untouched drafts; below it they stay in the list as they were.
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
    await expect(choose(admin, cloud, 'hosting', 'software', IDS.dusty)).rejects.toMatchObject(
      refused('owner_only'),
    );
    const changed = await choose(admin, cloud, 'accountant', 'software');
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
    await expect(choose(admin, cloud, 'software', 'accountant')).rejects.toMatchObject(refused('stale'));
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
