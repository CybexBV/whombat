/**
 * Receipts with their payment and own money: a photo added as a receipt becomes a receipt dossier in its business (a
 * HEIC photo is refused before it is kept), typing it decides its VAT and drafts it (adding the template's account the
 * chart lacks), typing it from a money-out bank line drafts the line's payment too, which waits for the receipt and books
 * right after it; a booked receipt or invoice nobody paid from the bank asks how it was paid once statements cover it,
 * and each answer (own money, the cash box, not a receipt, later) does what it says, fuel's VAT step going with an edit
 * that pays it another way; the accountant's list names the receipts to check, and an app before session minor 62 sees
 * none of it. A receipt follows the dated VAT scheme of its own day: on a KOR day it is drafted at its full amount, and
 * a change of the scheme makes its untouched draft again as typing it then would, ending KOR at the sale that passes
 * €20,000 too. Needs Postgres: the dossiers, drafts, journal, open items and statements' coverage are rows the commands
 * and To do read together under the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type FinanceReceiptTyped, newId, type ProposalLine, type VatSchemePeriod } from '@whombat/core';
import { shiftFinanceDay } from '@whombat/core/finance';
import { FINANCE_RECEIPTS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeProposals,
} from '../../db/schema/index';
import { TEST_BURROW_ID } from '../../seed/test-world';
import { salesKit, taxedSale, untaxedSale } from '../../test/finance-sales';
import { useTestServer } from '../../test/harness';
import { startFinance } from '../start';
import { bookedEntryOf } from './items';
import { askFor, receiptsWorld, typed } from './receipts-world';

const t = useTestServer({ seed: true, app: true });
const {
  w,
  call,
  setup,
  uploadReceipt,
  photoDocument,
  typeReceipt,
  approve,
  seedBankLine,
  accountByCode,
  todo,
  answer,
  book,
  bookedLines,
} = receiptsWorld(t);
const db = () => t.services.db;
let stop: () => void = () => {};

/** A made-up JPEG: a JFIF header and nothing to read. */
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00, 0xff, 0xd9,
]);
/** The start of an iPhone photo (HEIC): an `ftyp` box naming the `heic` brand. */
const HEIC = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypheic'),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
  Buffer.from('mif1heic'),
  randomBytes(32),
]);

beforeAll(async () => {
  await setup();
  stop = startFinance(t.services);
});

afterAll(() => stop());

describe('adding a receipt', () => {
  it('makes a photo added as a receipt a receipt dossier in its business, waiting to be typed', async () => {
    const documentId = await uploadReceipt('bon.jpg', JPEG);
    // The dossier the uploaded document is in, found through the document itself.
    const [dossier] = await db()
      .select({ row: financeDossiers })
      .from(financeDossierDocuments)
      .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
      .where(eq(financeDossierDocuments.documentId, documentId));
    expect(dossier?.row).toMatchObject({ kind: 'receipt', adminId: w.adminId, status: 'needs_review' });
    expect(dossier?.row.routing).toMatchObject({ decision: 'assigned', rule: 'person' });
  });

  it('refuses an iPhone photo before it is kept', async () => {
    await expect(uploadReceipt('IMG_0001.heic', HEIC)).rejects.toMatchObject({
      extra: { details: { code: 'unsupported_photo' } },
    });
  });
});

