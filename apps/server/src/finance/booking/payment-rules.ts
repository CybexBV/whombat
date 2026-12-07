/**
 * The owner's rules for a party's payments (docs/architecture/finance.md, “Payment groups and rules”):
 *
 * - **Made** only by the owner's own yes to “Also for new payments from {party}” after answering one payment
 *   (`finance_bank_rule_add`) or a group (`finance_bank_answer_group`). The assistant has no form of either. A newer
 *   answer for the same party, business and direction replaces the rule (the old one stops), keeping the old one's
 *   largest payment only when it is the same answer, category included.
 * - **Run** by matching, in its own transaction, on payments a statement import or the bank link stored
 *   (`bookByRules` from `finance_match_bank_lines`): a payment that came after the rule, of its party, business,
 *   direction and currency, that no document or open invoice fits and no open receipt or invoice may be paid by (asking
 *   yet or not, `claimedLines`) or holds, that doesn't wait for its invoice (a supplier that sends invoices, within the
 *   two weeks To do keeps for it), within twice the largest payment the owner answered for the rule (what the rule
 *   booked itself never raises that), on an open day, and whose own words give the answer (a tax's period), is answered
 *   as the owner would answer it alone and booked at once, its draft naming the rule. Anything else waits in To do with
 *   the rule's answer first (`payment-facts.ts`); one that waited for its invoice is the owner's from then on.
 * - **Stopped** by the owner (`finance_bank_rule_stop`): new payments ask again; nothing it booked is undone.
 * - **Undo** of one booking (`finance_bank_rule_undo`): its entry reversed on its own day while that month is open, the
 *   payment back in To do, where the rule leaves it to the owner.
 *
 * What Whombat paired with its invoice by itself (`sure-pairs.ts`) and the payments it booked on their sure answer
 * (`sure-taxes.ts`: tax payments, a net salary for the accountant, an own transfer) are listed, counted and taken back
 * here too, for an app that knows them (`readsFinanceSurePairs`, `readsFinanceSureTaxes`): the owner sees everything
 * Whombat booked by itself in one place.
 */
import {
  type DraftOrigin,
  FINANCE_BANK_RULES_MAX,
  FINANCE_RULE_BOOKED_MAX,
  FinanceBankLineId,
  FinanceBankRuleId,
  type FinanceDate,
  FinanceProposalId,
  type FinanceRuleBooked,
  type FinanceRuleBooking,
  FinanceSameWayAnswer,
  IdempotencyKey,
  newId,
} from '@whombat/core';
import {
  addDays,
  draftSameWayAnswer,
  invoiceNumberOfRef,
  paymentDirection,
  paymentPartyKey,
  ruleAmountFits,
  ruleAnswerAllowed,
  ruleFor,
  sameAnswer,
  sureAnswerOfBooking,
  waitsForInvoice,
} from '@whombat/core/finance';
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, not, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeBankLines,
  financeBankRules,
  financeEntries,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, badRequest, conflict, notFound } from '../../lib/errors';
import { type BankLineRow, toFinanceBankLine } from '../bank/views';
import { dayIn } from '../dates';
import { reverseEntry } from '../ledger/approve';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { cursorOf, pageAfter } from '../reads';
import { claimedLines } from '../receipts/asks';
import { readsFinanceSurePairs, readsFinanceSureTaxes, sureAnswerForMinor } from '../views';
import { applyBankLineAnswer } from './answers-command';
import { approveDraft } from './approve-draft';
import { dayBlockedReason, postingBounds } from './facts';
import {
  accountNamesOf,
  answerAccountName,
  answeredBefore,
  type BankRuleRow,
  groupable,
  invoiceSenderFor,
  loadPaymentFacts,
  ruleBody,
  toFinanceBankRule,
} from './payment-facts';
import { afterReversal } from './proposals';
import { answerFacts } from './same-way';
import { sureLine } from './sure-answers';

type Reader = Db | Tx;

/** How far back To do's quiet line counts what the rules booked. */
const RULE_BOOKED_DAYS = 30;

