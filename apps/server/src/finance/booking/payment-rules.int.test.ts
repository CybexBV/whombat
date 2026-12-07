/**
 * A party's payments grouped before the first answer, the owner's rules and the money-in answers, end to end through
 * the commit pipeline:
 * - To do groups a party's waiting payments (their rows leave the list, the group counts as one choice), omitted below
 *   session minor 107; one answer answers the group, naming what it couldn't, and remembers the rule when asked;
 * - a rule books new payments of its party by itself (its draft naming it), never one a document fits, one far larger
 *   than the owner answered (its own bookings never raise that), one from before it, one the owner took back, or one
 *   that waits for its invoice; *Undo* reverses it and the payment waits again, and the list of what rules booked
 *   reaches back to every booking *Undo* can still take back;
 *   a stopped rule books nothing; it books in matching's own step, so a payment is never marked looked at without it;
 *   what it booked is listed a page at a time and To do counts all of it;
 * - a payment to a supplier that sends invoices waits quietly for two weeks, then asks, and the missing invoices list
 *   names it;
 * - a payment put to *Decide later* where the owner keeps the books is a missing invoice, as one left for the accountant;
 * - *A customer paid* splits turnover and VAT at the rate the owner names (on suspense for *I don't know*), *A refund
 *   from a supplier* goes back on a cost without VAT and on the accountant's list; both only once the release gate
 *   allows them, and an older app never sees their origin, on a draft or on the accountant's list.
 * Needs Postgres: bank lines, drafts, entries, reversals and the write lock run against real rows and the pipeline.
 */
import { FINANCE_SAME_WAY_MAX } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { FINANCE_PAYMENT_RULES_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { NewerAutomationsGate } from '../../automations/release-gate';
import {
  financeAdministrations,
  financeBankLines,
  financeBankRules,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeCsv } from '../reports/csv';
import { readPackageMissingInvoices } from '../reports/missing-invoices-package';
import { financeMatchBankLines, matchStoredBankLines } from './bank-lines';
import { ruleBookings } from './payment-rules';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, apiCall } = kit;
const MINOR = FINANCE_PAYMENT_RULES_MINOR;
const KPN = { name: 'Voorbeeld Telecom B.V.', iban: 'NL02ABNA0123456789' };
const COST = '4210';

let ibans = 0;
/** A made-up Dutch IBAN with a valid check, new for each call. */
function nextIban(): string {
  const bban = `RULE${String(1_000 + ++ibans).padStart(10, '0')}`;
  const digits = [...`${bban}NL00`].map((c) => Number.parseInt(c, 36)).join('');
  return `NL${String(98 - Number(BigInt(digits) % 97n)).padStart(2, '0')}${bban}`;
}

async function business(name: string, over: Parameters<typeof kit.adminBody>[1] = {}) {
  const adminId = (await apiCall('finance.administrationsCreate', { body: kit.adminBody(name, over) }, MINOR))
    .administration.id as string;
  const bank = (
    await apiCall(
      'finance.bankAccountsUpsert',
      {
        params: { administrationId: adminId },
        body: { iban: nextIban(), name: 'Checking', currency: 'EUR', accountCode: '1100' },
      },
      MINOR,
    )
  ).bankAccount.id as string;
  const pay = (amount: number, bookingDate: string, party = KPN, description = 'Abonnement') =>
    kit.seedBankLine({
      adminId,
      bankAccountId: bank,
      amount,
      bookingDate,
      counterpartyName: party.name,
      counterpartyIban: party.iban,
      description,
    });
  return { adminId, pay };
}

/** Posts the draft the owner's answer made on a payment. */
async function post(bankLineId: string) {
  const draft = await proposalOf(bankLineId);
  if (!draft) throw new Error('no draft');
  await apiCall(
    'finance.proposalsApprove',
    {
      params: { proposalId: draft.id },
      body: { expectedVersion: draft.version, idempotencyKey: `post-${draft.id}` },
    },
    MINOR,
  );
}

type ListItem = { kind: string; bankLineId?: string | null; answer?: string | null };
/** The accountant's list over the payments' year, as an app at `minor` reads it. */
const accountantList = async (adminId: string, minor: number) =>
  (
    await apiCall(
      'finance.reportsAccountant',
      { query: { administrationId: adminId, from: '2026-01-01', to: '2026-12-31' } },
      minor,
    )
  ).items as ListItem[];

