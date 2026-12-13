/**
 * Parity background compression for Digger: compacts an idle session between turns once its
 * history has grown past a lower threshold so the next turn starts small.
 *
 * Guarantees per-session exclusivity against running turns:
 * - scheduling is refused while a turn is active for that session;
 * - starting a turn (`beginTurn` / `acquireTurn`) immediately aborts any in-flight background pass
 *   for that same session and waits for it to unwind before the turn proceeds;
 * - commits check both turn inactivity and an optimistic session revision so stale results never
 *   overwrite newer history;
 * - sessions with different IDs never block one another (bounded by `maxConcurrent`).
 */
import { stripDiggerSessionPrefix } from '@whombat/core';
import type {
  ModelEffort,
  ModelMessage,
  ModelRequest,
  ModelToolDefinition,
  ModelTransport,
} from '../model/types.js';
import {
  type CompactionOutcome,
  compactHistory,
  planCompactionCut,
  resolveKeepRecentTokens,
  shouldCompact,
} from './compact.js';
import type { ContextUsageAnchor } from './tokens.js';

/** Default lower threshold ratio for between-turn background compaction (65% of context window). */
export const DEFAULT_BACKGROUND_THRESHOLD_RATIO = 0.65;

/** Default cap on concurrent background compaction calls across idle sessions. */
export const DEFAULT_BACKGROUND_MAX_CONCURRENT = 1;

/** Default per-session backoff after a failed background summary call (60 s). */
export const DEFAULT_BACKGROUND_FAILURE_COOLDOWN_MS = 60_000;

/** Snapshot of one idle session's state read at the start of a background pass. */
export interface BackgroundSessionSnapshot {
  /** Monotonic version or revision token checked on commit to detect concurrent edits. */
  revision: number | string;
  model: string;
  system?: ModelRequest['system'];
  messages: readonly ModelMessage[];
  tools?: readonly ModelToolDefinition[];
  cache?: ModelRequest['cache'];
  lastUsage?: ContextUsageAnchor | null;
  contextWindow?: number;
  maxTokens?: number;
  /** Optional per-session fast model for the summary call (overrides compressor default). */
  summaryModel?: string;
  /** Optional per-session output token cap for the summary call. */
  summaryMaxTokens?: number;
  focusTopic?: string;
  todayIsoDate?: string;
  /** The session's id, named in the summary so lost detail can be found with `session_search`. */
  sessionId?: string;
}

/** Callbacks binding a background compaction pass to the session store without coupling to it. */
export interface BackgroundSessionJob {
  /** Optional per-job transport override when different sessions run on different routes. */
  transport?: ModelTransport;
  /** Returns the session's current snapshot, or null if the session is gone. */
  getSnapshot(): BackgroundSessionSnapshot | null | Promise<BackgroundSessionSnapshot | null>;
  /**
   * Atomically swaps the compacted messages into the session if its revision still matches
   * `expectedRevision`. Returns true when applied, false when the session changed or disappeared.
   */
  commit(outcome: CompactionOutcome, expectedRevision: number | string): boolean | Promise<boolean>;
}

export type BackgroundCompressionStatus =
  | 'compacted'
  | 'skipped_disabled'
  | 'skipped_active_turn'
  | 'skipped_already_running'
  | 'skipped_busy'
  | 'skipped_below_threshold'
  | 'skipped_nothing_to_compact'
  | 'skipped_missing_session'
  | 'skipped_cooldown'
  | 'cancelled_by_turn'
  | 'cancelled'
  | 'stale'
  | 'error';

export interface BackgroundCompressionResult {
  sessionId: string;
  status: BackgroundCompressionStatus;
  outcome?: CompactionOutcome;
  error?: string;
}

