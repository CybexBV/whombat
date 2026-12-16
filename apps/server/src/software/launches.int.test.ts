/**
 * Coding jobs under Settings → Software development (docs/decisions/software-development.md) against a real Postgres
 * and a stand-in T3 Code: a hand-over names its kind of work and goes out with that kind's builder, its fallback or T3
 * Code's own choice, under the standing rules and the repository's usual finish line; a checklist's task is offered with
 * its kind's builder; a council nobody named members for sits the one in Settings. Postgres because the launches,
 * watches, checklists and councils are commits; the stand-in because which models run is read live.
 */

import { api, buildPath } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideApproval } from '../commands/approvals';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  codeProjectThreads,
  councils,
  delegationTasks,
  dispatches,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { promptProjects } from '../prompts/routes';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { PLAN_WAIT_MARKER } from '../t3code/brief';
import { resolveProjectTitle } from '../t3code/live';
import { managedT3Connection } from '../t3code/providers';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { forgetConnectionReads } from '../things/kinds/read';
import { useVaultNetForTests } from '../vault/net';
import { REVIEWERS_MARK } from './review';
import { softwareView } from './routes';

const t = useTestServer({ seed: true, listen: true });

const HOSTS: Record<string, string> = { 't3.launches.test': '192.168.97.10' };
const ROOT = 'msg_dm-mara-1402';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

let t3: T3CodeStub;
let cookie = '';
let mara = '';
const db = () => t.services.db;
const launches = () => t3.calls.filter((c) => c.name === 't3_thread_launch');

/** A turn of Dusty's for Mara in the thread: its tools, a T3 Code call through the connection, and its context. */
async function turn(trigger?: 't3_thread') {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    onBehalfOfAccountId: mara,
    threadRootId: ROOT,
    ...(trigger ? { trigger } : {}),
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
    async context() {
      const [row] = await db().select().from(dispatches).where(eq(dispatches.id, d.dispatchId));
      return buildDispatchContext(t.services, row as NonNullable<typeof row>);
    },
    async end() {
      await mcp.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, d.dispatchId));
    },
  };
}

async function put(
  ep: typeof api.software.save | typeof api.software.setOn,
  payload: Record<string, unknown>,
) {
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload,
  });
  expect(res.statusCode).toBe(200);
}

