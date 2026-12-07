/**
 * “Answer the other {n} the same way?” for bank lines (docs/architecture/finance.md, “Quick answers”). Once the owner
 * answers one bank line, the answer's own command lists the other lines that may take the same answer
 * (`withSameWayOffer`), read in its transaction from the draft it just saved: the same business, the same party (its
 * account, else its name when the line has no account; never a payment provider's), the same direction, waiting as
 * `new` with no draft and taking quick answers, with no open invoice or unbooked document that fits it and no receipt
 * waiting for its card payment that it may pay (those are the pairing's), and each with the answer its own words allow:
 * for the tax office only the same tax, each with the period its own reference names (a line whose period doesn't read
 * is left out), for a salary its own month. The owner's yes (`finance_bank_answer_same`) answers each listed line that
 * still fits as answering it alone does, oldest first, and names each it couldn't with its refusal; nothing it didn't
 * list. A rule is only the owner's own “Also for new payments
 * from {party}” (`payment-rules.ts`).
 */
import {
  FINANCE_SAME_WAY_MAX,
  type FinanceBankAnswerBody,
  FinanceBankLineId,
  type FinanceLineTax,
  type FinanceSameWay,
  FinanceSameWayAnswer,
  type FinanceSameWayDone,
  type FinanceSameWayRefusal,
  type JsonObject,
} from '@whombat/core';
import {
  type BankLineFacts,
  isTaxOfficeLine,
  readBankLineTax,
  readSalaryMonth,
  sameParty,
  sameWayAnswerOf,
  sameWayBody,
  sameWayParty,
  scoreBankMatch,
} from '@whombat/core/finance';
import { and, asc, eq, gt, inArray, isNull, lt, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext, CommandDef } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeProposals } from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import { ownBankAccounts } from '../bank/own-accounts';
import type { BankLineRow } from '../bank/views';
import { dayIn } from '../dates';
import { financeCommand, financeError } from '../module';
import { claimedLines } from '../receipts/asks';
import type { ProposalRow } from '../views';
import { applyBankLineAnswer } from './answers-command';
import { computeBankAnswerFlags, fitsAnyDocument, unbookedFitDocuments } from './answers-read';
import { openItems } from './facts';
import { PENDING_PROPOSAL_STATUSES } from './reservations';
import { type SureAnswerBusiness, sureAnswerBusiness, sureLine } from './sure-answers';

type Reader = Db | Tx;

/** The tax a tax office line names, or null for a line that isn't the tax office's. Undefined: it is, but unread. */
export function lineTax(row: BankLineRow, biz: SureAnswerBusiness): FinanceLineTax | null | undefined {
  const reading = readBankLineTax(sureLine(row), biz.isVatPeriod);
  if (reading) return reading.tax;
  return isTaxOfficeLine(row) || /\bbelastingdienst\b/i.test(row.counterpartyName ?? '') ? undefined : null;
}

function lineFacts(row: BankLineRow): BankLineFacts {
  return {
    id: row.id,
    amount: row.amount,
    currency: row.currency,
    bookingDate: row.bookingDate,
    counterpartyName: row.counterpartyName,
    counterpartyIban: row.counterpartyIban,
    description: row.description,
    endToEndId: row.endToEndId,
  };
}

/** One line that may take the answer, and the body it takes. */
interface Candidate {
  row: BankLineRow;
  body: FinanceBankAnswerBody;
}

/**
 * The lines that may take `answer` as `source` did, oldest first. `tax` is the source's tax (null when it isn't the tax
 * office's); a tax office line whose tax doesn't read takes no offer at all. `today` is the box's day.
 */
async function candidatesFor(
  db: Reader,
  burrowId: string,
  source: BankLineRow,
  answer: FinanceSameWayAnswer,
  biz: SureAnswerBusiness,
  tax: FinanceLineTax | null,
  today: string,
  only?: readonly string[],
): Promise<Candidate[]> {
  if (!sameWayParty(source)) return [];
  const rows = await db
    .select()
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        eq(financeBankLines.adminId, source.adminId),
        eq(financeBankLines.status, 'new'),
        isNull(financeBankLines.proposalId),
        eq(financeBankLines.currency, source.currency),
        ne(financeBankLines.id, source.id),
        source.amount < 0 ? lt(financeBankLines.amount, 0) : gt(financeBankLines.amount, 0),
        ...(only ? [inArray(financeBankLines.id, [...only])] : []),
      ),
    )
    .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id));
  const ctx = {
    sourceTax: tax,
    isVatPeriod: biz.isVatPeriod,
    fiscalYearStartMonth: biz.fiscalYearStartMonth,
  };
  // A salary is never answered like another payment to the same person, nor another payment like a salary.
  const salary = (row: BankLineRow) =>
    readSalaryMonth(row.description, row.bookingDate, row.counterpartyName) !== null;
  const sourceSalary = salary(source);
  const party = rows.flatMap((row) => {
    if (!sameParty(source, row) || salary(row) !== sourceSalary) return [];
    const body = sameWayBody(answer, sureLine(row), ctx);
    return body ? [{ row, body }] : [];
  });
  if (party.length === 0) return [];
  const partyRows = party.map((c) => c.row);
  // What a group's answer leaves to the pairing (`pairedFirst`): a fitting document or open invoice, and a receipt
  // waiting for its card payment that one of them may be (a till under another name).
  const [facts, claimed] = await Promise.all([
    answerFacts(db, burrowId, source.adminId, partyRows),
    claimedLines(db, burrowId, partyRows, today),
  ]);
  return party.filter(({ row }) => {
    const f = facts.get(row.id);
    return !!f && f.canAnswer && !f.drafted && !f.documentFits && !claimed.has(row.id);
  });
}

