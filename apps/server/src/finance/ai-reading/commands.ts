/**
 * Finance AI reading commands (Whombat finance.md):
 * - `finance_set_ai_reading`: owner-only per-business opt-in switch and model pick (no assistant form).
 * - `finance_start_ai_read`: starts a quiet `finance_read` turn for one receipt photo or unreadable PDF on the
 *   business's chosen model (callable by Finance's background signer or the owner).
 * - `finance_apply_ai_read`: called ONLY by the `finance_document_report` MCP tool during an active `finance_read`
 *   turn. Checks figures against the PDF reader's rules, marks every AI-filled field with `evidence.source = 'ai'`,
 *   stores receipt form suggestions without writing `dossier.receipt`, and never promotes a dossier to `ready`.
 * - `finance_tidy_ai_reads`: marks timed-out or ended quiet turns without a report as `failed` and cancels expired
 *   queued dispatches.
 */
import {
  AgentProvider,
  type DossierKind,
  type DossierStatus,
  FinanceAdministrationId,
  FinanceAiModelWhere,
  FinanceAiReadingSetBody,
  type FinanceAiReadState,
  FinanceDocumentId,
  FinanceDocumentReportInput,
  FinanceDossierId,
  type JsonValue,
  newId,
} from '@whombat/core';
import { applyFinanceAiReport, normalizeInvoiceNumber } from '@whombat/core/finance';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  dispatches,
  financeAdministrations,
  financeAiReads,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { ensurePersonalDm } from '../../domain/personal-dm';
import { thePerson } from '../../domain/the-person';
import { wakeQuietly } from '../../domain/wake';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { loadAgentRow } from '../../read/principals';
import { dayIn } from '../dates';
import { expectVersion, lockDossier } from '../documents/commands';
import { meantForDossier } from '../documents/intake';
import { counterpartyFor } from '../documents/plan';
import { saveDossier } from '../documents/save';
import { type DossierRow, toFinanceDossier } from '../documents/views';
import { financeCommand, financeEnabled, financeError, publishFinanceChanged, staleError } from '../module';
import { toFinanceAdministration } from '../views';
import { aiReadOfTurn } from './turn';

/** Longest a quiet Finance AI reading turn may run before housekeeping marks it timed out. */
export const FINANCE_AI_READ_MAX_MS = 10 * 60_000;

/** What a turn hears when it calls `finance_document_report` outside a `finance_read` turn. */
export const NOT_A_FINANCE_READ =
  'finance_document_report is only available while quietly reading one Finance document.';

/** What a `finance_read` turn hears when it calls any other tool. */
export const FINANCE_READ_TOOL_REFUSED =
  'While reading a Finance document you may only inspect this document and call finance_document_report once.';

/** Statuses that never run AI reading. */
const SKIP_STATUSES: ReadonlySet<DossierStatus> = new Set(['booked', 'proposed', 'not_invoice', 'duplicate']);

/** Resolves the unambiguous business id governing a dossier (its own `adminId`, or a single explicit upload/mail source). */
export async function governingAdminIdOf(tx: Db | Tx, row: DossierRow): Promise<string | null> {
  if (row.adminId) return row.adminId;
  const sources = (
    await tx
      .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
      .from(financeDossierDocuments)
      .innerJoin(
        financeDocumentSources,
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
      )
      .where(eq(financeDossierDocuments.dossierId, row.id))
  ).filter(meantForDossier);

  const uploadAdmins = new Set<string>();
  for (const s of sources) {
    if (s.source === 'upload' && typeof s.sourceRef.administrationId === 'string') {
      uploadAdmins.add(s.sourceRef.administrationId);
    }
  }
  if (uploadAdmins.size === 1) return [...uploadAdmins][0] ?? null;
  if (uploadAdmins.size > 1) return null;

  const mailAdmins = new Set<string>();
  for (const s of sources) {
    if (s.source === 'mail' && Array.isArray(s.sourceRef.adminIds) && s.sourceRef.adminIds.length === 1) {
      const only = s.sourceRef.adminIds[0];
      if (typeof only === 'string') mailAdmins.add(only);
    }
  }
  return mailAdmins.size === 1 ? ([...mailAdmins][0] ?? null) : null;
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

  // If a UBL copy is already on this dossier, deterministic UBL wins — no AI reading.
  if (docs.some((d) => d.role === 'ubl' || d.mediaType.toLowerCase().includes('xml'))) return null;
  const hit = docs.find((d) => {
    const mt = d.mediaType.toLowerCase();
    return mt.startsWith('image/') || mt === 'application/pdf';
  });
  return hit ? { id: hit.id, mediaType: hit.mediaType } : null;
}

