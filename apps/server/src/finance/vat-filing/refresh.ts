/**
 * Filed VAT returns follow the books (docs/architecture/finance.md, “VAT return: filed, settled, paid”). After anything
 * that can change what a filed return's settlement needs (an entry posted, reversed or corrected, a month closed or
 * opened), a settlement draft still waiting for approval is drafted again when it no longer fits (a settlement by hand
 * took its place, a closed month moved its day) or withdrawn when nothing is left to settle, and a return whose
 * settlement by hand was reversed gets a draft again. The first entry booked after filing that changes a return's
 * figures dates the correction it needs, kept once. Approving a settlement draft checks it still fits
 * (`checkVatSettlementFits`), so a settlement never posts twice.
 */
import type { ProposalLine } from '@whombat/core';
import { periodRange, sameSettlement, type VatSettlementLine, vatDueDate } from '@whombat/core/finance';
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeAdministrations, financeProposals, financeVatFilings } from '../../db/schema/index';
import { storeDraftProposal } from '../booking/drafts';
import { dayIn } from '../dates';
import { financeError, publishFinanceChanged } from '../module';
import { vatReturnWhole } from '../reports/vat';
import type { ProposalRow } from '../views';
import { closedMonths, type FilingRow, filingChart, liveFilings } from './facts';
import { vatCadence } from './movement';
import { filedSettlementPlan } from './view';

type Reader = Db | Tx;

/** A settlement line as a draft's line: coded `none`, so no return counts it again. */
export function settlementDraftLine(line: VatSettlementLine, description: string): ProposalLine {
  return {
    accountCode: line.accountCode,
    debit: line.debit,
    credit: line.credit,
    description,
    vatCode: 'none',
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
  };
}

/** Drafts a filed return's settlement for the owner to approve, like any other draft. */
export async function draftVatSettlement(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  adminId: string,
  period: string,
  entryDate: string,
  lines: readonly VatSettlementLine[],
): Promise<ProposalRow> {
  const description = `VAT return · ${period}`;
  return storeDraftProposal(
    tx,
    {
      burrowId: ctx.burrow.id,
      adminId,
      kind: 'memorial',
      entryDate,
      description,
      lines: lines.map((l) => settlementDraftLine(l, description)),
      madeBy: 'rule',
      origin: null,
      linesBy: 'rule',
    },
    ctx.now,
  );
}

