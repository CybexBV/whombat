/**
 * What Whombat books by itself on a payment's sure answer (docs/architecture/finance.md, “Quick answers”): a waiting
 * payment whose own words make its answer sure (`sureAnswerOf`, To do's first button) and whose answer Whombat may give
 * without the owner (`booksByItself`) is answered and booked as the owner's press and *Book* would book it
 * (`applyBankLineAnswer`, then *Book all*'s checks), its draft saying Whombat booked it (`madeBy: 'rule'`, origin
 * `bookedBy: 'whombat'`). Those are the tax office's payments (VAT of its period paid or refunded, corporate tax of its
 * year, payroll tax a payroll run covers, dividend tax or payroll tax for the accountant), a net salary for the
 * accountant, and money between the business and an account of its own outside Finance (an own transfer). *Decide
 * later*, a salary a payroll run pays and anything without a sure answer wait for the owner.
 *
 * Payroll tax and a net salary go to the accountant by themselves only for a business that runs no payroll in Whombat
 * (no run in the 13 months before): one that does may book this month's run still, and then the payment pays that run
 * off. A salary to a party that sends the business purchase invoices is never booked by itself: its words may be its
 * name's.
 *
 * It runs with the pairs (`sure-pairs.ts`), after them: in matching's transaction before the owner's rules
 * (`finance_match_bank_lines`), and in matching's hourly catch-up and at the server's start (`bookSureEverywhere`), so
 * the payments that waited on a box before this release book too. The database hands it only the lines that may be sure
 * (the tax office's, a salary word, the business's own name or a bank's savings product), and core's reading decides.
 * A payment answered before (taken back with *Undo*, a draft the owner rejected) is the owner's; one a document or open
 * invoice fits, or a receipt or invoice may be paid by, is the pairing's; a closed month or a day before the books
 * waits. Each payment in a savepoint: one a check refuses stays in To do with its one-press offer, and the others go on.
 */
import {
  booksByItself,
  DUTCH_DIVIDEND_TAX_IBANS,
  DUTCH_TAX_OFFICE_IBANS,
  sureAnswerBody,
  sureAnswerReading,
} from '@whombat/core/finance';
import { and, eq, ilike, inArray, isNull, lt, ne, or, type SQL, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeBankLines } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError } from '../../lib/errors';
import type { BankLineRow } from '../bank/views';
import { dayIn } from '../dates';
import { publishFinanceChanged } from '../module';
import { claimedLines } from '../receipts/asks';
import { applyBankLineAnswer } from './answers-command';
import { approveDraft } from './approve-draft';
import { dayBlockedReason, postingBounds } from './facts';
import { answeredBefore, invoiceSenderFor, invoiceSendersOf } from './payment-facts';
import { answerFacts } from './same-way';
import {
  runsPayroll,
  type SureAnswerBusiness,
  sureAnswerBusinesses,
  sureAnswerOf,
  sureLine,
  sureSetup,
} from './sure-answers';

/** The tax office's accounts, as a line's account reads with its spaces taken out. */
const TAX_OFFICE_IBANS = [...DUTCH_TAX_OFFICE_IBANS, ...DUTCH_DIVIDEND_TAX_IBANS];

/** A name or text with every character but letters and digits taken out, lower case, as the prefilter compares names. */
const bare = (value: SQL | string) => sql`regexp_replace(lower(${value}), '[^a-z0-9]', '', 'g')`;

/**
 * The lines that may have a sure answer Whombat books, as the database can tell cheaply (a wider net than core's
 * reading, which decides): the tax office's (its accounts or its name), money out with a salary word, a party whose
 * name holds the business's own name or legal name, or a bank's savings product without an account number.
 */
function maySureSql(): SQL {
  const l = financeBankLines;
  const a = financeAdministrations;
  return or(
    inArray(sql`upper(regexp_replace(${l.counterpartyIban}, '\\s', '', 'g'))`, TAX_OFFICE_IBANS),
    ilike(l.counterpartyName, '%belastingdienst%'),
    and(lt(l.amount, 0), sql`${l.description} ~* '(salaris|salary|loon|wage)'`),
    sql`exists (select 1 from ${a} where ${a.id} = ${l.adminId} and ${a.formKind} is distinct from 'eenmanszaak'
      and (strpos(${bare(sql`${l.counterpartyName}`)}, nullif(${bare(sql`${a.name}`)}, '')) > 0
        or strpos(${bare(sql`${l.counterpartyName}`)}, nullif(${bare(sql`${a.legalName}`)}, '')) > 0))`,
    and(
      sql`coalesce(btrim(${l.counterpartyIban}), '') = ''`,
      sql`${l.counterpartyName} ~* '(spaarrekening|beleggingsrekening|depositorekening|savings\\s+account|investment\\s+account|deposit\\s+account)'`,
    ),
  ) as SQL;
}

