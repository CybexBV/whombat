/**
 * Draft bookings from bank lines (docs/architecture/finance.md). When an import says new lines arrived
 * (`bankLinesStored`), each `new` line is matched with the open items (`match.ts`):
 *
 * - a sure match with an item of its own administration gets a `bank` draft against that item's receivable or
 *   payable, with the same `item_ref`, so a partial payment leaves the rest open, a refund settles a credit, and a
 *   payment beyond what is open puts the rest on suspense;
 * - the bank's own costs get a draft on the costs account;
 * - a sure match with another administration's invoice keeps the invoice where it is and raises the question
 *   `paid_by_other` there; the line waits for the owner;
 * - anything less sure waits for the owner as `new`.
 *
 * A line with a draft is `proposed`; approving the draft makes it `booked`. Running twice drafts nothing new: only a
 * `new` line is matched, and a question already open isn't asked again. Matching marks every line it looked at (its
 * `updated_at` moves past `created_at`), so a line a restart or a failed hand-off left unmatched is found again
 * (`matchStrandedBankLines`, at the server's start and every hour).
 *
 * The owner can also ask for a draft (`bank.act` `propose`): the same match, and the suspense account when nothing is
 * sure, for the owner to change before approving.
 */
import { type AccountRole, type DraftOrigin, newId, type ProposalLine } from '@whombat/core';
import {
  addMinor,
  type BankLineFacts,
  type BookingMissing,
  buildPaymentProposal,
  canHoldBankAccount,
  type FxChoice,
  isFxRate,
  MoneyRangeError,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeDossiers,
  financeModule,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { badRequest } from '../../lib/errors';
import type { Services } from '../../services';
import { closeQuestions } from '../documents/questions';
import { onFinanceHook } from '../hooks';
import { isBankBooking } from '../ledger/problems';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import type { ProposalRow } from '../views';
import { storeDraftProposal } from './drafts';
import { type BookingChart, bookingChart, type OpenItemRow, openItems } from './facts';
import { bankCostsLines, decideBankLine, lessPending } from './match';

export type BankLineRow = typeof financeBankLines.$inferSelect;

/** Lines per command: matching is in memory, so a chunk of this size commits in well under a second. */
const CHUNK = 100;

export function bankLineFacts(row: BankLineRow): BankLineFacts {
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

/**
 * What draft payments of an administration already take of each item, in the item's direction. A payment is a bank
 * line's draft, whatever kind it was saved as (the same rule approving checks open items by). The drafts of
 * `exceptBankLineId` don't count: a line drafted again is matched against what is open without the draft it replaces.
 */
async function pendingPayments(
  tx: Tx,
  adminId: string,
  items: readonly OpenItemRow[],
  exceptBankLineId: string | null,
): Promise<Map<string, number>> {
  const sides = new Map(items.map((i) => [i.itemRef, i.side]));
  const drafts = await tx
    .select({
      kind: financeProposals.kind,
      bankLineId: financeProposals.bankLineId,
      lines: financeProposals.lines,
    })
    .from(financeProposals)
    .where(and(eq(financeProposals.adminId, adminId), eq(financeProposals.status, 'draft')));
  const pending = new Map<string, number>();
  const settled = new Set<string>();
  for (const draft of drafts) {
    if (exceptBankLineId && draft.bankLineId === exceptBankLineId) continue;
    if (!isBankBooking(draft, draft.lines)) continue;
    for (const l of draft.lines) {
      const side = l.itemRef ? sides.get(l.itemRef) : undefined;
      if (!side || !l.itemRef) continue;
      const settles = side === 'receivable' ? l.credit - l.debit : l.debit - l.credit;
      // Drafts past what a number holds to the cent can't say what is left open: the item is taken as settled, so
      // matching proposes nothing more against it.
      try {
        pending.set(l.itemRef, addMinor(pending.get(l.itemRef) ?? 0, settles));
      } catch (error) {
        if (!(error instanceof MoneyRangeError)) throw error;
        settled.add(l.itemRef);
      }
    }
  }
  for (const ref of settled) pending.set(ref, items.find((i) => i.itemRef === ref)?.open ?? 0);
  return pending;
}

/**
 * The ledger account a bank account's lines book on, while it is still money in the bank (an asset with the bank role
 * or none): one a chart edit made something else has no code, so no draft is made on it.
 */
async function bankAccountCode(tx: Tx, chart: BookingChart, bankAccountId: string): Promise<string | null> {
  const [row] = await tx
    .select({ accountId: financeBankAccounts.accountId })
    .from(financeBankAccounts)
    .where(eq(financeBankAccounts.id, bankAccountId));
  const account = row ? chart.byId.get(row.accountId) : undefined;
  return account && canHoldBankAccount({ type: account.type, role: account.role as AccountRole | null })
    ? account.code
    : null;
}

/** One administration's facts for matching, read once per command. */
interface AdminMatching {
  chart: BookingChart;
  items: OpenItemRow[];
}

type Outcome =
  | { kind: 'draft'; proposal: ProposalRow }
  | { kind: 'question'; questionId: string | null; adminId: string }
  | { kind: 'none'; missing?: BookingMissing[] };

/**
 * Builds and stores the draft for a line, or raises `paid_by_other`. `fallback` books an unsure line on the suspense
 * account (the owner asked for a draft) instead of leaving it.
 */
async function bookLine(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  line: BankLineRow,
  own: AdminMatching,
  others: readonly OpenItemRow[],
  options: { madeBy: ProposalRow['madeBy']; fallback: boolean; fx?: FxChoice | null },
): Promise<Outcome> {
  const { chart } = own;
  const facts = bankLineFacts(line);
  const bankCode = await bankAccountCode(tx, chart, line.bankAccountId);
  if (!bankCode) return { kind: 'none', missing: ['role:bank'] };
  const decision = decideBankLine(facts, own.items, others);
  const store = (
    lines: ProposalLine[],
    extra: {
      counterpartyId: string | null;
      invoiceNumber: string | null;
      description: string;
      origin: DraftOrigin;
    },
  ) =>
    storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: chart.administration.id,
        kind: 'bank',
        entryDate: line.bookingDate,
        description: extra.description,
        lines,
        madeBy: options.madeBy,
        origin: extra.origin,
        linesBy: 'rule',
        bankLineId: line.id,
        counterpartyId: extra.counterpartyId,
        invoiceNumber: extra.invoiceNumber,
      },
      ctx.now,
    );

  if (decision.kind === 'bank_costs') {
    const costs = chart.role('bank_costs');
    const foreign = line.currency !== chart.administration.baseCurrency;
    if (costs && !foreign) {
      const lines = bankCostsLines({
        line: facts,
        bankAccountCode: bankCode,
        costsAccountCode: costs.code,
        costsVatCode: costs.defaultVatCode,
      });
      const description = (line.description || line.counterpartyName || '').slice(0, 200);
      return {
        kind: 'draft',
        proposal: await store(lines, {
          counterpartyId: null,
          invoiceNumber: null,
          description,
          origin: { kind: 'bank_fee' },
        }),
      };
    }
  }

  if (decision.kind === 'other_administration' && !options.fallback) {
    return { kind: 'question', ...(await askPaidByOther(tx, ctx, decision.item, line.id)) };
  }

  const item = decision.kind === 'item' ? decision.item : null;
  if (!item && !options.fallback) return { kind: 'none' };
  const built = buildPaymentProposal({
    bankLine: facts,
    bankAccountCode: bankCode,
    item,
    accounts: chart.booking,
    baseCurrency: chart.administration.baseCurrency,
    fx: options.fx ?? null,
  });
  if (!built.ok) return { kind: 'none', missing: built.missing };
  if (item) item.open -= built.applied;
  return {
    kind: 'draft',
    proposal: await store(built.lines, {
      counterpartyId: built.counterpartyId,
      invoiceNumber: built.invoiceNumber,
      description: built.description,
      origin: item ? { kind: 'match' } : { kind: 'fallback' },
    }),
  };
}

