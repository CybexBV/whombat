/**
 * The main parts of a project's repository for `/code` (docs/decisions/prompts.md): once the person picks a project, T3
 * Code takes a quick look at its checkout on a fast model and answers with the parts a developer would name (a name, one
 * line, its folders). Whombat keeps that list per project, so the next `/code` there shows it at once, and looks again
 * when it is a week old or the person asks. The look runs in a thread of its own that changes nothing, outside any
 * transaction; it is settled once its answer is read, so T3 Code's list stays clean.
 */
import {
  LookAtPartsBody,
  PROMPT_PART_ABOUT_MAX,
  PROMPT_PART_NAME_MAX,
  PROMPT_PART_PATH_MAX,
  PROMPT_PART_PATHS_MAX,
  PROMPT_PARTS_MAX,
  PromptPart,
  type PromptPartsResponse,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { settleThread } from '../code-projects/settle';
import { defineCommand } from '../commit/types';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { type PromptPartsRow, promptParts } from '../db/schema/index';
import { forbidden } from '../lib/errors';
import type { Services } from '../services';
import { readLastAnswer } from '../t3code/answer';
import { t3Providers } from '../t3code/capabilities';
import { isEffortOption, type T3Provider } from '../t3code/providers';
import { needsOf, stateArgs, threadStateOf, waitOf } from '../t3code/threads';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { clip, list, rec, str } from '../things/words';

const DAY = 86_400_000;
/** A look still under way after this is over: the server restarted meanwhile, or T3 Code lost it. */
export const LOOK_MAX_MS = 5 * 60_000;
/** A list older than this is looked at again when the person picks the project (it still shows meanwhile). */
export const PARTS_FRESH_MS = 7 * DAY;
/** A look that found nothing is tried again by itself only after this; “Look again” tries at once. */
export const FAILED_WAIT_MS = 10 * 60_000;
/** How long one wait for the look's end is held open in T3 Code. */
const HOLD_MS = 25_000;
/** The look's answer is short JSON; this is room enough for twelve parts. */
const ANSWER_MAX = 12_000;

function personOnly(kind: string) {
  if (kind !== 'person') throw forbidden('Only you choose what a prompt works on.');
}

/** Whether a look started at `since` still counts as under way at `now`. */
const stillLooking = (since: Date | null, now: Date) =>
  !!since && now.getTime() - since.getTime() < LOOK_MAX_MS;

/** What `/code` is told about a project's parts. */
export function partsView(
  row: PromptPartsRow | null,
  now: Date,
  t3: PromptPartsResponse['t3'] = 'ready',
): PromptPartsResponse {
  const looking = stillLooking(row?.lookingSince ?? null, now);
  // A look that never came back counts as one that found nothing.
  const lost = !!row?.lookingSince && !looking;
  return {
    parts: row?.parts?.length ? row.parts : null,
    lookedAt: row?.lookedAt?.toISOString() ?? null,
    looking,
    failed: !looking && (lost || !!row?.failedAt),
    t3,
  };
}

export async function partsRow(
  db: Db | Tx,
  burrowId: string,
  projectId: string,
): Promise<PromptPartsRow | null> {
  const [row] = await db
    .select()
    .from(promptParts)
    .where(and(eq(promptParts.burrowId, burrowId), eq(promptParts.projectId, projectId)));
  return row ?? null;
}

/**
 * Claims a look at a project's parts: one starts when none is under way and the list is missing or old, the last look
 * found nothing a while ago, or the person asked again. `since` is the claimed look's start (null: none to start).
 */
export const claimPartsLook = defineCommand({
  name: 'prompts.lookAtParts',
  schema: LookAtPartsBody,
  async apply(tx, ctx, input): Promise<{ since: string | null; view: PromptPartsResponse }> {
    personOnly(ctx.actor.kind);
    const [row] = await tx
      .select()
      .from(promptParts)
      .where(and(eq(promptParts.burrowId, ctx.burrow.id), eq(promptParts.projectId, input.projectId)))
      .for('update');
    const now = ctx.now;
    const age = (at: Date | null | undefined) =>
      at ? now.getTime() - at.getTime() : Number.POSITIVE_INFINITY;
    const fresh = !!row?.parts?.length && age(row.lookedAt) < PARTS_FRESH_MS;
    // A lost look failed when it ran out of time.
    const failedAt =
      row?.failedAt ?? (row?.lookingSince ? new Date(row.lookingSince.getTime() + LOOK_MAX_MS) : null);
    const failedLately = age(failedAt) < FAILED_WAIT_MS;
    if (stillLooking(row?.lookingSince ?? null, now) || (!input.again && (fresh || failedLately)))
      return { since: null, view: partsView(row ?? null, now) };
    const [claimed] = await tx
      .insert(promptParts)
      .values({ burrowId: ctx.burrow.id, projectId: input.projectId, lookingSince: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [promptParts.burrowId, promptParts.projectId],
        set: { lookingSince: now, updatedAt: now },
      })
      .returning();
    return { since: ctx.at, view: partsView(claimed ?? null, now) };
  },
});

/** Records what the look claimed at `since` found: its list, or that it found none (a list from before stays). */
export const partsLooked = defineCommand({
  name: 'prompts.partsLooked',
  schema: z.object({
    projectId: z.string().min(1).max(200),
    since: z.iso.datetime({ offset: true }),
    parts: z.array(PromptPart).min(1).max(PROMPT_PARTS_MAX).nullable(),
  }),
  async apply(tx, ctx, input): Promise<void> {
    personOnly(ctx.actor.kind);
    const found = input.parts
      ? { parts: input.parts, lookedAt: ctx.now, failedAt: null }
      : { failedAt: ctx.now };
    // Only the look that claimed the row ends it: a newer one may have taken over from one presumed lost.
    await tx
      .update(promptParts)
      .set({ ...found, lookingSince: null, updatedAt: ctx.now })
      .where(
        and(
          eq(promptParts.burrowId, ctx.burrow.id),
          eq(promptParts.projectId, input.projectId),
          eq(promptParts.lookingSince, new Date(input.since)),
        ),
      );
  },
});

export const PARTS_COMMANDS = [claimPartsLook, partsLooked];

/** What the look's thread is told: read, change nothing, answer with JSON only. */
export const LOOK_BRIEF = [
  'Look at this repository and list its main parts, for a person who picks which parts a coding task is about.',
  'Change nothing: don’t edit, create or delete files, don’t install, build or test, and don’t commit. Reading files and listing folders is all this needs.',
  'Read the README, any architecture or contributing docs, the workspace and package files (package.json, pnpm-workspace.yaml, Cargo.toml, go.mod, go.work, pyproject.toml and the like) and the top two levels of folders.',
  'Then answer with only a JSON object, nothing before or after it, like this:',
  '{"parts":[{"name":"Server","about":"The API and the background jobs.","paths":["apps/server"]}]}',
  'Rules:',
  `- 3 to ${PROMPT_PARTS_MAX} parts: the ones a developer would name when saying where a bug is. A small repository may have 2, a big one more.`,
  `- name: the two or three words people know the part by, at most ${PROMPT_PART_NAME_MAX} characters.`,
  `- about: one short, plain sentence on what it does, at most 120 characters.`,
  `- paths: the folders (or files) it lives in, relative to the repository's root, at most ${PROMPT_PART_PATHS_MAX}, no wildcards.`,
  '- Leave out what nobody works on: dependencies, build output, vendored or generated code.',
  '- Put the parts where most of the work happens first.',
].join('\n');

/** A folder or file as the answer names it, relative to the root; null when it isn't one (absolute, `..`, a pattern). */
function pathOf(v: unknown): string | null {
  const raw = str(v)
    ?.replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/+$/, '');
  if (!raw || raw.length > PROMPT_PART_PATH_MAX) return null;
  if (raw.startsWith('/') || /^[a-z]:/i.test(raw) || /[*?[\]{}]/.test(raw)) return null;
  if (raw.split('/').some((s) => s === '..' || s === '')) return null;
  return raw;
}