const sameRubrics = (a: FilingRow['rubrics'], b: FilingRow['rubrics']): boolean => {
  const key = (rubrics: FilingRow['rubrics']) =>
    JSON.stringify(
      rubrics.map((r) => [r.rubric, r.base, r.vat]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
  return key(a) === key(b);
};

/**
 * After the books of a business changed (see the header). `days` are the entry days the change touched (a reversal's
 * own day and its original's); none for a month closed or opened, which moves only the day a settlement is booked on.
 */
export async function afterVatBooksChanged(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'publish'>,
  ownerId: string,
  adminId: string,
  days: readonly string[],
): Promise<void> {
  const filings = [...(await liveFilings(tx, adminId)).values()];
  if (filings.length === 0) return;
  const [admin] = await tx
    .select()
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  if (!admin || admin.baseCurrency !== 'EUR') return;
  const touches = (filing: FilingRow, until: string) => {
    const { from } = periodRange(filing.periodKey);
    return days.some((d) => d >= from && d <= until);
  };
  let changed = false;

  // The day a change to the filed figures was found: the first booking after filing that changes them.
  for (const filing of filings) {
    if (filing.changeFoundOn !== null || !touches(filing, periodRange(filing.periodKey).to)) continue;
    const { report } = await vatReturnWhole(tx, admin, filing.periodKey);
    if (sameRubrics(report.rubrics, filing.rubrics)) continue;
    await tx
      .update(financeVatFilings)
      .set({ changeFoundOn: dayIn(ctx.now, ctx.burrow.timeZone) })
      .where(eq(financeVatFilings.id, filing.id));
    changed = true;
  }

  // Settlement drafts still waiting, and returns whose settlement by hand may have been reversed.
  const proposals = new Map<string, { status: string; entryDate: string; lines: ProposalLine[] }>();
  for (const filing of filings) {
    if (!filing.settlementProposalId) continue;
    const [p] = await tx
      .select({
        status: financeProposals.status,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(eq(financeProposals.id, filing.settlementProposalId));
    if (p) proposals.set(filing.settlementProposalId, p);
  }
  const due = filings.filter((f) => {
    if (f.fiveG === null) return false;
    if (f.settlementProposalId === null) return touches(f, vatDueDate(f.periodKey));
    return proposals.get(f.settlementProposalId)?.status === 'draft';
  });
  if (due.length > 0) {
    const [chart, closed, cadenceOn] = await Promise.all([
      filingChart(tx, adminId),
      closedMonths(tx, adminId),
      vatCadence(tx, admin),
    ]);
    for (const filing of due) {
      const { plan, settlementDay } = await filedSettlementPlan(
        tx,
        adminId,
        filing,
        chart,
        cadenceOn,
        closed,
      );
      // A role the settlement needs that went missing keeps the draft; approving it is refused until it is back.
      if (plan.kind === 'missing') continue;
      const draft = filing.settlementProposalId ? proposals.get(filing.settlementProposalId) : undefined;
      if (
        draft &&
        plan.kind === 'lines' &&
        sameSettlement(draft, { entryDate: settlementDay, lines: plan.lines })
      )
        continue;
      if (!draft && plan.kind === 'nothing') continue;
      if (filing.settlementProposalId && draft)
        await tx
          .update(financeProposals)
          .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
          .where(
            and(eq(financeProposals.id, filing.settlementProposalId), eq(financeProposals.status, 'draft')),
          );
      const next =
        plan.kind === 'lines'
          ? await draftVatSettlement(tx, ctx, adminId, filing.periodKey, settlementDay, plan.lines)
          : null;
      await tx
        .update(financeVatFilings)
        .set({ settlementProposalId: next?.id ?? null })
        .where(eq(financeVatFilings.id, filing.id));
      changed = true;
    }
  }
  if (changed) publishFinanceChanged(ctx, ownerId, adminId, ['reports', 'proposals']);
}

/**
 * Whether a VAT settlement draft still fits the books, read under the write lock as it is approved: the settlement its
 * filed return needs now, on the day it may be booked on now. Refused (`draft_outdated`) when the books changed since
 * it was drafted; the change drafted it again for a new approval.
 */
export async function checkVatSettlementFits(
  db: Reader,
  row: Pick<ProposalRow, 'id' | 'adminId' | 'kind' | 'entryDate' | 'lines'>,
): Promise<void> {
  if (row.kind !== 'memorial') return;
  const [filing] = await db
    .select()
    .from(financeVatFilings)
    .where(eq(financeVatFilings.settlementProposalId, row.id));
  if (!filing) return;
  const outdated = () =>
    financeError(
      'draft_outdated',
      'The books changed since this VAT settlement was drafted. Look at the new draft instead.',
      { reason: 'vat_settlement_changed' },
    );
  if (filing.withdrawnAt !== null) throw outdated();
  const [admin] = await db
    .select({ id: financeAdministrations.id, vatPeriod: financeAdministrations.vatPeriod })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, row.adminId));
  if (!admin) throw outdated();
  const [chart, closed, cadenceOn] = await Promise.all([
    filingChart(db, admin.id),
    closedMonths(db, admin.id),
    vatCadence(db, admin),
  ]);
  const { plan, settlementDay } = await filedSettlementPlan(db, admin.id, filing, chart, cadenceOn, closed);
  if (plan.kind !== 'lines' || !sameSettlement(row, { entryDate: settlementDay, lines: plan.lines }))
    throw outdated();
}
