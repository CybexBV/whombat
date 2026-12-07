/**
 * *Pays an invoice* (docs/architecture/finance.md, session minor 37): lets the owner pay an open item from an eligible
 * bank line in one tap.
 *
 * - Eligibility (`isReplaceableDraftForPaysItem`, `lineCanPaysItem`, `computeCanPaysItem`): a `new` line in the books'
 *   currency, in an open month, on or after the business's first day, without a draft or an open question, never naming
 *   another of the business's own accounts; or one whose only live draft is Finance's own unedited `fallback`
 *   placeholder (or, from before A1, a version-1 owner-made draft whose only lines are the bank line and a placeholder
 *   suspense line), or an unedited quick answer.
 * - Picker read (`readBankPayItems`): the business's open items the line moves toward zero (credit notes waiting for a
 *   refund and receipts included), each with its remaining open amount after pending drafts (`reservations.ts`), ranked
 *   by the matcher's own score, then equal amounts, then due date, capped at 20 with search. Items taken in full by
 *   pending drafts appear greyed, naming the draft, and can't be picked.
 * - Shared pre-tap / live `look` evaluation (`evaluatePaysItemChoice`): shared with `booking/look.ts` so every warning
 *   and note (`other_counterparty_iban`, `other_counterparty_name`, `same_amount_other_item`, `part_payment_unlinked`,
 *   `overpayment_suspense`, `two_documents`, and the `ready` `unseen_account` note) agrees before and after the tap.
 * - Tap (`payBankLineItem`): owner-only command inside the write lock that re-checks eligibility, any replaced draft,
 *   the open item, its dossier, remaining open amount and applied amount (refusing as `stale` if anything moved),
 *   drafts today's payment (`buildPaymentProposal`) with origin `pays_item`, `madeBy: 'person'`, `linesBy: 'rule'`,
 *   supersedes any replaced draft in the same transaction, and marks the line `proposed`. A pair Whombat books by
 *   itself (`sure-pairs.ts`) drafts it the same way, `madeBy: 'rule'` and origin `pairedBy: 'whombat'`.
 */
import type {
  AccountRole,
  BankPayItemChoice,
  DraftLookReason,
  DraftReadyNote,
  FinanceBankPayItemBody,
  FinanceBankPayItems,
  JsonObject,
  ProposalLine,
} from '@whombat/core';
import {
  type BankLineFacts,
  buildPaymentProposal,
  canHoldBankAccount,
  currencyExponent,
  normalizeIban,
  scoreBankMatch,
  searchedAmount,
} from '@whombat/core/finance';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeCounterparties,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { conflict, notFound } from '../../lib/errors';
import { isOwnAccountLine, type OwnBankAccount, ownBankAccounts } from '../bank/own-accounts';
import { type BankLineRow, toFinanceBankLine } from '../bank/views';
import { inSnapshot } from '../ledger/snapshot';
import { financeError, publishFinanceChanged, staleError } from '../module';
import { heldRefusal, lineHolder } from '../receipts/holds';
import type { ProposalRow } from '../views';
import { bankLineFacts } from './bank-lines';
import { isUnedited, storeDraftProposal } from './drafts';
import {
  bookingChart,
  type CounterpartyIbanHolder,
  dayBlockedReason,
  type OpenItemRow,
  openItems,
  type PostingBounds,
  postingBounds,
} from './facts';
import { evaluatePaysItemChoice } from './match';
import { withProblems } from './proposals';
import {
  itemReservationKey,
  loadItemReservations,
  PENDING_PROPOSAL_STATUSES,
  type ReservationResult,
} from './reservations';

export { evaluatePaysItemChoice, otherCounterpartyForName, type PaysItemEvalInput } from './match';

type Reader = Db | Tx;

/** Who drafts the payment: the owner's press, or Whombat itself for a pair it is sure of (`sure-pairs.ts`). */
export interface PaysItemBy {
  pairedBy?: 'whombat';
}

/** Maximum rows returned by the *Pays an invoice* picker. */
export const PAYS_ITEM_PICKER_LIMIT = 20;

type ReplaceableDraftFacts = Pick<
  ProposalRow,
  'status' | 'origin' | 'edited' | 'version' | 'madeBy' | 'lines'
>;

/**
 * Whether a live draft on a bank line may be superseded in place by *Pays an invoice*:
 * - Finance's own unedited `fallback` placeholder (version 1, not edited, with a placeholder line);
 * - a pre-A1 fallback placeholder (no origin, version 1, not edited, made by the owner, whose only two lines are the
 *   bank account line and a placeholder suspense line);
 * - an unedited quick answer (origin `answer`, version 1, not edited).
 */
