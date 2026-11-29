/**
 * The note about an update, through the commit pipeline (docs/decisions/update-notes.md), always as the burrow's agent:
 *
 * - `update_note.start`: one row per update. With an AI ready, the assistant's quiet turn (trigger `update_note`) is
 *   queued in the person's Chat with a thread id of its own that no message has, and the row is `writing`; without,
 *   it is `plain` at once and the Inbox tells it in Whombat's own words.
 * - `update_note.write`: the turn's `update_note`, once: the note is kept and the Inbox reads again.
 * - `update_note.tidy`: a turn that ended without a note, or took longer than `UPDATE_NOTE_WRITING_MAX_MS`, leaves its
 *   note `plain` (a queued one is cancelled: it never runs late); notes go a month after their update.
 */
import { newId, UpdateNoteFacts, UpdateNoteInput } from '@whombat/core';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { dispatches, updateNotes } from '../db/schema/index';
import { ensurePersonalDm } from '../domain/personal-dm';
import { wakeQuietly } from '../domain/wake';
import { homeAudience, publishHomeChanged } from '../home/notify';
import { forbidden } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { cleanNote, namesRelease } from './facts';

/** The longest an update note's turn may take before Whombat tells it plainly. */
export const UPDATE_NOTE_WRITING_MAX_MS = 15 * 60_000;
/** How long a note's row is kept after its update. */
export const UPDATE_NOTE_KEPT_MS = 31 * 24 * 3600_000;

/** What a turn hears when it calls `update_note` without being an update note. */
export const NOT_AN_UPDATE_NOTE =
  'update_note is only for the note Whombat asks you to write about an update.';
/** What an update note's turn hears when it calls anything else. */
export const UPDATE_NOTE_TOOL_REFUSED =
  'While writing the update note you only write it: end with update_note.';

export type UpdateNoteRow = typeof updateNotes.$inferSelect;

/** The note an update note's turn writes, or null. */
export async function noteOfTurn(db: Db | Tx, burrowId: string, dispatchId: string) {
  const [row] = await db
    .select()
    .from(updateNotes)
    .where(and(eq(updateNotes.burrowId, burrowId), eq(updateNotes.dispatchId, dispatchId)));
  return row ?? null;
}

export const startUpdateNote = defineCommand({
  name: 'update_note.start',
  schema: z.object({
    releaseId: z.string().min(1).max(80),
    fromRelease: z.string().min(1).max(80),
    installedAt: z.string().datetime({ offset: true }),
    facts: UpdateNoteFacts,
    personId: z.string().min(1).max(64),
    /** An AI is ready to write it; else it is told plainly. */
    write: z.boolean(),
  }),
  async apply(tx, ctx, input): Promise<{ state: 'writing' | 'plain'; dispatchId: string | null } | null> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant writes update notes.');
    const [same] = await tx
      .select({ id: updateNotes.releaseId })
      .from(updateNotes)
      .where(and(eq(updateNotes.burrowId, ctx.burrow.id), eq(updateNotes.releaseId, input.releaseId)));
    if (same) return null;
    const agent = await loadPrincipalRow(tx, ctx.actor.id);
    const person = await loadPrincipalRow(tx, input.personId);
    if (!agent || person?.kind !== 'person' || person.burrowId !== ctx.burrow.id || !person.accountId)
      return null;
    let dispatchId: string | null = null;
    if (input.write) {
      const chatId = await ensurePersonalDm(ctx, agent, person);
      const woken = await wakeQuietly(ctx, {
        agentId: agent.id,
        conversationId: chatId,
        // A thread id no message has: the turn reads no conversation, and nothing of it is ever posted.
        threadRootId: newId('message'),
        person: person.accountId,
        trigger: 'update_note',
        coalesce: false,
        own: true,
        background: true,
      });
      dispatchId = woken?.dispatchId ?? null;
    }
    const state = dispatchId ? 'writing' : 'plain';
    await tx.insert(updateNotes).values({
      burrowId: ctx.burrow.id,
      releaseId: input.releaseId,
      fromRelease: input.fromRelease,
      installedAt: new Date(input.installedAt),
      facts: input.facts,
      state,
      dispatchId,
      startedAt: ctx.now,
    });
    // Signed without the facts' words: what changed is in the row and in What's new.
    await ctx.emit({
      type: 'update_note.started',
      kind: 'System',
      text: null,
      where: null,
      payload: { releaseId: input.releaseId, fromRelease: input.fromRelease, state, dispatchId },
    });
    if (state === 'plain') publishHomeChanged(ctx, await homeAudience(ctx, ctx.burrow.id), ['needsYou']);
    return { state, dispatchId };
  },
});

