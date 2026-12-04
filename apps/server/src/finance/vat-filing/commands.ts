/**
 * The owner's acts on a VAT return (docs/architecture/finance.md, “VAT return: filed, settled, paid”): marking it
 * *Filed* (freezing its figures and the journal's cut-off, and drafting the settlement for approval), taking that back,
 * and entering a provisional assessment for *Set aside*. Whombat files nothing and posts nothing here: the settlement is
 * a draft the owner approves like any other. Owner only.
 */
import {
  FinanceDossierArrivalSetBody,
  FinanceTaxAssessmentSetBody,
  FinanceVatFileBody,
  type FinanceVatFileResult,
  FinanceVatFilingUndoBody,
  newId,
  type VatFilingUnavailable,
} from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDossiers,
  financeProposals,
  financeTaxAssessments,
  financeVatFilings,
} from '../../db/schema/index';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { draftFromDossier } from '../booking/dossiers';
import { ruleDated } from '../booking/drafts';
import { dayIn } from '../dates';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { datingRules, dossierArrivalOf, LATE_DOSSIER_KINDS } from './arrival';
import { lastCoveredDay, statementGaps } from './coverage';
import { filedRubricsNow } from './documents';
import { bankStatementSpans, type FilingRow, lastEntryNumber, liveFilings, settledPeriods } from './facts';
import { lateInvoiceEntryDate } from './late';
import { vatCadence } from './movement';
import { settlementPlanOf } from './plan';
import { draftVatSettlement, storeSettledPeriods } from './refresh';
import { assessmentKindOf, taxAssessmentsOf } from './set-aside';
import { filingCorrection } from './status';
import { filingBlocks, filingFacts, filingUnavailable } from './view';

