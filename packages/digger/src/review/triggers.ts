/**
 * Hermes's background review cadence and gating rules.
 *
 * Tracks per-session user turns since the last memory review (`memoryNudgeInterval`, default 10)
 * and model iterations since the last skill review (`skillNudgeInterval`, default 10), resetting
 * each counter when its corresponding tool (`memory` / `skill_manage`) runs during a turn or when
 * its review fires. Suppresses reviews whenever Whombat or Hermes disables them (outsider turns,
 * capped turns, policy `review: false`, delegated children, cancelled/errored turns, empty answers).
 */
import type { DiggerLoopStatus } from '../loop/types.js';
import type { ModelMessage } from '../model/types.js';

export const DEFAULT_MEMORY_NUDGE_INTERVAL = 10;
export const DEFAULT_SKILL_NUDGE_INTERVAL = 10;

export interface SessionReviewCounters {
  turnsSinceMemory: number;
  itersSinceSkill: number;
  hydrated: boolean;
}

export interface ReviewTriggerConfig {
  /** User turns between automatic memory reviews (0 disables; default 10). */
  memoryNudgeInterval?: number;
  /** Model iterations between automatic skill reviews (0 disables; default 10). */
  skillNudgeInterval?: number;
}

export type ReviewSkipReason =
  | 'disabled'
  | 'outside'
  | 'policy_off'
  | 'delegate_child'
  | 'turn_not_done'
  | 'empty_response'
  | 'not_due'
  | 'no_tools_available'
  | 'session_busy'
  | 'review_already_running'
  | 'session_forgotten'
  | 'engine_stopped';

export interface TurnReviewStats {
  modelIterations: number;
  iterationsSinceLastSkillManage: number;
  calledMemoryTool: boolean;
  calledSkillManageTool: boolean;
  priorUserTurns: number;
}

export interface ReviewTriggerInput {
  /** Outcome status of the finished turn (`'done'` required for review). */
  turnStatus: DiggerLoopStatus;
  /** Standing answer text emitted before `answered`. */
  finalText: string;
  /** Full session message history after the turn (used for cold-resume hydration and tool stats). */
  messages?: readonly ModelMessage[];
  /** Index in `messages` where this turn began (defaults to the last user message in `messages`). */
  turnMessageStartIndex?: number;
  /** Explicit model call count for this turn (overrides count derived from `messages`). */
  modelCalls?: number;
  /** Explicit override for whether the `memory` tool was called during this turn. */
  calledMemoryTool?: boolean;
  /** Explicit override for whether `skill_manage` was called during this turn. */
  calledSkillManageTool?: boolean;
  /** Global `auxiliary.background_review.enabled` switch (default true). */
  enabled?: boolean;
  /** Outsider turn (`outside: true`): memory and review stay off. */
  outside?: boolean;
  /** Per-turn `policy.review` flag (`false` for capped turns, Looks ahead, update notes, invalid policy). */
  policyReview?: boolean;
  /** Explicit per-turn suppression (cron, internal jobs, reply-only recovery when quiet). */
  skipBackgroundReview?: boolean;
  /** Delegation nesting depth (> 0 suppresses automatic review). */
  delegateDepth?: number;
  /** Whether the `memory` tool is enabled and allowed by policy for this turn. */
  memoryAvailable: boolean;
  /** Whether `skill_manage` is enabled and allowed by policy for this turn. */
  skillManageAvailable: boolean;
  /** Optional explicit force override (e.g. manual refine), bypassing cadence intervals. */
  force?: 'memory' | 'skills' | 'both' | null;
}

export interface ReviewTriggerDecision {
  shouldRun: boolean;
  reason: 'scheduled' | ReviewSkipReason;
  reviewMemory: boolean;
  reviewSkills: boolean;
  nextCounters: SessionReviewCounters;
}

export function createInitialCounters(): SessionReviewCounters {
  return { turnsSinceMemory: 0, itersSinceSkill: 0, hydrated: false };
}

function findLastUserMessageIndex(messages: readonly ModelMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return i;
  }
  return 0;
}

/** Extracts per-turn iteration counts and tool-usage resets from the session transcript. */
export function extractTurnReviewStats(
  messages: readonly ModelMessage[] = [],
  turnMessageStartIndex?: number,
): TurnReviewStats {
  const startIdx =
    turnMessageStartIndex !== undefined &&
    turnMessageStartIndex >= 0 &&
    turnMessageStartIndex <= messages.length
      ? turnMessageStartIndex
      : findLastUserMessageIndex(messages);

  let priorUserTurns = 0;
  for (let i = 0; i < startIdx; i += 1) {
    if (messages[i]?.role === 'user') priorUserTurns += 1;
  }

  let modelIterations = 0;
  let iterationsSinceLastSkillManage = 0;
  let calledMemoryTool = false;
  let calledSkillManageTool = false;

  for (let i = startIdx; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg?.role !== 'assistant') continue;
    modelIterations += 1;
    iterationsSinceLastSkillManage += 1;
    const calls = msg.toolCalls ?? [];
    for (const call of calls) {
      if (call.name === 'memory') calledMemoryTool = true;
      if (call.name === 'skill_manage') {
        calledSkillManageTool = true;
        // Hermes resets `_iters_since_skill` right when `skill_manage` runs inside the tool batch.
        iterationsSinceLastSkillManage = 0;
      }
    }
  }

  return {
    modelIterations,
    iterationsSinceLastSkillManage,
    calledMemoryTool,
    calledSkillManageTool,
    priorUserTurns,
  };
}

