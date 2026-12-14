/**
 * A milestone's stages (docs/decisions/projects.md), against a real Postgres, a stand-in T3 Code and the in-memory
 * FakeGitHub: a design or contract goes on once its review passed, without waiting for the person, and its next stage
 * builds on exactly that commit; an optimisation that misses its target fails and one that meets it hands on its numbers; a failed review
 * sends the same lead back and the third failed try stops the milestone; and a project's own wake starts only a council
 * its roadmap names, which no council time-out ends while the project runs. Postgres because each step is a commit.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { api, buildPath, type ProjectStage, type SoftwareKindSetup } from '@whombat/core';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { PNG } from 'pngjs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlan, startPlanStep, updatePlanStep } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import { syncCouncil } from '../council/commands';
import { sweepCouncils } from '../council/run';
import { inProcessShots, setShotRunner } from '../council/shots-pool';
import {
  attachments,
  burrows,
  catalogConnections,
  councilMembers,
  councils,
  messages,
  type ProjectMilestone,
  plans,
  projectLaunches,
  projectShots,
  projects,
  vaultNetworks,
} from '../db/schema/index';
import { GitHubError } from '../github/adapter';
import { homeOverview, workingTask } from '../home/overview';
import { rootAnswer } from '../managed/root-socket';
import { loadPrincipalRow } from '../read/principals';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { createProject, gateDecided, launchSent, pauseProject, resumeProject } from './commands';
import { logDecision } from './questions';
import { MAX_FIX_TRIES, MAX_RESTARTS, MAX_STAGE_FIXES, newMilestone } from './record';
import { reorderRoadmap } from './reorder';
import { setDefaultReviewer } from './reviewer';
import { PROJECT_SHOTS_MAX, screenName } from './shots';
import { RERUN_SHOWS_MS } from './stages';
import { projectsPass } from './sweep';
import { landingTurn } from './turns';
import { picturePath, projectShotUploads } from './upload';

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
  await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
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

/**
 * What a review thread was last told to review: a later round sent to the kept reviewer, else the brief it was started
 * with.
 */
async function lastBrief(threadId: string) {
  return sends(threadId).at(-1) ?? String((await launchOf(threadId))?.args.message);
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

describe('a decision made while a builder works', () => {
  it('retries the same steer once, skipping what was in the brief and leaving review alone', async () => {
    const { projectId } = await aProject({});
    const decide = (choice: string) =>
      t.commit(IDS.dusty, logDecision, {
        projectId,
        level: 'small',
        title: 'Export',
        choice,
        why: 'The importer needs it',
      });
    await decide('Use quotes');
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    expect((await launchOf(lead))?.args.message).toContain('Use quotes');
    const runs = t3.threads.get(lead)?.runs.length;
    await decide('Use tabs');
    t3.knobs.failSends = 1;
    await projectsPass(t.services);
    await projectsPass(t.services);
    await projectsPass(t.services);
    const attempts = t3.calls.filter((c) => c.name === 't3_thread_send' && c.args.threadId === lead);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.args).toMatchObject({ mode: 'steer', message: expect.stringContaining('Use tabs') });
    expect(attempts[0]?.args.clientRequestId).toBe(attempts[1]?.args.clientRequestId);
    expect(t3.threads.get(lead)?.runs.length).toBe(runs);
    expect((await milestone(projectId)).m.handoffs.decisionsSent).toBe(2);
    await hand(projectId, 'backend', await push());
    await decide('Use a header');
    await projectsPass(t.services);
    expect(sends(lead)).toHaveLength(2);
    expect(sends(await thread(projectId, 'review'))).toEqual([]);
  });
});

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

  it('passes on target with before: null when the base commit finished checks without the new named check', async () => {
    const { projectId } = await aProject({
      stages: ['optimisation'],
      check: { name: 'new-baseline-memory', target: 1400, better: 'lower' },
    });
    const [head] = await fake().listCommits(REPO, { limit: 1 });
    // Base commit ran CI, but never had the new benchmark workflow that this branch introduces.
    await fake().simulateCheckRun({
      repo: REPO,
      sha: head?.sha as string,
      name: 'ci',
      conclusion: 'success',
    });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');

    // Over target still fails as `target`, not `no_number`.
    const o1 = await push();
    await hand(projectId, 'optimisation', o1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: o1,
      name: 'new-baseline-memory',
      conclusion: 'success',
      summary: 'Memory: 1550 MiB',
    });
    await reviewed(projectId, o1);
    let { m } = await milestone(projectId);
    expect(m).toMatchObject({
      state: 'running',
      fails: { optimisation: 1 },
      handoffs: { fixWhy: 'target', optimisationBefore: null, optimisationAfter: 1550 },
    });
    await projectsPass(t.services);
    expect(sends(lead)[0]).toContain('target');

    // Meeting the target advances straight to the gate with before: null.
    const o2 = await push();
    await hand(projectId, 'optimisation', o2);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: o2,
      name: 'new-baseline-memory',
      conclusion: 'success',
      summary: 'Memory: 146.7 MiB',
    });
    await reviewed(projectId, o2);
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({
      state: 'gate',
      handoffs: { ready: o2, optimisationBefore: null, optimisationAfter: 146.7 },
    });
  });

  it('waits while the base commit still has a running check, then reads before once it completes', async () => {
    const { projectId } = await aProject({
      stages: ['optimisation'],
      check: { name: 'bundle-size', target: 100, better: 'lower' },
    });
    const [head] = await fake().listCommits(REPO, { limit: 1 });
    await fake().simulateCheckRun({
      repo: REPO,
      sha: head?.sha as string,
      name: 'bundle-size',
      status: 'in_progress',
      conclusion: null,
    });
    await projectsPass(t.services);

    const o1 = await push();
    await hand(projectId, 'optimisation', o1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: o1,
      name: 'bundle-size',
      conclusion: 'success',
      summary: 'Bundle: 90 kB',
    });
    await reviewed(projectId, o1);
    // Still waiting for base's running check rather than skipping `before`.
    let { m } = await milestone(projectId);
    expect(m.state).toBe('running');
    expect(m.handoffs.optimisationChecked ?? null).toBeNull();

    // Base check finishes: `before` is read and the stage passes to the gate.
    await fake().simulateCheckRun({
      repo: REPO,
      sha: head?.sha as string,
      name: 'bundle-size',
      conclusion: 'success',
      summary: 'Bundle: 125 kB',
    });
    await projectsPass(t.services);
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({
      state: 'gate',
      handoffs: { ready: o1, optimisationBefore: 125, optimisationAfter: 90 },
    });
  });

  it('pauses with landed_early instead of launching a builder when a saved resume commit is already on main', async () => {
    const [head] = await fake().listCommits(REPO, { limit: 1 });
    const merged = await fake().simulateCommitOn({
      repo: REPO,
      branch: 'main',
      parent: head?.sha,
      message: 'Already merged PR',
      files: ['README.md'],
    });
    const { projectId } = await aProject({
      stages: ['backend'],
      handoffs: { backendResumeCommit: merged },
    });
    const beforeLaunches = t3.calls.filter((c) => c.name === 't3_thread_launch').length;
    await projectsPass(t.services);
    expect(t3.calls.filter((c) => c.name === 't3_thread_launch')).toHaveLength(beforeLaunches);
    const { project } = await milestone(projectId);
    expect(project).toMatchObject({ state: 'paused', pausedWhy: 'landed_early' });

    // If the person looks and resumes anyway, the fresh builder starts from main instead of the already-merged resume commit.
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    await projectsPass(t.services);
    const launched = await launchOf(await thread(projectId, 'lead'));
    expect(launched?.args.workspaceStrategy).toMatchObject({ baseRef: 'main', startFromOrigin: true });
    expect(String(launched?.args.message)).not.toContain(`up to commit ${merged}`);
  });
});

