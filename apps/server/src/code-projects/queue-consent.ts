import { and, eq, isNotNull } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import { codeProjects } from '../db/schema/index';
import { write } from './management';

/** Go ahead (by hand or from the queue) spends the queued yes. Cancel takes it back even before work starts. */
export async function clearQueueApproval(
  ctx: ApplyContext,
  conversationId: string,
  projectId: string,
): Promise<void> {
  const [row] = await ctx.tx
    .select({ id: codeProjects.id, management: codeProjects.management })
    .from(codeProjects)
    .where(
      and(
        eq(codeProjects.burrowId, ctx.burrow.id),
        eq(codeProjects.chatConversationId, conversationId),
        isNotNull(codeProjects.management),
      ),
    )
    .for('update');
  const current = row?.management;
  if (!row || !current?.items.some((item) => item.projectId === projectId && item.approval)) return;
  const items = current.items.map((item) =>
    item.projectId === projectId ? { ...item, approval: null } : item,
  );
  await write(ctx.tx, ctx, row.id, { ...current, items }, 'remove', projectId);
}
