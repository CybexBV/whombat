/**
 * A party's waiting payments as one group, before the first answer (docs/architecture/finance.md, “Payment groups and
 * rules”):
 *
 * - To do groups the payments it lists as rows that may take an answer together: two or more of one party (its account,
 *   else its name, a card payment's shop) in one business, direction and currency, none a payment provider's or the tax
 *   office's, none a document or open invoice fits or a receipt waiting for its card payment may be paid by, none with a
 *   draft. A payment to a supplier that sends invoices is in
 *   no group: it waits quietly for its invoice for two weeks (`invoiceWaits`), then asks for it in a row of its own.
 * - One answer answers the group (`finance_bank_answer_group`): the payment in the path first, as answering it alone
 *   does (refused whole when something may be paired with it now: a document, an open invoice, a receipt waiting for
 *   its card payment), then each other one the owner kept ticked, re-read under the write lock and answered as alone,
 *   oldest first; each it couldn't answer is named with why. With “Also for new
 *   payments from {party}” the answer is remembered as the owner's rule (`payment-rules.ts`). Owner only: the assistant
 *   has no form of it.
 */
import {
  FINANCE_INVOICE_WAITS_MAX,
  FINANCE_PAYMENT_GROUPS_MAX,
  FINANCE_SAME_WAY_MAX,
  FinanceBankAnswerBody,
  FinanceBankLineId,
  type FinanceDate,
  type FinanceInvoiceWaits,
  type FinancePaymentGroup,
  type FinanceSameWayRefusal,
} from '@whombat/core';
import {
  type GroupableLine,
  invoiceAsksOn,
  isTaxOfficeLine,
  type PaymentGroupOf,
  paymentGroupKey,
  paymentGroups,
  ruleAnswerAllowed,
  sameWayAnswerOf,
  sameWayBody,
  waitsForInvoice,
} from '@whombat/core/finance';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import { financeBankLines } from '../../db/schema/index';
import { ApiError, badRequest, notFound } from '../../lib/errors';
import { type BankLineRow, toFinanceBankLine } from '../bank/views';
import { dayIn } from '../dates';
import { financeCommand, financeError } from '../module';
import { claimedLines } from '../receipts/asks';
import { applyBankLineAnswer } from './answers-command';
import {
  type BankRuleRow,
  groupable,
  invoiceSenderFor,
  loadPaymentFacts,
  paymentHints,
} from './payment-facts';
import { storeRule } from './payment-rules';
import { answerFacts, lineTax, refusalOf } from './same-way';
import { sureAnswerBusiness, sureLine } from './sure-answers';

type Reader = Db | Tx;

/** What a group's answer did: answered now (the payment in the path among them), the refused ones, the rule stored. */
export interface GroupAnswered {
  done: number;
  refused: FinanceSameWayRefusal[];
  rule: BankRuleRow | null;
}

/**
 * The payments among `rows` (of one business) that something may be paired with now: a document or an open invoice
 * that fits, or a receipt or invoice that may be paid by it (a *Business card* receipt waiting for its card payment, a
 * till under another name). Those are the pairing's: an answer given before it came in is refused for them, as a rule
 * never books them. Read in the answer's own transaction, under the write lock.
 */
export async function pairedFirst(
  db: Reader,
  burrowId: string,
  adminId: string,
  rows: readonly BankLineRow[],
  today: string,
): Promise<Set<string>> {
  const [facts, claimed] = await Promise.all([
    answerFacts(db, burrowId, adminId, rows),
    claimedLines(db, burrowId, rows, today),
  ]);
  return new Set(rows.filter((r) => facts.get(r.id)?.documentFits || claimed.has(r.id)).map((r) => r.id));
}

/** The refusal of an answer to a payment something may be paired with now. */
export const pairFirstError = (bankLineId: string) =>
  financeError('stale', 'A document fits this payment now: pair them first.', {
    reason: 'document_fits',
    bankLineId,
  });

