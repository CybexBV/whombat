/**
 * Post-answer review coordinator and integration entry point (`createPostTurnReviewer`).
 *
 * Guarantees:
 * - Never delays the turn's answer: `afterTurn` evaluates triggers synchronously, launches the
 *   review asynchronously, and returns immediately after `answered`.
 * - Never overlaps another live turn of the same session: `beginTurn(sessionId)` cancels any
 *   running review for that session (awaiting a bounded acknowledgement grace) and fences further
 *   calls; reviews on other sessions keep running unaffected.
 * - Stops cleanly when the engine stops (`stop()` or `engineSignal` abort) and when a session is
 *   forgotten (`forgetSession(sessionId)`).
 * - Reports usage via `onUsage` and `ReviewOutcome.usage` even on cancellation, error, or limit.
 * - Optionally writes and cleans up Whombat's `whombat-review/` marker files synchronously around
 *   each running review so pod quiesce/stop paths observe live reviews.
 */
import { closeSync, constants as fsConstants, mkdirSync, openSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { DiggerLoopResult } from '../loop/types.js';
import type { MemoryStore } from '../memory/store.ts';
import type {
  ModelEffort,
  ModelMessage,
  ModelReasoningOptions,
  ModelTextBlock,
  ModelToolDefinition,
  ModelTransport,
} from '../model/types.js';
import type { SkillCatalog } from '../skills/catalog.ts';
import type { SkillManager } from '../skills/manager.ts';
import type { CompiledToolPolicy } from '../tools/types.ts';
import type { DiggerTurnUsage } from '../usage/usage.ts';
import {
  type ReviewActionRecord,
  type ReviewBudgetOptions,
  type ReviewOutcome,
  type ReviewResultKind,
  type ReviewRunStatus,
  runPostTurnReview,
} from './runner.ts';
import {
  createInitialCounters,
  evaluateReviewTrigger,
  type ReviewSkipReason,
  type ReviewTriggerConfig,
  type SessionReviewCounters,
} from './triggers.ts';

/** Bounded wait for a preempted review to acknowledge cancellation before a live turn proceeds. */
export const DEFAULT_REVIEW_CANCEL_GRACE_MS = 2_000;
/** Marker folder name inside `<profile>/` matching Whombat's `HERMES_REVIEW_DIR`. */
export const REVIEW_MARKER_DIR = 'whombat-review';

const MAX_FORGOTTEN_SESSIONS = 1_000;

export interface ReviewUsageReport {
  sessionId: string;
  dispatchId?: string;
  model: string;
  usage: DiggerTurnUsage;
  modelCalls: number;
  status: ReviewRunStatus;
  resultKind: ReviewResultKind;
  actions: readonly ReviewActionRecord[];
}

export interface ReviewCoordinatorOptions extends ReviewTriggerConfig, ReviewBudgetOptions {
  /** Global enable switch (`auxiliary.background_review.enabled`, default true). */
  enabled?: boolean;
  /** Optional profile root (`<profile>`) for writing `whombat-review/<pid>-<n>` markers while reviews run. */
  profileDir?: string | null;
  /** Optional explicit directory for review markers (overrides `<profileDir>/whombat-review`). */
  reviewMarkerDir?: string | null;
  /** Bounded wait when `beginTurn` cancels an in-flight review for the same session (default 2,000 ms). */
  cancelGraceMs?: number;
  /** Engine-lifetime abort signal: aborting it stops all running reviews and rejects new ones. */
  signal?: AbortSignal;
  /** Called whenever a review consumed tokens (even if cancelled, timed out, or errored). */
  onUsage?: (report: ReviewUsageReport) => void | Promise<void>;
  /** Called whenever a scheduled review finishes (best-effort; errors are swallowed). */
  onComplete?: (outcome: ReviewOutcome) => void | Promise<void>;
  /** Optional diagnostic logger. */
  log?: (message: string) => void;
}

export interface PostTurnReviewInput extends ReviewBudgetOptions {
  /** Result returned by `runDiggerLoop` after `answered`. */
  turnResult: Pick<DiggerLoopResult, 'status' | 'sessionId' | 'finalText' | 'modelCalls'>;
  /** Session id override (defaults to `turnResult.sessionId`). */
  sessionId?: string | null;
  dispatchId?: string;
  transport: ModelTransport;
  model: string;
  /** Session messages snapshot after the turn (deep-cloned before the review runs). */
  messages: readonly ModelMessage[];
  /** Index in `messages` where this turn began (optional; inferred from last user message when omitted). */
  turnMessageStartIndex?: number;
  systemPrompt?: string | readonly ModelTextBlock[];
  advertisedTools?: readonly ModelToolDefinition[];
  preserveCacheTools?: boolean;
  memoryStore?: MemoryStore | null;
  skillCatalog?: SkillCatalog | null;
  skillManager?: SkillManager | null;
  /** Compiled turn policy (used for `policy.review` and fail-closed tool checks). */
  policy?: CompiledToolPolicy | null;
  /** Explicit override for `policy.review` when no `CompiledToolPolicy` object is supplied. */
  policyReview?: boolean;
  /** Outsider turn (`outside: true`): review and memory stay off. */
  outside?: boolean;
  /** Suppresses automatic review for this turn (e.g. cron / internal turns). */
  skipBackgroundReview?: boolean;
  /** Delegation depth (> 0 suppresses automatic review). */
  delegateDepth?: number;
  /** Explicit override for whether `memory` was called during this turn. */
  calledMemoryTool?: boolean;
  /** Explicit override for whether `skill_manage` was called during this turn. */
  calledSkillManageTool?: boolean;
  /** Optional explicit force trigger (bypasses cadence intervals). */
  force?: 'memory' | 'skills' | 'both' | null;
  /** Optional explicit focus instruction. */
  focus?: string | null;
  /** Attended review relaxes the unattended memory delete gate (default false). */
  attended?: boolean;
  /** Per-turn enable override (falls back to coordinator `enabled`). */
  enabled?: boolean;
  cwd?: string;
  commandsHome?: string;
  effort?: ModelEffort;
  reasoning?: ModelReasoningOptions;
  maxTokens?: number;
  cacheTtl?: '5m' | '1h';
  /** Per-turn usage callback invoked in addition to the coordinator's `onUsage`. */
  onUsage?: (report: ReviewUsageReport) => void | Promise<void>;
}

export interface ScheduledReview {
  scheduled: boolean;
  reason: 'scheduled' | ReviewSkipReason;
  reviewMemory: boolean;
  reviewSkills: boolean;
  /** Resolves when the background review completes (or immediately to `null` if not scheduled). */
  done: Promise<ReviewOutcome | null>;
  /** Cancels this review if it is still running and waits for it to settle. */
  cancel: () => Promise<void>;
}

interface ActiveReview {
  readonly sessionId: string;
  readonly controller: AbortController;
  readonly done: Promise<ReviewOutcome>;
  markerPath: string | null;
  finished: boolean;
}

let markerSeq = 0;

function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  if (timeoutMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    void promise.then(finish, finish);
  });
}

