/**
 * A milestone's stages (docs/decisions/projects.md), against a real Postgres, a stand-in T3 Code and the in-memory
 * FakeGitHub: a design or contract goes on once its review passed, without waiting for the person, and its next stage
 * builds on exactly that commit; an optimisation that misses its target fails and one that meets it hands on its numbers; a failed review
 * sends the same lead back and the third failed try stops the milestone; and a project's own wake starts only a council
 * its roadmap names, which no council time-out ends while the project runs. Postgres because each step is a commit.
 */
import { api, buildPath, type ProjectStage, type SoftwareKindSetup } from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPlan, startPlanStep, updatePlanStep } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import { sweepCouncils } from '../council/run';
import {
  burrows,
  catalogConnections,
  councilMembers,
  councils,
  messages,
  type ProjectMilestone,
  plans,
  projectLaunches,
  projects,
  vaultNetworks,
} from '../db/schema/index';
import { homeOverview, workingTask } from '../home/overview';
import { loadPrincipalRow } from '../read/principals';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { createProject, pauseProject, resumeProject } from './commands';
import { MAX_FIX_TRIES, MAX_STAGE_FIXES, newMilestone } from './record';
import { projectsPass } from './sweep';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.stages.test': '192.168.98.10' };
const REPO = 'CybexBV/whombat';
const ROOT = 'msg_dm-mara-1402';

let t3: T3CodeStub;
let connectionId = '';
const db = () => t.services.db;

// biome-ignore lint/suspicious/noExplicitAny: untyped tool answers in a test
type Json = Record<string, any>;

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
    dialAddress: (address) => (address.startsWith('192.168.98.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_stages_test',
      cidr: '192.168.98.0/24',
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
      fields: { url: `http://t3.stages.test:${t3.port}` },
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
  await db()
    .update(projects)
    .set({ state: 'withdrawn', endedAt: t.services.clock() })
    .where(isNull(projects.endedAt));
});

afterAll(async () => {
  await t3?.close();
});

/** A running project in Mara's thread whose roadmap she approved, its one milestone as `m` says. */
async function aProject(m: Partial<ProjectMilestone>) {
  const made = await t.commit(IDS.dusty, createProject, {
    title: 'Invoice export',
    conversationId: IDS.dmDusty,
    threadRootId: ROOT,
  });
  if (made.status !== 'ok') throw new Error('no project');
  const plan = await t.commit(IDS.dusty, createPlan, {
    conversationId: IDS.dmDusty,
    title: 'Roadmap',
    steps: [{ title: 'Milestone 1' }],
  });
  if (plan.status !== 'ok') throw new Error('no plan');
  const [planRow] = await db().select().from(plans).where(eq(plans.id, plan.result.planId));
  const stepId = planRow?.steps[0]?.id as string;
  await db()
    .update(projects)
    .set({
      planId: plan.result.planId,
      connectionId,
      t3ProjectId: 'mcp:project-1',
      repo: REPO,
      state: 'running',
      brief: { goal: 'Export invoices' },
      milestones: [newMilestone({ stepId, stages: ['backend'], doneCheck: 'It works', ...m })],
      fingerprint: 'fp',
      approval: { fingerprint: 'fp', at: t.services.clock().toISOString(), by: IDS.mara },
    })
    .where(eq(projects.id, made.result.projectId));
  return { projectId: made.result.projectId, planId: plan.result.planId, stepId };
}

async function milestone(id: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, id));
  const m = r?.milestones[0];
  if (!r || !m) throw new Error('no project');
  return { project: r, m };
}

async function thread(projectId: string, kind: 'lead' | 'review') {
  const [l] = await db()
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.kind, kind),
        eq(projectLaunches.state, 'started'),
      ),
    );
  if (!l?.threadId) throw new Error(`no ${kind} at work`);
  return l.threadId;
}

const sends = (threadId: string) =>
  t3.calls
    .filter((c) => c.name === 't3_thread_send' && c.args.threadId === threadId)
    .map((c) => String(c.args.message));

/** The launch call that started a thread (by its request id on the record). */
async function launchOf(threadId: string) {
  const [l] = await db().select().from(projectLaunches).where(eq(projectLaunches.threadId, threadId));
  return t3.calls.find((c) => c.name === 't3_thread_launch' && c.args.clientRequestId === l?.requestId);
}

/** A commit the lead pushed on its branch. */
const push = async (files = ['apps/web/src/export.tsx'], on?: string) => {
  const [head] = await fake().listCommits(REPO, { limit: 1 });
  return fake().simulateCommitOn({
    repo: REPO,
    branch: `lead-${Math.random()}`,
    parent: on ?? head?.sha,
    files,
  });
};

/** The lead ends its run with a stage handed on; the pass reads it and starts the stage's review. */
async function hand(projectId: string, stage: ProjectStage, commit: string) {
  t3.finish(await thread(projectId, 'lead'), `Pushed.\n[whombat: stage ${stage} done ${commit}]`);
  await projectsPass(t.services);
}

/** The stage's reviewer ends with `answer`; green checks on the commit; the pass reads both. */
async function reviewed(projectId: string, commit: string, answer = 'Fine.\n[whombat: review passed]') {
  t3.finish(await thread(projectId, 'review'), answer);
  await fake().simulateCheckRun({ repo: REPO, sha: commit, name: 'ci', conclusion: 'success' });
  await projectsPass(t.services);
}