const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
const sol = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' };
/** Cursor is switched off in the stand-in: its company can't run now. */
const cursor = { provider: 'cursor', model: 'cursor-fast', effort: null };

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.projects = [
    {
      id: 'mcp:project-1',
      title: 'Demo site',
      workspaceRoot: '/srv/demo',
      repositoryIdentity: { displayName: 'acme/site' },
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
    dialAddress: (address) => (address.startsWith('192.168.97.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_software_launches_test',
      cidr: '192.168.97.0/24',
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
      fields: { url: `http://t3.launches.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  await put(api.software.setOn, { on: true });
  await put(api.software.save, {
    setup: {
      kinds: {
        backend: { builder: sol, reviewers: [opus], mustAgree: true, fallback: null },
        frontend: { builder: cursor, reviewers: [], mustAgree: false, fallback: opus },
        design: { builder: cursor, reviewers: [], mustAgree: false, fallback: null },
        optimisation: {
          builder: { provider: 'codex', model: 'gpt-9-gone', effort: null },
          reviewers: [],
          mustAgree: false,
          fallback: null,
        },
      },
      council: { seats: [sol, opus], rounds: 2, target: 8 },
      rules: { pullFirst: true, fullAccess: true, finishLines: [{ repo: 'acme/site', finishLine: 'pr' }] },
    },
  });
});

afterAll(async () => {
  await t3?.close();
});

/**
 * A job of its own. While software development is on, a change the owner asks for is a project, so the jobs here that
 * change code are the one-offs that stay single jobs (work on a device in their hands).
 */
const job = (workKind: string | undefined, extra: Record<string, unknown> = {}) => ({
  projectId: 'mcp:project-1',
  title: `A ${workKind ?? 'nameless'} job`,
  message: 'Do the work.',
  workspaceStrategy: { type: 'worktree', branch: `work/${workKind ?? 'none'}` },
  ...(workKind ? { workKind } : {}),
  ...(workKind && workKind !== 'research' ? { oneOff: 'hands-on' } : {}),
  ...extra,
});

async function watchOf(threadId: string) {
  const [w] = await db().select().from(t3Watches).where(eq(t3Watches.threadId, threadId));
  return w;
}

describe('a hand-over to T3 Code', () => {
  it('tells the agent to name the kind of work', async () => {
    const a = await turn();
    const ctx = await a.context();
    await a.end();
    expect(ctx.softwareDevelopment).toBe(true);
  });

  it('is refused without its kind of work, and nothing runs', async () => {
    const a = await turn();
    const before = launches().length;
    const res = await a.t3('t3_thread_launch', job(undefined));
    await a.end();
    expect(res.status).not.toBe('ok');
    expect(JSON.stringify(res)).toContain('workKind');
    expect(launches()).toHaveLength(before);
  });

  it('goes out with its kind’s builder, the standing rules and the repository’s usual finish line', async () => {
    const a = await turn();
    const res = await a.t3('t3_thread_launch', job('backend'));
    await a.end();
    expect(res).toMatchObject({ status: 'ok', isError: false });
    const call = launches().at(-1);
    expect(call?.args).toMatchObject({
      modelSelection: {
        instanceId: 'codex',
        model: 'gpt-6.1-sol',
        options: expect.arrayContaining([{ id: 'reasoningEffort', value: 'xhigh' }]),
      },
      runtimeMode: 'full-access',
      workspaceStrategy: { type: 'worktree', startFromOrigin: true },
    });
    // Whombat's own arguments never reach T3 Code.
    expect(call?.args).not.toHaveProperty('workKind');
    expect(call?.args).not.toHaveProperty('oneOff');
    expect(String(call?.args.message)).toContain('Start from the latest code:');
    // Its reviewer is started by the thread itself once the change is ready, and must agree before it goes further.
    expect(String(call?.args.message)).toContain(REVIEWERS_MARK);
    expect(String(call?.args.message)).toContain(
      '"providerInstanceId":"claudeAgent","model":"claude-opus-5-5"',
    );
    expect(String(call?.args.message)).toContain(PLAN_WAIT_MARKER);
    // The agent reads who builds it, to name in its line.
    expect(res.content).toContain('GPT 6.1 Sol at xhigh');
    const threadId = JSON.parse(String(res.content).split('\n\n')[0] as string).threadId as string;
    expect((await watchOf(threadId))?.finishLine).toBe('pr');
  });

  it('leaves the AI to the person when they named one, or chose T3 Code’s own', async () => {
    const a = await turn();
    await a.t3(
      't3_thread_launch',
      job('backend', {
        modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [] },
      }),
    );
    expect(launches().at(-1)?.args.modelSelection).toMatchObject({ instanceId: 'claudeAgent' });
    await a.t3('t3_thread_launch', job('backend', { defaultModel: true }));
    await a.end();
    expect(launches().at(-1)?.args).not.toHaveProperty('modelSelection');
    expect(launches().at(-1)?.args).not.toHaveProperty('defaultModel');
  });

  it('is built by the fallback when the builder’s company can’t run, and says so', async () => {
    const a = await turn();
    const res = await a.t3('t3_thread_launch', job('frontend'));
    await a.end();
    expect(launches().at(-1)?.args.modelSelection).toMatchObject({
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
    });
    expect(res.content).toContain('fallback');
  });

  it('waits for the person when the builder can’t run and has no fallback', async () => {
    const a = await turn();
    const before = launches().length;
    const res = await a.t3('t3_thread_launch', job('design'));
    await a.end();
    expect(launches()).toHaveLength(before);
    expect(JSON.stringify(res)).toContain('defaultModel');
  });

  it('runs on T3 Code’s own choice when the saved model is gone from it', async () => {
    const a = await turn();
    const res = await a.t3('t3_thread_launch', job('optimisation'));
    await a.end();
    expect(launches().at(-1)?.args).not.toHaveProperty('modelSelection');
    expect(res.content).toContain('no longer in T3 Code');
  });

  it('is a project instead when it changes code in the owner’s own turn, and nothing runs', async () => {
    const a = await turn();
    const before = launches().length;
    const res = await a.t3('t3_thread_launch', job('backend', { oneOff: undefined }));
    await a.end();
    expect(res).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(res)).toContain('project_start');
    expect(launches()).toHaveLength(before);
  });

  it('is recommended instead when a look’s wake would change code: only the owner’s answer starts it', async () => {
    const a = await turn('t3_thread');
    const before = launches().length;
    const res = await a.t3('t3_thread_launch', job('bugfix', { oneOff: undefined }));
    await a.end();
    expect(res).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(res)).toContain('REPLIES');
    expect(launches()).toHaveLength(before);
  });

  it('keeps its kind of work when the person says yes to it later', async () => {
    const researched = async () =>
      (await db().select().from(codeProjectThreads).where(eq(codeProjectThreads.workKind, 'research')))
        .length;
    const before = { launched: launches().length, recorded: await researched() };
    await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'ask' });
    try {
      const a = await turn();
      const asked = await a.t3('t3_thread_launch', job('research'));
      await a.end();
      expect(asked).toMatchObject({ status: 'pending_approval' });
      const decided = await t.services.pipeline.commit(
        decideApproval,
        { number: asked.approvalNumber, decision: 'approve' },
        { burrowId: t.burrowId, actorId: IDS.mara },
      );
      expect(decided.status).toBe('ok');
      await expect.poll(researched, { timeout: 10_000 }).toBe(before.recorded + 1);
    } finally {
      await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
    }
    expect(launches()).toHaveLength(before.launched + 1);
    expect(launches().at(-1)?.args).not.toHaveProperty('workKind');
  });

  it('gives a look no finish line', async () => {
    const a = await turn();
    const res = await a.t3('t3_thread_launch', job('research'));
    await a.end();
    const threadId = JSON.parse(String(res.content).split('\n\n')[0] as string).threadId as string;
    expect((await watchOf(threadId))?.finishLine ?? null).toBeNull();
  });
});

describe('a checklist', () => {
  it('isn’t offered while software development is on: a list of changes is one project', async () => {
    const a = await turn();
    const res = await a.call('delegate_offer', {
      title: 'Tidy the site',
      intro: 'Tick the ones you want.',
      project: 'Demo site',
      tasks: [{ title: 'Faster answers', brief: 'Make the API answer faster.', kind: 'backend' }],
    });
    await a.end();
    expect(res.status).not.toBe('offered');
    expect(await db().select().from(delegationTasks)).toHaveLength(0);
  });
});

describe('a council nobody named members for', () => {
  it('sits the members, rounds and score in Settings', async () => {
    const a = await turn();
    const res = await a.call('council_start', {
      kind: 'research',
      title: 'Which queue',
      question: 'Which queue should the jobs use?',
      intro: 'I asked the council.',
    });
    await a.end();
    expect(res).toMatchObject({ status: 'started' });
    expect(res.members.map((m: Json) => [m.name, m.effort])).toEqual([
      ['GPT 6.1 Sol', 'xhigh'],
      ['Claude Opus 5.5', 'high'],
    ]);
    const [row] = await db().select().from(councils).where(eq(councils.id, res.councilId));
    expect(row).toMatchObject({ roundsMax: 2, target: 8, setupName: null });
  });

  it('reviews instead of changing code itself, as changes are projects', async () => {
    const a = await turn();
    const res = await a.call('council_start', {
      kind: 'improve',
      title: 'Faster site',
      question: 'Make the site faster.',
      intro: 'I asked the council.',
      project: 'Demo site',
    });
    await a.end();
    expect(res).toMatchObject({ status: 'refused', reason: 'limit' });
    expect(res.message).toContain('"review"');
  });
});

it('shares the project list with the picker, job and finish settings in either order', async () => {
  const conn = await managedT3Connection(db(), t.burrowId);
  if (!conn) throw new Error('no connection');
  for (const liveFirst of [true, false]) {
    forgetConnectionReads(t.services, conn.id);
    const live = () => resolveProjectTitle(t.services, conn, 'mcp:project-1');
    const picker = () => promptProjects(t.services, t.burrowId);
    if (liveFirst) expect(await live()).toBe('Demo site');
    expect((await picker()).t3).toBe('ready');
    expect(await live()).toBe('Demo site');
    expect((await softwareView(t.services, t.burrowId)).repos).toContain('acme/site');
    const a = await turn();
    await a.t3('t3_thread_launch', job('backend'));
    await a.end();
    expect(String(launches().at(-1)?.args.message)).toContain('pull request ready for review');
  }
});

it('switches builders and applies the new review and finish rules when research becomes implementation', async () => {
  const a = await turn();
  const res = await a.t3('t3_thread_launch', job('research'));
  await a.end();
  const threadId = JSON.parse(String(res.content).split('\n\n')[0] ?? '').threadId;
  await db()
    .update(t3Watches)
    .set({ state: 'idle', status: 'completed', runEndedAt: t.services.clock() })
    .where(eq(t3Watches.threadId, threadId));
  const b = await turn();
  // A change after a look is a project in the owner's own turn; a one-off goes on to the same thread.
  const asProject = await b.t3('t3_thread_send', { threadId, message: 'Fix it', workKind: 'backend' });
  expect(asProject).toMatchObject({ status: 'blocked' });
  // Without a kind, the ended look is asked again only as a look.
  expect(await b.t3('t3_thread_send', { threadId, message: 'And the export?' })).toMatchObject({
    status: 'blocked',
  });
  const follow = await b.t3('t3_thread_send', {
    threadId,
    message: 'Implement the backend fix',
    workKind: 'backend',
    oneOff: 'hands-on',
  });
  await b.end();
  expect(follow).toMatchObject({ status: 'ok', isError: false });
  const sent = t3.calls
    .filter((c) => c.name === 't3_thread_send' || c.name === 't3_thread_configure')
    .slice(-2);
  expect(sent[0]).toMatchObject({
    name: 't3_thread_configure',
    args: { threadId, modelSelection: { instanceId: sol.provider, model: sol.model } },
  });
  expect(sent[1]).toMatchObject({ name: 't3_thread_send', args: { threadId } });
  const call = sent[1]?.args;
  expect(call).not.toHaveProperty('modelSelection');
  expect(call).not.toHaveProperty('workKind');
  expect(String(call?.message)).toContain(REVIEWERS_MARK);
  expect(String(call?.message)).toContain('pull request ready for review');
  expect(await watchOf(threadId)).toMatchObject({
    finishLine: 'pr',
    reviews: { required: [opus.provider + '/' + opus.model] },
  });
});
