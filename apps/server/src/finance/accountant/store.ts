/**
 * Keeping what was read in one of the accountant's files (docs/architecture/finance.md, “The accountant's documents”):
 * the business it goes to (the one chosen for it unless its numbers say otherwise, `accountantPlacement`), what it is,
 * its facts with where each stands and its pages' text for AI and quote checks. A person's own file keeps no facts, no
 * pages and no business but an eenmanszaak; a file the rules couldn't tell waits for AI only where its business allows
 * it.
 *
 * A file uploaded on its own (purpose `accountant`) gets its row as it is stored, still `reading`; Finance reads it in
 * the background and stores the read with its own signer (`finance_accountant_store_read`). A restart in between is
 * caught up by Finance's hourly round.
 */
import { buffer } from 'node:stream/consumers';
import {
  type AccountantFact,
  type AccountantFileProblem,
  type AccountantReadSource,
  type AccountantReadState,
  FINANCE_ACCOUNTANT_FACTS_MAX,
  FinanceAccountantFileId,
  newId,
} from '@whombat/core';
import { type AccountantBusiness, accountantKindIsPrivate, accountantPlacement } from '@whombat/core/finance';
import { and, eq, isNull, lt, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccountantFacts,
  financeAccountantFiles,
  financeAdministrations,
  financeDocumentPages,
  financeDocuments,
} from '../../db/schema/index';
import type { Services } from '../../services';
import { financeArchive } from '../archive';
import { emitFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeCommand, financeEnabled, publishFinanceChanged } from '../module';
import { financePrincipal } from '../principal';
import type { AccountantRead } from './formats/index';
import { regroupAccountant } from './group';
import { accountantReaders } from './readers';
import { type AccountantFileRow, accountantBusinesses, aiReadingByAdmin } from './rows';

/** The most text one page keeps. */
const PAGE_TEXT_MAX = 200_000;
/** The most pages a file keeps the text of. */
const PAGES_MAX = 500;

/** What a read becomes when the reader itself failed: the original kept, nothing known of it. */
export function unreadable(): AccountantRead {
  return {
    kind: 'other',
    topic: 'other',
    role: 'attachment',
    readSource: null,
    sure: false,
    period: null,
    fiscalYear: null,
    reference: null,
    stampedAt: null,
    identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
    facts: [],
    problems: [{ code: 'unreadable', at: null }],
    pages: null,
    submission: null,
  };
}

/** What a file's read says of the box: its businesses as numbers name them, which allow AI, which are eenmanszaken. */
export interface ReadContext {
  businesses: AccountantBusiness[];
  aiOn: ReadonlyMap<string, boolean>;
  soleTraders: ReadonlySet<string>;
}

export async function readContext(tx: Tx, burrowId: string): Promise<ReadContext> {
  const [businesses, aiOn, forms] = await Promise.all([
    accountantBusinesses(tx, burrowId),
    aiReadingByAdmin(tx, burrowId),
    tx
      .select({ id: financeAdministrations.id, formKind: financeAdministrations.formKind })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId)),
  ]);
  return {
    businesses,
    aiOn,
    soleTraders: new Set(forms.filter((f) => f.formKind === 'eenmanszaak').map((f) => f.id)),
  };
}

const REFUSED: ReadonlySet<string> = new Set(['unreadable', 'unsafe', 'too_large']);

/** How far reading got: refused, read, or (the rules couldn't tell) waiting for AI where the business allows it. */
export function readStateOf(
  read: Pick<AccountantRead, 'sure' | 'problems'>,
  adminId: string | null,
  personal: boolean,
  aiOn: ReadonlyMap<string, boolean>,
): AccountantReadState {
  if (read.problems.some((p) => REFUSED.has(p.code))) return 'refused';
  if (read.sure) return 'read';
  return adminId && !personal && aiOn.get(adminId) ? 'waits_for_ai' : 'unread';
}

