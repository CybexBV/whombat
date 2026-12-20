/**
 * A prompt's “Merge into main when it’s done” (docs/decisions/prompts.md): the thread was told to open a pull request
 * into the default branch and get its checks passing; once its job is done Whombat merges that pull request itself, so
 * a main branch that takes no direct pushes works the same. Each watcher pass looks at the jobs that want it
 * (`t3_watches.merge` `wanted`): it waits for the checks as an automation's merge step does (`mergeReadiness`), merges
 * on GitHub with the head the checks passed on (outside any transaction), and records the outcome with the assistant's
 * wake so the person gets one answer. A job without a waiting summary gets a single status line instead.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { MERGE_WORDS, mergeHistory, mergeReadiness } from '../automations/merge';
import { mergeTarget, recordMerge } from '../commands/prs';
import { defineCommand } from '../commit/types';
import { type T3WatchRow, t3WatchColumns, t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { postMessage } from '../domain/messages';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { githubScope } from '../managed/providers/github-adapter';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { inspectJobPull } from './finish-github';
import { wakeFor } from './follow';
import { publishHandoffs } from './handoffs';
import { progressOf } from './progress';
import { sameProgress } from './pull-requests';
import { reviewsPassed } from './review-evidence';

/** How long after the job ended its pull request's checks may take before it is left for the person. */
export const PROMPT_MERGE_WAIT_MINUTES = 180;

/** How long a job's pull request may take to show (in the job and in Whombat's copy of GitHub) after the job ended. */
export const PROMPT_MERGE_GRACE_MS = 10 * 60_000;

/** At most this many jobs are looked at in one pass. */
const PER_PASS = 10;

/** The outcome as the watch keeps it, and the line for the person (null: nothing to say). */
export type PromptMergeOutcome =
  | { kind: 'wait' }
  | { kind: 'merge'; repo: string; number: number; headSha: string; title: string; base: string }
  | { kind: 'merged'; text: string | null }
  | { kind: 'left'; text: string | null; checksFailed?: boolean };

/** The T3 Code statuses of a run that ended without finishing its work: nothing is merged, and its report says why. */
const UNFINISHED = new Set(['interrupted', 'failed', 'cancelled', 'rolled_back']);

/**
 * What to do for one job that wants its work merged, from the watch and Whombat's copy of GitHub. Pure but for the
 * reads; the merge itself is the caller's.
 */
