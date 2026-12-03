/**
 * What a VAT return marked *Filed* reads from the books (docs/architecture/finance.md, “VAT return: filed, settled,
 * paid”): the chart's VAT accounts, the period's movement on them as the return counts it, settlements already booked
 * by hand, the statements, the documents not booked yet, documents that arrived late, the filings themselves and the
 * tax answers that paid them. Reads only; the rules are core's (`vat-filing.ts`).
 */
import type { AccountType, PeriodKey } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { and, eq, gt, gte, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeLines,
  financePeriods,
  financePostings,
  financeProposals,
  financeVatFilings,
} from '../../db/schema/index';
import { dayIn } from '../dates';
import { exactCents } from '../reports/balances';

type Reader = Db | Tx;

/** The accounts whose period movement the return counts as VAT: input VAT, VAT owed and reverse-charged VAT. */
export const VAT_ACCOUNT_ROLES: ReadonlySet<string> = new Set([
  'vat_receivable',
  'vat_payable',
  'vat_reverse_charge',
]);

/** Purchase documents: their input VAT counts in the period they are received in. */
export const PURCHASE_DOSSIER_KINDS = ['purchase_invoice', 'purchase_credit_note', 'receipt'] as const;

export interface FilingAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  role: string | null;
  activeFrom: string | null;
  activeUntil: string | null;
}

export type FilingRow = typeof financeVatFilings.$inferSelect;

/** An opening balance an import posted, or its reversal: it carries what earlier returns counted. */
const OPENING_IMPORT_SQL = sql<boolean>`(${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
  select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId} and brought.import_id is not null)))`;
