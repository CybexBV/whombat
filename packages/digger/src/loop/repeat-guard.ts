/**
 * Repeated-call guard for stuck tool loops, ported from Hermes's tool guardrails. A call repeats when it has the same
 * tool, the same arguments and the same result as before; a cycle repeats when the same few calls (A, B, A, B…) come
 * back with the same results. From `warnAt` repeats the model gets a note to change course; at `stopAt` the repeat is
 * blocked instead of run and the model is told why, while the turn carries on. Polling that sees a new result each
 * time is never flagged, tools marked `repeatable` are exempt, and new input from the person starts afresh.
 */
import type { ModelContentBlock, ModelToolCall } from '../model/types.js';
import { canonicalJson, digestToolInput } from '../writes/digest.js';
import type { LoopTool, RepeatGuardConfig } from './types.js';

/** Code on the result of a repeated call that was blocked instead of run. */
export const TOOL_REPEAT_LIMIT_CODE = 'tool_repeat_limit';
export const DEFAULT_REPEAT_WARN_AT = 3;
export const DEFAULT_REPEAT_STOP_AT = 5;
export const DEFAULT_REPEAT_WRAP_UP_AFTER = 3;
/** Longest cycle of calls the guard recognises. */
const MAX_CYCLE_PERIOD = 4;
/** Calls remembered per turn: enough for the longest cycle's laps up to the block, with room to spare. */
const HISTORY_LIMIT = 64;

interface ObservedCall {
  key: string;
  result: string;
}

export interface RepeatGuardState {
  history: ObservedCall[];
  /** Blocked calls since the last call that ran. */
  blockedInARow: number;
}

export interface RepeatVerdict {
  kind: 'warn' | 'block';
  toolName: string;
  /** Repeats so far: identical calls in a row, or laps of the cycle. */
  count: number;
  /** 1 for the same call again, 2–4 for a cycle of that many calls. */
  period: number;
}

export interface ResolvedRepeatGuardConfig {
  warnAt: number;
  stopAt: number;
  wrapUpAfter: number;
}

export function resolveRepeatGuardConfig(config?: RepeatGuardConfig): ResolvedRepeatGuardConfig {
  const stopAt = Math.max(2, Math.floor(config?.stopAt ?? DEFAULT_REPEAT_STOP_AT));
  const warnAt = Math.max(1, Math.min(stopAt - 1, Math.floor(config?.warnAt ?? DEFAULT_REPEAT_WARN_AT)));
  const wrapUpAfter = Math.max(1, Math.floor(config?.wrapUpAfter ?? DEFAULT_REPEAT_WRAP_UP_AFTER));
  return { warnAt, stopAt, wrapUpAfter };
}

export function createRepeatGuardState(): RepeatGuardState {
  return { history: [], blockedInARow: 0 };
}

export function resetRepeatGuardState(state: RepeatGuardState): void {
  state.history = [];
  state.blockedInARow = 0;
}

function callKey(call: ModelToolCall, tool: LoopTool | undefined): string {
  return tool ? `${call.name}\0${canonicalJson(call.input ?? {})}` : `${call.name}\0unknown`;
}

function sameCall(a: ObservedCall | undefined, b: ObservedCall | undefined): boolean {
  return a !== undefined && b !== undefined && a.key === b.key && a.result === b.result;
}

/** How many laps of `period` calls the end of the history repeats unchanged (1 means no repeat). */
function lapsOf(history: readonly ObservedCall[], period: number): number {
  const n = history.length;
  if (n < period) return 0;
  let laps = 1;
  while ((laps + 1) * period <= n) {
    for (let j = 0; j < period; j += 1) {
      if (!sameCall(history[n - 1 - j], history[n - 1 - j - laps * period])) return laps;
    }
    laps += 1;
  }
  return laps;
}