/** What decides whether a waiting line may take an answer by itself, as answering it alone would. */
export interface AnswerFacts {
  /** It takes quick answers now: no question, an open month, the books' currency. */
  canAnswer: boolean;
  /** It has a live draft. */
  drafted: boolean;
  /** An open invoice or an unbooked document fits it: it is the pairing's, not an answer's. */
  documentFits: boolean;
}

/** `AnswerFacts` for lines of one business, read together. */
export async function answerFacts(
  db: Reader,
  burrowId: string,
  adminId: string,
  rows: readonly BankLineRow[],
): Promise<Map<string, AnswerFacts>> {
  const out = new Map<string, AnswerFacts>();
  if (rows.length === 0) return out;
  const [flags, docs, items, own, drafts] = await Promise.all([
    computeBankAnswerFlags(db, burrowId, [...rows]),
    unbookedFitDocuments(db, adminId),
    openItems(db, [adminId]),
    ownBankAccounts(db, [adminId]),
    db
      .select({ bankLineId: financeProposals.bankLineId })
      .from(financeProposals)
      .where(
        and(
          inArray(
            financeProposals.bankLineId,
            rows.map((r) => r.id),
          ),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      ),
  ]);
  const drafted = new Set(drafts.map((d) => d.bankLineId));
  const ownIbans = new Map((own.get(adminId) ?? []).map((a) => [a.id, a.iban]));
  // A document or an open item fits a payment only at its exact amount in its currency, so each payment is scored
  // against those of its amount alone: To do reads this for every waiting payment of a business at once.
  const docsAt = byAmount(docs, (d) =>
    d.currency && d.totalGross ? amountKey(d.currency, d.totalGross) : null,
  );
  const itemsAt = byAmount(items, (i) => amountKey(i.currency, i.open));
  for (const row of rows) {
    const facts = lineFacts(row);
    const at = amountKey(row.currency, row.amount);
    const documentFits =
      fitsAnyDocument(row, docsAt.get(at) ?? [], ownIbans) ||
      (itemsAt.get(at) ?? []).some((item) => {
        const match = scoreBankMatch(facts, item);
        if (!match.signals.includes('amount_exact')) return false;
        const reference =
          match.strength === 'strong' &&
          (match.signals.includes('invoice_number') || match.signals.includes('payment_reference'));
        return reference || match.signals.includes('iban') || match.signals.includes('name');
      });
    out.set(row.id, {
      canAnswer: !!flags.get(row.id)?.canAnswer,
      drafted: drafted.has(row.id),
      documentFits,
    });
  }
  return out;
}

/** The key a payment, a document and an open item share when their amounts are the same in one currency. */
function amountKey(currency: string, amount: number): string {
  return `${currency.toUpperCase()}|${Math.abs(amount)}`;
}

function byAmount<T>(list: readonly T[], key: (item: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of list) {
    const k = key(item);
    if (k === null) continue;
    const at = out.get(k);
    if (at) at.push(item);
    else out.set(k, [item]);
  }
  return out;
}

/** Whether the answer is still on the answered line: its live draft is that answer's. */
export async function inEffect(
  db: Reader,
  source: BankLineRow,
  answer: FinanceSameWayAnswer,
): Promise<boolean> {
  if (source.status !== 'proposed' || !source.proposalId) return false;
  const [draft] = await db
    .select({ status: financeProposals.status, origin: financeProposals.origin })
    .from(financeProposals)
    .where(eq(financeProposals.id, source.proposalId));
  const origin = draft?.origin;
  if (!draft || !PENDING_PROPOSAL_STATUSES.includes(draft.status as never)) return false;
  if (origin?.kind !== 'answer' || origin.answer !== answer.answer) return false;
  return answer.answer !== 'payroll' || origin.payroll?.part === answer.part;
}

/** The offer for what may take `answer` like `source`: how many in all, and the oldest `max`. */
async function offerFor(
  db: Reader,
  burrowId: string,
  source: BankLineRow,
  answer: FinanceSameWayAnswer,
  max: number,
  today: string,
  leaveOut: ReadonlySet<string> = new Set(),
): Promise<FinanceSameWay | null> {
  const biz = await sureAnswerBusiness(db, source.adminId);
  if (!biz) return null;
  const tax = lineTax(source, biz);
  if (tax === undefined) return null;
  const all = (await candidatesFor(db, burrowId, source, answer, biz, tax, today)).filter(
    (c) => !leaveOut.has(c.row.id),
  );
  if (all.length === 0) return null;
  return {
    bankLineId: source.id,
    name: source.counterpartyName?.trim().slice(0, 200) || null,
    answer,
    tax,
    bankLineIds: all.slice(0, max).map((c) => c.row.id),
    waiting: all.length,
  };
}

/**
 * After the owner's answer to one line: the others that may take it, if any, while it is on that line. `today` is the
 * box's day.
 */
export async function sameWayOffer(
  db: Reader,
  burrowId: string,
  bankLineId: string,
  body: FinanceBankAnswerBody,
  today: string,
  max = FINANCE_SAME_WAY_MAX,
): Promise<FinanceSameWay | null> {
  const answer = sameWayAnswerOf(body);
  if (!answer) return null;
  const [source] = await db
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.burrowId, burrowId), eq(financeBankLines.id, bankLineId)));
  if (!source || !(await inEffect(db, source, answer))) return null;
  return offerFor(db, burrowId, source, answer, max, today);
}

