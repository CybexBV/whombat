/**
 * Shared batched live notes for bank lines (docs/architecture/finance.md), used by To do, `finance.bankLines` and
 * `finance.bankAct`: before a business's first day, closed month, reference hitting only a settled (or pending-settled)
 * item, and CAMT batch transaction count. Runs inside the caller's read snapshot, reusing pre-loaded facts when passed
 * so open items, reservations, settled items, own accounts and posting bounds are never loaded twice.
 */
import type { BankLineNote } from '@whombat/core';
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeEntries } from '../../db/schema/index';
import {
  dayBlockedReason,
  type OpenItemRow,
  openItems,
  type PostingBounds,
  postingBounds,
} from '../booking/facts';
import { isBatchBankLine } from '../booking/match';
import { applyReservations, loadItemReservations, type ReservationResult } from '../booking/reservations';
import {
  fullyReservedSettledItems,
  hitsOnlySettledItem,
  type SettledItemFacts,
  settledItems,
  twoYearsBefore,
} from '../booking/settled';
import { isOwnAccountLine, type OwnBankAccount, ownBankAccounts } from './own-accounts';
import type { BankLineRow } from './views';

type Reader = Db | Tx;

export interface BankLineNotesPreloaded {
  boundsByAdmin?: ReadonlyMap<string, PostingBounds> | undefined;
  ownAccounts?: ReadonlyMap<string, readonly OwnBankAccount[]> | undefined;
  openItems?: readonly OpenItemRow[] | undefined;
  /** Which administrations `openItems` already covers (even when they have zero open items). */
  openItemAdminIds?: ReadonlySet<string> | undefined;
  reservations?: ReservationResult | undefined;
  /** Which administrations `reservations` already covers. */
  reservationAdminIds?: ReadonlySet<string> | undefined;
  settledItems?: readonly SettledItemFacts[] | undefined;
}

/**
 * Computes live `BankLineNote[]` per bank line id in one batched pass (never querying per line).
 * Callers that already loaded bounds, own accounts, open items or reservations in the same snapshot pass them in
 * `preloaded` so each table is read at most once.
 */