export interface BackgroundCompressorOptions {
  /** Default model transport used for background summary calls (optional when supplied per job). */
  transport?: ModelTransport;
  /** Option flag turning background compression on or off (default true). */
  enabled?: boolean;
  /** Lower threshold fraction of the context window (default 0.65). */
  thresholdRatio?: number;
  /** Optional reply reserve override (otherwise uses in-turn default). */
  reserveTokens?: number;
  /** Optional extra tool margin when snapshots omit `tools`. */
  toolsMarginTokens?: number;
  /** Recent token budget kept verbatim (default 20,000, scaled on small windows). */
  keepRecentTokens?: number;
  /** Leading messages kept as they are ahead of the summary (default 3, see `resolveProtectedPrefixCount`). */
  protectedPrefixCount?: number;
  /** Optional model override for summary calls. */
  summaryModel?: string;
  /** Optional reasoning effort for summary calls (default `'low'`). */
  summaryEffort?: ModelEffort;
  /** Optional output token cap for summary calls (default `DEFAULT_SUMMARY_MAX_TOKENS`). */
  summaryMaxTokens?: number;
  /** Per-call timeout for background summary calls in milliseconds. */
  timeoutMs?: number;
  /** Maximum concurrent background compactions across idle sessions (default 1). */
  maxConcurrent?: number;
  /** Backoff per session after a failed summary call in milliseconds (default 60,000). */
  failureCooldownMs?: number;
  /** When true, skips committing if compaction did not reduce estimated tokens. */
  requireShrink?: boolean;
  /** Clock override for deterministic cooldowns and timing in tests. */
  now?: () => number;
  /** Optional observer invoked whenever a scheduled background pass finishes. */
  onResult?: (result: BackgroundCompressionResult) => void;
}

interface RunningPass {
  readonly controller: AbortController;
  cancelReason: 'cancelled' | 'cancelled_by_turn';
  readonly done: Promise<BackgroundCompressionResult>;
}

function normalizeId(sessionId: string): string {
  return stripDiggerSessionPrefix(sessionId);
}

/**
 * Coordinates between-turn background compaction across Digger sessions while ensuring a
 * background pass never runs concurrently with, or commits over, an active turn of the same session.
 */
export class BackgroundCompressor {
  readonly #transport?: ModelTransport;
  #enabled: boolean;
  readonly #thresholdRatio: number;
  readonly #reserveTokens?: number;
  readonly #toolsMarginTokens?: number;
  readonly #keepRecentTokens?: number;
  readonly #protectedPrefixCount?: number;
  readonly #summaryModel?: string;
  readonly #summaryEffort?: ModelEffort;
  readonly #summaryMaxTokens?: number;
  readonly #timeoutMs?: number;
  readonly #maxConcurrent: number;
  readonly #failureCooldownMs: number;
  readonly #requireShrink: boolean;
  readonly #now: () => number;
  readonly #onResult?: (result: BackgroundCompressionResult) => void;

  readonly #activeTurns = new Map<string, number>();
  readonly #running = new Map<string, RunningPass>();
  readonly #cooldownUntil = new Map<string, number>();
  readonly #forgotten = new Set<string>();
  #closed = false;