export async function promptMergeStep(
  services: Services,
  watch: T3WatchRow,
  now: Date,
): Promise<PromptMergeOutcome> {
  const { db } = services;
  const ended = watch.runEndedAt;
  // A finish line's later news (`finish`) comes after the end, so it counts as the end too.
  const told = watch.told?.event;
  if (
    watch.state !== 'idle' ||
    (told !== 'finished' && told !== 'finish' && !watch.seenKey?.startsWith('done:')) ||
    !ended
  )
    return { kind: 'wait' };
  // A job stopped with a plan waiting for the person's go-ahead hasn't built anything yet: keep merge wanted.
  if (watch.goAheadSince || (watch.told?.plan && Date.parse(watch.told.at) >= watch.armedAt.getTime()))
    return { kind: 'wait' };
  if (watch.status && UNFINISHED.has(watch.status)) return { kind: 'left', text: null };
  if (watch.status !== 'completed' && watch.status !== 'idle') return { kind: 'wait' };
  const pr = progressOf(watch.progress).pullRequest;
  const late = now.getTime() > ended.getTime() + PROMPT_MERGE_GRACE_MS;
  if (!pr) {
    if (!late) return { kind: 'wait' };
    // A job whose finish line lands on main itself (`landed` / `beta`) normally opens no pull request and is checked
    // by `finish.ts`: close the prompt merge quietly instead of posting “nothing to merge”.
    if (watch.finishLine === 'landed' || watch.finishLine === 'beta') return { kind: 'left', text: null };
    return {
      kind: 'left',
      text: tServer(await burrowLocale(services), 'chat.merge.noPull', {
        title: watch.title || watch.repo || 'T3 Code',
      }),
    };
  }
  const left = (text: string): PromptMergeOutcome => ({ kind: 'left', text });
  const locale = await burrowLocale(services);
  const reason = (key: 'unconfirmed' | 'repo' | 'target' | 'draft' | 'reviews') =>
    left(tServer(locale, `chat.merge.${key}`, { n: String(pr.number) }));
  const waiting: PromptMergeOutcome =
    now.getTime() > ended.getTime() + PROMPT_MERGE_WAIT_MINUTES * 60_000
      ? reason('unconfirmed')
      : { kind: 'wait' };
  const adapter = services.github.adapter;
  if (!adapter || !watch.repo) return waiting;
  if (watch.repo.toLowerCase() !== pr.repo.toLowerCase()) return reason('repo');
  const repo = watch.repo;
  const target = await mergeTarget(db, watch.burrowId, pr.number, repo);
  if (!target) return late ? left(MERGE_WORDS.unknown(pr.number, pr.repo)) : waiting;
  if (target.repo.source === 'local' || target.row.localOnly)
    return left(MERGE_WORDS.failed(pr.number, 'it isn’t on GitHub.'));
  const history = await mergeHistory(db, target.repo.id, target.row.baseBranch, target.row.id);
  const latest = await githubScope
    .run({ burrowId: watch.burrowId }, async () => {
      const live = await inspectJobPull(adapter, watch, progressOf(watch.progress));
      if (live.state !== 'pr_ready' && live.state !== 'pr_open') return live;
      const reviews = await adapter.reviews(repo, pr.number, []);
      if (!reviews.modified) return { state: 'unverified' } as const;
      const byAuthor = new Map<string, string>();
      for (const review of reviews.data)
        if (['approved', 'changes_requested'].includes(review.state))
          byAuthor.set(review.author?.toLowerCase() ?? String(review.id), review.state);
      return [...byAuthor.values()].includes('changes_requested')
        ? ({ state: 'changes_requested' } as const)
        : live;
    })
    .catch(() => null);
  if (!latest || latest.state === 'unverified' || latest.state === 'pr_waiting') return waiting;
  if (latest.state === 'changes_requested') return left(MERGE_WORDS.changesRequested(pr.number));
  if (latest.state === 'wrong_target') return reason('target');
  if (latest.state === 'changed') return left(MERGE_WORDS.changed(pr.number));
  if (!('pr' in latest)) return waiting;
  if (latest.state === 'landed') return { kind: 'merged', text: null };
  if (latest.state === 'pr_closed') return left(MERGE_WORDS.closed(pr.number));
  if (latest.state === 'pr_draft') return reason('draft');
  if (latest.state === 'pr_failed')
    return { kind: 'left', text: MERGE_WORDS.checksFailed(pr.number), checksFailed: true };
  if (
    latest.pr.headSha !== target.row.headSha ||
    latest.pr.baseRef !== target.row.baseBranch ||
    target.row.state !== 'open'
  )
    return waiting;
  if (latest.state === 'pr_open' && (latest.checks.length || !history.quiet)) return waiting;
  if (watch.reviews && !reviewsPassed(watch.reviews.required, watch.reviews.proof, latest.pr.headSha))
    return reason('reviews');
  const ready = mergeReadiness({
    number: pr.number,
    repo: pr.repo,
    target: { ...target, pr: { ...target.pr, checks: latest.checks } },
    review: null,
    waitingSince: ended,
    waitMinutes: PROMPT_MERGE_WAIT_MINUTES,
    // Failed checks aren't run again: the thread already got them passing before it ended, so a failure now is real.
    rerun: null,
    now,
    ...history,
  });
  switch (ready.kind) {
    case 'wait':
      return { kind: 'wait' };
    case 'merged':
      // Someone merged it already: the job shows it, nothing to add.
      return { kind: 'merged', text: null };
    case 'rerun':
      return { kind: 'left', text: MERGE_WORDS.checksFailed(pr.number), checksFailed: true };
    case 'fail':
      return { kind: 'left', text: ready.error };
    case 'merge': {
      const headSha = target.row.headSha;
      return {
        kind: 'merge',
        repo: target.repo.fullName,
        number: pr.number,
        headSha,
        title: target.row.title,
        base: target.row.baseBranch,
      };
    }
  }
}