/**
 * Whether a dossier needs AI reading automatically when its business has AI reading turned on:
 * - A receipt photo or receipt PDF without extracted supplier/total (and without an owner-typed receipt yet).
 * - A document the PDF reader couldn't read (`problem === 'no_text'`, or a PDF whose deterministic reader left
 *   supplier name or total missing).
 */
export function dossierNeedsAutoAiRead(row: DossierRow): boolean {
  if (SKIP_STATUSES.has(row.status as DossierStatus)) return false;
  if (row.receipt) return false;
  if (row.aiRead?.status === 'reading' || row.aiRead?.status === 'done') return false;
  if (Object.values(row.evidence).some((e) => e.source === 'ubl' || e.source === 'person')) return false;

  if (row.kind === 'receipt') {
    return (
      row.problem === 'no_text' ||
      !row.fields.supplier.name ||
      (row.fields.totalGross === null && row.fields.amountDue === null)
    );
  }
  if (row.problem === 'no_text') return true;
  if (row.problem !== null) return false;
  // A PDF that had text, yet the PDF reader could not extract key invoice fields.
  const missingCore =
    !row.fields.supplier.name ||
    !row.fields.issueDate ||
    (row.fields.totalGross === null && row.fields.amountDue === null);
  return row.extractorVersion?.startsWith('pdf-') === true && missingCore;
}

export const financeSetAiReading = financeCommand({
  name: 'finance_set_ai_reading',
  schema: FinanceAiReadingSetBody.extend({
    administrationId: FinanceAdministrationId,
    /** Checked before commit when `provider === 'local'`. */
    hasLocalModel: z.boolean().optional(),
  }),
  // Owner-only: no `assistant` option so the assistant can never enable or redirect AI reading.
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!row) throw notFound('Administration');
    if (row.version !== input.expectedVersion) {
      throw staleError(toFinanceAdministration(row) as unknown as JsonValue);
    }
    if (input.enabled && input.provider === 'local' && input.hasLocalModel === false) {
      throw badRequest('Set up a model on your network before picking it for Finance.');
    }
    const nextSetting = input.enabled
      ? { enabled: true, provider: input.provider, model: input.model }
      : {
          enabled: false,
          provider: input.provider ?? row.aiReading?.provider ?? null,
          model: input.model ?? row.aiReading?.model ?? null,
        };

    const [updated] = await tx
      .update(financeAdministrations)
      .set({
        aiReading: nextSetting,
        version: row.version + 1,
        updatedAt: ctx.now,
      })
      .where(eq(financeAdministrations.id, row.id))
      .returning();
    if (!updated) throw notFound('Administration');

    // When turned off, stop any queued reading turns for this business immediately.
    if (!input.enabled) {
      const active = await tx
        .select()
        .from(financeAiReads)
        .where(
          and(
            eq(financeAiReads.burrowId, ctx.burrow.id),
            eq(financeAiReads.adminId, row.id),
            eq(financeAiReads.state, 'reading'),
          ),
        );
      if (active.length > 0) {
        const dispatchIds = active.map((a) => a.dispatchId).filter((id): id is string => !!id);
        if (dispatchIds.length > 0) {
          await tx
            .update(dispatches)
            .set({ state: 'cancelled', finishedAt: ctx.now })
            .where(and(inArray(dispatches.id, dispatchIds), eq(dispatches.state, 'queued')));
        }
        await tx
          .update(financeAiReads)
          .set({ state: 'failed', problem: 'provider_not_ready', finishedAt: ctx.now })
          .where(
            inArray(
              financeAiReads.id,
              active.map((a) => a.id),
            ),
          );
        const dossierIds = [...new Set(active.map((a) => a.dossierId))];
        for (const dossierId of dossierIds) {
          const [d] = await tx
            .select()
            .from(financeDossiers)
            .where(eq(financeDossiers.id, dossierId))
            .for('update');
          if (d?.aiRead?.status === 'reading') {
            await tx
              .update(financeDossiers)
              .set({
                aiRead: {
                  ...d.aiRead,
                  status: 'failed',
                  problem: 'provider_not_ready',
                  finishedAt: ctx.now.toISOString(),
                },
                version: d.version + 1,
                updatedAt: ctx.now,
              })
              .where(eq(financeDossiers.id, d.id));
          }
        }
        publishFinanceChanged(ctx, ownerId, row.id, ['dossiers']);
      }
    }

    await ctx.emit({
      type: 'finance.ai_reading_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: updated.id,
        version: updated.version,
        enabled: nextSetting.enabled,
        provider: nextSetting.provider,
        model: nextSetting.model,
      },
    });
    publishFinanceChanged(ctx, ownerId, updated.id, ['administrations']);
    return updated;
  },
});

