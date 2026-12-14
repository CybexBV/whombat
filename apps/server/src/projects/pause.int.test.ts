/**
 * The person's Pause and Carry on on a project's card (docs/decisions/projects.md), against a real Postgres, a stand-in
 * T3 Code and the in-memory FakeGitHub: Pause stops the builder or reviewer at work in T3 Code, and Carry on lets the
 * same builder go on from where it stopped, or the same commit get a fresh review, without counting a failed try. A
 * press the project moved past changes nothing. Postgres because each press and each step of the pass is a commit.
 */
import { api, buildPath, type ProjectControlBody } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPlan } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  burrows,
  catalogConnections,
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
import { createProject } from './commands';
import { newMilestone, stageLine } from './record';
import { projectsPass } from './sweep';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.pause.test': '192.168.97.10' };
const REPO = 'CybexBV/whombat';

let t3: T3CodeStub;
let connectionId = '';
let cookie = '';
const db = () => t.services.db;

beforeAll(async () => {
  t3 = await startT3Code();
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.97.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_pause_test',
      cidr: '192.168.97.0/24',
      ports: [t3.port],
      note: 'T3',
      addedAt: t.services.clock(),
    });
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://t3.pause.test:${t3.port}` },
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
  const gh = t.services.github.fake;
  if (!gh) throw new Error('no FakeGitHub');
  await gh.addRepo({ fullName: REPO, defaultBranch: 'main' });
  await gh.simulateCommitOn({ repo: REPO, branch: 'main', message: 'Start', files: ['README.md'] });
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

/** A running project of one backend step whose roadmap the person approved. */
async function approvedProject() {
  const made = await t.commit(IDS.dusty, createProject, {
    title: 'Invoice export',
    conversationId: IDS.dmDusty,
    threadRootId: null,
  });
  if (made.status !== 'ok') throw new Error('no project');
  const plan = await t.commit(IDS.dusty, createPlan, {
    conversationId: IDS.dmDusty,
    title: 'Roadmap',
    steps: [{ title: 'Milestone 1' }],
  });
  if (plan.status !== 'ok') throw new Error('no plan');
  const [planRow] = await db().select().from(plans).where(eq(plans.id, plan.result.planId));
  const milestones = (planRow?.steps ?? []).map((s) =>
    newMilestone({ stepId: s.id, stages: ['backend'], doneCheck: 'It works' }),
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
  return made.result.projectId;
}

/** A commit the builder pushes on its own branch, from the default branch's newest. */
async function pushed(): Promise<string> {
  const gh = t.services.github.fake;
  if (!gh) throw new Error('no FakeGitHub');
  const [head] = await gh.listCommits(REPO, { limit: 1 });
  return gh.simulateCommitOn({
    repo: REPO,
    branch: 'project-branch',
    parent: head?.sha,
    message: 'Backend',
    files: ['a.ts'],
  });
}

async function row(id: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, id));
  if (!r) throw new Error('no project');
  return r;
}

async function live(projectId: string, kind: 'lead' | 'review') {
  return db()
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.kind, kind),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
}

/** The person's press on the card, as their app sends it. */
async function press(body: ProjectControlBody) {
  const ep = api.conversations.projectControl;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', conversationId: IDS.dmDusty })}`,
    headers: { cookie },
    payload: body,
  });
  return {
    status: res.statusCode,
    body: res.json() as {
      projects?: { id: string; control?: string; pausedAt?: string }[];
      error?: { message: string };
    },
  };
}

const callsOn = (name: string, threadId: string) =>
  t3.calls.filter((c) => c.name === name && c.args.threadId === threadId);

describe('the person’s Pause and Carry on on a project’s card', () => {
  it('stops the builder at work, and lets the same builder go on from where it stopped without a failed try', async () => {
    const projectId = await approvedProject();
    await projectsPass(t.services);
    const [lead] = await live(projectId, 'lead');
    const thread = lead?.threadId ?? '';
    expect(thread).toBeTruthy();

    const paused = await press({ projectId, action: 'pause' });
    expect(paused.status).toBe(200);
    const card = paused.body.projects?.find((p) => p.id === projectId);
    expect(card?.control).toBe('carryOn');
    expect(await row(projectId)).toMatchObject({ state: 'paused', pausedWhy: 'person' });
    expect(callsOn('t3_thread_interrupt', thread)).toHaveLength(1);

    // A second press on a card that hadn't caught up changes nothing, and says so.
    const again = await press({ projectId, action: 'pause' });
    expect(again.status).toBe(409);
    expect(callsOn('t3_thread_interrupt', thread)).toHaveLength(1);

    const resumed = await press({ projectId, action: 'resume', pausedAt: card?.pausedAt });
    expect(resumed.status).toBe(200);
    expect((await row(projectId)).state).toBe('running');

    // The interrupted run is the pause's: the same builder is told to go on, and no try is counted.
    await projectsPass(t.services);
    const told = callsOn('t3_thread_send', thread).map((c) => String(c.args.message));
    expect(told.some((m) => m.includes(stageLine('backend')))).toBe(true);
    const m = (await row(projectId)).milestones[0];
    expect(m?.state).toBe('running');
    expect(m?.handoffs.backendHard ?? null).toBeNull();
    expect(m?.handoffs.pauseStopped ?? null).toBeNull();
    expect((await live(projectId, 'lead')).map((l) => l.threadId)).toEqual([thread]);

    // It hands its stage on as usual from there.
    const commit = await pushed();
    t3.finish(thread, `Done.\n[whombat: stage backend done ${commit}]`);
    await projectsPass(t.services);
    expect((await row(projectId)).milestones[0]?.handoffs.backendCommit).toBe(commit);
  });

  it('stops a review at work, and gives the same commit a fresh review once it goes on', async () => {
    const projectId = await approvedProject();
    await projectsPass(t.services);
    const [lead] = await live(projectId, 'lead');
    const commit = await pushed();
    t3.finish(lead?.threadId ?? '', `Done.\n[whombat: stage backend done ${commit}]`);
    await projectsPass(t.services);
    const [review] = await live(projectId, 'review');
    expect(review?.threadId).toBeTruthy();

    const paused = await press({ projectId, action: 'pause' });
    expect(paused.status).toBe(200);
    expect(callsOn('t3_thread_interrupt', review?.threadId ?? '')).toHaveLength(1);
    // The builder waits for the review: nothing of it is stopped.
    expect(callsOn('t3_thread_interrupt', lead?.threadId ?? '')).toHaveLength(0);
    expect(await live(projectId, 'review')).toHaveLength(0);

    // A press for a pause the card didn't show (it paused again meanwhile) changes nothing.
    const stale = await press({ projectId, action: 'resume', pausedAt: '2026-01-01T00:00:00.000Z' });
    expect(stale.status).toBe(409);
    expect((await row(projectId)).state).toBe('paused');

    expect((await press({ projectId, action: 'resume' })).status).toBe(200);
    // The first pass ends the stopped review's round, the next starts the fresh one.
    await projectsPass(t.services);
    await projectsPass(t.services);
    const [fresh] = await live(projectId, 'review');
    expect(fresh?.threadId).toBeTruthy();
    expect(fresh?.threadId).not.toBe(review?.threadId);
    const m = (await row(projectId)).milestones[0];
    expect(m?.handoffs.backendHard ?? null).toBeNull();
    expect(m?.handoffs.backendCommit).toBe(commit);
  });
});
