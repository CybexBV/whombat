/**
 * A ZIP of the accountant's documents (an accountant portal's export): held apart for the owner's review, never archived
 * itself (docs/architecture/finance.md, “The accountant's documents”). Its bytes wait in a folder of their own under
 * Finance's home that backups leave out, named by the review's id. Finance reads it once in the background and shows
 * its folders with the business each seems to be (from the numbers inside their files, never a folder's name alone),
 * a private person's folder left out. Nothing is kept until the owner presses Add: then only the chosen files become
 * originals, read into their businesses in small steps a restart can pick up again. Dropping it, or not reviewing it in
 * time, removes the ZIP and what the review knew of its files.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type AccountantBatchEntry,
  type AccountantBatchFolder,
  type AccountantFileProblem,
  FINANCE_ACCOUNTANT_BATCH_HOURS,
  FINANCE_ACCOUNTANT_ZIP_MAX_BYTES,
  FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES,
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceAccountantBatch,
  type FinanceAccountantBatchDecideBody,
  FinanceAccountantBatchId,
  type FinanceAccountantBatchStored,
  FinanceUploadId,
  newId,
  Sha256Hex,
} from '@whombat/core';
import {
  type AccountantBusiness,
  accountantFolderBusiness,
  accountantIsPersonal,
  accountantPlacement,
  accountantReviewKey,
} from '@whombat/core/finance';
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../../auth/request';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import type { AccountantBatchManifest } from '../../db/schema/finance-accountant';
import {
  financeAccountantBatches,
  financeAccountantFiles,
  financeAdministrations,
  financeDocuments,
  financeUploads,
  sessionUploads,
} from '../../db/schema/index';
import { dbWrite } from '../../db/writes';
import { badRequest, conflict, notFound } from '../../lib/errors';
import type { Services } from '../../services';
import { financeArchive, financeDir, storeDocuments } from '../archive';
import type { FinanceUploadRow } from '../commands/documents';
import { ACCOUNTANT_SOURCE_GUARD } from '../documents/intake';
import { loggedError } from '../log';
import { financeCommand, financeEnabled, financeError, publishFinanceChanged, staleError } from '../module';
import { financePrincipal } from '../principal';
import type { AccountantRead, AccountantZipEntry, AccountantZipReview } from './formats/index';
import { regroupAccountant } from './group';
import { accountantReaders } from './readers';
import { accountantBusinesses } from './rows';
import { readContext, storeAccountantBatchFiles, unreadable } from './store';

export type AccountantBatchRow = typeof financeAccountantBatches.$inferSelect;

/** Where ZIPs wait for review: beside the archive, in the folder backups leave out, never among the originals. */
export function batchDir(services: Pick<Services, 'config'>): string {
  return join(financeDir(services.config), '.partial', 'accountant');
}

function batchPath(services: Pick<Services, 'config'>, batchId: string): string {
  return join(batchDir(services), `${batchId}.zip`);
}

async function removeZip(services: Pick<Services, 'config'>, batchId: string): Promise<void> {
  await rm(batchPath(services, batchId), { force: true });
}

// ---------------------------------------------------------------------------------------------------------------
// The review as the apps see it
// ---------------------------------------------------------------------------------------------------------------

/** Whether one entry would be added as the choices stand: its folder in, with a business, and the file itself in. */
function chosen(entry: AccountantBatchEntry, folders: ReadonlyMap<string, AccountantBatchFolder>): boolean {
  const folder = folders.get(entry.folderKey);
  return Boolean(entry.include && entry.sha256 && folder?.include && folder.administrationId);
}

export function toAccountantBatch(row: AccountantBatchRow): FinanceAccountantBatch {
  const manifest = row.manifest ?? { folders: [], entries: [] };
  const folders = new Map(manifest.folders.map((f) => [f.key, f]));
  const included = manifest.entries.filter((e) => chosen(e, folders));
  return {
    id: row.id as FinanceAccountantBatch['id'],
    name: row.name.slice(0, 255),
    size: row.size,
    status: row.status,
    problem: row.problem ?? null,
    folders: manifest.folders,
    entries: manifest.entries,
    counts: {
      files: manifest.entries.length,
      included: included.length,
      groups: new Set(included.flatMap((e) => (e.groupKey ? [`${e.folderKey}|${e.groupKey}`] : []))).size,
      added: row.added,
      known: manifest.entries.filter((e) => e.known).length,
    },
    expiresAt: row.expiresAt.toISOString(),
    version: row.version,
  };
}

export async function accountantBatchOf(db: Pick<Tx, 'select'>, burrowId: string, batchId: string) {
  const [row] = await db
    .select()
    .from(financeAccountantBatches)
    .where(and(eq(financeAccountantBatches.id, batchId), eq(financeAccountantBatches.burrowId, burrowId)));
  return row;
}

