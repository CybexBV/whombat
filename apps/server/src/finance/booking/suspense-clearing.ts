/**
 * Suspense clearing by amount, line by line, over all dates with a period-end cutoff (docs/architecture/finance.md,
 * release C1):
 * - A bank-line entry (or document entry) with a non-zero net amount on a suspense account counts as cleared when a
 *   qualifying clearing memorial (a posted entry with no bank line and no document, not reversed, not a reversal and
 *   not an imported opening balance) dated on or after the original entry carries a suspense line on the same account
 *   of the exact opposite amount;
 * - Each memorial suspense line clears at most one open entry, the oldest it fits (so three lines cleared by one
 *   memorial with three suspense lines all count, while one memorial of their total clears none);
 * - Pairing runs over all dates, while a period view (`to`) treats a line as cleared only when its memorial is dated
 *   on or before `to`;
 * - A filed VAT return's settlement takes no part in pairing: what it puts on suspense is the return's own difference,
 *   listed for the accountant as such, and never clears a bank line that happens to have the opposite amount;
 * - Also computes Overview's fiscal-year waiting payment count, BV corporate-tax check, and VAT's narrower incoming
 *   payment counts (shared by `overview.ts`, `reports/vat.ts` and `reports/accountant.ts`).
 */
import type { DraftAnswer, DraftOrigin, FinanceDate } from '@whombat/core';
import { chartTemplate, normalizeIban, normalizeName } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { settlementEntries } from '../vat-filing/facts';
import type { AdministrationRow } from '../views';
import { NOT_IMPORTED_OPENING_SQL, NOT_REVERSED_ENTRY_SQL } from './answers-payroll';

type Reader = Db | Tx;

export interface SuspenseEntryInput {
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  accountId: string;
  accountCode: string;
  accountName: string;
  /** Signed net `debit - credit` that this entry placed on `accountId` (non-zero). */
  net: number;
  /** Bank line linked to this entry, or null for non-bank entries (e.g. unplaced payroll/invoice line). */
  bankLineId: string | null;
  counterpartyName: string | null;
  description: string;
  answer: DraftAnswer | null;
  isFallback: boolean;
  /**
   * Its suspense line carries a VAT code: the VAT was taken from the document while the account is the accountant's to
   * choose (*Let my accountant decide*, or Whombat's own draft that didn't know the account), so the VAT is a guess.
   */
  vatGuess?: boolean;
}

export interface ClearingMemorialLineInput {
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  lineId: string;
  lineNo: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  /** Signed `debit - credit` of this individual memorial suspense line (non-zero). */
  signed: number;
  description: string;
}

export interface PairedSuspenseEntry extends SuspenseEntryInput {
  clearedOn: FinanceDate | null;
  clearedByEntryId: string | null;
  clearedByLineId: string | null;
}

export interface SuspensePairingResult {
  entries: PairedSuspenseEntry[];
  unpairedMemorials: ClearingMemorialLineInput[];
  /** True when at least one suspense entry was cleared by a memorial paired by amount. */
  pairedByAmount: boolean;
}

/**
 * Pure line-by-line pairing of suspense entries with qualifying clearing memorial lines over all dates.
 * - Candidates are ordered oldest-first by `(entryDate, entryNumber, entryId)`.
 * - Memorial lines are ordered oldest-first by `(entryDate, entryNumber, lineNo)`.
 * - Each memorial line clears the oldest unmatched candidate on the same `accountId` with
 *   `candidate.entryDate <= memorial.entryDate` and `memorial.signed === -candidate.net`.
 */
export function pairSuspenseClearing(
  entries: readonly SuspenseEntryInput[],
  memorialLines: readonly ClearingMemorialLineInput[],
): SuspensePairingResult {
  const sortedEntries: PairedSuspenseEntry[] = [...entries]
    .sort(
      (a, b) =>
        (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0) ||
        a.entryNumber - b.entryNumber ||
        (a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0),
    )
    .map((e) => ({
      ...e,
      clearedOn: null,
      clearedByEntryId: null,
      clearedByLineId: null,
    }));

  const sortedMemorials = [...memorialLines].sort(
    (a, b) =>
      (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0) ||
      a.entryNumber - b.entryNumber ||
      a.lineNo - b.lineNo,
  );

  const unpairedMemorials: ClearingMemorialLineInput[] = [];
  let pairedByAmount = false;

  for (const m of sortedMemorials) {
    const match = sortedEntries.find(
      (c) =>
        c.clearedOn === null &&
        c.accountId === m.accountId &&
        c.entryDate <= m.entryDate &&
        m.signed === -c.net,
    );
    if (match) {
      match.clearedOn = m.entryDate;
      match.clearedByEntryId = m.entryId;
      match.clearedByLineId = m.lineId;
      pairedByAmount = true;
    } else {
      unpairedMemorials.push(m);
    }
  }

  return { entries: sortedEntries, unpairedMemorials, pairedByAmount };
}