/**
 * The payments of a box that wait with no draft and whose own words make an answer sure (core's `sureAnswerReading`):
 * those matching looked at, or every one. With the businesses they are in.
 */
async function waitingSureLines(
  tx: Tx,
  burrowId: string,
  lineIds: readonly string[] | undefined,
): Promise<{ lines: BankLineRow[]; businesses: Map<string, SureAnswerBusiness> }> {
  const l = financeBankLines;
  const rows = await tx
    .select()
    .from(l)
    .where(
      and(
        eq(l.burrowId, burrowId),
        eq(l.status, 'new'),
        isNull(l.proposalId),
        ne(l.amount, 0),
        ...(lineIds ? [inArray(l.id, [...lineIds])] : []),
        maySureSql(),
      ),
    )
    .orderBy(l.bookingDate, l.id);
  const businesses = await sureAnswerBusinesses(tx, [...new Set(rows.map((r) => r.adminId))]);
  const lines = rows.filter((row) => {
    const biz = businesses.get(row.adminId);
    return biz !== undefined && sureAnswerReading(sureLine(row), sureSetup(biz)) !== null;
  });
  return { lines, businesses };
}

/**
 * Books the payments in `scope` whose sure answer Whombat gives by itself (see the header: the tax office's, a net
 * salary for the accountant, an own transfer), in the caller's transaction.
 */
export async function bookSureTaxes(
  tx: Tx,
  ctx: ApplyContext,
  scope: { lineIds?: readonly string[] },
  ownerId: string,
): Promise<string[]> {
  if (scope.lineIds?.length === 0) return [];
  const burrowId = ctx.burrow.id;
  const { lines, businesses } = await waitingSureLines(tx, burrowId, scope.lineIds);
  if (lines.length === 0) return [];
  const today = dayIn(ctx.now, ctx.burrow.timeZone);
  const adminIds = [...new Set(lines.map((l) => l.adminId))];
  const [before, bounds, answerable, claimed, senders] = await Promise.all([
    answeredBefore(
      tx,
      lines.map((l) => l.id),
    ),
    postingBounds(tx, adminIds),
    Promise.all(
      adminIds.map((a) =>
        answerFacts(
          tx,
          burrowId,
          a,
          lines.filter((l) => l.adminId === a),
        ),
      ),
    ),
    // A payment a receipt or invoice may be paid by is that document's first, as the rules leave it.
    claimedLines(tx, burrowId, lines, today),
    // A salary's party that sends the business purchase invoices may be a supplier whose name reads like one.
    invoiceSendersOf(tx, burrowId, adminIds),
  ]);
  const can = new Map(answerable.flatMap((m) => [...m]));
  const booked: string[] = [];
  const admins = new Set<string>();
  for (const line of lines) {
    const f = can.get(line.id);
    const biz = businesses.get(line.adminId);
    if (before.has(line.id) || claimed.has(line.id) || !f?.canAnswer || f.drafted || f.documentFits || !biz)
      continue;
    const lineBounds = bounds.get(line.adminId);
    if (lineBounds && dayBlockedReason(line.bookingDate, lineBounds)) continue;
    const sure = await sureAnswerOf(tx, burrowId, line, biz, today);
    if (!sure || !booksByItself(sure)) continue;
    // Payroll tax and a salary no run covers are the accountant's by themselves only where the payroll isn't run in
    // Whombat at all: else this month's run may be booked still, and the payment then pays it off.
    if ('tax' in sure && (sure.tax === 'payroll_tax' || sure.tax === 'net_salary')) {
      if (await runsPayroll(tx, biz, line, today)) continue;
    }
    // A salary is never booked by itself to a party that sends the business purchase invoices.
    if ('tax' in sure && sure.tax === 'net_salary' && invoiceSenderFor(senders, line)) continue;
    try {
      // Answered and booked as the owner's press and *Book* would, in one savepoint: a check that refuses takes both
      // back, and the payment waits in To do with its one-press offer.
      await ctx.attempt(async () => {
        const { proposal } = await applyBankLineAnswer(
          tx,
          ctx,
          { bankLineId: line.id, body: sureAnswerBody(sure) },
          ownerId,
          { bookedBy: 'whombat' },
        );
        await approveDraft(
          tx,
          ctx,
          {
            proposalId: proposal.id,
            expectedVersion: proposal.version,
            idempotencyKey: `sure_${proposal.id}`,
            checkAsBookAll: true,
          },
          ownerId,
        );
      });
    } catch (error) {
      if (error instanceof ApiError) continue;
      throw error;
    }
    booked.push(line.id);
    admins.add(line.adminId);
  }
  for (const adminId of admins)
    publishFinanceChanged(ctx, ownerId, adminId, ['bank', 'proposals', 'entries']);
  if (booked.length > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return booked;
}
