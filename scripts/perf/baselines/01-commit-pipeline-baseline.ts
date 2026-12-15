/**
 * Frozen pre-step-8 commit pipeline baseline (from `apps/server/src/commit/pipeline.ts` at commit `59dc557c0b`).
 *
 * Used strictly by Path 01 benchmarks and equivalence tests to compare against the integrated production pipeline:
 * - No in-process per-burrow FIFO queue (every concurrent writer acquires its own pool connection before locking).
 * - Sequential `loadBurrowRow` and `loadPrincipalRow` reads.
 * - No in-transaction audit chain-head reuse (queries `chainHead` on every append, using the already-shipped
 *   `appendEventNative` in `apps/server/src/audit/events.ts`).
 * - No leader/follower group commit for `run_log`.
 * - Defers `postMessage`'s `indexPostedMessages` hook back into a post-commit `after` hook running on `services.db`,
 *   reproducing the pre-step-8 separate autocommit WAL flush(es) for search indexing.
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
import { scrubForAgent } from '../../../apps/server/src/agent-commands/secrets.ts';
import { createAskApproval } from '../../../apps/server/src/approvals/create.ts';
import { appendSignedEvent, lockBurrow, toAuditEvent } from '../../../apps/server/src/audit/events.ts';
import { underBurrowLock } from '../../../apps/server/src/commit/lock-scope.ts';
import { loadBurrowRow, toJsonObject, WRITE_LIMIT } from '../../../apps/server/src/commit/pipeline.ts';
import { currentCommandScope } from '../../../apps/server/src/commit/scope.ts';
import type {
  ApplyContext,
  CommandDef,
  CommitOptions,
  CommitResult,
  CompletionHook,
  EmitFields,
  OnBehalfOf,
  PostCommitHook,
  PublishOptions,
  TxSession,
} from '../../../apps/server/src/commit/types.ts';
import type { Tx } from '../../../apps/server/src/db/client.ts';
import { approvals, principals } from '../../../apps/server/src/db/schema/index.ts';
import { dbWrite } from '../../../apps/server/src/db/writes.ts';
import { indexMessage } from '../../../apps/server/src/domain/search-index.ts';
import { forbidden, notFound, validationError } from '../../../apps/server/src/lib/errors.ts';
import { iso } from '../../../apps/server/src/lib/time.ts';
import {
  type ActorInfo,
  engineActor,
  loadGrants,
  loadPrincipalRow,
  toActor,
} from '../../../apps/server/src/read/principals.ts';
import type { BusFrame } from '../../../apps/server/src/realtime/bus.ts';
import { capGrants } from '../../../apps/server/src/runtime/capped-keys.ts';
import { cappedNow } from '../../../apps/server/src/runtime/dispatch-scope.ts';
import type { Services } from '../../../apps/server/src/services.ts';

const DraftSchema = EventEnvelope.omit({ v: true, seq: true, prevHash: true });
const BURROW_LOCK_SLOW_MS = 2_000;
const BURROW_LOCK_HIGH_WATER = 5;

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

export interface BaselinePipelineStats {
  deferredIndexHooks: number;
}

class BaselineSession implements TxSession {
  readonly outbox: OutboxDraft[] = [];
  readonly beforeHooks: PostCommitHook[] = [];
  readonly beforePublishHooks: (() => void)[] = [];
  readonly completions: CompletionHook[] = [];
  readonly hooks: PostCommitHook[] = [];
  readonly backgroundHooks: BackgroundHook[] = [];
  private readonly ids: string[] = [];
  private readonly keys = new Map<string, string>();
  private readonly posted: string[] = [];

  constructor(
    readonly tx: Tx,
    readonly services: Services,
    readonly burrowId: string,
    private readonly stats: BaselinePipelineStats,
  ) {}

  get eventIds(): readonly string[] {
    return this.ids;
  }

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
    // Omit `options.head` so Postgres queries `chainHead` on every append, matching pre-step-8 behavior.
    const signed = await appendSignedEvent(this.tx, this.services.custody, draft, enc);
    this.ids.push(signed.id);
    if (signed.type === 'message.posted') {
      const payload = signed.payload as Record<string, unknown>;
      if (typeof payload.messageId === 'string') this.posted.push(payload.messageId);
      if (typeof payload.threadRootId === 'string') this.posted.push(payload.threadRootId);
    }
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
    if (hook.name === 'indexPostedMessages') {
      this.stats.deferredIndexHooks += 1;
      const ids = [...new Set(this.posted)];
      this.posted.length = 0;
      const db = this.services.db;
      this.hooks.push(async () => {
        for (const id of ids) await indexMessage(db, id);
      });
      return;
    }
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
      posted: this.posted.length,
    };
    try {
      return await this.tx.transaction(() => work());
    } catch (error) {
      this.outbox.length = mark.outbox;
      this.ids.length = mark.ids;
      this.beforeHooks.length = mark.before;
      this.beforePublishHooks.length = mark.beforePublish;
      this.completions.length = mark.completions;
      this.hooks.length = mark.hooks;
      this.backgroundHooks.length = mark.background;
      this.posted.length = mark.posted;
      throw error;
    }
  }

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

function behalf(onBehalfOf: OnBehalfOf): Partial<EmitFields> {
  const out: Partial<EmitFields> = {};
  if (onBehalfOf.text) out.onBehalfOf = onBehalfOf.text;
  const id = onBehalfOf.askedById ?? onBehalfOf.principalId;
  if (id) out.onBehalfOfId = id;
  return out;
}

function applyBaselineContext(
  session: TxSession,
  parts: {
    burrow: ApplyContext['burrow'];
    actor: ActorInfo;
    now: Date;
    at: string;
    decision: Decision | null;
    requirement: ApplyContext['requirement'];
    approvalId: string | null;
    onBehalfOf: OnBehalfOf;
  },
): ApplyContext {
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

export class BaselinePipeline {
  readonly stats: BaselinePipelineStats = { deferredIndexHooks: 0 };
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

  async commit<S extends z.ZodType, R>(
    command: CommandDef<S, R> | string,
    input: unknown,
    options: CommitOptions,
  ): Promise<CommitResult<R>> {
    const def = (typeof command === 'string' ? this.get(command) : command) as CommandDef<S, R>;
    const parsed = def.schema.safeParse(input);
    if (!parsed.success) throw validationError(parsed.error);
    const parsedData = parsed.data as z.output<S>;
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
      const data =
        actor.kind === 'agent' ? await scrubForAgent(this.services, tx, actor.id, parsedData) : parsedData;
      const now = options.now ?? this.services.clock();
      const at = iso(now);
      const onBehalfOf = options.onBehalfOf ?? {};
      if (options.approvalId) {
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

      const ctx = applyBaselineContext(session, {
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

  async transact<R>(
    burrowId: string,
    fn: (session: BaselineSession) => Promise<R>,
  ): Promise<{ result: R; eventIds: string[] }> {
    let session: BaselineSession | undefined;
    const scope = currentCommandScope();
    const { result, frames } = await dbWrite(this.services.db, (w) =>
      w.transaction((tx) =>
        underBurrowLock(async () => {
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
          const s = new BaselineSession(tx, this.services, burrowId, this.stats);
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
    const s = session as unknown as BaselineSession;
    await this.afterCommit(frames, s.beforePublishHooks, s.hooks, s.backgroundHooks);
    const eventIds = [...s.eventIds];
    for (const hook of s.completions) eventIds.push(...(await hook()));
    return { result, eventIds };
  }

  async transactAccount<R>(fn: (tx: Tx, session: TxSession) => Promise<R>): Promise<R> {
    const { result } = await this.transact('', (session) => fn(session.tx, session));
    return result;
  }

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

export type BaselineJsonObject = JsonObject;
