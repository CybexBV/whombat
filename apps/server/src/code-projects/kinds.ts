/**
 * Dusty's reading of what landed changes are (docs/decisions/projects-place.md): a change whose work, pull request
 * labels and title don't say whether it fixes something or adds something is read by a quiet turn on the provider's
 * smallest model, like a thread's title (`thread-titles/`), up to `CODE_KINDS_BATCH` changes at a time.
 *
 * - `code_kinds.start`, signed by the agent: takes the newest changes still unread and queues the turn (trigger
 *   `code_kinds`) in the owner's Chat, under a thread id no message has, so nothing of it is posted. Without an AI ready
 *   each change counts a try, a few minutes apart.
 * - `code_kinds.write`: the turn's `code_change_kinds`. Each change it named takes its kind; one it left out counts a try.
 * - `code_kinds.tidy`: a turn that ended without an answer, or took too long, gives its changes back with a try counted.
 *
 * After `CODE_KINDS_TRIES` tries a change counts as neither (`other`, found by nobody). Until then it counts as pending
 * (`CodeToday.pending`). The pass runs when the numbers find new changes, after each answer, and on a slow tick.
 */
import {
  type ChatProvider,
  ChatRuntime,
  CODE_KINDS_BATCH,
  CODE_KINDS_PATHS_MAX,
  CODE_KINDS_TRIES,
  type CodeKindsContext,
  CodeKindsInput,
  newId,
} from '@whombat/core';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { providerModels } from '../chats/thread-runtime';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { dispatches, repoChanges } from '../db/schema/index';
import { ensurePersonalDm } from '../domain/personal-dm';
import { thePerson } from '../domain/the-person';
import { wakeQuietly } from '../domain/wake';
import { forbidden } from '../lib/errors';
import { agentRuntimeOf, loadAgentRow, loadPrincipalRow, type PrincipalRow } from '../read/principals';
import type { DispatchRow } from '../runtime/context';
import { providerReadiness } from '../runtime/readiness';
import type { Services } from '../services';
import { titleRuntime } from '../thread-titles/rules';

/** How long a reading may take before it counts as ended without an answer. */
export const CODE_KINDS_READING_MAX_MS = 10 * 60_000;
/** How long a change waits before it is tried again (no AI ready, a reading that gave no answer). */
export const CODE_KINDS_RETRY_MS = 5 * 60_000;
/** How far back a change may have landed to be read: the week the numbers count, and a day of slack. */
const READ_BACK_MS = 8 * 86_400_000;
/** How often the job looks for changes to read and readings to tidy. */
const CODE_KINDS_TICK_MS = 60_000;

/** What a turn hears when it calls `code_change_kinds` without being a reading turn. */
export const NOT_A_KINDS_TURN = 'code_change_kinds is only for the changes Whombat asks you to read.';
/** What a reading turn hears when it calls anything else. */
export const CODE_KINDS_TOOL_REFUSED =
  'While reading the changes you only say what each one is: end with code_change_kinds.';

/** A try counted on changes no reading named: a little later again, or neither a fix nor a feature after a few. */
async function countTry(
  tx: Tx,
  burrowId: string,
  rows: readonly { sha: string; kindTries: number }[],
  now: Date,
) {
  const given = rows.filter((r) => r.kindTries + 1 >= CODE_KINDS_TRIES).map((r) => r.sha);
  const again = rows.filter((r) => r.kindTries + 1 < CODE_KINDS_TRIES).map((r) => r.sha);
  const where = (shas: string[]) =>
    and(eq(repoChanges.burrowId, burrowId), inArray(repoChanges.sha, shas), isNull(repoChanges.kind));
  if (again.length)
    await tx
      .update(repoChanges)
      .set({ kindTries: sql`${repoChanges.kindTries} + 1`, kindDispatchId: null, kindTriedAt: now })
      .where(where(again));
  if (given.length)
    await tx
      .update(repoChanges)
      .set({
        kind: 'other',
        kindFrom: null,
        kindTries: sql`${repoChanges.kindTries} + 1`,
        kindDispatchId: null,
        kindTriedAt: now,
      })
      .where(where(given));
  return { again: again.length, given: given.length };
}

/** Reads the next changes once this commit is in. */
function nudgeAfter(ctx: ApplyContext): void {
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.after(async () => nudgeCodeKinds(services, burrowId));
}

