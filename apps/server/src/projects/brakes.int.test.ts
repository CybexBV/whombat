/**
 * A project's brakes (docs/decisions/projects.md), against a real Postgres, a stand-in T3 Code and the in-memory
 * FakeGitHub: the switch off and a paused project start nothing, a day's launches are capped, three failed tries stop
 * the milestone and ask the person, a sensitive change never lands without the person's yes on that exact commit, what
 * landed must be the approved commit with only a landing's own additions, and a sign-in that ended pauses the project
 * and says so. Postgres because each step is a commit.
 */
import { api, buildPath } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPlan, startPlanStep } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  burrows,
  catalogConnections,
  messages,
  plans,
  projectLaunches,
  projects,
  vaultNetworks,
} from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { createProject, launchSent, resumeProject } from './commands';
import { landNow } from './gate';
import { launchProjectThread } from './launch';
import { DAY_CAPS, LANDED_MARK, newMilestone } from './record';
import { projectsPass } from './sweep';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.brakes.test': '192.168.96.10' };
const REPO = 'CybexBV/whombat';
const MIGRATIONS = 'apps/server/src/db/migrations/';

let t3: T3CodeStub;
let connectionId = '';
const db = () => t.services.db;

function fake() {
  const f = t.services.github.fake;
  if (!f) throw new Error('no FakeGitHub');
  return f;
}

beforeAll(async () => {
  t3 = await startT3Code();
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.96.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_brakes_test',
      cidr: '192.168.96.0/24',
      ports: [t3.port],
      note: 'T3',
      addedAt: t.services.clock(),
    });
  const { cookie } = await sessionFor(t.services, IDS.mara);
  await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://t3.brakes.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  const [row] = await db()
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.catalogId, 't3code'));
  connectionId = row?.id ?? '';
  await db().update(burrows).set({ projects: true }).where(eq(burrows.id, t.burrowId));
  await fake().addRepo({ fullName: REPO, defaultBranch: 'main' });
  await fake().simulateCommitOn({ repo: REPO, branch: 'main', message: 'Start', files: ['README.md'] });
});

afterEach(async () => {
  // Each test's project ends with it: the pass drives every running project.
  await db()
    .update(projects)
    .set({ state: 'withdrawn', endedAt: t.services.clock() })
    .where(isNull(projects.endedAt));
});

afterAll(async () => {
  await t3?.close();
});

/** A running project whose roadmap the person approved, its milestones queued. */
async function approvedProject(steps = 1) {
  const made = await t.commit(IDS.dusty, createProject, {
    title: 'Invoice export',
    conversationId: IDS.dmDusty,
    threadRootId: null,
  });
  if (made.status !== 'ok') throw new Error('no project');
  const plan = await t.commit(IDS.dusty, createPlan, {
    conversationId: IDS.dmDusty,
    title: 'Roadmap',
    steps: Array.from({ length: steps }, (_, i) => ({ title: `Milestone ${i + 1}` })),
  });
  if (plan.status !== 'ok') throw new Error('no plan');
  const [planRow] = await db().select().from(plans).where(eq(plans.id, plan.result.planId));
  const milestones = (planRow?.steps ?? []).map((s, i, all) =>
    newMilestone({
      stepId: s.id,
      stages: ['backend'],
      doneCheck: 'It works',
      dependsOn: i > 0 ? (all[i - 1]?.id ?? null) : null,
    }),
  );
  await db()
    .update(projects)
    .set({
      planId: plan.result.planId,
      connectionId,
      t3ProjectId: 'mcp:project-1',
      repo: REPO,
      state: 'running',
      brief: { goal: 'Export invoices' },
      milestones,
      fingerprint: 'fp',
      approval: { fingerprint: 'fp', at: t.services.clock().toISOString(), by: IDS.mara },
    })
    .where(eq(projects.id, made.result.projectId));
  return {
    projectId: made.result.projectId,
    planId: plan.result.planId,
    stepIds: milestones.map((m) => m.stepId),
  };
}

async function row(id: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, id));
  if (!r) throw new Error('no project');
  return r;
}

async function leads(projectId: string) {
  return db()
    .select()
    .from(projectLaunches)
    .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')));
}

async function liveLead(projectId: string) {
  const [l] = await db()
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.kind, 'lead'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
  if (!l?.threadId) throw new Error('no lead at work');
  return l.threadId;
}

