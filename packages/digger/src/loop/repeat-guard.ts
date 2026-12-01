/**
 * Repeated-call guard for stuck tool loops, ported from Hermes's tool guardrails. A call repeats when it is the same
 * tool with the same arguments as the call before it; a cycle repeats when the same few calls (A, B, A, B…) come back
 * the same way. From `warnAt` repeats the model gets a note to change course; at `stopAt` the repeat is blocked
 * instead of run and the model is told why, while the turn carries on.
 *
 * - A tool that only reads repeats only when its result is the same too, so polling that sees a new result each time
 *   is never flagged.
 * - A call that changes something (sends, posts, writes, runs a command) repeats on its arguments alone: its result
 *   differs each time (a new message id, say), and a send that keeps "succeeding" is exactly the loop to stop.
 * - Identical calls at least `spacingMs` apart are not repeats: checking again later is legitimate. For a call that
 *   changes something the gap counts from when the one before it finished, so a slow send made again at once is still
 *   a repeat; for a call that only reads it counts from when the one before it started, so a check that waits inside
 *   itself (`sleep 60 && status`) is a check made again later.
 * - Tools marked `repeatable` are exempt, and new input from the person starts afresh.
 */
import type { ModelContentBlock, ModelToolCall } from '../model/types.js';
import { canonicalJson, digestToolInput } from '../writes/digest.js';
import { writeEffectOf } from '../writes/effects.js';
import type { LoopTool, RepeatGuardConfig } from './types.js';

/** Code on the result of a repeated call that was blocked instead of run. */
export const TOOL_REPEAT_LIMIT_CODE = 'tool_repeat_limit';
export const DEFAULT_REPEAT_WARN_AT = 3;
export const DEFAULT_REPEAT_STOP_AT = 5;
export const DEFAULT_REPEAT_WRAP_UP_AFTER = 3;
export const DEFAULT_REPEAT_SPACING_MS = 30_000;
/** Longest cycle of calls the guard recognises. */
const MAX_CYCLE_PERIOD = 4;
/** Calls remembered per turn: enough for the longest cycle's laps up to the block, with room to spare. */
const HISTORY_LIMIT = 64;

interface ObservedCall {
  key: string;
  /** Digest of the result; empty for a call that changes something, whose result is not compared. */
  result: string;
  /** Epoch ms when the call started. */
  at: number;
  /** Epoch ms when the call finished. */
  finishedAt: number;
  /** Whether the call could change something outside: then its result doesn't count. */
  changes: boolean;
}

export interface RepeatGuardState {
  history: ObservedCall[];
  /** Replies in a row whose calls were all blocked, since the last call that ran. */
  blockedInARow: number;
}

export interface RepeatVerdict {
  kind: 'warn' | 'block';
  toolName: string;
  /** Repeats so far: identical calls in a row, or laps of the cycle. */
  count: number;
  /** 1 for the same call again, 2–4 for a cycle of that many calls. */
  period: number;
  /** True when the call changes something, so only its arguments were compared, not its result. */
  changes: boolean;
}

export interface ResolvedRepeatGuardConfig {
  warnAt: number;
  stopAt: number;
  wrapUpAfter: number;
  spacingMs: number;
}

export function resolveRepeatGuardConfig(config?: RepeatGuardConfig): ResolvedRepeatGuardConfig {
  const stopAt = Math.max(2, Math.floor(config?.stopAt ?? DEFAULT_REPEAT_STOP_AT));
  const warnAt = Math.max(1, Math.min(stopAt - 1, Math.floor(config?.warnAt ?? DEFAULT_REPEAT_WARN_AT)));
  const wrapUpAfter = Math.max(1, Math.floor(config?.wrapUpAfter ?? DEFAULT_REPEAT_WRAP_UP_AFTER));
  const spacing = config?.spacingMs;
  const spacingMs =
    typeof spacing === 'number' && !Number.isNaN(spacing) ? Math.max(0, spacing) : DEFAULT_REPEAT_SPACING_MS;
  return { warnAt, stopAt, wrapUpAfter, spacingMs };
}