export const startCodeKinds = defineCommand({
  name: 'code_kinds.start',
  schema: z.object({
    /** The provider's smallest model (`titleRuntime`). */
    runtime: ChatRuntime,
    /** Whose sign-in it runs on: the Whombat's owner. Null: nobody's, it can't run. */
    personId: z.string().min(1).max(64).nullable(),
    /** An AI is ready to run it now. */
    ready: z.boolean(),
  }),
  async apply(
    tx,
    ctx,
    input,
  ): Promise<{ state: 'reading' | 'busy' | 'later' | 'none'; dispatchId: string | null; changes: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant reads changes.');
    const burrowId = ctx.burrow.id;
    // One reading at a time per Whombat.
    const [busy] = await tx
      .select({ sha: repoChanges.sha })
      .from(repoChanges)
      .where(
        and(
          eq(repoChanges.burrowId, burrowId),
          isNull(repoChanges.kind),
          isNotNull(repoChanges.kindDispatchId),
        ),
      )
      .limit(1);
    if (busy) return { state: 'busy', dispatchId: null, changes: 0 };
    const rows = await tx
      .select({ sha: repoChanges.sha, kindTries: repoChanges.kindTries })
      .from(repoChanges)
      .where(
        and(
          eq(repoChanges.burrowId, burrowId),
          isNull(repoChanges.kind),
          isNull(repoChanges.kindDispatchId),
          gte(repoChanges.landedAt, new Date(ctx.now.getTime() - READ_BACK_MS)),
          or(
            isNull(repoChanges.kindTriedAt),
            lte(repoChanges.kindTriedAt, new Date(ctx.now.getTime() - CODE_KINDS_RETRY_MS)),
          ),
        ),
      )
      .orderBy(desc(repoChanges.landedAt))
      .limit(CODE_KINDS_BATCH)
      .for('update', { skipLocked: true });
    if (!rows.length) return { state: 'none', dispatchId: null, changes: 0 };
    const agent = await loadPrincipalRow(tx, ctx.actor.id);
    const person = input.personId ? await loadPrincipalRow(tx, input.personId) : undefined;
    const owner = person?.kind === 'person' && person.burrowId === burrowId ? person : null;
    const woken =
      input.ready && agent && owner?.accountId
        ? await wakeQuietly(ctx, {
            agentId: ctx.actor.id,
            conversationId: await ensurePersonalDm(ctx, agent, owner),
            // A thread id no message has: the turn reads only the changes it is given, and nothing of it is posted.
            threadRootId: newId('message'),
            person: owner.accountId,
            trigger: 'code_kinds',
            coalesce: false,
            own: true,
            runtime: input.runtime,
          })
        : null;
    if (!woken) {
      await countTry(tx, burrowId, rows, ctx.now);
      return { state: 'later', dispatchId: null, changes: rows.length };
    }
    await tx
      .update(repoChanges)
      .set({ kindDispatchId: woken.dispatchId, kindTriedAt: ctx.now })
      .where(
        and(
          eq(repoChanges.burrowId, burrowId),
          inArray(
            repoChanges.sha,
            rows.map((r) => r.sha),
          ),
          isNull(repoChanges.kind),
        ),
      );
    return { state: 'reading', dispatchId: woken.dispatchId, changes: rows.length };
  },
});

export const writeCodeKinds = defineCommand({
  name: 'code_kinds.write',
  schema: z.object({ dispatchId: z.string().min(1).max(64), ...CodeKindsInput.shape }),
  async apply(tx, ctx, input): Promise<{ kept: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant reads changes.');
    const [turn] = await tx
      .select({ trigger: dispatches.trigger, burrowId: dispatches.burrowId })
      .from(dispatches)
      .where(eq(dispatches.id, input.dispatchId));
    if (!turn || turn.burrowId !== ctx.burrow.id || turn.trigger !== 'code_kinds')
      throw forbidden(NOT_A_KINDS_TURN);
    const rows = await tx
      .select({ sha: repoChanges.sha, kindTries: repoChanges.kindTries })
      .from(repoChanges)
      .where(
        and(
          eq(repoChanges.burrowId, ctx.burrow.id),
          eq(repoChanges.kindDispatchId, input.dispatchId),
          isNull(repoChanges.kind),
        ),
      )
      .for('update');
    // Given up meanwhile (it took too long): this reading isn't wanted any more.
    if (!rows.length) return { kept: 0 };
    const named = new Map<string, 'fix' | 'feature' | 'other'>();
    for (const row of rows) {
      const answer = input.kinds.find((k) => {
        const sha = k.sha.toLowerCase();
        return row.sha.startsWith(sha) || sha.startsWith(row.sha);
      });
      if (answer) named.set(row.sha, answer.kind);
    }
    for (const kind of ['fix', 'feature', 'other'] as const) {
      const shas = [...named].filter(([, k]) => k === kind).map(([sha]) => sha);
      if (!shas.length) continue;
      await tx
        .update(repoChanges)
        .set({ kind, kindFrom: 'reading', kindDispatchId: null })
        .where(
          and(
            eq(repoChanges.burrowId, ctx.burrow.id),
            inArray(repoChanges.sha, shas),
            isNull(repoChanges.kind),
          ),
        );
    }
    const left = rows.filter((r) => !named.has(r.sha));
    if (left.length) await countTry(tx, ctx.burrow.id, left, ctx.now);
    nudgeAfter(ctx);
    return { kept: named.size };
  },
});

