/**
 * Writing one chunk of an import, inside its command (`finance_import_chunk`). Each kind of chunk is safe to meet
 * twice: accounts and counterparties are found before they are made, an opening balance posts only what differs from
 * what is posted, a statement, line or payroll run that is there is skipped, and the accountant's figures are replaced.
 */
import { type FinanceChangeArea, type JsonValue, newId } from '@whombat/core';
import { and, eq, gt, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeEntries,
  financeImports,
  financeOpeningGaps,
  financeOpeningItemDates,
  financePayrollRuns,
  financeReferenceBalances,
  financeReferenceVat,
} from '../../db/schema/index';
import { applyBankChunk } from '../bank/camt';
import { storeDraftProposal } from '../booking/drafts';
import { lockAdministration } from '../commands/settings';
import { findOrCreateCounterparty } from '../counterparties';
import { dayIn } from '../dates';
import { approveAndPost } from '../ledger/approve';
import { financeError } from '../module';
import type { AdministrationRow } from '../views';
import { chartOf } from './chart';
import { balanceLines, itemLines } from './opening';
import { payrollProposal, payrollRunHash } from './payroll';
import { changedRunProblem, saidRuns } from './payroll-said';
import { postedBalances, postedItems } from './posted';
import { PAYROLL_PROVIDER } from './sizes';
import type { ImportRow } from './views';
import { type ChunkWork, type ImportCounts, importNext, OpeningPart } from './work';

const OPENING_PARTS = OpeningPart.options;

export interface ChunkDone {
  counts: Partial<ImportCounts>;
  entryIds: string[];
  /** The parts of Finance the chunk changed, for the owner's apps. */
  areas: FinanceChangeArea[];
  /** The business's version after the chunk, when the chunk itself moved it on (accounts it added). */
  version?: number;
}

export interface ChunkContext {
  imp: ImportRow;
  admin: AdministrationRow;
  chunk: number;
  ownerId: string;
  /** The file's own name: an opening entry's description (words from the document, nothing to translate). */
  documentName: string;
}

export async function applyChunk(
  tx: Tx,
  ctx: ApplyContext,
  work: ChunkWork,
  c: ChunkContext,
): Promise<ChunkDone> {
  switch (work.type) {
    case 'accounts':
      return addAccounts(tx, ctx, work, c);
    case 'counterparties':
      for (const facts of work.facts) await findOrCreateCounterparty(tx, ctx, facts);
      return { counts: {}, entryIds: [], areas: [] };
    case 'opening':
      return postOpening(tx, ctx, work, c);
    case 'reference_balances':
      return storeReferenceBalances(tx, ctx, work, c);
    case 'reference_vat':
      return storeReferenceVat(tx, ctx, work, c);
    case 'bank':
      return { counts: await applyBankChunk(tx, ctx, c.imp, work), entryIds: [], areas: ['bank'] };
    case 'payroll':
      return storePayrollRuns(tx, ctx, work, c);
  }
}

/** The file's accounts the chart lacks; one already there keeps what it is. A chart change: the version goes up. */
async function addAccounts(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'accounts' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
  if (work.accounts.length === 0) return { counts: {}, entryIds: [], areas: [] };
  const admin = await lockAdministration(tx, ctx.burrow.id, c.admin.id);
  const added = await tx
    .insert(financeAccounts)
    .values(
      work.accounts.map((a) => ({
        id: newId('financeAccount'),
        burrowId: ctx.burrow.id,
        adminId: admin.id,
        code: a.code,
        name: a.name,
        type: a.type,
        rgsCode: a.rgsCode,
        defaultVatCode: null,
        role: null,
        activeFrom: null,
        activeUntil: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })),
    )
    .onConflictDoNothing({ target: [financeAccounts.adminId, financeAccounts.code] })
    .returning();
  if (added.length === 0) return { counts: {}, entryIds: [], areas: [] };
  const version = admin.version + 1;
  await tx
    .update(financeAdministrations)
    .set({ version, updatedAt: ctx.now })
    .where(eq(financeAdministrations.id, admin.id));
  const changed: Record<string, { from: JsonValue; to: JsonValue }> = {};
  for (const a of added)
    changed[`accounts.${a.code}`] = {
      from: null,
      to: { code: a.code, name: a.name, type: a.type, rgsCode: a.rgsCode },
    };
  await tx.insert(financeAdminChanges).values({
    id: newId('financeAdminChange'),
    burrowId: ctx.burrow.id,
    adminId: admin.id,
    version,
    effectiveFrom: dayIn(ctx.now, ctx.burrow.timeZone),
    changed,
    at: ctx.now,
    by: ctx.actor.id,
  });
  return {
    counts: { accountsAdded: added.length },
    entryIds: [],
    areas: ['accounts', 'administrations'],
    version,
  };
}

