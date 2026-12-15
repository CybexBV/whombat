/**
 * The commit pipeline — the only write path (ARCHITECTURE "The commit pipeline").
 *
 *   commit(command, input, {burrowId, actorId})
 *     1. validate the input (the command's Zod schema)
 *     2. one transaction holding the burrow's advisory lock:
 *        keys engine → deny:  signed Blocked event                          → { status: 'blocked' }  (403)
 *                    → ask:   Approval + card message + signed Asks event   → { status: 'pending_approval' } (202)
 *                    → allow: command.apply (domain change + signed events) → { status: 'ok' }
 *        realtime frames are collected in memory during the transaction
 *     3. after commit: publish the collected frames to the in-process bus, then run post-commit hooks
 *        (unread badges, search index, notifications, approval re-evaluation and required continuations)
 *
 * REST routes (and later MCP tools) are thin adapters over `commit`.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  blockedEventFields,
  type ChainHead,
  type Decision,
  decide,
  describeDecision,
  EventEnvelope,
  type JsonObject,
  keyRefOf,
  newId,
  RealtimeEvent,
  type SignedEvent,
  topics,
} from '@whombat/core';
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { scrubForAgent } from '../agent-commands/secrets';
import { createAskApproval } from '../approvals/create';
import {
  appendSignedEvent,
  chainHead,
  lockBurrow,
  toAuditEvent,
  unmanagedAppendCount,
} from '../audit/events';
import type { Tx } from '../db/client';
import { approvals, burrows, principals } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { isFatalTransactionError } from '../lib/db-errors';
import { forbidden, notFound, validationError } from '../lib/errors';
import { iso } from '../lib/time';
import { type ActorInfo, engineActor, loadGrants, loadPrincipalRow, toActor } from '../read/principals';
import type { BusFrame } from '../realtime/bus';
import { capGrants } from '../runtime/capped-keys';
import { cappedNow } from '../runtime/dispatch-scope';
import type { Services } from '../services';
import { underBurrowLock } from './lock-scope';
import { type CommandScope, currentCommandScope } from './scope';
import type {
  ApplyContext,
  BurrowRow,
  CommandDef,
  CommitOptions,
  CommitResult,
  CompletionHook,
  EmitFields,
  OnBehalfOf,
  PostCommitHook,
  PublishOptions,
  TxSession,
} from './types';

const DraftSchema = EventEnvelope.omit({ v: true, seq: true, prevHash: true });

interface OutboxDraft {
  topic: string;
  event: RealtimeEvent;
  eventId: string | null;
}

interface BackgroundHook {
  what: string;
  hook: PostCommitHook;
  key: string | undefined;
}

interface ChainCursorMark {
  head: ChainHead | null | undefined;
  seenGeneration: number;
}

/**
 * Tracks a burrow's audit chain head strictly within one locked transaction (never across transactions).
 * Re-reads from Postgres whenever any append bypassed the cursor, and rewinds on savepoint rollback.
 */
class ChainCursor {
  #head: ChainHead | null | undefined;
  #seenGeneration = -1;

  constructor(readonly burrowId: string) {}

  async head(tx: Tx): Promise<ChainHead | null> {
    const gen = unmanagedAppendCount();
    if (this.#head === undefined || gen !== this.#seenGeneration) {
      this.#head = await chainHead(tx, this.burrowId);
      this.#seenGeneration = gen;
    }
    return this.#head;
  }

  advance(head: ChainHead): void {
    this.#head = head;
  }

  mark(): ChainCursorMark {
    return { head: this.#head, seenGeneration: this.#seenGeneration };
  }

  restore(mark: ChainCursorMark): void {
    this.#head = mark.head;
    this.#seenGeneration = mark.seenGeneration;
  }
}

class Session implements TxSession {
  readonly outbox: OutboxDraft[] = [];
  readonly beforeHooks: PostCommitHook[] = [];
  readonly beforePublishHooks: (() => void)[] = [];
  readonly completions: CompletionHook[] = [];
  readonly hooks: PostCommitHook[] = [];
  readonly backgroundHooks: BackgroundHook[] = [];
  private readonly ids: string[] = [];
  private readonly keys = new Map<string, string>();

