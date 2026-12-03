/**
 * Re-matching after bookings (release A2, docs/architecture/finance.md): when an invoice is booked after its payment
 * arrived, the payment that names it is drafted against it, the way the import would have drafted it had the invoice
 * been in the books then. Approving a document says which items it booked (`itemsBooked`); the listener runs
 * `finance_rematch_items`, signed by Finance's signer, which drafts a line only when every one of these holds under the
 * write lock:
 *
 * - the line names the item's invoice number or payment reference strongly (A1's short-reference rule), and the item is
 *   the line's standout among all of the business's open items (open less what pending drafts take);
 * - the item is the standout of no other line still waiting (new or with a draft), found by the item's reference in
 *   their text and by its IBAN with exactly what is open, never by reading the whole backlog;
 * - the line takes no more than is open, is not a CAMT batch, is dated on or after the item, is in the books' currency
 *   in an open month on or after the first day, names none of the business's own accounts and has no open question;
 * - the item has one document (two documents on one item wait for the owner) and no earlier draft of the line named it
 *   (the owner rejected it, put another in its place, or reversed it);
 * - the line waits without a draft, or with only Finance's unedited *For my accountant* or *Decide later* answer, which
 *   the new draft supersedes as *Pays an invoice* would.
 *
 * It never asks anything; a line that misses any of these stays as it is, and *Pays an invoice* lists the item first
 * when the line has its IBAN and exactly its amount. The draft is the matcher's own (`match`, made by rule), so the
 * item checks at approval and the live `look` treat it the same.
 */
import type { DraftOrigin } from '@whombat/core';
import {
  type BankLineFacts,
  bestBankMatch,
  buildPaymentProposal,
  normalizeIban,
} from '@whombat/core/finance';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeBankLines, financeProposals, financeQuestions } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import type { Services } from '../../services';
import { isOwnAccountLine, type OwnBankAccount, ownBankAccounts } from '../bank/own-accounts';
import { emitFinanceHook, onFinanceHook } from '../hooks';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import type { ProposalRow } from '../views';
import { type BankLineRow, bankLineFacts, ledgerCodeForBankAccount } from './bank-lines';
import { isUnedited, storeDraftProposal } from './drafts';
import { bookingChart, dayBlockedReason, type OpenItemRow, openItems, postingBounds } from './facts';
import { isBatchBankLine } from './match';
import {
  applyReservations,
  clampTowardZero,
  loadItemReservations,
  PENDING_PROPOSAL_STATUSES,
} from './reservations';

/** Items per command: a document books one item, a batch of documents a few. */
const ITEMS_MAX = 50;

/** C1's answers a re-match may supersede: they park a payment for later, they don't say what it is. */
const PARKING_ANSWERS: ReadonlySet<string> = new Set(['for_accountant', 'decide_later']);

/** Whether a live draft is one a re-match supersedes: Finance's unedited *For my accountant* or *Decide later*. */
export function isParkedAnswerDraft(
  draft: Pick<ProposalRow, 'status' | 'origin' | 'edited' | 'version'>,
): boolean {
  const origin = draft.origin as DraftOrigin | null;
  return (
    draft.status === 'draft' &&
    isUnedited(draft) &&
    origin?.kind === 'answer' &&
    PARKING_ANSWERS.has(origin.answer)
  );
}

/** The day an item counts from: its document's date, else its booking's. */
function itemDay(item: Pick<OpenItemRow, 'documentDate' | 'entryDate'>): string {
  return item.documentDate ?? item.entryDate;
}

/** The digits of an item's references, which every line that names one carries in its text in the same order. */
export function referenceDigits(item: Pick<OpenItemRow, 'invoiceNumber' | 'paymentReference'>): string[] {
  return [item.invoiceNumber, item.paymentReference].flatMap((ref) => {
    const digits = (ref ?? '').replace(/[^0-9]/g, '');
    return digits ? [digits] : [];
  });
}

/** Whether the line's standout among `items` is `item`, by a reference (not the IBAN and amount alone). Pure. */
export function standsOutByReference(
  line: BankLineFacts,
  item: Pick<OpenItemRow, 'itemRef' | 'side'>,
  items: readonly OpenItemRow[],
): boolean {
  const best = bestBankMatch(line, items);
  return (
    best.item !== null &&
    best.item.itemRef === item.itemRef &&
    best.item.side === item.side &&
    best.match?.strength === 'strong' &&
    best.match.signals.some((s) => s === 'invoice_number' || s === 'payment_reference')
  );
}

/** Whether `item` is the line's standout at all (strong, or its IBAN with exactly what is open). Pure. */
export function standsOut(
  line: BankLineFacts,
  item: Pick<OpenItemRow, 'itemRef' | 'side'>,
  items: readonly OpenItemRow[],
): boolean {
  const best = bestBankMatch(line, items);
  return best.item !== null && best.item.itemRef === item.itemRef && best.item.side === item.side;
}