const REVERSED_SQL = sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`;
const TOUCHES_BANK_SQL = sql<boolean>`exists (select 1 from finance_lines bl join finance_bank_accounts ba
  on ba.account_id = bl.account_id where bl.entry_id = ${financeEntries.id})`;

export async function filingChart(db: Reader, adminId: string): Promise<FilingAccount[]> {
  return db
    .select({
      id: financeAccounts.id,
      code: financeAccounts.code,
      name: financeAccounts.name,
      type: financeAccounts.type,
      role: financeAccounts.role,
      activeFrom: financeAccounts.activeFrom,
      activeUntil: financeAccounts.activeUntil,
    })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, adminId));
}

/** The account with `role`, when it is open on `day` (a chart has at most one per role). */
export function roleAccount(
  chart: readonly FilingAccount[],
  role: string,
  day: string,
): FilingAccount | null {
  const account = chart.find((a) => a.role === role);
  if (!account) return null;
  if (
    (account.activeFrom !== null && account.activeFrom > day) ||
    (account.activeUntil !== null && account.activeUntil < day)
  )
    return null;
  return account;
}

/** The live filing of each period, by period key. */
export async function liveFilings(db: Reader, adminId: string): Promise<Map<string, FilingRow>> {
  const rows = await db
    .select()
    .from(financeVatFilings)
    .where(and(eq(financeVatFilings.adminId, adminId), isNull(financeVatFilings.withdrawnAt)));
  return new Map(rows.map((r) => [r.periodKey, r]));
}

/** Every filing's settlement draft, live or withdrawn, with its period, by proposal id. */
async function filingSettlements(db: Reader, adminId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ periodKey: financeVatFilings.periodKey, proposalId: financeVatFilings.settlementProposalId })
    .from(financeVatFilings)
    .where(eq(financeVatFilings.adminId, adminId));
  return new Map(rows.flatMap((r) => (r.proposalId ? [[r.proposalId, r.periodKey] as const] : [])));
}

/** The entry each posted settlement draft became, with the filing's period, by entry id. */
export async function settlementEntries(db: Reader, adminId: string): Promise<Map<string, string>> {
  const byProposal = await filingSettlements(db, adminId);
  if (byProposal.size === 0) return new Map();
  const rows = await db
    .select({ id: financeProposals.id, entryId: financeProposals.entryId })
    .from(financeProposals)
    .where(and(inArray(financeProposals.id, [...byProposal.keys()]), eq(financeProposals.status, 'posted')));
  return new Map(
    rows.flatMap((r) => (r.entryId ? [[r.entryId, byProposal.get(r.id) as string] as const] : [])),
  );
}

/** The months closed now, as `YYYY-MM`. */
export async function closedMonths(db: Reader, adminId: string): Promise<Set<PeriodKey>> {
  const rows = await db
    .select({ startsOn: financePeriods.startsOn })
    .from(financePeriods)
    .where(and(eq(financePeriods.adminId, adminId), eq(financePeriods.status, 'closed')));
  return new Set(rows.map((r) => r.startsOn.slice(0, 7)));
}

/** The journal's last entry number: the cut-off a filing freezes. */
export async function lastEntryNumber(db: Reader, adminId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number | null>`max(${financeEntries.number})` })
    .from(financeEntries)
    .where(eq(financeEntries.adminId, adminId));
  return Number(row?.n ?? 0);
}

export interface HandSettlement {
  entryId: string;
  entryNumber: number;
  entryDate: string;
}

export interface PeriodVatMovement {
  /** Per VAT account id: the movement the return counts (debit positive) and what settlements moved. */
  vat: Map<string, { movement: number; settled: number }>;
  settlementSettled: number;
  roundingSettled: number;
  /** Settlements booked by hand (or by an earlier filing of the period) read as already moved. */
  hand: HandSettlement[];
}

/**
 * The period's movement on the VAT accounts, read with the return's own filters (no imported opening balance, no line
 * coded `none`), and the settlements already in the books for it: entries that don't touch the bank, aren't reversed
 * and aren't reversals, with a line coded `none` on a VAT account, dated in the period, plus the entries an earlier
 * filing of this period drafted wherever they are dated. A filing's settlement for another period is never one.
 */
export async function periodVatMovement(
  db: Reader,
  adminId: string,
  period: PeriodKey,
  chart: readonly FilingAccount[],
  excludeEntryIds: ReadonlySet<string> = new Set(),
): Promise<PeriodVatMovement> {
  const { from, to } = periodRange(period);
  const vatIds = new Set(
    chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)).map((a) => a.id),
  );
  const settlementIds = new Set(chart.filter((a) => a.role === 'vat_settlement').map((a) => a.id));
  const roundingIds = new Set(chart.filter((a) => a.role === 'rounding').map((a) => a.id));
  const out: PeriodVatMovement = { vat: new Map(), settlementSettled: 0, roundingSettled: 0, hand: [] };
  for (const id of vatIds) out.vat.set(id, { movement: 0, settled: 0 });
  const accountIds = [...vatIds, ...settlementIds, ...roundingIds];
  if (accountIds.length === 0) return out;
  const settlements = await settlementEntries(db, adminId);
  const ownSettlements = [...settlements].filter(([, p]) => p === period).map(([id]) => id);
  const rows = await db
    .select({
      accountId: financeLines.accountId,
      vatCode: financeLines.vatCode,
      debit: financeLines.debit,
      credit: financeLines.credit,
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      reverses: financeEntries.reversesEntryId,
      opening: OPENING_IMPORT_SQL,
      reversed: REVERSED_SQL,
      bank: TOUCHES_BANK_SQL,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, accountIds),
        or(
          and(gte(financeEntries.entryDate, from), lte(financeEntries.entryDate, to)),
          ownSettlements.length > 0 ? inArray(financeEntries.id, ownSettlements) : sql`false`,
        ),
      ),
    );
  // An entry is a settlement when one of its lines on a VAT account is coded `none`.
  const settling = new Set<string>();
  for (const r of rows) {
    if (excludeEntryIds.has(r.entryId)) continue;
    if (r.opening || r.reversed || r.reverses !== null || r.bank) continue;
    const other = settlements.get(r.entryId);
    if (other !== undefined && other !== period) continue;
    if (vatIds.has(r.accountId) && r.vatCode === 'none') settling.add(r.entryId);
  }
  const hand = new Map<string, HandSettlement>();
  for (const r of rows) {
    const signed = r.debit - r.credit;
    const inPeriod = r.entryDate >= from && r.entryDate <= to;
    if (vatIds.has(r.accountId) && inPeriod && !r.opening && r.vatCode !== 'none') {
      const acc = out.vat.get(r.accountId);
      if (acc) acc.movement += signed;
    }
    if (!settling.has(r.entryId)) continue;
    hand.set(r.entryId, { entryId: r.entryId, entryNumber: r.entryNumber, entryDate: r.entryDate });
    if (vatIds.has(r.accountId) && r.vatCode === 'none') {
      const acc = out.vat.get(r.accountId);
      if (acc) acc.settled += signed;
    } else if (settlementIds.has(r.accountId)) out.settlementSettled += signed;
    else if (roundingIds.has(r.accountId)) out.roundingSettled += signed;
  }
  out.hand = [...hand.values()].sort((a, b) => a.entryNumber - b.entryNumber);
  return out;
}

/** Each bank account with its statements' days and balances. */
export async function bankStatementSpans(
  db: Reader,
  adminId: string,
): Promise<
  {
    id: string;
    name: string;
    statements: { fromDate: string; toDate: string; openingBalance: number; closingBalance: number }[];
  }[]
> {
  const [accounts, statements] = await Promise.all([
    db
      .select({ id: financeBankAccounts.id, name: financeBankAccounts.name })
      .from(financeBankAccounts)
      .where(eq(financeBankAccounts.adminId, adminId)),
    db
      .select({
        bankAccountId: financeBankStatements.bankAccountId,
        fromDate: financeBankStatements.fromDate,
        toDate: financeBankStatements.toDate,
        openingBalance: financeBankStatements.openingBalance,
        closingBalance: financeBankStatements.closingBalance,
      })
      .from(financeBankStatements)
      .where(eq(financeBankStatements.adminId, adminId)),
  ]);
  return accounts.map((a) => ({
    ...a,
    statements: statements.filter((s) => s.bankAccountId === a.id),
  }));
}

/** Documents with an invoice date in the period that aren't booked yet (set aside and private ones aside). */
export async function unbookedDocumentCount(db: Reader, adminId: string, period: PeriodKey): Promise<number> {
  const { from, to } = periodRange(period);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.adminId, adminId),
        notInArray(financeDossiers.status, ['booked', 'duplicate', 'not_invoice']),
        isNull(financeDossiers.setAsideAt),
        isNull(financeDossiers.privateAt),
        sql`${financeDossiers.fields}->>'issueDate' between ${from} and ${to}`,
      ),
    );
  return Number(row?.n ?? 0);
}

export interface LateDocumentRow {
  dossierId: string;
  counterpartyName: string | null;
  invoiceNumber: string | null;
  issueDate: string;
  arrivedOn: string;
  status: string;
  entryDate: string | null;
}

/**
 * Purchase documents that reached Whombat after the VAT period of their invoice date ended: those dated in `issued`,
 * or those that arrived in `arrived` (either range, each `[from, to]`). The arrival is the first time any of the
 * dossier's files came in, as a day in the box's time zone.
 */
export async function lateDocuments(
  db: Reader,
  adminId: string,
  timeZone: string,
  cadenceEnd: (issueDate: string) => string,
  range: { issued?: { from: string; to: string }; arrived?: { from: string; to: string } },
  limit = 200,
): Promise<LateDocumentRow[]> {
  const issued = range.issued;
  const rows = await db
    .select({
      dossierId: financeDossiers.id,
      status: financeDossiers.status,
      fields: financeDossiers.fields,
      cpName: financeCounterparties.name,
      arrivedAt: sql<Date>`min(${financeDocuments.receivedAt})`,
    })
    .from(financeDossiers)
    .innerJoin(financeDossierDocuments, eq(financeDossierDocuments.dossierId, financeDossiers.id))
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.adminId, adminId),
        inArray(financeDossiers.kind, [...PURCHASE_DOSSIER_KINDS]),
        notInArray(financeDossiers.status, ['duplicate', 'not_invoice']),
        isNull(financeDossiers.privateAt),
        sql`${financeDossiers.fields}->>'issueDate' is not null`,
        issued
          ? sql`${financeDossiers.fields}->>'issueDate' between ${issued.from} and ${issued.to}`
          : sql`true`,
      ),
    )
    .groupBy(financeDossiers.id, financeCounterparties.name);
  const late = rows.flatMap((r) => {
    const issueDate = r.fields.issueDate;
    if (!issueDate) return [];
    const arrivedOn = dayIn(new Date(r.arrivedAt), timeZone);
    if (arrivedOn <= cadenceEnd(issueDate)) return [];
    if (range.arrived && (arrivedOn < range.arrived.from || arrivedOn > range.arrived.to)) return [];
    return [
      {
        dossierId: r.dossierId,
        counterpartyName: r.cpName ?? r.fields.supplier?.name ?? null,
        invoiceNumber: r.fields.invoiceNumber ?? null,
        issueDate,
        arrivedOn,
        status: r.status,
        entryDate: null as string | null,
      },
    ];
  });
  late.sort((a, b) => (a.arrivedOn < b.arrivedOn ? -1 : a.arrivedOn > b.arrivedOn ? 1 : 0));
  const page = late.slice(0, limit);
  if (page.length === 0) return page;
  const posted = await db
    .select({ dossierId: financeProposals.dossierId, entryDate: financeEntries.entryDate })
    .from(financeProposals)
    .innerJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
    .where(
      and(
        inArray(
          financeProposals.dossierId,
          page.map((p) => p.dossierId),
        ),
        eq(financeProposals.status, 'posted'),
      ),
    );
  const dateOf = new Map(posted.map((p) => [p.dossierId, p.entryDate]));
  return page.map((p) => ({ ...p, entryDate: dateOf.get(p.dossierId) ?? null }));
}

/** The day a dossier's first file reached Whombat, in the box's time zone; null when it has no file. */
export async function dossierArrivedOn(
  db: Reader,
  dossierId: string,
  timeZone: string,
): Promise<string | null> {
  const [row] = await db
    .select({ at: sql<Date | null>`min(${financeDocuments.receivedAt})` })
    .from(financeDossierDocuments)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .where(eq(financeDossierDocuments.dossierId, dossierId));
  return row?.at ? dayIn(new Date(row.at), timeZone) : null;
}

/**
 * What the tax answers for the period moved on `vat_settlement`, net and debit positive: posted entries of *VAT*
 * answers whose period is this one, neither reversed nor a reversal.
 */
export async function paidOnPeriod(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  periods: readonly PeriodKey[],
): Promise<Map<PeriodKey, number>> {
  const out = new Map<PeriodKey, number>(periods.map((p) => [p, 0]));
  const settlementIds = chart.filter((a) => a.role === 'vat_settlement').map((a) => a.id);
  if (settlementIds.length === 0 || periods.length === 0) return out;
  const rows = await db
    .select({
      debit: financeLines.debit,
      credit: financeLines.credit,
      vatPeriod: sql<string>`${financeProposals.origin}->>'vatPeriod'`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        inArray(financeLines.accountId, settlementIds),
        isNull(financeEntries.reversesEntryId),
        sql`not ${REVERSED_SQL}`,
        sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vat'`,
        inArray(sql`${financeProposals.origin}->>'vatPeriod'`, [...periods]),
      ),
    );
  for (const r of rows) out.set(r.vatPeriod, (out.get(r.vatPeriod) ?? 0) + r.debit - r.credit);
  return out;
}