describe('the order of stages', () => {
  it.each([
    ['contract', 'backend'],
    ['design', 'frontend'],
  ] as const)(
    'goes on from the %s once its review passed, without waiting for the person',
    async (first, then) => {
      const { projectId, stepId } = await aProject({ stages: [first, then] });
      await projectsPass(t.services);
      const lead = await thread(projectId, 'lead');
      expect(String((await launchOf(lead))?.args.message)).toContain(`[whombat: stage ${first} done`);

      const c1 = await push([`docs/${first}.md`]);
      await hand(projectId, first, c1);
      // The reviewer works on exactly that commit, in a worktree of its own.
      const review = await thread(projectId, 'review');
      expect((await launchOf(review))?.args.workspaceStrategy).toMatchObject({
        type: 'worktree',
        baseRef: c1,
      });

      // The lead jumps ahead while its commit is with the reviewer: nothing moves, and it isn't a failed try.
      const early = await push();
      t3.runAgain(lead);
      await hand(projectId, then, early);
      let { project, m } = await milestone(projectId);
      expect(m.stage).toBe(first);
      expect(m.handoffs[`${then}Commit`]).toBeUndefined();
      expect(m.handoffs[`${first}Commit`]).toBe(c1);
      expect(m.fails[first] ?? 0).toBe(0);
      expect(sends(lead)).toEqual([]);

      // A Go ahead asked for before designs and contracts went on by themselves is withdrawn once the stage passed.
      await db()
        .update(projects)
        .set({
          ask: { kind: first, stepId, fingerprint: null, commit: c1, at: t.services.clock().toISOString() },
        })
        .where(eq(projects.id, projectId));
      await reviewed(projectId, c1);
      ({ project, m } = await milestone(projectId));
      expect(project.ask).toBeNull();
      expect(m).toMatchObject({ stage: then, state: 'running' });
      expect(m.handoffs).toMatchObject({ [`${first}Done`]: c1 });
      expect(sends(lead)).toHaveLength(1);
      expect(sends(lead)[0]).toContain(`[whombat: stage ${then} done`);
      expect(sends(lead)[0]).toContain(c1);
      // Nothing is posted for it: the plan card shows the stage at work, and the agent's word tells the person.
      const told = await db()
        .select({ text: messages.text })
        .from(messages)
        .where(and(eq(messages.conversationId, IDS.dmDusty), eq(messages.authorId, IDS.dusty)));
      expect(told.some((x) => x.text.includes(`github.com/${REPO}/commit/${c1}`))).toBe(false);

      // The last stage passes its review and checks: the milestone goes to the gate with its commit.
      const c2 = await push(undefined, c1);
      await hand(projectId, then, c2);
      await reviewed(projectId, c2);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ state: 'gate', handoffs: { ready: c2, [`${then}Done`]: c2 } });
    },
  );
});

describe('optimisation', () => {
  it('fails a missed target, and hands on the numbers before and after once it is met', async () => {
    const { projectId } = await aProject({
      stages: ['optimisation'],
      check: { name: 'bundle-size', target: 100, better: 'lower' },
    });
    const [head] = await fake().listCommits(REPO, { limit: 1 });
    await fake().simulateCheckRun({
      repo: REPO,
      sha: head?.sha as string,
      name: 'bundle-size',
      conclusion: 'success',
      summary: 'Bundle: 130 kB (target 100)',
    });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');

    const o1 = await push();
    await hand(projectId, 'optimisation', o1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: o1,
      name: 'bundle-size',
      conclusion: 'success',
      summary: 'Bundle: 120 kB (target 100)',
    });
    await reviewed(projectId, o1);
    let { m } = await milestone(projectId);
    expect(m).toMatchObject({ state: 'running', fails: { optimisation: 1 } });
    expect(m.handoffs).toMatchObject({
      optimisationAfter: 120,
      optimisationBefore: 130,
      optimisationCommit: null,
    });
    await projectsPass(t.services);
    expect(sends(lead)).toHaveLength(1);
    expect(sends(lead)[0]).toContain('target');

    const o2 = await push();
    await hand(projectId, 'optimisation', o2);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: o2,
      name: 'bundle-size',
      conclusion: 'success',
      summary: 'Bundle: 95 kB (target 100)',
    });
    await reviewed(projectId, o2);
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({
      state: 'gate',
      handoffs: { ready: o2, optimisationBefore: 130, optimisationAfter: 95 },
    });
  });
});

