/**
 * Imports as commands (docs/architecture/finance.md, Imports): audit files, opening balances, bank statements, payroll
 * runs and the accountant's VAT return. The file is read outside any transaction; these commands only keep what was
 * read.
 *
 * - `finance_store_import_preview` keeps a preview, with the business's version it was read against and what else it
 *   read (`ImportDepends`: the bank accounts a statement goes to, the opening a file is compared with). The same
 *   document, kind, administration, target and period (only the accountant's VAT return has one) again answers the
 *   import made of it before, unchanged once it ran (a preview not run yet is read again, and so is a failed one whose
 *   business or other reads changed since, or that stopped as stale).
 * - `finance_run_import` starts it (`running`) while the business and the rest are still as previewed, or goes on with
 *   one that failed: a bank statement or payroll file where it stopped, an opening balance and the accountant's figures
 *   from the start (each makes what is there equal to the file, so the file decides whole). It hands it to the runner
 *   after the commit (`../imports/runner.ts`).
 * - `finance_import_chunk` writes one chunk, while the business and the rest are still as the import read them, and
 *   says where the next starts; `finance_finish_import` and `finance_fail_import` end it. Each chunk emits one event
 *   with ids and counts.
 */
import {
  FinanceAdministrationId,
  FinanceDocumentId,
  FinanceImportId,
  ImportKind,
  ImportPreview,
  type ImportProblem,
  type JsonObject,
  newId,
  PeriodKey,
} from '@whombat/core';
import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CommandDef } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import type { FinanceImportProgress } from '../../db/schema/finance';
import {
  financeAdministrations,
  financeDocuments,
  financeEntries,
  financeImports,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { notFound } from '../../lib/errors';
import { applyChunk, restageOpeningDates } from '../imports/apply';
import { dependsChanged } from '../imports/depends';
import { switchOpeningItemDates } from '../imports/opening-dates';
import { otherOpeningImports } from '../imports/posted';
import { scheduleImport } from '../imports/runner';
import type { ImportRow } from '../imports/views';
import {
  addCounts,
  ChunkWork,
  type ImportCounts,
  ImportDepends,
  type ImportNext,
  importNext,
  NO_COUNTS,
} from '../imports/work';
import { financeCommand, financeError, publishFinanceChanged } from '../module';

/** The most entry ids an import keeps in its summary (an opening balance posts a handful). */
const ENTRY_IDS_MAX = 200;

async function lockImport(tx: Tx, burrowId: string, id: string): Promise<ImportRow> {
  const [row] = await tx
    .select()
    .from(financeImports)
    .where(and(eq(financeImports.id, id), eq(financeImports.burrowId, burrowId)))
    .for('update');
  if (!row) throw notFound('Import');
  return row;
}

function progressOf(
  row: ImportRow,
  next: ImportNext,
  patch: Partial<FinanceImportProgress> = {},
): FinanceImportProgress {
  return {
    done: row.progress.done,
    total: row.progress.total,
    ...patch,
    next: next as unknown as JsonObject,
  };
}

/** The business changed since the import's preview was read: running it would post what nobody saw. */
function changedSince(): never {
  throw financeError('stale', 'This business changed since the import’s preview. Look at the preview again.');
}

/**
 * What the preview read besides the business changed since (a bank account's ledger account or currency, another
 * opening of the day): running it would write something else than the preview showed.
 */
async function refuseChangedReads(db: Db, row: ImportRow): Promise<void> {
  if (await dependsChanged(db, row))
    throw financeError(
      'stale',
      'Something this import’s preview read changed since: a bank account, the opening balance, or how it named a payroll run. Look at the preview again.',
    );
}

/**
 * A failed import that stopped because one of its chunks found, under the lock, that something its preview read had
 * changed (a payroll run imported since with other figures, say): only a new preview shows it.
 */
const stoppedStale = (row: ImportRow) => row.status === 'failed' && row.error?.code === 'stale';

/**
 * A failed import whose business, or anything else its preview read, changed since: dropping the file again reads a
 * new preview. A read.
 */
export async function outdated(db: Db, row: ImportRow, version: number): Promise<boolean> {
  if (row.status !== 'failed') return false;
  const basis = importNext(row.progress.next).basis;
  return stoppedStale(row) || (basis !== undefined && basis !== version) || (await dependsChanged(db, row));
}

/** An opening balance into the books: each run makes the day's opening equal to the file. */
const isOpening = (row: Pick<ImportRow, 'kind' | 'target'>) =>
  row.target === 'books' && (row.kind === 'xaf' || row.kind === 'opening_csv');

/** The period an import is for: the accountant's VAT return names one; every other import has none. */
export function importPeriod(kind: ImportKind, period: string | null | undefined): string | null {
  return kind === 'reference_vat_csv' ? (period ?? null) : null;
}

/**
 * What makes two previews the same import: the file into the same place, for the same period. The period is part of
 * it, so a return previewed for one quarter never runs for another, and one quarter's import leaves the file free for
 * the next.
 */
export function sameImport(input: {
  adminId: string;
  kind: ImportKind;
  documentId: string;
  target: 'books' | 'reference';
  period: string | null;
}): SQL | undefined {
  return and(
    eq(financeImports.adminId, input.adminId),
    eq(financeImports.kind, input.kind),
    eq(financeImports.documentId, input.documentId),
    eq(financeImports.target, input.target),
    sql`coalesce(${financeImports.progress} #>> '{next,options,period}', '') = ${input.period ?? ''}`,
  );
}

export const financeStoreImportPreview = financeCommand({
  name: 'finance_store_import_preview',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    kind: ImportKind,
    documentId: FinanceDocumentId,
    target: z.enum(['books', 'reference']),
    period: PeriodKey.nullable(),
    preview: ImportPreview,
    /** The business's version the preview was read against. */
    basis: z.number().int().min(0).optional(),
    /** What else the preview read, which running it needs unchanged. */
    depends: ImportDepends.optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const burrowId = ctx.burrow.id;
    const [admin] = await tx
      .select({ id: financeAdministrations.id, version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, burrowId),
        ),
      );
    if (!admin) throw notFound('Administration');
    const [document] = await tx
      .select({ id: financeDocuments.id })
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, input.documentId), eq(financeDocuments.burrowId, burrowId)));
    if (!document) throw notFound('Document');
    const period = importPeriod(input.kind, input.period);
    const [earlier] = await tx
      .select()
      .from(financeImports)
      .where(
        sameImport({
          adminId: admin.id,
          kind: input.kind,
          documentId: document.id,
          target: input.target,
          period,
        }),
      )
      .for('update');
    // The same file into the same place again: the import made of it before, so nothing is imported twice.
    if (earlier && earlier.status !== 'previewed' && !(await outdated(tx, earlier, admin.version)))
      return earlier;
    // Its attempts go on counting, so a new run never posts under an earlier run's keys.
    const next: ImportNext = {
      ...importNext(null),
      options: { period },
      ...(input.basis === undefined ? {} : { basis: input.basis }),
      ...(input.depends === undefined ? {} : { depends: input.depends }),
      attempt: earlier ? importNext(earlier.progress.next).attempt : 0,
    };
    if (earlier) {
      const [row] = await tx
        .update(financeImports)
        .set({
          status: 'previewed',
          error: null,
          finishedAt: null,
          preview: input.preview,
          progress: { done: 0, total: 0, next: next as unknown as JsonObject },
          updatedAt: ctx.now,
        })
        .where(eq(financeImports.id, earlier.id))
        .returning();
      publishFinanceChanged(ctx, ownerId, admin.id, ['imports']);
      return row ?? earlier;
    }
    const [row] = await tx
      .insert(financeImports)
      .values({
        id: newId('financeImport'),
        burrowId,
        adminId: admin.id,
        kind: input.kind,
        documentId: document.id,
        target: input.target,
        status: 'previewed',
        preview: input.preview,
        progress: { done: 0, total: 0, next: next as unknown as JsonObject },
        createdBy: ctx.actor.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
    if (!row) throw new Error('import not stored');
    publishFinanceChanged(ctx, ownerId, admin.id, ['imports']);
    return row;
  },
});

