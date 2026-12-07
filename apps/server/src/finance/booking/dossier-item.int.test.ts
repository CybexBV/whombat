/**
 * Where a booked invoice or receipt stands, as its page reads it (`finance.dossiersGet`'s `item`, minor 114):
 * - the question how it was paid, as To do asks it, with the statements' last day, which To do's row carries too;
 * - the payment the bank shows that may be it, with the one press To do offers;
 * - paid: the day the money went and how it was booked (a bank payment, own money); a payment waiting as a draft;
 * - an older app gets neither the `item` nor the statements' day.
 * Needs Postgres: the item, its question and its payment come from the books, the statements and the bank lines
 * together, and the answers book through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import type { FinanceDossierAnswer } from '@whombat/core';
import { api } from '@whombat/core';
import { FINANCE_DOCUMENT_STANDING_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { accounts as authAccounts, financeDossiers, principals } from '../../db/schema/index';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { askFor, receiptsWorld, typed } from '../receipts/receipts-world';

const t = useTestServer({ seed: true, app: true });
const { call, setup, seedBankLine, todo, approve, answer, book, typeReceipt } = receiptsWorld(t);
const db = () => t.services.db;
const MINOR = FINANCE_DOCUMENT_STANDING_MINOR;
const route = ROUTES.find((r) => r.endpoint.id === api.finance.dossiersGet.id);

/** The document's page as an app of `minor` reads it, checked against the contract. */
async function page(dossierId: string, minor = MINOR): Promise<FinanceDossierAnswer> {
  const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  const [account] = await db()
    .select()
    .from(authAccounts)
    .where(eq(authAccounts.id, person?.accountId ?? ''));
  if (!route || !account) throw new Error('seed');
  const { body } = await runApiHandler(
    t.services,
    route,
    route.endpoint.id,
    account,
    { params: { burrow: 'burrow-hq', dossierId } },
    minor,
  );
  const parsed = api.finance.dossiersGet.response.safeParse(body);
  expect(parsed.success, JSON.stringify(body)).toBe(true);
  return body as FinanceDossierAnswer;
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

/** A made-up card payment in the shape the bank writes it, without a name of its own. */
const cardWords = (shop: string, day: string) =>
  `${shop} ${day} 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345`;

beforeAll(async () => {
  await setup();
});

describe('a booked invoice whose payment isn’t in the statements', () => {
  it('asks how it was paid on its page as To do does, naming the statements’ last day', async () => {
    const invoice = await purchaseInvoice(
      { shop: 'Hosting Voorbeeld', date: '2026-02-02', total: 4150 },
      '2026-02-16',
    );
    const { item } = await page(invoice);
    expect(item).toMatchObject({
      side: 'payable',
      open: 4150,
      currency: 'EUR',
      paymentDrafted: false,
      paid: null,
      pair: null,
      ask: { dossierId: invoice, open: 4150, paidBy: null, statementsThrough: '2026-04-30' },
    });
    expect(item?.ask?.counterpartyName).toBe('Hosting Voorbeeld');

    // To do's row carries the same day; an older app reads neither.
    expect(askFor((await todo(MINOR)).items, invoice)?.itemAsk?.statementsThrough).toBe('2026-04-30');
    expect(askFor((await todo(MINOR - 1)).items, invoice)?.itemAsk).not.toHaveProperty('statementsThrough');
    expect(await page(invoice, MINOR - 1)).not.toHaveProperty('item');
  });

  it('waits for its payment drafted with own money, then says how and when it was paid', async () => {
    const invoice = await purchaseInvoice(
      { shop: 'Drukkerij Voorbeeld', date: '2026-02-10', total: 1210 },
      '2026-02-24',
    );
    const tap = await answer(invoice, { answer: 'own_money' });
    expect(tap.statusCode, tap.body).toBe(200);
    expect((await page(invoice)).item).toMatchObject({
      open: 0,
      paymentDrafted: true,
      paid: null,
      ask: null,
    });

    await approve(tap.json().proposal);
    expect((await page(invoice)).item).toMatchObject({
      open: 0,
      paymentDrafted: false,
      paid: { on: '2026-02-10', by: 'own_money' },
      ask: null,
    });
  });
});

describe('a booked invoice the bank shows a payment of', () => {
  it('names the card payment with the one press, then says it was paid on the card’s day', async () => {
    const invoice = await purchaseInvoice(
      { shop: 'Leverancier Voorbeeld', date: '2026-03-02', total: 12875 },
      '2026-03-16',
    );
    const line = await seedBankLine(-12875, '2026-03-04', undefined, {
      counterpartyName: null,
      description: cardWords('LEVERANCIER VOORBEELD UTRECHT NLD', '03-03-2026'),
    });
    const { item } = await page(invoice);
    expect(item?.ask?.paidBy).toMatchObject({ id: line });
    expect(item?.pair).toMatchObject({
      bankLine: { id: line },
      dossier: { id: invoice },
      proposal: null,
      item: { itemRef: item?.ask?.itemRef, side: 'payable', open: 12875 },
    });

    const pressed = item?.pair?.item;
    if (!pressed) throw new Error('no pair');
    const booked = await call('POST', `/bank/lines/${line}/book-pair`, {
      proposal: null,
      item: pressed,
      idempotencyKey: `si${randomBytes(10).toString('hex')}`,
    });
    expect(booked.statusCode, booked.body).toBe(200);
    expect((await page(invoice)).item).toMatchObject({
      open: 0,
      paid: { on: '2026-03-03', by: 'bank' },
      ask: null,
      pair: null,
    });
  });
});

describe('what has no item to speak of', () => {
  it('leaves `item` out for a receipt typed but not booked yet', async () => {
    const out = await typeReceipt(
      typed({ shop: 'Koffie Voorbeeld', total: 450, vat: { kind: 'rate', rate: '9' } }),
    );
    expect(out.dossier.status).not.toBe('booked');
    expect(await page(out.dossier.id)).not.toHaveProperty('item');
  });
});
