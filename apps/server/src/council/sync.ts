/**
 * Synchronizes T3 Code's own council from T3 Code (docs/decisions/council.md): T3 Code's council skill is the single
 * source of truth for who sits on the council. Whombat reads it directly from `orchestrator_capabilities` when a T3
 * Code version exposes it, and otherwise asks T3 Code through one reused, read-only scratch thread on a fast model
 * (`approval-required`, `freshContext: true`, settled immediately after each read). The result is cached per
 * connection and refreshed on startup, hourly by housekeeping, on stale settings reads, and at most once per council
 * when a T3 Code council observes a reviewer outside the cache.
 */
import {
  COUNCIL_MEMBERS_MAX,
  COUNCIL_PROVIDERS_MIN,
  COUNCIL_ROUNDS_MOST,
  type CouncilSeatSetup,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { readLastAnswer } from '../t3code/answer';
import { needsOf, stateArgs, threadStateOf, waitOf } from '../t3code/threads';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { list, rec, str } from '../things/words';
import { isEffortOption, modelLabel, providersOf, type T3Provider } from './members';

/** The scratch thread title Whombat uses to read T3 Code's council skill. */
export const COUNCIL_SYNC_TITLE = 'Whombat - Read council skill';

const MIN = 60_000;
/** How often the server's housekeeping re-reads T3 Code's council skill in the background. */
export const T3_COUNCIL_SYNC_EVERY_MS = 60 * MIN;
/** How old a cached sync may be before a settings read triggers a background refresh. */
export const T3_COUNCIL_READ_STALE_MS = 5 * MIN;
/** Backoff after a failed sync attempt before another automatic attempt starts. */
export const T3_COUNCIL_FAIL_RETRY_MS = 5 * MIN;

/** Tunable timings so tests run fast without real sleeps. */
export const councilSyncTiming = {
  /** How long one `t3_thread_wait` call is held open. */
  holdMs: 25_000,
  /** Maximum total time a sync thread may run before being interrupted. */
  maxMs: 90_000,
  /** How long a settings read waits for an in-flight refresh before returning the cached value. */
  readWaitMs: 1_500,
  /** Age after which a settings read starts a background refresh. */
  readStaleMs: T3_COUNCIL_READ_STALE_MS,
  /** Minimum wait before retrying after a failed sync. */
  failRetryMs: T3_COUNCIL_FAIL_RETRY_MS,
};

/** Maximum characters read from the sync thread's JSON answer. */
const SYNC_ANSWER_MAX = 8_000;
/** Maximum council ids remembered for once-per-council invalidation. */
const INVALIDATED_MAX = 200;

/** Structured output schema passed to T3 Code so modern T3 Code versions return typed JSON directly. */
export const COUNCIL_SYNC_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    seats: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          provider: { type: 'string' },
          model: { type: 'string' },
          effort: { type: ['string', 'null'] },
        },
        required: ['provider', 'model', 'effort'],
      },
    },
    rounds: { type: ['integer', 'null'] },
    target: { type: ['number', 'null'] },
  },
  required: ['seats', 'rounds', 'target'],
} as const;

/** What Whombat learned from T3 Code's council skill. */
export interface SyncedT3Council {
  /** The default reviewers named by T3 Code's council skill, in order (empty when no skill is installed). */
  seats: CouncilSeatSetup[];
  /** Default maximum rounds from the skill, or null when unset. */
  rounds: number | null;
  /** Minimum score out of 10 from the skill, or null when there is no minimum score. */
  target: number | null;
  /** Wall-clock timestamp (ms) when Whombat read this from T3 Code (0 when marked due for refresh). */
  syncedAt: number;
}

