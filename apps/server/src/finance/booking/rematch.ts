/**
 * Re-matching after bookings (release A2, docs/architecture/finance.md): when an invoice is booked after its payment
 * arrived, the payment that names it is drafted against it, the way the import would have drafted it had the invoice
 * been in the books then. Approving a document says which items it booked (`itemsBooked`). The listener first finds,
 * outside the write lock, the waiting lines that could pay or contest each item (`rematchCandidates`: the item's
 * references in their words, normalised and with the corroboration the matcher needs, its end-to-end id, or its IBAN
 * with exactly what is open), then runs `finance_rematch_items`, signed by Finance's signer, which runs the same bounded
 * search again under the lock (a line restored or freed meanwhile counts too), reads those lines with `for update` and
 * drafts a line only when every one of these holds:
 *
 * - the line names the item's invoice number or payment reference strongly (A1's short-reference rule), and the item is
 *   the line's standout among all of the business's open items (open less what pending drafts take);
 * - the item is the standout of no other of those lines that could take it (waiting without a draft, or with only a
 *   parked answer or Finance's unedited placeholder, in the books' currency, in an open month on or after the first
 *   day, not to an own account, and held by no receipt but the item's own document);
 * - the line takes no more than is open, is not a CAMT batch, is dated on or after the item, is in the books' currency
 *   in an open month on or after the first day, names none of the business's own accounts and has no open question;
 * - no receipt holds the line but the item's own document (one bank line, one receipt);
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
  normalizeInvoiceNumber,
  UNICODE_ONLY_UPPER_CASE,
} from '@whombat/core/finance';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeProposals, financeQuestions } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import type { Services } from '../../services';
import { isOwnAccountLine, type OwnBankAccount, ownBankAccounts } from '../bank/own-accounts';
import { emitFinanceHook } from '../hooks';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import { lineHolders } from '../receipts/holds';
import type { ProposalRow } from '../views';
import { type BankLineRow, bankLineFacts, ledgerCodeForBankAccount } from './bank-lines';
import { isUnedited, storeDraftProposal } from './drafts';
import {
  bookingChart,
  dayBlockedReason,
  lineAfterBusinessEnd,
  type OpenItemRow,
  openItems,
  postingBounds,
} from './facts';
import { isBatchBankLine } from './match';
import {
  applyReservations,
  clampTowardZero,
  loadItemReservations,
  PENDING_PROPOSAL_STATUSES,
} from './reservations';

/** Items per command: a document books one item, a batch of documents a few. */
const ITEMS_MAX = 50;

/** Lines read again under the lock. More candidates than this are too many to call one the payment: none is drafted. */
const LINES_MAX = 200;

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

/**
 * A reference as a line that names it holds it: its compact form (the matcher's `normalizeInvoiceNumber`: NFKD, upper
 * case, letters and digits), which the line's words joined together contain, and what else the matcher needs before it
 * calls the reference strong (A1's short-reference rule): nothing from 7 characters, the IBAN or the exact amount at 5
 * or 6, the IBAN at 4.
 */
export interface ReferenceKey {
  compact: string;
  needs: 'nothing' | 'iban_or_amount' | 'iban';
}

/** The keys of an item's invoice number (4+ characters) and payment reference (6+) a line could name strongly. Pure. */
export function referenceKeys(item: Pick<OpenItemRow, 'invoiceNumber' | 'paymentReference'>): ReferenceKey[] {
  const keys: ReferenceKey[] = [];
  const add = (ref: string | null | undefined, minLength: number) => {
    const compact = normalizeInvoiceNumber(ref);
    if (!compact || compact.length < minLength || !/\d/.test(compact)) return;
    const needs = compact.length >= 7 ? 'nothing' : compact.length >= 5 ? 'iban_or_amount' : 'iban';
    if (!keys.some((k) => k.compact === compact && k.needs === needs)) keys.push({ compact, needs });
  };
  add(item.invoiceNumber, 4);
  add(item.paymentReference, 6);
  return keys;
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
    dossierId: proposal.dossierId,
  });
}

