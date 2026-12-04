/**
 * Filed VAT returns follow the books (docs/architecture/finance.md, “VAT return: filed, settled, paid”). After anything
 * that can change what a filed return's settlement needs (an entry posted, reversed or corrected, a month closed or
 * opened), a settlement draft still waiting for approval is drafted again when it no longer fits (a settlement by hand
 * took its place, a closed month moved its day) or withdrawn when nothing is left to settle, and a return whose
 * settlement by hand was reversed gets a draft again. A draft the owner edited stays theirs while it still settles what
 * the return needs (`settlementDraftProblem`). The first entry booked after filing that changes a return's figures (any
 * box) dates the correction it needs; when the figures are whole again that day goes, and the next change dates its own.
 * Approving a settlement draft checks it still fits (`checkVatSettlementFits`), so a settlement never posts twice.
 */
import type { ProposalLine } from '@whombat/core';
import {
  monthOf,
  periodRange,
  sameSettlement,
  type VatSettlementLine,
  type VatSettlementPlan,
  vatDueDate,
} from '@whombat/core/finance';
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeAdministrations, financeProposals, financeVatFilings } from '../../db/schema/index';
import { storeDraftProposal } from '../booking/drafts';
import { dayIn } from '../dates';
import { financeError, publishFinanceChanged } from '../module';
import { vatReturnWhole } from '../reports/vat';
import type { ProposalRow } from '../views';
import {
  closedMonths,
  type FilingAccount,
  type FilingRow,
  filingChart,
  liveFilings,
  VAT_ACCOUNT_ROLES,
} from './facts';
import { vatCadence } from './movement';
import { filedSettlementPlan } from './plan';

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
  if (admin?.baseCurrency !== 'EUR') return;
  const touches = (filing: FilingRow, until: string) => {
    const { from } = periodRange(filing.periodKey);
    return days.some((d) => d >= from && d <= until);
  };
  let changed = false;

  // The day a change to the filed figures was found: the first booking after filing that changes any box. A booking
  // that makes them whole again (a mistake reversed) clears it, so the next change dates its own correction.
  for (const filing of filings) {
    if (!touches(filing, periodRange(filing.periodKey).to)) continue;
    const { report } = await vatReturnWhole(tx, admin, filing.periodKey);
    const whole = sameRubrics(report.rubrics, filing.rubrics);
    if (whole === (filing.changeFoundOn === null)) continue;
    await tx
      .update(financeVatFilings)
      .set({ changeFoundOn: whole ? null : dayIn(ctx.now, ctx.burrow.timeZone) })
      .where(eq(financeVatFilings.id, filing.id));
    changed = true;
  }

  // Settlement drafts still waiting, and returns whose settlement by hand may have been reversed.
  const proposals = new Map<
    string,
    { status: string; entryDate: string; lines: ProposalLine[]; edited: boolean }
  >();
  for (const filing of filings) {
    if (!filing.settlementProposalId) continue;
    const [p] = await tx
      .select({
        status: financeProposals.status,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
        edited: financeProposals.edited,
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
        settlementDraftProblem(draft, plan, { chart, settlementDay, period: filing.periodKey, closed }) ===
          null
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

/** Why a settlement draft doesn't settle what its filed return needs, or null when it does. */
export type SettlementDraftProblem = 'outdated' | 'codes' | 'amounts' | 'day';

/**
 * Whether a settlement draft still settles what its filed return needs (`plan`, on `settlementDay`). One Whombat drafted
 * and nobody changed must be exactly the plan. One the owner (or the assistant) edited keeps to the settlement's own
 * rules: every line coded `none`, so no return counts it again; on the VAT accounts and on `vat_settlement`, per account,
 * the plan's amounts; dated in the period or after it, in an open month. Its rounding and difference lines are theirs
 * (the difference moved to the account the accountant named, say).
 */
export function settlementDraftProblem(
  draft: { entryDate: string; lines: readonly ProposalLine[]; edited: boolean },
  plan: VatSettlementPlan,
  ctx: {
    chart: readonly FilingAccount[];
    settlementDay: string;
    period: string;
    closed: ReadonlySet<string>;
  },
): SettlementDraftProblem | null {
  if (plan.kind !== 'lines') return 'outdated';
  if (!draft.edited)
    return sameSettlement(draft, { entryDate: ctx.settlementDay, lines: plan.lines }) ? null : 'outdated';
  if (draft.lines.some((l) => l.vatCode !== 'none')) return 'codes';
  const kept = new Set(
    ctx.chart
      .filter((a) => a.role === 'vat_settlement' || (a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)))
      .map((a) => a.code),
  );
  const net = (lines: readonly { accountCode: string; debit: number; credit: number }[]) => {
    const out = new Map<string, number>();
    for (const l of lines)
      if (kept.has(l.accountCode)) out.set(l.accountCode, (out.get(l.accountCode) ?? 0) + l.debit - l.credit);
    return out;
  };
  const want = net(plan.lines);
  const got = net(draft.lines);
  for (const code of new Set([...want.keys(), ...got.keys()]))
    if ((want.get(code) ?? 0) !== (got.get(code) ?? 0)) return 'amounts';
  if (draft.entryDate < periodRange(ctx.period).from || ctx.closed.has(monthOf(draft.entryDate)))
    return 'day';
  return null;
}

/** What approving a settlement draft that breaks the settlement's own rules says, by what it breaks. */
const BROKEN: Record<Exclude<SettlementDraftProblem, 'outdated'>, string> = {
  codes:
    'Every line of a VAT settlement stays coded ‘none’, so no VAT return counts it again. Put the code back, or reject the settlement.',
  amounts:
    'A VAT settlement moves the VAT accounts and the VAT settlement account by what the filed return needs. Put those amounts back, or reject the settlement.',
  day: 'A VAT settlement is dated in its VAT period or after it, in a month that is still open. Pick another day.',
};

/**
 * Whether a VAT settlement draft still fits the books, read under the write lock as it is approved (see
 * `settlementDraftProblem`). When the books changed since it was drafted, the change drafted it again and approving
 * this one is refused with the new draft named; an edit that breaks the settlement's rules is refused with words that
 * say which.
 */
export async function checkVatSettlementFits(
  db: Reader,
  row: Pick<ProposalRow, 'id' | 'adminId' | 'kind' | 'entryDate' | 'lines' | 'edited'>,
): Promise<void> {
  if (row.kind !== 'memorial') return;
  const [filing] = await db
    .select()
    .from(financeVatFilings)
    .where(eq(financeVatFilings.settlementProposalId, row.id));
  if (!filing) return;
  if (filing.withdrawnAt !== null)
    throw financeError(
      'draft_outdated',
      'This VAT return isn’t marked filed any more, so its settlement isn’t needed.',
      { reason: 'vat_filing_undone' },
    );
  const [admin] = await db
    .select({ id: financeAdministrations.id, vatPeriod: financeAdministrations.vatPeriod })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, row.adminId));
  if (!admin) throw financeError('draft_outdated', 'This VAT settlement’s business is gone.');
  const [chart, closed, cadenceOn] = await Promise.all([
    filingChart(db, admin.id),
    closedMonths(db, admin.id),
    vatCadence(db, admin),
  ]);
  const { plan, settlementDay } = await filedSettlementPlan(db, admin.id, filing, chart, cadenceOn, closed);
  if (plan.kind === 'missing')
    throw financeError('not_ready', 'The settlement needs an account for this role first.', {
      role: plan.role,
    });
  const problem = settlementDraftProblem(row, plan, {
    chart,
    settlementDay,
    period: filing.periodKey,
    closed,
  });
  if (problem === null) return;
  if (problem === 'outdated')
    throw financeError(
      'draft_outdated',
      // The filing still points at this draft, so no newer one waits: say how to get one.
      plan.kind === 'nothing'
        ? 'The return is settled in the books already, so this VAT settlement isn’t needed.'
        : 'The books changed since this VAT settlement was drafted, so it no longer settles what the return needs. Reject it, then mark the return not filed and filed again to draft a new one.',
      { reason: 'vat_settlement_changed' },
    );
  throw financeError('not_ready', BROKEN[problem], { reason: `vat_settlement_${problem}` });
}
