/**
 * Commit-pipeline prototypes for the critical-path speedup study. Nothing here is production code: it mirrors
 * `apps/server/src/commit/pipeline.ts` closely enough to measure what each change buys, with the same imports for every
 * step that isn't being changed (validation, the keys engine, approvals, `applyContext`, the commands themselves).
 *
 * - `LeanPipeline` (variant 1a, durable): native `node:crypto` Ed25519 signing with a key cache, an in-process FIFO
 *   per burrow before a pool connection is taken (the advisory lock stays inside the transaction for other processes),
 *   a chain head tracked inside one transaction only, and the new message indexed inside the transaction under a
 *   savepoint, so a sent message costs one WAL flush instead of two.
 * - `GroupCommitter` (variant 1b, durable): leader/follower group commit for pure-database commands (`run_log`): what
 *   queued while the previous COMMIT flushed goes into one transaction, each command in its own savepoint.
 * - Variant 1c (a ceiling probe, NOT durable, never for production): `synchronousCommit: 'off'` and `coalesce: true`
 *   separate the cost of waiting for the flush from the cost of one signed event per call.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createPrivateKey, createPublicKey, type KeyObject, sign as nodeSign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendEvent,
  blockedEventFields,
  type ChainHead,
  type Decision,
  decide,
  describeDecision,
  type EventDraft,
  EventEnvelope,
  envelopeOf,
  hashEnvelope,
  hexToBytes,
  newId,
  nextChainPosition,
  RealtimeEvent,
  type SignedEvent,
  topics,
} from '@whombat/core';
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { scrubForAgent } from '../../../apps/server/src/agent-commands/secrets.ts';
import { createAskApproval } from '../../../apps/server/src/approvals/create.ts';
import {
  chainHead,
  lockBurrow,
  onEventAppended,
  toAuditEvent,
} from '../../../apps/server/src/audit/events.ts';
import { underBurrowLock } from '../../../apps/server/src/commit/lock-scope.ts';
import {
  applyContext,
  loadBurrowRow,
  toJsonObject,
  WRITE_LIMIT,
} from '../../../apps/server/src/commit/pipeline.ts';
import { type CommandScope, currentCommandScope } from '../../../apps/server/src/commit/scope.ts';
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
import { loadConfig } from '../../../apps/server/src/config.ts';
import type { Sql, Tx } from '../../../apps/server/src/db/client.ts';
import { approvals, events, principals } from '../../../apps/server/src/db/schema/index.ts';
import { dbWrite } from '../../../apps/server/src/db/writes.ts';
import { indexMessage } from '../../../apps/server/src/domain/search-index.ts';
import type { KeyCustody } from '../../../apps/server/src/keys/custody.ts';
import { forbidden, notFound, validationError } from '../../../apps/server/src/lib/errors.ts';
import { iso, normalizeIso } from '../../../apps/server/src/lib/time.ts';
import { MemoryMailer } from '../../../apps/server/src/mail/mailer.ts';
import { forgetAuditCounts } from '../../../apps/server/src/read/audit.ts';
import {
  engineActor,
  loadGrants,
  loadPrincipalRow,
  toActor,
} from '../../../apps/server/src/read/principals.ts';
import type { BusFrame } from '../../../apps/server/src/realtime/bus.ts';
import { capGrants } from '../../../apps/server/src/runtime/capped-keys.ts';
import { cappedNow } from '../../../apps/server/src/runtime/dispatch-scope.ts';
import { loadSeedWorld } from '../../../apps/server/src/seed/load.ts';
import { IDS, TEST_BURROW_ID, testWorld } from '../../../apps/server/src/seed/test-world.ts';
import { createServices, type Services, silentLogger } from '../../../apps/server/src/services.ts';

/* Native Ed25519 ------------------------------------------------------------------------------------------------ */

/** PKCS#8 wrapping of a raw 32-byte Ed25519 seed (RFC 8410), so `node:crypto` takes the same secret noble does. */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface NativeKey {
  privateKey: KeyObject;
  /** 32-byte public key, lowercase hex (what `publicKeyOf` gives). */
  publicKey: string;
}

