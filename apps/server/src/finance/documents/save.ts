/**
 * Writing a dossier after a change, the one way every documents command does it: plan it (`planDossier`), write the
 * row in one statement, bring its questions in line, sign one event with ids, statuses and counts, tell the owner's
 * apps (Finance, and the Inbox when a question came or went), and hand a dossier that is ready to booking.
 *
 * Every save lets Finance settle copies (`copies.ts`): an invoice that takes its mail's payment receipt's place makes
 * that receipt its copy first, in the same transaction, so the one-live-invoice index never sees both live (and one
 * that keeps waiting for a business takes the receipt along to wait with it); documents from its mail that wait for a
 * business become its copies after it is written (or, when it is the receipt, the waiting invoice takes its place and
 * business); and when a dossier changes what twins compare, or stops being live, Finance's own copies of it are planned
 * again after it.
 */
import { type DossierStatus, newId } from '@whombat/core';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAiReads, financeDossiers, financeProposals } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import {
  dossierNeedsAutoAiRead,
  endAiReads,
  handWaitingReadsTo,
  readStillWanted,
  SKIP_STATUSES,
} from '../ai-reading/consent';
import { dayIn } from '../dates';
import { emitFinanceHook } from '../hooks';
import { publishFinanceChanged } from '../module';
import { copyState, type Placement, placementOf, recordOwnCopy } from './copies';
import {
  copyPlanChanges,
  linkWaitingCreditNotes,
  type PlanOptions,
  planDossier,
  relatedThatFits,
  unlinkElsewhere,
} from './plan';
import { type QuestionChanges, type Settled, syncQuestions } from './questions';
import { withSupplierHint } from './supplier-hint';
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
  /**
   * Runs once the row is written, before anything else is planned from it: a new dossier's documents are attached here,
   * so the copies settled after it read its mail and text.
   */
  afterWrite?: (row: DossierRow) => Promise<void>;
  /**
   * Whether a purchase without a supplier's name gets the one a sure hint gives (`supplier-hint.ts`; default yes). A
   * person's or the assistant's own change of the supplier's block says no: what they left is theirs.
   */
  fillSupplier?: boolean;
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
    beforeStartAt: null,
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
  const related = moved ? { ...kept, relatedDossierId: await relatedThatFits(tx, kept) } : kept;
  // Who it is from, when its text doesn't say but its payment or its mail does: named before it is planned, so its
  // supplier, twins and copies are planned with the name.
  const next =
    options.fillSupplier === false
      ? related
      : await withSupplierHint(tx, ctx, related, options.plan.documentIds ?? []);
  const [before] = options.create
    ? []
    : await tx.select().from(financeDossiers).where(eq(financeDossiers.id, next.id));
  const plan = await planDossier(tx, next, { settlesCopies: true, ...options.plan });
  // A copy Finance settled follows its original's business; an invoice that waited takes its receipt's.
  const placed: DossierRow = plan.place
    ? { ...next, adminId: plan.place.adminId, routing: plan.place.routing }
    : next;
  if (plan.place) placed.relatedDossierId = await relatedThatFits(tx, placed);
  // The payment receipt this invoice takes the place of becomes its copy before the invoice is written live.
  if (plan.displaces) await giveWay(tx, ctx, plan.displaces, placed, options.ownerId);
  const values: DossierRow = {
    ...placed,
    checks: plan.checks,
    status: plan.status,
    duplicateOf: plan.duplicateOf,
    updatedAt: ctx.now,
  };
  // An AI read going on stops when the dossier is made private, put aside or finished, moves to another business or
  // out of the one it was in, or its receipt is typed: the owner agreed to send it for the business it was in, while it
  // needed reading. A document that waited for its business and goes to one that agreed to its read keeps it: that
  // business consented already. A read Finance asked for by itself stops too once the document no longer waits for it
  // (the owner filled it in, or a UBL file completed it): the owner's own ask goes on.
  if (!options.create && values.aiRead?.status === 'reading') {
    const stopAll =
      values.privateAt !== null ||
      SKIP_STATUSES.has(values.status as DossierStatus) ||
      values.receipt !== null ||
      (values.adminId === null && before !== undefined && before.adminId !== null);
    if (!stopAll && values.adminId && before?.adminId === null)
      await handWaitingReadsTo(tx, ctx.burrow.id, values.id, values.adminId);
    const going = await tx
      .select()
      .from(financeAiReads)
      .where(
        and(
          eq(financeAiReads.burrowId, ctx.burrow.id),
          eq(financeAiReads.dossierId, values.id),
          eq(financeAiReads.state, 'reading'),
        ),
      );
    const ends = going
      .filter(
        (read) =>
          stopAll ||
          (values.adminId !== null && read.adminId !== values.adminId) ||
          !readStillWanted(read, values),
      )
      .map((read) => ({ read, problem: 'stopped' as const }));
    const stopped = await endAiReads(tx, ctx, ends, { dossiers: false });
    // A receipt the owner typed meanwhile needs no word of it: what they typed is what counts.
    if (stopped.length > 0)
      values.aiRead = {
        ...values.aiRead,
        status: 'failed',
        problem: values.receipt ? null : 'stopped',
        finishedAt: ctx.now.toISOString(),
      };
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
          beforeStartAt: values.beforeStartAt,
          receipt: values.receipt,
          aiRead: values.aiRead,
          updatedAt: values.updatedAt,
        })
        .where(eq(financeDossiers.id, next.id))
        .returning();
  if (!row) throw new Error('finance dossier not saved');
  if (options.afterWrite) await options.afterWrite(row);
  if (moved || plan.place) await unlinkElsewhere(tx, ctx, row);
  // Finance's own decision closes the copy question first, so the change's own answer never reads as a person's.
  const ownClosed = plan.copiedBecause ? await recordOwnCopy(tx, ctx, row, plan.copiedBecause) : [];
  const synced = await syncQuestions(tx, ctx, row, plan.wanted, options.settled);
  const questions: QuestionChanges = { asked: synced.asked, closed: [...ownClosed, ...synced.closed] };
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
  const earlier = new Set(
    [options.from, next.adminId].filter((id) => id !== undefined && id !== row.adminId),
  );
  for (const adminId of earlier)
    publishFinanceChanged(ctx, options.ownerId, adminId as string | null, ['dossiers', 'questions']);
  if (questions.asked > 0 || questions.closed.length > 0)
    publishHomeChanged(ctx, [options.ownerId], ['needsYou']);
  if (row.status === 'ready')
    emitFinanceHook(ctx, 'dossiersReady', { burrowId: ctx.burrow.id, dossierIds: [row.id] });
  // Credit notes that pointed to the receipt it took the place of point to it, now that it is written.
  if (plan.displaces) await relinkCreditNotes(tx, ctx, plan.displaces.id, row.id, options.ownerId);
  // Documents from its mail that wait for a business become its copies; a waiting invoice takes its receipt's place.
  for (const waiting of plan.gathers) await becomeCopy(tx, ctx, waiting, row, options.ownerId);
  if (plan.lifts) await liftInvoice(tx, ctx, plan.lifts, row, options.ownerId);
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

