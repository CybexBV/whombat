/**
 * A project's decisions, its questions for the person and its wakes (docs/decisions/projects.md), against a real
 * Postgres, a stand-in T3 Code and the in-memory FakeGitHub: decisions show with their level, questions go out at most
 * once a day, the same event wakes the agent once, a paused project wakes nobody, stalled work starts over once by itself
 * and stops the second time, a project wake's turn reads its event, and the person's unasked-for messages count as
 * nudges. Postgres because each step is a commit.
 */
import { api, buildPath } from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../commands/messages';
import { createPlan } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import { threadCouncilsForRoot } from '../council/root-reads';
import {
  burrows,
  catalogConnections,
  councils,
  dispatches,
  messages,
  type ProjectMilestone,
  plans,
  projectLaunches,
  projects,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { threadWatchesForRoot } from '../t3code/root-reads';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { createProject, stageStalled, wakeProject } from './commands';
import { projectCommit } from './launch';
import { bundleOf } from './questions';
import { DAY_CAPS, MAX_RESTARTS, newMilestone, RESERVED_EVENT_WAKES } from './record';
import { openProjectById, projectLaunchesForRoot, threadProjectForRoot } from './root-reads';
import { projectsPass } from './sweep';
import { PROGRESS_WAKE_MS, STALL_MS, wakeFor } from './wake';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.wakes.test': '192.168.97.10' };
const REPO = 'CybexBV/whombat';
const ROOT = 'msg_dm-mara-1402';

let t3: T3CodeStub;
let connectionId = '';
const db = () => t.services.db;

// biome-ignore lint/suspicious/noExplicitAny: untyped tool answers in a test
type Json = Record<string, any>;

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
      id: 'vnw_wakes_test',
      cidr: '192.168.97.0/24',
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
      fields: { url: `http://t3.wakes.test:${t3.port}` },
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
  await t.services.github.fake?.addRepo({ fullName: REPO, defaultBranch: 'main' });
  await t.services.github.fake?.simulateCommitOn({
    repo: REPO,
    branch: 'main',
    message: 'Start',
    files: ['a'],
  });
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

/** A running, approved project in Mara's thread, its one milestone as `m` says. */
async function aProject(m: Partial<ProjectMilestone> = {}, more: Partial<typeof projects.$inferInsert> = {}) {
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
      ...more,
    })
    .where(eq(projects.id, made.result.projectId));
  return { projectId: made.result.projectId, stepId };
}

async function row(id: string) {
  const [r] = await db().select().from(projects).where(eq(projects.id, id));
  if (!r) throw new Error('no project');
  return r;
}

const projectWakes = () =>
  db()
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.trigger, 'project'), eq(dispatches.conversationId, IDS.dmDusty)));

async function agentPosts(since: Date) {
  const rows = await db()
    .select({ authorId: messages.authorId, createdAt: messages.createdAt, text: messages.text })
    .from(messages)
    .where(eq(messages.conversationId, IDS.dmDusty));
  return rows.filter((m) => m.authorId === IDS.dusty && m.createdAt >= since);
}

/** A turn of Dusty for Mara in the project's thread, with its tools. */
async function turn() {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, { threadRootId: ROOT });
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

const landedMilestone = { state: 'landed' as const, landedCommit: 'a'.repeat(40), runtime: false };