  constructor(
    readonly tx: Tx,
    readonly services: Services,
    readonly burrowId: string,
    private readonly cursor: ChainCursor = new ChainCursor(burrowId),
  ) {}

  get eventIds(): readonly string[] {
    return this.ids;
  }

  /** Caches a principal's encrypted key for signing (saves a lookup per event). */
  rememberKey(principalId: string, secretKeyEnc: string): void {
    this.keys.set(principalId, secretKeyEnc);
  }

  async append(actorId: string, fields: EmitFields & { createdAt: string }): Promise<SignedEvent> {
    const { approvalState, ...rest } = fields;
    const draft = DraftSchema.parse({
      ...rest,
      id: rest.id ?? newId('event'),
      burrowId: this.burrowId,
      actorId,
      payload: rest.payload ?? {},
    });
    let enc = this.keys.get(actorId);
    if (!enc) {
      const [row] = await this.tx
        .select({
          secretKeyEnc: principals.secretKeyEnc,
          burrowId: principals.burrowId,
          revokedAt: principals.revokedAt,
        })
        .from(principals)
        .where(eq(principals.id, actorId));
      if (!row || row.burrowId !== this.burrowId)
        throw new Error(`Cannot sign as ${actorId} in ${this.burrowId}`);
      if (row.revokedAt) throw forbidden('This principal has been revoked.');
      enc = row.secretKeyEnc;
      this.keys.set(actorId, enc);
    }
    const head = await this.cursor.head(this.tx);
    const signed = await appendSignedEvent(this.tx, this.services.custody, draft, enc, { head });
    this.cursor.advance({ seq: signed.seq, hash: signed.hash });
    this.ids.push(signed.id);
    if (signed.text !== null) {
      this.publish(
        topics.burrow(this.burrowId),
        { type: 'audit.appended', event: toAuditEvent(signed, true, approvalState ?? null) },
        { eventId: signed.id },
      );
    }
    return signed;
  }

  publish(topic: string, event: RealtimeEvent, options: PublishOptions = {}): void {
    const checked = this.services.config.NODE_ENV === 'production' ? event : RealtimeEvent.parse(event);
    this.outbox.push({
      topic,
      event: checked,
      eventId: options.eventId ?? null,
    });
  }

  beforeCommit(hook: PostCommitHook): void {
    this.beforeHooks.push(hook);
  }

  beforePublish(hook: () => void): void {
    this.beforePublishHooks.push(hook);
  }

  complete(hook: CompletionHook): void {
    this.completions.push(hook);
  }

  after(hook: PostCommitHook): void {
    this.hooks.push(hook);
  }

  background(what: string, hook: PostCommitHook, key?: string): void {
    this.backgroundHooks.push({ what, hook, key });
  }

  async attempt<R>(work: () => Promise<R>): Promise<R> {
    const mark = {
      outbox: this.outbox.length,
      ids: this.ids.length,
      before: this.beforeHooks.length,
      beforePublish: this.beforePublishHooks.length,
      completions: this.completions.length,
      hooks: this.hooks.length,
      background: this.backgroundHooks.length,
      chain: this.cursor.mark(),
    };
    try {
      return await this.tx.transaction(() => work());
    } catch (error) {
      // The savepoint took its rows back: the events, frames, chain head and hooks it gathered go with them.
      this.outbox.length = mark.outbox;
      this.ids.length = mark.ids;
      this.beforeHooks.length = mark.before;
      this.beforePublishHooks.length = mark.beforePublish;
      this.completions.length = mark.completions;
      this.hooks.length = mark.hooks;
      this.backgroundHooks.length = mark.background;
      this.cursor.restore(mark.chain);
      throw error;
    }
  }

