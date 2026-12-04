/**
 * How a receipt was paid, asked only when the bank really didn't pay it: a money-out line of its amount in its days that
 * could pay it is pointed to instead (an invoice's past its due day); a day counts only when the statements of each
 * account open on it cover it without a gap; *Later* waits past what the statements cover and the question comes back
 * after the next one, or on its day once every account closed; an answer is read again under the write lock; own money
 * follows the business's form; an unedited own-money draft goes when its account closes; the cash box's role waits for
 * this release's own marker and reuses `Kas` only as the chart editor would; fuel of a closed month keeps its VAT; and a
 * chart change a receipt makes is recorded like any other. Needs Postgres: statements, bank lines, open items, put-offs
 * and drafts are rows the question and its answers read together.
 */
import { newId, type VatCode } from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NewerAutomationsGate } from '../../automations/release-gate';
import {
  financeAccounts,
  financeAdminChanges,
  financeBankStatements,
  financeDossiers,
  financeEntries,
  financeItemWaits,
  financeLines,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { openItems } from '../booking/facts';
import { startFinance } from '../start';
import { askFor, receiptsWorld, typed } from './receipts-world';

const t = useTestServer({ seed: true, app: true });
const {
  w,
  call,
  setup,
  typeReceipt,
  approve,
  seedBankLine,
  statement,
  accountByCode,
  askOf,
  answer,
  book,
  bookedLines,
} = receiptsWorld(t);
const db = () => t.services.db;
let stop: () => void = () => {};

/** Runs `fn` on a box whose release gate says this release's schema isn't known yet. */
async function beforeReceiptsRelease<R>(fn: () => Promise<R>): Promise<R> {
  const real = t.services.newerAutomations;
  const gated = new Proxy(real, {
    get(target, prop) {
      if (prop === 'financeReceiptsReady') return async () => false;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  (t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = gated;
  try {
    return await fn();
  } finally {
    (t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = real;
  }
}

/** A purchase invoice due on `dueDate`: booked from a receipt's form, then the dossier reads as the invoice it is. */
async function purchaseInvoice(over: Parameters<typeof book>[0], dueDate: string) {
  const id = await book(over);
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  await db()
    .update(financeDossiers)
    .set({ kind: 'purchase_invoice', fields: { ...(row?.fields as object), dueDate } as never })
    .where(eq(financeDossiers.id, id));
  return id;
}

/** Posts an entry straight into the journal (one transaction: an entry is checked for its lines when it commits). */
async function postEntry(
  day: string,
  lines: { code: string; debit: number; credit: number; vatCode?: VatCode }[],
) {
  const entryId = newId('financeEntry');
  const accounts = await Promise.all(lines.map((l) => accountByCode(l.code)));
  const [last] = await db()
    .select({ number: financeEntries.number })
    .from(financeEntries)
    .where(eq(financeEntries.adminId, w.adminId))
    .orderBy(desc(financeEntries.number))
    .limit(1);
  await db().transaction(async (tx) => {
    await tx.insert(financeEntries).values({
      id: entryId,
      burrowId: TEST_BURROW_ID,
      adminId: w.adminId,
      number: (last?.number ?? 0) + 1,
      entryDate: day,
      kind: 'memorial',
      description: 'Test',
      lineCount: lines.length,
      at: new Date(),
    });
    await tx.insert(financeLines).values(
      lines.map((l, i) => ({
        id: newId('financeLine'),
        burrowId: TEST_BURROW_ID,
        entryId,
        adminId: w.adminId,
        lineNo: i + 1,
        accountId: accounts[i]?.id ?? '',
        debit: l.debit,
        credit: l.credit,
        description: 'Test',
        vatCode: l.vatCode ?? null,
      })),
    );
  });
}

async function upsertAccount(code: string, change: Record<string, unknown>) {
  const account = await accountByCode(code);
  const admin = await call('GET', `/administrations/${w.adminId}`);
  return call('PUT', `/administrations/${w.adminId}/accounts`, {
    expectedVersion: admin.json().administration.version,
    accounts: [{ code, name: account?.name ?? 'Kas', type: account?.type ?? 'asset', ...change }],
  });
}

beforeAll(async () => {
  await setup({ name: 'PaidCo' });
  stop = startFinance(t.services);
});

afterAll(() => stop());

describe('asking only when the bank didn’t pay', () => {
  it('asks how a receipt in pounds was paid in the euros it was booked at, and settles those', async () => {
    const out = await typeReceipt(
      typed({
        shop: 'Shop Example Ltd',
        date: '2026-02-16',
        total: 5000,
        currency: 'GBP',
        abroad: true,
        vat: { kind: 'none' },
      }),
    );
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, out.dossier.id));
    const ready = await call('POST', `/dossiers/${out.dossier.id}/act`, {
      action: 'ready',
      expectedVersion: row?.version,
      fxRate: '1.17',
    });
    expect(ready.statusCode, ready.body).toBe(200);
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, out.dossier.id), eq(financeProposals.status, 'draft')));
    await approve({ id: draft?.id ?? '', version: draft?.version ?? 0 });

    // £50.00 at 1.17: €58.50 open in the books, paid privately.
    expect(await askOf(out.dossier.id)).toMatchObject({ open: 5850, currency: 'EUR' });
    const paid = await answer(out.dossier.id, { answer: 'own_money' });
    expect(paid.statusCode, paid.body).toBe(200);
    const payment = paid.json().proposal;
    expect(payment.lines.find((l: { itemRef: string | null }) => l.itemRef)?.debit).toBe(5850);
    await approve(payment);
    expect(await askOf(out.dossier.id)).toBeUndefined();
    const [left] = await openItems(db(), [w.adminId], {
      side: 'payable',
      itemRefs: [payment.lines.find((l: { itemRef: string | null }) => l.itemRef)?.itemRef],
    });
    expect(left).toBeUndefined();
  });

  it('points to a money-out line of its amount in its days instead of asking', async () => {
    const paid = await book({ shop: 'Papier Voorbeeld', date: '2026-02-10', total: 1452 });
    const lineId = await seedBankLine(-1452, '2026-02-12');
    const ask = await askOf(paid);
    expect(ask?.paidBy).toMatchObject({ id: lineId, amount: -1452, bookingDate: '2026-02-12' });
    const res = await answer(paid, { answer: 'own_money' });
    expect(res.statusCode).toBe(409);

    // A line after the receipt's days is another payment.
    const notPaid = await book({ shop: 'Inkt Voorbeeld', date: '2026-02-03', total: 1331 });
    await seedBankLine(-1331, '2026-02-20');
    expect((await askOf(notPaid))?.paidBy).toBeNull();
  });

  it('points only to a line that could pay it now', async () => {
    const receipt = await book({ shop: 'Kaart Voorbeeld', date: '2026-02-16', total: 1573 });
    const lineId = await seedBankLine(-1573, '2026-02-17');
    // The line has a question of its own open: neither picker offers it, so the row doesn't point to it either.
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        adminId: w.adminId,
        dossierId: null,
        reason: 'paid_by_other',
        status: 'open',
        bankLineId: lineId,
        createdAt: new Date(),
      });
    expect((await askOf(receipt))?.paidBy).toBeNull();
    const res = await answer(receipt, { answer: 'own_money' });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('points a purchase invoice to a payment made after its due day', async () => {
    const invoice = await purchaseInvoice(
      { shop: 'Leverancier Voorbeeld', date: '2026-02-02', total: 2904 },
      '2026-02-09',
    );
    const lineId = await seedBankLine(-2904, '2026-03-20');
    const ask = await askOf(invoice);
    expect(ask).toMatchObject({ documentKind: 'purchase_invoice', paidBy: { id: lineId } });
    const res = await answer(invoice, { answer: 'own_money' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details).toMatchObject({ reason: 'paid_by_line' });
  });

  it('counts only days the statements cover without a gap', async () => {
    await statement('2026-05-01', '2026-05-10');
    await statement('2026-05-20', '2026-05-31');
    const covered = await book({ shop: 'Lamp Voorbeeld', date: '2026-05-05', total: 605 });
    const inGap = await book({ shop: 'Stoel Voorbeeld', date: '2026-05-08', total: 2420 });
    expect(await askOf(covered)).toBeTruthy();
    // Its last day to be paid (the 11th) is in the gap: the statement that may show the payment isn't in yet.
    expect(await askOf(inGap)).toBeUndefined();
    await statement('2026-05-11', '2026-05-19');
    expect(await askOf(inGap)).toBeTruthy();
  });

  it('puts the question off past what the statements cover, and asks again after the next one', async () => {
    await statement('2026-06-01', '2026-06-30');
    const putOff = await book({ shop: 'Plant Voorbeeld', date: '2026-06-03', total: 847 });
    const res = await answer(putOff, { answer: 'later' });
    expect(res.statusCode, res.body).toBe(200);
    const [wait] = await db().select().from(financeItemWaits).where(eq(financeItemWaits.adminId, w.adminId));
    // A card paid monthly: the end of the month after, plus three days, and past what June's statement covers.
    expect(wait?.until).toBe('2026-08-03');
    expect(await askOf(putOff)).toBeUndefined();
    await statement('2026-07-01', '2026-07-31');
    expect(await askOf(putOff)).toBeUndefined();
    await statement('2026-08-01', '2026-08-31');
    const again = await askOf(putOff);
    expect(again).toMatchObject({ putOff: true });

    // Booked by an answer: its put-off row goes.
    const own = await answer(putOff, { answer: 'own_money' });
    await approve(own.json().proposal);
    const left = await db()
      .select()
      .from(financeItemWaits)
      .where(
        and(eq(financeItemWaits.adminId, w.adminId), eq(financeItemWaits.itemRef, again?.itemRef ?? '')),
      );
    expect(left).toHaveLength(0);
  });

  it('refuses another tab’s answer once the question was put off', async () => {
    const receipt = await book({ shop: 'Klok Voorbeeld', date: '2026-02-14', total: 2299 });
    const ask = await askOf(receipt);
    expect((await answer(receipt, { answer: 'later' })).statusCode).toBe(200);
    const stale = await call('POST', '/items/answer', {
      administrationId: w.adminId,
      dossierId: receipt,
      itemRef: ask?.itemRef,
      open: ask?.open,
      answer: 'cash',
    });
    expect(stale.statusCode).toBe(409);
    expect(await accountByCode('1000')).toMatchObject({ role: null });
  });
});

describe('the cash box', () => {
  it('waits for this release’s own marker before giving the role', async () => {
    const receipt = await book({ shop: 'Bloem Voorbeeld', date: '2026-02-16', total: 1089 });
    await beforeReceiptsRelease(async () => {
      const res = await answer(receipt, { answer: 'cash' });
      expect(res.statusCode).toBe(501);
      expect(res.json().error.details).toMatchObject({ code: 'not_built' });
      const saved = await upsertAccount('1000', { role: 'cash' });
      expect(saved.statusCode).toBe(501);
      expect(saved.json().error.details).toMatchObject({ reason: 'roles_not_ready', role: 'cash' });
    });
    expect((await accountByCode('1000'))?.role).toBeNull();

    const res = await answer(receipt, { answer: 'cash' });
    expect(res.statusCode, res.body).toBe(200);
    const [change] = await db()
      .select()
      .from(financeAdminChanges)
      .where(eq(financeAdminChanges.adminId, w.adminId))
      .orderBy(financeAdminChanges.version);
    const history = await db()
      .select()
      .from(financeAdminChanges)
      .where(eq(financeAdminChanges.adminId, w.adminId));
    expect(change).toBeTruthy();
    expect(history.some((h) => JSON.stringify(h.changed).includes('accounts.1000'))).toBe(true);
  });

  it('refuses when the cash box isn’t open on the payment’s day', async () => {
    const pending = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.adminId, w.adminId), eq(financeProposals.status, 'draft')));
    const closed = await upsertAccount('1000', { role: 'cash', activeUntil: '2026-01-31' });
    expect(closed.statusCode, closed.body).toBe(200);
    // The pending cash draft no longer fits the chart: it went.
    expect(closed.json().freedAnswerDrafts).toBeGreaterThanOrEqual(1);
    const still = await db()
      .select()
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.adminId, w.adminId),
          eq(financeProposals.status, 'draft'),
          eq(
            financeProposals.id,
            pending.find((p) => p.origin?.kind === 'item_answer' && p.origin.answer === 'cash')?.id ?? '',
          ),
        ),
      );
    expect(still).toHaveLength(0);

    const receipt = await book({ shop: 'Vaas Voorbeeld', date: '2026-02-18', total: 1694 });
    const res = await answer(receipt, { answer: 'cash' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details).toMatchObject({ reason: 'cash_box_closed', missing: ['role:cash'] });
    const cashAccounts = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.role, 'cash')));
    expect(cashAccounts).toHaveLength(1);
  });

  it('records an account a receipt adds as a chart change', async () => {
    await db()
      .update(financeAccounts)
      .set({ name: 'Diverse kosten' })
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.code, '4410')));
    const before = (await call('GET', `/administrations/${w.adminId}`)).json().administration.version;
    await typeReceipt(
      typed({
        shop: 'Eetcafe Voorbeeld',
        date: '2026-02-20',
        total: 6050,
        vat: { kind: 'amounts', parts: [{ rate: '9', vat: 500 }] },
        bought: 'food_drink',
        horeca: true,
      }),
    );
    const after = (await call('GET', `/administrations/${w.adminId}`)).json().administration.version;
    expect(after).toBe(before + 1);
    const [added] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.name, 'Representatiekosten')));
    const history = await db()
      .select()
      .from(financeAdminChanges)
      .where(eq(financeAdminChanges.adminId, w.adminId));
    expect(history.some((h) => h.version === after && `accounts.${added?.code}` in h.changed)).toBe(true);
  });
});

