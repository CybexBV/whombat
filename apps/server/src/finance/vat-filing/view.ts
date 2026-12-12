/**
 * A VAT return marked *Filed* as the owner sees it beside the return (docs/architecture/finance.md, “VAT return: filed,
 * settled, paid”): what stands in the way of *Filed*, the settlement it would draft, what the accountant should know,
 * and for a filed return how far settling and paying it got and whether it changed since.
 */

import { createHash } from 'node:crypto';
import type {
  FinanceDate,
  FinanceVatFilingView,
  PeriodKey,
  VatFiling,
  VatFilingBlock,
  VatFilingRecord,
  VatFilingUnavailable,
  VatSchemePeriod,
} from '@whombat/core';
import {
  addDays,
  periodKind,
  periodRange,
  type VatSettlementPlan,
  vatSchemeForRange,
  vatSettlementDay,
} from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeEntries, financeProposals, financeReferenceVat } from '../../db/schema/index';
import { loadBusinessDeadlines } from '../deadlines';
import { inSnapshot } from '../ledger/snapshot';
import { accountantReport } from '../reports/accountant';
import { type VatReviewLine, vatReturnWhole } from '../reports/vat';
import { loadAdminVatSchemes } from '../vat-schemes';
import { type AdministrationRow, readsFinanceFocusedReview, readsFinanceMoneyPicture } from '../views';
import { datingRules } from './arrival';
import { byFirstDay } from './cadence';
import { correctionsToTakeIn, outstandingCorrection } from './corrections';
import { statementDays, statementGaps, unfinishedIn } from './coverage';
import { type DatingContext, filedRubricsNow, lateDocuments, unbookedDocumentCount } from './documents';
import {
  bankStatementSpans,
  closedMonths,
  type FilingAccount,
  type FilingRow,
  filingChart,
  liveFilings,
  paidOnPeriod,
  settledByAnother,
  settledPeriods,
} from './facts';
import {
  type CadenceOn,
  type PeriodVatMovement,
  periodVatMovement,
  vatCadence,
  vatOpeningBalance,
  vatPeriodsBack,
} from './movement';
import { filedSettlementPlan, settlementPlanOf } from './plan';
import { periodReadinessOf } from './readiness';
import { previewLines, toLateDocument } from './status';

type Reader = Db | Tx;

/**
 * Why `period` can't be marked *Filed* in Whombat, or null when it can: the books in euros, no fiscal unity, not the
 * cash scheme, no other return marked filed holding some of its days and no settlement in the books counted for another
 * period over them, a whole period of the cadence the business had then, standard VAT for all of it (KOR not ended
 * inside it), and ended.
 */
export function filingUnavailable(
  admin: Pick<
    AdministrationRow,
    'baseCurrency' | 'vatFiling' | 'vatCashScheme' | 'startDate' | 'endedOn' | 'korEndedOn'
  >,
  period: PeriodKey,
  today: string,
  schemes: readonly VatSchemePeriod[],
  cadenceOn: CadenceOn,
  filings: ReadonlyMap<PeriodKey, unknown>,
  settled: ReadonlySet<PeriodKey> = new Set(),
): VatFilingUnavailable | null {
  if (admin.baseCurrency !== 'EUR') return 'not_eur';
  if (admin.vatFiling === 'unity') return 'unity';
  // The cash scheme's return counts payments; the VAT accounts hold invoices, so no settlement can be drafted from them.
  if (admin.vatCashScheme) return 'cash_scheme';
  const { from, to } = periodRange(period);
  const overlaps = (other: PeriodKey) => {
    const span = periodRange(other);
    return other !== period && span.from <= to && span.to >= from;
  };
  // One stretch of days is filed once: a return of another cadence that holds some of them settled their VAT already.
  for (const other of filings.keys()) if (overlaps(other)) return 'overlaps';
  // So are the days a settlement in the books counted for another period, booked by hand or posted for a return marked
  // not filed after all: that settlement goes first.
  if (settledByAnother(period, settled)) return 'settled_undone';
  const kind = periodKind(period);
  if (kind !== cadenceOn(from) || kind !== cadenceOn(to)) return 'not_vat_period';
  if (to < admin.startDate) return 'before_start';
  if (admin.endedOn && from > admin.endedOn) return 'no_regular_return';
  if (admin.endedOn && admin.endedOn < admin.startDate) return 'no_regular_return';
  const scheme = vatSchemeForRange(
    schemes,
    from,
    to,
    (admin.vatFiling as VatFiling | null) ?? null,
    admin.startDate,
  );
  // Standard VAT for the whole period: a period that moves into or out of KOR is the accountant's. So is the one in which
  // the owner ended KOR from the sale that passed €20,000, also when no KOR day was left before that sale.
  if (scheme !== 'standard') return 'no_regular_return';
  if (admin.korEndedOn !== null && admin.korEndedOn >= from && admin.korEndedOn <= to)
    return 'no_regular_return';
  if (today <= to) return 'not_ended';
  return null;
}