  /**
   * Snapshots committed frames for after-commit delivery on the in-process realtime bus without writing
   * to the retired Postgres `outbox` table. Deep-copies each payload via JSON so post-commit mutations
   * by the command cannot alter published frames.
   */
  flushOutbox(): BusFrame[] {
    if (this.outbox.length === 0) return [];
    const at = iso(this.services.clock());
    return this.outbox.map((o) => ({
      topic: o.topic,
      event: JSON.parse(JSON.stringify(o.event)) as RealtimeEvent,
      eventId: o.eventId,
      at,
    }));
  }
}

export async function loadBurrowRow(db: Services['db'] | Tx, id: string): Promise<BurrowRow | undefined> {
  const [row] = await db.select().from(burrows).where(eq(burrows.id, id));
  return row;
}

/** How long one write may wait for the burrow lock, and one of its statements may run. */
export const WRITE_LIMIT = '60s';

/** Log a warning when waiting on a burrow lock reaches either threshold. */
const BURROW_LOCK_SLOW_MS = 2_000;
const BURROW_LOCK_HIGH_WATER = 5;

/**
 * Maximum consecutive `run_log` commits packed into one durable transaction.
 * Keeps nested savepoints well below Postgres's 64 cached subtransactions per transaction.
 */
export const GROUP_COMMIT_MAX = 12;

export interface PipelineOptions {
  /** Combine queued `run_log` commits into one durable transaction with one audit event per call (default true). */
  groupCommit?: boolean;
}

interface CommittedSession<R> {
  result: R;
  session: Session;
  frames: BusFrame[];
}

interface CapturedError {
  error: unknown;
}

interface SingleEntry<R = unknown> {
  kind: 'single';
  scope: CommandScope | null;
  snapshot: <T>(fn: () => T) => T;
  fn: (session: Session) => Promise<R>;
  resolve: (committed: CommittedSession<R>) => void;
  reject: (error: unknown) => void;
}

interface GroupEntry<R = unknown> {
  kind: 'group';
  def: CommandDef;
  data: unknown;
  options: CommitOptions;
  scope: CommandScope | null;
  snapshot: <T>(fn: () => T) => T;
  resolve: (result: CommitResult<R>) => void;
  reject: (error: unknown) => void;
}

type QueueEntry = SingleEntry | GroupEntry;

type GroupOutcome =
  | { ok: true; pending: GroupEntry; committed: CommittedSession<CommitResult<unknown>> }
  | { ok: false; pending: GroupEntry; error: unknown };

export class Pipeline {
  private readonly registry = new Map<string, CommandDef>();
  private readonly queues = new Map<string, QueueEntry[]>();
  private readonly draining = new Set<string>();
  private readonly groupCommit: boolean;

  constructor(
    private readonly services: Services,
    options: PipelineOptions = {},
  ) {
    this.groupCommit = options.groupCommit ?? true;
  }

  register(...defs: CommandDef[]): void {
    for (const def of defs) {
      if (this.registry.has(def.name)) throw new Error(`Command ${def.name} registered twice`);
      this.registry.set(def.name, def);
    }
  }

  get(name: string): CommandDef {
    const def = this.registry.get(name);
    if (!def) throw new Error(`Unknown command ${name}`);
    return def;
  }

  has(name: string): boolean {
    return this.registry.has(name);
  }

  /** Pure-database commands eligible to share a durable group-commit transaction (still one audit event per call). */
  private isGroupEligible<S extends z.ZodType, R>(def: CommandDef<S, R>): boolean {
    return def.name === 'run_log' && this.registry.get('run_log') === (def as unknown as CommandDef);
  }