describe('the second reviewer', () => {
  it('keeps new blockers and reuses only regression coverage confirmed by the independent reviewer', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const reviewMessage = async () => lastBrief(await thread(projectId, 'review'));
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    expect(await reviewMessage()).not.toContain('git diff');
    await reviewed(projectId, b1, 'Duplicate export\n[whombat: review failed]');
    await projectsPass(t.services);
    const b2 = await push(['tests/export.ts'], b1);
    t3.finish(lead, `Fixed.\n[whombat: tests tests/export.ts]\n[whombat: stage backend done ${b2}]`);
    await projectsPass(t.services);
    const second = await reviewMessage();
    expect(second).toContain(`${b1}..HEAD`);
    expect(second).toContain('tests/export.ts');
    expect(second).toContain('Duplicate export');
    await reviewed(
      projectId,
      b2,
      'Missing header\n[whombat: regressions tests/duplicates.ts]\n[whombat: review failed]',
    );
    await projectsPass(t.services);
    const fix = sends(lead).at(-1);
    expect(fix).toContain('Missing header');
    expect(fix).toContain('tests/duplicates.ts');
    expect(fix).not.toContain('Duplicate export');
    const b3 = await push(undefined, b2);
    await hand(projectId, 'backend', b3);
    const third = await reviewMessage();
    expect(third).toContain(`${b2}..HEAD`);
    expect(third).toContain('Missing header');
    expect(third).toContain('tests/duplicates.ts');
    expect(third).not.toContain('tests/export.ts');
    expect(third).not.toContain('Duplicate export');
    // Without renewed confirmation the next builder sees the full history again.
    await reviewed(projectId, b3, 'Wrong quote\n[whombat: review failed]');
    await projectsPass(t.services);
    expect(sends(lead).at(-1)).toContain('Duplicate export');
    expect(sends(lead).at(-1)).toContain('Wrong quote');
  });

  it('sends the same lead back, hands over once to a fresh lead from the last commit, and starts again by itself after both', async () => {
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
    const review2 = await lastBrief(await thread(projectId, 'review'));
    expect(review2).toContain('review round 2');
    expect(review2).toContain('The export has no tests.');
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
    expect(String(lead2Call?.args.message)).toContain('The export has no tests.');
    expect(String(lead2Call?.args.message)).toContain('Still broken in round 2');
    expect(sends(lead1).at(-1)).toContain('The export has no tests.');
    expect(String(lead2Call?.args.message)).toContain(`Still broken in round ${MAX_FIX_TRIES}`);

    // Exhausting the fresh lead's rounds stops the milestone, and it starts again by itself from the last commit
    // instead of pausing for the person.
    for (let round = MAX_FIX_TRIES + 1; round <= MAX_STAGE_FIXES; round++) {
      await projectsPass(t.services);
      lastCommit = await push();
      await hand(projectId, 'backend', lastCommit);
      await reviewed(projectId, lastCommit, `- Still broken in round ${round}.\n[whombat: review failed]`);
    }
    ({ project, m } = await milestone(projectId));
    expect(project.state).toBe('running');
    expect(m).toMatchObject({
      state: 'running',
      fails: {},
      handoffs: { restarts: 1, restartWhy: 'stage_tries' },
    });
    expect(m.handoffs.backendResumeCommit).toBe(lastCommit);
    let all = await db().select().from(projectLaunches).where(eq(projectLaunches.projectId, projectId));
    // One more review than rounds: the one that gave no verdict.
    expect(all.filter((l) => l.kind === 'review')).toHaveLength(MAX_STAGE_FIXES + 1);
    await projectsPass(t.services);
    all = await db().select().from(projectLaunches).where(eq(projectLaunches.projectId, projectId));
    expect(all.filter((l) => l.kind === 'lead')).toHaveLength(3);
    const lead3Call = await launchOf(await thread(projectId, 'lead'));
    expect(lead3Call?.args.workspaceStrategy).toMatchObject({ type: 'worktree', baseRef: lastCommit });
    expect(String(lead3Call?.args.message)).toContain(`Still broken in round ${MAX_STAGE_FIXES}`);
  });
});

