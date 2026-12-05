import { CONNECTION_OUTPUT_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { listPages, T3_LIST_PAGE } from './list-pages';

/** A list of `n` threads that answers page by page, as T3 Code does: `cursor` is how many came before. */
function lister(n: number, fails: (cursor: number) => boolean = () => false) {
  const asked: Record<string, unknown>[] = [];
  const all = Array.from({ length: n }, (_, i) => ({
    threadId: `t${i}`,
    updatedAt: `2026-12-05T12:${59 - i}:00Z`,
  }));
  const call = async (args: Record<string, unknown>) => {
    asked.push(args);
    const from = typeof args.cursor === 'number' ? args.cursor : 0;
    if (fails(from)) throw new Error('T3 Code answered with more than Whombat reads.');
    const size = args.limit as number;
    return { threads: all.slice(from, from + size), nextCursor: from + size < n ? from + size : null };
  };
  return { asked, call };
}

const ids = (body: { threads: unknown[] } | null) =>
  body?.threads.map((t) => (t as { threadId: string }).threadId);

describe('T3 Code’s thread lists, a page at a time', () => {
  it('reads page after page with the list’s own arguments until it has as many as asked', async () => {
    const { asked, call } = lister(100);
    const body = await listPages(call, { allProjects: true, includeSubagents: true }, 50);
    expect(ids(body)).toEqual(Array.from({ length: 50 }, (_, i) => `t${i}`));
    expect(asked).toEqual([
      { allProjects: true, includeSubagents: true, limit: T3_LIST_PAGE },
      { allProjects: true, includeSubagents: true, limit: T3_LIST_PAGE, cursor: 20 },
      { allProjects: true, includeSubagents: true, limit: 10, cursor: 40 },
    ]);
  });

  it('stops where the list ends, or where the caller says nothing further can matter', async () => {
    const short = lister(25);
    expect(ids(await listPages(short.call, {}, 60))).toHaveLength(25);
    expect(short.asked).toHaveLength(2);

    const early = lister(100);
    const body = await listPages(early.call, {}, 60, { more: (page) => !ids(page as never)?.includes('t5') });
    expect(ids(body)).toHaveLength(20);
    expect(early.asked).toHaveLength(1);
  });

  it('keeps the pages read when a later one fails and it may, and fails otherwise', async () => {
    const second = lister(100, (cursor) => cursor === 20);
    expect(ids(await listPages(second.call, {}, 60, { partial: true }))).toHaveLength(20);
    await expect(listPages(second.call, {}, 60)).rejects.toThrow(/more than Whombat reads/);
    const first = lister(100, () => true);
    expect(await listPages(first.call, {}, 60, { partial: true })).toBeNull();
  });

  it('keeps a page of busy threads within what a connection’s answer may hold', () => {
    // A lead as T3 Code lists it, with two reviewers it waits for (the largest entry of a busy list, December 2026).
    const task = (n: number) => ({
      taskId: `turn-item:delegated-task:command%3Amcp%3A3334de1b-ceb6-47bb-a3c5-645f8c98e3c8%3Adelegate-task%3A${n}`,
      kind: 'subagent',
      description: 'Council r1 — Finance on Home (Opus)',
      childThreadId: `thread:delegated-task:command%3Amcp%3A3334de1b-ceb6-47bb-a3c5-645f8c98e3c8%3Adelegate-task%3A${n}`,
    });
    const lead = {
      threadId: '800aa113-8444-4d88-81a7-ccbffb118943',
      projectId: 'f746bbc4-7b59-48b1-8581-5fd7d9e0a17a',
      title: 'Home Appliance Finance Improvements',
      link: '[Home Appliance Finance Improvements](t3-thread://v2/fab75e1d-b335-4317-93cf-015092b245ff/800aa113-8444-4d88-81a7-ccbffb118943)',
      createdBy: 'user',
      creationSource: 'web',
      status: 'waiting',
      latestRunId: 'run:thread:800aa113-8444-4d88-81a7-ccbffb118943:ordinal:2',
      providerInstanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
      runtimeMode: 'full-access',
      interactionMode: 'default',
      linkedPullRequest: null,
      pullRequests: [],
      pullRequestCount: 0,
      openPullRequestCount: 0,
      settled: false,
      settledAt: null,
      snoozed: false,
      snoozedUntil: null,
      pinned: false,
      blockedOnThreadWait: false,
      pendingBackgroundTasks: [task(1), task(2)],
      parentThreadId: null,
      relationshipToParent: null,
      itemCount: 67,
      createdAt: '2026-12-05T12:41:13.958Z',
      updatedAt: '2026-12-05T12:48:02.382Z',
    };
    const page = JSON.stringify({
      threads: Array.from({ length: T3_LIST_PAGE }, () => lead),
      nextCursor: 20,
    });
    // Twice over, so a busier list still fits.
    expect(Buffer.byteLength(page) * 2).toBeLessThan(CONNECTION_OUTPUT_MAX);
  });
});