/** Whether `answer` is the answer on the line now: its live draft's or its booking's. */
async function answerOnLine(db: Reader, line: BankLineRow, answer: FinanceSameWayAnswer): Promise<boolean> {
  if (!line.proposalId || (line.status !== 'proposed' && line.status !== 'booked')) return false;
  const [draft] = await db
    .select({
      status: financeProposals.status,
      origin: financeProposals.origin,
      lines: financeProposals.lines,
    })
    .from(financeProposals)
    .where(eq(financeProposals.id, line.proposalId));
  if (!draft || draft.status === 'superseded' || draft.status === 'rejected') return false;
  const given = draftSameWayAnswer(draft.origin, draft.lines);
  return given !== null && sameAnswer(given, answer);
}

/**
 * Stores the owner's rule for `line`'s party with `answer`, the line having taken it. A rule already active for the same
 * party, business, direction and currency stops: the newest answer is the one remembered, with the old rule's largest
 * payment only when the answer is the same.
 */
export async function storeRule(
  tx: Tx,
  ctx: ApplyContext,
  line: BankLineRow,
  answer: FinanceSameWayAnswer,
  ownerId: string,
  largest: number,
): Promise<BankRuleRow> {
  if (!ruleAnswerAllowed(answer)) throw badRequest('This answer can’t be used for new payments.');
  const partyKey = paymentPartyKey(line);
  if (!partyKey)
    throw badRequest('This payment doesn’t name who it is from or to, so it can’t be remembered.');
  const direction = paymentDirection(line.amount);
  const [existing] = await tx
    .select()
    .from(financeBankRules)
    .where(
      and(
        eq(financeBankRules.adminId, line.adminId),
        eq(financeBankRules.partyKey, partyKey),
        eq(financeBankRules.direction, direction),
        eq(financeBankRules.currency, line.currency),
        isNull(financeBankRules.stoppedAt),
      ),
    )
    .for('update');
  if (existing) {
    await tx
      .update(financeBankRules)
      .set({ stoppedAt: ctx.now, stoppedBy: ownerId })
      .where(eq(financeBankRules.id, existing.id));
  } else {
    const [active] = await tx
      .select({ n: count() })
      .from(financeBankRules)
      .where(and(eq(financeBankRules.burrowId, ctx.burrow.id), isNull(financeBankRules.stoppedAt)));
    if ((active?.n ?? 0) >= FINANCE_BANK_RULES_MAX)
      throw conflict('You have the most rules Whombat keeps. Stop one in Settings first.');
  }
  const [row] = await tx
    .insert(financeBankRules)
    .values({
      id: newId('financeBankRule'),
      burrowId: ctx.burrow.id,
      adminId: line.adminId,
      partyKey,
      partyIban: line.counterpartyIban?.replace(/\s+/g, '').toUpperCase().slice(0, 34) || null,
      name: line.counterpartyName?.trim().slice(0, 200) || null,
      direction,
      currency: line.currency,
      answer,
      // The earlier rule's largest payment holds only for the same answer: another category starts from this one.
      largest: Math.max(
        Math.abs(largest),
        existing && sameAnswer(existing.answer, answer) ? existing.largest : 0,
      ),
      madeAt: ctx.now,
      madeBy: ownerId,
    })
    .returning();
  if (!row) throw notFound('Rule');
  await ctx.emit({
    type: 'finance.bank_rule_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: row.adminId,
      ruleId: row.id,
      answer: answer.answer,
      ...(existing ? { replaces: existing.id } : {}),
    },
  });
  publishFinanceChanged(ctx, ownerId, row.adminId, ['bank']);
  return row;
}

/** “Also for new payments from {party}” after answering one payment. Owner only: the assistant has no form of it. */
export const financeBankRuleAdd = financeCommand({
  name: 'finance_bank_rule_add',
  schema: z.object({ bankLineId: FinanceBankLineId, answer: FinanceSameWayAnswer }),
  async apply(tx, ctx, input, { ownerId }): Promise<BankRuleRow> {
    const [line] = await tx
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.burrowId, ctx.burrow.id), eq(financeBankLines.id, input.bankLineId)))
      .for('update');
    if (!line) throw notFound('Bank line');
    // Remembered only as the payment was answered: an answer taken back since isn't one the owner gives.
    if (!(await answerOnLine(tx, line, input.answer)))
      throw financeError('not_ready', 'This payment changed since you answered it. Answer it again first.', {
        reason: 'same_way_changed',
      });
    return storeRule(tx, ctx, line, input.answer, ownerId, line.amount);
  },
});