describe('decisions and questions', () => {
  it('shows decisions with their level, and sends the person at most one bundle a day', async () => {
    const { projectId } = await aProject({ state: 'landing', approvedCommit: 'b'.repeat(40) });
    const x = await turn();
    try {
      expect(
        await x.call('project_decide', {
          projectId,
          level: 'small',
          title: 'PDF library',
          choice: 'Use the one we have',
          why: 'No new dependency',
        }),
      ).toMatchObject({ status: 'logged' });
      expect(
        await x.call('project_ask', {
          projectId,
          question: 'Show VAT per line?',
          recommendation: 'Yes, as the screens do',
        }),
      ).toMatchObject({ status: 'queued' });
      const since = t.services.clock();
      await projectsPass(t.services);
      let r = await row(projectId);
      expect(r.questions.map((q) => q.bundle)).toEqual([bundleOf(t.services.clock().toISOString())]);
      expect((await agentPosts(since)).length).toBe(1);

      // A second question the same day waits for tomorrow's bundle.
      const second = await x.call('project_ask', {
        projectId,
        question: 'Name the file?',
        recommendation: 'Date first',
      });
      await projectsPass(t.services);
      r = await row(projectId);
      expect(r.questions.find((q) => q.id === second.questionId)?.bundle).toBeNull();
      expect((await agentPosts(since)).length).toBe(1);
      const yesterday = bundleOf(new Date(t.services.clock().getTime() - 86_400_000).toISOString());
      await db()
        .update(projects)
        .set({ questions: r.questions.map((q) => (q.bundle ? { ...q, bundle: yesterday } : q)) })
        .where(eq(projects.id, projectId));
      await projectsPass(t.services);
      expect((await row(projectId)).questions.find((q) => q.id === second.questionId)?.bundle).toBe(
        bundleOf(t.services.clock().toISOString()),
      );
      expect((await agentPosts(since)).length).toBe(2);

      // The person answers the first: their decision, with its level.
      expect(await x.call('project_answer', { projectId, questionId: 'q-1', answer: 'Yes' })).toMatchObject({
        status: 'ok',
        open: 1,
      });
      const read = await x.call('project_read', { projectId });
      expect(read.project.summary).toContain('- small: PDF library');
      expect(read.project.summary).toContain('- person: Show VAT per line?');
      expect(read.project.summary).toContain('Waiting for the person');
    } finally {
      await x.close();
    }
  });
});