describe('typing a receipt', () => {
  it('drafts it with its VAT and the template’s account for what was bought', async () => {
    const out = await typeReceipt(typed());
    expect(out.dossier).toMatchObject({ kind: 'receipt', administrationId: w.adminId });
    expect(out.dossier.receipt).toMatchObject({ deductible: true, checks: [], typingSeconds: 40 });
    expect(out.proposal).toBeTruthy();
    const cost = out.proposal.lines.find((l: { accountCode: string }) => l.accountCode === '4200');
    expect(cost).toMatchObject({ debit: 4000, vatCode: 'nl_high' });
    expect(out.payment).toBeNull();
  });

  it('keeps the VAT of a meal in a restaurant out, on an account it adds when the chart has none', async () => {
    await db()
      .update(financeAccounts)
      .set({ name: 'Diverse kosten' })
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.code, '4410')));
    const out = await typeReceipt(
      typed({
        shop: 'Eetcafe Voorbeeld',
        total: 6050,
        vat: { kind: 'amounts', parts: [{ rate: '9', vat: 500 }] },
        bought: 'food_drink',
        horeca: true,
      }),
    );
    expect(out.dossier.receipt).toMatchObject({ deductible: false });
    const added = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.name, 'Representatiekosten')));
    expect(added).toHaveLength(1);
    expect(added[0]?.code).not.toBe('4410');
    const cost = out.proposal.lines.find((l: { accountCode: string }) => l.accountCode === added[0]?.code);
    expect(cost).toMatchObject({ debit: 6050 });
    expect(out.proposal.lines.some((l: { vatCode: string | null }) => l.vatCode === 'nl_low')).toBe(false);
  });

  it('refuses VAT the total can’t hold', async () => {
    const res = await call('POST', '/receipts', {
      administrationId: w.adminId,
      documentId: await photoDocument(),
      receipt: typed({ total: 500, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 400 }] } }),
    });
    expect(res.statusCode).toBe(400);
  });

  it('drafts a money-out line’s payment with it, booked right after the receipt', async () => {
    const lineId = await seedBankLine(-2420, '2026-03-06');
    const picker = await call('GET', `/bank/lines/${lineId}/pay-items?receipts=true`);
    expect(picker.statusCode, picker.body).toBe(200);

    const out = await typeReceipt(
      typed({ total: 2420, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 420 }] } }),
      { bankLineId: lineId, expectedDraft: null },
    );
    expect(out.payment).toMatchObject({ bankLineId: lineId, origin: { kind: 'pays_item' } });
    const waiting = out.payment.lookReasons?.find((r: { code: string }) => r.code === 'item_not_in_books');
    expect(waiting?.waitsFor).toBe(out.proposal.id);

    await approve(out.proposal);
    const again = await call('GET', `/proposals/${out.payment.id}`);
    expect(again.statusCode, again.body).toBe(200);
    const after = again.json().proposal;
    expect(after.lookReasons?.some((r: { code: string }) => r.code === 'item_not_in_books') ?? false).toBe(
      false,
    );
    await approve(after);
    // Paid from the bank: nothing asks how it was paid.
    expect(askFor((await todo()).items, out.dossier.id)).toBeUndefined();
  });

  it('lists a typed receipt of the line’s amount in the line’s picker of receipts', async () => {
    const lineId = await seedBankLine(-1210, '2026-03-12');
    const booked = await typeReceipt(
      typed({ date: '2026-03-11', total: 1210, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 210 }] } }),
    );
    await approve(booked.proposal);
    const picker = await call('GET', `/bank/lines/${lineId}/pay-items?receipts=true`);
    expect(picker.statusCode, picker.body).toBe(200);
    const kinds = picker.json().items.map((i: { documentKind: string | null }) => i.documentKind);
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set(kinds)).toEqual(new Set(['receipt']));
  });
});