/** The parts in a look's answer, cleaned and cut to the limits; null when it holds none. */
export function partsOf(answer: string | null): PromptPart[] | null {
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
  const names = new Set<string>();
  const parts = list(rec(body).parts)
    .map(rec)
    .flatMap((p): PromptPart[] => {
      const name = str(p.name) ? clip(str(p.name) as string, PROMPT_PART_NAME_MAX) : null;
      if (!name || names.has(name.toLowerCase())) return [];
      names.add(name.toLowerCase());
      const paths = [...new Set(list(p.paths).flatMap((v) => pathOf(v) ?? []))].slice(
        0,
        PROMPT_PART_PATHS_MAX,
      );
      return [{ name, about: clip(str(p.about) ?? '', PROMPT_PART_ABOUT_MAX), paths }];
    })
    .slice(0, PROMPT_PARTS_MAX);
  return parts.length ? parts : null;
}

/** Fast models for a look, best first: it reads a few files and names folders, which a fast model does well. */
const QUICK_MODELS: readonly RegExp[] = [/sonnet/i, /haiku/i, /(^|[-_\s])(mini|flash|lite)([-_\s]|$)/i];
/** The least thinking a look asks for, of what the model takes. */
const QUICK_EFFORTS = ['low', 'minimal'];

type Seat = { instanceId: string; model: string; options: { id: string; value: string }[] };

/** A model as a look runs it: at the least thinking it takes, never on a paid fast tier. */
function seatOf(p: T3Provider, m: T3Provider['models'][number]): Seat {
  const effort = m.options.find((o) => isEffortOption(o.id));
  const value = effort ? QUICK_EFFORTS.find((v) => effort.values.includes(v)) : undefined;
  return {
    instanceId: p.instanceId,
    model: m.id,
    options: effort && value ? [{ id: effort.id, value }] : [],
  };
}

