/**
 * A prompt's “Merge into main when it’s done” (prompts.md): once the T3 Code thread's job ended with a pull request,
 * Whombat merges it when its checks pass and says so in the person's thread; failed checks or no pull request leave a
 * line for the person instead. Postgres because the watch, Whombat's copy of GitHub and the message are commits; GitHub
 * is the in-memory FakeGitHub.
 */
import { T3ThreadUpdate } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { MERGE_WORDS } from '../automations/merge';
import { catalogConnections, messages, pullRequests, t3Watches } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { IDS, useAutomationWorld } from '../test/automations';
import { followFinishLines } from './finish';
import { t3ThreadMoved, t3ThreadsOf } from './follow';
import { mergePromptJobs, PROMPT_MERGE_GRACE_MS } from './merge';

const w = useAutomationWorld();
const noPull = tServer('en-GB', 'chat.merge.noPull', { title: 'Dusty - Find what’s broken' });
const REPO = 'whombat/billing';
const CONNECTION = 'cnc_t3_prompt_merge';

beforeAll(async () => {
  await w.services.db.insert(catalogConnections).values({
    id: CONNECTION,
    burrowId: w.burrowId,
    catalogId: 't3code',
    label: 'thetitan',
    handle: 't3',
    transport: 'mcp',
    signIn: 'password',
    baseUrl: 'http://t3.invalid',
  });
});

function fake() {
  const f = w.services.github.fake;
  if (!f) throw new Error('no FakeGitHub');
  return f;
}

/** A pull request on GitHub with one check, and Whombat's copy of it. */
async function openPr(branch: string, check: 'success' | 'failure', base = 'main'): Promise<number> {
  await w.fakePush(REPO, branch);
  const number = await fake().simulateOpenPullRequest({
    repo: REPO,
    head: branch,
    base,
    title: `Do ${branch}`,
    login: 'mara',
  });
  const head = (await fake().getPullRequest(REPO, number)).headSha;
  await fake().simulateCheckRun({ repo: REPO, sha: head, name: 'check', conclusion: check });
  await w.services.github.poller.pollNow({ burrowId: w.burrowId });
  return number;
}

/** A prompt's job whose thread ended and was told, with its pull request when it opened one. */
async function endedJob(
  threadId: string,
  pr: number | null,
  over: { plan?: boolean; goAheadSince?: Date | null; finishLine?: 'pr' | 'landed' | 'beta' | null } = {},
) {
  const at = w.now();
  await w.services.db.insert(t3Watches).values({
    burrowId: w.burrowId,
    connectionId: CONNECTION,
    threadId,
    title: 'Dusty - Find what’s broken',
    repo: REPO,
    conversationId: IDS.dmDusty,
    threadRootId: null,
    agentId: IDS.dusty,
    personId: IDS.mara,
    state: 'idle',
    armedAt: at,
    status: 'completed',
    runStartedAt: at,
    runEndedAt: at,
    goAheadSince: over.goAheadSince ?? null,
    finishLine: over.finishLine ?? null,
    told: T3ThreadUpdate.parse({
      connection: 't3',
      threadId,
      title: 'Dusty - Find what’s broken',
      event: 'finished',
      status: 'completed',
      answer: null,
      requestId: null,
      questions: [],
      approval: null,
      url: null,
      at: at.toISOString(),
      reported: true,
      plan: over.plan ?? false,
    }),
    merge: { state: 'wanted' },
    progress: pr
      ? {
          pullRequest: {
            number: pr,
            url: `https://github.com/${REPO}/pull/${pr}`,
            state: 'open',
            repo: REPO,
          },
        }
      : {},
  });
}

const mergeOf = async (threadId: string) =>
  (await w.services.db.select().from(t3Watches).where(eq(t3Watches.threadId, threadId)))[0]?.merge;

const said = async (text: string) =>
  w.services.db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, IDS.dmDusty),
        eq(messages.authorId, IDS.dusty),
        eq(messages.text, text),
      ),
    );

