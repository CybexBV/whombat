/**
 * Where the VAT return meets the receipts and the bank link (docs/architecture/finance.md, “VAT return: filed, settled,
 * paid”): a typed receipt is a purchase like an invoice, one typed after its return was marked filed books as a late
 * purchase and follows a change of scheme by both its days, and the bank link's days count for the statements a return
 * needs while a VAT payment it brings in is answered like any other bank line. Needs Postgres: each case types,
 * drafts, files and books through the commit pipeline and reads the return back from the journal.
 */
import { randomBytes } from 'node:crypto';
import { type FinanceReceiptTyped, newId } from '@whombat/core';
import { betalingskenmerkCheckDigit } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankLines,
  financeBankLinkAccounts,
  financeBankLinks,
  financeBankStatements,
  financeDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { financeClosePeriod } from '../commands/periods';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const { db, apiCall, view, file, approve, covered, createBv, addBank, statement, iban } = kit;

beforeAll(() => kit.init());

/** A receipt from a Dutch shop: €48.40 with €8.40 VAT at 21%, bought for the office. */
const typed = (date: string): FinanceReceiptTyped => ({
  shop: 'Kantoorhandel Voorbeeld',
  date,
  total: 4840,
  currency: 'EUR',
  vat: { kind: 'amounts', parts: [{ rate: '21', vat: 840 }] },
  bought: 'office',
  shopAddress: true,
  abroad: false,
  typingSeconds: 40,
});

/** A photo of a receipt as an upload stores it, typed by the owner: the receipt's dossier and its draft. */
async function typeReceipt(admin: string, date: string) {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 2048,
      mediaType: 'image/jpeg',
      originalName: 'bon.jpg',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: t.services.clock(),
      textExtracted: false,
      createdAt: t.services.clock(),
      updatedAt: t.services.clock(),
    });
  const out = await apiCall('finance.receiptType', {
    body: { administrationId: admin, documentId, receipt: typed(date) },
  });
  if (!out.proposal) throw new Error('the receipt got no draft');
  return { dossierId: out.dossier.id as string, proposal: out.proposal as { id: string; entryDate: string } };
}

/** Input VAT (5b) of a period as the return reads the books now, in cents. */
const inputVat = async (admin: string, period: string) =>
  (await apiCall('finance.reportsVat', { query: { administrationId: admin, period } })).rubrics.find(
    (r: { rubric: string }) => r.rubric === '5b',
  )?.vat ?? 0;

/** Marks the period filed at the 5g the books give, on `filedOn`. */
async function fileNow(admin: string, period: string, filedOn: string) {
  const v = await view(admin, period);
  const filed = await file(admin, period, v.fiveGWhole, v.figuresKey, { filedOn });
  if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
  return filed.result.settlementProposalId as string | null;
}

async function liveDraft(dossierId: string) {
  const [row] = await db()
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
  return row;
}

describe('a typed receipt in the VAT return', () => {
  it('counts in the return of its day, and once that return is filed books as a late purchase on the day it was typed', async () => {
    const { admin } = await covered('Receipt return BV');
    // Typed in March for 5 March: it waits in the first quarter until it is booked, then its VAT is that quarter's.
    const march = await kit.at('2025-03-20T10:00:00Z', () => typeReceipt(admin, '2025-03-05'));
    expect(march.proposal.entryDate).toBe('2025-03-05');
    expect((await view(admin, '2025-Q1')).blocks).toContainEqual({ kind: 'documents', count: 1 });
    await approve(march.proposal.id);
    expect(await inputVat(admin, '2025-Q1')).toBe(840);
    await kit.at('2025-04-20T10:00:00Z', () => fileNow(admin, '2025-Q1', '2025-04-20'));

    // A February receipt typed on 5 May, after the first quarter was marked filed: it reached the books that day.
    const late = await kit.at('2025-05-05T10:00:00Z', () => typeReceipt(admin, '2025-02-10'));
    expect(late.proposal.entryDate).toBe('2025-05-05');
    const [dossier] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, late.dossierId));
    expect(dossier?.arrivedOn).toBe('2025-05-05');
    const q1 = await view(admin, '2025-Q1');
    expect(q1.lateDocuments).toContainEqual(
      expect.objectContaining({
        dossierId: late.dossierId,
        arrivedOn: '2025-05-05',
        entryDate: '2025-05-05',
      }),
    );
    await approve(late.proposal.id);
    // The filed return stays as filed; its VAT goes in the second quarter's.
    const after = await view(admin, '2025-Q1');
    expect(after.correction).toBeNull();
    expect(await inputVat(admin, '2025-Q1')).toBe(840);
    expect(await inputVat(admin, '2025-Q2')).toBe(840);
  });

  it('drafts a late receipt again when a change of scheme moves the day it books on, not its own', async () => {
    const { admin } = await covered('Receipt scheme BV');
    await kit.at('2025-04-20T10:00:00Z', () => fileNow(admin, '2025-Q1', '2025-04-20'));
    const late = await kit.at('2025-05-05T10:00:00Z', () => typeReceipt(admin, '2025-02-10'));
    expect((await liveDraft(late.dossierId))?.lines.map((l) => l.accountCode)).toContain('1520');
    // KOR from 1 May: 10 February stays a standard day, 5 May isn't one any more.
    await kit.update(admin, {
      vatSchemes: [
        { startsOn: '2025-01-01', endsOn: '2025-04-30', scheme: 'standard' },
        { startsOn: '2025-05-01', endsOn: null, scheme: 'kor' },
      ],
    });
    const redrafted = await liveDraft(late.dossierId);
    expect(redrafted?.entryDate).toBe('2025-05-05');
    expect(redrafted?.vatSetUnder).toEqual({ scheme: 'kor', day: '2025-05-05' });
    expect(redrafted?.lines.map((l) => l.accountCode)).not.toContain('1520');
  });

  it('keeps its own day’s scheme when it is drafted in the next open month', async () => {
    const { admin } = await covered('Receipt month BV');
    await kit.update(admin, {
      vatSchemes: [
        { startsOn: '2025-01-01', endsOn: '2025-03-31', scheme: 'standard' },
        { startsOn: '2025-04-01', endsOn: null, scheme: 'kor' },
      ],
    });
    const closed = await t.commit(IDS.mara, financeClosePeriod, {
      administrationId: admin,
      period: '2025-03',
    });
    expect(closed.status).toBe('ok');
    const receipt = await kit.at('2025-04-10T10:00:00Z', () => typeReceipt(admin, '2025-03-20'));
    expect(receipt.proposal.entryDate).toBe('2025-04-01');
    const draft = await liveDraft(receipt.dossierId);
    expect(draft?.vatSetUnder).toEqual({ scheme: 'standard', day: '2025-03-20' });
    expect(draft?.lines.map((l) => l.accountCode)).toContain('1520');
  });
});

