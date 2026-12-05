/**
 * Mail intake (docs/architecture/finance.md, "Mail intake"): the folders Finance reads invoices from, and what reading
 * them stored. The owner adds, changes and removes a source and asks for a backfill; Finance's mail signer moves a
 * source's place in its folder and records each message's outcome, storing its documents in the same transaction.
 * Events carry ids and counts only: never a subject, a sender, a file name or a folder name.
 */
import {
  FinanceDate,
  FinanceMailSourceId,
  FinanceMailSourceUpsertBody,
  newId,
  Sha256Hex,
} from '@whombat/core';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeMailItems,
  financeMailSources,
} from '../../db/schema/index';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { dayStart } from '../../read/search';
import { storeDocument } from '../archive';
import { dayIn } from '../dates';
import { routeWaitingAgainAfter } from '../documents/route-again';
import { cursorJson, IntakeCursorSchema, readCursor, startScan } from '../mail/cursor';
import { requireFinanceMailSigner } from '../mail/principal';
import { type MailSourceRow, ownerMailConnection } from '../mail/sources';
import { financeCommand, publishFinanceChanged } from '../module';
import { LATE_DOSSIER_KINDS, mailDayToLookUp } from '../vat-filing/arrival';
import { draftFollowsArrival } from '../vat-filing/follow';

/** The first instant of `day` on the box's clock. */
export function dayStartMs(day: string, timeZone: string): number {
  return dayStart(day, timeZone).getTime();
}

async function sourceForUpdate(tx: Tx, burrowId: string, id: string): Promise<MailSourceRow | null> {
  const [row] = await tx
    .select()
    .from(financeMailSources)
    .where(and(eq(financeMailSources.id, id), eq(financeMailSources.burrowId, burrowId)))
    .for('update');
  return row ?? null;
}

async function requireAdministrations(tx: Tx, burrowId: string, ids: readonly string[]): Promise<void> {
  const found = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, [...ids])));
  if (found.length !== new Set(ids).size) throw notFound('Administration');
}

async function sourceSaved(
  ctx: ApplyContext,
  ownerId: string,
  sourceId: string,
  change: 'added' | 'changed' | 'removed' | 'backfill',
  extra: Record<string, number> = {},
): Promise<void> {
  await ctx.emit({
    type: 'finance.mail_source_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: { mailSourceId: sourceId, change, ...extra },
  });
  publishFinanceChanged(ctx, ownerId, null, ['mail']);
}

/* The owner's sources ------------------------------------------------------------------------------------------- */

/**
 * Adds a folder Finance reads, or changes one. The route has checked the folder with the provider and passes its own
 * name for it. The same connection and folder again changes the source already there. A source that moves to another
 * connection or folder starts over there, from its start day, and forgets the old folder's messages.
 */
