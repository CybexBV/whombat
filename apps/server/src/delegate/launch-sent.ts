import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { delegationTasks } from '../db/schema/index';
import { forbidden } from '../lib/errors';
import { loadDelegation, loadTasks } from './commands';

const Id = z.string().min(1).max(64);

const RequestId = z.string().min(1).max(120);

/** Keep the exact call before sending it. Only a definite base refusal may replace a pending call. */
export const taskLaunchSent = defineCommand({
  name: 'delegation.launch_sent',
  schema: z.object({
    delegationId: Id,
    taskId: Id,
    groupId: Id,
    previous: RequestId.nullable(),
    upload: z.object({ uploadHash: z.string(), uploadUntil: z.date() }).optional(),
    requiredReviews: z.array(z.string()).nullable(),
    launch: z.object({
      requestId: RequestId,
      connectionId: Id,
      credentialVersion: z.number().int(),
      callEnc: z.string().min(1),
    }),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the agent starts a delegation’s tasks.');
    const d = await loadDelegation(tx, ctx.burrow.id, input.delegationId);
    if (d?.stage !== 'working' || d.connectionId !== input.launch.connectionId) return false;
    const task = (await loadTasks(tx, d.id)).find((t) => t.id === input.taskId);
    if (
      !task ||
      task.groupId !== input.groupId ||
      task.threadId ||
      task.state !== 'working' ||
      task.stopPending ||
      (task.launch?.requestId ?? null) !== input.previous
    )
      return false;
    if (!input.previous && input.requiredReviews?.length)
      await tx
        .update(delegationTasks)
        .set({ requiredReviews: input.requiredReviews })
        .where(and(eq(delegationTasks.delegationId, d.id), eq(delegationTasks.groupId, input.groupId)));
    await tx
      .update(delegationTasks)
      .set({ launch: input.launch, ...input.upload })
      .where(eq(delegationTasks.id, task.id));
    return true;
  },
});