  /** Runs a command for an actor in a burrow. Validation errors and domain errors throw `ApiError`. */
  async commit<S extends z.ZodType, R>(
    command: CommandDef<S, R> | string,
    input: unknown,
    options: CommitOptions,
  ): Promise<CommitResult<R>> {
    const def = (typeof command === 'string' ? this.get(command) : command) as CommandDef<S, R>;
    const parsed = def.schema.safeParse(input);
    if (!parsed.success) throw validationError(parsed.error);
    const parsedData = parsed.data as z.output<S>;
    // A session command's write begins: whatever it reads afterwards isn't a read-back yet.
    const scope = currentCommandScope();
    scope?.beforeWrite?.();
    if (this.groupCommit && options.burrowId && this.isGroupEligible(def)) {
      const result = await new Promise<CommitResult<R>>((resolve, reject) => {
        this.enqueue(options.burrowId, {
          kind: 'group',
          def: def as unknown as CommandDef,
          data: parsedData,
          options,
          scope,
          snapshot: AsyncLocalStorage.snapshot(),
          resolve: resolve as (result: CommitResult<unknown>) => void,
          reject,
        });
      });
      if (result.status === 'ok') scope?.resultDecided?.();
      return result;
    }
    const { result, eventIds } = await this.transact(options.burrowId, (session) =>
      this.runCommandIn(session, def, parsedData, options),
    );
    if (result.status === 'ok') {
      scope?.resultDecided?.();
      return { ...result, eventIds };
    }
    return result;
  }

  private async runCommandIn<S extends z.ZodType, R>(
    session: Session,
    def: CommandDef<S, R>,
    parsedData: z.output<S>,
    options: CommitOptions,
  ): Promise<CommitResult<R>> {
    const tx = session.tx;
    // The advisory lock is already held by its own prior awaited statement, so these reads share one round trip.
    const [burrow, actorRow] = await Promise.all([
      loadBurrowRow(tx, options.burrowId),
      loadPrincipalRow(tx, options.actorId),
    ]);
    if (!burrow) throw notFound('Whombat');
    if (!actorRow || actorRow.burrowId !== burrow.id) throw forbidden('You’re not on this Whombat.');
    if (actorRow.revokedAt) throw forbidden('This principal has been revoked.');
    const actor = toActor(actorRow);
    session.rememberKey(actor.id, actor.secretKeyEnc);
    // What an agent writes never carries a value it holds: scrubbed here, the one door every agent-authored
    // message, edit, note and request passes, before anything reads or stores it.
    const data =
      actor.kind === 'agent' ? await scrubForAgent(this.services, tx, actor.id, parsedData) : parsedData;
    const now = options.now ?? this.services.clock();
    const at = iso(now);
    const onBehalfOf = options.onBehalfOf ?? {};
    if (options.approvalId) {
      // Only the approvals engine runs a deferred command, for the approval that holds it, while it runs.
      const [held] = await tx.select().from(approvals).where(eq(approvals.id, options.approvalId));
      if (
        !held ||
        held.burrowId !== burrow.id ||
        held.state !== 'approved' ||
        held.requesterId !== actor.id ||
        held.command?.name !== def.name ||
        held.execution.state !== 'running'
      ) {
        throw forbidden('That approval does not cover this action.');
      }
    }

    const requirement = def.requiredKey
      ? await def.requiredKey(data, {
          db: tx,
          services: this.services,
          burrow,
          actor,
          approvalId: options.approvalId ?? null,
        })
      : null;
    let decision: Decision | null = null;
    if (requirement) {
      // In a capped turn the grants a command hands in ask too, as the stored ones do.
      const given = requirement.grants && cappedNow() ? capGrants(requirement.grants) : requirement.grants;
      const grants = actor.kind === 'agent' ? (given ?? (await loadGrants(tx, actor.id))) : [];
      decision = decide(engineActor(actor), grants, requirement.keyId, requirement.scope);

      if (decision.outcome === 'deny') {
        const fields = blockedEventFields(decision, actor.shortName, requirement.attempt);
        const event = await session.append(actor.id, {
          ...fields,
          where: requirement.where ?? null,
          ...(requirement.ref ? { ref: requirement.ref } : {}),
          ...behalf(onBehalfOf),
          payload: { command: def.name, keyId: requirement.keyId, reason: decision.reason },
          createdAt: at,
        });
        const keyNeeded = fields.keyUsed as NonNullable<typeof fields.keyUsed>;
        return {
          status: 'blocked',
          keyNeeded,
          eventId: event.id,
          message: describeDecision(decision, actor.shortName),
        } satisfies CommitResult<R>;
      }

      if (
        decision.outcome === 'ask' &&
        !options.approvalId &&
        (requirement.onAsk ?? 'approval') === 'approval'
      ) {
        const created = await createAskApproval(session, {
          burrow,
          actor,
          decision,
          requirement,
          command: { name: def.name, input: toJsonObject(data) },
          at,
          onBehalfOf,
        });
        return {
          status: 'pending_approval',
          approvalId: created.approval.id,
          approvalNumber: created.approval.number,
          eventId: created.eventId,
          message: describeDecision(decision, actor.shortName),
        } satisfies CommitResult<R>;
      }
    }

    const ctx = applyContext(session, {
      burrow,
      actor,
      now,
      at,
      decision,
      requirement,
      approvalId: options.approvalId ?? null,
      onBehalfOf,
    });
    const value = await def.apply(tx, ctx, data);
    return { status: 'ok', result: value, eventIds: [...session.eventIds] } satisfies CommitResult<R>;
  }

