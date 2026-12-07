/**
 * A supplier's invoices answered together, end to end: the booked invoices of one supplier in one business that ask how
 * they were paid and that no payment in the statements may pay become one group on To do (their rows and counts left
 * out while it shows them; an app below session minor 113 keeps the rows); one answer settles the ticked ones as each own
 * answer would and names one that changed meanwhile, which keeps its row; a single invoice, and one a payment may pay,
 * stay rows of their own. Needs Postgres: statements, bank lines, open items, put-offs and drafts are rows the question
 * and its answers read together.
 */
import { FINANCE_INVOICE_GROUPS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers, financeItemWaits, financeProposals } from '../../db/schema/index';
import { READ_IN_THREAD } from '../../test/finance-read';
import { useTestServer } from '../../test/harness';
import { startFinance } from '../start';
import { askFor, receiptsWorld } from './receipts-world';

const t = useTestServer({ seed: true, app: true });
const { w, call, setup, seedBankLine, todo, book } = receiptsWorld(t);
const db = () => t.services.db;
let stop: () => void = () => {};

const OLDER = FINANCE_INVOICE_GROUPS_MINOR - 1;

beforeAll(async () => {
  await setup({ name: 'InvoiceCo' });
  stop = startFinance(t.services, READ_IN_THREAD);
});

afterAll(() => stop());

/** A purchase invoice of `supplier` due a week after its day: booked from a receipt's form, then read as the invoice. */
async function invoice(supplier: string, date: string, total: number) {
  const id = await book({ shop: supplier, date, total });
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  const due = new Date(Date.parse(date) + 7 * 86_400_000).toISOString().slice(0, 10);
  await db()
    .update(financeDossiers)
    .set({ kind: 'purchase_invoice', fields: { ...(row?.fields as object), dueDate: due } as never })
    .where(eq(financeDossiers.id, id));
  return id;
}

/** The supplier's group as To do shows it now, by the supplier's name. */
async function groupOf(name: string) {
  return (await todo()).invoiceGroups?.find((g) => g.name === name);
}

/** What the yes sends for these invoices of a group, as To do showed them. */
function itemsOf(group: NonNullable<Awaited<ReturnType<typeof groupOf>>>) {
  return group.invoices.map((i) => ({
    administrationId: group.administrationId,
    dossierId: i.dossierId,
    itemRef: i.itemRef,
    open: i.open,
  }));
}

/** The item references the business's pending drafts pay. */
async function draftedItems(): Promise<Set<string>> {
  const drafts = await db()
    .select({ lines: financeProposals.lines })
    .from(financeProposals)
    .where(and(eq(financeProposals.adminId, w.adminId), eq(financeProposals.status, 'draft')));
  return new Set(drafts.flatMap((d) => d.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : []))));
}

describe('a supplier’s invoices', () => {
  it('stand as one group for the supplier, and one yes pays all three with own money', async () => {
    const a = await invoice('Hosting Voorbeeld', '2026-01-05', 3025);
    const b = await invoice('Hosting Voorbeeld', '2026-02-05', 3146);
    const c = await invoice('Hosting Voorbeeld', '2026-03-05', 3267);

    const now = await todo();
    const group = now.invoiceGroups?.find((g) => g.name === 'Hosting Voorbeeld');
    expect(group).toMatchObject({ administrationId: w.adminId, count: 3 });
    expect(group?.invoices.map((i) => i.dossierId)).toEqual([a, b, c]);
    for (const id of [a, b, c]) expect(askFor(now.items, id)).toBeUndefined();
    // An app from before the card keeps a row per invoice, and counts each.
    const older = await todo(OLDER);
    expect(older.invoiceGroups).toBeUndefined();
    for (const id of [a, b, c]) expect(askFor(older.items, id)).toBeDefined();
    expect(older.counts.choice - now.counts.choice).toBe(3);

    const res = await call('POST', '/items/answers', { answer: 'own_money', items: itemsOf(group as never) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ done: 3, drafted: 3, refused: [] });
    const paid = await draftedItems();
    for (const i of group?.invoices ?? []) expect(paid.has(i.itemRef)).toBe(true);
    const after = await todo();
    expect(after.invoiceGroups?.find((g) => g.name === 'Hosting Voorbeeld')).toBeUndefined();
    for (const id of [a, b, c]) expect(askFor(after.items, id)).toBeUndefined();
  });

  it('names one that changed meanwhile, which keeps its row, and puts the others off with Later', async () => {
    const a = await invoice('Licentie Voorbeeld', '2026-01-12', 4114);
    const b = await invoice('Licentie Voorbeeld', '2026-02-12', 4235);
    const c = await invoice('Licentie Voorbeeld', '2026-03-12', 4356);
    const group = await groupOf('Licentie Voorbeeld');
    expect(group?.count).toBe(3);
    // B's payment comes in after the card was shown: it may pay B now, so B is paired, not answered.
    const line = await seedBankLine(-4235, '2026-02-20', undefined, {
      counterpartyName: 'Licentie Voorbeeld',
    });

    const res = await call('POST', '/items/answers', { answer: 'later', items: itemsOf(group as never) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      done: 2,
      drafted: 0,
      refused: [{ dossierId: b, reason: 'paid_by_line' }],
    });
    const waits = await db().select().from(financeItemWaits).where(eq(financeItemWaits.adminId, w.adminId));
    const put = new Set(waits.map((x) => x.itemRef));
    const refOf = (id: string) => group?.invoices.find((i) => i.dossierId === id)?.itemRef ?? '';
    expect(put.has(refOf(a)) && put.has(refOf(c))).toBe(true);
    expect(put.has(refOf(b))).toBe(false);
    // B keeps its own row, pointing to its payment.
    const after = await todo();
    expect(askFor(after.items, b)?.itemAsk?.paidBy?.id).toBe(line);
    expect(askFor(after.items, a)).toBeUndefined();
  });

  it('keeps a single invoice, and one a payment may pay, as rows of their own', async () => {
    const single = await invoice('Eenmalig Voorbeeld', '2026-01-20', 5082);
    const x = await invoice('Telefoon Voorbeeld', '2026-01-25', 5203);
    const y = await invoice('Telefoon Voorbeeld', '2026-02-25', 5324);
    const z = await invoice('Telefoon Voorbeeld', '2026-03-25', 5445);
    const line = await seedBankLine(-5324, '2026-03-01', undefined, {
      counterpartyName: 'Telefoon Voorbeeld',
    });

    const now = await todo();
    const all = (now.invoiceGroups ?? []).flatMap((g) => g.invoices.map((i) => i.dossierId));
    expect(all).not.toContain(single);
    expect(askFor(now.items, single)?.itemAsk?.paidBy).toBeNull();
    const group = now.invoiceGroups?.find((g) => g.name === 'Telefoon Voorbeeld');
    expect(group?.invoices.map((i) => i.dossierId)).toEqual([x, z]);
    expect(askFor(now.items, y)?.itemAsk?.paidBy?.id).toBe(line);
  });
});
