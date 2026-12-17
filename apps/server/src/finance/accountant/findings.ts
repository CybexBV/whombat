/**
 * What a business's accountant's documents show against its own books (docs/architecture/finance.md, “The accountant's
 * documents”): per filing, the books' side read here (the period's VAT return as Reports makes it, the figures kept to
 * compare with, whether the period is marked filed, the balance at a year's end or the next year's opening, the
 * corporate tax recorded and the year-end checklist's dividend), the comparison itself in core. Only the business's own
 * files are compared, only with its own books. Reads only.
 */
import type {
  AccountantFactValue,
  AccountantFindingKind,
  FinanceAccountantFinding,
  FinanceDate,
  PeriodKey,
  VatRubric,
} from '@whombat/core';
import {
  type AccountantAnnualBooks,
  type AccountantBalanceTotals,
  type AccountantDividendMonthPayments,
  type AccountantFindingFile,
  type AccountantFindingGroup,
  type AccountantVatBooks,
  accountantAnnualFindings,
  accountantCorporateTaxFindings,
  accountantDividend,
  accountantDividendBankFindings,
  accountantDividendFindings,
  accountantDividendTaxPeriod,
  accountantMarked,
  accountantMinutesAdopt,
  accountantVatBoxes,
  accountantVatFindings,
  accountantWaitingFindings,
  addDays,
  addMinor,
  compareAccountantFindings,
  DIVIDEND_TAX_GRACE_DAYS,
  DUTCH_DIVIDEND_TAX_IBANS,
  dividendTaxBusinessRsins,
  dividendTaxPaymentsByMonth,
  fiscalYearOf,
  fiscalYearRange,
  passesElevenCheck,
  periodRange,
  sumMinor,
  yearEndOpenFor,
} from '@whombat/core/finance';
import { FINANCE_ACCOUNTANT_DIVIDEND_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import {
  financeAccountantFiles,
  financeAccountantFindingMarks,
  financeAccountantGroups,
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeBankLinkAccounts,
  financeBankStatements,
  financeImports,
  financeReferenceVat,
  financeTaxAssessments,
  financeVatFilings,
  financeYearEnds,
} from '../../db/schema/index';
import { rowBounds } from '../bank/order';
import { statementEnd } from '../bank-link/settle';
import { exact, exactCents, fiscalYearStart, inSnapshot } from '../reports/balances';
import { vatRubricsForPeriods } from '../reports/vat';
import { yearEndFormOf } from '../reports/year-end';
import { lastCoveredDay, linkSpans, statementGaps, unfinishedIn } from '../vat-filing/coverage';
import type { CoverageStatement } from '../vat-filing/facts';
import { assessmentKindOf } from '../vat-filing/set-aside';
import type { AdministrationRow } from '../views';
import { liveIn } from './group';
import { type AccountantFileRow, factsOf, periodOfRow, type Reader } from './rows';

/** A file as the comparisons read it: its facts by key, the first of a key when it gives one twice. */
function findingFile(row: AccountantFileRow, facts: readonly { key: string; value: AccountantFactValue }[]) {
  const byKey = new Map<string, AccountantFactValue>();
  for (const f of facts) if (!byKey.has(f.key)) byKey.set(f.key, f.value);
  return {
    id: row.id,
    kind: row.kind,
    role: row.role,
    readSource: row.readSource,
    supersededBy: row.supersededBy,
    reference: row.reference,
    stampedAt: row.stampedAt,
    addedAt: row.addedAt.toISOString(),
    facts: byKey,
  } satisfies AccountantFindingFile;
}

const factValue = (r: {
  valueType: 'amount' | 'date' | 'text';
  amount: number | null;
  currency: string | null;
  day: string | null;
  text: string | null;
}): AccountantFactValue =>
  r.valueType === 'amount'
    ? { type: 'amount', amount: r.amount ?? 0, currency: r.currency ?? 'EUR' }
    : r.valueType === 'date'
      ? { type: 'date', date: r.day ?? '' }
      : { type: 'text', text: r.text ?? '' };

interface TotalsTarget {
  adminId: string;
  day: string;
  yearStart: string;
}

interface TotalsSumRow extends Record<string, unknown> {
  adminId: string;
  day: string;
  accountId: string;
  type: string;
  opening: string | number;
  earlier: string | number;
}

/**
 * The books' totals at the end of each `(adminId, day)` target as annual accounts write them (same semantics as
 * `balancesAt`), computed in one batched journal aggregation plus one retained-earnings lookup.
 */
async function totalsAtMany(
  db: Reader,
  targets: readonly TotalsTarget[],
): Promise<Map<string, AccountantBalanceTotals | null>> {
  const out = new Map<string, AccountantBalanceTotals | null>();
  if (targets.length === 0) return out;

  const unique = new Map<string, TotalsTarget>();
  for (const t of targets) unique.set(`${t.adminId}:${t.day}`, t);
  const list = [...unique.values()];
  const adminIds = [...new Set(list.map((t) => t.adminId))];

  const fetchSums = async (chunk: readonly TotalsTarget[]) => {
    const values = sql.join(
      chunk.map((t) => sql`(${t.adminId}::text, ${t.day}::date, ${t.yearStart}::date)`),
      sql`, `,
    );
    return db.execute<TotalsSumRow>(sql`
      with targets(admin_id, day, year_start) as (values ${values}),
      bounds as (
        select admin_id, max(day) as max_day from targets group by admin_id
      ),
      daily as materialized (
        select
          e.admin_id,
          e.entry_date,
          l.account_id,
          a.type,
          sum(l.debit - l.credit) as net
        from bounds b
        join finance_entries e on e.admin_id = b.admin_id and e.entry_date <= b.max_day
        join finance_lines l on l.entry_id = e.id
        join finance_accounts a on a.id = l.account_id
        group by e.admin_id, e.entry_date, l.account_id, a.type
      )
      select
        t.admin_id as "adminId",
        to_char(t.day, 'YYYY-MM-DD') as "day",
        d.account_id as "accountId",
        d.type as "type",
        coalesce(sum(case
          when d.type not in ('revenue', 'expense') or d.entry_date >= t.year_start
          then d.net else 0 end), 0) as "opening",
        coalesce(sum(case
          when d.type in ('revenue', 'expense') and d.entry_date < t.year_start
          then d.net else 0 end), 0) as "earlier"
      from targets t
      join daily d on d.admin_id = t.admin_id and d.entry_date <= t.day
      group by t.admin_id, t.day, d.account_id, d.type
    `);
  };

  const chunks: TotalsTarget[][] = [];
  for (let i = 0; i < list.length; i += 200) chunks.push(list.slice(i, i + 200));

  const [retainedRows, ...sumChunks] = await Promise.all([
    db
      .select({
        adminId: financeAccounts.adminId,
        id: financeAccounts.id,
        type: financeAccounts.type,
      })
      .from(financeAccounts)
      .where(and(inArray(financeAccounts.adminId, adminIds), eq(financeAccounts.role, 'retained_earnings')))
      .orderBy(asc(financeAccounts.code)),
    ...chunks.map(fetchSums),
  ]);

  const retainedByAdmin = new Map<string, { id: string; type: string }>();
  for (const r of retainedRows) {
    if (!retainedByAdmin.has(r.adminId)) retainedByAdmin.set(r.adminId, { id: r.id, type: r.type });
  }

  const byKey = new Map<string, TotalsSumRow[]>();
  for (const rows of sumChunks) {
    for (const r of rows) {
      const key = `${r.adminId}:${r.day}`;
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = [];
        byKey.set(key, bucket);
      }
      bucket.push(r);
    }
  }

  for (const [key, target] of unique) {
    const rows = byKey.get(key);
    if (!rows || rows.length === 0) {
      out.set(key, null);
      continue;
    }
    const earlierResult = exact(() => sumMinor(rows.map((r) => exactCents(r.earlier))));
    const retained = retainedByAdmin.get(target.adminId);
    let anyNonZero = false;
    let retainedSeen = false;
    let assets = 0;
    let liabilities = 0;
    let resultNet = 0;
    for (const r of rows) {
      const opening = exactCents(r.opening);
      const isRetained = retained !== undefined && r.accountId === retained.id;
      if (isRetained) retainedSeen = true;
      const closing = exact(() => addMinor(opening, isRetained ? earlierResult : 0));
      if (closing !== 0) anyNonZero = true;
      if (r.type === 'asset') assets += closing;
      else if (r.type === 'liability') liabilities += closing;
      else if (r.type === 'revenue' || r.type === 'expense') resultNet += closing;
    }
    if (retained && !retainedSeen && earlierResult !== 0) {
      anyNonZero = true;
      if (retained.type === 'asset') assets += earlierResult;
      else if (retained.type === 'liability') liabilities += earlierResult;
      else if (retained.type === 'revenue' || retained.type === 'expense') resultNet += earlierResult;
    }
    if (!anyNonZero) {
      out.set(key, null);
      continue;
    }
    const liab = -liabilities;
    // Equity is what the assets leave after the liabilities: earlier years' results count wherever the chart keeps them.
    out.set(key, { assets, liabilities: liab, equity: assets - liab, result: -resultNet });
  }
  return out;
}