export const financeBankAnswerGroup = financeCommand({
  name: 'finance_bank_answer_group',
  schema: z.object({
    bankLineId: FinanceBankLineId,
    body: FinanceBankAnswerBody,
    bankLineIds: z.array(FinanceBankLineId).max(FINANCE_SAME_WAY_MAX),
    remember: z.boolean().optional(),
  }),
  // Only the owner's own answer: the assistant has no form of it.
  async apply(tx, ctx, input, { ownerId }): Promise<GroupAnswered> {
    const [source] = await tx
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.burrowId, ctx.burrow.id), eq(financeBankLines.id, input.bankLineId)))
      .for('update');
    if (!source) throw notFound('Bank line');
    const key = paymentGroupKey(groupable(source));
    if (!key) throw badRequest('This payment doesn’t name who it is from or to, so it has no group.');
    const answer = sameWayAnswerOf(input.body);
    if (input.remember && (!answer || !ruleAnswerAllowed(answer)))
      throw badRequest('This answer can’t be used for new payments.');
    const biz = await sureAnswerBusiness(tx, source.adminId);
    const tax = biz ? lineTax(source, biz) : undefined;

    // The payment in the path first, as answering it alone does: a refusal there refuses the whole answer. An invoice,
    // document or receipt that came in for it since the group was listed is its answer, as for every other payment.
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    if ((await pairedFirst(tx, ctx.burrow.id, source.adminId, [source], today)).has(source.id))
      throw pairFirstError(source.id);
    await applyBankLineAnswer(tx, ctx, { bankLineId: source.id, body: input.body }, ownerId);
    let done = 1;
    let largest = Math.abs(source.amount);
    const refused: FinanceSameWayRefusal[] = [];
    const others = input.bankLineIds.filter((id) => id !== source.id);
    const rows =
      others.length > 0
        ? await tx
            .select()
            .from(financeBankLines)
            .where(and(eq(financeBankLines.burrowId, ctx.burrow.id), inArray(financeBankLines.id, others)))
            .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
            .for('update')
        : [];
    const found = new Set(rows.map((r) => r.id));
    for (const id of others) {
      if (!found.has(id)) refused.push({ bankLineId: id, code: 'not_found', reason: null });
    }
    const [facts, paired] = await Promise.all([
      answerFacts(tx, ctx.burrow.id, source.adminId, rows),
      pairedFirst(tx, ctx.burrow.id, source.adminId, rows, today),
    ]);
    for (const row of rows) {
      // One that left the group since it was listed (answered, set aside, of another party now) isn't answered.
      if (row.status !== 'new' || row.proposalId || paymentGroupKey(groupable(row)) !== key) {
        refused.push({ bankLineId: row.id, code: 'changed', reason: 'group_changed' });
        continue;
      }
      const f = facts.get(row.id);
      if (!f?.canAnswer || f.drafted || paired.has(row.id)) {
        refused.push({
          bankLineId: row.id,
          code: 'not_ready',
          reason: paired.has(row.id) ? 'document_fits' : 'cannot_answer',
        });
        continue;
      }
      const body = bodyFor(input.body, answer, row, biz, tax);
      if (!body) {
        refused.push({ bankLineId: row.id, code: 'not_ready', reason: 'answer_unread' });
        continue;
      }
      // Each as the owner's own answer to it alone: its checks run before anything is written, so a refusal leaves the
      // payment as it was and the others go on.
      try {
        await applyBankLineAnswer(tx, ctx, { bankLineId: row.id, body }, ownerId);
        done++;
        largest = Math.max(largest, Math.abs(row.amount));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        refused.push(refusalOf(row.id, error));
      }
    }
    const rule = input.remember && answer ? await storeRule(tx, ctx, source, answer, ownerId, largest) : null;
    return { done, refused, rule };
  },
});

/**
 * The body one more payment of the group takes: the same answer read from its own words (a tax's period, a salary's
 * month), as the same answer reads it; the money-in answers as they were given (their rate or category is the owner's
 * pick for the whole group).
 */
function bodyFor(
  given: FinanceBankAnswerBody,
  answer: ReturnType<typeof sameWayAnswerOf>,
  row: BankLineRow,
  biz: Awaited<ReturnType<typeof sureAnswerBusiness>>,
  tax: ReturnType<typeof lineTax>,
): FinanceBankAnswerBody | null {
  if (given.answer === 'customer_paid' || given.answer === 'supplier_refund')
    return { ...given, expectedDraft: null };
  if (!answer || !biz || tax === undefined) return null;
  return sameWayBody(answer, sureLine(row), {
    sourceTax: tax,
    isVatPeriod: biz.isVatPeriod,
    fiscalYearStartMonth: biz.fiscalYearStartMonth,
  });
}

/** To do's groups and quiet invoice waits, and the payments they stand for (which leave the list's rows). */
export interface TodoPayments {
  groups: FinancePaymentGroup[];
  invoiceWaits: FinanceInvoiceWaits;
  /** Every payment a group or an invoice wait stands for. */
  standIn: Set<string>;
  /** How many groups the counts take as one choice each. */
  groupCount: number;
}

/**
 * The groups and invoice waits among the waiting payments To do lists as rows (`rows`, each its own row), with their
 * hints. `today` is the box's day.
 */