/** Merges on GitHub with a merge commit, or squashed where the repository allows no merge commits. */
async function mergeOnGitHub(
  services: Services,
  watch: T3WatchRow,
  m: Extract<PromptMergeOutcome, { kind: 'merge' }>,
  mergedBy: string,
) {
  const ask = (method: 'merge' | 'squash') =>
    services.github.mergeOutcome({
      burrowId: watch.burrowId,
      repo: m.repo,
      number: m.number,
      method,
      headSha: m.headSha,
      title: m.title,
      mergedBy,
    });
  const first = await ask('merge');
  if (first.outcome === 'refused' && /merge commits? (are|is) not allowed/i.test(first.reason))
    return { method: 'squash' as const, res: await ask('squash') };
  return { method: 'merge' as const, res: first };
}

/** Looks at the jobs that want their work merged: one pass of the watcher. */
export async function mergePromptJobs(services: Services): Promise<void> {
  const { db } = services;
  const rows = await db
    .select(t3WatchColumns)
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.state, 'idle'),
        isNull(t3Watches.goAheadSince),
        sql`${t3Watches.merge}->>'state' = 'wanted'`,
        sql`coalesce(${t3Watches.merge}->>'nextCheck','') <= ${services.clock().toISOString()}`,
      ),
    )
    .orderBy(sql`${t3Watches.merge}->>'nextCheck' asc nulls first`, t3Watches.runEndedAt, t3Watches.threadId)
    .limit(PER_PASS);
  for (const watch of rows) {
    try {
      // Scheduling is watcher bookkeeping. Claim just this pass, with a bounded delay if a check fails or we restart.
      const now = services.clock();
      const elapsed = now.getTime() - (watch.runEndedAt ?? now).getTime();
      const nextCheck = new Date(
        now.getTime() + Math.min(120000, Math.max(10000, elapsed / 10)),
      ).toISOString();
      const claimed = await dbWrite(db, (w) =>
        w
          .update(t3Watches)
          .set({ merge: { ...watch.merge, state: 'wanted', nextCheck } })
          .where(
            and(
              currentJob(watch),
              sql`coalesce(${t3Watches.merge}->>'nextCheck','') <= ${now.toISOString()}`,
            ),
          )
          .returning({ id: t3Watches.threadId }),
      );
      if (claimed.length) await mergeOne(services, watch);
    } catch (err) {
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err), threadId: watch.threadId },
        't3 watch: a prompt’s pull request could not be merged',
      );
    }
  }
}

const currentJob = (watch: T3WatchRow) =>
  and(
    eq(t3Watches.connectionId, watch.connectionId),
    eq(t3Watches.threadId, watch.threadId),
    eq(t3Watches.armedAt, watch.armedAt),
    sql`${t3Watches.status} is not distinct from ${watch.status}::text`,
    sameProgress(watch.progress),
    eq(t3Watches.state, 'idle'),
    isNull(t3Watches.goAheadSince),
    sql`${t3Watches.merge}->>'state' = 'wanted'`,
  );

