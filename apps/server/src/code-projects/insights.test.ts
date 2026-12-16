import type { CodeProjectResponse, CodeThreadCard, Deployment, Handoff, ProjectWork } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import {
  buildProjectInsights,
  HISTORY_MAX,
  type InsightChangeRow,
  type InsightOpenPr,
  type InsightsInput,
  type InsightThreadRecord,
  ideaCoverageScore,
  isSpecificCodePath,
  plainChangeTitle,
  plainTitle,
  plainWorkTitle,
  reliableTryUrl,
  reliableUrl,
  SIGNALS_MAX,
  TITLE_MAX,
  titlesMatchStrongly,
  topicProfile,
} from './insights';

const NOW = new Date('2026-12-16T12:00:00.000Z');
const minsAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);
const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function basePage(over: Partial<CodeProjectResponse> = {}): CodeProjectResponse {
  return {
    t3: 'ready',
    project: {
      id: 'cdp_1',
      t3ProjectId: 'mcp:proj-1',
      name: 'Whombat',
      repo: 'acme/whombat',
      beta: true,
      url: 'https://t3.example.test/projects/1',
      alsoIn: [],
      favorite: false,
    },
    line: null,
    today: {
      day: '2026-12-16',
      timeZone: 'Europe/Amsterdam',
      landed: { today: 0, week: 0, byPr: 0 },
      fixes: { today: 0, week: 0 },
      features: { today: 0, week: 0 },
      pending: 0,
      issues: { today: 0, week: 0 },
      beta: { today: 0, week: 0 },
      settled: { today: 0, week: 0 },
      github: true,
      asOf: NOW.toISOString(),
    },
    needsYou: { inbox: [], asks: [] },
    work: { dusty: [], handed: [], own: [], ownMore: 0, chat: [] },
    ideas: [],
    done: [],
    settle: { today: 0, log: [], did: [], quiet: [], listOnly: true },
    chat: { conversationId: 'cnv_proj' },
    ownThreads: false,
    ownSettings: false,
    ...over,
  };
}

function baseInput(over: Partial<InsightsInput> = {}): InsightsInput {
  return {
    page: basePage(),
    now: NOW,
    githubWeb: 'https://github.com',
    buildSha: null,
    changes: [],
    finishedProjects: [],
    openProjects: [],
    threads: [],
    handoffs: [],
    openPrs: [],
    deployments: [],
    ...over,
  };
}

function makeChange(over: Partial<InsightChangeRow> = {}): InsightChangeRow {
  return {
    sha: 'aaaaaaa111111111111111111111111111111111',
    repo: 'acme/whombat',
    landedAt: hoursAgo(4),
    title: 'Fix OAuth token refresh',
    prNumber: null,
    prTitle: null,
    labels: [],
    paths: null,
    pathsMore: 0,
    whatsNew: null,
    kind: null,
    runtime: true,
    betaAt: null,
    ...over,
  };
}

function makeCard(id: string, over: Partial<CodeThreadCard> = {}): CodeThreadCard {
  return {
    threadId: id,
    title: `Thread ${id}`,
    url: null,
    origin: 'person',
    state: 'shown',
    status: 'working',
    stage: 'building',
    activity: 'Editing',
    activityAt: minsAgo(10).toISOString(),
    program: null,
    branch: null,
    since: hoursAgo(1).toISOString(),
    handedAt: null,
    parentThreadId: null,
    pullRequest: null,
    ...over,
  };
}

function makeProjectWork(id: string, over: Partial<ProjectWork> = {}): ProjectWork {
  return {
    id,
    conversationId: 'cnv_proj',
    rootId: `msg_${id}`,
    agentId: 'prn_dusty',
    title: `Project ${id}`,
    state: 'running',
    needsYou: false,
    live: true,
    steps: 2,
    done: 0,
    step: { n: 1, title: 'Step 1' },
    label: 'Backend · Building',
    waiting: null,
    activity: 'Building',
    activityAt: minsAgo(5).toISOString(),
    thread: null,
    phase: 'building',
    tasks: [],
    helpers: [],
    checks: [],
    next: null,
    planId: null,
    pausedAt: null,
    phaseAt: null,
    control: 'pause',
    beside: [],
    status: 'Building',
    ...over,
  };
}

function makeMilestone(stepId: string, over: Partial<ProjectMilestone> = {}): ProjectMilestone {
  return {
    stepId,
    stages: ['backend'],
    doneCheck: 'Tests pass',
    dependsOn: null,
    uses: null,
    sensitive: [],
    check: null,
    councils: [],
    state: 'running',
    stage: 'backend',
    fails: {},
    handoffs: { eventAt: minsAgo(5).toISOString() },
    approvedCommit: null,
    landedCommit: null,
    landedAt: null,
    inBetaAt: null,
    runtime: null,
    checkedAt: null,
    ...over,
  };
}

function makeProjectRow(id: string, over: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id,
    burrowId: 'brw_1',
    title: `Project ${id}`,
    planId: null,
    conversationId: 'cnv_proj',
    threadRootId: `msg_${id}`,
    agentId: 'prn_dusty',
    personId: 'prn_person',
    connectionId: 'con_t3',
    t3ProjectId: 'mcp:proj-1',
    repo: 'acme/whombat',
    state: 'running',
    pausedWhy: null,
    pausedFrom: null,
    pausedAt: null,
    brief: {},
    fingerprint: null,
    approval: null,
    ask: null,
    sensitive: [],
    milestones: [makeMilestone('stp_1')],
    decisions: [],
    questions: [],
    nudges: 0,
    day: null,
    createdAt: hoursAgo(2),
    updatedAt: minsAgo(5),
    endedAt: null,
    ...over,
  };
}

