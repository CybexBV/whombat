/**
 * Writing a dossier after a change, the one way every documents command does it: plan it (`planDossier`), write the
 * row in one statement, bring its questions in line, sign one event with ids, statuses and counts, tell the owner's
 * apps (Finance, and the Inbox when a question came or went), and hand a dossier that is ready to booking.
 *
 * Every save lets Finance settle copies (`copies.ts`): an invoice that takes its mail's payment receipt's place makes
 * that receipt its copy first, in the same transaction, so the one-live-invoice index never sees both live; and when a
 * dossier changes what twins compare, or stops being live, Finance's own copies of it are planned again after it.
 */
import { type DossierStatus, newId } from '@whombat/core';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDossiers, financeProposals } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { dossierNeedsAutoAiRead, SKIP_STATUSES, stopAiReads } from '../ai-reading/consent';
import { dayIn } from '../dates';
import { emitFinanceHook } from '../hooks';
import { publishFinanceChanged } from '../module';
import { copyDecidedBy, recordOwnCopy } from './copies';
import { copyPlanChanges, type PlanOptions, planDossier, relatedThatFits, unlinkElsewhere } from './plan';
import { type QuestionChanges, type Settled, syncQuestions } from './questions';
import { currencyOfFields, grossOfFields, NOT_LIVE_DOSSIER_STATUSES } from './twins';
import type { DossierRow } from './views';

export interface SaveOptions {
  ownerId: string;
  plan: PlanOptions;
  /** How questions that are no longer needed close. */
  settled: Settled;
  /** Insert rather than update. */
  create?: boolean;
  /** The administration it was in before this change, so its screens read again too. */
  from?: string | null;
  /** Whether Finance's own copies of it are planned again when it changes what twins compare (default yes). */
  cascade?: boolean;
}

export interface Saved {
  row: DossierRow;
  questions: QuestionChanges;
}

/** A new dossier's row before it is planned: nothing known yet. */
export function newDossierRow(
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  values: Pick<DossierRow, 'kind' | 'fields'> & Partial<DossierRow>,
): DossierRow {
  return {
    id: newId('financeDossier'),
    burrowId: ctx.burrow.id,
    adminId: null,
    status: 'new' satisfies DossierStatus,
    version: 1,
    evidence: {},
    checks: [],
    counterpartyId: null,
    invoiceNumberNorm: null,
    routing: null,
    relatedDossierId: null,
    duplicateOf: null,
    extractorVersion: null,
    problem: null,
    setAsideAt: null,
    privateAt: null,
    arrivedOn: null,
    receipt: null,
    aiRead: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    ...values,
  };
}