export function isReplaceableDraftForPaysItem(
  draft: ReplaceableDraftFacts,
  bankAccountCode: string | null,
  suspenseAccountCodes: ReadonlySet<string>,
): boolean {
  if (draft.status !== 'draft' || !isUnedited(draft)) return false;
  if (draft.origin?.kind === 'fallback') {
    return draft.lines.some((l) => l.placeholder === true);
  }
  if (draft.origin?.kind === 'answer') {
    return true;
  }
  if (draft.origin === null && draft.madeBy === 'person' && draft.lines.length === 2 && bankAccountCode) {
    const isBankLine = (l: ProposalLine) =>
      l.accountCode === bankAccountCode && !l.placeholder && l.itemRef === null;
    const isSuspensePlaceholder = (l: ProposalLine) =>
      suspenseAccountCodes.has(l.accountCode) && l.placeholder === true && l.itemRef === null;
    const [a, b] = draft.lines;
    if (!a || !b) return false;
    return (isBankLine(a) && isSuspensePlaceholder(b)) || (isBankLine(b) && isSuspensePlaceholder(a));
  }
  return false;
}

export interface LinePaysItemEligibilityInput {
  line: Pick<
    BankLineRow,
    | 'id'
    | 'adminId'
    | 'bankAccountId'
    | 'bookingDate'
    | 'amount'
    | 'currency'
    | 'counterpartyIban'
    | 'status'
    | 'proposalId'
  >;
  baseCurrency: string;
  bounds: PostingBounds | undefined;
  ownAccounts: ReadonlyMap<string, readonly OwnBankAccount[]> | readonly OwnBankAccount[];
  hasOpenQuestion: boolean;
  liveDrafts: readonly (ReplaceableDraftFacts & { id: string })[];
  bankAccountCode: string | null;
  suspenseAccountCodes: ReadonlySet<string>;
}

/** Whether `line` is eligible to offer *Pays an invoice* right now. Pure. */
export function lineCanPaysItem(input: LinePaysItemEligibilityInput): boolean {
  const { line } = input;
  if (line.status !== 'new' && line.status !== 'proposed') return false;
  if (line.amount === 0) return false;
  if (line.currency.toUpperCase() !== input.baseCurrency.toUpperCase()) return false;
  if (input.bounds && dayBlockedReason(line.bookingDate, input.bounds) !== null) return false;
  if (isOwnAccountLine(line, input.ownAccounts)) return false;
  if (input.hasOpenQuestion) return false;
  if (input.liveDrafts.length === 0) {
    return line.status === 'new' && line.proposalId === null;
  }
  if (input.liveDrafts.length !== 1) return false;
  const draft = input.liveDrafts[0];
  if (!draft) return false;
  if (line.proposalId !== null && line.proposalId !== draft.id) return false;
  return isReplaceableDraftForPaysItem(draft, input.bankAccountCode, input.suspenseAccountCodes);
}

export interface ComputeCanPaysItemPreloaded {
  boundsByAdmin?: ReadonlyMap<string, PostingBounds> | undefined;
  ownAccounts?: ReadonlyMap<string, readonly OwnBankAccount[]> | undefined;
  openQuestionLineIds?: ReadonlySet<string> | undefined;
}

/**
 * Batched computation of `canPaysItem` for a page of bank lines inside the caller's read snapshot (never per line).
 */
