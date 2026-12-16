/**
 * Proactive signals and recent shipping history (`projectInsights`) against a real Postgres database: verifies the
 * bounded queries across `code_projects`, `repo_changes`, `code_project_threads`, `projects`, `deployments`,
 * `pull_requests`/`pr_files`/`pr_checks`, and `t3_watches` without any GitHub or T3 Code network calls.
 */
import type { CodeProjectResponse } from '@whombat/core';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  catalogConnections,
  codeProjects,
  codeProjectThreads,
  deployments,
  prChecks,
  prFiles,
  projects,
  pullRequests,
  repoChanges,
  repos,
  t3Watches,
} from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { projectInsights } from './insights';

const t = useTestServer({ seed: true });

const CONNECTION_ID = 'con_insights_t3';
const CODE_PROJECT_ID = 'cdp_insights_1';
const T3_PROJECT_ID = 'mcp:insights-1';
const REPO_NAME = 'acme/whombat';
const GITHUB_REPO_ID = 987_654_321;

const db = () => t.services.db;

function makePage(now: Date, over: Partial<CodeProjectResponse> = {}): CodeProjectResponse {
  return {
    t3: 'ready',
    project: {
      id: CODE_PROJECT_ID,
      t3ProjectId: T3_PROJECT_ID,
      name: 'Whombat',
      repo: REPO_NAME,
      beta: true,
      url: 'https://t3.example.test/projects/1',
      alsoIn: [],
      favorite: false,
    },
    line: null,
    today: {
      day: now.toISOString().slice(0, 10),
      timeZone: 'UTC',
      landed: { today: 0, week: 0, byPr: 0 },
      fixes: { today: 0, week: 0 },
      features: { today: 0, week: 0 },
      pending: 0,
      issues: { today: 0, week: 0 },
      beta: { today: 0, week: 0 },
      settled: { today: 0, week: 0 },
      github: true,
      asOf: now.toISOString(),
    },
    needsYou: { inbox: [], asks: [] },
    work: { dusty: [], handed: [], own: [], ownMore: 0, chat: [] },
    ideas: [],
    done: [],
    settle: { today: 0, log: [], did: [], quiet: [], listOnly: true },
    chat: { conversationId: IDS.dmDusty },
    ownThreads: false,
    ownSettings: false,
    ...over,
  };
}