export async function saveDossier(
  tx: Tx,
  ctx: ApplyContext,
  wanted: DossierRow,
  options: SaveOptions,
): Promise<Saved> {
  // A dossier that moves to another business keeps its link to the invoice it corrects only while that invoice is in
  // the same one; credit notes in another business stop pointing to it.
  const moved = !options.create && options.from !== undefined && wanted.adminId !== options.from;
  // What AI read for the receipt form goes once the document isn't a receipt any more: nothing would show it.
  const kept =
    wanted.kind !== 'receipt' && wanted.aiRead?.receipt
      ? { ...wanted, aiRead: { ...wanted.aiRead, receipt: null } }
      : wanted;
  const next = moved ? { ...kept, relatedDossierId: await relatedThatFits(tx, kept) } : kept;
  const [before] = options.create
    ? []
    : await tx.select().from(financeDossiers).where(eq(financeDossiers.id, next.id));
  const plan = await planDossier(tx, next, { settlesCopies: true, ...options.plan });
  // The payment receipt this invoice takes the place of becomes its copy before the invoice is written live.
  if (plan.displaces) await giveWay(tx, ctx, plan.displaces, next.id, options.ownerId);
  const values: DossierRow = {
    ...next,
    checks: plan.checks,
    status: plan.status,
    duplicateOf: plan.duplicateOf,
    updatedAt: ctx.now,
  };
  // An AI read going on stops when the dossier is made private, put aside or finished, moves to another business, or
  // its receipt is typed: the owner agreed to send it for the business it was in, while it needed reading.
  if (!options.create && values.aiRead?.status === 'reading') {
    const stopAll =
      values.privateAt !== null ||
      SKIP_STATUSES.has(values.status as DossierStatus) ||
      values.receipt !== null;
    if (stopAll || values.adminId) {
      const stopped = await stopAiReads(
        tx,
        ctx,
        { dossierId: values.id, ...(stopAll || !values.adminId ? {} : { notAdminId: values.adminId }) },
        'stopped',
        { dossiers: false },
      );
      // A receipt the owner typed meanwhile needs no word of it: what they typed is what counts.
      if (stopped.length > 0)
        values.aiRead = {
          ...values.aiRead,
          status: 'failed',
          problem: values.receipt ? null : 'stopped',
          finishedAt: ctx.now.toISOString(),
        };
    }
  }
  // A read waiting for the update that the dossier no longer needs (the owner typed or filled it in, or finished it)
  // never starts: its notice goes rather than promise a reading.
  if (
    values.aiRead?.status === 'failed' &&
    values.aiRead.problem === 'not_yet' &&
    !dossierNeedsAutoAiRead(values)
  )
    values.aiRead = { ...values.aiRead, problem: null };
  const [row] = options.create
    ? await tx.insert(financeDossiers).values(values).returning()
    : await tx
        .update(financeDossiers)
        .set({
          adminId: values.adminId,
          kind: values.kind,
          status: values.status,
          version: values.version,
          fields: values.fields,
          evidence: values.evidence,
          checks: values.checks,
          counterpartyId: values.counterpartyId,
          invoiceNumberNorm: values.invoiceNumberNorm,
          routing: values.routing,
          relatedDossierId: values.relatedDossierId,
          duplicateOf: values.duplicateOf,
          extractorVersion: values.extractorVersion,
          problem: values.problem,
          setAsideAt: values.setAsideAt,
          privateAt: values.privateAt,
          receipt: values.receipt,
          aiRead: values.aiRead,
          updatedAt: values.updatedAt,
        })
        .where(eq(financeDossiers.id, next.id))
        .returning();
  if (!row) throw new Error('finance dossier not saved');
  if (moved) await unlinkElsewhere(tx, ctx, row);
  // Finance's own decision closes the copy question first, so the change's own answer never reads as a person's.
  if (plan.copiedBecause) await recordOwnCopy(tx, ctx, row, plan.copiedBecause);
  const questions = await syncQuestions(tx, ctx, row, plan.wanted, options.settled);
  await ctx.emit({
    type: 'finance.dossier_changed',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      dossierId: row.id,
      administrationId: row.adminId,
      version: row.version,
      status: row.status,
      created: options.create === true,
      questionsAsked: questions.asked,
      questionsClosed: questions.closed.length,
    },
  });
  publishFinanceChanged(ctx, options.ownerId, row.adminId, ['dossiers', 'questions', 'documents']);
  if (options.from !== undefined && options.from !== row.adminId)
    publishFinanceChanged(ctx, options.ownerId, options.from, ['dossiers', 'questions']);
  if (questions.asked > 0 || questions.closed.length > 0)
    publishHomeChanged(ctx, [options.ownerId], ['needsYou']);
  if (row.status === 'ready')
    emitFinanceHook(ctx, 'dossiersReady', { burrowId: ctx.burrow.id, dossierIds: [row.id] });
  if (options.cascade !== false) {
    const originals = [
      ...(before && changesTwins(before, row) ? [row.id] : []),
      ...(plan.displaces ? [plan.displaces.id] : []),
    ];
    for (const id of originals) await planCopiesOf(tx, ctx, id, options.ownerId);
  }
  return { row, questions };
}

