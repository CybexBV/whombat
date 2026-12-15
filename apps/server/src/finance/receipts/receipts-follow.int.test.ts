/**
 * A receipt and its bank line's payment, one each: the same file can't be typed for a second line once the first pays
 * it, and a line keeps the receipt added to it while its payment waits; the payment follows the receipt's draft when it
 * is edited, typed again or drafted late, and *Book all* finds it from the receipt's row. The link ends when the receipt's
 * draft is rejected or the receipt set aside (one from before the books with the rest of them too), the owner edits or
 * rejects the payment, or the line is set aside, booked or
 * paired elsewhere (*Make a booking*, the matcher); while it lasts, a
 * receipt picked from a list or pointed to by To do can't take the line, and the refusal names the receipt holding it. A receipt's fields: one the owner added never drafts from what reading found; its
 * currency is asked when nobody read it and kept (in its own decimals); a field edit moves its day, its amounts stay the
 * form's, and another kind forgets it. A hotel bill and a closed month end to end, the accountant's list in the euros
 * booked, the root socket's typing counts, and what an app before minor 62 decodes with its own schemas. Needs Postgres:
 * dossiers, documents, drafts, bank lines and the journal are rows the commands change together.
 */
import { randomBytes } from 'node:crypto';
import { AccountRole, DraftOrigin, newId, TodoKind } from '@whombat/core';
import { addDays, emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_RECEIPTS_MINOR } from '@whombat/protocol/session';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  accounts as authAccounts,
  financeAdministrations,
  financeBankLines,
  financeCounterparties,
  financeDocumentSources,
  financeDossiers,
  financeProposals,
  principals,
} from '../../db/schema/index';
import { runApiHandler } from '../../managed/dispatcher';
import { rootAnswer } from '../../managed/root-socket';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID, TEST_TZ } from '../../seed/test-world';
import { READ_IN_THREAD } from '../../test/finance-read';
import { useTestServer } from '../../test/harness';
import { minimalPdf } from '../../test/pdf';
import { matchStoredBankLines } from '../booking/bank-lines';
import { draftReadyDossiers } from '../booking/dossiers';
import { dayIn } from '../dates';
import { financeStoreExtraction } from '../documents/intake';
import { startFinance } from '../start';
import { receiptsWorld, typed } from './receipts-world';

const t = useTestServer({ seed: true, app: true });
const {
  w,
  call,
  setup,
  uploadReceipt,
  photoDocument,
  typeRaw,
  typeReceipt,
  approve,
  proposal,
  seedBankLine,
  todo,
  askOf,
  answer,
  book,
} = receiptsWorld(t);
const db = () => t.services.db;
let stop: () => void = () => {};

/** A made-up JPEG with bytes of its own, so each upload is a new file. */
const jpeg = () =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00]),
    randomBytes(16),
    Buffer.from([0xff, 0xd9]),
  ]);

/** The line's live payments (drafts paying an item). */
async function paymentsOn(lineId: string) {
  return db()
    .select()
    .from(financeProposals)
    .where(
      and(eq(financeProposals.bankLineId, lineId), inArray(financeProposals.status, ['draft', 'approved'])),
    );
}

async function dossier(id: string) {
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  return row;
}

/** What paying an item of `amount` settles on it, from a payment's lines. */
const settles = (p: { lines: { itemRef: string | null; debit: number; credit: number }[] }) =>
  p.lines.filter((l) => l.itemRef !== null).reduce((sum, l) => sum + l.debit - l.credit, 0);

/**
 * A receipt the owner added (`purpose` `receipt`; `dossier` for one added in Documents), read by Finance with these
 * fields (as intake stores what reading found).
 */
async function readReceipt(
  fields: Partial<ReturnType<typeof emptyInvoiceFields>>,
  purpose: 'receipt' | 'dossier' = 'receipt',
) {
  const documentId = await photoDocument();
  await db()
    .insert(financeDocumentSources)
    .values({
      burrowId: TEST_BURROW_ID,
      documentId,
      source: 'upload',
      sourceRef: { purpose, administrationId: w.adminId },
      seenAt: new Date(),
    });
  const base = emptyInvoiceFields();
  const stored = await t.commit(IDS.mara, financeStoreExtraction, {
    documentId,
    format: 'pdf',
    fields: { ...base, documentType: 'receipt', ...fields },
    evidence: {},
    pages: ['KASSABON'],
    pageCount: 1,
    problem: null,
    extractor: 'test',
  });
  if (stored.status !== 'ok' || !stored.result.dossierId) throw new Error('not stored');
  await t.services.background.settle();
  return stored.result.dossierId;
}

beforeAll(async () => {
  await setup({ name: 'VolgCo' });
  stop = startFinance(t.services, READ_IN_THREAD);
});

afterAll(() => stop());