/** A bank link that proved an account's days through `through`, as its reader leaves it. */
async function linkProof(accountIban: string, through: string) {
  const linkId = newId('financeBankLink');
  const now = new Date();
  await db().insert(financeBankLinks).values({
    id: linkId,
    burrowId: TEST_BURROW_ID,
    provider: 'ponto',
    clientIdEnc: 'sealed',
    clientSecretEnc: 'sealed',
    clientIdEnd: 'abcd',
    createdAt: now,
    updatedAt: now,
  });
  await db()
    .insert(financeBankLinkAccounts)
    .values({
      linkId,
      burrowId: TEST_BURROW_ID,
      providerAccountId: randomBytes(6).toString('hex'),
      iban: accountIban,
      currency: 'EUR',
      status: 'current',
      through,
      createdAt: now,
      updatedAt: now,
    });
}

/** One day the link stored: its statement and its one line, with the provider's transaction id. */
async function linkDay(
  admin: string,
  bank: string,
  day: string,
  balances: { opening: number; closing: number },
  description: string,
) {
  const statementId = await statement(admin, bank, day, day, balances);
  await db()
    .update(financeBankStatements)
    .set({ statementRef: `ponto:${day}` })
    .where(eq(financeBankStatements.id, statementId));
  const lineId = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id: lineId,
      burrowId: TEST_BURROW_ID,
      adminId: admin,
      bankAccountId: bank,
      statementId,
      bookingDate: day,
      valueDate: day,
      amount: balances.closing - balances.opening,
      currency: 'EUR',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL04RABO0200112244',
      description,
      endToEndId: null,
      providerTxId: randomBytes(8).toString('hex'),
      lineHash: randomBytes(16).toString('hex'),
      status: 'new',
      proposalId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return lineId;
}

describe('the bank link in the VAT return', () => {
  it('covers the days it proved like a statement, and its VAT payment is answered and paid like any other', async () => {
    const admin = await createBv('Linked return BV');
    const accountIban = iban();
    const bank = await addBank(admin, accountIban);
    // A statement file for the first quarter, from an account opened at zero.
    await statement(admin, bank, '2025-01-01', '2025-03-31');
    await kit.sale(admin, '2025-02-10', 21_000);
    await approve(
      (await kit.at('2025-04-10T10:00:00Z', () => fileNow(admin, '2025-Q1', '2025-04-10'))) as string,
    );

    // The link brings in the payment of the first quarter's VAT on 20 April, and proves the days up to 30 June.
    const body = '123456781500210';
    const lineId = await linkDay(
      admin,
      bank,
      '2025-04-20',
      { opening: 0, closing: -21_000 },
      `Betalingskenmerk ${betalingskenmerkCheckDigit(body)}${body}`,
    );
    await linkProof(accountIban, '2025-06-30');
    const statementBlocks = (v: { blocks: { kind: string }[] }) =>
      v.blocks.filter((b) => b.kind === 'statements');
    expect(statementBlocks(await view(admin, '2025-Q2'))).toEqual([]);

    const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: lineId } });
    expect(answers.reference).toMatchObject({ tax: 'vat', period: '2025-Q1' });
    expect(answers.choices[0]).toMatchObject({ answer: 'vat', defaultPeriod: '2025-Q1' });
    const answered = await apiCall('finance.bankAnswer', {
      params: { bankLineId: lineId },
      body: { answer: 'vat', vatPeriod: '2025-Q1', expectedDraft: null },
    });
    await approve(answered.proposal.id);
    expect((await view(admin, '2025-Q1')).filing).toMatchObject({
      paid: 21_000,
      payment: 'paid',
      settled: true,
    });
  });

  it('leaves the days after the last it proved open', async () => {
    const admin = await createBv('Linked gap BV');
    const accountIban = iban();
    const bank = await addBank(admin, accountIban);
    await statement(admin, bank, '2025-01-01', '2025-03-31');
    await linkDay(admin, bank, '2025-04-20', { opening: 0, closing: -5_000 }, 'Kosten');
    await linkProof(accountIban, '2025-05-31');
    expect((await view(admin, '2025-Q2')).blocks).toContainEqual(
      expect.objectContaining({ kind: 'statements', gap: 'after', after: '2025-05-31' }),
    );
  });
});
