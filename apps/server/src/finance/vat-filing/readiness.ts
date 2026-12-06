/**
 * Completeness (`completeUpTo`) and VAT-period accountant readiness (`periodReadiness`) reads for Overview and the
 * VAT return (session minor `FINANCE_MONEY_PICTURE_MINOR`). Reads only.
 */
import type {
  FinanceCompleteBlocker,
  FinanceCompleteUpTo,
  FinanceDate,
  FinancePeriodReadiness,
  PeriodKey,
} from '@whombat/core';
import { computeCompleteUpTo, packagePeriodForVatPeriod, periodRange } from '@whombat/core/finance';
import { and, eq, gte, inArray, isNull, lte, not, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeDossiers } from '../../db/schema/index';
import { dayIn } from '../dates';
import { datedBeforeStartSql } from '../documents/before-start';
import { compareFigures, comparisonView, storedDifferences } from '../reports/comparison';
import { vatReturnWhole } from '../reports/vat';
import type { AdministrationRow } from '../views';
import { datingRules } from './arrival';
import { coveredThroughFromStart, statementGaps } from './coverage';
import { type DatingContext, unbookedDocumentCount } from './documents';
import { bankStatementSpans, closedMonths } from './facts';
import { type CadenceOn, vatCadence } from './movement';

type StatementSpanAccount = Awaited<ReturnType<typeof bankStatementSpans>>[number];

type Reader = Db | Tx;

/**
 * Seam for counting posted bookings in `[from, to]` whose VAT is a guess for the accountant to check (wired at merge
 * when builder D's VAT-guess marker lands). Returns 0 until then.
 */
export async function periodVatGuessCount(
  _db: Reader,
  _adminId: string,
  _from: FinanceDate,
  _to: FinanceDate,
): Promise<number> {
  return 0;
}

/** Days of a VAT period up to the stop day of a business that stopped within it. */
function periodDays(
  admin: Pick<AdministrationRow, 'endedOn'>,
  period: PeriodKey,
): { from: FinanceDate; to: FinanceDate } {
  const { from, to } = periodRange(period);
  const ended = admin.endedOn;
  return { from, to: ended && ended >= from && ended < to ? ended : to };
}

/** Unexplained bank lines (`new` or `proposed`) in `[from, to]`. */
async function unexplainedPaymentsInRange(
  db: Reader,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
): Promise<number> {
  if (from > to) return 0;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.adminId, adminId),
        inArray(financeBankLines.status, ['new', 'proposed']),
        gte(financeBankLines.bookingDate, from),
        lte(financeBankLines.bookingDate, to),
      ),
    );
  return Number(row?.count ?? 0);
}

/** Read-only check of accountant comparison state for a period: whether reference figures exist and open differences. */
async function comparisonReadiness(
  db: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
): Promise<{ hasAccountantFigures: boolean; differencesOpen: number }> {
  if (admin.baseCurrency !== 'EUR') return { hasAccountantFigures: false, differencesOpen: 0 };
  const [figures, stored] = await Promise.all([
    compareFigures(db, admin, period),
    storedDifferences(db, admin.id, period),
  ]);
  if (figures.waiting) return { hasAccountantFigures: false, differencesOpen: 0 };
  const view = comparisonView(admin.id, period, figures, stored);
  return {
    hasAccountantFigures: view.hasReference.vat || view.hasReference.balances,
    differencesOpen: view.rows.filter((r) => r.status === 'open').length,
  };
}

export interface PeriodReadinessPreloaded {
  due?: FinanceDate | null;
  filed?: boolean;
  quietAccountIds?: ReadonlySet<string>;
  spans?: readonly StatementSpanAccount[];
  waitingDocuments?: number;
  reviewLines?: number;
  cadenceOn?: CadenceOn;
  closed?: Set<PeriodKey>;
}

