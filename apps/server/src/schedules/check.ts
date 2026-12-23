/**
 * A repeating schedule's check (docs/decisions/schedule-checks.md): one read of a connection Whombat does by itself at
 * each run, and whether what it says is worth a turn. `readyCheck` tries one while the agent writes it, so a check that
 * can't work is never saved; `lookAt` reads one with the rights the agent has at that moment; `judge` (pure) compares the
 * answer with the last look. The ticker runs them (`ticker.ts`).
 */
import { createHash } from 'node:crypto';
import {
  canonicalJson,
  catalogEntry,
  REQUEST_TOOL_NAME,
  SCHEDULE_CHECK_SHOWN_MAX,
  type ScheduleCheck,
  type ScheduleCheckInput,
  type ScheduleCheckReason,
  type ScheduleWhen,
  scheduleCheckHolds,
  scheduleCheckProblems,
  scheduleCheckText,
  scheduleCheckValue,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { callTier, failureOf, newCallId, otherTargetsOf, runConnectionRead } from '../connections/call';
import { connectionCallAccess } from '../connections/call-access';
import { isCallableEntry } from '../connections/callable';
import { connectionByHandle, keyTierOf } from '../connections/context';
import { outputDocument } from '../connections/output';
import { ConnectionArgumentError, normaliseRequestArgs } from '../connections/request';
import { normaliseSocketArgs } from '../connections/socket/call';
import { ensureTools } from '../connections/sync';
import { missingArgsText, unknownArgsText, unknownConnectionText } from '../connections/tools';
import type { CatalogConnectionRow, ConnectionToolRow } from '../connections/types';
import type { agentSchedules } from '../db/schema/index';
import { catalogConnections, connectionTools } from '../db/schema/index';
import { callServerOf } from '../hosts/asks';
import type { ToolContext } from '../mcp/tools';
import { loadGrants } from '../read/principals';
import type { Services } from '../services';

/** What the last look left behind (`agent_schedules.check_state`). */
export interface CheckState {
  /** The value's digest, so a long answer is compared whole and kept short. */
  digest: string | null;
  /** The value as it read, clipped: what the agent is told it was. */
  shown: string | null;
  /** Whether the condition held at the last look. */
  holds: boolean;
  /** Looks that failed in a row. */
  failures: number;
  /** The agent was already told that it can't be read; once is enough until it can be again. */
  toldUnreadable: boolean;
  looks: number;
  lookedAt: string;
  /** Why the last turn was started, for that turn (`DispatchContext.schedule.check`). */
  woke: CheckWake | null;
}

export interface CheckWake {
  why: ScheduleCheckReason;
  was: string | null;
  now: string | null;
}

/** One look: what the answer held, or why there was none. `final`: trying again won't help (it is gone, or not allowed). */
export type CheckReading = { ok: true; value: unknown } | { ok: false; message: string; final: boolean };

/** Failed looks in a row before the agent hears that nobody is watching any more. */
export const CHECK_FAILURES_BEFORE_WAKE = 3;

const clip = (text: string) =>
  text.length > SCHEDULE_CHECK_SHOWN_MAX ? `${text.slice(0, SCHEDULE_CHECK_SHOWN_MAX - 1)}…` : text;

const digestOf = (value: unknown) =>
  createHash('sha256')
    .update(value === undefined ? 'nothing' : `=${canonicalJson(value as never)}`)
    .digest('hex');

/** The next state after a look, and why the agent is woken, if it is (pure). */
export function judge(
  check: Pick<ScheduleCheck, 'wakeWhen' | 'value'>,
  before: CheckState | null,
  reading: CheckReading,
  now: Date,
): { state: CheckState; wake: CheckWake | null } {
  const base = { looks: (before?.looks ?? 0) + 1, lookedAt: now.toISOString(), woke: before?.woke ?? null };
  const holds = reading.ok ? scheduleCheckHolds(check, reading.value) : null;
  if (!reading.ok || holds === null) {
    const message = reading.ok
      ? `It read “${clip(scheduleCheckText(reading.value))}”, which isn’t a number.`
      : reading.message;
    const failures = (before?.failures ?? 0) + 1;
    const tell =
      !before?.toldUnreadable && (failures >= CHECK_FAILURES_BEFORE_WAKE || (!reading.ok && reading.final));
    const wake: CheckWake | null = tell
      ? { why: 'unreadable', was: before?.shown ?? null, now: clip(message) }
      : null;
    return {
      state: {
        ...base,
        // What was last seen stays: when it can be read again it is compared with that.
        digest: before?.digest ?? null,
        shown: before?.shown ?? null,
        holds: before?.holds ?? false,
        failures,
        toldUnreadable: tell || (before?.toldUnreadable ?? false),
        woke: wake ?? base.woke,
      },
      wake,
    };
  }
  const digest = digestOf(reading.value);
  const shown = clip(scheduleCheckText(reading.value));
  let wake: CheckWake | null = null;
  // The first look only sets what later ones are compared with.
  if (before?.digest) {
    if (check.wakeWhen === 'changes') {
      if (digest !== before.digest) wake = { why: 'changed', was: before.shown, now: shown };
    } else if (holds && !before.holds) wake = { why: 'holds', was: before.shown, now: shown };
  }
  return {
    state: { ...base, digest, shown, holds, failures: 0, toldUnreadable: false, woke: wake ?? base.woke },
    wake,
  };
}

type Asker = {
  agentId: string;
  burrowId: string;
  conversationId: string;
  threadRootId: string | null;
};

/** Reads once, with the rights the agent has now: only a read, and only one that needs no yes. */
async function read(
  services: Services,
  row: CatalogConnectionRow,
  tool: ConnectionToolRow,
  check: Pick<ScheduleCheck, 'arguments' | 'path'>,
  asker: Asker,
): Promise<CheckReading> {
  const entry = catalogEntry(row.catalogId);
  if (!entry || !isCallableEntry(entry))
    return { ok: false, message: 'The connection can’t be read any more.', final: true };
  if (row.status !== 'active')
    return {
      ok: false,
      message: `${row.label} needs signing in again in Settings → Connections.`,
      final: true,
    };
  const args = (check.arguments ?? {}) as Record<string, unknown>;
  if (connectionCallAccess(entry, tool, args) !== 'read')
    return { ok: false, message: `${tool.name} changes things, and a check only reads.`, final: true };
  const grants = await loadGrants(services.db, asker.agentId);
  const server = await callServerOf(services.db, services, row.burrowId, row.catalogId, args);
  const { tier } = callTier(
    entry,
    tool,
    args,
    (key) => keyTierOf(asker.agentId, grants, key),
    row.access,
    server,
  );
  if (tier !== 'can')
    return {
      ok: false,
      message:
        tier === 'ask'
          ? `${tool.name} asks the person first, and nobody is there to say yes when a check runs.`
          : `You may not use ${tool.name} on ${row.label}.`,
      final: true,
    };
  try {
    const out = await runConnectionRead(services, row, entry, tool, args, {
      burrowId: asker.burrowId,
      agentId: asker.agentId,
      callId: newCallId(),
      conversationId: asker.conversationId,
      threadRootId: asker.threadRootId,
      others: await otherTargetsOf(services, row, tool.name, args),
    });
    if (!out) return { ok: false, message: `${row.label} was busy.`, final: false };
    if (out.isError)
      return { ok: false, message: `${row.label} answered with an error: ${out.content}`, final: false };
    return {
      ok: true,
      value: scheduleCheckValue(check, { document: outputDocument(out), text: out.content }),
    };
  } catch (err) {
    return { ok: false, message: failureOf(err).message, final: false };
  }
}

/** One look at a schedule's check, as it is stored. */
export async function lookAt(
  services: Services,
  schedule: Pick<
    typeof agentSchedules.$inferSelect,
    'burrowId' | 'agentId' | 'conversationId' | 'threadRootId'
  >,
  check: ScheduleCheck,
): Promise<CheckReading> {
  const [row] = await services.db
    .select()
    .from(catalogConnections)
    .where(
      and(eq(catalogConnections.id, check.connectionId), eq(catalogConnections.burrowId, schedule.burrowId)),
    );
  if (!row) return { ok: false, message: 'The connection is gone.', final: true };
  const [tool] = await services.db
    .select()
    .from(connectionTools)
    .where(and(eq(connectionTools.connectionId, row.id), eq(connectionTools.name, check.tool)));
  if (!tool) return { ok: false, message: `${row.label} has no ${check.tool} any more.`, final: true };
  return read(services, row, tool, check, schedule);
}

/**
 * Tries a check the agent just wrote: the connection it names in this turn, the tool's rules, and one real look, whose
 * value later looks are compared with. The problems say what to change, with what the answer held.
 */
export async function readyCheck(
  ctx: ToolContext,
  input: ScheduleCheckInput,
  when: ScheduleWhen,
  report: boolean,
): Promise<{ ok: true; check: ScheduleCheck; state: CheckState } | { ok: false; problems: string[] }> {
  const wrong = (...problems: string[]) => ({ ok: false as const, problems });
  const problems = scheduleCheckProblems(input, when, report);
  if (problems.length) return wrong(...problems);
  const c = await connectionByHandle(ctx.services.db, ctx.agentId, ctx.dispatch, input.connection);
  if (!c || c.reportTurn) return wrong(unknownConnectionText(input.connection));
  if (c.row.catalogId === 't3code')
    return wrong('Whombat already wakes you when a T3 Code thread of yours finishes or asks something.');
  const { tools } = await ensureTools(ctx.services, c.row);
  const tool = tools.find((t) => t.name === input.tool);
  if (!tool)
    return wrong(`${c.handle} has no tool called ${input.tool}. connection_tools lists what it has.`);
  let args = (input.arguments ?? {}) as Record<string, unknown>;
  try {
    if (tool.origin === 'socket') args = normaliseSocketArgs(c.entry, args, c.row.label);
    else if (tool.name === REQUEST_TOOL_NAME) args = normaliseRequestArgs(args);
  } catch (err) {
    if (err instanceof ConnectionArgumentError) return wrong(err.message);
    throw err;
  }
  const argsWrong = missingArgsText(tool, args) ?? unknownArgsText(tool, args);
  if (argsWrong) return wrong(argsWrong);
  const { connection: _handle, arguments: _raw, ...rest } = input;
  const check: ScheduleCheck = {
    ...rest,
    connectionId: c.row.id,
    ...(Object.keys(args).length ? { arguments: args as ScheduleCheck['arguments'] } : {}),
  };
  const reading = await read(ctx.services, c.row, tool, check, {
    agentId: ctx.agentId,
    burrowId: ctx.burrowId,
    conversationId: ctx.dispatch.conversationId,
    threadRootId: ctx.dispatch.threadRootId,
  });
  if (!reading.ok) return wrong(`Trying it once didn’t work: ${reading.message}`);
  if (check.path && reading.value === undefined)
    return wrong(
      `The answer has nothing at ${check.path} now. Call ${tool.name} yourself and take the path from it.`,
    );
  if (!check.path && check.wakeWhen === 'changes' && reading.value !== undefined)
    return wrong(
      'Name the one value to watch with path: a whole answer often changes by itself (a time, a counter).',
    );
  const { state } = judge(check, null, reading, ctx.services.clock());
  if (state.digest === null)
    return wrong(
      `${check.path ?? tool.name} reads “${scheduleCheckText(reading.value)}”, which isn’t a number.`,
    );
  return { ok: true, check, state };
}