describe('the second reviewer', () => {
  it('sends the same lead back, hands over once to a fresh lead from the last commit, and stops after exhausting both', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead1 = await thread(projectId, 'lead');

    // Round 1 fails with findings; round 2 passes those findings to the reviewer. A review without a verdict said
    // nothing about the commit: the same commit gets a fresh review, as a hard try, and the builder is sent nothing.
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await reviewed(projectId, b1, '- The export has no tests.\n[whombat: review failed]');
    let { project, m } = await milestone(projectId);
    expect(m).toMatchObject({ state: 'running', fails: { backend: 1 } });
    await projectsPass(t.services);
    expect(sends(lead1)).toHaveLength(1);
    expect(sends(lead1)[0]).toContain('The export has no tests.');

    const b2 = await push();
    await hand(projectId, 'backend', b2);
    const review2Call = await launchOf(await thread(projectId, 'review'));
    expect(String(review2Call?.args.message)).toContain('review round 2');
    expect(String(review2Call?.args.message)).toContain('The export has no tests.');
    await reviewed(projectId, b2, 'Looks fine to me.');
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({ state: 'running', fails: { backend: 1 }, handoffs: { backendHard: 1 } });
    expect(sends(lead1)).toHaveLength(1);
    await projectsPass(t.services);
    await reviewed(projectId, b2, '- Still broken in round 2.\n[whombat: review failed]');
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({ state: 'running', fails: { backend: 2 } });

    // Remaining rounds on lead 1 up to MAX_FIX_TRIES trigger one automatic fresh-lead handover from the last commit.
    let lastCommit = b2;
    for (let round = 3; round <= MAX_FIX_TRIES; round++) {
      await projectsPass(t.services);
      lastCommit = await push();
      await hand(projectId, 'backend', lastCommit);
      await reviewed(projectId, lastCommit, `- Still broken in round ${round}.\n[whombat: review failed]`);
    }
    ({ project, m } = await milestone(projectId));
    expect(project.state).toBe('running');
    expect(m).toMatchObject({ state: 'running', fails: { backend: MAX_FIX_TRIES } });
    expect(m.handoffs.backendResumeCommit).toBe(lastCommit);
    const lead2 = await thread(projectId, 'lead');
    expect(lead2).not.toBe(lead1);
    const lead2Call = await launchOf(lead2);
    expect(lead2Call?.args.workspaceStrategy).toMatchObject({ type: 'worktree', baseRef: lastCommit });
    expect(String(lead2Call?.args.message)).toContain(lastCommit);
    expect(String(lead2Call?.args.message)).toContain(`Still broken in round ${MAX_FIX_TRIES}`);

    // Exhausting the fresh lead's rounds stops the milestone and pauses with stage_tries, keeping the last commit.
    for (let round = MAX_FIX_TRIES + 1; round <= MAX_STAGE_FIXES; round++) {
      await projectsPass(t.services);
      lastCommit = await push();
      await hand(projectId, 'backend', lastCommit);
      await reviewed(projectId, lastCommit, '[whombat: review failed]');
    }
    ({ project, m } = await milestone(projectId));
    expect(m).toMatchObject({ state: 'failed', fails: { backend: MAX_STAGE_FIXES } });
    expect(m.handoffs.backendResumeCommit).toBe(lastCommit);
    expect(project).toMatchObject({ state: 'paused', pausedWhy: 'stage_tries' });
    const all = await db().select().from(projectLaunches).where(eq(projectLaunches.projectId, projectId));
    expect(all.filter((l) => l.kind === 'lead')).toHaveLength(2);
    // One more review than rounds: the one that gave no verdict.
    expect(all.filter((l) => l.kind === 'review')).toHaveLength(MAX_STAGE_FIXES + 1);
  });
});

describe('settling in T3 Code', () => {
  /** The threads the project let go did so over a minute ago. */
  const aMinuteLater = (projectId: string) =>
    db()
      .update(projectLaunches)
      .set({ endedAt: new Date(t.services.clock().getTime() - 2 * 60_000) })
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.state, 'ended')));

  it('settles a thread the project is done with, but not one it still uses or one of a paused project', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    const review = await thread(projectId, 'review');
    await reviewed(projectId, b1, '- The export has no tests.\n[whombat: review failed]');
    // Its verdict is in; it is settled a minute later, so a stop it was sent reaches it first.
    expect(t3.threads.get(review)?.settled).toBe(false);
    await aMinuteLater(projectId);
    await projectsPass(t.services);
    expect(t3.threads.get(review)?.settled).toBe(true);
    // The lead was sent back to fix it: still the project's.
    expect(t3.threads.get(lead)?.settled).toBe(false);

    // A paused project's ended lead stays open for the person to look at; once the project is over it is settled.
    t3.finish(lead, 'Stopped.');
    await db().update(projects).set({ state: 'paused' }).where(eq(projects.id, projectId));
    await db()
      .update(projectLaunches)
      .set({ state: 'ended', endedAt: t.services.clock() })
      .where(eq(projectLaunches.threadId, lead));
    await aMinuteLater(projectId);
    await projectsPass(t.services);
    expect(t3.threads.get(lead)?.settled).toBe(false);
    await db()
      .update(projects)
      .set({ state: 'withdrawn', endedAt: t.services.clock() })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    expect(t3.threads.get(lead)?.settled).toBe(true);
  });
});