/**
 * A range of an opening balance: what differs from what imports posted that day, as one approved entry. Refused when
 * another import posted an opening for the day since this run started: its earlier ranges were made equal to this
 * file and the rest would be made equal to the other's, a mix of two openings. Running it again starts it over.
 */
async function postOpening(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'opening' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
  const next = importNext(c.imp.progress.next);
  if (next.floor !== undefined) {
    const [other] = await tx
      .select({ id: financeEntries.id })
      .from(financeEntries)
      .where(
        and(
          eq(financeEntries.adminId, c.admin.id),
          eq(financeEntries.kind, 'opening'),
          eq(financeEntries.entryDate, work.date),
          isNotNull(financeEntries.importId),
          ne(financeEntries.importId, c.imp.id),
          gt(financeEntries.number, next.floor),
        ),
      )
      .limit(1);
    if (other)
      throw financeError('stale', 'Another opening balance was imported for that day while this one ran.');
  }
  const chart = await chartOf(tx, c.admin.id);
  const lines = [];
  if (work.balances) {
    if (!chart.opening)
      throw financeError('import_problems', 'This administration has no opening-balance account.', {
        problems: [{ code: 'missing_field', at: 'opening_balance account', blocking: true }],
      });
    const posted = await postedBalances(tx, c.admin.id, work.date, chart.opening.id, work.balances);
    lines.push(...balanceLines(work.balances.figures, posted, chart.opening.code, c.imp.documentId));
  }
  if (work.items) {
    const posted = await postedItems(tx, c.admin.id, work.date, work.items);
    lines.push(...itemLines(work.items.figures, posted, c.imp.documentId));
  }
  const updatedDates = await syncOpeningItemDates(tx, ctx, c.admin.id, chart.receivables?.code ?? null, work);
  const openItems = work.items?.figures.length ?? 0;
  if (lines.length === 0) {
    await keepOpeningParts(tx, ctx, work, c, false);
    return { counts: { openItems }, entryIds: [], areas: updatedDates ? ['reports'] : [] };
  }
  const draft = await storeDraftProposal(
    tx,
    {
      burrowId: ctx.burrow.id,
      adminId: c.admin.id,
      kind: 'opening',
      entryDate: work.date,
      description: c.documentName.slice(0, 200),
      lines,
      madeBy: 'import',
      origin: null,
      linesBy: 'import',
    },
    ctx.now,
  );
  // Approved by the person who ran the import, under a key of the import, its run and the chunk: a chunk met twice
  // posts once, and a run started over posts its own differences.
  const posted = await approveAndPost(
    tx,
    ctx,
    {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey:
        next.attempt > 1 ? `fim-${c.imp.id}-r${next.attempt}-${c.chunk}` : `fim-${c.imp.id}-${c.chunk}`,
      decisionRef: c.imp.id,
      importId: c.imp.id,
    },
    c.ownerId,
  );
  await keepOpeningParts(tx, ctx, work, c, true);
  return {
    counts: { entries: 1, openItems },
    entryIds: [posted.entryId],
    areas: ['entries', 'proposals', 'reports'],
  };
}