export async function computeCanPaysItem(
  db: Reader,
  burrowId: string,
  lines: readonly BankLineRow[],
  preloaded: ComputeCanPaysItemPreloaded = {},
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (lines.length === 0) return out;
  const candidates = lines.filter((l) => (l.status === 'new' || l.status === 'proposed') && l.amount !== 0);
  for (const l of lines) out.set(l.id, false);
  if (candidates.length === 0) return out;

  const adminIds = [...new Set(candidates.map((l) => l.adminId))];
  const lineIds = candidates.map((l) => l.id);
  const missingBounds = preloaded.boundsByAdmin
    ? adminIds.filter((id) => !preloaded.boundsByAdmin?.has(id))
    : adminIds;

  const [admins, extraBounds, ownAccounts, openQuestions, liveDrafts, accounts] = await Promise.all([
    db
      .select({ id: financeAdministrations.id, baseCurrency: financeAdministrations.baseCurrency })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, adminIds)),
      ),
    missingBounds.length > 0 ? postingBounds(db, missingBounds) : new Map<string, PostingBounds>(),
    preloaded.ownAccounts ? preloaded.ownAccounts : ownBankAccounts(db, adminIds),
    preloaded.openQuestionLineIds !== undefined
      ? null
      : db
          .select({ bankLineId: financeQuestions.bankLineId })
          .from(financeQuestions)
          .where(
            and(
              eq(financeQuestions.burrowId, burrowId),
              eq(financeQuestions.status, 'open'),
              inArray(financeQuestions.bankLineId, lineIds),
            ),
          ),
    db
      .select({
        id: financeProposals.id,
        bankLineId: financeProposals.bankLineId,
        status: financeProposals.status,
        origin: financeProposals.origin,
        edited: financeProposals.edited,
        version: financeProposals.version,
        madeBy: financeProposals.madeBy,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.bankLineId, lineIds),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      ),
    db
      .select({
        id: financeAccounts.id,
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(inArray(financeAccounts.adminId, adminIds)),
  ]);

  const boundsByAdmin = new Map<string, PostingBounds>(preloaded.boundsByAdmin ?? []);
  for (const [k, v] of extraBounds) boundsByAdmin.set(k, v);
  const baseCurrencyByAdmin = new Map(admins.map((a) => [a.id, a.baseCurrency]));
  const openQuestionIds =
    preloaded.openQuestionLineIds ??
    new Set((openQuestions ?? []).flatMap((q) => (q.bankLineId ? [q.bankLineId] : [])));
  const draftsByLine = new Map<string, typeof liveDrafts>();
  for (const d of liveDrafts) {
    if (!d.bankLineId) continue;
    const list = draftsByLine.get(d.bankLineId) ?? [];
    list.push(d);
    draftsByLine.set(d.bankLineId, list);
  }
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const suspenseByAdmin = new Map<string, Set<string>>();
  for (const a of accounts) {
    if (a.role === 'suspense') {
      const set = suspenseByAdmin.get(a.adminId) ?? new Set<string>();
      set.add(a.code);
      suspenseByAdmin.set(a.adminId, set);
    }
  }
  const bankCodeByAccountId = new Map<string, string | null>();
  for (const list of ownAccounts.values()) {
    for (const ba of list) {
      const acct = accountById.get(ba.accountId);
      const code =
        acct && canHoldBankAccount({ type: acct.type, role: acct.role as AccountRole | null })
          ? acct.code
          : null;
      bankCodeByAccountId.set(ba.id, code);
    }
  }

  for (const line of candidates) {
    const baseCurrency = baseCurrencyByAdmin.get(line.adminId);
    if (!baseCurrency) continue;
    out.set(
      line.id,
      lineCanPaysItem({
        line,
        baseCurrency,
        bounds: boundsByAdmin.get(line.adminId),
        ownAccounts,
        hasOpenQuestion: openQuestionIds.has(line.id),
        liveDrafts: draftsByLine.get(line.id) ?? [],
        bankAccountCode: bankCodeByAccountId.get(line.bankAccountId) ?? null,
        suspenseAccountCodes: suspenseByAdmin.get(line.adminId) ?? new Set(),
      }),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Picker ranking and read (`finance.bankPayItems`)
// ---------------------------------------------------------------------------------------------------------------

const SIGNAL_POINTS_FALLBACK: Readonly<Record<string, number>> = {
  end_to_end_id: 60,
  payment_reference: 60,
  invoice_number: 40,
  iban: 25,
  name: 10,
};

const STRENGTH_RANK = { strong: 4, likely: 3, weak: 2, none: 0 } as const;

function matchesSearch(
  item: OpenItemRow,
  remaining: number,
  qLower: string,
  amountCents: number | null,
): boolean {
  if (item.counterpartyName?.toLowerCase().includes(qLower)) return true;
  if (item.invoiceNumber?.toLowerCase().includes(qLower)) return true;
  if (item.paymentReference?.toLowerCase().includes(qLower)) return true;
  if (
    amountCents !== null &&
    (Math.abs(remaining) === amountCents ||
      Math.abs(item.open) === amountCents ||
      Math.abs(item.original) === amountCents)
  ) {
    return true;
  }
  return false;
}

/**
 * Pure ranking and construction of *Pays an invoice* choices for one bank line:
 * 1. Filters to items in the line's business that the line moves toward zero.
 * 2. Computes each item's remaining open amount after pending drafts (`reservations`) and `exactRemainingCount`.
 * 3. Applies optional search `q` (supplier/customer, invoice number, payment reference or amount).
 * 4. Ranks by matcher score (text/IBAN pointing to the item first), then equal amounts, then due date.
 * 5. Caps at 20, the item the owner came for (`itemRef`) first when it is eligible, and evaluates pre-tap
 *    `lookReasons` and `readyNotes` on the returned rows.
 */
export function buildBankPayItemChoices(input: {
  line: BankLineFacts;
  currency: string;
  openItems: readonly OpenItemRow[];
  reservations: ReservationResult;
  holdersByIban: ReadonlyMap<string, readonly CounterpartyIbanHolder[]>;
  allCounterparties: readonly { id: string; name: string }[];
  q?: string | undefined;
  /** *Add receipt*: only receipts whose open amount after pending drafts is what the line pays. */
  receipts?: boolean | undefined;
  /** The item the owner came for (To do's invoice): listed first whatever its rank, while it can be picked. */
  itemRef?: string | undefined;
}): { items: BankPayItemChoice[]; total: number } {
  const { line, reservations } = input;
  const lineCurr = line.currency.toUpperCase();
  const absLine = Math.abs(line.amount);

  interface Candidate {
    item: OpenItemRow;
    remaining: number;
    settles: number;
    takenByDraft: { proposalId: string; entryDate: string } | null;
    pointerRank: number;
    pointerScore: number;
    exactRank: number;
  }

  const eligible: Candidate[] = [];
  let exactRemainingCount = 0;

  for (const item of input.openItems) {
    if (item.open === 0) continue;
    const settles = item.side === 'receivable' ? line.amount : -line.amount;
    if (settles === 0 || Math.sign(settles) !== Math.sign(item.open)) continue;
    const res = reservations.byItem.get(itemReservationKey(item.administrationId, item.side, item.itemRef));
    const remaining = res ? res.remaining : item.open;
    const holder = remaining === 0 ? res?.holders[0] : undefined;
    if (remaining === 0 && !holder) continue;
    if (input.receipts && (item.documentKind !== 'receipt' || Math.abs(remaining) !== absLine)) continue;
    if (remaining !== 0 && item.currency.toUpperCase() === lineCurr && Math.abs(remaining) === absLine) {
      exactRemainingCount += 1;
    }

    const match = scoreBankMatch(line, { ...item, open: remaining !== 0 ? remaining : item.open });
    const pointsTo = match.signals.some(
      (s) =>
        s === 'end_to_end_id' ||
        s === 'payment_reference' ||
        s === 'invoice_number' ||
        s === 'iban' ||
        s === 'name',
    );
    let pointerRank: number = STRENGTH_RANK[match.strength];
    let pointerScore = match.score;
    if (pointerRank === 0 && pointsTo) {
      // An overpayment still naming the item's IBAN or counterparty sorts ahead of unrelated items.
      pointerRank = 1;
      pointerScore = match.signals.reduce((sum, s) => sum + (SIGNAL_POINTS_FALLBACK[s] ?? 0), 0);
    }
    const exactRank =
      remaining !== 0 && Math.abs(settles) === Math.abs(remaining)
        ? 2
        : remaining === 0 && Math.abs(settles) === Math.abs(item.open)
          ? 1
          : 0;

    eligible.push({
      item,
      remaining,
      settles,
      takenByDraft: holder ? { proposalId: holder.proposalId, entryDate: holder.entryDate } : null,
      pointerRank,
      pointerScore,
      exactRank,
    });
  }

  const trimmed = input.q?.trim() ?? '';
  const qLower = trimmed.toLowerCase();
  const amountCents = trimmed ? searchedAmount(trimmed, currencyExponent(input.currency)) : null;
  const filtered = trimmed
    ? eligible.filter((c) => matchesSearch(c.item, c.remaining, qLower, amountCents))
    : eligible;

  filtered.sort((a, b) => {
    if (b.pointerRank !== a.pointerRank) return b.pointerRank - a.pointerRank;
    if (b.pointerScore !== a.pointerScore) return b.pointerScore - a.pointerScore;
    if (b.exactRank !== a.exactRank) return b.exactRank - a.exactRank;
    const aTaken = a.takenByDraft ? 1 : 0;
    const bTaken = b.takenByDraft ? 1 : 0;
    if (aTaken !== bTaken) return aTaken - bTaken;
    const aDue = a.item.dueDate ?? '~';
    const bDue = b.item.dueDate ?? '~';
    if (aDue !== bDue) return aDue < bDue ? -1 : 1;
    if (a.item.entryDate !== b.item.entryDate) return a.item.entryDate < b.item.entryDate ? -1 : 1;
    return a.item.itemRef < b.item.itemRef ? -1 : a.item.itemRef > b.item.itemRef ? 1 : 0;
  });

  // The item the owner came for is always listed, ahead of the cap, so the one To do named can't fall off the list.
  const wanted = input.itemRef ? filtered.find((c) => c.item.itemRef === input.itemRef) : undefined;
  const top = wanted
    ? [wanted, ...filtered.filter((c) => c !== wanted).slice(0, PAYS_ITEM_PICKER_LIMIT - 1)]
    : filtered.slice(0, PAYS_ITEM_PICKER_LIMIT);
  const items: BankPayItemChoice[] = top.map((c) => {
    const { item, remaining, settles, takenByDraft } = c;
    let applied = 0;
    let overpayment = 0;
    if (!takenByDraft) {
      if (Math.abs(settles) > Math.abs(remaining)) {
        applied = remaining;
        overpayment = Math.abs(settles - remaining);
      } else {
        applied = settles;
      }
    }
    const evalOut = takenByDraft
      ? { lookReasons: [] as DraftLookReason[], readyNotes: [] as DraftReadyNote[] }
      : evaluatePaysItemChoice({
          line,
          item: {
            itemRef: item.itemRef,
            side: item.side,
            counterpartyId: item.counterpartyId,
            counterpartyName: item.counterpartyName,
            counterpartyIbans: item.counterpartyIbans ?? [],
            invoiceNumber: item.invoiceNumber,
            paymentReference: item.paymentReference,
            endToEndId: item.endToEndId,
            documentCount: item.documentCount,
          },
          availableOpen: remaining,
          hasOtherExactAmountItem: Math.abs(settles) === Math.abs(remaining) && exactRemainingCount >= 2,
          holdersByIban: input.holdersByIban,
          allCounterparties: input.allCounterparties,
          hasOverpaymentPlaceholder: overpayment > 0,
          includeSharedReasons: true,
        });

    return {
      itemRef: item.itemRef,
      side: item.side,
      counterpartyId: item.counterpartyId,
      counterpartyName: item.counterpartyName,
      invoiceNumber: item.invoiceNumber,
      dossierId: item.dossierId,
      documentKind: item.documentKind,
      documentDate: item.documentDate,
      entryDate: item.entryDate,
      dueDate: item.dueDate,
      journalOpen: item.open,
      open: remaining,
      applied,
      overpayment,
      documentCount: item.documentCount,
      takenByDraft,
      lookReasons: evalOut.lookReasons,
      readyNotes: evalOut.readyNotes,
    };
  });

  return { items, total: filtered.length };
}

/** Checks bank-line eligibility for both the picker read and the tap command, throwing clear words when ineligible. */
function assertLineEligibleForPaysItem(input: {
  line: BankLineRow;
  baseCurrency: string;
  bounds: PostingBounds | undefined;
  ownAccounts: readonly OwnBankAccount[];
  hasOpenQuestion: boolean;
  liveDrafts: readonly ProposalRow[];
  bankAccountCode: string | null;
  suspenseAccountCodes: ReadonlySet<string>;
}): ProposalRow | null {
  const { line } = input;
  if (line.status === 'booked') throw conflict('That bank line is booked already.');
  if (line.status === 'ignored') throw conflict('Bring the line back before booking it.');
  if (line.amount === 0) throw conflict('This bank line has no amount to apply.');
  if (line.currency.toUpperCase() !== input.baseCurrency.toUpperCase()) {
    throw conflict('This bank line is in another currency than the business’s books.');
  }
  const blocked = input.bounds ? dayBlockedReason(line.bookingDate, input.bounds) : null;
  if (blocked === 'before_start') {
    throw financeError('proposal_problems', 'Before this business’s first day.', {
      reason: 'before_start',
      problems: ['before_start'],
    });
  }
  if (blocked === 'closed_period') {
    throw financeError('closed_period', 'Month closed.', {
      reason: 'closed_period',
      problems: ['closed_period'],
    });
  }
  if (isOwnAccountLine(line, input.ownAccounts)) {
    throw conflict('This payment names another of this business’s own bank accounts.');
  }
  if (input.hasOpenQuestion) {
    throw conflict('Answer this bank line’s open question first.');
  }
  if (input.liveDrafts.length === 0) {
    if (line.status !== 'new' || line.proposalId !== null) {
      throw conflict('This bank line can’t be paid here right now.');
    }
    return null;
  }
  if (input.liveDrafts.length > 1) {
    throw conflict('This bank line already has a draft that can’t be replaced here. Reject it first.');
  }
  const draft = input.liveDrafts[0] as ProposalRow;
  if (!isReplaceableDraftForPaysItem(draft, input.bankAccountCode, input.suspenseAccountCodes)) {
    throw conflict('This bank line already has a draft that can’t be replaced here. Reject it first.');
  }
  return draft;
}

/**
 * Reads the *Pays an invoice* picker for one bank line in a single repeatable-read snapshot (`finance.bankPayItems`).
 */
export async function readBankPayItems(
  db: Db,
  burrowId: string,
  bankLineId: string,
  query: { q?: string | undefined; receipts?: boolean | undefined; itemRef?: string | undefined } = {},
): Promise<FinanceBankPayItems> {
  return inSnapshot(db, async (snap) => {
    const [line] = await snap
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.id, bankLineId), eq(financeBankLines.burrowId, burrowId)));
    if (!line) throw notFound('Bank line');

    const [
      adminRows,
      boundsMap,
      ownAccountsMap,
      openQRows,
      liveDrafts,
      accountRows,
      rawOpenItems,
      counterpartyRows,
    ] = await Promise.all([
      snap
        .select({ id: financeAdministrations.id, baseCurrency: financeAdministrations.baseCurrency })
        .from(financeAdministrations)
        .where(
          and(eq(financeAdministrations.id, line.adminId), eq(financeAdministrations.burrowId, burrowId)),
        ),
      postingBounds(snap, [line.adminId]),
      ownBankAccounts(snap, [line.adminId]),
      snap
        .select({ id: financeQuestions.id })
        .from(financeQuestions)
        .where(and(eq(financeQuestions.bankLineId, line.id), eq(financeQuestions.status, 'open')))
        .limit(1),
      snap
        .select()
        .from(financeProposals)
        .where(
          and(
            eq(financeProposals.burrowId, burrowId),
            eq(financeProposals.bankLineId, line.id),
            inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
          ),
        ),
      snap
        .select({
          id: financeAccounts.id,
          code: financeAccounts.code,
          type: financeAccounts.type,
          role: financeAccounts.role,
        })
        .from(financeAccounts)
        .where(eq(financeAccounts.adminId, line.adminId)),
      openItems(snap, [line.adminId]),
      snap
        .select({
          id: financeCounterparties.id,
          name: financeCounterparties.name,
          ibans: financeCounterparties.ibans,
        })
        .from(financeCounterparties)
        .where(eq(financeCounterparties.burrowId, burrowId))
        .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id)),
    ]);

    const admin = adminRows[0];
    if (!admin) throw notFound('Administration');
    const ownAccounts = ownAccountsMap.get(line.adminId) ?? [];
    const bankAcc = ownAccounts.find((a) => a.id === line.bankAccountId);
    const bankLedger = bankAcc ? accountRows.find((a) => a.id === bankAcc.accountId) : undefined;
    const bankAccountCode =
      bankLedger && canHoldBankAccount({ type: bankLedger.type, role: bankLedger.role as AccountRole | null })
        ? bankLedger.code
        : null;
    const suspenseCodes = new Set(accountRows.filter((a) => a.role === 'suspense').map((a) => a.code));

    const currentDraft = assertLineEligibleForPaysItem({
      line,
      baseCurrency: admin.baseCurrency,
      bounds: boundsMap.get(line.adminId),
      ownAccounts,
      hasOpenQuestion: openQRows.length > 0,
      liveDrafts,
      bankAccountCode,
      suspenseAccountCodes: suspenseCodes,
    });

    // One line, one receipt: a line a receipt holds lists only that receipt's own item, or says which receipt it is.
    const holder = await lineHolder(snap, burrowId, line.id, null);
    const listable = holder ? rawOpenItems.filter((i) => i.dossierId === holder.dossierId) : rawOpenItems;

    const reservations = await loadItemReservations(snap, burrowId, rawOpenItems, {
      exceptBankLineId: line.id,
    });

    const lineIban = normalizeIban(line.counterpartyIban);
    const holdersByIban = new Map<string, CounterpartyIbanHolder[]>();
    if (lineIban) {
      const holders: CounterpartyIbanHolder[] = [];
      for (const cp of counterpartyRows) {
        if (cp.ibans.some((i) => normalizeIban(i) === lineIban)) {
          holders.push({ id: cp.id, name: cp.name });
        }
      }
      if (holders.length > 0) holdersByIban.set(lineIban, holders);
    }

    const { items, total } = buildBankPayItemChoices({
      line: bankLineFacts(line),
      currency: admin.baseCurrency,
      openItems: listable,
      reservations,
      holdersByIban,
      allCounterparties: counterpartyRows,
      q: query.q,
      receipts: query.receipts,
      itemRef: query.itemRef,
    });
    if (holder && items.length === 0) throw heldRefusal(holder);

    return {
      bankLineId: line.id,
      currency: admin.baseCurrency,
      currentDraft: currentDraft ? { id: currentDraft.id, version: currentDraft.version } : null,
      items,
      total,
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Tap command implementation (`finance.bankPayItem`)
// ---------------------------------------------------------------------------------------------------------------

/** A bank line locked for a payment the owner picks, with what drafting it needs. */
export interface PaysItemLine {
  line: BankLineRow;
  chart: Awaited<ReturnType<typeof bookingChart>>;
  bankAccountCode: string;
}

/**
 * Locks a bank line for a payment the owner picks (*Pays an invoice*, or *Add receipt*): refuses as `stale` when the
 * line's draft isn't the one the app showed (`replacesDraft`), and with words when the line can't be paid here.
 */
export async function lockPaysItemLine(
  tx: Tx,
  ctx: ApplyContext,
  bankLineId: string,
  replacesDraft: { id: string; version: number } | null,
): Promise<PaysItemLine> {
  const [line] = await tx
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, bankLineId), eq(financeBankLines.burrowId, ctx.burrow.id)))
    .for('update');
  if (!line) throw notFound('Bank line');

  const [chart, boundsMap, ownAccountsMap, openQRows, liveDrafts] = await Promise.all([
    bookingChart(tx, ctx.burrow.id, line.adminId),
    postingBounds(tx, [line.adminId]),
    ownBankAccounts(tx, [line.adminId]),
    tx
      .select({ id: financeQuestions.id })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.bankLineId, line.id), eq(financeQuestions.status, 'open')))
      .limit(1),
    tx
      .select()
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, ctx.burrow.id),
          eq(financeProposals.bankLineId, line.id),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      )
      .for('update'),
  ]);

  const ownAccounts = ownAccountsMap.get(line.adminId) ?? [];
  const bankAcc = ownAccounts.find((a) => a.id === line.bankAccountId);
  const bankAcctRow = bankAcc ? chart.byId.get(bankAcc.accountId) : undefined;
  const bankAccountCode =
    bankAcctRow &&
    canHoldBankAccount({ type: bankAcctRow.type, role: bankAcctRow.role as AccountRole | null })
      ? bankAcctRow.code
      : null;
  const suspenseCodes = new Set(chart.accounts.filter((a) => a.role === 'suspense').map((a) => a.code));

  // Verify the current draft matches what the picker loaded BEFORE checking replaceability so a stale tap
  // (e.g. a draft appeared, or another device's answer replaced the fallback) always refuses as `stale`.
  const currentLive = liveDrafts[0] ?? null;
  const draftMatches =
    replacesDraft === null
      ? liveDrafts.length === 0
      : liveDrafts.length === 1 &&
        currentLive !== null &&
        currentLive.id === replacesDraft.id &&
        currentLive.version === replacesDraft.version;
  if (!draftMatches) {
    throw staleError({
      line: toFinanceBankLine(line),
      proposal: currentLive ? ((await withProblems(tx, [currentLive]))[0] ?? null) : null,
    } as unknown as JsonObject);
  }

  assertLineEligibleForPaysItem({
    line,
    baseCurrency: chart.administration.baseCurrency,
    bounds: boundsMap.get(line.adminId),
    ownAccounts,
    hasOpenQuestion: openQRows.length > 0,
    liveDrafts,
    bankAccountCode,
    suspenseAccountCodes: suspenseCodes,
  });

  if (!bankAccountCode) {
    throw financeError('proposal_problems', 'Whombat can’t make a booking from this line by itself.', {
      problems: [],
      missing: ['role:bank'],
    });
  }
  return { line, chart, bankAccountCode };
}