describe('the checks', () => {
  it('fails a stage on a failing commit status, also with no check runs', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCommitStatus({ repo: REPO, sha: b1, context: 'ci/legacy', state: 'failure' });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    const { m } = await milestone(projectId);
    expect(m).toMatchObject({ state: 'running', fails: { backend: 1 } });
  });

  /** Moves when the lead handed the stage on `minutes` back. */
  async function handedAgo(projectId: string, minutes: number) {
    const [r] = await db().select().from(projects).where(eq(projects.id, projectId));
    const at = new Date(t.services.clock().getTime() - minutes * 60_000).toISOString();
    await db()
      .update(projects)
      .set({
        milestones: (r?.milestones ?? []).map((x) => ({
          ...x,
          handoffs: { ...x.handoffs, backendAt: at, eventAt: at },
        })),
      })
      .where(eq(projects.id, projectId));
  }

  it('fails fast on a red check even while a required check has not reported yet', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', conclusion: 'failure' });
      await projectsPass(t.services);
      const { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'running', fails: { backend: 1 } });
      expect(m.handoffs.fixDetail).toContain('unit');
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('names running checks in activity once review passes', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'public-ci', status: 'in_progress' });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    const { m } = await milestone(projectId);
    expect(m.handoffs.backendReviewed).toBe(b1);
    expect(m.handoffs.activity).toContain('public-ci');
  });

  it('waits for a check the default branch requires past the half hour, as one may run hourly', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      // A green check beside it isn't the required one.
      await reviewed(projectId, b1);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'running', fails: {} });
      expect(m.handoffs.backendChecked ?? null).toBeNull();
      // The wait names the check it waits for and notes that other checks passed.
      expect(m.handoffs.activity).toContain('ci/required');
      expect(m.handoffs.activity).toContain('1 other check passed');
      // It reports after 45 minutes: the stage passes.
      await handedAgo(projectId, 45);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'ci/required', conclusion: 'success' });
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m.fails).toEqual({});
      expect(m.handoffs.backendChecked).toBe(b1);
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('pauses cleanly keeping commit and review when a required check never runs while other checks passed', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId, planId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 181);
      await projectsPass(t.services);
      const { project, m } = await milestone(projectId);
      expect(project).toMatchObject({ state: 'paused', pausedWhy: 'missing_check' });
      expect(m.fails).toEqual({});
      expect(m.handoffs.backendCommit).toBe(b1);
      expect(m.handoffs.backendReviewed).toBe(b1);
      // Pausing takes the plan step out of `active` and off Home's working task.
      const [pausedPlan] = await db().select().from(plans).where(eq(plans.id, planId));
      expect(pausedPlan?.steps[0]).toMatchObject({ state: 'blocked', stateLabel: 'Backend · Paused' });
      const [burrow] = await db().select().from(burrows).where(eq(burrows.id, t.burrowId));
      const mara = await loadPrincipalRow(db(), IDS.mara);
      if (!burrow || !mara) throw new Error('no viewer');
      const viewer = { burrow, principal: mara };
      const pausedHome = await homeOverview(t.services, viewer);
      expect((await workingTask(t.services, viewer))?.title).not.toBe('Roadmap');
      const posted = await db().select().from(messages).where(eq(messages.threadRootId, ROOT));
      expect(posted.some((msg) => msg.text.includes('ci/required'))).toBe(true);
      // Once the external check arrives and Mara resumes, the stage passes without re-building or re-reviewing.
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'ci/required', conclusion: 'success' });
      expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
      const [resumedPlan] = await db().select().from(plans).where(eq(plans.id, planId));
      expect(resumedPlan?.steps[0]?.state).toBe('active');
      const resumedHome = await homeOverview(t.services, viewer);
      expect(resumedHome.summary.working).toBe(pausedHome.summary.working + 1);
      expect((await workingTask(t.services, viewer))?.title).toBe('Roadmap');
      await projectsPass(t.services);
      const after = await milestone(projectId);
      expect(after.project.state).toBe('running');
      expect(after.m.handoffs.backendChecked).toBe(b1);
      expect(after.m.state).toBe('gate');
      expect(after.m.handoffs.backendDone).toBe(b1);
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('re-syncs a paused project plan that still had an active step from before', async () => {
    const { projectId, planId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    await db()
      .update(projects)
      .set({ state: 'paused', pausedWhy: 'missing_check', pausedFrom: 'running' })
      .where(eq(projects.id, projectId));
    const [before] = await db().select().from(plans).where(eq(plans.id, planId));
    expect(before?.steps[0]?.state).toBe('active');
    await projectsPass(t.services);
    const [after] = await db().select().from(plans).where(eq(plans.id, planId));
    expect(after?.steps[0]).toMatchObject({ state: 'blocked', stateLabel: 'Backend · Paused' });
  });

  it('fails fast with conflict when a required check is missing because the open PR conflicts with main', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['public-ci'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const lead = await thread(projectId, 'lead');
      const branch = `conflict-${Math.random()}`;
      const [head] = await fake().listCommits(REPO, { limit: 1 });
      const b1 = await fake().simulateCommitOn({
        repo: REPO,
        branch,
        parent: head?.sha,
        files: ['apps/web/src/export.tsx'],
      });
      const pr = await fake().createPullRequest({
        repo: REPO,
        head: branch,
        base: 'main',
        title: 'Export',
        body: 'Draft',
      });
      fake().simulateConflict(REPO, pr.number, true);
      await fake().simulateCommitStatus({ repo: REPO, sha: b1, context: 'guard', state: 'success' });
      await hand(projectId, 'backend', b1);
      // Fails right away instead of waiting three hours for `public-ci`.
      const { project, m } = await milestone(projectId);
      expect(project.state).toBe('running');
      expect(m).toMatchObject({ state: 'running', fails: { backend: 1 } });
      expect(m.handoffs.fixWhy).toBe('conflict');
      expect(m.handoffs.fixDetail).toContain(`#${pr.number}`);
      expect(m.handoffs.fixDetail).toContain('main');
      // Next pass tells the lead to merge the base branch and resolve conflicts.
      await projectsPass(t.services);
      expect(sends(lead)).toHaveLength(1);
      expect(sends(lead)[0]).toContain(`#${pr.number}`);
      expect(sends(lead)[0]).toContain('merge conflicts');
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('does not pass a conflicting PR with zero checks after the no-checks wait', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const branch = `conflict-noci-${Math.random()}`;
    const [head] = await fake().listCommits(REPO, { limit: 1 });
    const b1 = await fake().simulateCommitOn({
      repo: REPO,
      branch,
      parent: head?.sha,
      files: ['apps/web/src/export.tsx'],
    });
    const pr = await fake().createPullRequest({
      repo: REPO,
      head: branch,
      base: 'main',
      title: 'Export no-ci',
      body: 'Draft',
    });
    fake().simulateConflict(REPO, pr.number, true);
    await hand(projectId, 'backend', b1);
    const { m } = await milestone(projectId);
    expect(m.handoffs.backendChecked ?? null).toBeNull();
    expect(m.handoffs.fixWhy).toBe('conflict');
    expect(m.fails).toEqual({ backend: 1 });
  });

  it('fails fast after 30 minutes when a required check never runs and no checks ran at all', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      await projectsPass(t.services);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      const { project, m } = await milestone(projectId);
      expect(project.state).toBe('running');
      expect(m.fails).toEqual({ backend: 1 });
      expect(m.handoffs.fixDetail).toContain('no open pull request');
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('auto-resumes a missing_check pause once the missing required check arrives', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId, planId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 181);
      await projectsPass(t.services);
      expect((await milestone(projectId)).project).toMatchObject({
        state: 'paused',
        pausedWhy: 'missing_check',
      });

      // The external check arrives later (e.g. guard after cron): next pass resumes and advances to gate automatically.
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'ci/required', conclusion: 'success' });
      await projectsPass(t.services);
      const after = await milestone(projectId);
      expect(after.project).toMatchObject({ state: 'running', pausedWhy: null });
      expect(after.m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1, backendDone: b1 } });
      const [planRow] = await db().select().from(plans).where(eq(plans.id, planId));
      expect(planRow?.steps[0]?.state).toBe('active');
      const posted = await db().select().from(messages).where(eq(messages.threadRootId, ROOT));
      expect(posted.some((msg) => msg.text.includes('Resumed'))).toBe(true);
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('auto-resumes a missing_check pause if another check turns red while waiting', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 181);
      await projectsPass(t.services);
      expect((await milestone(projectId)).project).toMatchObject({
        state: 'paused',
        pausedWhy: 'missing_check',
      });

      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', conclusion: 'failure' });
      await projectsPass(t.services);
      const after = await milestone(projectId);
      expect(after.project).toMatchObject({ state: 'running', pausedWhy: null });
      expect(after.m.fails).toEqual({ backend: 1 });
      expect(after.m.handoffs.fixDetail).toContain('unit');
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('keeps a commit the lead named by its short id as GitHub has it', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1.slice(0, 12));
    const { m } = await milestone(projectId);
    expect(m.handoffs.backendCommit).toBe(b1);
  });
});