describe('wakes', () => {
  it('wakes the agent once for the same event, however often it is seen', async () => {
    const { projectId, stepId } = await aProject(landedMilestone);
    const before = (await projectWakes()).length;
    await projectsPass(t.services);
    await projectsPass(t.services);
    const again = await t.commit(IDS.dusty, wakeProject, { projectId, stepId, key: 'woke:landed' });
    expect(again).toMatchObject({ result: { status: 'seen' } });
    const wakes = await projectWakes();
    expect(wakes.length).toBe(before + 1);

    // Its turn reads the project and what woke it.
    const woken = wakes.at(-1);
    if (!woken) throw new Error('no wake');
    const ctx = await buildDispatchContext(t.services, woken);
    expect(ctx.project).toMatchObject({ projectId });
    expect(ctx.project?.event).toContain('landed');
    expect(ctx.project?.summary.length).toBeGreaterThan(0);
  });

  it('asks once whether a roadmap from before could run steps side by side, and sets their order under the approval', async () => {
    const plan = await t.commit(IDS.dusty, createPlan, {
      conversationId: IDS.dmDusty,
      title: 'Roadmap',
      steps: [{ title: 'Rooms' }, { title: 'Controls' }, { title: 'Screens' }],
    });
    if (plan.status !== 'ok') throw new Error('no plan');
    const [planRow] = await db().select().from(plans).where(eq(plans.id, plan.result.planId));
    const [one, two, three] = (planRow?.steps ?? []).map((s) => s.id) as [string, string, string];
    const step = (stepId: string, more: Partial<ProjectMilestone>) =>
      newMilestone({ stepId, stages: ['backend'], doneCheck: 'It works', ...more });
    const { projectId } = await aProject(
      {},
      {
        planId: plan.result.planId,
        milestones: [
          step(one, { state: 'running' }),
          step(two, { dependsOn: one, uses: 'the rooms of step 1' }),
          step(three, { dependsOn: two, repo: 'CybexBV/web', uses: 'the rooms of step 1' }),
        ],
      },
    );
    const before = (await projectWakes()).length;
    await wakeFor(t.services, await row(projectId));
    await wakeFor(t.services, await row(projectId));
    const wakes = await projectWakes();
    expect(wakes.length).toBe(before + 1);
    const woken = wakes.at(-1);
    if (!woken) throw new Error('no wake');
    expect((await row(projectId)).milestones[0]?.handoffs['woke:order']).toBe(woken.id);
    const ctx = await buildDispatchContext(t.services, woken);
    expect(ctx.project?.event).toContain('project_order');
    expect(ctx.project?.event).toContain('Step 3 (CybexBV/web)');

    const x = await turn();
    try {
      // Step 2 works in the repository of the step at work and names no folders: refused.
      expect(await x.call('project_order', { projectId, steps: [{ step: 2, after: [] }] })).toMatchObject({
        status: 'refused',
      });
      const ordered = await x.call('project_order', { projectId, steps: [{ step: 3, after: [1] }] });
      expect(ordered).toMatchObject({ status: 'drafted' });
      expect(ordered.message).not.toContain('Go ahead there');
    } finally {
      await x.close();
    }
    const r = await row(projectId);
    expect(r.milestones.map((m) => m.needs)).toEqual([[], [one], [one]]);
    // The new order stays inside what the person approved: it goes on under their approval, nothing waits for them.
    expect(r.state).toBe('running');
    expect(r.ask).toBeNull();
    expect(r.approval?.fingerprint).toBe(r.fingerprint);
    expect(r.milestones[0]?.state).toBe('running');
  });

  it('wakes nobody for a paused project', async () => {
    const { projectId, stepId } = await aProject(landedMilestone, { state: 'paused', pausedWhy: 'person' });
    const before = (await projectWakes()).length;
    await projectsPass(t.services);
    const [project] = await db().select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new Error('no project');
    const direct = await t.services.pipeline.commit(
      wakeProject,
      { projectId, stepId, key: 'woke:landed' },
      projectCommit(project),
    );
    expect(direct).toMatchObject({ result: { status: 'not_now' } });
    expect((await projectWakes()).length).toBe(before);
  });

  it('starts stalled work over once by itself, tells the agent once, and stops the second time', async () => {
    const old = new Date(t.services.clock().getTime() - STALL_MS - 60_000).toISOString();
    const stalled = {
      state: 'landing' as const,
      approvedCommit: 'c'.repeat(40),
      handoffs: { landTold: 'c'.repeat(40), eventAt: old },
    };
    // Waiting for the person's Go ahead holds the agent's word back, but not the work starting over.
    const asked = await aProject(stalled, {
      ask: { kind: 'sensitive', stepId: 'x', fingerprint: null, commit: 'c'.repeat(40), at: old },
    });
    const before = (await projectWakes()).length;
    await projectsPass(t.services);
    expect((await row(asked.projectId)).milestones[0]).toMatchObject({
      state: 'running',
      handoffs: { stalls: 1 },
    });
    expect((await projectWakes()).length).toBe(before);
    await db()
      .update(projects)
      .set({ state: 'withdrawn', endedAt: t.services.clock() })
      .where(eq(projects.id, asked.projectId));

    // Questions sent to the person don't stop the work, so they don't hold it back either: a fresh builder starts from
    // the commit that passed, and the agent hears of it once, however many passes.
    const { projectId } = await aProject(stalled, {
      questions: [
        {
          id: 'q-1',
          question: 'Which colour?',
          recommendation: 'Blue',
          bundle: 'b-2026-12-01',
          answer: null,
          askedAt: old,
          answeredAt: null,
        },
      ],
    });
    await projectsPass(t.services);
    await projectsPass(t.services);
    const m = (await row(projectId)).milestones[0];
    expect(m).toMatchObject({
      state: 'running',
      approvedCommit: null,
      handoffs: { stalls: 1, backendHard: 1, backendResumeCommit: 'c'.repeat(40), fixWhy: 'stalled' },
    });
    expect(Object.keys(m?.handoffs ?? {}).filter((k) => k.startsWith('woke:hard:backend:'))).toHaveLength(1);
    expect((await projectWakes()).length).toBe(before + 1);

    // The second stall stops the milestone and, once its restarts ran out, tells the person. (The stand-in's new lead
    // shows work going on, so the stall is the command's own, as the pass finds it.)
    const [r] = await db().select().from(projects).where(eq(projects.id, projectId));
    await db()
      .update(projects)
      .set({
        milestones: (r?.milestones ?? []).map((x) => ({
          ...x,
          handoffs: { ...x.handoffs, eventAt: old, restarts: MAX_RESTARTS },
        })),
      })
      .where(eq(projects.id, projectId));
    const second = await t.commit(IDS.dusty, stageStalled, {
      projectId,
      stepId: m?.stepId as string,
      since: old,
    });
    expect(second).toMatchObject({ status: 'ok', result: { next: 'stopped' } });
    const stopped = await row(projectId);
    expect(stopped).toMatchObject({ state: 'paused', pausedWhy: 'stalled' });
    expect(stopped.milestones[0]?.state).toBe('failed');
  });

  it('wakes once for news since the last word, half an hour after it, and advances progressAt', async () => {
    const recent = new Date(t.services.clock().getTime() - 5 * 60_000).toISOString();
    const due = new Date(t.services.clock().getTime() - PROGRESS_WAKE_MS - 60_000).toISOString();
    const { projectId } = await aProject({
      state: 'landing',
      approvedCommit: 'e'.repeat(40),
      handoffs: {
        landTold: 'e'.repeat(40),
        eventAt: recent,
        progressAt: due,
        activity: 'Running the tests',
        news: JSON.stringify([{ at: recent, what: 'landing' }]),
      },
    });
    // Nothing was said in the thread since then either.
    await db()
      .update(messages)
      .set({ createdAt: new Date(Date.parse(due) - 60_000) })
      .where(eq(messages.threadRootId, ROOT));
    const before = (await projectWakes()).length;
    await projectsPass(t.services);
    await projectsPass(t.services);
    const wakes = await projectWakes();
    expect(wakes.length).toBe(before + 1);
    const updated = await row(projectId);
    expect(updated.milestones[0]?.handoffs[`woke:progress:${due}`]).toBeTruthy();
    expect(updated.milestones[0]?.handoffs.progressAt).not.toBe(due);
    const woken = wakes.at(-1);
    if (!woken) throw new Error('no progress wake');
    const ctx = await buildDispatchContext(t.services, woken);
    expect(ctx.project?.event).toContain('Check-in');
    expect(ctx.project?.event).toContain('landing');
  });

  it('holds a check-in back while something was said in the thread within half an hour', async () => {
    const recent = new Date(t.services.clock().getTime() - 5 * 60_000).toISOString();
    const due = new Date(t.services.clock().getTime() - PROGRESS_WAKE_MS - 60_000).toISOString();
    const { projectId } = await aProject({
      state: 'landing',
      approvedCommit: 'f'.repeat(40),
      handoffs: {
        landTold: 'f'.repeat(40),
        eventAt: recent,
        progressAt: due,
        news: JSON.stringify([{ at: recent, what: 'landing' }]),
      },
    });
    const said = await t.commit(IDS.dusty, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Still on it.',
      threadRootId: ROOT,
    });
    expect(said.status).toBe('ok');
    const before = (await projectWakes()).length;
    await projectsPass(t.services);
    expect((await projectWakes()).length).toBe(before);
    const keys = Object.keys((await row(projectId)).milestones[0]?.handoffs ?? {});
    expect(keys.some((k) => k.startsWith('woke:progress:'))).toBe(false);
  });

  it('reserves daily wake quota for real events so periodic check-ins cannot starve them', async () => {
    const today = t.services.clock().toISOString().slice(0, 10);
    const recent = new Date(t.services.clock().getTime() - 5 * 60_000).toISOString();
    const due = new Date(t.services.clock().getTime() - PROGRESS_WAKE_MS - 60_000).toISOString();
    const { projectId, stepId } = await aProject(
      {
        state: 'landing',
        approvedCommit: 'e'.repeat(40),
        handoffs: { landTold: 'e'.repeat(40), eventAt: recent, progressAt: due },
      },
      { day: { day: today, launches: 0, councils: 0, wakes: DAY_CAPS.wakes - RESERVED_EVENT_WAKES } },
    );
    expect(
      await t.commit(IDS.dusty, wakeProject, { projectId, stepId, key: `woke:progress:${due}` }),
    ).toMatchObject({ result: { status: 'capped' } });
    expect(await t.commit(IDS.dusty, wakeProject, { projectId, stepId, key: 'woke:landed' })).toMatchObject({
      result: { status: 'woken' },
    });
  });
});