describe('own money by the business’s form', () => {
  it('drafts an eenmanszaak’s own money against its private deposits', async () => {
    await setup({ name: 'EenCo', formKind: 'eenmanszaak', iban: 'NL20INGB0001234567' });
    // The eenmanszaak release brings the role; until then it is stubbed on an account of its own.
    await db()
      .insert(financeAccounts)
      .values({
        id: newId('financeAccount'),
        burrowId: TEST_BURROW_ID,
        adminId: w.adminId,
        code: '0610',
        name: 'Privéstortingen',
        type: 'equity',
        rgsCode: null,
        defaultVatCode: null,
        role: 'private_deposits',
        activeFrom: null,
        activeUntil: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const receipt = await book({ shop: 'Gereedschap Voorbeeld', date: '2026-03-02', total: 2904 });
    const ask = await askOf(receipt);
    expect(ask?.ownMoney).toMatchObject({ role: 'private_deposits' });
    const res = await answer(receipt, { answer: 'own_money' });
    expect(res.statusCode, res.body).toBe(200);
    const deposits = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.role, 'private_deposits')));
    expect(deposits.map((d) => d.code)).toEqual(['0610']);
    expect(res.json().proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain('0610');
  });

  it('asks the form first while it isn’t confirmed, and sends “other” to the accountant', async () => {
    await setup({ name: 'OnbekendCo', formKind: null, iban: 'NL39RABO0300065264' });
    const unconfirmed = await book({ shop: 'Kabel Voorbeeld', date: '2026-03-03', total: 363 });
    expect((await askOf(unconfirmed))?.ownMoneyBlocked).toBe('form_unconfirmed');
    expect((await answer(unconfirmed, { answer: 'own_money' })).statusCode).toBe(409);

    await setup({ name: 'AndersCo', formKind: 'other', iban: 'NL02ABNA0123456789' });
    const other = await book({ shop: 'Stekker Voorbeeld', date: '2026-03-04', total: 242 });
    expect((await askOf(other))?.ownMoneyBlocked).toBe('form_other');
    expect((await answer(other, { answer: 'own_money' })).statusCode).toBe(409);
  });

  it('lets an unedited own-money draft go when its account closes, and asks again', async () => {
    await setup({ name: 'SluitCo', iban: 'NL44RABO0123456788' });
    const receipt = await book({ shop: 'Map Voorbeeld', date: '2026-03-09', total: 484 });
    const draft = (await answer(receipt, { answer: 'own_money' })).json().proposal;
    const closed = await upsertAccount('0700', { role: 'current_account', activeUntil: '2026-01-31' });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().freedAnswerDrafts).toBe(1);
    const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    expect(row?.status).toBe('superseded');
    expect(await askOf(receipt)).toMatchObject({ ownMoneyBlocked: 'no_account' });
  });
});