describe('reviews', () => {
  it('counts a review T3 Code refuses as a hard try, and starts the next one for the same commit', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    t3.knobs.missingBases = [b1];
    try {
      await hand(projectId, 'backend', b1);
      const { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'running', fails: {}, handoffs: { backendHard: 1 } });
      expect(m.handoffs.backendCommit).toBe(b1);
    } finally {
      t3.knobs.missingBases = [];
    }
    await projectsPass(t.services);
    const review = await thread(projectId, 'review');
    expect((await launchOf(review))?.args.workspaceStrategy).toMatchObject({ baseRef: b1 });
    expect((await milestone(projectId)).m).toMatchObject({ fails: {}, handoffs: { backendHard: 1 } });
  });
});

describe('a roadmap approved again', () => {
  it('sends a milestone whose lead wasn’t told to land yet through the gate again', async () => {
    const ready = await push();
    const { projectId, planId, stepId } = await aProject({
      state: 'landing',
      stage: 'backend',
      approvedCommit: ready,
      handoffs: { ready, backendDone: ready },
    });
    // The roadmap changed while the word to land hadn't gone out: it waits for Go ahead again.
    await db()
      .update(projects)
      .set({
        state: 'roadmap',
        approval: null,
        fingerprint: 'fp2',
        ask: {
          kind: 'roadmap',
          stepId,
          fingerprint: 'fp2',
          commit: null,
          at: t.services.clock().toISOString(),
        },
      })
      .where(eq(projects.id, projectId));
    expect((await t.commit(IDS.mara, startPlanStep, { planId, stepId })).status).toBe('ok');
    const { m } = await milestone(projectId);
    expect(m).toMatchObject({ state: 'gate', approvedCommit: null });
    expect(m.handoffs.ready).toBe(ready);
  });
});

describe('paused before Go ahead', () => {
  it('runs once the person lets it go on, when they approved the roadmap while it was paused', async () => {
    const { projectId, planId, stepId } = await aProject({ state: 'queued' });
    await db()
      .update(projects)
      .set({
        state: 'roadmap',
        approval: null,
        ask: {
          kind: 'roadmap',
          stepId,
          fingerprint: 'fp',
          commit: null,
          at: t.services.clock().toISOString(),
        },
      })
      .where(eq(projects.id, projectId));
    expect((await t.commit(IDS.mara, pauseProject, { projectId, why: 'person' })).status).toBe('ok');
    expect((await t.commit(IDS.mara, startPlanStep, { planId, stepId })).status).toBe('ok');
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    expect((await milestone(projectId)).project.state).toBe('running');
    await projectsPass(t.services);
    expect(await thread(projectId, 'lead')).toBeTruthy();
  });
  it('stops the milestone at the third refusal and starts the stage over, without the stopped lead’s commit', async () => {
    const { projectId } = await aProject({ stages: ['backend'], handoffs: { backendHard: 2 } });
    await projectsPass(t.services);
    const b1 = await push();
    t3.knobs.missingBases = [b1];
    try {
      await hand(projectId, 'backend', b1);
    } finally {
      t3.knobs.missingBases = [];
    }
    const { project, m } = await milestone(projectId);
    expect(project).toMatchObject({ state: 'paused', pausedWhy: 'tries' });
    expect(m).toMatchObject({ state: 'failed', fails: {}, handoffs: { backendHard: 3 } });
    expect(m.handoffs.backendCommit ?? null).toBeNull();
  });
});