  /**
   * One transaction holding the burrow lock, with signed-event, outbox and post-commit support.
   * Burrow-scoped writes wait in an in-process FIFO queue before taking a pool connection, keeping
   * remaining connections free for readers while still acquiring the Postgres advisory lock inside
   * the transaction for cross-process safety.
   */
  async transact<R>(
    burrowId: string,
    fn: (session: Session) => Promise<R>,
  ): Promise<{ result: R; eventIds: string[] }> {
    const scope = currentCommandScope();
    if (!burrowId) {
      const committed = await this.executeTransaction('', async (tx, cursor) => {
        const session = new Session(tx, this.services, '', cursor);
        const result = await fn(session);
        for (const hook of session.beforeHooks) await hook();
        const frames = session.flushOutbox();
        if (scope) await scope.beforeCommit(tx);
        return { result, session, frames };
      });
      const failure = this.notifyCommitted((run) => run(), scope, committed.frames, committed.session);
      if (failure) throw failure.error;
      const eventIds = await this.finishAfterCommit(committed.session);
      return { result: committed.result, eventIds };
    }
    const committed = await new Promise<CommittedSession<R>>((resolve, reject) => {
      this.enqueue(burrowId, {
        kind: 'single',
        scope,
        snapshot: AsyncLocalStorage.snapshot(),
        fn,
        resolve: resolve as (committed: CommittedSession<unknown>) => void,
        reject,
      });
    });
    const eventIds = await this.finishAfterCommit(committed.session);
    return { result: committed.result, eventIds };
  }

  /** Account-level writes (preferences, devices, tokens): no burrow, no keys, no signed events. */
  async transactAccount<R>(fn: (tx: Tx, session: TxSession) => Promise<R>): Promise<R> {
    const { result } = await this.transact('', (session) => fn(session.tx, session));
    return result;
  }

  private enqueue(burrowId: string, entry: QueueEntry): void {
    let queue = this.queues.get(burrowId);
    if (!queue) {
      queue = [];
      this.queues.set(burrowId, queue);
    }
    queue.push(entry);
    if (!this.draining.has(burrowId)) void this.drain(burrowId);
  }

  private async drain(burrowId: string): Promise<void> {
    this.draining.add(burrowId);
    try {
      const queue = this.queues.get(burrowId);
      if (!queue) return;
      while (queue.length > 0) {
        const head = queue.shift() as QueueEntry;
        if (head.kind === 'group') await this.runGroupBatch(burrowId, head, queue);
        else await this.runSingle(burrowId, head);
      }
    } finally {
      this.draining.delete(burrowId);
      const queue = this.queues.get(burrowId);
      if (queue && queue.length === 0) this.queues.delete(burrowId);
      else if (queue && queue.length > 0) void this.drain(burrowId);
    }
  }