export async function computeBankLineNotes(
  db: Reader,
  burrowId: string,
  lines: readonly BankLineRow[],
  preloaded: BankLineNotesPreloaded = {},
): Promise<Map<string, BankLineNote[]>> {
  const out = new Map<string, BankLineNote[]>();
  if (lines.length === 0) return out;

  const newLines = lines.filter((l) => l.status === 'new' && !l.proposalId);
  const newAdminIds = [...new Set(newLines.map((l) => l.adminId))];

  const missingBoundsAdmins = preloaded.boundsByAdmin
    ? newAdminIds.filter((id) => !preloaded.boundsByAdmin?.has(id))
    : newAdminIds;
  const missingOwnAdmins = preloaded.ownAccounts ? [] : newAdminIds;

  const [extraBounds, extraOwn] = await Promise.all([
    missingBoundsAdmins.length > 0
      ? postingBounds(db, missingBoundsAdmins)
      : new Map<string, PostingBounds>(),
    missingOwnAdmins.length > 0 ? ownBankAccounts(db, missingOwnAdmins) : new Map<string, OwnBankAccount[]>(),
  ]);

  const boundsByAdmin = new Map<string, PostingBounds>(preloaded.boundsByAdmin ?? []);
  for (const [k, v] of extraBounds) boundsByAdmin.set(k, v);
  const ownAccounts = preloaded.ownAccounts ?? extraOwn;

  const blockedByLine = new Map<string, 'before_start' | 'closed_period'>();
  const beforeStartAdmins = new Set<string>();
  const settledCandidates: BankLineRow[] = [];

  for (const line of newLines) {
    const bounds = boundsByAdmin.get(line.adminId);
    const blocked = bounds ? dayBlockedReason(line.bookingDate, bounds) : null;
    if (blocked) {
      blockedByLine.set(line.id, blocked);
      if (blocked === 'before_start') beforeStartAdmins.add(line.adminId);
      continue;
    }
    if (!isOwnAccountLine(line, ownAccounts)) {
      settledCandidates.push(line);
    }
  }

  const settledAdminIds = [...new Set(settledCandidates.map((l) => l.adminId))];
  const missingOpenAdmins = preloaded.openItemAdminIds
    ? settledAdminIds.filter((id) => !preloaded.openItemAdminIds?.has(id))
    : settledAdminIds;
  let earliestCandidateDate: string | null = null;
  for (const line of settledCandidates) {
    if (earliestCandidateDate === null || line.bookingDate < earliestCandidateDate) {
      earliestCandidateDate = line.bookingDate;
    }
  }

  const [bookedRows, loadedOpen, loadedSettled] = await Promise.all([
    beforeStartAdmins.size > 0
      ? db
          .selectDistinct({ adminId: financeEntries.adminId })
          .from(financeEntries)
          .where(inArray(financeEntries.adminId, [...beforeStartAdmins]))
      : [],
    missingOpenAdmins.length > 0 ? openItems(db, missingOpenAdmins) : [],
    preloaded.settledItems !== undefined
      ? preloaded.settledItems
      : settledAdminIds.length > 0 && earliestCandidateDate
        ? settledItems(db, settledAdminIds, { since: twoYearsBefore(earliestCandidateDate) })
        : [],
  ]);

  const bookedAdmins = new Set(bookedRows.map((r) => r.adminId));
  const settledAdminSet = new Set(settledAdminIds);
  const allOpenBefore: OpenItemRow[] = [];
  if (preloaded.openItems) {
    for (const item of preloaded.openItems) {
      if (settledAdminSet.has(item.administrationId)) allOpenBefore.push(item);
    }
  }
  for (const item of loadedOpen) {
    if (settledAdminSet.has(item.administrationId)) allOpenBefore.push(item);
  }

  const openAfterByAdmin = new Map<string, OpenItemRow[]>();
  const settledByAdmin = new Map<string, SettledItemFacts[]>();
  if (settledAdminIds.length > 0) {
    const preCovered = preloaded.reservations
      ? (preloaded.reservationAdminIds ?? new Set<string>())
      : new Set<string>();
    const preItems = allOpenBefore.filter((i) => preCovered.has(i.administrationId));
    const freshItems = allOpenBefore.filter((i) => !preCovered.has(i.administrationId));
    const openAfter: OpenItemRow[] = [];
    if (preItems.length > 0 && preloaded.reservations) {
      openAfter.push(...applyReservations(preItems, preloaded.reservations));
    }
    if (freshItems.length > 0) {
      const freshReservations = await loadItemReservations(db, burrowId, freshItems);
      openAfter.push(...applyReservations(freshItems, freshReservations));
    }
    for (const item of openAfter) {
      const list = openAfterByAdmin.get(item.administrationId) ?? [];
      list.push(item);
      openAfterByAdmin.set(item.administrationId, list);
    }
    const reservedSettled = fullyReservedSettledItems(allOpenBefore, openAfter);
    for (const item of loadedSettled) {
      if (!settledAdminSet.has(item.administrationId)) continue;
      const list = settledByAdmin.get(item.administrationId) ?? [];
      list.push(item);
      settledByAdmin.set(item.administrationId, list);
    }
    for (const item of reservedSettled) {
      const list = settledByAdmin.get(item.administrationId) ?? [];
      list.push(item);
      settledByAdmin.set(item.administrationId, list);
    }
  }

  for (const line of lines) {
    const notes: BankLineNote[] = [];
    if (line.status === 'new' && !line.proposalId) {
      const blocked = blockedByLine.get(line.id);
      if (blocked === 'before_start') {
        notes.push({ code: 'before_start', canChangeStartDate: !bookedAdmins.has(line.adminId) });
      } else if (blocked === 'closed_period') {
        notes.push({ code: 'closed_period' });
      } else if (!isOwnAccountLine(line, ownAccounts)) {
        const hit = hitsOnlySettledItem(
          line,
          openAfterByAdmin.get(line.adminId) ?? [],
          settledByAdmin.get(line.adminId) ?? [],
        );
        if (hit) notes.push({ code: 'settled_reference', itemRef: hit.itemRef });
      }
    }
    if (isBatchBankLine(line)) {
      notes.push({ code: 'batch_line', transactionCount: line.transactionCount as number });
    }
    out.set(line.id, notes);
  }
  return out;
}