describe('how a receipt was paid', () => {
  let ownMoney = '';
  let cash = '';
  let cashAgain = '';
  let notReceipt = '';
  let later = '';
  let fuel = '';
  let fuelKept = '';
  let fuelCash = '';
  let wrongOpen = '';

  const fuelReceipt = (shop: string, date: string): Partial<FinanceReceiptTyped> => ({
    shop,
    date,
    total: 6050,
    vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
    bought: 'fuel',
  });
  const entries = async () =>
    (await db().select().from(financeEntries).where(eq(financeEntries.adminId, w.adminId))).length;

  beforeAll(async () => {
    ownMoney = await book({ shop: 'Boekhandel Voorbeeld', date: '2026-03-20', total: 3630 });
    cash = await book({ shop: 'Bakkerij Voorbeeld', date: '2026-03-21', total: 1815 });
    cashAgain = await book({ shop: 'Slagerij Voorbeeld', date: '2026-03-25', total: 1210 });
    notReceipt = await book({ shop: 'Winkel Voorbeeld', date: '2026-03-22', total: 2178 });
    later = await book({ shop: 'Markt Voorbeeld', date: '2026-03-23', total: 968 });
    fuel = await book(fuelReceipt('Tankstation Voorbeeld', '2026-03-24'));
    fuelKept = await book(fuelReceipt('Tankstation Tweede', '2026-03-26'));
    fuelCash = await book(fuelReceipt('Tankstation Derde', '2026-03-28'));
    wrongOpen = await book({ shop: 'Drogist Voorbeeld', date: '2026-03-27', total: 726 });
  });

  it('asks once statements cover the receipt, and not an app before minor 62', async () => {
    const asks = (await todo()).items.filter((i) => i.kind === 'item');
    for (const id of [ownMoney, cash, cashAgain, notReceipt, later, fuel])
      expect(askFor(asks, id)).toBeTruthy();
    expect(askFor(asks, ownMoney)?.itemAsk).toMatchObject({
      documentKind: 'receipt',
      open: 3630,
      ownMoney: { role: 'current_account' },
      canNotReceipt: true,
      fuelVat: null,
      paidBy: null,
    });
    expect(askFor(asks, fuel)?.itemAsk?.fuelVat).toBe(1050);
    const old = await todo(FINANCE_RECEIPTS_MINOR - 1);
    expect(old.items.some((i) => (i.kind as string) === 'item')).toBe(false);
  });

  it('drafts own money against the owner’s current account', async () => {
    const res = await answer(ownMoney, { answer: 'own_money' });
    expect(res.statusCode, res.body).toBe(200);
    const proposal = res.json().proposal;
    expect(proposal.origin).toEqual({ kind: 'item_answer', answer: 'own_money' });
    expect(proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain('0700');
    // The draft reserves the item: the question is gone.
    expect(askFor((await todo()).items, ownMoney)).toBeUndefined();
    await approve(proposal);
  });

  it('gives the cash role to the chart’s Kas on the first cash answer, as a chart change', async () => {
    expect((await accountByCode('1000'))?.role).toBeNull();
    const before = await call('GET', `/administrations/${w.adminId}`);
    const res = await answer(cash, { answer: 'cash' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await accountByCode('1000'))?.role).toBe('cash');
    expect(res.json().proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain('1000');
    // The business's version went up, so a chart editor open elsewhere is refused as stale.
    const after = await call('GET', `/administrations/${w.adminId}`);
    expect(after.json().administration.version).toBe(before.json().administration.version + 1);
  });

  it('adds a Kas of its own when a bank account books on the chart’s Kas', async () => {
    const kas = await accountByCode('1000');
    await db()
      .update(financeAccounts)
      .set({ role: null })
      .where(eq(financeAccounts.id, kas?.id ?? ''));
    const other = newId('financeBankAccount');
    await db()
      .insert(financeBankAccounts)
      .values({
        id: other,
        burrowId: TEST_BURROW_ID,
        adminId: w.adminId,
        iban: 'NL02RABO0123456789',
        name: 'Savings',
        currency: 'EUR',
        accountId: kas?.id ?? '',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    try {
      const res = await answer(cashAgain, { answer: 'cash' });
      expect(res.statusCode, res.body).toBe(200);
      expect((await accountByCode('1000'))?.role).toBeNull();
      const [added] = await db()
        .select()
        .from(financeAccounts)
        .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.role, 'cash')));
      expect(added?.code).not.toBe('1000');
      expect(res.json().proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain(
        added?.code,
      );
    } finally {
      await db().delete(financeBankAccounts).where(eq(financeBankAccounts.id, other));
    }
  });

  it('takes back a receipt that wasn’t one', async () => {
    const res = await answer(notReceipt, { answer: 'not_receipt' });
    expect(res.statusCode, res.body).toBe(200);
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, notReceipt));
    expect(row?.status).toBe('not_invoice');
    const reversals = await db().select().from(financeEntries).where(eq(financeEntries.adminId, w.adminId));
    expect(reversals.some((e) => e.reversesEntryId !== null)).toBe(true);
    expect(askFor((await todo()).items, notReceipt)).toBeUndefined();
  });

  it('puts the question off when asked later', async () => {
    const res = await answer(later, { answer: 'later' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().proposal).toBeNull();
    expect(askFor((await todo()).items, later)).toBeUndefined();
  });

  it('takes fuel’s VAT out only when its own-money payment is booked', async () => {
    const before = await entries();
    const tap = await answer(fuel, { answer: 'own_money' });
    expect(tap.statusCode, tap.body).toBe(200);
    const draft = tap.json().proposal;
    expect(draft.origin).toEqual({ kind: 'item_answer', answer: 'own_money', fuelVat: 'out' });
    // Nothing is posted at the tap.
    expect(await entries()).toBe(before);

    // Rejecting the draft leaves the books as they were, and the question comes back with the VAT still in.
    const rejected = await call('POST', `/proposals/${draft.id}/reject`, { expectedVersion: draft.version });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(await entries()).toBe(before);
    expect(askFor((await todo()).items, fuel)?.itemAsk?.fuelVat).toBe(1050);
    expect((await bookedLines(fuel)).some((l) => l.vatCode === 'nl_high')).toBe(true);

    const again = await answer(fuel, { answer: 'own_money' });
    await approve(again.json().proposal);
    // Booked: the receipt reversed and posted again without VAT, and the payment: three entries.
    expect(await entries()).toBe(before + 3);
    const lines = await bookedLines(fuel);
    expect(lines.some((l) => l.vatCode === 'nl_high')).toBe(false);
    expect(lines.find((l) => l.debit === 6050)?.vatCode).toBe('none');
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, fuel));
    expect(row?.receipt).toMatchObject({ deductible: false });
    expect(row?.receipt?.checks).not.toContain('vat_kept_own_money');
  });

  it('keeps fuel’s VAT when the owner says so, and lists it for the accountant', async () => {
    const before = await entries();
    const tap = await answer(fuelKept, { answer: 'own_money', keepVat: true });
    expect(tap.statusCode, tap.body).toBe(200);
    expect(tap.json().proposal.origin).toEqual({ kind: 'item_answer', answer: 'own_money', fuelVat: 'kept' });
    await approve(tap.json().proposal);
    expect(await entries()).toBe(before + 1);
    expect((await bookedLines(fuelKept)).some((l) => l.vatCode === 'nl_high')).toBe(true);
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, fuelKept));
    expect(row?.receipt?.checks).toContain('vat_kept_own_money');
  });

  it('leaves fuel’s VAT in when its own-money draft is edited to pay from the cash box', async () => {
    const tap = await answer(fuelCash, { answer: 'own_money' });
    expect(tap.statusCode, tap.body).toBe(200);
    const draft = tap.json().proposal as { id: string; version: number; lines: { accountCode: string }[] };
    expect(draft.lines.map((l) => l.accountCode)).toContain('0700');
    // The owner paid it from the cash box after all: another payment, so the fuel step goes with the edit.
    const [cashBox] = await db()
      .select({ code: financeAccounts.code })
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.role, 'cash')));
    expect(cashBox).toBeTruthy();
    const lines = draft.lines.map((l) =>
      l.accountCode === '0700' ? { ...l, accountCode: cashBox?.code ?? '' } : l,
    );
    const edited = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, lines });
    expect(edited.statusCode, edited.body).toBe(200);
    // It says what it is now: paid from the cash box, no longer own money.
    expect(edited.json().proposal.origin).toEqual({ kind: 'item_answer', answer: 'cash' });
    await approve(edited.json().proposal);
    expect((await bookedLines(fuelCash)).some((l) => l.vatCode === 'nl_high')).toBe(true);
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, fuelCash));
    expect(row?.receipt).toMatchObject({ deductible: true });
    expect(row?.receipt?.checks).not.toContain('vat_kept_own_money');
  });

  it('refuses an answer when what is open changed', async () => {
    const ask = askFor((await todo()).items, wrongOpen)?.itemAsk;
    expect(ask).toBeTruthy();
    const res = await call('POST', '/items/answer', {
      administrationId: w.adminId,
      dossierId: wrongOpen,
      itemRef: ask?.itemRef,
      answer: 'own_money',
      open: (ask?.open ?? 0) - 100,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details).toMatchObject({ code: 'stale', current: { open: ask?.open } });
  });

  it('keeps an own-money payment edited onto another account an answer, so approval still checks its item', async () => {
    const receipt = await book({ shop: 'Boekhandel Tweede', date: '2026-03-18', total: 2541 });
    const tap = await answer(receipt, { answer: 'own_money' });
    expect(tap.statusCode, tap.body).toBe(200);
    const draft = tap.json().proposal as { id: string; version: number; lines: { accountCode: string }[] };
    // Paid with a card booked on an account of no role after all.
    const lines = draft.lines.map((l) => (l.accountCode === '0700' ? { ...l, accountCode: '1700' } : l));
    const edited = await call('PATCH', `/proposals/${draft.id}`, { expectedVersion: draft.version, lines });
    expect(edited.statusCode, edited.body).toBe(200);
    const payment = edited.json().proposal;
    expect(payment.origin).toEqual({ kind: 'item_answer', answer: 'own_money' });
    // To do names it by the account it is paid from now.
    const row = (await todo()).items.find((i) => i.proposal?.id === draft.id);
    expect(row?.draftAccount?.code).toBe('1700');

    // The receipt's booking reversed while the payment waits: nothing is open for it to pay any more.
    const entry = await bookedEntryOf(db() as never, receipt);
    const reversed = await call('POST', `/entries/${entry?.id}/reverse`, {
      entryDate: '2026-03-30',
      reason: 'Wrong business',
      idempotencyKey: `rv${randomBytes(10).toString('hex')}`,
    });
    expect(reversed.statusCode, reversed.body).toBe(200);
    const refused = await call('POST', `/proposals/${payment.id}/approve`, {
      expectedVersion: payment.version,
      idempotencyKey: `rc${randomBytes(10).toString('hex')}`,
    });
    expect(refused.statusCode).toBe(409);
  });
});

