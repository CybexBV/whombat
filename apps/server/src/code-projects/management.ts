import {
  type CodeProjectManagement,
  type CodeProjectMemory,
  type ManageProjectBody,
  type ProjectQueue,
  projectsOn,
} from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import { codeProjects } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, forbidden, notFound } from '../lib/errors';

export function emptyManagement(): CodeProjectManagement {
  return {
    revision: 0,
    memory: { purpose: '', audience: '', priorities: '', decisions: '', ruledOut: '' },
    queue: { enabled: false, limit: 1, startHour: 0, endHour: 0, stopOnDecision: true },
    items: [],
  };
}

export async function stale(ctx: ApplyContext): Promise<never> {
  throw conflict(tServer(await burrowLocale(ctx.services, ctx.burrow.id), 'codeProjects.boardChanged'));
}

export async function locked(tx: Tx, ctx: ApplyContext, id: string, revision: number) {
  if (!projectsOn(ctx.burrow)) throw forbidden();
  const [row] = await tx
    .select()
    .from(codeProjects)
    .where(
      and(eq(codeProjects.burrowId, ctx.burrow.id), eq(codeProjects.id, id), isNull(codeProjects.hiddenAt)),
    )
    .for('update');
  if (!row) throw notFound('Project');
  const current = row.management ?? emptyManagement();
  if (current.revision !== revision) return stale(ctx);
  return { row, current };
}

export async function write(
  tx: Tx,
  ctx: ApplyContext,
  id: string,
  management: CodeProjectManagement,
  action: ManageProjectBody['action'],
  projectId?: string,
) {
  const revision = management.revision + 1;
  await tx
    .update(codeProjects)
    .set({ management: { ...management, revision }, updatedAt: ctx.now })
    .where(eq(codeProjects.id, id));
  // The text of private notes and approval credentials stay out of the signed log.
  await ctx.emit({
    type: 'code_project.management_changed',
    kind: 'System',
    where: null,
    text: null,
    payload: { codeProjectId: id, revision, action, ...(projectId ? { projectId } : {}) },
  });
}

/** The owner command and Dusty's scoped, quote-checked command share revision and locking rules. */
export async function changeProjectMemory(
  tx: Tx,
  ctx: ApplyContext,
  id: string,
  revision: number,
  memory: CodeProjectMemory,
) {
  const { current } = await locked(tx, ctx, id, revision);
  await write(tx, ctx, id, { ...current, memory }, 'memory');
}

/** Expiration stops new starts immediately, even before another watcher pass. */
export function effectiveQueue(queue: ProjectQueue, now: Date): ProjectQueue {
  if (!queue.expiresAt || Date.parse(queue.expiresAt) > now.getTime()) return queue;
  const { expiresAt: _, ...hours } = queue;
  return { ...hours, enabled: false };
}

/** An earlier /code prompt cannot approve an order the owner chose after sending it. */
export async function changedPromptOrder(ctx: ApplyContext, conversationId: string, projectId: string) {
  const [row] = await ctx.tx
    .select({ management: codeProjects.management })
    .from(codeProjects)
    .where(and(eq(codeProjects.burrowId, ctx.burrow.id), eq(codeProjects.chatConversationId, conversationId)))
    .for('update');
  return !!row?.management?.items.find((i) => i.projectId === projectId)?.dependsOn?.length;
}