function makeDeployment(over: Partial<Deployment> = {}): Deployment {
  return {
    id: 'dpl_1',
    environment: 'Staging',
    service: 'web',
    status: 'succeeded',
    how: 'cli',
    repo: 'acme/whombat',
    ref: 'main',
    sha: 'aaaaaaa111111111111111111111111111111111',
    url: 'https://staging.example.com',
    summary: 'Deployed web',
    byId: 'prn_dusty',
    runId: null,
    conversationId: null,
    messageId: null,
    previousId: null,
    createdAt: hoursAgo(2).toISOString(),
    ...over,
  };
}

describe('titles, URLs and paths', () => {
  it('cleans titles to plain single-line strings within 1–300 chars', () => {
    expect(plainTitle('  Hello\n\tworld  ')).toBe('Hello world');
    expect(plainTitle('   \n  ')).toBeNull();
    const long = 'word '.repeat(90);
    const clipped = plainTitle(long);
    expect(clipped).not.toBeNull();
    expect((clipped as string).length).toBeLessThanOrEqual(TITLE_MAX);
    expect(clipped?.endsWith('…')).toBe(true);

    expect(
      plainChangeTitle(null, "Merge branch 't3/fix-login': fix(auth): handle expired sessions (#42)"),
    ).toBe('Handle expired sessions');
    expect(plainChangeTitle('feat: invoice PDF export (#19)', 'Merge pull request #19 from acme/pdf')).toBe(
      'Invoice PDF export',
    );
    expect(plainWorkTitle('Dusty - Fix Settle in Feedback')).toBe('Fix Settle in Feedback');
    expect(plainWorkTitle('Dusty - ')).toBe('Dusty -');
  });

  it('keeps only reliable absolute http(s) URLs and excludes GitHub code hosts from tryUrl', () => {
    expect(reliableUrl('https://github.com/acme/app/pull/12')).toBe('https://github.com/acme/app/pull/12');
    expect(reliableUrl('/projects/cdp_1')).toBeNull();
    expect(reliableUrl('javascript:alert(1)')).toBeNull();
    expect(reliableUrl('not a url')).toBeNull();

    expect(reliableTryUrl('https://staging.example.com/app')).toBe('https://staging.example.com/app');
    expect(reliableTryUrl('https://acme.github.io/demo')).toBe('https://acme.github.io/demo');
    expect(reliableTryUrl('https://github.com/acme/app/actions/runs/99')).toBeNull();
    expect(reliableTryUrl('https://github.fake.whombat.local/acme/app/commit/abc1234')).toBeNull();
  });

  it('recognises specific source paths and excludes boilerplate or broad folders', () => {
    expect(isSpecificCodePath('apps/server/src/code-projects/insights.ts')).toBe(true);
    expect(isSpecificCodePath('apps/server/src/finance')).toBe(true);
    expect(isSpecificCodePath('src/billing')).toBe(true);
    expect(isSpecificCodePath('apps/server')).toBe(false);
    expect(isSpecificCodePath('apps/server/src')).toBe(false);
    expect(isSpecificCodePath('docs/changelog.md')).toBe(false);
    expect(isSpecificCodePath('apps/server/src/i18n/en.ts')).toBe(false);
    expect(isSpecificCodePath('apps/server/src/code-projects/insights.test.ts')).toBe(false);
    expect(isSpecificCodePath('apps/server/src/db/schema/index.ts')).toBe(false);
  });

  it('matches topic similarity with high precision and resists generic false positives', () => {
    expect(
      titlesMatchStrongly(topicProfile('Fix OAuth token refresh'), topicProfile('OAuth token refresh race')),
    ).toBe(true);
    expect(
      titlesMatchStrongly(
        topicProfile('Home dashboard scroll'),
        topicProfile('Home dashboard lighting automation'),
      ),
    ).toBe(false);
    expect(
      ideaCoverageScore(
        topicProfile('Add billing PDF export, VAT summary, and email scheduler'),
        topicProfile('Fix billing PDF export'),
      ),
    ).toBe(0);
    expect(
      ideaCoverageScore(
        topicProfile('Add keyboard shortcuts for inbox'),
        topicProfile('Fix keyboard shortcuts crash'),
      ),
    ).toBe(0);
    expect(
      ideaCoverageScore(
        topicProfile('Add dark mode contrast'),
        topicProfile('Fix dark mode contrast on settings'),
      ),
    ).toBeGreaterThan(0);
  });
});

