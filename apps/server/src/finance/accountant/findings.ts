/**
 * What a business's accountant's documents show against its own books (docs/architecture/finance.md, “The accountant's
 * documents”): per filing, the books' side read here (the period's VAT return as Reports makes it, the figures kept to
 * compare with, whether the period is marked filed, the balance at a year's end or the next year's opening, the
 * corporate tax recorded and the year-end checklist's dividend), the comparison itself in core. Only the business's own
 * files are compared, only with its own books. Reads only.
 */
import type { AccountantFactValue, FinanceAccountantFinding, PeriodKey, VatRubric } from '@whombat/core';
import {
  type AccountantAnnualBooks,
  type AccountantBalanceTotals,
  type AccountantFindingFile,
  type AccountantFindingGroup,
  type AccountantVatBooks,
  accountantAnnualFindings,
  accountantCorporateTaxFindings,
  accountantDividend,
  accountantDividendFindings,
  accountantMarked,
  accountantMinutesAdopt,
  accountantVatBoxes,
  accountantVatFindings,
  accountantWaitingFindings,
  addDays,
  addMinor,
  compareAccountantFindings,
  fiscalYearOf,
  fiscalYearRange,
  periodRange,
  sumMinor,
  yearEndOpenFor,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  financeAccountantFiles,
  financeAccountantFindingMarks,
  financeAccountantGroups,
  financeAccounts,
  financeReferenceVat,
  financeTaxAssessments,
  financeVatFilings,
  financeYearEnds,
} from '../../db/schema/index';
import { exact, exactCents, fiscalYearStart, inSnapshot } from '../reports/balances';
import { vatRubricsForPeriods } from '../reports/vat';
import { yearEndFormOf } from '../reports/year-end';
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
      if (filterFy !== undefined && g.fiscalYear !== null && g.fiscalYear !== filterFy) continue;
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

    const preparedByAdmin = new Map<string, PreparedGroup[]>();
    const vatTargets: { adminId: string; period: PeriodKey }[] = [];
    const totalsTargets: TotalsTarget[] = [];
    const openingTargets: OpeningTarget[] = [];
    const vpbAdminIds = new Set<string>();
    const vpbPeriodFroms = new Set<string>();
    const divAdminIds = new Set<string>();
    const divYears = new Set<number>();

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
        const { amount, day } = accountantDividend(group, admin.baseCurrency);
        dividendFy = day ? fiscalYearOf(day, admin.fiscalYearStartMonth) : g.fiscalYear;
        // A year that ended before the books start has no checklist to answer in, as corporate tax isn't compared then.
        if (
          dividendFy !== null &&
          fiscalYearRange(dividendFy, admin.fiscalYearStartMonth).to < admin.startDate
        )
          dividendFy = null;
        if (main && amount !== null && dividendFy !== null) {
          divAdminIds.add(admin.id);
          divYears.add(dividendFy);
        }
      }
      let list = preparedByAdmin.get(admin.id);
      if (!list) {
        list = [];
        preparedByAdmin.set(admin.id, list);
      }
      list.push({ admin, row: g, group, dividendFy });
    }

    const vatAdminIds = [...new Set(vatTargets.map((t) => t.adminId))];
    const vatPeriodKeys = [...new Set(vatTargets.map((t) => t.period))];

    const [vatRubrics, vatRefRows, vatFilingRows, totalsMap, openingsMap, vpbRows, yearEndRows] =
      await Promise.all([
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