export async function todoPayments(
  db: Reader,
  burrowId: string,
  rows: readonly BankLineRow[],
  today: FinanceDate,
  protocolMinor?: number,
): Promise<TodoPayments> {
  const empty = {
    groups: [],
    invoiceWaits: { waiting: 0, lines: [] },
    standIn: new Set<string>(),
    groupCount: 0,
  };
  const waiting = rows.filter(
    (r) => r.status === 'new' && r.proposalId === null && r.amount !== 0 && !isTaxOfficeLine(r),
  );
  if (waiting.length === 0) return empty;
  const adminIds = [...new Set(waiting.map((r) => r.adminId))];
  const [facts, claimed, ...answerable] = await Promise.all([
    loadPaymentFacts(db, burrowId, adminIds),
    // What a group's answer would leave to the pairing (`pairedFirst`) is in no group: the owner never ticks a payment
    // its yes refuses. To do points a receipt to one payment; every one it may be is the receipt's.
    claimedLines(db, burrowId, waiting, today),
    ...adminIds.map((a) =>
      answerFacts(
        db,
        burrowId,
        a,
        waiting.filter((r) => r.adminId === a),
      ),
    ),
  ]);
  const can = new Map(answerable.flatMap((m) => [...m]));
  const free = waiting.filter((r) => {
    const f = can.get(r.id);
    return !!f && f.canAnswer && !f.drafted && !f.documentFits && !claimed.has(r.id);
  });
  // A payment to a supplier that sends invoices is never in a group: it waits quietly for its invoice, then asks for it
  // in a row of its own, *Add the invoice* first, where a group would lead with an earlier answer.
  const fromSender = new Set(
    free.filter((r) => invoiceSenderFor(facts.senders, r) !== null).map((r) => r.id),
  );
  const waits = free.filter((r) => fromSender.has(r.id) && waitsForInvoice(r.bookingDate, today));
  const waitIds = new Set(waits.map((r) => r.id));
  const groups = paymentGroups(free.filter((r) => !fromSender.has(r.id)).map(withRow))
    .slice(0, FINANCE_PAYMENT_GROUPS_MAX)
    .map(reachable);
  const newest = groups.map((g) => g.lines[g.lines.length - 1]?.row as BankLineRow);
  const hints = await paymentHints(db, burrowId, newest, facts);
  const standIn = new Set([...waitIds, ...groups.flatMap((g) => g.lines.map((l) => l.id))]);
  const sortedWaits = [...waits].sort(
    (a, b) => b.bookingDate.localeCompare(a.bookingDate) || b.id.localeCompare(a.id),
  );
  return {
    groups: groups.map((g) => toPaymentGroup(g, hints, protocolMinor)),
    invoiceWaits: {
      waiting: waits.length,
      lines: sortedWaits.slice(0, FINANCE_INVOICE_WAITS_MAX).map((r) => ({
        bankLine: toFinanceBankLine(r, protocolMinor, undefined, undefined, {
          canAnswer: true,
          paidByOtherAnswer: false,
        }),
        name: (invoiceSenderFor(facts.senders, r)?.name ?? r.counterpartyName ?? '').slice(0, 200),
        asksOn: invoiceAsksOn(r.bookingDate),
      })),
    },
    standIn,
    groupCount: groups.length,
  };
}

const withRow = (row: BankLineRow) => ({ ...groupable(row), row });

/**
 * A group as its one answer reaches it: its newest `FINANCE_SAME_WAY_MAX` payments, their count, total and days. Older
 * ones stay rows of their own, so every waiting payment has somewhere to be answered, once.
 */
function reachable<L extends GroupableLine>(g: PaymentGroupOf<L>): PaymentGroupOf<L> {
  if (g.lines.length <= FINANCE_SAME_WAY_MAX) return g;
  const lines = g.lines.slice(-FINANCE_SAME_WAY_MAX);
  return { ...g, lines, total: lines.reduce((sum, l) => sum + l.amount, 0) };
}

function toPaymentGroup(
  g: ReturnType<typeof paymentGroups<ReturnType<typeof withRow>>>[number],
  hints: ReadonlyMap<string, FinancePaymentGroup['hint']>,
  protocolMinor?: number,
): FinancePaymentGroup {
  const first = g.lines[0] as ReturnType<typeof withRow>;
  const newest = g.lines[g.lines.length - 1] as ReturnType<typeof withRow>;
  return {
    key: g.key.slice(0, 400),
    administrationId: g.administrationId,
    name: g.name,
    direction: g.direction,
    currency: g.currency,
    waiting: g.lines.length,
    total: g.total,
    from: first.bookingDate,
    to: newest.bookingDate,
    line: toFinanceBankLine(newest.row, protocolMinor, undefined, undefined, {
      canAnswer: true,
      paidByOtherAnswer: false,
    }),
    lines: g.lines.map((l) => ({
      id: l.id,
      bookingDate: l.bookingDate,
      amount: l.amount,
      description: (l.description || l.counterpartyName || '').slice(0, 140),
    })),
    hint: hints.get(newest.id) ?? { bankLineId: newest.id, last: null, rule: null, invoice: null },
  };
}
