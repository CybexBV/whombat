/**
 * Receipts answered together, end to end: the receipts that ask how they were paid become one group per business on
 * To do (their rows and counts left out while it shows them; an app below session minor 108 keeps the rows); one
 * answer settles the ticked ones as each own answer would and names one that refuses; *Business card* waits for the
 * card payment and points to it once it comes, never to a transfer of the same amount; a receipt's form that says how it was paid asks straight away with that
 * answer (own money, also before any statement) or waits for the card. Needs Postgres: statements, bank lines, open
 * items, put-offs and drafts are rows the question and its answers read together.
 */
import { FINANCE_DOCUMENT_GUESSES_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeItemWaits, financeProposals } from '../../db/schema/index';
import { TEST_BURROW_ID } from '../../seed/test-world';
import { READ_IN_THREAD } from '../../test/finance-read';
import { useTestServer } from '../../test/harness';
import { startFinance } from '../start';
import { financeTodo } from '../todo';
import { askFor, receiptsWorld } from './receipts-world';

const t = useTestServer({ seed: true, app: true });
const { w, call, setup, seedBankLine, todo, askOf, answer, book } = receiptsWorld(t);
const db = () => t.services.db;
let stop: () => void = () => {};

const OLDER = FINANCE_DOCUMENT_GUESSES_MINOR - 1;

beforeAll(async () => {
  await setup({ name: 'GroupCo' });
  stop = startFinance(t.services, READ_IN_THREAD);
});

afterAll(() => stop());

/** The items' facts the group's answer sends for these receipts, as To do showed them. */
async function shown(dossierIds: readonly string[]) {
  const list = await todo();
  const group = list.receiptGroups?.find((g) => g.administrationId === w.adminId);
  return dossierIds.map((id) => {
    const ask = group?.receipts.find((r) => r.dossierId === id);
    if (!ask) throw new Error(`not in the group: ${id}`);
    return { administrationId: w.adminId, dossierId: id, itemRef: ask.itemRef, open: ask.open };
  });
}

describe('the receipts’ group', () => {
  it('stands for the receipts that ask, answers the ticked ones at once and names one that refuses', async () => {
    const a = await book({ shop: 'Groep Voorbeeld A', date: '2026-03-02', total: 1210 });
    const b = await book({ shop: 'Groep Voorbeeld B', date: '2026-03-03', total: 2420 });
    const c = await book({ shop: 'Groep Voorbeeld C', date: '2026-03-04', total: 3630 });

    const now = await todo();
    const group = now.receiptGroups?.find((g) => g.administrationId === w.adminId);
    expect(group?.count).toBe(3);
    expect(group?.receipts.map((r) => r.dossierId)).toEqual([a, b, c]);
    for (const id of [a, b, c]) expect(askFor(now.items, id)).toBeUndefined();
    // An app from before the group keeps a row per receipt.
    const older = await todo(OLDER);
    expect(older.receiptGroups).toBeUndefined();
    for (const id of [a, b, c]) expect(askFor(older.items, id)).toBeDefined();
    expect(older.counts.choice - now.counts.choice).toBe(3);

    const items = await shown([a, b, c]);
    // C was shown with another open amount: it refuses, and the others go on.
    const res = await call('POST', '/items/answers', {
      answer: 'cash',
      items: [items[0], items[1], { ...items[2], open: 1 }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ done: 2, drafted: 2, refused: [{ dossierId: c, code: 'stale' }] });
    const drafts = await db()
      .select({ lines: financeProposals.lines })
      .from(financeProposals)
      .where(and(eq(financeProposals.adminId, w.adminId), eq(financeProposals.status, 'draft')));
    const paid = new Set(drafts.flatMap((d) => d.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : []))));
    expect(paid.has(items[0]?.itemRef ?? '')).toBe(true);
    expect(paid.has(items[1]?.itemRef ?? '')).toBe(true);
    // One receipt left asking is a row again, not a group.
    const after = await todo();
    expect(after.receiptGroups).toBeUndefined();
    expect(askFor(after.items, c)).toBeDefined();
  });

  it('beside the filter to a VAT period, where no card shows, counts each receipt as every other item', async () => {
    await book({ shop: 'Periode Voorbeeld A', date: '2026-02-02', total: 1815 });
    await book({ shop: 'Periode Voorbeeld B', date: '2026-02-03', total: 2025 });
    const all = await todo();
    const group = all.receiptGroups?.find((g) => g.administrationId === w.adminId);
    expect(group?.count).toBeGreaterThanOrEqual(2);
    const q1 = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: w.adminId, limit: 100, period: '2026-Q1' },
      undefined,
      true,
    );
    // No card there: its receipts are counted, not left out for a card the list doesn't carry.
    expect(q1.receiptGroups).toBeUndefined();
    expect(q1.counts.choice - all.counts.choice).toBe(group?.count);
  });
});

describe('Business card', () => {
  it('waits for the card payment and points to it once it comes in, not to a transfer of its amount', async () => {
    const id = await book({ shop: 'Kaart Voorbeeld', date: '2026-03-10', total: 5445 });
    // A payment of its amount weeks later isn't in a receipt's own days: the receipt asks.
    const transfer = await seedBankLine(-5445, '2026-03-30', undefined, { description: 'Factuur 2026-118' });
    expect((await askOf(id))?.paidBy).toBeNull();

    const res = await answer(id, { answer: 'card' });
    expect(res.statusCode, res.body).toBe(200);
    const [wait] = await db()
      .select({ paidBy: financeItemWaits.paidBy })
      .from(financeItemWaits)
      .where(eq(financeItemWaits.adminId, w.adminId));
    expect(wait?.paidBy).toBe('card');
    // The wait's later days take only what shows it is the card payment: the transfer isn't it.
    expect((await askOf(id))?.paidBy ?? null).toBeNull();
    const card = await seedBankLine(-5445, '2026-03-31', undefined, {
      counterpartyName: null,
      description:
        'KANTOORHANDEL ZUID AMSTERDAM NLD 30-03-2026 10:42 TERMINALID: 10020030 CARD NO: 1234XXXXXXXX5678 TRANSACTION NO.: 778899',
    });
    // Now the card payment it waits for is that line: the row points to it instead of asking.
    expect((await askOf(id))?.paidBy).toMatchObject({ id: card, amount: -5445 });
    expect((await askOf(id))?.paidBy?.id).not.toBe(transfer);
  });

  it('waits from the receipt’s form, and *My own money* there asks straight away with that answer', async () => {
    const card = await book({ shop: 'Pas Voorbeeld', date: '2026-03-12', total: 6655, paidWith: 'card' });
    expect(await askOf(card)).toBeUndefined();
    const lineId = await seedBankLine(-6655, '2026-04-02', undefined, {
      counterpartyName: null,
      description:
        'KASSA NOORD UTRECHT NLD 01-04-2026 16:05 TERMINALID: 10020031 KAARTNR: 1234XXXXXXXX5678 TRANSACTIENR: 778900',
    });
    expect((await askOf(card))?.paidBy).toMatchObject({ id: lineId });

    // A business without statements: the owner said the bank didn't pay it.
    await setup({ name: 'NoBankCo', statement: false, iban: 'NL85ABNA0417164311' });
    const own = await book({
      shop: 'Eigen Voorbeeld',
      date: '2026-03-14',
      total: 7865,
      paidWith: 'own_money',
    });
    expect(await askOf(own)).toMatchObject({ said: 'own_money', paidBy: null });
    expect(askFor((await todo(OLDER)).items, own)?.itemAsk).not.toHaveProperty('said');
  });
});