/** Stops a rule: new payments ask again; what it booked stays booked. Owner only. */
export const financeBankRuleStop = financeCommand({
  name: 'finance_bank_rule_stop',
  schema: z.object({ ruleId: FinanceBankRuleId }),
  async apply(tx, ctx, input, { ownerId }): Promise<BankRuleRow> {
    const [rule] = await tx
      .select()
      .from(financeBankRules)
      .where(and(eq(financeBankRules.burrowId, ctx.burrow.id), eq(financeBankRules.id, input.ruleId)))
      .for('update');
    if (!rule) throw notFound('Rule');
    if (rule.stoppedAt) return rule;
    const [stopped] = await tx
      .update(financeBankRules)
      .set({ stoppedAt: ctx.now, stoppedBy: ownerId })
      .where(eq(financeBankRules.id, rule.id))
      .returning();
    await ctx.emit({
      type: 'finance.bank_rule_stopped',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: rule.adminId, ruleId: rule.id },
    });
    publishFinanceChanged(ctx, ownerId, rule.adminId, ['bank']);
    return stopped ?? rule;
  },
});

/**
 * Runs the active rules over the payments matching just looked at, in its transaction and under its lock, so a payment
 * is never marked looked-at without its rule: each still waiting that may take its rule's answer by itself is answered
 * and booked; the others are left as they are, waiting for the owner. Returns the payments booked.
 */
export async function bookByRules(
  tx: Tx,
  ctx: ApplyContext,
  bankLineIds: readonly string[],
  ownerId: string,
): Promise<string[]> {
  if (bankLineIds.length === 0) return [];
  const lines = await tx
    .select()
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.burrowId, ctx.burrow.id),
        inArray(financeBankLines.id, [...bankLineIds]),
        eq(financeBankLines.status, 'new'),
        isNull(financeBankLines.proposalId),
      ),
    )
    .orderBy(financeBankLines.bookingDate, financeBankLines.id);
  if (lines.length === 0) return [];
  const adminIds = [...new Set(lines.map((l) => l.adminId))];
  const facts = await loadPaymentFacts(tx, ctx.burrow.id, adminIds);
  if (facts.rules.length === 0) return [];
  // A payment from before the rule, or one whose booking the owner took back, is the owner's.
  const fitting = lines.flatMap((line) => {
    const rule = ruleFor(facts.rules, groupable(line));
    return rule && line.createdAt >= rule.row.madeAt ? [{ line, rule }] : [];
  });
  if (fitting.length === 0) return [];
  const today = dayIn(ctx.now, ctx.burrow.timeZone);
  const [before, bounds, answerable, claimed] = await Promise.all([
    answeredBefore(
      tx,
      fitting.map((f) => f.line.id),
    ),
    postingBounds(tx, adminIds),
    Promise.all(
      adminIds.map((a) =>
        answerFacts(
          tx,
          ctx.burrow.id,
          a,
          fitting.filter((f) => f.line.adminId === a).map((f) => f.line),
        ),
      ),
    ),
    // A payment a receipt or invoice may be paid by is that document's first: booking it by the rule would book the
    // cost twice (a *Business card* receipt waiting for its card payment, a till under another name).
    claimedLines(
      tx,
      ctx.burrow.id,
      fitting.map((f) => f.line),
      today,
    ),
  ]);
  const can = new Map(answerable.flatMap((m) => [...m]));
  const booked: string[] = [];
  const used = new Map<string, number>();
  for (const { line, rule } of fitting) {
    const lineBounds = bounds.get(line.adminId);
    const f = can.get(line.id);
    const biz = facts.businesses.get(line.adminId);
    if (before.has(line.id) || claimed.has(line.id) || !f?.canAnswer || f.drafted || f.documentFits || !biz)
      continue;
    if (lineBounds && dayBlockedReason(line.bookingDate, lineBounds)) continue;
    // A payment to a supplier that sends invoices waits for its invoice, as To do keeps it: booked now, its cost would
    // reach the books without the invoice's VAT. If none comes, it asks the owner in To do.
    if (invoiceSenderFor(facts.senders, line) && waitsForInvoice(line.bookingDate, today)) continue;
    // Only what the owner answered sets how large a payment may be: a booking of the rule's own never raises it.
    if (!ruleAmountFits(rule.row.largest, line.amount)) continue;
    const body = ruleBody(rule.row, line, biz);
    if (!body) continue;
    // Answered and booked as the owner's own answer and *Book* would: a check that refuses leaves the payment as it
    // was (or, after the answer, its draft for the owner), and matching and the others go on. Each step in a
    // savepoint, so what a refused one wrote is taken back with it.
    try {
      const { proposal } = await ctx.attempt(() =>
        applyBankLineAnswer(tx, ctx, { bankLineId: line.id, body }, ownerId, { ruleId: rule.row.id }),
      );
      await ctx.attempt(() =>
        approveDraft(
          tx,
          ctx,
          {
            proposalId: proposal.id,
            expectedVersion: proposal.version,
            idempotencyKey: `rule_${proposal.id}`,
            checkAsBookAll: true,
          },
          ownerId,
        ),
      );
    } catch (error) {
      if (error instanceof ApiError) continue;
      throw error;
    }
    booked.push(line.id);
    used.set(rule.row.id, (used.get(rule.row.id) ?? 0) + 1);
  }
  for (const [ruleId, uses] of used) {
    await tx
      .update(financeBankRules)
      .set({ uses: sql`${financeBankRules.uses} + ${uses}`, lastUsedAt: ctx.now })
      .where(eq(financeBankRules.id, ruleId));
  }
  if (booked.length > 0) {
    for (const adminId of adminIds)
      publishFinanceChanged(ctx, ownerId, adminId, ['bank', 'proposals', 'entries']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
  }
  return booked;
}