export const writeUpdateNote = defineCommand({
  name: 'update_note.write',
  schema: z.object({ dispatchId: z.string().min(1).max(64), note: UpdateNoteInput.shape.note }),
  async apply(tx, ctx, input): Promise<{ kept: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant writes update notes.');
    const row = await noteOfTurn(tx, ctx.burrow.id, input.dispatchId);
    if (!row) throw forbidden(NOT_AN_UPDATE_NOTE);
    if (row.state !== 'writing') throw forbidden('You already wrote this update note.');
    if (namesRelease(input.note))
      throw forbidden(
        'Leave the release’s name out: say what changed in plain words, then call update_note again.',
      );
    await tx
      .update(updateNotes)
      .set({ state: 'written', note: cleanNote(input.note), writtenAt: ctx.now })
      .where(and(eq(updateNotes.burrowId, ctx.burrow.id), eq(updateNotes.releaseId, row.releaseId)));
    await ctx.emit({
      type: 'update_note.written',
      kind: 'System',
      text: null,
      where: null,
      payload: { releaseId: row.releaseId, dispatchId: input.dispatchId },
    });
    publishHomeChanged(ctx, await homeAudience(ctx, ctx.burrow.id), ['needsYou']);
    return { kept: true };
  },
});

export const tidyUpdateNotes = defineCommand({
  name: 'update_note.tidy',
  schema: z.object({}),
  async apply(tx, ctx): Promise<{ plain: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant tidies update notes.');
    const writing = await tx
      .select({
        releaseId: updateNotes.releaseId,
        dispatchId: updateNotes.dispatchId,
        startedAt: updateNotes.startedAt,
      })
      .from(updateNotes)
      .where(and(eq(updateNotes.burrowId, ctx.burrow.id), eq(updateNotes.state, 'writing')));
    const turns = writing.flatMap((w) => (w.dispatchId ? [w.dispatchId] : []));
    const ended = new Set(
      turns.length
        ? (
            await tx
              .select({ id: dispatches.id })
              .from(dispatches)
              .where(
                and(
                  inArray(dispatches.id, turns),
                  inArray(dispatches.state, ['done', 'failed', 'cancelled']),
                ),
              )
          ).map((d) => d.id)
        : [],
    );
    const late = writing.filter(
      (w) =>
        !w.dispatchId ||
        ended.has(w.dispatchId) ||
        ctx.now.getTime() - w.startedAt.getTime() >= UPDATE_NOTE_WRITING_MAX_MS,
    );
    if (late.length) {
      await tx
        .update(updateNotes)
        .set({ state: 'plain' })
        .where(
          and(
            eq(updateNotes.burrowId, ctx.burrow.id),
            eq(updateNotes.state, 'writing'),
            inArray(
              updateNotes.releaseId,
              late.map((w) => w.releaseId),
            ),
          ),
        );
      // A turn no runner took in time is over: the note is told plainly and never written late.
      const stale = late.flatMap((w) => (w.dispatchId && !ended.has(w.dispatchId) ? [w.dispatchId] : []));
      if (stale.length)
        await tx
          .update(dispatches)
          .set({ state: 'cancelled', finishedAt: ctx.now, error: 'expired' })
          .where(and(inArray(dispatches.id, stale), eq(dispatches.state, 'queued')));
      publishHomeChanged(ctx, await homeAudience(ctx, ctx.burrow.id), ['needsYou']);
    }
    await tx
      .delete(updateNotes)
      .where(
        and(
          eq(updateNotes.burrowId, ctx.burrow.id),
          lt(updateNotes.installedAt, new Date(ctx.now.getTime() - UPDATE_NOTE_KEPT_MS)),
        ),
      );
    return { plain: late.length };
  },
});

export const UPDATE_NOTE_COMMANDS = [startUpdateNote, writeUpdateNote, tidyUpdateNotes];
