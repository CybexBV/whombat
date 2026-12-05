/**
 * Open-item reservations held by pending drafts (docs/architecture/finance.md, Open less pending): every live draft
 * (stored, not posted, rejected or superseded) that can still post (on or after the books' first day, in an open month,
 * and not refused for its document: see `documentLetsDraftPost`) reserves what it settles of each open item, per
 * business, side (receivable or payable) and item key, in stored order then id (oldest first). Together pending drafts
 * can take an item to zero from either side, never past zero; a draft moving an item away from zero reserves nothing.
 * Automatic matching (on import, a draft the owner asks of a line, re-matching after a booking) also leaves out a draft
 * about a bank line dated after its business stopped, as To do does.
 *
 * Shared by bank matching (own business and other-business search), `look.ts` (“Another draft takes this amount first”),
 * To do and *Pays an invoice*.
 */
import type { ProposalLine } from '@whombat/core';
import { addMinor, MoneyRangeError, settlesPastOpen } from '@whombat/core/finance';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeDossiers,
  financePeriods,
  financeProposals,
} from '../../db/schema/index';
import { untouchedInStoppedBusinessSql } from '../documents/stopped';
import type { ProposalRow } from '../views';
import { notAboutLineAfterBusinessEnd } from './facts';

type Reader = Db | Tx;

/** Proposal statuses that count as a live pending draft (stored, not posted, rejected or superseded). */
export const PENDING_PROPOSAL_STATUSES = ['draft', 'approved'] as const;

/** Whether a proposal status is a live pending draft. */
export function isPendingProposal(status: ProposalRow['status'] | string): boolean {
  return status === 'draft' || status === 'approved';
}

export type ItemSide = 'receivable' | 'payable';

/** Composite key per business, side and open-item reference. */
export function itemReservationKey(adminId: string, side: ItemSide, itemRef: string): string {
  return `${adminId}\0${side}\0${itemRef}`;
}

/** An item's open amount before pending drafts are counted off. */
export interface ReservableItem {
  administrationId: string;
  side: ItemSide;
  itemRef: string;
  open: number;
}

/** What reservation needs of a pending draft. */
export interface ReservationDraft {
  id: string;
  adminId: string;
  status: ProposalRow['status'];
  entryDate: string;
  bankLineId: string | null;
  dossierId: string | null;
  lines: readonly ProposalLine[];
  createdAt: Date;
}

/** A closed calendar month of an administration. */
export interface ClosedPeriodRange {
  adminId: string;
  startsOn: string;
  endsOn: string;
}

/** Facts needed to evaluate `reserveOpenItems` purely from a snapshot (no DB queries). */
export interface ReservationFacts {
  /** Administration's books start date by `adminId`. */
  startDateByAdmin: ReadonlyMap<string, string>;
  /** Closed month ranges per `adminId` (or flat array across administrations). */
  closedPeriods: readonly ClosedPeriodRange[];
  /** Per `adminId`, map of account code -> `'receivable' | 'payable'` for AR/AP accounts. */
  itemSidesByAdmin: ReadonlyMap<string, ReadonlyMap<string, ItemSide>>;
}

/** One pending draft that reserved part or all of an open item. */
export interface ReservationHolder {
  proposalId: string;
  entryDate: string;
  createdAt: Date;
  bankLineId: string | null;
  dossierId: string | null;
  /** Signed in the item's direction: what this draft actually reserved (never takes remaining past zero). */
  reserved: number;
  /** Signed in the item's direction: what this draft's lines settle on this item. */
  wanted: number;
}

/** Reservation summary for one `(adminId, side, itemRef)`. */
export interface ItemReservation {
  adminId: string;
  side: ItemSide;
  itemRef: string;
  /** Original open amount in the journal (before pending drafts). */
  open: number;
  /** Open amount remaining after pending drafts reserve (always between 0 and `open`, inclusive). */
  remaining: number;
  /** Total amount reserved by pending drafts (`open - remaining`). */
  reserved: number;
  /** Pending drafts that reserved a non-zero amount on this item, in reservation order (oldest first). */
  holders: readonly ReservationHolder[];
}

