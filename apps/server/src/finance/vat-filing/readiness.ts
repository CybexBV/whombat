/**
 * Completeness (`completeUpTo`) and VAT-period accountant readiness (`periodReadiness`) reads for Overview and the
 * VAT return (session minor `FINANCE_MONEY_PICTURE_MINOR`). Both count, apart from the payments nobody answered, those
 * set aside on suspense for the accountant or for later, and the documents that still ask “Which business?” (which may
 * be any business's). Reads only.
 */
import type {
  FinanceCompleteBlocker,
  FinanceCompleteUpTo,
  FinanceDate,
  FinancePeriodReadiness,
  PeriodKey,
} from '@whombat/core';
import {
  computeCompleteUpTo,
  isCalendarDate,
  packagePeriodForVatPeriod,
  periodRange,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, isNull, lte, not, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeDossiers } from '../../db/schema/index';
import { setAsidePaymentDays, vatGuessCount } from '../booking/suspense-clearing';
import { dayIn } from '../dates';
import { datedBeforeStartSql } from '../documents/before-start';
import { compareFigures, comparisonView, storedDifferences } from '../reports/comparison';
import { vatReturnWhole } from '../reports/vat';
import type { AdministrationRow } from '../views';
import { datingRules } from './arrival';
import { coveredThroughFromStart, statementDays, statementGaps, unfinishedIn } from './coverage';
import { type DatingContext, unbookedDocumentCount } from './documents';
import { bankStatementSpans, closedMonths } from './facts';
import { type CadenceOn, vatCadence } from './movement';

type StatementSpanAccount = Awaited<ReturnType<typeof bankStatementSpans>>[number];

type Reader = Db | Tx;

/** The day a waiting document counts on: its invoice date when it has a real one, else the day Whombat stored it. */
function documentDay(issueDate: string | null, createdAt: Date, timeZone: string): FinanceDate {
  return isCalendarDate(issueDate) ? issueDate : dayIn(createdAt, timeZone);
}

/**
 * The days of the burrow's documents that still ask “Which business?” (no business yet; set aside, private and settled
 * ones aside): until the owner answers, any business's books may miss them.
 */
async function unroutedDocumentDays(db: Reader, burrowId: string, timeZone: string): Promise<FinanceDate[]> {
  const rows = await db
    .select({
      issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
      createdAt: financeDossiers.createdAt,
    })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        isNull(financeDossiers.adminId),
        notInArray(financeDossiers.status, ['booked', 'duplicate', 'not_invoice']),
        isNull(financeDossiers.setAsideAt),
        isNull(financeDossiers.privateAt),
      ),
    );
  return rows.map((r) => documentDay(r.issueDate, r.createdAt, timeZone));
}

