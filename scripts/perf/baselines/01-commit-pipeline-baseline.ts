/**
 * Frozen pre-step-8 commit pipeline baseline for Path 01 reproducible before/after benchmarks and
 * differential equivalence tests.
 *
 * Mirrors `apps/server/src/commit/pipeline.ts` immediately prior to Step 8 (after Path 06's native
 * OpenSSL Ed25519 signing landed):
 * - No in-process per-burrow FIFO queue (every concurrent writer claims a pool connection and waits on
 *   Postgres `pg_advisory_xact_lock`).
 * - No per-transaction `ChainCursor` (reads `chainHead` from Postgres on every signed-event append).
 * - Sequential `loadBurrowRow` then `loadPrincipalRow`.
 * - Async `flushOutbox`.
 * - No leader/follower group commit for `run_log`.
 * - Defers `postMessage`'s `indexPostedMessages` hook back to an awaited post-commit `after` hook calling
 *   `indexMessage(services.db, ...)`, matching pre-step-8's two-flush message-save behavior.
 */
import {
  blockedEventFields,
  type Decision,
  decide,
  describeDecision,
  EventEnvelope,
  hexToBytes,
  newId,
  RealtimeEvent,
  type SignedEvent,
  topics,
} from '@whombat/core';
import { deserializeIdentity, type Identity } from '@whombat/secure-channel';
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { scrubForAgent } from '../../../apps/server/src/agent-commands/secrets.ts';
import { createAskApproval } from '../../../apps/server/src/approvals/create.ts';
import { appendSignedEvent, lockBurrow, toAuditEvent } from '../../../apps/server/src/audit/events.ts';
import { underBurrowLock } from '../../../apps/server/src/commit/lock-scope.ts';
import {
  applyContext,
  loadBurrowRow,
  toJsonObject,
  WRITE_LIMIT,
} from '../../../apps/server/src/commit/pipeline.ts';
import { currentCommandScope } from '../../../apps/server/src/commit/scope.ts';
import type {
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
import { applianceEndpoints, approvals, principals } from '../../../apps/server/src/db/schema/index.ts';
import { dbWrite } from '../../../apps/server/src/db/writes.ts';
import { indexMessage } from '../../../apps/server/src/domain/search-index.ts';
import { forbidden, notFound, validationError } from '../../../apps/server/src/lib/errors.ts';
import { iso } from '../../../apps/server/src/lib/time.ts';
import { localId } from '../../../apps/server/src/managed/audit.ts';
import { ManagedRuntime } from '../../../apps/server/src/managed/runtime.ts';
import {
  FakeManager,
  type TestIdentity,
  TestSessionClient,
  testIdentity,
} from '../../../apps/server/src/managed/testing.ts';
import {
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

export interface BaselineStats {
  commits: number;
  deferredIndexHooks: number;
}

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

class BaselineSession implements TxSession {
  readonly outbox: OutboxDraft[] = [];
  readonly beforeHooks: PostCommitHook[] = [];
  readonly beforePublishHooks: (() => void)[] = [];
  readonly completions: CompletionHook[] = [];
  readonly hooks: PostCommitHook[] = [];
  readonly backgroundHooks: BackgroundHook[] = [];
  private readonly ids: string[] = [];
  private readonly keys = new Map<string, string>();
  private pendingIndexIds: string[] = [];

  constructor(
    readonly tx: Tx,
    readonly services: Services,
    readonly burrowId: string,
    private readonly stats: BaselineStats,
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
    // Deliberately omit `options.head` so Postgres `chainHead` is queried on every append (pre-step-8).
    const signed = await appendSignedEvent(this.tx, this.services.custody, draft, enc);
    this.ids.push(signed.id);
    if (signed.type === 'message.posted') {
      const payload = signed.payload as Record<string, unknown>;
      if (typeof payload.messageId === 'string') this.pendingIndexIds.push(payload.messageId);
      if (typeof payload.threadRootId === 'string') this.pendingIndexIds.push(payload.threadRootId);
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
    this.outbox.push({ topic, event: checked, eventId: options.eventId ?? null });
  }

  beforeCommit(hook: PostCommitHook): void {
    // Move Step 8's in-transaction message indexing back to an awaited post-commit `after` hook.
    if (hook.name === 'indexPostedMessages') {
      this.stats.deferredIndexHooks += 1;
      const ids = this.pendingIndexIds.splice(0);
      if (ids.length > 0) {
        const db = this.services.db;
        this.hooks.push(async () => {
          for (const messageId of new Set(ids)) await indexMessage(db, messageId);
        });
      }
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
      pending: [...this.pendingIndexIds],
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
      this.pendingIndexIds = mark.pending;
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

export class BaselinePipeline {
  readonly stats: BaselineStats = { commits: 0, deferredIndexHooks: 0 };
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
    this.stats.commits += 1;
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

/* Shared managed device-session helper for Path 01 full-device-path benchmarks and tests -------------------------- */

function secureIdentityFromTest(id: TestIdentity): Identity {
  const seed = hexToBytes(id.secretKey);
  const pub = hexToBytes(id.publicKey);
  const pb = new Uint8Array(4 + 64);
  pb[0] = 0x08;
  pb[1] = 0x01;
  pb[2] = 0x12;
  pb[3] = 0x40;
  pb.set(seed, 4);
  pb.set(pub, 36);
  return deserializeIdentity(pb);
}

export interface DeviceSessionHandle {
  runtime: ManagedRuntime;
  client: TestSessionClient;
  identity: TestIdentity & { accountId: string; endpointId: string };
  openClient: () => Promise<TestSessionClient>;
  close: () => Promise<void>;
}

/** Starts `ManagedRuntime` with an enrolled endpoint for `principalId` and a greeted `TestSessionClient`. */
export async function openDeviceSession(
  services: Services,
  principalId: string,
): Promise<DeviceSessionHandle> {
  const [person] = await services.db.select().from(principals).where(eq(principals.id, principalId));
  if (!person?.accountId) throw new Error(`No account for principal ${principalId}`);
  const cfg = services.config as { WHOMBAT_APP_URL?: string };
  if (!cfg.WHOMBAT_APP_URL) cfg.WHOMBAT_APP_URL = 'https://app.example.com';
  const appliance = testIdentity();
  const runtime = new ManagedRuntime(services, {
    manager: new FakeManager(),
    appliancePeerId: appliance.peerId,
    applianceIdentity: secureIdentityFromTest(appliance),
    link: { timers: false },
    ownAddress: { timers: false },
  });
  await runtime.start();
  const id = testIdentity();
  const endpointId = localId('ep');
  await dbWrite(services.db, (w) =>
    w.insert(applianceEndpoints).values({
      id: endpointId,
      peerId: id.peerId,
      publicKey: id.publicKey,
      accountId: person.accountId as string,
      label: `${principalId} perf`,
      platform: 'web',
      enrolledVia: 'pairing',
    }),
  );
  const clients: TestSessionClient[] = [];
  const openClient = async (): Promise<TestSessionClient> => {
    const c = new TestSessionClient(runtime, id);
    clients.push(c);
    const welcome = await c.hello({});
    if (welcome.t !== 'welcome') throw new Error(`Expected welcome, got ${JSON.stringify(welcome)}`);
    return c;
  };
  const client = await openClient();
  return {
    runtime,
    client,
    identity: { ...id, accountId: person.accountId, endpointId },
    openClient,
    close: async () => {
      for (const c of clients) c.close();
      await Promise.allSettled(clients.map((c) => c.closed));
      await runtime.close();
    },
  };
}