/** Whether the line moves the item toward zero by no more than is open. Pure. */
export function takesNoMoreThanOpen(
  line: Pick<BankLineFacts, 'amount'>,
  item: Pick<OpenItemRow, 'side' | 'open'>,
) {
  const settles = item.side === 'receivable' ? line.amount : -line.amount;
  return (
    settles !== 0 && Math.sign(settles) === Math.sign(item.open) && Math.abs(settles) <= Math.abs(item.open)
  );
}

/** After an approval posted a document: its items, so booking can draft the payments that arrived first. */
export function emitItemsBooked(
  ctx: Pick<ApplyContext, 'background' | 'services' | 'burrow'>,
  proposal: Pick<ProposalRow, 'adminId' | 'dossierId' | 'bankLineId' | 'lines'>,
): void {
  if (!proposal.dossierId || proposal.bankLineId) return;
  const itemRefs = [...new Set(proposal.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : [])))];
  if (itemRefs.length === 0) return;
  emitFinanceHook(ctx, 'itemsBooked', {
    burrowId: ctx.burrow.id,
    adminId: proposal.adminId,
    itemRefs: itemRefs.slice(0, ITEMS_MAX),
  });
}

/** Lines of the business still waiting whose text holds one of the digit runs, or that pay an IBAN exactly `amounts`. */
async function waitingLinesFor(
  tx: Tx,
  burrowId: string,
  adminId: string,
  digits: readonly string[],
  ibanAmounts: readonly { iban: string; amount: number }[],
): Promise<BankLineRow[]> {
  const l = financeBankLines;
  const text = sql`regexp_replace(${l.description} || ' ' || coalesce(${l.endToEndId}, ''), '[^0-9]', '', 'g')`;
  const byText = digits.map((d) => sql`${text} like ${`%${d}%`}`);
  const byIban = ibanAmounts.map(
    (x) =>
      sql`(regexp_replace(upper(coalesce(${l.counterpartyIban}, '')), '[[:space:].-]', '', 'g') = ${x.iban} and abs(${l.amount}) = ${x.amount})`,
  );
  const which = [...byText, ...byIban];
  if (which.length === 0) return [];
  return tx
    .select()
    .from(l)
    .where(
      and(
        eq(l.burrowId, burrowId),
        eq(l.adminId, adminId),
        inArray(l.status, ['new', 'proposed']),
        or(...which),
      ),
    )
    .orderBy(l.bookingDate, l.id)
    .for('update');
}