/** A draft that journal open permits on its own, but older pending drafts left too little open for it. */
export interface DraftTakenByOlder {
  adminId: string;
  side: ItemSide;
  itemRef: string;
  /** What this draft wants to settle, in the item's direction. */
  wanted: number;
  /** What remained before this draft's turn, in the item's direction. */
  available: number;
  /** The older pending drafts that reserved on this item ahead of this draft. */
  by: readonly ReservationHolder[];
}

export interface ReservationResult {
  /** Reservation details keyed by `itemReservationKey(adminId, side, itemRef)`. */
  byItem: ReadonlyMap<string, ItemReservation>;
  /** Per `proposalId`, items where older pending drafts took what this draft needs first. */
  takenByOlder: ReadonlyMap<string, readonly DraftTakenByOlder[]>;
}

export interface ReserveOptions {
  /** Exclude drafts linked to this bank line (e.g. *Make a booking* re-matching a line whose draft it supersedes). */
  exceptBankLineId?: string | null | undefined;
  /** Exclude specific drafts by id (e.g. a draft being superseded). */
  exceptProposalIds?: ReadonlySet<string> | undefined;
  /** Optional extra predicate: return `false` for a draft that cannot post and should reserve nothing. */
  canReserve?: ((draft: ReservationDraft) => boolean) | undefined;
}

export interface LoadReservationsOptions extends ReserveOptions {
  /**
   * Optional narrow set of `itemRef`s: when provided (e.g. single-draft approval check), only pending drafts
   * referencing at least one of these items are loaded from Postgres.
   */
  itemRefs?: ReadonlySet<string> | undefined;
  /**
   * For automatic matching: a draft about a bank line dated after its business stopped reserves nothing. To do hides
   * such a draft, so it must not keep an earlier payment from its invoice; the draft itself stays, and the owner's own
   * settlements still count it.
   */
  withoutLinesAfterStop?: boolean | undefined;
}

/**
 * Whether a draft's `entryDate` can post in its business: on or after `startDate` and not inside any closed month.
 * Drafts that fail this can never post and therefore reserve nothing on open items.
 */
export function draftDateCanPost(
  entryDate: string,
  startDate: string | undefined,
  closedPeriods: readonly Pick<ClosedPeriodRange, 'startsOn' | 'endsOn'>[],
): boolean {
  if (startDate !== undefined && entryDate < startDate) return false;
  return !closedPeriods.some((p) => p.startsOn <= entryDate && p.endsOn >= entryDate);
}

/**
 * A condition on a pending draft (`finance_proposals`): approval doesn't refuse it for its document whatever its own day.
 * It does refuse a draft of a document dated before its business's first day, and Whombat's untouched draft of a
 * document in a business that stopped before the document's day (routing moves that document on). Such a draft can't
 * post, so it holds nothing of an invoice anywhere; it stays where the owner deals with it.
 */
export function documentLetsDraftPost(): SQL {
  return sql`not exists (
    select 1 from ${financeDossiers}
    join ${financeAdministrations} on ${financeAdministrations.id} = ${financeProposals.adminId}
    where ${financeDossiers.id} = ${financeProposals.dossierId}
      and (${financeDossiers.fields}->>'issueDate' < ${financeAdministrations.startDate}::text
        or ${untouchedInStoppedBusinessSql()})
  )`;
}

/**
 * Moves `remaining` toward zero by `take`, stopping at zero and never flipping sign.
 * Moving away from zero (opposite signs) leaves `remaining` untouched.
 */
export function clampTowardZero(remaining: number, take: number): number {
  if (remaining === 0 || take === 0 || Math.sign(take) !== Math.sign(remaining)) return remaining;
  if (Math.abs(take) >= Math.abs(remaining)) return 0;
  return remaining - take;
}

/**
 * Computes open-item reservations across `items` and `drafts`, purely in memory.
 * Drafts are processed in stored order (`createdAt` ascending, then `id` ascending), oldest first.
 */