// ---------------------------------------------------------------------------------------------------------------
// The upload's end: the ZIP into its review folder
// ---------------------------------------------------------------------------------------------------------------

async function sha256Of(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { sha256: hash.digest('hex'), size };
}

/**
 * The end of an `accountant_zip` upload (see the header): the arrived bytes checked and moved to the review's folder,
 * the review opened as the person, then read in the background. A file that isn't the one reserved starts over.
 */
export async function completeAccountantZip(
  services: Services,
  access: BurrowAccess,
  /** The upload, read just now as still waiting for its bytes. */
  row: Pick<FinanceUploadRow, 'id' | 'size' | 'sha256'>,
  path: string,
  sha256: string | undefined,
  startOver: () => Promise<void>,
): Promise<FinanceAccountantBatchStored> {
  const uploadId = row.id;
  const got = await sha256Of(path);
  if (
    got.size !== row.size ||
    got.size > FINANCE_ACCOUNTANT_ZIP_MAX_BYTES ||
    (sha256 && got.sha256 !== sha256) ||
    (row.sha256 && got.sha256 !== row.sha256)
  ) {
    await startOver();
    throw financeError('upload_mismatch', 'The file doesn’t match what was reserved. Upload it again.');
  }
  const batchId = newId('financeAccountantBatch');
  await mkdir(batchDir(services), { recursive: true, mode: 0o700 });
  const target = batchPath(services, batchId);
  await rename(path, target);
  // Its age now says when it arrived, so the round never takes it for one a review left behind.
  const arrived = new Date();
  await utimes(target, arrived, arrived);
  let opened = false;
  try {
    const result = await services.pipeline.commit(
      financeAccountantBatchOpen,
      { uploadId, batchId, size: got.size, sha256: got.sha256 },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    );
    opened = result.status === 'ok';
    if (!opened) throw conflict('The upload could not be completed.');
  } finally {
    if (!opened) await rm(target, { force: true });
  }
  // The review is open: its resume record has done its work. One that can't go is left for the sweeper.
  try {
    await dbWrite(services.db, (w) =>
      w.delete(sessionUploads).where(eq(sessionUploads.attachmentId, uploadId)),
    );
  } catch (err) {
    services.log.warn(
      { uploadId, err: String(err) },
      'finance upload: could not tidy up after the ZIP arrived',
    );
  }
  return { uploadId: uploadId as FinanceAccountantBatchStored['uploadId'], batchId: batchId as never };
}