/** How Finance plans its own document again: as any save does, by itself, nothing a person said. */
export const planAgain = (ctx: Pick<ApplyContext, 'now' | 'burrow'>): PlanOptions => ({
  today: dayIn(ctx.now, ctx.burrow.timeZone),
  promote: true,
  duplicates: 'keep',
  settlesCopies: true,
});

/**
 * Plans one of Finance's own copies again, and saves it only when that changes something (it stops being a copy, points
 * to another, moves, takes its receipt's place, or its question opens or settles). A person's copy stays as they left
 * it. True when it was saved.
 */
export async function planCopyAgain(
  tx: Tx,
  ctx: ApplyContext,
  row: DossierRow,
  ownerId: string,
): Promise<boolean> {
  if (row.status !== 'duplicate' || !row.duplicateOf) return false;
  if ((await copyState(tx, row.id)).person) return false;
  const plan = planAgain(ctx);
  if (!(await copyPlanChanges(tx, row, plan))) return false;
  const saved = await saveDossier(
    tx,
    ctx,
    { ...row, version: row.version + 1 },
    { ownerId, plan, settled: { by: null }, from: row.adminId },
  );
  if (saved.row.status !== 'duplicate') await wentLive(tx, ctx, saved.row, row.adminId);
  return true;
}

/**
 * An invoice that went live from being a copy (Finance's own planning, or the owner's *No, keep both* or *Reopen*) gets
 * what one that arrives gets: credit notes that wait for its number are linked to it, and it is read with AI where it
 * needs that. One that moved to another business on the way is signed as routed, as any routing is.
 */
export async function wentLive(
  tx: Tx,
  ctx: ApplyContext,
  row: DossierRow,
  from: string | null,
): Promise<void> {
  if (row.adminId !== from && row.adminId) await routed(ctx, row);
  await linkWaitingCreditNotes(tx, ctx, row);
  if (dossierNeedsAutoAiRead(row))
    emitFinanceHook(ctx, 'dossierNeedsAiRead', { burrowId: ctx.burrow.id, dossierId: row.id });
}

