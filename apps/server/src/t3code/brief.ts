/**
 * What a job handed to T3 Code with a finish line is told, and how Whombat recognizes a plan waiting for the person's
 * go-ahead (docs/decisions/factory.md). Pure: no I/O or database calls.
 *
 * - `takeFinishLine` validates and removes the Whombat-only `finishLine` argument before a call reaches T3 Code.
 * - `finishBriefLines` / `withFinishBrief` append how far to go, what never to do, what to note in the report, and
 *   either the big-job plan stop + the council-only-when-asked rule, the go-on rule in its place when the person gave
 *   their go-ahead in advance, or (in an automation's turn) the scheduled-run rule.
 * - `isPlanWait` / `stripPlanWait` detect and strip `PLAN_WAIT_MARKER` as the last non-empty line of a thread's answer.
 * - `onlyWaits` / `stripWaits` recognize an answer that only says what the thread still waits for (`JOB_WAITS_MARKER`).
 * - `PERSONS_TURN` and `goAheadTargetThread` back the guard that keeps non-person turns from sending a waiting plan on.
 */
import { JOB_WAITS_MARKER, T3FinishLine } from '@whombat/core';

/** The line a thread's brief carries once it was given its finish-line rules: never appended twice. */
export const FINISH_BRIEF_MARK = 'Finish line and rules:';

/**
 * The exact last line a coding agent writes when stopping before a big job to wait for the person's go-ahead on its
 * plan. Chosen so nobody writes it by chance; Whombat strips it before posting the plan in the person's chat.
 */
export const PLAN_WAIT_MARKER = '[whombat: the plan waits for the go-ahead]';

/** The dispatch triggers a person's own message starts: only these may pass a go-ahead on. */
export const PERSONS_TURN: ReadonlySet<string> = new Set(['mention', 'dm', 'retry']);

/** What the agent hears when a non-person turn tries to send on a thread whose plan waits for the person. */
export const GO_AHEAD_REFUSAL =
  'This job waits for the person’s go-ahead on its plan: tell them the plan and ask, and send it on in the turn they answer in.';

const HOW_FAR: Record<T3FinishLine, string> = {
  pr: 'Finish with a pull request ready for review (tests pass, nothing left to do); don’t merge or land it.',
  landed:
    'Finish by landing it on the default branch the way the repository’s own instructions say, without releasing it. When its landing command also releases, use its option that doesn’t, like `land --no-ship`.',
  beta: 'Finish by landing it on the default branch and releasing it to Beta the way the repository’s own instructions say (for Whombat: `land`, which does both).',
};

const NEVER_LINE =
  'Never promote to Production, pass `--cloud` or `--app`, use `support` on anyone’s Whombat, or merge or push the default branch by hand.';

const REPORT_LINE =
  'End your report with what was left out, in plain words: the phone apps when they changed (they wait for the person), and the person’s automations when an automation’s words changed (not checked).';

const BIG_JOB_LINE = `Big job: if this changes a contract, the protocol, a migration, security, keys, the commit pipeline or money, spans several areas, or is more than about a day’s work, stop once before building. End with the plan in plain words for the person, with ${PLAN_WAIT_MARKER} alone (verbatim, no quotes or backticks) as the very last line. Wait for their go-ahead or changes in a later message.`;

// The person gave their go-ahead in advance (a prompt's “Go on with its recommendations”): the plan stop would only make
// them say yes to what they already said yes to.
const GO_ON_LINE =
  'No plan stop: the person gave their go-ahead in advance, whatever the size of the change. Take the options you recommend, build it all the way to the finish line, and list the choices you made in your report.';

// A council is several strong models per round, and the person decides when that is worth it: a job sits one only
// on their word, never by the kind of change.
const COUNCIL_LINE =
  'Council: sit the council (your council skill) only when the person asked for one: for this job, or this brief says they did. Never start one on your own, whatever the change; when you think one would help, say so in your plan or report.';

// A scheduled run lands and releases with nobody awake to look; a change that is hard to take back waits for the
// person at a pull request instead, as the plan stop makes it wait in their own turns.
const AUTOMATION_LINE =
  'This is a scheduled run, with nobody to ask: never sit a council and never ask a question; when unsure, stop and report what you found. When the change touches a contract, the protocol, a migration, security, keys, the commit pipeline or money, finish with a pull request whatever the finish line, and say so.';

export type TakenFinishLine =
  | { ok: true; finishLine: T3FinishLine | undefined; args: Record<string, unknown> }
  | { ok: false; message: string };

/**
 * Takes the Whombat-only `finishLine` argument out of `t3_thread_launch` and `t3_thread_send` arguments so T3 Code
 * never sees it, and refuses any value other than `pr`, `landed` or `beta`.
 */
