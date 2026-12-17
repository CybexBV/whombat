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
  accountantVatFindings,
  accountantWaitingFindings,
  addDays,
  compareAccountantFindings,
  fiscalYearOf,
  fiscalYearRange,
  periodRange,
  yearEndOpenFor,
} from '@whombat/core/finance';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import {
  financeAccountantFiles,
  financeAccountantFindingMarks,
  financeAccountantGroups,
  financeAccounts,
  financeEntries,
  financeLines,
  financeReferenceVat,
  financeTaxAssessments,
  financeYearEnds,
} from '../../db/schema/index';
import { balancesAt, exactCents, inSnapshot } from '../reports/balances';
import { vatReturnWhole } from '../reports/vat';
import { yearEndFormOf } from '../reports/year-end';
import { liveFilings } from '../vat-filing/facts';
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

/** The books' side of one VAT period, or null when the books can't hold the return (another currency, before them). */
async function vatBooks(
  db: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
): Promise<AccountantVatBooks | null> {
  if (admin.baseCurrency !== 'EUR' || periodRange(period).to < admin.startDate) return null;
  const [{ report }, reference, filings] = await Promise.all([
    vatReturnWhole(db, admin, period),
    db
      .select({
        rubric: financeReferenceVat.rubric,
        base: financeReferenceVat.base,
        vat: financeReferenceVat.vat,
      })
      .from(financeReferenceVat)
      .where(and(eq(financeReferenceVat.adminId, admin.id), eq(financeReferenceVat.periodKey, period))),
    liveFilings(db, admin.id),
  ]);
  return {
    rubrics: report.rubrics,
    reference: reference.map((r) => ({ rubric: r.rubric as VatRubric, base: r.base, vat: r.vat })),
    filed: filings.has(period),
    currency: admin.baseCurrency,
  };
}

/** The books' totals at the end of a day as annual accounts write them; null when the books hold nothing by then. */
async function totalsAt(
  db: Reader,
  admin: AdministrationRow,
  day: string,
): Promise<AccountantBalanceTotals | null> {
  const movements = await balancesAt(db, admin, day);
  if (movements.every((m) => m.closing === 0)) return null;
  const sum = (types: readonly string[]) =>
    movements.filter((m) => types.includes(m.account.type)).reduce((t, m) => t + m.closing, 0);
  const assets = sum(['asset']);
  const liabilities = -sum(['liability']);
  // Equity is what the assets leave after the liabilities: earlier years' results count wherever the chart keeps them.
  return { assets, liabilities, equity: assets - liabilities, result: -sum(['revenue', 'expense']) };
}

/** The opening the books start with in a fiscal year (an opening balance after the accounts' year), or null. */
async function openingIn(db: Reader, admin: AdministrationRow, from: string, to: string) {
  const rows = await db
    .select({
      type: financeAccounts.type,
      net: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(exactCents),
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, admin.id),
        eq(financeEntries.kind, 'opening'),
        sql`${financeEntries.entryDate} between ${from} and ${to}`,
      ),
    )
    .groupBy(financeAccounts.type);
  if (rows.length === 0) return null;
  const sum = (type: string) => rows.filter((r) => r.type === type).reduce((t, r) => t + r.net, 0);
  const assets = sum('asset');
  const liabilities = -sum('liability');
  return { assets, liabilities, equity: assets - liabilities, result: null };
}

/** A year's annual accounts against the books: at the year's end when the books hold it, else the next year's opening. */
async function annualBooks(
  db: Reader,
  admin: AdministrationRow,
  fiscalYear: number,
): Promise<AccountantAnnualBooks> {
  const { to } = fiscalYearRange(fiscalYear, admin.fiscalYearStartMonth);
  const next = fiscalYearRange(fiscalYear + 1, admin.fiscalYearStartMonth);
  const closing = admin.startDate <= to ? await totalsAt(db, admin, to) : null;
  const opening =
    admin.startDate > to && admin.startDate <= next.to
      ? await openingIn(db, admin, addDays(to, 1), next.to)
      : null;
  return { closing, opening, currency: admin.baseCurrency };
}