describe('cancel and go ahead', () => {
  it('starts the stage under review again, with a new lead and a new review', async () => {
    const { projectId, planId, stepId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    const old = await thread(projectId, 'lead');
    await hand(projectId, 'backend', b1);
    await thread(projectId, 'review');
    expect((await t.commit(IDS.mara, updatePlanStep, { planId, stepId, state: 'cancelled' })).status).toBe(
      'ok',
    );
    await t.services.background.settle();
    expect((await t.commit(IDS.mara, startPlanStep, { planId, stepId })).status).toBe('ok');
    // The old lead still works on the word to stop: it is told again, and no second lead starts beside it.
    await projectsPass(t.services);
    const leadStates = async () =>
      (
        await db()
          .select()
          .from(projectLaunches)
          .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')))
      )
        .map((l) => l.state)
        .sort();
    expect(await leadStates()).toEqual(['ended']);
    expect(sends(old).length).toBeGreaterThanOrEqual(2);
    t3.finish(old, 'Stopped: everything is pushed.');
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m).toMatchObject({ state: 'running', stage: 'backend' });
    expect(m.handoffs.backendCommit ?? null).toBeNull();
    expect(await leadStates()).toEqual(['ended', 'started']);
    // The new lead hands on: a new review starts on its commit.
    const b2 = await push();
    await hand(projectId, 'backend', b2);
    const review = await thread(projectId, 'review');
    expect((await launchOf(review))?.args.workspaceStrategy).toMatchObject({ baseRef: b2 });
    ({ m } = await milestone(projectId));
    expect(m.handoffs.backendCommit).toBe(b2);
  });
});

describe('a lead whose start T3 Code didn’t confirm before Cancel', () => {
  it('is found again and told to stop before another lead starts', async () => {
    const { projectId, planId, stepId } = await aProject({ stages: ['backend'] });
    t3.knobs.loseLaunchAnswers = 1;
    await projectsPass(t.services);
    const [sent] = await db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')));
    expect(sent).toMatchObject({ state: 'sent', threadId: null });
    expect((await t.commit(IDS.mara, updatePlanStep, { planId, stepId, state: 'cancelled' })).status).toBe(
      'ok',
    );
    await t.services.background.settle();
    expect((await t.commit(IDS.mara, startPlanStep, { planId, stepId })).status).toBe('ok');
    await projectsPass(t.services);
    const leads = await db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')));
    // The thread T3 Code started is found under the same id and told to stop; no second lead beside it.
    expect(leads).toHaveLength(1);
    const old = leads[0]?.threadId as string;
    expect(old).toBeTruthy();
    expect(sends(old).length).toBeGreaterThanOrEqual(1);
    t3.finish(old, 'Stopped.');
    await projectsPass(t.services);
    expect(await thread(projectId, 'lead')).not.toBe(old);
  });
});

describe('councils', () => {
  /** A turn of Dusty the project started (its own wake) in Mara's thread. */
  async function wakeTurn() {
    const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      threadRootId: ROOT,
      trigger: 'project',
    });
    const mcp = await mcpClient(t.baseUrl, d.token);
    return {
      async call(tool: string, args: Record<string, unknown>): Promise<Json> {
        const res = await mcp.client.callTool({ name: tool, arguments: args });
        if (res.isError) return { error: (res.content as { text: string }[])[0]?.text ?? '' };
        return (res.structuredContent ?? {}) as Json;
      },
      close: () => mcp.close(),
    };
  }

  it('holds a milestone at the gate until the council the roadmap named for it is done', async () => {
    const ready = await push();
    const { projectId } = await aProject({
      state: 'gate',
      stage: 'backend',
      handoffs: { ready, backendDone: ready },
      councils: [{ title: 'Storage format', question: 'Which storage format?', councilId: null }],
    });
    // Not sat yet: the gate waits.
    await projectsPass(t.services);
    expect((await milestone(projectId)).m.state).toBe('gate');
    const x = await wakeTurn();
    const sat = await x.call('council_start', {
      kind: 'research',
      title: 'Storage format',
      question: 'Which storage format?',
      intro: 'Asked.',
    });
    await x.close();
    expect(sat).toMatchObject({ status: 'started' });
    // At work: the gate still waits.
    await projectsPass(t.services);
    expect((await milestone(projectId)).m.state).toBe('gate');
    // Done: the milestone goes on to land.
    await db().update(councils).set({ state: 'done' }).where(eq(councils.id, sat.councilId));
    await projectsPass(t.services);
    expect((await milestone(projectId)).m).toMatchObject({ state: 'landing', approvedCommit: ready });
  });

  it('starts only one the roadmap names, links it, and no council time-out ends it while the project runs', async () => {
    const { projectId } = await aProject({
      state: 'running',
      stage: 'backend',
      councils: [{ title: 'Storage format', question: 'Which storage format?', councilId: null }],
    });
    const x = await wakeTurn();
    const start = (title: string, kind = 'research') =>
      x.call('council_start', {
        kind,
        title,
        question: 'Something else entirely?',
        intro: 'Asked.',
      });
    const other = await start('Rewrite the server');
    expect(other).toMatchObject({ status: 'refused' });
    expect(other.message).toContain('Storage format');
    // It decides; it never builds.
    expect(await start('Storage format', 'improve')).toMatchObject({ status: 'refused' });
    const named = await start('storage format');
    await x.close();
    expect(named).toMatchObject({ status: 'started' });
    const { project, m } = await milestone(projectId);
    expect(m.councils[0]?.councilId).toBe(named.councilId);
    // It asks the roadmap's question, as the person approved it.
    const [sat] = await db().select().from(councils).where(eq(councils.id, named.councilId));
    expect(sat?.question).toBe('Which storage format?');
    expect(project.day?.councils).toBe(1);

    // Quiet for over a week and its lead past its deadline: kept while the project runs.
    const old = new Date(t.services.clock().getTime() - 8 * 86_400_000);
    await db().update(councils).set({ updatedAt: old }).where(eq(councils.id, named.councilId));
    await db()
      .update(councilMembers)
      .set({ deadline: old })
      .where(eq(councilMembers.councilId, named.councilId));
    await sweepCouncils(t.services);
    const [kept] = await db().select().from(councils).where(eq(councils.id, named.councilId));
    expect(kept?.state).toBe('active');
    const lead = async () =>
      (
        await db()
          .select({ state: councilMembers.state })
          .from(councilMembers)
          .where(and(eq(councilMembers.councilId, named.councilId), eq(councilMembers.role, 'builder')))
      )[0]?.state;
    expect(await lead()).toBe('working');

    // Once the project ended, the ordinary limits apply again.
    await db()
      .update(projects)
      .set({ state: 'finished', endedAt: t.services.clock() })
      .where(eq(projects.id, projectId));
    await sweepCouncils(t.services);
    expect(await lead()).not.toBe('working');
  });
});

