/**
 * Whombat's books beside the accountant's (docs/architecture/finance.md), for a month, a quarter or a year:
 *
 * - per VAT rubric, the return from the books (`vat.ts`) against the return as the accountant filed it
 *   (`finance_reference_vat`, set by hand or imported). Each column the rubric has is compared on its own, the base
 *   (turnover) and the VAT, in whole euros as the return has them (in cents when the accountant's figure has cents).
 *   A rubric's main column (its VAT where it has one, else its base) is keyed by the rubric itself; the base beside a
 *   VAT column is keyed `<rubric>.base`, so each difference is explained on its own. A column the accountant's figures
 *   leave out (a return of the VAT only, a blank cell) isn't compared;
 * - per account, the balance at the period's last day (debit positive) against the accountant's balance on that day
 *   (`finance_reference_balances`, from an audit file or a CSV). An account the accountant's figures lack counts as
 *   zero there.
 *
 * Beside them, how many lines the books' VAT return still waits on (to review): a VAT figure that matches now can still
 * change while any stay; and, for each side of the accountant's figures, the import that stored all of the period's
 * figures there (its file and when), so the screen names the file they came from and no other: none when they were
 * typed in, or came from more than one import.
 *
 * Each difference is kept in `finance_differences` until the owner explains it. Reading the comparison keeps them up
 * to date (`trackDifferences`, in a command): a new difference is added as open, one whose amounts changed opens
 * again (the earlier explanation kept as it was), and an open one that went away is removed.
 *
 * An audit file of the accountant's balances replaces the months it covers in chunks: its first chunk clears them, the
 * rest bring them back month by month. Until that import is done, a month it covers is half the file's or nothing,
 * so the comparison of a period ending in that month waits (`waiting`): no rows, and the differences stay as they
 * are. That lasts while the import runs or after it stopped or failed with some of its rows written, until it runs to
 * the end or another export that covers the month replaces it there.
 *
 * Whether it waits and the figures it compares are read in one snapshot, so an import's chunk that commits between
 * the two can't make it compare half of the accountant's figures.
 */
import {
  type ComparisonRow,
  type ComparisonSource,
  type FinanceComparison,
  type FinanceDifference,
  newId,
  type PeriodKey,
} from '@whombat/core';
import { periodRange, rubricColumns, sumMinor } from '@whombat/core/finance';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeDifferences,
  financeImports,
  financeReferenceBalances,
  financeReferenceVat,
} from '../../db/schema/index';
import type { AdministrationRow } from '../views';
import { balancesAt, exact, inSnapshot } from './balances';
import { requireEuroBooks, vatReport } from './vat';

type Reader = Db | Tx;
export type DifferenceRow = typeof financeDifferences.$inferSelect;
type Scope = ComparisonRow['scope'];

/** One figure on both sides; `theirs` is null when the accountant's figures have nothing to compare with. */
export interface Compared {
  scope: Scope;
  key: string;
  name: string | null;
  ours: number;
  theirs: number | null;
  /** Which of a VAT rubric's columns it is. */
  column?: 'base' | 'vat';
}

/** An import of the accountant's balances that has replaced part of a period's figures and isn't done. */
export interface ComparisonWaiting {
  importId: string;
  status: 'running' | 'failed';
}

export interface ComparedFigures {
  rows: Compared[];
  hasReference: { balances: boolean; vat: boolean };
  /** The lines the books' VAT return for the period still waits on; null while the comparison waits. */
  vatToReview: number | null;
  /** The import that stored each side of the accountant's figures for the period (see the header); null while it waits. */
  sources: { vat: ComparisonSource | null; balances: ComparisonSource | null } | null;
  /** Set while the accountant's balances for the period are half replaced (see the header): nothing is compared. */
  waiting: ComparisonWaiting | null;
}

/**
 * The audit-file import of the accountant's balances that holds `day` half replaced: one covering it that runs, or
 * stopped or failed, with rows of its own, and that is still the last to have replaced that month. A row of another
 * import on `day` came after its first chunk cleared the month (that chunk removed every row there was), so then the
 * other export decides the month, and this one doesn't hold it.
 */