describe('shipping history', () => {
  it('distinguishes waiting_beta, beta, and landed accurately on a Beta project', () => {
    const { history } = buildProjectInsights(
      baseInput({
        changes: [
          // Newer runtime change not in Beta yet -> waiting_beta.
          makeChange({
            sha: '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'feat: star favorite projects',
            prNumber: 101,
            prTitle: 'feat: star favorite projects',
            landedAt: hoursAgo(1),
            runtime: true,
            betaAt: null,
          }),
          // Newer non-runtime (docs/mobile) change -> landed, never waiting_beta.
          makeChange({
            sha: '2222222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'docs: clarify setup guide',
            landedAt: hoursAgo(2),
            runtime: false,
            betaAt: null,
          }),
          // Change that reached Beta -> beta, dated by betaAt.
          makeChange({
            sha: '3333333aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: inbox scroll jump',
            landedAt: hoursAgo(5),
            runtime: true,
            betaAt: hoursAgo(3),
          }),
          // Older undated runtime change that landed before a newer Beta change -> landed, not waiting_beta.
          makeChange({
            sha: '4444444aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: older backup check',
            landedAt: daysAgo(2),
            runtime: true,
            betaAt: null,
          }),
          // Change with runtime=null and non-runtime paths -> landed.
          makeChange({
            sha: '5555555aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'docs: architecture note',
            landedAt: minsAgo(30),
            runtime: null,
            paths: ['docs/architecture/software-work.md'],
            betaAt: null,
          }),
          // Change with runtime=null and runtime paths (newer than latest Beta) -> waiting_beta.
          makeChange({
            sha: '6666666aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'server: speed up search index',
            landedAt: minsAgo(20),
            runtime: null,
            paths: ['apps/server/src/search/query.ts'],
            betaAt: null,
          }),
        ],
      }),
    );

    const byTitle = new Map(history.map((h) => [h.title, h]));
    expect(byTitle.get('Star favorite projects')).toMatchObject({
      stage: 'waiting_beta',
      url: 'https://github.com/acme/whombat/pull/101',
    });
    expect(byTitle.get('Clarify setup guide')?.stage).toBe('landed');
    expect(byTitle.get('Inbox scroll jump')).toMatchObject({
      stage: 'beta',
      at: hoursAgo(3).toISOString(),
      url: 'https://github.com/acme/whombat/commit/3333333aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
    expect(byTitle.get('Older backup check')?.stage).toBe('landed');
    expect(byTitle.get('Architecture note')?.stage).toBe('landed');
    expect(byTitle.get('Server: speed up search index')?.stage).toBe('waiting_beta');

    // Strictly newest first.
    for (let i = 1; i < history.length; i++) {
      const prev = history[i - 1];
      const curr = history[i];
      expect(prev && curr && Date.parse(prev.at) >= Date.parse(curr.at)).toBe(true);
    }
  });

  it('uses milestone Beta hints, keeps betaAt within 30 days, and drops waiting_beta past 7 days', () => {
    const hintedSha = '7777777aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const { history } = buildProjectInsights(
      baseInput({
        changes: [
          // Landed 32 days ago but reached Beta 29 days ago -> still inside 30-day history window as beta.
          makeChange({
            sha: '8888888aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'Shipped right before window',
            landedAt: daysAgo(32),
            runtime: true,
            betaAt: daysAgo(29),
          }),
          // Landed 32 days ago with no Beta date -> outside 30-day window.
          makeChange({
            sha: '8888889aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'Too old to show',
            landedAt: daysAgo(32),
            runtime: false,
            betaAt: null,
          }),
          // Landed 9 days ago with runtime=true and no betaAt -> past 7-day Beta wait window, so landed.
          makeChange({
            sha: '8888890aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'Past beta wait window',
            landedAt: daysAgo(9),
            runtime: true,
            betaAt: null,
          }),
          // repo_changes.betaAt not filled yet, but matching project milestone recorded inBetaAt -> beta.
          makeChange({
            sha: hintedSha,
            title: 'Milestone confirmed in beta',
            landedAt: hoursAgo(3),
            runtime: true,
            betaAt: null,
          }),
          // Unknown runtime and no paths -> landed (never guesses waiting_beta).
          makeChange({
            sha: '8888891aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'Unknown runtime files',
            landedAt: hoursAgo(1),
            runtime: null,
            paths: null,
            betaAt: null,
          }),
        ],
        openProjects: [
          makeProjectRow('prj_hint', {
            milestones: [
              makeMilestone('stp_hint', {
                state: 'in_beta',
                landedCommit: hintedSha,
                landedAt: hoursAgo(3).toISOString(),
                inBetaAt: hoursAgo(2).toISOString(),
                runtime: true,
              }),
            ],
          }),
        ],
      }),
    );

    const byTitle = new Map(history.map((h) => [h.title, h]));
    expect(byTitle.get('Shipped right before window')?.stage).toBe('beta');
    expect(byTitle.has('Too old to show')).toBe(false);
    expect(byTitle.get('Past beta wait window')?.stage).toBe('landed');
    expect(byTitle.get('Milestone confirmed in beta')).toMatchObject({
      stage: 'beta',
      at: hoursAgo(2).toISOString(),
    });
    expect(byTitle.get('Unknown runtime files')?.stage).toBe('landed');
  });

  it('deduplicates same PR number across commits and falls back to page.done when repo changes are empty', () => {
    const { history } = buildProjectInsights(
      baseInput({
        changes: [
          makeChange({
            sha: 'aaa0001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            prNumber: 55,
            prTitle: 'feat: quick reply bar',
            landedAt: hoursAgo(4),
            runtime: true,
            betaAt: null,
          }),
          makeChange({
            sha: 'aaa0002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            prNumber: 55,
            prTitle: 'feat: quick reply bar',
            landedAt: hoursAgo(3),
            runtime: true,
            betaAt: hoursAgo(1),
          }),
        ],
      }),
    );
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ title: 'Quick reply bar', stage: 'beta' });

    const fallback = buildProjectInsights(
      baseInput({
        page: basePage({
          done: [
            {
              at: hoursAgo(1).toISOString(),
              kind: 'beta',
              title: 'Fallback beta item',
              url: 'https://github.com/acme/whombat/commit/abcdef1',
            },
            { at: hoursAgo(2).toISOString(), kind: 'settled', title: 'Settled thread', url: null },
          ],
        }),
      }),
    );
    expect(fallback.history).toEqual([
      {
        title: 'Fallback beta item',
        at: hoursAgo(1).toISOString(),
        url: 'https://github.com/acme/whombat/commit/abcdef1',
        stage: 'beta',
        tryUrl: null,
      },
    ]);
  });

  it('never marks changes as beta or waiting_beta on non-Beta projects or past the running build', () => {
    const nonBeta = buildProjectInsights(
      baseInput({
        page: basePage({
          project: {
            id: 'cdp_2',
            t3ProjectId: 'mcp:proj-2',
            name: 'Site',
            repo: 'acme/site',
            beta: false,
            url: null,
            alsoIn: [],
          },
        }),
        changes: [
          makeChange({
            sha: 'aaaaaaa111111111111111111111111111111111',
            repo: 'acme/site',
            title: 'Add pricing page',
            runtime: true,
            betaAt: hoursAgo(1),
          }),
        ],
      }),
    );
    expect(nonBeta.history[0]?.stage).toBe('landed');

    // On a Beta project, a commit already matching the running buildSha is not waiting_beta.
    const runningBuild = buildProjectInsights(
      baseInput({
        buildSha: 'bbbbbbb222222222222222222222222222222222',
        changes: [
          makeChange({
            sha: 'bbbbbbb222222222222222222222222222222222',
            title: 'Already running commit',
            landedAt: hoursAgo(1),
            runtime: true,
            betaAt: null,
          }),
        ],
      }),
    );
    expect(runningBuild.history[0]?.stage).toBe('landed');
  });

  it('deduplicates repo changes, page.done, and finished projects while keeping distinct project results', () => {
    const sha = 'ccccccc333333333333333333333333333333333';
    const { history } = buildProjectInsights(
      baseInput({
        page: basePage({
          done: [
            // Same commit as repo_changes -> must not appear twice.
            {
              at: hoursAgo(2).toISOString(),
              kind: 'landed',
              title: 'Dark mode contrast',
              url: `https://github.com/acme/whombat/commit/${sha}`,
            },
            // Settled threads are tidying, not shipping history.
            {
              at: hoursAgo(1).toISOString(),
              kind: 'settled',
              title: '3 threads settled',
              url: null,
            },
            // Same finished project as finishedOnT3 -> must appear once.
            {
              at: hoursAgo(3).toISOString(),
              kind: 'finished',
              title: 'Projects place overhaul',
              url: null,
            },
          ],
        }),
        changes: [
          makeChange({
            sha,
            title: 'fix: dark mode contrast',
            prNumber: 77,
            prTitle: 'fix: dark mode contrast',
            landedAt: hoursAgo(2),
            runtime: true,
            betaAt: null,
          }),
        ],
        finishedProjects: [
          // Duplicates the single landed PR above -> suppressed in favor of the richer change entry.
          { id: 'prj_dup', title: 'Fix dark mode contrast', endedAt: hoursAgo(2) },
          // Distinct multi-step project result -> included as finished.
          { id: 'prj_big', title: 'Projects place overhaul', endedAt: hoursAgo(3) },
        ],
      }),
    );

    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ title: 'Dark mode contrast', stage: 'waiting_beta' });
    expect(history[1]).toMatchObject({
      title: 'Projects place overhaul',
      stage: 'finished',
      url: null,
      tryUrl: null,
    });
  });

  it('attaches tryUrl only from succeeded recorded deployments matching repo and SHA, and caps history at 100', () => {
    const changes = Array.from({ length: 120 }, (_, i) =>
      makeChange({
        sha: `${String(i + 1).padStart(7, '0')}${'a'.repeat(33)}`,
        title: `Ship change number ${i + 1}`,
        landedAt: new Date(NOW.getTime() - (i + 1) * 3_600_000),
        runtime: false,
      }),
    );
    const { history } = buildProjectInsights(
      baseInput({
        changes,
        deployments: [
          // Matching succeeded recorded deploy by short SHA prefix -> attached.
          makeDeployment({ sha: '0000001', url: 'https://preview.example.com/v1' }),
          // GitHub Actions run URL -> ignored.
          makeDeployment({
            id: 'dpl_2',
            how: 'github_actions',
            sha: '0000002',
            url: 'https://github.com/acme/whombat/actions/runs/555',
          }),
          // Failed deploy -> ignored.
          makeDeployment({
            id: 'dpl_3',
            status: 'failed',
            sha: '0000003',
            url: 'https://broken.example.com',
          }),
          // Different repository -> ignored.
          makeDeployment({
            id: 'dpl_4',
            repo: 'other/repo',
            sha: '0000004',
            url: 'https://other.example.com',
          }),
        ],
      }),
    );

    expect(history).toHaveLength(HISTORY_MAX);
    expect(history[0]?.tryUrl).toBe('https://preview.example.com/v1');
    expect(history[1]?.tryUrl).toBeNull();
    expect(history[2]?.tryUrl).toBeNull();
    expect(history[3]?.tryUrl).toBeNull();
  });
});