const within = (days: readonly FinanceDate[], from: FinanceDate, to: FinanceDate) =>
  days.filter((d) => d >= from && d <= to);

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
  // The days the business kept books on, as *Mark as filed* reads them: a business that starts within the period has
  // no days before it.
  const days = statementDays(admin, period);
  const periodFrom = periodRange(period).from;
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

  const [spans, unexplainedPayments, setAside, waitingDocuments, unrouted, reviewLines, cmp, vatGuesses] =
    await Promise.all([
      preloaded.spans ? Promise.resolve(preloaded.spans) : bankStatementSpans(db, admin.id),
      unexplainedPaymentsInRange(db, admin.id, days.from, days.to),
      setAsidePaymentDays(db, admin.id, days.from, days.to, days.to),
      loadWaitingDocs(),
      unroutedDocumentDays(db, admin.burrowId, timeZone),
      loadReviewLines(),
      comparisonReadiness(db, admin, period),
      vatGuessCount(db, admin.id, periodFrom, days.to),
    ]);
  const unroutedDocuments = within(unrouted, days.from, days.to).length;

  const noBankAccounts = spans.length === 0;
  let statementGapsCount = 0;
  for (const account of spans) {
    // A statement still being imported counts as a gap of its own, and no quiet confirmation covers it.
    const importing = unfinishedIn(account.unfinished, days.from, days.to) !== null;
    if (importing) statementGapsCount += 1;
    for (const gap of statementGaps(account.statements, days.from, days.to)) {
      if (filed && gap.confirmable && !importing && quietIds.has(account.id)) continue;
      statementGapsCount += 1;
    }
  }
  const statementsCovered = !noBankAccounts && statementGapsCount === 0;
  // Payments set aside for the accountant go to them in the package; those waiting until the owner decides (no
  // accountant files) are still the owner's to answer.
  const setAsideWaits = admin.officialFiler !== 'accountant' && setAside.length > 0;
  const ready =
    statementsCovered &&
    unexplainedPayments === 0 &&
    !setAsideWaits &&
    waitingDocuments === 0 &&
    unroutedDocuments === 0 &&
    reviewLines === 0 &&
    cmp.differencesOpen === 0;

  return {
    period,
    from: periodFrom,
    to: days.to,
    due: preloaded.due ?? null,
    packagePeriod: packagePeriodForVatPeriod(period),
    filed,
    statementsCovered,
    statementGapsCount,
    noBankAccounts,
    unexplainedPayments,
    setAsidePayments: setAside.length,
    waitingDocuments,
    unroutedDocuments,
    reviewLines,
    hasAccountantFigures: cmp.hasAccountantFigures,
    differencesOpen: cmp.differencesOpen,
    vatGuesses,
    ready,
  };
}

/**
 * Computes “Complete up to {day}” for one business on `today`: the last day in `[startDate, horizon]` up to which
 * statements cover every bank account, every payment is explained (none waits on suspense either), and no document
 * dated on or before it waits, in this business or still asking “Which business?”.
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

  const [spans, payRows, docRows, setAside, unrouted] = await Promise.all([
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
    setAsidePaymentDays(db, admin.id, admin.startDate, horizon, horizon),
    unroutedDocumentDays(db, admin.burrowId, timeZone),
  ]);

  let statementCeiling: FinanceDate | null = spans.length > 0 ? horizon : null;
  let statementBlocker: FinanceCompleteBlocker | null = null;
  for (const account of spans) {
    const cov = coveredThroughFromStart(account.statements, admin.startDate, horizon);
    const accName = account.name.slice(0, 80);
    // Statements that simply end leave the days after them unknown: they stop there, with no gap in them.
    const blockerOf = (): FinanceCompleteBlocker =>
      cov.blocker === 'no_statements'
        ? { kind: 'no_statements', accountName: accName }
        : cov.blocker === 'after' && cov.gapDay !== null
          ? { kind: 'statements_end', accountName: accName, day: cov.gapDay }
          : { kind: 'statement_gap', accountName: accName, day: cov.gapDay };
    if (cov.through === null) {
      statementCeiling = null;
      statementBlocker = blockerOf();
      break;
    }
    if (statementCeiling === null || cov.through < statementCeiling) {
      statementCeiling = cov.through;
      if (cov.blocker !== null) statementBlocker = blockerOf();
    }
  }

  const earliestUnexplainedPayment = payRows[0]?.earliest ?? null;
  const unexplainedPaymentsCount = Number(payRows[0]?.count ?? 0);

  let earliestWaitingDocument: FinanceDate | null = null;
  let waitingDocumentsCount = 0;
  for (const d of docRows) {
    const docDate = documentDay(d.issueDate, d.createdAt, timeZone);
    if (docDate < admin.startDate || docDate > horizon) continue;
    waitingDocumentsCount += 1;
    if (earliestWaitingDocument === null || docDate < earliestWaitingDocument) {
      earliestWaitingDocument = docDate;
    }
  }

  const unroutedDays = within(unrouted, admin.startDate, horizon);
  const earliest = (days: readonly FinanceDate[]) =>
    days.reduce<FinanceDate | null>((min, d) => (min === null || d < min ? d : min), null);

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
    earliestSetAsidePayment: earliest(setAside),
    setAsidePaymentsCount: setAside.length,
    earliestUnroutedDocument: earliest(unroutedDays),
    unroutedDocumentsCount: unroutedDays.length,
  });
}