export interface FindingsOptions {
  today: string;
  /** Only this fiscal year's (and the files that wait, which have none). */
  fiscalYear?: number | undefined;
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
  return inSnapshot(db, async (snapshot) => {
    const [groups, files, marks] = await Promise.all([
      snapshot.select().from(financeAccountantGroups).where(eq(financeAccountantGroups.adminId, admin.id)),
      snapshot.select().from(financeAccountantFiles).where(liveIn(admin.id)),
      snapshot
        .select()
        .from(financeAccountantFindingMarks)
        .where(eq(financeAccountantFindingMarks.adminId, admin.id)),
    ]);
    if (files.length === 0) return [];
    const grouped = files.filter((f) => f.groupId !== null);
    const facts = await factsOf(
      snapshot,
      grouped.map((f) => f.id),
    );
    const found: FinanceAccountantFinding[] = [];
    const annual = new Map<number, Promise<AccountantAnnualBooks>>();
    for (const g of groups) {
      const group: AccountantFindingGroup = {
        id: g.id,
        groupKey: g.groupKey,
        topic: g.topic,
        period: g.periodFrom && g.periodTo ? { from: g.periodFrom, to: g.periodTo } : null,
        periodKey: g.periodKey,
        fiscalYear: g.fiscalYear,
        mainFileId: g.mainFileId,
        files: grouped
          .filter((f) => f.groupId === g.id)
          .map((f) =>
            findingFile(
              f,
              (facts.get(f.id) ?? []).map((r) => ({ key: r.key, value: factValue(r) })),
            ),
          ),
      };
      if (group.files.length === 0) continue;
      if (g.topic === 'vat') {
        const books = g.periodKey ? await vatBooks(snapshot, admin, g.periodKey) : null;
        found.push(...accountantVatFindings(admin.id, group, books));
      } else if (g.topic === 'annual_accounts' && g.fiscalYear !== null) {
        const fy = g.fiscalYear;
        if (!annual.has(fy)) annual.set(fy, annualBooks(snapshot, admin, fy));
        found.push(
          ...accountantAnnualFindings(
            admin.id,
            group,
            await (annual.get(fy) as Promise<AccountantAnnualBooks>),
          ),
        );
      } else if (g.topic === 'corporate_tax' && g.fiscalYear !== null) {
        const fy = g.fiscalYear;
        const { from, to } = fiscalYearRange(fy, admin.fiscalYearStartMonth);
        const [assessment] = await snapshot
          .select({ amount: financeTaxAssessments.amount })
          .from(financeTaxAssessments)
          .where(
            and(
              eq(financeTaxAssessments.adminId, admin.id),
              eq(financeTaxAssessments.kind, 'vpb'),
              eq(financeTaxAssessments.periodFrom, from),
            ),
          );
        const totals = admin.startDate <= to ? await totalsAt(snapshot, admin, to) : null;
        found.push(
          ...accountantCorporateTaxFindings(admin.id, group, {
            assessment: assessment?.amount ?? null,
            result: totals?.result ?? null,
            canAssess: assessmentKindOf(admin) === 'vpb',
            currency: admin.baseCurrency,
          }),
        );
      } else if (g.topic === 'dividend_tax') {
        const { day } = accountantDividend(group);
        const fy = day ? fiscalYearOf(day, admin.fiscalYearStartMonth) : g.fiscalYear;
        if (fy === null) continue;
        const [row] = await snapshot
          .select({ answers: financeYearEnds.answers })
          .from(financeYearEnds)
          .where(and(eq(financeYearEnds.adminId, admin.id), eq(financeYearEnds.fiscalYear, fy)));
        const answers = row?.answers;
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
        files
          .filter((f) => f.groupId === null)
          .map((f) => ({ id: f.id, topic: f.topic, period: periodOfRow(f), problems: f.problems })),
        admin.baseCurrency,
      ),
    );
    const fy = options.fiscalYear;
    const shown =
      fy === undefined ? found : found.filter((f) => f.fiscalYear === null || f.fiscalYear === fy);
    return accountantMarked(
      shown,
      marks.map((m) => ({ key: m.key, state: m.state, ours: m.ours, theirs: m.theirs })),
    ).sort(compareAccountantFindings);
  });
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