export class ReviewCoordinator {
  readonly #options: ReviewCoordinatorOptions;
  readonly #counters = new Map<string, SessionReviewCounters>();
  readonly #activeTurns = new Map<string, string | true>();
  readonly #activeReviews = new Map<string, ActiveReview>();
  readonly #forgotten = new Set<string>();
  readonly #markerDir: string | null;
  readonly #cancelGraceMs: number;
  readonly #log: (message: string) => void;
  #stopped = false;
  #stopPromise: Promise<void> | null = null;
  readonly #onEngineAbort: (() => void) | null = null;

  constructor(options: ReviewCoordinatorOptions = {}) {
    this.#options = options;
    this.#markerDir =
      options.reviewMarkerDir ?? (options.profileDir ? join(options.profileDir, REVIEW_MARKER_DIR) : null);
    this.#cancelGraceMs = options.cancelGraceMs ?? DEFAULT_REVIEW_CANCEL_GRACE_MS;
    this.#log = options.log ?? (() => {});

    if (options.signal) {
      if (options.signal.aborted) {
        this.#stopped = true;
      } else {
        this.#onEngineAbort = () => {
          void this.stop();
        };
        options.signal.addEventListener('abort', this.#onEngineAbort, { once: true });
      }
    }
  }

  /** Number of background reviews currently running across all sessions. */
  get activeCount(): number {
    return this.#activeReviews.size;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  isReviewRunning(sessionId: string): boolean {
    return this.#activeReviews.has(sessionId);
  }

  isTurnActive(sessionId: string): boolean {
    return this.#activeTurns.has(sessionId);
  }