/** A `node:crypto` signing key for a hex Ed25519 seed, with its public key. */
export function nativeKeyFromSeed(seedHex: string): NativeKey {
  const seed = Buffer.from(seedHex, 'hex');
  if (seed.length !== 32) throw new Error('An Ed25519 secret key is a 32-byte seed');
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return { privateKey, publicKey: Buffer.from(spki.subarray(spki.length - 32)).toString('hex') };
}

/** Ed25519 signature (hex) over `message`: pure Ed25519 is deterministic, so it is byte-identical to noble's. */
export function nativeSignBytes(message: Uint8Array, key: KeyObject): string {
  return nodeSign(null, message, key).toString('hex');
}

/** `signEnvelope` with a native key: the same canonical hash, signature and signer. */
export function nativeSignEnvelope(envelope: EventEnvelope, key: NativeKey): SignedEvent {
  const clean = envelopeOf(envelope);
  const hash = hashEnvelope(clean);
  return { ...clean, hash, sig: nativeSignBytes(hexToBytes(hash), key.privateKey), signer: key.publicKey };
}

/** `appendEvent` with a native key. */
export function nativeAppendEvent(head: ChainHead | null, draft: EventDraft, key: NativeKey): SignedEvent {
  return nativeSignEnvelope({ v: 1, ...draft, ...nextChainPosition(head) }, key);
}

/**
 * Native keys by `${principalId}\0${secretKeyEnc}`: a rotated key is a new stored value, so it never meets an old
 * entry. The cache never authorizes anything: the principal's row (and its revocation) is still read in every
 * transaction before a key is used.
 */
export class NativeKeyCache {
  readonly #entries = new Map<string, NativeKey>();
  hits = 0;
  misses = 0;

  constructor(
    private readonly custody: KeyCustody,
    private readonly max = 4096,
  ) {}

  keyFor(principalId: string, secretKeyEnc: string): NativeKey {
    const cacheKey = `${principalId}\u0000${secretKeyEnc}`;
    const known = this.#entries.get(cacheKey);
    if (known) {
      this.hits += 1;
      return known;
    }
    this.misses += 1;
    const key = nativeKeyFromSeed(this.custody.decrypt(principalId, secretKeyEnc));
    this.#entries.set(cacheKey, key);
    if (this.#entries.size > this.max) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    return key;
  }

  clear(): void {
    this.#entries.clear();
  }

  get size(): number {
    return this.#entries.size;
  }
}

/* The chain head, inside one transaction -------------------------------------------------------------------------- */

/**
 * Appends made through production's `appendSignedEvent` (a command that appends directly), counted per burrow, so a
 * head this transaction kept is read again after one. Only appends of these prototypes skip the count.
 */
const foreignAppends = new Map<string, number>();
onEventAppended((burrowId) => foreignAppends.set(burrowId, (foreignAppends.get(burrowId) ?? 0) + 1));

/** The burrow's chain head as this transaction sees it; never kept across transactions. */
export class ChainCursor {
  #head: ChainHead | null | undefined;
  #seen = -1;
  reads = 0;

  constructor(readonly burrowId: string) {}

  async head(tx: Tx): Promise<ChainHead | null> {
    const foreign = foreignAppends.get(this.burrowId) ?? 0;
    if (this.#head === undefined || foreign !== this.#seen) {
      this.#head = await chainHead(tx, this.burrowId);
      this.#seen = foreign;
      this.reads += 1;
    }
    return this.#head;
  }

  advance(head: ChainHead): void {
    this.#head = head;
  }

