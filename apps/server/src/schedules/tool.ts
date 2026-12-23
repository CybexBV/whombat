/**
 * The `schedule` MCP tool (docs/decisions/resourceful-agents.md RA-30, RA-DC14, RA-DC15): `create` (active at once,
 * here and for the person this turn is for; a report in a thread of its own, report-threads.md), `list` (what this turn
 * may see, the rest only counted), `cancel`, `check` (Whombat looks first, schedule-checks.md), `report` (one of them becomes a report) and `record` (a report run's numbers,
 * drawn as the chart on its card).
 * Making and cancelling are commit-pipeline commands signed by the agent (`schedules/commands.ts`).
 */
import type { McpToolOutput, ScheduleToolInput } from '@whombat/core';
import type { z } from 'zod';
import { channelsHiddenInTurn } from '../channels/access';
import { loadBurrowRow } from '../commit/pipeline';
import { ApiError } from '../lib/errors';
import type { ToolContext } from '../mcp/tools';
import { readyCheck } from './check';
import {
  cancelScheduleByAgent,
  checkSchedule,
  createSchedule,
  recordReport,
  reportSchedule,
} from './commands';
import { loadSchedule, type ScheduleRow, schedulesForTurn, toolItem } from './store';

type Output = McpToolOutput<'schedule'>;

/** The burrow's time zone: how `when` is described to the agent. */
async function zoneOf(ctx: ToolContext): Promise<string> {
  return (await loadBurrowRow(ctx.services.db, ctx.burrowId))?.timeZone ?? 'UTC';
}

/** `ok` with `schedule` and what this turn may see now. */
async function okWith(ctx: ToolContext, schedule: ScheduleRow | null): Promise<Output> {
  const now = ctx.services.clock();
  const zone = await zoneOf(ctx);
  const { seen, others } = await schedulesForTurn(ctx.services.db, {
    agentId: ctx.agentId,
    conversationId: ctx.dispatch.conversationId,
    forAccountId: ctx.dispatch.onBehalfOfAccountId,
    hidden: await channelsHiddenInTurn(ctx.services.db, { ...ctx.dispatch, burrowId: ctx.burrowId }),
  });
  return {
    status: 'ok',
    schedule: schedule ? toolItem(schedule, zone, now) : null,
    schedules: seen.map((r) => toolItem(r, zone, now)),
    others,
  } as Output;
}

function options(ctx: ToolContext) {
  return { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf };
}

export async function scheduleTool(
  ctx: ToolContext,
  input: z.output<typeof ScheduleToolInput>,
): Promise<Output> {
  if (input.action === 'list') return okWith(ctx, null);
  if (input.action === 'cancel') {
    const res = await ctx.services.pipeline.commit(
      cancelScheduleByAgent,
      { dispatchId: ctx.dispatch.id, scheduleId: input.scheduleId as string },
      options(ctx),
    );
    if (res.status !== 'ok') return { status: 'unavailable', message: res.message };
    return okWith(ctx, res.result.schedule);
  }
  if (input.action === 'check') {
    const row = await loadSchedule(ctx.services.db, input.scheduleId as string);
    if (!row || !input.check) throw new ApiError('not_found', 'There is no such schedule of yours here.');
    const ready = await readyCheck(ctx, input.check, row.when, row.reportTitle !== null);
    if (!ready.ok) return { status: 'invalid', problems: ready.problems.slice(0, 10) };
    const res = await ctx.services.pipeline.commit(
      checkSchedule,
      { dispatchId: ctx.dispatch.id, scheduleId: row.id, check: ready.check, checkState: ready.state },
      options(ctx),
    );
    if (res.status !== 'ok') return { status: 'unavailable', message: res.message };
    return okWith(ctx, res.result.schedule);
  }
  if (input.action === 'report') {
    const res = await ctx.services.pipeline.commit(
      reportSchedule,
      { dispatchId: ctx.dispatch.id, scheduleId: input.scheduleId as string, report: input.report as string },
      options(ctx),
    );
    if (res.status !== 'ok') return { status: 'unavailable', message: res.message };
    if (res.result.status === 'invalid')
      return { status: 'invalid', problems: res.result.problems.slice(0, 10) };
    return okWith(ctx, res.result.schedule);
  }
  if (input.action === 'record') {
    if (!input.bars || !input.points)
      throw new ApiError('validation_failed', 'Name the bars and send the numbers.');
    const res = await ctx.services.pipeline.commit(
      recordReport,
      {
        dispatchId: ctx.dispatch.id,
        scheduleId: input.scheduleId as string,
        bars: input.bars,
        ...(input.line === undefined ? {} : { line: input.line }),
        points: input.points,
      },
      options(ctx),
    );
    if (res.status !== 'ok') return { status: 'unavailable', message: res.message };
    if (res.result.status === 'invalid')
      return { status: 'invalid', problems: res.result.problems.slice(0, 10) };
    return okWith(ctx, res.result.schedule);
  }
  if (!input.when || !input.prompt) throw new ApiError('validation_failed', 'Say when, and what to do then.');
  // Tried before anything is saved: one real look, which later ones are compared with.
  const ready = input.check
    ? await readyCheck(ctx, input.check, input.when, input.report !== undefined)
    : null;
  if (ready && !ready.ok) return { status: 'invalid', problems: ready.problems.slice(0, 10) };
  const res = await ctx.services.pipeline.commit(
    createSchedule,
    {
      dispatchId: ctx.dispatch.id,
      when: input.when,
      prompt: input.prompt,
      ...(input.report ? { report: input.report } : {}),
      ...(ready ? { check: ready.check, checkState: ready.state } : {}),
    },
    options(ctx),
  );
  if (res.status !== 'ok') return { status: 'unavailable', message: res.message };
  const outcome = res.result;
  if (outcome.status === 'invalid') return { status: 'invalid', problems: outcome.problems.slice(0, 10) };
  if (outcome.status === 'unavailable') return outcome;
  return okWith(ctx, outcome.schedule);
}