describe('one receipt, one payment', () => {
  it('refuses the same file for a second line once the first pays it', async () => {
    const first = await seedBankLine(-2420, '2026-03-06');
    const second = await seedBankLine(-2420, '2026-03-07');
    const documentId = await photoDocument();
    const receipt = typed({ total: 2420, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 420 }] } });
    const out = await typeReceipt(receipt, { documentId, bankLineId: first, expectedDraft: null });
    expect(out.payment).toMatchObject({ bankLineId: first });

    const again = await typeRaw(receipt, { documentId, bankLineId: second, expectedDraft: null });
    expect(again.statusCode).toBe(409);
    expect(await paymentsOn(second)).toHaveLength(0);
    expect(await paymentsOn(first)).toHaveLength(1);
    expect((await proposal(out.proposal.id)).status).toBe('draft');
  });

  it('keeps a line for the receipt added to it while its payment waits, against a second file and a retype', async () => {
    const line = await seedBankLine(-5000, '2026-03-09');
    const other = await seedBankLine(-5000, '2026-03-09');
    // A receipt in pounds waits for its rate: no payment yet, but the line is the receipt's from now on.
    const pounds = typed({
      shop: 'Shop Example Ltd',
      total: 4200,
      currency: 'GBP',
      abroad: true,
      vat: { kind: 'none' },
    });
    const first = await typeReceipt(pounds, { bankLineId: line, expectedDraft: null });
    expect(first.payment).toBeNull();
    expect(first.dossier.receipt).toMatchObject({ bankLineId: line });

    const second = await typeRaw(typed({ total: 5000 }), { bankLineId: line, expectedDraft: null });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.details).toMatchObject({
      reason: 'line_has_receipt',
      holder: { dossierId: first.dossier.id, shop: 'Shop Example Ltd' },
    });
    expect(await paymentsOn(line)).toHaveLength(0);

    // Typed again from another line, the receipt stays with the line it was added to.
    const moved = await typeRaw(pounds, {
      dossierId: first.dossier.id,
      expectedVersion: first.dossier.version,
      bankLineId: other,
      expectedDraft: null,
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error.details).toMatchObject({ reason: 'receipt_on_other_line' });
    expect((await dossier(first.dossier.id))?.receipt).toMatchObject({ bankLineId: line });
  });

  it('types a receipt the owner added on its own dossier while nobody typed it yet', async () => {
    const documentId = await uploadReceipt('bon-twee.jpg', jpeg());
    const out = await typeReceipt(
      typed({ date: '2026-03-08', total: 726, vat: { kind: 'rate', rate: '21' } }),
      {
        documentId,
      },
    );
    const [row] = await db()
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.adminId, w.adminId), eq(financeDossiers.id, out.dossier.id)));
    expect(row?.receipt).toMatchObject({ total: 726 });
    // A file already typed is refused, not typed over.
    const twice = await typeRaw(
      typed({ date: '2026-03-08', total: 727, vat: { kind: 'rate', rate: '21' } }),
      {
        documentId,
      },
    );
    expect(twice.statusCode).toBe(409);
  });

  it('frees the line when the receipt’s draft is rejected, for the sharp photo after the blurry one', async () => {
    const lineId = await seedBankLine(-1815, '2026-03-10');
    const receipt = typed({ date: '2026-03-09', total: 1815, vat: { kind: 'rate', rate: '21' } });
    const blurry = await typeReceipt(receipt, { bankLineId: lineId, expectedDraft: null });
    expect(blurry.payment).toBeTruthy();
    const rejected = await call('POST', `/proposals/${blurry.proposal.id}/reject`, {
      expectedVersion: blurry.proposal.version,
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(await paymentsOn(lineId)).toHaveLength(0);
    const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, lineId));
    expect(line?.status).toBe('new');
    expect((await dossier(blurry.dossier.id))?.receipt?.bankLineId).toBeUndefined();

    const sharp = await typeReceipt(receipt, { bankLineId: lineId, expectedDraft: null });
    const [payment] = await paymentsOn(lineId);
    expect(payment?.id).toBe(sharp.payment.id);
    expect(payment && settles(payment)).toBe(1815);
  });

  it('keeps the line through an edit of the receipt’s draft, and lets it go when the owner edits or rejects the payment', async () => {
    const receipt = typed({ date: '2026-03-13', total: 2178, vat: { kind: 'rate', rate: '21' } });
    const lineA = await seedBankLine(-2178, '2026-03-14');
    const a = await typeReceipt(receipt, { bankLineId: lineA, expectedDraft: null });
    // The receipt's own draft edited: its payment follows it still.
    const draftA = await proposal(a.proposal.id);
    const edited = await call('PATCH', `/proposals/${draftA.id}`, {
      expectedVersion: draftA.version,
      description: 'Kantoorartikelen',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((await dossier(a.dossier.id))?.receipt).toMatchObject({ bankLineId: lineA });
    expect(await paymentsOn(lineA)).toHaveLength(1);

    // The payment edited is the owner's: the receipt stops following it.
    const [payA] = await paymentsOn(lineA);
    const ownPayment = await call('PATCH', `/proposals/${payA?.id}`, {
      expectedVersion: payA?.version,
      lines: payA?.lines.map((l) => ({ ...l, description: 'Betaling kantoor' })),
    });
    expect(ownPayment.statusCode, ownPayment.body).toBe(200);
    expect((await dossier(a.dossier.id))?.receipt?.bankLineId).toBeUndefined();

    // The payment rejected: the line is free for another receipt.
    const lineB = await seedBankLine(-2178, '2026-03-15');
    const b = await typeReceipt(
      { ...receipt, date: '2026-03-14' },
      { bankLineId: lineB, expectedDraft: null },
    );
    const [payB] = await paymentsOn(lineB);
    const rejected = await call('POST', `/proposals/${payB?.id}/reject`, { expectedVersion: payB?.version });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect((await dossier(b.dossier.id))?.receipt?.bankLineId).toBeUndefined();
    const c = await typeRaw({ ...receipt, date: '2026-03-15' }, { bankLineId: lineB, expectedDraft: null });
    expect(c.statusCode, c.body).toBe(200);
  });

  it('follows the receipt typed again with another amount', async () => {
    const lineId = await seedBankLine(-3025, '2026-03-12');
    const out = await typeReceipt(
      typed({ date: '2026-03-11', total: 3025, vat: { kind: 'rate', rate: '21' } }),
      {
        bankLineId: lineId,
        expectedDraft: null,
      },
    );
    const retyped = await typeReceipt(
      typed({ date: '2026-03-11', total: 3000, vat: { kind: 'rate', rate: '21' } }),
      {
        dossierId: out.dossier.id,
        expectedVersion: out.dossier.version,
      },
    );
    expect(retyped.payment).toBeTruthy();
    expect(settles(retyped.payment)).toBe(3000);
    expect((await proposal(out.payment.id)).status).toBe('superseded');
    expect(await paymentsOn(lineId)).toHaveLength(1);
  });

  it('drafts the payment once a receipt that waited is drafted', async () => {
    const lineId = await seedBankLine(-1331, '2026-03-15');
    // More than a month after today: the receipt waits for the owner to say its fields are right.
    const futureDate = addDays(dayIn(t.services.clock(), TEST_TZ), 45);
    const out = await typeReceipt(
      typed({ date: futureDate, total: 1331, vat: { kind: 'rate', rate: '21' } }),
      {
        bankLineId: lineId,
        expectedDraft: null,
      },
    );
    expect(out.proposal).toBeNull();
    expect(out.payment).toBeNull();
    expect(out.dossier).toMatchObject({ status: 'needs_review', receipt: { bankLineId: lineId } });
    expect(await paymentsOn(lineId)).toHaveLength(0);

    const now = await dossier(out.dossier.id);
    const res = await call('POST', `/dossiers/${out.dossier.id}/act`, {
      action: 'ready',
      expectedVersion: now?.version,
    });
    expect(res.statusCode, res.body).toBe(200);
    await t.services.background.settle();
    const [payment] = await paymentsOn(lineId);
    expect(payment && settles(payment)).toBe(1331);
  });

  it('books a receipt and its payment through Book all, from the receipt’s row', async () => {
    const lineId = await seedBankLine(-968, '2026-03-17');
    const out = await typeReceipt(
      typed({ date: '2026-03-16', total: 968, vat: { kind: 'rate', rate: '21' } }),
      {
        bankLineId: lineId,
        expectedDraft: null,
      },
    );
    const row = (await todo()).items.find((i) => i.proposal?.id === out.proposal.id);
    expect(row?.group).toBe('ready');
    expect(row?.bookAfter).toEqual([
      { id: out.payment.id, version: out.payment.version, description: out.payment.description },
    ]);
    const old = (await todo(FINANCE_RECEIPTS_MINOR - 1)).items.find(
      (i) => i.proposal?.id === out.proposal.id,
    );
    expect(old && 'bookAfter' in old).toBe(false);

    const pressId = `press${randomBytes(6).toString('hex')}`;
    await approve(out.proposal, { bookAll: { pressId } });
    const follower = row?.bookAfter?.[0];
    await approve(
      { id: follower?.id ?? '', version: (await proposal(follower?.id ?? '')).version },
      {
        bookAll: { pressId },
      },
    );
    const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, lineId));
    expect(line?.status).toBe('booked');
  });
});