/**
 * The question `paid_by_other` on the invoice's own administration, naming the bank line that paid it: on its dossier
 * when the item came from one (asked once per dossier while it is open), else once per bank line.
 */
async function askPaidByOther(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  item: OpenItemRow,
  bankLineId: string,
): Promise<{ questionId: string | null; adminId: string }> {
  const adminId = item.administrationId;
  const [dossier] = item.dossierId
    ? await tx
        .select({ id: financeDossiers.id, version: financeDossiers.version })
        .from(financeDossiers)
        .where(eq(financeDossiers.id, item.dossierId))
    : [];
  const [open] = await tx
    .select({ id: financeQuestions.id })
    .from(financeQuestions)
    .where(
      and(
        eq(financeQuestions.burrowId, ctx.burrow.id),
        eq(financeQuestions.adminId, adminId),
        eq(financeQuestions.reason, 'paid_by_other'),
        eq(financeQuestions.status, 'open'),
        dossier
          ? eq(financeQuestions.dossierId, dossier.id)
          : and(isNull(financeQuestions.dossierId), eq(financeQuestions.bankLineId, bankLineId)),
      ),
    );
  if (open) return { questionId: null, adminId };
  const id = newId('financeQuestion');
  const inserted = await tx
    .insert(financeQuestions)
    .values({
      id,
      burrowId: ctx.burrow.id,
      dossierId: dossier?.id ?? null,
      adminId,
      reason: 'paid_by_other',
      status: 'open',
      dossierVersion: dossier?.version ?? null,
      bankLineId,
      createdAt: ctx.now,
    })
    .onConflictDoNothing()
    .returning({ id: financeQuestions.id });
  return { questionId: inserted[0]?.id ?? null, adminId };
}