/** Builds the short accountant-readiness checklist for one business and VAT period. */
export async function periodReadinessOf(
  db: Reader,
  timeZone: string,
  admin: AdministrationRow,
  period: PeriodKey,
  preloaded: PeriodReadinessPreloaded = {},
): Promise<FinancePeriodReadiness> {
  const days = periodDays(admin, period);
  const payFrom = days.from < admin.startDate ? admin.startDate : days.from;
  const quietIds = preloaded.quietAccountIds ?? new Set<string>();
  const filed = preloaded.filed ?? false;

  const loadWaitingDocs = async () => {
    if (preloaded.waitingDocuments !== undefined) return preloaded.waitingDocuments;
    const cadenceOn = preloaded.cadenceOn ?? (await vatCadence(db, admin));
    const closed = preloaded.closed ?? (await closedMonths(db, admin.id));
    const dating: DatingContext = {
      timeZone,
      rules: await datingRules(db, admin, { cadenceOn, closed }),
    };
    return unbookedDocumentCount(db, admin, period, dating);
  };

  const loadReviewLines = async () => {
    if (preloaded.reviewLines !== undefined) return preloaded.reviewLines;
    if (admin.baseCurrency !== 'EUR') return 0;
    return (await vatReturnWhole(db, admin, period)).review.length;
  };

  const [spans, unexplainedPayments, waitingDocuments, reviewLines, cmp, vatGuesses] = await Promise.all([
    preloaded.spans ? Promise.resolve(preloaded.spans) : bankStatementSpans(db, admin.id),
    unexplainedPaymentsInRange(db, admin.id, payFrom, days.to),
    loadWaitingDocs(),
    loadReviewLines(),
    comparisonReadiness(db, admin, period),
    periodVatGuessCount(db, admin.id, days.from, days.to),
  ]);

  const noBankAccounts = spans.length === 0;
  let statementGapsCount = 0;
  for (const account of spans) {
    for (const gap of statementGaps(account.statements, days.from, days.to)) {
      if (filed && gap.confirmable && quietIds.has(account.id)) continue;
      statementGapsCount += 1;
    }
  }
  const statementsCovered = !noBankAccounts && statementGapsCount === 0;
  const ready =
    statementsCovered &&
    unexplainedPayments === 0 &&
    waitingDocuments === 0 &&
    reviewLines === 0 &&
    cmp.differencesOpen === 0;

  return {
    period,
    from: days.from,
    to: days.to,
    due: preloaded.due ?? null,
    packagePeriod: packagePeriodForVatPeriod(period),
    filed,
    statementsCovered,
    statementGapsCount,
    noBankAccounts,
    unexplainedPayments,
    waitingDocuments,
    reviewLines,
    hasAccountantFigures: cmp.hasAccountantFigures,
    differencesOpen: cmp.differencesOpen,
    vatGuesses,
    ready,
  };
}

/**
 * Computes “Complete up to {day}” for one business on `today`: the last day in `[startDate, horizon]` up to which
 * statements cover every bank account, every payment is explained, and no document dated on or before it waits.
 */
export async function completeUpToOf(
  db: Reader,
  admin: AdministrationRow,
  today: FinanceDate,
  timeZone: string,
): Promise<FinanceCompleteUpTo> {
  const horizon: FinanceDate = admin.endedOn && admin.endedOn < today ? admin.endedOn : today;
  if (horizon < admin.startDate) {
    return { upTo: null, blocker: { kind: 'before_start' } };
  }

  const [spans, payRows, docRows] = await Promise.all([
    bankStatementSpans(db, admin.id),
    db
      .select({
        earliest: sql<FinanceDate | null>`min(${financeBankLines.bookingDate})`,
        count: sql<number>`count(*)::int`,
      })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, admin.id),
          inArray(financeBankLines.status, ['new', 'proposed']),
          gte(financeBankLines.bookingDate, admin.startDate),
          lte(financeBankLines.bookingDate, horizon),
        ),
      ),
    db
      .select({
        issueDate: sql<FinanceDate | null>`${financeDossiers.fields}->>'issueDate'`,
        createdAt: financeDossiers.createdAt,
      })
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.adminId, admin.id),
          notInArray(financeDossiers.status, ['booked', 'duplicate', 'not_invoice']),
          isNull(financeDossiers.setAsideAt),
          isNull(financeDossiers.privateAt),
          not(datedBeforeStartSql(admin.startDate)),
        ),
      ),
  ]);

  let statementCeiling: FinanceDate | null = spans.length > 0 ? horizon : null;
  let statementBlocker: FinanceCompleteBlocker | null = null;
  for (const account of spans) {
    const cov = coveredThroughFromStart(account.statements, admin.startDate, horizon);
    const accName = account.name.slice(0, 80);
    if (cov.through === null) {
      statementCeiling = null;
      statementBlocker =
        cov.blocker === 'no_statements'
          ? { kind: 'no_statements', accountName: accName }
          : { kind: 'statement_gap', accountName: accName, day: cov.gapDay };
      break;
    }
    if (statementCeiling === null || cov.through < statementCeiling) {
      statementCeiling = cov.through;
      if (cov.blocker !== null) {
        statementBlocker = { kind: 'statement_gap', accountName: accName, day: cov.gapDay };
      }
    }
  }

  const earliestUnexplainedPayment = payRows[0]?.earliest ?? null;
  const unexplainedPaymentsCount = Number(payRows[0]?.count ?? 0);

  let earliestWaitingDocument: FinanceDate | null = null;
  let waitingDocumentsCount = 0;
  for (const d of docRows) {
    const docDate = d.issueDate ?? dayIn(d.createdAt, timeZone);
    if (docDate < admin.startDate || docDate > horizon) continue;
    waitingDocumentsCount += 1;
    if (earliestWaitingDocument === null || docDate < earliestWaitingDocument) {
      earliestWaitingDocument = docDate;
    }
  }

  return computeCompleteUpTo({
    startDate: admin.startDate,
    horizon,
    bankAccountCount: spans.length,
    statementCeiling,
    statementBlocker,
    earliestUnexplainedPayment,
    unexplainedPaymentsCount,
    earliestWaitingDocument,
    waitingDocumentsCount,
  });
}
