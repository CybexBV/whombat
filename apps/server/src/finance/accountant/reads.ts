/**
 * The accountant's documents as the owner's screens read them: one business's filings with what Finance found, the
 * files that wait for a business, one file with its facts, and a ZIP under review. Every read is scoped to the burrow,
 * and the list to the business's own files: a file held in no business shows only among the held ones.
 */
import type {
  FinanceAccountantBatch,
  FinanceAccountantFile,
  FinanceAccountantFileView,
  FinanceAccountantGroup,
  FinanceAccountantList,
} from '@whombat/core';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeAccountantBatches,
  financeAccountantFiles,
  financeAccountantGroups,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { administrationOf } from '../reads';
import { accountantBatchOf, toAccountantBatch } from './batches';
import { accountantFindingsOf } from './findings';
import { liveIn } from './group';
import {
  accountantFileOf,
  aiReadingOn,
  factsOf,
  loadAccountantFiles,
  periodOfRow,
  toAccountantFact,
  toAccountantFile,
} from './rows';

const inBurrow = (burrowId: string) => eq(financeAccountantFiles.burrowId, burrowId);

/** A business's documents from its accountant, grouped per filing, with the findings (one fiscal year, or all). */
export async function accountantList(
  db: Db,
  burrowId: string,
  query: { administrationId: string; fiscalYear?: number | undefined },
  today: string,
  protocolMinor?: number | undefined,
): Promise<FinanceAccountantList> {
  const admin = await administrationOf(db, burrowId, query.administrationId);
  const fy = query.fiscalYear;
  const [files, groups, findings, [held], reviews] = await Promise.all([
    loadAccountantFiles(db, and(inBurrow(burrowId), liveIn(admin.id))),
    db.select().from(financeAccountantGroups).where(eq(financeAccountantGroups.adminId, admin.id)),
    accountantFindingsOf(db, admin, { today, fiscalYear: fy, protocolMinor }),
    // As many as the held list shows: those waiting for a business and those made a person's own.
    db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(financeAccountantFiles)
      .where(
        and(
          inBurrow(burrowId),
          isNull(financeAccountantFiles.adminId),
          isNull(financeAccountantFiles.removedAt),
        ),
      ),
    db
      .select({
        id: financeAccountantBatches.id,
        name: financeAccountantBatches.name,
        status: financeAccountantBatches.status,
        expiresAt: financeAccountantBatches.expiresAt,
      })
      .from(financeAccountantBatches)
      .where(
        and(
          eq(financeAccountantBatches.burrowId, burrowId),
          inArray(financeAccountantBatches.status, ['reading', 'review', 'adding']),
        ),
      )
      .orderBy(desc(financeAccountantBatches.madeAt))
      .limit(20),
  ]);
  const years = [
    ...new Set([
      ...groups.flatMap((g) => (g.fiscalYear !== null ? [g.fiscalYear] : [])),
      ...files.flatMap((f) => (f.row.fiscalYear !== null ? [f.row.fiscalYear] : [])),
    ]),
  ]
    .sort((a, b) => b - a)
    .slice(0, 100);
  const inYear = (year: number | null) => fy === undefined || year === fy;
  const filesByGroup = new Map<string, (typeof files)[number][]>();
  for (const f of files) {
    if (!f.row.groupId) continue;
    let list = filesByGroup.get(f.row.groupId);
    if (!list) {
      list = [];
      filesByGroup.set(f.row.groupId, list);
    }
    list.push(f);
  }
  const shown: FinanceAccountantGroup[] = groups
    .filter((g) => inYear(g.fiscalYear))
    .sort((a, b) =>
      (a.periodFrom ?? '') < (b.periodFrom ?? '') ? 1 : a.periodFrom === b.periodFrom ? 0 : -1,
    )
    .slice(0, 1000)
    .map((g) => ({
      id: g.id as FinanceAccountantGroup['id'],
      administrationId: g.adminId as FinanceAccountantGroup['administrationId'],
      topic: g.topic,
      period: periodOfRow(g),
      periodKey: g.periodKey,
      fiscalYear: g.fiscalYear,
      mainFileId: g.mainFileId as FinanceAccountantGroup['mainFileId'],
      files: (filesByGroup.get(g.id) ?? []).slice(0, 200).map(toAccountantFile),
    }));
  const loose = files
    .filter(
      (f) =>
        f.row.groupId === null && (fy === undefined || f.row.fiscalYear === null || f.row.fiscalYear === fy),
    )
    .slice(0, 1000)
    .map(toAccountantFile);
  return {
    groups: shown,
    loose,
    findings: findings.slice(0, 500),
    years,
    heldElsewhere: held?.n ?? 0,
    aiReading: aiReadingOn(admin.aiReading),
    reviews: reviews.map((r) => ({
      id: r.id as FinanceAccountantBatch['id'],
      name: r.name.slice(0, 255),
      status: r.status,
      expiresAt: r.expiresAt.toISOString(),
    })),
  };
}

/** The files in no business: waiting for the owner's choice, and the ones they made a person's own. */
export async function accountantHeld(
  db: Db,
  burrowId: string,
  limit = 200,
): Promise<{ files: FinanceAccountantFile[] }> {
  const files = await loadAccountantFiles(
    db,
    and(inBurrow(burrowId), isNull(financeAccountantFiles.adminId), isNull(financeAccountantFiles.removedAt)),
  );
  return { files: files.slice(-limit).reverse().map(toAccountantFile) };
}

/** One file with its facts, the other files of its filing and the findings that stand on it. */
export async function accountantFileView(
  db: Db,
  burrowId: string,
  fileId: string,
  today: string,
  protocolMinor?: number | undefined,
): Promise<FinanceAccountantFileView> {
  const view = await accountantFileOf(db, burrowId, fileId);
  if (!view) throw notFound('File');
  const { row } = view;
  const facts = (await factsOf(db, [row.id])).get(row.id) ?? [];
  const adminId = row.adminId;
  const related =
    adminId && !row.removedAt && !row.privateAt
      ? (
          await loadAccountantFiles(
            db,
            and(
              inBurrow(burrowId),
              liveIn(adminId),
              or(
                ...(row.groupId ? [eq(financeAccountantFiles.groupId, row.groupId)] : []),
                eq(financeAccountantFiles.supersededBy, row.id),
                ...(row.supersededBy ? [eq(financeAccountantFiles.id, row.supersededBy)] : []),
              ),
            ),
          )
        ).filter((f) => f.row.id !== row.id)
      : [];
  const findings =
    adminId && !row.removedAt && !row.privateAt
      ? (
          await accountantFindingsOf(db, await administrationOf(db, burrowId, adminId), {
            today,
            protocolMinor,
          })
        ).filter((f) => f.fileIds.includes(row.id as never))
      : [];
  return {
    file: toAccountantFile(view),
    facts: facts.slice(0, 400).map(toAccountantFact),
    related: related.slice(0, 200).map(toAccountantFile),
    findings: findings.slice(0, 50),
  };
}

export async function accountantBatchView(
  db: Db,
  burrowId: string,
  batchId: string,
): Promise<FinanceAccountantBatch> {
  const row = await accountantBatchOf(db, burrowId, batchId);
  if (!row) throw notFound('Batch');
  return toAccountantBatch(row);
}