/** Whether a paired suspense entry is still uncleared as of `periodEnd` (memorials after `periodEnd` don't hide it). */
export function isSuspenseUnclearedAsOf(entry: PairedSuspenseEntry, periodEnd: FinanceDate): boolean {
  return entry.clearedOn === null || entry.clearedOn > periodEnd;
}

/**
 * Loads all suspense activity for `adminId` over all dates and pairs bank/document suspense entries with
 * qualifying clearing memorials. Reversed entries, reversals and imported opening balances are excluded.
 */
export async function loadSuspenseClearing(
  db: Reader,
  adminId: string,
): Promise<
  SuspensePairingResult & {
    suspenseAccountIds: string[];
    /** The suspense lines of filed VAT returns' settlements, kept out of pairing. */
    vatSettlementLines: ClearingMemorialLineInput[];
  }
> {
  const suspenseAccounts = await db
    .select({ id: financeAccounts.id, code: financeAccounts.code, name: financeAccounts.name })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.role, 'suspense')));

  if (suspenseAccounts.length === 0) {
    return {
      entries: [],
      unpairedMemorials: [],
      pairedByAmount: false,
      suspenseAccountIds: [],
      vatSettlementLines: [],
    };
  }
  const suspenseIds = suspenseAccounts.map((a) => a.id);
  const suspenseById = new Map(suspenseAccounts.map((a) => [a.id, a]));

  // Find every active (non-reversed, non-reversal, non-opening-import) entry that touches any suspense account.
  const entryIdsRows = await db
    .selectDistinct({ entryId: financeLines.entryId })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, suspenseIds),
        sql`${financeEntries.reversesEntryId} is null`,
        NOT_REVERSED_ENTRY_SQL,
        NOT_IMPORTED_OPENING_SQL,
      ),
    );
  if (entryIdsRows.length === 0) {
    return {
      entries: [],
      unpairedMemorials: [],
      pairedByAmount: false,
      suspenseAccountIds: suspenseIds,
      vatSettlementLines: [],
    };
  }

  const entryIds = entryIdsRows.map((r) => r.entryId);
  const rows = await db
    .select({
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      entryDescription: financeEntries.description,
      lineId: financeLines.id,
      lineNo: financeLines.lineNo,
      accountId: financeLines.accountId,
      debit: financeLines.debit,
      credit: financeLines.credit,
      lineDescription: financeLines.description,
      vatCode: financeLines.vatCode,
      bankLineId: financeLines.bankLineId,
      documentId: financeLines.documentId,
      postingProposalVersion: financePostings.proposalVersion,
      proposalOrigin: financeProposals.origin,
      proposalEdited: financeProposals.edited,
      bankCounterparty: financeBankLines.counterpartyName,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeBankLines, eq(financeBankLines.id, financeLines.bankLineId))
    .where(inArray(financeLines.entryId, entryIds))
    .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number), asc(financeLines.lineNo));

  const byEntry = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byEntry.get(r.entryId) ?? [];
    list.push(r);
    byEntry.set(r.entryId, list);
  }

  const candidates: SuspenseEntryInput[] = [];
  const memorialLines: ClearingMemorialLineInput[] = [];
  const vatSettlementLines: ClearingMemorialLineInput[] = [];
  const vatSettlements = await settlementEntries(db, adminId);

  for (const [entryId, entryRows] of byEntry) {
    const first = entryRows[0];
    if (!first) continue;
    const bankRow = entryRows.find((r) => r.bankLineId !== null) ?? null;
    const hasBankLine = bankRow !== null;
    const hasDocument = entryRows.some((r) => r.documentId !== null);

    const isUneditedV1 = first.postingProposalVersion === 1 && !first.proposalEdited;
    const origin = (first.proposalOrigin as DraftOrigin | null) ?? null;
    const answer: DraftAnswer | null = isUneditedV1 && origin?.kind === 'answer' ? origin.answer : null;
    const isFallback = isUneditedV1 && origin?.kind === 'fallback';

    if (!hasBankLine && !hasDocument) {
      // Qualifying clearing memorial: each individual suspense line clears one bank line by exact opposite amount. A
      // filed return's settlement is kept apart.
      const into = vatSettlements.has(entryId) ? vatSettlementLines : memorialLines;
      for (const r of entryRows) {
        const acc = suspenseById.get(r.accountId);
        if (!acc) continue;
        const signed = r.debit - r.credit;
        if (signed === 0) continue;
        into.push({
          entryId,
          entryNumber: first.entryNumber,
          entryDate: first.entryDate,
          lineId: r.lineId,
          lineNo: r.lineNo,
          accountId: acc.id,
          accountCode: acc.code,
          accountName: acc.name,
          signed,
          description: r.lineDescription || first.entryDescription,
        });
      }
      continue;
    }

    // Bank-line entry (or document entry) with a non-zero net amount on a suspense account.
    const netByAccount = new Map<string, number>();
    for (const r of entryRows) {
      if (!suspenseById.has(r.accountId)) continue;
      netByAccount.set(r.accountId, (netByAccount.get(r.accountId) ?? 0) + (r.debit - r.credit));
    }
    for (const [accountId, net] of netByAccount) {
      if (net === 0) continue;
      const acc = suspenseById.get(accountId);
      if (!acc) continue;
      candidates.push({
        entryId,
        entryNumber: first.entryNumber,
        entryDate: first.entryDate,
        accountId: acc.id,
        accountCode: acc.code,
        accountName: acc.name,
        net,
        bankLineId: bankRow?.bankLineId ?? null,
        counterpartyName: bankRow?.bankCounterparty ?? null,
        description: first.entryDescription,
        answer,
        isFallback,
        vatGuess: entryRows.some(
          (r) => r.accountId === accountId && r.vatCode !== null && r.vatCode !== 'none',
        ),
      });
    }
  }

  return {
    ...pairSuspenseClearing(candidates, memorialLines),
    suspenseAccountIds: suspenseIds,
    vatSettlementLines,
  };
}

