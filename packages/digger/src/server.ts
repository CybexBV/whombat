/**
 * Digger's unix-socket server inside the person's pod: frames and validates JSON lines, negotiates the
 * `hello`/`ready` handshake, runs turns through a `TurnRunner` (up to `maxConcurrentTurns` across
 * distinct sessions, never two turns of the same session at once; pilot default 1), relays steers,
 * cancels and keyed asks, and handles `session.forget` by evicting the session's warm copy.
 */
import { randomUUID } from 'node:crypto';
import { chmod, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import {
  DIGGER_LINE_MAX,
  DIGGER_PROTOCOL_VERSION,
  type DiggerClientMessage,
  type DiggerServerMessage,
  type DiggerTurnStart,
  type DiggerTurnSteer,
  parseDiggerClientLine,
  stripDiggerSessionPrefix,
} from '@whombat/core';
import { attachLineReader, writeDiggerMessage } from './framing';
import {
  type DiggerAskReply,
  type DiggerAskRequest,
  type TurnContext,
  type TurnRunner,
  WarmSessionStore,
} from './runner';
import { diggerVersion } from './version';
import { fitTurnEvent } from './wire-bounds';

/** The runtime's version this engine was built from, reported in `ready.version`. */
export const DIGGER_VERSION = diggerVersion();
/** Pilot default per-engine turn concurrency (one turn at a time until raised). */
export const DEFAULT_MAX_CONCURRENT_TURNS = 1;
/** Maximum supported concurrent turns per Digger engine (matches Hermes's 4-thread pod cap). */
export const MAX_CONCURRENT_TURNS = 4;

export interface DiggerServerOptions {
  /** Unix socket path to listen on. */
  socketPath: string;
  /** What runs the turns: a server without one would answer every turn with a stand-in, so it must be given. */
  runner: TurnRunner;
  /** Warm in-memory session store (default: new `WarmSessionStore`). */
  sessions?: WarmSessionStore;
  /** Reported in `ready.version` (default `DIGGER_VERSION`). */
  version?: string;
  /** Maximum JSON line size in bytes (default `DIGGER_LINE_MAX`). */
  maxLineBytes?: number;
  /** Maximum concurrent turns across distinct sessions (default 1, clamped to 1..4). */
  maxConcurrentTurns?: number;
  log?: (message: string) => void;
}

function normalizeMaxConcurrentTurns(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT_TURNS;
  return Math.min(MAX_CONCURRENT_TURNS, Math.max(1, Math.floor(value)));
}

function sessionKeyOf(sessionId: string | null | undefined): string | null {
  const trimmed = sessionId?.trim();
  if (!trimmed) return null;
  return stripDiggerSessionPrefix(trimmed);
}

interface PendingAsk {
  resolve: (reply: DiggerAskReply) => void;
}

interface ManagedTurn {
  readonly conn: ClientConn;
  readonly start: DiggerTurnStart;
  readonly controller: AbortController;
  readonly steerListeners: Set<(steer: DiggerTurnSteer) => void>;
  readonly pendingSteers: DiggerTurnSteer[];
  readonly pendingAsks: Map<string, PendingAsk>;
  /** Normalized bare session ids owned by this turn while it runs (prevents overlapping same-session turns). */
  readonly sessionKeys: Set<string>;
  state: 'queued' | 'running' | 'done';
}

interface ClientConn {
  readonly socket: Socket;
  handshaken: boolean;
  turn: ManagedTurn | null;
  closed: boolean;
}

export class DiggerServer {
  readonly socketPath: string;
  readonly sessions: WarmSessionStore;
  readonly #runner: TurnRunner;
  readonly #version: string;
  readonly #maxLineBytes: number;
  readonly #maxConcurrentTurns: number;
  readonly #log: (message: string) => void;
  readonly #clients = new Set<ClientConn>();
  readonly #queue: ManagedTurn[] = [];
  readonly #active = new Set<ManagedTurn>();
  readonly #activeSessions = new Set<string>();
  readonly #activeDone = new Set<Promise<void>>();
  #server: Server | null = null;
  #closing: Promise<void> | null = null;

  constructor(options: DiggerServerOptions) {
    this.socketPath = options.socketPath;
    this.sessions = options.sessions ?? new WarmSessionStore();
    this.#runner = options.runner;
    this.#version = options.version ?? DIGGER_VERSION;
    this.#maxLineBytes = options.maxLineBytes ?? DIGGER_LINE_MAX;
    this.#maxConcurrentTurns = normalizeMaxConcurrentTurns(options.maxConcurrentTurns);
    this.#log = options.log ?? (() => {});
  }

  /** Configured maximum concurrent turns across distinct sessions (default 1, up to 4). */
  get maxConcurrentTurns(): number {
    return this.#maxConcurrentTurns;
  }

  /** Number of turns currently running (0 to `maxConcurrentTurns`). */
  get activeCount(): number {
    return this.#active.size;
  }

  /** Starts listening on `socketPath` (0600). */
  async listen(): Promise<void> {
    if (this.#server) return;
    await rm(this.socketPath, { force: true }).catch(() => {});
    const server = createServer((socket) => this.#onConnection(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.socketPath, () => {
        server.off('error', reject);
        resolve();
      });
    });
    await chmod(this.socketPath, 0o600);
    this.#server = server;
  }

  /** Gracefully stops accepting connections, cancels any running/queued turns, and removes the socket. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      for (const queued of this.#queue.splice(0)) this.#cancelTurn(queued, 'shutdown');
      for (const active of [...this.#active]) this.#cancelTurn(active, 'shutdown');
      await Promise.allSettled([...this.#activeDone]);
      if (this.#runner.close) {
        try {
          await this.#runner.close();
        } catch (err) {
          this.#log(`runner close failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      for (const client of [...this.#clients]) {
        client.closed = true;
        client.socket.destroy();
      }
      this.#clients.clear();
      await new Promise<void>((resolve) => {
        if (!this.#server) return resolve();
        this.#server.close(() => resolve());
      });
      this.#server = null;
      await rm(this.socketPath, { force: true }).catch(() => {});
    })();
    return this.#closing;
  }

  #send(conn: ClientConn, message: DiggerServerMessage): void {
    if (conn.closed) return;
    try {
      writeDiggerMessage(conn.socket, message);
    } catch (err) {
      this.#log(`failed to encode outgoing message: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  #protocolError(
    conn: ClientConn,
    message: string,
    options: { close?: boolean; dispatchId?: string } = {},
  ): void {
    this.#send(conn, {
      type: 'protocol.error',
      message: message.slice(0, 4000),
      ...(options.dispatchId ? { dispatchId: options.dispatchId } : {}),
    });
    if (options.close) {
      if (conn.turn) this.#cancelTurn(conn.turn, 'protocol error');
      conn.closed = true;
      conn.socket.end();
    }
  }

  #onConnection(socket: Socket): void {
    if (this.#closing) {
      socket.destroy();
      return;
    }
    const conn: ClientConn = { socket, handshaken: false, turn: null, closed: false };
    this.#clients.add(conn);
    socket.on('error', () => {});

    const detach = attachLineReader(socket, {
      maxBytes: this.#maxLineBytes,
      onLine: (line) => {
        const parsed = parseDiggerClientLine(line, this.#maxLineBytes);
        if (!parsed.ok) {
          this.#protocolError(conn, parsed.error, { close: true });
          detach();
          return;
        }
        this.#onMessage(conn, parsed.message);
      },
      onOversized: (limitBytes) => {
        this.#protocolError(conn, `Line exceeds ${limitBytes} bytes.`, { close: true });
      },
      onClose: () => {
        conn.closed = true;
        this.#clients.delete(conn);
        if (conn.turn) this.#cancelTurn(conn.turn, 'client disconnected');
      },
    });
  }

  #onMessage(conn: ClientConn, msg: DiggerClientMessage): void {
    if (!conn.handshaken) {
      if (msg.type !== 'hello') {
        this.#protocolError(conn, 'Expected hello handshake before any other message.', { close: true });
        return;
      }
      conn.handshaken = true;
      this.#send(conn, { type: 'ready', v: DIGGER_PROTOCOL_VERSION, version: this.#version });
      return;
    }

    switch (msg.type) {
      case 'hello':
        this.#protocolError(conn, 'Duplicate hello handshake.', { close: true });
        return;
      case 'session.forget': {
        void this.#forgetSession(conn, msg.sessionId);
        return;
      }
      case 'turn.start': {
        if (conn.turn && conn.turn.state !== 'done') {
          this.#protocolError(conn, 'A turn is already active on this connection.', {
            dispatchId: msg.dispatchId,
          });
          return;
        }
        const sessionKeys = new Set<string>();
        const initialKey = sessionKeyOf(msg.resumeSessionId);
        if (initialKey) sessionKeys.add(initialKey);
        const turn: ManagedTurn = {
          conn,
          start: msg,
          controller: new AbortController(),
          steerListeners: new Set(),
          pendingSteers: [],
          pendingAsks: new Map(),
          sessionKeys,
          state: 'queued',
        };
        conn.turn = turn;
        this.#queue.push(turn);
        this.#drain();
        return;
      }
      case 'turn.steer': {
        const turn = conn.turn;
        if (!turn || turn.state === 'done' || turn.start.dispatchId !== msg.dispatchId) return;
        if (turn.steerListeners.size > 0) {
          for (const listener of turn.steerListeners) listener(msg);
        } else {
          turn.pendingSteers.push(msg);
        }
        return;
      }
      case 'turn.cancel': {
        const turn = conn.turn;
        if (!turn || turn.state === 'done' || turn.start.dispatchId !== msg.dispatchId) return;
        this.#cancelTurn(turn, msg.reason ?? 'cancelled');
        return;
      }
      case 'turn.ask_answer': {
        const turn = conn.turn;
        if (!turn || turn.state === 'done' || turn.start.dispatchId !== msg.dispatchId) return;
        const pending = turn.pendingAsks.get(msg.askId);
        if (!pending) return;
        turn.pendingAsks.delete(msg.askId);
        pending.resolve({
          allow: msg.allow,
          reason: msg.reason,
          ...(msg.message !== undefined ? { message: msg.message } : {}),
        });
        return;
      }
    }
  }

  async #forgetSession(conn: ClientConn, sessionId: string): Promise<void> {
    const warmDropped = this.sessions.forget(sessionId);
    let storeDropped = false;
    if (this.#runner.forgetSession) {
      try {
        storeDropped = await this.#runner.forgetSession(sessionId);
      } catch (err) {
        this.#log(
          `session.forget failed for ${sessionId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    this.#send(conn, {
      type: 'session.forgotten',
      sessionId,
      dropped: warmDropped || storeDropped,
    });
  }

  #resolvePendingAsks(turn: ManagedTurn, reason: string): void {
    for (const [askId, pending] of turn.pendingAsks) {
      turn.pendingAsks.delete(askId);
      pending.resolve({ allow: false, reason });
    }
  }

  #cancelTurn(turn: ManagedTurn, reason: string): void {
    if (turn.state === 'done') return;
    if (turn.state === 'queued') {
      const at = this.#queue.indexOf(turn);
      if (at >= 0) this.#queue.splice(at, 1);
      turn.state = 'done';
      if (turn.conn.turn === turn) turn.conn.turn = null;
      this.#resolvePendingAsks(turn, reason);
      this.#send(turn.conn, {
        type: 'turn.done',
        dispatchId: turn.start.dispatchId,
        stopReason: 'cancelled',
      });
      return;
    }
    if (!turn.controller.signal.aborted) turn.controller.abort(reason);
    this.#resolvePendingAsks(turn, reason);
  }

  #canStart(turn: ManagedTurn): boolean {
    for (const key of turn.sessionKeys) {
      if (this.#activeSessions.has(key)) return false;
    }
    return true;
  }

  #drain(): void {
    if (this.#closing) return;
    while (this.#active.size < this.#maxConcurrentTurns && this.#queue.length > 0) {
      let pickedIndex = -1;
      for (let i = 0; i < this.#queue.length; i++) {
        const candidate = this.#queue[i];
        if (!candidate) continue;
        if (candidate.state !== 'queued' || candidate.conn.closed) {
          this.#queue.splice(i, 1);
          i -= 1;
          continue;
        }
        if (this.#canStart(candidate)) {
          pickedIndex = i;
          break;
        }
      }
      if (pickedIndex < 0) break;
      const [next] = this.#queue.splice(pickedIndex, 1);
      if (!next) break;
      next.state = 'running';
      this.#active.add(next);
      for (const key of next.sessionKeys) this.#activeSessions.add(key);
      const done = this.#execute(next).finally(() => {
        this.#active.delete(next);
        for (const key of next.sessionKeys) this.#activeSessions.delete(key);
        next.state = 'done';
        if (next.conn.turn === next) next.conn.turn = null;
        this.#resolvePendingAsks(next, 'turn ended');
        this.#activeDone.delete(done);
        this.#drain();
      });
      this.#activeDone.add(done);
    }
  }

  async #execute(turn: ManagedTurn): Promise<void> {
    const dispatchId = turn.start.dispatchId;
    let emittedSessionKey: string | null = null;
    /** Why the turn was stopped for landing in a session another running turn has: it says nothing more after. */
    let collided: string | null = null;
    const isTurnSessionForgotten = (): boolean =>
      emittedSessionKey !== null && this.sessions.isForgotten(emittedSessionKey);
    const ctx: TurnContext = {
      sessions: this.sessions,
      signal: turn.controller.signal,
      emit: (event) => {
        if (turn.state !== 'running' || turn.conn.closed || collided) return;
        if (event.type === 'session') {
          const key = sessionKeyOf(event.sessionId);
          if (key) {
            emittedSessionKey = key;
            if (this.sessions.isForgotten(key)) return;
            if (this.#activeSessions.has(key) && !turn.sessionKeys.has(key)) {
              // Two turns must never write one session at once: this one stops before it adds to it.
              collided = 'another turn is already running in this conversation';
              this.#log(`turn ${dispatchId}: its session is in use by another turn, stopping it`);
              turn.controller.abort(new Error(collided));
              this.#resolvePendingAsks(turn, collided);
              return;
            }
            turn.sessionKeys.add(key);
            this.#activeSessions.add(key);
          }
        } else if (isTurnSessionForgotten()) {
          return;
        }
        const fitted = fitTurnEvent(event);
        if (fitted.trimmed)
          this.#log(`turn ${dispatchId}: trimmed a ${event.type} event to fit the runner's limits`);
        for (const piece of fitted.events)
          this.#send(turn.conn, { type: 'turn.event', dispatchId, event: piece });
      },
      steered: (id) => {
        if (turn.state !== 'running' || turn.conn.closed || collided || isTurnSessionForgotten()) return;
        this.#send(turn.conn, { type: 'turn.steered', dispatchId, id });
      },
      onSteer: (listener) => {
        turn.steerListeners.add(listener);
        if (turn.pendingSteers.length > 0) {
          for (const steer of turn.pendingSteers.splice(0)) listener(steer);
        }
        return () => {
          turn.steerListeners.delete(listener);
        };
      },
      ask: (request: DiggerAskRequest) => {
        if (turn.controller.signal.aborted || turn.conn.closed || collided) {
          return Promise.resolve({ allow: false, reason: 'cancelled' });
        }
        const askId = randomUUID();
        return new Promise<DiggerAskReply>((resolve) => {
          turn.pendingAsks.set(askId, { resolve });
          this.#send(turn.conn, {
            type: 'turn.ask',
            dispatchId,
            askId,
            keyId: request.keyId,
            tool: request.tool,
            detail: request.detail.slice(0, 300),
            ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
          });
        });
      },
    };

    const refuseCollided = (reason: string) => {
      this.#send(turn.conn, {
        type: 'turn.event',
        dispatchId,
        event: { type: 'error', message: reason, retryable: true },
      });
      this.#send(turn.conn, { type: 'turn.done', dispatchId, stopReason: 'error', error: reason });
    };
    try {
      const result = await this.#runner.run(turn.start, ctx);
      if (turn.conn.closed) return;
      if (collided) return refuseCollided(collided);
      this.#send(turn.conn, {
        type: 'turn.done',
        dispatchId,
        stopReason: result.stopReason,
        ...(result.error ? { error: result.error.slice(0, 4000) } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#log(`turn ${dispatchId} failed: ${message}`);
      if (turn.conn.closed) return;
      if (collided) return refuseCollided(collided);
      this.#send(turn.conn, {
        type: 'turn.event',
        dispatchId,
        event: { type: 'error', message: message.slice(0, 4000), retryable: true },
      });
      this.#send(turn.conn, {
        type: 'turn.done',
        dispatchId,
        stopReason: 'error',
        error: message.slice(0, 4000),
      });
    }
  }
}