async function lineOf(id: string) {
  const [row] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, id));
  return row;
}

async function proposalOf(id: string) {
  const line = await lineOf(id);
  if (!line?.proposalId) return null;
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, line.proposalId));
  return row ?? null;
}

const match = (ids: string[]) =>
  matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: ids });

type TodoItem = { bankLine?: { id: string } | null; paymentHint?: Record<string, unknown> };
const rowOf = (items: TodoItem[], id: string) => items.find((i) => i.bankLine?.id === id);

/** Runs `fn` on a box whose release gate says the money-in answers aren't known to the release it would go back to. */
async function beforeMoneyIn<R>(fn: () => Promise<R>): Promise<R> {
  const real = t.services.newerAutomations;
  const gated = new Proxy(real, {
    get(target, prop) {
      if (prop === 'financeMoneyInReady') return async () => false;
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

beforeAll(async () => {
  await kit.init();
});

describe('payment groups', () => {
  it('groups a party’s waiting payments in To do, and one answer answers the ones kept', async () => {
    const { adminId, pay } = await business('Group Biz');
    const a = await pay(-4_200, '2026-01-04');
    const b = await pay(-4_100, '2026-02-04');
    const c = await pay(-4_000, '2026-03-04');
    const refund = await pay(1_000, '2026-03-10');
    const other = await pay(-900, '2026-03-11', { name: 'Voorbeeld Print', iban: nextIban() });

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.paymentGroups).toHaveLength(1);
    const [group] = todo.paymentGroups;
    expect(group).toMatchObject({
      waiting: 3,
      total: -12_300,
      from: '2026-01-04',
      to: '2026-03-04',
      direction: 'out',
    });
    expect(group.line.id).toBe(c);
    expect(group.lines.map((l: { id: string }) => l.id)).toEqual([a, b, c]);
    for (const id of [a, b, c]) expect(rowOf(todo.items, id)).toBeUndefined();
    for (const id of [refund, other]) expect(rowOf(todo.items, id)).toBeDefined();
    const older = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR - 1);
    expect(older).not.toHaveProperty('paymentGroups');
    expect(rowOf(older.items, a)).toBeDefined();
    // The group is one choice in the counts, its payments none.
    expect(todo.counts.choice).toBe(older.counts.choice - 2);

    // One answer for the group: the payment in the path, and those kept; one of another party is named, not answered.
    const done = await apiCall(
      'finance.bankAnswerGroup',
      {
        params: { bankLineId: c },
        body: {
          body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
          bankLineIds: [a, other],
          remember: true,
        },
      },
      MINOR,
    );
    expect(done.done).toBe(2);
    expect(done.refused).toEqual([{ bankLineId: other, code: 'changed', reason: 'group_changed' }]);
    expect(done.rule).toMatchObject({
      administrationId: adminId,
      direction: 'out',
      answer: { answer: 'receipt_lost', accountCode: COST },
      largest: 4_200,
      uses: 0,
      stoppedAt: null,
    });
    expect(done.rule.accountName).toBeTruthy();
    for (const id of [a, c]) expect((await proposalOf(id))?.origin).toMatchObject({ answer: 'receipt_lost' });
    expect((await lineOf(b))?.status).toBe('new');
    expect((await lineOf(other))?.status).toBe('new');

    // The one left out shows the party's last answer and the rule's, waiting as it came before the rule.
    const after = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(rowOf(after.items, b)?.paymentHint).toMatchObject({
      last: { answer: { answer: 'receipt_lost', accountCode: COST } },
      rule: { id: done.rule.id, waits: 'earlier' },
    });
    expect(
      rowOf((await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR - 1)).items, b),
    ).not.toHaveProperty('paymentHint');
  });

  it('answers none of them when an invoice came in meanwhile for the payment it is opened on', async () => {
    const { adminId, pay } = await business('Group Invoice Came Biz');
    const a = await pay(-1_000, '2026-02-06');
    const b = await pay(-1_100, '2026-03-06');
    const c = await pay(-2_420, '2026-04-06');
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.paymentGroups[0].line.id).toBe(c);

    // While the group is open, the newest payment's invoice comes in.
    await kit.seedDossier({
      adminId,
      issueDate: '2026-04-01',
      invoiceNumber: 'INV-TEL-04',
      net: 2_000,
      vat: 420,
      vatRate: '21',
      supplierName: KPN.name,
    });
    await expect(
      apiCall(
        'finance.bankAnswerGroup',
        {
          params: { bankLineId: c },
          body: {
            body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
            bankLineIds: [a, b, c],
          },
        },
        MINOR,
      ),
    ).rejects.toMatchObject({ extra: { details: { code: 'stale', reason: 'document_fits' } } });
    for (const id of [a, b, c]) {
      expect((await lineOf(id))?.status).toBe('new');
      expect(await proposalOf(id)).toBeNull();
    }
  });

  it('counts only the payments its answer reaches; one past the bound keeps its own row', async () => {
    const { adminId, pay } = await business('Bound Biz');
    const ids: string[] = [];
    for (let i = 0; i <= FINANCE_SAME_WAY_MAX; i++) ids.push(await pay(-100 - i, addDays('2026-01-01', i)));
    const [oldest, ...listed] = ids as [string, ...string[]];

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 100 } }, MINOR);
    const [group] = todo.paymentGroups;
    expect(group.lines.map((l: { id: string }) => l.id)).toEqual(listed);
    // The card's count, total and days are those of the payments it lists, which its one answer sends.
    expect(group).toMatchObject({
      waiting: FINANCE_SAME_WAY_MAX,
      total: listed.reduce((sum, _, i) => sum - 101 - i, 0),
      from: '2026-01-02',
    });
    expect(rowOf(todo.items, oldest)).toBeDefined();
    for (const id of listed.slice(0, 5)) expect(rowOf(todo.items, id)).toBeUndefined();
    // The group is one choice, the oldest a row of its own.
    const older = await apiCall(
      'finance.todo',
      { query: { administrationId: adminId, limit: 1 } },
      MINOR - 1,
    );
    expect(todo.counts.choice).toBe(older.counts.choice - FINANCE_SAME_WAY_MAX + 1);
  });
});