beforeAll(async () => {
  const now = t.services.clock();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

  await db().insert(catalogConnections).values({
    id: CONNECTION_ID,
    catalogId: 't3code',
    burrowId: t.burrowId,
    label: 'T3 Code',
    handle: 't3-insights',
    transport: 'mcp',
    signIn: 'token',
    baseUrl: 'http://127.0.0.1:9999',
  });

  await db().insert(codeProjects).values({
    id: CODE_PROJECT_ID,
    burrowId: t.burrowId,
    connectionId: CONNECTION_ID,
    t3ProjectId: T3_PROJECT_ID,
    name: 'Whombat',
    repo: REPO_NAME,
    githubRepoId: GITHUB_REPO_ID,
    chatConversationId: IDS.dmDusty,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  });

  // Repo changes: waiting_beta, beta, non-runtime landed, and two recurring bug fixes.
  await db()
    .insert(repoChanges)
    .values([
      {
        burrowId: t.burrowId,
        githubRepoId: GITHUB_REPO_ID,
        sha: '1111111111111111111111111111111111111111',
        repo: REPO_NAME,
        landedAt: hoursAgo(1),
        title: 'feat: dark mode contrast settings',
        prNumber: 201,
        prTitle: 'feat: dark mode contrast settings',
        kind: 'feature',
        runtime: true,
        betaAt: null,
        readAt: now,
      },
      {
        burrowId: t.burrowId,
        githubRepoId: GITHUB_REPO_ID,
        sha: '2222222222222222222222222222222222222222',
        repo: REPO_NAME,
        landedAt: hoursAgo(2),
        title: 'docs: refresh architecture notes',
        kind: 'other',
        runtime: false,
        betaAt: null,
        readAt: now,
      },
      {
        burrowId: t.burrowId,
        githubRepoId: GITHUB_REPO_ID,
        sha: '3333333333333333333333333333333333333333',
        repo: REPO_NAME,
        landedAt: hoursAgo(6),
        title: 'fix: OAuth token refresh loop',
        kind: 'fix',
        paths: ['apps/server/src/auth/oauth.ts'],
        runtime: true,
        betaAt: hoursAgo(4),
        betaVersion: '0.120.2',
        readAt: now,
      },
      {
        burrowId: t.burrowId,
        githubRepoId: GITHUB_REPO_ID,
        sha: '4444444444444444444444444444444444444444',
        repo: REPO_NAME,
        landedAt: daysAgo(3),
        title: 'fix: OAuth token refresh crash',
        kind: 'fix',
        paths: ['apps/server/src/auth/oauth.ts'],
        runtime: true,
        betaAt: daysAgo(3),
        betaVersion: '0.120.0',
        readAt: now,
      },
    ]);

  // Deployments: one matching succeeded deploy with a live URL, plus one GitHub Actions log URL that must be ignored.
  await db()
    .insert(deployments)
    .values([
      {
        id: 'dpl_ins_live',
        burrowId: t.burrowId,
        environment: 'Staging',
        environmentKey: 'staging',
        service: 'web',
        serviceKey: 'web',
        status: 'succeeded',
        how: 'cli',
        repo: REPO_NAME,
        sha: '3333333333333333333333333333333333333333',
        url: 'https://staging.example.com/whombat',
        summary: 'Deployed to staging',
        byId: IDS.dusty,
        createdAt: hoursAgo(3),
      },
      {
        id: 'dpl_ins_gha',
        burrowId: t.burrowId,
        environment: 'Staging',
        environmentKey: 'staging',
        service: 'ci',
        serviceKey: 'ci',
        status: 'succeeded',
        how: 'github_actions',
        repo: REPO_NAME,
        sha: '1111111111111111111111111111111111111111',
        url: 'https://github.com/acme/whombat/actions/runs/900',
        summary: 'Workflow ran',
        byId: IDS.dusty,
        createdAt: hoursAgo(1),
      },
    ]);

  // Projects: one stalled open project, one finished distinct project.
  await db()
    .insert(projects)
    .values([
      {
        id: 'prj_ins_stalled',
        burrowId: t.burrowId,
        title: 'Migrate webhook retries',
        conversationId: IDS.dmDusty,
        threadRootId: 'msg_ins_stalled',
        agentId: IDS.dusty,
        personId: IDS.mara,
        connectionId: CONNECTION_ID,
        t3ProjectId: T3_PROJECT_ID,
        repo: REPO_NAME,
        state: 'paused',
        pausedWhy: 'stalled',
        pausedFrom: 'running',
        pausedAt: hoursAgo(2),
        createdAt: hoursAgo(4),
        updatedAt: hoursAgo(2),
      },
      {
        id: 'prj_ins_finished',
        burrowId: t.burrowId,
        title: 'Projects place milestone rollout',
        conversationId: IDS.dmDusty,
        threadRootId: 'msg_ins_finished',
        agentId: IDS.dusty,
        personId: IDS.mara,
        connectionId: CONNECTION_ID,
        t3ProjectId: T3_PROJECT_ID,
        repo: REPO_NAME,
        state: 'finished',
        createdAt: daysAgo(2),
        updatedAt: daysAgo(1),
        endedAt: daysAgo(1),
      },
    ]);

  // Threads + watches: a handed thread with repeated fix_checks, and a Chat handoff watch with repeated check fails.
  await db()
    .insert(codeProjectThreads)
    .values([
      {
        connectionId: CONNECTION_ID,
        threadId: 'mcp:thread-fix-loop',
        burrowId: t.burrowId,
        codeProjectId: CODE_PROJECT_ID,
        t3ProjectId: T3_PROJECT_ID,
        origin: 'person',
        state: 'handed',
        handedAt: hoursAgo(5),
        title: 'Repair nightly backup check',
        sends: [
          { at: hoursAgo(3).toISOString(), intent: 'fix_checks', by: 'dusty' },
          { at: hoursAgo(1).toISOString(), intent: 'fix_checks', by: 'dusty' },
        ],
        firstSeenAt: hoursAgo(6),
        updatedAt: hoursAgo(1),
      },
      {
        connectionId: CONNECTION_ID,
        threadId: 'mcp:thread-chat-handoff',
        burrowId: t.burrowId,
        codeProjectId: null,
        t3ProjectId: T3_PROJECT_ID,
        origin: 'whombat',
        state: 'shown',
        title: 'Stabilize push queue',
        firstSeenAt: hoursAgo(2),
        updatedAt: hoursAgo(1),
      },
    ]);

  await db()
    .insert(t3Watches)
    .values({
      burrowId: t.burrowId,
      connectionId: CONNECTION_ID,
      threadId: 'mcp:thread-chat-handoff',
      title: 'Stabilize push queue',
      conversationId: IDS.dmDusty,
      threadRootId: 'msg_handoff_1',
      agentId: IDS.dusty,
      personId: IDS.mara,
      state: 'watching',
      armedAt: hoursAgo(1),
      status: 'running',
      progress: {
        stage: 'checks',
        github: {
          at: hoursAgo(1).toISOString(),
          head: 'deadbeef',
          changes: null,
          checks: [{ name: 'typecheck', state: 'failed', url: null }],
        },
        failing: { name: 'typecheck', head: 'deadbeef' },
        attempts: 2,
      },
    });

  // Open PRs with files (for overlap) and passing checks (for almost).
  await db().insert(repos).values({
    id: 'rep_ins_1',
    burrowId: t.burrowId,
    fullName: REPO_NAME,
    githubRepoId: GITHUB_REPO_ID,
  });

  await db()
    .insert(pullRequests)
    .values([
      {
        id: 'pr_ins_1',
        burrowId: t.burrowId,
        repoId: 'rep_ins_1',
        number: 301,
        branch: 't3/pr-green',
        title: 'Polish inbox keyboard focus',
        state: 'open',
        headSha: 'aaaaaaa111111111111111111111111111111111',
        conversationId: IDS.dmDusty,
        openedAt: hoursAgo(2),
        draft: false,
      },
      {
        id: 'pr_ins_2',
        burrowId: t.burrowId,
        repoId: 'rep_ins_1',
        number: 302,
        branch: 't3/pr-overlap',
        title: 'Adjust inbox focus ring',
        state: 'open',
        headSha: 'bbbbbbb222222222222222222222222222222222',
        conversationId: IDS.dmDusty,
        openedAt: hoursAgo(1),
        draft: false,
      },
    ]);

  await db()
    .insert(prFiles)
    .values([
      { prId: 'pr_ins_1', path: 'apps/web/src/inbox/FocusRow.tsx', add: 12, del: 4, position: 0 },
      { prId: 'pr_ins_2', path: 'apps/web/src/inbox/FocusRow.tsx', add: 8, del: 2, position: 0 },
    ]);

  await db()
    .insert(prChecks)
    .values([{ prId: 'pr_ins_1', name: 'unit', state: 'passed', position: 0 }]);
});