describe('a line a receipt holds', () => {
  const pounds = (date: string) =>
    typed({
      shop: 'Shop Example Ltd',
      date,
      total: 4200,
      currency: 'GBP',
      abroad: true,
      vat: { kind: 'none' },
    });

  it('lets the receipt go when its line is set aside, and the line brought back takes another', async () => {
    const lineId = await seedBankLine(-1694, '2026-03-21');
    const receipt = typed({ date: '2026-03-20', total: 1694, vat: { kind: 'rate', rate: '21' } });
    const held = await typeReceipt(receipt, { bankLineId: lineId, expectedDraft: null });
    expect(held.payment).toBeTruthy();

    const act = (action: string) => call('POST', `/bank/lines/${lineId}/act`, { action });
    expect((await act('ignore')).statusCode).toBe(200);
    expect((await dossier(held.dossier.id))?.receipt?.bankLineId).toBeUndefined();
    expect((await act('restore')).json().line.status).toBe('new');

    const next = await typeReceipt(
      { ...receipt, date: '2026-03-21' },
      { bankLineId: lineId, expectedDraft: null },
    );
    expect(next.payment).toMatchObject({ bankLineId: lineId });
  });

  it('lets the receipt go once its payment is booked, so the line is free when that booking is reversed', async () => {
    const lineId = await seedBankLine(-2057, '2026-03-22');
    const receipt = typed({ date: '2026-03-21', total: 2057, vat: { kind: 'rate', rate: '21' } });
    const held = await typeReceipt(receipt, { bankLineId: lineId, expectedDraft: null });
    await approve(held.proposal);
    const paid = await approve(await proposal(held.payment.id));
    expect((await dossier(held.dossier.id))?.receipt?.bankLineId).toBeUndefined();

    const reversed = await call('POST', `/entries/${paid.entry.id}/reverse`, {
      entryDate: '2026-03-22',
      reason: 'Wrong receipt',
      idempotencyKey: `rv${randomBytes(10).toString('hex')}`,
    });
    expect(reversed.statusCode, reversed.body).toBe(200);
    const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, lineId));
    expect(line?.status).toBe('new');
    const next = await typeRaw(
      { ...receipt, date: '2026-03-22' },
      { bankLineId: lineId, expectedDraft: null },
    );
    expect(next.statusCode, next.body).toBe(200);
  });

  it('frees a held line once its receipt is marked not an invoice or a duplicate, for the right file', async () => {
    const original = await book({ shop: 'Shop Example Ltd', date: '2026-03-25', total: 4200 });
    for (const [action, total] of [
      ['not_invoice', 5741],
      ['duplicate', 5742],
    ] as const) {
      const lineId = await seedBankLine(-total, '2026-03-26');
      const held = await typeReceipt(pounds('2026-03-25'), { bankLineId: lineId, expectedDraft: null });
      expect(held.payment).toBeNull();
      const right = typed({ date: '2026-03-26', total, vat: { kind: 'rate', rate: '21' } });
      const refused = await typeRaw(right, { bankLineId: lineId, expectedDraft: null });
      expect(refused.json().error.details).toMatchObject({ reason: 'line_has_receipt' });

      const now = await dossier(held.dossier.id);
      const set = await call('POST', `/dossiers/${held.dossier.id}/act`, {
        action,
        expectedVersion: now?.version,
        ...(action === 'duplicate' ? { of: original } : {}),
      });
      expect(set.statusCode, set.body).toBe(200);
      const next = await typeReceipt(right, { bankLineId: lineId, expectedDraft: null });
      expect(next.payment).toMatchObject({ bankLineId: lineId });
    }
  });

  it('frees a held line that Make a booking or the matcher pairs with another invoice', async () => {
    // An open invoice of €60.50 whose number the bank lines name.
    const supplier = newId('financeCounterparty');
    await db()
      .insert(financeCounterparties)
      .values({
        id: supplier,
        burrowId: TEST_BURROW_ID,
        name: 'Drukkerij Voorbeeld B.V.',
        nameNorm: 'drukkerij voorbeeld',
        country: 'NL',
        defaultAccountCode: { [w.adminId]: '4200' },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const invoice = async (number: string) => {
      const id = newId('financeDossier');
      await db()
        .insert(financeDossiers)
        .values({
          id,
          burrowId: TEST_BURROW_ID,
          adminId: w.adminId,
          kind: 'purchase_invoice',
          status: 'ready',
          counterpartyId: supplier,
          fields: {
            ...emptyInvoiceFields(),
            documentType: 'invoice',
            currency: 'EUR',
            invoiceNumber: number,
            issueDate: '2026-03-20',
            supplier: { ...emptyInvoiceFields().supplier, name: 'Drukkerij Voorbeeld B.V.' },
            totalNet: 5000,
            totalVat: 1050,
            totalGross: 6050,
            amountDue: 6050,
            vat: [{ vatCode: null, rate: '21', base: 5000, vat: 1050 }],
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [id] });
      const [draft] = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, id));
      await approve({ id: draft?.id ?? '', version: draft?.version ?? 0 });
      // Booking the invoice re-matches waiting payments in the background: let it finish before the line that names the
      // invoice arrives, so the line reaches the receipt untouched.
      await t.services.background.settle();
    };
    const heldLine = async (number: string) => {
      const lineId = await seedBankLine(-6050, '2026-03-27');
      await db()
        .update(financeBankLines)
        .set({ description: `Factuur ${number}` })
        .where(eq(financeBankLines.id, lineId));
      const held = await typeReceipt(pounds('2026-03-26'), { bankLineId: lineId, expectedDraft: null });
      expect(held.payment).toBeNull();
      return { lineId, holder: held.dossier.id as string };
    };
    const right = typed({ date: '2026-03-27', total: 6050, vat: { kind: 'rate', rate: '21' } });

    // *Make a booking*: the line pays the invoice its reference names, and the waiting receipt lets it go.
    await invoice('F-2026-0327');
    const made = await heldLine('F-2026-0327');
    const proposed = await call('POST', `/bank/lines/${made.lineId}/act`, { action: 'propose' });
    expect(proposed.statusCode, proposed.body).toBe(200);
    const draft = proposed.json().proposal;
    expect(settles(draft)).toBe(6050);
    expect((await dossier(made.holder))?.receipt?.bankLineId).toBeUndefined();
    // That draft rejected, the line is free for the right file.
    const rejected = await call('POST', `/proposals/${draft.id}/reject`, { expectedVersion: draft.version });
    expect(rejected.statusCode, rejected.body).toBe(200);
    const added = await typeRaw(right, { bankLineId: made.lineId, expectedDraft: null });
    expect(added.statusCode, added.body).toBe(200);

    // The matcher, the same.
    await invoice('F-2026-0328');
    const matched = await heldLine('F-2026-0328');
    await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [matched.lineId] });
    expect(await paymentsOn(matched.lineId)).toHaveLength(1);
    expect((await dossier(matched.holder))?.receipt?.bankLineId).toBeUndefined();
  });

  it('keeps a held line from a receipt picked from a list or pointed to, and names the receipt holding it', async () => {
    const lineId = await seedBankLine(-5687, '2026-03-24');
    const held = await typeReceipt(pounds('2026-03-23'), { bankLineId: lineId, expectedDraft: null });
    expect(held.payment).toBeNull();
    const booked = await book({ shop: 'Drukkerij Voorbeeld', date: '2026-03-23', total: 5687 });

    // To do doesn't point the booked receipt to the line another receipt holds.
    const ask = await askOf(booked);
    expect(ask).toBeTruthy();
    expect(ask?.paidBy ?? null).toBeNull();

    // The line's list of receipts and invoices says which receipt holds it.
    const listed = await call('GET', `/bank/lines/${lineId}/pay-items?receipts=true`);
    expect(listed.statusCode).toBe(409);
    expect(listed.json().error.details).toMatchObject({
      reason: 'line_has_receipt',
      holder: { dossierId: held.dossier.id },
    });

    // Picked all the same (from another tab's list), it is refused the same way.
    const otherLine = await seedBankLine(-5687, '2026-03-24');
    const list = (await call('GET', `/bank/lines/${otherLine}/pay-items?receipts=true`)).json();
    const choice = list.items.find((i: { dossierId: string | null }) => i.dossierId === booked);
    expect(choice).toBeTruthy();
    const picked = await call('POST', `/bank/lines/${lineId}/pay-item`, {
      itemRef: choice.itemRef,
      side: choice.side,
      dossierId: choice.dossierId,
      applied: choice.applied,
      open: choice.open,
      replacesDraft: null,
    });
    expect(picked.statusCode).toBe(409);
    expect(picked.json().error.details).toMatchObject({ holder: { dossierId: held.dossier.id } });
    expect(await paymentsOn(lineId)).toHaveLength(0);
  });
});