export const financeRunImport = financeCommand({
  name: 'finance_run_import',
  schema: z.object({
    importId: FinanceImportId,
    /** Rows per chunk; absent: the defaults (tests cut small chunks). */
    chunkRows: z.number().int().min(1).max(5000).optional(),
    /** False: the caller runs it itself (tests, and the restart path). */
    start: z.boolean().default(true),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockImport(tx, ctx.burrow.id, input.importId);
    // Run again on one that is running hands it to the runner again: one stopped between two chunks (Finance turned
    // off meanwhile) goes on, and one whose runner is still going waits behind it in the box's queue and finds it done.
    if (row.status === 'running' && input.start) scheduleImport(ctx, ctx.burrow.id, row.id);
    if (row.status === 'running' || row.status === 'done') return row;
    const blocking =
      row.status === 'previewed' ? (row.preview?.problems ?? []).filter((p) => p.blocking) : [];
    if (blocking.length > 0)
      throw financeError('import_problems', 'This import has a problem that keeps it from running.', {
        problems: blocking as unknown as JsonObject[],
      });
    const before = importNext(row.progress.next);
    const [admin] = await tx
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, row.adminId));
    if (!admin) throw notFound('Administration');
    if (before.basis !== undefined && before.basis !== admin.version) changedSince();
    await refuseChangedReads(tx, row);
    // Running it again would meet the same change: the new preview says it first.
    if (stoppedStale(row))
      throw financeError(
        'stale',
        'Something this import’s preview read changed while it ran. Look at the preview again.',
      );
    // A failed import goes on where it stopped, with the chunks it was cut into. The accountant's figures and an
    // opening balance start over instead: each is made equal to the file whole, and another export or opening of the
    // same days may have come in meanwhile, so going on would leave a mix of the two.
    const goesOn = row.status === 'failed' && row.target !== 'reference' && !isOpening(row);
    const [last] = await tx
      .select({ number: sql<number | null>`max(${financeEntries.number})` })
      .from(financeEntries)
      .where(eq(financeEntries.adminId, row.adminId));
    const run = { ranBy: ctx.actor.id, attempt: before.attempt + 1, floor: last?.number ?? 0 };
    const next: ImportNext = goesOn
      ? { ...before, ...run }
      : {
          ...before,
          ...run,
          chunk: 0,
          chunkRows: input.chunkRows ?? 0,
          counts: NO_COUNTS,
          entryIds: [],
        };
    const [running] = await tx
      .update(financeImports)
      .set({
        status: 'running',
        error: null,
        finishedAt: null,
        progress: progressOf(row, next, goesOn ? {} : { done: 0, total: 0 }),
        updatedAt: ctx.now,
      })
      .where(eq(financeImports.id, row.id))
      .returning();
    if (!running) throw notFound('Import');
    await ctx.emit({
      type: 'finance.import_started',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: row.adminId,
        importId: row.id,
        documentId: row.documentId,
        kind: row.kind,
        target: row.target,
        resumed: goesOn,
      },
    });
    publishFinanceChanged(ctx, ownerId, row.adminId, ['imports']);
    if (input.start) scheduleImport(ctx, ctx.burrow.id, row.id);
    return running;
  },
});

