/**
 * An update note's turn (trigger `update_note`; docs/decisions/update-notes.md): what it is told
 * (`DispatchContext.updateNote`, the facts kept with its note) and its one tool, `update_note`.
 */
import type { UpdateNoteFacts } from '@whombat/core';
import type { Db } from '../db/client';
import type { DispatchRow } from '../runtime/context';
import { noteOfTurn } from './commands';

/** `DispatchContext.updateNote`: the facts of the update the turn writes about, or null. */
export async function updateNoteContextOf(
  db: Db,
  dispatch: Pick<DispatchRow, 'id' | 'trigger' | 'burrowId'>,
): Promise<UpdateNoteFacts | null> {
  if (dispatch.trigger !== 'update_note') return null;
  return (await noteOfTurn(db, dispatch.burrowId, dispatch.id))?.facts ?? null;
}