async function syncOpeningItemDates(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  receivablesCode: string | null,
  work: Extract<ChunkWork, { type: 'opening' }>,
): Promise<boolean> {
  if (!work.items || !receivablesCode) return false;
  const withDue = work.items.figures.filter((f) => f.accountCode === receivablesCode && Boolean(f.dueDate));
  const withoutDue = work.items.figures.filter((f) => f.accountCode === receivablesCode && !f.dueDate);
  if (withDue.length > 0) {
    await tx
      .insert(financeOpeningItemDates)
      .values(
        withDue.map((f) => ({
          burrowId: ctx.burrow.id,
          adminId,
          itemRef: f.itemRef,
          dueDate: f.dueDate as string,
          updatedAt: ctx.now,
        })),
      )
      .onConflictDoUpdate({
        target: [financeOpeningItemDates.adminId, financeOpeningItemDates.itemRef],
        set: { dueDate: sql`excluded.due_date`, updatedAt: ctx.now },
      });
  }
  if (withoutDue.length > 0) {
    await tx.delete(financeOpeningItemDates).where(
      and(
        eq(financeOpeningItemDates.adminId, adminId),
        inArray(
          financeOpeningItemDates.itemRef,
          withoutDue.map((f) => f.itemRef),
        ),
      ),
    );
  }
  return withDue.length > 0 || withoutDue.length > 0;
}

/**
 * Which parts of the opening stand half posted after a chunk (`finance_opening_gaps`): once a chunk posted something,
 * every part of the file's opening whose last range is still to come is half this file's, a part not started yet
 * included, so stopping between the balances and the open items leaves the books unfinished, not whole. Only the
 * part's last range makes the whole part this file's, whichever import left it half before. A chunk that posted
 * nothing leaves the other parts as they were.
 */
async function keepOpeningParts(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'opening' }>,
  c: ChunkContext,
  posted: boolean,
): Promise<void> {
  // A chunk cut before the plan named the parts still due knows only its own part's.
  const due = new Set(work.due ?? OPENING_PARTS.filter((part) => (work[part]?.hi ?? null) !== null));
  for (const part of OPENING_PARTS) {
    const gap = and(eq(financeOpeningGaps.adminId, c.admin.id), eq(financeOpeningGaps.part, part));
    if (work[part]?.hi === null) await tx.delete(financeOpeningGaps).where(gap);
    else if (posted && due.has(part))
      await tx
        .insert(financeOpeningGaps)
        .values({ burrowId: ctx.burrow.id, adminId: c.admin.id, part, importId: c.imp.id, since: ctx.now })
        .onConflictDoUpdate({
          target: [financeOpeningGaps.adminId, financeOpeningGaps.part],
          set: { importId: c.imp.id, since: ctx.now },
        });
  }
}

async function storeReferenceBalances(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'reference_balances' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
  // The first chunk clears the file's days and the rest come back inside them: a month end outside them would stand
  // beside another export's figures of that month, so it is never written.
  if (work.rows.some((r) => r.periodEnd < work.span.from || r.periodEnd > work.span.to))
    throw financeError('import_problems', 'This file gives a month end it doesn’t cover.', {
      problems: [{ code: 'missing_field', at: 'month end', blocking: true }],
    });
  if (!work.clear) await refuseReplacedReference(tx, work.span, c);
  if (work.clear)
    await tx
      .delete(financeReferenceBalances)
      .where(
        and(
          eq(financeReferenceBalances.adminId, c.admin.id),
          gte(financeReferenceBalances.periodEnd, work.clear.from),
          lte(financeReferenceBalances.periodEnd, work.clear.to),
        ),
      );
  if (work.rows.length > 0)
    await tx
      .insert(financeReferenceBalances)
      .values(
        work.rows.map((r) => ({
          burrowId: ctx.burrow.id,
          adminId: c.admin.id,
          importId: c.imp.id,
          periodEnd: r.periodEnd,
          accountCode: r.accountCode,
          accountName: r.accountName,
          rgsCode: r.rgsCode,
          balance: r.balance,
          createdAt: ctx.now,
        })),
      )
      .onConflictDoUpdate({
        target: [
          financeReferenceBalances.adminId,
          financeReferenceBalances.periodEnd,
          financeReferenceBalances.accountCode,
        ],
        set: {
          importId: c.imp.id,
          accountName: sql`excluded.account_name`,
          rgsCode: sql`excluded.rgs_code`,
          balance: sql`excluded.balance`,
          createdAt: ctx.now,
        },
      });
  return { counts: { referenceRows: work.rows.length }, entryIds: [], areas: ['reports'] };
}

/**
 * A later chunk of the accountant's balances goes on only while the year its first chunk cleared is still this
 * import's: every row it wrote so far is there, and no other import's rows came into those months. Otherwise another
 * export of that year was imported while this one had failed or stopped, and going on would mix the two.
 */
