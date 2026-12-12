/**
 * What a VAT return marked *Filed* reads from the books (docs/architecture/finance.md, “VAT return: filed, settled,
 * paid”): the chart's VAT accounts, the period's movement on them as the return counts it, settlements already booked
 * by hand, the statements, the documents not booked yet, documents that arrived late, the filings themselves and the
 * tax answers that paid them. Reads only; the rules are core's (`vat-filing.ts`).
 */
import type { AccountType, FinanceDate, PeriodKey } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeBankLinkAccounts,
  financeBankStatements,
  financeEntries,
  financeImports,
  financeLines,
  financePeriods,
  financePostings,
  financeProposals,
  financeVatFilings,
  financeVatSettledPeriods,
} from '../../db/schema/index';
import { type Bounds, rowBounds } from '../bank/order';
import { statementEnd } from '../bank-link/settle';
import { linkSpans } from './coverage';

type Reader = Db | Tx;

/** The accounts whose period movement the return counts as VAT: input VAT, VAT owed and reverse-charged VAT. */
export const VAT_ACCOUNT_ROLES: ReadonlySet<string> = new Set([
  'vat_receivable',
  'vat_payable',
  'vat_reverse_charge',
]);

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
export const OPENING_IMPORT_SQL = sql<boolean>`(${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
  select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId} and brought.import_id is not null)))`;