describe('the owner’s rules', () => {
  it('books new payments by themselves, leaves the ones that wait, and Undo puts one back', async () => {
    const { adminId, pay } = await business('Rule Biz');
    const first = await pay(-4_200, '2026-04-04');
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: first },
        body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    const rule = await apiCall(
      'finance.bankRuleAdd',
      { body: { bankLineId: first, answer: { answer: 'receipt_lost', accountCode: COST } } },
      MINOR,
    );
    expect(rule).toMatchObject({ largest: 4_200, answer: { answer: 'receipt_lost' } });

    const fits = await pay(-4_500, '2026-05-04');
    const large = await pay(-9_100, '2026-05-05');
    const fitted = await pay(-2_420, '2026-05-06');
    await kit.seedDossier({
      adminId,
      issueDate: '2026-05-01',
      invoiceNumber: 'INV-TEL-05',
      net: 2_000,
      vat: 420,
      vatRate: '21',
      supplierName: KPN.name,
    });
    const refund = await pay(4_200, '2026-05-07');
    await match([fits, large, fitted, refund]);

    expect((await lineOf(fits))?.status).toBe('booked');
    const booked = await proposalOf(fits);
    expect(booked).toMatchObject({ madeBy: 'rule', status: 'posted', origin: { rule: rule.id } });
    for (const id of [large, fitted, refund]) expect((await lineOf(id))?.status).toBe('new');
    const [stored] = await db().select().from(financeBankRules).where(eq(financeBankRules.id, rule.id));
    // What it booked doesn't raise how large a payment it may book: that stays the owner's own answer's.
    expect(stored).toMatchObject({ uses: 1, largest: 4_200 });
    expect(stored?.lastUsedAt).not.toBeNull();

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(rowOf(todo.items, large)?.paymentHint).toMatchObject({ rule: { waits: 'amount' } });
    expect(rowOf(todo.items, refund)?.paymentHint ?? {}).not.toHaveProperty('rule.id');
    expect(todo.ruleBooked).toMatchObject({ count: 1 });
    const list = await apiCall('finance.bankRuleBooked', { query: { administrationId: adminId } }, MINOR);
    expect(list.bookings).toHaveLength(1);
    expect(list.bookings[0]).toMatchObject({ ruleId: rule.id, undone: false, canUndo: true });
    expect(list.bookings[0].bankLine.id).toBe(fits);
    expect(list.nextCursor).toBeNull();

    // Undo: reversed, back in To do, and the rule leaves it to the owner from now on.
    const undone = await apiCall(
      'finance.bankRuleUndo',
      { params: { proposalId: booked?.id as string }, body: { idempotencyKey: kit.key() } },
      MINOR,
    );
    expect(undone.bankLine).toMatchObject({ id: fits, status: 'new' });
    await match([fits]);
    expect((await lineOf(fits))?.status).toBe('new');
    const again = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(again).not.toHaveProperty('ruleBooked');
    // Back beside the one too large, the two wait as one group; the Bank tab says why each waits.
    expect(again.paymentGroups.map((g: { lines: { id: string }[] }) => g.lines.map((l) => l.id))).toEqual([
      [fits, large],
    ]);
    const bank = await apiCall(
      'finance.bankLines',
      { query: { administrationId: adminId, status: 'new' } },
      MINOR,
    );
    const waitsOf = (id: string) =>
      bank.hints.find((h: { bankLineId: string }) => h.bankLineId === id)?.rule?.waits as string | undefined;
    expect([waitsOf(fits), waitsOf(large)]).toEqual(['earlier', 'amount']);
    const olderBank = await apiCall(
      'finance.bankLines',
      { query: { administrationId: adminId, status: 'new' } },
      MINOR - 1,
    );
    expect(olderBank).not.toHaveProperty('hints');
    const afterUndo = await apiCall(
      'finance.bankRuleBooked',
      { query: { administrationId: adminId } },
      MINOR,
    );
    expect(afterUndo.bookings[0]).toMatchObject({ undone: true, canUndo: false });

    // Stopped: new payments ask again; what it booked stays as it is.
    const stopped = await apiCall('finance.bankRuleStop', { params: { ruleId: rule.id } }, MINOR);
    expect(stopped.stoppedAt).not.toBeNull();
    const later = await pay(-4_000, '2026-06-04');
    await match([later]);
    expect((await lineOf(later))?.status).toBe('new');
    const rules = await apiCall('finance.bankRules', { query: { administrationId: adminId } }, MINOR);
    expect(rules.rules.map((r: { id: string; uses: number }) => [r.id, r.uses])).toEqual([[rule.id, 1]]);
  });

  it('never raises its own limit: each payment is held to what the owner answered', async () => {
    const { pay } = await business('Rule Limit Biz');
    const first = await pay(-5_000, '2026-04-20');
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: first },
        body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    const rule = await apiCall(
      'finance.bankRuleAdd',
      { body: { bankLineId: first, answer: { answer: 'receipt_lost', accountCode: COST } } },
      MINOR,
    );
    expect(rule.largest).toBe(5_000);
    // One import, each twice the one before: only the first is within twice what the owner answered.
    const lines = [
      await pay(-10_000, '2026-05-20'),
      await pay(-20_000, '2026-05-21'),
      await pay(-40_000, '2026-05-22'),
    ];
    await match(lines);
    expect(await Promise.all(lines.map(async (id) => (await lineOf(id))?.status))).toEqual([
      'booked',
      'new',
      'new',
    ]);
    // Nor across imports.
    const next = await pay(-15_000, '2026-06-20');
    await match([next]);
    expect((await lineOf(next))?.status).toBe('new');
    const [stored] = await db().select().from(financeBankRules).where(eq(financeBankRules.id, rule.id));
    expect(stored).toMatchObject({ uses: 1, largest: 5_000 });
  });

  it('keeps an earlier rule’s limit only for the same answer: another category starts from its own payment', async () => {
    const { pay } = await business('Rule Replace Biz');
    const answerAndKeep = async (line: string, accountCode: string) => {
      await apiCall(
        'finance.bankAnswer',
        { params: { bankLineId: line }, body: { answer: 'receipt_lost', accountCode, expectedDraft: null } },
        MINOR,
      );
      return apiCall(
        'finance.bankRuleAdd',
        { body: { bankLineId: line, answer: { answer: 'receipt_lost', accountCode } } },
        MINOR,
      );
    };
    expect(await answerAndKeep(await pay(-200_000, '2026-04-02'), COST)).toMatchObject({ largest: 200_000 });
    // A €40 payment given another category replaces the rule: its limit is that €40's, not the €2,000's.
    const other = await answerAndKeep(await pay(-4_000, '2026-04-09'), '4300');
    expect(other).toMatchObject({ largest: 4_000, answer: { accountCode: '4300' } });
    // The same answer again keeps the larger payment the owner answered with it.
    expect(await answerAndKeep(await pay(-3_000, '2026-04-16'), '4300')).toMatchObject({ largest: 4_000 });
    const large = await pay(-300_000, '2026-05-02');
    await match([large]);
    expect((await lineOf(large))?.status).toBe('new');
  });

  it('never books a payment while it waits for its invoice, and leaves it to the owner', async () => {
    const { adminId, pay } = await business('Rule Invoice Wait Biz');
    const print = { name: 'Voorbeeld Drukwerk B.V.', iban: nextIban() };
    const today = await kit.serverToday();
    const first = await pay(-3_000, addDays(today, -60), print);
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: first },
        body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    await apiCall(
      'finance.bankRuleAdd',
      { body: { bankLineId: first, answer: { answer: 'receipt_lost', accountCode: COST } } },
      MINOR,
    );
    // The supplier sends invoices: one of its purchase invoices is in the business.
    const party = await kit.seedParty(adminId, print.name);
    await kit.seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: addDays(today, -90),
      invoiceNumber: 'INV-DRUK-01',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
      supplierName: print.name,
    });
    // Paid two days ago: To do keeps it two weeks for its invoice, and so does the rule.
    const fresh = await pay(-3_100, addDays(today, -2), print);
    await match([fresh]);
    expect((await lineOf(fresh))?.status).toBe('new');
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.invoiceWaits.lines.map((l: { bankLine: { id: string } }) => l.bankLine.id)).toContain(fresh);
    // Its rule's answer comes first, and the rule leaves it to the owner.
    const bank = await apiCall(
      'finance.bankLines',
      { query: { administrationId: adminId, status: 'new' } },
      MINOR,
    );
    expect(bank.hints.find((h: { bankLineId: string }) => h.bankLineId === fresh)).toMatchObject({
      rule: { waits: 'earlier' },
      invoice: { name: print.name },
    });
  });

  it('books in the same step that matches the payment', async () => {
    const { pay } = await business('Rule Same Step Biz');
    const first = await pay(-3_000, '2026-04-12');
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: first },
        body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    const rule = await apiCall(
      'finance.bankRuleAdd',
      { body: { bankLineId: first, answer: { answer: 'receipt_lost', accountCode: COST } } },
      MINOR,
    );
    const next = await pay(-3_100, '2026-05-12');
    // Only matching's own commit: nothing after it is needed for the rule to book.
    const out = await t.commit(IDS.mara, financeMatchBankLines, { bankLineIds: [next] });
    expect(out).toMatchObject({ status: 'ok', result: { ruleBooked: [next] } });
    expect((await lineOf(next))?.status).toBe('booked');
    expect(await proposalOf(next)).toMatchObject({ madeBy: 'rule', origin: { rule: rule.id } });
  });

  it('lists what it booked a page at a time, and To do counts every booking', async () => {
    const { adminId, pay } = await business('Rule Pages Biz');
    const first = await pay(-2_000, '2026-04-14');
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: first },
        body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    await apiCall(
      'finance.bankRuleAdd',
      { body: { bankLineId: first, answer: { answer: 'receipt_lost', accountCode: COST } } },
      MINOR,
    );
    const lines = [
      await pay(-2_100, '2026-05-14'),
      await pay(-2_200, '2026-06-14'),
      await pay(-2_300, '2026-07-14'),
    ];
    await match(lines);
    for (const id of lines) expect((await lineOf(id))?.status).toBe('booked');

    const box = { today: '2026-12-06', timeZone: 'Europe/Amsterdam' };
    const query = { administrationId: adminId, since: '2026-01-01' };
    const one = await ruleBookings(db(), TEST_BURROW_ID, query, box, MINOR, 2);
    expect(one.bookings).toHaveLength(2);
    expect(one.nextCursor).not.toBeNull();
    const two = await ruleBookings(
      db(),
      TEST_BURROW_ID,
      { ...query, cursor: one.nextCursor as string },
      box,
      MINOR,
      2,
    );
    expect(two.nextCursor).toBeNull();
    const seen = [...one.bookings, ...two.bookings].map((b) => b.bankLine.id);
    expect(seen.sort()).toEqual([...lines].sort());
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.ruleBooked).toMatchObject({ count: 3 });
  });

  it('keeps every booking Undo can still take back in its list, however long ago, beside the recent count', async () => {
    const { adminId, pay } = await business('Rule Undo Reach Biz');
    const first = await pay(-2_000, '2026-04-15');
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: first },
        body: { answer: 'receipt_lost', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    await apiCall(
      'finance.bankRuleAdd',
      { body: { bankLineId: first, answer: { answer: 'receipt_lost', accountCode: COST } } },
      MINOR,
    );
    const lines = [
      await pay(-2_100, '2026-05-15'),
      await pay(-2_200, '2026-06-15'),
      await pay(-2_300, '2026-07-15'),
    ];
    await match(lines);
    // The first was booked 45 days ago; its month is still open, so Undo can still take it back.
    const old = await proposalOf(lines[0] as string);
    const longAgo = new Date(Date.now() - 45 * 86_400_000);
    await db()
      .update(financeProposals)
      .set({ updatedAt: longAgo })
      .where(eq(financeProposals.id, old?.id as string));

    // To do's line keeps its count of the last 30 days.
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.ruleBooked).toMatchObject({ count: 2 });
    // Its list, without a day, pages back through every booking, the old one with its Undo.
    const box = { today: await kit.serverToday(), timeZone: 'Europe/Amsterdam' };
    const one = await ruleBookings(db(), TEST_BURROW_ID, { administrationId: adminId }, box, MINOR, 2);
    expect(one.nextCursor).not.toBeNull();
    const two = await ruleBookings(
      db(),
      TEST_BURROW_ID,
      { administrationId: adminId, cursor: one.nextCursor as string },
      box,
      MINOR,
      2,
    );
    expect(two.nextCursor).toBeNull();
    expect(two.bookings.map((b) => b.bankLine.id)).toEqual([lines[0]]);
    expect(two.bookings[0]).toMatchObject({ undone: false, canUndo: true });
    const list = await apiCall('finance.bankRuleBooked', { query: { administrationId: adminId } }, MINOR);
    expect(list.bookings.map((b: { bankLine: { id: string } }) => b.bankLine.id)).toContain(lines[0]);
  });

  it('remembers only an answer the payment still has, and never one that puts the question off', async () => {
    const { pay } = await business('Rule Refusals Biz');
    const line = await pay(-1_500, '2026-04-10');
    await expect(
      apiCall(
        'finance.bankRuleAdd',
        { body: { bankLineId: line, answer: { answer: 'for_accountant' } } },
        MINOR,
      ),
    ).rejects.toMatchObject({ extra: { details: { reason: 'same_way_changed' } } });
    await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: line }, body: { answer: 'decide_later', expectedDraft: null } },
      MINOR,
    );
    await expect(
      apiCall(
        'finance.bankRuleAdd',
        { body: { bankLineId: line, answer: { answer: 'decide_later' } } },
        MINOR,
      ),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('payments to suppliers that send invoices', () => {
  it('wait quietly for two weeks, then ask, and the missing invoices list names them', async () => {
    const { adminId, pay } = await business('Invoice Wait Biz');
    const print = { name: 'Voorbeeld Print B.V.', iban: nextIban() };
    const party = await kit.seedParty(adminId, print.name);
    await kit.seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-02-01',
      invoiceNumber: 'INV-PRINT-02',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
      supplierName: print.name,
    });
    const today = await kit.serverToday();
    const fresh = await pay(-3_000, addDays(today, -3), print);
    const old = await pay(-5_000, addDays(today, -20), print);

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.invoiceWaits.waiting).toBe(1);
    expect(todo.invoiceWaits.lines[0]).toMatchObject({ name: print.name, asksOn: addDays(today, 11) });
    expect(todo.invoiceWaits.lines[0].bankLine.id).toBe(fresh);
    expect(rowOf(todo.items, fresh)).toBeUndefined();
    expect(rowOf(todo.items, old)?.paymentHint).toMatchObject({ invoice: { name: print.name } });

    const from = `${today.slice(0, 4)}-01-01`;
    const to = `${today.slice(0, 4)}-12-31`;
    const missing = await apiCall(
      'finance.missingInvoices',
      { query: { administrationId: adminId, from, to } },
      MINOR,
    );
    expect(
      missing.invoices.map((i: { bankLineId: string; state: string }) => [i.bankLineId, i.state]),
    ).toEqual([[old, 'waiting']]);
    // *There is no invoice*: a cost answer, and the list says so.
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: old },
        body: { answer: 'no_receipt_kind', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    const after = await apiCall(
      'finance.missingInvoices',
      { query: { administrationId: adminId, from, to } },
      MINOR,
    );
    expect(after.invoices).toMatchObject([{ bankLineId: old, state: 'no_invoice' }]);
    // The accountant's period package lists the same payment.
    const rows = await readPackageMissingInvoices(t.services.db, {
      administration: { id: adminId, burrowId: TEST_BURROW_ID },
      from,
      to,
      today,
    } as Parameters<typeof readPackageMissingInvoices>[1]);
    expect(rows).toMatchObject([
      { bankLineId: old, counterpartyName: print.name, amount: -5_000, daysWaiting: 20 },
    ]);
  });
});