  private async runSingle(burrowId: string, entry: SingleEntry): Promise<void> {
    let committed: CommittedSession<unknown>;
    try {
      committed = await entry.snapshot(() =>
        this.executeTransaction(burrowId, async (tx, cursor) => {
          const session = new Session(tx, this.services, burrowId, cursor);
          const result = await entry.fn(session);
          for (const hook of session.beforeHooks) await hook();
          const frames = session.flushOutbox();
          if (entry.scope) await entry.scope.beforeCommit(tx);
          return { result, session, frames };
        }),
      );
    } catch (error) {
      entry.reject(error);
      return;
    }
    // Record acceptance, publish frames, and enqueue serial background hooks synchronously in commit order
    // before the next queued write for this burrow can begin.
    const failure = this.notifyCommitted(entry.snapshot, entry.scope, committed.frames, committed.session);
    if (failure) {
      entry.reject(failure.error);
      return;
    }
    entry.resolve(committed);
  }

  private async runGroupBatch(burrowId: string, first: GroupEntry, queue: QueueEntry[]): Promise<void> {
    const taken: GroupEntry[] = [first];
    const outcomes: GroupOutcome[] = [];
    const seenScopes = new Set<CommandScope>();
    if (first.scope) seenScopes.add(first.scope);
    // Guards the loop if the driver rejects the transaction via connection close before its body unwinds.
    let aborted = false;
    try {
      await first.snapshot(() =>
        this.executeTransaction(burrowId, async (tx, cursor) => {
          if (aborted) return;
          // The leader runs directly in the outer transaction (no savepoint overhead when uncontended). If it fails,
          // the whole transaction rolls back and later queued entries stay untouched in `queue` for the next pass.
          const firstCommitted = await this.executeGroupMember(tx, burrowId, cursor, first);
          outcomes.push({ ok: true, pending: first, committed: firstCommitted });

          while (taken.length < GROUP_COMMIT_MAX && queue.length > 0 && !aborted) {
            const next = queue[0];
            // Stop at any non-grouped write to keep strict FIFO ordering across all commands on the burrow.
            if (next?.kind !== 'group') break;
            // Do not pull a follower into a transaction that passed the backup write barrier before the hold started.
            if (this.services.maintenance.writesHeld) break;
            // Keep concurrent calls sharing one CommandScope in separate transactions.
            if (next.scope && seenScopes.has(next.scope)) break;
            queue.shift();
            taken.push(next);
            if (next.scope) seenScopes.add(next.scope);
            outcomes.push(await this.executeGroupFollower(tx, burrowId, cursor, next));
          }
        }),
      );
    } catch (error) {
      aborted = true;
      const byPending = new Map<GroupEntry, GroupOutcome>();
      for (const o of outcomes) byPending.set(o.pending, o);
      for (const pending of taken) {
        const o = byPending.get(pending);
        // Preserve a follower's deterministic pre-commit failure; every other taken member gets the batch failure
        // so none hangs or is silently retried.
        pending.reject(o && !o.ok ? o.error : error);
      }
      return;
    }

    const publishErrors = new Map<GroupEntry, CapturedError>();
    for (const o of outcomes) {
      if (!o.ok) continue;
      const failure = this.notifyCommitted(
        o.pending.snapshot,
        o.pending.scope,
        o.committed.frames,
        o.committed.session,
      );
      if (failure) publishErrors.set(o.pending, failure);
    }
    void this.settleGroupOutcomes(outcomes, publishErrors);
  }