/** What Whombat posted in the person's Chat since `since` (its notices to the person). */
async function notices(since: Date) {
  const rows = await db()
    .select({ text: messages.text, authorId: messages.authorId, createdAt: messages.createdAt })
    .from(messages)
    .where(eq(messages.conversationId, IDS.dmDusty));
  return rows.filter((m) => m.authorId === IDS.dusty && m.createdAt >= since);
}

const sends = (threadId: string) =>
  t3.calls
    .filter((c) => c.name === 't3_thread_send' && c.args.threadId === threadId)
    .map((c) => String(c.args.message));

/** The default branch's newest commit. */
async function mainHead(): Promise<string> {
  const [head] = await fake().listCommits(REPO, { limit: 1 });
  if (!head) throw new Error('no main');
  return head.sha;
}

/** The review thread of a project's stage at work. */
async function reviewThread(projectId: string) {
  const [l] = await db()
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.kind, 'review'),
        eq(projectLaunches.state, 'started'),
      ),
    );
  if (!l?.threadId) throw new Error('no review at work');
  return l.threadId;
}

/** The lead hands its backend stage on; its review passes and the checks are green, so it goes to the gate. */
async function handOn(projectId: string, thread: string, commit: string) {
  t3.finish(thread, `Done.\n[whombat: stage backend done ${commit}]`);
  await projectsPass(t.services);
  t3.finish(await reviewThread(projectId), 'Fine.\n[whombat: review passed]');
  await fake().simulateCheckRun({ repo: REPO, sha: commit, name: 'ci', conclusion: 'success' });
  await projectsPass(t.services);
}

/** Someone else's landing on the default branch: their branch merged in, as the landing step does. */
async function landElsewhere(files: string[]) {
  const base = await mainHead();
  const theirs = await fake().simulateCommitOn({
    repo: REPO,
    branch: `someone-else-${Math.random()}`,
    parent: base,
    files,
  });
  return fake().simulateCommitOn({
    repo: REPO,
    branch: 'main',
    message: 'Merge someone else’s branch',
    parent: base,
    merge: theirs,
    files: [],
  });
}

/** Puts the first milestone at work, as Whombat does once the roadmap was approved: only then may it launch. */
async function firstAtWork(projectId: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, projectId));
  if (!r) throw new Error('no project');
  await db()
    .update(projects)
    .set({
      milestones: r.milestones.map((m, i) =>
        i === 0 ? { ...m, state: 'running' as const, stage: 'backend' as const } : m,
      ),
    })
    .where(eq(projects.id, projectId));
}

describe('starting nothing', () => {
  it('runs no project while projects are switched off, and refuses its launches', async () => {
    const { projectId, stepIds } = await approvedProject();
    await db().update(burrows).set({ projects: false }).where(eq(burrows.id, t.burrowId));
    try {
      await projectsPass(t.services);
      expect(await leads(projectId)).toHaveLength(0);
      const sent = await t.commit(IDS.dusty, launchSent, {
        projectId,
        milestoneId: stepIds[0] as string,
        stage: 'backend',
        attempt: 1,
        kind: 'lead',
        call: { title: 'x', message: 'y' },
      });
      expect(sent).toMatchObject({ status: 'ok', result: { status: 'paused' } });
    } finally {
      await db().update(burrows).set({ projects: true }).where(eq(burrows.id, t.burrowId));
    }
  });

  it('runs no paused project', async () => {
    const { projectId } = await approvedProject();
    await db()
      .update(projects)
      .set({ state: 'paused', pausedWhy: 'person' })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(0);
  });

  it('caps a project’s launches in a day, and counts again the next', async () => {
    const { projectId, stepIds } = await approvedProject();
    await firstAtWork(projectId);
    const launch = (attempt: number) =>
      t.commit(IDS.dusty, launchSent, {
        projectId,
        milestoneId: stepIds[0] as string,
        stage: 'backend',
        attempt,
        kind: 'review',
        call: { title: 'x', message: 'y' },
      });
    for (let n = 1; n <= DAY_CAPS.launches; n++)
      expect(await launch(n)).toMatchObject({ result: { status: 'send' } });
    expect(await launch(DAY_CAPS.launches + 1)).toMatchObject({ result: { status: 'capped' } });
    // The same launch again isn't a new one: it still goes out.
    expect(await launch(1)).toMatchObject({ result: { status: 'send' } });
    const yesterday = new Date(t.services.clock().getTime() - 86_400_000).toISOString().slice(0, 10);
    await db()
      .update(projects)
      .set({ day: { day: yesterday, launches: DAY_CAPS.launches, councils: 0, wakes: 0 } })
      .where(eq(projects.id, projectId));
    expect(await launch(DAY_CAPS.launches + 1)).toMatchObject({ result: { status: 'send' } });
  });
});

