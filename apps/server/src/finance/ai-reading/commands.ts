/**
 * Finance AI reading commands (Whombat finance.md):
 * - `finance_set_ai_reading`: owner-only per-business opt-in switch and model pick (no assistant form).
 * - `finance_start_ai_read`: starts a quiet `finance_read` turn for one receipt photo or unreadable PDF on the
 *   business's chosen model (callable by Finance's background signer or the owner).
 * - `finance_apply_ai_read`: called ONLY by the `finance_document_report` MCP tool during an active `finance_read`
 *   turn, while the owner's consent still holds (`aiReadRefusal`) and the document still waits for a read Finance asked
 *   for itself (`readStillWanted`). Keeps what the model read as suggestions apart from
 *   the dossier's own fields and evidence (`aiRead.suggested`, `suggestedVat`, `receipt`), checks the figures as the
 *   PDF reader does, and changes nothing else: no field, no counterparty, no status.
 * - `finance_tidy_ai_reads`: marks timed-out or ended quiet turns without a report as `failed` and cancels expired
 *   queued dispatches.
 *
 * Every read is checked against the owner's consent where it matters (`consent.ts`): when it starts, when the runner
 * fetches each file and when its report comes in. Changing the business's choice stops its reads.
 */
import {
  AgentProvider,
  type DossierStatus,
  FinanceAdministrationId,
  FinanceAiModelWhere,
  FinanceAiReadingSetBody,
  FinanceAiReadProblem,
  type FinanceAiReadState,
  FinanceDocumentId,
  FinanceDocumentReportInput,
  FinanceDossierId,
  type JsonValue,
  newId,
  sameAiRoute,
} from '@whombat/core';
import { applyFinanceAiReport } from '@whombat/core/finance';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../../commit/types';
import type { Tx } from '../../db/client';
import { dispatches, financeAdministrations, financeAiReads, financeDossiers } from '../../db/schema/index';
import { ensurePersonalDm } from '../../domain/personal-dm';
import { thePerson } from '../../domain/the-person';
import { wakeQuietly } from '../../domain/wake';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { loadAgentRow } from '../../read/principals';
import {
  ACCOUNTANT_AI_COMMANDS,
  stopAccountantAiReads,
  wakeAccountantFilesForAi,
} from '../accountant/ai/commands';
import { dayIn } from '../dates';
import { expectVersion, lockDossier } from '../documents/commands';
import { saveDossier } from '../documents/save';
import type { DossierRow } from '../documents/views';
import { financeCommand, financeEnabled, financeError, publishFinanceChanged, staleError } from '../module';
import { toFinanceAdministration } from '../views';
import {
  aiReadRefusal,
  baseCurrencyOfAdmins,
  dossierNeedsAutoAiRead,
  dossierNeedsWaitingAiRead,
  endAiReads,
  type FinanceAiReadRow,
  governingAdminIdOf,
  governingAdminIdsOf,
  readAskedByOwner,
  readableDocumentOf,
  readStillWanted,
  resolveDossierAiConsent,
  SKIP_STATUSES,
  stopAiReads,
} from './consent';
import { financeDropEarlyReceipt } from './early';
import { FINANCE_AI_READ_MAX_MS, FINANCE_AI_READ_QUEUED_MAX_MS } from './limits';
import { disposeReadScan } from './scan-cache';
import { aiReadOfTurn } from './turn';

export { dossierNeedsAutoAiRead, dossierNeedsWaitingAiRead, governingAdminIdsOf } from './consent';
export { FINANCE_AI_READ_MAX_MS, FINANCE_AI_READ_QUEUED_MAX_MS } from './limits';
export { governingAdminIdOf, readableDocumentOf, resolveDossierAiConsent };

/** What a turn hears when it calls `finance_document_report` outside a `finance_read` turn. */
export const NOT_A_FINANCE_READ =
  'finance_document_report is only available while quietly reading one Finance document.';

/** What a `finance_read` turn hears when it calls any other tool. */
export const FINANCE_READ_TOOL_REFUSED =
  'While reading a Finance document you may only inspect this document and call finance_document_report once.';

/** What a `finance_read` turn hears when its read was stopped meanwhile: nothing it reports counts. */
export const FINANCE_READ_STOPPED = 'This reading was stopped. Nothing you report counts; end the turn now.';

/** What the owner hears asking for a read while the release the box would go back to doesn't know these reads. */
export const AI_NOT_YET = 'AI reading starts after the next update.';