export const financeRematchItems = financeCommand({
  name: 'finance_rematch_items',
  schema: z.object({
    adminId: z.string().min(1).max(64),
    itemRefs: z.array(z.string().min(1).max(140)).min(1).max(ITEMS_MAX),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const burrowId = ctx.burrow.id;
    const raw = await openItems(tx, [input.adminId]);
    const reservations = await loadItemReservations(tx, burrowId, raw);
    const items = applyReservations(raw, reservations).filter((i) => i.open !== 0);
    const wanted = new Set(input.itemRefs);
    const booked = items.filter((i) => wanted.has(i.itemRef) && (i.documentCount ?? 0) < 2);
    const proposalIds: string[] = [];
    if (booked.length === 0) return { proposalIds };

    const lines = await waitingLinesFor(
      tx,
      burrowId,
      input.adminId,
      [...new Set(booked.flatMap(referenceDigits))],
      booked.flatMap((i) =>
        (i.counterpartyIbans ?? []).flatMap((iban) => {
          const n = normalizeIban(iban);
          return n ? [{ iban: n, amount: Math.abs(i.open) }] : [];
        }),
      ),
    );
    if (lines.length === 0) return { proposalIds };
    const lineIds = lines.map((l) => l.id);
    const [chart, boundsByAdmin, ownByAdmin, asked, proposals] = await Promise.all([
      bookingChart(tx, burrowId, input.adminId),
      postingBounds(tx, [input.adminId]),
      ownBankAccounts(tx, [input.adminId]),
      tx
        .select({ bankLineId: financeQuestions.bankLineId })
        .from(financeQuestions)
        .where(and(inArray(financeQuestions.bankLineId, lineIds), eq(financeQuestions.status, 'open'))),
      tx.select().from(financeProposals).where(inArray(financeProposals.bankLineId, lineIds)),
    ]);
    const bounds = boundsByAdmin.get(input.adminId);
    const own: OwnBankAccount[] = ownByAdmin.get(input.adminId) ?? [];
    const withQuestion = new Set(asked.flatMap((q) => (q.bankLineId ? [q.bankLineId] : [])));
    const live = new Map<string, ProposalRow[]>();
    const earlier = new Map<string, ProposalRow[]>();
    for (const p of proposals) {
      if (!p.bankLineId) continue;
      const into = (PENDING_PROPOSAL_STATUSES as readonly string[]).includes(p.status) ? live : earlier;
      into.set(p.bankLineId, [...(into.get(p.bankLineId) ?? []), p]);
    }
    const facts = new Map(lines.map((l) => [l.id, bankLineFacts(l)]));

    /** The live draft the new one supersedes, `null` for none, or `false` when the line can't take a re-match. */
    const replaceable = (line: BankLineRow): ProposalRow | null | false => {
      const drafts = live.get(line.id) ?? [];
      if (drafts.length === 0) return line.status === 'new' && line.proposalId === null ? null : false;
      const [draft] = drafts;
      if (drafts.length !== 1 || !draft || line.proposalId !== draft.id) return false;
      return isParkedAnswerDraft(draft) ? draft : false;
    };
    const eligible = (line: BankLineRow): boolean =>
      line.amount !== 0 &&
      line.currency.toUpperCase() === chart.administration.baseCurrency.toUpperCase() &&
      !isBatchBankLine(line) &&
      (!bounds || dayBlockedReason(line.bookingDate, bounds) === null) &&
      !isOwnAccountLine(line, own) &&
      !withQuestion.has(line.id) &&
      replaceable(line) !== false;

    const touched: string[] = [];
    for (const item of booked) {
      const day = itemDay(item);
      const named = (line: BankLineRow) =>
        (earlier.get(line.id) ?? []).some((p) => p.lines.some((pl) => pl.itemRef === item.itemRef));
      const picks = lines.filter(
        (line) =>
          line.bookingDate >= day &&
          eligible(line) &&
          !named(line) &&
          takesNoMoreThanOpen(line, item) &&
          standsOutByReference(facts.get(line.id) as BankLineFacts, item, items),
      );
      const [pick] = picks;
      if (!pick || picks.length > 1) continue;
      // The item is the standout of no other waiting line: otherwise which payment pays it is the owner's to say.
      const contested = lines.some(
        (other) => other.id !== pick.id && standsOut(facts.get(other.id) as BankLineFacts, item, items),
      );
      if (contested) continue;
      const bankCode = ledgerCodeForBankAccount(
        chart,
        own.find((a) => a.id === pick.bankAccountId)?.accountId ?? '',
      );
      if (!bankCode) continue;
      const built = buildPaymentProposal({
        bankLine: facts.get(pick.id) as BankLineFacts,
        bankAccountCode: bankCode,
        item,
        accounts: chart.booking,
        baseCurrency: chart.administration.baseCurrency,
      });
      if (!built.ok || built.rest !== 0) continue;
      const proposal = await storeDraftProposal(
        tx,
        {
          burrowId,
          adminId: input.adminId,
          kind: 'bank',
          entryDate: pick.bookingDate,
          description: built.description,
          lines: built.lines,
          madeBy: 'rule',
          origin: { kind: 'match' },
          linesBy: 'rule',
          bankLineId: pick.id,
          counterpartyId: built.counterpartyId,
          invoiceNumber: built.invoiceNumber,
        },
        ctx.now,
      );
      // A line that waited with a parked answer keeps its waiting day: it still waits for the owner's yes.
      await tx
        .update(financeBankLines)
        .set({ status: 'proposed', proposalId: proposal.id, updatedAt: ctx.now })
        .where(eq(financeBankLines.id, pick.id));
      live.set(pick.id, [proposal]);
      pick.status = 'proposed';
      pick.proposalId = proposal.id;
      item.open = clampTowardZero(item.open, built.applied);
      proposalIds.push(proposal.id);
      touched.push(pick.id);
    }
    if (proposalIds.length > 0) {
      await ctx.emit({
        type: 'finance.drafts_made',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          source: 'rematch',
          administrationIds: [input.adminId],
          proposalIds,
          questionIds: [],
          drafts: proposalIds.length,
          questions: 0,
          skipped: input.itemRefs.length - proposalIds.length,
        },
      });
      publishFinanceChanged(ctx, ownerId, input.adminId, ['proposals', 'bank']);
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { proposalIds };
  },
});

/** The `itemsBooked` listener: re-matches with Finance's signer, after the approval that booked the items committed. */
export async function rematchBookedItems(
  services: Services,
  event: { burrowId: string; adminId: string; itemRefs: string[] },
): Promise<number> {
  if (event.itemRefs.length === 0) return 0;
  const signer = await financeSigner(services, event.burrowId);
  const out = await services.pipeline.commit(
    financeRematchItems,
    { adminId: event.adminId, itemRefs: event.itemRefs.slice(0, ITEMS_MAX) },
    { burrowId: event.burrowId, actorId: signer },
  );
  return out.status === 'ok' ? out.result.proposalIds.length : 0;
}

export function listenForBookedItems(): () => void {
  return onFinanceHook('itemsBooked', async (services, event) => {
    await rematchBookedItems(services, event);
  });
}
