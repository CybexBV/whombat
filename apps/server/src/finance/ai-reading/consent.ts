/**
 * The owner's consent to one Finance AI read, checked whenever it matters (docs/decisions/finance.md): before the turn
 * starts, before each file of the document goes to the runner, and before what the model reported counts. Once routed,
 * the dossier's own business governs; while waiting for a business, every business its source serves must have AI
 * reading on with the same model and route. Changing any governing business's choice stops active reads
 * (`stopAiReads`), and every read that ends without a report ends the same way (`endAiReads`).
 */
import {
  type AgentProvider,
  type DossierStatus,
  type FinanceAiModelWhere,
  type FinanceAiReadingSetting,
  type FinanceAiReadProblem,
  type FinanceDate,
  type JsonObject,
  sameAiRoute,
} from '@whombat/core';
import { administrationMayOwnOn, requiredMissing } from '@whombat/core/finance';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  dispatches,
  financeAdministrations,
  financeAiReads,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { interruptActivity, publishDispatch } from '../../runtime/activity';
import { meantForDossier } from '../documents/intake';
import { sourcesToday } from '../documents/sources-today';
import type { DossierRow } from '../documents/views';
import { financeEnabled } from '../module';
import { disposeReadScan } from './scan-cache';

export type FinanceAiReadRow = typeof financeAiReads.$inferSelect;

/** Statuses that never run AI reading. */
export const SKIP_STATUSES: ReadonlySet<DossierStatus> = new Set([
  'booked',
  'proposed',
  'not_invoice',
  'duplicate',
]);

/**
 * Whether a dossier needs AI reading automatically when its business has AI reading turned on:
 * - A receipt photo or receipt PDF missing required receipt fields (and without an owner-typed receipt yet).
 * - A document the PDF reader couldn't read (`problem === 'no_text'`), or a PDF whose deterministic reader left
 *   any required invoice field missing (`requiredMissing`: document type, invoice number, issue date, currency,
 *   total, or supplier name).
 */
export function dossierNeedsAutoAiRead(row: DossierRow): boolean {
  if (SKIP_STATUSES.has(row.status as DossierStatus) || row.privateAt || row.setAsideAt) return false;
  if (row.receipt) return false;
  if (row.aiRead?.status === 'reading' || row.aiRead?.status === 'done') return false;
  if (Object.values(row.evidence).some((e) => e.source === 'ubl' || e.source === 'person')) return false;

  if (row.kind === 'receipt') {
    if (row.problem === 'no_text') return true;
    if (row.problem !== null) return false;
    return requiredMissing({ ...row.fields, documentType: 'receipt' }).length > 0;
  }
  if (row.problem === 'no_text') return true;
  if (row.problem !== null) return false;
  // A PDF that had text, yet the PDF reader left a required invoice field missing.
  return row.extractorVersion?.startsWith('pdf-') === true && requiredMissing(row.fields).length > 0;
}

/**
 * Whether a dossier counts as waiting for AI reading on the owner's tap: eligible under `dossierNeedsAutoAiRead`, and
 * not previously rejected as an unsupported file format (retrying that file would only fail the same way).
 */
export function dossierNeedsWaitingAiRead(row: DossierRow): boolean {
  if (row.aiRead?.status === 'failed' && row.aiRead.problem === 'unsupported_file') return false;
  return dossierNeedsAutoAiRead(row);
}

/** Whether the owner asked for this read themselves (*Read with AI*), as the dossier's own read state says (pure). */
export function readAskedByOwner(
  read: Pick<FinanceAiReadRow, 'startedAt'>,
  dossier: Pick<DossierRow, 'aiRead'>,
): boolean {
  return dossier.aiRead?.askedByOwner === true && dossier.aiRead.startedAt === read.startedAt.toISOString();
}

/**
 * Whether a read asked for earlier may still take its document to the model, or have its report count, now (pure;
 * a save that makes it false ends the read at once): the owner asked for it
 * themselves, the dossier is as it was when the read was asked for, or it still waits for reading the way Finance reads
 * one by itself (its own read left aside). A read Finance asked for of a document the owner filled in meanwhile, or that
 * a UBL copy or reading it again completed, waits for nothing any more: it isn't sent. The owner's own ask stands
 * whatever changed (routing it, linking a credit note, their own edits): they asked for it with the document as it is.
 */