/** Whether a proposal is a payment Whombat paired with its invoice by itself (`sure-pairs.ts`). */
const pairedByWhombat = sql<boolean>`${financeProposals.origin}->>'pairedBy' = 'whombat'`;
/**
 * Whether a proposal is a payment Whombat booked on its sure answer by itself (`sure-taxes.ts`): a tax payment, a net
 * salary for the accountant, an own transfer.
 */
const sureByWhombat = sql<boolean>`${financeProposals.origin}->>'bookedBy' = 'whombat'`;

/** Which of Whombat's own bookings an app reads besides the rules': its pairs, its sure tax answers. */
interface BookedByItself {
  paired?: boolean;
  sure?: boolean;
}

/**
 * Which proposals Whombat booked by itself a read takes: booked by a rule, or (with `paired`) paired with its invoice,
 * or (with `sure`) a tax payment booked on its sure answer, posted, in a business, since a day.
 */
function ruleBookingFilter(
  burrowId: string,
  opts: BookedByItself & {
    administrationId?: string | undefined;
    since?: FinanceDate;
    timeZone?: string;
    proposalId?: string;
  },
): SQL[] {
  const byRule = isNotNull(sql`${financeProposals.origin}->>'rule'`);
  const kinds = [byRule, ...(opts.paired ? [pairedByWhombat] : []), ...(opts.sure ? [sureByWhombat] : [])];
  return [
    eq(financeProposals.burrowId, burrowId),
    eq(financeProposals.status, 'posted'),
    kinds.length === 1 ? byRule : (or(...kinds) as SQL),
    isNull(financeEntries.reversesEntryId),
    ...(opts.administrationId ? [eq(financeProposals.adminId, opts.administrationId)] : []),
    // The day it was booked in the box's calendar.
    ...(opts.since
      ? [
          sql`(${financeProposals.updatedAt} at time zone ${opts.timeZone ?? 'Europe/Amsterdam'})::date >= ${opts.since}::date`,
        ]
      : []),
    ...(opts.proposalId ? [eq(financeProposals.id, opts.proposalId)] : []),
  ];
}

