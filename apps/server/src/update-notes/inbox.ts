/**
 * The note about the latest update in the person's Inbox (docs/decisions/update-notes.md): a calm heads-up, “Whombat
 * was updated”, with the assistant's note (or Whombat's own words) and *See what’s new*, for a week after the update.
 * A newer update's note takes its place; Settle puts it away as any item.
 */
import type { NeedsYouItem } from '@whombat/core';
import { desc, eq } from 'drizzle-orm';
import { updateNotes } from '../db/schema/index';
import { registerNeedsYouSource, type SourceCtx, sourceLocale } from '../home/registry';
import { loadPrincipalRow } from '../read/principals';
import { checkStartsOn, registerChecks } from '../things/quiet/defaults';
import { shownNote, UPDATE_NOTE_CHECK, updateNoteItem } from './facts';

registerChecks([
  // The owner asked to be told what each update brought (John, 2026-11-29): the exception to updates starting off.
  { check: UPDATE_NOTE_CHECK, startsOn: true },
]);

/** The item for the person reading the Inbox, or none. */
export async function updateNoteNeedsYou(ctx: SourceCtx): Promise<NeedsYouItem[]> {
  if (!checkStartsOn(UPDATE_NOTE_CHECK)) return [];
  const person = ctx.reads?.person ?? (await loadPrincipalRow(ctx.db, ctx.personId));
  if (person?.kind !== 'person') return [];
  const rows = await ctx.db
    .select({
      releaseId: updateNotes.releaseId,
      installedAt: updateNotes.installedAt,
      facts: updateNotes.facts,
      state: updateNotes.state,
      note: updateNotes.note,
    })
    .from(updateNotes)
    .where(eq(updateNotes.burrowId, ctx.burrowId))
    .orderBy(desc(updateNotes.installedAt))
    .limit(1);
  const shown = shownNote(rows, ctx.now);
  return shown ? [updateNoteItem(shown, await sourceLocale(ctx))] : [];
}

/** Registers the source (idempotent). */
export function registerUpdateNoteSource(): void {
  registerNeedsYouSource('update-note', updateNoteNeedsYou);
}
