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

import {
  blockedEventFields,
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
import { appendSignedEvent, lockBurrow, toAuditEvent } from '../audit/events';
import type { Tx } from '../db/client';
import { approvals, burrows, principals } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { forbidden, notFound, validationError } from '../lib/errors';
import { iso } from '../lib/time';
import { type ActorInfo, engineActor, loadGrants, loadPrincipalRow, toActor } from '../read/principals';
import type { BusFrame } from '../realtime/bus';
import { capGrants } from '../runtime/capped-keys';
import { cappedNow } from '../runtime/dispatch-scope';
import type { Services } from '../services';
import { underBurrowLock } from './lock-scope';
import { currentCommandScope } from './scope';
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
    const signed = await appendSignedEvent(this.tx, this.services.custody, draft, enc);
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
    };
    try {
      return await this.tx.transaction(() => work());
    } catch (error) {
      // The savepoint took its rows back: the events, frames and hooks it gathered go with them.
      this.outbox.length = mark.outbox;
      this.ids.length = mark.ids;
      this.beforeHooks.length = mark.before;
      this.beforePublishHooks.length = mark.beforePublish;
      this.completions.length = mark.completions;
      this.hooks.length = mark.hooks;
      this.backgroundHooks.length = mark.background;
      throw error;
    }
  }

  /**
   * Snapshots committed frames for after-commit delivery on the in-process realtime bus without writing
   * to the retired Postgres `outbox` table. Deep-copies each payload via JSON so post-commit mutations
   * by the command cannot alter published frames.
   */
  async flushOutbox(): Promise<BusFrame[]> {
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

export class Pipeline {
  private readonly registry = new Map<string, CommandDef>();
  private readonly waitingByBurrow = new Map<string, number>();

  constructor(private readonly services: Services) {}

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
    // A session command's write begins: whatever it reads afterwards isn't a read-back yet (command-safety CS-12).
    const scope = currentCommandScope();
    scope?.beforeWrite?.();
    const { result, eventIds } = await this.transact(options.burrowId, async (session) => {
      const tx = session.tx;
      const burrow = await loadBurrowRow(tx, options.burrowId);
      if (!burrow) throw notFound('Whombat');
      const actorRow = await loadPrincipalRow(tx, options.actorId);
      if (!actorRow || actorRow.burrowId !== burrow.id) throw forbidden('You’re not on this Whombat.');
      if (actorRow.revokedAt) throw forbidden('This principal has been revoked.');
      const actor = toActor(actorRow);
      session.rememberKey(actor.id, actor.secretKeyEnc);
      // What an agent writes never carries a value it holds (agent-computer.md AC-32): scrubbed here, the one
      // door every agent-authored message, edit, note and request passes, before anything reads or stores it.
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
    });
    if (result.status === 'ok') {
      scope?.resultDecided?.();
      return { ...result, eventIds };
    }
    return result;
  }

  /**
   * One transaction holding the burrow lock, with signed-event, outbox and post-commit support.
   * Used by `commit` and by bootstrap writes that create their own actor (new burrow, seed).
   */
  async transact<R>(
    burrowId: string,
    fn: (session: Session) => Promise<R>,
  ): Promise<{ result: R; eventIds: string[] }> {
    let session: Session | undefined;
    // A session command (managed mode, MA-09): its receipt is accepted in this same transaction.
    const scope = currentCommandScope();
    // A backup checkpoint's write barrier (drain scope `writes`): new writes wait; ones in flight finish.
    const { result, frames } = await dbWrite(this.services.db, (w) =>
      w.transaction((tx) =>
        underBurrowLock(async () => {
          // No write waits for the lock, or runs a statement, for ever: past the limit it fails and says so.
          await tx.execute(
            sql`select set_config('statement_timeout', ${WRITE_LIMIT}, true), set_config('lock_timeout', ${WRITE_LIMIT}, true)`,
          );
          if (burrowId) {
            const waiting = (this.waitingByBurrow.get(burrowId) ?? 0) + 1;
            this.waitingByBurrow.set(burrowId, waiting);
            const waitStart = Date.now();
            try {
              await lockBurrow(tx, burrowId);
            } finally {
              const left = (this.waitingByBurrow.get(burrowId) ?? 1) - 1;
              if (left > 0) this.waitingByBurrow.set(burrowId, left);
              else this.waitingByBurrow.delete(burrowId);
            }
            const waitMs = Date.now() - waitStart;
            if (waitMs >= BURROW_LOCK_SLOW_MS || waiting >= BURROW_LOCK_HIGH_WATER) {
              this.services.log.warn(
                { burrowId, waitMs, waitingCount: waiting },
                'slow or contended burrow lock acquisition',
              );
            }
          }
          const s = new Session(tx, this.services, burrowId);
          session = s;
          const value = await fn(s);
          for (const hook of s.beforeHooks) await hook();
          const flushed = await s.flushOutbox();
          if (scope) await scope.beforeCommit(tx);
          return { result: value, frames: flushed };
        }),
      ),
    );
    scope?.afterCommit();
    const s = session as unknown as Session;
    await this.afterCommit(frames, s.beforePublishHooks, s.hooks, s.backgroundHooks);
    const eventIds = [...s.eventIds];
    for (const hook of s.completions) eventIds.push(...(await hook()));
    return { result, eventIds };
  }

  /** Account-level writes (preferences, devices, tokens): no burrow, no keys, no signed events. */
  async transactAccount<R>(fn: (tx: Tx, session: TxSession) => Promise<R>): Promise<R> {
    const { result } = await this.transact('', (session) => fn(session.tx, session));
    return result;
  }

  /**
   * After the commit: synchronous pre-publish hooks run (such as replay-log erasures), collected frames go
   * to the in-process bus in order (bumping the bus revision if a commit emitted no synchronous frames so
   * read caches never serve stale data), background hooks start, and `after` hooks run one by one.
   */
  private async afterCommit(
    frames: BusFrame[],
    beforePublishHooks: (() => void)[],
    hooks: PostCommitHook[],
    background: BackgroundHook[],
  ): Promise<void> {
    const revBefore = this.services.bus.globalRevision();
    for (const hook of beforePublishHooks) hook();
    for (const frame of frames) this.services.bus.publish(frame);
    if (this.services.bus.globalRevision() === revBefore) this.services.bus.bumpRevision();
    for (const b of background) {
      if (b.key) this.services.background.serial(b.key, b.what, b.hook);
      else this.services.background.run(b.what, b.hook);
    }
    for (const hook of hooks) {
      try {
        await hook();
      } catch (err) {
        this.services.log.error({ err }, 'post-commit hook failed');
      }
    }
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