describe('projectInsights with Postgres', () => {
  it('reads signals and shipping history across local tables cleanly', async () => {
    const now = t.services.clock();
    const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();

    const page = makePage(now, {
      work: {
        dusty: [
          {
            id: 'prj_ins_stalled',
            conversationId: IDS.dmDusty,
            rootId: 'msg_ins_stalled',
            agentId: IDS.dusty,
            title: 'Migrate webhook retries',
            state: 'paused',
            needsYou: true,
            live: false,
            steps: 2,
            done: 0,
            step: { n: 1, title: 'Step 1' },
            label: 'Paused',
            waiting: 'Stalled',
            activity: null,
            activityAt: null,
            thread: null,
            phase: null,
            control: 'tryAgain',
          },
        ],
        handed: [
          {
            threadId: 'mcp:thread-fix-loop',
            title: 'Repair nightly backup check',
            url: null,
            origin: 'person',
            state: 'handed',
            status: 'working',
            stage: 'checks',
            activity: 'Testing',
            activityAt: minsAgo(10),
            program: null,
            branch: 't3/backup-check',
            since: minsAgo(360),
            handedAt: minsAgo(300),
            parentThreadId: null,
            pullRequest: null,
          },
        ],
        own: [
          {
            threadId: 'mcp:thread-pr-1',
            title: 'Polish inbox keyboard focus',
            url: null,
            origin: 'person',
            state: 'shown',
            status: 'working',
            stage: 'checks',
            activity: 'Testing',
            activityAt: minsAgo(5),
            program: null,
            branch: 't3/pr-green',
            since: minsAgo(90),
            handedAt: null,
            parentThreadId: null,
            pullRequest: { number: 301, url: 'https://github.com/acme/whombat/pull/301', state: 'open' },
          },
          {
            threadId: 'mcp:thread-pr-2',
            title: 'Adjust inbox focus ring',
            url: null,
            origin: 'person',
            state: 'shown',
            status: 'working',
            stage: 'building',
            activity: 'Editing',
            activityAt: minsAgo(5),
            program: null,
            branch: 't3/pr-overlap',
            since: minsAgo(40),
            handedAt: null,
            parentThreadId: null,
            pullRequest: { number: 302, url: 'https://github.com/acme/whombat/pull/302', state: 'open' },
          },
        ],
        ownMore: 0,
        chat: [
          {
            kind: 'handoff',
            title: 'Stabilize push queue',
            conversationId: IDS.dmDusty,
            rootId: 'msg_handoff_1',
            label: 'Checks',
            stage: 'checks',
            live: true,
            needsYou: false,
            since: minsAgo(45),
          },
        ],
      },
      ideas: [
        {
          projectId: 'prj_ins_idea',
          title: 'Dark mode contrast settings',
          state: 'interview',
          drafted: false,
          planId: null,
          stepId: null,
          approvalNumber: null,
          conversationId: IDS.dmDusty,
          rootId: 'msg_ins_idea',
          at: minsAgo(1440),
        },
      ],
    });

    const result = await projectInsights(t.services, t.burrowId, page);

    // Shipping history: waiting_beta, landed (non-runtime), beta (with reliable tryUrl), finished project, older beta.
    const byTitle = new Map(result.history.map((h) => [h.title, h]));
    expect(byTitle.get('Dark mode contrast settings')).toMatchObject({
      stage: 'waiting_beta',
      tryUrl: null,
    });
    expect(byTitle.get('Refresh architecture notes')?.stage).toBe('landed');
    expect(byTitle.get('OAuth token refresh loop')).toMatchObject({
      stage: 'beta',
      tryUrl: 'https://staging.example.com/whombat',
    });
    expect(byTitle.get('Projects place milestone rollout')).toMatchObject({
      stage: 'finished',
      url: null,
      tryUrl: null,
    });

    // All six signal kinds detected from real Postgres rows.
    const kinds = new Set(result.signals.map((s) => s.kind));
    expect(kinds).toEqual(new Set(['repeated', 'stalled', 'overlap', 'covered', 'almost', 'recurring']));
    expect(
      result.signals.some((s) => s.kind === 'stalled' && s.titles.includes('Migrate webhook retries')),
    ).toBe(true);
    expect(
      result.signals.some((s) => s.kind === 'repeated' && s.titles.includes('Repair nightly backup check')),
    ).toBe(true);
    expect(
      result.signals.some((s) => s.kind === 'repeated' && s.titles.includes('Stabilize push queue')),
    ).toBe(true);
    expect(
      result.signals.some((s) => s.kind === 'almost' && s.titles.includes('Polish inbox keyboard focus')),
    ).toBe(true);
  });

  it('handles a code project missing from the database without throwing', async () => {
    const now = t.services.clock();
    const page = makePage(now, {
      project: {
        id: 'cdp_missing',
        t3ProjectId: 'mcp:missing',
        name: 'Missing',
        repo: null,
        beta: false,
        url: null,
        alsoIn: [],
      },
      done: [{ at: now.toISOString(), kind: 'finished', title: 'One-off job', url: null }],
    });

    const result = await projectInsights(t.services, t.burrowId, page);
    expect(result.signals).toEqual([]);
    expect(result.history).toEqual([
      { title: 'One-off job', at: now.toISOString(), url: null, stage: 'finished', tryUrl: null },
    ]);
  });
});