const isLive = (status: string) => !NOT_LIVE_DOSSIER_STATUSES.includes(status as DossierStatus);

/** Whether a change touched what twins compare (number, kind, party, business, money, day), or ended it being live. */
export function changesTwins(before: DossierRow, after: DossierRow): boolean {
  return (
    (isLive(before.status) && !isLive(after.status)) ||
    before.invoiceNumberNorm !== after.invoiceNumberNorm ||
    before.kind !== after.kind ||
    before.counterpartyId !== after.counterpartyId ||
    before.adminId !== after.adminId ||
    currencyOfFields(before.fields) !== currencyOfFields(after.fields) ||
    grossOfFields(before.fields) !== grossOfFields(after.fields) ||
    (before.fields.issueDate ?? null) !== (after.fields.issueDate ?? null)
  );
}

/** How Finance plans its own copy again: as any save does, by itself, nothing a person said. */
const planAgain = (ctx: Pick<ApplyContext, 'now' | 'burrow'>): PlanOptions => ({
  today: dayIn(ctx.now, ctx.burrow.timeZone),
  promote: true,
  duplicates: 'keep',
  settlesCopies: true,
});

/**
 * Plans one of Finance's own copies again from today's facts, and saves it only when that changes something (it
 * stops being a copy, points to another, takes its receipt's place, or its question opens or settles). A person's
 * copy stays as they left it. True when it was saved.
 */
export async function planCopyAgain(
  tx: Tx,
  ctx: ApplyContext,
  row: DossierRow,
  ownerId: string,
): Promise<boolean> {
  if (row.status !== 'duplicate' || !row.duplicateOf) return false;
  if ((await copyDecidedBy(tx, row.id)) !== 'finance') return false;
  const plan = planAgain(ctx);
  if (!(await copyPlanChanges(tx, row, plan))) return false;
  await saveDossier(tx, ctx, { ...row, version: row.version + 1 }, { ownerId, plan, settled: { by: null } });
  return true;
}

/** Finance's own copies of `originalId` planned again: it changed what twins compare, or stopped being live. */
async function planCopiesOf(tx: Tx, ctx: ApplyContext, originalId: string, ownerId: string): Promise<void> {
  const copies = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, ctx.burrow.id),
        eq(financeDossiers.duplicateOf, originalId),
        eq(financeDossiers.status, 'duplicate'),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .for('update');
  for (const copy of copies) {
    // An earlier one's change may have changed this one already: plan it as it is now.
    const [now] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, copy.id));
    if (now) await planCopyAgain(tx, ctx, now, ownerId);
  }
}

/**
 * A live payment receipt gives way to the invoice from its mail: booking's own draft of it goes (booking drafts the
 * invoice), and it becomes the invoice's copy, settled by Finance. Its copies are planned again once the invoice is
 * written, so none of them takes the place first.
 */
async function giveWay(
  tx: Tx,
  ctx: ApplyContext,
  receipt: DossierRow,
  invoiceId: string,
  ownerId: string,
): Promise<void> {
  const [row] = await tx
    .select()
    .from(financeDossiers)
    .where(eq(financeDossiers.id, receipt.id))
    .for('update');
  if (!row) return;
  const drafts = await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
    .where(
      and(
        eq(financeProposals.dossierId, row.id),
        eq(financeProposals.status, 'draft'),
        eq(financeProposals.madeBy, 'rule'),
      ),
    )
    .returning({ id: financeProposals.id });
  if (drafts.length > 0) publishFinanceChanged(ctx, ownerId, row.adminId, ['proposals', 'bank']);
  await saveDossier(
    tx,
    ctx,
    { ...row, status: 'duplicate', duplicateOf: invoiceId, version: row.version + 1 },
    {
      ownerId,
      plan: { ...planAgain(ctx), copyOf: { of: invoiceId, because: 'same_mail' } },
      settled: { by: null },
      cascade: false,
    },
  );
}