/** The shortest repeating pattern at the end of the history: the same call again before a cycle of several. */
function tailRepeat(history: readonly ObservedCall[]): { period: number; laps: number } | null {
  for (let period = 1; period <= MAX_CYCLE_PERIOD; period += 1) {
    const laps = lapsOf(history, period);
    if (laps >= 2) return { period, laps };
  }
  return null;
}

/** Decides, before it runs, whether a call would repeat once too often and should be blocked. */
export function checkToolRepeat(
  state: RepeatGuardState,
  call: ModelToolCall,
  tool: LoopTool | undefined,
  config: ResolvedRepeatGuardConfig,
): RepeatVerdict | undefined {
  if (tool?.repeatable === true) return undefined;
  const repeat = tailRepeat(state.history);
  if (!repeat || repeat.laps < config.stopAt - 1) return undefined;
  // The call continues the pattern when it is the one that came `period` calls ago.
  const expected = state.history[state.history.length - repeat.period];
  if (expected?.key !== callKey(call, tool)) return undefined;
  return { kind: 'block', toolName: call.name, count: repeat.laps + 1, period: repeat.period };
}

/** Counts a blocked call; true once the model has ignored enough blocks in a row that the turn should wrap up. */
export function noteBlockedRepeat(state: RepeatGuardState, config: ResolvedRepeatGuardConfig): boolean {
  state.blockedInARow += 1;
  return state.blockedInARow >= config.wrapUpAfter;
}

/** Records a call that ran with its result; returns a warning once it repeats `warnAt` times. */
export function observeToolResult(
  state: RepeatGuardState,
  call: ModelToolCall,
  tool: LoopTool | undefined,
  content: string | readonly ModelContentBlock[],
  config: ResolvedRepeatGuardConfig,
): RepeatVerdict | undefined {
  state.blockedInARow = 0;
  if (tool?.repeatable === true) {
    // An intentional poll breaks any pattern around it.
    state.history = [];
    return undefined;
  }
  state.history.push({ key: callKey(call, tool), result: digestToolInput(content) });
  if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT);
  const repeat = tailRepeat(state.history);
  if (!repeat || repeat.laps < config.warnAt) return undefined;
  return { kind: 'warn', toolName: call.name, count: repeat.laps, period: repeat.period };
}

function safeToolLabel(name: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(name) ? name : 'a tool';
}

/** Appends a model-facing note to a tool result that repeated `warnAt` times or more. */
export function appendRepeatRedirectNote(
  content: string | readonly ModelContentBlock[],
  verdict: RepeatVerdict,
  stopAt: number,
): string | readonly ModelContentBlock[] {
  const tool = safeToolLabel(verdict.toolName);
  const note =
    verdict.period === 1
      ? `[System note: You called ${tool} with the same arguments ${verdict.count} times in a row and got the same ` +
        `result each time. Don't repeat it: change the arguments, use another tool, or answer with what you ` +
        `already have. Identical call #${stopAt} will be blocked.]`
      : `[System note: The last ${verdict.count} rounds repeated the same ${verdict.period} tool calls (ending with ` +
        `${tool}) with the same arguments and results. Don't repeat the round: change the arguments, use another ` +
        `tool, or answer with what you already have. Round #${stopAt} will be blocked.]`;
  if (typeof content === 'string') {
    return content ? `${content}\n\n${note}` : note;
  }
  return [...content, { type: 'text', text: note }];
}

/** Model-facing error result for a repeated call that was blocked instead of run. */
export function formatRepeatBlockedToolResult(verdict: RepeatVerdict): string {
  const tool = safeToolLabel(verdict.toolName);
  const what =
    verdict.period === 1
      ? `${tool} already ran ${verdict.count - 1} times in a row with the same arguments and gave the same result each time`
      : `this would start round ${verdict.count} of the same ${verdict.period} tool calls, which keep giving the same results`;
  return (
    `Not run: ${what}. Use the result you already have, change the arguments, or try another way. ` +
    'If you are waiting for something to finish, wait longer between checks.'
  );
}