/** The entries an import posted, by number, whichever of its runs posted them. A read. */
async function ownEntries(tx: Tx, importId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(eq(financeEntries.importId, importId))
    .orderBy(asc(financeEntries.number));
  return rows.map((r) => r.id);
}

/** Whether a command is late: the import moved on (or ended) since its runner read it. */
function stale(row: ImportRow, chunk: number): boolean {
  return row.status !== 'running' || importNext(row.progress.next).chunk !== chunk;
}

export const financeImportChunk = financeCommand({
  name: 'finance_import_chunk',
  schema: z.object({
    importId: FinanceImportId,
    chunk: z.number().int().min(0),
    total: z.number().int().min(0),
    rows: z.number().int().min(0),
    work: ChunkWork,
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockImport(tx, ctx.burrow.id, input.importId);
    if (stale(row, input.chunk)) return { import: row, skipped: true };
    const [admin] = await tx
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, row.adminId));
    if (!admin) throw notFound('Administration');
    // The chunk was cut from the business as it was: a change to its settings or chart since then would post it on
    // other terms than the preview showed.
    const basis = importNext(row.progress.next).basis;
    if (basis !== undefined && basis !== admin.version) changedSince();
    await refuseChangedReads(tx, row);
    const [document] = await tx
      .select({ name: financeDocuments.originalName })
      .from(financeDocuments)
      .where(eq(financeDocuments.id, row.documentId));
    const done = await applyChunk(tx, ctx, input.work, {
      imp: row,
      admin,
      chunk: input.chunk,
      ownerId,
      documentName: document?.name ?? '',
    });
    const before = importNext(row.progress.next);
    const next: ImportNext = {
      ...before,
      chunk: input.chunk + 1,
      counts: addCounts(before.counts, done.counts),
      entryIds: [...before.entryIds, ...done.entryIds].slice(0, ENTRY_IDS_MAX),
      // The import's own chart chunk moves the business's version on; that change is the one it was previewed with.
      ...(done.version !== undefined && before.basis !== undefined ? { basis: done.version } : {}),
    };
    const [updated] = await tx
      .update(financeImports)
      .set({
        progress: progressOf(row, next, {
          done: Math.min(row.progress.done + input.rows, input.total),
          total: input.total,
        }),
        updatedAt: ctx.now,
      })
      .where(eq(financeImports.id, row.id))
      .returning();
    await ctx.emit({
      type: 'finance.import_chunk',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: row.adminId,
        importId: row.id,
        chunk: input.chunk,
        part: input.work.type,
        rows: input.rows,
        ...countsPayload(done.counts),
        ...(done.entryIds.length > 0 ? { entryIds: done.entryIds } : {}),
      },
    });
    publishFinanceChanged(ctx, ownerId, row.adminId, ['imports', ...done.areas]);
    // An opening chunk that posted can add or settle an overdue invoice, the last one included, also when its range
    // holds no open item any more; its due dates are read once the import finishes.
    if (done.areas.includes('bank') || (input.work.type === 'opening' && done.entryIds.length > 0))
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { import: updated ?? row, skipped: false };
  },
});