describe('payments asking for their invoice', () => {
  it('stay rows of their own, each leading with the invoice, never a group led by an earlier cost answer', async () => {
    const { adminId, pay } = await business('Invoice Ask Rows Biz');
    const print = { name: 'Voorbeeld Printwerk B.V.', iban: nextIban() };
    const party = await kit.seedParty(adminId, print.name);
    await kit.seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-02-01',
      invoiceNumber: 'INV-PW-02',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
      supplierName: print.name,
    });
    const today = await kit.serverToday();
    // An earlier payment the owner answered as a cost: the party's last answer.
    const earlier = await pay(-2_000, addDays(today, -90), print);
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: earlier },
        body: { answer: 'no_receipt_kind', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    // Two payments past their two weeks' wait: each asks for its invoice.
    const one = await pay(-3_000, addDays(today, -20), print);
    const two = await pay(-3_100, addDays(today, -18), print);

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR);
    expect(todo.paymentGroups).toHaveLength(0);
    for (const id of [one, two])
      expect(rowOf(todo.items, id)?.paymentHint).toMatchObject({ invoice: { name: print.name } });
    // The counts are what the response carries: each a row and a choice of its own.
    const older = await apiCall('finance.todo', { query: { administrationId: adminId } }, MINOR - 1);
    expect(todo.counts.choice).toBe(older.counts.choice);
  });
});

