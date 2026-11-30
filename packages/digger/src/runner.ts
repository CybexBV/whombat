/**
 * The engine's turn-execution seam (`TurnRunner`) and warm in-memory session store (`WarmSessionStore`).
 * Phase 0 plugs in `SkeletonTurnRunner`; Phase 1 swaps in the real model & tool loop without changing the socket
 * server, wire protocol or pod supervisor.
 */
import { randomUUID } from 'node:crypto';
import {
  type DiggerToolAskKey,
  type DiggerTurnEvent,
  type DiggerTurnStart,
  type DiggerTurnSteer,
  type DiggerTurnStopReason,
  formatDiggerSessionId,
  stripDiggerSessionPrefix,
} from '@whombat/core';

export interface WarmSession {
  /** Bare session id (without the `digger:` prefix). */
  readonly id: string;
  readonly createdAt: number;
  updatedAt: number;
  turns: number;
  /** Engine-owned in-memory session state (Phase 1 conversation history). */
  state?: unknown;
}

const MAX_FORGOTTEN_TRACKED = 1000;

/**
 * In-memory cache of warm Digger sessions for the pod.
 * Tracks recently forgotten session ids so a turn finishing concurrently with `session.forget` cannot put a
 * forgotten session back into warm memory.
 */
export class WarmSessionStore {
  readonly #sessions = new Map<string, WarmSession>();
  readonly #forgotten = new Set<string>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  get(id: string): WarmSession | undefined {
    const bare = stripDiggerSessionPrefix(id);
    return this.#sessions.get(bare);
  }

  has(id: string): boolean {
    return this.#sessions.has(stripDiggerSessionPrefix(id));
  }

  isForgotten(id: string): boolean {
    return this.#forgotten.has(stripDiggerSessionPrefix(id));
  }

  /** Stores or updates a warm session unless it was forgotten. */
  set(session: WarmSession): boolean {
    if (this.#forgotten.has(session.id)) return false;
    this.#sessions.set(session.id, session);
    return true;
  }

  /** Allocates a fresh warm session and returns it together with its prefixed `digger:<uuid>` id. */
  create(bareId: string = randomUUID()): { session: WarmSession; sessionId: string } {
    const id = stripDiggerSessionPrefix(bareId);
    this.#forgotten.delete(id);
    const ts = this.#now();
    const session: WarmSession = { id, createdAt: ts, updatedAt: ts, turns: 0 };
    this.#sessions.set(id, session);
    return { session, sessionId: formatDiggerSessionId(id) };
  }

  /** Drops a session's warm copy and remembers that it was forgotten; returns whether a warm copy existed. */
  forget(id: string): boolean {
    const bare = stripDiggerSessionPrefix(id);
    const existed = this.#sessions.delete(bare);
    this.#forgotten.delete(bare);
    this.#forgotten.add(bare);
    if (this.#forgotten.size > MAX_FORGOTTEN_TRACKED) {
      const oldest = this.#forgotten.values().next().value;
      if (oldest !== undefined) this.#forgotten.delete(oldest);
    }
    return existed;
  }

  ids(): string[] {
    return [...this.#sessions.keys()];
  }

  clear(): void {
    this.#sessions.clear();
  }
}

export interface DiggerAskRequest {
  keyId: DiggerToolAskKey;
  tool: string;
  detail: string;
  toolCallId?: string;
}

export interface DiggerAskReply {
  allow: boolean;
  reason: string;
  message?: string;
}

export interface TurnContext {
  /** Emits a `TurnEvent` to the runner (`turn.event`). */
  emit(event: DiggerTurnEvent): void;
  /** Sends a keyed ask to the runner (`turn.ask`) and resolves with the person's answer (`turn.ask_answer`). */
  ask(request: DiggerAskRequest): Promise<DiggerAskReply>;
  /** Confirms a follow-up steer message was accepted (`turn.steered`). */
  steered(id: string): void;
  /** Subscribes to follow-up steer messages arriving while the turn runs; flushes any buffered early steers. */
  onSteer(listener: (steer: DiggerTurnSteer) => void): () => void;
  /** The pod's warm session store. */
  readonly sessions: WarmSessionStore;
  /** Aborted when the runner sends `turn.cancel` or drops the connection. */
  readonly signal: AbortSignal;
}

export interface TurnResult {
  stopReason: DiggerTurnStopReason;
  error?: string;
}

/** Seam implemented by `DiggerTurnRunner` (and `SkeletonTurnRunner` in protocol tests). */
export interface TurnRunner {
  run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult>;
  /** Drops a session's warm and on-disk state when `session.forget` arrives; returns whether anything existed. */
  forgetSession?(sessionId: string): Promise<boolean> | boolean;
  /** Stops any background work (reviews, between-turn compression) when the engine shuts down. */
  close?(): Promise<void> | void;
}