describe('the accountant’s list', () => {
  it('names a receipt to check', async () => {
    const out = await typeReceipt(
      typed({
        shop: 'Cadeauwinkel Voorbeeld',
        date: '2026-04-02',
        total: 3025,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 525 }] },
        bought: 'gift',
        giftFor: 'relation',
        deduct: true,
      }),
    );
    expect(out.dossier.receipt.checks).toContain('gift_threshold');
    await approve(out.proposal);
    const res = await call(
      'GET',
      `/reports/accountant?administrationId=${w.adminId}&from=2026-04-01&to=2026-06-30`,
    );
    expect(res.statusCode, res.body).toBe(200);
    const item = res.json().items.find((i: { kind: string }) => i.kind === 'receipt_check');
    expect(item).toMatchObject({ dossierId: out.dossier.id, checks: ['gift_threshold'] });
  });
});

describe('a receipt on a KOR day', () => {
  /** The business's dated VAT schemes, saved as the owner saves them in Settings. */
  async function schemes(vatSchemes: VatSchemePeriod[]) {
    const [admin] = await db()
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, w.adminId));
    const res = await call('PATCH', `/administrations/${w.adminId}`, {
      expectedVersion: admin?.version,
      changes: { vatSchemes },
    });
    expect(res.statusCode, res.body).toBe(200);
  }
  const korUntil = (endsOn: string): VatSchemePeriod[] => [
    { startsOn: '2026-01-01', endsOn, scheme: 'kor' },
    { startsOn: shiftFinanceDay(endsOn, 1), endsOn: null, scheme: 'standard' },
  ];

  /** The receipt's pending draft and its dossier as stored now. */
  async function now(dossierId: string) {
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
    const [dossier] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
    return { draft, dossier };
  }
  const cost = (lines: readonly ProposalLine[] | undefined) => lines?.find((l) => l.accountCode === '4200');

  beforeAll(async () => {
    // A business on the KOR from its first day to the end of March, filing returns since.
    await setup({ name: 'KorBon', iban: 'NL39RABO0300065264', statement: false });
    await schemes(korUntil('2026-03-31'));
  });

  it('drafts it at its full amount, while one of a standard day keeps its VAT', async () => {
    const kor = await typeReceipt(typed({ date: '2026-03-05' }));
    expect(kor.dossier.receipt).toMatchObject({ deductible: false, checks: [] });
    const korDraft = await now(kor.dossier.id);
    expect(cost(korDraft.draft?.lines)).toMatchObject({ debit: 4840, vatCode: 'none' });
    expect(korDraft.draft?.lines.some((l) => l.vatCode === 'nl_high')).toBe(false);
    expect(korDraft.draft?.vatSetUnder).toEqual({ scheme: 'kor', day: '2026-03-05' });

    const standard = await typeReceipt(typed({ date: '2026-04-10' }));
    expect(standard.dossier.receipt).toMatchObject({ deductible: true });
    const standardDraft = await now(standard.dossier.id);
    expect(cost(standardDraft.draft?.lines)).toMatchObject({ debit: 4000, vatCode: 'nl_high' });
    expect(standardDraft.draft?.vatSetUnder).toEqual({ scheme: 'standard', day: '2026-04-10' });
  });

  it('makes an untouched draft again when its day’s scheme changes, as typing it then would', async () => {
    const out = await typeReceipt(typed({ date: '2026-02-10' }));
    expect(out.dossier.receipt.deductible).toBe(false);

    // The KOR really ended on 31 January: the receipt's VAT is deducted after all.
    await schemes(korUntil('2026-01-31'));
    const standard = await now(out.dossier.id);
    expect(standard.draft?.id).not.toBe(out.proposal.id);
    expect(cost(standard.draft?.lines)).toMatchObject({ debit: 4000, vatCode: 'nl_high' });
    expect(standard.draft?.vatSetUnder).toEqual({ scheme: 'standard', day: '2026-02-10' });
    expect(standard.dossier?.receipt).toMatchObject({ deductible: true });
    expect(standard.dossier?.fields.totalVat).toBe(840);

    // And back to the end of March: its full amount again.
    await schemes(korUntil('2026-03-31'));
    const kor = await now(out.dossier.id);
    expect(kor.draft?.id).not.toBe(standard.draft?.id);
    expect(cost(kor.draft?.lines)).toMatchObject({ debit: 4840, vatCode: 'none' });
    expect(kor.dossier?.receipt).toMatchObject({ deductible: false });
    expect(kor.dossier?.fields.totalVat).toBe(0);
  });

  it('gives an untouched draft from the day KOR ends its VAT back when the owner ends KOR at the sale past €20,000', async () => {
    // A business on the KOR from its first day; a sale on 10 March takes its turnover past €20,000.
    await setup({ name: 'KorEindBon', iban: 'NL20INGB0001234567', statement: false });
    await schemes([{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }]);
    const { draftSale, postSale } = salesKit(t, () => `k_${randomBytes(8).toString('hex')}`);
    await postSale(w.adminId, '2026-02-01', untaxedSale(1_990_000));
    await draftSale(w.adminId, '2026-03-10', taxedSale(50_000));
    const before = await typeReceipt(typed({ date: '2026-03-05' }));
    const after = await typeReceipt(typed({ date: '2026-03-20' }));
    expect(after.dossier.receipt.deductible).toBe(false);

    const [admin] = await db()
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, w.adminId));
    const ended = await call('POST', `/administrations/${w.adminId}/kor-end`, {
      expectedVersion: admin?.version,
      crossingDay: '2026-03-10',
    });
    expect(ended.statusCode, ended.body).toBe(200);
    expect(ended.json().redraftedDrafts).toBe(1);

    // From the crossing day on its VAT is deducted, as typing it now would decide.
    const standard = await now(after.dossier.id);
    expect(standard.draft?.id).not.toBe(after.proposal.id);
    expect(cost(standard.draft?.lines)).toMatchObject({ debit: 4000, vatCode: 'nl_high' });
    expect(standard.draft?.vatSetUnder).toEqual({ scheme: 'standard', day: '2026-03-20' });
    expect(standard.dossier?.receipt).toMatchObject({ deductible: true });
    // The day before stays a KOR day: that receipt keeps its full amount.
    const kor = await now(before.dossier.id);
    expect(kor.draft?.id).toBe(before.proposal.id);
    expect(cost(kor.draft?.lines)).toMatchObject({ debit: 4840, vatCode: 'none' });
  });
});