/** The gateway's answer as facts, beside what the reader gave, so receipts compare like the rest. */
function submissionFacts(read: AccountantRead): AccountantFact[] {
  const s = read.submission;
  if (!s) return [];
  const evidence = (element: string): AccountantFact['evidence'] =>
    read.readSource === 'digipoort'
      ? { source: 'digipoort', element }
      : { source: 'text', page: null, quote: element };
  const given = new Set(read.facts.map((f) => f.key));
  const out: AccountantFact[] = [];
  const add = (key: string, text: string | null, element: string) => {
    if (text && !given.has(key))
      out.push({ key, value: { type: 'text', text: text.slice(0, 200) }, evidence: evidence(element) });
  };
  add('submission.status', s.status, 'status');
  add('submission.status_code', s.code, 'statuscode');
  add('submission.at', s.at, 'tijdstempelStatus');
  add('submission.reference', s.reference, 'kenmerk');
  add('submission.answers', s.answers, 'aanleverkenmerk');
  add('submission.kind', s.about, 'berichtsoort');
  return out;
}

function sourceOf(fact: AccountantFact): AccountantReadSource {
  return fact.evidence.source;
}

/**
 * Writes a read into a file's row (see the header): where it goes, what it is, its facts and pages. The facts the rules
 * read are replaced; AI's and the owner's stay. Returns the business it is in now.
 */
export async function applyRead(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'background' | 'services'>,
  row: AccountantFileRow,
  read: AccountantRead,
  chosen: string | null,
  box: ReadContext,
  /** The owner put the file in `chosen` themselves: their choice stands over what its numbers say. */
  ownersChoice = false,
): Promise<string | null> {
  const personal = read.identifiers.privatePerson || accountantKindIsPrivate(read.kind);
  const placed = personal
    ? chosen && box.soleTraders.has(chosen)
      ? { administrationId: chosen, problem: null }
      : { administrationId: null, problem: null }
    : ownersChoice && chosen
      ? { administrationId: chosen, problem: null }
      : accountantPlacement(read.identifiers, chosen, box.businesses);
  const adminId = placed.administrationId;
  const problems: AccountantFileProblem[] = [
    ...read.problems.map((p) => ({ code: p.code, at: p.at?.slice(0, 80) ?? null })),
    ...(placed.problem ? [{ code: placed.problem, at: null }] : []),
    ...(personal ? [{ code: 'private_person' as const, at: null }] : []),
  ].slice(0, 20);
  const readState = readStateOf(read, adminId, personal, box.aiOn);
  const facts = personal
    ? []
    : [...read.facts, ...submissionFacts(read)].slice(0, FINANCE_ACCOUNTANT_FACTS_MAX);
  if (!personal && read.facts.length + submissionFacts(read).length > FINANCE_ACCOUNTANT_FACTS_MAX)
    problems.push({ code: 'too_many_facts', at: null });
  await tx
    .update(financeAccountantFiles)
    .set({
      adminId,
      kind: read.kind,
      role: read.role,
      topic: read.topic,
      readSource: read.readSource,
      readState,
      periodFrom: read.period?.from ?? null,
      periodTo: read.period?.to ?? null,
      periodKey: null,
      fiscalYear: read.fiscalYear,
      groupId: null,
      supersededBy: null,
      reference: read.reference?.slice(0, 120) ?? null,
      stampedAt: read.stampedAt?.slice(0, 40) ?? null,
      identifiers: read.identifiers,
      problems: problems.slice(0, 20),
      version: row.version + 1,
      updatedAt: ctx.now,
    })
    .where(eq(financeAccountantFiles.id, row.id));
  // What the rules read replaces what they read before; AI's facts and the owner's stay with the file.
  await tx
    .delete(financeAccountantFacts)
    .where(
      and(
        eq(financeAccountantFacts.fileId, row.id),
        notInArray(financeAccountantFacts.source, ['ai', 'owner']),
      ),
    );
  if (facts.length > 0)
    await tx.insert(financeAccountantFacts).values(
      facts.map((f) => ({
        burrowId: ctx.burrow.id,
        fileId: row.id,
        key: f.key,
        valueType: f.value.type,
        amount: f.value.type === 'amount' ? f.value.amount : null,
        currency: f.value.type === 'amount' ? f.value.currency : null,
        day: f.value.type === 'date' ? f.value.date : null,
        text: f.value.type === 'text' ? f.value.text : null,
        source: sourceOf(f),
        evidence: f.evidence,
        createdAt: ctx.now,
      })),
    );
  if (!personal && read.pages) await keepPages(tx, ctx, row.documentId, read.pages);
  // Its business lets AI read what the rules couldn't tell: start now rather than at the next round.
  if (readState === 'waits_for_ai')
    emitFinanceHook(ctx, 'accountantFileWaitsForAi', { burrowId: ctx.burrow.id, fileId: row.id });
  return adminId;
}

