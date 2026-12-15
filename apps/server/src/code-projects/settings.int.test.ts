/**
 * A code project's own settings (docs/decisions/projects-place.md) against a real Postgres and a stand-in T3 Code: kept
 * as the person's signed change, refused with a model twice, and read by the work on that project. A milestone of a
 * project in it launches with the project's own builder, and a kind it left out follows Settings; a hand-over in it
 * takes its builder and finish line, and a council its members and rounds. Postgres because each of those is a commit;
 * the stand-in because which models run is read live.
 */
import { api, buildPath, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPlanStep } from '../commands/plans';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  catalogConnections,
  codeProjects,
  councils,
  dispatches,
  events,
  messages,
  projectLaunches,
  projects,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { projectsPass } from '../projects/sweep';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { projectSettingsOf, saveProjectSettings } from './settings';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.code-settings.test': '192.168.93.10' };
const ROOT = 'msg_dm-mara-1402';
/** A thread of its own for the project, so the jobs and the council in ROOT don't meet it. */
const PROJECT_ROOT = 'msg_dm-mara-cdp-settings';
const REPO = 'acme/site';
const T3_PROJECT = 'mcp:project-1';

// biome-ignore lint/suspicious/noExplicitAny: untyped tool answers in a test
type Json = Record<string, any>;

let t3: T3CodeStub;
let cookie = '';
let mara = '';
let codeProjectId = '';
const db = () => t.services.db;
const launches = () => t3.calls.filter((c) => c.name === 't3_thread_launch');

const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
const sol = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };

/** A turn of Dusty's for Mara in a thread: its tools, and a T3 Code call through the connection. */
async function turn(threadRootId = ROOT) {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    onBehalfOfAccountId: mara,
    threadRootId,
  });
  const mcp = await mcpClient(t.baseUrl, d.token);
  return {
    async call(name: string, args: Record<string, unknown>): Promise<Json> {
      const res = await mcp.client.callTool({ name, arguments: args });
      return (res.structuredContent ?? {}) as Json;
    },
    async t3(tool: string, args: Record<string, unknown>): Promise<Json> {
      const res = await mcp.client.callTool({
        name: 'connection_call',
        arguments: { connection: 't3', tool, arguments: args },
      });
      return (res.structuredContent ?? {}) as Json;
    },
    async end() {
      await mcp.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, d.dispatchId));
    },
  };
}

async function put(ep: typeof api.software.save | typeof api.software.setOn, payload: unknown) {
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: payload as Record<string, unknown>,
  });
  expect(res.statusCode).toBe(200);
}

const save = (body: Parameters<typeof saveProjectSettings>[3]) =>
  saveProjectSettings(t.services, { burrowId: t.burrowId, personId: IDS.mara }, codeProjectId, body);

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.projects = [
    {
      id: T3_PROJECT,
      title: 'Demo site',
      workspaceRoot: '/srv/demo',
      repositoryIdentity: { displayName: REPO },
    },
  ];
  // T3 Code lists a project's branches only through one of its threads: the project has one already.
  t3.addThread('mcp:earlier', 'An earlier thread', 'gpt-5.5');
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.93.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_code_settings_test',
      cidr: '192.168.93.0/24',
      ports: [t3.port],
      note: 'T3 Code stand-in',
      addedAt: t.services.clock(),
    });
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  mara = await accountOf(t.services, IDS.mara);
  await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://t3.code-settings.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  const [connection] = await db()
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.catalogId, 't3code'));
  if (!connection) throw new Error('no connection');
  await put(api.software.setOn, { on: true });
  // Settings: Sol builds backend and frontend work, Sol and Opus sit the council for two rounds, pull requests here.
  await put(api.software.save, {
    setup: {
      kinds: {
        backend: { builder: sol, reviewers: [], mustAgree: false, fallback: null },
        frontend: { builder: sol, reviewers: [], mustAgree: false, fallback: null },
      },
      council: { seats: [sol, opus], rounds: 2, target: 8 },
      rules: { pullFirst: true, fullAccess: true, finishLines: [{ repo: REPO, finishLine: 'pr' }] },
    },
  });
  // The Projects place lists T3 Code's project as a code project.
  codeProjectId = newId('codeProject');
  const now = t.services.clock();
  await db().insert(codeProjects).values({
    id: codeProjectId,
    burrowId: t.burrowId,
    connectionId: connection.id,
    t3ProjectId: T3_PROJECT,
    name: 'Demo site',
    repo: REPO,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  });
  const github = t.services.github.fake;
  if (!github) throw new Error('no FakeGitHub');
  await github.addRepo({ fullName: REPO, defaultBranch: 'main' });
  await github.simulateCommitOn({ repo: REPO, branch: 'main', message: 'Start', files: ['README.md'] });
  // The project's own thread in Mara's Chat.
  const [root] = await db().select().from(messages).where(eq(messages.id, ROOT));
  if (!root) throw new Error('no root');
  const { ord: _ord, ...copy } = root;
  await db()
    .insert(messages)
    .values({ ...copy, id: PROJECT_ROOT });
});