/** What the owner hears when switching on a model Whombat can't reach where it is set up. */
export const AI_MODEL_UNREACHABLE =
  'Whombat can’t reach that model right now. Check it under Models in Settings, then try again.';

/** Ends reads without a report (`endAiReads`), and tells the owner's apps of the dossiers it changed. */
async function failReads(
  tx: Tx,
  ctx: ApplyContext,
  ends: readonly { read: FinanceAiReadRow; problem: FinanceAiReadProblem }[],
  ownerId: string | null,
  options: { turns?: boolean } = {},
): Promise<void> {
  const touched = await endAiReads(tx, ctx, ends, options);
  if (!ownerId || touched.length === 0) return;
  const dossiers = await tx
    .select({ adminId: financeDossiers.adminId })
    .from(financeDossiers)
    .where(inArray(financeDossiers.id, touched));
  const scopes = new Set<string | null>([
    ...ends.map((e) => e.read.adminId),
    ...dossiers.map((d) => d.adminId),
  ]);
  for (const adminId of scopes) publishFinanceChanged(ctx, ownerId, adminId, ['dossiers']);
}

export const financeSetAiReading = financeCommand({
  name: 'finance_set_ai_reading',
  schema: FinanceAiReadingSetBody.extend({
    administrationId: FinanceAdministrationId,
    /** Where the picked model takes a document right now (`currentAiRoute`), worked out before the commit. */
    route: FinanceAiModelWhere.nullable(),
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
    if (input.enabled && !input.route) throw badRequest(AI_MODEL_UNREACHABLE);
    const saved = row.aiReading;
    // Switched off, the owner's pick stays (or the one they picked while off), for when they switch on again. Where it
    // goes stays agreed only for the model they agreed it for: another model is agreed to by switching on.
    const offPick =
      input.provider && input.model
        ? { provider: input.provider, model: input.model }
        : { provider: saved?.provider ?? null, model: saved?.model ?? null };
    const nextSetting = input.enabled
      ? { enabled: true, provider: input.provider, model: input.model, where: input.route }
      : {
          enabled: false,
          ...offPick,
          where:
            offPick.provider === saved?.provider && offPick.model === saved?.model
              ? (saved?.where ?? null)
              : null,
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

    // Turned off, another model, or another place it runs: the reads still going for this business (including shared
    // mail documents it governs) stop now.
    const changed =
      !nextSetting.enabled ||
      saved?.provider !== nextSetting.provider ||
      saved?.model !== nextSetting.model ||
      !sameAiRoute(saved?.where, nextSetting.where);
    const stoppedDossiers = changed ? await stopAiReads(tx, ctx, { adminId: row.id }) : [];
    // The accountant's files of this business wait again, for the business's next choice.
    if (changed) await stopAccountantAiReads(tx, ctx, row.id);
    // Reading with AI now: the files that came in while it didn't wait for AI too.
    if (changed && nextSetting.enabled) await wakeAccountantFilesForAi(tx, ctx, ownerId, row.id);
    if (stoppedDossiers.length > 0) {
      publishFinanceChanged(ctx, ownerId, row.id, ['dossiers']);
      publishFinanceChanged(ctx, ownerId, null, ['dossiers']);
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
        where: nextSetting.where?.kind ?? null,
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
    /**
     * Whether the release the box would go back to doesn't know these reads yet (checked outside the transaction): the
     * owner's ask is refused with those words, and one Finance asks for itself waits until it does.
     */
    waitsForUpdate: z.boolean().default(false),
    modelLabel: z.string().max(160).nullable(),
    /** Where the model takes a document right now (`currentAiRoute`); null when it can't be reached. */
    route: FinanceAiModelWhere.nullable(),
    /** Explicit administration id resolved before commit (must match dossier or its sole source). */
    administrationId: FinanceAdministrationId,
    documentId: FinanceDocumentId,
    provider: AgentProvider,
    model: z.string().min(1).max(160),
    /** True when initiated manually by the owner (*Read with AI*), false when automatic after intake. */
    manual: z.boolean().default(false),
    /**
     * For *Read waiting documents*: the version its scan found the dossier at. Changed since (the owner filled something
     * in), it isn't read.
     */
    waitingVersion: z.number().int().min(1).optional(),
  }),
  async apply(
    tx,
    ctx,
    input,
    { ownerId },
  ): Promise<{ dossier: DossierRow; started: boolean; dispatchId: string | null }> {
    const row = await lockDossier(tx, ctx, input.dossierId);
    if (input.expectedVersion !== undefined) await expectVersion(tx, row, input.expectedVersion);

    if (SKIP_STATUSES.has(row.status as DossierStatus) || row.privateAt) {
      if (input.manual)
        throw financeError('not_ready', 'This document cannot be read with AI in its current state.');
      return { dossier: row, started: false, dispatchId: null };
    }
    // A typed receipt has nothing left for AI to read: what the owner typed is what counts.
    if (row.receipt) {
      if (input.manual) throw financeError('not_ready', 'This receipt is typed already.');
      return { dossier: row, started: false, dispatchId: null };
    }
    // A read the owner didn't ask for one by one (on arrival, or one of the waiting documents they had read) goes only
    // while the document still waits as it did when Finance found it: one they filled in or changed since is theirs.
    if (!input.manual) {
      const waits =
        input.waitingVersion === undefined
          ? dossierNeedsAutoAiRead(row)
          : row.version === input.waitingVersion && dossierNeedsWaitingAiRead(row);
      if (!waits) return { dossier: row, started: false, dispatchId: null };
    }

    const consent = await resolveDossierAiConsent(tx, ctx.burrow.id, row);
    if (consent.kind === 'no_source') {
      if (input.manual) throw financeError('not_ready', 'Choose the business first.');
      return { dossier: row, started: false, dispatchId: null };
    }
    if (consent.kind === 'off') {
      if (input.manual)
        throw financeError(
          'not_ready',
          consent.adminIds.length > 1
            ? 'Turn on AI reading for every business this folder serves in Settings → Finance first.'
            : 'AI reading is turned off for this business.',
        );
      return { dossier: row, started: false, dispatchId: null };
    }
    if (consent.kind === 'differs') {
      if (input.manual)
        throw financeError(
          'not_ready',
          'Use the same AI model and place for every business this folder serves in Settings → Finance first.',
        );
      return { dossier: row, started: false, dispatchId: null };
    }
    if (
      consent.anchorAdminId !== input.administrationId ||
      consent.provider !== input.provider ||
      consent.model !== input.model
    ) {
      if (input.manual) throw financeError('not_ready', 'AI reading is turned off for this business.');
      return { dossier: row, started: false, dispatchId: null };
    }

    // The document is still on the dossier (it is the one the owner saw).
    const doc = await readableDocumentOf(tx, row.id);
    if (doc?.id !== input.documentId) {
      if (input.manual) throw financeError('not_ready', 'This document cannot be read with AI.');
      return { dossier: row, started: false, dispatchId: null };
    }

    // Already reading: do not start a second pass.
    const [active] = await tx
      .select({ id: financeAiReads.id })
      .from(financeAiReads)
      .where(and(eq(financeAiReads.dossierId, row.id), eq(financeAiReads.state, 'reading')))
      .limit(1);
    if (active) return { dossier: row, started: false, dispatchId: null };
    if (input.waitsForUpdate && input.manual) throw financeError('ai_not_yet', AI_NOT_YET);

    // Only where the owner agreed a document goes: a model now somewhere else waits until they pick it again.
    const consented = consent.where;
    const anchorAdminId = consent.anchorAdminId;
    const problem: FinanceAiReadProblem | null = input.waitsForUpdate
      ? 'not_yet'
      : !consented || (input.route && !sameAiRoute(consented, input.route))
        ? 'route_changed'
        : !input.route || !input.ready
          ? 'provider_not_ready'
          : null;

    const owner = await thePerson(tx, ctx.burrow.id);
    const agent = await loadAgentRow(tx, ctx.burrow.id);
    let dispatchId: string | null = null;
    if (!problem && owner?.accountId && agent) {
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
    const failed = problem ?? 'provider_not_ready';
    // A read that can't start ends the way every read without a report does (`endAiReads`), once it is written.
    const [readRow] = await tx
      .insert(financeAiReads)
      .values({
        id: readId,
        burrowId: ctx.burrow.id,
        adminId: anchorAdminId,
        dossierId: row.id,
        documentId: input.documentId,
        dispatchId,
        state: 'reading',
        provider: input.provider,
        model: input.model,
        route: consented,
        problem: null,
        startedAt: ctx.now,
        finishedAt: null,
      })
      .returning();

    const aiRead: FinanceAiReadState = {
      status: started ? 'reading' : 'failed',
      provider: input.provider,
      model: input.model,
      modelLabel: input.modelLabel,
      where: consented ?? input.route ?? { kind: 'cloud', label: null, host: null },
      startedAt: ctx.now.toISOString(),
      finishedAt: started ? null : ctx.now.toISOString(),
      problem: started ? null : failed,
      totalsCheck: row.aiRead?.totalsCheck ?? null,
      receipt: row.aiRead?.receipt ?? null,
      unconfirmedFields: row.aiRead?.unconfirmedFields ?? [],
      suggested: row.aiRead?.suggested ?? [],
      suggestedVat: row.aiRead?.suggestedVat ?? [],
      coverage: row.aiRead?.coverage ?? null,
      ...(row.aiRead?.coverageUnknown ? { coverageUnknown: true } : {}),
      // The owner's own ask goes on whatever changes on the document while it waits (`readStillWanted`).
      ...(input.manual ? { askedByOwner: true } : {}),
    };

    const [updated] = await tx
      .update(financeDossiers)
      .set({ aiRead, version: row.version + 1, updatedAt: ctx.now })
      .where(eq(financeDossiers.id, row.id))
      .returning();
    if (!started && readRow)
      await endAiReads(tx, ctx, [{ read: readRow, problem: failed }], { dossiers: false });

    await ctx.emit({
      type: 'finance.ai_read_started',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        aiReadId: readId,
        dossierId: row.id,
        documentId: input.documentId,
        administrationId: anchorAdminId,
        provider: input.provider,
        model: input.model,
        started,
        dispatchId,
        ...(started ? {} : { problem: failed }),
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
    /** Where the read's model takes a document right now (`currentAiRoute`), worked out before the commit. */
    route: FinanceAiModelWhere.nullable(),
    /** How much of a multipage scan the model was shown, when that was only part of it. */
    coverage: z
      .object({ pages: z.number().int().min(0), of: z.number().int().min(1) })
      .nullable()
      .optional(),
    /** Whether Whombat can't tell how much of the document the model was shown. */
    coverageUnknown: z.boolean().optional(),
  }),
  async apply(tx, ctx, input): Promise<{ stored: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden(NOT_A_FINANCE_READ);
    if (!(await financeEnabled(tx, ctx.burrow.id))) throw forbidden('Finance is off.');
    const readRow = await aiReadOfTurn(tx, ctx.burrow.id, input.dispatchId);
    if (!readRow) throw forbidden(NOT_A_FINANCE_READ);
    if (readRow.state !== 'reading') throw forbidden(FINANCE_READ_STOPPED);
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner) throw forbidden('No owner.');

    // The owner's consent, as it is now: anything changed since the read started means nothing it says counts.
    const refusal = await aiReadRefusal(tx, readRow, input.route);
    if (refusal) {
      await failReads(tx, ctx, [{ read: readRow, problem: refusal }], owner.id);
      return { stored: false };
    }

    const row = await lockDossier(tx, ctx, readRow.dossierId);
    // A read Finance asked for by itself counts only while the document still waits for it: one the owner filled in
    // while the model worked is theirs, and its suggestions would send it back to Needs a look. The owner's own ask counts.
    if (!readStillWanted(readRow, row)) {
      await failReads(tx, ctx, [{ read: readRow, problem: 'stopped' }], owner.id);
      return { stored: false };
    }
    const governing = await governingAdminIdsOf(tx, row);
    const baseCurrency = await baseCurrencyOfAdmins(
      tx,
      ctx.burrow.id,
      governing.length > 0 ? governing : [readRow.adminId],
    );
    const applied = applyFinanceAiReport({
      existingFields: row.fields,
      existingEvidence: row.evidence,
      isReceipt: row.kind === 'receipt',
      baseCurrency,
      report: input.report,
    });

    // Suggestions only: the dossier's fields, evidence and counterparty stay as they are until the owner confirms what
    // they saw (Confirm fields, Type receipt). It is planned again, so it waits for that wherever it shows.
    const aiRead: FinanceAiReadState = {
      status: 'done',
      provider: readRow.provider,
      model: readRow.model,
      modelLabel: row.aiRead?.modelLabel ?? readRow.model,
      where: readRow.route ?? row.aiRead?.where ?? { kind: 'cloud', label: null, host: null },
      startedAt: readRow.startedAt.toISOString(),
      finishedAt: ctx.now.toISOString(),
      problem: applied.unreadable ? 'unreadable' : null,
      totalsCheck: applied.unreadable ? null : applied.totalsCheck,
      receipt: applied.receipt,
      unconfirmedFields: applied.unconfirmedFields,
      suggested: applied.suggested,
      suggestedVat: applied.suggestedVat,
      coverage: input.coverage ?? null,
      ...(input.coverageUnknown ? { coverageUnknown: true } : {}),
      ...(readAskedByOwner(readRow, row) ? { askedByOwner: true } : {}),
    };
    await saveDossier(
      tx,
      ctx,
      { ...row, aiRead, version: row.version + 1 },
      {
        ownerId: owner.id,
        plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: false, duplicates: 'keep' },
        settled: { by: null },
        from: row.adminId,
      },
    );

    await tx
      .update(financeAiReads)
      .set({
        state: 'done',
        problem: applied.unreadable ? 'unreadable' : null,
        finishedAt: ctx.now,
      })
      .where(eq(financeAiReads.id, readRow.id));
    // The read is over: the pictures found for it go.
    ctx.after(async () => disposeReadScan(readRow.id));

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
    publishFinanceChanged(ctx, owner.id, row.adminId, ['dossiers']);
    return { stored: !applied.unreadable };
  },
});

/**
 * Ends a read whose turn the server refused to start (`FinanceReadRefused`: the owner's consent no longer holds, or the
 * release the box would go back to doesn't know these reads), with why.
 */
export const financeStopAiRead = financeCommand({
  name: 'finance_stop_ai_read',
  schema: z.object({ dispatchId: z.string().min(1).max(64), problem: FinanceAiReadProblem }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ stopped: boolean }> {
    const read = await aiReadOfTurn(tx, ctx.burrow.id, input.dispatchId);
    if (read?.state !== 'reading') return { stopped: false };
    // The claim that refused the turn ends it itself.
    await failReads(tx, ctx, [{ read, problem: input.problem }], ownerId, { turns: false });
    return { stopped: true };
  },
});

/**
 * A read that waited for the update (`not_yet`) and won't start now (the receipt was typed, the business switched off or
 * the dossier moved): the dossier says it stopped instead of still waiting.
 */
export const financeForgetWaitingAiRead = financeCommand({
  name: 'finance_forget_waiting_ai_read',
  schema: z.object({ dossierId: FinanceDossierId }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ forgotten: boolean }> {
    const [d] = await tx
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, input.dossierId), eq(financeDossiers.burrowId, ctx.burrow.id)))
      .for('update');
    if (d?.aiRead?.status !== 'failed' || d.aiRead.problem !== 'not_yet') return { forgotten: false };
    await tx
      .update(financeDossiers)
      .set({ aiRead: { ...d.aiRead, problem: 'stopped' }, version: d.version + 1, updatedAt: ctx.now })
      .where(eq(financeDossiers.id, d.id));
    publishFinanceChanged(ctx, ownerId, d.adminId, ['dossiers']);
    return { forgotten: true };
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
    const queuedCutoff = new Date(ctx.now.getTime() - FINANCE_AI_READ_QUEUED_MAX_MS);
    const dispatchIds = active.map((r) => r.dispatchId).filter((id): id is string => !!id);
    const dispatchRows = dispatchIds.length
      ? await tx
          .select({ id: dispatches.id, state: dispatches.state, claimedAt: dispatches.claimedAt })
          .from(dispatches)
          .where(inArray(dispatches.id, dispatchIds))
      : [];
    const byDispatch = new Map(dispatchRows.map((d) => [d.id, d]));

    // A turn that ended without a report, or one still going past the time a read may take: ended, its turn stopped
    // wherever it is (`endAiReads`). Queued turns waiting behind earlier reads of a batch get a wider window, counted
    // from when the read was asked for; a turn a runner took has its own time from when it took it, however long it
    // waited in the queue before.
    const ends: { read: FinanceAiReadRow; problem: FinanceAiReadProblem }[] = [];
    for (const r of active) {
      const turn = r.dispatchId ? byDispatch.get(r.dispatchId) : undefined;
      const dState = turn?.state;
      const ended = dState === 'done' || dState === 'failed' || dState === 'cancelled';
      const since = dState === 'queued' ? r.startedAt : (turn?.claimedAt ?? r.startedAt);
      const limit = dState === 'queued' ? queuedCutoff : cutoff;
      if (!ended && since > limit) continue;
      const problem: FinanceAiReadProblem =
        dState === 'failed' || dState === 'cancelled'
          ? 'model_failed'
          : dState === 'done'
            ? 'no_report'
            : 'timed_out';
      ends.push({ read: r, problem });
    }
    await failReads(tx, ctx, ends, ownerId);
    return { tidied: ends.length };
  },
});

export const FINANCE_AI_READING_COMMANDS = [
  financeSetAiReading,
  financeStartAiRead,
  financeApplyAiRead,
  financeStopAiRead,
  financeForgetWaitingAiRead,
  financeTidyAiReads,
  financeDropEarlyReceipt,
  ...ACCOUNTANT_AI_COMMANDS,
];