/**
 * Once the owner booked a bank line or set it aside, the questions about it (`paid_by_other`) are answered: the owner
 * decided what the payment is. Returns the administrations whose questions changed.
 */
export async function settleBankLineQuestions(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'emit' | 'actor'>,
  bankLineId: string,
  answer: 'booked' | 'ignored',
): Promise<string[]> {
  const open = await tx
    .select()
    .from(financeQuestions)
    .where(and(eq(financeQuestions.bankLineId, bankLineId), eq(financeQuestions.status, 'open')));
  const closed = await closeQuestions(tx, ctx, open, { by: ctx.actor.id, answer: { bankLine: answer } });
  return [...new Set(closed.flatMap((q) => (q.adminId ? [q.adminId] : [])))];
}

/**
 * Reads what matching needs for the administrations of some lines, and the other administrations' items.
 * `exceptBankLineId`: a line drafted again, whose own draft takes nothing of the items it is matched with.
 */
async function matchingFacts(
  tx: Tx,
  burrowId: string,
  adminIds: readonly string[],
  exceptBankLineId: string | null = null,
): Promise<{ byAdmin: Map<string, AdminMatching>; all: OpenItemRow[] }> {
  const admins = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  const all = await openItems(
    tx,
    admins.map((a) => a.id),
  );
  const byAdmin = new Map<string, AdminMatching>();
  for (const adminId of new Set(adminIds)) {
    const chart = await bookingChart(tx, burrowId, adminId);
    const mine = all.filter((i) => i.administrationId === adminId);
    const items = lessPending(mine, await pendingPayments(tx, adminId, mine, exceptBankLineId));
    byAdmin.set(adminId, { chart, items });
  }
  return { byAdmin, all };
}

export const financeMatchBankLines = financeCommand({
  name: 'finance_match_bank_lines',
  schema: z.object({ bankLineIds: z.array(z.string().min(1).max(64)).min(1).max(CHUNK) }),
  async apply(tx, ctx, input, { ownerId }) {
    const lines = await tx
      .select()
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.burrowId, ctx.burrow.id),
          inArray(financeBankLines.id, input.bankLineIds),
          eq(financeBankLines.status, 'new'),
        ),
      )
      .orderBy(financeBankLines.bookingDate, financeBankLines.id)
      .for('update');
    // A line that has a draft already (made by the owner while it was still `new`) keeps it.
    const drafted = new Set(
      (
        await tx
          .select({ id: financeProposals.bankLineId })
          .from(financeProposals)
          .where(
            and(
              inArray(financeProposals.bankLineId, input.bankLineIds),
              ne(financeProposals.status, 'superseded'),
              ne(financeProposals.status, 'rejected'),
            ),
          )
      ).map((r) => r.id),
    );
    const todo = lines.filter((l) => !drafted.has(l.id));
    const { byAdmin, all } = await matchingFacts(
      tx,
      ctx.burrow.id,
      todo.map((l) => l.adminId),
    );
    const proposalIds: string[] = [];
    const questionIds: string[] = [];
    const touched = new Set<string>();
    const asked = new Set<string>();
    for (const line of todo) {
      const own = byAdmin.get(line.adminId);
      if (!own) continue;
      const others = all.filter((i) => i.administrationId !== line.adminId);
      const out = await bookLine(tx, ctx, line, own, others, { madeBy: 'rule', fallback: false });
      if (out.kind === 'draft') {
        await tx
          .update(financeBankLines)
          .set({ status: 'proposed', proposalId: out.proposal.id, updatedAt: ctx.now })
          .where(eq(financeBankLines.id, line.id));
        proposalIds.push(out.proposal.id);
        touched.add(line.adminId);
      } else if (out.kind === 'question' && out.questionId) {
        questionIds.push(out.questionId);
        asked.add(out.adminId);
      }
    }
    // Every line looked at is matched, with or without an outcome: the catch-up leaves it alone from now on.
    if (lines.length > 0)
      await tx
        .update(financeBankLines)
        .set({
          updatedAt: sql`greatest(${ctx.now.toISOString()}::timestamptz, ${financeBankLines.createdAt} + interval '1 millisecond')`,
        })
        .where(
          and(
            inArray(
              financeBankLines.id,
              lines.map((l) => l.id),
            ),
            eq(financeBankLines.status, 'new'),
            eq(financeBankLines.updatedAt, financeBankLines.createdAt),
          ),
        );
    const skipped = input.bankLineIds.length - proposalIds.length;
    if (proposalIds.length > 0 || questionIds.length > 0) {
      await ctx.emit({
        type: 'finance.drafts_made',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          source: 'bank_lines',
          administrationIds: [...new Set([...touched, ...asked])],
          proposalIds,
          questionIds,
          drafts: proposalIds.length,
          questions: questionIds.length,
          skipped,
        },
      });
      for (const admin of touched) publishFinanceChanged(ctx, ownerId, admin, ['proposals', 'bank']);
      for (const admin of asked) publishFinanceChanged(ctx, ownerId, admin, ['questions']);
      if (asked.size > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { proposalIds, questionIds, skipped };
  },
});