/**
 * SQL's form of `normalizeInvoiceNumber` on a text: NFKD, the letters whose upper case only Unicode knows replaced
 * first (`UNICODE_ONLY_UPPER_CASE`: `ß` is `SS`), ASCII upper case, only letters and digits left. The same key as the
 * matcher's, so the search finds every line the matcher would.
 */
const compactSql = (text: SQL) => {
  let folded = sql`normalize(${text}, NFKD)`;
  for (const [from, to] of UNICODE_ONLY_UPPER_CASE) folded = sql`replace(${folded}, ${from}, ${to})`;
  return sql`regexp_replace(upper(${folded} collate "C"), '[^A-Z0-9]', '', 'g')`;
};

/** A like pattern that matches `value` literally anywhere (compact keys hold only letters and digits). */
const containing = (value: string) => `%${value}%`;

/**
 * The waiting lines of the business that could pay or contest one of `items`, read outside the write lock and again
 * under it: their words name one of the item's references strongly enough to count (`referenceKeys`, a short one only
 * with the IBAN or the amount it needs), their end-to-end id is the item's, or they pay one of its IBANs exactly what
 * is open (before and after what pending drafts take). Each waiting line of the business is read once: its words, end-
 * to-end id and IBAN are normalised once and then compared with every reference in one pass. The command reads only
 * these lines again under the lock; null when there are more than it reads, so none is drafted.
 */
export async function rematchCandidates(
  db: Db | Tx,
  burrowId: string,
  adminId: string,
  items: readonly (Pick<
    OpenItemRow,
    'invoiceNumber' | 'paymentReference' | 'endToEndId' | 'counterpartyIbans' | 'open'
  > & { openBefore?: number })[],
): Promise<string[] | null> {
  const l = financeBankLines;
  // The waiting line's facts as `waiting` below works them out once per line.
  const words = sql.raw('waiting.words');
  const lineE2e = sql.raw('waiting.e2e');
  const lineIban = sql.raw('waiting.iban');
  const lineAmount = sql.raw('waiting.amount');
  const plain = new Set<string>();
  const e2es = new Set<string>();
  const which: SQL[] = [];
  for (const item of items) {
    const ibans = [...new Set((item.counterpartyIbans ?? []).flatMap((i) => normalizeIban(i) ?? []))];
    const amounts = [...new Set([item.open, item.openBefore ?? item.open].map(Math.abs))].filter(
      (a) => a > 0,
    );
    const byIban = ibans.length > 0 ? inArray(lineIban, ibans) : null;
    const byAmount = amounts.length > 0 ? inArray(lineAmount, amounts) : null;
    for (const key of referenceKeys(item)) {
      if (key.needs === 'nothing') {
        plain.add(containing(key.compact));
        continue;
      }
      const named = sql`${words} like ${containing(key.compact)}`;
      if (key.needs === 'iban' && byIban) which.push(and(named, byIban) as SQL);
      else if (key.needs === 'iban_or_amount') {
        const corroborated = [byIban, byAmount].filter((c): c is SQL => c !== null);
        if (corroborated.length > 0) which.push(and(named, or(...corroborated)) as SQL);
      }
    }
    const e2e = normalizeInvoiceNumber(item.endToEndId);
    if (e2e && e2e !== 'NOTPROVIDED') e2es.add(e2e);
    if (byIban && byAmount) which.push(and(byIban, byAmount) as SQL);
  }
  if (plain.size > 0)
    which.unshift(
      sql`${words} like any (array[${sql.join(
        [...plain].map((p) => sql`${p}::text`),
        sql`, `,
      )}])`,
    );
  if (e2es.size > 0) which.push(inArray(lineE2e, [...e2es]));
  if (which.length === 0) return [];
  // Materialized, so each line's keys are worked out once, however many references they are compared with.
  const rows = await db.execute<{ id: string }>(sql`
    with waiting as materialized (
      select ${l.id} as id, ${l.bookingDate} as booking_date,
        ${compactSql(sql`${l.description} || ' ' || coalesce(${l.endToEndId}, '')`)} as words,
        ${e2es.size > 0 ? compactSql(sql`coalesce(${l.endToEndId}, '')`) : sql`null::text`} as e2e,
        regexp_replace(upper(coalesce(${l.counterpartyIban}, '')), '[[:space:].-]', '', 'g') as iban,
        abs(${l.amount}) as amount
      from ${l}
      where ${l.burrowId} = ${burrowId} and ${l.adminId} = ${adminId} and ${l.status} in ('new', 'proposed')
    )
    select id from waiting where ${or(...which)} order by booking_date, id limit ${LINES_MAX + 1}`);
  return rows.length > LINES_MAX ? null : [...rows].map((r) => r.id);
}