export async function referenceImportUnderway(
  db: Reader,
  adminId: string,
  day: string,
): Promise<ComparisonWaiting | null> {
  const i = financeImports;
  const b = financeReferenceBalances;
  const [found] = await db
    .select({ importId: i.id, status: i.status })
    .from(i)
    .where(
      and(
        eq(i.adminId, adminId),
        eq(i.kind, 'xaf'),
        eq(i.target, 'reference'),
        inArray(i.status, ['running', 'failed']),
        sql`${i.preview} ->> 'from' <= ${day} and ${i.preview} ->> 'to' >= ${day}`,
        sql`exists (select 1 from ${b} where ${b.adminId} = ${adminId} and ${b.importId} = ${i.id})`,
        sql`not exists (select 1 from ${b} where ${b.adminId} = ${adminId} and ${b.periodEnd} = ${day} and ${b.importId} is distinct from ${i.id})`,
      ),
    )
    .orderBy(desc(i.updatedAt))
    .limit(1);
  return found ? { importId: found.importId, status: found.status as ComparisonWaiting['status'] } : null;
}

/**
 * The figures of both sides for a period (see the header). Reads only, in one snapshot: on the pool in a
 * repeatable-read transaction of its own; inside a command the burrow's lock already keeps every write out.
 */
export async function compareFigures(
  db: Reader,
  administration: AdministrationRow,
  period: PeriodKey,
): Promise<ComparedFigures> {
  requireEuroBooks(administration);
  return inSnapshot(db, (tx) => figuresOf(tx, administration, period));
}

async function figuresOf(
  db: Reader,
  administration: AdministrationRow,
  period: PeriodKey,
): Promise<ComparedFigures> {
  const waiting = await referenceImportUnderway(db, administration.id, periodRange(period).to);
  if (waiting) {
    const [vat] = await db
      .select({ rubric: financeReferenceVat.rubric })
      .from(financeReferenceVat)
      .where(
        and(eq(financeReferenceVat.adminId, administration.id), eq(financeReferenceVat.periodKey, period)),
      )
      .limit(1);
    return {
      rows: [],
      hasReference: { balances: true, vat: vat !== undefined },
      vatToReview: null,
      sources: null,
      waiting,
    };
  }
  const [vat, refVat, ourBalances, refBalances] = await Promise.all([
    vatReport(db, administration, period),
    db
      .select()
      .from(financeReferenceVat)
      .where(
        and(eq(financeReferenceVat.adminId, administration.id), eq(financeReferenceVat.periodKey, period)),
      ),
    balancesAt(db, administration, periodRange(period).to),
    db
      .select()
      .from(financeReferenceBalances)
      .where(
        and(
          eq(financeReferenceBalances.adminId, administration.id),
          eq(financeReferenceBalances.periodEnd, periodRange(period).to),
        ),
      ),
  ]);
  const rows: Compared[] = [];

  const hasVat = refVat.length > 0;
  const theirVat = new Map(refVat.map((r) => [r.rubric, r]));
  // A column the accountant's figures don't give (a return of the VAT only, a cell left blank) is not compared: what
  // they left out is no difference.
  const given = { base: refVat.some((r) => r.base !== null), vat: refVat.some((r) => r.vat !== null) };
  for (const row of vat.rubrics) {
    const columns = rubricColumns(row.rubric);
    const ref = theirVat.get(row.rubric);
    for (const column of ['base', 'vat'] as const) {
      if (!columns[column]) continue;
      const theirsRaw = ref ? ref[column] : null;
      const cents = column === 'vat' ? row.vat : row.base;
      const whole = column === 'vat' ? row.vatWhole : row.baseWhole;
      // The return is in whole euros; an accountant's figure with cents is compared to the cent.
      const ours = theirsRaw !== null && theirsRaw % 100 !== 0 ? (cents ?? 0) : (whole ?? 0) * 100;
      const blank = ref !== undefined && theirsRaw === null;
      const theirs = hasVat && given[column] && !blank ? (theirsRaw ?? 0) : null;
      if (ours === 0 && !theirs) continue;
      // The rubric's own key stays with the column compared before the base was, so its explanations still apply.
      const key = column === 'base' && columns.vat ? `${row.rubric}.base` : row.rubric;
      rows.push({ scope: 'vat_rubric', key, name: null, ours, theirs, column });
    }
  }

  const hasBalances = refBalances.length > 0;
  const theirBalance = new Map(refBalances.map((r) => [r.accountCode, r]));
  const seen = new Set<string>();
  for (const m of ourBalances) {
    const ref = theirBalance.get(m.account.code);
    if (m.closing === 0 && !ref) continue;
    seen.add(m.account.code);
    rows.push({
      scope: 'account',
      key: m.account.code,
      name: m.account.name,
      ours: m.closing,
      theirs: hasBalances ? (ref?.balance ?? 0) : null,
    });
  }
  for (const ref of refBalances) {
    if (seen.has(ref.accountCode) || ref.balance === 0) continue;
    rows.push({
      scope: 'account',
      key: ref.accountCode,
      name: ref.accountName,
      ours: 0,
      theirs: ref.balance,
    });
  }
  return {
    rows,
    hasReference: { balances: hasBalances, vat: hasVat },
    vatToReview: vat.toReviewCount ?? vat.toReview.length,
    sources: {
      vat: await sourceOf(db, administration.id, refVat),
      balances: await sourceOf(db, administration.id, refBalances),
    },
    waiting: null,
  };
}

