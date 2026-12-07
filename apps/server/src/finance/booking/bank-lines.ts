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
 * Then a payment that surely pays a booked invoice is booked with it (`sure-pairs.ts`), a tax payment whose answer is
 * certain is booked on it (`sure-taxes.ts`), and the owner's rules answer and book what still waits of their parties
 * (`payment-rules.ts`).
 *
 * The owner can also ask for a draft (`bank.act` `propose`): the same match, and the suspense account when nothing is
 * sure, for the owner to change before approving.
 */
import { type AccountRole, type DraftOrigin, newId, type ProposalLine } from '@whombat/core';
import {
  addDays,
  type BankLineFacts,
  type BookingMissing,
  buildPaymentProposal,
  canHoldBankAccount,
  type FxChoice,
  isFxRate,
  proposalLine,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, lte, ne, not, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeDossiers,
  financeEntries,
  financeLines,
  financeModule,
  financePeriods,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { badRequest } from '../../lib/errors';
import type { Services } from '../../services';
import {
  isOwnAccountLine,
  type OwnBankAccount,
  otherOwnAccount,
  ownBankAccounts,
} from '../bank/own-accounts';
import { OWN_TRANSFER_WINDOW_DAYS } from '../bank/own-transfers';
import { closeQuestions } from '../documents/questions';
import { emitFinanceHook, onFinanceHook } from '../hooks';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import { endLineHold } from '../receipts/holds';
import type { ProposalRow } from '../views';
import { storeDraftProposal } from './drafts';
import {
  type BookingChart,
  bookingChart,
  dayBlockedReason,
  lineAfterBusinessEnd,
  type OpenItemRow,
  openItems,
  type PostingBounds,
  postingBounds,
} from './facts';
import { bankCostsLines, decideBankLine } from './match';
import { bookByRules } from './payment-rules';
import { applyReservations, clampTowardZero, loadItemReservations } from './reservations';
import { fullyReservedSettledItems, type SettledItemFacts, settledItems, twoYearsBefore } from './settled';
import { bookSurePairs } from './sure-pairs';
import { bookSureTaxes } from './sure-taxes';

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
    transactionCount: row.transactionCount,
  };
}

/**
 * The ledger account a bank account's lines book on, while it is still money in the bank (an asset with the bank role
 * or none): one a chart edit made something else has no code, so no draft is made on it.
 */
export function ledgerCodeForBankAccount(chart: BookingChart, accountId: string): string | null {
  const account = chart.byId.get(accountId);
  return account && canHoldBankAccount({ type: account.type, role: account.role as AccountRole | null })
    ? account.code
    : null;
}

async function bankAccountCode(tx: Tx, chart: BookingChart, bankAccountId: string): Promise<string | null> {
  const [row] = await tx
    .select({ accountId: financeBankAccounts.accountId })
    .from(financeBankAccounts)
    .where(eq(financeBankAccounts.id, bankAccountId));
  return row ? ledgerCodeForBankAccount(chart, row.accountId) : null;
}

/** One administration's facts for matching, read once per command. */
interface AdminMatching {
  chart: BookingChart;
  items: OpenItemRow[];
  settled: SettledItemFacts[];
  ownAccounts: OwnBankAccount[];
  bounds: PostingBounds;
  bankCodes: Map<string, string | null>;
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
  const bankCode = own.bankCodes.has(line.bankAccountId)
    ? (own.bankCodes.get(line.bankAccountId) ?? null)
    : await bankAccountCode(tx, chart, line.bankAccountId);
  if (!bankCode) return { kind: 'none', missing: ['role:bank'] };
  const ownAccount = isOwnAccountLine(line, own.ownAccounts);
  const decision = decideBankLine(facts, own.items, others, { settled: own.settled, ownAccount });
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