describe('a receipt’s fields', () => {
  it('never drafts a receipt the owner added from what reading found alone', async () => {
    const dossierId = await readReceipt({
      issueDate: '2026-03-18',
      currency: 'EUR',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Supermarkt Voorbeeld' },
      totalNet: 10000,
      totalVat: 2100,
      totalGross: 12100,
      amountDue: 12100,
      vat: [{ vatCode: 'nl_high', rate: '21', base: 10000, vat: 2100 }],
    });
    const read = await dossier(dossierId);
    expect(read).toMatchObject({ kind: 'receipt', status: 'needs_review', receipt: null });
    const drafts = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.dossierId, dossierId));
    expect(drafts).toHaveLength(0);
    const ready = await call('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: read?.version,
    });
    expect(ready.statusCode).toBe(409);

    const out = await typeReceipt(
      typed({
        shop: 'Supermarkt Voorbeeld',
        date: '2026-03-18',
        total: 12100,
        bought: 'other',
        vat: { kind: 'rate', rate: '21' },
      }),
      { dossierId, expectedVersion: read?.version },
    );
    // Over €100 on a receipt: the accountant checks it, whatever reading found.
    expect(out.dossier.receipt.checks).toContain('over_100');
  });

  it('asks the printed currency of a receipt nobody read, a photo or a bank line’s PDF', async () => {
    // A photo: nothing was read, so nothing is guessed.
    const photo = await typeRaw({ ...typed(), currency: undefined });
    expect(photo.statusCode).toBe(400);
    expect(photo.json().error.details).toMatchObject({ reason: 'currency_needed' });
    // A PDF added on a bank line whose reading found no currency: the line's euros don't decide the receipt's.
    const lineId = await seedBankLine(-1210, '2026-03-12');
    const documentId = await photoDocument('application/pdf');
    await db()
      .insert(financeDocumentSources)
      .values({
        burrowId: TEST_BURROW_ID,
        documentId,
        source: 'upload',
        sourceRef: { purpose: 'receipt', administrationId: w.adminId },
        seenAt: new Date(),
      });
    const receipt = typed({
      date: '2026-03-12',
      total: 1210,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 210 }] },
    });
    const unsure = await typeRaw(
      { ...receipt, currency: undefined },
      { documentId, bankLineId: lineId, expectedDraft: null },
    );
    expect(unsure.statusCode).toBe(400);
    expect(unsure.json().error.details).toMatchObject({ reason: 'currency_needed' });
    expect(await paymentsOn(lineId)).toHaveLength(0);
    const out = await typeReceipt(receipt, { documentId, bankLineId: lineId, expectedDraft: null });
    expect(out.dossier.fields.currency).toBe('EUR');
    expect(out.payment).toMatchObject({ bankLineId: lineId });
  });

  it('deducts no Dutch VAT on a euro receipt the receipt itself places abroad', async () => {
    const dossierId = await readReceipt({
      issueDate: '2026-03-24',
      currency: 'EUR',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Librairie Exemple', vatId: 'BE0123456789' },
      totalNet: 5000,
      totalVat: 1050,
      totalGross: 6050,
      amountDue: 6050,
      vat: [{ vatCode: 'nl_high', rate: '21', base: 5000, vat: 1050 }],
    });
    const read = await dossier(dossierId);
    // The owner left *abroad* unticked: the shop's Belgian VAT id decides.
    const out = await typeReceipt(
      typed({
        shop: 'Librairie Exemple',
        date: '2026-03-24',
        total: 6050,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
        abroad: false,
      }),
      { dossierId, expectedVersion: read?.version },
    );
    expect(out.dossier.receipt).toMatchObject({ deductible: false });
    expect(out.dossier.fields.totalVat).toBe(0);
    const lines = out.proposal.lines as { vatCode: string | null }[];
    expect(lines.some((l) => l.vatCode === 'nl_high' || l.vatCode === 'nl_low')).toBe(false);
  });

  it('decides the VAT again when a field edit places a typed receipt’s shop abroad', async () => {
    const out = await typeReceipt(
      typed({
        shop: 'Papeterie Exemple',
        date: '2026-03-25',
        total: 6050,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
      }),
    );
    expect(out.dossier.receipt).toMatchObject({ deductible: true });
    const fields = out.dossier.fields;
    const edited = await call('PATCH', `/dossiers/${out.dossier.id}/fields`, {
      expectedVersion: out.dossier.version,
      fields: { ...fields, supplier: { ...fields.supplier, vatId: 'BE0123456789' } },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    // The Belgian VAT number: no Dutch VAT stays from the first answer.
    expect(edited.json().dossier.receipt).toMatchObject({ deductible: false });
    expect(edited.json().dossier.fields).toMatchObject({ totalVat: 0, totalGross: 6050 });
    await t.services.background.settle();
    const drafts = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, out.dossier.id), eq(financeProposals.status, 'draft')));
    expect(drafts).toHaveLength(1);
    const lines = (drafts[0]?.lines ?? []) as { vatCode: string | null }[];
    expect(lines.some((l) => l.vatCode === 'nl_high' || l.vatCode === 'nl_low')).toBe(false);
  });

  it('reads a PDF added and typed at once before deciding its VAT, and never types one unread', async () => {
    // No reading in the background: the typing finds the PDF as it was stored.
    stop();
    try {
      const documentId = await uploadReceipt(
        'bon.pdf',
        minimalPdf([
          'Librairie Exemple',
          'Btw-nummer: BE0123456789',
          'Factuur aan:',
          'VolgCo Example B.V.',
          'Uw btw-nummer: NL000099998B57',
          'Kassabon',
          'Datum: 26-03-2026',
          'Btw 21% over EUR 50,00 EUR 10,50',
          'Totaal EUR 60,50',
        ]),
      );
      const out = await typeReceipt(
        typed({
          shop: 'Librairie Exemple',
          date: '2026-03-26',
          total: 6050,
          vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
          abroad: false,
        }),
        { documentId },
      );
      expect(out.dossier.fields.supplier.vatId).toBe('BE0123456789');
      expect(out.dossier.receipt).toMatchObject({ deductible: false });
      const lines = out.proposal.lines as { vatCode: string | null }[];
      expect(lines.some((l) => l.vatCode === 'nl_high' || l.vatCode === 'nl_low')).toBe(false);
      // A PDF Finance can't read first (nothing meant it for a dossier) isn't typed blind.
      const unread = await typeRaw(typed(), { documentId: await photoDocument('application/pdf') });
      expect(unread.statusCode).toBe(409);
      expect(unread.json().error.details).toMatchObject({ reason: 'still_reading' });
    } finally {
      stop = startFinance(t.services, READ_IN_THREAD);
    }
  });

  it('keeps a yen receipt in whole yen, and waits for its rate', async () => {
    const out = await typeReceipt(
      typed({
        shop: 'Shop Example Tokyo',
        date: '2026-03-13',
        total: 5500,
        currency: 'JPY',
        abroad: true,
        vat: { kind: 'none' },
      }),
    );
    expect(out.dossier.fields).toMatchObject({ currency: 'JPY', totalGross: 5500 });
    expect(out.dossier.receipt).toMatchObject({ total: 5500, currency: 'JPY', deductible: false });
    expect(out.proposal).toBeNull();
  });

  it('keeps a receipt’s own currency and drafts it at the owner’s rate', async () => {
    const dossierId = await readReceipt({
      issueDate: '2026-03-19',
      currency: 'GBP',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Shop Example Ltd' },
      totalNet: 5000,
      totalVat: 0,
      totalGross: 5000,
      amountDue: 5000,
    });
    const read = await dossier(dossierId);
    const out = await typeReceipt(
      // Left out: the currency reading found on the receipt.
      typed({ shop: 'Shop Example Ltd', date: '2026-03-19', total: 5000, abroad: true, currency: undefined }),
      {
        dossierId,
        expectedVersion: read?.version,
      },
    );
    expect(out.dossier.fields.currency).toBe('GBP');
    expect(out.dossier.receipt).toMatchObject({ deductible: false });
    expect(out.proposal).toBeNull();
    await t.services.background.settle();
    const now = await dossier(dossierId);
    const res = await call('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: now?.version,
      fxRate: '1.17',
    });
    expect(res.statusCode, res.body).toBe(200);
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
    expect(draft?.lines.some((l) => l.sourceCurrency === 'GBP')).toBe(true);
  });

  it('moves a typed receipt’s day with its fields, keeps its amounts the form’s, and forgets it as another kind', async () => {
    const out = await typeReceipt(
      typed({ date: '2026-03-20', total: 1210, vat: { kind: 'rate', rate: '21' } }),
    );
    const fields = out.dossier.fields;
    const moved = await call('PATCH', `/dossiers/${out.dossier.id}/fields`, {
      expectedVersion: out.dossier.version,
      fields: { ...fields, issueDate: '2026-03-23' },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().dossier.receipt).toMatchObject({ date: '2026-03-23' });
    await t.services.background.settle();
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, out.dossier.id), eq(financeProposals.status, 'draft')));
    expect(draft?.entryDate).toBe('2026-03-23');

    const now = await dossier(out.dossier.id);
    const amounts = await call('PATCH', `/dossiers/${out.dossier.id}/fields`, {
      expectedVersion: now?.version,
      fields: { ...now?.fields, totalGross: 1300, amountDue: 1300 },
    });
    expect(amounts.statusCode).toBe(400);

    const other = await call('PATCH', `/dossiers/${out.dossier.id}/fields`, {
      expectedVersion: now?.version,
      kind: 'purchase_invoice',
      fields: { ...now?.fields, documentType: 'invoice' },
    });
    expect(other.statusCode, other.body).toBe(200);
    expect((await dossier(out.dossier.id))?.receipt).toBeNull();
  });

  it('books a hotel bill’s room and its food apart', async () => {
    const out = await typeReceipt(
      typed({
        shop: 'Hotel Voorbeeld',
        date: '2026-03-21',
        total: 7260,
        vat: { kind: 'rate', rate: '21' },
        bought: 'hotel',
        hotelFood: 1210,
        stay: 'own',
      }),
    );
    const lines = out.proposal.lines as { vatCode: string | null; debit: number; vatBase: number | null }[];
    // The room: €60.50 with 21% VAT; the food and drink, €12.10, without deduction.
    expect(lines.find((l) => l.vatCode === 'nl_high' && l.vatBase === 5000)?.debit).toBe(5000);
    expect(lines.find((l) => l.vatCode === 'none')?.debit).toBe(1210);
    await approve(out.proposal);
  });

  it('refuses a hotel bill whose food and drink wasn’t said, rather than reading it as none', async () => {
    const bill = typed({
      shop: 'Hotel Voorbeeld',
      date: '2026-03-22',
      total: 8340,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
      bought: 'hotel',
      stay: 'own',
    });
    const omitted = await typeRaw(bill);
    expect(omitted.statusCode).toBe(400);
    expect(omitted.json().error.details).toMatchObject({ reason: 'food_needed' });
    // Breakfast's €0.90 at 9% sent as a second rate would be deducted as the room's: refused.
    const twoRates = await typeRaw({
      ...bill,
      hotelFood: 1090,
      vat: {
        kind: 'amounts',
        parts: [
          { rate: '21', vat: 1050 },
          { rate: '9', vat: 90 },
        ],
      },
    });
    expect(twoRates.statusCode).toBe(400);
    expect(twoRates.json().error.details).toMatchObject({ reason: 'hotel_one_rate' });
    const out = await typeReceipt({ ...bill, hotelFood: 1090 });
    const lines = out.proposal.lines as { vatCode: string | null; debit: number; credit: number }[];
    // Only the room's €10.50 is deducted: breakfast and city tax book without VAT.
    expect(out.dossier.receipt).toMatchObject({ deductible: true, hotelFood: 1090 });
    expect(lines.filter((l) => l.vatCode === 'none').reduce((n, l) => n + l.debit, 0)).toBe(1200 + 1090);
    expect(out.dossier.fields.totalVat).toBe(1050);
  });

  it('drafts a receipt of a closed month on the next open month’s first day, for the accountant', async () => {
    const closed = await call('POST', `/administrations/${w.adminId}/periods/2026-01/close`);
    expect(closed.statusCode, closed.body).toBe(200);
    const out = await typeReceipt(
      typed({ date: '2026-01-20', total: 605, vat: { kind: 'rate', rate: '21' } }),
    );
    expect(out.proposal.entryDate).toBe('2026-02-01');
    expect(out.dossier.receipt.checks).toContain('late_month');
  });

  it('lists a receipt in pounds for the accountant in the euros it was booked at', async () => {
    const out = await typeReceipt(
      // January is closed (above): drafted in February, for the accountant to see.
      typed({
        shop: 'Shop Example Ltd',
        date: '2026-01-25',
        total: 5000,
        currency: 'GBP',
        abroad: true,
        vat: { kind: 'none' },
      }),
    );
    expect(out.dossier.receipt.checks).toEqual(['late_month']);
    await t.services.background.settle();
    const now = await dossier(out.dossier.id);
    const ready = await call('POST', `/dossiers/${out.dossier.id}/act`, {
      action: 'ready',
      expectedVersion: now?.version,
      fxRate: '1.17',
    });
    expect(ready.statusCode, ready.body).toBe(200);
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, out.dossier.id), eq(financeProposals.status, 'draft')));
    await approve({ id: draft?.id ?? '', version: draft?.version ?? 0 });
    const list = await call(
      'GET',
      `/reports/accountant?administrationId=${w.adminId}&from=2026-01-01&to=2026-12-31`,
    );
    const item = list
      .json()
      .items.find(
        (i: { kind: string; dossierId?: string }) =>
          i.kind === 'receipt_check' && i.dossierId === out.dossier.id,
      );
    // £50.00 at 1.17: what the books hold, in their own currency, on the list and in its CSV alike.
    expect(item).toMatchObject({ kind: 'receipt_check', total: 5850 });
    const csv = await call(
      'GET',
      `/exports/csv?administrationId=${w.adminId}&report=accountant&from=2026-01-01&to=2026-12-31`,
    );
    expect(csv.statusCode, csv.body).toBe(200);
    const row = csv.body.split('\n').find((l: string) => l.includes('Shop Example Ltd'));
    expect(row).toContain('58.50');
  });

  it('counts typing per business and month on the root socket, receipts only', async () => {
    const answer = await rootAnswer(t.services, 'GET', '/finance/receipt-typing', undefined);
    expect(answer.status).toBe(200);
    const rows = (
      answer.body as {
        typing: { administrationId: string; month: string; receipts: number; seconds: number }[];
      }
    ).typing;
    const typedInMarch = (
      await db()
        .select()
        .from(financeDossiers)
        .where(and(eq(financeDossiers.adminId, w.adminId), eq(financeDossiers.kind, 'receipt')))
    ).filter((d) => d.receipt?.date.startsWith('2026-03'));
    const march = rows.find((r) => r.administrationId === w.adminId && r.month === '2026-03');
    expect(march).toEqual({
      administrationId: w.adminId,
      month: '2026-03',
      receipts: typedInMarch.length,
      seconds: typedInMarch.length * 40,
    });
    expect(JSON.stringify(rows)).not.toMatch(/Voorbeeld/);
  });
});