/** A file's page texts for its document, unless its document has them already (read as a dossier's, say). */
async function keepPages(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  documentId: string,
  pages: readonly string[],
): Promise<void> {
  const rows = pages
    .slice(0, PAGES_MAX)
    .map((text, i) => ({ page: i + 1, text: text.replaceAll('\u0000', '').slice(0, PAGE_TEXT_MAX) }))
    .filter((p) => p.text.trim().length > 0)
    .map((p) => ({ burrowId: ctx.burrow.id, documentId, page: p.page, text: p.text, createdAt: ctx.now }));
  if (rows.length > 0) await tx.insert(financeDocumentPages).values(rows).onConflictDoNothing();
  await tx
    .update(financeDocuments)
    .set({ textExtracted: true, pageCount: Math.min(pages.length, PAGES_MAX), updatedAt: ctx.now })
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.textExtracted, false)));
}

/** A new file row for a stored document, still to be read: in the business it was added in, until its read says. */
export async function newAccountantFile(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'actor'>,
  input: {
    documentId: string;
    name: string;
    adminId: string | null;
    batchId?: string;
    path?: string;
    /** Who added it: the owner who pressed Add, when Finance's signer stores it for them. */
    addedBy?: string | null;
  },
): Promise<AccountantFileRow | null> {
  const [live] = await tx
    .select({ id: financeAccountantFiles.id })
    .from(financeAccountantFiles)
    .where(
      and(
        eq(financeAccountantFiles.burrowId, ctx.burrow.id),
        eq(financeAccountantFiles.documentId, input.documentId),
        isNull(financeAccountantFiles.removedAt),
      ),
    );
  // The same bytes are one live file on the box: adding them again adds nothing.
  if (live) return null;
  const [row] = await tx
    .insert(financeAccountantFiles)
    .values({
      id: newId('financeAccountantFile'),
      burrowId: ctx.burrow.id,
      adminId: input.adminId,
      documentId: input.documentId,
      batchId: input.batchId ?? null,
      path: input.path ?? null,
      name: input.name.slice(0, 255),
      kind: 'other',
      role: 'attachment',
      topic: 'other',
      readSource: null,
      readState: 'reading',
      identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
      problems: [],
      addedAt: ctx.now,
      addedBy: input.addedBy === undefined ? ctx.actor.id : input.addedBy,
      updatedAt: ctx.now,
    })
    .returning();
  return row ?? null;
}

/**
 * A document uploaded as one of the accountant's (inside `finance_store_upload`): its row, read after the commit.
 * The business it was uploaded in is the choice its read starts from.
 */
export async function addAccountantUpload(
  tx: Tx,
  ctx: ApplyContext,
  input: { documentId: string; name: string; adminId: string | null },
): Promise<void> {
  const row = await newAccountantFile(tx, ctx, input);
  if (!row) return;
  await ctx.emit({
    type: 'finance.accountant_file_added',
    kind: 'System',
    text: null,
    where: null,
    payload: { fileId: row.id, documentId: input.documentId },
  });
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.background(
    'finance accountant file read',
    async () => {
      try {
        await readAccountantUpload(services, burrowId, row.id);
      } catch (err) {
        services.log.warn(
          { err: loggedError(err), fileId: row.id },
          'finance: an accountant’s file was not read',
        );
      }
    },
    `finance-accountant:${row.id}`,
  );
}