  /** Taken before a savepoint; given back when it rolls back. */
  mark(): { head: ChainHead | null | undefined; seen: number } {
    return { head: this.#head, seen: this.#seen };
  }

  restore(mark: { head: ChainHead | null | undefined; seen: number }): void {
    this.#head = mark.head;
    this.#seen = mark.seen;
  }
}

/* The session ------------------------------------------------------------------------------------------------------ */

const DraftSchema = EventEnvelope.omit({ v: true, seq: true, prevHash: true });

/**
 * The after-commit hook that indexes a posted message (`domain/messages.ts`). The prototype finds it by its source so
 * production stays untouched; a real change would move that call into the transaction instead of matching it.
 */
const MESSAGE_INDEX_HOOK = /indexMessage\w*\)?\(\s*services\w*\.db,\s*id\w*\s*\)/;

function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

export interface LeanStats {
  commits: number;
  droppedIndexHooks: number;
  inTxIndexed: number;
  inTxIndexFailures: number;
  headReads: number;
  maxQueueDepth: number;
}

interface BackgroundHook {
  what: string;
  hook: PostCommitHook;
  key: string | undefined;
}

interface OutboxDraft {
  topic: string;
  event: RealtimeEvent;
  eventId: string | null;
}

interface SessionOptions {
  keys: NativeKeyCache | null;
  cursor: ChainCursor;
  indexInTx: boolean;
  stats: LeanStats;
}

export class LeanSession implements TxSession {
  readonly outbox: OutboxDraft[] = [];
  readonly beforeHooks: PostCommitHook[] = [];
  readonly beforePublishHooks: (() => void)[] = [];
  readonly completions: CompletionHook[] = [];
  readonly hooks: PostCommitHook[] = [];
  readonly backgroundHooks: BackgroundHook[] = [];
  readonly posted: string[] = [];
  private readonly ids: string[] = [];
  private readonly keys = new Map<string, string>();

  constructor(
    readonly tx: Tx,
    readonly services: Services,
    readonly burrowId: string,
    private readonly opts: SessionOptions,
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
    const clean = compact({
      ...draft,
      createdAt: normalizeIso(draft.createdAt),
      payload: draft.payload ?? {},
    });
    const head = await this.opts.cursor.head(this.tx);
    const signed = this.opts.keys
      ? nativeAppendEvent(head, clean, this.opts.keys.keyFor(actorId, enc))
      : appendEvent(head, clean, this.services.custody.decrypt(actorId, enc));
    // What production's append listeners do (the log's kept counts are its only listener today).
    forgetAuditCounts(signed.burrowId);
    // The same row production writes: optional envelope fields left out are stored as NULL.
    await this.tx.insert(events).values({ ...signed, createdAt: new Date(signed.createdAt) });
    this.opts.cursor.advance({ seq: signed.seq, hash: signed.hash });
    this.ids.push(signed.id);
    if (this.opts.indexInTx && signed.type === 'message.posted') {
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
    this.outbox.push({ topic, event: checked, eventId: options.eventId ?? null });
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
    if (this.opts.indexInTx && MESSAGE_INDEX_HOOK.test(hook.toString())) {
      this.opts.stats.droppedIndexHooks += 1;
      return;
    }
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
      chain: this.opts.cursor.mark(),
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
      this.opts.cursor.restore(mark.chain);
      throw error;
    }
  }

  /** Indexes the messages this transaction posted, each in a savepoint; a failure is logged as the hook's would be. */
  async indexPosted(): Promise<void> {
    for (const id of new Set(this.posted)) {
      try {
        await this.tx.transaction((sp) => indexMessage(sp, id));
        this.opts.stats.inTxIndexed += 1;
      } catch (err) {
        this.opts.stats.inTxIndexFailures += 1;
        this.services.log.error({ err }, 'post-commit hook failed');
      }
    }
  }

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

/* The command body (production's `commit` closure, unchanged in meaning) -------------------------------------------- */

function behalf(onBehalfOf: OnBehalfOf): Partial<EmitFields> {
  const out: Partial<EmitFields> = {};
  if (onBehalfOf.text) out.onBehalfOf = onBehalfOf.text;
  const id = onBehalfOf.askedById ?? onBehalfOf.principalId;
  if (id) out.onBehalfOfId = id;
  return out;
}

async function runCommandIn<S extends z.ZodType, R>(
  services: Services,
  session: LeanSession,
  def: CommandDef<S, R>,
  parsedData: z.output<S>,
  options: CommitOptions,
): Promise<CommitResult<R>> {
  const tx = session.tx;
  // Both are reads after the lock (the lock was its own statement): one round trip for the two.
  const [burrow, actorRow] = await Promise.all([
    loadBurrowRow(tx, options.burrowId),
    loadPrincipalRow(tx, options.actorId),
  ]);
  if (!burrow) throw notFound('Whombat');
  if (!actorRow || actorRow.burrowId !== burrow.id) throw forbidden('You’re not on this Whombat.');
  if (actorRow.revokedAt) throw forbidden('This principal has been revoked.');
  const actor = toActor(actorRow);
  session.rememberKey(actor.id, actor.secretKeyEnc);
  const data = actor.kind === 'agent' ? await scrubForAgent(services, tx, actor.id, parsedData) : parsedData;
  const now = options.now ?? services.clock();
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
        services,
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
      };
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
      };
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
  return { status: 'ok', result: value, eventIds: [...session.eventIds] };
}