describe('a prompt’s work merged when it’s done', () => {
  it.each(['success', 'failure'] as const)(
    'combines the report and %s check into one private wake',
    async (check) => {
      const threadId = 'mcp:summary-' + check;
      const number = await openPr('prompt/summary-' + check, check);
      await endedJob(threadId, number, { finishLine: 'pr' });
      const [watch] = await w.services.db
        .update(t3Watches)
        .set({ state: 'watching' })
        .where(eq(t3Watches.threadId, threadId))
        .returning();
      if (!watch?.told) throw new Error('expected watch');
      const answer = 'Opening the app downloads 40% less data.';
      await w.services.pipeline.commit(
        t3ThreadMoved,
        {
          connectionId: CONNECTION,
          threadId,
          key: 'done:summary',
          ends: true,
          update: { ...watch.told, answer },
          result: {
            text: answer,
            jobResult: {
              handoffId: threadId,
              outcome: 'completed',
              endedAt: w.now().toISOString(),
              tests: null,
              changes: null,
              pullRequest: null,
              durationMs: null,
              program: null,
              url: null,
              cut: false,
            },
          },
        },
        { burrowId: w.burrowId, actorId: IDS.dusty },
      );
      const read = async () =>
        (await w.services.db.select().from(t3Watches).where(eq(t3Watches.threadId, threadId)))[0];
      await followFinishLines(w.services);
      expect(await read()).toMatchObject({ dispatchId: null, merge: { summaryPending: true } });
      await mergePromptJobs(w.services);
      const settled = await read();
      if (!settled?.dispatchId) throw new Error('expected a summary wake');
      const outcome = check === 'success' ? 'merged' : 'checks_failed';
      expect(
        await t3ThreadsOf(w.services.db, { id: settled.dispatchId, trigger: 't3_thread' }),
      ).toContainEqual(
        expect.objectContaining({
          threadId,
          answer,
          reported: true,
          finish: null,
          promptMerge: { outcome, reason: null },
        }),
      );
      expect(fake().merges.some((m) => m.number === number)).toBe(check === 'success');
      expect(await said(MERGE_WORDS.merged(number, 'main'))).toHaveLength(0);
      expect(await said(MERGE_WORDS.checksFailed(number))).toHaveLength(0);
      await mergePromptJobs(w.services);
      await followFinishLines(w.services);
      expect((await read())?.dispatchId).toBe(settled.dispatchId);
    },
  );

  it('merges the pull request once its checks pass, and says so in the thread', async () => {
    const number = await openPr('prompt/green', 'success');
    await endedJob('mcp:thread-green', number);
    await mergePromptJobs(w.services);

    expect(fake().merges).toContainEqual({ repo: REPO, number, method: 'merge' });
    expect(await mergeOf('mcp:thread-green')).toMatchObject({ state: 'merged' });
    const [row] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.number, number));
    expect(row?.state).toBe('merged');
    expect(await said(MERGE_WORDS.merged(number, 'main'))).toHaveLength(1);

    // Only once: the next pass leaves it alone.
    await mergePromptJobs(w.services);
    expect(fake().merges.filter((m) => m.number === number)).toHaveLength(1);
    expect(await said(MERGE_WORDS.merged(number, 'main'))).toHaveLength(1);
  });

  it('leaves a pull request whose checks failed for the person', async () => {
    const number = await openPr('prompt/red', 'failure');
    await endedJob('mcp:thread-red', number);
    await mergePromptJobs(w.services);

    expect(fake().merges.some((m) => m.number === number)).toBe(false);
    expect(await mergeOf('mcp:thread-red')).toMatchObject({ state: 'left' });
    expect(await said(MERGE_WORDS.checksFailed(number))).toHaveLength(1);
  });

  it('says there was nothing to merge when the job opened no pull request', async () => {
    await endedJob('mcp:thread-none', null);
    await mergePromptJobs(w.services);
    // The pull request may still show for a moment after the job ended.
    expect(await mergeOf('mcp:thread-none')).toMatchObject({ state: 'wanted' });

    w.advance(PROMPT_MERGE_GRACE_MS + 1_000);
    await mergePromptJobs(w.services);
    expect(await mergeOf('mcp:thread-none')).toMatchObject({ state: 'left' });
    expect(await said(noPull)).toHaveLength(1);
  });

  it('waits while a job’s plan awaits go-ahead, without posting nothing to merge', async () => {
    const before = (await said(noPull)).length;
    await endedJob('mcp:thread-plan', null, { plan: true, goAheadSince: w.now() });
    w.advance(PROMPT_MERGE_GRACE_MS + 60_000);
    await mergePromptJobs(w.services);
    expect(await mergeOf('mcp:thread-plan')).toMatchObject({ state: 'wanted' });
    expect(await said(noPull)).toHaveLength(before);
  });

  it('closes quietly without posting when a landed or beta finish-line job opens no pull request', async () => {
    const before = (await said(noPull)).length;
    await endedJob('mcp:thread-landed', null, { finishLine: 'landed' });
    await endedJob('mcp:thread-beta', null, { finishLine: 'beta' });
    w.advance(PROMPT_MERGE_GRACE_MS + 1_000);
    await mergePromptJobs(w.services);
    expect(await mergeOf('mcp:thread-landed')).toMatchObject({ state: 'left' });
    expect(await mergeOf('mcp:thread-beta')).toMatchObject({ state: 'left' });
    expect(await said(noPull)).toHaveLength(before);
  });
});