/**
 * Pure cadence & gate evaluator matching Hermes's `turn_context._tick_memory_nudge`,
 * `turn_iteration_prep`, `tool_executor` resets, `review_signals.skill_review_due`,
 * and Whombat's policy/outsider switches.
 */
export function evaluateReviewTrigger(
  prevCounters: SessionReviewCounters,
  input: ReviewTriggerInput,
  config: ReviewTriggerConfig = {},
): ReviewTriggerDecision {
  const memoryInterval = Math.max(0, Math.trunc(config.memoryNudgeInterval ?? DEFAULT_MEMORY_NUDGE_INTERVAL));
  const skillInterval = Math.max(0, Math.trunc(config.skillNudgeInterval ?? DEFAULT_SKILL_NUDGE_INTERVAL));

  const next: SessionReviewCounters = { ...prevCounters };
  const stats = extractTurnReviewStats(input.messages, input.turnMessageStartIndex);

  // Hydrate turnsSinceMemory once on cold resume from prior history, matching Hermes `turn_context.py`.
  if (!next.hydrated && stats.priorUserTurns > 0) {
    if (memoryInterval > 0 && next.turnsSinceMemory === 0) {
      next.turnsSinceMemory = stats.priorUserTurns % memoryInterval;
    }
  }
  next.hydrated = true;

  // Turn-level gates evaluated before advancing/firing.
  if (input.turnStatus !== 'done') {
    return {
      shouldRun: false,
      reason: 'turn_not_done',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }
  if (!input.finalText.trim()) {
    return {
      shouldRun: false,
      reason: 'empty_response',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }
  if (input.outside) {
    return {
      shouldRun: false,
      reason: 'outside',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }
  if (input.policyReview === false) {
    return {
      shouldRun: false,
      reason: 'policy_off',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }

  // Advance counters identically to Hermes: memory ticks at turn start; mid-turn `memory` resets counter;
  // skill iterations increment per model call and reset whenever `skill_manage` ran.
  let memoryDue = false;
  if (memoryInterval > 0 && input.memoryAvailable) {
    next.turnsSinceMemory += 1;
    if (next.turnsSinceMemory >= memoryInterval) {
      next.turnsSinceMemory = 0;
      memoryDue = true;
    }
    const usedMemory = input.calledMemoryTool ?? stats.calledMemoryTool;
    if (usedMemory) {
      next.turnsSinceMemory = 0;
    }
  }

  let skillDue = false;
  if (skillInterval > 0 && input.skillManageAvailable) {
    const usedSkillManage = input.calledSkillManageTool ?? stats.calledSkillManageTool;
    if (usedSkillManage) {
      next.itersSinceSkill = stats.iterationsSinceLastSkillManage;
    } else {
      const turnIters =
        input.modelCalls !== undefined && input.modelCalls > 0
          ? Math.trunc(input.modelCalls)
          : Math.max(1, stats.modelIterations);
      next.itersSinceSkill += turnIters;
    }
    if (next.itersSinceSkill >= skillInterval) {
      skillDue = true;
      next.itersSinceSkill = 0;
    }
  }

  // Explicit force overrides intervals (still respecting switches and tool availability).
  if (input.force) {
    const wantMem = input.force === 'memory' || input.force === 'both';
    const wantSkill = input.force === 'skills' || input.force === 'both';
    const reviewMemory = wantMem && input.memoryAvailable;
    const reviewSkills = wantSkill && input.skillManageAvailable;
    if (!reviewMemory && !reviewSkills) {
      return {
        shouldRun: false,
        reason: 'no_tools_available',
        reviewMemory: false,
        reviewSkills: false,
        nextCounters: next,
      };
    }
    if (reviewMemory) next.turnsSinceMemory = 0;
    if (reviewSkills) next.itersSinceSkill = 0;
    return { shouldRun: true, reason: 'scheduled', reviewMemory, reviewSkills, nextCounters: next };
  }

  // Automatic-review suppression gates (matching Hermes `background_review_enabled`).
  if (input.enabled === false || input.skipBackgroundReview) {
    return {
      shouldRun: false,
      reason: 'disabled',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }
  if ((input.delegateDepth ?? 0) > 0) {
    return {
      shouldRun: false,
      reason: 'delegate_child',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }
  if (!input.memoryAvailable && !input.skillManageAvailable) {
    return {
      shouldRun: false,
      reason: 'no_tools_available',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }

  if (!memoryDue && !skillDue) {
    return {
      shouldRun: false,
      reason: 'not_due',
      reviewMemory: false,
      reviewSkills: false,
      nextCounters: next,
    };
  }

  return {
    shouldRun: true,
    reason: 'scheduled',
    reviewMemory: memoryDue && input.memoryAvailable,
    reviewSkills: skillDue && input.skillManageAvailable,
    nextCounters: next,
  };
}