/**
 * The import that stored every one of a side's figures for the period, with its file and when it stored them. None
 * when there are no figures, when one was typed in, or when more than one import stored them: naming one file then
 * would say all of them came from it. Never an import that only previewed a file: only stored rows name one.
 */
async function sourceOf(
  db: Reader,
  adminId: string,
  rows: readonly { importId: string | null }[],
): Promise<ComparisonSource | null> {
  const ids = new Set(rows.map((r) => r.importId));
  const [only] = ids;
  if (ids.size !== 1 || !only) return null;
  const [found] = await db
    .select({
      documentId: financeImports.documentId,
      finishedAt: financeImports.finishedAt,
      updatedAt: financeImports.updatedAt,
    })
    .from(financeImports)
    .where(and(eq(financeImports.id, only), eq(financeImports.adminId, adminId)))
    .limit(1);
  if (!found) return null;
  return {
    importId: only,
    documentId: found.documentId,
    importedAt: (found.finishedAt ?? found.updatedAt).toISOString(),
  };
}

export async function storedDifferences(
  db: Reader,
  adminId: string,
  period: string,
): Promise<DifferenceRow[]> {
  return db
    .select()
    .from(financeDifferences)
    .where(and(eq(financeDifferences.adminId, adminId), eq(financeDifferences.periodKey, period)));
}

const keyOf = (d: { scope: string; key: string }) => `${d.scope} ${d.key}`;

/** What `trackDifferences` would change: nothing means the stored differences are up to date. */
export function differenceChanges(figures: readonly Compared[], stored: readonly DifferenceRow[]): number {
  const kept = new Map(stored.map((d) => [keyOf(d), d]));
  let changes = 0;
  const live = new Set<string>();
  for (const f of figures) {
    if (f.theirs === null) continue;
    const d = kept.get(keyOf(f));
    const differs = f.ours !== f.theirs;
    if (differs) live.add(keyOf(f));
    if (!d) changes += differs ? 1 : 0;
    else if (d.ours !== f.ours || d.theirs !== f.theirs) changes += 1;
  }
  for (const d of stored) if (d.status === 'open' && !live.has(keyOf(d))) changes += 1;
  return changes;
}

/**
 * Brings the stored differences of an administration's period in line with the figures (see the header). Inside a
 * command. Returns the differences as they are now.
 */
