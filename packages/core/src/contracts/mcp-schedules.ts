/**
 * The `schedule` MCP tool (Whombat resourceful-agents.md RA-30, contracts 0.44.0): an agent schedules its own turns.
 * Spread into `MCP_TOOLS` (`./mcp`); no key.
 *
 * - `create` (`when`, `prompt`): active at once, in this conversation and thread, for the person this turn is for. The
 *   server checks `scheduleWhenProblem`, `SCHEDULES_ACTIVE_MAX` and the prompt, posts the `schedule` card in the room and
 *   answers `ok` with it; `invalid` with the problems otherwise. A turn that isn't for a person (a system turn without
 *   one, a Feedback assessment, a search answer) answers `unavailable`.
 * - `list`: the agent's active and paused schedules this turn may see — those in this conversation and those for the
 *   person this turn is for; the rest are only counted (`others`), so one person's reminders never reach another's turn.
 * - `cancel` (`scheduleId`): ends one of the listed ones (`cancelled`).
 * - `check` on `create`, or action `check` (`scheduleId`, `check`) on a repeating one of the listed ones: Whombat reads
 *   one value from a connection at each run, without the agent, and starts a turn only when it changed or its condition
 *   came to hold (Whombat schedule-checks.md). It is tried once first; `invalid` says what the answer held instead.
 * - `report` on `create`, or action `report` (`scheduleId`, `report`) on a repeating one of the listed ones: a recurring
 *   report for the person gets a thread of its own in its room, titled `report`, where every run posts, and runs until
 *   someone stops it (Whombat report-threads.md).
 * - `record` (`scheduleId`, `bars`, `line`, `points`) on a report: the run's numbers. Whombat keeps them and draws the
 *   report's chart on its card, the first message of its thread, the same way every run (report-threads.md).
 */
import { z } from 'zod';
import { Count, Timestamp } from '../domain/common.js';
import { REPORT_RECORD_POINTS_MAX, ReportPoint, ReportSeries } from '../domain/report-numbers.js';
import { ScheduleCheckInput } from '../domain/schedule-check.js';
import {
  SCHEDULE_PROMPT_MAX,
  SCHEDULE_REPORT_TITLE_MAX,
  ScheduleStatus,
  ScheduleWhen,
} from '../domain/schedules.js';
import { AgentScheduleId, ConversationId, MessageId } from '../ids.js';
import type { McpTool } from './mcp.js';

export const SCHEDULE_TOOL_ACTIONS = ['create', 'list', 'cancel', 'check', 'report', 'record'] as const;

/**
 * What `schedule` takes: `create` needs `when` and `prompt`, `cancel` needs `scheduleId`, `check` and `report` both
 * `scheduleId` and what they are named for, `record` `scheduleId`, `bars` and `points`.
 */
export const ScheduleToolInput = z
  .object({
    action: z.enum(SCHEDULE_TOOL_ACTIONS),
    when: ScheduleWhen.optional().describe(
      'create: {kind: "at", at: ISO time with offset} once, {kind: "every", minutes} (5 or more), or {kind: "cron", expr, zone}',
    ),
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(SCHEDULE_PROMPT_MAX)
      .optional()
      .describe('create: what to do in that turn, written to yourself, with what you need to know then'),
    scheduleId: AgentScheduleId.optional().describe('cancel, check, report or record: which one (from list)'),
    check: ScheduleCheckInput.optional().describe(
      'create or check: one read Whombat does itself at each run, waking you only when it changes or its condition comes to hold',
    ),
    report: z
      .string()
      .trim()
      .min(1)
      .max(SCHEDULE_REPORT_TITLE_MAX)
      .optional()
      .describe('create or report: a recurring report’s title, a few words (“Battery savings”)'),
    bars: ReportSeries.optional().describe(
      'record: the bars, one per day: their name as the reader sees it (“Saved that day”) and unit (“€”, “kWh”, “%”)',
    ),
    line: ReportSeries.nullable()
      .optional()
      .describe(
        'record: an optional line over the bars, such as a running total (“December so far”), and its unit',
      ),
    points: z
      .array(ReportPoint)
      .min(1)
      .max(REPORT_RECORD_POINTS_MAX)
      .optional()
      .describe(
        'record: {day: "YYYY-MM-DD", bar, line?} per day, this run’s day and any earlier day missing from the chart; a day sent again replaces it',
      ),
  })
  .superRefine((input, ctx) => {
    if (input.action === 'create' && !input.when)
      ctx.addIssue({ code: 'custom', path: ['when'], message: 'Say when.' });
    if (input.action === 'create' && !input.prompt)
      ctx.addIssue({ code: 'custom', path: ['prompt'], message: 'Say what to do then.' });
    if (
      (input.action === 'cancel' ||
        input.action === 'check' ||
        input.action === 'report' ||
        input.action === 'record') &&
      !input.scheduleId
    )
      ctx.addIssue({ code: 'custom', path: ['scheduleId'], message: 'Say which schedule.' });
    if (input.action === 'check' && !input.check)
      ctx.addIssue({ code: 'custom', path: ['check'], message: 'Say what to read and when to wake you.' });
    if (input.action === 'report' && !input.report)
      ctx.addIssue({ code: 'custom', path: ['report'], message: 'Give the report a title.' });
    if (input.action === 'record' && !input.bars)
      ctx.addIssue({ code: 'custom', path: ['bars'], message: 'Name the bars and their unit.' });
    if (input.action === 'record' && !input.points)
      ctx.addIssue({ code: 'custom', path: ['points'], message: 'Send the run’s numbers.' });
  });