  // Money between two of the business's own accounts goes through `transit`, as *Own transfer* books it.
  if (ownAccount && !options.fallback) {
    const transfer = await ownTransferLines(tx, line, own, bankCode);
    if (!transfer) return { kind: 'none' };
    return {
      kind: 'draft',
      proposal: await store(transfer.lines, {
        counterpartyId: null,
        invoiceNumber: null,
        description: transfer.description,
        origin: { kind: 'own_transfer' },
      }),
    };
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
  if (item) {
    const before = item.open;
    item.open = clampTowardZero(item.open, built.applied);
    if (before !== 0 && item.open === 0) {
      own.settled.push({
        administrationId: item.administrationId,
        itemRef: item.itemRef,
        side: item.side,
        counterpartyId: item.counterpartyId,
        counterpartyName: item.counterpartyName,
        counterpartyIbans: item.counterpartyIbans ?? [],
        invoiceNumber: item.invoiceNumber,
        paymentReference: item.paymentReference ?? null,
        currency: item.currency,
        original: Math.abs(before),
        lastDate: null,
      });
    }
  }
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
 * The draft of one leg of a transfer between two of the business's own accounts: bank ↔ `transit` with VAT `none`, as
 * *Own transfer* books it, so the two legs meet on `transit`. Null (the line waits for the owner as before) when the line
 * isn't in the books' currency, `transit` isn't one open account on its day, or the other leg's booking or draft already
 * books this side (an entry or draft between the two bank accounts directly, within five days): that would count the
 * money twice. The other leg booked or drafted through `transit` is the pair this one completes.
 */
async function ownTransferLines(
  tx: Tx,
  line: BankLineRow,
  own: AdminMatching,
  bankCode: string,
): Promise<{ lines: ProposalLine[]; description: string } | null> {
  const { chart } = own;
  const other = otherOwnAccount(line, own.ownAccounts);
  if (!other || line.currency !== chart.administration.baseCurrency || line.amount === 0) return null;
  const day = line.bookingDate;
  const transits = chart.accounts.filter(
    (a) =>
      a.role === 'transit' &&
      (!a.activeFrom || a.activeFrom <= day) &&
      (!a.activeUntil || a.activeUntil >= day),
  );
  const transit = transits.length === 1 ? transits[0] : undefined;
  if (!transit) return null;
  const mine = chart.byCode.get(bankCode);
  if (!mine) return null;
  const legs = await tx
    .select({
      id: financeBankLines.id,
      status: financeBankLines.status,
      proposalId: financeBankLines.proposalId,
    })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.bankAccountId, other.id),
        eq(financeBankLines.amount, -line.amount),
        gte(financeBankLines.bookingDate, addDays(day, -OWN_TRANSFER_WINDOW_DAYS)),
        lte(financeBankLines.bookingDate, addDays(day, OWN_TRANSFER_WINDOW_DAYS)),
        inArray(financeBankLines.status, ['proposed', 'booked']),
      ),
    );
  const drafted = legs.flatMap((l) => (l.status === 'proposed' && l.proposalId ? [l.proposalId] : []));
  const booked = legs.flatMap((l) => (l.status === 'booked' ? [l.id] : []));
  const [drafts, legEntries] = await Promise.all([
    drafted.length === 0
      ? []
      : tx
          .select({ lines: financeProposals.lines })
          .from(financeProposals)
          .where(
            and(
              inArray(financeProposals.id, drafted),
              inArray(financeProposals.status, ['draft', 'approved']),
            ),
          ),
    booked.length === 0
      ? []
      : tx
          .select({ entryId: financeLines.entryId })
          .from(financeLines)
          .where(inArray(financeLines.bankLineId, booked)),
  ]);
  const entryIds = [...new Set(legEntries.map((e) => e.entryId))];
  const postedHere =
    entryIds.length === 0
      ? []
      : await tx
          .select({ id: financeLines.id })
          .from(financeLines)
          .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
          .where(
            and(
              inArray(financeLines.entryId, entryIds),
              eq(financeLines.accountId, mine.id),
              isNull(financeLines.bankLineId),
              isNull(financeEntries.reversesEntryId),
              sql`not exists (select 1 from finance_entries r where r.reverses_entry_id = ${financeEntries.id})`,
            ),
          )
          .limit(1);
  if (postedHere.length > 0) return null;
  // A draft of the other leg books this side when it has a line on this bank's account that isn't its own bank line.
  const legIds = new Set(legs.map((l) => l.id));
  if (
    drafts.some((d) =>
      d.lines.some((l) => l.accountCode === bankCode && !(l.bankLineId && legIds.has(l.bankLineId))),
    )
  )
    return null;
  const description =
    [line.counterpartyName?.trim(), line.description.trim()].filter(Boolean).join(' · ').slice(0, 200) ||
    'Own transfer';
  return {
    description,
    lines: [
      proposalLine(bankCode, line.amount, { description, vatCode: 'none', bankLineId: line.id }),
      proposalLine(transit.code, -line.amount, { description, vatCode: 'none' }),
    ],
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
  minDate: string | null = null,
  exceptBankLineId: string | null = null,
): Promise<{ byAdmin: Map<string, AdminMatching>; all: OpenItemRow[] }> {
  const uniqueAdmins = [...new Set(adminIds)];
  const admins = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  const [raw, ownAccountsByAdmin, boundsByAdmin, settledAll] = await Promise.all([
    openItems(
      tx,
      admins.map((a) => a.id),
    ),
    ownBankAccounts(tx, uniqueAdmins),
    postingBounds(tx, uniqueAdmins),
    settledItems(tx, uniqueAdmins, minDate ? { since: twoYearsBefore(minDate) } : {}),
  ]);
  // What pending drafts already take is left out of every business's items, the other-business search's included; a
  // draft about a line after its business stopped is hidden from To do, so it takes nothing here.
  const reservations = await loadItemReservations(tx, burrowId, raw, {
    exceptBankLineId,
    withoutLinesAfterStop: true,
  });
  const all = applyReservations(raw, reservations);
  const byAdmin = new Map<string, AdminMatching>();
  for (const adminId of uniqueAdmins) {
    const chart = await bookingChart(tx, burrowId, adminId);
    const bounds = boundsByAdmin.get(adminId) ?? {
      startDate: chart.administration.startDate,
      closedMonths: new Set<string>(),
    };
    const items = all.filter((i) => i.administrationId === adminId);
    const settled = [
      ...settledAll.filter((s) => s.administrationId === adminId),
      ...fullyReservedSettledItems(
        raw.filter((i) => i.administrationId === adminId),
        items,
      ),
    ];
    const ownAccounts = ownAccountsByAdmin.get(adminId) ?? [];
    const bankCodes = new Map<string, string | null>(
      ownAccounts.map((ba) => [ba.id, ledgerCodeForBankAccount(chart, ba.accountId)]),
    );
    byAdmin.set(adminId, { chart, items, settled, ownAccounts, bounds, bankCodes });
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
    const unbooked = lines.filter((l) => !drafted.has(l.id));
    // Skip lines dated before the business's first day, after its end day, or in a closed month; they are still marked looked-at below.
    const boundsByAdmin = await postingBounds(
      tx,
      unbooked.map((l) => l.adminId),
    );
    const todo = unbooked.filter((l) => {
      const bounds = boundsByAdmin.get(l.adminId);
      return (
        !bounds ||
        (dayBlockedReason(l.bookingDate, bounds) === null && !lineAfterBusinessEnd(l.bookingDate, bounds))
      );
    });
    const proposalIds: string[] = [];
    const questionIds: string[] = [];
    const touched = new Set<string>();
    const asked = new Set<string>();
    if (todo.length > 0) {
      const minDate = todo.reduce(
        (earliest, l) => (l.bookingDate < earliest ? l.bookingDate : earliest),
        todo[0]?.bookingDate as string,
      );
      const { byAdmin, all } = await matchingFacts(
        tx,
        ctx.burrow.id,
        todo.map((l) => l.adminId),
        minDate,
      );
      const othersByAdmin = new Map<string, OpenItemRow[]>();
      for (const adminId of byAdmin.keys()) {
        othersByAdmin.set(
          adminId,
          all.filter((i) => i.administrationId !== adminId),
        );
      }
      for (const line of todo) {
        const own = byAdmin.get(line.adminId);
        if (!own) continue;
        const others = othersByAdmin.get(line.adminId) ?? [];
        const out = await bookLine(tx, ctx, line, own, others, { madeBy: 'rule', fallback: false });
        if (out.kind === 'draft') {
          await tx
            .update(financeBankLines)
            .set({ status: 'proposed', proposalId: out.proposal.id, updatedAt: ctx.now })
            .where(eq(financeBankLines.id, line.id));
          // Paired with what it surely pays: a receipt added to the line lets it go.
          await endLineHold(tx, ctx, line.id, ownerId, line.adminId);
          proposalIds.push(out.proposal.id);
          touched.add(line.adminId);
        } else if (out.kind === 'question' && out.questionId) {
          questionIds.push(out.questionId);
          asked.add(out.adminId);
        }
      }
    }
    // A payment that surely pays a booked invoice is booked with it first, as one press in To do would (pairing comes
    // before a rule), then a tax payment whose answer is certain; then the owner's rules book what is left, in this same
    // step: a stop in between can't leave a payment looked at without its pair, its tax answer or its rule.
    const paired = await bookSurePairs(tx, ctx, { lineIds: todo.map((l) => l.id) }, ownerId);
    const sureTaxes = await bookSureTaxes(tx, ctx, { lineIds: todo.map((l) => l.id) }, ownerId);
    const ruleBooked = await bookByRules(
      tx,
      ctx,
      todo.map((l) => l.id),
      ownerId,
    );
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
      if (asked.size > 0 || touched.size > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { proposalIds, questionIds, skipped, ruleBooked, paired, sureTaxes };
  },
});