/**
 * Stores the owner's pick as the line's payment draft (origin `pays_item`, `madeBy: 'person'`, `linesBy: 'rule'`),
 * superseding the line's replaced draft, and marks the line `proposed`.
 */
export async function storeLinePayment(
  tx: Tx,
  ctx: ApplyContext,
  line: BankLineRow,
  built: Extract<ReturnType<typeof buildPaymentProposal>, { ok: true }>,
  ownerId: string,
  by: PaysItemBy = {},
): Promise<{ line: BankLineRow; proposal: ProposalRow }> {
  // Stores the new draft and supersedes any replaced draft in the same transaction.
  const proposal = await storeDraftProposal(
    tx,
    {
      burrowId: ctx.burrow.id,
      adminId: line.adminId,
      kind: 'bank',
      entryDate: line.bookingDate,
      description: built.description,
      lines: built.lines,
      madeBy: by.pairedBy ? 'rule' : 'person',
      origin: by.pairedBy ? { kind: 'pays_item', pairedBy: by.pairedBy } : { kind: 'pays_item' },
      linesBy: 'rule',
      bankLineId: line.id,
      counterpartyId: built.counterpartyId,
      invoiceNumber: built.invoiceNumber,
    },
    ctx.now,
  );

  const [updatedLine] = await tx
    .update(financeBankLines)
    .set({ status: 'proposed', proposalId: proposal.id, updatedAt: ctx.now })
    .where(eq(financeBankLines.id, line.id))
    .returning();
  if (!updatedLine) throw notFound('Bank line');

  await ctx.emit({
    type: 'finance.proposal_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: line.adminId,
      proposalId: proposal.id,
      version: proposal.version,
      kind: proposal.kind,
      madeBy: proposal.madeBy,
      lineCount: proposal.lines.length,
      bankLineId: line.id,
    },
  });
  publishFinanceChanged(ctx, ownerId, line.adminId, ['bank', 'proposals']);
  publishHomeChanged(ctx, [ownerId], ['needsYou']);

  return { line: updatedLine, proposal };
}