export const financeAccountantBatchOpen = financeCommand({
  name: 'finance_accountant_batch_open',
  schema: z.object({
    uploadId: FinanceUploadId,
    batchId: FinanceAccountantBatchId,
    size: z.number().int().positive(),
    sha256: Sha256Hex,
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [upload] = await tx
      .select()
      .from(financeUploads)
      .where(and(eq(financeUploads.id, input.uploadId), eq(financeUploads.burrowId, ctx.burrow.id)))
      .for('update');
    if (!upload || upload.personId !== ctx.actor.id || upload.purpose !== 'accountant_zip')
      throw notFound('Upload');
    if (upload.status === 'stored') throw conflict('That document is stored already.');
    if (upload.expiresAt.getTime() < ctx.now.getTime())
      throw financeError('upload_mismatch', 'That upload waited too long. Start it again.');
    await tx.insert(financeAccountantBatches).values({
      id: input.batchId,
      burrowId: ctx.burrow.id,
      name: upload.name,
      size: input.size,
      sha256: input.sha256,
      adminHint: upload.adminId,
      status: 'reading',
      madeAt: ctx.now,
      madeBy: ctx.actor.id,
      expiresAt: new Date(ctx.now.getTime() + FINANCE_ACCOUNTANT_BATCH_HOURS * 3_600_000),
      updatedAt: ctx.now,
    });
    await tx
      .update(financeUploads)
      .set({ status: 'stored', storedAt: ctx.now })
      .where(eq(financeUploads.id, upload.id));
    await ctx.emit({
      type: 'finance.accountant_batch_opened',
      kind: 'System',
      text: null,
      where: null,
      payload: { batchId: input.batchId, uploadId: upload.id },
    });
    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.background(
      'finance accountant zip review',
      async () => {
        await reviewBatch(services, burrowId, input.batchId);
      },
      `finance-accountant-batch:${input.batchId}`,
    );
    publishFinanceChanged(ctx, ownerId, upload.adminId, ['documents']);
    return { batchId: input.batchId };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Reading the ZIP for review
// ---------------------------------------------------------------------------------------------------------------

/** One file of the review as the command takes it: what the reader said, without its facts and pages. */
type ReviewedEntry = Omit<AccountantZipEntry, 'read'> & { read: Omit<AccountantRead, 'facts' | 'pages'> };
type Reviewed =
  | { ok: true; entries: ReviewedEntry[]; skipped: { path: string; problem: AccountantFileProblem }[] }
  | Extract<AccountantZipReview, { ok: false }>;

/** Batches being read or added by this server now, so the hourly round never starts a second run of one. */
const running = new Set<string>();

async function once(batchId: string, work: () => Promise<void>): Promise<void> {
  if (running.has(batchId)) return;
  running.add(batchId);
  try {
    await work();
  } finally {
    running.delete(batchId);
  }
}

/** Reads a ZIP still `reading` and stores its review, as Finance's signer. */
export async function reviewBatch(services: Services, burrowId: string, batchId: string): Promise<void> {
  await once(batchId, async () => {
    if (!(await financeEnabled(services.db, burrowId))) return;
    const row = await accountantBatchOf(services.db, burrowId, batchId);
    if (row?.status !== 'reading') return;
    let review: AccountantZipReview;
    try {
      review = await accountantReaders().reviewZip(batchPath(services, batchId));
    } catch (err) {
      services.log.warn({ err: loggedError(err), batchId }, 'finance: an accountant’s ZIP could not be read');
      review = { ok: false, problem: { code: 'unreadable', at: null } };
    }
    const reviewed: Reviewed = review.ok
      ? {
          ok: true,
          skipped: review.skipped,
          entries: review.entries.map((e) => {
            const { facts: _facts, pages: _pages, ...read } = e.read;
            return { ...e, read };
          }),
        }
      : review;
    const actorId = await financePrincipal.ensure(services, burrowId);
    await services.pipeline.commit(
      financeAccountantBatchReviewed,
      { batchId, review: reviewed },
      { burrowId, actorId },
    );
  });
}

const firstPart = (path: string) => path.split('/');

/**
 * A folder named for a year or a period (`2026`, `2026-Q1`, `2024-2025`, `Boekjaar 2024`, `FY2024`): a business's own
 * subfolder, never a business.
 */
const PERIOD_FOLDER = /^((boekjaar|jaar|fy|year)[ _-]?)?(19|20)\d{2}([ _/-]?(q[1-4]|(19|20)?\d{2}))?$/i;

/**
 * The folder each file is in, for the review: its top folder, or, when every file sits in one wrapping export folder
 * with several businesses' folders in it, the folder below that. Files beside those folders in the wrapper (the
 * portal's index) keep the wrapper itself; a single business's year folders are never peeled into folders of their own.
 */
function folderKeys(paths: readonly string[]): (path: string) => string {
  const dirs = paths.map((p) => firstPart(p).slice(0, -1));
  const tops = new Set(dirs.filter((d) => d.length > 0).map((d) => d[0]));
  const children = new Set(dirs.filter((d) => d.length > 1).map((d) => d[1] ?? ''));
  const wrapped =
    tops.size === 1 && children.size > 1 && [...children].some((c) => !PERIOD_FOLDER.test(c.trim()));
  return (path) => {
    const parts = firstPart(path).slice(0, -1);
    const kept = parts.slice(0, Math.min(parts.length, wrapped ? 2 : 1));
    return kept.length > 0 ? `${kept.join('/')}/`.slice(0, 500) : '';
  };
}

function yearOf(read: Pick<AccountantRead, 'fiscalYear' | 'period'>): number | null {
  if (read.fiscalYear) return read.fiscalYear;
  const y = read.period ? Number(read.period.from.slice(0, 4)) : Number.NaN;
  return Number.isFinite(y) ? y : null;
}

const NOT_ADDED: ReadonlySet<string> = new Set(['unsafe', 'too_large']);

/**
 * A file of a person's own: kept out of a business's review unless the owner takes it in one by one. Any paper of a
 * person's income tax is one, and its reader marks words of it in a file of another kind too (an Outlook mail about it).
 */
const personalEntry = (e: Pick<AccountantBatchEntry, 'kind' | 'topic' | 'identifiers' | 'problems'>) =>
  e.identifiers.privatePerson ||
  accountantIsPersonal(e) ||
  e.problems.some((p) => p.code === 'private_person');

/** How many of a folder's files would be held from its chosen business by their own numbers. */
function conflictsIn(
  entries: readonly AccountantBatchEntry[],
  adminId: string | null,
  businesses: readonly AccountantBusiness[],
): number {
  if (!adminId) return 0;
  return entries.filter(
    (e) => !personalEntry(e) && accountantPlacement(e.identifiers, adminId, businesses).problem !== null,
  ).length;
}

/** The review the owner sees (see the header), from what the reader found. */
export function manifestOf(
  review: Extract<Reviewed, { ok: true }>,
  businesses: readonly AccountantBusiness[],
  known: ReadonlySet<string>,
  hint: { adminHint: string | null; zipName: string },
): AccountantBatchManifest {
  // Folders come from the files alone: a ZIP's directory records and a Mac's `__MACOSX/` copies would otherwise make
  // a wrapping export folder look like the only one, with every business's files in it.
  const folderOf = folderKeys(review.entries.map((e) => e.path));
  const yearByPath = new Map(review.entries.map((e) => [e.path.slice(0, 500), yearOf(e.read)]));
  const seen = new Set<string>();
  const entries: AccountantBatchEntry[] = review.entries.map((e) => {
    const problems: AccountantFileProblem[] = e.read.problems.slice(0, 9).map((p) => ({
      code: p.code,
      at: p.at?.slice(0, 80) ?? null,
    }));
    const twice = seen.has(e.sha256);
    seen.add(e.sha256);
    if (twice) problems.push({ code: 'same_content', at: null });
    const entry: AccountantBatchEntry = {
      path: e.path.slice(0, 500),
      folderKey: folderOf(e.path),
      size: e.size,
      sha256: e.sha256,
      kind: e.read.kind,
      topic: e.read.topic,
      period: e.read.period,
      groupKey: accountantReviewKey(e.read)?.slice(0, 120) ?? null,
      identifiers: e.read.identifiers,
      problems: problems.slice(0, 10),
      known: known.has(e.sha256),
      include: false,
    };
    entry.include =
      !twice &&
      !entry.known &&
      !personalEntry(entry) &&
      e.size <= FINANCE_DOCUMENT_MAX_BYTES &&
      !problems.some((p) => NOT_ADDED.has(p.code));
    return entry;
  });
  // Directory records and system junk aren't files anyone sent: they aren't listed or counted.
  for (const s of review.skipped.filter((x) => x.problem.at !== 'directory' && x.problem.at !== 'junk'))
    entries.push({
      path: s.path.slice(0, 500),
      folderKey: folderOf(s.path),
      size: 0,
      sha256: null,
      kind: 'other',
      topic: 'other',
      period: null,
      groupKey: null,
      identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
      problems: [{ code: s.problem.code, at: s.problem.at?.slice(0, 80) ?? null }],
      known: false,
      include: false,
    });
  // The reader refuses a ZIP with more files; this keeps the review inside what the apps read even so.
  entries.splice(FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES);
  const byFolder = new Map<string, AccountantBatchEntry[]>();
  for (const e of entries) {
    let list = byFolder.get(e.folderKey);
    if (!list) {
      list = [];
      byFolder.set(e.folderKey, list);
    }
    list.push(e);
  }
  const keys = [...byFolder.keys()].sort().slice(0, 200);
  const businessFolders = keys.filter((k) =>
    (byFolder.get(k) ?? []).some((e) => e.sha256 && !personalEntry(e)),
  );
  const folders: AccountantBatchFolder[] = keys.map((key) => {
    const files = byFolder.get(key) ?? [];
    const business = files.filter((e) => e.sha256 && !personalEntry(e));
    const match = accountantFolderBusiness(
      business.map((e) => e.identifiers),
      businesses,
    );
    const privatePerson = !match && files.some(personalEntry);
    // The business the ZIP was uploaded in stands for a ZIP of one business's folder only; never for a person's own.
    const administrationId = privatePerson
      ? null
      : (match?.administrationId ?? (businessFolders.length === 1 ? hint.adminHint : null));
    const label = key ? (key.slice(0, -1).split('/').pop() ?? key) : hint.zipName;
    return {
      key,
      label: label.slice(0, 200),
      suggestedAdministrationId: (match?.administrationId ??
        null) as AccountantBatchFolder['suggestedAdministrationId'],
      matchedBy: match?.by ?? null,
      privatePerson,
      administrationId: administrationId as AccountantBatchFolder['administrationId'],
      include: !privatePerson,
      files: files.length,
      years: [...new Set(files.flatMap((e) => yearByPath.get(e.path) ?? []))]
        .sort((a, b) => b - a)
        .slice(0, 50),
      conflicts: conflictsIn(files, administrationId, businesses),
    };
  });
  const listed = new Set(keys);
  // A file in a folder past the review's limit is never added: nobody could choose its business.
  for (const e of entries) if (!listed.has(e.folderKey)) e.include = false;
  return { folders, entries };
}

/** The bytes the box already keeps among the accountant's documents (live files), by their hash. */
async function knownShas(tx: Tx, burrowId: string): Promise<Set<string>> {
  const rows = await tx
    .select({ sha256: financeDocuments.sha256 })
    .from(financeAccountantFiles)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeAccountantFiles.documentId))
    .where(and(eq(financeAccountantFiles.burrowId, burrowId), isNull(financeAccountantFiles.removedAt)));
  return new Set(rows.map((r) => r.sha256));
}

export const financeAccountantBatchReviewed = financeCommand({
  name: 'finance_accountant_batch_reviewed',
  schema: z.object({
    batchId: FinanceAccountantBatchId,
    review: z.custom<Reviewed>((v) => typeof v === 'object' && v !== null),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAccountantBatches)
      .where(
        and(
          eq(financeAccountantBatches.id, input.batchId),
          eq(financeAccountantBatches.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (row?.status !== 'reading') return { status: row?.status ?? null };
    const review = input.review;
    if (!review.ok) {
      await tx
        .update(financeAccountantBatches)
        .set({
          status: 'refused',
          problem: { code: review.problem.code, at: review.problem.at?.slice(0, 80) ?? null },
          manifest: null,
          version: row.version + 1,
          updatedAt: ctx.now,
        })
        .where(eq(financeAccountantBatches.id, row.id));
      const services = ctx.services;
      ctx.after(() => removeZip(services, row.id));
    } else {
      const manifest = manifestOf(
        review,
        await accountantBusinesses(tx, ctx.burrow.id),
        await knownShas(tx, ctx.burrow.id),
        { adminHint: row.adminHint, zipName: row.name },
      );
      await tx
        .update(financeAccountantBatches)
        .set({ status: 'review', manifest, version: row.version + 1, updatedAt: ctx.now })
        .where(eq(financeAccountantBatches.id, row.id));
    }
    await ctx.emit({
      type: 'finance.accountant_batch_reviewed',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        batchId: row.id,
        refused: !review.ok,
        files: review.ok ? review.entries.length + review.skipped.length : 0,
      },
    });
    publishFinanceChanged(ctx, ownerId, row.adminHint, ['documents']);
    return { status: review.ok ? 'review' : 'refused' };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// The owner's decision
// ---------------------------------------------------------------------------------------------------------------

export const financeAccountantBatchDecide = financeCommand({
  name: 'finance_accountant_batch_decide',
  schema: z.object({
    batchId: FinanceAccountantBatchId,
    body: z.custom<FinanceAccountantBatchDecideBody>((v) => typeof v === 'object' && v !== null),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAccountantBatches)
      .where(
        and(
          eq(financeAccountantBatches.id, input.batchId),
          eq(financeAccountantBatches.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!row) throw notFound('Batch');
    const body = input.body;
    // Decided elsewhere, or changed on another screen: the owner looks at the review as it is now.
    if (row.version !== body.expectedVersion || row.status !== 'review' || !row.manifest)
      throw staleError(toAccountantBatch(row) as never);
    const services = ctx.services;
    if (body.decision === 'drop') {
      const [dropped] = await tx
        .update(financeAccountantBatches)
        .set({
          status: 'dropped',
          manifest: null,
          decidedAt: ctx.now,
          decidedBy: ctx.actor.id,
          version: row.version + 1,
          updatedAt: ctx.now,
        })
        .where(eq(financeAccountantBatches.id, row.id))
        .returning();
      ctx.after(() => removeZip(services, row.id));
      await emitDecided(ctx, row.id, 'drop', 0);
      publishFinanceChanged(ctx, ownerId, row.adminHint, ['documents']);
      return toAccountantBatch(dropped ?? row);
    }
    const manifest = await choose(tx, ctx.burrow.id, row.manifest, body);
    const adding = body.decision === 'add';
    const [saved] = await tx
      .update(financeAccountantBatches)
      .set({
        manifest,
        ...(adding ? { status: 'adding' as const, decidedAt: ctx.now, decidedBy: ctx.actor.id } : {}),
        version: row.version + 1,
        updatedAt: ctx.now,
      })
      .where(eq(financeAccountantBatches.id, row.id))
      .returning();
    const view = toAccountantBatch(saved ?? row);
    if (adding) {
      const burrowId = ctx.burrow.id;
      ctx.background(
        'finance accountant zip added',
        async () => {
          await addBatch(services, burrowId, row.id);
        },
        `finance-accountant-batch:${row.id}`,
      );
      await emitDecided(ctx, row.id, 'add', view.counts.included);
    }
    publishFinanceChanged(ctx, ownerId, row.adminHint, ['documents']);
    return view;
  },
});

async function emitDecided(
  ctx: ApplyContext,
  batchId: string,
  decision: 'add' | 'drop',
  files: number,
): Promise<void> {
  await ctx.emit({
    type: 'finance.accountant_batch_decided',
    kind: 'System',
    text: null,
    where: null,
    payload: { batchId, decision, files },
  });
}

/** The owner's choices written into the review: each folder's business and whether it is in, then files one by one. */
async function choose(
  tx: Tx,
  burrowId: string,
  manifest: AccountantBatchManifest,
  body: FinanceAccountantBatchDecideBody,
): Promise<AccountantBatchManifest> {
  const folders = manifest.folders.map((f) => ({ ...f }));
  const entries = manifest.entries.map((e) => ({ ...e }));
  const wanted = [
    ...new Set((body.folders ?? []).flatMap((f) => (f.administrationId ? [f.administrationId] : []))),
  ];
  if (wanted.length > 0) {
    const found = await tx
      .select({ id: financeAdministrations.id })
      .from(financeAdministrations)
      .where(and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, wanted)));
    if (found.length !== wanted.length) throw notFound('Administration');
  }
  for (const choice of body.folders ?? []) {
    const folder = folders.find((f) => f.key === choice.key);
    if (!folder) throw badRequest('That folder isn’t in this ZIP.');
    folder.administrationId = choice.administrationId as AccountantBatchFolder['administrationId'];
    folder.include = choice.include;
  }
  const byPath = new Map(entries.map((e) => [e.path, e]));
  for (const path of body.exclude ?? []) {
    const entry = byPath.get(path);
    if (!entry) throw badRequest('That file isn’t in this ZIP.');
    entry.include = false;
  }
  for (const path of body.include ?? []) {
    const entry = byPath.get(path);
    if (!entry) throw badRequest('That file isn’t in this ZIP.');
    // Bytes the reader refused, or a second copy of a file already in, can't be added.
    if (!entry.sha256 || entry.problems.some((p) => NOT_ADDED.has(p.code) || p.code === 'same_content'))
      throw badRequest('That file can’t be added.');
    entry.include = true;
  }
  if (body.folders?.length) {
    const businesses = await accountantBusinesses(tx, burrowId);
    const byFolder = new Map<string, AccountantBatchEntry[]>();
    for (const e of entries) {
      let list = byFolder.get(e.folderKey);
      if (!list) {
        list = [];
        byFolder.set(e.folderKey, list);
      }
      list.push(e);
    }
    for (const folder of folders)
      folder.conflicts = conflictsIn(byFolder.get(folder.key) ?? [], folder.administrationId, businesses);
  }
  return { folders, entries };
}

// ---------------------------------------------------------------------------------------------------------------
// Adding the chosen files
// ---------------------------------------------------------------------------------------------------------------

/** Files one command stores: a restart loses at most one step's reading, and no transaction holds hundreds of files. */
const STEP = 20;
/** Raw byte budget per parallel staging chunk so peak memory stays bounded even when a ZIP holds multi-MB PDFs. */
const STEP_BYTES = 16 * 1024 * 1024;

interface StoredFile {
  path: string;
  name: string;
  staged: { token: string; size: number; sha256: string };
  mediaType: string;
  adminId: string;
  read: AccountantRead;
}

interface PendingExtract {
  path: string;
  name: string;
  bytes: Buffer;
  adminId: string;
  sha256: string;
}

/** Adds a ZIP's chosen files to their businesses (see the header), as Finance's signer, then ends the review. */
export async function addBatch(services: Services, burrowId: string, batchId: string): Promise<void> {
  await once(batchId, async () => {
    if (!(await financeEnabled(services.db, burrowId))) return;
    const row = await accountantBatchOf(services.db, burrowId, batchId);
    if (row?.status !== 'adding' || !row.manifest) return;
    const folders = new Map(row.manifest.folders.map((f) => [f.key, f]));
    const plan = new Map<string, { adminId: string; sha256: string }>();
    const shas = new Set<string>();
    for (const e of row.manifest.entries) {
      const folder = folders.get(e.folderKey);
      if (!chosen(e, folders) || !e.sha256 || !folder?.administrationId || shas.has(e.sha256)) continue;
      shas.add(e.sha256);
      plan.set(e.path, { adminId: folder.administrationId, sha256: e.sha256 });
    }
    const actorId = await financePrincipal.ensure(services, burrowId);
    const archive = financeArchive(services);
    const readers = accountantReaders();
    let pending: PendingExtract[] = [];
    let pendingBytes = 0;

    const flush = async () => {
      if (pending.length === 0) return;
      const chunk = pending;
      pending = [];
      pendingBytes = 0;

      // Stage the chunk in parallel so OS journal commits coalesce across files while keeping full fsync durability.
      const settled = await Promise.allSettled(
        chunk.map(async (item) => {
          const staged = await archive.stage([item.bytes], item.name);
          // The ZIP's file must be the one the owner reviewed.
          if (staged.staged.sha256 !== item.sha256) {
            await archive.discard(staged);
            return null;
          }
          return { item, staged };
        }),
      );
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) {
        // A file that couldn't be put aside (a full disk, say) isn't dropped: the ZIP stays being added and the
        // hourly round adds it again, keeping the files stored already once.
        await Promise.all(
          settled.flatMap((r) =>
            r.status === 'fulfilled' && r.value ? [archive.discard(r.value.staged)] : [],
          ),
        );
        throw failed.reason;
      }
      const stagedList = settled.map((r) => (r.status === 'fulfilled' ? r.value : null));

      const files: StoredFile[] = [];
      for (const entry of stagedList) {
        if (!entry) continue;
        const { item, staged } = entry;
        let read: AccountantRead;
        try {
          read = await readers.readFile({
            name: item.name,
            bytes: item.bytes,
            mediaType: staged.mediaType,
          });
        } catch (err) {
          services.log.warn(
            { err: loggedError(err), batchId },
            'finance: an accountant’s file could not be read',
          );
          read = unreadable();
        }
        files.push({
          path: item.path,
          name: item.name,
          staged: { token: staged.staged.token, size: staged.staged.size, sha256: staged.staged.sha256 },
          mediaType: staged.mediaType,
          adminId: item.adminId,
          read,
        });
      }
      if (files.length === 0) return;
      try {
        await services.pipeline.commit(
          financeAccountantBatchStore,
          { batchId, addedBy: row.decidedBy, files },
          { burrowId, actorId },
        );
      } finally {
        // Bytes stored are in the archive now; bytes not stored are dropped.
        await Promise.all(
          files.map((f) => archive.discard({ staged: f.staged, mediaType: f.mediaType, name: f.name })),
        );
      }
    };

    if (plan.size > 0)
      for await (const file of readers.zipFiles(batchPath(services, batchId), new Set(plan.keys()))) {
        const planned = plan.get(file.path);
        if (!planned) continue;
        const name = file.path.split('/').pop() ?? file.path;
        pending.push({
          path: file.path,
          name,
          bytes: file.bytes,
          adminId: planned.adminId,
          sha256: planned.sha256,
        });
        pendingBytes += file.bytes.length;
        if (pending.length >= STEP || pendingBytes >= STEP_BYTES) await flush();
      }
    await flush();
    await services.pipeline.commit(financeAccountantBatchFinish, { batchId }, { burrowId, actorId });
  });
}

export const financeAccountantBatchStore = financeCommand({
  name: 'finance_accountant_batch_store',
  schema: z.object({
    batchId: FinanceAccountantBatchId,
    addedBy: z.string().nullable(),
    files: z.custom<StoredFile[]>((v) => Array.isArray(v)),
  }),
  async apply(tx, ctx, input) {
    const [row] = await tx
      .select()
      .from(financeAccountantBatches)
      .where(
        and(
          eq(financeAccountantBatches.id, input.batchId),
          eq(financeAccountantBatches.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (row?.status !== 'adding') return { stored: 0 };
    if (input.files.length === 0) return { stored: 0 };
    const box = await readContext(tx, ctx.burrow.id);
    const docs = await storeDocuments(
      tx,
      ctx,
      input.files.map((f) => ({
        staged: { staged: f.staged, mediaType: f.mediaType, name: f.name },
        source: {
          kind: 'upload' as const,
          ref: {
            batchId: row.id,
            path: f.path,
            purpose: 'accountant',
            administrationId: f.adminId,
            ...ACCOUNTANT_SOURCE_GUARD,
          },
        },
      })),
    );
    const stored = await storeAccountantBatchFiles(
      tx,
      ctx,
      input.files.map((f, i) => ({
        documentId: (docs[i] as { document: { id: string } }).document.id,
        name: f.name,
        adminId: f.adminId,
        batchId: row.id,
        path: f.path,
        addedBy: input.addedBy,
        read: f.read,
      })),
      box,
    );
    await tx
      .update(financeAccountantBatches)
      .set({ added: row.added + stored, updatedAt: ctx.now })
      .where(eq(financeAccountantBatches.id, row.id));
    return { stored };
  },
});

export const financeAccountantBatchFinish = financeCommand({
  name: 'finance_accountant_batch_finish',
  schema: z.object({ batchId: FinanceAccountantBatchId }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAccountantBatches)
      .where(
        and(
          eq(financeAccountantBatches.id, input.batchId),
          eq(financeAccountantBatches.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (row?.status !== 'adding') return { added: 0 };
    const admins = await tx
      .selectDistinct({ adminId: financeAccountantFiles.adminId })
      .from(financeAccountantFiles)
      .where(eq(financeAccountantFiles.batchId, row.id));
    for (const a of admins) if (a.adminId) await regroupAccountant(tx, ctx, a.adminId);
    // What the review knew of the files left out goes with the ZIP, their folders' names too (a person's own folder is
    // named after them); the trail keeps the files that were added and their folders.
    const folders = new Map((row.manifest?.folders ?? []).map((f) => [f.key, f]));
    const kept = row.manifest?.entries.filter((e) => chosen(e, folders)) ?? [];
    const keptFolders = new Set(kept.map((e) => e.folderKey));
    const manifest = row.manifest
      ? { folders: row.manifest.folders.filter((f) => keptFolders.has(f.key)), entries: kept }
      : null;
    await tx
      .update(financeAccountantBatches)
      .set({ status: 'added', manifest, version: row.version + 1, updatedAt: ctx.now })
      .where(eq(financeAccountantBatches.id, row.id));
    const services = ctx.services;
    ctx.after(() => removeZip(services, row.id));
    await ctx.emit({
      type: 'finance.accountant_batch_added',
      kind: 'System',
      text: null,
      where: null,
      payload: { batchId: row.id, added: row.added },
    });
    for (const a of admins) publishFinanceChanged(ctx, ownerId, a.adminId, ['documents', 'reports']);
    if (admins.length === 0) publishFinanceChanged(ctx, ownerId, null, ['documents']);
    return { added: row.added };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// The hourly round: reviews not decided in time, work a restart left
// ---------------------------------------------------------------------------------------------------------------

export const financeAccountantBatchExpire = financeCommand({
  name: 'finance_accountant_batch_expire',
  schema: z.object({ batchId: FinanceAccountantBatchId }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAccountantBatches)
      .where(
        and(
          eq(financeAccountantBatches.id, input.batchId),
          eq(financeAccountantBatches.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!row || (row.status !== 'review' && row.status !== 'reading')) return { expired: false };
    if (row.expiresAt.getTime() > ctx.now.getTime()) return { expired: false };
    await tx
      .update(financeAccountantBatches)
      .set({ status: 'expired', manifest: null, version: row.version + 1, updatedAt: ctx.now })
      .where(eq(financeAccountantBatches.id, row.id));
    const services = ctx.services;
    ctx.after(() => removeZip(services, row.id));
    await ctx.emit({
      type: 'finance.accountant_batch_expired',
      kind: 'System',
      text: null,
      where: null,
      payload: { batchId: row.id },
    });
    publishFinanceChanged(ctx, ownerId, row.adminHint, ['documents']);
    return { expired: true };
  },
});

/** How long a review may stay `reading` or `adding` without a step before the round picks it up again. */
const RESUME_AFTER_MS = 15 * 60_000;

/** Expires reviews past their time, resumes work a restart left, removes ZIPs no review holds. */
export async function accountantBatchRound(services: Services, now: Date): Promise<void> {
  const due = await services.db
    .select({ id: financeAccountantBatches.id, burrowId: financeAccountantBatches.burrowId })
    .from(financeAccountantBatches)
    .where(
      and(
        inArray(financeAccountantBatches.status, ['review', 'reading']),
        lt(financeAccountantBatches.expiresAt, now),
      ),
    )
    .limit(200);
  for (const b of due) {
    try {
      const actorId = await financePrincipal.ensure(services, b.burrowId);
      await services.pipeline.commit(
        financeAccountantBatchExpire,
        { batchId: b.id },
        { burrowId: b.burrowId, actorId },
      );
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), batchId: b.id },
        'finance: an accountant’s ZIP did not expire',
      );
    }
  }
  const stuck = await services.db
    .select({
      id: financeAccountantBatches.id,
      burrowId: financeAccountantBatches.burrowId,
      status: financeAccountantBatches.status,
    })
    .from(financeAccountantBatches)
    .where(
      and(
        or(eq(financeAccountantBatches.status, 'reading'), eq(financeAccountantBatches.status, 'adding')),
        lt(financeAccountantBatches.updatedAt, new Date(now.getTime() - RESUME_AFTER_MS)),
      ),
    )
    .limit(20);
  for (const b of stuck) {
    try {
      if (b.status === 'reading') await reviewBatch(services, b.burrowId, b.id);
      else await addBatch(services, b.burrowId, b.id);
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), batchId: b.id },
        'finance: an accountant’s ZIP was not picked up',
      );
    }
  }
  await removeOrphanZips(services);
}

const ZIP_FILE = /^(fab_[A-Za-z0-9_-]{1,40})\.zip$/;

async function removeOrphanZips(services: Services): Promise<void> {
  const dir = batchDir(services);
  const names = await readdir(dir).catch(() => [] as string[]);
  const ids = names.flatMap((n) => ZIP_FILE.exec(n)?.[1] ?? []);
  if (ids.length === 0) return;
  const live = new Set(
    (
      await services.db
        .select({ id: financeAccountantBatches.id })
        .from(financeAccountantBatches)
        .where(
          and(
            inArray(financeAccountantBatches.id, ids),
            inArray(financeAccountantBatches.status, ['reading', 'review', 'adding']),
          ),
        )
    ).map((r) => r.id),
  );
  for (const id of ids) {
    if (live.has(id)) continue;
    const path = batchPath(services, id);
    // A ZIP moved in a moment ago may not have its review row yet.
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > RESUME_AFTER_MS) await rm(path, { force: true });
  }
}
