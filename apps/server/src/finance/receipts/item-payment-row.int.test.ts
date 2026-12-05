/**
 * One payment in one row: a booked invoice's or receipt's “how was it paid?” row and the bank line it points to.
 * - each line is pointed to by one item at most, the best fit first (a known name, then the closest day); a tie points
 *   to neither;
 * - the line waits under the item's row, with one press when it pairs for certain, and an older app keeps its own row;
 * - a nameless card payment counts by the shop and the day its words name;
 * - an invoice paid up to 14 days before its date (prepaid) is pointed to its payment.
 * Needs Postgres: the asks read statements, bank lines and open items together, and the press books through the commit
 * pipeline.
 */
import { randomBytes } from 'node:crypto';
import type { FinanceTodoItem } from '@whombat/core';
import { FINANCE_ONE_PAYMENT_ROW_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers } from '../../db/schema/index';
import { useTestServer } from '../../test/harness';
import { askFor, receiptsWorld } from './receipts-world';

const t = useTestServer({ seed: true, app: true });
const { call, setup, seedBankLine, todo, askOf, book } = receiptsWorld(t);
const db = () => t.services.db;
const MINOR = FINANCE_ONE_PAYMENT_ROW_MINOR;

/** A made-up card payment in the shape the bank writes it, without a name of its own. */
const cardWords = (shop: string, day: string) =>
  `${shop} ${day} 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345`;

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

const keys = (items: readonly FinanceTodoItem[]) => items.map((i) => i.key);

beforeAll(async () => {
  await setup();
});

describe('a payment under the invoice it pays', () => {
  it('waits under the invoice’s row with one press, and an older app keeps its own row', async () => {
    const invoice = await purchaseInvoice(
      { shop: 'Leverancier Voorbeeld', date: '2026-02-02', total: 2904 },
      '2026-02-16',
    );
    // A card payment: no name from the bank, the shop and the card's day in its words.
    const line = await seedBankLine(-2904, '2026-02-04', undefined, {
      counterpartyName: null,
      description: cardWords('LEVERANCIER VOORBEELD UTRECHT NLD', '03-02-2026'),
    });

    const list = await todo(MINOR);
    const row = askFor(list.items, invoice);
    expect(row).toMatchObject({ paymentsHere: 1, itemAsk: { paidBy: { id: line } } });
    expect(row?.pair).toMatchObject({
      bankLine: { id: line },
      dossier: { id: invoice },
      proposal: null,
      item: { itemRef: row?.itemAsk?.itemRef, side: 'payable', open: 2904 },
    });
    expect(keys(list.items)).not.toContain(`b:${line}`);

    const older = await todo(MINOR - 1);
    expect(keys(older.items)).toContain(`b:${line}`);
    const olderRow = askFor(older.items, invoice);
    expect(olderRow?.paymentsHere).toBeUndefined();
    expect(olderRow?.pair).toBeUndefined();

    // The one press books the payment against the invoice: both leave To do.
    const item = row?.pair?.item;
    if (!item) throw new Error('no item pair');
    const booked = await call('POST', `/bank/lines/${line}/book-pair`, {
      proposal: null,
      item,
      idempotencyKey: `ip${randomBytes(10).toString('hex')}`,
    });
    expect(booked.statusCode, booked.body).toBe(200);
    const after = await todo(MINOR);
    expect(askFor(after.items, invoice)).toBeUndefined();
    expect(keys(after.items)).not.toContain(`b:${line}`);
  });

  it('points an invoice to a payment up to 14 days before its date, not earlier', async () => {
    const invoice = await purchaseInvoice(
      { shop: 'Cursus Voorbeeld', date: '2026-03-20', total: 3630 },
      '2026-04-03',
    );
    await seedBankLine(-3630, '2026-03-01', undefined, { counterpartyName: 'Cursus Voorbeeld' });
    expect((await askOf(invoice))?.paidBy).toBeNull();
    const prepaid = await seedBankLine(-3630, '2026-03-10', undefined, {
      counterpartyName: 'Cursus Voorbeeld',
    });
    expect((await askOf(invoice))?.paidBy).toMatchObject({ id: prepaid });
  });
});

describe('one payment, one item', () => {
  it('points two equal receipts to neither when one payment fits both alike', async () => {
    const first = await book({ shop: 'Koffie Voorbeeld', date: '2026-03-03', total: 1815 });
    const second = await book({ shop: 'Koffie Voorbeeld', date: '2026-03-03', total: 1815 });
    const line = await seedBankLine(-1815, '2026-03-04', undefined, { counterpartyName: 'Koffie Voorbeeld' });

    const list = await todo(MINOR);
    expect(askFor(list.items, first)?.itemAsk?.paidBy).toBeNull();
    expect(askFor(list.items, second)?.itemAsk?.paidBy).toBeNull();
    // Nobody waits for it: it keeps a row of its own.
    expect(keys(list.items)).toContain(`b:${line}`);
  });

  it('gives a payment to the receipt of the closest day, and the other asks', async () => {
    const earlier = await book({ shop: 'Lunch Voorbeeld', date: '2026-04-06', total: 2299 });
    const sameDay = await book({ shop: 'Lunch Voorbeeld', date: '2026-04-08', total: 2299 });
    const line = await seedBankLine(-2299, '2026-04-08', undefined, { counterpartyName: 'Lunch Voorbeeld' });

    const list = await todo(MINOR);
    expect(askFor(list.items, sameDay)).toMatchObject({ paymentsHere: 1, itemAsk: { paidBy: { id: line } } });
    expect(askFor(list.items, earlier)?.itemAsk?.paidBy).toBeNull();
    expect(keys(list.items)).not.toContain(`b:${line}`);
  });
});
