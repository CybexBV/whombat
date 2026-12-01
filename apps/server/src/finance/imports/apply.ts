/**
 * Writing one chunk of an import, inside its command (`finance_import_chunk`). Each kind of chunk is safe to meet
 * twice: accounts and counterparties are found before they are made, an opening balance posts only what differs from
 * what is posted, a statement, line or payroll run that is there is skipped, and the accountant's figures are replaced.
 */
import { type FinanceChangeArea, type JsonValue, newId } from '@whombat/core';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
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
import { payrollProposal } from './payroll';
import { postedBalances, postedItems } from './posted';
import { PAYROLL_PROVIDER } from './sizes';
import type { ImportRow } from './views';
import { type ChunkWork, type ImportCounts, importNext } from './work';

export interface ChunkDone {
  counts: Partial<ImportCounts>;
  entryIds: string[];
  /** The parts of Finance the chunk changed, for the owner's apps. */
  areas: FinanceChangeArea[];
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
  return { counts: { accountsAdded: added.length }, entryIds: [], areas: ['accounts', 'administrations'] };
}

/** A range of an opening balance: what differs from what imports posted that day, as one approved entry. */
async function postOpening(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'opening' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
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
  const openItems = work.items?.figures.length ?? 0;
  if (lines.length === 0) return { counts: { openItems }, entryIds: [], areas: [] };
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
    },
    ctx.now,
  );
  // Approved by the person who ran the import, under a key of the import and chunk: a chunk met twice posts once.
  const posted = await approveAndPost(
    tx,
    ctx,
    {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey: `fim-${c.imp.id}-${c.chunk}`,
      decisionRef: c.imp.id,
      importId: c.imp.id,
    },
    c.ownerId,
  );
  return {
    counts: { entries: 1, openItems },
    entryIds: [posted.entryId],
    areas: ['entries', 'proposals', 'reports'],
  };
}

async function storeReferenceBalances(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'reference_balances' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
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

/** Each run once (by administration, provider and run), with one draft proposal for the owner to approve. */
async function storePayrollRuns(
  tx: Tx,
  ctx: ApplyContext,
  work: Extract<ChunkWork, { type: 'payroll' }>,
  c: ChunkContext,
): Promise<ChunkDone> {
  const chart = await chartOf(tx, c.admin.id);
  const counts = { payrollRuns: 0, payrollRunsSkipped: 0, proposals: 0 };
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
        createdAt: ctx.now,
      })
      .onConflictDoNothing({
        target: [financePayrollRuns.adminId, financePayrollRuns.provider, financePayrollRuns.runRef],
      })
      .returning();
    if (!row) {
      counts.payrollRunsSkipped++;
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
