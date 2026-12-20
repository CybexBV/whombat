/**
 * Finish-line verification for T3 Code jobs (docs/decisions/factory.md): Whombat checks GitHub and its own build
 * commit after a run ends, writes bookkeeping on `t3_watches.finish`, and wakes the agent once per finish state (even
 * on an `idle` watch, held while a turn is busy, surviving restarts without waiting for the 3-minute throttle).
 * Postgres because the watches, wakes and turns are commits; GitHub is the in-memory FakeGitHub.
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { type T3FinishLine, T3ThreadUpdate } from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { catalogConnections, dispatches, type T3WatchFinish, t3Watches } from '../db/schema/index';
import { useUpdateChannel } from '../managed/update-channel';
import { currentUpdateFacts, registerUpdateOwnerSource } from '../managed/update-inbox';
import { buildDispatchContext } from '../runtime/context';
import { IDS, useAutomationWorld } from '../test/automations';
import {
  FINISH_CHECK_EVERY_MS,
  finishAtEnd,
  followFinishLines,
  NOT_LANDED_STOP_MS,
  OWN_REPOSITORY,
  resetFinishBootForTests,
  useFinishOverridesForTests,
} from './finish';
import { followT3Thread } from './follow';
import { EMPTY_PROGRESS, progressOf, type T3Progress } from './progress';
import { T3Watcher } from './watch';

const w = useAutomationWorld();
const CONNECTION = 'cnc_t3_finish_line';
const OLD_BUILD = '1'.repeat(40);
const NEW_BUILD = '9'.repeat(40);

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
  await fake().addRepo({ fullName: OWN_REPOSITORY, defaultBranch: 'main' });
});

afterEach(async () => {
  useFinishOverridesForTests(w.services, null);
  resetFinishBootForTests(w.services);
  await w.services.db.delete(t3Watches).where(eq(t3Watches.connectionId, CONNECTION));
  await w.services.db
    .delete(dispatches)
    .where(and(eq(dispatches.agentId, IDS.dusty), eq(dispatches.trigger, 't3_thread')));
});

function fake() {
  const f = w.services.github.fake;
  if (!f) throw new Error('no FakeGitHub');
  return f;
}

async function seedEndedWatch(opts: {
  threadId: string;
  finishLine: T3FinishLine;
  repo?: string;
  branch?: string;
  pr?: { number: number; repo: string; url: string; state: 'open' | 'merged' | 'closed' | 'draft' };
  answer?: string;
  wakes?: boolean;
  goAheadSince?: Date | null;
  finish?: T3WatchFinish | null;
  state?: 'idle' | 'watching';
}) {
  const at = w.now();
  const progress: T3Progress = {
    ...EMPTY_PROGRESS,
    branch: opts.branch ?? null,
    pullRequest: opts.pr ?? null,
  };
  await w.services.db.insert(t3Watches).values({
    burrowId: w.burrowId,
    connectionId: CONNECTION,
    threadId: opts.threadId,
    title: `Dusty - ${opts.threadId}`,
    conversationId: IDS.dmDusty,
    threadRootId: null,
    agentId: IDS.dusty,
    personId: IDS.mara,
    state: opts.state ?? 'idle',
    wakes: opts.wakes ?? true,
    seenKey: `done:run-${opts.threadId}`,
    armedAt: at,
    status: 'completed',
    runStartedAt: at,
    runEndedAt: at,
    repo: opts.repo ?? OWN_REPOSITORY,
    finishLine: opts.finishLine,
    finish: opts.finish ?? null,
    goAheadSince: opts.goAheadSince ?? null,
    told: T3ThreadUpdate.parse({
      connection: 't3',
      threadId: opts.threadId,
      title: `Dusty - ${opts.threadId}`,
      event: 'finished',
      status: 'completed',
      answer: opts.answer ?? null,
      requestId: null,
      questions: [],
      approval: null,
      url: null,
      at: at.toISOString(),
      reported: true,
    }),
    progress,
  });
}

async function watchOf(threadId: string) {
  const [row] = await w.services.db.select().from(t3Watches).where(eq(t3Watches.threadId, threadId));
  return row;
}

async function finishWakes() {
  const rows = await w.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.agentId, IDS.dusty), eq(dispatches.trigger, 't3_thread')))
    .orderBy(asc(dispatches.createdAt));
  return rows;
}

async function markDone(id: string) {
  await w.services.db.update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, id));
}

describe('finish-line follower and wakes', () => {
  it('follows a beta job from landed to in_beta, waking once for each and catching the new build on first pass after restart', async () => {
    let runningSha = OLD_BUILD;
    useFinishOverridesForTests(w.services, {
      buildSha: () => runningSha,
      channel: async () => 'development',
      updateFacts: () => null,
    });

    await seedEndedWatch({
      threadId: 'mcp:beta-flow',
      finishLine: 'beta',
      branch: 't3/beta-feature',
      answer: 'Idle memory fell by 64%.',
    });

    // Initial pass before the merge lands: records not_landed, wakes nobody.
    await followFinishLines(w.services);
    expect((await watchOf('mcp:beta-flow'))?.finish).toMatchObject({ state: 'not_landed' });
    expect(await finishWakes()).toHaveLength(0);

    // Within 3 minutes: throttled (no check yet).
    w.advance(60_000);
    const mergeSha = await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/beta-feature': ship the feature",
      at: w.now().toISOString(),
      files: ['apps/server/src/t3code/finish.ts'],
    });
    await followFinishLines(w.services);
    expect((await watchOf('mcp:beta-flow'))?.finish?.state).toBe('not_landed');
    expect(await finishWakes()).toHaveLength(0);

    // After 3 minutes: finds the merge on main -> landed, wakes agent once, keeps seenKey intact.
    w.advance(FINISH_CHECK_EVERY_MS);
    await new T3Watcher(w.services).pass();
    const afterLanded = await watchOf('mcp:beta-flow');
    expect(afterLanded?.finish).toMatchObject({ state: 'landed', commit: mergeSha, told: 'landed' });
    expect(afterLanded?.seenKey).toBe('done:run-mcp:beta-flow');
    expect(afterLanded?.state).toBe('idle');

    const wakes1 = await finishWakes();
    expect(wakes1).toHaveLength(1);
    const ctx1 = await buildDispatchContext(w.services, wakes1[0] as NonNullable<(typeof wakes1)[number]>);
    expect(ctx1.t3Threads).toEqual([
      expect.objectContaining({
        threadId: 'mcp:beta-flow',
        event: 'finish',
        finish: { line: 'beta', state: 'landed', commit: mergeSha, until: null },
      }),
    ]);

    // Finish wake #1 and run another pass after 3 minutes while still on old build: no duplicate landed wake.
    await markDone((wakes1[0] as NonNullable<(typeof wakes1)[number]>).id);
    w.advance(FINISH_CHECK_EVERY_MS);
    await followFinishLines(w.services);
    expect(await finishWakes()).toHaveLength(1);

    // Box updates to a build that contains the merge and restarts 30 seconds later (< 3 minutes!).
    w.advance(30_000);
    await fake().simulateFiles({ repo: OWN_REPOSITORY, sha: NEW_BUILD, files: {}, parent: mergeSha });
    runningSha = NEW_BUILD;
    // Simulating process restart: fresh boot time finds the new build on the very first pass.
    resetFinishBootForTests(w.services);
    await followFinishLines(w.services);

    const afterBeta = await watchOf('mcp:beta-flow');
    expect(afterBeta?.finish).toMatchObject({ state: 'in_beta', commit: mergeSha, told: 'in_beta' });
    const wakes2 = await finishWakes();
    expect(wakes2).toHaveLength(2);
    const ctx2 = await buildDispatchContext(w.services, wakes2[1] as NonNullable<(typeof wakes2)[number]>);
    expect(ctx2.t3Threads).toEqual([
      expect.objectContaining({
        threadId: 'mcp:beta-flow',
        event: 'finish',
        answer: expect.stringContaining('64%'),
        finish: { line: 'beta', state: 'in_beta', commit: mergeSha, until: null },
      }),
    ]);

    // Terminal: later passes never wake again.
    await markDone((wakes2[1] as NonNullable<(typeof wakes2)[number]>).id);
    w.advance(FINISH_CHECK_EVERY_MS * 2);
    await followFinishLines(w.services);
    expect(await finishWakes()).toHaveLength(2);
  });

  it('rechecks the same job’s merge after a follow-up, without crediting it to a new request', async () => {
    const threadId = 'mcp:verify';
    const branch = 't3/verify';
    const number = await fake().simulateOpenPullRequest({
      repo: OWN_REPOSITORY,
      head: branch,
      login: 'mara',
      title: 'Compress images',
      files: [{ path: 'apps/web/src/images.ts', add: 1, del: 1 }],
    });
    const pr = {
      repo: OWN_REPOSITORY,
      url: `https://github.com/${OWN_REPOSITORY}/pull/${number}`,
      number,
      state: 'merged' as const,
    };
    await seedEndedWatch({ threadId, branch, pr, finishLine: 'beta' });
    w.advance(1000);
    await fake().simulateClose({
      repo: OWN_REPOSITORY,
      number,
      login: 'mara',
      merged: true,
      at: w.now().toISOString(),
    });
    const merged = await fake().getPullRequest(OWN_REPOSITORY, number);
    const build = await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: 'Build update',
    });
    const [wake] = await w.services.db
      .update(t3Watches)
      .set({
        dispatchId: 'dsp_check',
        finish: { state: 'unverified', checkedAt: w.now().toISOString() },
      })
      .where(eq(t3Watches.threadId, threadId))
      .returning();
    if (!wake) throw new Error('expected job');
    const check = async (originDispatchId: string) => {
      w.advance(5000);
      await w.services.pipeline.commit(
        followT3Thread,
        {
          how: 'arm',
          connectionId: CONNECTION,
          threadId,
          title: null,
          conversationId: IDS.dmDusty,
          threadRootId: null,
          personId: IDS.mara,
          wakes: true,
          finishLine: 'beta',
          originDispatchId,
        },
        { burrowId: w.burrowId, actorId: IDS.dusty },
      );
      const row = await watchOf(threadId);
      if (!row) throw new Error('missing watch');
      return finishAtEnd(
        w.services,
        row,
        { ...progressOf(row.progress), branch, pullRequest: pr },
        {
          channel: async () => 'development',
          buildSha: () => build,
        },
      );
    };
    expect(await check('dsp_check')).toMatchObject({ state: 'in_beta', commit: merged.mergeCommitSha });
    await w.services.db
      .update(t3Watches)
      .set({ state: 'idle', finish: wake.finish })
      .where(eq(t3Watches.threadId, threadId));
    expect(await check('dsp_new')).toMatchObject({ state: 'not_landed', commit: null });
  });

  it('holds a finish wake while a turn is busy and delivers it once that turn ends', async () => {
    useFinishOverridesForTests(w.services, {
      buildSha: () => OLD_BUILD,
      channel: async () => 'development',
      updateFacts: () => null,
    });

    await seedEndedWatch({
      threadId: 'mcp:busy-turn',
      finishLine: 'landed',
      branch: 't3/busy-fix',
    });
    const mergeSha = await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/busy-fix': fix",
      at: w.now().toISOString(),
      files: ['apps/server/src/index.ts'],
    });

    // A mention turn of Dusty is running in the same conversation.
    const busyTurn = await w.turn(IDS.dusty, IDS.dmDusty);
    await w.services.db.update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, busyTurn));

    await followFinishLines(w.services);
    // State is recorded, but wake is held (told not set yet).
    expect((await watchOf('mcp:busy-turn'))?.finish).toMatchObject({ state: 'landed', commit: mergeSha });
    expect((await watchOf('mcp:busy-turn'))?.finish?.told).toBeUndefined();
    expect(await finishWakes()).toHaveLength(0);

    // Busy turn finishes: next pass delivers the held wake right away (without waiting 3 minutes).
    await markDone(busyTurn);
    w.advance(15_000);
    await followFinishLines(w.services);
    expect((await watchOf('mcp:busy-turn'))?.finish?.told).toBe('landed');
    expect(await finishWakes()).toHaveLength(1);
  });

  it('handles pr line, 24h not_landed stop, non-runtime landed_only, update window waits, non-waking watches and goAheadSince', async () => {
    let facts: UpdateFacts | null = null;
    useFinishOverridesForTests(w.services, {
      buildSha: () => OLD_BUILD,
      channel: async () => 'development',
      updateFacts: () => facts,
    });

    // 1. pr line with an open PR whose checks have not reported yet.
    const prNum = await fake().simulateOpenPullRequest({
      repo: OWN_REPOSITORY,
      head: 't3/open-pr',
      title: 'Open PR',
      login: 'mara',
    });
    await seedEndedWatch({
      threadId: 'mcp:pr-open',
      finishLine: 'pr',
      branch: 't3/open-pr',
      pr: {
        number: prNum,
        repo: OWN_REPOSITORY,
        url: `https://github.com/${OWN_REPOSITORY}/pull/${prNum}`,
        state: 'open',
      },
    });

    // 2. beta line with non-runtime change (appliance/ only) -> landed_only.
    await seedEndedWatch({
      threadId: 'mcp:appliance-only',
      finishLine: 'beta',
      branch: 't3/appliance-only',
    });
    await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/appliance-only': nix tweak",
      at: w.now().toISOString(),
      files: ['appliance/nix/modules/manager.nix'],
    });

    // 3. Automation watch (wakes: false) -> bookkeeping only, never wakes.
    await seedEndedWatch({
      threadId: 'mcp:auto-no-wake',
      finishLine: 'landed',
      branch: 't3/auto-job',
      wakes: false,
    });
    await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/auto-job': automated",
      at: w.now().toISOString(),
    });

    // 4. Waiting for person's go-ahead -> skipped completely.
    await seedEndedWatch({
      threadId: 'mcp:go-ahead',
      finishLine: 'pr',
      branch: 't3/open-pr',
      goAheadSince: w.now(),
    });

    await followFinishLines(w.services);
    expect((await watchOf('mcp:pr-open'))?.finish).toMatchObject({ state: 'pr_open', told: 'pr_open' });
    expect((await watchOf('mcp:appliance-only'))?.finish).toMatchObject({
      state: 'landed_only',
      told: 'landed_only',
    });
    expect((await watchOf('mcp:auto-no-wake'))?.finish).toMatchObject({ state: 'landed' });
    expect((await watchOf('mcp:auto-no-wake'))?.finish?.told).toBeUndefined();
    expect((await watchOf('mcp:go-ahead'))?.finish).toBeNull();

    // Clear queued wakes before testing the window and the 24h stop.
    for (const d of await finishWakes()) await markDone(d.id);

    const { headSha } = await fake().getPullRequest(OWN_REPOSITORY, prNum);
    await fake().simulateCheckRun({ repo: OWN_REPOSITORY, sha: headSha, name: 'ci', conclusion: 'success' });
    w.advance(FINISH_CHECK_EVERY_MS);
    await followFinishLines(w.services);
    expect((await watchOf('mcp:pr-open'))?.finish).toMatchObject({ state: 'pr_ready', told: 'pr_ready' });
    for (const d of await finishWakes()) await markDone(d.id);

    // 5. A staged update waiting for its window -> release_waits, with the window's end.
    await seedEndedWatch({
      threadId: 'mcp:window',
      finishLine: 'beta',
      branch: 't3/window-job',
    });
    await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/window-job': feature",
      at: w.now().toISOString(),
      files: ['apps/server/src/t3code/finish.ts'],
    });
    const until = new Date(w.now().getTime() + 6 * 3_600_000).toISOString();
    facts = {
      state: 'Staged',
      current: 'whombat-1',
      candidate: 'whombat-2',
      lastCheckedAt: w.now().toISOString(),
      deferredReason: null,
      failure: null,
      waiting: { reason: 'window', since: w.now().toISOString(), blockers: [], until },
    };
    await followFinishLines(w.services);
    expect((await watchOf('mcp:window'))?.finish).toMatchObject({
      state: 'release_waits',
      until,
      told: 'release_waits',
    });
    for (const d of await finishWakes()) await markDone(d.id);
    // Its later states are the unit tests'; out of the way, it can't wake anyone during the 24 hours below.
    facts = null;
    await w.services.db.delete(t3Watches).where(eq(t3Watches.threadId, 'mcp:window'));

    // 6. Never lands -> wakes once at 24h stop and stops.
    await seedEndedWatch({
      threadId: 'mcp:never-landed',
      finishLine: 'landed',
      branch: 't3/never',
    });
    await followFinishLines(w.services);
    expect((await watchOf('mcp:never-landed'))?.finish).toMatchObject({ state: 'not_landed' });
    expect((await watchOf('mcp:never-landed'))?.finish?.told).toBeUndefined();
    const before24h = (await finishWakes()).length;

    w.advance(NOT_LANDED_STOP_MS);
    await followFinishLines(w.services);
    expect((await watchOf('mcp:never-landed'))?.finish).toMatchObject({
      state: 'not_landed',
      told: 'not_landed',
    });
    expect(await finishWakes()).toHaveLength(before24h + 1);
  });

  it('finishAtEnd records the initial state and reports missing evidence on failure', async () => {
    useFinishOverridesForTests(w.services, {
      buildSha: () => OLD_BUILD,
      channel: async () => 'development',
      updateFacts: () => null,
    });

    await seedEndedWatch({
      threadId: 'mcp:at-end-ok',
      finishLine: 'beta',
      branch: 't3/at-end',
    });
    const mergeSha = await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/at-end': ready",
      at: w.now().toISOString(),
      files: ['apps/server/src/t3code/finish.ts'],
    });
    const row = await watchOf('mcp:at-end-ok');
    if (!row) throw new Error('expected watch');
    const initial = await finishAtEnd(w.services, row, { ...EMPTY_PROGRESS, branch: 't3/at-end' });
    expect(initial).toEqual({ line: 'beta', state: 'landed', commit: mergeSha, until: null });
    // Written with told = 'landed' so the follower will not wake again for landed.
    expect((await watchOf('mcp:at-end-ok'))?.finish).toMatchObject({
      state: 'landed',
      commit: mergeSha,
      told: 'landed',
    });

    w.advance(FINISH_CHECK_EVERY_MS);
    await followFinishLines(w.services);
    expect(await finishWakes()).toHaveLength(0);

    // Missing evidence must not turn a thread’s own claims into a successful finish.
    await seedEndedWatch({
      threadId: 'mcp:at-end-fail',
      finishLine: 'beta',
      branch: 't3/fail',
    });
    fake().loggedOut = true;
    try {
      const failRow = await watchOf('mcp:at-end-fail');
      if (!failRow) throw new Error('expected watch');
      const fallback = await finishAtEnd(w.services, failRow, { ...EMPTY_PROGRESS, branch: 't3/fail' });
      expect(fallback).toMatchObject({ state: 'unverified', commit: null });
      expect((await watchOf('mcp:at-end-fail'))?.finish?.told).toBe('unverified');
    } finally {
      fake().loggedOut = false;
    }
    const recovered = await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      at: w.now().toISOString(),
      message: "Merge branch 't3/fail'",
      files: ['apps/server/src/index.ts'],
    });
    w.advance(FINISH_CHECK_EVERY_MS);
    await followFinishLines(w.services);
    expect((await watchOf('mcp:at-end-fail'))?.finish).toMatchObject({
      state: 'landed',
      commit: recovered,
      told: 'landed',
    });
  });

  it('rechecks an older Beta record before trusting its merge, even if the build matches', async () => {
    const number = await fake().simulateOpenPullRequest({
      repo: OWN_REPOSITORY,
      head: 't3/elsewhere',
      base: 'staging',
      login: 'mara',
      title: 'Preview',
    });
    await fake().simulateClose({
      repo: OWN_REPOSITORY,
      number,
      login: 'mara',
      merged: true,
      at: w.now().toISOString(),
    });
    const merged = await fake().getPullRequest(OWN_REPOSITORY, number);
    const commit = merged.mergeCommitSha;
    if (!commit) throw new Error('expected a merge');
    useFinishOverridesForTests(w.services, { buildSha: () => commit, channel: async () => 'development' });
    await seedEndedWatch({
      threadId: 'mcp:wrong-target',
      finishLine: 'beta',
      branch: 't3/elsewhere',
      finish: { state: 'landed', commit, checkedAt: w.now().toISOString(), told: 'landed' },
    });
    w.advance(FINISH_CHECK_EVERY_MS);
    await followFinishLines(w.services);
    const saved = (await watchOf('mcp:wrong-target'))?.finish;
    expect(saved).toMatchObject({ state: 'wrong_target', told: 'wrong_target' });
    expect(saved?.commit).toBeUndefined();
  });

  it('reads update facts via update-inbox, channel via update-channel, finds unlinked PRs, skips an earlier job’s PR and times out', async () => {
    // Wire real update-inbox and update-channel sources (no test overrides for facts or channel).
    let liveFacts: UpdateFacts | null = null;
    registerUpdateOwnerSource(() => liveFacts);
    expect(currentUpdateFacts()).toBeNull();
    useUpdateChannel(w.services, {
      updateChannel: async () => ({ v: 1, channel: 'production', available: true }),
    });
    useFinishOverridesForTests(w.services, { buildSha: () => OLD_BUILD });

    // 1. Production channel -> landed_only on beta line.
    await seedEndedWatch({
      threadId: 'mcp:prod-channel',
      finishLine: 'beta',
      branch: 't3/prod-box',
    });
    await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/prod-box': runtime fix",
      at: w.now().toISOString(),
      files: ['apps/server/src/t3code/finish.ts'],
    });
    await followFinishLines(w.services);
    expect((await watchOf('mcp:prod-channel'))?.finish).toMatchObject({
      state: 'landed_only',
      told: 'landed_only',
    });

    // Switch channel back to development (Beta) and verify real currentUpdateFacts() -> release_waits.
    useUpdateChannel(w.services, {
      updateChannel: async () => ({ v: 1, channel: 'development', available: true }),
    });
    for (const d of await finishWakes()) await markDone(d.id);

    const until = new Date(w.now().getTime() + 4 * 3_600_000).toISOString();
    liveFacts = {
      state: 'Staged',
      current: 'whombat-1',
      candidate: 'whombat-2',
      lastCheckedAt: w.now().toISOString(),
      deferredReason: null,
      failure: null,
      waiting: { reason: 'window', since: w.now().toISOString(), blockers: [], until },
    };
    expect(currentUpdateFacts()).toBe(liveFacts);

    await seedEndedWatch({
      threadId: 'mcp:live-facts',
      finishLine: 'beta',
      branch: 't3/live-facts',
    });
    await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/live-facts': feature",
      at: w.now().toISOString(),
      files: ['apps/server/src/t3code/finish.ts'],
    });
    await followFinishLines(w.services);
    expect((await watchOf('mcp:live-facts'))?.finish).toMatchObject({
      state: 'release_waits',
      until,
      told: 'release_waits',
    });
    registerUpdateOwnerSource(() => null);
    for (const d of await finishWakes()) await markDone(d.id);

    // 2. Unlinked PR found by branch on pr line -> pr_ready.
    const unlinked = await fake().simulateOpenPullRequest({
      repo: OWN_REPOSITORY,
      head: 't3/unlinked-open',
      title: 'Unlinked PR',
      login: 'mara',
    });
    const { headSha } = await fake().getPullRequest(OWN_REPOSITORY, unlinked);
    await fake().simulateCommitStatus({
      repo: OWN_REPOSITORY,
      sha: headSha,
      context: 'ci',
      state: 'success',
    });
    await seedEndedWatch({
      threadId: 'mcp:unlinked-pr',
      finishLine: 'pr',
      branch: 't3/unlinked-open',
    });

    await followFinishLines(w.services);
    expect((await watchOf('mcp:unlinked-pr'))?.finish).toMatchObject({
      state: 'pr_ready',
      told: 'pr_ready',
    });

    // 3. The thread's linked pull request merged for an earlier job, before this one was handed over: not this job's
    // landing.
    const earlierPrNum = await fake().simulateOpenPullRequest({
      repo: OWN_REPOSITORY,
      head: 't3/earlier-job',
      title: 'Earlier job',
      login: 'mara',
    });
    await fake().simulateClose({
      repo: OWN_REPOSITORY,
      number: earlierPrNum,
      login: 'mara',
      merged: true,
      at: new Date(w.now().getTime() - 2 * 3_600_000).toISOString(),
    });
    await seedEndedWatch({
      threadId: 'mcp:earlier-pr',
      finishLine: 'landed',
      branch: 't3/earlier-job',
      pr: {
        number: earlierPrNum,
        repo: OWN_REPOSITORY,
        url: `https://github.com/${OWN_REPOSITORY}/pull/${earlierPrNum}`,
        state: 'merged',
      },
    });
    await followFinishLines(w.services);
    expect((await watchOf('mcp:earlier-pr'))?.finish?.state).toBe('not_landed');
    // A new landing on the job's branch can still be found despite the thread's old link.
    const direct = await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      at: w.now().toISOString(),
      message: "Merge branch 't3/earlier-job'",
    });
    w.advance(FINISH_CHECK_EVERY_MS);
    await followFinishLines(w.services);
    expect((await watchOf('mcp:earlier-pr'))?.finish).toMatchObject({ state: 'landed', commit: direct });

    // 4. finishAtEnd respects its short timeout and reports that it could not verify the finish.
    await seedEndedWatch({
      threadId: 'mcp:at-end-timeout',
      finishLine: 'beta',
      branch: 't3/slow',
    });
    await fake().simulateCommitOn({
      repo: OWN_REPOSITORY,
      branch: 'main',
      message: "Merge branch 't3/slow': slow",
      at: w.now().toISOString(),
      files: ['apps/server/src/t3code/finish.ts'],
    });
    const slowRow = await watchOf('mcp:at-end-timeout');
    if (!slowRow) throw new Error('expected watch');
    const timedOut = await finishAtEnd(
      w.services,
      slowRow,
      { ...EMPTY_PROGRESS, branch: 't3/slow' },
      {
        timeoutMs: 10,
        channel: () => new Promise(() => {}),
      },
    );
    expect(timedOut).toMatchObject({ state: 'unverified', commit: null });
  });
});