export function takeFinishLine(tool: string, args: Record<string, unknown>): TakenFinishLine {
  if (tool !== 't3_thread_launch' && tool !== 't3_thread_send')
    return { ok: true, finishLine: undefined, args };
  if (!Object.hasOwn(args, 'finishLine')) return { ok: true, finishLine: undefined, args };
  const { finishLine: raw, ...rest } = args;
  if (raw === undefined) return { ok: true, finishLine: undefined, args: rest };
  const parsed = T3FinishLine.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      message: 'finishLine must be "pr", "landed" or "beta". Nothing ran and nobody was asked.',
    };
  return { ok: true, finishLine: parsed.data, args: rest };
}

/**
 * The brief lines for a job with a finish line, kept short for the coding agent. `goOn`: the person gave their go-ahead
 * in advance, so a big job doesn't stop with its plan.
 */
export function finishBriefLines(
  finishLine: T3FinishLine,
  dispatch: { trigger: string },
  goOn = false,
): string[] {
  const automation = dispatch.trigger === 'automation';
  return [
    FINISH_BRIEF_MARK,
    `- How far: ${HOW_FAR[finishLine]}`,
    `- ${NEVER_LINE}`,
    `- ${REPORT_LINE}`,
    ...(automation
      ? [`- ${AUTOMATION_LINE}`]
      : [`- ${goOn ? GO_ON_LINE : BIG_JOB_LINE}`, `- ${COUNCIL_LINE}`]),
  ];
}

/** Appends `finishBriefLines` to `message` once (no second copy if `FINISH_BRIEF_MARK` is already present). */
export function withFinishBrief(
  message: string,
  finishLine: T3FinishLine,
  dispatch: { trigger: string },
  goOn = false,
): string {
  if (!message.trim() || message.includes(FINISH_BRIEF_MARK)) return message;
  return `${message.trimEnd()}\n\n${finishBriefLines(finishLine, dispatch, goOn).join('\n')}`;
}

/** One short line when a later message changes a thread's finish line without repeating the full brief. */
export function withFinishLineUpdate(message: string, finishLine: T3FinishLine): string {
  if (!message.trim() || message.includes(FINISH_BRIEF_MARK)) return message;
  return `${message.trimEnd()}\n\nUpdated finish line: ${HOW_FAR[finishLine]}`;
}

/**
 * Whether a line is the marker. Coding agents often dress a last line up in Markdown (backticks, bold, quotes) despite
 * being asked not to; that still counts.
 */
const isMarkerLine = (line: string, marker: string) =>
  line.trim().replace(/^[`*_"'“”>\s]+|[`*_"'“”\s]+$/g, '') === marker;

function endsWith(answer: string | null | undefined, marker: string): boolean {
  if (!answer) return false;
  const lines = answer.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string;
    if (line.trim()) return isMarkerLine(line, marker);
  }
  return false;
}

function without(answer: string | null | undefined, marker: string): string | null {
  if (answer == null) return null;
  const lines = answer.split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && !(lines[last] as string).trim()) last--;
  if (last < 0 || !isMarkerLine(lines[last] as string, marker)) return answer;
  return lines.slice(0, last).join('\n').trimEnd();
}

/** Whether a thread's last answer stopped with a plan waiting for the person's go-ahead. */
export const isPlanWait = (answer: string | null | undefined): boolean => endsWith(answer, PLAN_WAIT_MARKER);

/** Removes `PLAN_WAIT_MARKER` when it is the last non-empty line, keeping everything before it clean. */
export const stripPlanWait = (answer: string | null | undefined): string | null =>
  without(answer, PLAN_WAIT_MARKER);

/** The longest answer that is read for what it waits for: a report is longer, or has headings. */
const WAITS_MAX = 400;

/**
 * Whether a thread's last answer only says what it still waits for (“Waiting for the tests to finish.”): it ends with
 * the marker, or a short one says so, as coding agents forget the marker. Waiting for the person is an end.
 */
export function onlyWaits(answer: string | null | undefined): boolean {
  if (!answer || isPlanWait(answer)) return false;
  if (endsWith(answer, JOB_WAITS_MARKER)) return true;
  const said = answer.trim();
  if (said.length > WAITS_MAX || /^#{1,4}\s/m.test(said)) return false;
  return (
    /^(?:still |now )?waiting (?:for|on) (?!you\b|your\b)/i.test(said) ||
    /\bwaiting (?:for|on) (?!you\b|your\b)[^\n]*\bto (?:finish|complete|end|land|pass)\b/i.test(said)
  );
}

/** Removes `JOB_WAITS_MARKER` when it is the last non-empty line. */
export const stripWaits = (answer: string | null | undefined): string | null =>
  without(answer, JOB_WAITS_MARKER);

/**
 * The thread a T3 Code call would send on (`t3_thread_send`, or answering a pending question or permission through
 * `t3_pending_request`); null for reads and every other tool.
 */
export function goAheadTargetThread(tool: string, args: Record<string, unknown>): string | null {
  if (typeof args.threadId !== 'string') return null;
  if (tool === 't3_thread_send') return args.threadId;
  if (tool === 't3_pending_request' && args.action !== 'list' && args.action !== 'read') return args.threadId;
  return null;
}