/**
 * Reads one file still `reading` and stores what was read, as Finance's signer. `ownersChoice`: the owner put it in its
 * business themselves (a file they had made private), so it stays there.
 */
export async function readAccountantUpload(
  services: Services,
  burrowId: string,
  fileId: string,
  ownersChoice = false,
): Promise<boolean> {
  if (!(await financeEnabled(services.db, burrowId))) return false;
  const [found] = await services.db
    .select({ row: financeAccountantFiles, document: financeDocuments })
    .from(financeAccountantFiles)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeAccountantFiles.documentId))
    .where(and(eq(financeAccountantFiles.id, fileId), eq(financeAccountantFiles.burrowId, burrowId)));
  if (found?.row.readState !== 'reading' || found.row.removedAt) return false;
  let read: AccountantRead;
  try {
    const stream = await financeArchive(services).open(found.document.path);
    if (!stream) throw new Error('original missing');
    const bytes = await buffer(stream);
    read = await accountantReaders().readFile({
      name: found.row.name,
      bytes,
      mediaType: found.document.mediaType,
    });
  } catch (err) {
    services.log.warn({ err: loggedError(err), fileId }, 'finance: an accountant’s file could not be read');
    read = unreadable();
  }
  const actorId = await financePrincipal.ensure(services, burrowId);
  const result = await services.pipeline.commit(
    financeAccountantStoreRead,
    { fileId, read, ownersChoice },
    { burrowId, actorId },
  );
  return result.status === 'ok';
}

export const financeAccountantStoreRead = financeCommand({
  name: 'finance_accountant_store_read',
  schema: z.object({
    fileId: FinanceAccountantFileId,
    read: z.custom<AccountantRead>((v) => typeof v === 'object' && v !== null),
    ownersChoice: z.boolean().optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAccountantFiles)
      .where(
        and(eq(financeAccountantFiles.id, input.fileId), eq(financeAccountantFiles.burrowId, ctx.burrow.id)),
      )
      .for('update');
    // Read meanwhile by another round, or removed: nothing to do.
    if (row?.readState !== 'reading' || row.removedAt) return { stored: false };
    const box = await readContext(tx, ctx.burrow.id);
    const adminId = await applyRead(tx, ctx, row, input.read, row.adminId, box, input.ownersChoice === true);
    for (const id of new Set([row.adminId, adminId])) if (id) await regroupAccountant(tx, ctx, id);
    await ctx.emit({
      type: 'finance.accountant_file_read',
      kind: 'System',
      text: null,
      where: null,
      payload: { fileId: row.id, held: adminId === null, facts: input.read.facts.length },
    });
    publishFinanceChanged(ctx, ownerId, adminId, ['documents', 'reports']);
    return { stored: true };
  },
});

/** How long a file may stay `reading` before the hourly round reads it again (a restart in between). */
const STUCK_MS = 10 * 60_000;

/** Reads the uploaded files a restart left `reading`; returns how many were read. */
export async function readStuckAccountantFiles(services: Services, now: Date): Promise<number> {
  const stuck = await services.db
    .select({ id: financeAccountantFiles.id, burrowId: financeAccountantFiles.burrowId })
    .from(financeAccountantFiles)
    .where(
      and(
        eq(financeAccountantFiles.readState, 'reading'),
        isNull(financeAccountantFiles.removedAt),
        lt(financeAccountantFiles.updatedAt, new Date(now.getTime() - STUCK_MS)),
      ),
    )
    .limit(200);
  let read = 0;
  for (const f of stuck) {
    try {
      if (await readAccountantUpload(services, f.burrowId, f.id)) read++;
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), fileId: f.id },
        'finance: an accountant’s file was not read',
      );
    }
  }
  return read;
}