/**
 * The `bankLinesStored` listener: matches in chunks, signed by Finance's signer; each chunk's matching lets the owner's
 * rules book what it left (`payment-rules.ts`).
 */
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

/** The most unmatched open-day lines one catch-up looks at, so a box with many can't hold up the server's start. */
const STRANDED_MAX = 1000;
/** Cap on how many pre-start or closed-month unmarked lines one catch-up stamps looked-at per pass. */
const BLOCKED_STAMP_MAX = 5000;

/**
 * Bank lines an import stored that matching never looked at, on boxes with Finance on (with `burrowId`, only that
 * box's): a restart between a chunk's commit and its hand-off, a hand-off that failed, or one the switch refused.
 * Lines before the business's first day or in a closed month never fill the `STRANDED_MAX` queue for open lines:
 * open-day lines are queued first, and any unmarked pre-start or closed-month lines are stamped looked-at after them.
 */
export async function matchStrandedBankLines(services: Services, burrowId?: string): Promise<number> {
  const l = financeBankLines;
  const inClosedMonth = sql`exists (
    select 1 from ${financePeriods} p
    where p.admin_id = ${l.adminId} and p.status = 'closed'
      and ${l.bookingDate} between p.starts_on and p.ends_on)`;
  const baseWhere = [
    eq(financeModule.enabled, true),
    ...(burrowId ? [eq(l.burrowId, burrowId)] : []),
    eq(l.status, 'new'),
    eq(l.updatedAt, l.createdAt),
  ];
  const [openStranded, blockedStranded] = await Promise.all([
    services.db
      .select({ id: l.id, burrowId: l.burrowId })
      .from(l)
      .innerJoin(financeModule, eq(financeModule.burrowId, l.burrowId))
      .innerJoin(financeAdministrations, eq(financeAdministrations.id, l.adminId))
      .where(
        and(
          ...baseWhere,
          gte(l.bookingDate, financeAdministrations.startDate),
          or(isNull(financeAdministrations.endedOn), lte(l.bookingDate, financeAdministrations.endedOn)),
          not(inClosedMonth),
        ),
      )
      .orderBy(asc(l.createdAt), asc(l.id))
      .limit(STRANDED_MAX),
    services.db
      .select({ id: l.id, burrowId: l.burrowId })
      .from(l)
      .innerJoin(financeModule, eq(financeModule.burrowId, l.burrowId))
      .innerJoin(financeAdministrations, eq(financeAdministrations.id, l.adminId))
      .where(
        and(
          ...baseWhere,
          or(
            sql`${l.bookingDate} < ${financeAdministrations.startDate}`,
            sql`${financeAdministrations.endedOn} is not null and ${l.bookingDate} > ${financeAdministrations.endedOn}`,
            inClosedMonth,
          ),
        ),
      )
      .orderBy(asc(l.createdAt), asc(l.id))
      .limit(BLOCKED_STAMP_MAX),
  ]);
  const byBurrow = new Map<string, string[]>();
  for (const line of [...openStranded, ...blockedStranded])
    byBurrow.set(line.burrowId, [...(byBurrow.get(line.burrowId) ?? []), line.id]);
  for (const [box, bankLineIds] of byBurrow)
    services.background.serial(`finance-hook:${box}`, 'finance stranded bank lines', () =>
      matchStoredBankLines(services, { burrowId: box, bankLineIds }),
    );
  return openStranded.length + blockedStranded.length;
}