export const tidyCodeKinds = defineCommand({
  name: 'code_kinds.tidy',
  schema: z.object({}),
  async apply(tx, ctx): Promise<{ again: number; given: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant reads changes.');
    const reading = await tx
      .select({
        sha: repoChanges.sha,
        kindTries: repoChanges.kindTries,
        kindDispatchId: repoChanges.kindDispatchId,
        kindTriedAt: repoChanges.kindTriedAt,
      })
      .from(repoChanges)
      .where(
        and(
          eq(repoChanges.burrowId, ctx.burrow.id),
          isNull(repoChanges.kind),
          isNotNull(repoChanges.kindDispatchId),
        ),
      )
      .for('update');
    if (!reading.length) return { again: 0, given: 0 };
    const turns = [...new Set(reading.flatMap((r) => (r.kindDispatchId ? [r.kindDispatchId] : [])))];
    const ended = new Set(
      (
        await tx
          .select({ id: dispatches.id })
          .from(dispatches)
          .where(
            and(inArray(dispatches.id, turns), inArray(dispatches.state, ['done', 'failed', 'cancelled'])),
          )
      ).map((d) => d.id),
    );
    const late = reading.filter(
      (r) =>
        (r.kindDispatchId && ended.has(r.kindDispatchId)) ||
        !r.kindTriedAt ||
        ctx.now.getTime() - r.kindTriedAt.getTime() >= CODE_KINDS_READING_MAX_MS,
    );
    if (!late.length) return { again: 0, given: 0 };
    const counted = await countTry(tx, ctx.burrow.id, late, ctx.now);
    // A turn no runner took in time is over: it never names changes late.
    const stale = [
      ...new Set(
        late.flatMap((r) => (r.kindDispatchId && !ended.has(r.kindDispatchId) ? [r.kindDispatchId] : [])),
      ),
    ];
    if (stale.length)
      await tx
        .update(dispatches)
        .set({ state: 'cancelled', finishedAt: ctx.now, error: 'expired' })
        .where(and(inArray(dispatches.id, stale), eq(dispatches.state, 'queued')));
    if (counted.again) nudgeAfter(ctx);
    return counted;
  },
});

export const CODE_KINDS_COMMANDS = [startCodeKinds, writeCodeKinds, tidyCodeKinds];

/** `DispatchContext.codeKinds`: the changes the turn reads, or null when it isn't a reading turn (or they are gone). */
export async function codeKindsContextOf(
  db: Db,
  dispatch: Pick<DispatchRow, 'id' | 'trigger' | 'burrowId'>,
): Promise<CodeKindsContext | null> {
  if (dispatch.trigger !== 'code_kinds') return null;
  const rows = await db
    .select({
      sha: repoChanges.sha,
      repo: repoChanges.repo,
      title: repoChanges.title,
      prTitle: repoChanges.prTitle,
      whatsNew: repoChanges.whatsNew,
      paths: repoChanges.paths,
      pathsMore: repoChanges.pathsMore,
    })
    .from(repoChanges)
    .where(
      and(
        eq(repoChanges.burrowId, dispatch.burrowId),
        eq(repoChanges.kindDispatchId, dispatch.id),
        isNull(repoChanges.kind),
      ),
    )
    .orderBy(desc(repoChanges.landedAt))
    .limit(CODE_KINDS_BATCH * 2);
  if (!rows.length) return null;
  // A fork and its upstream share commits: each change once.
  const seen = new Set<string>();
  const changes = rows.flatMap((r) => {
    if (seen.has(r.sha)) return [];
    seen.add(r.sha);
    const paths = (r.paths ?? []).slice(0, CODE_KINDS_PATHS_MAX).map((p) => p.slice(0, 300));
    return [
      {
        sha: r.sha,
        repo: r.repo,
        title: r.title.slice(0, 300),
        pullRequest: r.prTitle?.slice(0, 300) ?? null,
        whatsNew: r.whatsNew,
        paths,
        morePaths: r.pathsMore + Math.max(0, (r.paths?.length ?? 0) - paths.length),
      },
    ];
  });
  return { changes: changes.slice(0, CODE_KINDS_BATCH) };
}

