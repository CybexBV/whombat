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
import { type AccountantBusiness, accountantIsPersonal, accountantPlacement } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  dispatches,
  financeAccountantFacts,
  financeAccountantFiles,
  financeAccountantFindingMarks,
  financeAdministrations,
  financeDocumentPages,
  financeDocuments,
  financeDossierDocuments,
} from '../../db/schema/index';
import type { Services } from '../../services';
import { financeArchive } from '../archive';
import { dayIn } from '../dates';
import { emitFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeCommand, financeEnabled, publishFinanceChanged } from '../module';
import { financePrincipal } from '../principal';
import { accountantReadThread, stopAccountantFileReads } from './ai/consent';
import { accountantFindingsOf } from './findings';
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

function resolveReadFields(
  read: AccountantRead,
  chosen: string | null,
  box: ReadContext,
  ownersChoice: boolean,
) {
  // A reader marks words of a person's income tax in a file of another kind too (an Outlook mail about it). The
  // owner's word on what a file is took that mark off before here, unless a citizen service number named it. Any
  // paper of a person's income tax is theirs, whoever read it (an approval of it, the owner's own description).
  const personal =
    read.identifiers.privatePerson ||
    accountantIsPersonal(read) ||
    read.problems.some((p) => p.code === 'private_person');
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
    ...(personal && !read.problems.some((p) => p.code === 'private_person')
      ? [{ code: 'private_person' as const, at: null }]
      : []),
  ].slice(0, 20);
  const readState = readStateOf(read, adminId, personal, box.aiOn);
  const extraFacts = personal ? [] : submissionFacts(read);
  const facts = personal ? [] : [...read.facts, ...extraFacts].slice(0, FINANCE_ACCOUNTANT_FACTS_MAX);
  if (!personal && read.facts.length + extraFacts.length > FINANCE_ACCOUNTANT_FACTS_MAX)
    problems.push({ code: 'too_many_facts', at: null });
  return {
    personal,
    adminId,
    readState,
    facts,
    columns: {
      adminId,
      kind: read.kind,
      role: read.role,
      topic: read.topic,
      readSource: read.readSource,
      readState,
      periodFrom: read.period?.from ?? null,
      periodTo: read.period?.to ?? null,
      periodKey: null as string | null,
      fiscalYear: read.fiscalYear,
      groupId: null as string | null,
      supersededBy: null as string | null,
      reference: read.reference?.slice(0, 120) ?? null,
      stampedAt: read.stampedAt?.slice(0, 40) ?? null,
      // A person's own file keeps no numbers of it either: only that a citizen service number was in it.
      identifiers: personal
        ? { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: read.identifiers.privatePerson }
        : read.identifiers,
      problems: problems.slice(0, 20),
    },
  };
}

function factInsertRows(
  burrowId: string,
  fileId: string,
  facts: readonly AccountantFact[],
  now: Date,
): (typeof financeAccountantFacts.$inferInsert)[] {
  return facts.map((f) => ({
    burrowId,
    fileId,
    key: f.key,
    valueType: f.value.type,
    amount: f.value.type === 'amount' ? f.value.amount : null,
    currency: f.value.type === 'amount' ? f.value.currency : null,
    day: f.value.type === 'date' ? f.value.date : null,
    text: f.value.type === 'text' ? f.value.text : null,
    source: sourceOf(f),
    evidence: f.evidence,
    createdAt: now,
  }));
}

function pageInsertRows(
  burrowId: string,
  documentId: string,
  pages: readonly string[],
  now: Date,
): (typeof financeDocumentPages.$inferInsert)[] {
  return pages
    .slice(0, PAGES_MAX)
    .map((text, i) => ({ page: i + 1, text: text.replaceAll('\u0000', '').slice(0, PAGE_TEXT_MAX) }))
    .filter((p) => p.text.trim().length > 0)
    .map((p) => ({ burrowId, documentId, page: p.page, text: p.text, createdAt: now }));
}

/**
 * Writes a read into a file's row (see the header): where it goes, what it is, its facts and pages. The facts the rules
 * read are replaced; AI's and the owner's stay. Returns the business it is in now.
 */