export function readStillWanted(read: Pick<FinanceAiReadRow, 'startedAt'>, dossier: DossierRow): boolean {
  if (readAskedByOwner(read, dossier)) return true;
  if (dossier.updatedAt.getTime() <= read.startedAt.getTime()) return true;
  return dossierNeedsAutoAiRead({ ...dossier, aiRead: null });
}

/**
 * Which disjoint waiting bucket a dossier belongs to for Settings' breakdown:
 * - `unreadable`: scan or photo without a text layer (`problem === 'no_text'`);
 * - `noSupplier`: readable document with no supplier name extracted;
 * - `missingFields`: readable document with a supplier name that is still missing another required field.
 */
export function waitingCategoryOf(
  row: Pick<DossierRow, 'problem' | 'fields'>,
): 'unreadable' | 'noSupplier' | 'missingFields' {
  if (row.problem === 'no_text') return 'unreadable';
  if (!row.fields.supplier.name) return 'noSupplier';
  return 'missingFields';
}

/**
 * Sorted, unique business ids whose consent governs a dossier, derived purely from its `adminId` and its dossier-meant
 * sources:
 * - Once routed (`adminId` set), that business alone governs.
 * - While unrouted (`adminId === null`): explicit upload business id(s) govern when present; otherwise every mail
 *   source must name a non-empty `adminIds` list, and all businesses served across those mail sources govern together.
 *   Any mail source without `adminIds`, or an unpinned upload with no mail sources, yields `[]` (no consent).
 */
export function governingAdminIdsFromSources(
  adminId: string | null,
  sources: readonly { source: string; sourceRef: JsonObject }[],
): string[] {
  if (adminId) return [adminId];
  const relevant = sources.filter(meantForDossier);
  const uploadAdmins = new Set<string>();
  for (const s of relevant) {
    if (s.source === 'upload' && typeof s.sourceRef.administrationId === 'string') {
      uploadAdmins.add(s.sourceRef.administrationId);
    }
  }
  if (uploadAdmins.size > 0) return [...uploadAdmins].sort();

  const mailSources = relevant.filter((s) => s.source === 'mail');
  if (mailSources.length === 0) return [];
  const mailAdmins = new Set<string>();
  for (const s of mailSources) {
    const raw = s.sourceRef.adminIds;
    if (!Array.isArray(raw)) return [];
    const valid = raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
    if (valid.length === 0) return [];
    for (const id of valid) mailAdmins.add(id);
  }
  return [...mailAdmins].sort();
}

/**
 * The businesses whose consent governs a dossier on the document's day (pure; the one rule for the document's page,
 * Settings' waiting count and every read): the routed business alone, or every business its sources serve
 * (`governingAdminIdsFromSources`) except one that stopped before the document's known day. A business stopped by then
 * can't be the buyer, so its AI reading setting doesn't hold the document back; when every business the source serves
 * stopped by then, nobody can consent. An undated document keeps the stopped ones (`administrationMayOwnOn`): it may be
 * a stopped business's last invoice whose day nobody could read. A business `admins` doesn't know stays in, and counts
 * as off.
 */
export function governingAdminIdsOn(
  row: { adminId: string | null; fields: { issueDate: FinanceDate | null } },
  sources: readonly { source: string; sourceRef: JsonObject }[],
  admins: ReadonlyMap<string, { endedOn: FinanceDate | null }>,
): string[] {
  if (row.adminId) return [row.adminId];
  const day = row.fields.issueDate ?? null;
  return governingAdminIdsFromSources(null, sources).filter((id) => {
    const admin = admins.get(id);
    return !admin || administrationMayOwnOn(admin, day);
  });
}

/**
 * Resolves every governing business id for a dossier (`governingAdminIdsOn`), as stored right now: a mail source serves
 * the businesses its folder serves today (`sourcesToday`), as routing reads it, so a business the owner added to the
 * folder after the document came in governs too.
 */