/** What *Filed* reads of a period, inside one snapshot. */
export interface FilingFacts {
  rubrics: Awaited<ReturnType<typeof vatReturnWhole>>['report']['rubrics'];
  review: VatReviewLine[];
  /** 5g in cents, and in whole euros as the return takes it (units). */
  fiveGCents: number | null;
  fiveGWhole: number | null;
  chart: FilingAccount[];
  movement: PeriodVatMovement;
  closed: Set<PeriodKey>;
  cadenceOn: CadenceOn;
  settlementDay: string;
  figuresKey: string;
}

export async function filingFacts(
  db: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
  cadenceOn?: CadenceOn,
): Promise<FilingFacts> {
  const cadence = cadenceOn ?? (await vatCadence(db, admin));
  const { report, review } = await vatReturnWhole(db, admin, period);
  const chart = await filingChart(db, admin.id);
  const [movement, closed] = await Promise.all([
    periodVatMovement(db, admin.id, period, chart, { cadenceOn: cadence }),
    closedMonths(db, admin.id),
  ]);
  const fiveG = report.rubrics.find((r) => r.rubric === '5g');
  const fiveGCents = fiveG?.vat ?? null;
  const fiveGWhole = fiveG?.vatWhole ?? null;
  const settlementDay = vatSettlementDay(periodRange(period).to, closed);
  // The figures the owner saw: the return's boxes, what waits on review, what settlements already moved and the day
  // the settlement would be booked on.
  const figuresKey = createHash('sha256')
    .update(
      JSON.stringify({
        rubrics: report.rubrics.map((r) => [r.rubric, r.base, r.vat]),
        review: review.length,
        movement: [...movement.vat.entries()].sort(),
        settled: [movement.settlementSettled, movement.roundingSettled],
        day: settlementDay,
      }),
    )
    .digest('hex')
    .slice(0, 32);
  return {
    rubrics: report.rubrics,
    review,
    fiveGCents,
    fiveGWhole,
    chart,
    movement,
    closed,
    cadenceOn: cadence,
    settlementDay,
    figuresKey,
  };
}

/**
 * What stands in the way of *Filed*: statements, documents, lines to review, a role the settlement needs. Statements
 * of the accounts in `quiet` that the owner may confirm had no movement don't stand in the way.
 */
async function filingBlocks(
  db: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
  facts: FilingFacts,
  plan: VatSettlementPlan,
  timeZone: string,
  quiet: ReadonlySet<string> = new Set(),
): Promise<VatFilingBlock[]> {
  const dating: DatingContext = {
    timeZone,
    rules: await datingRules(db, admin, { cadenceOn: facts.cadenceOn, closed: facts.closed }),
  };
  const [spans, documents] = await Promise.all([
    bankStatementSpans(db, admin.id),
    unbookedDocumentCount(db, admin, period, dating),
  ]);
  const blocks: VatFilingBlock[] = [];
  const days = statementDays(admin, period);
  for (const account of spans) {
    const bankAccountName = account.name.slice(0, 80);
    // A statement still being imported leaves its days unknown, and the account can't be confirmed as quiet meanwhile.
    const importing = unfinishedIn(account.unfinished, days.from, days.to);
    if (importing)
      blocks.push({
        kind: 'statements',
        bankAccountId: account.id,
        bankAccountName,
        gap: 'between',
        after: addDays(importing.fromDate, -1),
        before: addDays(importing.toDate, 1),
        confirmable: false,
        incompleteImport: true,
      });
    for (const gap of statementGaps(account.statements, days.from, days.to)) {
      const confirmable = gap.confirmable && !importing;
      if (confirmable && quiet.has(account.id)) continue;
      blocks.push({
        kind: 'statements',
        bankAccountId: account.id,
        bankAccountName,
        gap: gap.kind,
        after: gap.kind === 'between' ? gap.after : gap.kind === 'after' ? gap.lastDay : null,
        before: gap.kind === 'between' ? gap.before : gap.kind === 'before' ? gap.firstDay : null,
        confirmable,
      });
    }
  }
  if (documents > 0) blocks.push({ kind: 'documents', count: documents });
  if (facts.review.length > 0) blocks.push({ kind: 'review', count: facts.review.length });
  // Named as it is: every role a settlement asks for is known to any app that knows this panel.
  if (plan.kind === 'missing') blocks.push({ kind: 'role', role: plan.role });
  return blocks.slice(0, 60);
}