/**
 * The model a look runs on, as `t3_thread_launch` takes it: a fast family's (Claude's own provider first, since
 * others list Claude's models too), else any model that thinks little when asked; null: T3 Code's default.
 */
export function quickSeat(providers: readonly T3Provider[]): Seat | null {
  const ordered = [...providers].sort(
    (a, b) => Number(b.instanceId === 'claudeAgent') - Number(a.instanceId === 'claudeAgent'),
  );
  for (const pattern of QUICK_MODELS)
    for (const p of ordered) {
      const m = p.models.find((x) => pattern.test(x.id) || pattern.test(x.label ?? ''));
      if (m) return seatOf(p, m);
    }
  for (const p of ordered) {
    const m = p.models.find((x) =>
      x.options.some((o) => isEffortOption(o.id) && QUICK_EFFORTS.some((v) => o.values.includes(v))),
    );
    if (m) return seatOf(p, m);
  }
  return null;
}

export interface LookTimes {
  /** How long one wait is held open. */
  holdMs: number;
  /** How long the whole look may take. */
  maxMs: number;
}

const LOOK_TIMES: LookTimes = { holdMs: HOLD_MS, maxMs: LOOK_MAX_MS - 15_000 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for the look's run to end: true when it ended, false when it ran out of time or asks something. */
async function ended(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  times: LookTimes,
): Promise<boolean> {
  const deadline = performance.now() + times.maxMs;
  while (performance.now() < deadline) {
    const asked = performance.now();
    const waited = waitOf(
      await callT3(services, connection, 't3_thread_wait', {
        threadId,
        timeoutMs: Math.max(1, Math.min(times.holdMs, deadline - asked)),
      }),
    );
    const state = threadStateOf(await callT3(services, connection, 't3_thread_read', stateArgs(threadId, 0)));
    if (!state) return false;
    const needs = needsOf(state);
    if (needs.kind === 'ended') return true;
    // A look asks nobody anything: one that does is given up. One that hasn't started its run yet is waited for.
    if (needs.kind === 'pending') return false;
    // This T3 Code doesn't hold the wait: ask again a little later instead of at once.
    if (waited.timedOut && performance.now() - asked < times.holdMs / 2)
      await pause(Math.min(2_000, times.holdMs));
  }
  return false;
}

/** Runs one look in T3 Code: its thread on a fast model in the project's checkout, its answer read, then settled. */
async function look(
  services: Services,
  connection: CatalogConnectionRow,
  burrowId: string,
  project: { id: string; title: string },
  times: LookTimes,
): Promise<PromptPart[] | null> {
  const { providers } = await t3Providers(services, burrowId);
  const seat = providers ? quickSeat(providers) : null;
  const body = await callT3(
    services,
    connection,
    't3_thread_launch',
    {
      projectId: project.id,
      title: `Whombat - Parts of ${project.title || 'the project'}`.slice(0, 160),
      message: LOOK_BRIEF,
      // Nobody is there to approve its reads: a narrower mode stalls on the first folder listing.
      runtimeMode: 'full-access',
      ...(seat ? { modelSelection: seat } : {}),
    },
    'things.action',
  );
  const threadId = str(rec(body).threadId);
  if (!threadId) return null;
  const call = (tool: string, args: Record<string, unknown>) =>
    callT3(services, connection, tool, { threadId, ...args }, 'things.action').catch((err: unknown) => {
      if (!(err instanceof T3Failure)) throw err;
    });
  try {
    if (!(await ended(services, connection, threadId, times))) {
      await call('t3_thread_interrupt', { reason: 'The look at the repository took too long.' });
      return null;
    }
    const state = threadStateOf(await callT3(services, connection, 't3_thread_read', stateArgs(threadId, 0)));
    return partsOf(await readLastAnswer(services, connection, threadId, state?.items ?? 0, ANSWER_MAX));
  } finally {
    // Read or given up: the thread has nothing more for anyone. One still at work after the stop is left to T3 Code.
    await settleThread(services, { connection, threadId, source: 'parts', why: 'finished' }).catch(
      (err: unknown) =>
        services.log.debug(
          { err: err instanceof Error ? err.message : String(err), projectId: project.id },
          'prompts: the look’s thread could not be settled',
        ),
    );
  }
}

/**
 * The look claimed at `since`, in the background: T3 Code is asked, and what it found (or that it found nothing) is
 * recorded as the person who asked. A failure is logged and recorded as nothing found.
 */
export async function lookAtParts(
  services: Services,
  connection: CatalogConnectionRow,
  input: { burrowId: string; personId: string; project: { id: string; title: string }; since: string },
  times: LookTimes = LOOK_TIMES,
): Promise<void> {
  let parts: PromptPart[] | null = null;
  try {
    parts = await look(services, connection, input.burrowId, input.project, times);
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err), projectId: input.project.id },
      'prompts: T3 Code’s look at a project’s parts failed',
    );
  }
  await services.pipeline.commit(
    partsLooked,
    { projectId: input.project.id, since: input.since, parts },
    { burrowId: input.burrowId, actorId: input.personId },
  );
}