/** Whether a rule booking's entry was reversed since. */
const reversedEntry = sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`;

/** The rule-booked proposals of a box, newest first, with their entry and whether it was reversed since. */
async function ruleBookingRows(
  db: Reader,
  burrowId: string,
  opts: Parameters<typeof ruleBookingFilter>[1] & { after?: { at: Date; id: string } | null; limit: number },
) {
  const after = opts.after;
  return db
    .select({
      proposalId: financeProposals.id,
      adminId: financeProposals.adminId,
      origin: financeProposals.origin,
      lines: financeProposals.lines,
      invoiceNumber: financeProposals.invoiceNumber,
      bookedAt: financeProposals.updatedAt,
      entryId: financeEntries.id,
      entryDate: financeEntries.entryDate,
      reversed: reversedEntry,
      line: financeBankLines,
    })
    .from(financeProposals)
    .innerJoin(financePostings, eq(financePostings.proposalId, financeProposals.id))
    .innerJoin(financeEntries, eq(financeEntries.postingId, financePostings.id))
    .innerJoin(financeBankLines, eq(financeBankLines.id, financeProposals.bankLineId))
    .where(
      and(
        ...ruleBookingFilter(burrowId, opts),
        // The page after the cursor: booked earlier, or at the same moment with a smaller id.
        ...(after
          ? [
              or(
                lt(financeProposals.updatedAt, after.at),
                and(eq(financeProposals.updatedAt, after.at), lt(financeProposals.id, after.id)),
              ),
            ]
          : []),
      ),
    )
    .orderBy(desc(financeProposals.updatedAt), desc(financeProposals.id))
    .limit(opts.limit);
}

/**
 * What the rules booked, newest first, a page of `pageSize` at a time (a test pages through a few): since a day when one
 * is given, else every booking however long ago, so each one *Undo* can still take back (its month still open) is in
 * the list To do's quiet line opens, however recent its count.
 */
export async function ruleBookings(
  db: Reader,
  burrowId: string,
  query: {
    administrationId?: string | undefined;
    since?: FinanceDate | undefined;
    cursor?: string | undefined;
  },
  box: { today: FinanceDate; timeZone: string },
  protocolMinor?: number,
  pageSize = FINANCE_RULE_BOOKED_MAX,
): Promise<{ bookings: FinanceRuleBooking[]; nextCursor: string | null }> {
  const rows = await ruleBookingRows(db, burrowId, {
    administrationId: query.administrationId,
    ...(query.since ? { since: query.since } : {}),
    timeZone: box.timeZone,
    after: pageAfter(query.cursor),
    limit: pageSize + 1,
    // An app that doesn't know Whombat's own pairs, or its sure tax answers, reads only what it knows.
    paired: readsFinanceSurePairs(protocolMinor),
    sure: readsFinanceSureTaxes(protocolMinor),
  });
  const page = rows.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > pageSize && last ? cursorOf({ createdAt: last.bookedAt, id: last.proposalId }) : null;
  const adminIds = [...new Set(page.map((r) => r.adminId))];
  const [bounds, names] = await Promise.all([postingBounds(db, adminIds), accountNamesOf(db, adminIds)]);
  const bookings = page.flatMap((r): FinanceRuleBooking[] => {
    const b = bounds.get(r.adminId);
    const open = !b || dayBlockedReason(r.entryDate, b) === null;
    const common = {
      proposalId: r.proposalId,
      entryId: r.entryId,
      bankLine: toFinanceBankLine(r.line, protocolMinor),
      bookedAt: r.bookedAt.toISOString(),
      undone: r.reversed,
      canUndo: !r.reversed && open,
    };
    if (r.origin?.kind === 'pays_item' && r.origin.pairedBy) {
      // A document without a number has a `~` key, which names none.
      const invoiceNumber =
        r.invoiceNumber ?? invoiceNumberOfRef(r.lines.find((l) => l.itemRef)?.itemRef) ?? null;
      return [{ ...common, paired: { invoiceNumber }, accountName: null }];
    }
    const answer = draftSameWayAnswer(r.origin, r.lines);
    if (r.origin?.kind === 'answer' && r.origin.bookedBy) {
      // A payment booked on its sure answer: what it was booked as, with its period, as its own words name it; for an
      // older app only what it can read (its answer still names it).
      const booked = sureAnswerOfBooking(r.origin, sureLine(r.line));
      const sure = booked && sureAnswerForMinor(booked, protocolMinor);
      if (!answer) return [];
      return [
        {
          ...common,
          answer,
          ...(sure ? { sure } : {}),
          accountName: answerAccountName(answer, r.adminId, names),
        },
      ];
    }
    const ruleId = r.origin?.kind === 'answer' ? r.origin.rule : undefined;
    if (!answer || !ruleId) return [];
    return [{ ...common, ruleId, answer, accountName: answerAccountName(answer, r.adminId, names) }];
  });
  return { bookings, nextCursor };
}

/**
 * To do's quiet line: how many payments Whombat booked by itself in the last 30 days and still stand, all of them
 * however many, and the day of the first; null when none. With `paired` (an app that knows them) the payments it paired
 * with their invoice count too, and how many they are, and with `sure` the tax payments it booked on their sure answer;
 * else only what the rules booked.
 */
export async function ruleBookedSummary(
  db: Reader,
  burrowId: string,
  administrationId: string | undefined,
  box: { today: FinanceDate; timeZone: string },
  reads: BookedByItself = {},
): Promise<FinanceRuleBooked | null> {
  const [row] = await db
    .select({
      n: count(),
      paired: sql<number>`count(*) filter (where ${pairedByWhombat})`.mapWith(Number),
      sure: sql<number>`count(*) filter (where ${sureByWhombat})`.mapWith(Number),
      first: sql<Date | string | null>`min(${financeProposals.updatedAt})`,
    })
    .from(financeProposals)
    .innerJoin(financePostings, eq(financePostings.proposalId, financeProposals.id))
    .innerJoin(financeEntries, eq(financeEntries.postingId, financePostings.id))
    .innerJoin(financeBankLines, eq(financeBankLines.id, financeProposals.bankLineId))
    .where(
      and(
        ...ruleBookingFilter(burrowId, {
          administrationId,
          since: addDays(box.today, -RULE_BOOKED_DAYS),
          timeZone: box.timeZone,
          ...reads,
        }),
        not(reversedEntry),
      ),
    );
  if (!row || row.n === 0 || row.first === null) return null;
  return {
    count: row.n,
    since: dayIn(new Date(row.first), box.timeZone),
    ...(reads.paired ? { paired: row.paired } : {}),
    ...(reads.sure ? { sure: row.sure } : {}),
  };
}

/** Why a booking Whombat made by itself was reversed, as the reversal's description says. */
function undoReason(origin: DraftOrigin | null): string {
  if (origin?.kind === 'pays_item') return 'Taken back: paired by Whombat';
  if (origin?.kind === 'answer' && origin.bookedBy) return 'Taken back: booked by Whombat';
  return 'Taken back: booked by your rule';
}

/** The rules of a box, newest first, active ones before stopped ones. */
export async function listRules(db: Reader, burrowId: string, administrationId?: string) {
  const rows = await db
    .select()
    .from(financeBankRules)
    .where(
      and(
        eq(financeBankRules.burrowId, burrowId),
        ...(administrationId ? [eq(financeBankRules.adminId, administrationId)] : []),
      ),
    )
    .orderBy(sql`${financeBankRules.stoppedAt} is not null`, desc(financeBankRules.madeAt))
    .limit(FINANCE_BANK_RULES_MAX);
  const names = await accountNamesOf(
    db,
    rows.map((r) => r.adminId),
  );
  return rows.map((r) => toFinanceBankRule(r, names));
}

/**
 * *Undo* on a payment a rule booked, or that Whombat paired with its invoice or booked on its sure answer by itself: its
 * entry reversed on its own day, the payment back in To do, where none of them books it by itself again
 * (`answeredBefore`). Owner only.
 */
export const financeBankRuleUndo = financeCommand({
  name: 'finance_bank_rule_undo',
  schema: z.object({ proposalId: FinanceProposalId, idempotencyKey: IdempotencyKey }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ line: BankLineRow }> {
    const [row] = await ruleBookingRows(tx, ctx.burrow.id, {
      proposalId: input.proposalId,
      limit: 1,
      paired: true,
      sure: true,
    });
    if (!row) throw notFound('Booking');
    if (row.reversed) {
      // The same press again: what it did stands.
      const [line] = await tx.select().from(financeBankLines).where(eq(financeBankLines.id, row.line.id));
      if (!line) throw notFound('Bank line');
      return { line };
    }
    const out = await reverseEntry(
      tx,
      ctx,
      {
        administrationId: row.adminId,
        entryId: row.entryId,
        entryDate: row.entryDate,
        reason: undoReason(row.origin),
        idempotencyKey: input.idempotencyKey,
      },
      ownerId,
    );
    if (!out.replay) {
      const freed = await afterReversal(tx, ctx, out.reversedEntryId, ownerId);
      publishFinanceChanged(ctx, ownerId, row.adminId, [
        ...new Set([...freed, 'bank' as const, 'entries' as const]),
      ]);
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    const [line] = await tx.select().from(financeBankLines).where(eq(financeBankLines.id, row.line.id));
    if (!line) throw notFound('Bank line');
    return { line };
  },
});