/* The pass ------------------------------------------------------------------------------------------------------- */

export interface CodeKindsOptions {
  /** Tests: whether the owner's turn could run on `provider` now (else the provider's readiness). */
  ready?: (agent: PrincipalRow, provider: ChatProvider, person: PrincipalRow) => Promise<boolean>;
}

/** One pass for one Whombat: readings that ended or took too long are tidied, then the next changes are read. */
export async function codeKindsPass(
  services: Services,
  burrowId: string,
  options: CodeKindsOptions = {},
): Promise<void> {
  const agent = await loadAgentRow(services.db, burrowId);
  if (!agent) return;
  const now = services.clock();
  const [open] = await services.db
    .select({
      reading: sql<number>`count(*) filter (where ${repoChanges.kindDispatchId} is not null)::int`,
      waiting: sql<number>`count(*) filter (where ${repoChanges.kindDispatchId} is null and ${repoChanges.landedAt} >= ${new Date(now.getTime() - READ_BACK_MS).toISOString()}::timestamptz)::int`,
    })
    .from(repoChanges)
    .where(and(eq(repoChanges.burrowId, burrowId), isNull(repoChanges.kind)));
  if (open?.reading) {
    await services.pipeline.commit(tidyCodeKinds, {}, { burrowId, actorId: agent.id });
    return;
  }
  if (!open?.waiting) return;
  const own = agentRuntimeOf(agent.runtime);
  const provider: ChatProvider = own.provider;
  const person = await thePerson(services.db, burrowId);
  const ready = person
    ? options.ready
      ? await options.ready(agent, provider, person)
      : (await providerReadiness(services, agent, provider, person)).ok
    : false;
  const runtime = titleRuntime(
    provider,
    provider === 'local' ? null : providerModels(services, provider),
    own.backgroundModel,
  );
  await services.pipeline.commit(
    startCodeKinds,
    { runtime, personId: person?.id ?? null, ready },
    { burrowId, actorId: agent.id },
  );
}

type Pass = (burrowId: string) => Promise<void>;
const passes = new WeakMap<Services, Pass>();
/** One pass at a time per Whombat; a nudge during one runs another after it. */
const running = new Map<string, { again: boolean }>();

/** Reads the Whombat's next changes now, when this process runs the job (`startCodeKindsJob`). */
export async function nudgeCodeKinds(services: Services, burrowId: string): Promise<void> {
  const pass = passes.get(services);
  if (!pass) return;
  const busy = running.get(burrowId);
  if (busy) {
    busy.again = true;
    return;
  }
  const state = { again: true };
  running.set(burrowId, state);
  try {
    while (state.again) {
      state.again = false;
      await pass(burrowId).catch((err) =>
        services.log.warn({ err: String(err).slice(0, 200), burrowId }, 'code kinds: the pass failed'),
      );
    }
  } finally {
    running.delete(burrowId);
  }
}

const jobs = new WeakMap<Services, () => void>();

/** Starts the job on the housekeeping tick, while this process writes; returns the way to stop it. */
export function startCodeKindsJob(services: Services, options: CodeKindsOptions = {}): () => void {
  const started = jobs.get(services);
  if (started) return started;
  passes.set(services, (burrowId) => codeKindsPass(services, burrowId, options));
  const tick = async () => {
    if (services.schemaAccess !== 'read-write' || services.maintenance.held) return;
    const since = new Date(services.clock().getTime() - READ_BACK_MS);
    const busy = await services.db
      .selectDistinct({ burrowId: repoChanges.burrowId })
      .from(repoChanges)
      .where(and(isNull(repoChanges.kind), gte(repoChanges.landedAt, since)));
    for (const { burrowId } of busy) await nudgeCodeKinds(services, burrowId);
  };
  const stopTick = services.housekeeping.add('code-projects.kinds', CODE_KINDS_TICK_MS, () =>
    tick().catch((err) =>
      services.log.warn({ err: String(err).slice(0, 200) }, 'code kinds: the tick failed'),
    ),
  );
  const stop = () => {
    stopTick();
    passes.delete(services);
    jobs.delete(services);
  };
  jobs.set(services, stop);
  return stop;
}