/** Whether a payment covers the filed 5g, in its sign: within a euro counts as paid. */
export function paymentState(due: number | null, paid: number): VatFilingRecord['payment'] {
  if (due === null) return 'unknown';
  if (due === 0) return 'nothing';
  if (Math.sign(paid) !== Math.sign(due)) return 'open';
  return Math.abs(paid) >= Math.abs(due) - 100 ? 'paid' : 'part';
}

/**
 * How a filed return stands: its settlement, what was paid on it, and whether both are done. Settled follows the books
 * as they stand (`settledNow`, from the journal's movements still in force): a settlement reversed since, by Whombat's
 * draft or by hand, leaves the return unsettled again.
 */
export async function filingRecord(
  db: Reader,
  chart: readonly FilingAccount[],
  row: FilingRow,
  paid: number,
  settledNow: boolean,
): Promise<VatFilingRecord> {
  let settlement: VatFilingRecord['settlement'] = {
    state: 'none',
    proposalId: null,
    entryId: null,
    entryDate: null,
    lines: [],
  };
  if (row.settlementProposalId) {
    const [p] = await db
      .select({
        id: financeProposals.id,
        status: financeProposals.status,
        entryId: financeProposals.entryId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(eq(financeProposals.id, row.settlementProposalId));
    if (p) {
      let state: VatFilingRecord['settlement']['state'] =
        p.status === 'posted'
          ? 'posted'
          : p.status === 'draft' || p.status === 'approved'
            ? 'draft'
            : 'rejected';
      if (state === 'posted' && p.entryId) {
        // A settlement reversed since is no longer in the books.
        const [rev] = await db
          .select({ id: financeEntries.id })
          .from(financeEntries)
          .where(eq(financeEntries.reversesEntryId, p.entryId));
        if (rev) state = 'reversed';
      }
      settlement = {
        state,
        proposalId: p.id,
        entryId: p.entryId ?? null,
        entryDate: p.entryDate,
        lines: previewLines(chart, p.lines).slice(0, 10),
      };
    }
  }
  const payment = paymentState(row.fiveG, paid);
  return {
    filedOn: row.filedOn,
    filedBy: row.filedBy,
    fiveG: row.fiveG,
    computedFiveG: row.computedFiveG,
    manual: row.manual,
    rubrics: row.rubrics,
    cutoffEntryNumber: row.cutoffEntryNumber,
    recordedAt: row.createdAt.toISOString(),
    settlement,
    paid,
    payment,
    settled: settledNow && (payment === 'paid' || payment === 'nothing'),
    quietAccounts: row.quietAccounts.slice(0, 20).map((q) => ({
      bankAccountId: q.bankAccountId,
      bankAccountName: q.bankAccountName.slice(0, 80),
      lastDay: q.lastDay,
    })),
  };
}

/** The accountant's 5g for a period, when imported or typed in. */
async function reference5g(db: Reader, adminId: string, period: PeriodKey): Promise<number | null> {
  const [row] = await db
    .select({ vat: financeReferenceVat.vat })
    .from(financeReferenceVat)
    .where(
      and(
        eq(financeReferenceVat.adminId, adminId),
        eq(financeReferenceVat.periodKey, period),
        eq(financeReferenceVat.rubric, '5g'),
      ),
    );
  return row?.vat ?? null;
}

export interface FilingViewContext {
  burrowId: string;
  timeZone: string;
  today: string;
  protocolMinor?: number | undefined;
}

/** Periods whose return Whombat doesn't draft while one is still due: the checklist for the accountant still applies. */
const RETURN_ELSEWHERE: ReadonlySet<VatFilingUnavailable> = new Set([
  'cash_scheme',
  'no_regular_return',
  'unity',
]);

/**
 * The period's VAT return as Overview and the deadlines resolve it: due on the owner's own date (a postponement, a
 * notice), else the standard one; none when the period has no return. Done when marked done or filed.
 */
async function vatReturnDue(
  db: Reader,
  ctx: FilingViewContext,
  admin: AdministrationRow,
  period: PeriodKey,
): Promise<{ due: FinanceDate | null; done: boolean }> {
  const loaded = await loadBusinessDeadlines(db, ctx.burrowId, ctx.today, admin.id, {
    period,
    allowMissing: true,
  });
  const row = loaded.byAdmin
    .get(admin.id)
    ?.deadlines.find((d) => d.kind === 'vat' && d.period === period && d.dateSource !== 'none');
  return { due: row?.dueDate ?? null, done: row?.doneAt != null };
}

/** `finance.vatFiling`: one period's *Filed* panel, read in one snapshot. */
export async function vatFilingView(
  db: Reader,
  ctx: FilingViewContext,
  admin: AdministrationRow,
  period: PeriodKey,
): Promise<FinanceVatFilingView> {
  return inSnapshot(db, (snap) => readFilingView(snap, ctx, admin, period));
}

async function readFilingView(
  db: Reader,
  ctx: FilingViewContext,
  admin: AdministrationRow,
  period: PeriodKey,
): Promise<FinanceVatFilingView> {
  const { from, to } = periodRange(period);
  const [schemes, filings, cadenceOn, settled] = await Promise.all([
    loadAdminVatSchemes(db, admin),
    liveFilings(db, admin.id),
    vatCadence(db, admin),
    settledPeriods(db, admin.id),
  ]);
  const filing = filings.get(period) ?? null;
  const unavailable = filingUnavailable(admin, period, ctx.today, schemes, cadenceOn, filings, settled);
  const base: FinanceVatFilingView = {
    administrationId: admin.id,
    period,
    from,
    to,
    unavailable,
    blocks: [],
    fiveG: null,
    fiveGWhole: null,
    reference5g: null,
    figuresKey: 'none',
    checkYourself: [],
    accountantItems: 0,
    openingBalance: null,
    handSettlements: [],
    settlementDay: to,
    preview: { kind: 'nothing' },
    lateDocuments: [],
    filing: null,
    correction: null,
    periods:
      admin.endedOn && admin.endedOn < admin.startDate
        ? [...filings.keys()]
        : vatPeriodsBack(
            admin.endedOn && admin.endedOn < ctx.today ? admin.endedOn : ctx.today,
            admin.startDate,
            cadenceOn,
            filings.keys(),
          ),
  };
  // Nothing to read in a return Whombat can't give (another currency) unless a filing was kept from before.
  if (admin.baseCurrency !== 'EUR') return base;
  const wantsReadiness = readsFinanceMoneyPicture(ctx.protocolMinor);
  if (unavailable !== null && unavailable !== 'not_ended' && !filing) {
    // A return the accountant files by other means (the cash scheme, a mixed or split scheme) keeps the checklist
    // Overview shows for it, with the same due day.
    if (!wantsReadiness || !RETURN_ELSEWHERE.has(unavailable)) return base;
    const { due, done } = await vatReturnDue(db, ctx, admin, period);
    if (due === null) return base;
    return {
      ...base,
      readiness: await periodReadinessOf(db, ctx.timeZone, admin, period, {
        suggestOn: readsFinanceFocusedReview(ctx.protocolMinor) ? ctx.today : undefined,
        due,
        filed: done,
      }),
    };
  }
  const facts = await filingFacts(db, admin, period, cadenceOn);
  const ownSettlement = new Set(
    facts.movement.settlements.filter((s) => s.own === period).map((s) => s.entryId),
  );
  const dating: DatingContext = {
    timeZone: ctx.timeZone,
    rules: await datingRules(db, admin, { cadenceOn, closed: facts.closed }),
  };
  const [ref, late, accountant] = await Promise.all([
    reference5g(db, admin.id, period),
    lateDocuments(db, admin.id, dating, { issued: { from, to } }),
    accountantReport(db, ctx.burrowId, admin, from, to, ctx.today, ctx.protocolMinor),
  ]);
  // The balance from before the first period filed shows until a period before this one is filed.
  const firstFiled = [...filings.keys()].sort(byFirstDay)[0];
  const showOpening = firstFiled === undefined || periodRange(firstFiled).from >= from;
  const opening = showOpening
    ? await vatOpeningBalance(db, admin.id, facts.chart, period, facts.movement.settlements)
    : null;
  const view: FinanceVatFilingView = {
    ...base,
    fiveG: facts.fiveGCents,
    fiveGWhole: facts.fiveGWhole === null ? null : facts.fiveGWhole * 100,
    reference5g: ref,
    figuresKey: facts.figuresKey,
    // Every box Whombat works out only in part: with no lines booked for it is when something unbooked goes unseen.
    checkYourself: facts.rubrics
      .filter((r) => r.coverage === 'partial')
      .map((r) => r.rubric)
      .slice(0, 20),
    accountantItems: accountant.items.length,
    openingBalance:
      opening && opening.accounts.length > 0
        ? {
            asOf: from,
            balance: opening.balance,
            accountCodes: opening.accounts.map((a) => a.accountCode).slice(0, 20),
            accounts: opening.accounts.slice(0, 20),
          }
        : null,
    handSettlements: facts.movement.hand.slice(0, 50),
    settlementDay: facts.settlementDay,
    lateDocuments: late.map(toLateDocument),
  };
  const due = wantsReadiness ? (await vatReturnDue(db, ctx, admin, period)).due : null;
  if (filing) {
    const [paidBy, filed, now, readiness] = await Promise.all([
      paidOnPeriod(db, admin.id, facts.chart, [period]),
      filedSettlementPlan(db, admin.id, filing, facts.chart, cadenceOn, facts.closed),
      filedRubricsNow(db, admin, dating, filing, facts.rubrics),
      wantsReadiness
        ? periodReadinessOf(db, ctx.timeZone, admin, period, {
            suggestOn: readsFinanceFocusedReview(ctx.protocolMinor) ? ctx.today : undefined,
            due,
            filed: true,
            quietAccountIds: new Set(filing.quietAccounts.map((q) => q.bankAccountId)),
            reviewLines: facts.review.length,
            cadenceOn,
            closed: facts.closed,
          })
        : Promise.resolve(undefined),
    ]);
    return {
      ...view,
      handSettlements: view.handSettlements.filter((h) => !ownSettlement.has(h.entryId)),
      filing: await filingRecord(
        db,
        facts.chart,
        filing,
        paidBy.get(period) ?? 0,
        filing.fiveG !== null && filed.plan.kind === 'nothing',
      ),
      correction: outstandingCorrection(filing, now, ctx.today, filings.values()),
      ...(readiness ? { readiness } : {}),
    };
  }
  const plan = settlementPlanOf(facts, (facts.fiveGWhole ?? 0) * 100);
  const [blocks, eligible, readiness] = await Promise.all([
    filingBlocks(db, admin, period, facts, plan, ctx.timeZone),
    correctionsToTakeIn(db, admin, period, filings, ctx.today, dating),
    wantsReadiness
      ? periodReadinessOf(db, ctx.timeZone, admin, period, {
          suggestOn: readsFinanceFocusedReview(ctx.protocolMinor) ? ctx.today : undefined,
          due,
          filed: false,
          reviewLines: facts.review.length,
          cadenceOn,
          closed: facts.closed,
        })
      : Promise.resolve(undefined),
  ]);
  return {
    ...view,
    blocks,
    preview:
      plan.kind === 'lines'
        ? {
            kind: 'lines',
            lines: previewLines(facts.chart, plan.lines),
            rounding: plan.rounding,
            difference: plan.difference,
          }
        : plan,
    ...(eligible.length > 0 ? { eligibleCorrections: eligible } : {}),
    ...(readiness ? { readiness } : {}),
  };
}

export { filingBlocks };