describe('root socket chat thread read', () => {
  it('returns the thread messages, dispatches and linked project for a message id', async () => {
    const { projectId } = await aProject({ state: 'landing', approvedCommit: 'f'.repeat(40) });
    const ans = await rootAnswer(t.services, 'GET', `/chat/threads/${ROOT}`, {});
    expect(ans.status).toBe(200);
    const body = ans.body as {
      rootId: string;
      messages: { id: string }[];
      project: { id: string; plan: { id: string } | null } | null;
    };
    expect(body.rootId).toBe(ROOT);
    expect(body.messages.some((m) => m.id === ROOT)).toBe(true);
    expect(body.project?.id).toBe(projectId);
    expect(body.project?.plan?.id).toBeTruthy();

    const missing = await rootAnswer(t.services, 'GET', '/chat/threads/msg_missing_999', {});
    expect(missing.status).toBe(404);
  });

  it('reads open projects, newest thread project, launches, watches and councils in order via owning modules', async () => {
    const t0 = t.services.clock();
    const t1 = new Date(t0.getTime() + 1_000);
    const t2 = new Date(t0.getTime() + 2_000);

    const { projectId: olderId } = await aProject(
      { state: 'landing', approvedCommit: 'a'.repeat(40) },
      { createdAt: t0 },
    );
    expect((await openProjectById(db(), olderId))?.id).toBe(olderId);
    expect(await openProjectById(db(), 'prj_missing_000')).toBeNull();

    // Ending a project hides it from openProjectById and POST /projects/<id>/landed.
    await db().update(projects).set({ state: 'withdrawn', endedAt: t1 }).where(eq(projects.id, olderId));
    expect(await openProjectById(db(), olderId)).toBeNull();
    const endedRes = await rootAnswer(t.services, 'POST', `/projects/${olderId}/landed`, {
      commit: 'abcdef1',
      why: 'Already ended',
    });
    expect(endedRes.status).toBe(404);

    // Newer project in the same thread wins threadProjectForRoot.
    const { projectId: newerId, stepId } = await aProject(
      { state: 'landing', approvedCommit: 'b'.repeat(40) },
      { createdAt: t2 },
    );
    expect((await threadProjectForRoot(db(), ROOT))?.id).toBe(newerId);

    // Project launches order by sentAt ASC and project call title / modelSelection.
    await db()
      .insert(projectLaunches)
      .values([
        {
          requestId: 'req_root_second',
          burrowId: t.burrowId,
          projectId: newerId,
          milestoneId: stepId,
          stage: 'backend',
          attempt: 2,
          kind: 'review',
          connectionId,
          credentialVersion: 1,
          state: 'started',
          call: { title: 42 },
          threadId: 'mcp:t-second',
          sentAt: t2,
        },
        {
          requestId: 'req_root_first',
          burrowId: t.burrowId,
          projectId: newerId,
          milestoneId: stepId,
          stage: 'backend',
          attempt: 1,
          kind: 'lead',
          connectionId,
          credentialVersion: 1,
          state: 'ended',
          call: { title: 'Lead run', modelSelection: { provider: 'anthropic', model: 'opus' } },
          threadId: 'mcp:t-first',
          sentAt: t1,
        },
      ]);

    const launches = await projectLaunchesForRoot(db(), newerId);
    expect(launches.map((l) => l.requestId)).toEqual(['req_root_first', 'req_root_second']);
    expect(launches[0]).toMatchObject({
      title: 'Lead run',
      modelSelection: { provider: 'anthropic', model: 'opus' },
    });
    expect(launches[1]).toMatchObject({ title: null, modelSelection: null });

    // T3 watches order by armedAt ASC, councils order by createdAt ASC.
    await db()
      .insert(t3Watches)
      .values([
        {
          burrowId: t.burrowId,
          connectionId,
          threadId: 'mcp:watch-2',
          title: 'Second watch',
          conversationId: IDS.dmDusty,
          threadRootId: ROOT,
          agentId: IDS.dusty,
          armedAt: t2,
        },
        {
          burrowId: t.burrowId,
          connectionId,
          threadId: 'mcp:watch-1',
          title: 'First watch',
          conversationId: IDS.dmDusty,
          threadRootId: ROOT,
          agentId: IDS.dusty,
          armedAt: t1,
        },
      ]);

    await db()
      .insert(councils)
      .values([
        {
          id: 'cnl_root_second',
          burrowId: t.burrowId,
          conversationId: IDS.dmDusty,
          threadRootId: ROOT,
          agentId: IDS.dusty,
          connectionId,
          kind: 'research',
          seats: [],
          title: 'Second council',
          question: 'Second?',
          stage: 'agree',
          roundsMax: 2,
          createdAt: t2,
          updatedAt: t2,
        },
        {
          id: 'cnl_root_first',
          burrowId: t.burrowId,
          conversationId: IDS.dmDusty,
          threadRootId: ROOT,
          agentId: IDS.dusty,
          connectionId,
          kind: 'research',
          seats: [],
          title: 'First council',
          question: 'First?',
          stage: 'agree',
          roundsMax: 2,
          createdAt: t1,
          updatedAt: t1,
        },
      ]);

    try {
      expect((await threadWatchesForRoot(db(), ROOT)).map((w) => w.threadId)).toEqual([
        'mcp:watch-1',
        'mcp:watch-2',
      ]);
      expect((await threadCouncilsForRoot(db(), ROOT)).map((c) => c.id)).toEqual([
        'cnl_root_first',
        'cnl_root_second',
      ]);

      const ans = await rootAnswer(t.services, 'GET', `/chat/threads/${ROOT}`, {});
      expect(ans.status).toBe(200);
      const body = ans.body as {
        project: { id: string; launches: { requestId: string; title: string | null }[] } | null;
        t3Watches: { threadId: string }[];
        councils: { id: string }[];
      };
      expect(body.project?.id).toBe(newerId);
      expect(body.project?.launches.map((l) => l.requestId)).toEqual(['req_root_first', 'req_root_second']);
      expect(body.t3Watches.map((w) => w.threadId)).toEqual(['mcp:watch-1', 'mcp:watch-2']);
      expect(body.councils.map((c) => c.id)).toEqual(['cnl_root_first', 'cnl_root_second']);
    } finally {
      await db().delete(t3Watches).where(eq(t3Watches.threadRootId, ROOT));
      await db().delete(councils).where(eq(councils.threadRootId, ROOT));
    }
  });
});

describe('nudges', () => {
  const say = (text: string) =>
    t.commit(IDS.mara, sendMessage, { conversationId: IDS.dmDusty, text, threadRootId: ROOT });

  it('count the person’s messages Whombat didn’t wait for, not their answers or the interview', async () => {
    const { projectId } = await aProject(
      { state: 'landing', approvedCommit: 'd'.repeat(40) },
      { state: 'interview' },
    );
    await say('It should be quick');
    expect((await row(projectId)).nudges).toBe(0);
    await db().update(projects).set({ state: 'running' }).where(eq(projects.id, projectId));
    await say('How is it going?');
    expect((await row(projectId)).nudges).toBe(1);
    await db()
      .update(projects)
      .set({
        questions: [
          {
            id: 'q-1',
            question: 'Which colour?',
            recommendation: 'Blue',
            bundle: 'b-2026-12-05',
            answer: null,
            askedAt: t.services.clock().toISOString(),
            answeredAt: null,
          },
        ],
      })
      .where(eq(projects.id, projectId));
    await say('Blue is fine');
    expect((await row(projectId)).nudges).toBe(1);
  });
});