async function administration(tx: Tx, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

/**
 * The corrections of earlier returns marked filed that the panel tells the owner to put in the next return (up to
 * €1,000) and that no other return marked filed took in yet, in cents: a return marked filed with a 5g takes them in,
 * so *Keep aside* counts each once.
 */
async function correctionsToTakeIn(
  tx: Tx,
  admin: AdministrationRow,
  period: string,
  filings: ReadonlyMap<string, FilingRow>,
  today: string,
  timeZone: string,
): Promise<{ period: string; vat: number }[]> {
  const { from } = periodRange(period);
  const earlier = [...filings.values()].filter(
    (f) => f.changeFoundOn !== null && f.computedFiveGCents !== null && periodRange(f.periodKey).to < from,
  );
  if (earlier.length === 0) return [];
  const dating = { timeZone, rules: await datingRules(tx, admin) };
  const out: { period: string; vat: number }[] = [];
  for (const f of earlier) {
    const now = await filedRubricsNow(tx, admin, dating, f);
    const fiveG = now.find((r) => r.rubric === '5g');
    if (filingCorrection(f, fiveG?.vatWhole ?? null, today)?.rule !== 'next_return') continue;
    let vat = (fiveG?.vat ?? 0) - (f.computedFiveGCents as number);
    for (const other of filings.values())
      for (const c of other.includedCorrections) if (c.period === f.periodKey) vat -= c.vat;
    if (vat !== 0) out.push({ period: f.periodKey, vat });
  }
  return out;
}

const UNAVAILABLE: Record<VatFilingUnavailable, string> = {
  cash_scheme: 'Under the cash scheme Whombat can’t settle a return from the books.',
  not_eur: 'The VAT return is in euros; these books are kept in another currency.',
  unity: 'A fiscal unity files one return for all its members.',
  no_regular_return: 'This business files no regular VAT return for all of that period.',
  not_vat_period: 'That wasn’t one of this business’s VAT periods.',
  before_start: 'That period ends before the books start.',
  not_ended: 'That period hasn’t ended yet.',
  overlaps: 'A return marked filed already holds some of these days.',
  settled_undone:
    'A settlement in the books already covers some of these days for another period. Reverse it first.',
};

export const financeVatFile = financeCommand({
  name: 'finance_vat_file',
  schema: FinanceVatFileBody,
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceVatFileResult> {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    // The settlements by hand this filing counts keep the period they count for now, whatever changes later.
    await storeSettledPeriods(tx, ctx, admin.id);
    const [schemes, filings, cadenceOn, settled] = await Promise.all([
      loadAdminVatSchemes(tx, admin),
      liveFilings(tx, admin.id),
      vatCadence(tx, admin),
      settledPeriods(tx, admin.id),
    ]);
    if (filings.has(input.period))
      throw financeError('not_ready', 'This return is marked filed already.', { reason: 'filed' });
    const unavailable = filingUnavailable(admin, input.period, today, schemes, cadenceOn, filings, settled);
    if (unavailable === 'not_eur') throw financeError('vat_not_eur', UNAVAILABLE.not_eur);
    if (unavailable) throw financeError('not_ready', UNAVAILABLE[unavailable], { reason: unavailable });
    const { from, to } = periodRange(input.period);
    if (input.filedOn <= to || input.filedOn > today)
      throw badRequest('Pick the day it was filed: after the period ended, and not later than today.');
    // Read again inside the lock: the owner files the figures they saw, or nothing.
    const facts = await filingFacts(tx, admin, input.period, cadenceOn);
    if (facts.figuresKey !== input.figuresKey) throw staleError({ figuresKey: facts.figuresKey });
    const plan = input.fiveG === null ? ({ kind: 'nothing' } as const) : settlementPlanOf(facts, input.fiveG);
    const quiet = new Set(input.quietAccounts ?? []);
    const blocks = (
      await filingBlocks(tx, admin, input.period, facts, plan, ctx.burrow.timeZone, quiet)
    ).filter((b) => b.kind !== 'role');
    if (blocks.length > 0)
      throw financeError('not_ready', 'The return isn’t complete yet.', { blocks: blocks.length });
    if (plan.kind === 'missing')
      throw financeError('not_ready', 'The settlement needs an account for this role first.', {
        role: plan.role,
      });
    // The accounts the owner confirmed had no movement, kept with the filing as they stood: the last day a statement
    // covered, or the period's own last day when they start only after it.
    const quietAccounts = (await bankStatementSpans(tx, admin.id)).flatMap((account) =>
      quiet.has(account.id) && statementGaps(account.statements, from, to).some((g) => g.confirmable)
        ? [
            {
              bankAccountId: account.id,
              bankAccountName: account.name.slice(0, 80),
              lastDay: lastCoveredDay(account.statements, to),
            },
          ]
        : [],
    );
    const settlementProposalId =
      plan.kind === 'lines'
        ? (await draftVatSettlement(tx, ctx, admin.id, input.period, facts.settlementDay, plan.lines)).id
        : null;
    const includedCorrections =
      input.fiveG === null
        ? []
        : await correctionsToTakeIn(tx, admin, input.period, filings, today, ctx.burrow.timeZone);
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
      quietAccounts,
      includedCorrections,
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
    // Weighed while the filing still stands, the settlements by hand it counted keep its period once it is withdrawn.
    await storeSettledPeriods(tx, ctx, admin.id);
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

/**
 * The owner says on which day a purchase document arrived (asked on its page when Whombat stored it only after its
 * invoice's period ended). Its input VAT goes in the return of that day's period: a draft the rule made is made again
 * on that day, and a document that waited on the answer is drafted. A booked document keeps its booking: reversing it
 * comes first.
 */
export const financeDossierArrivalSet = financeCommand({
  name: 'finance_dossier_arrival_set',
  schema: FinanceDossierArrivalSetBody,
  async apply(tx, ctx, input, { ownerId }) {
    const [dossier] = await tx
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, input.dossierId), eq(financeDossiers.burrowId, ctx.burrow.id)))
      .for('update');
    if (!dossier) throw notFound('Document');
    const issueDate = dossier.fields.issueDate ?? null;
    if (!dossier.adminId || !LATE_DOSSIER_KINDS.includes(dossier.kind) || issueDate === null)
      throw badRequest('The day it arrived decides nothing for this document.');
    if (dossier.status === 'booked') throw conflict('This document is booked already.');
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    if (input.arrivedOn < issueDate || input.arrivedOn > today)
      throw badRequest('Pick a day from its invoice date up to today.');
    await tx
      .update(financeDossiers)
      .set({
        arrivedOn: input.arrivedOn,
        version: sql`${financeDossiers.version} + 1`,
        updatedAt: ctx.now,
      })
      .where(eq(financeDossiers.id, dossier.id));
    const updated = { ...dossier, arrivedOn: input.arrivedOn, version: dossier.version + 1 };
    // A draft the rule made follows the new day: made again while it is the rule's own, moved to that day when the owner
    // or the assistant changed only its words or lines. One dated by them stays theirs.
    const [live] = await tx
      .select({
        id: financeProposals.id,
        entryDate: financeProposals.entryDate,
        madeBy: financeProposals.madeBy,
        edited: financeProposals.edited,
        ruleDay: financeProposals.ruleDay,
      })
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dossier.id), inArray(financeProposals.status, ['draft'])));
    const redraft =
      (dossier.status === 'ready' && !live) ||
      (dossier.status === 'proposed' && live?.madeBy === 'rule' && !live.edited);
    if (redraft) await draftFromDossier(tx, ctx, updated, 'rule');
    else if (dossier.status === 'proposed' && live && ruleDated(live)) {
      const [admin] = await tx
        .select()
        .from(financeAdministrations)
        .where(eq(financeAdministrations.id, dossier.adminId));
      const day = admin
        ? await lateInvoiceEntryDate(tx, ctx.burrow.timeZone, admin, updated, issueDate)
        : live.entryDate;
      if (day !== live.entryDate)
        await tx
          .update(financeProposals)
          .set({
            entryDate: day,
            ruleDay: day,
            version: sql`${financeProposals.version} + 1`,
            updatedAt: ctx.now,
          })
          .where(eq(financeProposals.id, live.id));
    }
    await ctx.emit({
      type: 'finance.dossier_arrival_set',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: dossier.adminId, dossierId: dossier.id },
    });
    publishFinanceChanged(ctx, ownerId, dossier.adminId, ['dossiers', 'proposals', 'reports']);
    return dossierArrivalOf(tx, updated, ctx.burrow.timeZone);
  },
});

export const FINANCE_VAT_FILING_COMMANDS = [
  financeVatFile,
  financeVatFilingUndo,
  financeTaxAssessmentSet,
  financeDossierArrivalSet,
];