export function reserveOpenItems(
  items: readonly ReservableItem[],
  drafts: readonly ReservationDraft[],
  facts: ReservationFacts,
  options: ReserveOptions = {},
): ReservationResult {
  const closedByAdmin = new Map<string, ClosedPeriodRange[]>();
  for (const period of facts.closedPeriods) {
    const list = closedByAdmin.get(period.adminId) ?? [];
    list.push(period);
    closedByAdmin.set(period.adminId, list);
  }

  const state = new Map<
    string,
    {
      adminId: string;
      side: ItemSide;
      itemRef: string;
      open: number;
      remaining: number;
      holders: ReservationHolder[];
    }
  >();
  for (const item of items) {
    const key = itemReservationKey(item.administrationId, item.side, item.itemRef);
    state.set(key, {
      adminId: item.administrationId,
      side: item.side,
      itemRef: item.itemRef,
      open: item.open,
      remaining: item.open,
      holders: [],
    });
  }

  const takenByOlder = new Map<string, DraftTakenByOlder[]>();
  if (state.size === 0 || drafts.length === 0) {
    const byItem = new Map<string, ItemReservation>();
    for (const [key, s] of state) {
      byItem.set(key, {
        adminId: s.adminId,
        side: s.side,
        itemRef: s.itemRef,
        open: s.open,
        remaining: s.remaining,
        reserved: 0,
        holders: s.holders,
      });
    }
    return { byItem, takenByOlder };
  }

  // Oldest first: stored order (`createdAt`), then `id` for a fixed order within one import.
  const ordered = [...drafts].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  for (const draft of ordered) {
    if (!isPendingProposal(draft.status)) continue;
    if (options.exceptBankLineId && draft.bankLineId === options.exceptBankLineId) continue;
    if (options.exceptProposalIds?.has(draft.id)) continue;
    const startDate = facts.startDateByAdmin.get(draft.adminId);
    const closed = closedByAdmin.get(draft.adminId) ?? [];
    if (!draftDateCanPost(draft.entryDate, startDate, closed)) continue;
    if (options.canReserve && !options.canReserve(draft)) continue;

    const sides = facts.itemSidesByAdmin.get(draft.adminId);
    if (!sides || sides.size === 0) continue;

    // Sum this draft's own lines per `(side, itemRef)` first.
    const perItem = new Map<string, { side: ItemSide; itemRef: string; wanted: number; overflow: boolean }>();
    for (const l of draft.lines) {
      if (!l.itemRef) continue;
      const side = sides.get(l.accountCode);
      if (!side) continue;
      const key = itemReservationKey(draft.adminId, side, l.itemRef);
      if (!state.has(key)) continue;
      const settles = side === 'receivable' ? l.credit - l.debit : l.debit - l.credit;
      const current = perItem.get(key);
      if (!current) {
        perItem.set(key, { side, itemRef: l.itemRef, wanted: settles, overflow: false });
      } else if (!current.overflow) {
        try {
          current.wanted = addMinor(current.wanted, settles);
        } catch (error) {
          if (!(error instanceof MoneyRangeError)) throw error;
          current.overflow = true;
          current.wanted = Math.sign(settles) * Number.MAX_SAFE_INTEGER;
        }
      }
    }

    for (const [key, entry] of perItem) {
      const slot = state.get(key);
      if (!slot || slot.open === 0 || entry.wanted === 0) continue;
      // Moving the item away from zero (money back, returned direct debit, or opening another line) reserves nothing.
      if (Math.sign(entry.wanted) !== Math.sign(slot.open)) continue;

      const available = slot.remaining;
      const wanted = entry.overflow ? slot.open : entry.wanted;
      // If journal open permits this draft on its own, yet older drafts left less than it needs, flag the reservation note.
      if (
        slot.holders.length > 0 &&
        !entry.overflow &&
        !settlesPastOpen(slot.open, wanted) &&
        Math.abs(wanted) > Math.abs(available)
      ) {
        const list = takenByOlder.get(draft.id) ?? [];
        list.push({
          adminId: slot.adminId,
          side: slot.side,
          itemRef: slot.itemRef,
          wanted,
          available,
          by: [...slot.holders],
        });
        takenByOlder.set(draft.id, list);
      }

      const nextRemaining = entry.overflow ? 0 : clampTowardZero(available, wanted);
      const reserved = available - nextRemaining;
      if (reserved !== 0) {
        slot.remaining = nextRemaining;
        slot.holders.push({
          proposalId: draft.id,
          entryDate: draft.entryDate,
          createdAt: draft.createdAt,
          bankLineId: draft.bankLineId,
          dossierId: draft.dossierId,
          reserved,
          wanted,
        });
      }
    }
  }

  const byItem = new Map<string, ItemReservation>();
  for (const [key, s] of state) {
    byItem.set(key, {
      adminId: s.adminId,
      side: s.side,
      itemRef: s.itemRef,
      open: s.open,
      remaining: s.remaining,
      reserved: s.open - s.remaining,
      holders: s.holders,
    });
  }
  return { byItem, takenByOlder };
}