export async function governingAdminIdsOf(
  tx: Db | Tx,
  row: Pick<DossierRow, 'id' | 'adminId'>,
): Promise<string[]> {
  if (row.adminId) return [row.adminId];
  const sources = await sourcesToday(tx, row.id);
  const served = governingAdminIdsFromSources(null, sources);
  if (served.length === 0) return served;
  const [[dossier], admins] = await Promise.all([
    tx.select({ fields: financeDossiers.fields }).from(financeDossiers).where(eq(financeDossiers.id, row.id)),
    tx
      .select({ id: financeAdministrations.id, endedOn: financeAdministrations.endedOn })
      .from(financeAdministrations)
      .where(inArray(financeAdministrations.id, served)),
  ]);
  return governingAdminIdsOn(
    { adminId: null, fields: { issueDate: dossier?.fields.issueDate ?? null } },
    sources,
    new Map(admins.map((a) => [a.id, a])),
  );
}

/** Resolves the unambiguous single business id governing a dossier, or null when unrouted with zero or several. */
export async function governingAdminIdOf(
  tx: Db | Tx,
  row: Pick<DossierRow, 'id' | 'adminId'>,
): Promise<string | null> {
  const ids = await governingAdminIdsOf(tx, row);
  return ids.length === 1 ? (ids[0] ?? null) : null;
}

/** Result of evaluating AI-reading consent across one or more governing businesses. */
export type AiConsentEvaluation =
  | {
      kind: 'consented';
      adminIds: string[];
      /** Canonical first sorted governing business id, stored on `finance_ai_reads.admin_id`. */
      anchorAdminId: string;
      provider: AgentProvider;
      model: string;
      where: FinanceAiModelWhere | null;
    }
  | { kind: 'no_source' }
  | {
      kind: 'off';
      adminIds: string[];
      offAdminIds: string[];
      onAdminIds: string[];
    }
  | {
      kind: 'differs';
      adminIds: string[];
    };

/**
 * Evaluates whether a set of governing businesses all consent to AI reading with the exact same provider, model and
 * consented route (`sameAiRoute`). Pure.
 */
export function evaluateAiConsent(
  governingIds: readonly string[],
  adminsById: ReadonlyMap<string, { id: string; aiReading: FinanceAiReadingSetting | null }>,
): AiConsentEvaluation {
  if (governingIds.length === 0) return { kind: 'no_source' };
  const adminIds = [...governingIds];
  const offAdminIds: string[] = [];
  const onAdminIds: string[] = [];
  const enabledSettings: FinanceAiReadingSetting[] = [];
  for (const id of adminIds) {
    const setting = adminsById.get(id)?.aiReading ?? null;
    if (!setting?.enabled || !setting.provider || !setting.model) {
      offAdminIds.push(id);
    } else {
      onAdminIds.push(id);
      enabledSettings.push(setting);
    }
  }
  if (offAdminIds.length > 0) return { kind: 'off', adminIds, offAdminIds, onAdminIds };
  const first = enabledSettings[0];
  if (!first?.provider || !first.model)
    return { kind: 'off', adminIds, offAdminIds: adminIds, onAdminIds: [] };
  if (adminIds.length === 1) {
    return {
      kind: 'consented',
      adminIds,
      anchorAdminId: adminIds[0] as string,
      provider: first.provider,
      model: first.model,
      where: first.where ?? null,
    };
  }
  for (const setting of enabledSettings.slice(1)) {
    if (
      setting.provider !== first.provider ||
      setting.model !== first.model ||
      !sameAiRoute(first.where, setting.where)
    ) {
      return { kind: 'differs', adminIds };
    }
  }
  // Every shared business must have agreed to a concrete route; legacy settings without `where` cannot share consent.
  if (!first.where) return { kind: 'differs', adminIds };
  return {
    kind: 'consented',
    adminIds,
    anchorAdminId: adminIds[0] as string,
    provider: first.provider,
    model: first.model,
    where: first.where,
  };
}