describe('proactive signals', () => {
  it('detects duplicate work by title, branch, paths and PR files, while ignoring subagent helpers', () => {
    const parent = makeCard('t_parent', {
      title: 'Fix OAuth token refresh',
      branch: 't3/oauth-refresh',
    });
    const helper = makeCard('t_helper', {
      title: 'Fix OAuth token refresh tests',
      origin: 'other_agent',
      parentThreadId: 't_parent',
      branch: 't3/oauth-refresh',
    });
    const duplicate = makeCard('t_dup', {
      title: 'OAuth token refresh race',
      branch: 't3/other-branch',
    });
    const prA = makeCard('t_pra', {
      title: 'Rewrite chart layout',
      branch: 't3/chart-a',
      pullRequest: { number: 11, url: 'https://github.com/acme/whombat/pull/11', state: 'open' },
    });
    const prB = makeCard('t_prb', {
      title: 'Adjust tooltip anchors',
      branch: 't3/chart-b',
      pullRequest: { number: 12, url: 'https://github.com/acme/whombat/pull/12', state: 'open' },
    });
    const openPrs: InsightOpenPr[] = [
      { number: 11, branch: 't3/chart-a', draft: false, files: ['apps/web/src/charts/Axis.tsx'], checks: [] },
      { number: 12, branch: 't3/chart-b', draft: false, files: ['apps/web/src/charts/Axis.tsx'], checks: [] },
    ];

    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          work: { dusty: [], handed: [parent], own: [helper, duplicate, prA, prB], ownMore: 0, chat: [] },
        }),
        openPrs,
      }),
    );

    const overlaps = signals.filter((s) => s.kind === 'overlap');
    expect(overlaps).toHaveLength(2);
    expect(
      overlaps.some(
        (s) => s.titles.includes('Fix OAuth token refresh') && s.titles.includes('OAuth token refresh race'),
      ),
    ).toBe(true);
    // Helper under its parent must not appear as duplicate work.
    expect(overlaps.every((s) => !s.titles.includes('Fix OAuth token refresh tests'))).toBe(true);
    expect(
      overlaps.some(
        (s) => s.titles.includes('Rewrite chart layout') && s.titles.includes('Adjust tooltip anchors'),
      ),
    ).toBe(true);
  });

  it('detects specific project path overlap and identical-title duplicates, while ignoring broad paths and merged work', () => {
    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          work: {
            dusty: [
              makeProjectWork('prj_p1', { title: 'Reconcile ledger entries' }),
              makeProjectWork('prj_p2', { title: 'Export VAT statement' }),
              // Already landed waiting for Beta -> not concurrent active overlap.
              makeProjectWork('prj_beta', { title: 'Duplicate login fix', phase: 'beta', steps: 1, done: 1 }),
            ],
            handed: [],
            own: [
              makeCard('t_same_1', { title: 'Duplicate login fix', branch: 't3/a' }),
              makeCard('t_same_2', { title: 'Duplicate login fix', branch: 't3/b' }),
            ],
            ownMore: 0,
            chat: [],
          },
        }),
        openProjects: [
          makeProjectRow('prj_p1', {
            title: 'Reconcile ledger entries',
            milestones: [makeMilestone('stp_p1', { paths: ['apps/server/src/finance/ledger'] })],
          }),
          makeProjectRow('prj_p2', {
            title: 'Export VAT statement',
            milestones: [makeMilestone('stp_p2', { paths: ['apps/server/src/finance/ledger/export.ts'] })],
          }),
        ],
      }),
    );

    const overlaps = signals.filter((s) => s.kind === 'overlap');
    expect(overlaps).toContainEqual({
      kind: 'overlap',
      titles: ['Export VAT statement', 'Reconcile ledger entries'],
    });
    expect(overlaps).toContainEqual({
      kind: 'overlap',
      titles: ['Duplicate login fix', 'Duplicate login fix'],
    });
  });

  it('detects stalled work accurately without flagging capped, queued-for-repo, or fresh-activity items', () => {
    const stalledProject = makeProjectRow('prj_stalled', {
      title: 'Migrate billing webhook',
      state: 'paused',
      pausedWhy: 'stalled',
    });
    const cappedProject = makeProjectRow('prj_capped', {
      title: 'Capped refactor',
      state: 'running',
      milestones: [
        makeMilestone('stp_cap', {
          handoffs: { eventAt: hoursAgo(4).toISOString(), launchCappedDay: NOW.toISOString().slice(0, 10) },
        }),
      ],
    });
    const stalledThread = makeCard('t_stalled', {
      title: 'Sync mail cursor',
      status: 'working',
      activityAt: hoursAgo(3).toISOString(),
    });
    // Old thread creation time, but fresh activityAt -> NOT stalled.
    const activeOldThread = makeCard('t_fresh', {
      title: 'Freshly resumed thread',
      status: 'working',
      since: daysAgo(5).toISOString(),
      activityAt: minsAgo(15).toISOString(),
    });
    const stalledHanded = makeCard('t_handed', {
      title: 'Abandoned handed branch',
      state: 'handed',
      status: 'idle',
      handedAt: hoursAgo(30).toISOString(),
    });

    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          work: {
            dusty: [
              makeProjectWork('prj_stalled', {
                title: 'Migrate billing webhook',
                state: 'paused',
                control: 'tryAgain',
              }),
              makeProjectWork('prj_capped', { title: 'Capped refactor', state: 'running', live: false }),
            ],
            handed: [stalledHanded],
            own: [stalledThread, activeOldThread],
            ownMore: 0,
            chat: [],
          },
        }),
        openProjects: [stalledProject, cappedProject],
      }),
    );

    const stalledTitles = signals.filter((s) => s.kind === 'stalled').flatMap((s) => s.titles);
    expect(stalledTitles).toEqual(
      expect.arrayContaining(['Migrate billing webhook', 'Sync mail cursor', 'Abandoned handed branch']),
    );
    expect(stalledTitles).not.toContain('Capped refactor');
    expect(stalledTitles).not.toContain('Freshly resumed thread');
  });

  it('detects repeatedly failing work across projects, threads, handoffs, and repeated stopped tries', () => {
    const failingProject = makeProjectRow('prj_fail', {
      title: 'Harden passkey verification',
      state: 'paused',
      pausedWhy: 'tries',
    });
    const retryThread = makeCard('t_retry', {
      title: 'Fix CI flake in backup runner',
      state: 'handed',
      status: 'working',
    });
    const threadRecords: InsightThreadRecord[] = [
      {
        threadId: 't_retry',
        title: 'Fix CI flake in backup runner',
        origin: 'person',
        state: 'handed',
        parentThreadId: null,
        workKind: null,
        sends: [
          { at: hoursAgo(4).toISOString(), intent: 'fix_checks', by: 'dusty' },
          { at: hoursAgo(2).toISOString(), intent: 'fix_checks', by: 'dusty' },
        ],
        settledAt: null,
        quietReason: null,
        quietSince: null,
        updatedAt: hoursAgo(2),
      },
      {
        threadId: 't_stop_1',
        title: 'Migrate vault cipher format',
        origin: 'person',
        state: 'shown',
        parentThreadId: null,
        workKind: null,
        sends: [],
        settledAt: null,
        quietReason: 'stopped',
        quietSince: daysAgo(2),
        updatedAt: daysAgo(2),
      },
      {
        threadId: 't_stop_2',
        title: 'Vault cipher format migration',
        origin: 'person',
        state: 'shown',
        parentThreadId: null,
        workKind: null,
        sends: [],
        settledAt: null,
        quietReason: 'stopped',
        quietSince: daysAgo(1),
        updatedAt: daysAgo(1),
      },
    ];
    const failingHandoff: Handoff = {
      id: 't_chat_fail',
      to: 't3code',
      conversationId: 'cnv_dm',
      rootId: 'msg_root_1',
      agentId: 'prn_dusty',
      title: 'Repair webhook signature',
      state: 'checks',
      since: hoursAgo(1).toISOString(),
      endedAt: null,
      outcome: null,
      steps: [],
      asks: null,
      pullRequests: [],
      program: null,
      url: null,
      stage: 'checks',
      checks: {
        runs: [{ name: 'typecheck', state: 'failed', url: null }],
        failing: 'typecheck',
        attempts: 3,
      },
    };

    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          work: {
            dusty: [
              makeProjectWork('prj_fail', {
                title: 'Harden passkey verification',
                state: 'paused',
                control: 'tryAgain',
              }),
            ],
            handed: [retryThread],
            own: [],
            ownMore: 0,
            chat: [
              {
                kind: 'handoff',
                title: 'Repair webhook signature',
                conversationId: 'cnv_dm',
                rootId: 'msg_root_1',
                label: 'Checks',
                stage: 'checks',
                live: true,
                needsYou: false,
                since: hoursAgo(1).toISOString(),
              },
            ],
          },
        }),
        openProjects: [failingProject],
        threads: threadRecords,
        handoffs: [failingHandoff],
      }),
    );

    const repeatedTitles = signals.filter((s) => s.kind === 'repeated').flatMap((s) => s.titles);
    expect(repeatedTitles).toEqual(
      expect.arrayContaining([
        'Harden passkey verification',
        'Fix CI flake in backup runner',
        'Repair webhook signature',
        'Vault cipher format migration',
      ]),
    );
    // Repeatedly failing items must not also emit stalled or almost.
    expect(signals.filter((s) => s.kind === 'stalled' || s.kind === 'almost')).toHaveLength(0);
  });

  it('detects ideas likely already shipped by commit title or changelog text', () => {
    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          ideas: [
            {
              projectId: 'prj_idea_1',
              title: 'Dark mode contrast on settings',
              state: 'interview',
              drafted: false,
              planId: null,
              stepId: null,
              approvalNumber: null,
              conversationId: 'cnv_proj',
              rootId: 'msg_i1',
              at: daysAgo(5).toISOString(),
            },
            {
              projectId: 'prj_idea_2',
              title: 'Remember last opened settings tab',
              state: 'roadmap',
              drafted: true,
              planId: 'pln_2',
              stepId: 'stp_2',
              approvalNumber: null,
              conversationId: 'cnv_proj',
              rootId: 'msg_i2',
              at: daysAgo(4).toISOString(),
            },
            {
              projectId: 'prj_idea_3',
              title: 'Build native Apple Watch companion app',
              state: 'interview',
              drafted: false,
              planId: null,
              stepId: null,
              approvalNumber: null,
              conversationId: 'cnv_proj',
              rootId: 'msg_i3',
              at: daysAgo(3).toISOString(),
            },
          ],
        }),
        changes: [
          makeChange({
            sha: 'ddddddd111111111111111111111111111111111',
            title: 'fix: dark mode contrast on settings',
            landedAt: daysAgo(1),
            betaAt: hoursAgo(12),
          }),
          makeChange({
            sha: 'eeeeeee222222222222222222222222222222222',
            title: 'Tidy settings layout',
            whatsNew: 'Settings now remember the tab you opened last.',
            landedAt: daysAgo(2),
            runtime: false,
          }),
        ],
      }),
    );

    const covered = signals.filter((s) => s.kind === 'covered');
    expect(covered).toHaveLength(2);
    expect(covered).toContainEqual({ kind: 'covered', titles: ['Dark mode contrast on settings'] });
    expect(covered).toContainEqual({
      kind: 'covered',
      titles: ['Remember last opened settings tab', 'Tidy settings layout'],
    });
  });

  it('detects nearly complete jobs and excludes draft PRs or jobs with failing checks', () => {
    const landingProject = makeProjectWork('prj_land', {
      title: 'Speed up unread counts',
      steps: 3,
      done: 2,
      phase: 'landing',
    });
    const failingChecksProject = makeProjectWork('prj_red', {
      title: 'Refactor calendar sync',
      steps: 1,
      done: 0,
      phase: 'checks',
      checks: [{ name: 'unit', state: 'failed' }],
    });
    const greenPrThread = makeCard('t_green', {
      title: 'Polish mobile tab bar',
      stage: 'checks',
      branch: 't3/tab-bar',
      pullRequest: { number: 44, url: 'https://github.com/acme/whombat/pull/44', state: 'open' },
    });
    const draftPrThread = makeCard('t_draft', {
      title: 'Draft voice notes',
      stage: 'checks',
      branch: 't3/draft-voice',
      pullRequest: { number: 45, url: 'https://github.com/acme/whombat/pull/45', state: 'open' },
    });
    // Thread that retried checks twice earlier, but whose open PR checks have now passed -> almost, not repeated.
    const recoveredThread = makeCard('t_recovered', {
      title: 'Fix receipt OCR timeouts',
      state: 'handed',
      stage: 'checks',
      branch: 't3/ocr-timeouts',
      pullRequest: { number: 46, url: 'https://github.com/acme/whombat/pull/46', state: 'open' },
    });

    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          work: {
            dusty: [landingProject, failingChecksProject],
            handed: [recoveredThread],
            own: [greenPrThread, draftPrThread],
            ownMore: 0,
            chat: [],
          },
        }),
        threads: [
          {
            threadId: 't_recovered',
            title: 'Fix receipt OCR timeouts',
            origin: 'person',
            state: 'handed',
            parentThreadId: null,
            workKind: null,
            sends: [
              { at: hoursAgo(4).toISOString(), intent: 'fix_checks', by: 'dusty' },
              { at: hoursAgo(2).toISOString(), intent: 'fix_checks', by: 'dusty' },
            ],
            settledAt: null,
            quietReason: null,
            quietSince: null,
            updatedAt: hoursAgo(1),
          },
        ],
        openPrs: [
          { number: 44, branch: 't3/tab-bar', draft: false, files: [], checks: ['passed', 'skipped'] },
          { number: 45, branch: 't3/draft-voice', draft: true, files: [], checks: ['passed'] },
          { number: 46, branch: 't3/ocr-timeouts', draft: false, files: [], checks: ['passed'] },
        ],
      }),
    );

    const almostTitles = signals.filter((s) => s.kind === 'almost').flatMap((s) => s.titles);
    expect(almostTitles).toEqual([
      'Speed up unread counts',
      'Fix receipt OCR timeouts',
      'Polish mobile tab bar',
    ]);
    expect(signals.filter((s) => s.kind === 'repeated')).toHaveLength(0);
  });

  it('detects recurring bugs by topic or 3-fix file hotspot, and ignores unrelated fixes or concurrent active-only work', () => {
    const { signals } = buildProjectInsights(
      baseInput({
        changes: [
          // Recurring topic bug fixes (2 fixes).
          makeChange({
            sha: '1000001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: OAuth token refresh crash',
            kind: 'fix',
            landedAt: daysAgo(5),
            paths: ['apps/server/src/auth/oauth.ts'],
          }),
          makeChange({
            sha: '1000002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: OAuth token refresh loop',
            kind: 'fix',
            landedAt: daysAgo(1),
            paths: ['apps/server/src/auth/oauth.ts'],
          }),
          // File hotspot (3 distinct fixes to the same specific file with varied wording).
          makeChange({
            sha: '2000001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: duplicate ledger rows',
            kind: 'fix',
            landedAt: daysAgo(10),
            paths: ['apps/server/src/finance/bank-sync.ts'],
          }),
          makeChange({
            sha: '2000002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: missing cursor rewind',
            kind: 'fix',
            landedAt: daysAgo(6),
            paths: ['apps/server/src/finance/bank-sync.ts'],
          }),
          makeChange({
            sha: '2000003aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: stale balance totals',
            kind: 'fix',
            landedAt: daysAgo(2),
            paths: ['apps/server/src/finance/bank-sync.ts'],
          }),
          // Only 2 unrelated fixes to a shared file -> must NOT trigger recurring.
          makeChange({
            sha: '3000001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: button alignment on header',
            kind: 'fix',
            landedAt: daysAgo(4),
            paths: ['apps/web/src/shell/Layout.tsx'],
          }),
          makeChange({
            sha: '3000002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: keyboard shortcut focus',
            kind: 'fix',
            landedAt: daysAgo(3),
            paths: ['apps/web/src/shell/Layout.tsx'],
          }),
        ],
      }),
    );

    const recurring = signals.filter((s) => s.kind === 'recurring');
    expect(recurring).toHaveLength(2);
    expect(recurring[0]?.titles).toEqual([
      'Stale balance totals',
      'Missing cursor rewind',
      'Duplicate ledger rows',
    ]);
    expect(recurring[1]?.titles).toEqual(['OAuth token refresh loop', 'OAuth token refresh crash']);
  });

  it('catches active bugfix repeating a landed fix, and ignores active-only pairs or sweeping commits', () => {
    const manyFiles = Array.from({ length: 18 }, (_, i) => `apps/server/src/mod/file${i}.ts`);
    const { signals } = buildProjectInsights(
      baseInput({
        changes: [
          makeChange({
            sha: '5000001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: push token renewal race',
            kind: 'fix',
            landedAt: daysAgo(4),
          }),
          // Sweeping 18-file fix should not link an unrelated fix via a shared file.
          makeChange({
            sha: '5000002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: strict null lint sweep',
            kind: 'fix',
            landedAt: daysAgo(3),
            paths: manyFiles,
          }),
          makeChange({
            sha: '5000003aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: mail parser encoding',
            kind: 'fix',
            landedAt: daysAgo(2),
            paths: ['apps/server/src/mod/file0.ts'],
          }),
        ],
        openProjects: [
          makeProjectRow('prj_bug_again', {
            title: 'Fix push token renewal timeout',
            milestones: [makeMilestone('stp_b1', { stages: ['bugfix'] })],
          }),
          // Two active bugfixes with zero prior landed fixes -> NOT recurring.
          makeProjectRow('prj_conc_1', {
            title: 'Fix audio waveform glitch',
            milestones: [makeMilestone('stp_c1', { stages: ['bugfix'] })],
          }),
          makeProjectRow('prj_conc_2', {
            title: 'Fix audio waveform flicker',
            milestones: [makeMilestone('stp_c2', { stages: ['bugfix'] })],
          }),
        ],
      }),
    );

    const recurring = signals.filter((s) => s.kind === 'recurring');
    expect(recurring).toHaveLength(1);
    expect(recurring[0]?.titles).toEqual(['Fix push token renewal timeout', 'Push token renewal race']);
  });

  it('caps total signals at 10 while guaranteeing every detected kind gets represented', () => {
    const dusty = Array.from({ length: 8 }, (_, i) =>
      makeProjectWork(`prj_almost_${i}`, {
        title: `Nearly finished task ${i}`,
        steps: 2,
        done: 1,
        phase: 'landing',
      }),
    );
    const stalled = makeProjectWork('prj_stalled', {
      title: 'Stalled migration job',
      state: 'paused',
      control: 'tryAgain',
    });
    const repeated = makeProjectWork('prj_rep', {
      title: 'Flaky webhook processor',
      state: 'paused',
      control: 'tryAgain',
    });
    const overlapA = makeCard('t_ov_a', { title: 'Redesign invoice export', branch: 't3/inv-a' });
    const overlapB = makeCard('t_ov_b', { title: 'Invoice export redesign', branch: 't3/inv-b' });

    const { signals } = buildProjectInsights(
      baseInput({
        page: basePage({
          work: {
            dusty: [...dusty, stalled, repeated],
            handed: [],
            own: [overlapA, overlapB],
            ownMore: 0,
            chat: [],
          },
          ideas: [
            {
              projectId: 'prj_cov',
              title: 'Add passkey export backup',
              state: 'interview',
              drafted: false,
              planId: null,
              stepId: null,
              approvalNumber: null,
              conversationId: 'cnv_proj',
              rootId: 'msg_cov',
              at: daysAgo(5).toISOString(),
            },
          ],
        }),
        openProjects: [
          makeProjectRow('prj_stalled', {
            title: 'Stalled migration job',
            state: 'paused',
            pausedWhy: 'stalled',
          }),
          makeProjectRow('prj_rep', {
            title: 'Flaky webhook processor',
            state: 'paused',
            pausedWhy: 'tries',
          }),
        ],
        changes: [
          makeChange({
            sha: '9000001aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'feat: passkey export backup',
            kind: 'feature',
            landedAt: daysAgo(1),
          }),
          makeChange({
            sha: '9000002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: calendar invite timezone crash',
            kind: 'fix',
            landedAt: daysAgo(3),
          }),
          makeChange({
            sha: '9000003aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            title: 'fix: calendar invite timezone offset',
            kind: 'fix',
            landedAt: daysAgo(1),
          }),
        ],
      }),
    );

    expect(signals).toHaveLength(SIGNALS_MAX);
    const kinds = new Set(signals.map((s) => s.kind));
    expect(kinds).toEqual(new Set(['repeated', 'stalled', 'overlap', 'covered', 'almost', 'recurring']));
    for (const s of signals) {
      expect(s.titles.length).toBeGreaterThanOrEqual(1);
      expect(s.titles.length).toBeLessThanOrEqual(3);
      for (const title of s.titles) {
        expect(title.length).toBeGreaterThanOrEqual(1);
        expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
      }
    }
  });
});