  getCounters(sessionId: string): SessionReviewCounters {
    return { ...(this.#counters.get(sessionId) ?? createInitialCounters()) };
  }

  /**
   * Call when a live turn starts on `sessionId`.
   * Immediately marks the session busy and cancels any in-flight review for that session,
   * awaiting its bounded cancellation acknowledgement so the review never overlaps the turn.
   */
  async beginTurn(sessionId: string, dispatchId?: string): Promise<void> {
    if (!sessionId) return;
    this.#forgotten.delete(sessionId);
    this.#activeTurns.set(sessionId, dispatchId ?? true);

    const running = this.#activeReviews.get(sessionId);
    if (!running) return;
    if (!running.controller.signal.aborted) {
      running.controller.abort('superseded_by_live_turn');
    }
    await raceWithTimeout(running.done, this.#cancelGraceMs);
  }

  /** Marks a live turn on `sessionId` finished (optional when `afterTurn` carries the same `dispatchId`). */
  endTurn(sessionId: string, dispatchId?: string): void {
    if (!sessionId) return;
    const current = this.#activeTurns.get(sessionId);
    if (current === undefined) return;
    if (dispatchId === undefined || current === true || current === dispatchId) {
      this.#activeTurns.delete(sessionId);
    }
  }

  /**
   * Drops cadence state and cancels any running review for a forgotten/deleted session,
   * suppressing late usage reports for it.
   */
  async forgetSession(sessionId: string): Promise<void> {
    if (!sessionId) return;
    this.#counters.delete(sessionId);
    this.#activeTurns.delete(sessionId);
    this.#forgotten.delete(sessionId);
    this.#forgotten.add(sessionId);
    if (this.#forgotten.size > MAX_FORGOTTEN_SESSIONS) {
      const oldest = this.#forgotten.values().next().value;
      if (oldest !== undefined) this.#forgotten.delete(oldest);
    }

    const running = this.#activeReviews.get(sessionId);
    if (!running) return;
    if (!running.controller.signal.aborted) {
      running.controller.abort('session_forgotten');
    }
    await running.done.catch(() => {});
  }

  /** Waits until all currently running reviews finish (or until `timeoutMs` elapses). */
  async waitForIdle(timeoutMs?: number): Promise<boolean> {
    const pending = [...this.#activeReviews.values()].map((r) => r.done);
    if (pending.length === 0) return true;
    const all = Promise.allSettled(pending);
    if (timeoutMs === undefined) {
      await all;
      return true;
    }
    await raceWithTimeout(all, timeoutMs);
    return this.#activeReviews.size === 0;
  }

  /** Stops all running reviews immediately and prevents any new reviews from starting. */
  stop(): Promise<void> {
    this.#stopped = true;
    if (this.#options.signal && this.#onEngineAbort) {
      this.#options.signal.removeEventListener('abort', this.#onEngineAbort);
    }
    this.#stopPromise ??= (async () => {
      const active = [...this.#activeReviews.values()];
      for (const run of active) {
        if (!run.controller.signal.aborted) run.controller.abort('engine_stopped');
      }
      await Promise.allSettled(active.map((r) => r.done));
      this.#activeTurns.clear();
    })();
    return this.#stopPromise;
  }

  /**
   * Called by the turn integration right after `answered`.
   * Evaluates triggers synchronously and, when due, starts the review in the background without
   * blocking or delaying the turn's return.
   */
  afterTurn(input: PostTurnReviewInput): ScheduledReview {
    const skipped = (reason: ReviewSkipReason): ScheduledReview => ({
      scheduled: false,
      reason,
      reviewMemory: false,
      reviewSkills: false,
      done: Promise.resolve(null),
      cancel: async () => {},
    });

    const sessionId = input.sessionId ?? input.turnResult.sessionId;
    if (!sessionId) return skipped('turn_not_done');

    // Release this turn's active slot if `beginTurn` recorded the same dispatchId.
    const activeToken = this.#activeTurns.get(sessionId);
    if (activeToken !== undefined) {
      if (input.dispatchId !== undefined && activeToken === input.dispatchId) {
        this.#activeTurns.delete(sessionId);
      } else {
        // Another live turn is currently running on this session: never overlap it.
        return skipped('session_busy');
      }
    }

    if (this.#stopped || this.#options.signal?.aborted) {
      return skipped('engine_stopped');
    }
    if (this.#forgotten.has(sessionId)) {
      return skipped('session_forgotten');
    }
    if (this.#activeReviews.has(sessionId)) {
      return skipped('review_already_running');
    }

    const policyReview =
      input.policyReview !== undefined
        ? input.policyReview
        : input.policy !== undefined && input.policy !== null
          ? input.policy.review
          : true;

    const memoryAvailable =
      Boolean(input.memoryStore) &&
      Boolean(input.memoryStore?.memoryEnabled || input.memoryStore?.userProfileEnabled) &&
      (!input.policy || input.policy.canAllowTool('memory'));

    const skillManageAvailable =
      Boolean(input.skillManager) && (!input.policy || input.policy.canAllowTool('skill_manage'));

    const prevCounters = this.#counters.get(sessionId) ?? createInitialCounters();
    const decision = evaluateReviewTrigger(
      prevCounters,
      {
        turnStatus: input.turnResult.status,
        finalText: input.turnResult.finalText,
        messages: input.messages,
        turnMessageStartIndex: input.turnMessageStartIndex,
        modelCalls: input.turnResult.modelCalls,
        calledMemoryTool: input.calledMemoryTool,
        calledSkillManageTool: input.calledSkillManageTool,
        enabled: input.enabled ?? this.#options.enabled ?? true,
        outside: input.outside,
        policyReview,
        skipBackgroundReview: input.skipBackgroundReview,
        delegateDepth: input.delegateDepth,
        memoryAvailable,
        skillManageAvailable,
        force: input.force,
      },
      {
        memoryNudgeInterval: this.#options.memoryNudgeInterval,
        skillNudgeInterval: this.#options.skillNudgeInterval,
      },
    );

    this.#counters.set(sessionId, decision.nextCounters);

    if (!decision.shouldRun) {
      return skipped(decision.reason === 'scheduled' ? 'not_due' : decision.reason);
    }

    const controller = new AbortController();
    const markerPath = this.#writeMarkerSync();
    const active: ActiveReview = {
      sessionId,
      controller,
      done: Promise.resolve(null as unknown as ReviewOutcome),
      markerPath,
      finished: false,
    };

    const runPromise = this.#executeReview(active, input, decision.reviewMemory, decision.reviewSkills);
    (active as { done: Promise<ReviewOutcome> }).done = runPromise;
    this.#activeReviews.set(sessionId, active);

    // Prevent unhandled rejections if callers ignore `done` (fire-and-forget).
    void runPromise.catch(() => {});

    return {
      scheduled: true,
      reason: 'scheduled',
      reviewMemory: decision.reviewMemory,
      reviewSkills: decision.reviewSkills,
      done: runPromise,
      cancel: async () => {
        if (!active.controller.signal.aborted) {
          active.controller.abort('cancelled');
        }
        await runPromise.catch(() => {});
      },
    };
  }

  #writeMarkerSync(): string | null {
    if (!this.#markerDir) return null;
    try {
      mkdirSync(this.#markerDir, { recursive: true, mode: 0o700 });
      markerSeq += 1;
      const marker = join(this.#markerDir, `${process.pid}-${markerSeq}`);
      const flags =
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
      const fd = openSync(marker, flags, 0o600);
      closeSync(fd);
      return marker;
    } catch (err) {
      this.#log(`review marker could not be written: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  async #removeMarker(markerPath: string | null): Promise<void> {
    if (!markerPath) return;
    try {
      await unlink(markerPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#log(`review marker could not be removed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async #executeReview(
    active: ActiveReview,
    input: PostTurnReviewInput,
    reviewMemory: boolean,
    reviewSkills: boolean,
  ): Promise<ReviewOutcome> {
    let outcome: ReviewOutcome;
    try {
      outcome = await runPostTurnReview({
        sessionId: active.sessionId,
        dispatchId: input.dispatchId,
        transport: input.transport,
        model: input.model,
        messages: input.messages,
        systemPrompt: input.systemPrompt,
        advertisedTools: input.advertisedTools,
        preserveCacheTools: input.preserveCacheTools,
        reviewMemory,
        reviewSkills,
        focus: input.focus,
        attended: input.attended,
        memoryStore: input.memoryStore,
        skillCatalog: input.skillCatalog,
        skillManager: input.skillManager,
        policy: input.policy,
        cwd: input.cwd,
        commandsHome: input.commandsHome,
        effort: input.effort,
        reasoning: input.reasoning,
        maxTokens: input.maxTokens,
        cacheTtl: input.cacheTtl,
        maxIterations: input.maxIterations ?? this.#options.maxIterations,
        maxInputTokens: input.maxInputTokens ?? this.#options.maxInputTokens,
        contextWindow: input.contextWindow ?? this.#options.contextWindow,
        timeoutMs: input.timeoutMs ?? this.#options.timeoutMs,
        signal: active.controller.signal,
        shouldAbort: () =>
          this.#stopped || this.#activeTurns.has(active.sessionId) || this.#forgotten.has(active.sessionId),
      });
    } finally {
      active.finished = true;
      if (this.#activeReviews.get(active.sessionId) === active) {
        this.#activeReviews.delete(active.sessionId);
      }
      await this.#removeMarker(active.markerPath);
      active.markerPath = null;
    }

    // Report usage and completion unless the session was forgotten.
    if (!this.#forgotten.has(active.sessionId)) {
      this.#log(reviewLogLine(outcome));
      if (outcome.usage) {
        const report: ReviewUsageReport = {
          sessionId: outcome.sessionId,
          ...(outcome.dispatchId ? { dispatchId: outcome.dispatchId } : {}),
          model: input.model,
          usage: outcome.usage,
          modelCalls: outcome.modelCalls,
          status: outcome.status,
          resultKind: outcome.resultKind,
          actions: outcome.actions,
        };
        if (input.onUsage) {
          try {
            await input.onUsage(report);
          } catch (err) {
            this.#log(`per-turn review onUsage failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (this.#options.onUsage) {
          try {
            await this.#options.onUsage(report);
          } catch (err) {
            this.#log(
              `coordinator review onUsage failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
      if (this.#options.onComplete) {
        try {
          await this.#options.onComplete(outcome);
        } catch (err) {
          this.#log(`review onComplete failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    return outcome;
  }
}

/**
 * How a review ended, for the log: what it saved, or why it failed. Without the reason, weeks of reviews that could
 * never save went unseen.
 */
export function reviewLogLine(outcome: ReviewOutcome): string {
  const tokens = `in=${outcome.usage?.inputTokens ?? 0}, out=${outcome.usage?.outputTokens ?? 0}`;
  const why = outcome.error ? `: ${outcome.error.replace(/\s+/g, ' ').slice(0, 240)}` : '';
  return `review ${outcome.sessionId}: ${outcome.status}/${outcome.resultKind} (${outcome.modelCalls} calls, ${tokens})${why}`;
}

/**
 * Callable integration handle returned by `createPostTurnReviewer`:
 * call it directly with the finished turn's input after `answered`, and call its lifecycle
 * helpers on turn start (`beginTurn`), turn end (`endTurn`), session forget, and engine shutdown.
 */
export interface PostTurnReviewer {
  (input: PostTurnReviewInput): ScheduledReview;
  readonly coordinator: ReviewCoordinator;
  readonly activeCount: number;
  readonly stopped: boolean;
  beginTurn(sessionId: string, dispatchId?: string): Promise<void>;
  endTurn(sessionId: string, dispatchId?: string): void;
  forgetSession(sessionId: string): Promise<void>;
  waitForIdle(timeoutMs?: number): Promise<boolean>;
  stop(): Promise<void>;
  isReviewRunning(sessionId: string): boolean;
  getCounters(sessionId: string): SessionReviewCounters;
}

/**
 * Creates a post-answer reviewer function the turn integration calls after `answered` with the turn's result.
 */
export function createPostTurnReviewer(options: ReviewCoordinatorOptions = {}): PostTurnReviewer {
  const coordinator = new ReviewCoordinator(options);
  const fn = ((input: PostTurnReviewInput) => coordinator.afterTurn(input)) as PostTurnReviewer;
  Object.defineProperties(fn, {
    coordinator: { value: coordinator, enumerable: true },
    activeCount: { get: () => coordinator.activeCount, enumerable: true },
    stopped: { get: () => coordinator.stopped, enumerable: true },
    beginTurn: { value: coordinator.beginTurn.bind(coordinator), enumerable: true },
    endTurn: { value: coordinator.endTurn.bind(coordinator), enumerable: true },
    forgetSession: { value: coordinator.forgetSession.bind(coordinator), enumerable: true },
    waitForIdle: { value: coordinator.waitForIdle.bind(coordinator), enumerable: true },
    stop: { value: coordinator.stop.bind(coordinator), enumerable: true },
    isReviewRunning: { value: coordinator.isReviewRunning.bind(coordinator), enumerable: true },
    getCounters: { value: coordinator.getCounters.bind(coordinator), enumerable: true },
  });
  return fn;
}