describe('who builds a stage', () => {
  const sol = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };
  const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
  /** Cursor is switched off in the stand-in: its company can't run now. */
  const cursor = { provider: 'cursor', model: 'cursor-fast', effort: null };
  const kind = (k: Partial<SoftwareKindSetup>): SoftwareKindSetup => ({
    builder: null,
    reviewers: [],
    mustAgree: false,
    fallback: null,
    ...k,
  });
  const told = async () =>
    (
      await db()
        .select({ text: messages.text })
        .from(messages)
        .where(and(eq(messages.conversationId, IDS.dmDusty), eq(messages.authorId, IDS.dusty)))
    ).map((x) => x.text);

  it('launches the lead and its reviewer as the milestone’s copy of Settings names them', async () => {
    const { projectId } = await aProject({
      software: { backend: kind({ builder: sol, reviewers: [opus, { ...sol, effort: 'high' }] }) },
    });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    expect((await launchOf(lead))?.args.modelSelection).toMatchObject({
      instanceId: 'codex',
      model: 'gpt-6.1-sol',
      options: expect.arrayContaining([{ id: 'reasoningEffort', value: 'xhigh' }]),
    });
    await hand(projectId, 'backend', await push());
    const review = await thread(projectId, 'review');
    const call = await launchOf(review);
    expect(call?.args.modelSelection).toMatchObject({ instanceId: 'claudeAgent', model: 'claude-opus-5-5' });
    // The first reviewer starts the others, and passes only when every one of them does.
    expect(String(call?.args.message)).toContain('"providerInstanceId":"codex","model":"gpt-6.1-sol"');
    expect(String(call?.args.message)).not.toContain('"model":"claude-opus-5-5"');
  });

  it('switches to the next stage’s configured builder when moving stages', async () => {
    const { projectId } = await aProject({
      stages: ['backend', 'frontend'],
      software: {
        backend: kind({ builder: sol, reviewers: [opus] }),
        frontend: kind({ builder: opus }),
      },
    });
    await projectsPass(t.services);
    const backendLead = await thread(projectId, 'lead');
    expect((await launchOf(backendLead))?.args.modelSelection).toMatchObject({
      instanceId: 'codex',
      model: 'gpt-6.1-sol',
    });

    const c1 = await push();
    await hand(projectId, 'backend', c1);
    await reviewed(projectId, c1);
    const frontendLead = await thread(projectId, 'lead');
    expect(frontendLead).not.toBe(backendLead);
    const call = await launchOf(frontendLead);
    expect(call?.args.modelSelection).toMatchObject({
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
    });
    expect(call?.args.workspaceStrategy).toMatchObject({ type: 'worktree', baseRef: c1 });
    expect(String(call?.args.message)).toContain(`backend (commit ${c1})`);
    expect(String(call?.args.message)).not.toContain("earlier try didn't finish");
    expect(sends(backendLead)).toEqual([]);
  });

  it('builds with the fallback when the builder can’t run, and says so', async () => {
    const { projectId } = await aProject({
      software: { backend: kind({ builder: cursor, fallback: opus }) },
    });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    expect((await launchOf(lead))?.args.modelSelection).toMatchObject({ instanceId: 'claudeAgent' });
    expect((await told()).some((x) => x.includes('Claude Opus 5.5 at high'))).toBe(true);
  });

  it('pauses and asks when nothing can build it, and carrying on takes Settings as they are now', async () => {
    const { projectId } = await aProject({ software: { backend: kind({ builder: cursor }) } });
    const before = t3.calls.filter((c) => c.name === 't3_thread_launch').length;
    await projectsPass(t.services);
    let { project } = await milestone(projectId);
    expect(project).toMatchObject({ state: 'paused', pausedWhy: 'model' });
    expect(t3.calls.filter((c) => c.name === 't3_thread_launch')).toHaveLength(before);
    expect((await told()).some((x) => x.includes('Software development'))).toBe(true);

    // Mara picks another builder in Settings and tells it to carry on.
    await db()
      .update(burrows)
      .set({
        software: true,
        softwareSetup: {
          kinds: { backend: kind({ builder: sol }) },
          council: { seats: [], rounds: null, target: null },
          rules: { pullFirst: true, fullAccess: true, finishLines: [] },
          updatedAt: null,
        },
      })
      .where(eq(burrows.id, t.burrowId));
    try {
      expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
      await projectsPass(t.services);
      ({ project } = await milestone(projectId));
      expect(project.state).toBe('running');
      const lead = await thread(projectId, 'lead');
      expect((await launchOf(lead))?.args.modelSelection).toMatchObject({ instanceId: 'codex' });
    } finally {
      await db()
        .update(burrows)
        .set({ software: false, softwareSetup: null })
        .where(eq(burrows.id, t.burrowId));
    }
  });
});

