/**
 * Arguments-only repeated-call guard preventing stuck tool loops.
 * Compares each model tool call against the immediately preceding call (name + canonical input).
 * At `warnAt`, appends a model-facing redirect note to the tool result; at `stopAt`, blocks execution.
 * New user input (steer/follow-up) or a `repeatable` tool resets the streak.
 */
import type { ModelContentBlock, ModelToolCall } from '../model/types.js';
import { canonicalJson } from '../writes/digest.js';
import type { LoopTool, RepeatGuardConfig } from './types.js';

export const TOOL_REPEAT_LIMIT_CODE = 'tool_repeat_limit';
export const DEFAULT_REPEAT_WARN_AT = 3;
export const DEFAULT_REPEAT_STOP_AT = 5;

export interface RepeatGuardState {
  key?: string;
  count: number;
}

export interface RepeatVerdict {
  kind: 'warn' | 'stop';
  callId: string;
  toolName: string;
  count: number;
}

export interface ResolvedRepeatGuardConfig {
  warnAt: number;
  stopAt: number;
}

export function resolveRepeatGuardConfig(config?: RepeatGuardConfig): ResolvedRepeatGuardConfig {
  const stopAt = Math.max(2, Math.floor(config?.stopAt ?? DEFAULT_REPEAT_STOP_AT));
  const warnAt = Math.max(1, Math.min(stopAt - 1, Math.floor(config?.warnAt ?? DEFAULT_REPEAT_WARN_AT)));
  return { warnAt, stopAt };
}

export function createRepeatGuardState(): RepeatGuardState {
  return { count: 0 };
}

export function resetRepeatGuardState(state: RepeatGuardState): void {
  state.key = undefined;
  state.count = 0;
}

/** Observes one tool call in assistant order and returns a warn or stop verdict if thresholds are hit. */
export function observeToolRepeat(
  state: RepeatGuardState,
  call: ModelToolCall,
  tool: LoopTool | undefined,
  config: ResolvedRepeatGuardConfig,
): RepeatVerdict | undefined {
  if (tool?.repeatable === true) {
    resetRepeatGuardState(state);
    return undefined;
  }
  const key = tool ? `${call.name}\0${canonicalJson(call.input ?? {})}` : `${call.name}\0unknown`;
  state.count = state.key === key ? state.count + 1 : 1;
  state.key = key;

  if (state.count >= config.stopAt) {
    return { kind: 'stop', callId: call.id, toolName: call.name, count: state.count };
  }
  if (state.count === config.warnAt) {
    return { kind: 'warn', callId: call.id, toolName: call.name, count: state.count };
  }
  return undefined;
}

function safeToolLabel(name: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(name) ? name : 'a tool';
}

/** Appends a model-facing redirect note to a tool result after repeated identical calls. */
export function appendRepeatRedirectNote(
  content: string | readonly ModelContentBlock[],
  verdict: RepeatVerdict,
  stopAt: number,
): string | readonly ModelContentBlock[] {
  const note =
    `[System note: You called ${safeToolLabel(verdict.toolName)} with the same arguments ` +
    `${verdict.count} times in a row. Change your approach: use different arguments or another tool, ` +
    `or answer with what you already know. Identical call #${stopAt} will be blocked.]`;
  if (typeof content === 'string') {
    return content ? `${content}\n\n${note}` : note;
  }
  return [...content, { type: 'text', text: note }];
}

/** Model-facing error result returned when the repeated call is blocked instead of executed. */
export function formatRepeatBlockedToolResult(verdict: RepeatVerdict): string {
  return `Not executed: ${safeToolLabel(verdict.toolName)} was called with the same arguments ${verdict.count} times in a row.`;
}

/** Plain-English user-visible message when the turn halts due to repeated identical calls. */
export function formatRepeatStopMessage(): string {
  return 'I stopped because I got stuck repeating the same step. Please rephrase or let me know how you’d like me to proceed.';
}
