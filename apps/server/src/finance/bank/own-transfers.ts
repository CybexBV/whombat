/**
 * Own-transfer "already booked through its other leg" detection (docs/architecture/finance.md):
 *
 * 1. Old-style entry covering a leg (`alreadyBookedTransfers`): an unreversed posted entry made from a booked bank
 *    line of bank account A naming bank account B's IBAN, with a posted line on B's ledger account for the same amount
 *    and direction within 5 days, accounts 1-to-1 (oldest first across ignored, new and pending transit-draft legs
 *    together, no link stored) for a leg on B naming A's IBAN. A covered `new` leg puts *Not to book* first; a pending
 *    `transit` draft on a covered leg waits in `look`.
 *
 * 2. Other way round (`otherLegBookedThroughTransit`): a pending draft with lines on two of the business's bank
 *    accounts (old style, hand work included) whose other account has a booked bank line of that amount and direction
 *    within 5 days already posted through `transit` (unreversed) waits in `look`.
 */
import type { DraftOrigin, ProposalLine } from '@whombat/core';
import { addDays, normalizeIban } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeEntries,
  financeLines,
  financeProposals,
} from '../../db/schema/index';

type Reader = Db | Tx;

/** Maximum calendar days between the two legs of a transfer between own accounts. */
export const OWN_TRANSFER_WINDOW_DAYS = 5;

export interface OwnTransferMatch {
  bankAccountId: string;
  bankAccountName: string;
  entryNumber: number;
}

export interface TransitBookedLeg {
  adminId: string;
  bankLineId: string;
  bankAccountId: string;
  bankAccountName: string;
  accountCode: string;
  bookingDate: string;
  amount: number;
  counterpartyIban: string | null;
  entryNumber: number;
}

export interface OwnTransferSnapshot {
  /** Keyed by bankLineId: legs (`new` or pending `transit` draft) covered 1-to-1 by an old-style posted entry. */
  coveredLegs: ReadonlyMap<string, OwnTransferMatch>;
  /** Unreversed posted bank lines booked through `transit`, grouped by `adminId`. */
  transitLegsByAdmin: ReadonlyMap<string, readonly TransitBookedLeg[]>;
  /** All bank accounts of the loaded administrations, grouped by `adminId`. */
  bankAccountsByAdmin: ReadonlyMap<
    string,
    readonly { id: string; iban: string; name: string; accountId: string; accountCode: string }[]
  >;
}

const MS_PER_DAY = 86_400_000;

/** Signed whole calendar days from `a` to `b` (`YYYY-MM-DD`). */
export function calendarDaysApart(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  return Math.round(Math.abs(ta - tb) / MS_PER_DAY);
}

/** Whether a pending proposal routes a bank line through `transit` (paired own transfer or *Own transfer* answer). */
export function isTransitDraft(
  draft: { origin: DraftOrigin | null; lines: readonly ProposalLine[] },
  roleOf?: ReadonlyMap<string, string | null>,
): boolean {
  if (draft.origin?.kind === 'own_transfer') return true;
  if (draft.origin?.kind === 'answer' && draft.origin.answer === 'own_transfer') return true;
  if (roleOf) {
    return draft.lines.some((l) => l.bankLineId === null && roleOf.get(l.accountCode) === 'transit');
  }
  return false;
}

/**
 * Pure 1-to-1 oldest-first matching of own-account legs (`ignored`, `new` and pending `transit` drafts together)
 * against unreversed old-style posted entries from the other bank account within 5 days.
 * `ignored` legs consume their covering entry so a later sweep isn't falsely held; only non-ignored legs are returned.
 */
