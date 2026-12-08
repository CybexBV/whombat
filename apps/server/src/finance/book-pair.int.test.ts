/**
 * A payment and the one invoice it pays (`finance.todo`'s `pair` and `paidFrom`, `finance.bookPair`):
 * - To do offers a ready invoice draft and its one waiting payment as a pair, on both rows, and only from the payment
 *   pairs minor; one tap books the invoice, then the payment in full; the same key again books nothing more;
 * - a payment of an invoice booked already pairs with what is open on it, and a tap on what changed is refused whole;
 * - a tap weighs the pair again: another invoice of the same amount since To do read it refuses it, nothing booked;
 * - when the payment's part fails after the invoice's booking, neither is booked;
 * - two invoices of the same price, a payment its draft took, or an invoice another draft takes from too, pair with
 *   nothing; another supplier's bill of the same amount doesn't stop a pair by name;
 * - “Which business?” names the business whose account paid, and suggests it; support's read says when Finance is off;
 * - a payment under another known supplier's name pairs by that supplier's account only, never by a number alone;
 * - a booked payment teaches its supplier's account, never a payment provider's nor one under another name.
 * Needs Postgres: the pairs read open items, reservations and drafts in To do's snapshot, and the tap posts through the
 * ledger and the write lock.
 */
import { newId } from '@whombat/core';
import { FINANCE_PAYMENT_PAIRS_MINOR } from '@whombat/protocol/session';
import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  financeCounterparties,
  financeDossiers,
  financeModule,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeApproveProposal, financeBankPayItem, financeBookPair } from './commands/booking';
import { TODO_SCAN } from './todo';

// The payment's part of a tap fails on demand, after the invoice's booking went through.
const failPayment = vi.hoisted(() => ({ on: false }));
vi.mock('./booking/pays-item', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./booking/pays-item')>();
  return {
    ...actual,
    payBankLineItem: async (...args: Parameters<typeof actual.payBankLineItem>) => {
      if (failPayment.on) throw new Error('the payment step failed');
      return actual.payBankLineItem(...args);
    },
  };
});

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall, adminBody, seedParty, seedDossier, draftForDossier, seedBankLine } = kit;

const MINOR = FINANCE_PAYMENT_PAIRS_MINOR;
const OWN_IBAN = 'NL91ABNA0417164300';
const PRINT_IBAN = 'NL96ABNA0123400001';
const PROVIDER_IBAN = 'NL69ABNA0123400002';

let adminId = '';
let bankAccountId = '';

type Item = {
  key: string;
  pair?: {
    bankLine: { id: string };
    dossier: { id: string } | null;
    proposal: { id: string; version: number } | null;
    item: { itemRef: string; side: string; open: number } | null;
  };
  paidFrom?: { administrationId: string; bankLine: { id: string } };
  suggestedAdministrationId: string | null;
};

const todo = async (query: Record<string, unknown>, minor = MINOR) =>
  (await apiCall('finance.todo', { query: { limit: 100, ...query } }, minor)).items as Item[];

const row = (items: readonly Item[], k: string) => items.find((i) => i.key === k);

const ibansOf = async (counterpartyId: string) =>
  (
    await db()
      .select({ ibans: financeCounterparties.ibans })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, counterpartyId))
  )[0]?.ibans;

beforeAll(async () => {
  await kit.init();
  adminId = (await apiCall('finance.administrationsCreate', { body: adminBody('PairCo') })).administration
    .id as string;
  const bank = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: { iban: OWN_IBAN, name: 'Checking', currency: 'EUR', accountCode: '1100' },
  });
  bankAccountId = bank.bankAccount.id as string;
});