/** Evaluates AI-reading consent for one dossier against the box's administrations as stored right now. */
export async function resolveDossierAiConsent(
  tx: Db | Tx,
  burrowId: string,
  row: Pick<DossierRow, 'id' | 'adminId'>,
): Promise<AiConsentEvaluation> {
  const governing = await governingAdminIdsOf(tx, row);
  if (governing.length === 0) return { kind: 'no_source' };
  const rows = await tx
    .select({ id: financeAdministrations.id, aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, governing)));
  return evaluateAiConsent(governing, new Map(rows.map((a) => [a.id, a])));
}

/**
 * The base currency for an AI read's governing business(es): that business's currency when single or shared alike, else
 * `'EUR'` when a shared mail folder spans businesses with different base currencies.
 */
export async function baseCurrencyOfAdmins(
  tx: Db | Tx,
  burrowId: string,
  adminIds: readonly string[],
): Promise<string> {
  if (adminIds.length === 0) return 'EUR';
  const rows = await tx
    .select({ baseCurrency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(
      and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, [...adminIds])),
    );
  const currencies = new Set(rows.map((r) => r.baseCurrency));
  return currencies.size === 1 ? ([...currencies][0] ?? 'EUR') : 'EUR';
}

/** Picks the primary readable image or PDF from an ordered list of a dossier's attached documents (never XML/UBL). */
export function pickReadableDocument(
  docs: readonly { id: string; mediaType: string; role: string }[],
): { id: string; mediaType: string } | null {
  // If a UBL copy is already on this dossier, deterministic UBL wins — no AI reading.
  if (docs.some((d) => d.role === 'ubl' || d.mediaType.toLowerCase().includes('xml'))) return null;
  const hit = docs.find((d) => {
    const mt = d.mediaType.toLowerCase();
    return mt.startsWith('image/') || mt === 'application/pdf';
  });
  return hit ? { id: hit.id, mediaType: hit.mediaType } : null;
}

/** Picks the primary readable image or PDF document attached to a dossier (never XML/UBL). */
export async function readableDocumentOf(
  tx: Db | Tx,
  dossierId: string,
): Promise<{ id: string; mediaType: string } | null> {
  const docs = await tx
    .select({
      id: financeDocuments.id,
      mediaType: financeDocuments.mediaType,
      role: financeDossierDocuments.role,
    })
    .from(financeDossierDocuments)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .where(eq(financeDossierDocuments.dossierId, dossierId))
    .orderBy(asc(financeDossierDocuments.createdAt), asc(financeDocuments.id));
  return pickReadableDocument(docs);
}

/**
 * Why this read may not go on now, or null when it may: `stopped` (the read ended, Finance or the business's AI reading
 * is off, another model was picked, the dossier moved to another business, was made private or finished, its receipt
 * was typed, or the document left it), `route_changed` (where the model runs is not where the owner agreed a document goes), or
 * `provider_not_ready` (the model can't be reached where it is set up). `route` is where a document would go right now
 * (`currentAiRoute`), worked out outside the transaction.
 */