/** The candidate lines again under the lock, still waiting, locked for this command. */
async function lockCandidateLines(
  tx: Tx,
  burrowId: string,
  adminId: string,
  lineIds: readonly string[],
): Promise<BankLineRow[]> {
  if (lineIds.length === 0) return [];
  const l = financeBankLines;
  return tx
    .select()
    .from(l)
    .where(
      and(
        eq(l.burrowId, burrowId),
        eq(l.adminId, adminId),
        inArray(l.id, [...lineIds]),
        inArray(l.status, ['new', 'proposed']),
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
    /** The lines `rematchCandidates` found before the lock; the command adds what the same search finds under it. */
    lineIds: z.array(z.string().min(1).max(64)).max(LINES_MAX),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const burrowId = ctx.burrow.id;
    const raw = await openItems(tx, [input.adminId]);
    const reservations = await loadItemReservations(tx, burrowId, raw, { withoutLinesAfterStop: true });
    const items = applyReservations(raw, reservations).filter((i) => i.open !== 0);
    const wanted = new Set(input.itemRefs);
    const booked = items.filter((i) => wanted.has(i.itemRef) && (i.documentCount ?? 0) < 2);
    const proposalIds: string[] = [];
    if (booked.length === 0) return { proposalIds };

    // The same bounded search again, now under the lock: a line restored, freed or reserved differently since the
    // listener looked is a candidate or a contender too, so no payment is drafted while another could claim the item.
    const openBefore = new Map(raw.map((i) => [`${i.side}\0${i.itemRef}`, i.open]));
    const again = await rematchCandidates(
      tx,
      burrowId,
      input.adminId,
      booked.map((i) => ({ ...i, openBefore: openBefore.get(`${i.side}\0${i.itemRef}`) ?? i.open })),
    );
    if (again === null) return { proposalIds };
    const lines = await lockCandidateLines(tx, burrowId, input.adminId, [
      ...new Set([...input.lineIds, ...again]),
    ]);
    if (lines.length === 0) return { proposalIds };
    const lineIds = lines.map((l) => l.id);
    const [chart, boundsByAdmin, ownByAdmin, asked, proposals, holders] = await Promise.all([
      bookingChart(tx, burrowId, input.adminId),
      postingBounds(tx, [input.adminId]),
      ownBankAccounts(tx, [input.adminId]),
      tx
        .select({ bankLineId: financeQuestions.bankLineId })
        .from(financeQuestions)
        .where(and(inArray(financeQuestions.bankLineId, lineIds), eq(financeQuestions.status, 'open'))),
      tx.select().from(financeProposals).where(inArray(financeProposals.bankLineId, lineIds)),
      lineHolders(tx, burrowId, lineIds),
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
    /** Whether the line could pay an item of this business at all: in its currency, an open day, not its own money. */
    const payable = (line: BankLineRow): boolean =>
      line.amount !== 0 &&
      line.currency.toUpperCase() === chart.administration.baseCurrency.toUpperCase() &&
      (!bounds ||
        (dayBlockedReason(line.bookingDate, bounds) === null &&
          !lineAfterBusinessEnd(line.bookingDate, bounds))) &&
      !isOwnAccountLine(line, own);
    const eligible = (line: BankLineRow): boolean =>
      payable(line) && !isBatchBankLine(line) && !withQuestion.has(line.id) && replaceable(line) !== false;
    /**
     * Whether the line still waits for what it pays: no draft, or only a parked answer or Finance's unedited
     * placeholder. A line drafted for something else (here too, a moment ago) takes nothing from this item.
     */
    const stillWaits = (line: BankLineRow): boolean => {
      const drafts = live.get(line.id) ?? [];
      if (drafts.length === 0) return true;
      return drafts.every(
        (d) =>
          isParkedAnswerDraft(d) || (d.status === 'draft' && isUnedited(d) && d.origin?.kind === 'fallback'),
      );
    };

    const touched: string[] = [];
    for (const item of booked) {
      const day = itemDay(item);
      const named = (line: BankLineRow) =>
        (earlier.get(line.id) ?? []).some((p) => p.lines.some((pl) => pl.itemRef === item.itemRef));
      // One bank line, one receipt: a line a receipt holds pays only that receipt.
      const heldForOther = (line: BankLineRow) => {
        const holder = holders.get(line.id);
        return holder !== undefined && holder.dossierId !== item.dossierId;
      };
      const picks = lines.filter(
        (line) =>
          line.bookingDate >= day &&
          eligible(line) &&
          !heldForOther(line) &&
          !named(line) &&
          takesNoMoreThanOpen(line, item) &&
          standsOutByReference(facts.get(line.id) as BankLineFacts, item, items),
      );
      const [pick] = picks;
      if (!pick || picks.length > 1) continue;
      // The item is the standout of no other line that could take it: otherwise which payment pays it is the owner's.
      // A line another receipt holds pays only that receipt, so it can't take this item.
      const contested = lines.some(
        (other) =>
          other.id !== pick.id &&
          payable(other) &&
          stillWaits(other) &&
          !heldForOther(other) &&
          standsOut(facts.get(other.id) as BankLineFacts, item, items),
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

/**
 * The lines that could pay or contest the booked items, read outside the write lock (`rematchCandidates`): the items'
 * references, IBANs and what is open, before and after what pending drafts take. Null for too many to re-match.
 */
export async function rematchCandidateLines(
  db: Db,
  burrowId: string,
  adminId: string,
  itemRefs: readonly string[],
): Promise<string[] | null> {
  const raw = (await openItems(db, [adminId], { itemRefs })).filter(
    (i) => i.open !== 0 && (i.documentCount ?? 0) < 2,
  );
  if (raw.length === 0) return [];
  const reservations = await loadItemReservations(db, burrowId, raw, {
    itemRefs: new Set(itemRefs),
    withoutLinesAfterStop: true,
  });
  const openBefore = new Map(raw.map((i) => [`${i.side}\0${i.itemRef}`, i.open]));
  const items = applyReservations(raw, reservations).map((i) => ({
    ...i,
    openBefore: openBefore.get(`${i.side}\0${i.itemRef}`) ?? i.open,
  }));
  return rematchCandidates(db, burrowId, adminId, items);
}

/** The `itemsBooked` listener: re-matches with Finance's signer, after the approval that booked the items committed. */
export async function rematchBookedItems(
  services: Services,
  event: { burrowId: string; adminId: string; itemRefs: string[] },
): Promise<number> {
  const itemRefs = event.itemRefs.slice(0, ITEMS_MAX);
  if (itemRefs.length === 0) return 0;
  // The search reads the waiting lines outside the lock; the command re-checks only what it found.
  const lineIds = await rematchCandidateLines(services.db, event.burrowId, event.adminId, itemRefs);
  if (!lineIds || lineIds.length === 0) return 0;
  const signer = await financeSigner(services, event.burrowId);
  const out = await services.pipeline.commit(
    financeRematchItems,
    { adminId: event.adminId, itemRefs, lineIds },
    { burrowId: event.burrowId, actorId: signer },
  );
  return out.status === 'ok' ? out.result.proposalIds.length : 0;
}