async function refuseReplacedReference(
  tx: Tx,
  span: { from: string; to: string },
  c: ChunkContext,
): Promise<void> {
  const wrote = importNext(c.imp.progress.next).counts.referenceRows;
  const b = financeReferenceBalances;
  const [found] = await tx
    .select({
      ours: sql<number>`count(*) filter (where ${b.importId} = ${c.imp.id})::int`,
      others: sql<number>`count(*) filter (where ${b.importId} is distinct from ${c.imp.id} and ${b.periodEnd} between ${span.from} and ${span.to})::int`,
    })
    .from(b)
    .where(eq(b.adminId, c.admin.id));
  if ((found?.ours ?? 0) !== wrote || (found?.others ?? 0) > 0)
    throw financeError('stale', 'Another import replaced these figures while this one was stopped.');
}

/** The accountant's return for a period: an earlier import of it goes, a figure typed by hand for a rubric is replaced. */
async function storeReferenceVat(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'reference_vat' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
  await tx
    .delete(financeReferenceVat)
    .where(
      and(
        eq(financeReferenceVat.adminId, c.admin.id),
        eq(financeReferenceVat.periodKey, work.period),
        eq(financeReferenceVat.source, 'import'),
      ),
    );
  if (work.rows.length > 0)
    await tx
      .insert(financeReferenceVat)
      .values(
        work.rows.map((r) => ({
          burrowId: ctx.burrow.id,
          adminId: c.admin.id,
          periodKey: work.period,
          rubric: r.rubric,
          base: r.base,
          vat: r.vat,
          source: 'import' as const,
          importId: c.imp.id,
          updatedAt: ctx.now,
          updatedBy: ctx.actor.id,
        })),
      )
      .onConflictDoUpdate({
        target: [financeReferenceVat.adminId, financeReferenceVat.periodKey, financeReferenceVat.rubric],
        set: {
          base: sql`excluded.base`,
          vat: sql`excluded.vat`,
          source: 'import',
          importId: c.imp.id,
          updatedAt: ctx.now,
          updatedBy: ctx.actor.id,
        },
      });
  return { counts: { referenceRows: work.rows.length }, entryIds: [], areas: ['reports'] };
}

/**
 * Each run once (by administration, provider and run), with one draft proposal for the owner to approve. A run that is
 * there already with the same period and lines is a repeat and is skipped. One that is there with another period or
 * other lines is skipped only when the preview said that run, by its full reference (`saidRuns`); otherwise it came in
 * after the preview, which then showed it as new, and the chunk is refused as stale with the run named, so a new
 * preview says it.
 * Compared under the box's lock, so nothing comes in between. A run this same import stored before it stopped and was
 * previewed again is what it brought in, counted as made (with its draft), not as a repeat.
 */
async function storePayrollRuns(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'payroll' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
  // Only a change the preview's list showed for that very run counts as said.
  const said = saidRuns(importNext(c.imp.progress.next).depends, c.imp.preview?.problems ?? []);
  const read = await payrollChanges(tx, c.admin.id, work.runs, c.imp.id);
  refuseUnsaidChanges(work.runs, read.changed, said);
  const chart = await chartOf(tx, c.admin.id);
  const counts = { payrollRuns: 0, payrollRunsSkipped: 0, payrollRunsChanged: 0, proposals: 0 };
  for (const run of work.runs) {
    const [row] = await tx
      .insert(financePayrollRuns)
      .values({
        id: newId('financePayrollRun'),
        burrowId: ctx.burrow.id,
        adminId: c.admin.id,
        provider: PAYROLL_PROVIDER,
        runRef: run.runRef,
        periodKey: run.period,
        importId: c.imp.id,
        proposalId: null,
        fingerprint: payrollRunHash(run),
        createdAt: ctx.now,
      })
      .onConflictDoNothing({
        target: [financePayrollRuns.adminId, financePayrollRuns.provider, financePayrollRuns.runRef],
      })
      .returning();
    if (!row) {
      // Compared above under the same lock; a run met only now is compared before it counts. A changed run the
      // preview said is left as it was and counted apart from a repeat, so the summary doesn't call it the same.
      const met = read.known.has(run.runRef) ? read : await payrollChanges(tx, c.admin.id, [run], c.imp.id);
      const differs = met.changed.has(run.runRef);
      if (differs) refuseUnsaidChanges([run], new Set([run.runRef]), said);
      const ownDraft = met.own.get(run.runRef);
      if (!differs && ownDraft !== undefined) {
        counts.payrollRuns++;
        if (ownDraft) counts.proposals++;
        continue;
      }
      counts[differs ? 'payrollRunsChanged' : 'payrollRunsSkipped']++;
      continue;
    }
    counts.payrollRuns++;
    const proposal = payrollProposal(run, chart.accounts, c.imp.documentId);
    if (!proposal)
      throw financeError('import_problems', 'This administration has no account for a payroll line.', {
        problems: [{ code: 'missing_field', at: 'payroll accounts', blocking: true }],
      });
    if (proposal.lines.length === 0) continue;
    const draft = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: c.admin.id,
        kind: 'payroll',
        entryDate: proposal.entryDate,
        description: proposal.description,
        lines: proposal.lines,
        madeBy: 'import',
        origin: null,
        linesBy: 'import',
      },
      ctx.now,
    );
    await tx
      .update(financePayrollRuns)
      .set({ proposalId: draft.id })
      .where(eq(financePayrollRuns.id, row.id));
    counts.proposals++;
  }
  return { counts, entryIds: [], areas: counts.proposals > 0 ? ['proposals'] : [] };
}