async function mergeOne(services: Services, watch: T3WatchRow): Promise<void> {
  const step = await promptMergeStep(services, watch, services.clock());
  if (step.kind === 'wait') return;
  const key = {
    connectionId: watch.connectionId,
    threadId: watch.threadId,
    armedAt: watch.armedAt.toISOString(),
  };
  const opts = { burrowId: watch.burrowId, actorId: watch.agentId };
  if (step.kind !== 'merge') {
    await services.pipeline.commit(
      promptMerged,
      {
        ...key,
        outcome: step.kind,
        text: step.text,
        checksFailed: step.kind === 'left' && step.checksFailed === true,
      },
      opts,
    );
    await publishHandoffs(services, watch.burrowId, watch.conversationId);
    return;
  }
  const agent = await loadPrincipalRow(services.db, watch.agentId);
  const [current] = await services.db
    .select({ id: t3Watches.threadId })
    .from(t3Watches)
    .where(currentJob(watch));
  if (!current) return;
  const { method, res } = await mergeOnGitHub(services, watch, step, agent?.name ?? 'Whombat');
  const done =
    res.outcome === 'merged' || res.outcome === 'here'
      ? {
          outcome: 'merged' as const,
          text: MERGE_WORDS.merged(step.number, step.base),
          record: { method, sha: res.outcome === 'merged' ? res.sha : null },
        }
      : {
          outcome: 'left' as const,
          text:
            res.outcome === 'refused'
              ? MERGE_WORDS.refused(step.number, res.reason)
              : MERGE_WORDS.noAnswer(step.number),
        };
  await services.pipeline.commit(promptMerged, { ...key, ...done, text: done.text.slice(0, 900) }, opts);
  await publishHandoffs(services, watch.burrowId, watch.conversationId);
}

/**
 * Record the merge and wake the assistant with the outcome in one transaction. When there’s no summary
 * waiting, keep the direct notice. A repeated commit sees that the merge is already settled.
 */
export const promptMerged = defineCommand({
  name: 't3code.prompt_merged',
  schema: z.object({
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
    armedAt: z.string(),
    outcome: z.enum(['merged', 'left']),
    checksFailed: z.boolean().optional(),
    text: z.string().min(1).max(1000).nullable(),
    record: z.object({ method: z.enum(['merge', 'squash']), sha: z.string().max(100).nullable() }).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ posted: string | null }> {
    const [watch] = await tx
      .select(t3WatchColumns)
      .from(t3Watches)
      .where(
        and(
          eq(t3Watches.burrowId, ctx.burrow.id),
          eq(t3Watches.connectionId, input.connectionId),
          eq(t3Watches.threadId, input.threadId),
          eq(t3Watches.agentId, ctx.actor.id),
        ),
      )
      .for('update');
    if (
      watch?.merge?.state !== 'wanted' ||
      watch.state !== 'idle' ||
      watch.armedAt.toISOString() !== input.armedAt
    )
      return { posted: null };
    await tx
      .update(t3Watches)
      .set({ merge: { state: input.outcome, at: ctx.at } })
      .where(and(eq(t3Watches.connectionId, watch.connectionId), eq(t3Watches.threadId, watch.threadId)));
    const pr = progressOf(watch.progress).pullRequest;
    if (input.record && pr) {
      const target = await mergeTarget(tx, ctx.burrow.id, pr.number, pr.repo);
      if (target && target.row.state !== 'merged')
        await recordMerge(ctx, target, input.record.method, {
          github: { sha: input.record.sha },
          onOrigin: null,
        });
    }
    if (watch.merge.summaryPending && watch.wakes && watch.told?.event === 'finished') {
      const dispatchId = await wakeFor(ctx, watch);
      if (dispatchId) {
        await tx
          .update(t3Watches)
          .set({
            dispatchId,
            told: {
              ...watch.told,
              at: ctx.at,
              finish: null,
              promptMerge: {
                outcome: input.checksFailed ? 'checks_failed' : input.outcome,
                reason: input.outcome === 'left' && !input.checksFailed ? input.text : null,
              },
            },
          })
          .where(and(eq(t3Watches.connectionId, watch.connectionId), eq(t3Watches.threadId, watch.threadId)));
        return { posted: null };
      }
    }
    if (!input.text) return { posted: null };
    const conversation = await loadConversationRow(tx, watch.conversationId);
    if (!conversation) return { posted: null };
    // The thread it was handed over from, while it is there; else the top of the conversation.
    const root = watch.threadRootId ? await loadMessageRow(tx, watch.threadRootId) : undefined;
    const posted = await postMessage(ctx, {
      conversation,
      text: input.text,
      threadRootId: root && root.conversationId === conversation.id ? root.id : null,
      // News for the person, not a request for the agent.
      dispatch: false,
    });
    return { posted: posted.id };
  },
});