/** The `bankLinesStored` listener: matches in chunks, signed by Finance's signer. */
export async function matchStoredBankLines(
  services: Services,
  event: { burrowId: string; bankLineIds: string[] },
): Promise<{ drafts: number; questions: number }> {
  if (event.bankLineIds.length === 0) return { drafts: 0, questions: 0 };
  const signer = await financeSigner(services, event.burrowId);
  let drafts = 0;
  let questions = 0;
  for (let i = 0; i < event.bankLineIds.length; i += CHUNK) {
    const out = await services.pipeline.commit(
      financeMatchBankLines,
      { bankLineIds: event.bankLineIds.slice(i, i + CHUNK) },
      { burrowId: event.burrowId, actorId: signer },
    );
    if (out.status === 'ok') {
      drafts += out.result.proposalIds.length;
      questions += out.result.questionIds.length;
    }
  }
  return { drafts, questions };
}

/** The most unmatched lines one catch-up looks at, so a box with many can't hold up the server's start. */
const STRANDED_MAX = 1000;

/**
 * Bank lines an import stored that matching never looked at, on boxes with Finance on (with `burrowId`, only that
 * box's): a restart between a chunk's commit and its hand-off, a hand-off that failed, or one the switch refused. A line
 * still untouched since it was stored is one of them; each goes to matching on the box's hand-off queue.
 */
export async function matchStrandedBankLines(services: Services, burrowId?: string): Promise<number> {
  const l = financeBankLines;
  const stranded = await services.db
    .select({ id: l.id, burrowId: l.burrowId })
    .from(l)
    .innerJoin(financeModule, eq(financeModule.burrowId, l.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        ...(burrowId ? [eq(l.burrowId, burrowId)] : []),
        eq(l.status, 'new'),
        eq(l.updatedAt, l.createdAt),
      ),
    )
    .orderBy(asc(l.createdAt), asc(l.id))
    .limit(STRANDED_MAX);
  const byBurrow = new Map<string, string[]>();
  for (const line of stranded) byBurrow.set(line.burrowId, [...(byBurrow.get(line.burrowId) ?? []), line.id]);
  for (const [box, bankLineIds] of byBurrow)
    services.background.serial(`finance-hook:${box}`, 'finance stranded bank lines', () =>
      matchStoredBankLines(services, { burrowId: box, bankLineIds }),
    );
  return stranded.length;
}

export function listenForBankLines(): () => void {
  return onFinanceHook('bankLinesStored', async (services, event) => {
    await matchStoredBankLines(services, event);
  });
}

/**
 * The owner's own request for a draft from a line (`bank.act` `propose`): a sure match or the bank's costs as the rule
 * would, else the suspense account. A line booked already can't get another; one with a draft gets a new one, matched
 * against what is open without the draft it replaces. A line in another currency than the books' is booked at the rate
 * the owner gives (`fxRate`); without one, the rate is what is missing.
 */
export async function proposeForBankLine(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  line: BankLineRow,
  madeBy: ProposalRow['madeBy'],
  fxRate: string | null = null,
): Promise<{ proposal: ProposalRow } | { missing: BookingMissing[] }> {
  if (fxRate !== null && !isFxRate(fxRate)) throw badRequest('The rate must be above zero.');
  // A line that has a draft already is matched as if it had none: the new draft supersedes it.
  const { byAdmin } = await matchingFacts(tx, ctx.burrow.id, [line.adminId], line.id);
  const own = byAdmin.get(line.adminId) as AdminMatching;
  const fx = fxRate === null ? null : { rate: fxRate, source: 'manual' as const };
  const out = await bookLine(tx, ctx, line, own, [], { madeBy, fallback: true, fx });
  if (out.kind !== 'draft') return { missing: out.kind === 'none' ? (out.missing ?? []) : [] };
  await tx
    .update(financeBankLines)
    .set({ status: 'proposed', proposalId: out.proposal.id, updatedAt: ctx.now })
    .where(eq(financeBankLines.id, line.id));
  return { proposal: out.proposal };
}