/** Only the counts that moved, so an event says what the chunk did and nothing else. */
function countsPayload(counts: Partial<ImportCounts>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counts).filter(([, n]) => typeof n === 'number' && n > 0),
  ) as Record<string, number>;
}

export const financeFinishImport = financeCommand({
  name: 'finance_finish_import',
  schema: z.object({ importId: FinanceImportId, chunk: z.number().int().min(0) }),
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockImport(tx, ctx.burrow.id, input.importId);
    if (stale(row, input.chunk)) return row;
    const next = importNext(row.progress.next);
    const [admin] = await tx
      .select({ startDate: financeAdministrations.startDate })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, row.adminId));
    // An opening that ran again started over and posted only what still differed: what its earlier tries posted is
    // this import's all the same, so the summary reads its entries from the journal rather than this try's count.
    const posted = isOpening(row) ? await ownEntries(tx, row.id) : null;
    const counts = posted ? { ...next.counts, entries: posted.length } : next.counts;
    const entryIds = posted ? posted.slice(0, ENTRY_IDS_MAX) : next.entryIds;
    // A difference entry is linked to this import (its `import_id`) and to the imports it corrected (here): those its
    // entries came after, whichever of its runs posted them.
    const corrects =
      counts.entries > 0 && admin && isOpening(row)
        ? await otherOpeningImports(tx, row.adminId, admin.startDate, row.id)
        : [];
    const summary = { ...counts, entryIds, corrects: corrects.slice(0, 50) };
    // A finished opening holding open items is the opening in force: its own due dates are read from this commit on.
    const dates = isOpening(row) ? await switchOpeningItemDates(tx, row.adminId, row.id) : null;
    const [done] = await tx
      .update(financeImports)
      .set({
        status: 'done',
        summary,
        progress: progressOf(row, next, { done: row.progress.total }),
        finishedAt: ctx.now,
        updatedAt: ctx.now,
      })
      .where(eq(financeImports.id, row.id))
      .returning();
    if (dates && counts.openItems > 0) await dates.apply();
    await ctx.emit({
      type: 'finance.import_finished',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: row.adminId,
        importId: row.id,
        status: 'done',
        chunks: input.chunk,
        ...countsPayload(counts),
        ...(corrects.length > 0 ? { corrects } : {}),
      },
    });
    // A finished opening import may be the opening in force now: its receivables' due dates are the ones read.
    publishFinanceChanged(ctx, ownerId, row.adminId, isOpening(row) ? ['imports', 'reports'] : ['imports']);
    if (isOpening(row)) publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return done ?? row;
  },
});

export const financeFailImport = financeCommand({
  name: 'finance_fail_import',
  schema: z.object({
    importId: FinanceImportId,
    code: z.string().min(1).max(60),
    problems: z.array(z.custom<ImportProblem>()).max(200).default([]),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockImport(tx, ctx.burrow.id, input.importId);
    if (row.status !== 'running') return row;
    const [failed] = await tx
      .update(financeImports)
      .set({
        status: 'failed',
        error: { code: input.code, ...(input.problems.length > 0 ? { problems: input.problems } : {}) },
        finishedAt: ctx.now,
        updatedAt: ctx.now,
      })
      .where(eq(financeImports.id, row.id))
      .returning();
    await ctx.emit({
      type: 'finance.import_finished',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: row.adminId, importId: row.id, status: 'failed', code: input.code },
    });
    publishFinanceChanged(ctx, ownerId, row.adminId, ['imports']);
    return failed ?? row;
  },
});

/**
 * Stages the due dates of an opening range an import wrote already, as a runner goes on with it: a release that kept
 * no dates may have written it, and the import's dates are read only as a whole set. Skipped once the import ended or
 * for a range it hasn't written.
 */
export const financeStageOpeningDates = financeCommand({
  name: 'finance_stage_opening_dates',
  schema: z.object({ importId: FinanceImportId, chunk: z.number().int().min(0), work: ChunkWork }),
  async apply(tx, ctx, input) {
    const row = await lockImport(tx, ctx.burrow.id, input.importId);
    if (
      row.status !== 'running' ||
      input.work.type !== 'opening' ||
      input.chunk >= importNext(row.progress.next).chunk
    )
      return { skipped: true };
    await restageOpeningDates(tx, ctx, row, input.work);
    return { skipped: false };
  },
});

export const FINANCE_IMPORTS_COMMANDS: CommandDef[] = [
  financeStoreImportPreview,
  financeRunImport,
  financeImportChunk,
  financeStageOpeningDates,
  financeFinishImport,
  financeFailImport,
] as CommandDef[];