export function createRepeatGuardState(): RepeatGuardState {
  return { history: [], blockedInARow: 0 };
}

export function resetRepeatGuardState(state: RepeatGuardState): void {
  state.history = [];
  state.blockedInARow = 0;
}

/** What makes two calls the same call: the tool's name and its arguments, whatever order their keys come in. */
export function toolCallKey(call: ModelToolCall): string {
  return `${call.name}\0${canonicalJson(call.input ?? {})}`;
}

function callKey(call: ModelToolCall, tool: LoopTool | undefined): string {
  return tool ? toolCallKey(call) : `${call.name}\0unknown`;
}

/**
 * Whether a call could change something: a tool not marked read-only, unless it is a shell command that only reads.
 * An unknown tool ran nothing.
 */
function callChanges(call: ModelToolCall, tool: LoopTool | undefined): boolean {
  if (!tool || tool.readOnly === true) return false;
  return writeEffectOf(tool.name, call.input) !== 'none';
}

/**
 * When the spacing to the next identical call starts: a change counts from its finish, because a slow send made again
 * at once is still a repeat; a read counts from its start, because a read that waits inside itself is a later check.
 */
function spacingFrom(call: ObservedCall): number {
  return call.changes ? call.finishedAt : call.at;
}

/** Whether `later` repeats `earlier`: the same call, with the same result where that counts, made soon after it. */
function repeats(
  later: ObservedCall | undefined,
  earlier: ObservedCall | undefined,
  spacingMs: number,
): boolean {
  return (
    later !== undefined &&
    earlier !== undefined &&
    later.key === earlier.key &&
    later.result === earlier.result &&
    later.at - spacingFrom(earlier) < spacingMs
  );
}

/** How many laps of `period` calls the end of the history repeats unchanged (1 means no repeat). */
function lapsOf(history: readonly ObservedCall[], period: number, spacingMs: number): number {
  const n = history.length;
  if (n < period) return 0;
  let laps = 1;
  while ((laps + 1) * period <= n) {
    // Each lap is compared with the one just before it, so a long enough gap between two laps ends the count.
    for (let j = 0; j < period; j += 1) {
      const later = history[n - 1 - j - (laps - 1) * period];
      const earlier = history[n - 1 - j - laps * period];
      if (!repeats(later, earlier, spacingMs)) return laps;
    }
    laps += 1;
  }
  return laps;
}

/** The shortest repeating pattern at the end of the history: the same call again before a cycle of several. */
function tailRepeat(
  history: readonly ObservedCall[],
  spacingMs: number,
): { period: number; laps: number } | null {
  for (let period = 1; period <= MAX_CYCLE_PERIOD; period += 1) {
    const laps = lapsOf(history, period, spacingMs);
    if (laps >= 2) return { period, laps };
  }
  return null;
}

/**
 * Decides, before it runs, whether a call would repeat once too often and should be blocked. `now` is when the call
 * is about to start.
 */
export function checkToolRepeat(
  state: RepeatGuardState,
  call: ModelToolCall,
  tool: LoopTool | undefined,
  config: ResolvedRepeatGuardConfig,
  now: number = Date.now(),
): RepeatVerdict | undefined {
  if (tool?.repeatable === true) return undefined;
  const repeat = tailRepeat(state.history, config.spacingMs);
  if (!repeat || repeat.laps < config.stopAt - 1) return undefined;
  // Any call of the repeating round is blocked, not only the one due next: a reply can hold a whole round, and each of
  // its calls is checked before the one before it has run. Blocked calls leave the history as it is, so the round
  // stays blocked until a different call runs.
  const key = callKey(call, tool);
  const round = state.history.slice(-repeat.period);
  const last = round.findLast((observed) => observed.key === key);
  if (!last || now - spacingFrom(last) >= config.spacingMs) return undefined;
  return {
    kind: 'block',
    toolName: call.name,
    count: repeat.laps + 1,
    period: repeat.period,
    changes: last.changes,
  };
}