afterAll(async () => {
  await t3?.close();
});

describe('a project’s own settings', () => {
  it('start empty and read Settings and what T3 Code runs', async () => {
    const view = await projectSettingsOf(t.services, t.burrowId, codeProjectId);
    expect(view).toMatchObject({
      project: { id: codeProjectId, t3ProjectId: T3_PROJECT, repo: REPO },
      ownThreads: false,
      overrides: { kinds: {}, council: null, finishLine: null },
      t3: 'ready',
    });
    expect(view.setup.kinds.backend?.builder).toMatchObject({ model: sol.model });
    expect(view.options?.map((o) => o.id)).toContain('claudeAgent');
  });

  it('are kept as the person’s signed change, each model with T3 Code’s names', async () => {
    const view = await save({
      ownThreads: true,
      overrides: {
        kinds: { backend: { builder: opus } },
        council: { seats: [opus, sol], rounds: 4, target: 7 },
        finishLine: 'landed',
      },
    });
    expect(view.ownThreads).toBe(true);
    expect(view.overrides.kinds.backend?.builder).toMatchObject({
      model: opus.model,
      modelLabel: 'Claude Opus 5.5',
    });
    expect(view.overrides.kinds.frontend).toBeUndefined();
    expect(view.overrides).toMatchObject({ council: { rounds: 4 }, finishLine: 'landed' });
    const [event] = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, t.burrowId), eq(events.type, 'code_project.settings_changed')));
    expect(event).toMatchObject({ actorId: IDS.mara, kind: 'System' });
    expect(event?.payload).toMatchObject({ codeProjectId, kinds: 1, council: true, finishLine: true });
  });

  it('refuse a model twice in one place, and keep what was there', async () => {
    await expect(
      save({ overrides: { kinds: { backend: { builder: opus, reviewers: [sol, sol] } } } }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(save({ overrides: { council: { seats: [sol] } } })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    const view = await projectSettingsOf(t.services, t.burrowId, codeProjectId);
    expect(view.overrides.kinds.backend?.reviewers).toEqual([]);
  });

  it('change only what the body names', async () => {
    const view = await save({ ownThreads: false });
    expect(view.ownThreads).toBe(false);
    expect(view.overrides.kinds.backend?.builder).toMatchObject({ model: opus.model });
  });

  it('are the owner’s alone', async () => {
    await expect(
      saveProjectSettings(t.services, { burrowId: t.burrowId, personId: IDS.dusty }, codeProjectId, {
        ownThreads: true,
      }),
    ).rejects.toBeTruthy();
    expect((await projectSettingsOf(t.services, t.burrowId, codeProjectId)).ownThreads).toBe(false);
  });
});

/** A job of its own in the project (a one-off, so it stays a job while software development is on). */
const job = (workKind: string) => ({
  projectId: T3_PROJECT,
  title: `A ${workKind} job`,
  message: 'Do the work.',
  workspaceStrategy: { type: 'worktree', branch: `work/${workKind}` },
  workKind,
  oneOff: 'hands-on',
});

describe('work on the project', () => {
  it('hands a job of a kind it set to its builder, one it left out to Settings’, with its finish line', async () => {
    const a = await turn();
    const own = await a.t3('t3_thread_launch', job('backend'));
    expect(launches().at(-1)?.args.modelSelection).toMatchObject({
      instanceId: opus.provider,
      model: opus.model,
    });
    await a.t3('t3_thread_launch', job('frontend'));
    expect(launches().at(-1)?.args.modelSelection).toMatchObject({
      instanceId: sol.provider,
      model: sol.model,
    });
    await a.end();
    const threadId = JSON.parse(String(own.content).split('\n\n')[0] as string).threadId as string;
    const [watch] = await db().select().from(t3Watches).where(eq(t3Watches.threadId, threadId));
    // The project's own finish line, over Settings' for its repository.
    expect(watch?.finishLine).toBe('landed');
  });

  it('sits its own council when nobody names the members', async () => {
    const a = await turn();
    const res = await a.call('council_start', {
      kind: 'research',
      title: 'Which queue',
      question: 'Which queue should the jobs use?',
      intro: 'I asked the council.',
      project: 'Demo site',
    });
    await a.end();
    expect(res).toMatchObject({ status: 'started' });
    expect(res.members.map((m: Json) => m.name)).toEqual(['Claude Opus 5.5', 'GPT 6.1 Sol']);
    const [row] = await db().select().from(councils).where(eq(councils.id, res.councilId));
    expect(row).toMatchObject({ roundsMax: 4, target: 7 });
  });

  it('launches a milestone with the project’s own builder, and copies Settings’ for a kind it left out', async () => {
    const a = await turn(PROJECT_ROOT);
    const started = await a.call('project_start', { title: 'Invoice export' });
    expect(started).toMatchObject({ status: 'started' });
    const projectId = started.projectId as string;
    await a.call('project_brief', {
      projectId,
      goal: 'Export invoices as PDF',
      success: 'Exports a PDF',
      project: 'Demo site',
    });
    const drafted = await a.call('project_roadmap', {
      projectId,
      milestones: [
        { title: 'Build the export', stages: ['backend', 'frontend'], doneCheck: 'Exports a PDF' },
      ],
    });
    await a.end();
    expect(drafted).toMatchObject({ status: 'drafted' });
    const [draft] = await db().select().from(projects).where(eq(projects.id, projectId));
    const stepId = draft?.milestones[0]?.stepId as string;
    expect(draft?.t3ProjectId).toBe(T3_PROJECT);

    // Mara's Go ahead copies who builds onto the milestone: backend is the project's own, frontend Settings'.
    expect((await t.commit(IDS.mara, startPlanStep, { planId: drafted.planId, stepId })).status).toBe('ok');
    const [approved] = await db().select().from(projects).where(eq(projects.id, projectId));
    const copy = approved?.milestones[0]?.software;
    expect(copy?.backend?.builder).toMatchObject({ model: opus.model });
    expect(copy?.frontend?.builder).toMatchObject({ model: sol.model });
    // The project's settings never enter its brief: a `/code` prompt still approves a project without models of its own.
    expect(approved?.brief.software).toBeUndefined();

    // The pass starts the backend stage's lead on the project's own builder.
    await projectsPass(t.services);
    const [lead] = await db()
      .select()
      .from(projectLaunches)
      .where(and(eq(projectLaunches.projectId, projectId), eq(projectLaunches.kind, 'lead')));
    const call = launches().find((c) => c.args.clientRequestId === lead?.requestId);
    expect(call?.args.modelSelection).toMatchObject({ instanceId: opus.provider, model: opus.model });
    await db()
      .update(projects)
      .set({ state: 'withdrawn', endedAt: t.services.clock() })
      .where(eq(projects.id, projectId));
  });

  it('follows Settings again once the project has nothing of its own', async () => {
    await save({ overrides: { kinds: {}, council: null, finishLine: null } });
    const [row] = await db().select().from(codeProjects).where(eq(codeProjects.id, codeProjectId));
    expect(row?.overrides).toBeNull();
    const a = await turn();
    await a.t3('t3_thread_launch', job('backend'));
    await a.end();
    expect(launches().at(-1)?.args.modelSelection).toMatchObject({
      instanceId: sol.provider,
      model: sol.model,
    });
  });
});