/** The transaction's first statement: limits, and (only for the non-durable ceiling probe) no wait for the flush. */
async function startWrite(tx: Tx, synchronousCommit: 'on' | 'off'): Promise<void> {
  if (synchronousCommit === 'off') {
    await tx.execute(
      sql`select set_config('statement_timeout', ${WRITE_LIMIT}, true), set_config('lock_timeout', ${WRITE_LIMIT}, true), set_config('synchronous_commit', 'off', true)`,
    );
  } else {
    await tx.execute(
      sql`select set_config('statement_timeout', ${WRITE_LIMIT}, true), set_config('lock_timeout', ${WRITE_LIMIT}, true)`,
    );
  }
}

/** Right after COMMIT, synchronously: pre-publish hooks, frames, and a revision bump when nothing bumped it. */
function publishCommitted(services: Services, s: LeanSession, frames: BusFrame[]): void {
  const revBefore = services.bus.globalRevision();
  for (const hook of s.beforePublishHooks) hook();
  for (const frame of frames) services.bus.publish(frame);
  if (services.bus.globalRevision() === revBefore) services.bus.bumpRevision();
}

/** Background work starts, `after` hooks run one by one, then the required continuations. */
async function runAfterHooks(services: Services, s: LeanSession): Promise<string[]> {
  for (const b of s.backgroundHooks) {
    if (b.key) services.background.serial(b.key, b.what, b.hook);
    else services.background.run(b.what, b.hook);
  }
  for (const hook of s.hooks) {
    try {
      await hook();
    } catch (err) {
      services.log.error({ err }, 'post-commit hook failed');
    }
  }
  const eventIds = [...s.eventIds];
  for (const hook of s.completions) eventIds.push(...(await hook()));
  return eventIds;
}

/* 1a: the lean pipeline ------------------------------------------------------------------------------------------- */

/** One writer per burrow at a time in this process, first come first served, before a pool connection is taken. */
export class BurrowQueue {
  readonly #tails = new Map<string, Promise<void>>();
  readonly #depth = new Map<string, number>();
  maxDepth = 0;