/** Signs that a dossier's administration changed (ids and the rule only). */
export async function routed(ctx: ApplyContext, row: DossierRow): Promise<void> {
  await ctx.emit({
    type: 'finance.dossier_routed',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      dossierId: row.id,
      administrationId: row.adminId,
      rule: row.routing?.rule ?? null,
      version: row.version,
    },
  });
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
 * A live payment receipt gives way to the invoice from its mail (`invoice`, about to be written, in the business it
 * will be in, or waiting for one): it becomes the invoice's copy, there with it. Its copies are planned again, and its
 * credit notes linked to the invoice, once the invoice is written, so none of them takes the place first or points to
 * an invoice not there yet.
 */
async function giveWay(
  tx: Tx,
  ctx: ApplyContext,
  receipt: DossierRow,
  invoice: Pick<DossierRow, 'id' | 'adminId' | 'routing'>,
  ownerId: string,
): Promise<void> {
  await becomeCopy(tx, ctx, receipt, invoice, ownerId, { cascade: false, relink: false });
}

/**
 * Finance makes a live dossier a copy of `of` by itself (the same mail): booking's own draft of it goes (booking drafts
 * the invoice), and it moves into `of`'s business when it is elsewhere.
 */
async function becomeCopy(
  tx: Tx,
  ctx: ApplyContext,
  copy: DossierRow,
  of: Pick<DossierRow, 'id' | 'adminId' | 'routing'>,
  ownerId: string,
  options: { cascade?: boolean; relink?: boolean } = {},
): Promise<void> {
  const [row] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, copy.id)).for('update');
  if (!row || !isLive(row.status) || row.status === 'booked') return;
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
  const place: Placement | null = placementOf(row, of);
  await saveDossier(
    tx,
    ctx,
    { ...row, status: 'duplicate', duplicateOf: of.id, version: row.version + 1 },
    {
      ownerId,
      plan: { ...planAgain(ctx), copyOf: { of: of.id, because: 'same_mail', place } },
      settled: { by: null },
      from: row.adminId,
      ...(options.cascade === false ? { cascade: false } : {}),
    },
  );
  if (options.relink !== false) await relinkCreditNotes(tx, ctx, row.id, of.id, ownerId);
}

/**
 * The waiting invoice from a receipt's mail takes the receipt's place and business, the receipt just written as its
 * copy: it is planned as any dossier placed by itself, so booking drafts it once it is ready.
 */
async function liftInvoice(
  tx: Tx,
  ctx: ApplyContext,
  invoice: DossierRow,
  receipt: DossierRow,
  ownerId: string,
): Promise<void> {
  const [row] = await tx
    .select()
    .from(financeDossiers)
    .where(eq(financeDossiers.id, invoice.id))
    .for('update');
  if (!row || !isLive(row.status) || row.adminId !== null || !receipt.adminId) return;
  const saved = await saveDossier(
    tx,
    ctx,
    { ...row, adminId: receipt.adminId, routing: receipt.routing, version: row.version + 1 },
    { ownerId, plan: planAgain(ctx), settled: { by: null }, from: row.adminId },
  );
  await relinkCreditNotes(tx, ctx, receipt.id, row.id, ownerId);
  if (saved.row.status !== 'duplicate') await wentLive(tx, ctx, saved.row, row.adminId);
}

/**
 * Credit notes, not booked, that point to a dossier that became a copy point to the invoice kept instead, and are
 * planned again with that link, so whether their link needs a word is asked again. One under booking (a draft, or set
 * aside) keeps its state: only its link moves, and the owner's apps hear of it.
 */
async function relinkCreditNotes(
  tx: Tx,
  ctx: ApplyContext,
  fromId: string,
  toId: string,
  ownerId: string,
): Promise<void> {
  const notes = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, ctx.burrow.id),
        eq(financeDossiers.relatedDossierId, fromId),
        ne(financeDossiers.status, 'booked'),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .for('update');
  for (const note of notes) {
    const next: DossierRow = { ...note, relatedDossierId: toId, version: note.version + 1 };
    if (note.status !== 'proposed' && isLive(note.status)) {
      await saveDossier(tx, ctx, next, {
        ownerId,
        plan: planAgain(ctx),
        settled: { by: null },
        from: note.adminId,
        cascade: false,
      });
      continue;
    }
    await tx
      .update(financeDossiers)
      .set({ relatedDossierId: toId, version: next.version, updatedAt: ctx.now })
      .where(eq(financeDossiers.id, note.id));
    publishFinanceChanged(ctx, ownerId, note.adminId, ['dossiers']);
  }
}