export const financeStartAiRead = financeCommand({
  name: 'finance_start_ai_read',
  schema: z.object({
    dossierId: FinanceDossierId,
    /** Required when triggered manually by the owner; omitted for automatic background triggers. */
    expectedVersion: z.number().int().min(1).optional(),
    /** Whether the business's chosen provider is ready right now (checked outside the transaction). */
    ready: z.boolean(),
    modelLabel: z.string().max(160).nullable(),
    where: FinanceAiModelWhere,
    /** Explicit administration id resolved before commit (must match dossier or its sole source). */
    administrationId: FinanceAdministrationId,
    documentId: FinanceDocumentId,
    provider: AgentProvider,
    model: z.string().min(1).max(160),
    /** True when initiated manually by the owner (*Read with AI*), false when automatic after intake. */
    manual: z.boolean().default(false),
  }),
  async apply(
    tx,
    ctx,
    input,
    { ownerId },
  ): Promise<{ dossier: DossierRow; started: boolean; dispatchId: string | null }> {
    const row = await lockDossier(tx, ctx, input.dossierId);
    if (input.expectedVersion !== undefined) await expectVersion(tx, row, input.expectedVersion);

    if (SKIP_STATUSES.has(row.status as DossierStatus)) {
      if (input.manual)
        throw financeError('not_ready', 'This document cannot be read with AI in its current state.');
      return { dossier: row, started: false, dispatchId: null };
    }
    if (row.receipt && !input.manual) {
      return { dossier: row, started: false, dispatchId: null };
    }

    const governing = await governingAdminIdOf(tx, row);
    if (!governing || governing !== input.administrationId) {
      if (input.manual) throw financeError('not_ready', 'Choose the business first.');
      return { dossier: row, started: false, dispatchId: null };
    }

    const [admin] = await tx
      .select({ id: financeAdministrations.id, aiReading: financeAdministrations.aiReading })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.id, governing), eq(financeAdministrations.burrowId, ctx.burrow.id)),
      );
    if (
      !admin?.aiReading?.enabled ||
      admin.aiReading.provider !== input.provider ||
      admin.aiReading.model !== input.model
    ) {
      if (input.manual) throw financeError('not_ready', 'AI reading is turned off for this business.');
      return { dossier: row, started: false, dispatchId: null };
    }

    // Already reading: do not start a second pass.
    const [active] = await tx
      .select({ id: financeAiReads.id })
      .from(financeAiReads)
      .where(and(eq(financeAiReads.dossierId, row.id), eq(financeAiReads.state, 'reading')))
      .limit(1);
    if (active) return { dossier: row, started: false, dispatchId: null };

    const owner = await thePerson(tx, ctx.burrow.id);
    const agent = await loadAgentRow(tx, ctx.burrow.id);
    const canWake = input.ready && !!owner?.accountId && !!agent;

    let dispatchId: string | null = null;
    if (canWake) {
      const chatId = await ensurePersonalDm(ctx, agent, owner);
      const woken = await wakeQuietly(ctx, {
        agentId: agent.id,
        conversationId: chatId,
        // Dedicated synthetic thread id no message has: the turn sees no conversation and posts nothing.
        threadRootId: newId('message'),
        person: owner.accountId,
        trigger: 'finance_read',
        coalesce: false,
        own: true,
        runtime: { provider: input.provider, model: input.model },
      });
      dispatchId = woken?.dispatchId ?? null;
    }

    const readId = newId('financeAiRead');
    const started = dispatchId !== null;
    await tx.insert(financeAiReads).values({
      id: readId,
      burrowId: ctx.burrow.id,
      adminId: admin.id,
      dossierId: row.id,
      documentId: input.documentId,
      dispatchId,
      state: started ? 'reading' : 'failed',
      provider: input.provider,
      model: input.model,
      problem: started ? null : 'provider_not_ready',
      startedAt: ctx.now,
      finishedAt: started ? null : ctx.now,
    });

    const aiRead: FinanceAiReadState = {
      status: started ? 'reading' : 'failed',
      provider: input.provider,
      model: input.model,
      modelLabel: input.modelLabel,
      where: input.where,
      startedAt: ctx.now.toISOString(),
      finishedAt: started ? null : ctx.now.toISOString(),
      problem: started ? null : 'provider_not_ready',
      totalsCheck: row.aiRead?.totalsCheck ?? null,
      receipt: row.aiRead?.receipt ?? null,
      unconfirmedFields: row.aiRead?.unconfirmedFields ?? [],
    };

    const [updated] = await tx
      .update(financeDossiers)
      .set({ aiRead, version: row.version + 1, updatedAt: ctx.now })
      .where(eq(financeDossiers.id, row.id))
      .returning();

    await ctx.emit({
      type: 'finance.ai_read_started',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        aiReadId: readId,
        dossierId: row.id,
        documentId: input.documentId,
        administrationId: admin.id,
        provider: input.provider,
        model: input.model,
        started,
        dispatchId,
      },
    });
    publishFinanceChanged(ctx, ownerId, row.adminId, ['dossiers']);
    return { dossier: updated ?? row, started, dispatchId };
  },
});