/** What the read-only scratch thread is asked to do: read the council skill and return JSON only. */
export const COUNCIL_SYNC_BRIEF = [
  'Read your `council` skill (`SKILL.md` from your available skills, or `~/.agents/skills/council/SKILL.md`, `~/.claude/skills/council/SKILL.md`, or `~/.codex/skills/council/SKILL.md` if present).',
  'Use your file-reading tool or skill loader; do not run shell commands.',
  'Change nothing: do not edit, create, or delete files, and do not delegate or start a council.',
  'Then answer with ONLY a JSON object, nothing before or after it, like this:',
  '{"seats":[{"provider":"claudeAgent","model":"claude-opus-5-5","effort":"xhigh"},{"provider":"antigravity","model":"gemini-4-neon","effort":"xhigh"}],"rounds":4,"target":null}',
  'Rules:',
  '- Read the actual council skill file; never guess from memory.',
  '- `seats`: the default council reviewers in the skill’s order. Each seat has `provider` (the exact `providerInstanceId`), `model` (the exact model id), and `effort` (the reasoning effort value from `effort`, `reasoningEffort`, or `thought_level`, or `null` if none).',
  '- `rounds`: the default maximum number of rounds as an integer, or `null` if the skill sets none.',
  '- `target`: the minimum score out of 10 as a number, or `null` if there is no minimum score.',
  '- If no council skill is installed, answer {"seats":[],"rounds":null,"target":null}.',
].join('\n');

/** Fastest, cheapest models first for reading a single skill file. */
const SYNC_MODELS: readonly RegExp[] = [/haiku/i, /(^|[-_\s])(mini|flash|lite)([-_\s]|$)/i, /sonnet/i];
/** Lowest thinking effort accepted by the model. */
const SYNC_EFFORTS = ['low', 'minimal'];

type SyncModelSeat = { instanceId: string; model: string; options: { id: string; value: string }[] };

function seatAtLow(p: T3Provider, m: T3Provider['models'][number]): SyncModelSeat {
  const effort = m.options.find((o) => isEffortOption(o.id));
  const value = effort ? SYNC_EFFORTS.find((v) => effort.values.includes(v)) : undefined;
  return {
    instanceId: p.instanceId,
    model: m.id,
    options: effort && value ? [{ id: effort.id, value }] : [],
  };
}

/**
 * Picks a fast, inexpensive model at low effort for reading T3 Code's council skill; prefers Claude's own provider
 * instance first when available. Returns null to let T3 Code pick its default.
 */
export function syncSeat(providers: readonly T3Provider[]): SyncModelSeat | null {
  const ordered = [...providers].sort(
    (a, b) => Number(b.instanceId === 'claudeAgent') - Number(a.instanceId === 'claudeAgent'),
  );
  for (const pattern of SYNC_MODELS)
    for (const p of ordered) {
      const m = p.models.find((x) => pattern.test(x.id) || pattern.test(x.label ?? ''));
      if (m) return seatAtLow(p, m);
    }
  for (const p of ordered) {
    const m = p.models.find((x) =>
      x.options.some((o) => isEffortOption(o.id) && SYNC_EFFORTS.some((v) => o.values.includes(v))),
    );
    if (m) return seatAtLow(p, m);
  }
  return null;
}

/** Extracts an effort string from either an options object (`{ thought_level: 'xhigh' }`) or option array. */
function effortFromOptions(raw: unknown): string | null {
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const o = rec(entry);
      const id = str(o.id);
      const val = str(o.value);
      if (id && val && isEffortOption(id)) return val;
    }
    return null;
  }
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (isEffortOption(k)) {
        const val = str(v);
        if (val) return val;
      }
    }
  }
  return null;
}