describe('the reviewer kept between rounds', () => {
  const reviewLaunches = () =>
    t3.calls.filter((c) => c.name === 't3_thread_launch' && String(c.args.title).startsWith('Review'));

  it('sends the next round to the same reviewer thread, once, and reads only that round’s verdict', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const launched = reviewLaunches().length;
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    const reviewer = await thread(projectId, 'review');
    await reviewed(projectId, b1, 'Duplicate export\n[whombat: review failed]');
    await projectsPass(t.services);
    const b2 = await push(undefined, b1);
    t3.finish(lead, `Fixed.\n[whombat: stage backend done ${b2}]`);
    await projectsPass(t.services);

    // Round 2 goes to the thread that found the problem, with the new commit, what it found and the checklist.
    expect(await thread(projectId, 'review')).toBe(reviewer);
    expect(reviewLaunches()).toHaveLength(launched + 1);
    const told = sends(reviewer);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(b2);
    expect(told[0]).toContain(`${b1}..HEAD`);
    expect(told[0]).toContain('Duplicate export');
    expect(told[0]).toContain('review round 2');
    const runs = t3.threads.get(reviewer)?.runs.length;
    const rows = await db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'review')));
    // The thread is the round's own launch's now; the first round's keeps none, so it is never settled twice.
    expect(rows.filter((r) => r.threadId === reviewer)).toHaveLength(1);
    expect(rows).toHaveLength(2);

    // T3 Code's answer got lost: the same round goes out again with the same id, which T3 Code doesn't deliver twice.
    const round2 = rows.find((r) => r.threadId === reviewer);
    await db()
      .update(projectLaunches)
      .set({ state: 'sent', answeredAt: null })
      .where(eq(projectLaunches.requestId, round2?.requestId ?? ''));
    await projectsPass(t.services);
    const again = t3.calls.filter((c) => c.name === 't3_thread_send' && c.args.threadId === reviewer);
    expect(again).toHaveLength(2);
    expect(again[0]?.args.clientRequestId).toBe(again[1]?.args.clientRequestId);
    expect(t3.threads.get(reviewer)?.runs.length).toBe(runs);
    expect(t3.threads.get(reviewer)?.sent).toHaveLength(1);
    expect(await thread(projectId, 'review')).toBe(reviewer);

    // While the round's own run works, nothing is read: the round before's verdict isn't this one's.
    expect((await milestone(projectId)).m).toMatchObject({
      fails: { backend: 1 },
      handoffs: { backendCommit: b2 },
    });
    await reviewed(projectId, b2, 'Fixed now.\n[whombat: review passed]');
    const { m } = await milestone(projectId);
    expect(m.handoffs.backendReviewed).toBe(b2);
    expect(m.handoffs.backendReviewer ?? null).toBeNull();
  });

  it('starts a fresh reviewer when the kept thread didn’t end cleanly, or Settings name another reviewer', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    const first = await thread(projectId, 'review');
    await reviewed(projectId, b1, 'Missing header\n[whombat: review failed]');
    await projectsPass(t.services);

    // Someone stopped the thread in T3 Code: round 2 launches a new reviewer, with the whole brief.
    t3.finish(first, 'Stopped.', 'interrupted');
    const b2 = await push(undefined, b1);
    t3.finish(lead, `Fixed.\n[whombat: stage backend done ${b2}]`);
    await projectsPass(t.services);
    const second = await thread(projectId, 'review');
    expect(second).not.toBe(first);
    const launch = await launchOf(second);
    expect(launch?.args.workspaceStrategy).toMatchObject({ type: 'worktree', baseRef: b2 });
    expect(String(launch?.args.message)).toContain('Missing header');
    expect((await milestone(projectId)).m.handoffs.backendHard ?? 0).toBe(0);
    await reviewed(projectId, b2, 'Wrong quote\n[whombat: review failed]');
    await projectsPass(t.services);

    // The owner chose a reviewer since: the thread of T3 Code's own choice doesn't take round 3.
    const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
    expect(
      (await rootAnswer(t.services, 'POST', `/projects/${projectId}/default-reviewer`, opus)).status,
    ).toBe(200);
    const b3 = await push(undefined, b2);
    t3.finish(lead, `Fixed.\n[whombat: stage backend done ${b3}]`);
    await projectsPass(t.services);
    const third = await thread(projectId, 'review');
    expect(third).not.toBe(second);
    expect(sends(second)).toEqual([]);
    expect((await launchOf(third))?.args.modelSelection).toMatchObject({ model: opus.model });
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

  it('fails fast on a red check even while others still run and a required check has not reported yet', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', status: 'in_progress' });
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

  it('passes half an hour after the hand-off when a required check never started, once the ones that did passed', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      // A green check beside it isn't the required one: it waits, naming what it waits for.
      await reviewed(projectId, b1);
      await handedAgo(projectId, 29);
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m.handoffs.backendChecked ?? null).toBeNull();
      expect(m.handoffs.activity).toContain('ci/required');
      expect(m.handoffs.activity).toContain('1 other check passed');
      // The landing checks what the default branch requires: the stage doesn't wait for it longer.
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      const after = await milestone(projectId);
      ({ m } = after);
      expect(after.project.state).toBe('running');
      expect(m.fails).toEqual({});
      expect(m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1, backendDone: b1 } });
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('takes a paused project off Home’s working task, and puts it back when it goes on', async () => {
    const { projectId, planId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const [burrow] = await db().select().from(burrows).where(eq(burrows.id, t.burrowId));
    const mara = await loadPrincipalRow(db(), IDS.mara);
    if (!burrow || !mara) throw new Error('no viewer');
    const viewer = { burrow, principal: mara };
    const working = (await homeOverview(t.services, viewer)).summary.working;
    expect((await workingTask(t.services, viewer))?.title).toBe('Roadmap');
    expect((await t.commit(IDS.mara, pauseProject, { projectId, why: 'person' })).status).toBe('ok');
    expect((await homeOverview(t.services, viewer)).summary.working).toBe(working - 1);
    expect((await workingTask(t.services, viewer))?.title).not.toBe('Roadmap');
    expect((await t.commit(IDS.mara, resumeProject, { projectId })).status).toBe('ok');
    const [plan] = await db().select().from(plans).where(eq(plans.id, planId));
    expect(plan?.steps[0]?.state).toBe('active');
    expect((await workingTask(t.services, viewer))?.title).toBe('Roadmap');
  });

  it('re-syncs a paused project plan that still had an active step from before', async () => {
    const { projectId, planId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    await db()
      .update(projects)
      .set({ state: 'paused', pausedWhy: 'stalled', pausedFrom: 'running' })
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

  it('carries on by itself with a project paused while a required check never reported', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId, planId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      // Paused the way such a check used to pause it.
      await handedAgo(projectId, 181);
      await db()
        .update(projects)
        .set({ state: 'paused', pausedWhy: 'missing_check', pausedFrom: 'running' })
        .where(eq(projects.id, projectId));
      const said = async () =>
        (await db().select().from(messages).where(eq(messages.threadRootId, ROOT))).length;
      const before = await said();
      await projectsPass(t.services);
      const after = await milestone(projectId);
      expect(after.project).toMatchObject({ state: 'running', pausedWhy: null });
      // Its commit and review stand: it goes on to the gate without building or reviewing again.
      expect(after.m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1, backendDone: b1 } });
      const [planRow] = await db().select().from(plans).where(eq(plans.id, planId));
      expect(planRow?.steps[0]?.state).toBe('active');
      expect(await said()).toBeGreaterThan(before);
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  /** A GitHub Actions job's page in workflow run `run`. */
  const jobPage = (run: number, job: number) => `https://github.com/${REPO}/actions/runs/${run}/job/${job}`;

  /** Runs `fn` with the box's clock `ms` ahead. */
  async function ahead<T>(ms: number, fn: () => Promise<T>): Promise<T> {
    const real = t.services.clock;
    t.services.clock = () => new Date(real().getTime() + ms);
    try {
      return await fn();
    } finally {
      t.services.clock = real;
    }
  }

  /** The check run of that name on the commit, as GitHub has it now. */
  async function runOf(sha: string, name: string) {
    const res = await fake().checkRuns(REPO, sha, null);
    return res.modified ? res.data.find((r) => r.name === name) : undefined;
  }

  it('waits out a billing refusal without spending a builder attempt, then resumes on the same commit', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const sha = await push();
    await hand(projectId, 'backend', sha);
    const job = { repo: REPO, sha, name: 'build', url: jobPage(9700, 9701) };
    await fake().simulateCheckRun({
      ...job,
      conclusion: 'failure',
      annotations: ['The job was not started because recent account payments have failed.'],
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    await ahead(7 * 60 * 60_000, () => projectsPass(t.services));
    expect((await milestone(projectId)).m).toMatchObject({
      state: 'running',
      fails: {},
      handoffs: { billingCommit: sha, backendReviewed: sha },
    });
    expect(await thread(projectId, 'lead')).toBe(lead);
    await fake().simulateCheckRun({ ...job, url: jobPage(9700, 9702), conclusion: 'success' });
    await projectsPass(t.services);
    expect((await milestone(projectId)).m).toMatchObject({
      state: 'gate',
      handoffs: { billingCommit: null, backendChecked: sha },
    });
  });

  it('asks for one retry of the blocked commit when GitHub resumes running jobs on the default branch', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const sha = await push();
    await hand(projectId, 'backend', sha);
    const job = { repo: REPO, sha, name: 'build', url: jobPage(9703, 9704) };
    await fake().simulateCheckRun({
      ...job,
      conclusion: 'failure',
      annotations: ['The job was not started because recent account payments have failed.'],
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    const [head] = await fake().listCommits(REPO, { limit: 1 });
    if (!head) throw new Error('No default branch');
    await fake().simulateCheckRun({
      ...job,
      sha: head.sha,
      url: jobPage(9705, 9706),
      conclusion: 'success',
      durationMs: 0,
    });
    await ahead(10 * 60_000, async () => {
      await projectsPass(t.services);
      await projectsPass(t.services);
    });
    expect(fake().reruns.filter((r) => r.runId === 9703)).toHaveLength(1);
    expect((await milestone(projectId)).m.fails).toEqual({});
    const retry = await runOf(sha, 'build');
    expect(retry?.status).toBe('queued');
    await fake().simulateCheckRun({ ...job, url: retry?.url, conclusion: 'success' });
    await projectsPass(t.services);
    expect((await milestone(projectId)).m.state).toBe('gate');
  });

  it('runs a check GitHub cancelled once more, and passes once it ends green', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9100, 9101),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    const asked = fake().reruns.length;
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    expect(fake().reruns.slice(asked)).toEqual([{ repo: REPO, runId: 9100 }]);
    // While it runs again nothing is asked twice.
    await projectsPass(t.services);
    expect(fake().reruns.length).toBe(asked + 1);
    const again = await runOf(b1, 'public-ci');
    expect(again?.status).toBe('queued');
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'success',
      url: again?.url,
    });
    await projectsPass(t.services);
    ({ m } = await milestone(projectId));
    expect(m.fails).toEqual({});
    expect(m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1 } });
  });

  it('fails the stage as GitHub’s doing when a check it ran once more is stopped again', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'timed_out',
      url: jobPage(9200, 9201),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    const again = await runOf(b1, 'public-ci');
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: again?.url,
    });
    await projectsPass(t.services);
    const { m } = await milestone(projectId);
    expect(m).toMatchObject({
      state: 'running',
      fails: { backend: 1 },
      handoffs: { fixWhy: 'stopped', backendReviewed: b1 },
    });
    expect(m.handoffs.fixDetail).toContain('public-ci');
    await projectsPass(t.services);
    expect(sends(lead).at(-1)).toContain('gh run rerun');
  });

  it('fails the stage at once when GitHub won’t run a stopped check again', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'startup_failure' as 'cancelled',
      url: jobPage(9300, 9301),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    fake().failNextRerun = new GitHubError('Forbidden', 403);
    await projectsPass(t.services);
    const { m } = await milestone(projectId);
    expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'stopped' } });
    expect(m.handoffs.fixDetail).toContain('wouldn’t let Whombat');
    expect(m.handoffs.fixDetail).toContain('workflow');
  });

  it('keeps a passed review when a check fails: the same commit handed on again goes straight to the checks', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', status: 'in_progress' });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', conclusion: 'failure' });
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { backendReviewed: b1 } });
    await projectsPass(t.services);
    // A flaky test run again green on GitHub: the lead hands on the same commit.
    await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', conclusion: 'success' });
    const reviews = async () =>
      (
        await db()
          .select()
          .from(projectLaunches)
          .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'review')))
      ).length;
    const before = await reviews();
    t3.runAgain(lead);
    await hand(projectId, 'backend', b1);
    ({ m } = await milestone(projectId));
    expect(await reviews()).toBe(before);
    expect(m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1 } });
  });

  it('reads a half-hour pass again before the stage moves on: a check that started since must pass', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', conclusion: 'success' });
      // Half an hour on, the required check never started: the checks pass for now, while the review still runs.
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m.handoffs).toMatchObject({ backendChecked: b1, backendProvisional: b1 });
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', status: 'in_progress' });
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ state: 'running', handoffs: { backendReviewed: b1 } });
      expect(m.handoffs.backendDone ?? null).toBeNull();
      expect(m.handoffs.activity).toContain('e2e');
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', conclusion: 'failure' });
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({
        state: 'running',
        fails: { backend: 1 },
        handoffs: { fixWhy: 'ci', fixDetail: 'e2e', backendReviewed: b1 },
      });
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('reads a half-hour pass again before the order to land, and sends a late red check back to the builder', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const lead = await thread(projectId, 'lead');
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'gate', handoffs: { ready: b1, backendProvisional: b1 } });
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', conclusion: 'failure' });
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({
        state: 'running',
        approvedCommit: null,
        fails: { backend: 1 },
        handoffs: { ready: null, fixWhy: 'ci', backendReviewed: b1 },
      });
      expect(sends(lead).some((x) => x.includes('Land exactly'))).toBe(false);
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('starts the checks over when a half-hour pass waits 90 minutes on a check that started since', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'unit', conclusion: 'success' });
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', status: 'in_progress' });
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m.handoffs).toMatchObject({ backendReviewed: b1, backendProvisional: b1 });
      // 90 minutes on, the check that started since still runs: the builder hears of it, its review stays.
      await handedAgo(projectId, 91);
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({
        state: 'running',
        fails: { backend: 1 },
        handoffs: { fixWhy: 'ci', backendReviewed: b1 },
      });
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('reads a half-hour pass again before an order to land T3 Code missed goes out again', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const lead = await thread(projectId, 'lead');
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      t3.knobs.failSends = 1;
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'landing', approvedCommit: b1 });
      expect(m.handoffs.landTold ?? null).toBeNull();
      const sent = sends(lead).length;
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', conclusion: 'failure' });
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({
        state: 'running',
        approvedCommit: null,
        fails: { backend: 1 },
        handoffs: { ready: null, fixWhy: 'ci', backendReviewed: b1 },
      });
      expect(
        sends(lead)
          .slice(sent)
          .some((x) => x.includes('Land exactly')),
      ).toBe(false);
    } finally {
      t3.knobs.failSends = 0;
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('waits at the gate as checks running on a check that started since, and sends it back after 90 minutes', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    try {
      const { projectId, planId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const lead = await thread(projectId, 'lead');
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', status: 'in_progress' });
      await projectsPass(t.services);
      let { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'gate', handoffs: { ready: b1, landingChecks: b1 } });
      const [plan] = await db().select().from(plans).where(eq(plans.id, planId));
      expect(plan?.steps[0]?.stateLabel).toContain('Checks running');
      // 90 minutes on, it still runs: back to its builder as its checks, its review kept.
      await handedAgo(projectId, 91);
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({
        state: 'running',
        approvedCommit: null,
        fails: { backend: 1 },
        handoffs: { ready: null, fixWhy: 'ci', backendReviewed: b1 },
      });
      expect(sends(lead).some((x) => x.includes('Land exactly'))).toBe(false);
    } finally {
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('reads a half-hour pass again right before the first order to land, for a check that started during the gate', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['ci/required'] });
    const real = fake().compareStatus.bind(fake());
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const lead = await thread(projectId, 'lead');
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      // A check starts while the gate reads the branch.
      const started = vi.spyOn(fake(), 'compareStatus').mockImplementation(async (repo, base, head) => {
        await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', status: 'in_progress' });
        return real(repo, base, head);
      });
      await projectsPass(t.services);
      started.mockRestore();
      let { m } = await milestone(projectId);
      expect(m).toMatchObject({ state: 'landing', approvedCommit: b1, handoffs: { landingChecks: b1 } });
      expect(m.handoffs.landTold ?? null).toBeNull();
      expect(m.handoffs.activity).toContain('e2e');
      expect(sends(lead).some((x) => x.includes('Land exactly'))).toBe(false);
      await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'e2e', conclusion: 'success' });
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m.handoffs.landTold).toBe(b1);
      // The card's note of that check went with it: the landing shows its own news.
      expect(m.handoffs.activity ?? null).toBeNull();
      expect(sends(lead).some((x) => x.includes('Land exactly'))).toBe(true);
    } finally {
      vi.restoreAllMocks();
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('tells the builder once GitHub didn’t answer for its branch rules for an hour, with no checks on its commit', async () => {
    const rules = vi.spyOn(fake(), 'requiredStatusChecks').mockRejectedValue(new Error('GitHub is down'));
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      await projectsPass(t.services);
      await handedAgo(projectId, 61);
      // GitHub stopped answering half an hour after the hand-on: the stage waits one more half hour.
      await ahead(-31 * 60_000, () => projectsPass(t.services));
      let { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'ci', backendReviewed: b1 } });
      expect(m.handoffs.fixDetail).toContain('branch rules');
    } finally {
      rules.mockRestore();
    }
  });

  it('tells the builder once GitHub couldn’t say for an hour whether its pull request merges', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['public-ci'] });
    const real = fake().getPullRequest.bind(fake());
    const unjudged = vi
      .spyOn(fake(), 'getPullRequest')
      .mockImplementation(async (repo, n) => ({ ...(await real(repo, n)), mergeableState: 'unknown' }));
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const branch = `unsure-${Math.random()}`;
      const [head] = await fake().listCommits(REPO, { limit: 1 });
      const b1 = await fake().simulateCommitOn({ repo: REPO, branch, parent: head?.sha, files: ['a.ts'] });
      await fake().createPullRequest({ repo: REPO, head: branch, base: 'main', title: 'A', body: 'Draft' });
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 61);
      await ahead(-31 * 60_000, () => projectsPass(t.services));
      let { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'ci', backendReviewed: b1 } });
      expect(m.handoffs.fixDetail).toContain('merges');
    } finally {
      unjudged.mockRestore();
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('tells the builder in words of their own when GitHub’s pull requests couldn’t be read for half an hour', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['public-ci'] });
    const unread = vi.spyOn(fake(), 'openPullRequests').mockRejectedValue(new Error('GitHub is down'));
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 61);
      await ahead(-31 * 60_000, () => projectsPass(t.services));
      let { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'ci', backendReviewed: b1 } });
      expect(m.handoffs.fixDetail).toContain('couldn’t read GitHub’s pull requests for half an hour');
    } finally {
      unread.mockRestore();
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('reads the pull request from GitHub’s last answer while its branch rules can’t be read', async () => {
    const rules = vi.spyOn(fake(), 'requiredStatusChecks').mockRejectedValue(new Error('GitHub is down'));
    const pulls = vi.spyOn(fake(), 'openPullRequests');
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      await projectsPass(t.services);
      await handedAgo(projectId, 31);
      await projectsPass(t.services);
      const reads = pulls.mock.calls.length;
      await projectsPass(t.services);
      await projectsPass(t.services);
      expect(pulls.mock.calls.length).toBe(reads);
      const { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
    } finally {
      rules.mockRestore();
      pulls.mockRestore();
    }
  });

  it('never takes a pull request GitHub didn’t answer for, or hasn’t judged yet, as one that can merge', async () => {
    fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: ['public-ci'] });
    const real = fake().getPullRequest.bind(fake());
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const branch = `unjudged-${Math.random()}`;
      const [head] = await fake().listCommits(REPO, { limit: 1 });
      const b1 = await fake().simulateCommitOn({ repo: REPO, branch, parent: head?.sha, files: ['a.ts'] });
      await fake().createPullRequest({ repo: REPO, head: branch, base: 'main', title: 'A', body: 'Draft' });
      await hand(projectId, 'backend', b1);
      await reviewed(projectId, b1);
      await handedAgo(projectId, 31);
      const failedRead = vi
        .spyOn(fake(), 'openPullRequests')
        .mockRejectedValueOnce(new Error('GitHub is down'));
      await projectsPass(t.services);
      failedRead.mockRestore();
      let { m } = await milestone(projectId);
      expect(m.handoffs.backendChecked ?? null).toBeNull();
      const unjudged = vi
        .spyOn(fake(), 'getPullRequest')
        .mockImplementation(async (repo, n) => ({ ...(await real(repo, n)), mergeableState: 'unknown' }));
      await ahead(31_000, () => projectsPass(t.services));
      const reads = unjudged.mock.calls.length;
      expect(reads).toBeGreaterThan(0);
      // Still working it out, GitHub is asked again only after a moment, also past the half hour.
      await ahead(31_000, () => projectsPass(t.services));
      expect(unjudged.mock.calls.length).toBe(reads);
      unjudged.mockRestore();
      ({ m } = await milestone(projectId));
      expect(m.handoffs.backendChecked ?? null).toBeNull();
      expect(m.handoffs.activity).toContain('can merge');
      expect(m.fails).toEqual({});
      // GitHub says it can merge: the half hour lets it go on.
      await ahead(62_000, () => projectsPass(t.services));
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1, backendProvisional: b1 } });
    } finally {
      vi.restoreAllMocks();
      fake().simulateRequiredChecks({ repo: REPO, branch: 'main', checks: [] });
    }
  });

  it('waits for the next pass when no checks started and GitHub didn’t answer for the branch rules', async () => {
    try {
      const { projectId } = await aProject({ stages: ['backend'] });
      await projectsPass(t.services);
      const b1 = await push();
      await hand(projectId, 'backend', b1);
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      await projectsPass(t.services);
      await handedAgo(projectId, 31);
      const rules = vi
        .spyOn(fake(), 'requiredStatusChecks')
        .mockRejectedValueOnce(new Error('GitHub is down'));
      await projectsPass(t.services);
      rules.mockRestore();
      let { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
      expect(m.handoffs.backendChecked ?? null).toBeNull();
      // Answered, the repository requires none: nothing to wait for.
      await projectsPass(t.services);
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ state: 'gate', handoffs: { backendChecked: b1 } });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('runs a check GitHub stopped again as soon as it ended, while other checks still run', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9400, 9401),
    });
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'e2e',
      status: 'in_progress',
      url: jobPage(9500, 9501),
    });
    const asked = fake().reruns.length;
    await projectsPass(t.services);
    const { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    expect(fake().reruns.slice(asked)).toEqual([{ repo: REPO, runId: 9400 }]);
  });

  it('runs a stopped check once more for the same commit handed on again, rather than failing it at once', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'timed_out',
      url: jobPage(9600, 9601),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    const again = await runOf(b1, 'public-ci');
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: again?.url,
    });
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'stopped' } });
    await projectsPass(t.services);
    // The builder hands on the same commit without running the check itself: once its own run had a few minutes to
    // show, Whombat runs it once more.
    const asked = fake().reruns.length;
    t3.runAgain(lead);
    await hand(projectId, 'backend', b1);
    expect(fake().reruns.length).toBe(asked);
    await ahead(RERUN_SHOWS_MS, () => projectsPass(t.services));
    ({ m } = await milestone(projectId));
    expect(m.fails).toEqual({ backend: 1 });
    expect(fake().reruns.slice(asked)).toEqual([{ repo: REPO, runId: 9600 }]);
  });

  it('asks GitHub to run a stopped job again only once the other jobs of its workflow run ended', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9700, 9701),
    });
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'e2e',
      status: 'in_progress',
      url: jobPage(9700, 9702),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    const asked = fake().reruns.length;
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    expect(fake().reruns.length).toBe(asked);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'e2e',
      conclusion: 'success',
      url: jobPage(9700, 9702),
    });
    await projectsPass(t.services);
    ({ m } = await milestone(projectId));
    expect(m.fails).toEqual({});
    expect(fake().reruns.slice(asked)).toEqual([{ repo: REPO, runId: 9700 }]);
  });

  it('waits for a job of the stopped check’s workflow run that still runs beside a newer job of its name', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9900, 9901),
    });
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'build',
      conclusion: 'success',
      url: jobPage(9950, 9951),
    });
    // The stopped check's own workflow run has a job named like another workflow's newer one, still running.
    const real = fake().checkRuns.bind(fake());
    vi.spyOn(fake(), 'checkRuns').mockImplementation(async (repo, sha, etag) => {
      const res = await real(repo, sha, etag);
      const newer = res.modified ? res.data.find((r) => r.name === 'build') : undefined;
      if (!res.modified || sha !== b1 || !newer) return res;
      const older = { ...newer, id: 1, status: 'in_progress', conclusion: null, url: jobPage(9900, 9902) };
      return { ...res, data: [...res.data, older] };
    });
    try {
      t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
      const asked = fake().reruns.length;
      await projectsPass(t.services);
      const { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
      expect(fake().reruns.length).toBe(asked);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('asks again next pass when GitHub didn’t answer a re-run, rather than taking it as a refusal', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9960, 9961),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    fake().failNextRerun = new GitHubError('Bad Gateway', 502);
    const asked = fake().reruns.length;
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    expect(fake().reruns.length).toBe(asked);
    await projectsPass(t.services);
    ({ m } = await milestone(projectId));
    expect(m.fails).toEqual({});
    expect(fake().reruns.slice(asked)).toEqual([{ repo: REPO, runId: 9960 }]);
  });

  it('sends the builder back once GitHub didn’t answer re-runs for half an hour', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9970, 9971),
    });
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    const rerun = vi.spyOn(fake(), 'rerunFailedJobs').mockRejectedValue(new GitHubError('Bad Gateway', 502));
    try {
      await projectsPass(t.services);
      await ahead(10 * 60_000, () => projectsPass(t.services));
      let { m } = await milestone(projectId);
      expect(m.fails).toEqual({});
      expect(rerun).toHaveBeenCalledTimes(2);
      await ahead(31 * 60_000, () => projectsPass(t.services));
      ({ m } = await milestone(projectId));
      expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'stopped' } });
      expect(m.handoffs.fixDetail).toContain('public-ci');
      expect(rerun).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('remembers a re-run GitHub refused while the review ran, and says so once its verdict is in', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'cancelled',
      url: jobPage(9800, 9801),
    });
    fake().failNextRerun = new GitHubError('Forbidden', 403);
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'stopped', backendReviewed: b1 } });
    expect(m.handoffs.fixDetail).toContain('wouldn’t let Whombat');
  });

  it('leaves checks that stopped before the hand-on a few minutes, for the runs the builder started itself', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const b1 = await push();
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'timed_out',
      url: jobPage(9900, 9901),
    });
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'buildkite',
      conclusion: 'cancelled',
      url: 'https://buildkite.example.com/builds/2',
    });
    const asked = fake().reruns.length;
    await hand(projectId, 'backend', b1);
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    expect(fake().reruns.length).toBe(asked);
    // The builder's own runs show up and pass: nothing was asked for them.
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'public-ci',
      conclusion: 'success',
      url: jobPage(9900, 9902),
    });
    await fake().simulateCheckRun({ repo: REPO, sha: b1, name: 'buildkite', conclusion: 'success' });
    await ahead(RERUN_SHOWS_MS, () => projectsPass(t.services));
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({ state: 'gate', fails: {}, handoffs: { backendChecked: b1 } });
    expect(fake().reruns.length).toBe(asked);
  });

  it('keeps a running review when a check Whombat can’t run again stopped, and fails the stage after its verdict', async () => {
    const { projectId } = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const b1 = await push();
    await hand(projectId, 'backend', b1);
    // Not a GitHub Actions check: Whombat can't run it again.
    await fake().simulateCheckRun({
      repo: REPO,
      sha: b1,
      name: 'buildkite',
      conclusion: 'cancelled',
      url: 'https://buildkite.example.com/builds/1',
    });
    await projectsPass(t.services);
    let { m } = await milestone(projectId);
    expect(m.fails).toEqual({});
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    ({ m } = await milestone(projectId));
    expect(m).toMatchObject({ fails: { backend: 1 }, handoffs: { fixWhy: 'stopped', backendReviewed: b1 } });
    await projectsPass(t.services);
    const told = sends(lead).at(-1) ?? '';
    expect(told).toContain('buildkite');
    expect(told).toContain('Actions');
    expect(told).toContain('straight to the checks');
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
    const { projectId } = await aProject({
      stages: ['backend'],
      handoffs: { backendHard: 2, restarts: MAX_RESTARTS },
    });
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

  it('returns both objections to the builder and requires clearance of the exact landing revision, even on retry', async () => {
    const title = 'Export review';
    const question = 'Can the export ship?';
    const { projectId } = await aProject({
      councils: [{ title, question, required: true, councilId: null }],
    });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const check = async (sha: string, verdict: 'changes needed' | 'agree') => {
      const turn = await wakeTurn();
      const sat = await turn.call('council_start', {
        kind: 'review',
        title,
        question,
        intro: 'Reviewing the export.',
      });
      await turn.close();
      expect(sat).toMatchObject({ status: 'started' });
      const [row] = await db().select().from(councils).where(eq(councils.id, sat.councilId));
      if (!row) throw new Error('No council');
      expect((await milestone(projectId)).m.councils[0]?.reviewCommit).toBe(sha);
      const reviewLaunch = t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1)?.args;
      expect(reviewLaunch?.workspaceStrategy).toMatchObject({ baseRef: sha });
      if (verdict === 'agree') expect(reviewLaunch?.message).toContain('Finding 1');
      await t.commit(IDS.dusty, syncCouncil, {
        councilId: row.id,
        reviewers: row.seats.map((seat, position) => ({
          ...seat,
          position,
          threadId: `${row.id}-${position}`,
          stage: 'research' as const,
          round: 1,
          state: 'done' as const,
          url: null,
          startedAt: null,
          answer: `Finding ${position}\nVerdict: ${verdict}`,
        })),
      });
      await db().update(councils).set({ state: 'done' }).where(eq(councils.id, row.id));
    };
    const first = await push();
    await hand(projectId, 'backend', first);
    await reviewed(projectId, first);
    await check(first, 'changes needed');
    await projectsPass(t.services);
    await projectsPass(t.services);
    expect(sends(lead)[0]).toContain('Finding 0');
    expect(sends(lead)[0]).toContain('Finding 1');
    const fixed = await push(undefined, first);
    await hand(projectId, 'backend', fixed);
    await reviewed(projectId, fixed);
    await projectsPass(t.services);
    expect(sends(lead).some((x) => x.includes('Land exactly'))).toBe(false);
    await check(fixed, 'agree');
    await projectsPass(t.services);
    expect(sends(lead).at(-1)).toContain(`Land exactly`);
    expect(sends(lead).at(-1)).toContain(fixed);
    // A landing repair changes the commit. The previous council's votes cannot travel with it.
    const changed = await push(undefined, fixed);
    await hand(projectId, 'backend', changed);
    await reviewed(projectId, changed);
    await projectsPass(t.services);
    expect((await milestone(projectId)).m.state).toBe('gate');
    expect(sends(lead).filter((x) => x.includes('Land exactly'))).toHaveLength(1);
    // Re-checks of the same council after fixes count in nothing and don't wait for tomorrow: only the first sitting
    // is in the day's councils.
    const recheck = await milestone(projectId);
    expect(recheck.project.day?.councils).toBe(1);
    expect(recheck.m.councils[0]?.councilId).toBeNull();
    expect(recheck.m.handoffs.councilCappedDay ?? null).toBeNull();
    await projectsPass(t.services);
    expect(
      Object.keys((await milestone(projectId)).m.handoffs).some((key) => key.startsWith('woke:council:0:2:')),
    ).toBe(true);
    await check(changed, 'agree');
    await projectsPass(t.services);
    expect(sends(lead).at(-1)).toContain(changed);
  });

  it('keeps a condition accepted on an advisory council through an unsent landing retry', async () => {
    const title = 'Storage policy';
    const question = 'Which records should expire?';
    const ready = await push();
    const { projectId } = await aProject({
      state: 'gate',
      stage: 'backend',
      handoffs: { ready, backendCommit: ready, backendDone: ready },
      councils: [{ title, question, required: false, councilId: null }],
    });
    const turn = await wakeTurn();
    const sat = await turn.call('council_start', {
      kind: 'research',
      title,
      question,
      intro: 'Checking storage.',
    });
    const logged = await turn.call('project_decide', {
      projectId,
      level: 'council',
      title,
      councilId: sat.councilId,
      blocking: true,
      choice: 'Remove expired exports',
      why: 'Retention limit',
    });
    await turn.close();
    expect(logged).toMatchObject({ status: 'logged' });
    await db().update(councils).set({ state: 'done' }).where(eq(councils.id, sat.councilId));
    const { m } = await milestone(projectId);
    await db()
      .update(projects)
      .set({ milestones: [{ ...m, state: 'landing', approvedCommit: ready }] })
      .where(eq(projects.id, projectId));
    await projectsPass(t.services);
    expect((await milestone(projectId)).m).toMatchObject({
      state: 'running',
      approvedCommit: null,
      handoffs: { fixWhy: 'council', fixDetail: expect.stringContaining('Remove expired exports') },
    });
  });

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

  it('chooses a reviewer for remaining Default stages without disturbing an active builder or other choices', async () => {
    const { projectId, stepId } = await aProject({
      stages: ['backend', 'frontend'],
      software: { backend: kind({ builder: sol }), frontend: kind({ reviewers: [sol], mustAgree: true }) },
    });
    await projectsPass(t.services);
    const lead = await thread(projectId, 'lead');
    const { project, m } = await milestone(projectId);
    const done = newMilestone({ stepId: 'earlier', stages: ['backend'], state: 'done', doneCheck: 'ok' });
    const queued = newMilestone({
      stepId: 'later',
      stages: ['design'],
      doneCheck: 'ok',
      repo: 'sample/other',
    });
    await db()
      .update(projects)
      .set({ milestones: [m, done, queued] })
      .where(eq(projects.id, projectId));
    const path = `/projects/${projectId}/default-reviewer`;
    expect((await rootAnswer(t.services, 'POST', path, { ...opus, builder: sol })).status).toBe(400);
    expect((await rootAnswer(t.services, 'POST', path, cursor)).status).toBe(409);
    expect(await t.commit(IDS.dusty, setDefaultReviewer, { projectId, reviewer: opus })).toMatchObject({
      status: 'blocked',
      keyNeeded: { id: 'burrow.manage' },
    });
    expect(await rootAnswer(t.services, 'POST', path, opus)).toEqual({ status: 200, body: { changed: 2 } });
    expect(await rootAnswer(t.services, 'POST', path, opus)).toEqual({ status: 200, body: { changed: 0 } });
    const after = (await milestone(projectId)).project;
    expect(after.approval).toEqual(project.approval);
    expect(after.milestones[0]?.handoffs).toEqual(m.handoffs);
    expect(after.milestones[0]?.software?.backend).toMatchObject({ builder: sol, reviewers: [opus] });
    expect(after.milestones[0]?.software?.frontend).toEqual(m.software?.frontend);
    expect(after.milestones[1]).toEqual(done);
    expect(after.milestones[2]?.software?.design?.reviewers).toMatchObject([opus]);
    expect(await thread(projectId, 'lead')).toBe(lead);
    // A watcher that read Default before the change must prepare the review again on its next pass.
    const stale = await t.commit(IDS.dusty, launchSent, {
      projectId,
      milestoneId: stepId,
      stage: 'backend',
      kind: 'review',
      attempt: 1,
      defaultReviewer: true,
      call: {},
    });
    expect(stale).toMatchObject({ status: 'ok', result: { status: 'paused' } });
    await hand(projectId, 'backend', await push());
    const call = await launchOf(await thread(projectId, 'review'));
    expect(call?.args.modelSelection).toMatchObject({
      instanceId: opus.provider,
      model: opus.model,
      options: [{ id: 'effort', value: 'high' }],
    });
  });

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
        .set({ software: true, softwareSetup: null })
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

  it('keeps a paused project’s repository held, and a resumed one waits its turn instead of driving', async () => {
    const a = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    expect((await milestone(a.projectId)).m.state).toBe('running');
    // From before a paused project held its repository: another project's milestone is at work on it too.
    const b = await aProject({ stages: ['backend'], state: 'running' });
    await db()
      .update(projects)
      .set({ state: 'paused', pausedWhy: 'person', pausedFrom: 'running' })
      .where(eq(projects.id, b.projectId));
    const leads = async (projectId: string) =>
      (
        await db()
          .select()
          .from(projectLaunches)
          .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')))
      ).length;
    expect((await t.commit(IDS.mara, resumeProject, { projectId: b.projectId })).status).toBe('ok');
    await projectsPass(t.services);
    let resumed = await milestone(b.projectId);
    expect(resumed.project.state).toBe('running');
    expect(resumed.m.handoffs.waitingForRepo).toBe(REPO);
    expect(await leads(b.projectId)).toBe(0);
    // Once the other is done with it, the resumed one goes on.
    await db()
      .update(projects)
      .set({ state: 'withdrawn', endedAt: t.services.clock() })
      .where(eq(projects.id, a.projectId));
    await projectsPass(t.services);
    resumed = await milestone(b.projectId);
    expect(resumed.m.handoffs.waitingForProject ?? null).toBeNull();
    expect(await leads(b.projectId)).toBe(1);
  });

  it('sends a launch T3 Code never answered only once the resumed step’s turn on its repository came', async () => {
    const a = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    expect((await t.commit(IDS.mara, pauseProject, { projectId: a.projectId, why: 'person' })).status).toBe(
      'ok',
    );
    // Its builder's launch went out, but T3 Code never answered it.
    const [lead] = await db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, a.projectId), eq(projectLaunches.kind, 'lead')));
    const requestId = lead?.requestId as string;
    await db()
      .update(projectLaunches)
      .set({ state: 'sent', threadId: null, endedAt: null })
      .where(eq(projectLaunches.requestId, requestId));
    // A day of pause later another project works on the repository.
    await db()
      .update(projects)
      .set({ pausedAt: new Date(t.services.clock().getTime() - 25 * 3600_000) })
      .where(eq(projects.id, a.projectId));
    const b = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    expect((await milestone(b.projectId)).m.state).toBe('running');
    expect((await t.commit(IDS.mara, resumeProject, { projectId: a.projectId })).status).toBe('ok');
    const launches = () =>
      t3.calls.filter((c) => c.name === 't3_thread_launch' && c.args.clientRequestId === requestId).length;
    const before = launches();
    await projectsPass(t.services);
    expect(launches()).toBe(before);
    expect((await milestone(a.projectId)).m.handoffs.waitingForRepo).toBe(REPO);
    // Once the other is done with it, the launch goes out again.
    await db()
      .update(projects)
      .set({ state: 'withdrawn', endedAt: t.services.clock() })
      .where(eq(projects.id, b.projectId));
    await projectsPass(t.services);
    await projectsPass(t.services);
    expect(launches()).toBeGreaterThan(before);
  });

  it('says the project holding the repository is paused, and frees the repository after a day of pause', async () => {
    const a = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    expect((await t.commit(IDS.mara, pauseProject, { projectId: a.projectId, why: 'person' })).status).toBe(
      'ok',
    );
    const b = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    expect((await milestone(b.projectId)).m).toMatchObject({
      state: 'queued',
      handoffs: { waitingForRepo: REPO, waitingForPaused: true },
    });
    const [plan] = await db().select().from(plans).where(eq(plans.id, b.planId));
    expect(plan?.steps[0]?.note).toContain('paused');
    // A day of pause later the other starts there, and the paused one waits its turn once it goes on.
    await db()
      .update(projects)
      .set({ pausedAt: new Date(t.services.clock().getTime() - 25 * 3600_000) })
      .where(eq(projects.id, a.projectId));
    await projectsPass(t.services);
    expect((await milestone(b.projectId)).m).toMatchObject({ state: 'running' });
    expect((await t.commit(IDS.mara, resumeProject, { projectId: a.projectId })).status).toBe('ok');
    const resumed = await milestone(a.projectId);
    expect(resumed.project).toMatchObject({ state: 'running', pausedAt: null });
    expect(resumed.m.handoffs).toMatchObject({ waitingForRepo: REPO, waitingForPaused: null });
  });

  it('lets two projects work in one repository in folders apart, and lands them one at a time', async () => {
    const web = await aProject({ stages: ['backend'], paths: ['apps/web'] });
    const server = await aProject({ stages: ['backend'], paths: ['apps/server'] });
    await projectsPass(t.services);
    expect((await milestone(web.projectId)).m.state).toBe('running');
    expect((await milestone(server.projectId)).m.state).toBe('running');
    // One inside the web step's folder, or one that names none, waits its turn.
    const inside = await aProject({ stages: ['backend'], paths: ['apps/web/src'] });
    const whole = await aProject({ stages: ['backend'] });
    await projectsPass(t.services);
    expect((await milestone(inside.projectId)).m).toMatchObject({
      state: 'queued',
      handoffs: { waitingForRepo: REPO },
    });
    expect((await milestone(whole.projectId)).m.state).toBe('queued');
    for (const id of [inside.projectId, whole.projectId])
      await db()
        .update(projects)
        .set({ state: 'withdrawn', endedAt: t.services.clock() })
        .where(eq(projects.id, id));
    // The web step lands; the server step reaches the gate meanwhile and waits there for it.
    const ready = 'abcdef1234567890abcdef1234567890abcdef12';
    const set = async (id: string, m: Partial<ProjectMilestone>) => {
      const { m: now } = await milestone(id);
      await db()
        .update(projects)
        .set({ milestones: [{ ...now, ...m, handoffs: { ...now.handoffs, ...m.handoffs } }] })
        .where(eq(projects.id, id));
    };
    await set(web.projectId, { state: 'landing', approvedCommit: 'aaaaaaa' });
    await set(server.projectId, { state: 'gate', handoffs: { ready } });
    const gate = () =>
      t.commit(IDS.dusty, gateDecided, {
        projectId: server.projectId,
        stepId: server.stepId,
        commit: ready,
        unknown: false,
        sensitive: false,
      });
    expect(await gate()).toMatchObject({ status: 'ok', result: { next: 'stale' } });
    expect((await milestone(server.projectId)).m.handoffs.landingHeldBy).toBe('Invoice export');
    await set(web.projectId, { state: 'landed' });
    expect(await gate()).toMatchObject({ status: 'ok', result: { next: 'land' } });
    expect((await milestone(server.projectId)).m).toMatchObject({
      state: 'landing',
      handoffs: { landingHeldBy: null },
    });
  });

  it('holds back an order to land while another project’s step lands, and never two such orders for each other', async () => {
    // A went on again after a pause with its order to land still to go out; B was told to land meanwhile.
    const a = await aProject({ state: 'landing', approvedCommit: 'aaaaaaa' });
    const b = await aProject({
      state: 'landing',
      approvedCommit: 'bbbbbbb',
      handoffs: { landTold: 'bbbbbbb' },
    });
    const turn = (p: { projectId: string; stepId: string }) =>
      t.commit(IDS.dusty, landingTurn, { projectId: p.projectId, stepId: p.stepId });
    expect(await turn(a)).toMatchObject({ status: 'ok', result: { waiting: true } });
    expect((await milestone(a.projectId)).m.handoffs.landingHeldBy).toBe('Invoice export');
    // B waits for its order too: A, seen waiting first, lets it go.
    const { m: bNow } = await milestone(b.projectId);
    await db()
      .update(projects)
      .set({ milestones: [{ ...bNow, handoffs: { ...bNow.handoffs, landTold: null } }] })
      .where(eq(projects.id, b.projectId));
    expect(await turn(b)).toMatchObject({ status: 'ok', result: { waiting: false } });
    expect(await turn(a)).toMatchObject({ status: 'ok', result: { waiting: true } });
    // Once B landed, A's order goes out and the name it waited for goes with it.
    await db()
      .update(projects)
      .set({ milestones: [{ ...bNow, state: 'landed' }] })
      .where(eq(projects.id, b.projectId));
    expect(await turn(a)).toMatchObject({ status: 'ok', result: { waiting: false } });
    expect((await milestone(a.projectId)).m.handoffs.landingHeldBy).toBeNull();
  });

  it('refuses wider folders for a step at work where another project’s step works', async () => {
    const web = await aProject({ state: 'running', stage: 'backend', paths: ['apps/web'], needs: [] });
    const server = await aProject({ state: 'running', stage: 'backend', paths: ['apps/server'], needs: [] });
    const order = (paths: string[]) =>
      t.commit(IDS.dusty, reorderRoadmap, {
        projectId: server.projectId,
        steps: [{ step: 1, after: [], paths }],
      });
    await expect(order(['apps'])).rejects.toMatchObject({
      message: 'held',
      extra: { details: { step: 1 } },
    });
    expect((await milestone(server.projectId)).m.paths).toEqual(['apps/server']);
    // Narrower, or apart from the other's, is fine.
    expect(await order(['apps/server/src'])).toMatchObject({ status: 'ok' });
    expect((await milestone(server.projectId)).m.paths).toEqual(['apps/server/src']);
    expect((await milestone(web.projectId)).m.paths).toEqual(['apps/web']);
  });
});