/** A run that changed since it was imported, which the preview didn't say: stale, with each such run named. */
function refuseUnsaidChanges(
  runs: readonly { runRef: string; line?: number }[],
  changed: ReadonlySet<string>,
  said: ReadonlySet<string>,
): void {
  const unsaid = runs.filter((r) => changed.has(r.runRef) && !said.has(r.runRef));
  if (unsaid.length > 0)
    throw financeError(
      'stale',
      'A payroll run in this file was imported since its preview, with other figures. Look at the preview again.',
      {
        problems: unsaid.slice(0, 200).map((r) => changedRunProblem(r, true)),
      },
    );
}

/**
 * The runs of a payroll file whose reference this business imported before with another period or other lines: a
 * corrected run, which is skipped as the same reference, so the preview says so rather than letting it pass as a
 * repeat. Compared by the fingerprint the stored run keeps; for one stored without it, by the one its import kept, and
 * for one stored before either was kept, by its period alone. With `importId`, also the runs that import stored itself
 * (`own`: whether each has its draft). A read.
 */
export async function payrollChanges(
  db: Pick<Tx, 'select'>,
  adminId: string,
  runs: readonly { runRef: string; period: string; lines: Parameters<typeof payrollRunHash>[0]['lines'] }[],
  importId: string | null = null,
): Promise<{ known: Set<string>; changed: Set<string>; own: Map<string, boolean> }> {
  const known = new Set<string>();
  const changed = new Set<string>();
  const own = new Map<string, boolean>();
  if (runs.length === 0) return { known, changed, own };
  const rows = await db
    .select({
      runRef: financePayrollRuns.runRef,
      period: financePayrollRuns.periodKey,
      fingerprint: financePayrollRuns.fingerprint,
      importId: financePayrollRuns.importId,
      proposalId: financePayrollRuns.proposalId,
      next: sql<unknown>`${financeImports.progress} -> 'next'`,
    })
    .from(financePayrollRuns)
    .leftJoin(financeImports, eq(financeImports.id, financePayrollRuns.importId))
    .where(
      and(
        eq(financePayrollRuns.adminId, adminId),
        eq(financePayrollRuns.provider, PAYROLL_PROVIDER),
        inArray(
          financePayrollRuns.runRef,
          runs.map((r) => r.runRef),
        ),
      ),
    );
  const earlier = new Map(rows.map((r) => [r.runRef, r]));
  for (const run of runs) {
    const was = earlier.get(run.runRef);
    if (!was) continue;
    known.add(run.runRef);
    if (importId !== null && was.importId === importId) own.set(run.runRef, was.proposalId !== null);
    const hash = was.fingerprint ?? importNext(was.next).runHashes?.[run.runRef];
    if (was.period !== run.period || (hash !== undefined && hash !== payrollRunHash(run)))
      changed.add(run.runRef);
  }
  return { known, changed, own };
}
