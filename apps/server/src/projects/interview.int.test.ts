/**
 * A project's interview, roadmap and approval (docs/decisions/projects.md), against a real Postgres and a stand-in T3
 * Code: an empty project becomes a full roadmap through the agent's tools, the roadmap can't be offered while the brief
 * misses a field, only the person the project is for approves it (with Go ahead, which posts nothing), Cancel withdraws
 * it (a launch not started is cancelled, a lead at work is told to stop), and each kind of turn in the project's thread
 * gets its short summary while an outsiders' turn gets none. A `/code` prompt sent to be merged is a project of one
 * step, which the person's own message approves when they let it go on. Postgres because each step is a commit.
 */
import { api, buildPath, newId, PROJECT_SUMMARY_MAX } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { manageProject } from '../code-projects/board';
import { projectChatOf } from '../code-projects/chat';
import { waitingProjects } from '../code-projects/health';
import { setProjects } from '../commands/burrows';
import { sendMessage } from '../commands/messages';
import { startPlanStep, updatePlanStep } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  burrows,
  catalogConnections,
  codeProjects,
  councilMembers,
  councils,
  dispatches,
  messages,
  plans,
  principals,
  projectLaunches,
  projects,
  vaultNetworks,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { runCodePrompt } from '../prompts/commands';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { T3Watcher } from '../t3code/watch';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { agentTokenFor, sessionFor, tokenForDispatch } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { STOP_AT_SAFE_POINT } from './approvals';
import { createProject, launchSent } from './commands';
import { launchProjectThread } from './launch';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.interview.test': '192.168.95.10' };
const ROOT = 'msg_dm-mara-1402';
const REPO = 'CybexBV/whombat';

let t3: T3CodeStub;
const db = () => t.services.db;

