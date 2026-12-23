/**
 * A check on a repeating schedule (Whombat schedule-checks.md): one read of a connection that Whombat does by itself at
 * each run, and what must be true of the answer to wake the agent. Nothing to do costs no turn: a schedule that looked
 * every five minutes with the whole chat in front of the model was nine tenths of a Whombat's AI use. Pure: the shape,
 * what is wrong with one, and what a reading means.
 */
import { z } from 'zod';
import { JsonObject } from './common.js';
import { jsonPointerGet } from './home.js';
import type { ScheduleWhen } from './schedules.js';

/**
 * What wakes the agent: the value `changes`; or it comes to be equal (`is`), different (`is_not`), under (`below`),
 * over (`above`) or holding some text (`contains`). All but `changes` wake once when it becomes so, and again only after
 * it stopped being so.
 */
export const SCHEDULE_CHECK_CONDITIONS = ['changes', 'is', 'is_not', 'below', 'above', 'contains'] as const;
export const ScheduleCheckCondition = z.enum(SCHEDULE_CHECK_CONDITIONS);
export type ScheduleCheckCondition = z.infer<typeof ScheduleCheckCondition>;

export const SCHEDULE_CHECK_VALUE_MAX = 500;
/** A value as people and the agent read it back, clipped. */
export const SCHEDULE_CHECK_SHOWN_MAX = 300;

const shape = {
  tool: z.string().trim().min(1).max(128).describe('A read-only tool of it (connection_tools lists them)'),
  arguments: JsonObject.optional().describe('Its arguments, the same at every look'),
  path: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe(
      'JSON pointer to the one value to watch in the answer (“/usb/connected”); without it the whole text',
    ),
  wakeWhen: ScheduleCheckCondition.describe(
    '“changes”, or with value: “is”, “is_not”, “below”, “above” (numbers), “contains” (text)',
  ),
  value: z
    .union([z.string().max(SCHEDULE_CHECK_VALUE_MAX), z.number(), z.boolean()])
    .optional()
    .describe('What it is held against; none for “changes”'),
} as const;

/** A check as the agent writes it: the connection by its handle. */
export const ScheduleCheckInput = z.object({
  connection: z.string().trim().min(1).max(80).describe('The connection’s handle'),
  ...shape,
});
export type ScheduleCheckInput = z.infer<typeof ScheduleCheckInput>;

/** A check as stored: the connection itself, so a new handle or label changes nothing. */
export const ScheduleCheck = z.object({ connectionId: z.string().min(1), ...shape });
export type ScheduleCheck = z.infer<typeof ScheduleCheck>;

/**
 * Why a check woke the agent: its value `changed`, its condition came to `holds`, it couldn't be read several times in a
 * row (`unreadable`), or the schedule's days are up (`ending`), after which nobody looks any more.
 */
export const SCHEDULE_CHECK_REASONS = ['changed', 'holds', 'unreadable', 'ending'] as const;
export const ScheduleCheckReason = z.enum(SCHEDULE_CHECK_REASONS);
export type ScheduleCheckReason = z.infer<typeof ScheduleCheckReason>;

/** What is wrong with a check, each as one sentence for the agent; none when it can be tried. */
export function scheduleCheckProblems(
  check: Pick<ScheduleCheck, 'path' | 'wakeWhen' | 'value'>,
  when: ScheduleWhen,
  report: boolean,
): string[] {
  const out: string[] = [];
  if (when.kind === 'at') out.push('A check repeats: give the schedule {kind: "every"} or {kind: "cron"}.');
  if (report) out.push('A report posts at every run, so it can’t wait for a check. Use one or the other.');
  if (check.path && !check.path.startsWith('/'))
    out.push('path is a JSON pointer: it starts with “/”, like “/usb/connected”.');
  if (check.wakeWhen === 'changes') {
    if (check.value !== undefined) out.push('wakeWhen “changes” takes no value.');
  } else if (check.value === undefined) out.push(`wakeWhen “${check.wakeWhen}” needs a value.`);
  else if ((check.wakeWhen === 'below' || check.wakeWhen === 'above') && typeof check.value !== 'number')
    out.push(`wakeWhen “${check.wakeWhen}” needs a number as value.`);
  else if (check.wakeWhen === 'contains' && typeof check.value !== 'string')
    out.push('wakeWhen “contains” needs a text as value.');
  return out;
}

/** The value a check watches in an answer: at its pointer (undefined when it isn't there), else the whole text. */
export function scheduleCheckValue(
  check: Pick<ScheduleCheck, 'path'>,
  answer: { document: unknown; text: string },
): unknown {
  if (!check.path) return answer.text;
  return answer.document === null ? undefined : jsonPointerGet(answer.document, check.path);
}

const asNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** A value as one text: a text as it is, anything else as JSON, nothing as “(not there)”. */
export function scheduleCheckText(value: unknown): string {
  if (value === undefined) return '(not there)';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Whether the condition holds for a value; null when it can't be told (`below` and `above` of something that isn't a
 * number), which counts as a look that failed rather than as “no”.
 */
export function scheduleCheckHolds(
  check: Pick<ScheduleCheck, 'wakeWhen' | 'value'>,
  value: unknown,
): boolean | null {
  switch (check.wakeWhen) {
    case 'changes':
      return false;
    case 'is':
      return scheduleCheckText(value) === scheduleCheckText(check.value);
    case 'is_not':
      return scheduleCheckText(value) !== scheduleCheckText(check.value);
    case 'contains':
      return scheduleCheckText(value).includes(String(check.value));
    default: {
      const n = asNumber(value);
      if (n === null) return null;
      return check.wakeWhen === 'below' ? n < Number(check.value) : n > Number(check.value);
    }
  }
}

/** A check in one line for the agent: “link_gateway_status /usb/connected is true”. */
export function describeScheduleCheck(
  check: Pick<ScheduleCheck, 'tool' | 'path' | 'wakeWhen' | 'value'>,
): string {
  const what = check.path ? `${check.tool} ${check.path}` : check.tool;
  return check.wakeWhen === 'changes'
    ? `${what} changes`
    : `${what} ${check.wakeWhen.replace('_', ' ')} ${scheduleCheckText(check.value)}`;
}
