/**
 * A payment and the one invoice it pays (`finance.todo`'s `pair` and `paidFrom`, `finance.bookPair`):
 * - To do offers a ready invoice draft and its one waiting payment as a pair, on both rows, and only from the payment
 *   pairs minor; one tap books the invoice, then the payment in full; the same key again books nothing more;
 * - a payment of an invoice booked already pairs with what is open on it, and a tap on what changed is refused whole;
 * - two invoices of the same price, or a payment its draft took, pair with nothing;
 * - “Which business?” names the business whose account paid, and suggests it;
 * - a booked payment teaches its supplier's account, never a payment provider's.
 * Needs Postgres: the pairs read open items, reservations and drafts in To do's snapshot, and the tap posts through the
 * ledger and the write lock.
 */
import { newId } from '@whombat/core';
import { FINANCE_PAYMENT_PAIRS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeCounterparties,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeApproveProposal, financeBookPair } from './commands/booking';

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
    // Support reads the same through the box's root socket.
    const root = await rootAnswer(
      t.services,
      'GET',
      `/finance/todo?administrationId=${adminId}&limit=100&burrowId=${TEST_BURROW_ID}`,
      undefined,
    );
    expect(row((root.body as { items: Item[] }).items, `b:${lineId}`)?.pair).toMatchObject(expected);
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
