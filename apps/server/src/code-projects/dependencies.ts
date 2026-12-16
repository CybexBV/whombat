import type { CodeProjectManagement } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { codeProjects } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { badRequest, conflict } from '../lib/errors';

type ManagedDependencyItem = Pick<CodeProjectManagement['items'][number], 'projectId' | 'dependsOn'>;

export function sameDependsOn(prev: readonly string[] | undefined, next: readonly string[]): boolean {
  const current = prev ?? [];
  return current.length === next.length && next.every((id, index) => current[index] === id);
}

/** Whether pointing `projectId` at `dependsOn` can reach `projectId` again through the live dependency graph. */
export function hasDependencyCycle(
  graph: ReadonlyMap<string, readonly string[]>,
  projectId: string,
  dependsOn: readonly string[],
): boolean {
  const stack = [...dependsOn];
  const visited = new Set<string>();
  while (stack.length) {
    const current = stack.pop();
    if (!current) continue;
    if (current === projectId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const next = graph.get(current);
    if (next) for (const depId of next) stack.push(depId);
  }
  return false;
}

/** Validates duplicate, self and cyclic prerequisites against the live items on the board. Pure. */
export function assertValidDependencyEdit(
  items: readonly ManagedDependencyItem[],
  projectId: string,
  dependsOn: readonly string[],
  locale: string | null,
): void {
  if (new Set(dependsOn).size !== dependsOn.length)
    throw badRequest(tServer(locale, 'codeProjects.dependencies.duplicate'));
  if (dependsOn.includes(projectId)) throw badRequest(tServer(locale, 'codeProjects.dependencies.self'));
  if (!dependsOn.length) return;
  const graph = new Map<string, readonly string[]>();
  for (const item of items) {
    if (item.projectId !== projectId && item.dependsOn?.length) graph.set(item.projectId, item.dependsOn);
  }
  if (hasDependencyCycle(graph, projectId, dependsOn))
    throw conflict(tServer(locale, 'codeProjects.dependencies.cycle'));
}

/** Reads an item’s saved prerequisites under the owning code project’s row lock. */
export async function lockedDependsOn(
  tx: Tx,
  burrowId: string,
  conversationId: string,
  projectId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ management: codeProjects.management })
    .from(codeProjects)
    .where(and(eq(codeProjects.burrowId, burrowId), eq(codeProjects.chatConversationId, conversationId)))
    .for('update');
  const seen = new Set<string>();
  for (const row of rows) {
    const item = row.management?.items.find((entry) => entry.projectId === projectId);
    for (const depId of item?.dependsOn ?? []) seen.add(depId);
  }
  return [...seen];
}