/**
 * What the VAT accounts held from before the first period filed: imported opening balances dated up to its end, and
 * every line dated before it begins. Debit positive.
 */
export async function vatOpeningBalance(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  firstPeriod: PeriodKey,
): Promise<{ balance: number; accountCodes: string[] }> {
  const vat = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role));
  if (vat.length === 0) return { balance: 0, accountCodes: [] };
  const { from, to } = periodRange(firstPeriod);
  const rows = await db
    .select({
      accountId: financeLines.accountId,
      sum: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          vat.map((a) => a.id),
        ),
        or(
          sql`${financeEntries.entryDate} < ${from}`,
          and(lte(financeEntries.entryDate, to), OPENING_IMPORT_SQL),
        ),
      ),
    )
    .groupBy(financeLines.accountId);
  const nonZero = rows.filter((r) => exactCents(r.sum) !== 0);
  return {
    balance: rows.reduce((s, r) => s + exactCents(r.sum), 0),
    accountCodes: vat.filter((a) => nonZero.some((r) => r.accountId === a.id)).map((a) => a.code),
  };
}

/**
 * The day the first entry dated in the period was booked after the filing's cut-off (the filing's own settlement
 * aside), in the box's time zone; null when none was.
 */
export async function changedAfterCutoff(
  db: Reader,
  adminId: string,
  period: PeriodKey,
  cutoff: number,
  timeZone: string,
  except: ReadonlySet<string>,
): Promise<string | null> {
  const { from, to } = periodRange(period);
  const rows = await db
    .select({ id: financeEntries.id, at: financeEntries.at })
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        gt(financeEntries.number, cutoff),
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
      ),
    );
  const first = rows
    .filter((r) => !except.has(r.id))
    .map((r) => r.at)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return first ? dayIn(first, timeZone) : null;
}

/** The 5g as filed for each live filing of these businesses and periods, by `adminId\0period` (null 5g left out). */
export async function filedFiveGs(
  db: Reader,
  adminIds: readonly string[],
  periods: readonly string[],
): Promise<Map<string, number>> {
  if (adminIds.length === 0 || periods.length === 0) return new Map();
  const rows = await db
    .select({
      adminId: financeVatFilings.adminId,
      periodKey: financeVatFilings.periodKey,
      fiveG: financeVatFilings.fiveG,
    })
    .from(financeVatFilings)
    .where(
      and(
        inArray(financeVatFilings.adminId, [...adminIds]),
        inArray(financeVatFilings.periodKey, [...periods]),
        isNull(financeVatFilings.withdrawnAt),
      ),
    );
  return new Map(
    rows.flatMap((r) => (r.fiveG === null ? [] : [[`${r.adminId}\0${r.periodKey}`, r.fiveG] as const])),
  );
}