  async run<R>(key: string, fn: () => Promise<R>): Promise<R> {
    const prev = this.#tails.get(key) ?? Promise.resolve();
    let release = (): void => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => mine);
    this.#tails.set(key, tail);
    const depth = (this.#depth.get(key) ?? 0) + 1;
    this.#depth.set(key, depth);
    if (depth > this.maxDepth) this.maxDepth = depth;
    try {
      await prev;
      return await fn();
    } finally {
      release();
      const left = (this.#depth.get(key) ?? 1) - 1;
      if (left > 0) this.#depth.set(key, left);
      else this.#depth.delete(key);
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}

export interface LeanOptions {
  /** Native Ed25519 with cached keys (default true). */
  nativeSigning?: boolean;
  /** In-process FIFO per burrow before a connection is taken (default true). */
  burrowQueue?: boolean;
  /** Index posted messages inside the transaction (default true). */
  indexInTx?: boolean;
  /** 'off' only for the non-durable ceiling probe. */
  synchronousCommit?: 'on' | 'off';
}

export function newLeanStats(): LeanStats {
  return {
    commits: 0,
    droppedIndexHooks: 0,
    inTxIndexed: 0,
    inTxIndexFailures: 0,
    headReads: 0,
    maxQueueDepth: 0,
  };
}

export class LeanPipeline {
  readonly stats = newLeanStats();
  readonly keys: NativeKeyCache | null;
  readonly queue = new BurrowQueue();
  readonly indexInTx: boolean;
  readonly synchronousCommit: 'on' | 'off';
  private readonly useQueue: boolean;

  constructor(
    readonly services: Services,
    options: LeanOptions = {},
  ) {
    this.keys = (options.nativeSigning ?? true) ? new NativeKeyCache(services.custody) : null;
    this.useQueue = options.burrowQueue ?? true;
    this.indexInTx = options.indexInTx ?? true;
    this.synchronousCommit = options.synchronousCommit ?? 'on';
  }

  resolve<S extends z.ZodType, R>(command: CommandDef<S, R> | string): CommandDef<S, R> {
    return (typeof command === 'string' ? this.services.pipeline.get(command) : command) as CommandDef<S, R>;
  }

  newSession(tx: Tx, burrowId: string, cursor: ChainCursor): LeanSession {
    return new LeanSession(tx, this.services, burrowId, {
      keys: this.keys,
      cursor,
      indexInTx: this.indexInTx,
      stats: this.stats,
    });
  }

  async commit<S extends z.ZodType, R>(
    command: CommandDef<S, R> | string,
    input: unknown,
    options: CommitOptions,
  ): Promise<CommitResult<R>> {
    const def = this.resolve(command);
    const parsed = def.schema.safeParse(input);
    if (!parsed.success) throw validationError(parsed.error);
    const scope = currentCommandScope();
    scope?.beforeWrite?.();
    const { result, eventIds } = await this.transact(options.burrowId, (session) =>
      runCommandIn(this.services, session, def, parsed.data as z.output<S>, options),
    );
    if (result.status === 'ok') {
      scope?.resultDecided?.();
      return { ...result, eventIds };
    }
    return result;
  }

  async transact<R>(
    burrowId: string,
    fn: (session: LeanSession) => Promise<R>,
  ): Promise<{ result: R; eventIds: string[] }> {
    const scope = currentCommandScope();
    const write = () =>
      dbWrite(this.services.db, (w) =>
        w.transaction((tx) =>
          underBurrowLock(async () => {
            await startWrite(tx, this.synchronousCommit);
            if (burrowId) await lockBurrow(tx, burrowId);
            const cursor = new ChainCursor(burrowId);
            const s = this.newSession(tx, burrowId, cursor);
            const value = await fn(s);
            for (const hook of s.beforeHooks) await hook();
            await s.indexPosted();
            const frames = s.flushOutbox();
            if (scope) await scope.beforeCommit(tx);
            this.stats.headReads += cursor.reads;
            return { value, frames, s };
          }),
        ),
      );
    const done = burrowId && this.useQueue ? await this.queue.run(burrowId, write) : await write();
    this.stats.commits += 1;
    this.stats.maxQueueDepth = this.queue.maxDepth;
    scope?.afterCommit();
    publishCommitted(this.services, done.s, done.frames);
    const eventIds = await runAfterHooks(this.services, done.s);
    return { result: done.value, eventIds };
  }
}

/* 1b: leader/follower group commit ------------------------------------------------------------------------------- */

/** Nested savepoints stay far below Postgres's 64 cached subtransactions per transaction. */
export const GROUP_MAX = 12;

interface Pending {
  def: CommandDef;
  data: unknown;
  options: CommitOptions;
  scope: CommandScope | null | undefined;
  /** The caller's async context (command scope, dispatch scope), restored around its command. */
  snapshot: <T>(fn: () => T) => T;
  resolve: (result: CommitResult<unknown>) => void;
  reject: (error: unknown) => void;
}

type Outcome =
  | { ok: true; result: CommitResult<unknown>; s: LeanSession; frames: BusFrame[]; members: Pending[] }
  | { ok: false; error: unknown; members: Pending[] };

export interface GroupOptions {
  maxBatch?: number;
  /** Which commands may share a transaction: pure database work, no outside calls before the commit. */
  eligible?: (name: string) => boolean;
  /** Ceiling probe only: run_log calls of one run become one signed event covering their range. */
  coalesce?: boolean;
}

export class GroupCommitter {
  readonly batchSizes: number[] = [];
  /** How often a batch stopped taking followers because a backup started holding writes. */
  heldSkips = 0;
  private readonly queues = new Map<string, Pending[]>();
  private readonly leading = new Set<string>();
  private readonly maxBatch: number;
  private readonly eligible: (name: string) => boolean;
  private readonly coalesce: boolean;

  constructor(
    readonly lean: LeanPipeline,
    options: GroupOptions = {},
  ) {
    this.maxBatch = Math.min(options.maxBatch ?? GROUP_MAX, GROUP_MAX);
    this.eligible = options.eligible ?? ((name) => name === 'run_log');
    this.coalesce = options.coalesce ?? false;
  }

  private get services(): Services {
    return this.lean.services;
  }

  async commit<S extends z.ZodType, R>(
    command: CommandDef<S, R> | string,
    input: unknown,
    options: CommitOptions,
  ): Promise<CommitResult<R>> {
    const def = this.lean.resolve(command);
    if (!this.eligible(def.name) || !options.burrowId) return this.lean.commit(def, input, options);
    const parsed = def.schema.safeParse(input);
    if (!parsed.success) throw validationError(parsed.error);
    const scope = currentCommandScope();
    scope?.beforeWrite?.();
    const result = await new Promise<CommitResult<unknown>>((resolve, reject) => {
      const queue = this.queues.get(options.burrowId) ?? [];
      queue.push({
        def: def as unknown as CommandDef,
        data: parsed.data,
        options,
        scope,
        snapshot: AsyncLocalStorage.snapshot(),
        resolve,
        reject,
      });
      this.queues.set(options.burrowId, queue);
      if (!this.leading.has(options.burrowId)) void this.lead(options.burrowId);
    });
    if (result.status === 'ok') scope?.resultDecided?.();
    return result as CommitResult<R>;
  }

  /** The leader: one transaction after another while anything waits; what queued during a COMMIT goes next. */
  private async lead(burrowId: string): Promise<void> {
    this.leading.add(burrowId);
    try {
      const queue = this.queues.get(burrowId) ?? [];
      while (queue.length > 0) await this.runBatch(burrowId, queue);
    } finally {
      this.leading.delete(burrowId);
    }
  }

  /** The next members of a coalesced call: run_log of one run by one actor, at most 50 lines in all. */
  private takeCoalesced(queue: Pending[]): Pending[] {
    const first = queue.shift() as Pending;
    const members = [first];
    if (!this.coalesce || first.def.name !== 'run_log') return members;
    const runOf = (p: Pending) => (p.data as { run: number }).run;
    const linesOf = (p: Pending) => (p.data as { lines: string[] }).lines.length;
    let lines = linesOf(first);
    while (members.length < this.maxBatch && queue.length > 0) {
      if (this.services.maintenance.writesHeld) {
        this.heldSkips += 1;
        break;
      }
      const next = queue[0] as Pending;
      if (
        next.def.name !== 'run_log' ||
        next.options.actorId !== first.options.actorId ||
        runOf(next) !== runOf(first) ||
        lines + linesOf(next) > 50
      )
        break;
      lines += linesOf(next);
      members.push(queue.shift() as Pending);
    }
    return members;
  }

  private async runBatch(burrowId: string, queue: Pending[]): Promise<void> {
    const outcomes: Outcome[] = [];
    let taken = 0;
    try {
      await dbWrite(this.services.db, (w) =>
        w.transaction((tx) =>
          underBurrowLock(async () => {
            await startWrite(tx, this.lean.synchronousCommit);
            await lockBurrow(tx, burrowId);
            const cursor = new ChainCursor(burrowId);
            while (taken < this.maxBatch && queue.length > 0) {
              // A follower joins only while no backup holds writes: the barrier this transaction passed doesn't cover
              // writes that come later. It waits for the next transaction, which waits at the barrier.
              if (taken > 0 && this.services.maintenance.writesHeld) {
                this.heldSkips += 1;
                break;
              }
              const members = this.takeCoalesced(queue);
              taken += members.length;
              outcomes.push(await this.runOne(tx, burrowId, cursor, members));
            }
            this.lean.stats.headReads += cursor.reads;
          }),
        ),
      );
    } catch (error) {
      // The COMMIT (or the batch's own setup) failed: an outcome nobody can know, so every member hears it; none is
      // retried here.
      for (const o of outcomes) for (const p of o.members) p.reject(o.ok ? error : o.error);
      if (outcomes.length === 0) for (const p of queue.splice(0)) p.reject(error);
      return;
    }
    this.batchSizes.push(taken);
    this.lean.stats.commits += taken;
    // Frames and pre-publish hooks in commit order, synchronously, before the next batch can commit.
    for (const o of outcomes) {
      if (!o.ok) continue;
      for (const p of o.members) p.scope?.afterCommit();
      publishCommitted(this.services, o.s, o.frames);
    }
    void this.replay(outcomes);
  }

  private async replay(outcomes: Outcome[]): Promise<void> {
    for (const o of outcomes) {
      if (!o.ok) {
        for (const p of o.members) p.reject(o.error);
        continue;
      }
      try {
        const eventIds = await runAfterHooks(this.services, o.s);
        if (o.members.length === 1) {
          const r = o.result;
          (o.members[0] as Pending).resolve(r.status === 'ok' ? { ...r, eventIds } : r);
        } else this.resolveCoalesced(o, eventIds);
      } catch (error) {
        for (const p of o.members) p.reject(error);
      }
    }
  }

  private resolveCoalesced(o: Extract<Outcome, { ok: true }>, eventIds: string[]): void {
    const r = o.result;
    if (r.status !== 'ok') {
      for (const p of o.members) p.resolve(r);
      return;
    }
    const total = o.members.reduce((n, p) => n + (p.data as { lines: string[] }).lines.length, 0);
    let logCount = (r.result as { logCount: number }).logCount - total;
    for (const p of o.members) {
      logCount += (p.data as { lines: string[] }).lines.length;
      p.resolve({ status: 'ok', result: { logCount }, eventIds });
    }
  }

  /** One command (or one coalesced call) in its own savepoint, in its caller's context, holding the lock there too. */
  private async runOne(tx: Tx, burrowId: string, cursor: ChainCursor, members: Pending[]): Promise<Outcome> {
    const first = members[0] as Pending;
    const data =
      members.length === 1
        ? first.data
        : {
            run: (first.data as { run: number }).run,
            lines: members.flatMap((p) => (p.data as { lines: string[] }).lines),
          };
    const mark = cursor.mark();
    try {
      const done = await tx.transaction((sp) =>
        first.snapshot(() =>
          underBurrowLock(async () => {
            const s = this.lean.newSession(sp, burrowId, cursor);
            const result = await runCommandIn(this.services, s, first.def, data, first.options);
            for (const hook of s.beforeHooks) await hook();
            await s.indexPosted();
            const frames = s.flushOutbox();
            for (const p of members) if (p.scope) await p.scope.beforeCommit(sp);
            return { result, s, frames };
          }),
        ),
      );
      return { ok: true, ...done, members };
    } catch (error) {
      cursor.restore(mark);
      return { ok: false, error, members };
    }
  }
}

/* The seeded world both the worker and the tests use ------------------------------------------------------------- */

export interface CommitWorld {
  services: Services;
  burrowId: string;
  /** The seeded person (sends messages). */
  personId: string;
  /** The seeded agent (owns the live run). */
  agentId: string;
  runNumber: number;
  conversationId: string;
  close: () => Promise<void>;
}

/** The test world on a migrated throwaway database, with the server's real service container. */
export async function openCommitWorld(handle: { url: string; sql: Sql }): Promise<CommitWorld> {
  const dir = mkdtempSync(join(tmpdir(), 'wb-perf-commit-'));
  for (const sub of ['files', 'backups', 'finance']) mkdirSync(join(dir, sub));
  const config = loadConfig({
    WHOMBAT_FILES_DIR: join(dir, 'files'),
    WHOMBAT_BACKUP_FILES_DIR: join(dir, 'backups'),
    WHOMBAT_FINANCE_DIR: join(dir, 'finance'),
    WHOMBAT_HOME: dir,
    DATABASE_URL: handle.url,
    NODE_ENV: 'production',
    WHOMBAT_MASTER_KEY: Buffer.alloc(32, 0x42).toString('base64'),
    RUNNER_TOKEN: 'perf-synthetic-runner-token-0123456789abcdef',
    WHOMBAT_CONTENT_KEY_FILE: join(dir, 'content.key'),
    WHOMBAT_MANAGER_SOCKET: join(dir, 'manager.sock'),
    WHOMBAT_ADMIN_SOCKET: join(dir, 'admin.sock'),
    LOG_LEVEL: 'silent',
  });
  const services = createServices({ config, sql: handle.sql, mailer: new MemoryMailer(), log: silentLogger });
  await loadSeedWorld(services, testWorld());
  return {
    services,
    burrowId: TEST_BURROW_ID,
    personId: IDS.mara,
    agentId: IDS.dusty,
    runNumber: 1907,
    conversationId: IDS.billing,
    close: async () => {
      await services.github.idle().catch(() => {});
      await services.background.settle();
      await services.github.close().catch(() => {});
      services.typing.close();
      services.files.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