export const financeApplyAiRead = defineCommand({
  name: 'finance_apply_ai_read',
  schema: z.object({
    dispatchId: z.string().min(1).max(64),
    report: FinanceDocumentReportInput,
  }),
  async apply(tx, ctx, input): Promise<{ stored: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden(NOT_A_FINANCE_READ);
    if (!(await financeEnabled(tx, ctx.burrow.id))) throw forbidden('Finance is off.');
    const readRow = await aiReadOfTurn(tx, ctx.burrow.id, input.dispatchId);
    if (!readRow) throw forbidden(NOT_A_FINANCE_READ);
    if (readRow.state !== 'reading') throw forbidden('You already reported this document.');

    const [admin] = await tx
      .select({
        id: financeAdministrations.id,
        aiReading: financeAdministrations.aiReading,
        baseCurrency: financeAdministrations.baseCurrency,
      })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, readRow.adminId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      );
    if (!admin?.aiReading?.enabled) {
      await tx
        .update(financeAiReads)
        .set({ state: 'failed', problem: 'provider_not_ready', finishedAt: ctx.now })
        .where(eq(financeAiReads.id, readRow.id));
      throw forbidden('AI reading was turned off for this business.');
    }

    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner) throw forbidden('No owner.');

    const row = await lockDossier(tx, ctx, readRow.dossierId);
    if (SKIP_STATUSES.has(row.status as DossierStatus)) {
      await tx
        .update(financeAiReads)
        .set({ state: 'done', problem: null, finishedAt: ctx.now })
        .where(eq(financeAiReads.id, readRow.id));
      return { stored: false };
    }

    const applied = applyFinanceAiReport({
      existingKind: row.kind as DossierKind,
      existingFields: row.fields,
      existingEvidence: row.evidence,
      isReceipt: row.kind === 'receipt',
      baseCurrency: admin.baseCurrency,
      documentId: readRow.documentId,
      report: input.report,
    });

    const aiRead: FinanceAiReadState = {
      status: 'done',
      provider: readRow.provider,
      model: readRow.model,
      modelLabel: row.aiRead?.modelLabel ?? readRow.model,
      where: row.aiRead?.where ?? { kind: 'cloud', label: null, host: null },
      startedAt: readRow.startedAt.toISOString(),
      finishedAt: ctx.now.toISOString(),
      problem: applied.unreadable ? 'unreadable' : null,
      totalsCheck: applied.unreadable ? null : applied.totalsCheck,
      receipt: applied.receipt,
      unconfirmedFields: applied.unconfirmedFields,
    };

    const counterpartyId =
      !applied.unreadable && (!row.counterpartyId || applied.kind !== row.kind)
        ? await counterpartyFor(tx, ctx, applied.kind, applied.fields)
        : row.counterpartyId;

    const next: DossierRow = {
      ...row,
      kind: applied.kind,
      fields: applied.fields,
      evidence: applied.evidence,
      counterpartyId,
      invoiceNumberNorm: normalizeInvoiceNumber(applied.fields.invoiceNumber),
      // Once AI extracted fields from a scan/photo, clear `no_text` so checks run; keep `problem` if still unreadable.
      problem: applied.unreadable ? row.problem : row.problem === 'no_text' ? null : row.problem,
      aiRead,
      version: row.version + 1,
    };

    // `promote: false` AND `planDossier` refuses `ready` while any AI field is unconfirmed: nothing drafts.
    await saveDossier(tx, ctx, next, {
      ownerId: owner.id,
      plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: false, duplicates: 'keep' },
      settled: { by: null },
      from: row.adminId,
    });

    await tx
      .update(financeAiReads)
      .set({
        state: 'done',
        problem: applied.unreadable ? 'unreadable' : null,
        finishedAt: ctx.now,
      })
      .where(eq(financeAiReads.id, readRow.id));

    await ctx.emit({
      type: 'finance.ai_read_done',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        aiReadId: readRow.id,
        dossierId: row.id,
        documentId: readRow.documentId,
        provider: readRow.provider,
        model: readRow.model,
        fieldsCount: applied.changedCount,
        unreadable: applied.unreadable,
        totalsCheck: applied.totalsCheck,
      },
    });
    publishFinanceChanged(ctx, owner.id, row.adminId, ['dossiers', 'questions', 'documents']);
    return { stored: !applied.unreadable };
  },
});