describe('per-repository serialization across running projects', () => {
  it('holds a second project’s milestone on the same repo until the first lands, then yields fairly', async () => {
    const OTHER_REPO = 'CybexBV/whombat-home';
    await fake().addRepo({ fullName: OTHER_REPO, defaultBranch: 'main' });
    await fake().simulateCommitOn({
      repo: OTHER_REPO,
      branch: 'main',
      message: 'Init',
      files: ['README.md'],
    });

    // Project A has two milestones on REPO.
    const madeA = await t.commit(IDS.dusty, createProject, {
      title: 'Project Alpha',
      conversationId: IDS.dmDusty,
      threadRootId: ROOT,
    });
    if (madeA.status !== 'ok') throw new Error('no A');
    const planA = await t.commit(IDS.dusty, createPlan, {
      conversationId: IDS.dmDusty,
      title: 'Alpha plan',
      steps: [{ title: 'Alpha 1' }, { title: 'Alpha 2' }],
    });
    if (planA.status !== 'ok') throw new Error('no planA');
    const [planARow] = await db().select().from(plans).where(eq(plans.id, planA.result.planId));
    const [a1, a2] = (planARow?.steps ?? []).map((s) => s.id);
    await db()
      .update(projects)
      .set({
        planId: planA.result.planId,
        connectionId,
        t3ProjectId: 'mcp:project-1',
        repo: REPO,
        state: 'running',
        brief: { goal: 'Alpha' },
        milestones: [
          newMilestone({ stepId: a1 as string, stages: ['backend'], doneCheck: 'A1' }),
          newMilestone({
            stepId: a2 as string,
            stages: ['backend'],
            doneCheck: 'A2',
            dependsOn: a1 as string,
          }),
        ],
        fingerprint: 'fp-a',
        approval: { fingerprint: 'fp-a', at: t.services.clock().toISOString(), by: IDS.mara },
      })
      .where(eq(projects.id, madeA.result.projectId));

    // Start Alpha first so it holds REPO, then add Beta (same repo) and Gamma (different repo).
    await projectsPass(t.services);
    const b = await aProject({ stages: ['backend'] });
    const c = await aProject({ stages: ['backend'], repo: OTHER_REPO });

    await projectsPass(t.services);
    const alpha = await milestone(madeA.result.projectId);
    const beta = await milestone(b.projectId);
    const gamma = await milestone(c.projectId);

    // Alpha holds REPO, Gamma runs in parallel on OTHER_REPO, Beta waits for Alpha on REPO.
    expect(alpha.m.state).toBe('running');
    expect(gamma.m.state).toBe('running');
    expect(beta.m.state).toBe('queued');
    expect(beta.m.handoffs.waitingForProject).toBe('Project Alpha');
    expect(beta.m.handoffs.waitingForRepo).toBe(REPO);
    const [betaPlan] = await db().select().from(plans).where(eq(plans.id, b.planId));
    expect(betaPlan?.steps[0]).toMatchObject({ state: 'queued', stateLabel: 'Waiting for repo' });

    // Once Alpha's first milestone lands, Alpha's second milestone yields to Beta (which waited first).
    await db()
      .update(projects)
      .set({
        milestones: alpha.project.milestones.map((x, idx) =>
          idx === 0 ? { ...x, state: 'landed', landedCommit: 'a'.repeat(40), runtime: false } : x,
        ),
      })
      .where(eq(projects.id, madeA.result.projectId));
    await db()
      .update(projectLaunches)
      .set({ state: 'ended', endedAt: t.services.clock() })
      .where(eq(projectLaunches.projectId, madeA.result.projectId));

    await projectsPass(t.services);
    await projectsPass(t.services);
    const alphaAfter = (await db().select().from(projects).where(eq(projects.id, madeA.result.projectId)))[0];
    const betaAfter = await milestone(b.projectId);
    expect(betaAfter.m.state).toBe('running');
    expect(betaAfter.m.handoffs.waitingForProject ?? null).toBeNull();
    expect(alphaAfter?.milestones[1]?.state).toBe('queued');
    expect(alphaAfter?.milestones[1]?.handoffs.waitingForProject).toBe('Invoice export');
  });
});