export type ScheduleToolInput = z.input<typeof ScheduleToolInput>;

/** A schedule as the agent sees it in `schedule`'s answers. */
export const ScheduleToolItem = z.object({
  id: AgentScheduleId,
  when: ScheduleWhen,
  /** “Every day at 09:00 · Europe/Amsterdam” (`describeScheduleWhen`). */
  description: z.string(),
  prompt: z.string(),
  status: ScheduleStatus,
  nextAt: Timestamp.nullable(),
  endsAt: Timestamp.nullable(),
  runs: Count,
  conversationId: ConversationId,
  threadRootId: MessageId.nullable(),
  /** A report's title: its own thread is `threadRootId` (report-threads.md); null for any other schedule. */
  report: z.string().nullable().optional(),
  /** What Whombat reads at each run before it starts a turn, and what it last read; null for one that runs every time. */
  check: z
    .object({ reads: z.string(), lastRead: z.string().nullable(), holds: z.boolean() })
    .nullable()
    .optional(),
});
export type ScheduleToolItem = z.infer<typeof ScheduleToolItem>;

/**
 * `schedule`'s answer: `ok` with the schedule made or cancelled (null for `list`) and the agent's schedules this turn may
 * see, plus how many others it has; `invalid` with what to fix; `unavailable` when this turn can't schedule.
 */
export const ScheduleToolOutput = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    schedule: ScheduleToolItem.nullable(),
    schedules: z.array(ScheduleToolItem),
    others: Count,
  }),
  z.object({ status: z.literal('invalid'), problems: z.array(z.string()).min(1).max(10) }),
  z.object({ status: z.literal('unavailable'), message: z.string() }),
]);
export type ScheduleToolOutput = z.infer<typeof ScheduleToolOutput>;

function scheduleTool<I extends z.ZodObject, O extends z.ZodType>(def: McpTool<I, O>): McpTool<I, O> {
  return def;
}

export const SCHEDULE_MCP_TOOLS = {
  schedule: scheduleTool({
    name: 'schedule',
    title: 'Schedule a turn',
    description:
      'Schedule a turn of your own, here and for the person this turn is for: a reminder, a check later (“see whether the deploy finished in 30 minutes”), a monitor or a recurring report. action "create" with when ({kind: "at", at} once, {kind: "every", minutes} 5 or more, or {kind: "cron", expr, zone}) and prompt (what to do then, with what you will need to know); it is active at once, and its card with Cancel comes with your reply. A monitor that only looks whether one value changed or crossed a limit gets check: {connection, tool, arguments, path, wakeWhen, value}: Whombat reads it at each run without you and wakes you only when there is something to do; make the call yourself first to find the path. action "check" with scheduleId and check adds one to a schedule you have. A recurring report the person asked for (a daily or weekly roundup, not a follow-up of this thread’s work) also gets report, its title in a few words: it gets a thread of its own in this room with its card, every run posts there, and it runs until someone stops it; say in your reply that it has its own thread in Chat. action "report" with scheduleId and report makes one of your repeating schedules such a report. action "record" with scheduleId, bars, line and points sends a report run’s numbers: Whombat keeps them and draws the report’s chart on its card at the top of its thread, so you draw no chart for it. "list" shows yours; "cancel" ends one. A scheduled turn can’t wait for answers: it does what it can, posts what it found and asks once when it needs a person. At most 20 active; a repeating one that isn’t a report ends after 90 days.',
    input: ScheduleToolInput,
    output: ScheduleToolOutput,
    requiredKey: null,
    readOnly: false,
  }),
} as const;