export const financeTidyAiReads = financeCommand({
  name: 'finance_tidy_ai_reads',
  schema: z.object({}),
  async apply(tx, ctx, _input, { ownerId }): Promise<{ tidied: number }> {
    const active = await tx
      .select()
      .from(financeAiReads)
      .where(and(eq(financeAiReads.burrowId, ctx.burrow.id), eq(financeAiReads.state, 'reading')));
    if (active.length === 0) return { tidied: 0 };

    const cutoff = new Date(ctx.now.getTime() - FINANCE_AI_READ_MAX_MS);
    const dispatchIds = active.map((r) => r.dispatchId).filter((id): id is string => !!id);
    const dispatchRows = dispatchIds.length
      ? await tx
          .select({ id: dispatches.id, state: dispatches.state })
          .from(dispatches)
          .where(inArray(dispatches.id, dispatchIds))
      : [];
    const byDispatch = new Map(dispatchRows.map((d) => [d.id, d.state]));

    let tidied = 0;
    for (const r of active) {
      const dState = r.dispatchId ? byDispatch.get(r.dispatchId) : undefined;
      const ended = dState === 'done' || dState === 'failed' || dState === 'cancelled';
      const timedOut = r.startedAt <= cutoff;
      if (!ended && !timedOut) continue;

      if (r.dispatchId && dState === 'queued') {
        await tx
          .update(dispatches)
          .set({ state: 'cancelled', finishedAt: ctx.now })
          .where(and(eq(dispatches.id, r.dispatchId), eq(dispatches.state, 'queued')));
      }
      const problem =
        dState === 'failed' || dState === 'cancelled'
          ? ('model_failed' as const)
          : dState === 'done'
            ? ('no_report' as const)
            : ('timed_out' as const);

      await tx
        .update(financeAiReads)
        .set({ state: 'failed', problem, finishedAt: ctx.now })
        .where(eq(financeAiReads.id, r.id));

      const [d] = await tx
        .select()
        .from(financeDossiers)
        .where(eq(financeDossiers.id, r.dossierId))
        .for('update');
      if (d?.aiRead?.status === 'reading') {
        await tx
          .update(financeDossiers)
          .set({
            aiRead: {
              ...d.aiRead,
              status: 'failed',
              problem,
              finishedAt: ctx.now.toISOString(),
            },
            version: d.version + 1,
            updatedAt: ctx.now,
          })
          .where(eq(financeDossiers.id, d.id));
        publishFinanceChanged(ctx, ownerId, d.adminId, ['dossiers']);
      }
      tidied += 1;
    }

    // Prune stale failed/done rows older than 90 days? Keep them as compact trace; nothing else needed here.
    void lt;
    return { tidied };
  },
});

export const FINANCE_AI_READING_COMMANDS = [
  financeSetAiReading,
  financeStartAiRead,
  financeApplyAiRead,
  financeTidyAiReads,
];

/** Convenience re-export so routes return consistent dossier views. */
export { toFinanceDossier };