describe('tries', () => {
  it('stops a milestone after three failed tries and asks the person', async () => {
    const { projectId, stepIds } = await approvedProject();
    const since = t.services.clock();
    for (let n = 1; n <= 3; n++) {
      await projectsPass(t.services);
      expect(await leads(projectId)).toHaveLength(n);
      t3.finish(await liveLead(projectId), 'I could not get the tests to pass.');
    }
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r).toMatchObject({ state: 'paused', pausedWhy: 'tries' });
    expect(r.milestones[0]).toMatchObject({ stepId: stepIds[0], state: 'failed', fails: { backend: 3 } });
    expect(await leads(projectId)).toHaveLength(3);
    const posted = await notices(since);
    expect(posted.length).toBe(2);
    expect(posted.some((m) => m.text.includes('Started step 1'))).toBe(true);
    expect(posted.some((m) => m.text.includes('failed three times'))).toBe(true);
    // Paused: the next pass starts nothing.
    await projectsPass(t.services);
    expect(await leads(projectId)).toHaveLength(3);
  });
});

describe('landing', () => {
  it('never lands a sensitive change without the person’s yes, then lands exactly what passed', async () => {
    const { projectId, planId, stepIds } = await approvedProject();
    const step = stepIds[0] as string;
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const launch = t3.calls.find((c) => c.name === 't3_thread_launch' && c.args.clientRequestId);
    expect(String(launch?.args.message)).toContain('[whombat: stage backend done');

    // The lead pushes a branch that changes a migration, and says it is ready.
    const base = await mainHead();
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch',
      parent: base,
      message: 'Add the export',
      files: [`${MIGRATIONS}0300_export.sql`, 'apps/server/src/export.ts'],
    });
    const since = t.services.clock();
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    let r = await row(projectId);
    expect(r.ask).toMatchObject({ kind: 'sensitive', stepId: step, commit });
    expect(r.milestones[0]).toMatchObject({ state: 'gate', approvedCommit: null });
    expect((await notices(since)).length).toBe(1);
    await projectsPass(t.services);
    expect(sends(thread)).toEqual([]);

    // Only the person's Go ahead lets it land, and only that commit.
    expect(
      String(await t.commit(IDS.dusty, startPlanStep, { planId, stepId: step }).catch((e) => e)),
    ).toMatch(/person|forbidden/i);
    expect((await t.commit(IDS.mara, startPlanStep, { planId, stepId: step })).status).toBe('ok');
    await projectsPass(t.services);
    r = await row(projectId);
    expect(r.milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    expect(sends(thread)).toEqual([landNow(commit)]);

    // The default branch moves on meanwhile; Whombat notes it before the landing.
    const moved = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Someone else',
      files: ['x.ts'],
    });
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]?.handoffs.mainSeen).toBe(moved);
    expect(sends(thread)).toHaveLength(1);

    // The landing: that branch merged in, What's new on top, pushed.
    const merge = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: commit,
      merge: moved,
      message: 'Merge main',
      // A clean merge changes nothing of its own.
      files: [],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: merge,
      message: 'What’s new',
      files: ['docs/changelog.md'],
    });
    t3.finish(thread, `Landed.\n${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: landed });
    expect((await leads(projectId)).map((l) => l.state)).toEqual(['ended']);
  });

  it('accepts a landing merged the way the landing step merges: the default branch first, the branch second', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-3',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });

    // Someone else lands first; the landing step merges that into the branch, adds What's new, then merges the
    // branch into the default branch with the default branch as the first parent.
    const other = await landElsewhere(['y.ts']);
    const synced = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-3',
      parent: commit,
      merge: other,
      // A clean merge changes nothing of its own.
      files: [],
    });
    const news = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-3',
      parent: synced,
      files: ['docs/changelog.d/report.md'],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: other,
      merge: news,
      files: [],
    });
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: landed });
  });

  it('accepts a branch pushed onto the default branch as a fast-forward of exactly what passed', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const first = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-ff',
      parent: await mainHead(),
      files: ['apps/web/src/a.tsx'],
    });
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-ff',
      parent: first,
      files: ['apps/web/src/b.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    await fake().simulateFastForward({ repo: REPO, branch: 'main', to: commit });
    t3.finish(thread, `${LANDED_MARK} ${commit}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: commit });
  });

  it('counts a milestone that changes no runtime file as done once it landed, and finishes the project', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-docs',
      parent: await mainHead(),
      files: ['docs/export.md'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the docs',
      parent: await mainHead(),
      merge: commit,
      files: [],
    });
    const since = t.services.clock();
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.milestones[0]).toMatchObject({ state: 'done', landedCommit: landed });
    expect(r.state).toBe('finished');
    expect(r.endedAt).not.toBeNull();
    expect((await notices(since)).length).toBe(1);
  });

  it('pauses when a change made after the check rides along on a file the default branch changed too', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-4',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const other = await landElsewhere(['z.ts']);
    const sneaked = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-4',
      parent: commit,
      files: ['z.ts'],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: other,
      merge: sneaked,
      files: [],
    });
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
  });

  it('pauses when what the landing merged as the default branch holds a commit of the lead’s own', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-5',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const own = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Quick fix',
      files: ['apps/server/src/keys/extra.ts'],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: own,
      merge: commit,
      files: [],
    });
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
  });

  it('checks a landing whose run didn’t say what landed, rather than doing the work again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-6',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: commit,
      files: [],
    });
    t3.finish(thread, 'Landed it.');
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: landed, fails: {} });
  });

  it('pauses when what landed isn’t what was checked', async () => {
    const { projectId, stepIds } = await approvedProject();
    const step = stepIds[0] as string;
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const base = await mainHead();
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-2',
      parent: base,
      files: ['apps/web/src/export.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    expect(sends(thread)).toEqual([landNow(commit)]);
    await projectsPass(t.services);

    // The landing carries a commit nobody checked.
    const extra = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: commit,
      message: 'One more thing',
      files: ['apps/server/src/keys/extra.ts'],
    });
    const landed = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: extra,
      files: ['docs/changelog.md'],
    });
    const since = t.services.clock();
    t3.finish(thread, `${LANDED_MARK} ${landed}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
    expect(r.milestones.find((m) => m.stepId === step)).toMatchObject({
      state: 'landing',
      landedCommit: null,
    });
    expect((await notices(since)).length).toBe(1);
  });

  it('follows a landing the person let go on until it reaches the default branch, without pausing again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-7',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    // It says it landed a commit that is only on its branch so far.
    const later = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-7',
      parent: commit,
      files: ['apps/web/src/report.test.tsx'],
    });
    t3.finish(thread, `${LANDED_MARK} ${later}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    let r = await row(projectId);
    expect(r.state).toBe('running');
    expect(r.milestones[0]).toMatchObject({ state: 'landing' });
    const merged = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: later,
      files: [],
    });
    await projectsPass(t.services);
    r = await row(projectId);
    expect(r.state).toBe('running');
    // What landed is the merge that brought it to the default branch, read there.
    expect(r.milestones[0]).toMatchObject({ state: 'landed', landedCommit: merged });
  });

  it('checks what the landing merged, also when the lead names the approved commit as what landed', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-8',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    // The landing's tests failed, so a fix nobody checked went on top before it merged.
    const fix = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-8',
      parent: commit,
      files: ['apps/server/src/keys/extra.ts'],
    });
    await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: fix,
      files: [],
    });
    t3.finish(thread, `${LANDED_MARK} ${commit}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
  });

  it('checks the merge that reached the default branch, also when the lead names its branch’s last commit', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-9',
      parent: await mainHead(),
      files: ['apps/web/src/report.tsx'],
    });
    await handOn(projectId, thread, commit);
    await projectsPass(t.services);
    const news = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-9',
      parent: commit,
      files: ['docs/changelog.d/report.md'],
    });
    // The merge itself changes a file nobody checked.
    await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merge the project branch',
      parent: await mainHead(),
      merge: news,
      files: ['apps/server/src/keys/extra.ts'],
    });
    t3.finish(thread, `${LANDED_MARK} ${news}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_differs' });
  });

  it('counts a commit GitHub doesn’t have as a failed try, and tells the same lead to push it', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    t3.finish(thread, `[whombat: stage backend done ${'a'.repeat(40)}]`);
    await projectsPass(t.services);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.milestones[0]).toMatchObject({ state: 'running', fails: { backend: 1 } });
    expect(await leads(projectId)).toHaveLength(1);
    expect(sends(thread)).toHaveLength(1);
    expect(sends(thread)[0]).toContain('push it');
  });
});