interface OpeningTarget {
  adminId: string;
  from: string;
  to: string;
}

interface OpeningSumRow extends Record<string, unknown> {
  adminId: string;
  from: string;
  to: string;
  type: string;
  net: string | number;
}

/** The opening balances the books start with for each `(adminId, from, to)` target, or null when none exist. */
async function openingInMany(
  db: Reader,
  targets: readonly OpeningTarget[],
): Promise<Map<string, AccountantBalanceTotals | null>> {
  const out = new Map<string, AccountantBalanceTotals | null>();
  if (targets.length === 0) return out;

  const unique = new Map<string, OpeningTarget>();
  for (const t of targets) unique.set(`${t.adminId}:${t.from}:${t.to}`, t);
  const values = sql.join(
    [...unique.values()].map((t) => sql`(${t.adminId}::text, ${t.from}::date, ${t.to}::date)`),
    sql`, `,
  );
  const rows = await db.execute<OpeningSumRow>(sql`
    with targets(admin_id, from_date, to_date) as (values ${values})
    select
      t.admin_id as "adminId",
      to_char(t.from_date, 'YYYY-MM-DD') as "from",
      to_char(t.to_date, 'YYYY-MM-DD') as "to",
      a.type as "type",
      coalesce(sum(l.debit - l.credit), 0) as "net"
    from targets t
    join finance_entries e
      on e.admin_id = t.admin_id
      and e.kind = 'opening'
      and e.entry_date between t.from_date and t.to_date
    join finance_lines l on l.entry_id = e.id
    join finance_accounts a on a.id = l.account_id
    group by t.admin_id, t.from_date, t.to_date, a.type
  `);

  const byKey = new Map<string, OpeningSumRow[]>();
  for (const r of rows) {
    const key = `${r.adminId}:${r.from}:${r.to}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = [];
      byKey.set(key, bucket);
    }
    bucket.push(r);
  }
  for (const key of unique.keys()) {
    const list = byKey.get(key);
    if (!list || list.length === 0) {
      out.set(key, null);
      continue;
    }
    let assets = 0;
    let liabilities = 0;
    for (const r of list) {
      const net = exactCents(r.net);
      if (r.type === 'asset') assets += net;
      else if (r.type === 'liability') liabilities += net;
    }
    const liab = -liabilities;
    out.set(key, { assets, liabilities: liab, equity: assets - liab, result: null });
  }
  return out;
}

export interface FindingsOptions {
  today: string;
  /** Only this fiscal year's (and the files that wait, which have none). */
  fiscalYear?: number | undefined;
  /** Session protocol minor of the caller; undefined means internal/assistant (reads everything). */
  protocolMinor?: number | undefined;
}

const DIVIDEND_BANK_FINDING_KINDS: ReadonlySet<AccountantFindingKind> = new Set([
  'dividend_tax_unpaid',
  'dividend_tax_paid_differs',
]);

/** Whether a session at `minor` reads dividend tax findings compared with the bank and `bankLineIds`. */
export const readsAccountantDividendFindings = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_ACCOUNTANT_DIVIDEND_MINOR;

/** Whether a finding key names one of the dividend-tax bank findings. */
export const isDividendBankFindingKey = (key: string): boolean =>
  key.startsWith('dividend_tax_unpaid:') || key.startsWith('dividend_tax_paid_differs:');

/** Filters findings down to what a caller's session minor knows and strips fields it doesn't read. */
export function filterAccountantFindingsForMinor(
  findings: readonly FinanceAccountantFinding[],
  protocolMinor: number | undefined,
): FinanceAccountantFinding[] {
  if (readsAccountantDividendFindings(protocolMinor)) return [...findings];
  return findings.flatMap((f) => {
    if (DIVIDEND_BANK_FINDING_KINDS.has(f.kind)) return [];
    if (f.bankLineIds === undefined) return [f];
    const { bankLineIds: _, ...rest } = f;
    return [rest];
  });
}

interface AdminBankCoverageAccount {
  id: string;
  adminId: string;
  currency: string;
  activeFrom: string | null;
  activeUntil: string | null;
  statements: CoverageStatement[];
  unfinished: { fromDate: string; toDate: string }[];
}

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
 * Loads bank accounts with their completed statements, bank-link quiet spans and unfinished statement ranges for
 * one or more businesses in batched queries (same semantics as VAT readiness's `bankStatementSpans`).
 */
async function bankCoverageForAdmins(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, AdminBankCoverageAccount[]>> {
  const out = new Map<string, AdminBankCoverageAccount[]>();
  if (adminIds.length === 0) return out;
  const [accounts, statements] = await Promise.all([
    db
      .select({
        id: financeBankAccounts.id,
        adminId: financeBankAccounts.adminId,
        burrowId: financeBankAccounts.burrowId,
        iban: financeBankAccounts.iban,
        currency: financeBankAccounts.currency,
        activeFrom: financeAccounts.activeFrom,
        activeUntil: financeAccounts.activeUntil,
      })
      .from(financeBankAccounts)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
      .where(inArray(financeBankAccounts.adminId, [...adminIds])),
    db
      .select({
        id: financeBankStatements.id,
        adminId: financeBankStatements.adminId,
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
      .where(inArray(financeBankStatements.adminId, [...adminIds])),
  ]);
  if (accounts.length === 0) return out;

  const [proofs, imports] = await Promise.all([
    db
      .select({
        burrowId: financeBankLinkAccounts.burrowId,
        iban: financeBankLinkAccounts.iban,
        currency: financeBankLinkAccounts.currency,
        through: financeBankLinkAccounts.through,
        startDay: financeBankLinkAccounts.startDay,
        startClosing: financeBankLinkAccounts.startClosing,
      })
      .from(financeBankLinkAccounts)
      .where(inArray(financeBankLinkAccounts.iban, [...new Set(accounts.map((a) => a.iban))])),
    statements.length > 0
      ? db
          .select({
            adminId: financeImports.adminId,
            documentId: financeImports.documentId,
            status: financeImports.status,
          })
          .from(financeImports)
          .where(
            and(
              inArray(financeImports.adminId, [...adminIds]),
              inArray(financeImports.documentId, [...new Set(statements.map((s) => s.documentId))]),
            ),
          )
      : Promise.resolve([]),
  ]);

  const done = new Set(imports.filter((i) => i.status === 'done').map((i) => `${i.adminId}:${i.documentId}`));
  const imported = new Set(imports.map((i) => `${i.adminId}:${i.documentId}`));
  const pending = statements.filter((s) => {
    const key = `${s.adminId}:${s.documentId}`;
    return imported.has(key) && !done.has(key);
  });
  let unfinished = new Set<string>();
  if (pending.length > 0) {
    const linkedRows = await db
      .selectDistinct({ statementId: financeBankLines.statementId })
      .from(financeBankLines)
      .where(
        and(
          inArray(financeBankLines.adminId, [...adminIds]),
          isNotNull(financeBankLines.providerTxId),
          inArray(
            financeBankLines.statementId,
            pending.map((s) => s.id),
          ),
        ),
      );
    const whole = new Set(linkedRows.map((l) => l.statementId));
    unfinished = new Set(pending.filter((s) => !whole.has(s.id)).map((s) => s.id));
  }

  for (const a of accounts) {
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
    const entry: AdminBankCoverageAccount = {
      id: a.id,
      adminId: a.adminId,
      currency: a.currency,
      activeFrom: a.activeFrom,
      activeUntil: a.activeUntil,
      statements: [...own, ...linked],
      unfinished: mine
        .filter((s) => unfinished.has(s.id))
        .map((s) => ({ fromDate: s.fromDate, toDate: s.toDate })),
    };
    let list = out.get(a.adminId);
    if (!list) {
      list = [];
      out.set(a.adminId, list);
    }
    list.push(entry);
  }
  return out;
}

/**
 * Whether a business's bank accounts in `currency` cover `[from, to]` without a gap or an unfinished import: every
 * account open on any day of `[from, to]` must cover its open part of `[from, to]`, and at least one must actually
 * have statements or bank-link spans reaching `to` (an account closed before `from` or opened after `to` alone never
 * proves nothing was paid during `[from, to]`).
 */
function bankFeedCovers(
  accounts: readonly AdminBankCoverageAccount[],
  currency: string,
  from: FinanceDate,
  to: FinanceDate,
): boolean {
  const want = currency.toUpperCase();
  const open = accounts.filter(
    (a) =>
      a.currency.toUpperCase() === want &&
      (a.activeFrom === null || a.activeFrom <= to) &&
      (a.activeUntil === null || a.activeUntil >= from),
  );
  if (open.length === 0) return false;
  let anyCovers = false;
  for (const a of open) {
    const accFrom = a.activeFrom !== null && a.activeFrom > from ? a.activeFrom : from;
    const accTo = a.activeUntil !== null && a.activeUntil < to ? a.activeUntil : to;
    if (unfinishedIn(a.unfinished, accFrom, accTo) !== null) return false;
    if (statementGaps(a.statements, accFrom, accTo).length > 0) return false;
    const first = a.statements.reduce<string | null>(
      (d, s) => (d === null || s.fromDate < d ? s.fromDate : d),
      null,
    );
    const last = lastCoveredDay(a.statements);
    if (first !== null && first <= to && last !== null && last >= to) anyCovers = true;
  }
  return anyCovers;
}

/**
 * Every finding of one or more businesses (see the header), with the owner's marks, in list order per business.
 * Read in one snapshot with batched ledger, VAT, reference, assessment and year-end queries so To do across many
 * businesses stays fast and every finding's figures come from the same moment.
 */
export async function accountantFindingsForAdmins(
  db: Reader,
  admins: readonly AdministrationRow[],
  options: FindingsOptions,
): Promise<Map<string, FinanceAccountantFinding[]>> {
  const result = new Map<string, FinanceAccountantFinding[]>();
  if (admins.length === 0) return result;
  const adminById = new Map(admins.map((a) => [a.id, a]));
  const adminIds = [...adminById.keys()];

  return inSnapshot(db, async (snapshot) => {
    const [groups, files, marks] = await Promise.all([
      snapshot
        .select()
        .from(financeAccountantGroups)
        .where(inArray(financeAccountantGroups.adminId, adminIds)),
      snapshot
        .select()
        .from(financeAccountantFiles)
        .where(
          and(
            inArray(financeAccountantFiles.adminId, adminIds),
            isNull(financeAccountantFiles.removedAt),
            isNull(financeAccountantFiles.privateAt),
          ),
        ),
      snapshot
        .select()
        .from(financeAccountantFindingMarks)
        .where(inArray(financeAccountantFindingMarks.adminId, adminIds)),
    ]);

    for (const id of adminIds) result.set(id, []);
    if (files.length === 0) return result;

    const filesByGroup = new Map<string, AccountantFileRow[]>();
    const looseByAdmin = new Map<string, AccountantFileRow[]>();
    const adminsWithFiles = new Set<string>();
    for (const f of files) {
      if (!f.adminId) continue;
      adminsWithFiles.add(f.adminId);
      if (f.groupId !== null) {
        let list = filesByGroup.get(f.groupId);
        if (!list) {
          list = [];
          filesByGroup.set(f.groupId, list);
        }
        list.push(f);
      } else {
        let list = looseByAdmin.get(f.adminId);
        if (!list) {
          list = [];
          looseByAdmin.set(f.adminId, list);
        }
        list.push(f);
      }
    }

    const filterFy = options.fiscalYear;
    const activeGroups: (typeof groups)[number][] = [];
    // A business's minutes, whatever year is shown: they say whether a year's accounts were adopted.
    const minutesFiles = files.filter((f) => f.kind === 'minutes' && f.supersededBy === null);
    const activeFileIds: string[] = minutesFiles.map((f) => f.id);
    for (const g of groups) {
      if (!adminsWithFiles.has(g.adminId)) continue;
      // Keep every dividend tax group even when filtering by fiscal year so each month's bank comparison sums all
      // returns made available in that month regardless of the fiscal year recorded on each group.
      if (
        filterFy !== undefined &&
        g.topic !== 'dividend_tax' &&
        g.fiscalYear !== null &&
        g.fiscalYear !== filterFy
      )
        continue;
      const members = filesByGroup.get(g.id);
      if (!members || members.length === 0) continue;
      activeGroups.push(g);
      for (const f of members) activeFileIds.push(f.id);
    }

    const facts = await factsOf(snapshot, [...new Set(activeFileIds)]);
    const minutesByAdmin = new Map<
      string,
      { fiscalYear: number | null; facts: Map<string, AccountantFactValue> }[]
    >();
    for (const f of minutesFiles) {
      if (!f.adminId) continue;
      const byKey = new Map<string, AccountantFactValue>();
      for (const r of facts.get(f.id) ?? []) if (!byKey.has(r.key)) byKey.set(r.key, factValue(r));
      let list = minutesByAdmin.get(f.adminId);
      if (!list) {
        list = [];
        minutesByAdmin.set(f.adminId, list);
      }
      list.push({ fiscalYear: f.fiscalYear, facts: byKey });
    }

    interface PreparedGroup {
      admin: AdministrationRow;
      row: (typeof groups)[number];
      group: AccountantFindingGroup;
      dividendFy: number | null;
    }

    const includeDividendBank = readsAccountantDividendFindings(options.protocolMinor);
    const preparedByAdmin = new Map<string, PreparedGroup[]>();
    const vatTargets: { adminId: string; period: PeriodKey }[] = [];
    const totalsTargets: TotalsTarget[] = [];
    const openingTargets: OpeningTarget[] = [];
    const vpbAdminIds = new Set<string>();
    const vpbPeriodFroms = new Set<string>();
    const divAdminIds = new Set<string>();
    const divYears = new Set<number>();
    const divBankAdminIds = new Set<string>();
    const divCoverageAdminIds = new Set<string>();
    const divBankGroupsByAdmin = new Map<string, AccountantFindingGroup[]>();
    const divMonthLatestDue = new Map<string, { adminId: string; dueDay: FinanceDate }>();
    const divReturnRsinsByAdmin = new Map<string, Set<string>>();

    for (const g of activeGroups) {
      const admin = adminById.get(g.adminId);
      if (!admin) continue;
      const members = filesByGroup.get(g.id) ?? [];
      const group: AccountantFindingGroup = {
        id: g.id,
        groupKey: g.groupKey,
        topic: g.topic,
        period: g.periodFrom && g.periodTo ? { from: g.periodFrom, to: g.periodTo } : null,
        periodKey: g.periodKey,
        fiscalYear: g.fiscalYear,
        mainFileId: g.mainFileId,
        files: members.map((f) =>
          findingFile(
            f,
            (facts.get(f.id) ?? []).map((r) => ({ key: r.key, value: factValue(r) })),
          ),
        ),
      };
      let dividendFy: number | null = null;
      if (g.topic === 'vat') {
        // A return or correction known only from its print is compared too.
        const { main, correction } = accountantVatBoxes(group, admin.baseCurrency);
        const hasFiling = Boolean(main || correction);
        if (
          hasFiling &&
          g.periodKey &&
          admin.baseCurrency === 'EUR' &&
          periodRange(g.periodKey).to >= admin.startDate
        ) {
          vatTargets.push({ adminId: admin.id, period: g.periodKey });
        }
      } else if (g.topic === 'annual_accounts' && g.fiscalYear !== null) {
        if (group.files.some((f) => f.id === group.mainFileId)) {
          const { to } = fiscalYearRange(g.fiscalYear, admin.fiscalYearStartMonth);
          const next = fiscalYearRange(g.fiscalYear + 1, admin.fiscalYearStartMonth);
          if (admin.startDate <= to) {
            totalsTargets.push({
              adminId: admin.id,
              day: to,
              yearStart: fiscalYearStart(to, admin.fiscalYearStartMonth),
            });
          }
          if (admin.startDate > to && admin.startDate <= next.to) {
            openingTargets.push({ adminId: admin.id, from: addDays(to, 1), to: next.to });
          }
        }
      } else if (g.topic === 'corporate_tax' && g.fiscalYear !== null) {
        const main = group.files.find((f) => f.id === group.mainFileId);
        if (main && main.facts.get('vpb.tax')?.type === 'amount') {
          const { from, to } = fiscalYearRange(g.fiscalYear, admin.fiscalYearStartMonth);
          vpbAdminIds.add(admin.id);
          vpbPeriodFroms.add(from);
          if (admin.startDate <= to) {
            totalsTargets.push({
              adminId: admin.id,
              day: to,
              yearStart: fiscalYearStart(to, admin.fiscalYearStartMonth),
            });
          }
        }
      } else if (g.topic === 'dividend_tax') {
        const main = group.files.find((f) => f.id === group.mainFileId);
        const mainRow = members.find((f) => f.id === g.mainFileId);
        const { amount, tax, day } = accountantDividend(group, admin.baseCurrency);
        dividendFy = day ? fiscalYearOf(day, admin.fiscalYearStartMonth) : g.fiscalYear;
        // A year that ended before the books start has no checklist to answer in, as corporate tax isn't compared then.
        if (
          dividendFy !== null &&
          fiscalYearRange(dividendFy, admin.fiscalYearStartMonth).to < admin.startDate
        )
          dividendFy = null;
        if (main && dividendFy !== null) {
          const inFilter = filterFy === undefined || g.fiscalYear === null || g.fiscalYear === filterFy;
          if (amount !== null && inFilter) {
            divAdminIds.add(admin.id);
            divYears.add(dividendFy);
          }
          if (includeDividendBank) {
            if (mainRow) {
              let rsinList = divReturnRsinsByAdmin.get(admin.id);
              if (!rsinList) {
                rsinList = new Set<string>();
                divReturnRsinsByAdmin.set(admin.id, rsinList);
              }
              for (const r of mainRow.identifiers.rsins) {
                if (passesElevenCheck(r)) rsinList.add(r);
              }
            }
            if (tax !== null && tax > 0) {
              const taxPeriod = accountantDividendTaxPeriod(group);
              if (taxPeriod) {
                const monthFy = fiscalYearOf(`${taxPeriod.month}-01`, admin.fiscalYearStartMonth);
                if (
                  fiscalYearRange(monthFy, admin.fiscalYearStartMonth).to >= admin.startDate &&
                  (filterFy === undefined || monthFy === filterFy)
                ) {
                  let divGroups = divBankGroupsByAdmin.get(admin.id);
                  if (!divGroups) {
                    divGroups = [];
                    divBankGroupsByAdmin.set(admin.id, divGroups);
                  }
                  divGroups.push(group);
                  divBankAdminIds.add(admin.id);
                  const monthKey = `${admin.id}:${taxPeriod.month}`;
                  const prev = divMonthLatestDue.get(monthKey);
                  if (prev === undefined || taxPeriod.dueDay > prev.dueDay) {
                    divMonthLatestDue.set(monthKey, { adminId: admin.id, dueDay: taxPeriod.dueDay });
                  }
                }
              }
            }
          }
        }
      }
      let list = preparedByAdmin.get(admin.id);
      if (!list) {
        list = [];
        preparedByAdmin.set(admin.id, list);
      }
      list.push({ admin, row: g, group, dividendFy });
    }

    for (const { adminId, dueDay } of divMonthLatestDue.values()) {
      if (options.today > addDays(dueDay, DIVIDEND_TAX_GRACE_DAYS)) divCoverageAdminIds.add(adminId);
    }

    const vatAdminIds = [...new Set(vatTargets.map((t) => t.adminId))];
    const vatPeriodKeys = [...new Set(vatTargets.map((t) => t.period))];

    const [
      vatRubrics,
      vatRefRows,
      vatFilingRows,
      totalsMap,
      openingsMap,
      vpbRows,
      yearEndRows,
      divBankLineRows,
      divBankCoverage,
    ] = await Promise.all([
      vatTargets.length > 0 ? vatRubricsForPeriods(snapshot, vatTargets) : Promise.resolve(new Map()),
      vatTargets.length > 0
        ? snapshot
            .select({
              adminId: financeReferenceVat.adminId,
              periodKey: financeReferenceVat.periodKey,
              rubric: financeReferenceVat.rubric,
              base: financeReferenceVat.base,
              vat: financeReferenceVat.vat,
            })
            .from(financeReferenceVat)
            .where(
              and(
                inArray(financeReferenceVat.adminId, vatAdminIds),
                inArray(financeReferenceVat.periodKey, vatPeriodKeys),
              ),
            )
        : Promise.resolve([]),
      vatAdminIds.length > 0
        ? snapshot
            .select({
              adminId: financeVatFilings.adminId,
              periodKey: financeVatFilings.periodKey,
            })
            .from(financeVatFilings)
            .where(
              and(inArray(financeVatFilings.adminId, vatAdminIds), isNull(financeVatFilings.withdrawnAt)),
            )
        : Promise.resolve([]),
      totalsAtMany(snapshot, totalsTargets),
      openingInMany(snapshot, openingTargets),
      vpbAdminIds.size > 0
        ? snapshot
            .select({
              adminId: financeTaxAssessments.adminId,
              periodFrom: financeTaxAssessments.periodFrom,
              amount: financeTaxAssessments.amount,
            })
            .from(financeTaxAssessments)
            .where(
              and(
                inArray(financeTaxAssessments.adminId, [...vpbAdminIds]),
                eq(financeTaxAssessments.kind, 'vpb'),
                inArray(financeTaxAssessments.periodFrom, [...vpbPeriodFroms]),
              ),
            )
        : Promise.resolve([]),
      divAdminIds.size > 0
        ? snapshot
            .select({
              adminId: financeYearEnds.adminId,
              fiscalYear: financeYearEnds.fiscalYear,
              answers: financeYearEnds.answers,
            })
            .from(financeYearEnds)
            .where(
              and(
                inArray(financeYearEnds.adminId, [...divAdminIds]),
                inArray(financeYearEnds.fiscalYear, [...divYears]),
              ),
            )
        : Promise.resolve([]),
      divBankAdminIds.size > 0
        ? snapshot
            .select({
              id: financeBankLines.id,
              adminId: financeBankLines.adminId,
              bookingDate: financeBankLines.bookingDate,
              amount: financeBankLines.amount,
              currency: financeBankLines.currency,
              counterpartyIban: financeBankLines.counterpartyIban,
              description: financeBankLines.description,
              endToEndId: financeBankLines.endToEndId,
              status: financeBankLines.status,
            })
            .from(financeBankLines)
            .where(
              and(
                inArray(financeBankLines.adminId, [...divBankAdminIds]),
                ne(financeBankLines.status, 'ignored'),
                ne(financeBankLines.amount, 0),
                inArray(
                  sql`upper(regexp_replace(${financeBankLines.counterpartyIban}, '[[:space:].-]', '', 'g'))`,
                  [...DUTCH_DIVIDEND_TAX_IBANS],
                ),
              ),
            )
            .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
        : Promise.resolve([]),
      divCoverageAdminIds.size > 0
        ? bankCoverageForAdmins(snapshot, [...divCoverageAdminIds])
        : Promise.resolve(new Map<string, AdminBankCoverageAccount[]>()),
    ]);

    const refByKey = new Map<string, { rubric: VatRubric; base: number | null; vat: number | null }[]>();
    for (const r of vatRefRows) {
      const key = `${r.adminId}:${r.periodKey}`;
      let list = refByKey.get(key);
      if (!list) {
        list = [];
        refByKey.set(key, list);
      }
      list.push({ rubric: r.rubric as VatRubric, base: r.base, vat: r.vat });
    }
    const filedSet = new Set(vatFilingRows.map((r) => `${r.adminId}:${r.periodKey}`));
    const vpbByKey = new Map<string, number>();
    for (const r of vpbRows) {
      const key = `${r.adminId}:${r.periodFrom}`;
      if (!vpbByKey.has(key)) vpbByKey.set(key, r.amount);
    }
    const yearEndByKey = new Map<string, (typeof yearEndRows)[number]['answers']>();
    for (const r of yearEndRows) {
      const key = `${r.adminId}:${r.fiscalYear}`;
      if (!yearEndByKey.has(key)) yearEndByKey.set(key, r.answers);
    }
    const divWaitingLineIds = new Set(
      divBankLineRows.filter((l) => l.status === 'new' || l.status === 'proposed').map((l) => l.id),
    );
    const divBankLinesByAdmin = new Map<string, (typeof divBankLineRows)[number][]>();
    for (const l of divBankLineRows) {
      let list = divBankLinesByAdmin.get(l.adminId);
      if (!list) {
        list = [];
        divBankLinesByAdmin.set(l.adminId, list);
      }
      list.push(l);
    }
    const divBankPayments = new Map<string, Map<PeriodKey, AccountantDividendMonthPayments>>();
    for (const adminId of divBankAdminIds) {
      const admin = adminById.get(adminId);
      if (!admin) continue;
      const rsins = dividendTaxBusinessRsins(admin);
      if (rsins.size === 0) {
        const fromReturns = divReturnRsinsByAdmin.get(adminId);
        if (fromReturns && fromReturns.size === 1) {
          for (const r of fromReturns) rsins.add(r);
        }
      }
      divBankPayments.set(
        adminId,
        dividendTaxPaymentsByMonth(divBankLinesByAdmin.get(adminId) ?? [], admin.baseCurrency, rsins),
      );
    }
    const marksByAdmin = new Map<string, typeof marks>();
    for (const m of marks) {
      let list = marksByAdmin.get(m.adminId);
      if (!list) {
        list = [];
        marksByAdmin.set(m.adminId, list);
      }
      list.push(m);
    }

    for (const admin of adminById.values()) {
      if (!adminsWithFiles.has(admin.id)) continue;
      const found: FinanceAccountantFinding[] = [];
      for (const item of preparedByAdmin.get(admin.id) ?? []) {
        const { row: g, group } = item;
        if (g.topic === 'vat') {
          let books: AccountantVatBooks | null = null;
          if (g.periodKey && admin.baseCurrency === 'EUR' && periodRange(g.periodKey).to >= admin.startDate) {
            const key = `${admin.id}:${g.periodKey}`;
            const rubrics = vatRubrics.get(key);
            if (rubrics) {
              books = {
                rubrics,
                reference: refByKey.get(key) ?? [],
                filed: filedSet.has(key),
                currency: admin.baseCurrency,
              };
            }
          }
          found.push(...accountantVatFindings(admin.id, group, books));
        } else if (g.topic === 'annual_accounts' && g.fiscalYear !== null) {
          const { to } = fiscalYearRange(g.fiscalYear, admin.fiscalYearStartMonth);
          const next = fiscalYearRange(g.fiscalYear + 1, admin.fiscalYearStartMonth);
          const books: AccountantAnnualBooks = {
            closing: admin.startDate <= to ? (totalsMap.get(`${admin.id}:${to}`) ?? null) : null,
            opening:
              admin.startDate > to && admin.startDate <= next.to
                ? (openingsMap.get(`${admin.id}:${addDays(to, 1)}:${next.to}`) ?? null)
                : null,
            adoptedInMinutes: accountantMinutesAdopt(minutesByAdmin.get(admin.id) ?? [], g.fiscalYear),
            endedBeforeBooks: to < admin.startDate,
            currency: admin.baseCurrency,
          };
          found.push(...accountantAnnualFindings(admin.id, group, books));
        } else if (g.topic === 'corporate_tax' && g.fiscalYear !== null) {
          const { from, to } = fiscalYearRange(g.fiscalYear, admin.fiscalYearStartMonth);
          // A year that ended before the books start has nothing in them to compare with, nor a tax bill to keep aside.
          if (to < admin.startDate) continue;
          const totals = admin.startDate <= to ? (totalsMap.get(`${admin.id}:${to}`) ?? null) : null;
          found.push(
            ...accountantCorporateTaxFindings(admin.id, group, {
              assessment: vpbByKey.get(`${admin.id}:${from}`) ?? null,
              result: totals?.result ?? null,
              canAssess: assessmentKindOf(admin) === 'vpb',
              currency: admin.baseCurrency,
            }),
          );
        } else if (g.topic === 'dividend_tax') {
          const fy = item.dividendFy;
          if (fy === null) continue;
          if (filterFy !== undefined && g.fiscalYear !== null && g.fiscalYear !== filterFy) continue;
          const answers = yearEndByKey.get(`${admin.id}:${fy}`);
          found.push(
            ...accountantDividendFindings(admin.id, group, {
              answer: answers
                ? {
                    dividend: answers.dividend ?? null,
                    date: answers.dividendDate ?? null,
                    amount: answers.dividendAmount ?? null,
                  }
                : null,
              canAnswer: yearEndFormOf(admin) === 'bv' && yearEndOpenFor(fy, options.today, admin),
              currency: admin.baseCurrency,
            }),
          );
        }
      }
      const divBankGroups = divBankGroupsByAdmin.get(admin.id);
      if (includeDividendBank && divBankGroups && divBankGroups.length > 0) {
        const payments = divBankPayments.get(admin.id);
        const coverage = divBankCoverage.get(admin.id) ?? [];
        found.push(
          ...accountantDividendBankFindings(admin.id, divBankGroups, {
            currency: admin.baseCurrency,
            today: options.today,
            fiscalYearStartMonth: admin.fiscalYearStartMonth,
            bankForMonth: (month, win) => {
              const paid = payments?.get(month);
              const netPaid = paid?.paid ?? 0;
              return {
                paid: netPaid,
                // Only a payment that still waits opens in the Bank tab; a booked one is counted, not linked.
                lineIds: (paid?.lineIds ?? []).filter((id) => divWaitingLineIds.has(id)),
                covered:
                  netPaid <= 0 &&
                  options.today > win.graceUntil &&
                  bankFeedCovers(coverage, admin.baseCurrency, win.from, win.graceUntil),
              };
            },
          }),
        );
      }
      found.push(
        ...accountantWaitingFindings(
          admin.id,
          (looseByAdmin.get(admin.id) ?? []).map((f) => ({
            id: f.id,
            topic: f.topic,
            period: periodOfRow(f),
            problems: f.problems,
          })),
          admin.baseCurrency,
        ),
      );
      const shown =
        filterFy === undefined
          ? found
          : found.filter((f) => f.fiscalYear === null || f.fiscalYear === filterFy);
      const adminMarks = marksByAdmin.get(admin.id) ?? [];
      result.set(
        admin.id,
        filterAccountantFindingsForMinor(
          accountantMarked(
            shown,
            adminMarks.map((m) => ({
              key: m.key,
              state: m.state,
              ours: m.ours,
              theirs: m.theirs,
              digest: m.digest,
            })),
          ).sort(compareAccountantFindings),
          options.protocolMinor,
        ),
      );
    }
    return result;
  });
}

/**
 * Every finding of one business (see the header), with the owner's marks, in list order. Read in one snapshot, so a
 * finding's figures are the ones the owner sees together.
 */
export async function accountantFindingsOf(
  db: Reader,
  admin: AdministrationRow,
  options: FindingsOptions,
): Promise<FinanceAccountantFinding[]> {
  return (await accountantFindingsForAdmins(db, [admin], options)).get(admin.id) ?? [];
}

/** The businesses of a burrow that have any of the accountant's documents, for To do. */
export async function adminsWithAccountantFiles(db: Reader, burrowId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ adminId: financeAccountantFiles.adminId })
    .from(financeAccountantFiles)
    .where(
      and(
        eq(financeAccountantFiles.burrowId, burrowId),
        isNotNull(financeAccountantFiles.adminId),
        sql`${financeAccountantFiles.removedAt} is null`,
      ),
    );
  return rows.flatMap((r) => (r.adminId ? [r.adminId] : []));
}

/** One group of a business as the comparisons read it (for applying a finding's press), or null. */
export async function findingGroupOf(
  db: Reader,
  adminId: string,
  groupId: string,
): Promise<AccountantFindingGroup | null> {
  const [g] = await db
    .select()
    .from(financeAccountantGroups)
    .where(and(eq(financeAccountantGroups.id, groupId), eq(financeAccountantGroups.adminId, adminId)));
  if (!g) return null;
  const files = await db
    .select()
    .from(financeAccountantFiles)
    .where(and(liveIn(adminId), eq(financeAccountantFiles.groupId, g.id)));
  const facts = await factsOf(
    db,
    files.map((f) => f.id),
  );
  return {
    id: g.id,
    groupKey: g.groupKey,
    topic: g.topic,
    period: g.periodFrom && g.periodTo ? { from: g.periodFrom, to: g.periodTo } : null,
    periodKey: g.periodKey,
    fiscalYear: g.fiscalYear,
    mainFileId: g.mainFileId,
    files: files.map((f) =>
      findingFile(
        f,
        (facts.get(f.id) ?? []).map((r) => ({ key: r.key, value: factValue(r) })),
      ),
    ),
  };
}