/**
 * Hands `new` bank lines in a newly open date range (`[from, to]`, excluding any still-closed months) to matching and
 * clears their looked-at mark (`updated_at = created_at`) inside the reopening or start-date-change command, only on
 * lines that never had a draft the owner rejected or reversed (or a live draft). If the server stops before the hook
 * runs, the catch-up (`matchStrandedBankLines`) still finds them.
 */
export async function reopenBankLinesForMatching(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'background' | 'services'>,
  adminId: string,
  range: { from: string; to?: string | null },
): Promise<string[]> {
  if (range.to && range.from > range.to) return [];
  const closed = await tx
    .select({ startsOn: financePeriods.startsOn, endsOn: financePeriods.endsOn })
    .from(financePeriods)
    .where(and(eq(financePeriods.adminId, adminId), eq(financePeriods.status, 'closed')));
  const inClosed =
    closed.length > 0
      ? not(
          or(
            ...closed.map((p) =>
              and(gte(financeBankLines.bookingDate, p.startsOn), lte(financeBankLines.bookingDate, p.endsOn)),
            ),
          ) as NonNullable<ReturnType<typeof or>>,
        )
      : undefined;
  const reopened = await tx
    .update(financeBankLines)
    .set({ updatedAt: financeBankLines.createdAt })
    .where(
      and(
        eq(financeBankLines.burrowId, ctx.burrow.id),
        eq(financeBankLines.adminId, adminId),
        eq(financeBankLines.status, 'new'),
        isNull(financeBankLines.proposalId),
        gte(financeBankLines.bookingDate, range.from),
        ...(range.to ? [lte(financeBankLines.bookingDate, range.to)] : []),
        ...(inClosed ? [inClosed] : []),
        // Lines that had a draft rejected by the owner, posted (and later reversed), or still live stay untouched.
        sql`not exists (select 1 from ${financeProposals} p where p.bank_line_id = ${financeBankLines.id} and p.status in ('rejected', 'posted', 'draft', 'approved'))`,
      ),
    )
    .returning({ id: financeBankLines.id });
  const ids = reopened.map((r) => r.id);
  if (ids.length > 0) emitFinanceHook(ctx, 'bankLinesStored', { burrowId: ctx.burrow.id, bankLineIds: ids });
  return ids;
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
  const { byAdmin } = await matchingFacts(tx, ctx.burrow.id, [line.adminId], line.bookingDate, line.id);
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