export const financeMailSourceUpsert = financeCommand({
  name: 'finance_mail_source_upsert',
  schema: FinanceMailSourceUpsertBody.extend({ provider: z.enum(['google', 'microsoft', 'imap']) }),
  async apply(tx, ctx, input, { ownerId }) {
    const connection = await ownerMailConnection(tx, ctx.burrow.id, input.connectionId);
    if (connection.provider !== input.provider)
      throw badRequest('That connection is another kind of mailbox.');
    await requireAdministrations(tx, ctx.burrow.id, input.administrationIds);
    const [sameFolder] = await tx
      .select()
      .from(financeMailSources)
      .where(
        and(
          eq(financeMailSources.burrowId, ctx.burrow.id),
          eq(financeMailSources.connectionId, input.connectionId),
          eq(financeMailSources.folderId, input.folderId),
        ),
      )
      .for('update');
    const existing = input.id ? await sourceForUpdate(tx, ctx.burrow.id, input.id) : (sameFolder ?? null);
    if (input.id && !existing) throw notFound('Mail source');
    if (existing && sameFolder && sameFolder.id !== existing.id)
      throw conflict('Finance reads that folder already.');
    const adminIds = [...new Set(input.administrationIds)];
    if (!existing) {
      const [row] = await tx
        .insert(financeMailSources)
        .values({
          id: newId('financeMailSource'),
          burrowId: ctx.burrow.id,
          connectionId: input.connectionId,
          provider: input.provider,
          folderId: input.folderId,
          folderName: input.folderName,
          adminIds,
          activeFrom: input.activeFrom,
          enabled: input.enabled,
          cursor: null,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .returning();
      if (!row) throw new Error('mail source not saved');
      await sourceSaved(ctx, ownerId, row.id, 'added', { administrations: adminIds.length });
      return row;
    }
    const moved = existing.connectionId !== input.connectionId || existing.folderId !== input.folderId;
    // Records of another folder's messages say nothing about this one, and would hide its messages that share an id.
    if (moved) await tx.delete(financeMailItems).where(eq(financeMailItems.sourceId, existing.id));
    // The owner dealt with the messages Finance couldn't read (they went first, or their files couldn't be taken): they
    // leave the counts. Should one come back to the folder, it is read like a new one.
    else if (input.forgetGone)
      await tx
        .delete(financeMailItems)
        .where(
          and(
            eq(financeMailItems.sourceId, existing.id),
            inArray(financeMailItems.status, ['gone', 'skipped']),
          ),
        );
    const [row] = await tx
      .update(financeMailSources)
      .set({
        connectionId: input.connectionId,
        provider: input.provider,
        folderId: input.folderId,
        folderName: input.folderName,
        adminIds,
        activeFrom: input.activeFrom,
        enabled: input.enabled,
        ...(moved ? { cursor: null, error: null } : {}),
        updatedAt: ctx.now,
      })
      .where(eq(financeMailSources.id, existing.id))
      .returning();
    if (!row) throw new Error('mail source not saved');
    await sourceSaved(ctx, ownerId, row.id, 'changed', { administrations: adminIds.length });
    // Its waiting invoices may go to the businesses it reads for now.
    const before = new Set(existing.adminIds);
    if (adminIds.length !== before.size || adminIds.some((id) => !before.has(id)))
      routeWaitingAgainAfter(ctx);
    return row;
  },
});

/**
 * Stops reading a folder. What Finance remembers of its messages goes with it; the documents it stored stay, with
 * their sources, so reading the same folder again later doesn't store them twice.
 */
export const financeMailSourceRemove = financeCommand({
  name: 'finance_mail_source_remove',
  schema: z.object({ sourceId: FinanceMailSourceId }),
  async apply(tx, ctx, input, { ownerId }) {
    const row = await sourceForUpdate(tx, ctx.burrow.id, input.sourceId);
    if (!row) throw notFound('Mail source');
    await tx.delete(financeMailItems).where(eq(financeMailItems.sourceId, row.id));
    await tx.delete(financeMailSources).where(eq(financeMailSources.id, row.id));
    await sourceSaved(ctx, ownerId, row.id, 'removed');
    return { ok: true as const };
  },
});

/** Asks for a look through the folder's mail back to `from` (bounded: see `../mail/cursor`). */
export const financeMailBackfill = financeCommand({
  name: 'finance_mail_backfill',
  schema: z.object({ sourceId: FinanceMailSourceId, from: FinanceDate }),
  async apply(tx, ctx, input, { ownerId }) {
    const row = await sourceForUpdate(tx, ctx.burrow.id, input.sourceId);
    if (!row) throw notFound('Mail source');
    if (input.from > dayIn(ctx.now, ctx.burrow.timeZone)) throw badRequest('Pick a day that has been.');
    const cursor = readCursor(row.cursor);
    const scan = startScan(cursor.scan, dayStartMs(input.from, ctx.burrow.timeZone));
    const [updated] = await tx
      .update(financeMailSources)
      .set({ cursor: cursorJson({ ...cursor, scan }), updatedAt: ctx.now })
      .where(eq(financeMailSources.id, row.id))
      .returning();
    await sourceSaved(ctx, ownerId, row.id, 'backfill');
    return updated ?? row;
  },
});

/* Finance's mail signer ----------------------------------------------------------------------------------------- */

const ProblemCode = z.enum(['needs_reconnect', 'folder_gone', 'unavailable', 'read_failed']);

/**
 * Where the reader stands in a source's folder, or what went wrong. `basedOn` is the source's `updatedAt` as the reader
 * last saw it: when the owner changed the source since (another folder, a backfill), nothing is written and the reader
 * starts again from the source as it is now.
 */
export const financeMailSetState = financeCommand({
  name: 'finance_mail_set_state',
  schema: z.object({
    sourceId: FinanceMailSourceId,
    basedOn: z.string().datetime(),
    cursor: IntakeCursorSchema.optional(),
    problem: ProblemCode.nullable(),
    succeeded: z.boolean(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceMailSigner(tx, ctx.actor.id);
    const row = await sourceForUpdate(tx, ctx.burrow.id, input.sourceId);
    if (!row) return { status: 'gone' as const, updatedAt: null };
    if (row.updatedAt.getTime() !== Date.parse(input.basedOn))
      return { status: 'stale' as const, updatedAt: null };
    const problemChanged = (row.error?.code ?? null) !== input.problem;
    // A look through older mail starting or ending changes what the apps show ("reading older mail").
    const lookChanged =
      input.cursor !== undefined && (readCursor(row.cursor).scan === null) !== (input.cursor.scan === null);
    const [updated] = await tx
      .update(financeMailSources)
      .set({
        ...(input.cursor ? { cursor: cursorJson(input.cursor) } : {}),
        error: input.problem ? { code: input.problem } : null,
        lastAttemptAt: ctx.now,
        ...(input.succeeded ? { lastSuccessAt: ctx.now } : {}),
        updatedAt: ctx.now,
      })
      .where(eq(financeMailSources.id, row.id))
      .returning();
    if (problemChanged || lookChanged) publishFinanceChanged(ctx, ownerId, null, ['mail']);
    return { status: 'ok' as const, updatedAt: updated?.updatedAt.toISOString() ?? null };
  },
});

/** The most documents one message's record holds; the intake leaves the rest of a message and logs how many. */
export const MAIL_DOCUMENTS_MAX = 50;

const StagedMailDocument = z.object({
  staged: z.object({
    token: z.string().regex(/^[0-9a-f-]{36}$/),
    size: z.number().int().positive(),
    sha256: Sha256Hex,
  }),
  mediaType: z.string().min(1).max(100),
  name: z.string().min(1).max(255),
  attachmentId: z.string().min(1).max(2048),
});

/**
 * One message's outcome in a source: its documents stored (in this transaction, so the message is marked read only
 * with its documents in the archive), a retry queued, gone, without documents, or skipped (its documents couldn't be
 * taken). A message already done keeps its
 * outcome and nothing is stored again. A message the same folder gave under another id before (a renumbered folder, a
 * forgotten feed) is matched by its Message-ID to the documents already stored for it, each by its bytes. `basedOn` is
 * the source as the read saw it (its `updatedAt`, which the reader follows as it moves on) and `readFrom` the
 * connection and folder it read: when the owner changed the source meanwhile (its businesses, its start day, another
 * folder and back, switched off), nothing is written (`no_source`), so a late read never lands under other settings.
 */
export const financeMailRecord = financeCommand({
  name: 'finance_mail_record',
  schema: z.object({
    sourceId: FinanceMailSourceId,
    messageId: z.string().min(1).max(400),
    rfcMessageId: z.string().min(1).max(998).nullable(),
    /** The address the message came from (lower case), kept with its documents to tell a sender Finance knows. */
    sender: z.string().min(1).max(320).nullable().optional(),
    /**
     * When the mailbox received it, as the provider dates it (backfilled mail too): the day the business received the
     * invoice, which decides the VAT return its input VAT goes in. Kept with its documents.
     */
    receivedAt: z.string().datetime().nullable().optional(),
    status: z.enum(['stored', 'retry', 'gone', 'no_documents', 'skipped']),
    attempts: z.number().int().nonnegative(),
    nextAttemptAt: z.string().datetime().nullable(),
    documents: z.array(StagedMailDocument).max(MAIL_DOCUMENTS_MAX),
    readFrom: z.object({ connectionId: z.string().min(1).max(64), folderId: z.string().min(1).max(300) }),
    basedOn: z.string().datetime(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceMailSigner(tx, ctx.actor.id);
    const source = await sourceForUpdate(tx, ctx.burrow.id, input.sourceId);
    if (
      !source?.enabled ||
      source.updatedAt.getTime() !== Date.parse(input.basedOn) ||
      source.connectionId !== input.readFrom.connectionId ||
      source.folderId !== input.readFrom.folderId
    )
      return { status: 'no_source' as const, documentIds: [] as string[], used: false };
    const [item] = await tx
      .select()
      .from(financeMailItems)
      .where(and(eq(financeMailItems.sourceId, source.id), eq(financeMailItems.messageId, input.messageId)))
      .for('update');
    if (item && item.status !== 'retry')
      return { status: item.status, documentIds: item.documentIds, used: false };
    const documentIds: string[] = [];
    let used = false;
    if (input.status === 'stored') {
      // The same message under another id gives back the documents stored for it before, but only for the same bytes:
      // a message sent again under its Message-ID with a changed attachment stores the new one.
      const earlier = input.rfcMessageId
        ? await storedFor(tx, ctx.burrow.id, source, input.rfcMessageId)
        : [];
      for (const doc of input.documents) {
        const same = earlier.find((e) => e.sha256 === doc.staged.sha256);
        if (same) {
          if (!documentIds.includes(same.id)) documentIds.push(same.id);
          continue;
        }
        const { document } = await storeDocument(
          tx,
          ctx,
          { staged: doc.staged, mediaType: doc.mediaType, name: doc.name },
          {
            kind: 'mail',
            ref: {
              mailSourceId: source.id,
              connectionId: source.connectionId,
              provider: source.provider,
              folderId: source.folderId,
              messageId: input.messageId,
              rfcMessageId: input.rfcMessageId,
              sender: input.sender ?? null,
              receivedAt: input.receivedAt ?? null,
              attachmentId: doc.attachmentId,
              adminIds: source.adminIds,
            },
          },
        );
        if (!documentIds.includes(document.id)) documentIds.push(document.id);
        used = true;
      }
    }
    const values = {
      status: input.status,
      attempts: input.attempts,
      nextAttemptAt: input.status === 'retry' && input.nextAttemptAt ? new Date(input.nextAttemptAt) : null,
      documentIds,
      updatedAt: ctx.now,
    };
    await tx
      .insert(financeMailItems)
      .values({
        burrowId: ctx.burrow.id,
        sourceId: source.id,
        messageId: input.messageId,
        seenAt: ctx.now,
        ...values,
      })
      .onConflictDoUpdate({ target: [financeMailItems.sourceId, financeMailItems.messageId], set: values });
    await ctx.emit({
      type: 'finance.mail_stored',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        mailSourceId: source.id,
        status: input.status,
        documents: documentIds.length,
        attempts: input.attempts,
      },
    });
    publishFinanceChanged(ctx, ownerId, null, used ? ['mail', 'documents'] : ['mail']);
    return { status: input.status, documentIds, used };
  },
});

/** The documents this folder already gave for a Message-ID (under another message id), with their bytes' hash. */
async function storedFor(
  tx: Tx,
  burrowId: string,
  source: MailSourceRow,
  rfcMessageId: string,
): Promise<{ id: string; sha256: string }[]> {
  return tx
    .selectDistinct({ id: financeDocuments.id, sha256: financeDocuments.sha256 })
    .from(financeDocumentSources)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDocumentSources.documentId))
    .where(
      and(
        eq(financeDocumentSources.burrowId, burrowId),
        eq(financeDocumentSources.source, 'mail'),
        sql`${financeDocumentSources.sourceRef}->>'connectionId' = ${source.connectionId}`,
        sql`${financeDocumentSources.sourceRef}->>'folderId' = ${source.folderId}`,
        sql`${financeDocumentSources.sourceRef}->>'rfcMessageId' = ${rfcMessageId}`,
      ),
    );
}

/** How many messages one command dates at most; the round sends the rest in the next. */
export const MAIL_DATED_MAX = 25;
/** How many stored copies one item dates at most; the round sends a message stored more often in parts. */
export const MAIL_DATED_ROWS_MAX = 200;

/**
 * The days mail Finance stored without them came in, as the mailbox gives them now (`../mail/received-days.ts`): each
 * item's source rows (one message, and every copy of it stored under the same Message-ID) take the mailbox's date, or,
 * with `receivedAt` null, are marked as asked so nobody asks again (the message went, left the folder or has no date).
 * A row someone or something dated meanwhile keeps its day, and one Finance no longer looks up (its folder taken out of
 * Finance, its source paused or gone, its connection signed out since the mailbox was asked) is left as it is, so an
 * answer from a folder the owner took out is never kept. Whombat's own drafts of the documents whose day changed
 * follow the day the rule gives now (`draftFollowsArrival`). Events carry counts only.
 */
export const financeMailDated = financeCommand({
  name: 'finance_mail_dated',
  schema: z.object({
    found: z
      .array(
        z.object({
          sourceRowIds: z.array(z.number().int().positive()).min(1).max(MAIL_DATED_ROWS_MAX),
          receivedAt: z.string().datetime().nullable(),
        }),
      )
      .min(1)
      .max(MAIL_DATED_MAX),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceMailSigner(tx, ctx.actor.id);
    const ref = financeDocumentSources.sourceRef;
    let dated = 0;
    let missing = 0;
    const documentIds = new Set<string>();
    for (const item of input.found) {
      const patch = item.receivedAt
        ? sql`jsonb_build_object('receivedAt', ${item.receivedAt}::text)`
        : sql`jsonb_build_object('receivedAtMissing', true)`;
      const rows = await tx
        .update(financeDocumentSources)
        .set({ sourceRef: sql`${ref} || ${patch}` })
        .where(
          and(
            eq(financeDocumentSources.burrowId, ctx.burrow.id),
            inArray(financeDocumentSources.id, item.sourceRowIds),
            mailDayToLookUp(),
          ),
        )
        .returning({ documentId: financeDocumentSources.documentId });
      if (item.receivedAt) dated += rows.length;
      else missing += rows.length;
      for (const r of rows) documentIds.add(r.documentId);
    }
    let redrafted = 0;
    const adminIds = new Set<string>();
    if (documentIds.size > 0) {
      const dossiers = await tx
        .select()
        .from(financeDossiers)
        .where(
          and(
            eq(financeDossiers.burrowId, ctx.burrow.id),
            inArray(
              financeDossiers.id,
              tx
                .select({ id: financeDossierDocuments.dossierId })
                .from(financeDossierDocuments)
                .where(inArray(financeDossierDocuments.documentId, [...documentIds])),
            ),
            inArray(financeDossiers.kind, [...LATE_DOSSIER_KINDS]),
            eq(financeDossiers.status, 'proposed'),
          ),
        )
        .orderBy(asc(financeDossiers.id))
        .for('update');
      for (const dossier of dossiers) {
        if (!(await draftFollowsArrival(tx, ctx, dossier))) continue;
        redrafted++;
        if (dossier.adminId) adminIds.add(dossier.adminId);
      }
    }
    if (dated + missing === 0) return { dated, missing, redrafted };
    await ctx.emit({
      type: 'finance.mail_dated',
      kind: 'System',
      text: null,
      where: null,
      payload: { dated, missing, redrafted },
    });
    publishFinanceChanged(ctx, ownerId, null, ['documents', 'dossiers', 'reports']);
    for (const adminId of adminIds) publishFinanceChanged(ctx, ownerId, adminId, ['proposals', 'reports']);
    return { dated, missing, redrafted };
  },
});

export const FINANCE_MAIL_COMMANDS = [
  financeMailSourceUpsert,
  financeMailSourceRemove,
  financeMailBackfill,
  financeMailSetState,
  financeMailRecord,
  financeMailDated,
];