describe('each bank account’s own days', () => {
  it('counts a second account only from the day the owner says it opened', async () => {
    await setup({ name: 'TweeCo', iban: 'NL21TRIO0123456701' });
    await statement('2026-05-01', '2026-08-31');
    const opened = await upsertAccount('1110', {
      name: 'Spaarrekening',
      type: 'asset',
      activeFrom: '2026-09-01',
    });
    expect(opened.statusCode, opened.body).toBe(200);
    const savings = await call('PUT', `/administrations/${w.adminId}/bank-accounts`, {
      name: 'Savings',
      iban: 'NL02RABO0123456789',
      currency: 'EUR',
      accountCode: '1110',
    });
    expect(savings.statusCode, savings.body).toBe(200);
    // Opened in September: it has nothing to say about August.
    await statement('2026-09-01', '2026-09-30', savings.json().bankAccount.id, 'new');
    const august = await book({ shop: 'Tafel Voorbeeld', date: '2026-08-10', total: 1089 });
    expect(await askOf(august)).toBeTruthy();
  });

  it('holds the question for an account whose first statement proves no start: money before, or a card paid down to zero', async () => {
    await setup({ name: 'OudCo', iban: 'NL37TRIO0123456704' });
    await statement('2026-05-01', '2026-08-31');
    expect((await upsertAccount('1110', { name: 'Spaarrekening', type: 'asset' })).statusCode).toBe(200);
    const savings = await call('PUT', `/administrations/${w.adminId}/bank-accounts`, {
      name: 'Savings',
      iban: 'NL17RABO0123456790',
      currency: 'EUR',
      accountCode: '1110',
    });
    expect(savings.statusCode, savings.body).toBe(200);
    const savingsId = savings.json().bankAccount.id as string;
    // Its first statement opens with the balance it had: it may have paid August's receipt.
    const first = await statement('2026-09-01', '2026-09-30', savingsId);
    const august = await book({ shop: 'Tafel Voorbeeld', date: '2026-08-11', total: 1331 });
    expect(await askOf(august)).toBeUndefined();
    // A card paid down to zero before September: its first file opens at zero and its €100 adds up to its closing
    // balance, as a new account's would. Without a start the owner gave, it may still have paid August's receipt.
    await db()
      .update(financeBankStatements)
      .set({ openingBalance: 0, closingBalance: 10_000, linesInFile: 1, linesTotal: 10_000 })
      .where(eq(financeBankStatements.id, first));
    expect(await askOf(august)).toBeUndefined();
  });

  it('asks once every account closed with its statements, and *Later* pressed late puts it off from that day', async () => {
    await setup({ name: 'DichtCo', iban: 'NL91TRIO0123456702' });
    // Their last days (3 May) run past the last statement: only the account's closing says nothing more comes.
    const receipt = await book({ shop: 'Kast Voorbeeld', date: '2026-04-29', total: 2662 });
    const invoice = await purchaseInvoice(
      { shop: 'Leverancier Voorbeeld', date: '2026-04-03', total: 3388 },
      '2026-05-03',
    );
    expect(await askOf(receipt)).toBeUndefined();
    expect(await askOf(invoice)).toBeUndefined();
    await db()
      .update(financeAccounts)
      .set({ activeUntil: '2026-04-30' })
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.code, '1100')));
    expect(await askOf(receipt)).toBeTruthy();
    expect(await askOf(invoice)).toBeTruthy();
    // Pressed on 4 July, past the days the last statement gives (3 June, 14 May): counted from that day instead.
    const realClock = t.services.clock;
    t.services.clock = () => new Date('2026-07-04T10:00:00Z');
    try {
      for (const dossierId of [receipt, invoice]) {
        const res = await answer(dossierId, { answer: 'later' });
        expect(res.statusCode, res.body).toBe(200);
      }
    } finally {
      t.services.clock = realClock;
    }
    const waits = await db().select().from(financeItemWaits).where(eq(financeItemWaits.adminId, w.adminId));
    expect(waits.map((x) => x.until).sort()).toEqual(['2026-07-18', '2026-09-03']);
    // The rows go, and the day itself brings each back: no statement comes any more.
    expect(await askOf(receipt, '2026-07-04')).toBeUndefined();
    expect(await askOf(invoice, '2026-07-17')).toBeUndefined();
    expect(await askOf(invoice, '2026-07-18')).toMatchObject({ putOff: true });
    expect(await askOf(receipt, '2026-09-02')).toBeUndefined();
    expect(await askOf(receipt, '2026-09-03')).toMatchObject({ putOff: true });

    // To do counts the business's own day by the box's clock: half past midnight in Amsterdam on 3 September is still
    // 2 September in UTC.
    const todoAt = async (at: string) => {
      t.services.clock = () => new Date(at);
      try {
        const res = await call('GET', `/todo?administrationId=${w.adminId}&limit=100`);
        expect(res.statusCode, res.body).toBe(200);
        return askFor(res.json().items, receipt)?.itemAsk;
      } finally {
        t.services.clock = realClock;
      }
    };
    expect(await todoAt('2026-09-02T21:30:00Z')).toBeUndefined();
    expect(await todoAt('2026-09-02T22:30:00Z')).toMatchObject({ putOff: true });
  });
});

