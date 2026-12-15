/** The kind of work of checklist tasks, for the Projects place's numbers (docs/decisions/projects-place.md). */
import type { WorkKind } from '@whombat/core';
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { delegationTasks } from '../db/schema/index';

/** Each task's kind of work, by its id; a task that named none is left out. */
export async function taskWorkKinds(db: Db | Tx, taskIds: readonly string[]): Promise<Map<string, WorkKind>> {
  if (!taskIds.length) return new Map();
  const rows = await db
    .select({ id: delegationTasks.id, workKind: delegationTasks.workKind })
    .from(delegationTasks)
    .where(inArray(delegationTasks.id, [...new Set(taskIds)]));
  return new Map(rows.flatMap((r) => (r.workKind ? [[r.id, r.workKind] as const] : [])));
}