// biome-ignore lint/suspicious/noExplicitAny: untyped tool answers in a test
type Json = Record<string, any>;

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.projects = [
    {
      id: 'mcp:project-1',
      title: 'Whombat',
      workspaceRoot: '/srv/whombat',
      repositoryIdentity: { displayName: REPO },
    },
    { id: 'mcp:project-2', title: 'Sketches', workspaceRoot: '/srv/sketches' },
  ];
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.95.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_interview_test',
      cidr: '192.168.95.0/24',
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
      fields: { url: `http://t3.interview.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
});

afterAll(async () => {
  await t3?.close();
});

/** A turn of Dusty for Mara in her Chat's thread (or as `options` say), with its tools. */
async function turn(
  options: { trigger?: string; outsider?: boolean; threadRootId?: string | null; dispatchId?: string } = {},
) {
  // A turn Whombat queued itself (a wake) runs as that dispatch.
  const d = options.dispatchId
    ? { dispatchId: options.dispatchId, ...(await tokenForDispatch(t.services, options.dispatchId)) }
    : await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
        threadRootId: options.threadRootId === undefined ? ROOT : options.threadRootId,
        ...(options.trigger ? { trigger: options.trigger as 'mention' } : {}),
        ...(options.outsider ? { onBehalfOfAccountId: null } : {}),
      });
  // Opened on the first call: an outsiders' turn gets no tools at all.
  let mcp: Awaited<ReturnType<typeof mcpClient>> | null = null;
  return {
    id: d.dispatchId,
    async call(tool: string, args: Record<string, unknown>): Promise<Json> {
      mcp ??= await mcpClient(t.baseUrl, d.token);
      const res = await mcp.client.callTool({ name: tool, arguments: args });
      if (res.isError) return { error: (res.content as { text: string }[])[0]?.text ?? '' };
      return (res.structuredContent ?? {}) as Json;
    },
    async context() {
      const [row] = await db().select().from(dispatches).where(eq(dispatches.id, d.dispatchId));
      if (!row) throw new Error('no dispatch');
      return buildDispatchContext(t.services, row);
    },
    close: async () => {
      await mcp?.close();
    },
  };
}

const BRIEF = {
  goal: 'Export invoices as PDF',
  audience: 'Small business owners',
  outOfScope: 'Printing',
  constraints: 'No new services',
  design: 'Follow the Finance screens',
  success: 'Export under two seconds',
};

const MILESTONES = [
  { title: 'Design the export', stages: ['design'], doneCheck: 'Mockups approved' },
  {
    title: 'Build the export',
    stages: ['frontend', 'backend', 'contract'],
    doneCheck: 'Exports a PDF',
    uses: 'The approved mockups',
  },
];

async function projectRow(id: string) {
  const [row] = await db().select().from(projects).where(eq(projects.id, id));
  if (!row) throw new Error('no project');
  return row;
}

async function planSteps(planId: string) {
  const [row] = await db().select().from(plans).where(eq(plans.id, planId));
  return row?.steps ?? [];
}

let projectId = '';
let planId = '';

describe('interview and roadmap', () => {
  it('takes an empty project to a full draft, and never offers a roadmap with its goal, success or repository missing', async () => {
    const x = await turn();
    try {
      const started = await x.call('project_start', { title: 'Invoice export' });
      expect(started).toMatchObject({ status: 'started' });
      expect(started.missing).toEqual(['goal', 'success', 'project']);
      projectId = started.projectId;
      expect(await x.call('project_start', { title: 'Again' })).toMatchObject({
        status: 'refused',
        reason: 'busy',
      });

      // Nothing to offer yet: the brief is empty.
      const early = await x.call('project_roadmap', { projectId, milestones: MILESTONES });
      expect(early).toMatchObject({ status: 'refused', reason: 'missing' });

      // Half the brief, and a T3 Code project with no repository: still refused, still saying what's missing.
      const half = await x.call('project_brief', { projectId, goal: BRIEF.goal, audience: BRIEF.audience });
      expect(half.missing).toEqual(['success', 'project']);
      expect(await x.call('project_brief', { projectId, project: 'Sketches' })).toMatchObject({
        status: 'refused',
        reason: 'missing',
      });
      const { goal: _g, audience: _a, ...rest } = BRIEF;
      expect((await x.call('project_brief', { projectId, ...rest })).missing).toEqual(['project']);
      expect(await x.call('project_roadmap', { projectId, milestones: MILESTONES })).toMatchObject({
        status: 'refused',
        reason: 'missing',
      });
      expect(await projectRow(projectId)).toMatchObject({ planId: null, state: 'interview' });

      // Complete: the roadmap is drafted as the project's plan, its first step waiting for the person's Go ahead.
      expect((await x.call('project_brief', { projectId, project: 'Whombat' })).missing).toEqual([]);
      const drafted = await x.call('project_roadmap', { projectId, milestones: MILESTONES });
      expect(drafted).toMatchObject({ status: 'drafted' });
      planId = drafted.planId;
    } finally {
      await x.close();
    }
    const row = await projectRow(projectId);
    expect(row).toMatchObject({ state: 'roadmap', repo: REPO, t3ProjectId: 'mcp:project-1', approval: null });
    expect(row.milestones.map((m) => m.stages)).toEqual([['design'], ['contract', 'backend', 'frontend']]);
    expect(row.milestones[1]?.dependsOn).toBe(row.milestones[0]?.stepId);
    expect(row.ask).toMatchObject({
      kind: 'roadmap',
      stepId: row.milestones[0]?.stepId,
      fingerprint: row.fingerprint,
    });
    const steps = await planSteps(planId);
    expect(steps.map((s) => [s.title, s.state])).toEqual([
      ['Design the export', 'gate'],
      ['Build the export', 'queued'],
    ]);
  });

  it('keeps the interview over a restart: a later turn reads where it stands from the record', async () => {
    const x = await turn();
    try {
      const ctx = await x.context();
      expect(ctx.project).toMatchObject({ projectId, state: 'roadmap' });
      expect(ctx.project?.summary).toContain('Roadmap: not approved yet');
      expect(ctx.project?.summary).not.toContain('Still missing');
    } finally {
      await x.close();
    }
  });

  it('keeps a question the project’s turn posts at the top in the project’s thread, where the answer reaches it', async () => {
    const threadOf = async (id: string) =>
      (await db().select({ root: messages.threadRootId }).from(messages).where(eq(messages.id, id)))[0]?.root;
    const inProject = await turn();
    const outside = await turn({ threadRootId: null });
    try {
      const asked = await inProject.call('post_message', {
        conversationId: IDS.dmDusty,
        text: '1. A tab. 2. Done when it runs.\nREPLIES: Take all suggestions',
        asks: true,
      });
      expect(await threadOf(asked.messageId)).toBe(ROOT);
      const elsewhere = await outside.call('post_message', { conversationId: IDS.dmDusty, text: 'Morning.' });
      expect(await threadOf(elsewhere.messageId)).toBeNull();
    } finally {
      await inProject.close();
      await outside.close();
    }
  });
});

describe('starting from a council’s wrap-up', () => {
  /**
   * A new thread of Mara's with a council in it, started by a turn of `startedBy`, and the council's wake there: a
   * member's end links the wake, the council's card the turn that started it.
   */
  async function councilWake(startedBy: 'dm' | 'project') {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Do one round, then start a project interview with me.',
    });
    if (posted.status !== 'ok') throw new Error('not posted');
    const root = (posted.result as { id: string }).id;
    const origin = await turn({ trigger: startedBy, threadRootId: root });
    await origin.close();
    const card = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      threadRootId: root,
      text: 'The council’s card.',
    });
    if (card.status !== 'ok') throw new Error('not posted');
    const cardId = (card.result as { id: string }).id;
    await db().update(messages).set({ dispatchId: origin.id }).where(eq(messages.id, cardId));
    const [connection] = await db()
      .select({ id: catalogConnections.id })
      .from(catalogConnections)
      .where(eq(catalogConnections.catalogId, 't3code'));
    const now = t.services.clock();
    const councilId = newId('council');
    await db()
      .insert(councils)
      .values({
        id: councilId,
        burrowId: t.burrowId,
        conversationId: IDS.dmDusty,
        threadRootId: root,
        agentId: IDS.dusty,
        personId: IDS.mara,
        connectionId: connection?.id as string,
        kind: 'research',
        seats: [],
        title: 'One round',
        question: 'Is the approach right?',
        stage: 'research',
        roundsMax: 1,
        liveMessageId: cardId,
        createdAt: now,
        updatedAt: now,
      });
    const wake = await turn({ trigger: 'council', threadRootId: root });
    await db()
      .insert(councilMembers)
      .values({
        id: newId('councilMember'),
        councilId,
        burrowId: t.burrowId,
        role: 'builder',
        stage: 'build',
        round: 1,
        position: 0,
        provider: 'claude',
        providerName: 'Claude',
        model: 'opus',
        label: 'Claude Opus',
        options: [],
        state: 'done',
        dispatchId: wake.id,
        startedAt: now,
        deadline: now,
      });
    return { ...wake, councilId };
  }

  it('starts the interview the person asked for once the council finished, never before', async () => {
    const asked = await councilWake('dm');
    try {
      // A wake while the council still works is not its wrap-up.
      expect(await asked.call('project_start', { title: 'Too early' })).toMatchObject({
        status: 'refused',
        reason: 'not_now',
      });
      expect(
        await asked.call('council_finish', { councilId: asked.councilId, summary: 'The approach holds.' }),
      ).toMatchObject({ status: 'finished' });
      const started = await asked.call('project_start', { title: 'Shared Home' });
      expect(started).toMatchObject({ status: 'started' });
      // The wrap-up keeps its recommendation as the brief (the goal, success and repository are enough) and drafts.
      expect(
        await asked.call('project_brief', {
          projectId: started.projectId,
          goal: BRIEF.goal,
          success: BRIEF.success,
          project: 'Whombat',
        }),
      ).toMatchObject({ status: 'ok', missing: [] });
      expect(
        await asked.call('project_roadmap', { projectId: started.projectId, milestones: MILESTONES }),
      ).toMatchObject({ status: 'drafted' });
      await db()
        .update(projects)
        .set({ endedAt: t.services.clock(), state: 'withdrawn' })
        .where(eq(projects.id, started.projectId));
    } finally {
      await asked.close();
    }
  });

  it('doesn’t start one from a council a project’s wake started, finished or not', async () => {
    const fromProject = await councilWake('project');
    try {
      expect(
        await fromProject.call('council_finish', { councilId: fromProject.councilId, summary: 'Done.' }),
      ).toMatchObject({ status: 'finished' });
      expect(await fromProject.call('project_start', { title: 'Not asked' })).toMatchObject({
        status: 'refused',
        reason: 'not_now',
      });
    } finally {
      await fromProject.close();
    }
  });
});

describe('the roadmap from the look at the code', () => {
  /** The turn of `trigger` Whombat queued for Dusty in the thread of `root`, set running as a runner would. */
  async function runTurnIn(root: string, trigger: string): Promise<string> {
    const [queued] = await db()
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(
        and(
          eq(dispatches.trigger, trigger as 'dm'),
          eq(dispatches.threadRootId, root),
          eq(dispatches.state, 'queued'),
        ),
      );
    if (!queued) throw new Error(`no ${trigger} turn queued`);
    await db().update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, queued.id));
    return queued.id;
  }

  it('is drafted in the wake that brings the read-only look’s answer back, which the interview turn handed over', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Let’s make the invoice export a project.',
    });
    if (posted.status !== 'ok') throw new Error('not posted');
    const root = (posted.result as { id: string }).id;
    // The person's own turn: the one their message queued.
    const ownId = await runTurnIn(root, 'dm');
    const x = await turn({ dispatchId: ownId });
    let look = '';
    let id = '';
    try {
      const started = await x.call('project_start', { title: 'Look first' });
      expect(started).toMatchObject({ status: 'started' });
      id = started.projectId;
      expect(
        (await x.call('project_brief', { projectId: id, ...BRIEF, project: 'Whombat' })).missing,
      ).toEqual([]);
      // The read-only look at the repository, handed to T3 Code from the person's own turn.
      const res = await x.call('connection_call', {
        connection: 't3',
        tool: 't3_thread_launch',
        arguments: {
          projectId: 'mcp:project-1',
          title: 'Look at the export code',
          message: 'Read only.',
          workKind: 'research',
        },
      });
      look = JSON.parse(res.content).threadId;
    } finally {
      await x.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, x.id));
    }

    // The look asks a question first: its wake answers that, and doesn't draft the roadmap.
    t3.ask(look, 'req-1', 'Which export do you mean?', ['Invoices', 'Receipts']);
    await new T3Watcher(t.services).pass();
    const askedId = await runTurnIn(root, 't3_thread');
    const asked = await turn({ dispatchId: askedId });
    try {
      expect(await asked.call('project_roadmap', { projectId: id, milestones: MILESTONES })).toMatchObject({
        status: 'refused',
      });
    } finally {
      await asked.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, asked.id));
    }
    expect(await projectRow(id)).toMatchObject({ state: 'interview' });

    // The look answers; the watcher wakes the agent with a `t3_thread` turn in the project's thread.
    t3.finish(look, 'The export lives in the Finance screens.');
    await new T3Watcher(t.services).pass();
    const wakeId = await runTurnIn(root, 't3_thread');
    // The wake reads the interview's instructions too, so it knows to draft (read before its token: reading the
    // context issues the turn a token of its own).
    const [wakeRow] = await db().select().from(dispatches).where(eq(dispatches.id, wakeId));
    const wakeContext = await buildDispatchContext(t.services, wakeRow as NonNullable<typeof wakeRow>);
    expect(wakeContext.project).toMatchObject({ projectId: id, state: 'interview' });
    const back = await turn({ dispatchId: wakeId });
    try {
      const drafted = await back.call('project_roadmap', { projectId: id, milestones: MILESTONES });
      expect(drafted).toMatchObject({ status: 'drafted' });
    } finally {
      await back.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, back.id));
    }
    expect(await projectRow(id)).toMatchObject({ state: 'roadmap' });
    await db()
      .update(projects)
      .set({ endedAt: t.services.clock(), state: 'withdrawn' })
      .where(eq(projects.id, id));
  });
});

describe('approval', () => {
  it('is refused from anyone but the person the project is for, and stores theirs without posting', async () => {
    const row = await projectRow(projectId);
    const first = row.milestones[0]?.stepId as string;
    await expect(t.commit(IDS.dusty, startPlanStep, { planId, stepId: first })).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect((await projectRow(projectId)).approval).toBeNull();

    const before = await db()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.conversationId, IDS.dmDusty));
    const res = await t.commit(IDS.mara, startPlanStep, { planId, stepId: first });
    expect(res.status).toBe('ok');
    const after = await db()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.conversationId, IDS.dmDusty));
    expect(after.length).toBe(before.length);
    const approved = await projectRow(projectId);
    expect(approved).toMatchObject({ state: 'running', ask: null });
    expect(approved.approval).toMatchObject({ fingerprint: approved.fingerprint, by: IDS.mara });
    expect((await planSteps(planId))[0]?.state).toBe('queued');

    // Nothing waits any more: another Go ahead is refused.
    expect(
      String(await t.commit(IDS.mara, startPlanStep, { planId, stepId: first }).catch((e) => e)),
    ).toMatch(/Nothing in this project waits/);
  });

  it('is refused from the owner on a project that is someone else’s', async () => {
    await db().insert(principals).values({
      burrowId: t.burrowId,
      id: 'prn_other_person',
      accountId: null,
      position: 5,
      kind: 'person',
      name: 'Other',
      handle: 'other',
      publicKey: 'key',
      fingerprint: 'fingerprint',
      secretKeyEnc: 'sealed',
      createdAt: t.services.clock(),
    });
    const made = await t.commit(IDS.dusty, createProject, {
      title: 'Theirs',
      conversationId: IDS.dmDusty,
      threadRootId: 'msg_other_root',
    });
    if (made.status !== 'ok') throw new Error('no project');
    const own = await projectRow(projectId);
    await db()
      .update(projects)
      .set({
        personId: 'prn_other_person',
        planId: null,
        ask: {
          kind: 'roadmap',
          stepId: own.milestones[0]?.stepId as string,
          fingerprint: 'x',
          commit: null,
          at: '',
        },
      })
      .where(eq(projects.id, made.result.projectId));
    // Point a plan at it: a copy of the roadmap's plan.
    const [plan] = await db().select().from(plans).where(eq(plans.id, planId));
    if (!plan) throw new Error('no plan');
    await db()
      .insert(plans)
      .values({ ...plan, id: 'pln_theirs', messageId: null });
    await db().update(projects).set({ planId: 'pln_theirs' }).where(eq(projects.id, made.result.projectId));
    const res = await t
      .commit(IDS.mara, startPlanStep, { planId: 'pln_theirs', stepId: own.milestones[0]?.stepId as string })
      .catch((e: Error) => e);
    expect(String(res)).toMatch(/Only the person this project is for/);
    await db()
      .update(projects)
      .set({ endedAt: t.services.clock(), state: 'withdrawn' })
      .where(eq(projects.id, made.result.projectId));
  });

  it('is withdrawn by Cancel: a launch not started is cancelled and a lead at work told to stop', async () => {
    const row = await projectRow(projectId);
    const [one, two] = row.milestones.map((m) => m.stepId) as [string, string];
    await db()
      .update(projects)
      .set({
        milestones: row.milestones.map((m) =>
          m.stepId === one ? { ...m, state: 'running', stage: 'design' } : m,
        ),
      })
      .where(eq(projects.id, projectId));
    const lead = await launchProjectThread(t.services, await projectRow(projectId), {
      milestoneId: one,
      stage: 'design',
      attempt: 1,
      kind: 'lead',
      call: { projectId: 'mcp:project-1', title: 'Dusty - design', message: 'Design it' },
    });
    if (lead.status !== 'started') throw new Error(`lead ${lead.status}`);
    // The design's review, written but not sent yet.
    const queued = await t.commit(IDS.dusty, launchSent, {
      projectId,
      milestoneId: one,
      stage: 'design',
      attempt: 1,
      kind: 'review',
      call: { projectId: 'mcp:project-1', title: 'review', message: 'Review it' },
    });
    expect(queued).toMatchObject({ status: 'ok', result: { status: 'send' } });

    const res = await t.commit(IDS.mara, updatePlanStep, { planId, stepId: two, state: 'cancelled' });
    expect(res.status).toBe('ok');
    await t.services.background.settle();
    const launches = await db()
      .select()
      .from(projectLaunches)
      .where(eq(projectLaunches.projectId, projectId));
    expect(launches.map((l) => l.state).sort()).toEqual(['ended', 'ended']);
    const stop = t3.calls.filter((c) => c.name === 't3_thread_send' && c.args.threadId === lead.threadId);
    expect(stop.map((c) => c.args.message)).toEqual([STOP_AT_SAFE_POINT]);
    const withdrawn = await projectRow(projectId);
    expect(withdrawn).toMatchObject({ state: 'roadmap', approval: null });
    expect(withdrawn.milestones[0]?.state).toBe('stopped');
    expect(withdrawn.ask?.kind).toBe('roadmap');
    // The queued launch never goes out: the next pass leaves it.
    const launchesBefore = t3.calls.filter((c) => c.name === 't3_thread_launch').length;
    const { projectsPass } = await import('./sweep');
    await projectsPass(t.services);
    expect(t3.calls.filter((c) => c.name === 't3_thread_launch').length).toBe(launchesBefore);
  });
});

describe('redrafts', () => {
  it('keep a started milestone by its title, never drop it, and ask again when the brief changes', async () => {
    // A second thread in the person's Chat, for a project of its own.
    const [root] = await db().select().from(messages).where(eq(messages.id, ROOT));
    if (!root) throw new Error('no root');
    const { ord: _ord, ...copy } = root;
    await db()
      .insert(messages)
      .values({ ...copy, id: 'msg_dm-mara-redraft' });
    const x = await turn({ threadRootId: 'msg_dm-mara-redraft' });
    let id = '';
    let plan = '';
    try {
      const started = await x.call('project_start', { title: 'Redraft' });
      id = started.projectId;
      await x.call('project_brief', { projectId: id, ...BRIEF, project: 'Whombat' });
      const drafted = await x.call('project_roadmap', { projectId: id, milestones: MILESTONES });
      expect([started, drafted]).toMatchObject([{ status: 'started' }, { status: 'drafted' }]);
      plan = drafted.planId;
      const first = (await projectRow(id)).milestones[0]?.stepId as string;
      expect((await t.commit(IDS.mara, startPlanStep, { planId: plan, stepId: first })).status).toBe('ok');
      const approved = await projectRow(id);
      await db()
        .update(projects)
        .set({
          milestones: approved.milestones.map((m, i) =>
            i === 0 ? { ...m, state: 'running' as const, stage: 'design' as const } : m,
          ),
        })
        .where(eq(projects.id, id));

      // A milestone put in front: the one at work keeps its step and record and goes on, and the change stays inside
      // the approved brief and repository, so the approval carries over with nothing for the person to press.
      const ahead = [{ title: 'Research', stages: ['design'], doneCheck: 'Notes kept' }, ...MILESTONES];
      const redrafted = await x.call('project_roadmap', { projectId: id, milestones: ahead });
      expect(redrafted).toMatchObject({ status: 'drafted' });
      expect(redrafted.message).not.toContain('Go ahead there');
      let row = await projectRow(id);
      expect(row.milestones[1]).toMatchObject({ stepId: first, state: 'running', stage: 'design' });
      expect(row.milestones[0]?.state).toBe('queued');
      expect(row.milestones[0]?.stepId).not.toBe(first);
      expect(row).toMatchObject({ state: 'running', ask: null });
      expect(row.approval?.fingerprint).toBe(row.fingerprint);

      // Dropping the milestone at work is refused, and changing its stages is refused rather than silently ignored.
      expect(
        await x.call('project_roadmap', { projectId: id, milestones: MILESTONES.slice(1) }),
      ).toMatchObject({
        status: 'refused',
        reason: 'busy',
      });
      expect(
        await x.call('project_roadmap', {
          projectId: id,
          milestones: [ahead[0], { ...MILESTONES[0], stages: ['backend'] }, MILESTONES[1]],
        }),
      ).toMatchObject({
        status: 'refused',
        reason: 'busy',
      });

      // The brief changes: the approval no longer covers it.
      await x.call('project_brief', { projectId: id, goal: 'Export invoices as CSV' });
      row = await projectRow(id);
      expect(row).toMatchObject({ state: 'running', ask: { kind: 'roadmap', fingerprint: row.fingerprint } });
      expect(row.approval?.fingerprint).not.toBe(row.fingerprint);

      // Paused, approved again, then changed while paused: going on, the step at work carries on and the change waits
      // for Go ahead again.
      expect(
        (await t.commit(IDS.mara, startPlanStep, { planId: plan, stepId: row.ask?.stepId as string })).status,
      ).toBe('ok');
      expect(await x.call('project_pause', { projectId: id, pause: true })).toMatchObject({
        state: 'paused',
      });
      await x.call('project_brief', { projectId: id, success: 'Export under one second' });
      expect(await projectRow(id)).toMatchObject({ state: 'paused', ask: { kind: 'roadmap' } });
      expect(await x.call('project_pause', { projectId: id, pause: false })).toMatchObject({
        state: 'running',
      });
      expect(await projectRow(id)).toMatchObject({ ask: { kind: 'roadmap' } });
    } finally {
      await x.close();
      if (id)
        await db()
          .update(projects)
          .set({ endedAt: t.services.clock(), state: 'withdrawn' })
          .where(eq(projects.id, id));
    }
  });
});

describe('a redraft with a named check', () => {
  it('keeps a started optimisation milestone that didn’t change, read back from the database', async () => {
    const [root] = await db().select().from(messages).where(eq(messages.id, ROOT));
    if (!root) throw new Error('no root');
    const { ord: _ord, ...copy } = root;
    await db()
      .insert(messages)
      .values({ ...copy, id: 'msg_dm-mara-redraft-check' });
    const x = await turn({ threadRootId: 'msg_dm-mara-redraft-check' });
    let id = '';
    try {
      const fast = {
        title: 'Make the export fast',
        stages: ['optimisation'],
        doneCheck: 'Exports in under a second',
        check: { name: 'export-p95', target: 1000, better: 'lower' },
      };
      id = (await x.call('project_start', { title: 'Fast export' })).projectId;
      await x.call('project_brief', { projectId: id, ...BRIEF, project: 'Whombat' });
      const drafted = await x.call('project_roadmap', { projectId: id, milestones: [fast] });
      expect(drafted).toMatchObject({ status: 'drafted' });
      const first = (await projectRow(id)).milestones[0]?.stepId as string;
      expect(
        (await t.commit(IDS.mara, startPlanStep, { planId: drafted.planId, stepId: first })).status,
      ).toBe('ok');
      const approved = await projectRow(id);
      await db()
        .update(projects)
        .set({ milestones: approved.milestones.map((m) => ({ ...m, state: 'running' as const })) })
        .where(eq(projects.id, id));
      // The same milestone, with one more after it: kept as it is.
      const more = { title: 'Show the time', stages: ['frontend'], doneCheck: 'The time shows' };
      expect(await x.call('project_roadmap', { projectId: id, milestones: [fast, more] })).toMatchObject({
        status: 'drafted',
      });
      expect((await projectRow(id)).milestones[0]).toMatchObject({ stepId: first, state: 'running' });

      // Prose sentences in sensitive are refused with a clear path hint.
      expect(
        await x.call('project_roadmap', {
          projectId: id,
          milestones: [fast, more],
          sensitive: ['Shadow mode is read-only: never write to devices'],
        }),
      ).toMatchObject({ status: 'refused', reason: 'missing' });

      // When messages bury the plan card, redrafting moves the card to the bottom and updates plans.messageId.
      const [planBefore] = await db().select().from(plans).where(eq(plans.id, drafted.planId));
      const oldCardMsgId = planBefore?.messageId;
      expect(oldCardMsgId).toBeTruthy();
      await t.commit(IDS.mara, sendMessage, {
        conversationId: IDS.dmDusty,
        threadRootId: 'msg_dm-mara-redraft-check',
        text: 'Add one more milestone please',
      });
      const third = { title: 'Export CSV', stages: ['backend'], doneCheck: 'CSV exports cleanly' };
      expect(
        await x.call('project_roadmap', { projectId: id, milestones: [fast, more, third] }),
      ).toMatchObject({
        status: 'drafted',
      });
      const [planAfter] = await db().select().from(plans).where(eq(plans.id, drafted.planId));
      expect(planAfter?.messageId).toBeTruthy();
      expect(planAfter?.messageId).not.toBe(oldCardMsgId);
      const [oldMsg] = oldCardMsgId
        ? await db().select().from(messages).where(eq(messages.id, oldCardMsgId))
        : [];
      // Default plan intro message was removed cleanly once the card moved to the end.
      expect(oldMsg).toBeUndefined();
    } finally {
      await x.close();
      if (id)
        await db()
          .update(projects)
          .set({ endedAt: t.services.clock(), state: 'withdrawn' })
          .where(eq(projects.id, id));
    }
  });

  it('revises a failed optimisation milestone to backend without check, and the redraft resumes the tries pause', async () => {
    const [root] = await db().select().from(messages).where(eq(messages.id, ROOT));
    if (!root) throw new Error('no root');
    const { ord: _ord, ...copy } = root;
    await db()
      .insert(messages)
      .values({ ...copy, id: 'msg_dm-mara-redraft-failed' });
    const x = await turn({ threadRootId: 'msg_dm-mara-redraft-failed' });
    let id = '';
    try {
      const opt = {
        title: 'Measure memory',
        stages: ['optimisation'],
        doneCheck: 'Memory stays under 1400 MB',
        check: { name: 'baseline-mem', target: 1400, better: 'lower' },
      };
      const next = { title: 'Build API', stages: ['backend'], doneCheck: 'API works' };
      id = (await x.call('project_start', { title: 'Connectors' })).projectId;
      await x.call('project_brief', { projectId: id, ...BRIEF, project: 'Whombat' });
      const drafted = await x.call('project_roadmap', { projectId: id, milestones: [opt, next] });
      expect(drafted).toMatchObject({ status: 'drafted' });
      const first = (await projectRow(id)).milestones[0]?.stepId as string;
      expect(
        (await t.commit(IDS.mara, startPlanStep, { planId: drafted.planId, stepId: first })).status,
      ).toBe('ok');

      // Simulate step 1 failing 3 tries and pausing the project on `tries`.
      const approved = await projectRow(id);
      await db()
        .update(projects)
        .set({
          state: 'paused',
          pausedWhy: 'tries',
          pausedFrom: 'running',
          milestones: approved.milestones.map((m, i) =>
            i === 0
              ? {
                  ...m,
                  state: 'failed' as const,
                  stage: 'optimisation' as const,
                  fails: { optimisation: 1 },
                  handoffs: {
                    attempt: 4,
                    optimisationHard: 3,
                    optimisationRound: 2,
                    optimisationResumeCommit: '1'.repeat(40),
                    fixWhy: 'unfinished',
                  },
                }
              : m,
          ),
        })
        .where(eq(projects.id, id));

      // Redraft step 1 to a plain backend step with no check: stages and stage state actually update, and the change
      // stays inside the approved brief and repository, so it resumes the failed-step pause by itself, queuing step 1
      // as backend with nothing for the person to press.
      const plain = { title: 'Measure memory', stages: ['backend'], doneCheck: 'Plain build step' };
      expect(await x.call('project_roadmap', { projectId: id, milestones: [plain, next] })).toMatchObject({
        status: 'drafted',
      });
      const row = await projectRow(id);
      expect(row).toMatchObject({ state: 'running', pausedWhy: null, ask: null });
      expect(row.approval?.fingerprint).toBe(row.fingerprint);
      expect(row.milestones[0]).toMatchObject({
        stepId: first,
        state: 'queued',
        stages: ['backend'],
        stage: null,
        check: null,
        fails: {},
      });
      expect(row.milestones[0]?.handoffs.optimisationResumeCommit).toBeUndefined();
      expect(row.milestones[0]?.handoffs.attempt).toBe(4);
      expect(row.milestones[0]?.handoffs.optimisationRound).toBe(2);
    } finally {
      await x.close();
      if (id)
        await db()
          .update(projects)
          .set({ endedAt: t.services.clock(), state: 'withdrawn' })
          .where(eq(projects.id, id));
    }
  });
});

describe('confirming a step already landed on the default branch', () => {
  it('verifies the commit on GitHub, refuses unmerged commits and non-person turns, and advances the project', async () => {
    const fake = t.services.github.fake;
    if (!fake) throw new Error('no FakeGitHub');
    const extRepo = 'CybexBV/whombat-home';
    await fake.addRepo({ fullName: extRepo, defaultBranch: 'main' });
    const mainSha = await fake.simulateCommitOn({
      repo: extRepo,
      branch: 'main',
      message: 'PR #44 merged',
      files: ['README.md'],
    });
    const branchSha = await fake.simulateCommitOn({
      repo: extRepo,
      branch: 'unmerged',
      parent: mainSha,
      message: 'Not on main yet',
      files: ['README.md'],
    });
    t3.knobs.projects = [
      ...t3.knobs.projects,
      {
        id: 'mcp:project-home',
        title: 'Whombat Home',
        workspaceRoot: '/srv/whombat-home',
        repositoryIdentity: { displayName: extRepo },
      },
    ];
    const [root] = await db().select().from(messages).where(eq(messages.id, ROOT));
    if (!root) throw new Error('no root');
    const { ord: _ord, ...copy } = root;
    await db()
      .insert(messages)
      .values({ ...copy, id: 'msg_dm-mara-landed' });
    const x = await turn({ threadRootId: 'msg_dm-mara-landed' });
    const wake = await turn({ trigger: 'project', threadRootId: 'msg_dm-mara-landed' });
    let id = '';
    try {
      id = (await x.call('project_start', { title: 'Home connectors' })).projectId;
      await x.call('project_brief', { projectId: id, ...BRIEF, project: 'Whombat Home' });
      const drafted = await x.call('project_roadmap', {
        projectId: id,
        milestones: [
          { title: 'M0 measure', stages: ['backend'], doneCheck: 'Measured' },
          { title: 'M1 contract', stages: ['contract'], doneCheck: 'Contract added' },
        ],
      });
      const step1 = (await projectRow(id)).milestones[0]?.stepId as string;
      expect(
        (await t.commit(IDS.mara, startPlanStep, { planId: drafted.planId, stepId: step1 })).status,
      ).toBe('ok');
      // The project's own wake may redraft its roadmap; this one keeps it, so the approval stands.
      expect(
        await wake.call('project_roadmap', {
          projectId: id,
          milestones: [
            { title: 'M0 measure', stages: ['backend'], doneCheck: 'Measured' },
            { title: 'M1 contract', stages: ['contract'], doneCheck: 'Contract added' },
          ],
        }),
      ).toMatchObject({ status: 'drafted' });
      const approved = await projectRow(id);
      await db()
        .update(projects)
        .set({
          state: 'paused',
          pausedWhy: 'tries',
          pausedFrom: 'running',
          milestones: approved.milestones.map((m, i) =>
            i === 0 ? { ...m, state: 'failed' as const, stage: 'backend' as const } : m,
          ),
        })
        .where(eq(projects.id, id));

      // Refused in a project wake (only the person's own turn may confirm).
      expect(
        await wake.call('project_landed', { projectId: id, step: 1, commit: mainSha, why: 'Merged' }),
      ).toMatchObject({ status: 'refused', reason: 'not_now' });

      // Refused when the commit isn't on the default branch.
      expect(
        await x.call('project_landed', { projectId: id, step: 1, commit: branchSha, why: 'Not merged' }),
      ).toMatchObject({ status: 'refused', reason: 'missing' });

      // Accepted when verified on the default branch: external repo marks done, logs decision, unpauses project.
      expect(
        await x.call('project_landed', {
          projectId: id,
          step: 1,
          commit: mainSha.slice(0, 10),
          why: 'PR #44 merged into main',
        }),
      ).toMatchObject({
        status: 'ok',
        step: 1,
        milestoneState: 'done',
        projectState: 'running',
        commit: mainSha,
      });
      const after1 = await projectRow(id);
      expect(after1).toMatchObject({ state: 'running', pausedWhy: null });
      expect(after1.milestones[0]).toMatchObject({
        state: 'done',
        landedCommit: mainSha,
        runtime: false,
      });
      expect(after1.decisions.at(-1)).toMatchObject({
        level: 'person',
        choice: mainSha,
        why: 'PR #44 merged into main',
      });

      // Root socket uses the same verified path and finishes the project when the last step is confirmed.
      const rootRes = await rootAnswer(t.services, 'POST', `/projects/${id}/landed`, {
        step: 2,
        commit: mainSha,
        why: 'Confirmed via root socket',
      });
      expect(rootRes.status).toBe(200);
      expect(rootRes.body).toMatchObject({
        status: 'ok',
        step: 2,
        milestoneState: 'done',
        projectState: 'finished',
      });
      expect((await projectRow(id)).state).toBe('finished');
    } finally {
      await x.close();
      await wake.close();
      if (id)
        await db()
          .update(projects)
          .set({ endedAt: t.services.clock(), state: 'withdrawn' })
          .where(eq(projects.id, id));
    }
  });
});

describe('the record in turns', () => {
  // Every trigger but a project's own wake reads the project the same way: one stands for them.
  it('gives a council turn in the project’s thread its summary', async () => {
    const x = await turn({ trigger: 'council' });
    try {
      const ctx = await x.context();
      expect(ctx.project?.projectId).toBe(projectId);
      expect(ctx.project?.summary.length).toBeGreaterThan(0);
    } finally {
      await x.close();
    }
  });

  it('gives an outsiders’ turn, a turn elsewhere and any turn while software development is off nothing', async () => {
    const outsider = await turn({ outsider: true });
    const elsewhere = await turn({ threadRootId: null });
    try {
      expect((await outsider.context()).project ?? null).toBeNull();
      expect((await elsewhere.context()).project ?? null).toBeNull();
      await db().update(burrows).set({ projects: false, software: false }).where(eq(burrows.id, t.burrowId));
      const off = await turn();
      try {
        // The tools first: building a turn's context gives it a new token.
        expect(await off.call('project_read', { projectId })).toHaveProperty('error');
        expect((await off.context()).project ?? null).toBeNull();
      } finally {
        await off.close();
        await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
      }
    } finally {
      await outsider.close();
      await elsewhere.close();
    }
  });

  it('keeps the summary within its cap however long the brief', async () => {
    const long = 'word '.repeat(400).trim();
    await db()
      .update(projects)
      .set({ brief: Object.fromEntries(Object.keys(BRIEF).map((k) => [k, long])), title: long.slice(0, 160) })
      .where(and(eq(projects.id, projectId)));
    const x = await turn();
    try {
      const ctx = await x.context();
      expect(ctx.project?.summary.length).toBeLessThanOrEqual(PROJECT_SUMMARY_MAX);
    } finally {
      await x.close();
    }
  });
});

describe('the switch', () => {
  it('is software development’s: an older app’s projects switch changes nothing', async () => {
    try {
      await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
      expect((await t.commit(IDS.mara, setProjects, { projects: true })).status).toBe('ok');
      expect(String(await t.commit(IDS.mara, setProjects, { projects: false }).catch((e) => e))).toMatch(
        /software development/i,
      );
      const [row] = await db()
        .select({ projects: burrows.projects, software: burrows.software })
        .from(burrows)
        .where(eq(burrows.id, t.burrowId));
      expect(row).toEqual({ projects: true, software: true });
    } finally {
      await db().update(burrows).set({ projects: true, software: true }).where(eq(burrows.id, t.burrowId));
    }
  });
});

describe('a /code prompt sent to be merged', () => {
  const WORDS = 'Fix the date in the export header.\nUse the invoice’s own date.';
  const STEP = {
    title: 'Fix the header date',
    stages: ['bugfix'],
    doneCheck: 'The header shows the invoice’s date.',
  };

  /** Mara's /code prompt on Whombat, and the turn it queued for Dusty, with its tools. */
  async function codeTurn(options: { goOn: boolean; merge: boolean }, conversationId: string = IDS.dmDusty) {
    const sent = await t.commit(IDS.mara, runCodePrompt, {
      conversationId,
      project: { id: 'mcp:project-1', title: 'Whombat' },
      text: WORDS,
      ...options,
    });
    if (sent.status !== 'ok') throw new Error('not sent');
    const { messageId } = sent.result as { messageId: string };
    const [queued] = await db()
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(and(eq(dispatches.messageId, messageId), eq(dispatches.state, 'queued')));
    if (!queued) throw new Error('no turn queued');
    await db().update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, queued.id));
    return { messageId, x: await turn({ dispatchId: queued.id }) };
  }

  /** The turn's project, started and drafted as the agent's note with the prompt says. */
  async function asProject(x: Awaited<ReturnType<typeof turn>>) {
    const started = await x.call('project_start', { title: 'Export header date' });
    expect(started).toMatchObject({ status: 'started', missing: [] });
    const drafted = await x.call('project_roadmap', { projectId: started.projectId, milestones: [STEP] });
    expect(drafted).toMatchObject({ status: 'drafted' });
    return started.projectId as string;
  }

  const leadsOf = (id: string) =>
    db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, id), eq(projectLaunches.kind, 'lead')));

  async function end(id: string) {
    await db()
      .update(projects)
      .set({ endedAt: t.services.clock(), state: 'withdrawn' })
      .where(eq(projects.id, id));
  }

  it('starts its one step at once on the person’s own message when they let it go on, with their words', async () => {
    const { messageId, x } = await codeTurn({ goOn: true, merge: true });
    let id = '';
    try {
      // A T3 Code thread of its own is refused: it is a project.
      const launch = await x.call('connection_call', {
        connection: 't3',
        tool: 't3_thread_launch',
        arguments: { projectId: 'mcp:project-1', title: 'Fix it', message: WORDS, workKind: 'bugfix' },
      });
      expect(launch).toMatchObject({ status: 'blocked' });
      expect(JSON.stringify(launch)).toContain('project_start');
      id = await asProject(x);
    } finally {
      await x.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, x.id));
    }
    const row = await projectRow(id);
    expect(row).toMatchObject({ state: 'running', ask: null, repo: REPO, t3ProjectId: 'mcp:project-1' });
    expect(row.brief).toMatchObject({ goal: WORDS, fromPrompt: messageId });
    expect(row.approval).toMatchObject({ fingerprint: row.fingerprint, by: IDS.mara, message: messageId });
    const { projectsPass } = await import('./sweep');
    await projectsPass(t.services);
    const [lead, ...more] = await leadsOf(id);
    expect(more).toEqual([]);
    const call = t3.calls.find(
      (c) => c.name === 't3_thread_launch' && c.args.clientRequestId === lead?.requestId,
    );
    expect(String(call?.args.message)).toContain(WORDS);
    await end(id);
  });

  it('waits for the Go ahead when the person didn’t let it go on', async () => {
    const { x } = await codeTurn({ goOn: false, merge: true });
    let id = '';
    try {
      id = await asProject(x);
    } finally {
      await x.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, x.id));
    }
    const row = await projectRow(id);
    expect(row).toMatchObject({ state: 'roadmap', approval: null });
    expect(row.ask?.kind).toBe('roadmap');
    const { projectsPass } = await import('./sweep');
    await projectsPass(t.services);
    expect(await leadsOf(id)).toEqual([]);
    await end(id);
  });

  it('honours a prerequisite added after a /code prompt gave advance consent but before the first draft', async () => {
    const [connection] = await db()
      .select({ id: catalogConnections.id })
      .from(catalogConnections)
      .where(eq(catalogConnections.catalogId, 't3code'));
    if (!connection) throw new Error('T3 Code');
    const now = t.services.clock();
    const [place] = await db()
      .insert(codeProjects)
      .values({
        id: newId('codeProject'),
        burrowId: t.burrowId,
        connectionId: connection.id,
        t3ProjectId: 'mcp:project-1',
        name: 'Whombat',
        repo: REPO,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [codeProjects.connectionId, codeProjects.t3ProjectId],
        set: { repo: REPO },
      })
      .returning();
    if (!place) throw new Error('Project');
    const room = await projectChatOf(
      t.services,
      { burrowId: t.burrowId, personId: IDS.mara },
      place.id,
      true,
    );
    if (!room) throw new Error('Project chat');
    const prior = await codeTurn({ goOn: false, merge: true }, room);
    const before = await asProject(prior.x);
    await prior.x.close();
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, prior.x.id));
    const { x } = await codeTurn({ goOn: true, merge: true }, room);
    const started = await x.call('project_start', { title: 'Send dated exports' });
    const projectId = started.projectId as string;
    try {
      expect(started.status).toBe('started');
      const edited = await t.commit(IDS.mara, manageProject, {
        codeProjectId: place.id,
        body: {
          action: 'dependencies',
          projectId,
          dependsOn: [before],
          revision: place.management?.revision ?? 0,
        },
      });
      expect(edited.status).toBe('ok');
      const drafted = await x.call('project_roadmap', { projectId, milestones: [STEP] });
      expect(drafted.status).toBe('drafted');
      expect(await projectRow(projectId)).toMatchObject({
        state: 'roadmap',
        approval: null,
        ask: { kind: 'roadmap' },
      });
      expect(await leadsOf(projectId)).toHaveLength(0);
      const rows = await db().select().from(codeProjects).where(eq(codeProjects.id, place.id));
      const row = rows[0];
      if (!row?.management) throw new Error('No board');
      const moved = await t.commit(IDS.mara, manageProject, {
        codeProjectId: place.id,
        body: {
          action: 'move',
          projectId,
          lane: 'next',
          index: 0,
          revision: row.management.revision,
        },
      });
      expect(moved.status).toBe('ok');
      const boards = await db().select().from(codeProjects).where(eq(codeProjects.id, place.id));
      expect(await waitingProjects(db(), t.burrowId, IDS.mara, boards)).toContain(place.id);
      await db().update(projects).set({ state: 'finished', endedAt: now }).where(eq(projects.id, before));
      expect(await waitingProjects(db(), t.burrowId, IDS.mara, boards)).not.toContain(place.id);
    } finally {
      await x.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, x.id));
      if (projectId) await end(projectId);
      await end(before);
    }
  });

  it('stays one T3 Code job when it leaves its work on a branch', async () => {
    const { x } = await codeTurn({ goOn: true, merge: false });
    try {
      const res = await x.call('connection_call', {
        connection: 't3',
        tool: 't3_thread_launch',
        arguments: { projectId: 'mcp:project-1', title: 'Fix it', message: WORDS, workKind: 'bugfix' },
      });
      expect(res).toMatchObject({ status: 'ok' });
      expect(JSON.parse(res.content).threadId).toBeTruthy();
      expect(await x.call('project_read', {})).toMatchObject({ status: 'refused', reason: 'not_found' });
    } finally {
      await x.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, x.id));
    }
  });
});