describe('prompt merge safety', () => {
  it('refuses another base and a mismatched repository', async () => {
    const wrong = await openPr('prompt/other-base', 'success', 'staging');
    await endedJob('other-base', wrong);
    const foreign = await openPr('prompt/other-repo', 'success');
    await endedJob('other-repo', foreign);
    await w.services.db
      .update(t3Watches)
      .set({ repo: 'example/other' })
      .where(eq(t3Watches.threadId, 'other-repo'));
    await mergePromptJobs(w.services);
    for (const id of ['other-base', 'other-repo']) expect(await mergeOf(id)).toMatchObject({ state: 'left' });
    expect(fake().merges.some((m) => [wrong, foreign].includes(m.number))).toBe(false);
  });

  it('checks GitHub again when a green check has failed since the last sync', async () => {
    const number = await openPr('prompt/stale', 'success');
    await endedJob('stale', number);
    const sha = (await fake().getPullRequest(REPO, number)).headSha;
    await fake().simulateCheckRun({ repo: REPO, sha, name: 'late', conclusion: 'failure' });
    await mergePromptJobs(w.services);
    expect(await mergeOf('stale')).toMatchObject({ state: 'left' });
    expect(fake().merges.some((m) => m.number === number)).toBe(false);
  });

  it('requires every named reviewer on this exact revision, even for an end seen directly', async () => {
    for (const variant of ['missing', 'other', 'pass']) {
      const id = 'review-' + variant;
      const number = await openPr('prompt/' + id, 'success');
      await endedJob(id, number);
      const sha = (await fake().getPullRequest(REPO, number)).headSha;
      await w.services.db
        .update(t3Watches)
        .set({
          seenKey: 'done:abc',
          told: null,
          reviews: {
            required: ['codex/one'],
            proof:
              variant === 'missing'
                ? null
                : { revision: variant === 'pass' ? sha : 'e'.repeat(40), verdicts: { 'codex/one': 'pass' } },
          },
        })
        .where(eq(t3Watches.threadId, id));
      await mergePromptJobs(w.services);
      expect(await mergeOf(id)).toMatchObject({ state: variant === 'pass' ? 'merged' : 'left' });
      expect(fake().merges.some((m) => m.number === number)).toBe(variant === 'pass');
    }
  });

  it('gives a newer job a turn while ten older jobs are waiting', async () => {
    for (let i = 0; i < 10; i++) await endedJob('slow-' + i, null);
    w.advance(1000);
    const number = await openPr('prompt/new', 'success');
    await endedJob('new', number);
    await mergePromptJobs(w.services);
    expect(await mergeOf('new')).toMatchObject({ state: 'wanted' });
    await mergePromptJobs(w.services);
    expect(await mergeOf('new')).toMatchObject({ state: 'merged' });
  });
});