  constructor(options: BackgroundCompressorOptions) {
    this.#transport = options.transport;
    this.#enabled = options.enabled ?? true;
    this.#thresholdRatio = options.thresholdRatio ?? DEFAULT_BACKGROUND_THRESHOLD_RATIO;
    this.#reserveTokens = options.reserveTokens;
    this.#toolsMarginTokens = options.toolsMarginTokens;
    this.#keepRecentTokens = options.keepRecentTokens;
    this.#protectedPrefixCount = options.protectedPrefixCount;
    this.#summaryModel = options.summaryModel;
    this.#summaryEffort = options.summaryEffort;
    this.#summaryMaxTokens = options.summaryMaxTokens;
    this.#timeoutMs = options.timeoutMs;
    this.#maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? DEFAULT_BACKGROUND_MAX_CONCURRENT));
    this.#failureCooldownMs = Math.max(
      0,
      Math.floor(options.failureCooldownMs ?? DEFAULT_BACKGROUND_FAILURE_COOLDOWN_MS),
    );
    this.#requireShrink = options.requireShrink ?? false;
    this.#now = options.now ?? Date.now;
    this.#onResult = options.onResult;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** True while at least one turn is active for `sessionId`. */
  isTurnActive(sessionId: string): boolean {
    return (this.#activeTurns.get(normalizeId(sessionId)) ?? 0) > 0;
  }

  /** True while a background compaction pass is currently in flight for `sessionId`. */
  isRunning(sessionId: string): boolean {
    return this.#running.has(normalizeId(sessionId));
  }

  /** Bare IDs of sessions currently running a background compaction pass. */
  runningSessions(): string[] {
    return [...this.#running.keys()];
  }

  /**
   * Marks a turn as active for `sessionId`.
   * If a background compaction pass is in flight for the same session, aborts it immediately
   * and waits for it to unwind before resolving so the turn never races background work.
   */
  async beginTurn(sessionId: string): Promise<void> {
    const id = normalizeId(sessionId);
    this.#forgotten.delete(id);
    this.#activeTurns.set(id, (this.#activeTurns.get(id) ?? 0) + 1);

    const inflight = this.#running.get(id);
    if (inflight) {
      inflight.cancelReason = 'cancelled_by_turn';
      inflight.controller.abort();
      await inflight.done;
    }
  }

  /** Marks a previously started turn for `sessionId` as finished. */
  endTurn(sessionId: string): void {
    const id = normalizeId(sessionId);
    const current = this.#activeTurns.get(id) ?? 0;
    if (current <= 1) {
      this.#activeTurns.delete(id);
    } else {
      this.#activeTurns.set(id, current - 1);
    }
  }

  /**
   * Acquires exclusive turn ownership for `sessionId` (aborting and waiting on any in-flight
   * background pass) and returns an idempotent release callback to call in `finally`.
   */
  async acquireTurn(sessionId: string): Promise<() => void> {
    await this.beginTurn(sessionId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.endTurn(sessionId);
    };
  }

  /**
   * Schedules a between-turn background compaction pass for an idle session.
   * Never rejects; resolves with a structured `BackgroundCompressionResult`.
   */
  schedule(sessionId: string, job: BackgroundSessionJob): Promise<BackgroundCompressionResult> {
    const id = normalizeId(sessionId);

    const finishImmediate = (status: BackgroundCompressionStatus): Promise<BackgroundCompressionResult> => {
      const result: BackgroundCompressionResult = { sessionId, status };
      this.#notify(result);
      return Promise.resolve(result);
    };

    if (!this.#enabled) return finishImmediate('skipped_disabled');
    if (this.#closed) return finishImmediate('cancelled');
    if (this.isTurnActive(id)) return finishImmediate('skipped_active_turn');
    if (this.#running.has(id)) return finishImmediate('skipped_already_running');

    const cooldownUntil = this.#cooldownUntil.get(id);
    if (cooldownUntil !== undefined && this.#now() < cooldownUntil) {
      return finishImmediate('skipped_cooldown');
    }

    if (this.#running.size >= this.#maxConcurrent) {
      return finishImmediate('skipped_busy');
    }

    this.#forgotten.delete(id);
    const controller = new AbortController();
    const pass: RunningPass = {
      controller,
      cancelReason: 'cancelled',
      done: null as unknown as Promise<BackgroundCompressionResult>,
    };

    const done = this.#runPass(id, sessionId, job, pass);
    (pass as { done: Promise<BackgroundCompressionResult> }).done = done;
    this.#running.set(id, pass);
    return done;
  }

  /** Cancels any running background pass for a deleted/forgotten session and prevents late commits. */
  async forgetSession(sessionId: string): Promise<void> {
    const id = normalizeId(sessionId);
    this.#forgotten.add(id);
    this.#cooldownUntil.delete(id);
    const inflight = this.#running.get(id);
    if (inflight) {
      inflight.cancelReason = 'cancelled';
      inflight.controller.abort();
      await inflight.done;
    }
  }

  /** Waits for a specific session's background pass (or all running passes) to finish. */
  async waitForIdle(sessionId?: string): Promise<void> {
    if (sessionId !== undefined) {
      const inflight = this.#running.get(normalizeId(sessionId));
      if (inflight) await inflight.done;
      return;
    }
    const all = [...this.#running.values()].map((entry) => entry.done);
    if (all.length > 0) await Promise.all(all);
  }

  /** Stops accepting new passes, aborts every in-flight pass, and awaits clean shutdown. */
  async close(): Promise<void> {
    this.#closed = true;
    const all = [...this.#running.values()];
    for (const pass of all) {
      pass.cancelReason = 'cancelled';
      pass.controller.abort();
    }
    if (all.length > 0) {
      await Promise.all(all.map((entry) => entry.done));
    }
  }

  async #runPass(
    id: string,
    originalSessionId: string,
    job: BackgroundSessionJob,
    pass: RunningPass,
  ): Promise<BackgroundCompressionResult> {
    const complete = (result: BackgroundCompressionResult): BackgroundCompressionResult => {
      if (this.#running.get(id) === pass) {
        this.#running.delete(id);
      }
      this.#notify(result);
      return result;
    };

    try {
      // Always yield one microtask so `this.#running.set(id, pass)` and `pass.done` bind before
      // any synchronous throw or immediate `beginTurn` cancellation.
      await Promise.resolve();
      if (pass.controller.signal.aborted || this.#closed || this.#forgotten.has(id)) {
        return complete({ sessionId: originalSessionId, status: pass.cancelReason });
      }
      if (this.isTurnActive(id)) {
        return complete({ sessionId: originalSessionId, status: 'cancelled_by_turn' });
      }
      const snapshot = await job.getSnapshot();
      if (pass.controller.signal.aborted || this.#closed || this.#forgotten.has(id)) {
        return complete({ sessionId: originalSessionId, status: pass.cancelReason });
      }
      if (this.isTurnActive(id)) {
        return complete({ sessionId: originalSessionId, status: 'cancelled_by_turn' });
      }
      if (!snapshot) {
        return complete({ sessionId: originalSessionId, status: 'skipped_missing_session' });
      }

      // Take an isolated shallow copy of the message list so live turns can never mutate it under us.
      const snapshotMessages = [...snapshot.messages];

      const check = shouldCompact({
        model: snapshot.model,
        system: snapshot.system,
        messages: snapshotMessages,
        tools: snapshot.tools,
        lastUsage: snapshot.lastUsage,
        enabled: true,
        ...(snapshot.contextWindow !== undefined ? { contextWindow: snapshot.contextWindow } : {}),
        ...(snapshot.maxTokens !== undefined ? { maxTokens: snapshot.maxTokens } : {}),
        ...(this.#reserveTokens !== undefined ? { reserveTokens: this.#reserveTokens } : {}),
        ...(this.#toolsMarginTokens !== undefined ? { toolsMarginTokens: this.#toolsMarginTokens } : {}),
        thresholdRatio: this.#thresholdRatio,
      });

      if (!check.needed) {
        return complete({ sessionId: originalSessionId, status: 'skipped_below_threshold' });
      }

      const keepRecentTokens = resolveKeepRecentTokens({
        thresholdTokens: check.thresholdTokens,
        ...(this.#keepRecentTokens !== undefined ? { keepRecentTokens: this.#keepRecentTokens } : {}),
      });
      const preCut = planCompactionCut(snapshotMessages, {
        keepRecentTokens,
        ...(this.#protectedPrefixCount !== undefined
          ? { protectedPrefixCount: this.#protectedPrefixCount }
          : {}),
        thresholdTokens: check.thresholdTokens,
      });
      // Passed on as is so the compaction keeps the same opening messages as this check.
      const protectedPrefixCount = preCut.protectedPrefix.length;
      if (!preCut.hasCompactableMessages) {
        return complete({ sessionId: originalSessionId, status: 'skipped_nothing_to_compact' });
      }

      const transport = job.transport ?? this.#transport;
      if (!transport) {
        return complete({ sessionId: originalSessionId, status: 'skipped_disabled' });
      }

      const summaryModel = snapshot.summaryModel ?? this.#summaryModel;
      const summaryMaxTokens = snapshot.summaryMaxTokens ?? this.#summaryMaxTokens;
      const outcome = await compactHistory({
        transport,
        model: snapshot.model,
        system: snapshot.system,
        messages: snapshotMessages,
        tools: snapshot.tools,
        cache: snapshot.cache,
        lastUsage: snapshot.lastUsage,
        ...(snapshot.contextWindow !== undefined ? { contextWindow: snapshot.contextWindow } : {}),
        ...(snapshot.maxTokens !== undefined ? { maxTokens: snapshot.maxTokens } : {}),
        ...(this.#reserveTokens !== undefined ? { reserveTokens: this.#reserveTokens } : {}),
        ...(this.#toolsMarginTokens !== undefined ? { toolsMarginTokens: this.#toolsMarginTokens } : {}),
        thresholdRatio: this.#thresholdRatio,
        keepRecentTokens,
        protectedPrefixCount,
        ...(summaryModel ? { summaryModel } : {}),
        ...(this.#summaryEffort ? { summaryEffort: this.#summaryEffort } : {}),
        ...(summaryMaxTokens !== undefined ? { summaryMaxTokens } : {}),
        // When a separate fast summary model is used, allow one fallback try on the session's main model.
        summaryAttempts: summaryModel && summaryModel !== snapshot.model ? 2 : 1,
        ...(snapshot.focusTopic ? { focusTopic: snapshot.focusTopic } : {}),
        ...(snapshot.todayIsoDate ? { todayIsoDate: snapshot.todayIsoDate } : {}),
        ...(snapshot.sessionId ? { sessionId: snapshot.sessionId } : {}),
        ...(this.#timeoutMs !== undefined ? { timeoutMs: this.#timeoutMs } : {}),
        signal: pass.controller.signal,
        requireShrink: this.#requireShrink,
        now: this.#now,
      });

      // Re-check every safety invariant BEFORE committing back into the session store.
      if (pass.controller.signal.aborted || this.#closed || this.#forgotten.has(id)) {
        return complete({ sessionId: originalSessionId, status: pass.cancelReason });
      }
      if (this.isTurnActive(id)) {
        return complete({ sessionId: originalSessionId, status: 'cancelled_by_turn' });
      }
      if (!outcome.compacted) {
        return complete({
          sessionId: originalSessionId,
          status: 'skipped_nothing_to_compact',
          outcome,
        });
      }

      const committed = await job.commit(outcome, snapshot.revision);
      if (!committed) {
        return complete({ sessionId: originalSessionId, status: 'stale', outcome });
      }

      this.#cooldownUntil.delete(id);
      return complete({ sessionId: originalSessionId, status: 'compacted', outcome });
    } catch (err) {
      if (pass.controller.signal.aborted || this.#closed || this.#forgotten.has(id)) {
        return complete({ sessionId: originalSessionId, status: pass.cancelReason });
      }
      if (this.isTurnActive(id)) {
        return complete({ sessionId: originalSessionId, status: 'cancelled_by_turn' });
      }
      if (this.#failureCooldownMs > 0) {
        this.#cooldownUntil.set(id, this.#now() + this.#failureCooldownMs);
      }
      const message = err instanceof Error ? err.message : String(err);
      return complete({ sessionId: originalSessionId, status: 'error', error: message });
    }
  }

  #notify(result: BackgroundCompressionResult): void {
    if (!this.#onResult) return;
    try {
      this.#onResult(result);
    } catch {
      // Observer errors must never escape background work.
    }
  }
}