describe('an app before minor 62', () => {
  const OLD = FINANCE_RECEIPTS_MINOR - 1;
  const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));
  /** Receipts' own words: none may reach an app that can't decode them. */
  const NEWER =
    /"receipt":|"waitsFor"|"item_answer"|"receipt_check"|"bookAfter"|"itemAsk"|"paidBy"|"typeFirst"/;
  /** A draft's origin as the minor before receipts knows it: every kind but an own-money or cash answer. */
  const OLD_ORIGIN = DraftOrigin.nullable().refine((o) => o?.kind !== 'item_answer', 'item_answer');
  const OLD_PROPOSAL = z.object({ origin: OLD_ORIGIN });
  /**
   * The answers as an app at the minor before receipts decodes them, where receipts changed what they may hold: its
   * schemas drop a key they don't know but refuse a value they don't know, so these are the values as they were then.
   */
  const PREVIOUS: Record<string, z.ZodType> = {
    'finance.accountsList': z.object({
      accounts: z.array(z.object({ role: AccountRole.exclude(['cash']).nullable() })),
    }),
    'finance.proposalsGet': z.object({ proposal: OLD_PROPOSAL }),
    'finance.proposalsApprove': z.object({ proposal: OLD_PROPOSAL }),
    'finance.todo': z.object({
      items: z.array(z.object({ kind: TodoKind.exclude(['item']), proposal: OLD_PROPOSAL.nullable() })),
    }),
    'finance.reportsAccountant': z.object({
      items: z.array(z.object({ kind: z.string().refine((k) => k !== 'receipt_check', 'receipt_check') })),
    }),
  };

  /** Runs an endpoint as an app at `minor` would; its answer decodes with that app's schemas. */
  async function asApp(
    id: string,
    input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
    minor: number,
  ) {
    const def = routeById.get(id);
    if (!def) throw new Error(`missing route ${id}`);
    const [mara] = await db()
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    const [account] = await db()
      .select()
      .from(authAccounts)
      .where(eq(authAccounts.id, mara?.accountId ?? ''));
    if (!account) throw new Error('missing owner account');
    const result = await runApiHandler(
      t.services,
      def,
      id,
      account,
      {
        params: { burrow: 'burrow-hq', ...(input.params ?? {}) },
        query: input.query ?? {},
        body: input.body,
      },
      minor,
    );
    expect(def.endpoint.response.safeParse(result.body).success, JSON.stringify(result.body)).toBe(true);
    const previous = PREVIOUS[id];
    if (minor < FINANCE_RECEIPTS_MINOR && previous) {
      const decoded = previous.safeParse(result.body);
      expect(decoded.success, `${id}: ${decoded.error?.message}`).toBe(true);
    }
    // biome-ignore lint/suspicious/noExplicitAny: an answer read as the test needs it
    return result.body as any;
  }
  const older = (id: string, input: Parameters<typeof asApp>[1]) => asApp(id, input, OLD);
  const latest = (id: string, input: Parameters<typeof asApp>[1]) => asApp(id, input, FINANCE_RECEIPTS_MINOR);
  /** The refusal's details as an app at `minor` gets them. */
  const refusedAs = (id: string, input: Parameters<typeof asApp>[1], minor: number) =>
    asApp(id, input, minor).then(
      () => null,
      // biome-ignore lint/suspicious/noExplicitAny: a refusal's details as sent
      (error: { extra?: { details?: any } }) => error.extra?.details ?? null,
    );

  it('says a receipt the owner added is typed first, to an app that knows receipts, and not one added in Documents', async () => {
    const fields = {
      supplier: { ...emptyInvoiceFields().supplier, name: 'Kantoorhandel Voorbeeld' },
      issueDate: '2026-03-26',
      totalGross: 1210,
      currency: 'EUR',
    };
    const own = await readReceipt(fields);
    const todoQuery = { query: { administrationId: w.adminId } };
    const rowOf = (list: { items: { dossier: { id: string; typeFirst?: boolean } | null }[] }, id: string) =>
      list.items.find((i) => i.dossier?.id === id)?.dossier;
    expect((await latest('finance.dossiersGet', { params: { dossierId: own } })).dossier.typeFirst).toBe(
      true,
    );
    expect(rowOf(await latest('finance.todo', todoQuery), own)).toMatchObject({ typeFirst: true });
    expect(JSON.stringify(await older('finance.dossiersGet', { params: { dossierId: own } }))).not.toMatch(
      NEWER,
    );

    // A receipt added in Documents may be checked as it was read, as the box allows.
    const documents = await readReceipt({ ...fields, issueDate: '2026-03-27' }, 'dossier');
    const read = (await latest('finance.dossiersGet', { params: { dossierId: documents } })).dossier;
    expect(read).toMatchObject({ kind: 'receipt' });
    expect(read.typeFirst).toBeUndefined();
  });

  it('decodes dossiers, drafts that wait, To do, the accountant’s list and refusals without receipts’ fields', async () => {
    const lineId = await seedBankLine(-1694, '2026-03-25');
    const out = await typeReceipt(
      typed({
        date: '2026-03-24',
        total: 1694,
        bought: 'gift',
        giftFor: 'relation',
        vat: { kind: 'rate', rate: '21' },
      }),
      { bankLineId: lineId, expectedDraft: null },
    );
    const dossier = { params: { dossierId: out.dossier.id } };
    const payment = { params: { proposalId: out.payment.id } };
    const todoQuery = { query: { administrationId: w.adminId } };
    // The latest app sees each new value first: what the earlier one doesn't see is left out, not missing.
    expect((await latest('finance.dossiersGet', dossier)).dossier.receipt).toMatchObject({ total: 1694 });
    expect(JSON.stringify(await latest('finance.proposalsGet', payment))).toContain('"waitsFor"');
    expect(JSON.stringify(await latest('finance.todo', todoQuery))).toContain('"bookAfter"');
    expect(JSON.stringify(await older('finance.dossiersGet', dossier))).not.toMatch(NEWER);
    expect(JSON.stringify(await older('finance.proposalsGet', payment))).not.toMatch(NEWER);
    expect(JSON.stringify(await older('finance.todo', todoQuery))).not.toMatch(NEWER);

    await approve(out.proposal);
    const period = { query: { administrationId: w.adminId, from: '2026-03-01', to: '2026-03-31' } };
    expect(JSON.stringify(await latest('finance.reportsAccountant', period))).toContain('"receipt_check"');
    expect(JSON.stringify(await older('finance.reportsAccountant', period))).not.toMatch(NEWER);

    // A stale change answers with the dossier as it is now, as the app reads it.
    const fresh = await typeReceipt(
      typed({ date: '2026-03-26', total: 484, vat: { kind: 'rate', rate: '21' } }),
    );
    const stale = {
      params: { dossierId: fresh.dossier.id },
      body: { expectedVersion: fresh.dossier.version + 5, fields: fresh.dossier.fields },
    };
    expect(
      JSON.stringify(await refusedAs('finance.dossiersUpdateFields', stale, FINANCE_RECEIPTS_MINOR)),
    ).toMatch(/"receipt":/);
    const refused = await refusedAs('finance.dossiersUpdateFields', stale, OLD);
    expect(refused).toBeTruthy();
    expect(JSON.stringify(refused)).not.toMatch(NEWER);
  });

  it('leaves out whether a receipt is typed first and which receipt holds a line from an earlier app’s refusals', async () => {
    // A stale save of a receipt the owner added and hasn't typed: the dossier as it is now, without `typeFirst`.
    const own = await readReceipt({
      supplier: { ...emptyInvoiceFields().supplier, name: 'Papierhandel Voorbeeld' },
      issueDate: '2026-03-29',
      totalGross: 968,
      currency: 'EUR',
    });
    const now = (await latest('finance.dossiersGet', { params: { dossierId: own } })).dossier;
    const stale = {
      params: { dossierId: own },
      body: { expectedVersion: now.version + 5, fields: now.fields },
    };
    const fresh = await refusedAs('finance.dossiersUpdateFields', stale, FINANCE_RECEIPTS_MINOR);
    expect(fresh).toMatchObject({ code: 'stale', current: { id: own, typeFirst: true } });
    const earlier = await refusedAs('finance.dossiersUpdateFields', stale, OLD);
    expect(earlier).toMatchObject({ code: 'stale', current: { id: own } });
    expect(earlier.current).not.toHaveProperty('typeFirst');
    expect(JSON.stringify(earlier)).not.toMatch(NEWER);

    // *Pays an invoice* on a line a receipt holds: refused, without naming the receipt to an app that can't open it.
    const lineId = await seedBankLine(-4200, '2026-03-29');
    const held = await typeReceipt(
      typed({
        shop: 'Shop Example Ltd',
        date: '2026-03-28',
        total: 4200,
        currency: 'GBP',
        abroad: true,
        vat: { kind: 'none' },
      }),
      { bankLineId: lineId, expectedDraft: null },
    );
    expect(held.payment).toBeNull();
    const tap = {
      params: { bankLineId: lineId },
      body: {
        itemRef: 'inv:held-elsewhere',
        side: 'payable',
        dossierId: null,
        applied: 4200,
        open: 4200,
        replacesDraft: null,
      },
    };
    const named = await refusedAs('finance.bankPayItem', tap, FINANCE_RECEIPTS_MINOR);
    expect(named).toMatchObject({ reason: 'line_has_receipt', holder: { dossierId: held.dossier.id } });
    const plain = await refusedAs('finance.bankPayItem', tap, OLD);
    expect(plain).toEqual({ reason: 'line_has_receipt' });
    const list = { params: { bankLineId: lineId }, query: { receipts: true, itemRef: 'inv:held-elsewhere' } };
    const listed = await refusedAs('finance.bankPayItems', list, OLD);
    expect(listed).toEqual({ reason: 'line_has_receipt' });
  });

  it('shows an own-money draft, its stale approval, its booking and the cash box only to an app that knows them', async () => {
    const own = await book({ shop: 'Kantoor Voorbeeld', date: '2026-03-27', total: 2541 });
    const cash = await book({ shop: 'Koffie Voorbeeld', date: '2026-03-28', total: 1331 });
    const tap = await answer(own, { answer: 'own_money' });
    expect(tap.statusCode, tap.body).toBe(200);
    const draft = tap.json().proposal as { id: string; version: number };
    expect((await answer(cash, { answer: 'cash' })).statusCode).toBe(200);
    const params = { proposalId: draft.id };
    const accounts = { params: { administrationId: w.adminId } };

    expect((await latest('finance.proposalsGet', { params })).proposal.origin).toMatchObject({
      kind: 'item_answer',
    });
    expect(JSON.stringify(await latest('finance.accountsList', accounts))).toContain('"role":"cash"');
    expect((await older('finance.proposalsGet', { params })).proposal.origin).toBeNull();
    expect(JSON.stringify(await older('finance.accountsList', accounts))).not.toContain('"cash"');

    const stale = {
      params,
      body: { expectedVersion: draft.version + 5, idempotencyKey: `rc${randomBytes(10).toString('hex')}` },
    };
    expect(
      (await refusedAs('finance.proposalsApprove', stale, FINANCE_RECEIPTS_MINOR))?.current?.origin,
    ).toMatchObject({
      kind: 'item_answer',
    });
    const refused = await refusedAs('finance.proposalsApprove', stale, OLD);
    expect(refused?.code).toBe('stale');
    expect(OLD_PROPOSAL.safeParse(refused?.current).success).toBe(true);
    expect(JSON.stringify(refused)).not.toMatch(NEWER);

    // Booked from the earlier app: its answer decodes there too.
    const posted = await older('finance.proposalsApprove', {
      params,
      body: { expectedVersion: draft.version, idempotencyKey: `rc${randomBytes(10).toString('hex')}` },
    });
    expect(posted.proposal.status).toBe('posted');
    expect(JSON.stringify(posted)).not.toMatch(NEWER);
  });
});