/** Parses and validates a council descriptor object against T3 Code's current providers. */
export function parseCouncilObject(
  raw: Record<string, unknown>,
  providers: readonly T3Provider[],
  nowMs: number,
): SyncedT3Council | null {
  const rawSeats = Array.isArray(raw.seats) ? raw.seats : Array.isArray(raw.members) ? raw.members : null;
  if (!rawSeats) return null;

  const roundsRaw =
    typeof raw.rounds === 'number' && Number.isFinite(raw.rounds) ? Math.trunc(raw.rounds) : null;
  const rounds = roundsRaw !== null && roundsRaw >= 1 && roundsRaw <= COUNCIL_ROUNDS_MOST ? roundsRaw : null;

  const targetRaw = typeof raw.target === 'number' && Number.isFinite(raw.target) ? raw.target : null;
  const target =
    targetRaw !== null && targetRaw >= 0 && targetRaw <= 10 ? Math.round(targetRaw * 2) / 2 : null;

  if (rawSeats.length === 0) return { seats: [], rounds, target, syncedAt: nowMs };

  const seats: CouncilSeatSetup[] = [];
  const seen = new Set<string>();
  for (const entry of rawSeats) {
    if (seats.length >= COUNCIL_MEMBERS_MAX) break;
    const item = rec(entry);
    const targetObj = rec(item.target);
    const providerRaw =
      str(item.provider) ??
      str(item.providerInstanceId) ??
      str(targetObj.providerInstanceId) ??
      str(targetObj.provider);
    const modelRaw = str(item.model) ?? str(targetObj.model);
    if (!providerRaw || !modelRaw) continue;
    const effortRaw =
      str(item.effort) ?? effortFromOptions(item.options) ?? effortFromOptions(targetObj.options);

    const p =
      providers.find((x) => x.instanceId === providerRaw) ??
      providers.find((x) => x.instanceId.toLowerCase() === providerRaw.toLowerCase());
    const m =
      p?.models.find((x) => x.id === modelRaw) ??
      p?.models.find((x) => x.id.toLowerCase() === modelRaw.toLowerCase());

    const provider = (p?.instanceId ?? providerRaw).slice(0, 40);
    const model = (m?.id ?? modelRaw).slice(0, 80);
    const key = `${provider}\n${model}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let effort: string | null = null;
    if (m) {
      const opt = m.options.find((o) => isEffortOption(o.id));
      if (effortRaw && opt?.values.includes(effortRaw)) effort = effortRaw;
    } else if (effortRaw) {
      effort = effortRaw.slice(0, 20);
    }

    seats.push({
      provider,
      model,
      effort,
      ...(p ? { providerName: p.name } : {}),
      ...(m ? { modelLabel: modelLabel(m) } : {}),
    });
  }

  if (seats.length < 2 || new Set(seats.map((s) => s.provider)).size < COUNCIL_PROVIDERS_MIN) return null;
  return { seats, rounds, target, syncedAt: nowMs };
}

/** Reads a council directly from `orchestrator_capabilities` when a T3 Code version exposes it. */
export function councilFromCapabilities(
  body: unknown,
  providers: readonly T3Provider[],
  nowMs: number,
): SyncedT3Council | null {
  const council = rec(body).council;
  if (!council || typeof council !== 'object') return null;
  return parseCouncilObject(rec(council), providers, nowMs);
}

/** Parses the JSON answer from the read-only council skill scratch thread; null when unreadable or invalid. */
export function syncedCouncilOf(
  answer: string | null,
  providers: readonly T3Provider[],
  nowMs: number,
): SyncedT3Council | null {
  if (!answer) return null;
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let body: unknown;
  try {
    body = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
  return parseCouncilObject(rec(body), providers, nowMs);
}

/** Merges additional models found via `orchestrator_capabilities({ search })` into a provider list. */
function mergeProviders(base: readonly T3Provider[], extra: readonly T3Provider[]): T3Provider[] {
  const out = base.map((p) => ({ ...p, models: [...p.models] }));
  for (const ep of extra) {
    const existing = out.find((p) => p.instanceId === ep.instanceId);
    if (!existing) {
      out.push({ ...ep, models: [...ep.models] });
      continue;
    }
    for (const m of ep.models) {
      if (!existing.models.some((x) => x.id === m.id)) existing.models.push(m);
    }
  }
  return out;
}

/** Looks up any skill models omitted from T3 Code's short capability list so settings and launches agree. */
async function enrichMissingModels(
  services: Services,
  connection: CatalogConnectionRow,
  raw: Record<string, unknown>,
  providers: readonly T3Provider[],
  nowMs: number,
): Promise<SyncedT3Council | null> {
  const first = parseCouncilObject(raw, providers, nowMs);
  if (!first || first.seats.length === 0) return first;
  const missing = first.seats.filter((s) => {
    const p = providers.find((x) => x.instanceId === s.provider);
    return !!p && !p.models.some((m) => m.id === s.model);
  });
  if (!missing.length) return first;
  let enriched = [...providers];
  for (const seat of missing.slice(0, COUNCIL_MEMBERS_MAX)) {
    try {
      const found = await callT3(services, connection, 'orchestrator_capabilities', { search: seat.model });
      enriched = mergeProviders(enriched, providersOf(found));
    } catch {
      // Older T3 Code or transient error: keep the base provider list.
    }
  }
  return parseCouncilObject(raw, enriched, nowMs);
}

/* Per-Services cache --------------------------------------------------------------------------------------------- */

interface SyncEntry {
  version: string;
  synced: SyncedT3Council | null;
  failedAt: number | null;
  /** Reused scratch thread so periodic syncs never accumulate threads in T3 Code. */
  threadId: string | null;
  /** Model key the reused thread was created with (`provider:model`). */
  threadSeatKey: string;
  /** Latest run id seen on `threadId`, so a reused send never reads an older run's answer. */
  lastRunId: string | null;
  /** In-flight sync promise, deduplicating concurrent callers. */
  running: Promise<SyncedT3Council | null> | null;
}

const syncCaches = new WeakMap<Services, Map<string, SyncEntry>>();
const invalidatedCouncils = new WeakMap<Services, Set<string>>();

const versionOf = (row: Pick<CatalogConnectionRow, 'credentialVersion' | 'updatedAt'>) =>
  `${row.credentialVersion}:${row.updatedAt.getTime()}`;

function entryOf(
  services: Services,
  connection: Pick<CatalogConnectionRow, 'id' | 'credentialVersion' | 'updatedAt'>,
): SyncEntry {
  let cache = syncCaches.get(services);
  if (!cache) {
    cache = new Map();
    syncCaches.set(services, cache);
  }
  const version = versionOf(connection);
  let entry = cache.get(connection.id);
  if (entry?.version !== version) {
    entry = {
      version,
      synced: null,
      failedAt: null,
      threadId: null,
      threadSeatKey: '',
      lastRunId: null,
      running: null,
    };
    cache.set(connection.id, entry);
  }
  return entry;
}

/** Returns the cached synced T3 Code council for this connection, or null if none was synced yet. */
export function cachedT3Council(
  services: Services,
  connection: Pick<CatalogConnectionRow, 'id' | 'credentialVersion' | 'updatedAt'>,
): SyncedT3Council | null {
  const entry = syncCaches.get(services)?.get(connection.id);
  if (!entry || entry.version !== versionOf(connection)) return null;
  return entry.synced;
}

/**
 * Marks the cached council due for refresh at most once per council id, keeping the cached seats available while the
 * refresh runs and preserving failure backoff.
 */
export function invalidateT3CouncilOnce(services: Services, connectionId: string, councilId: string): void {
  let seen = invalidatedCouncils.get(services);
  if (!seen) {
    seen = new Set();
    invalidatedCouncils.set(services, seen);
  }
  if (seen.has(councilId)) return;
  if (seen.size >= INVALIDATED_MAX) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.add(councilId);
  const entry = syncCaches.get(services)?.get(connectionId);
  if (entry?.synced) entry.synced = { ...entry.synced, syncedAt: 0 };
}

/** Clears cached sync state for one connection or all connections (for tests and reconnects). */
export function forgetT3CouncilSync(services: Services, connectionId?: string): void {
  const cache = syncCaches.get(services);
  if (cache) {
    if (connectionId) cache.delete(connectionId);
    else cache.clear();
  }
  if (!connectionId) invalidatedCouncils.delete(services);
}

/* Talking to T3 Code --------------------------------------------------------------------------------------------- */

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Finds a previously created council-sync scratch thread in T3 Code so restarts reuse it instead of piling up folders. */
async function findExistingSyncThread(
  services: Services,
  connection: CatalogConnectionRow,
  seat: SyncModelSeat | null,
): Promise<{ threadId: string; seatKey: string } | null> {
  try {
    const body = await callT3(services, connection, 't3_thread_list', {
      allProjects: true,
      titleContains: COUNCIL_SYNC_TITLE,
      limit: 5,
    });
    const candidates = list(rec(body).threads)
      .map(rec)
      .filter((t) => str(t.title) === COUNCIL_SYNC_TITLE && !str(t.parentThreadId));
    const match =
      (seat
        ? candidates.find((t) => str(t.providerInstanceId) === seat.instanceId && str(t.model) === seat.model)
        : null) ?? candidates[0];
    const threadId = match ? str(match.threadId) : null;
    if (!threadId || !match) return null;
    const provider = str(match.providerInstanceId);
    const model = str(match.model);
    return { threadId, seatKey: provider && model ? `${provider}:${model}` : '' };
  } catch {
    return null;
  }
}

interface SyncWaitResult {
  items: number;
  runId: string | null;
  output: Record<string, unknown> | null;
}

/**
 * Waits for the newly started sync run to complete. Requires the finished run to match `runId` (or differ from
 * `beforeRunId` when T3 Code didn't return a run id) so an earlier run's answer is never mistaken for a fresh one.
 */
async function waitForSyncEnd(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  {
    runId,
    beforeRunId,
    untilOutput,
    signal,
  }: { runId: string | null; beforeRunId: string | null; untilOutput: boolean; signal?: AbortSignal },
): Promise<SyncWaitResult | null> {
  const deadline = performance.now() + councilSyncTiming.maxMs;
  while (performance.now() < deadline && !signal?.aborted) {
    const asked = performance.now();
    const timeoutMs = Math.max(1, Math.min(councilSyncTiming.holdMs, deadline - asked));
    const waitBody = await callT3(services, connection, 't3_thread_wait', {
      threadId,
      timeoutMs,
      ...(runId ? { runId } : {}),
      ...(untilOutput ? { untilOutput: true } : {}),
    });
    const waited = waitOf(waitBody);
    const waitRec = rec(waitBody);
    const structuredOutput =
      waitRec.output && typeof waitRec.output === 'object' ? rec(waitRec.output) : null;
    if (signal?.aborted) return null;
    const state = threadStateOf(await callT3(services, connection, 't3_thread_read', stateArgs(threadId, 0)));
    if (!state) return null;
    const needs = needsOf(state);
    if (needs.kind === 'ended') {
      const finishedRun = needs.runId;
      const isNewRun = runId
        ? finishedRun === runId || (!finishedRun && beforeRunId === null)
        : beforeRunId === null || (finishedRun !== null && finishedRun !== beforeRunId);
      if (isNewRun) {
        if (state.status !== 'completed' && state.status !== 'idle') return null;
        return { items: state.items, runId: finishedRun, output: structuredOutput };
      }
    }
    if (needs.kind === 'pending') return null;
    if (waited.timedOut && performance.now() - asked < councilSyncTiming.holdMs / 2)
      await pause(Math.min(2_000, councilSyncTiming.holdMs), signal);
  }
  return null;
}

/** Sends or launches with `outputSchema`, retrying once without it if an older T3 Code refuses that field. */
async function callWithOptionalSchema(
  services: Services,
  connection: CatalogConnectionRow,
  tool: 't3_thread_launch' | 't3_thread_send',
  args: Record<string, unknown>,
): Promise<{ body: unknown; usedSchema: boolean }> {
  try {
    const body = await callT3(
      services,
      connection,
      tool,
      { ...args, outputSchema: COUNCIL_SYNC_OUTPUT_SCHEMA },
      'things.action',
    );
    return { body, usedSchema: true };
  } catch (err) {
    if (!(err instanceof T3Failure) || err.code !== 'invalid_request') throw err;
    const body = await callT3(services, connection, tool, args, 'things.action');
    return { body, usedSchema: false };
  }
}

/** Runs one read-only council skill check in T3 Code, reusing the prior scratch thread across ticks and restarts. */
async function readSkillFromT3(
  services: Services,
  connection: CatalogConnectionRow,
  providers: readonly T3Provider[],
  entry: SyncEntry,
  signal?: AbortSignal,
): Promise<SyncedT3Council | null> {
  const seat = syncSeat(providers);
  const seatKey = seat ? `${seat.instanceId}:${seat.model}` : '';
  let threadId: string | null = null;
  let runId: string | null = null;
  let beforeRunId: string | null = null;
  let usedSchema = false;

  if (!entry.threadId) {
    const existing = await findExistingSyncThread(services, connection, seat);
    if (existing) {
      entry.threadId = existing.threadId;
      entry.threadSeatKey = existing.seatKey;
      entry.lastRunId = null;
    }
  }

  // If the reused thread is on a different model than our current fast seat, try reconfiguring or archive and replace.
  if (entry.threadId && seatKey && entry.threadSeatKey && entry.threadSeatKey !== seatKey) {
    const oldId = entry.threadId;
    entry.threadId = null;
    entry.threadSeatKey = '';
    entry.lastRunId = null;
    await callT3(
      services,
      connection,
      't3_thread_organize',
      { threadId: oldId, action: 'archive' },
      'things.action',
    ).catch(() => {});
  }

  if (entry.threadId) {
    const reuseId = entry.threadId;
    beforeRunId = entry.lastRunId;
    if (!beforeRunId) {
      const prev = await callT3(services, connection, 't3_thread_read', stateArgs(reuseId, 0)).catch(
        () => null,
      );
      beforeRunId = prev ? (threadStateOf(prev)?.latestRunId ?? null) : null;
    }
    try {
      const sent = await callWithOptionalSchema(services, connection, 't3_thread_send', {
        threadId: reuseId,
        message: COUNCIL_SYNC_BRIEF,
        mode: 'auto',
        freshContext: true,
      });
      threadId = reuseId;
      const sentRec = rec(sent.body);
      runId = str(sentRec.runId) ?? str(sentRec.queuedRunId);
      usedSchema = sent.usedSchema;
    } catch (err) {
      if (!(err instanceof T3Failure)) throw err;
      // Previous thread was deleted or refused restart: archive if still present and launch a fresh one.
      entry.threadId = null;
      entry.threadSeatKey = '';
      entry.lastRunId = null;
      beforeRunId = null;
      await callT3(
        services,
        connection,
        't3_thread_organize',
        { threadId: reuseId, action: 'archive' },
        'things.action',
      ).catch(() => {});
    }
  }

  if (!threadId) {
    const launched = await callWithOptionalSchema(services, connection, 't3_thread_launch', {
      scratch: true,
      title: COUNCIL_SYNC_TITLE,
      message: COUNCIL_SYNC_BRIEF,
      // Narrowest mode that permits reading the skill while blocking edits or shell commands as pending approvals.
      runtimeMode: 'approval-required',
      ...(seat ? { modelSelection: seat } : {}),
    });
    const launchedRec = rec(launched.body);
    threadId = str(launchedRec.threadId);
    runId = str(launchedRec.runId);
    usedSchema = launched.usedSchema;
    if (!threadId) return null;
    entry.threadId = threadId;
    entry.threadSeatKey = seatKey;
    entry.lastRunId = null;
  }

  const settle = (tool: string, args: Record<string, unknown>) =>
    callT3(services, connection, tool, { threadId, ...args }, 'things.action').catch((err: unknown) => {
      if (!(err instanceof T3Failure)) throw err;
    });

  try {
    const waited = await waitForSyncEnd(services, connection, threadId, {
      runId,
      beforeRunId,
      untilOutput: usedSchema,
      signal,
    });
    if (!waited) {
      await settle('t3_thread_interrupt', { reason: 'Reading the council skill took too long.' });
      return null;
    }
    entry.lastRunId = waited.runId ?? runId;
    const nowMs = services.clock().getTime();
    if (waited.output) {
      const fromOutput = await enrichMissingModels(services, connection, waited.output, providers, nowMs);
      if (fromOutput) return fromOutput;
    }
    const answer = await readLastAnswer(services, connection, threadId, waited.items, SYNC_ANSWER_MAX);
    if (!answer) return null;
    const start = answer.indexOf('{');
    const end = answer.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let body: unknown;
    try {
      body = JSON.parse(answer.slice(start, end + 1));
    } catch {
      return null;
    }
    return enrichMissingModels(services, connection, rec(body), providers, nowMs);
  } finally {
    await settle('t3_thread_organize', { action: 'settle' });
  }
}

/** Starts or joins an in-flight sync for one connection, updating the cache when it finishes. */
function startSync(
  services: Services,
  connection: CatalogConnectionRow,
  providers: readonly T3Provider[],
  entry: SyncEntry,
  signal?: AbortSignal,
): Promise<SyncedT3Council | null> {
  if (entry.running) return entry.running;
  const run = readSkillFromT3(services, connection, providers, entry, signal)
    .then((parsed) => {
      if (parsed) {
        entry.synced = parsed;
        entry.failedAt = null;
      } else {
        entry.failedAt = services.clock().getTime();
      }
      return entry.synced;
    })
    .catch((err: unknown) => {
      entry.failedAt = services.clock().getTime();
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err), connectionId: connection.id },
        'council: reading T3 Code’s council skill failed',
      );
      return entry.synced;
    })
    .finally(() => {
      if (entry.running === run) entry.running = null;
    });
  entry.running = run;
  return run;
}

/** Forces a sync right now (deduplicated with any in-flight sync) and waits for it to finish. */
export async function syncT3CouncilNow(
  services: Services,
  connection: CatalogConnectionRow,
  providers: readonly T3Provider[],
  { capabilitiesBody, signal }: { capabilitiesBody?: unknown; signal?: AbortSignal } = {},
): Promise<SyncedT3Council | null> {
  const entry = entryOf(services, connection);
  const direct = councilFromCapabilities(capabilitiesBody, providers, services.clock().getTime());
  if (direct) {
    entry.synced = direct;
    entry.failedAt = null;
    return direct;
  }
  return startSync(services, connection, providers, entry, signal);
}

/**
 * Ensures T3 Code's council is fresh for a settings read: uses `orchestrator_capabilities.council` when present,
 * returns the cache immediately while fresh, and otherwise starts a background refresh (waiting briefly so fast
 * responses return immediately without holding up the page).
 */
export async function syncT3CouncilIfStale(
  services: Services,
  connection: CatalogConnectionRow,
  providers: readonly T3Provider[],
  {
    capabilitiesBody,
    waitMs = councilSyncTiming.readWaitMs,
  }: { capabilitiesBody?: unknown; waitMs?: number } = {},
): Promise<SyncedT3Council | null> {
  const now = services.clock().getTime();
  const entry = entryOf(services, connection);
  const direct = councilFromCapabilities(capabilitiesBody, providers, now);
  if (direct) {
    entry.synced = direct;
    entry.failedAt = null;
    return direct;
  }
  if (entry.synced && now - entry.synced.syncedAt < councilSyncTiming.readStaleMs) return entry.synced;
  if (!entry.running && entry.failedAt !== null && now - entry.failedAt < councilSyncTiming.failRetryMs)
    return entry.synced;

  let run = entry.running;
  if (!run) {
    run = startSync(services, connection, providers, entry);
    services.background.run('t3 code council sync', () => run as Promise<unknown>);
  }
  if (waitMs <= 0) return entry.synced;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), waitMs);
    timer.unref?.();
  });
  try {
    await Promise.race([run, timedOut]);
    return entry.synced;
  } finally {
    clearTimeout(timer);
  }
}

/** Background housekeeping pass: refreshes T3 Code's council skill for every active Manage connection. */
export async function syncAllT3Councils(services: Services, signal?: AbortSignal): Promise<void> {
  const connections = await services.db
    .select()
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
        eq(catalogConnections.access, 'manage'),
      ),
    );
  for (const row of connections) {
    if (signal?.aborted) break;
    const connection = row as CatalogConnectionRow;
    try {
      const body = await callT3(services, connection, 'orchestrator_capabilities', {});
      const providers = providersOf(body);
      if (!providers.length) continue;
      await syncT3CouncilNow(services, connection, providers, { capabilitiesBody: body, signal });
    } catch (err) {
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err), connectionId: connection.id },
        'council: scheduled T3 Code council sync failed',
      );
    }
  }
}