describe('pictures', () => {
  /** A small picture of a screen. */
  function screen(): Buffer {
    const png = new PNG({ width: 400, height: 300 });
    png.data.fill(240);
    return PNG.sync.write(png);
  }

  /** One POST to the lead's picture link, as its curl sends it. */
  async function post(path: string, body: Buffer) {
    const handle = projectShotUploads(t.services);
    const req = Object.assign(Readable.from([body]), {
      method: 'POST',
      url: path,
      headers: { 'content-type': 'image/png', 'content-length': String(body.length) },
    }) as unknown as IncomingMessage;
    let status = 0;
    let text = '';
    const done = new Promise<void>((resolve) => {
      const res = {
        headersSent: false,
        writeHead(st: number) {
          status = st;
          res.headersSent = true;
          return res;
        },
        end(chunk?: string) {
          text = chunk ?? '';
          resolve();
        },
      };
      expect(handle(req, res as unknown as ServerResponse, path.split('?')[0] as string)).toBe(true);
    });
    await done;
    return { status, json: JSON.parse(text || '{}') as Json };
  }

  it('keeps pictures of 12 screens a stage, answers the next one plainly, and leaves the next stage its own room', async () => {
    setShotRunner(t.services, inProcessShots());
    const { projectId, stepId } = await aProject({ stages: ['design', 'frontend'] });
    await projectsPass(t.services);
    const [launch] = await db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')));
    const requestId = launch?.requestId as string;
    const shot = (view: string) =>
      `${picturePath(t.services, requestId)}/shot?view=${encodeURIComponent(view)}&when=after`;
    for (let i = 1; i <= PROJECT_SHOTS_MAX; i++)
      expect((await post(shot(`Screen ${i}`), screen())).status).toBe(200);
    const pictures = async () =>
      (await db().select({ id: attachments.id }).from(attachments).where(ne(attachments.state, 'deleted')))
        .length;
    const before = await pictures();
    const full = await post(shot('One more'), screen());
    expect(full.status).toBe(409);
    expect(full.json.error).toContain(String(PROJECT_SHOTS_MAX));
    // Refused before it was kept: no picture is left behind.
    expect(await pictures()).toBe(before);
    // A screen it has already may come again.
    expect((await post(shot('Screen 1'), screen())).status).toBe(200);
    // The design passes and the same builder goes on to the frontend, which has room of its own.
    await hand(projectId, 'design', await push(['docs/design/export.html']));
    t3.finish(await thread(projectId, 'review'), 'Fine.\n[whombat: review passed]');
    await projectsPass(t.services);
    expect((await milestone(projectId)).m.stage).toBe('frontend');
    const [still] = await db().select().from(projectLaunches).where(eq(projectLaunches.requestId, requestId));
    expect(still).toMatchObject({ stage: 'design', state: 'started' });
    expect((await post(shot('One more'), screen())).status).toBe(200);
    // A screen name the design used too keeps the design's picture.
    expect((await post(shot('Screen 1'), screen())).status).toBe(200);
    const screens = await db()
      .select({ stage: projectShots.stage, view: projectShots.view })
      .from(projectShots)
      .where(eq(projectShots.projectId, projectId));
    const named = screens.filter((x) => screenName(x.view) === 'Screen 1');
    expect(named.map((x) => x.stage).sort()).toEqual(['design', 'frontend']);
    // The release before keeps a screen by its milestone and name: after a rollback it still keeps pictures.
    await db()
      .insert(projectShots)
      .values({
        projectId,
        milestoneId: stepId,
        burrowId: t.burrowId,
        view: 'Screen 1',
        stage: 'design',
        position: 0,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [projectShots.projectId, projectShots.milestoneId, projectShots.view],
        set: { updatedAt: new Date() },
      });
  });
});