export function matchAlreadyBookedLegs(
  legs: readonly {
    id: string;
    bankAccountId: string;
    otherBankAccountId: string;
    otherBankAccountName: string;
    myAccountId: string;
    myIban: string;
    bookingDate: string;
    amount: number;
    status: 'ignored' | 'new' | 'proposed';
  }[],
  covers: readonly {
    id: string;
    entryNumber: number;
    srcBankAccountId: string;
    srcCounterpartyIban: string;
    srcBookingDate: string;
    targetAccountId: string;
    signedAmount: number;
  }[],
): Map<string, OwnTransferMatch> {
  const sortedLegs = [...legs].sort(
    (a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.id.localeCompare(b.id),
  );
  const sortedCovers = [...covers].sort(
    (a, b) =>
      a.srcBookingDate.localeCompare(b.srcBookingDate) ||
      a.entryNumber - b.entryNumber ||
      a.id.localeCompare(b.id),
  );
  const used = new Set<string>();
  const matched = new Map<string, OwnTransferMatch>();
  for (const leg of sortedLegs) {
    const cover = sortedCovers.find(
      (c) =>
        !used.has(c.id) &&
        c.srcBankAccountId === leg.otherBankAccountId &&
        c.srcCounterpartyIban === leg.myIban &&
        c.targetAccountId === leg.myAccountId &&
        c.signedAmount === leg.amount &&
        calendarDaysApart(leg.bookingDate, c.srcBookingDate) <= OWN_TRANSFER_WINDOW_DAYS,
    );
    if (!cover) continue;
    used.add(cover.id);
    if (leg.status !== 'ignored') {
      matched.set(leg.id, {
        bankAccountId: leg.otherBankAccountId,
        bankAccountName: leg.otherBankAccountName,
        entryNumber: cover.entryNumber,
      });
    }
  }
  return matched;
}

/**
 * Checks Direction 2 purely from `snapshot`: whether a draft with lines on two of the business's bank accounts has
 * its other leg already posted through `transit` within 5 days.
 */
export function checkOtherLegBookedThroughTransit(
  draft: {
    adminId: string;
    entryDate: string;
    bankLineId: string | null;
    lines: readonly ProposalLine[];
  },
  bankLine: { bankAccountId: string; bookingDate: string; counterpartyIban: string | null } | null,
  snapshot: OwnTransferSnapshot,
): OwnTransferMatch | null {
  const bankAccounts = snapshot.bankAccountsByAdmin.get(draft.adminId);
  if (!bankAccounts || bankAccounts.length < 2) return null;
  const transitLegs = snapshot.transitLegsByAdmin.get(draft.adminId);
  if (!transitLegs || transitLegs.length === 0) return null;

  const byCode = new Map<string, typeof bankAccounts>();
  for (const ba of bankAccounts) {
    byCode.set(ba.accountCode, [...(byCode.get(ba.accountCode) ?? []), ba]);
  }
  const byId = new Map(bankAccounts.map((ba) => [ba.id, ba]));
  const myBank = bankLine ? (byId.get(bankLine.bankAccountId) ?? null) : null;
  const lineIban = normalizeIban(bankLine?.counterpartyIban);
  const draftDay = bankLine?.bookingDate ?? draft.entryDate;

  // A draft counts as "two of the business's bank accounts" when at least two lines sit on bank accounts
  // (either on two distinct bank ledger accounts, or a bank-line draft whose counter line sits on a bank account).
  const bankLineRefs = draft.lines.filter((l) => byCode.has(l.accountCode));
  if (bankLineRefs.length < 2) return null;
  const distinctCodes = new Set(bankLineRefs.map((l) => l.accountCode));
  if (!myBank && distinctCodes.size < 2) return null;

  for (const line of bankLineRefs) {
    if (draft.bankLineId && line.bankLineId === draft.bankLineId) continue;
    const candidates = byCode.get(line.accountCode) ?? [];
    const signed = line.debit - line.credit;
    if (signed === 0) continue;
    for (const other of candidates) {
      if (myBank && other.id === myBank.id) continue;
      // When the draft's bank line names one specific own IBAN, match that bank account.
      if (myBank && lineIban && byCode.size > 1 && other.iban !== lineIban) {
        const named = bankAccounts.find((b) => b.iban === lineIban);
        if (named && named.id !== myBank.id) continue;
      }
      const hit = transitLegs.find(
        (t) =>
          t.bankAccountId === other.id &&
          t.bankLineId !== draft.bankLineId &&
          t.amount === signed &&
          calendarDaysApart(draftDay, t.bookingDate) <= OWN_TRANSFER_WINDOW_DAYS &&
          (!myBank || !t.counterpartyIban || t.counterpartyIban === myBank.iban),
      );
      if (hit) {
        return {
          bankAccountId: other.id,
          bankAccountName: other.name,
          entryNumber: hit.entryNumber,
        };
      }
    }
  }
  return null;
}

/**
 * Loads own-transfer state in one batched pass for `adminIds` (skipping administrations with fewer than 2 bank
 * accounts). `dateBounds` optionally narrows the posted-entry query when called for a single draft under approval's
 * write lock (while still loading the full 1-to-1 leg chain for covered-leg accuracy).
 */
export async function loadOwnTransferSnapshot(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  options: { onlyTransitAround?: { from: string; to: string } | undefined } = {},
): Promise<OwnTransferSnapshot> {
  const empty: OwnTransferSnapshot = {
    coveredLegs: new Map(),
    transitLegsByAdmin: new Map(),
    bankAccountsByAdmin: new Map(),
  };
  if (adminIds.length === 0) return empty;

  const bankAccountRows = await db
    .select({
      id: financeBankAccounts.id,
      adminId: financeBankAccounts.adminId,
      iban: financeBankAccounts.iban,
      name: financeBankAccounts.name,
      accountId: financeBankAccounts.accountId,
      accountCode: financeAccounts.code,
    })
    .from(financeBankAccounts)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(
      and(eq(financeBankAccounts.burrowId, burrowId), inArray(financeBankAccounts.adminId, [...adminIds])),
    );

  const bankAccountsByAdmin = new Map<
    string,
    { id: string; iban: string; name: string; accountId: string; accountCode: string }[]
  >();
  for (const r of bankAccountRows) {
    const iban = normalizeIban(r.iban);
    if (!iban) continue;
    const list = bankAccountsByAdmin.get(r.adminId) ?? [];
    list.push({ id: r.id, iban, name: r.name, accountId: r.accountId, accountCode: r.accountCode });
    bankAccountsByAdmin.set(r.adminId, list);
  }

  // Only administrations with at least 2 bank accounts can have transfers between own bank accounts.
  const multiAdminIds = [...bankAccountsByAdmin.entries()]
    .filter(([, list]) => list.length >= 2)
    .map(([id]) => id);
  if (multiAdminIds.length === 0) return { ...empty, bankAccountsByAdmin };

  const allOwnIbans = [
    ...new Set(multiAdminIds.flatMap((id) => (bankAccountsByAdmin.get(id) ?? []).map((b) => b.iban))),
  ];
  const allBankLedgerIds = [
    ...new Set(multiAdminIds.flatMap((id) => (bankAccountsByAdmin.get(id) ?? []).map((b) => b.accountId))),
  ];

  const revEntry = alias(financeEntries, 'rev_entry');

  const [candidateLines, bookedLineEntries, transitAccounts] = await Promise.all([
    // Candidate legs: ignored, new, or proposed lines naming one of the business's own IBANs.
    db
      .select({
        id: financeBankLines.id,
        adminId: financeBankLines.adminId,
        bankAccountId: financeBankLines.bankAccountId,
        bookingDate: financeBankLines.bookingDate,
        amount: financeBankLines.amount,
        counterpartyIban: financeBankLines.counterpartyIban,
        status: financeBankLines.status,
        proposalId: financeBankLines.proposalId,
      })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.burrowId, burrowId),
          inArray(financeBankLines.adminId, multiAdminIds),
          inArray(financeBankLines.status, ['ignored', 'new', 'proposed']),
          isNotNull(financeBankLines.counterpartyIban),
        ),
      )
      .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id)),
    // Unreversed entries linked to a booked bank line of these administrations.
    db
      .select({
        entryId: financeEntries.id,
        entryNumber: financeEntries.number,
        adminId: financeEntries.adminId,
        srcLineId: financeLines.id,
        bankLineId: financeBankLines.id,
        srcBankAccountId: financeBankLines.bankAccountId,
        srcBookingDate: financeBankLines.bookingDate,
        srcAmount: financeBankLines.amount,
        srcCounterpartyIban: financeBankLines.counterpartyIban,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .innerJoin(financeBankLines, eq(financeBankLines.id, financeLines.bankLineId))
      .where(
        and(
          eq(financeEntries.burrowId, burrowId),
          inArray(financeEntries.adminId, multiAdminIds),
          isNull(financeEntries.reversesEntryId),
          eq(financeBankLines.status, 'booked'),
          notExists(
            db
              .select({ id: revEntry.id })
              .from(revEntry)
              .where(eq(revEntry.reversesEntryId, financeEntries.id)),
          ),
          ...(options.onlyTransitAround
            ? [
                gte(
                  financeBankLines.bookingDate,
                  addDays(options.onlyTransitAround.from, -OWN_TRANSFER_WINDOW_DAYS),
                ),
                lte(
                  financeBankLines.bookingDate,
                  addDays(options.onlyTransitAround.to, OWN_TRANSFER_WINDOW_DAYS),
                ),
              ]
            : []),
        ),
      ),
    db
      .select({
        id: financeAccounts.id,
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(and(inArray(financeAccounts.adminId, multiAdminIds), eq(financeAccounts.role, 'transit'))),
  ]);

  const transitAccountIds = new Set(transitAccounts.map((a) => a.id));
  const transitCodesByAdmin = new Map<string, Map<string, string | null>>();
  for (const a of transitAccounts) {
    const map = transitCodesByAdmin.get(a.adminId) ?? new Map<string, string | null>();
    map.set(a.code, a.role);
    transitCodesByAdmin.set(a.adminId, map);
  }

  const proposedIds = candidateLines.flatMap((l) =>
    l.status === 'proposed' && l.proposalId ? [l.proposalId] : [],
  );
  const entryIds = [...new Set(bookedLineEntries.map((e) => e.entryId))];

  const [pendingProposals, entryCounterLines] = await Promise.all([
    proposedIds.length === 0
      ? []
      : db
          .select({
            id: financeProposals.id,
            adminId: financeProposals.adminId,
            status: financeProposals.status,
            origin: financeProposals.origin,
            lines: financeProposals.lines,
          })
          .from(financeProposals)
          .where(
            and(
              inArray(financeProposals.id, proposedIds),
              inArray(financeProposals.status, ['draft', 'approved']),
            ),
          ),
    entryIds.length === 0
      ? []
      : db
          .select({
            id: financeLines.id,
            entryId: financeLines.entryId,
            accountId: financeLines.accountId,
            debit: financeLines.debit,
            credit: financeLines.credit,
            bankLineId: financeLines.bankLineId,
          })
          .from(financeLines)
          .where(
            and(
              inArray(financeLines.entryId, entryIds),
              inArray(financeLines.accountId, [...new Set([...allBankLedgerIds, ...transitAccountIds])]),
            ),
          ),
  ]);

  const pendingById = new Map(pendingProposals.map((p) => [p.id, p]));
  const linesByEntry = new Map<string, (typeof entryCounterLines)[number][]>();
  for (const cl of entryCounterLines) {
    const list = linesByEntry.get(cl.entryId) ?? [];
    list.push(cl);
    linesByEntry.set(cl.entryId, list);
  }

  // Build Direction 1 covers & Direction 2 transit legs per administration.
  const coveredLegs = new Map<string, OwnTransferMatch>();
  const transitLegsByAdmin = new Map<string, TransitBookedLeg[]>();

  for (const adminId of multiAdminIds) {
    const accounts = bankAccountsByAdmin.get(adminId) ?? [];
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const byIban = new Map(accounts.map((a) => [a.iban, a]));

    const adminCovers: Parameters<typeof matchAlreadyBookedLegs>[1][number][] = [];
    const adminTransitLegs: TransitBookedLeg[] = [];
    const seenTransit = new Set<string>();

    for (const src of bookedLineEntries) {
      if (src.adminId !== adminId) continue;
      const srcBank = byId.get(src.srcBankAccountId);
      if (!srcBank) continue;
      const lines = linesByEntry.get(src.entryId) ?? [];
      const srcIban = normalizeIban(src.srcCounterpartyIban);

      // Direction 2: booked bank line posted through `transit`.
      if (
        !seenTransit.has(src.bankLineId) &&
        lines.some((l) => l.id !== src.srcLineId && transitAccountIds.has(l.accountId))
      ) {
        seenTransit.add(src.bankLineId);
        adminTransitLegs.push({
          adminId,
          bankLineId: src.bankLineId,
          bankAccountId: srcBank.id,
          bankAccountName: srcBank.name,
          accountCode: srcBank.accountCode,
          bookingDate: src.srcBookingDate,
          amount: src.srcAmount,
          counterpartyIban: srcIban,
          entryNumber: src.entryNumber,
        });
      }

      // Direction 1: old-style entry naming another own bank account with a line on that account's ledger account.
      if (!srcIban) continue;
      const targetBank = byIban.get(srcIban);
      if (!targetBank || targetBank.id === srcBank.id) continue;
      for (const cl of lines) {
        if (cl.id === src.srcLineId || cl.bankLineId !== null) continue;
        if (cl.accountId !== targetBank.accountId) continue;
        const signed = cl.debit - cl.credit;
        if (signed === 0) continue;
        adminCovers.push({
          id: cl.id,
          entryNumber: src.entryNumber,
          srcBankAccountId: srcBank.id,
          srcCounterpartyIban: srcIban,
          srcBookingDate: src.srcBookingDate,
          targetAccountId: cl.accountId,
          signedAmount: signed,
        });
      }
    }

    if (adminTransitLegs.length > 0) transitLegsByAdmin.set(adminId, adminTransitLegs);

    if (adminCovers.length > 0) {
      const ownIbanSet = new Set(allOwnIbans);
      const roleOf = transitCodesByAdmin.get(adminId);
      const adminLegs: Parameters<typeof matchAlreadyBookedLegs>[0][number][] = [];
      for (const l of candidateLines) {
        if (l.adminId !== adminId) continue;
        const normIban = normalizeIban(l.counterpartyIban);
        if (!normIban || !ownIbanSet.has(normIban)) continue;
        const other = byIban.get(normIban);
        const mine = byId.get(l.bankAccountId);
        if (!other || !mine || other.id === mine.id) continue;
        if (l.status === 'proposed') {
          const prop = l.proposalId ? pendingById.get(l.proposalId) : undefined;
          if (!prop || !isTransitDraft(prop, roleOf)) continue;
        }
        adminLegs.push({
          id: l.id,
          bankAccountId: mine.id,
          otherBankAccountId: other.id,
          otherBankAccountName: other.name,
          myAccountId: mine.accountId,
          myIban: mine.iban,
          bookingDate: l.bookingDate,
          amount: l.amount,
          status: l.status as 'ignored' | 'new' | 'proposed',
        });
      }
      for (const [lineId, match] of matchAlreadyBookedLegs(adminLegs, adminCovers)) {
        coveredLegs.set(lineId, match);
      }
    }
  }

  return { coveredLegs, transitLegsByAdmin, bankAccountsByAdmin };
}