export async function applyRead(
  tx: Tx,
  ctx: ApplyContext,
  row: AccountantFileRow,
  read: AccountantRead,
  chosen: string | null,
  box: ReadContext,
  /** The owner put the file in `chosen` themselves: their choice stands over what its numbers say. */
  ownersChoice = false,
): Promise<string | null> {
  const resolved = resolveReadFields(read, chosen, box, ownersChoice);
  // Read again and found a person's own: what an earlier read or AI kept of it goes too.
  if (resolved.personal) await forgetPersonalRead(tx, ctx, row);
  await tx
    .update(financeAccountantFiles)
    .set({
      ...resolved.columns,
      // Left its business (for instance a person's own file leaving a BV): the earlier placement no longer holds.
      ...(resolved.adminId === null || resolved.adminId !== row.adminId ? { placedAt: null } : {}),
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
  if (resolved.facts.length > 0)
    await tx
      .insert(financeAccountantFacts)
      .values(factInsertRows(ctx.burrow.id, row.id, resolved.facts, ctx.now));
  if (!resolved.personal && read.pages) await keepPages(tx, ctx, row.documentId, read.pages);
  // Its business lets AI read what the rules couldn't tell: start now rather than at the next round.
  if (resolved.readState === 'waits_for_ai')
    emitFinanceHook(ctx, 'accountantFileWaitsForAi', { burrowId: ctx.burrow.id, fileId: row.id });
  return resolved.adminId;
}

/**
 * Clears what was read from a file found to be a person's own (their income tax, a paper of it, or a file the owner
 * made private), whoever found it: the owner, AI or a later read. Its page text goes unless a dossier of the same
 * original reads it; its numbers go but whether a citizen service number was in it; its facts, AI's explanation, its
 * period key, filing reference, stamp and place in a filing go (keeping its period dates and fiscal year); a mark the
 * owner made on a finding that rested on it goes, since it keeps the figures that finding showed; and an AI reading of
 * it still waiting or running ends. Its original stays in the archive. What it is (`private_person`, income tax) is
 * the caller's to set, and keeps it from any model from then on (`accountantFileWantsAi`).
 *
 * Call it before the caller changes the row, so the findings that rested on the file are found as they were; the
 * caller sets the version and regroups.
 */
export async function forgetPersonalRead(tx: Tx, ctx: ApplyContext, file: AccountantFileRow): Promise<void> {
  const rested = await findingsRestingOn(tx, ctx, file);
  await stopAccountantFileReads(tx, ctx, file.id);
  // The runner empties a read's engine profile when it ends; the pointer to that session goes too.
  await tx
    .update(dispatches)
    .set({ providerSessionId: null })
    .where(
      and(
        eq(dispatches.burrowId, ctx.burrow.id),
        eq(dispatches.trigger, 'finance_read'),
        eq(dispatches.threadRootId, accountantReadThread(file.id)),
        isNotNull(dispatches.providerSessionId),
      ),
    );
  await tx.delete(financeAccountantFacts).where(eq(financeAccountantFacts.fileId, file.id));
  await dropUnusedPages(tx, ctx, [file.documentId]);
  if (file.adminId && rested.length > 0)
    await tx
      .delete(financeAccountantFindingMarks)
      .where(
        and(
          eq(financeAccountantFindingMarks.adminId, file.adminId),
          inArray(financeAccountantFindingMarks.key, rested),
        ),
      );
  await tx
    .update(financeAccountantFiles)
    .set({
      identifiers: {
        vatNumbers: [],
        rsins: [],
        kvks: [],
        names: [],
        privatePerson: file.identifiers.privatePerson,
      },
      explanation: null,
      groupId: null,
      supersededBy: null,
      periodKey: null,
      reference: null,
      stampedAt: null,
      aiRequestedAt: null,
      ...(file.readState === 'waits_for_ai' ? { readState: 'unread' as const } : {}),
      updatedAt: ctx.now,
    })
    .where(eq(financeAccountantFiles.id, file.id));
}

/** The keys of the findings of a file's business that rest on the file now. */
async function findingsRestingOn(tx: Tx, ctx: ApplyContext, file: AccountantFileRow): Promise<string[]> {
  if (!file.adminId || file.removedAt || file.privateAt) return [];
  // Only a file in a filing, or one waiting for its period, is any finding's.
  if (file.groupId === null && !file.problems.some((p) => p.code === 'ambiguous_period')) return [];
  const [admin] = await tx
    .select()
    .from(financeAdministrations)
    .where(
      and(eq(financeAdministrations.id, file.adminId), eq(financeAdministrations.burrowId, ctx.burrow.id)),
    );
  if (!admin) return [];
  const findings = await accountantFindingsOf(tx, admin, { today: dayIn(ctx.now, ctx.burrow.timeZone) });
  return findings.filter((f) => f.fileIds.includes(file.id)).map((f) => f.key);
}

/**
 * Removes the page text of originals nothing else reads: a dossier of the same original (an invoice or a mail read
 * from the same bytes) keeps its pages. One read as a dossier later has its text read again, as it isn't marked read.
 */
export async function dropUnusedPages(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  documentIds: readonly string[],
): Promise<void> {
  if (documentIds.length === 0) return;
  const held = new Set(
    (
      await tx
        .selectDistinct({ documentId: financeDossierDocuments.documentId })
        .from(financeDossierDocuments)
        .where(inArray(financeDossierDocuments.documentId, [...documentIds]))
    ).map((r) => r.documentId),
  );
  const unused = documentIds.filter((id) => !held.has(id));
  if (unused.length === 0) return;
  await tx
    .delete(financeDocumentPages)
    .where(
      and(eq(financeDocumentPages.burrowId, ctx.burrow.id), inArray(financeDocumentPages.documentId, unused)),
    );
  await tx
    .update(financeDocuments)
    .set({ textExtracted: false, updatedAt: ctx.now })
    .where(
      and(
        eq(financeDocuments.burrowId, ctx.burrow.id),
        inArray(financeDocuments.id, unused),
        eq(financeDocuments.textExtracted, true),
      ),
    );
}

/** A file's page texts for its document, unless its document has them already (read as a dossier's, say). */
async function keepPages(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  documentId: string,
  pages: readonly string[],
): Promise<void> {
  const rows = pageInsertRows(ctx.burrow.id, documentId, pages, ctx.now);
  if (rows.length > 0) await tx.insert(financeDocumentPages).values(rows).onConflictDoNothing();
  await tx
    .update(financeDocuments)
    .set({ textExtracted: true, pageCount: Math.min(pages.length, PAGES_MAX), updatedAt: ctx.now })
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.textExtracted, false)));
}

