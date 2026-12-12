import { eq } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import { dispatches, type T3WatchRow, t3Watches } from '../db/schema/index';
import { progressOf } from './progress';

const elapsed = (from: Date | null, to: Date | null) =>
  from && to && to >= from ? to.getTime() - from.getTime() : null;

/** One measurement per posted result. Exclude content and don't guess when clocks disagree. */
export async function resultTiming(ctx: ApplyContext, watch: T3WatchRow) {
  const [turn] = watch.originDispatchId
    ? await ctx.tx
        .select({ start: dispatches.createdAt })
        .from(dispatches)
        .where(eq(dispatches.id, watch.originDispatchId))
    : [];
  const checks = progressOf(watch.progress).stages.filter((s) => s.stage === 'checks' && s.endedAt);
  ctx.services.log.info(
    {
      requestToStartMs: elapsed(turn?.start ?? null, watch.runStartedAt),
      endToChatMs: elapsed(watch.runEndedAt, ctx.now),
      checksMs: checks.reduce(
        (ms, s) => ms + (elapsed(new Date(s.startedAt), s.endedAt ? new Date(s.endedAt) : null) ?? 0),
        0,
      ),
    },
    'T3 Code job result',
  );
}

/** A turn waiting on a person can resume either from Chat or directly from the job card. */
export async function replyTiming(ctx: ApplyContext, where: ReturnType<typeof eq> | undefined) {
  if (!where) return;
  const [watch] = await ctx.tx
    .select({ pending: t3Watches.pending, told: t3Watches.told, plan: t3Watches.goAheadSince })
    .from(t3Watches)
    .where(where);
  if (!watch) return;
  const asked = watch.told;
  const from =
    watch.plan ??
    (watch.pending && asked && (asked.event === 'asks' || asked.event === 'approval')
      ? new Date(asked.at)
      : null);
  if (from)
    ctx.services.log.info(
      { waitForReplyMs: elapsed(from, ctx.now), reason: watch.plan ? 'plan' : watch.pending },
      'T3 Code job resumed',
    );
}