/**
 * Returns copies of `items` with each item's `open` set to its remaining open amount after pending drafts reserve.
 * The original items array is left untouched.
 */
export function applyReservations<Item extends ReservableItem>(
  items: readonly Item[],
  reservations: ReservationResult,
): Item[] {
  return items.map((item) => {
    const res = reservations.byItem.get(itemReservationKey(item.administrationId, item.side, item.itemRef));
    return { ...item, open: res ? res.remaining : item.open };
  });
}

/**
 * Loads pending drafts, books' start dates, closed periods and receivables/payables accounts in one batched pass
 * across all administrations present in `items`, and computes open-item reservations.
 */
export async function loadItemReservations(
  db: Reader,
  burrowId: string,
  items: readonly ReservableItem[],
  options: LoadReservationsOptions = {},
): Promise<ReservationResult> {
  const adminIds = [...new Set(items.map((i) => i.administrationId))];
  if (adminIds.length === 0) return { byItem: new Map(), takenByOlder: new Map() };

  const itemRefs = options.itemRefs ? [...options.itemRefs] : null;
  if (itemRefs && itemRefs.length === 0) {
    return reserveOpenItems(items, [], {
      startDateByAdmin: new Map(),
      closedPeriods: [],
      itemSidesByAdmin: new Map(),
    });
  }

  const [admins, accounts, closed, drafts] = await Promise.all([
    db
      .select({ id: financeAdministrations.id, startDate: financeAdministrations.startDate })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, adminIds)),
      ),
    db
      .select({
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(
        and(
          inArray(financeAccounts.adminId, adminIds),
          inArray(financeAccounts.role, ['receivables', 'payables']),
        ),
      ),
    db
      .select({
        adminId: financePeriods.adminId,
        startsOn: financePeriods.startsOn,
        endsOn: financePeriods.endsOn,
      })
      .from(financePeriods)
      .where(and(inArray(financePeriods.adminId, adminIds), eq(financePeriods.status, 'closed'))),
    db
      .select({
        id: financeProposals.id,
        adminId: financeProposals.adminId,
        status: financeProposals.status,
        entryDate: financeProposals.entryDate,
        bankLineId: financeProposals.bankLineId,
        dossierId: financeProposals.dossierId,
        lines: financeProposals.lines,
        createdAt: financeProposals.createdAt,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.adminId, adminIds),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
          documentLetsDraftPost(),
          ...(options.withoutLinesAfterStop
            ? [notAboutLineAfterBusinessEnd(financeProposals.bankLineId)]
            : []),
          ...(itemRefs
            ? [
                sql`exists (select 1 from jsonb_array_elements(${financeProposals.lines}) l where l->>'itemRef' in (${sql.join(
                  itemRefs.map((r) => sql`${r}`),
                  sql`, `,
                )}))`,
              ]
            : []),
        ),
      )
      .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id)),
  ]);

  const itemSidesByAdmin = new Map<string, Map<string, ItemSide>>();
  for (const a of accounts) {
    const map = itemSidesByAdmin.get(a.adminId) ?? new Map<string, ItemSide>();
    map.set(a.code, a.role === 'receivables' ? 'receivable' : 'payable');
    itemSidesByAdmin.set(a.adminId, map);
  }

  return reserveOpenItems(
    items,
    drafts,
    {
      startDateByAdmin: new Map(admins.map((a) => [a.id, a.startDate])),
      closedPeriods: closed,
      itemSidesByAdmin,
    },
    options,
  );
}