/**
 * Executes one *Pays an invoice* tap inside the command's write-lock transaction: re-reads the line, any replaced
 * draft, the item and its reservations, refuses with words when anything changed, drafts the payment with origin
 * `pays_item` (`madeBy: 'person'`, `linesBy: 'rule'`), supersedes the replaced draft and marks the line `proposed`.
 */
export async function payBankLineItem(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceBankPayItemBody & { bankLineId: string },
  ownerId: string,
  by: PaysItemBy = {},
): Promise<{ line: BankLineRow; proposal: ProposalRow }> {
  const { line, chart, bankAccountCode } = await lockPaysItemLine(
    tx,
    ctx,
    input.bankLineId,
    input.replacesDraft,
  );
  // One line, one receipt: a line a receipt holds pays only that receipt.
  const holder = await lineHolder(tx, ctx.burrow.id, line.id, input.dossierId);
  if (holder) throw heldRefusal(holder);

  // Re-read the chosen item and its reservations under the write lock.
  const rawItems = await openItems(tx, [line.adminId], { side: input.side, itemRefs: [input.itemRef] });
  const item = rawItems.find((i) => i.side === input.side && i.itemRef === input.itemRef);
  if (!item) {
    throw financeError('stale', 'That invoice is no longer open. Look again, then choose.');
  }
  const reservations = await loadItemReservations(tx, ctx.burrow.id, [item], {
    exceptBankLineId: line.id,
    itemRefs: new Set([input.itemRef]),
  });
  const remaining =
    reservations.byItem.get(itemReservationKey(line.adminId, item.side, item.itemRef))?.remaining ??
    item.open;
  const settles = item.side === 'receivable' ? line.amount : -line.amount;
  if (remaining === 0 || Math.sign(settles) !== Math.sign(remaining)) {
    throw financeError('stale', 'What is open on that invoice changed. Look again, then choose.');
  }

  const built = buildPaymentProposal({
    bankLine: bankLineFacts(line),
    bankAccountCode,
    item: { ...item, open: remaining },
    accounts: chart.booking,
    baseCurrency: chart.administration.baseCurrency,
    fx: null,
  });
  if (!built.ok) {
    throw financeError('proposal_problems', 'Whombat can’t make a booking from this line by itself.', {
      problems: [],
      missing: built.missing,
    });
  }

  if (item.dossierId !== input.dossierId || remaining !== input.open || built.applied !== input.applied) {
    throw financeError('stale', 'What is open on that invoice changed. Look again, then choose.');
  }

  return storeLinePayment(tx, ctx, line, built, ownerId, by);
}
