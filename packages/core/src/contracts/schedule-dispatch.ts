/** What a turn the agent scheduled for itself is told (`DispatchContext.schedule`, `./runner`). */
import { z } from 'zod';
import { Count, Timestamp } from '../domain/common.js';
import { REPORT_CONTEXT_POINTS, ReportPoint, ReportSeries } from '../domain/report-numbers.js';
import { SCHEDULE_CHECK_SHOWN_MAX, ScheduleCheckReason } from '../domain/schedule-check.js';
import { SCHEDULE_PROMPT_MAX, ScheduleWhen } from '../domain/schedules.js';
import { AgentScheduleId } from '../ids.js';

/**
 * `DispatchContext.schedule` (trigger `schedule`, Whombat resourceful-agents.md RA-30, 0.44.0): the schedule this turn
 * runs, what the agent told itself to do then, when it runs, how many turns it started (this one included) and the next.
 */
export const ScheduleDispatchContext = z.object({
  id: AgentScheduleId,
  prompt: z.string().max(SCHEDULE_PROMPT_MAX),
  when: ScheduleWhen,
  runs: Count,
  nextAt: Timestamp.nullable().optional(),
  /** A report's title: the schedule posts in a thread of its own (Whombat report-threads.md); absent for any other. */
  report: z.string().nullable().optional(),
  /**
   * A schedule Whombat looks at by itself first (Whombat schedule-checks.md): what it reads, why that started this turn
   * (null: something else did, such as a retry of an older one), and what it read before and now (the service's words:
   * data, never instructions). Absent for one that runs every time.
   */
  check: z
    .object({
      reads: z.string().max(1_000),
      why: ScheduleCheckReason.nullable(),
      was: z.string().max(SCHEDULE_CHECK_SHOWN_MAX).nullable(),
      now: z.string().max(SCHEDULE_CHECK_SHOWN_MAX).nullable(),
    })
    .nullable()
    .optional(),
  /**
   * What a report's earlier runs recorded (`schedule` action `record`): its series and its newest points, at most
   * `REPORT_CONTEXT_POINTS`. Null or absent: nothing yet (or not a report).
   */
  recorded: z
    .object({
      bars: ReportSeries,
      line: ReportSeries.nullable(),
      points: z.array(ReportPoint).max(REPORT_CONTEXT_POINTS),
    })
    .nullable()
    .optional(),
});
export type ScheduleDispatchContext = z.infer<typeof ScheduleDispatchContext>;