  private async executeGroupMember(
    tx: Tx,
    burrowId: string,
    cursor: ChainCursor,
    entry: GroupEntry,
  ): Promise<CommittedSession<CommitResult<unknown>>> {
    const session = new Session(tx, this.services, burrowId, cursor);
    const result = await this.runCommandIn(session, entry.def, entry.data, entry.options);
    for (const hook of session.beforeHooks) await hook();
    const frames = session.flushOutbox();
    if (entry.scope) await entry.scope.beforeCommit(tx);
    return { result, session, frames };
  }

  private async executeGroupFollower(
    tx: Tx,
    burrowId: string,
    cursor: ChainCursor,
    entry: GroupEntry,
  ): Promise<GroupOutcome> {
    const mark = cursor.mark();
    let bodyThrew = false;
    let bodyError: unknown;
    try {
      const committed = await tx.transaction((sp) =>
        entry.snapshot(() =>
          underBurrowLock(async () => {
            try {
              return await this.executeGroupMember(sp, burrowId, cursor, entry);
            } catch (err) {
              bodyThrew = true;
              bodyError = err;
              throw err;
            }
          }),
        ),
      );
      return { ok: true, pending: entry, committed };
    } catch (error) {
      cursor.restore(mark);
      // Only isolate errors raised inside the command body whose savepoint rolled back cleanly. If SAVEPOINT,
      // ROLLBACK TO SAVEPOINT, or the underlying transaction/connection failed, abort the outer transaction.
      if (!bodyThrew || error !== bodyError || isFatalTransactionError(error)) throw error;
      return { ok: false, pending: entry, error };
    }
  }

  private async settleGroupOutcomes(
    outcomes: readonly GroupOutcome[],
    publishErrors: ReadonlyMap<GroupEntry, CapturedError>,
  ): Promise<void> {
    for (const o of outcomes) {
      if (!o.ok) {
        o.pending.reject(o.error);
        continue;
      }
      const failure = publishErrors.get(o.pending);
      if (failure) {
        o.pending.reject(failure.error);
        continue;
      }
      const { result, session } = o.committed;
      if (session.hooks.length === 0 && session.completions.length === 0) {
        o.pending.resolve(result.status === 'ok' ? { ...result, eventIds: [...session.eventIds] } : result);
        continue;
      }
      try {
        const eventIds = await o.pending.snapshot(() => this.finishAfterCommit(session));
        o.pending.resolve(result.status === 'ok' ? { ...result, eventIds } : result);
      } catch (error) {
        o.pending.reject(error);
      }
    }
  }

  private executeTransaction<R>(
    burrowId: string,
    body: (tx: Tx, cursor: ChainCursor) => Promise<R>,
  ): Promise<R> {
    // A backup checkpoint's write barrier (drain scope `writes`): new writes wait; ones in flight finish.
    return dbWrite(this.services.db, (w) =>
      w.transaction((tx) =>
        underBurrowLock(async () => {
          // No write waits for the lock, or runs a statement, for ever: past the limit it fails and says so.
          await tx.execute(
            sql`select set_config('statement_timeout', ${WRITE_LIMIT}, true), set_config('lock_timeout', ${WRITE_LIMIT}, true)`,
          );
          if (burrowId) {
            const waiting = 1 + (this.queues.get(burrowId)?.length ?? 0);
            const waitStart = Date.now();
            await lockBurrow(tx, burrowId);
            const waitMs = Date.now() - waitStart;
            if (waitMs >= BURROW_LOCK_SLOW_MS || waiting >= BURROW_LOCK_HIGH_WATER) {
              this.services.log.warn(
                { burrowId, waitMs, waitingCount: waiting },
                'slow or contended burrow lock acquisition',
              );
            }
          }
          return body(tx, new ChainCursor(burrowId));
        }),
      ),
    );
  }

