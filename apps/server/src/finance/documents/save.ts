/**
 * Writing a dossier after a change, the one way every documents command does it: plan it (`planDossier`), write the
 * row in one statement, bring its questions in line, sign one event with ids, statuses and counts, tell the owner's
 * apps (Finance, and the Inbox when a question came or went), and hand a dossier that is ready to booking.
 */
import { type DossierStatus, newId } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { dossierNeedsAutoAiRead, SKIP_STATUSES, stopAiReads } from '../ai-reading/consent';
import { emitFinanceHook } from '../hooks';
import { publishFinanceChanged } from '../module';
import { type PlanOptions, planDossier, relatedThatFits, unlinkElsewhere } from './plan';
import { type QuestionChanges, type Settled, syncQuestions } from './questions';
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
  const plan = await planDossier(tx, next, options.plan);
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
  return { row, questions };
}