const CORP_TAX_TEMPLATE_NAME = normalizeName(
  chartTemplate('nl_small_business').find((a) => a.code === '9000')?.name ?? 'Vennootschapsbelasting',
);

/**
 * Computes Overview's result waiting-payment count and BV before-corporate-tax flag over `[from, to]`:
 * - `waitingPayments`: distinct bank lines of `admin` dated `>= max(from, startDate)` and `<= to` (not `ignored`),
 *   either not booked yet (`new`/`proposed`, closed months included) OR booked onto suspense and still uncleared as of `to`;
 * - `beforeCorporateTax`: true for a BV while `[from, to]` has no non-reversed, non-reversal, non-opening posted line on
 *   code `9000` still named `Vennootschapsbelasting`.
 */
export async function overviewResultNotes(
  db: Reader,
  admin: Pick<AdministrationRow, 'id' | 'startDate' | 'formKind'>,
  from: FinanceDate,
  to: FinanceDate,
): Promise<{ waitingPayments: number; beforeCorporateTax: boolean }> {
  const effectiveFrom = admin.startDate > from ? admin.startDate : from;
  const [unbookedLines, suspense, corpTaxAccounts] = await Promise.all([
    db
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, admin.id),
          gte(financeBankLines.bookingDate, effectiveFrom),
          lte(financeBankLines.bookingDate, to),
          inArray(financeBankLines.status, ['new', 'proposed']),
        ),
      ),
    loadSuspenseClearing(db, admin.id),
    admin.formKind === 'bv'
      ? db
          .select({ id: financeAccounts.id, name: financeAccounts.name })
          .from(financeAccounts)
          .where(and(eq(financeAccounts.adminId, admin.id), eq(financeAccounts.code, '9000')))
      : Promise.resolve([]),
  ]);

  const waitingLineIds = new Set(unbookedLines.map((l) => l.id));
  const unclearedBankIds = [
    ...new Set(
      suspense.entries.flatMap((e) => (e.bankLineId && isSuspenseUnclearedAsOf(e, to) ? [e.bankLineId] : [])),
    ),
  ];
  if (unclearedBankIds.length > 0) {
    const bookedSuspenseLines = await db
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, admin.id),
          inArray(financeBankLines.id, unclearedBankIds),
          gte(financeBankLines.bookingDate, effectiveFrom),
          lte(financeBankLines.bookingDate, to),
          ne(financeBankLines.status, 'ignored'),
        ),
      );
    for (const l of bookedSuspenseLines) waitingLineIds.add(l.id);
  }

  let beforeCorporateTax = false;
  if (admin.formKind === 'bv') {
    const vpbExpense = corpTaxAccounts.find((a) => normalizeName(a.name) === CORP_TAX_TEMPLATE_NAME);
    if (!vpbExpense) {
      beforeCorporateTax = true;
    } else {
      const [posted] = await db
        .select({ id: financeLines.id })
        .from(financeLines)
        .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
        .where(
          and(
            eq(financeLines.adminId, admin.id),
            eq(financeLines.accountId, vpbExpense.id),
            gte(financeEntries.entryDate, from),
            lte(financeEntries.entryDate, to),
            sql`${financeEntries.reversesEntryId} is null`,
            NOT_REVERSED_ENTRY_SQL,
            NOT_IMPORTED_OPENING_SQL,
          ),
        )
        .limit(1);
      beforeCorporateTax = !posted;
    }
  }

  return { waitingPayments: waitingLineIds.size, beforeCorporateTax };
}