/** An answer to one line, and the offer for its party's others. */
export interface AnsweredWithSameWay {
  line: BankLineRow;
  proposal: ProposalRow;
  sameWay: FinanceSameWay | null;
}

/**
 * `command` (the answer to one line) that also makes the offer, in its own transaction under the write lock, read from
 * the draft it saved. It is the same command to the pipeline (its name, input and key), so it records, asks and
 * refuses as the answer alone does.
 */
export function withSameWayOffer<S extends z.ZodType<{ bankLineId: string; body: FinanceBankAnswerBody }>>(
  command: CommandDef<S, { line: BankLineRow; proposal: ProposalRow }>,
): CommandDef<S, AnsweredWithSameWay> {
  return {
    name: command.name,
    schema: command.schema,
    ...(command.requiredKey ? { requiredKey: command.requiredKey } : {}),
    async apply(tx, ctx, input) {
      const out = await command.apply(tx, ctx, input);
      const sameWay = await sameWayOffer(
        tx,
        ctx.burrow.id,
        input.bankLineId,
        input.body,
        dayIn(ctx.now, ctx.burrow.timeZone),
      );
      return { ...out, sameWay };
    },
  };
}

/** A refusal's code and reason, as the apps' words read them. */
export function refusalOf(bankLineId: string, error: unknown): FinanceSameWayRefusal {
  if (error instanceof ApiError) {
    const details = (error.extra.details ?? {}) as JsonObject;
    const code = typeof details.code === 'string' ? details.code : error.code;
    const reason = typeof details.reason === 'string' ? details.reason : null;
    return { bankLineId, code: code.slice(0, 60), reason: reason?.slice(0, 80) ?? null };
  }
  return { bankLineId, code: 'failed', reason: null };
}

export const financeBankAnswerSame = financeCommand({
  name: 'finance_bank_answer_same',
  schema: z.object({
    bankLineId: FinanceBankLineId,
    answer: FinanceSameWayAnswer,
    bankLineIds: z.array(FinanceBankLineId).min(1).max(FINANCE_SAME_WAY_MAX),
    /** A smaller bound for the next offer, for tests. */
    max: z.number().int().min(1).max(FINANCE_SAME_WAY_MAX).optional(),
  }),
  // Only the owner's own yes: the assistant has no form of it.
  async apply(tx, ctx: ApplyContext, input, { ownerId }): Promise<FinanceSameWayDone> {
    const [source] = await tx
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.burrowId, ctx.burrow.id), eq(financeBankLines.id, input.bankLineId)))
      .for('update');
    // An offer left on screen after the answer was taken back would give the others an answer the owner no longer
    // gives: they answer again and get a fresh offer.
    if (!source || !(await inEffect(tx, source, input.answer)))
      throw financeError('not_ready', 'This payment changed since you answered it. Answer it again first.', {
        reason: 'same_way_changed',
      });
    const biz = await sureAnswerBusiness(tx, source.adminId);
    const tax = biz ? lineTax(source, biz) : undefined;
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    // Chosen under the box's write lock among those the offer listed: one answered, set aside, booked or left to a
    // document or receipt since is not among them, and one that arrived since waits for its own yes.
    const chosen =
      biz && tax !== undefined
        ? await candidatesFor(tx, ctx.burrow.id, source, input.answer, biz, tax, today, input.bankLineIds)
        : [];
    let done = 0;
    const refused: FinanceSameWayRefusal[] = [];
    for (const { row, body } of chosen) {
      // Each as the owner's own answer to it alone: its checks run before anything is written, so a refusal leaves the
      // line as it was and the others go on.
      try {
        await applyBankLineAnswer(tx, ctx, { bankLineId: row.id, body }, ownerId);
        done++;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        refused.push(refusalOf(row.id, error));
      }
    }
    const next = await offerFor(
      tx,
      ctx.burrow.id,
      source,
      input.answer,
      input.max ?? FINANCE_SAME_WAY_MAX,
      today,
      new Set(refused.map((r) => r.bankLineId)),
    );
    return next ? { done, refused, left: next.waiting, next } : { done, refused, left: 0 };
  },
});