describe('the first cash box and closed months', () => {
  it('leaves a Kas a closed month shows as it is, as Settings does, and adds a Kas of its own', async () => {
    await setup({ name: 'KasCo', iban: 'NL62KNAB0123456703' });
    // Cash counted into Kas in January, then January closed.
    await postEntry('2026-01-15', [
      { code: '1000', debit: 5000, credit: 0 },
      { code: '1100', debit: 0, credit: 5000 },
    ]);
    const closed = await call('POST', `/administrations/${w.adminId}/periods/2026-01/close`);
    expect(closed.statusCode, closed.body).toBe(200);

    const settings = await upsertAccount('1000', { role: 'cash' });
    expect(settings.statusCode).toBe(409);
    expect(settings.json().error.details).toMatchObject({
      code: 'account_in_closed_month',
      accountCode: '1000',
    });

    const receipt = await book({ shop: 'Bloemist Voorbeeld', date: '2026-02-12', total: 1452 });
    const res = await answer(receipt, { answer: 'cash' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await accountByCode('1000'))?.role).toBeNull();
    const [added] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.role, 'cash')));
    expect(added?.code).not.toBe('1000');
  });

  it('leaves a Kas with VAT booked on it as it is, as Settings does', async () => {
    await setup({ name: 'BtwKasCo', iban: 'NL35KNAB0123456704' });
    await postEntry('2026-02-03', [
      { code: '1000', debit: 1210, credit: 0, vatCode: 'nl_high' },
      { code: '1100', debit: 0, credit: 1210 },
    ]);
    const settings = await upsertAccount('1000', { role: 'cash' });
    expect(settings.statusCode).toBe(409);
    expect(settings.json().error.details).toMatchObject({ reason: 'vat_role_in_use', accountCode: '1000' });
    const receipt = await book({ shop: 'Bakkerij Voorbeeld', date: '2026-02-12', total: 968 });
    expect((await answer(receipt, { answer: 'cash' })).statusCode).toBe(200);
    expect((await accountByCode('1000'))?.role).toBeNull();
  });

  it('keeps fuel’s VAT of a closed month as booked, and lists it for the accountant, when own money paid it', async () => {
    await setup({ name: 'BrandCo', iban: 'NL08KNAB0123456705' });
    const fuel = await book({
      shop: 'Tankstation Voorbeeld',
      date: '2026-02-10',
      total: 6050,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
      bought: 'fuel',
    });
    expect((await call('POST', `/administrations/${w.adminId}/periods/2026-02/close`)).statusCode).toBe(200);
    const entries = async () =>
      (await db().select().from(financeEntries).where(eq(financeEntries.adminId, w.adminId))).length;
    const before = await entries();
    const tap = await answer(fuel, { answer: 'own_money' });
    expect(tap.statusCode, tap.body).toBe(200);
    await approve(tap.json().proposal);
    // Only the payment is booked, in March: February's booking keeps its VAT.
    expect(await entries()).toBe(before + 1);
    expect((await bookedLines(fuel)).some((l) => l.vatCode === 'nl_high')).toBe(true);
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, fuel));
    expect(row?.receipt?.checks).toContain('vat_kept_own_money');
  });
});