/**
 * The days of `admin`'s bank lines dated in `[from, to]` (not `ignored`) that are booked onto suspense and still
 * uncleared as of `asOf`: payments set aside for the accountant or to decide later, one day per line. Completeness and
 * the accountant checklist count them apart from the payments nobody answered yet.
 */
export async function setAsidePaymentDays(
  db: Reader,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
  asOf: FinanceDate,
): Promise<FinanceDate[]> {
  if (from > to) return [];
  const suspense = await loadSuspenseClearing(db, adminId);
  const ids = [
    ...new Set(
      suspense.entries.flatMap((e) =>
        e.bankLineId && isSuspenseUnclearedAsOf(e, asOf) ? [e.bankLineId] : [],
      ),
    ),
  ];
  if (ids.length === 0) return [];
  const rows = await db
    .select({ day: financeBankLines.bookingDate })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.adminId, adminId),
        sql`${financeBankLines.id} = any(${sql.param(ids)}::text[])`,
        gte(financeBankLines.bookingDate, from),
        lte(financeBankLines.bookingDate, to),
        ne(financeBankLines.status, 'ignored'),
      ),
    );
  return rows.map((r) => r.day);
}

/**
 * Computes the narrower incoming-payment counts shared by `VatReport` and Overview's `vat` block over `[from, to]`:
 * - `incomingWaiting`: incoming bank lines (`amount > 0`, `>= startDate`, not `ignored`) in `[from, to]` that are not
 *   booked yet OR booked onto suspense and still uncleared as of `to`;
 * - `incomingOtherAnswers`: incoming bank lines (`amount > 0`, `>= startDate`, not `ignored`) in `[from, to]` booked as
 *   private (`money_from_you` / `private_deposits`), `current_account`, or `own_transfer`/`transit` WITHOUT one of the
 *   business's own bank accounts' IBANs (classified by unedited v1 `origin`, else account role).
 */