describe('missing invoices where the owner keeps the books', () => {
  it('lists a payment put to *Decide later*, as it lists one left for the accountant', async () => {
    const { adminId, pay } = await business('Own Books Wait Biz', { officialFiler: 'whombat' });
    const print = { name: 'Voorbeeld Drukwerk B.V.', iban: nextIban() };
    const party = await kit.seedParty(adminId, print.name);
    await kit.seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-02-01',
      invoiceNumber: 'INV-DRUK-02',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
      supplierName: print.name,
    });
    const today = await kit.serverToday();
    const later = await pay(-4_000, addDays(today, -30), print);
    await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: later }, body: { answer: 'decide_later', expectedDraft: null } },
      MINOR,
    );
    const missing = await apiCall(
      'finance.missingInvoices',
      {
        query: {
          administrationId: adminId,
          from: addDays(today, -60),
          to: today,
        },
      },
      MINOR,
    );
    expect(missing.invoices).toMatchObject([{ bankLineId: later, state: 'for_accountant' }]);
  });
});

describe('money in', () => {
  it('splits a customer’s payment at the rate the owner names, and parks “I don’t know” for the accountant', async () => {
    const { adminId, pay } = await business('Money In Biz');
    const customer = { name: 'Voorbeeldklant B.V.', iban: nextIban() };
    const paid = await pay(12_100, '2026-03-02', customer, 'Factuur 2026-014');
    const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: paid } }, MINOR);
    expect(answers.choices.slice(0, 2).map((c: { answer: string }) => c.answer)).toEqual([
      'customer_paid',
      'supplier_refund',
    ]);
    const older = await apiCall('finance.bankAnswers', { params: { bankLineId: paid } }, MINOR - 1);
    expect(older.choices.map((c: { answer: string }) => c.answer)).not.toContain('customer_paid');

    const answered = await apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: paid }, body: { answer: 'customer_paid', vatRate: '21', expectedDraft: null } },
      MINOR,
    );
    expect(answered.proposal.problems).toEqual([]);
    const draft = await proposalOf(paid);
    expect(draft?.origin).toEqual({ kind: 'answer', answer: 'customer_paid', vatRate: '21' });
    expect(draft?.lines.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode])).toEqual([
      ['1100', 12_100, 0, 'none'],
      ['8000', 0, 10_000, 'nl_high'],
      ['1500', 0, 2_100, 'nl_high'],
    ]);
    // An app from before the answer reads the draft without its origin.
    const view = await apiCall(
      'finance.proposalsGet',
      { params: { proposalId: draft?.id as string } },
      MINOR - 1,
    );
    expect(view.proposal.origin).toBeNull();

    const unsure = await pay(5_000, '2026-03-03', customer);
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: unsure },
        body: { answer: 'customer_paid', vatRate: 'unknown', expectedDraft: null },
      },
      MINOR,
    );
    expect((await proposalOf(unsure))?.lines.map((l) => l.accountCode)).toEqual(['1100', '1990']);

    // Parked on suspense, it is on the accountant's list; an app from before the answer reads it without its name.
    await post(unsure);
    const parked = (items: ListItem[]) =>
      items.find((i) => i.kind === 'suspense_open' && i.bankLineId === unsure);
    expect(parked(await accountantList(adminId, MINOR))?.answer).toBe('customer_paid');
    const olderParked = parked(await accountantList(adminId, MINOR - 1));
    expect(olderParked).toBeDefined();
    expect(olderParked?.answer).toBeNull();
  });

  it('books a supplier’s refund back on a cost without VAT, lists it for the accountant, and waits for the release gate', async () => {
    const { adminId, pay } = await business('Refund Biz');
    const refund = await pay(2_500, '2026-03-05', KPN, 'Terugbetaling');
    await apiCall(
      'finance.bankAnswer',
      {
        params: { bankLineId: refund },
        body: { answer: 'supplier_refund', accountCode: COST, expectedDraft: null },
      },
      MINOR,
    );
    expect(
      (await proposalOf(refund))?.lines.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode]),
    ).toEqual([
      ['1100', 2_500, 0, 'none'],
      [COST, 0, 2_500, 'none'],
    ]);
    // Booked without VAT: the accountant's list asks to check its credit note's VAT, for an app that knows the answer.
    await post(refund);
    const listed = (items: ListItem[]) =>
      items.find((i) => i.kind === 'cost_answer' && i.bankLineId === refund);
    expect(listed(await accountantList(adminId, MINOR))).toMatchObject({ answer: 'supplier_refund' });
    expect(listed(await accountantList(adminId, MINOR - 1))).toBeUndefined();
    const [admin] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!admin) throw new Error('no business');
    const { csv } = await financeCsv(
      db(),
      admin,
      { report: 'accountant', from: '2026-01-01', to: '2026-12-31' },
      await kit.serverToday(),
    );
    expect(csv).toContain('refund from a supplier');

    const gated = await pay(3_000, '2026-03-06', KPN, 'Terugbetaling');
    await beforeMoneyIn(async () => {
      const answers = await apiCall('finance.bankAnswers', { params: { bankLineId: gated } }, MINOR);
      expect(answers.choices.map((c: { answer: string }) => c.answer)).not.toContain('supplier_refund');
      await expect(
        apiCall(
          'finance.bankAnswer',
          { params: { bankLineId: gated }, body: { answer: 'supplier_refund', expectedDraft: null } },
          MINOR,
        ),
      ).rejects.toMatchObject({ code: 'conflict' });
    });
    expect((await lineOf(gated))?.status).toBe('new');
  });
});