export async function aiReadRefusal(
  db: Db | Tx,
  read: FinanceAiReadRow,
  route: FinanceAiModelWhere | null,
): Promise<FinanceAiReadProblem | null> {
  if (read.state !== 'reading') return 'stopped';
  if (!(await financeEnabled(db, read.burrowId))) return 'stopped';
  const [[dossier], [attached]] = await Promise.all([
    db
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        status: financeDossiers.status,
        privateAt: financeDossiers.privateAt,
        setAsideAt: financeDossiers.setAsideAt,
        receipt: financeDossiers.receipt,
      })
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, read.dossierId), eq(financeDossiers.burrowId, read.burrowId))),
    db
      .select({ documentId: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .where(
        and(
          eq(financeDossierDocuments.dossierId, read.dossierId),
          eq(financeDossierDocuments.documentId, read.documentId),
        ),
      )
      .limit(1),
  ]);
  // A typed receipt is what the owner says it is: nothing more of it goes to a model.
  if (
    !dossier ||
    !attached ||
    dossier.privateAt ||
    dossier.setAsideAt ||
    dossier.receipt !== null ||
    SKIP_STATUSES.has(dossier.status as DossierStatus)
  )
    return 'stopped';
  const governing = await governingAdminIdsOf(db, dossier);
  if (governing.length === 0 || !governing.includes(read.adminId)) return 'stopped';
  const adminRows = await db
    .select({ id: financeAdministrations.id, aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(
      and(eq(financeAdministrations.burrowId, read.burrowId), inArray(financeAdministrations.id, governing)),
    );
  const byId = new Map(adminRows.map((a) => [a.id, a]));
  for (const id of governing) {
    const setting = byId.get(id)?.aiReading;
    if (!setting?.enabled || setting.provider !== read.provider || setting.model !== read.model)
      return 'stopped';
    if (!read.route || !sameAiRoute(setting.where, read.route)) return 'route_changed';
  }
  if (!route) return 'provider_not_ready';
  if (!sameAiRoute(route, read.route)) return 'route_changed';
  return null;
}

/**
 * Whether a business's AI reading setting still allows a read (pure): on, with the read's provider and model, and
 * agreed to the place the read goes.
 */
export function settingAllowsRead(
  setting: FinanceAiReadingSetting | null | undefined,
  read: Pick<FinanceAiReadRow, 'provider' | 'model' | 'route'>,
): boolean {
  return (
    setting?.enabled === true &&
    setting.provider === read.provider &&
    setting.model === read.model &&
    read.route !== null &&
    sameAiRoute(setting.where, read.route)
  );
}

/**
 * Hands the reads going on of a dossier that waited for its business to the business it now goes to, when that business
 * was one whose consent the read went with and it still reads with the read's model and place: it agreed to this read
 * already, so giving the document to it rather than to the business the read was recorded under doesn't stop the read.
 * Called before the dossier is written, while it still waits, so its sources decide as they did for the read. A read
 * the business can't take stays as it is, for the move to stop it. Returns the reads handed over.
 */
export async function handWaitingReadsTo(
  tx: Tx,
  burrowId: string,
  dossierId: string,
  adminId: string,
): Promise<string[]> {
  const reads = await tx
    .select()
    .from(financeAiReads)
    .where(
      and(
        eq(financeAiReads.burrowId, burrowId),
        eq(financeAiReads.dossierId, dossierId),
        eq(financeAiReads.state, 'reading'),
        ne(financeAiReads.adminId, adminId),
      ),
    );
  if (reads.length === 0) return [];
  const governing = await governingAdminIdsOf(tx, { id: dossierId, adminId: null });
  if (!governing.includes(adminId)) return [];
  const [admin] = await tx
    .select({ aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  const handed = reads
    .filter((read) => governing.includes(read.adminId) && settingAllowsRead(admin?.aiReading, read))
    .map((read) => read.id);
  if (handed.length > 0)
    await tx.update(financeAiReads).set({ adminId }).where(inArray(financeAiReads.id, handed));
  return handed;
}

/**
 * Cancels the turns of reads that end while still queued or running, wherever they are: a model still working is
 * stopped. Turns that ended already are left as they are. `error` says why on the turn: `stopped` when the owner's
 * consent ended it. Returns the turns it cancelled.
 */
export async function cancelReadTurns(
  tx: Tx,
  ctx: ApplyContext,
  dispatchIds: readonly string[],
  error: 'stopped' | 'timed_out' | 'waited' = 'stopped',
): Promise<(typeof dispatches.$inferSelect)[]> {
  if (dispatchIds.length === 0) return [];
  const stopped = await tx
    .update(dispatches)
    .set({ state: 'cancelled', cancelReason: 'cancelled', error, finishedAt: ctx.now })
    .where(
      and(
        inArray(dispatches.id, [...dispatchIds]),
        inArray(dispatches.state, ['queued', 'claimed', 'running']),
      ),
    )
    .returning();
  const live = stopped.filter((d) => d.claimedAt !== null).map((d) => d.id);
  if (live.length > 0) await interruptActivity(tx, ctx, live, ctx.now);
  for (const row of stopped) publishDispatch(ctx, row);
  const services = ctx.services;
  ctx.after(async () => {
    for (const row of stopped) services.runtime.stopThinking(row);
  });
  return stopped;
}

/**
 * The one way a Finance read ends without a report — switched off, another model, moved, private, put aside, timed out,
 * its turn ended, or refused at its start or at a file: its turn is cancelled if it is still queued or running (a model
 * still working is stopped) unless the caller ends it itself (`turns: false`), the read fails with its problem, its
 * dossier says so unless the caller writes the dossier itself (`dossiers: false`), the read's scan is forgotten, and a
 * `finance.ai_read_failed` event says which read and why (never what was in the document). Returns the dossiers it
 * touched.
 */
export async function endAiReads(
  tx: Tx,
  ctx: ApplyContext,
  ends: readonly { read: FinanceAiReadRow; problem: FinanceAiReadProblem }[],
  options: { dossiers?: boolean; turns?: boolean } = {},
): Promise<string[]> {
  if (ends.length === 0) return [];
  const dispatchIds =
    options.turns === false ? [] : ends.map((e) => e.read.dispatchId).filter((id): id is string => !!id);
  await cancelReadTurns(tx, ctx, dispatchIds);
  for (const { read, problem } of ends) {
    await tx
      .update(financeAiReads)
      .set({ state: 'failed', problem, finishedAt: ctx.now })
      .where(eq(financeAiReads.id, read.id));
    await ctx.emit({
      type: 'finance.ai_read_failed',
      kind: 'System',
      text: null,
      where: null,
      payload: { aiReadId: read.id, dossierId: read.dossierId, problem },
    });
  }
  ctx.after(async () => {
    for (const { read } of ends) disposeReadScan(read.id);
  });
  const dossierIds = [...new Set(ends.map((e) => e.read.dossierId))];
  if (options.dossiers === false) return dossierIds;
  for (const dossierId of dossierIds) {
    const problem = ends.find((e) => e.read.dossierId === dossierId)?.problem ?? 'stopped';
    const [d] = await tx
      .select()
      .from(financeDossiers)
      .where(eq(financeDossiers.id, dossierId))
      .for('update');
    if (d?.aiRead?.status !== 'reading') continue;
    await tx
      .update(financeDossiers)
      .set({
        aiRead: { ...d.aiRead, status: 'failed', problem, finishedAt: ctx.now.toISOString() },
        version: d.version + 1,
        updatedAt: ctx.now,
      })
      .where(eq(financeDossiers.id, d.id));
  }
  return dossierIds;
}

/**
 * Stops a business's or a dossier's Finance reads that are still going (`endAiReads`): nothing the turns fetch or report
 * afterwards is served or counts (`aiReadRefusal`). When stopping for one business, also stops active reads of unrouted
 * dossiers whose shared source serves that business. Returns the dossiers it touched.
 */
export async function stopAiReads(
  tx: Tx,
  ctx: ApplyContext,
  filter: { adminId: string } | { dossierId: string; notAdminId?: string },
  problem: FinanceAiReadProblem = 'stopped',
  options: { dossiers?: boolean } = {},
): Promise<string[]> {
  let active: FinanceAiReadRow[];
  if ('adminId' in filter) {
    const rows = await tx
      .select({ read: financeAiReads, dossierAdminId: financeDossiers.adminId })
      .from(financeAiReads)
      .innerJoin(financeDossiers, eq(financeDossiers.id, financeAiReads.dossierId))
      .where(and(eq(financeAiReads.burrowId, ctx.burrow.id), eq(financeAiReads.state, 'reading')));
    active = [];
    for (const row of rows) {
      if (row.read.adminId === filter.adminId) {
        active.push(row.read);
        continue;
      }
      if (row.dossierAdminId === null) {
        const governing = await governingAdminIdsOf(tx, { id: row.read.dossierId, adminId: null });
        if (governing.includes(filter.adminId) || governing.length === 0) active.push(row.read);
      }
    }
  } else {
    active = await tx
      .select()
      .from(financeAiReads)
      .where(
        and(
          eq(financeAiReads.burrowId, ctx.burrow.id),
          eq(financeAiReads.state, 'reading'),
          eq(financeAiReads.dossierId, filter.dossierId),
          filter.notAdminId ? ne(financeAiReads.adminId, filter.notAdminId) : undefined,
        ),
      );
  }
  return endAiReads(
    tx,
    ctx,
    active.map((read) => ({ read, problem })),
    options,
  );
}