export const REVERSED_SQL = sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`;
export const TOUCHES_BANK_SQL = sql<boolean>`exists (select 1 from finance_lines bl join finance_bank_accounts ba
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

/**
 * The periods a settlement in force in the books counts for, besides a live filing's own: the one a return marked not
 * filed after all posted, and every one booked by hand, stored with the period it was counted for whether or not that
 * period was ever marked filed. Their days are settled already: a return of another cadence that holds some of them
 * may not settle them again (`settledByAnother`).
 */
export async function settledPeriods(db: Reader, adminId: string): Promise<Set<PeriodKey>> {
  const [drafted, byHand] = await Promise.all([
    db
      .select({ periodKey: financeVatFilings.periodKey })
      .from(financeVatFilings)
      .innerJoin(financeProposals, eq(financeProposals.id, financeVatFilings.settlementProposalId))
      .where(
        and(
          eq(financeVatFilings.adminId, adminId),
          isNotNull(financeVatFilings.withdrawnAt),
          eq(financeProposals.status, 'posted'),
          sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
        ),
      ),
    db
      .select({ periodKey: financeVatSettledPeriods.periodKey })
      .from(financeVatSettledPeriods)
      .where(
        and(
          eq(financeVatSettledPeriods.adminId, adminId),
          // The balance from before the books (`attribution.ts`) holds no days.
          sql`${financeVatSettledPeriods.periodKey} <> 'opening'`,
          sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeVatSettledPeriods.entryId})`,
        ),
      ),
  ]);
  return new Set([...drafted, ...byHand].map((r) => r.periodKey));
}

/** Whether a settlement in force counted for another period (`settledPeriods`) settled some of `period`'s days. */
export function settledByAnother(period: PeriodKey, settled: ReadonlySet<PeriodKey>): boolean {
  const { from, to } = periodRange(period);
  for (const other of settled) {
    if (other === period) continue;
    const span = periodRange(other);
    if (span.from <= to && span.to >= from) return true;
  }
  return false;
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

/**
 * The statements whose lines may not all be in yet, by id: a file whose import is still running or stopped, and no
 * import of it finished. One the bank link stored went in whole. The same test as the link's opening (`complete`), read
 * for all of a business's statements at once.
 */
async function unfinishedStatements(
  db: Reader,
  adminId: string,
  statements: readonly { id: string; documentId: string }[],
): Promise<Set<string>> {
  if (statements.length === 0) return new Set();
  const imports = await db
    .select({ documentId: financeImports.documentId, status: financeImports.status })
    .from(financeImports)
    .where(
      and(
        eq(financeImports.adminId, adminId),
        inArray(financeImports.documentId, [...new Set(statements.map((s) => s.documentId))]),
      ),
    );
  const done = new Set(imports.filter((i) => i.status === 'done').map((i) => i.documentId));
  const imported = new Set(imports.map((i) => i.documentId));
  const pending = statements.filter((s) => imported.has(s.documentId) && !done.has(s.documentId));
  if (pending.length === 0) return new Set();
  const linked = await db
    .selectDistinct({ statementId: financeBankLines.statementId })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.adminId, adminId),
        isNotNull(financeBankLines.providerTxId),
        inArray(
          financeBankLines.statementId,
          pending.map((s) => s.id),
        ),
      ),
    );
  const whole = new Set(linked.map((l) => l.statementId));
  return new Set(pending.filter((s) => !whole.has(s.id)).map((s) => s.id));
}

/** A statement as coverage reads it: `whole` false when it stops partway through its last day. */
export type CoverageStatement = Bounds & { whole: boolean; row: { fromDate: string; toDate: string } };

/**
 * Each bank account with its statements as the Bank tab orders them (`bank/order.ts`), only those whose lines are all
 * in, each up to the last day it covers as its file writes its end (`statementEnd`: an end at midnight belongs to the
 * day before). Its times stay as stored, so two exports of one day still join by them. `unfinished` holds the days of
 * its statements whose import didn't finish: those days count as unknown, and nobody may confirm them as quiet.
 */
export async function bankStatementSpans(
  db: Reader,
  adminId: string,
): Promise<
  {
    id: string;
    name: string;
    linked: boolean;
    statements: CoverageStatement[];
    unfinished: { fromDate: string; toDate: string }[];
  }[]
> {
  const [accounts, statements] = await Promise.all([
    db
      .select({
        id: financeBankAccounts.id,
        name: financeBankAccounts.name,
        burrowId: financeBankAccounts.burrowId,
        iban: financeBankAccounts.iban,
        currency: financeBankAccounts.currency,
      })
      .from(financeBankAccounts)
      .where(eq(financeBankAccounts.adminId, adminId)),
    db
      .select({
        id: financeBankStatements.id,
        documentId: financeBankStatements.documentId,
        bankAccountId: financeBankStatements.bankAccountId,
        fromDate: financeBankStatements.fromDate,
        toDate: financeBankStatements.toDate,
        fromAt: financeBankStatements.fromAt,
        toAt: financeBankStatements.toAt,
        toAtLocal: financeBankStatements.toAtLocal,
        openingBalance: financeBankStatements.openingBalance,
        closingBalance: financeBankStatements.closingBalance,
      })
      .from(financeBankStatements)
      .where(eq(financeBankStatements.adminId, adminId)),
  ]);
  const unfinished = await unfinishedStatements(db, adminId, statements);
  // The bank link's proved days count as an imported statement's (`linkSpans`).
  const proofs =
    accounts.length === 0
      ? []
      : await db
          .select({
            burrowId: financeBankLinkAccounts.burrowId,
            iban: financeBankLinkAccounts.iban,
            currency: financeBankLinkAccounts.currency,
            through: financeBankLinkAccounts.through,
            startDay: financeBankLinkAccounts.startDay,
            startClosing: financeBankLinkAccounts.startClosing,
          })
          .from(financeBankLinkAccounts)
          .where(
            inArray(
              financeBankLinkAccounts.iban,
              accounts.map((a) => a.iban),
            ),
          );
  return accounts.map((a) => {
    const mine = statements.filter((s) => s.bankAccountId === a.id);
    const own = mine.filter((s) => !unfinished.has(s.id)).map(coverageBounds);
    const links = proofs.filter(
      (p) => p.burrowId === a.burrowId && p.iban === a.iban && p.currency === a.currency,
    );
    const linked = links.flatMap((p) =>
      linkSpans(own, p).map((span) => ({
        ...span,
        whole: true,
        row: { fromDate: span.fromDate, toDate: span.toDate },
      })),
    );
    return {
      id: a.id,
      name: a.name,
      linked: links.length > 0,
      statements: [...own, ...linked],
      unfinished: mine
        .filter((s) => unfinished.has(s.id))
        .map((s) => ({ fromDate: s.fromDate, toDate: s.toDate })),
    };
  });
}

/** A stored statement up to the last day it covers (`statementEnd`), never before its first. */
function coverageBounds(s: {
  fromDate: string;
  toDate: string;
  fromAt: Date | null;
  toAt: Date | null;
  toAtLocal: boolean | null;
  openingBalance: number;
  closingBalance: number;
}): CoverageStatement {
  const end = statementEnd({
    toDate: s.toDate as FinanceDate,
    toAt: s.toAt?.getTime() ?? null,
    toLocal: s.toAtLocal,
  });
  const inside = end.toDate >= s.fromDate;
  const toDate = inside ? end.toDate : s.fromDate;
  return { ...rowBounds({ ...s, toDate }), whole: inside && end.whole };
}

/**
 * The part of what additional assessments for a filed return paid that pays the return itself: what it still lacks (its
 * 5g as filed, `due`, less what payments for the return paid), the rest going to its correction. The tax office sends
 * one also when a filed return isn't paid, and it is paid with the assessment's own reference (belastingdienst.nl, “VAT
 * (BTW): you pay late, or you do not pay or do not pay in full” and “Ik heb een naheffingsaanslag voor de btw ontvangen -
 * wat nu?”, read 4 December 2026). Debit positive, as a payment moves `vat_settlement`; nothing without a 5g.
 */
export function assessmentPaysReturn(due: number | null, paidOnReturn: number, assessments: number): number {
  if (due === null) return 0;
  const lacking = due - paidOnReturn;
  if (lacking === 0 || Math.sign(lacking) !== Math.sign(assessments)) return 0;
  return Math.sign(lacking) * Math.min(Math.abs(lacking), Math.abs(assessments));
}

/**
 * What the tax answers for the period moved on `vat_settlement` and paid on its live filing, net and debit positive:
 * posted entries of *VAT* answers whose period is this one, neither reversed nor a reversal. A payment of an additional
 * assessment pays what the return still lacks first (`assessmentPaysReturn`); the rest pays the correction.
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
  const [rows, filings] = await Promise.all([
    db
      .select({
        debit: financeLines.debit,
        credit: financeLines.credit,
        vatPeriod: sql<string>`${financeProposals.origin}->>'vatPeriod'`,
        assessment: sql<boolean>`coalesce(${financeProposals.origin}->>'vatFor' = 'additional_assessment', false)`,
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
      ),
    liveFilings(db, adminId),
  ]);
  const assessed = new Map<PeriodKey, number>();
  for (const r of rows) {
    const into = r.assessment ? assessed : out;
    into.set(r.vatPeriod, (into.get(r.vatPeriod) ?? 0) + r.debit - r.credit);
  }
  for (const [period, value] of assessed) {
    const paid = out.get(period) ?? 0;
    out.set(period, paid + assessmentPaysReturn(filings.get(period)?.fiveG ?? null, paid, value));
  }
  return out;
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