describe('a receipt from before the books', () => {
  it('lets the payment that waited for its draft go when the business’s early documents are set aside', async () => {
    const kept = { ...w };
    try {
      await setup({ name: 'VoorCo', iban: 'NL39RABO0300065264' });
      const lineId = await seedBankLine(-1573, '2026-02-12');
      const out = await typeReceipt(
        typed({ date: '2026-02-10', total: 1573, vat: { kind: 'rate', rate: '21' } }),
        {
          bankLineId: lineId,
          expectedDraft: null,
        },
      );
      expect(out.proposal).toMatchObject({ madeBy: 'rule', version: 1 });
      expect(out.payment).toMatchObject({ bankLineId: lineId });
      // The books start after the receipt's day, as on a box whose drafts were made before drafting stopped there.
      await db()
        .update(financeAdministrations)
        .set({ startDate: '2026-02-11' })
        .where(eq(financeAdministrations.id, w.adminId));

      const res = await call('POST', `/administrations/${w.adminId}/dossiers/before-start/set-aside`, {
        expectedStartDate: '2026-02-11',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ setAside: 1, supersededDrafts: 1 });
      expect(await paymentsOn(lineId)).toHaveLength(0);
      const [line] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, lineId));
      expect(line).toMatchObject({ status: 'new', proposalId: null });
      const after = await dossier(out.dossier.id);
      expect(after?.status).toBe('not_invoice');
      expect(after?.receipt).not.toHaveProperty('bankLineId');
    } finally {
      Object.assign(w, kept);
    }
  });
});