/**
 * Counts a reply whose calls were all blocked and none ran; true once the model has ignored enough blocks in a row that
 * the turn should wrap up. A reply counts once however many calls it held: a round of three calls sent together is one
 * attempt by the model, not three.
 */
export function noteBlockedRepeat(state: RepeatGuardState, config: ResolvedRepeatGuardConfig): boolean {
  state.blockedInARow += 1;
  return state.blockedInARow >= config.wrapUpAfter;
}

/**
 * Records a call that ran with its result and when it started and finished; returns a warning once it repeats `warnAt`
 * times.
 */
export function observeToolResult(
  state: RepeatGuardState,
  call: ModelToolCall,
  tool: LoopTool | undefined,
  content: string | readonly ModelContentBlock[],
  config: ResolvedRepeatGuardConfig,
  startedAt: number = Date.now(),
  finishedAt: number = startedAt,
): RepeatVerdict | undefined {
  state.blockedInARow = 0;
  if (tool?.repeatable === true) {
    // An intentional poll breaks any pattern around it.
    state.history = [];
    return undefined;
  }
  const changes = callChanges(call, tool);
  state.history.push({
    key: callKey(call, tool),
    result: changes ? '' : digestToolInput(content),
    at: startedAt,
    finishedAt: Math.max(startedAt, finishedAt),
    changes,
  });
  if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT);
  const repeat = tailRepeat(state.history, config.spacingMs);
  if (!repeat || repeat.laps < config.warnAt) return undefined;
  return { kind: 'warn', toolName: call.name, count: repeat.laps, period: repeat.period, changes };
}

function safeToolLabel(name: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(name) ? name : 'a tool';
}

function seconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

/** Appends a model-facing note to a tool result that repeated `warnAt` times or more. */
export function appendRepeatRedirectNote(
  content: string | readonly ModelContentBlock[],
  verdict: RepeatVerdict,
  stopAt: number,
): string | readonly ModelContentBlock[] {
  const tool = safeToolLabel(verdict.toolName);
  const sameResult = verdict.changes ? '' : ' and got the same result each time';
  const note =
    verdict.period === 1
      ? `[System note: You called ${tool} with the same arguments ${verdict.count} times in a row${sameResult}. ` +
        `Don't repeat it: change the arguments, use another tool, or answer with what you already have. ` +
        `Identical call #${stopAt} will be blocked.]`
      : `[System note: The last ${verdict.count} rounds repeated the same ${verdict.period} tool calls (ending with ` +
        `${tool}) with the same arguments. Don't repeat the round: change the arguments, use another tool, or ` +
        `answer with what you already have. Round #${stopAt} will be blocked.]`;
  if (typeof content === 'string') {
    return content ? `${content}\n\n${note}` : note;
  }
  return [...content, { type: 'text', text: note }];
}

/** Model-facing error result for a repeated call that was blocked instead of run. */
export function formatRepeatBlockedToolResult(
  verdict: RepeatVerdict,
  spacingMs: number = DEFAULT_REPEAT_SPACING_MS,
): string {
  const tool = safeToolLabel(verdict.toolName);
  const what =
    verdict.period === 1
      ? `${tool} already ran ${verdict.count - 1} times in a row with the same arguments` +
        (verdict.changes ? '' : ' and gave the same result each time')
      : `this would start round ${verdict.count} of the same ${verdict.period} tool calls`;
  return (
    `Not run: ${what}. If you are waiting for something to change, wait at least ${seconds(spacingMs)} seconds ` +
    'before you check again. Otherwise change your approach: use the result you already have, change the ' +
    'arguments, or try another way.'
  );
}
