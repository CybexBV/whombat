/**
 * The owner's acts on a VAT return (docs/architecture/finance.md, “VAT return: filed, settled, paid”): marking it
 * *Filed* (freezing its figures and the journal's cut-off, and drafting the settlement for approval), taking that back,
 * and entering a provisional assessment for *Set aside*. Whombat files nothing and posts nothing here: the settlement is
 * a draft the owner approves like any other. Owner only.
 */
import {
  FinanceTaxAssessmentSetBody,
  FinanceVatFileBody,
  type FinanceVatFileResult,
  FinanceVatFilingUndoBody,
  newId,
  type ProposalLine,
  type VatFilingUnavailable,
} from '@whombat/core';
import { periodRange, type VatSettlementLine } from '@whombat/core/finance';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeProposals,
  financeTaxAssessments,
  financeVatFilings,
} from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { storeDraftProposal } from '../booking/drafts';
import { dayIn } from '../dates';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { lastEntryNumber, liveFilings } from './facts';
import { assessmentKindOf, taxAssessmentsOf } from './set-aside';
import { filingBlocks, filingFacts, filingUnavailable, settlementPlanOf } from './view';

async function administration(tx: Tx, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

const UNAVAILABLE: Record<VatFilingUnavailable, string> = {
  cash_scheme: 'Under the cash scheme Whombat can’t settle a return from the books.',
  not_eur: 'The VAT return is in euros; these books are kept in another currency.',
  unity: 'A fiscal unity files one return for all its members.',
  no_regular_return: 'This business files no regular VAT return for that period.',
  not_vat_period: 'That isn’t one of this business’s VAT periods.',
  before_start: 'That period ends before the books start.',
  not_ended: 'That period hasn’t ended yet.',
};

/** A settlement line as a draft's line: coded `none`, so no return counts it again. */
function draftLine(line: VatSettlementLine, description: string): ProposalLine {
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

export const financeVatFile = financeCommand({
  name: 'finance_vat_file',
  schema: FinanceVatFileBody,
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceVatFileResult> {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    const unavailable = filingUnavailable(admin, input.period, today, await loadAdminVatSchemes(tx, admin));
    if (unavailable === 'not_eur') throw financeError('vat_not_eur', UNAVAILABLE.not_eur);
    if (unavailable) throw financeError('not_ready', UNAVAILABLE[unavailable], { reason: unavailable });
    const { to } = periodRange(input.period);
    if (input.filedOn <= to || input.filedOn > today)
      throw badRequest('Pick the day it was filed: after the period ended, and not later than today.');
    if ((await liveFilings(tx, admin.id)).has(input.period))
      throw financeError('not_ready', 'This return is marked filed already.', { reason: 'filed' });
    // Read again inside the lock: the owner files the figures they saw, or nothing.
    const facts = await filingFacts(tx, admin, input.period);
    if (facts.figuresKey !== input.figuresKey) throw staleError({ figuresKey: facts.figuresKey });
    const plan = input.fiveG === null ? ({ kind: 'nothing' } as const) : settlementPlanOf(facts, input.fiveG);
    const blocks = (await filingBlocks(tx, admin, input.period, facts, plan)).filter(
      (b) => b.kind !== 'role',
    );
    if (blocks.length > 0)
      throw financeError('not_ready', 'The return isn’t complete yet.', { blocks: blocks.length });
    if (plan.kind === 'missing')
      throw financeError('not_ready', 'The settlement needs an account for this role first.', {
        role: plan.role,
      });
    let settlementProposalId: string | null = null;
    if (plan.kind === 'lines') {
      const description = `VAT return · ${input.period}`;
      const draft = await storeDraftProposal(
        tx,
        {
          burrowId: ctx.burrow.id,
          adminId: admin.id,
          kind: 'memorial',
          entryDate: facts.settlementDay,
          description,
          lines: plan.lines.map((l) => draftLine(l, description)),
          madeBy: 'rule',
          origin: null,
          linesBy: 'rule',
        },
        ctx.now,
      );
      settlementProposalId = draft.id;
    }
    const id = newId('financeVatFiling');
    await tx.insert(financeVatFilings).values({
      id,
      burrowId: ctx.burrow.id,
      adminId: admin.id,
      periodKey: input.period,
      filedOn: input.filedOn,
      filedBy: input.filedBy,
      fiveG: input.fiveG,
      computedFiveG: facts.fiveGWhole === null ? null : facts.fiveGWhole * 100,
      computedFiveGCents: facts.fiveGCents,
      rubrics: facts.rubrics,
      manual: input.manual,
      cutoffEntryNumber: await lastEntryNumber(tx, admin.id),
      settlementProposalId,
      createdAt: ctx.now,
      createdBy: ctx.actor.id,
    });
    await ctx.emit({
      type: 'finance.vat_filed',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, filingId: id, settlementProposalId },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['reports', 'proposals']);
    return { settlementProposalId };
  },
});

export const financeVatFilingUndo = financeCommand({
  name: 'finance_vat_filing_undo',
  schema: FinanceVatFilingUndoBody,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    const [row] = await tx
      .select()
      .from(financeVatFilings)
      .where(
        and(
          eq(financeVatFilings.adminId, admin.id),
          eq(financeVatFilings.periodKey, input.period),
          isNull(financeVatFilings.withdrawnAt),
        ),
      )
      .for('update');
    if (!row) throw notFound('Filing');
    await tx.update(financeVatFilings).set({ withdrawnAt: ctx.now }).where(eq(financeVatFilings.id, row.id));
    // A settlement still in draft goes with it; one already posted stays in the books, and filing again reads it.
    if (row.settlementProposalId)
      await tx
        .update(financeProposals)
        .set({ status: 'superseded', updatedAt: ctx.now })
        .where(
          and(eq(financeProposals.id, row.settlementProposalId), inArray(financeProposals.status, ['draft'])),
        );
    await ctx.emit({
      type: 'finance.vat_filing_undone',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, filingId: row.id },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['reports', 'proposals']);
    return { ok: true as const };
  },
});

export const financeTaxAssessmentSet = financeCommand({
  name: 'finance_tax_assessment_set',
  schema: FinanceTaxAssessmentSetBody,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    if (assessmentKindOf(admin) !== input.kind)
      throw badRequest('This business can’t enter that kind of assessment.');
    if (input.to < input.from) throw badRequest('The year ends before it starts.');
    if (input.paid !== undefined && input.kind !== 'income_tax')
      throw badRequest('What was paid on corporate tax comes from the books.');
    const where = and(
      eq(financeTaxAssessments.adminId, admin.id),
      eq(financeTaxAssessments.kind, input.kind),
      eq(financeTaxAssessments.periodFrom, input.from),
    );
    if (input.amount === null) await tx.delete(financeTaxAssessments).where(where);
    else
      await tx
        .insert(financeTaxAssessments)
        .values({
          id: newId('financeTaxAssessment'),
          burrowId: ctx.burrow.id,
          adminId: admin.id,
          kind: input.kind,
          periodFrom: input.from,
          periodTo: input.to,
          amount: input.amount,
          paid: input.kind === 'income_tax' ? (input.paid ?? 0) : null,
          updatedAt: ctx.now,
          updatedBy: ctx.actor.id,
        })
        .onConflictDoUpdate({
          target: [
            financeTaxAssessments.adminId,
            financeTaxAssessments.kind,
            financeTaxAssessments.periodFrom,
          ],
          set: {
            periodTo: input.to,
            amount: input.amount,
            ...(input.kind === 'income_tax' && input.paid !== undefined ? { paid: input.paid } : {}),
            updatedAt: ctx.now,
            updatedBy: ctx.actor.id,
          },
        });
    await ctx.emit({
      type: 'finance.tax_assessment_set',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['reports']);
    return taxAssessmentsOf(tx, admin, dayIn(ctx.now, ctx.burrow.timeZone));
  },
});

export const FINANCE_VAT_FILING_COMMANDS = [financeVatFile, financeVatFilingUndo, financeTaxAssessmentSet];