describe('payment pairs in To do', () => {
  it('offers a ready invoice draft and its one payment on both rows, and books both in one tap', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Drukwerk B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-03-02',
      invoiceNumber: 'VD-1001',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
      supplierName: 'Voorbeeld Drukwerk B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -12_100,
      bookingDate: '2026-03-10',
      counterpartyName: 'Voorbeeld Drukwerk B.V.',
      counterpartyIban: PRINT_IBAN,
      description: 'Factuur VD-1001',
    });

    const items = await todo({ administrationId: adminId });
    const onDraft = row(items, `p:${draft.id}`);
    const onLine = row(items, `b:${lineId}`);
    const expected = {
      bankLine: { id: lineId },
      dossier: { id: dossierId },
      proposal: { id: draft.id, version: draft.version },
      item: null,
    };
    expect(onDraft?.pair).toMatchObject(expected);
    expect(onLine?.pair).toMatchObject(expected);
    // Support reads it through the box's root socket as the newest app does: the payment waits under the invoice's row,
    // which offers the pair.
    const root = await rootAnswer(
      t.services,
      'GET',
      `/finance/todo?administrationId=${adminId}&limit=100&burrowId=${TEST_BURROW_ID}`,
      undefined,
    );
    const rootItems = (root.body as { items: (Item & { paymentsHere?: number })[] }).items;
    expect(row(rootItems, `b:${lineId}`)).toBeUndefined();
    expect(row(rootItems, `p:${draft.id}`)).toMatchObject({ pair: expected, paymentsHere: 1 });
    // An app from before the pairs gets neither.
    const older = await todo({ administrationId: adminId }, MINOR - 1);
    expect(older.some((i) => i.pair !== undefined || i.paidFrom !== undefined)).toBe(false);

    const tap = {
      proposal: { id: draft.id, expectedVersion: draft.version },
      item: null,
      idempotencyKey: key(),
    };
    const booked = await apiCall('finance.bookPair', { params: { bankLineId: lineId }, body: tap }, MINOR);
    expect(booked.invoice).toMatchObject({ id: draft.id, status: 'posted' });
    expect(booked.payment).toMatchObject({ status: 'posted', bankLineId: lineId });
    expect(booked.line).toMatchObject({ id: lineId, status: 'booked' });
    const [dossier] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
    expect(dossier?.status).toBe('booked');

    // The same tap again answers the first booking and books nothing more.
    const again = await apiCall('finance.bookPair', { params: { bankLineId: lineId }, body: tap }, MINOR);
    expect(again.payment.id).toBe(booked.payment.id);
    const payments = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.bankLineId, lineId));
    expect(payments.filter((p) => p.status === 'posted')).toHaveLength(1);

    // The supplier's account is known from now on.
    expect(await ibansOf(party)).toEqual([PRINT_IBAN]);
  });

  it('offers the payment of a booked invoice in full, refuses a tap on what changed, and learns no provider account', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Webwinkel B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-04-01',
      invoiceNumber: 'WW-77',
      net: 5_000,
      vat: 1_050,
      vatRate: '21',
      supplierName: 'Voorbeeld Webwinkel B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -6_050,
      bookingDate: '2026-04-03',
      counterpartyName: 'Voorbeeld Webwinkel B.V. via Stichting Mollie Payments',
      counterpartyIban: PROVIDER_IBAN,
      description: 'Order 4471',
    });

    const pair = row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair;
    expect(pair).toMatchObject({
      dossier: { id: dossierId },
      proposal: null,
      item: { side: 'payable', open: 6_050 },
    });
    const item = pair?.item;
    if (!item) throw new Error('no item pair');

    await expect(
      t.commit(IDS.mara, financeBookPair, {
        bankLineId: lineId,
        proposal: null,
        item: { ...item, side: 'payable', open: 6_000 },
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'stale' } } });

    const booked = await apiCall(
      'finance.bookPair',
      { params: { bankLineId: lineId }, body: { proposal: null, item, idempotencyKey: key() } },
      MINOR,
    );
    expect(booked.invoice).toBeNull();
    expect(booked.payment).toMatchObject({ status: 'posted' });
    expect(booked.line.status).toBe('booked');
    // Many shops share a payment provider's account: it never becomes this supplier's.
    expect(await ibansOf(party)).toEqual([]);
  });

  it('refuses a tap when another invoice of the same amount came in since To do read it, booking nothing', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Schoonmaak B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const invoice = (number: string) =>
      seedDossier({
        adminId,
        counterpartyId: party,
        issueDate: '2026-07-01',
        invoiceNumber: number,
        net: 4_000,
        vat: 840,
        vatRate: '21',
        supplierName: 'Voorbeeld Schoonmaak B.V.',
      });
    const dossierId = await invoice('SC-301');
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -4_840,
      bookingDate: '2026-07-08',
      counterpartyName: 'Voorbeeld Schoonmaak B.V.',
      description: 'Schoonmaak juli',
    });
    expect(row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair).toMatchObject({
      proposal: { id: draft.id },
    });

    await invoice('SC-302');
    await expect(
      t.commit(IDS.mara, financeBookPair, {
        bankLineId: lineId,
        proposal: { id: draft.id, expectedVersion: draft.version },
        item: null,
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'stale' } } });
    const [still] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    expect(still?.status).toBe('draft');
  });

  it('books neither when the payment’s part fails after the invoice’s booking', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Catering B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-07-15',
      invoiceNumber: 'CT-88',
      net: 7_000,
      vat: 1_470,
      vatRate: '21',
      supplierName: 'Voorbeeld Catering B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -8_470,
      bookingDate: '2026-07-20',
      counterpartyName: 'Voorbeeld Catering B.V.',
      description: 'Factuur CT-88',
    });
    failPayment.on = true;
    try {
      await expect(
        t.commit(IDS.mara, financeBookPair, {
          bankLineId: lineId,
          proposal: { id: draft.id, expectedVersion: draft.version },
          item: null,
          idempotencyKey: key(),
        }),
      ).rejects.toThrow();
    } finally {
      failPayment.on = false;
    }
    const [still] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    expect(still).toMatchObject({ status: 'draft', entryId: null });
    const [dossier] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
    expect(dossier?.status).not.toBe('booked');
    expect(row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair).toMatchObject({
      proposal: { id: draft.id },
    });
  });

  it('pairs a payment from another name by the invoice number it names, without learning that account', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Verhuur B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-08-03',
      invoiceNumber: 'VH-2026080',
      net: 9_000,
      vat: 1_890,
      vatRate: '21',
      supplierName: 'Voorbeeld Verhuur B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -10_890,
      bookingDate: '2026-08-05',
      counterpartyName: 'J. Voorbeeldman',
      counterpartyIban: 'NL42ABNA0123400003',
      description: 'Factuur VH-2026080',
    });
    const booked = await apiCall(
      'finance.bookPair',
      {
        params: { bankLineId: lineId },
        body: {
          proposal: { id: draft.id, expectedVersion: draft.version },
          item: null,
          idempotencyKey: key(),
        },
      },
      MINOR,
    );
    expect(booked.line.status).toBe('booked');
    // Someone else paid for them: that account isn't the supplier's.
    expect(await ibansOf(party)).toEqual([]);
  });

  it('pairs no payment under another known supplier’s name by an invoice number alone', async () => {
    await seedParty(adminId, 'Voorbeeld Glas B.V.', { accountCode: '4220', vatCode: 'nl_high' });
    const paper = await seedParty(adminId, 'Voorbeeld Papier B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: paper,
      issueDate: '2026-08-10',
      invoiceNumber: 'GP-2026001',
      net: 3_000,
      vat: 630,
      vatRate: '21',
      supplierName: 'Voorbeeld Papier B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -3_630,
      bookingDate: '2026-08-12',
      counterpartyName: 'Voorbeeld Glas B.V.',
      counterpartyIban: 'NL15ABNA0123400004',
      description: 'GP-2026001',
    });
    const items = await todo({ administrationId: adminId });
    expect(row(items, `b:${lineId}`)?.pair).toBeUndefined();
    expect(row(items, `p:${draft.id}`)?.pair).toBeUndefined();
  });

  it.each([
    {
      rule: 'a payer whose name only contains the supplier’s',
      supplier: 'Voorbeeld Druk B.V.',
      payer: 'Voorbeeld Druk Holding B.V.',
      payerIban: 'NL85ABNA0123400005',
      invoiceNumber: 'VDR-2026-41',
      issueDate: '2026-08-20',
      bookingDate: '2026-08-24',
      net: 6_000,
      vat: 1_260,
    },
    {
      rule: 'a sister firm of another legal form',
      supplier: 'Voorbeeld Beheer B.V.',
      payer: 'Voorbeeld Beheer C.V.',
      payerIban: 'NL20ABNA0123400011',
      invoiceNumber: 'VBH-2026-17',
      issueDate: '2026-08-21',
      bookingDate: '2026-08-25',
      net: 5_000,
      vat: 1_050,
    },
  ])('learns no account from $rule', async (c) => {
    const party = await seedParty(adminId, c.supplier, { accountCode: '4220', vatCode: 'nl_high' });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: c.issueDate,
      invoiceNumber: c.invoiceNumber,
      net: c.net,
      vat: c.vat,
      vatRate: '21',
      supplierName: c.supplier,
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -(c.net + c.vat),
      bookingDate: c.bookingDate,
      counterpartyName: c.payer,
      counterpartyIban: c.payerIban,
      description: `Factuur ${c.invoiceNumber}`,
    });
    const booked = await apiCall(
      'finance.bookPair',
      {
        params: { bankLineId: lineId },
        body: {
          proposal: { id: draft.id, expectedVersion: draft.version },
          item: null,
          idempotencyKey: key(),
        },
      },
      MINOR,
    );
    expect(booked.line.status).toBe('booked');
    expect(await ibansOf(party)).toEqual([]);
  });

  it('books a pair by name while another supplier has a bill of the same amount open', async () => {
    const tiles = await seedParty(adminId, 'Voorbeeld Tegels B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const otherBill = await seedDossier({
      adminId,
      counterpartyId: tiles,
      issueDate: '2026-09-01',
      invoiceNumber: 'TGL-3001',
      net: 4_000,
      vat: 840,
      vatRate: '21',
      supplierName: 'Voorbeeld Tegels B.V.',
    });
    const otherDraft = await draftForDossier(otherBill);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: otherDraft.id,
      expectedVersion: otherDraft.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');
    const flowers = await seedParty(adminId, 'Voorbeeld Bloemen B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: flowers,
      issueDate: '2026-09-02',
      invoiceNumber: 'VB-2026-12',
      net: 4_000,
      vat: 840,
      vatRate: '21',
      supplierName: 'Voorbeeld Bloemen B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -4_840,
      bookingDate: '2026-09-05',
      counterpartyName: 'Voorbeeld Bloemen B.V.',
      counterpartyIban: 'NL58ABNA0123400006',
      description: 'Bloemen september',
    });
    const pair = row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair;
    expect(pair).toMatchObject({ dossier: { id: dossierId }, proposal: { id: draft.id } });

    const booked = await apiCall(
      'finance.bookPair',
      {
        params: { bankLineId: lineId },
        body: {
          proposal: { id: draft.id, expectedVersion: draft.version },
          item: null,
          idempotencyKey: key(),
        },
      },
      MINOR,
    );
    expect(booked.payment).toMatchObject({ status: 'posted' });
    expect(booked.line.status).toBe('booked');
  });

  it('pairs nothing while another draft takes from the invoice’s item too', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Snoep B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-09-10',
      invoiceNumber: 'SNP-2026-88',
      net: 2_500,
      vat: 525,
      vatRate: '21',
      supplierName: 'Voorbeeld Snoep B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -3_025,
      bookingDate: '2026-09-12',
      counterpartyName: 'Voorbeeld Snoep B.V.',
      counterpartyIban: 'NL31ABNA0123400007',
      description: 'Factuur SNP-2026-88',
    });
    expect(row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair).toBeDefined();

    // A credit note's draft on the same invoice: after both, less is open than the payment pays.
    const [invoiceDraft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, draft.id));
    const onItem = invoiceDraft?.lines.find((l) => l.itemRef);
    const itemRef = onItem?.itemRef;
    if (!onItem || !itemRef) throw new Error('no invoice item');
    const base = { ...onItem, vatCode: null, vatRate: null, vatBase: null, itemRef: null };
    await db()
      .insert(financeProposals)
      .values({
        id: newId('financeProposal'),
        burrowId: TEST_BURROW_ID,
        adminId,
        kind: 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2026-09-11',
        description: 'Credit',
        lines: [
          {
            ...base,
            accountCode: onItem.accountCode,
            debit: 1_000,
            credit: 0,
            itemRef,
          },
          { ...base, accountCode: '4220', debit: 0, credit: 1_000 },
        ],
        madeBy: 'person',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const items = await todo({ administrationId: adminId });
    expect(row(items, `b:${lineId}`)?.pair).toBeUndefined();
    expect(row(items, `p:${draft.id}`)?.pair).toBeUndefined();
  });

  it('pairs nothing when the draft puts the invoice under another supplier than its document’s', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Lampen B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const other = await seedParty(adminId, 'Voorbeeld Kabels B.V.');
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-10-05',
      invoiceNumber: 'VL-4410',
      net: 4_000,
      vat: 840,
      vatRate: '21',
      supplierName: 'Voorbeeld Lampen B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -4_840,
      bookingDate: '2026-10-08',
      counterpartyName: 'Voorbeeld Lampen B.V.',
      counterpartyIban: 'NL47ABNA0123400010',
      description: 'Factuur VL-4410',
    });
    expect(row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair).toBeDefined();

    // Someone put the draft's invoice under the other supplier: booking it would pay that one.
    const [invoiceDraft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, draft.id));
    if (!invoiceDraft) throw new Error('no draft');
    await db()
      .update(financeProposals)
      .set({ lines: invoiceDraft.lines.map((l) => (l.itemRef ? { ...l, counterpartyId: other } : l)) })
      .where(eq(financeProposals.id, draft.id));
    const items = await todo({ administrationId: adminId });
    expect(row(items, `b:${lineId}`)?.pair).toBeUndefined();
    expect(row(items, `p:${draft.id}`)?.pair).toBeUndefined();
  });

  it('answers support’s read of To do with “Finance is off” while it is off', async () => {
    const off = (enabled: boolean) =>
      db().update(financeModule).set({ enabled }).where(eq(financeModule.burrowId, TEST_BURROW_ID));
    await off(false);
    try {
      const root = await rootAnswer(
        t.services,
        'GET',
        `/finance/todo?administrationId=${adminId}&limit=10&burrowId=${TEST_BURROW_ID}`,
        undefined,
      );
      expect(root).toMatchObject({ status: 409, body: { error: { code: 'finance_off' } } });
    } finally {
      await off(true);
    }
  });

  it('pairs nothing while the supplier has a receipt of the same amount, booked or not', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Bouwmarkt B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const receipt = await seedDossier({
      adminId,
      counterpartyId: party,
      kind: 'receipt',
      issueDate: '2026-10-01',
      invoiceNumber: 'BON-1',
      net: 3_500,
      vat: 735,
      vatRate: '21',
      supplierName: 'Voorbeeld Bouwmarkt B.V.',
    });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-10-02',
      invoiceNumber: 'VBM-2026-9',
      net: 3_500,
      vat: 735,
      vatRate: '21',
      supplierName: 'Voorbeeld Bouwmarkt B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -4_235,
      bookingDate: '2026-10-03',
      counterpartyName: 'Voorbeeld Bouwmarkt B.V.',
      counterpartyIban: 'NL04ABNA0123400008',
      description: 'Pinbetaling',
    });
    const pairOf = async () => {
      const items = await todo({ administrationId: adminId });
      return [row(items, `b:${lineId}`)?.pair, row(items, `p:${draft.id}`)?.pair];
    };
    expect(await pairOf()).toEqual([undefined, undefined]);
    const bon = await draftForDossier(receipt);
    const booked = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: bon.id,
      expectedVersion: bon.version,
      idempotencyKey: key(),
    });
    expect(booked.status).toBe('ok');
    expect(await pairOf()).toEqual([undefined, undefined]);
  });

  it('learns no account under a name two suppliers share', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Papier B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    await seedParty(adminId, 'Voorbeeld Papier V.O.F.', { accountCode: '4220', vatCode: 'nl_high' });
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-10-05',
      invoiceNumber: 'VPA-2026-0042',
      net: 1_000,
      vat: 210,
      vatRate: '21',
      supplierName: 'Voorbeeld Papier B.V.',
    });
    const draft = await draftForDossier(dossierId);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -1_210,
      bookingDate: '2026-10-07',
      counterpartyName: 'Voorbeeld Papier V.O.F.',
      counterpartyIban: 'NL74ABNA0123400009',
      description: 'Factuur VPA-2026-0042',
    });
    // Either firm could have this account: no pair, and booking it by hand teaches neither.
    expect(row(await todo({ administrationId: adminId }), `b:${lineId}`)?.pair).toBeUndefined();
    const [invoice] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    const itemRef = invoice?.lines.find((l) => l.itemRef)?.itemRef;
    if (!itemRef) throw new Error('no invoice item');
    const paid = await t.commit(IDS.mara, financeBankPayItem, {
      bankLineId: lineId,
      itemRef,
      side: 'payable',
      dossierId,
      open: 1_210,
      applied: 1_210,
      replacesDraft: null,
    });
    if (paid.status !== 'ok') throw new Error('not drafted');
    const payment = paid.result.proposal;
    const posted = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: payment.id,
      expectedVersion: payment.version,
      idempotencyKey: key(),
    });
    expect(posted.status).toBe('ok');
    expect(await ibansOf(party)).toEqual([]);
  });

  it('pairs nothing when two invoices of the same price could be the one', async () => {
    const party = await seedParty(adminId, 'Voorbeeld Koffie B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const drafts = [];
    for (const number of ['KF-1', 'KF-2']) {
      const dossierId = await seedDossier({
        adminId,
        counterpartyId: party,
        issueDate: '2026-05-04',
        invoiceNumber: number,
        net: 2_000,
        vat: 420,
        vatRate: '21',
        supplierName: 'Voorbeeld Koffie B.V.',
      });
      drafts.push(await draftForDossier(dossierId));
    }
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -2_420,
      bookingDate: '2026-05-06',
      counterpartyName: 'Voorbeeld Koffie B.V.',
      description: 'Koffie mei',
    });
    const items = await todo({ administrationId: adminId });
    expect(row(items, `b:${lineId}`)?.pair).toBeUndefined();
    for (const d of drafts) expect(row(items, `p:${d.id}`)?.pair).toBeUndefined();
  });

  it('offers a pair by name while the Whombat holds more parties than one read takes', async () => {
    // Parties none of the waiting payments name: more than To do reads at once, which never stops its pairs.
    const others = Array.from({ length: TODO_SCAN }, (_, i) => ({
      id: newId('financeCounterparty'),
      burrowId: TEST_BURROW_ID,
      name: `Ander Bedrijf ${i}`,
      nameNorm: `ander bedrijf ${i}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    for (let i = 0; i < others.length; i += 1_000)
      await db()
        .insert(financeCounterparties)
        .values(others.slice(i, i + 1_000));
    try {
      const party = await seedParty(adminId, 'Voorbeeld Schilderwerk B.V.', {
        accountCode: '4220',
        vatCode: 'nl_high',
      });
      const dossierId = await seedDossier({
        adminId,
        counterpartyId: party,
        issueDate: '2026-07-01',
        invoiceNumber: '2026-0077',
        net: 7_000,
        vat: 1_470,
        vatRate: '21',
        supplierName: 'Voorbeeld Schilderwerk B.V.',
      });
      const draft = await draftForDossier(dossierId);
      const lineId = await seedBankLine({
        adminId,
        bankAccountId,
        amount: -8_470,
        bookingDate: '2026-07-03',
        counterpartyName: 'Voorbeeld Schilderwerk B.V.',
        description: 'Factuur 2026-0077',
      });
      const items = await todo({ administrationId: adminId });
      expect(row(items, `b:${lineId}`)?.pair).toMatchObject({ dossier: { id: dossierId } });
      expect(row(items, `p:${draft.id}`)?.pair).toMatchObject({ bankLine: { id: lineId } });
    } finally {
      await db()
        .delete(financeCounterparties)
        .where(
          inArray(
            financeCounterparties.id,
            others.map((o) => o.id),
          ),
        );
    }
  });

  it('names the business whose account paid an invoice that waits for “Which business?”, and suggests it', async () => {
    const dossierId = await seedDossier({
      adminId,
      issueDate: '2026-06-01',
      invoiceNumber: 'EL-555',
      net: 30_000,
      vat: 6_300,
      vatRate: '21',
      supplierName: 'Voorbeeld Elektro B.V.',
    });
    await db()
      .update(financeDossiers)
      .set({
        adminId: null,
        status: 'needs_review',
        routing: { decision: 'ask', rule: null, evidence: [], candidates: [], reason: 'no_evidence' },
      })
      .where(eq(financeDossiers.id, dossierId));
    const questionId = newId('financeQuestion');
    await db().insert(financeQuestions).values({
      id: questionId,
      burrowId: TEST_BURROW_ID,
      adminId: null,
      dossierId,
      bankLineId: null,
      reason: 'choose_administration',
      status: 'open',
      createdAt: new Date(),
    });
    const lineId = await seedBankLine({
      adminId,
      bankAccountId,
      amount: -36_300,
      bookingDate: '2026-06-05',
      counterpartyName: 'Voorbeeld Elektro B.V.',
      description: 'EL-555',
    });

    const asked = row(await todo({ staging: true }), `q:${questionId}`);
    expect(asked?.paidFrom).toMatchObject({ administrationId: adminId, bankLine: { id: lineId } });
    expect(asked?.suggestedAdministrationId).toBe(adminId);
  });
});