export async function trackDifferences(
  tx: Tx,
  ctx: { burrowId: string; now: Date },
  adminId: string,
  period: string,
  figures: readonly Compared[],
): Promise<DifferenceRow[]> {
  const stored = await tx
    .select()
    .from(financeDifferences)
    .where(and(eq(financeDifferences.adminId, adminId), eq(financeDifferences.periodKey, period)))
    .for('update');
  const kept = new Map(stored.map((d) => [keyOf(d), d]));
  const live = new Set<string>();
  for (const f of figures) {
    if (f.theirs === null) continue;
    const d = kept.get(keyOf(f));
    const differs = f.ours !== f.theirs;
    if (differs) live.add(keyOf(f));
    if (!d) {
      if (differs)
        await tx.insert(financeDifferences).values({
          id: newId('financeDifference'),
          burrowId: ctx.burrowId,
          adminId,
          periodKey: period,
          scope: f.scope,
          key: f.key,
          ours: f.ours,
          theirs: f.theirs,
          status: 'open',
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
    } else if (d.ours !== f.ours || d.theirs !== f.theirs) {
      // A changed amount needs a new look, unless the two sides now agree; the earlier words stay to read.
      await tx
        .update(financeDifferences)
        .set({
          ours: f.ours,
          theirs: f.theirs,
          ...(differs ? { status: 'open' as const, explainedAt: null, explainedBy: null } : {}),
          updatedAt: ctx.now,
        })
        .where(eq(financeDifferences.id, d.id));
    }
  }
  // An open difference that went away (the figures agree, or the accountant's figure is gone) needs no explaining.
  for (const d of stored)
    if (d.status === 'open' && !live.has(keyOf(d)))
      await tx.delete(financeDifferences).where(eq(financeDifferences.id, d.id));
  return tx
    .select()
    .from(financeDifferences)
    .where(and(eq(financeDifferences.adminId, adminId), eq(financeDifferences.periodKey, period)));
}

export function toFinanceDifference(row: DifferenceRow): FinanceDifference {
  return {
    id: row.id,
    administrationId: row.adminId,
    period: row.periodKey,
    scope: row.scope,
    key: row.key,
    ours: row.ours,
    theirs: row.theirs,
    status: row.status,
    explanation: row.explanation,
    explainedAt: row.explainedAt?.toISOString() ?? null,
  };
}

/** The comparison as the apps see it, from the figures and the stored differences. */
export function comparisonView(
  administrationId: string,
  period: PeriodKey,
  figures: ComparedFigures,
  stored: readonly DifferenceRow[],
  scope?: Scope,
): FinanceComparison {
  const kept = new Map(stored.map((d) => [keyOf(d), d]));
  return {
    administrationId,
    period,
    hasReference: figures.hasReference,
    ...(figures.waiting ? { waiting: figures.waiting } : {}),
    ...(figures.vatToReview === null ? {} : { vatToReview: figures.vatToReview }),
    ...(figures.sources ? { sources: figures.sources } : {}),
    rows: figures.rows
      .filter((f) => !scope || f.scope === scope)
      .map((f): ComparisonRow => {
        const d = kept.get(keyOf(f));
        // Two figures that each hold to the cent can be apart by more than that: exact, or refused as too large.
        const difference = exact(() => sumMinor([f.ours, -(f.theirs ?? 0)]));
        return {
          scope: f.scope,
          key: f.key,
          ...(f.column ? { column: f.column } : {}),
          name: f.name,
          ours: f.ours,
          theirs: f.theirs,
          difference,
          differenceId: d?.id ?? null,
          status:
            f.theirs === null
              ? 'no_reference'
              : difference === 0
                ? 'same'
                : d?.status === 'explained' && d.ours === f.ours && d.theirs === f.theirs
                  ? 'explained'
                  : 'open',
          // Shown beside the row; an explanation kept from before the amounts changed reads as an earlier one.
          explanation: d?.explanation ?? null,
          explainedAt: d?.explainedAt?.toISOString() ?? null,
        };
      }),
  };
}