  /**
   * Runs `scope.afterCommit()` and `publishCommitted()` synchronously in the caller's async context.
   * Still publishes committed frames and bumps the bus revision if `afterCommit()` throws, returning the first error.
   */
  private notifyCommitted(
    snapshot: <T>(fn: () => T) => T,
    scope: CommandScope | null,
    frames: BusFrame[],
    session: Session,
  ): CapturedError | null {
    let failure: CapturedError | null = null;
    snapshot(() => {
      try {
        scope?.afterCommit();
      } catch (error) {
        failure ??= { error };
      }
      try {
        this.publishCommitted(frames, session);
      } catch (error) {
        failure ??= { error };
      }
    });
    return failure;
  }

  /**
   * Synchronously after commit: pre-publish hooks (such as replay-log erasures), realtime frames in order
   * (bumping the bus revision when no frame bumped it so read caches never serve stale data), and enqueueing
   * background hooks in commit order.
   */
  private publishCommitted(frames: BusFrame[], session: Session): void {
    const revBefore = this.services.bus.globalRevision();
    try {
      for (const hook of session.beforePublishHooks) hook();
      for (const frame of frames) this.services.bus.publish(frame);
    } finally {
      if (this.services.bus.globalRevision() === revBefore) this.services.bus.bumpRevision();
    }
    for (const b of session.backgroundHooks) {
      if (b.key) this.services.background.serial(b.key, b.what, b.hook);
      else this.services.background.run(b.what, b.hook);
    }
  }

  /** Awaited `after` hooks (failures logged, never failing the commit), followed by required continuations. */
  private async finishAfterCommit(session: Session): Promise<string[]> {
    for (const hook of session.hooks) {
      try {
        await hook();
      } catch (err) {
        this.services.log.error({ err }, 'post-commit hook failed');
      }
    }
    const eventIds = [...session.eventIds];
    for (const hook of session.completions) eventIds.push(...(await hook()));
    return eventIds;
  }
}

/** The log names who asked: the member when a member asked for the owner's turn. */
function behalf(onBehalfOf: OnBehalfOf): Partial<EmitFields> {
  const out: Partial<EmitFields> = {};
  if (onBehalfOf.text) out.onBehalfOf = onBehalfOf.text;
  const id = onBehalfOf.askedById ?? onBehalfOf.principalId;
  if (id) out.onBehalfOfId = id;
  return out;
}

export function toJsonObject(value: unknown): JsonObject {
  return JSON.parse(JSON.stringify(value ?? {})) as JsonObject;
}

export interface ContextParts {
  burrow: BurrowRow;
  actor: ActorInfo;
  now: Date;
  at: string;
  decision: Decision | null;
  requirement: ApplyContext['requirement'];
  approvalId: string | null;
  onBehalfOf: OnBehalfOf;
}

/** Binds a session to an actor: `emit` signs as the actor, at `now`, on behalf of whoever the call is for. */
export function applyContext(session: TxSession, parts: ContextParts): ApplyContext {
  return {
    tx: session.tx,
    services: session.services,
    burrowId: session.burrowId,
    append: (actorId, fields) => session.append(actorId, fields),
    publish: (topic, event, options) => session.publish(topic, event, options),
    beforeCommit: (hook) => session.beforeCommit(hook),
    beforePublish: (hook) => session.beforePublish(hook),
    complete: (hook) => session.complete(hook),
    after: (hook) => session.after(hook),
    background: (what, hook, key) => session.background(what, hook, key),
    attempt: (work) => session.attempt(work),
    get eventIds() {
      return session.eventIds;
    },
    ...parts,
    emit: (fields) => {
      // An agent acting under a key records it as KEY USED unless the command says otherwise.
      const keyUsed =
        !fields.keyUsed && parts.actor.kind === 'agent' && parts.decision && parts.decision.outcome !== 'deny'
          ? { keyUsed: keyRefOf(parts.decision.keyId) }
          : {};
      return session.append(parts.actor.id, {
        createdAt: parts.at,
        ...behalf(parts.onBehalfOf),
        ...keyUsed,
        ...fields,
      });
    },
  };
}

export type { Session };