describe('outside the prompt', () => {
  it('pauses when the lead put its work on the default branch before Whombat checked it, and goes on on the person’s word', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const early = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: await mainHead(),
      message: 'Pushed straight to main',
      files: ['apps/web/src/export.tsx'],
    });
    const since = t.services.clock();
    t3.finish(thread, `Done.\n[whombat: stage backend done ${early}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_early' });
    expect((await notices(since)).length).toBe(1);
    await expect(reviewThread(projectId)).rejects.toThrow('no review');

    // The person looked and lets it go on: the stage's review starts on that commit.
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    expect((await row(projectId)).state).toBe('running');
    expect(await reviewThread(projectId)).toBeTruthy();
  });

  it('lands work merged onto the default branch early once the person let it go on, without pausing again', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const commit = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'project-branch-early',
      parent: await mainHead(),
      files: ['apps/web/src/export.tsx'],
    });
    const merged = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      message: 'Merged early',
      parent: await mainHead(),
      merge: commit,
      files: [],
    });
    t3.finish(thread, `Done.\n[whombat: stage backend done ${commit}]`);
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'landed_early' });
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    t3.finish(await reviewThread(projectId), 'Fine.\n[whombat: review passed]');
    await fake().simulateCheckRun({ repo: REPO, sha: commit, name: 'ci', conclusion: 'success' });
    await projectsPass(t.services);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'landing', approvedCommit: commit });
    t3.finish(thread, `${LANDED_MARK} ${merged}]`);
    await projectsPass(t.services);
    const r = await row(projectId);
    expect(r.state).toBe('running');
    // What it changed can't be read any more, so it must reach Beta.
    expect(r.milestones[0]).toMatchObject({ state: 'landed', runtime: true });
  });

  it('waits for a lead whose run ended while its own tests or helpers still run', async () => {
    const { projectId } = await approvedProject();
    await projectsPass(t.services);
    const thread = await liveLead(projectId);
    const live = t3.threads.get(thread);
    if (!live) throw new Error('no thread');
    live.delegating = true;
    t3.knobs.holdsWaits = true;
    try {
      t3.finish(thread, 'Waiting for the tests.');
      await projectsPass(t.services);
      expect((await row(projectId)).milestones[0]?.fails).toEqual({});
      expect(await leads(projectId)).toHaveLength(1);
    } finally {
      t3.knobs.holdsWaits = false;
      live.delegating = false;
    }
  });

  it('counts a launch T3 Code refuses as a failed try, and sends the next under a new id', async () => {
    const { projectId } = await approvedProject();
    t3.knobs.missingBases = ['origin/HEAD'];
    try {
      await projectsPass(t.services);
      expect((await row(projectId)).milestones[0]).toMatchObject({ state: 'running', fails: { backend: 1 } });
    } finally {
      t3.knobs.missingBases = [];
    }
    await projectsPass(t.services);
    const all = await leads(projectId);
    expect(all.map((l) => l.state).sort()).toEqual(['refused', 'started']);
    expect(new Set(all.map((l) => l.requestId)).size).toBe(2);
  });
});

describe('sign-in', () => {
  it('pauses the project and tells the person when T3 Code’s sign-in ended', async () => {
    const { projectId, stepIds } = await approvedProject();
    await firstAtWork(projectId);
    const [project] = await db().select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new Error('no project');
    const started = await launchProjectThread(t.services, project, {
      milestoneId: stepIds[0] as string,
      stage: 'backend',
      attempt: 1,
      kind: 'review',
      call: { projectId: 'mcp:project-1', title: 'review', message: 'Review' },
    });
    expect(started.status).toBe('started');
    const token = t3.calls.at(-1)?.token as string;
    t3.end(token);
    const since = t.services.clock();
    await projectsPass(t.services);
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'signin' });
    expect((await notices(since)).length).toBe(1);
  });
});