/**
 * Inserts a batch of newly added ZIP files directly with their already-computed reads (avoiding per-file dummy inserts,
 * immediate updates and empty fact deletes). Skips any document that already has a live accountant file row.
 */
export async function storeAccountantBatchFiles(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'actor' | 'background' | 'services'>,
  items: readonly {
    documentId: string;
    name: string;
    adminId: string | null;
    batchId: string;
    path: string;
    addedBy: string | null;
    read: AccountantRead;
  }[],
  box: ReadContext,
): Promise<number> {
  if (items.length === 0) return 0;
  const docIds = [...new Set(items.map((i) => i.documentId))];
  const live = new Set(
    (
      await tx
        .select({ documentId: financeAccountantFiles.documentId })
        .from(financeAccountantFiles)
        .where(
          and(
            eq(financeAccountantFiles.burrowId, ctx.burrow.id),
            inArray(financeAccountantFiles.documentId, docIds),
            isNull(financeAccountantFiles.removedAt),
          ),
        )
    ).map((r) => r.documentId),
  );

  const fileRows: (typeof financeAccountantFiles.$inferInsert)[] = [];
  const factRows: (typeof financeAccountantFacts.$inferInsert)[] = [];
  const pageRows: (typeof financeDocumentPages.$inferInsert)[] = [];
  const extractedDocs = new Map<string, number>();
  const personalDocs: string[] = [];
  const waitingForAi: string[] = [];

  for (const item of items) {
    if (live.has(item.documentId)) continue;
    live.add(item.documentId);
    const fileId = newId('financeAccountantFile');
    const resolved = resolveReadFields(item.read, item.adminId, box, false);
    fileRows.push({
      id: fileId,
      burrowId: ctx.burrow.id,
      documentId: item.documentId,
      batchId: item.batchId,
      path: item.path,
      name: item.name.slice(0, 255),
      ...resolved.columns,
      addedAt: ctx.now,
      addedBy: item.addedBy,
      updatedAt: ctx.now,
    });
    if (resolved.facts.length > 0) {
      factRows.push(...factInsertRows(ctx.burrow.id, fileId, resolved.facts, ctx.now));
    }
    if (resolved.personal) personalDocs.push(item.documentId);
    else if (item.read.pages) {
      pageRows.push(...pageInsertRows(ctx.burrow.id, item.documentId, item.read.pages, ctx.now));
      extractedDocs.set(item.documentId, Math.min(item.read.pages.length, PAGES_MAX));
    }
    if (resolved.readState === 'waits_for_ai') waitingForAi.push(fileId);
  }

  if (fileRows.length === 0) return 0;
  await tx.insert(financeAccountantFiles).values(fileRows);
  // A person's own original keeps no text, also none an earlier file of the same bytes left.
  await dropUnusedPages(tx, ctx, personalDocs);
  for (let i = 0; i < factRows.length; i += 500) {
    await tx.insert(financeAccountantFacts).values(factRows.slice(i, i + 500));
  }
  for (let i = 0; i < pageRows.length; i += 500) {
    await tx
      .insert(financeDocumentPages)
      .values(pageRows.slice(i, i + 500))
      .onConflictDoNothing();
  }
  if (extractedDocs.size > 0) {
    const nowIso = ctx.now.toISOString();
    const docValues = sql.join(
      [...extractedDocs].map(([id, pageCount]) => sql`(${id}::text, ${pageCount}::integer)`),
      sql`, `,
    );
    await tx.execute(sql`
      update finance_documents as d
      set text_extracted = true, page_count = v.page_count, updated_at = ${nowIso}::timestamptz
      from (values ${docValues}) as v(id, page_count)
      where d.id = v.id and d.text_extracted = false
    `);
  }
  for (const fileId of waitingForAi) {
    emitFinanceHook(ctx, 'accountantFileWaitsForAi', { burrowId: ctx.burrow.id, fileId });
  }
  return fileRows.length;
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
 * Reads one file still `reading` and stores what was read, as Finance's signer. `ownersChoice` or the file's
 * `placed_at` keeps the business the owner put it in over what its numbers say.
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
  if (found?.row.readState !== 'reading' || found.row.removedAt || found.row.privateAt) return false;
  let read: AccountantRead;
  try {
    const stream = await financeArchive(services).open(found.document.path);
    if (!stream) throw new Error('original missing');
    const bytes = await buffer(stream);
    read = await accountantReaders().readFile({
      name: found.row.name,
      bytes,
      mediaType: found.document.mediaType,
      // What the owner said it is: words of a person's income tax in it no longer keep it from being read.
      describedAs: found.row.readSource === 'owner' ? found.row.kind : undefined,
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
  return result.status === 'ok' && result.result.stored;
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
    // Read meanwhile by another round, removed or made private: nothing to do.
    if (row?.readState !== 'reading' || row.removedAt || row.privateAt) return { stored: false };
    const box = await readContext(tx, ctx.burrow.id);
    // What the owner said a file is stands over what the rules read: its facts are still read, as that kind. Taken for
    // a person's own by its words, it is one only while a citizen service number names it or the owner's kind is.
    const read: AccountantRead =
      row.readSource === 'owner'
        ? {
            ...input.read,
            kind: row.kind,
            topic: row.topic,
            role: row.role,
            readSource: 'owner',
            sure: true,
            problems: input.read.identifiers.privatePerson
              ? input.read.problems
              : input.read.problems.filter((p) => p.code !== 'private_person'),
          }
        : input.read;
    const ownersChoice = input.ownersChoice === true || row.placedAt !== null;
    const adminId = await applyRead(tx, ctx, row, read, row.adminId, box, ownersChoice);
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
        isNull(financeAccountantFiles.privateAt),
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