export async function vatIncomingPaymentCounts(
  db: Reader,
  admin: Pick<AdministrationRow, 'id' | 'startDate'>,
  from: FinanceDate,
  to: FinanceDate,
): Promise<{ incomingWaiting: number; incomingOtherAnswers: number }> {
  const effectiveFrom = admin.startDate > from ? admin.startDate : from;
  if (effectiveFrom > to) return { incomingWaiting: 0, incomingOtherAnswers: 0 };

  const [incomingLines, ownBankRows, suspense] = await Promise.all([
    db
      .select({
        id: financeBankLines.id,
        status: financeBankLines.status,
        counterpartyIban: financeBankLines.counterpartyIban,
      })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, admin.id),
          gte(financeBankLines.bookingDate, effectiveFrom),
          lte(financeBankLines.bookingDate, to),
          sql`${financeBankLines.amount} > 0`,
          ne(financeBankLines.status, 'ignored'),
        ),
      ),
    db
      .select({ iban: financeBankAccounts.iban })
      .from(financeBankAccounts)
      .where(eq(financeBankAccounts.adminId, admin.id)),
    loadSuspenseClearing(db, admin.id),
  ]);

  if (incomingLines.length === 0) return { incomingWaiting: 0, incomingOtherAnswers: 0 };

  const ownIbans = new Set(
    ownBankRows.flatMap((b) => {
      const n = normalizeIban(b.iban);
      return n ? [n] : [];
    }),
  );
  const unclearedBankIds = new Set(
    suspense.entries.flatMap((e) => (e.bankLineId && isSuspenseUnclearedAsOf(e, to) ? [e.bankLineId] : [])),
  );

  const waitingIds = new Set<string>();
  const bookedToInspect: { id: string; isOwnIban: boolean }[] = [];

  for (const l of incomingLines) {
    if (l.status === 'new' || l.status === 'proposed' || unclearedBankIds.has(l.id)) {
      waitingIds.add(l.id);
    } else if (l.status === 'booked') {
      const norm = normalizeIban(l.counterpartyIban);
      bookedToInspect.push({ id: l.id, isOwnIban: norm !== null && ownIbans.has(norm) });
    }
  }

  let incomingOtherAnswers = 0;
  if (bookedToInspect.length > 0) {
    const bookedIds = bookedToInspect.map((b) => b.id);
    const ownIbanByLine = new Map(bookedToInspect.map((b) => [b.id, b.isOwnIban]));

    // Find active posted entries for these booked incoming bank lines.
    const bankPosted = await db
      .select({
        bankLineId: financeLines.bankLineId,
        entryId: financeEntries.id,
        proposalVersion: financePostings.proposalVersion,
        proposalOrigin: financeProposals.origin,
        proposalEdited: financeProposals.edited,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
      .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
      .where(
        and(
          eq(financeLines.adminId, admin.id),
          inArray(financeLines.bankLineId, bookedIds),
          sql`${financeEntries.reversesEntryId} is null`,
          NOT_REVERSED_ENTRY_SQL,
          NOT_IMPORTED_OPENING_SQL,
        ),
      );

    const entryIds = [...new Set(bankPosted.map((r) => r.entryId))];
    const counterRolesByEntry = new Map<string, Set<string>>();
    if (entryIds.length > 0) {
      const counterLines = await db
        .select({
          entryId: financeLines.entryId,
          role: financeAccounts.role,
          bankLineId: financeLines.bankLineId,
        })
        .from(financeLines)
        .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
        .where(inArray(financeLines.entryId, entryIds));
      for (const cl of counterLines) {
        if (cl.bankLineId !== null || !cl.role) continue;
        const set = counterRolesByEntry.get(cl.entryId) ?? new Set<string>();
        set.add(cl.role);
        counterRolesByEntry.set(cl.entryId, set);
      }
    }

    const otherAnswerLineIds = new Set<string>();
    for (const bp of bankPosted) {
      if (!bp.bankLineId || waitingIds.has(bp.bankLineId)) continue;
      const isOwnIban = ownIbanByLine.get(bp.bankLineId) ?? false;
      const uneditedV1 = bp.proposalVersion === 1 && !bp.proposalEdited;
      const origin = (bp.proposalOrigin as DraftOrigin | null) ?? null;

      if (uneditedV1 && (origin?.kind === 'answer' || origin?.kind === 'own_transfer')) {
        if (
          origin.kind === 'answer' &&
          (origin.answer === 'current_account' || origin.answer === 'money_from_you')
        ) {
          otherAnswerLineIds.add(bp.bankLineId);
        } else if (
          (origin.kind === 'own_transfer' ||
            (origin.kind === 'answer' && origin.answer === 'own_transfer')) &&
          !isOwnIban
        ) {
          otherAnswerLineIds.add(bp.bankLineId);
        }
      } else {
        const roles = counterRolesByEntry.get(bp.entryId) ?? new Set<string>();
        if (
          roles.has('current_account') ||
          roles.has('private_deposits') ||
          roles.has('private_withdrawals') ||
          (roles.has('transit') && !isOwnIban)
        ) {
          otherAnswerLineIds.add(bp.bankLineId);
        }
      }
    }
    incomingOtherAnswers = otherAnswerLineIds.size;
  }

  return { incomingWaiting: waitingIds.size, incomingOtherAnswers };
}

/**
 * How many bookings dated in `[from, to]` still wait on suspense as of `to` with VAT Whombat took from the document
 * (`vatGuess`): their VAT is a guess for the accountant to check.
 */
export async function vatGuessCount(
  db: Reader,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
): Promise<number> {
  const suspense = await loadSuspenseClearing(db, adminId);
  return new Set(
    suspense.entries
      .filter((e) => e.vatGuess && e.entryDate >= from && e.entryDate <= to && isSuspenseUnclearedAsOf(e, to))
      .map((e) => e.entryId),
  ).size;
}
