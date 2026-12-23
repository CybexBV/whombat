/**
 * T3 Code threads wake the agent (docs/decisions/t3code.md), against a real Postgres and a stand-in T3 Code
 * behind a home-network address: the agent's own `connection_call`s keep the watch (a launch, an answer, a stop, a wait
 * that saw the end), the watcher's passes wake it with one `t3_thread` turn in the thread it handed the work over in, for
 * the same person, with what the thread asks or answered in its context — once per thing, never while a turn of it is at
 * work there, not before delegated work settled. Postgres because the watch, the wake and the turn are commits.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { api, buildPath, JOB_REPORT_MARK, T3_HANDOFFS_MAX } from '@whombat/core';
import { and, eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addTestMember } from '../channels/testing';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  attachments,
  dispatches,
  messages,
  notifications,
  t3Launches,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor, tokenForDispatch } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { FINISH_BRIEF_MARK, GO_AHEAD_REFUSAL, PLAN_WAIT_MARKER } from './brief';
import { OWNERS_QUESTION } from './open-question';
import { PERSON_WORDS_MARK } from './person-words';
import { jobPictureUploads } from './pictures';
import { progressOf } from './progress';
import { fillWatchRepos } from './project-repo';
import { NO_REPORT_WORDS } from './result';
import { T3_WAITS_MS, T3_WATCH_PER_PASS, T3Watcher } from './watch';
import { setPictureWays } from './ways';

const t = useTestServer({ seed: true, listen: true });

const HOSTS: Record<string, string> = { 't3.home.test': '192.168.92.10' };
/** The thread of Mara's chat with Dusty the work is handed over in. */
const ROOT = 'msg_dm-mara-1402';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

/** One transparent pixel. */
const PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);

let t3: T3CodeStub;
let mara = '';
let connectionId = '';

const db = () => t.services.db;
const pass = () => new T3Watcher(t.services).pass();
/** A pass once finished threads have been quiet long enough to be settled in T3 Code. */
const quietPass = () => new T3Watcher(t.services, { quietMs: 0 }).pass();

/** A turn of Dusty's for Mara in that thread (or another kind of turn there), at work until `end`. */
async function turn(
  kind: {
    trigger?: 'mention' | 'dm' | 'retry' | 't3_thread' | 'automation' | 'schedule';
    messageId?: string;
  } = {},
) {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    onBehalfOfAccountId: mara,
    threadRootId: ROOT,
    ...kind,
  });
  const mcp = await mcpClient(t.baseUrl, d.token);
  return {
    id: d.dispatchId,
    async call(tool: string, args: Record<string, unknown>): Promise<Json> {
      const res = await mcp.client.callTool({
        name: 'connection_call',
        arguments: { connection: 't3', tool, arguments: args },
      });
      return (res.structuredContent ?? {}) as Json;
    },
    async end(state: 'done' | 'cancelled' = 'done') {
      await mcp.close();
      await db().update(dispatches).set({ state }).where(eq(dispatches.id, d.dispatchId));
    },
  };
}

const done = (id: string) => db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, id));

const wakes = () =>
  db()
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.agentId, IDS.dusty), eq(dispatches.trigger, 't3_thread')));

async function watchOf(threadId: string) {
  const [row] = await db().select().from(t3Watches).where(eq(t3Watches.threadId, threadId));
  return row;
}

/** Mara's read of her chat's hand-overs: the job of `threadId`. */
async function handoffsOf(threadId: string): Promise<Json | undefined> {
  const { cookie } = await sessionFor(t.services, IDS.mara);
  const ep = api.conversations.handoffs;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', conversationId: IDS.dmDusty })}`,
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return (res.json().handoffs as Json[]).find((h) => h.id === threadId);
}

/** The job's result messages in the chat, oldest first. */
const resultsOf = (threadId: string) =>
  db()
    .select()
    .from(messages)
    .where(sql`${messages.jobResult}->>'handoffId' = ${threadId}`)
    .orderBy(messages.ord);

/** What the latest wake told of the thread: one not yet done, as a row marked done may come back last. */
async function toldOf(threadId: string): Promise<Json | undefined> {
  const all = await wakes();
  const wake = all.filter((w) => w.state !== 'done').at(-1) ?? all.at(-1);
  if (!wake) return undefined;
  return (await buildDispatchContext(t.services, wake)).t3Threads?.find((x) => x.threadId === threadId);
}

/** Dusty settles the thread in a turn of its own, as it does once the job is finished; the call's answer. */
async function settleAs(threadId: string): Promise<Json> {
  const a = await turn();
  const res = await a.call('t3_thread_organize', { threadId, action: 'settle' });
  await a.end();
  return res;
}

async function launch(title: string): Promise<string> {
  const a = await turn();
  const res = await a.call('t3_thread_launch', { projectId: 'mcp:project-1', title, message: 'Do it.' });
  expect(res).toMatchObject({ status: 'ok', isError: false });
  await a.end();
  return JSON.parse(res.content).threadId as string;
}

beforeAll(async () => {
  t3 = await startT3Code();
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.92.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_t3wake_test',
      cidr: '192.168.92.0/24',
      ports: [t3.port],
      note: 'T3 Code stand-in',
      addedAt: t.services.clock(),
    });
  const { cookie } = await sessionFor(t.services, IDS.mara);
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
      fields: { url: `http://t3.home.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  connectionId = res.json().connection.id;
});

afterAll(async () => {
  await t3?.close();
});

describe('a thread the agent handed work to wakes it', () => {
  let threadId = '';
  let first = '';

  it('watches a thread it starts, from the thread it was asked in, for that person', async () => {
    const a = await turn();
    const res = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Fix the login bug',
      message: 'Fix the login bug.',
    });
    expect(res).toMatchObject({ status: 'ok', isError: false });
    threadId = JSON.parse(res.content).threadId;
    // T3 Code's list shows who handed it over.
    expect(t3.threads.get(threadId)?.title).toBe('Dusty - Fix the login bug');
    // The thread leads the job: it is told when subagents are worth it, after the agent's own words.
    const sent = String(t3.calls.find((c) => c.name === 't3_thread_launch')?.args.message);
    expect(sent.startsWith('Fix the login bug.')).toBe(true);
    expect(sent).toContain('You may start subagents.');
    expect(sent).toContain('At most 3 code-writing subagents at a time');
    expect(await watchOf(threadId)).toMatchObject({
      connectionId,
      conversationId: IDS.dmDusty,
      threadRootId: ROOT,
      agentId: IDS.dusty,
      personId: IDS.mara,
      state: 'watching',
      title: 'Dusty - Fix the login bug',
    });

    // It asks while the turn that started it is still at work: that turn may read it itself, so nobody is woken,
    // but the job already shows the question for Mara to answer.
    t3.ask(threadId, 'request-7', 'Which colour should the buttons be?', ['Blue', 'Green']);
    await pass();
    expect(await wakes()).toEqual([]);
    expect(await handoffsOf(threadId)).toMatchObject({
      state: 'asked',
      question: { requestId: 'request-7', text: 'Which colour should the buttons be?' },
    });
    await a.end();
  });

  it('wakes it there once with the question to answer', async () => {
    await pass();
    const [wake, more] = await wakes();
    expect(more).toBeUndefined();
    expect(wake).toMatchObject({
      state: 'queued',
      conversationId: IDS.dmDusty,
      threadRootId: ROOT,
      onBehalfOfAccountId: mara,
    });
    first = wake?.id as string;
    const context = await buildDispatchContext(t.services, wake as NonNullable<typeof wake>);
    expect(context.t3Threads).toEqual([
      expect.objectContaining({
        connection: 't3',
        threadId,
        title: 'Dusty - Fix the login bug',
        event: 'asks',
        requestId: 'request-7',
        questions: [expect.objectContaining({ id: 'q1', question: 'Which colour should the buttons be?' })],
      }),
    ]);
    expect(context.t3Threads?.[0]?.questions[0]?.options.map((o) => o.label)).toEqual(['Blue', 'Green']);
    // The job's card shows the question with its choices: the agent needn't list them again.
    expect(context.t3Threads?.[0]?.card).toBe(true);
    // The same question again wakes nobody.
    await pass();
    expect(await wakes()).toHaveLength(1);
  });

  it('takes no message while the question waits: T3 Code would hold it, so the question is answered instead', async () => {
    const sends = () => t3.calls.filter((c) => c.name === 't3_thread_send').length;
    const before = sends();
    const a = await turn();
    const refused = await a.call('t3_thread_send', { threadId, message: 'Mara chose green.' });
    await a.end();
    expect(refused.status).toBe('blocked');
    for (const fact of ['t3_pending_request', 'respond', 'request-7', '"q1"', '"Green"'])
      expect(refused.message).toContain(fact);
    // In a turn a member asked for, only that the owner answers it: the question is the owner's.
    const otto = await addTestMember(t, 'Otto', 'work', IDS.mara);
    const asked = await turn();
    await db().update(dispatches).set({ askedById: otto }).where(eq(dispatches.id, asked.id));
    const theirs = await asked.call('t3_thread_send', { threadId, message: 'Otto chose blue.' });
    await asked.end();
    expect(theirs.status).toBe('blocked');
    expect(theirs.message).toBe(OWNERS_QUESTION);

    const { cookie } = await sessionFor(t.services, IDS.mara);
    const ep = api.conversations.handoffSend;
    const res = await t.api.inject({
      method: ep.method,
      url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', conversationId: IDS.dmDusty })}`,
      headers: { cookie },
      payload: { handoffId: threadId, text: 'Green, please.', mode: 'steer' },
    });
    expect(res.statusCode).toBe(409);
    expect(sends()).toBe(before);
    // The refused turns were no hand-over: the question's wake stays the only one.
    expect(await wakes()).toHaveLength(1);
  });

  it('after its answer, wakes it once more when the work is over, delegated work included', async () => {
    await done(first);
    const b = await turn();
    const answered = await b.call('t3_pending_request', {
      action: 'respond',
      threadId,
      requestId: 'request-7',
      answers: { q1: 'Green' },
    });
    expect(answered).toMatchObject({ status: 'ok', isError: false });
    await b.end();
    await pass();
    expect(await wakes()).toHaveLength(1);

    const thread = t3.threads.get(threadId);
    if (!thread) throw new Error('no thread');
    thread.delegating = true;
    t3.finish(threadId, 'Done: the buttons are green. Pull request #12 is open.');
    await pass();
    expect(await wakes()).toHaveLength(1);
    expect(thread.settled).toBe(false);

    thread.delegating = false;
    await pass();
    const second = (await wakes()).find((w) => w.id !== first);
    expect(second).toMatchObject({ state: 'queued', threadRootId: ROOT, onBehalfOfAccountId: mara });
    const context = await buildDispatchContext(t.services, second as NonNullable<typeof second>);
    expect(context.t3Threads).toEqual([
      expect.objectContaining({ threadId, event: 'finished', status: 'completed' }),
    ]);
    expect(context.t3Threads?.[0]?.answer).toContain('Pull request #12');
    expect((await watchOf(threadId))?.state).toBe('idle');
    // Told, and left in T3 Code's list: only the agent knows whether the job is finished.
    await quietPass();
    expect(thread.settled).toBe(false);
    expect(await settleAs(threadId)).toMatchObject({ status: 'ok', isError: false });
    expect(thread.settled).toBe(true);
    await done(second?.id as string);
    await pass();
    expect(await wakes()).toHaveLength(2);
  });
});

describe('a thread that waits for its pull request', () => {
  it('stays watched and unsettled until T3 Code stops watching it, and wakes the agent for each run', async () => {
    const PR = 'https://github.com/acme/site/pull/322';
    const before = (await wakes()).length;
    const threadId = await launch('Fix the revoked key');
    const thread = t3.threads.get(threadId);
    if (!thread) throw new Error('no thread');
    // Its run ends saying it waits for the checks; T3 Code watches the pull request for it.
    t3.watchPullRequest(threadId, PR);
    t3.finish(threadId, 'Watching #322; checks are pending.');
    await pass();
    const first = (await wakes()).at(-1);
    expect(await wakes()).toHaveLength(before + 1);
    const context = await buildDispatchContext(t.services, first as NonNullable<typeof first>);
    expect(context.t3Threads?.[0]).toMatchObject({ threadId, event: 'finished', watching: [PR] });
    expect((await watchOf(threadId))?.state).toBe('watching');
    // Settling would end T3 Code's watch of the pull request, so the agent's settle waits.
    expect(thread.settled).toBe(false);
    expect(await settleAs(threadId)).toMatchObject({ status: 'blocked' });
    expect(thread.settled).toBe(false);
    expect(thread.watching).toEqual([PR]);
    await done(first?.id as string);
    await pass();
    expect(await wakes()).toHaveLength(before + 1);
    expect(thread.settled).toBe(false);

    // The checks passed: T3 Code runs the thread again, and its end wakes the agent once more.
    expect(t3.pullRequestMoved(threadId)).toBe(true);
    await pass();
    expect(await wakes()).toHaveLength(before + 1);
    t3.finish(threadId, 'Green.');
    await pass();
    const all = await wakes();
    expect(all).toHaveLength(before + 2);
    const second = all.at(-1) as NonNullable<(typeof all)[number]>;
    expect((await buildDispatchContext(t.services, second)).t3Threads?.[0]?.answer).toBe('Green.');
    await done(second.id);

    // Merged: T3 Code stops watching it, so the work is over and the agent may settle the thread.
    t3.pullRequestsDone(threadId);
    await pass();
    expect(await wakes()).toHaveLength(before + 2);
    expect((await watchOf(threadId))?.state).toBe('idle');
    await quietPass();
    expect(thread.settled).toBe(false);
    expect(await settleAs(threadId)).toMatchObject({ status: 'ok', isError: false });
    expect(thread.settled).toBe(true);
  });
});

describe('what the agent knows already isn’t told again', () => {
  it('a thread it waited for to the end in its turn', async () => {
    const before = (await wakes()).length;
    const a = await turn();
    const res = await a.call('t3_thread_launch', { projectId: 'mcp:project-1', title: 'Quick look' });
    const threadId = JSON.parse(res.content).threadId as string;
    t3.finish(threadId, 'It uses Postgres 17.');
    const waited = await a.call('t3_thread_wait', { threadId, timeoutMs: 25_000 });
    expect(JSON.parse(waited.content)).toMatchObject({ timedOut: false, status: 'completed' });
    await pass();
    await a.end();
    await pass();
    expect(await wakes()).toHaveLength(before);
    expect((await watchOf(threadId))?.state).toBe('idle');
    // The agent settles it when the job is finished; Whombat doesn't guess.
    await quietPass();
    expect(t3.threads.get(threadId)?.settled).toBe(false);
  });

  it('a failed thread is told but stays in T3 Code’s list', async () => {
    const before = (await wakes()).length;
    const threadId = await launch('Try the upgrade');
    t3.finish(threadId, 'The tests failed.', 'failed');
    await pass();
    const all = await wakes();
    expect(all).toHaveLength(before + 1);
    expect(t3.threads.get(threadId)?.settled).toBe(false);
    await done((all.at(-1) as NonNullable<(typeof all)[number]>).id);
  });

  it('a permission request is told with its page; a thread it stopped isn’t', async () => {
    const before = (await wakes()).length;
    const threadId = await launch('Make a file');
    t3.askPermission(threadId, 'Write hello.txt');
    await pass();
    const all = await wakes();
    expect(all).toHaveLength(before + 1);
    const wake = all.at(-1) as NonNullable<(typeof all)[number]>;
    const context = await buildDispatchContext(t.services, wake);
    const told = context.t3Threads?.[0];
    expect(told).toMatchObject({ event: 'approval', approval: 'Write hello.txt' });
    expect(told?.url).toContain('77d8990d-3960-4937-9ab5-1f65c3954ede');
    expect(told?.url).toContain(encodeURIComponent(threadId));
    await done(wake.id);

    const b = await turn();
    expect(await b.call('t3_thread_interrupt', { threadId, reason: 'Mara asked.' })).toMatchObject({
      status: 'ok',
    });
    await b.end();
    expect((await watchOf(threadId))?.state).toBe('idle');
    t3.finish(threadId, null, 'interrupted');
    await pass();
    expect(await wakes()).toHaveLength(before + 1);
  });

  it('reads the thread read longest ago first, so a busy box gives every thread its turn', async () => {
    const threadId = await launch('Waited longest');
    const now = t.services.clock().getTime();
    const long = new Date(now - 3_600_000);
    await db()
      .update(t3Watches)
      .set({ armedAt: new Date(now - 86_400_000), checkedAt: long })
      .where(eq(t3Watches.threadId, threadId));
    const old = await watchOf(threadId);
    // A pass's worth of newer watches, all read more recently than it.
    await db()
      .insert(t3Watches)
      .values(
        Array.from({ length: T3_WATCH_PER_PASS }, (_, i) => ({
          ...(old as NonNullable<typeof old>),
          threadId: `newer-${i}`,
          armedAt: new Date(now - 60_000),
          checkedAt: new Date(now - 30_000),
        })),
      );
    await pass();
    expect((await watchOf(threadId))?.checkedAt?.getTime()).toBeGreaterThan(long.getTime());
    await db().delete(t3Watches).where(like(t3Watches.threadId, 'newer-%'));
  });

  it('a thread T3 Code no longer has goes quiet', async () => {
    const threadId = await launch('Gone soon');
    t3.threads.delete(threadId);
    await pass();
    expect((await watchOf(threadId))?.state).toBe('idle');
  });
});

describe('the agent settles a thread once its job is finished', () => {
  it('not while it is at work or waits for work it delegated', async () => {
    const threadId = await launch('Clean the cache');
    const thread = t3.threads.get(threadId);
    if (!thread) throw new Error('no thread');
    expect(await settleAs(threadId)).toMatchObject({ status: 'blocked' });
    thread.delegating = true;
    t3.finish(threadId, 'Cleaned; the tests still run.');
    expect(await settleAs(threadId)).toMatchObject({ status: 'blocked' });
    expect(thread.settled).toBe(false);
    thread.delegating = false;
    expect(await settleAs(threadId)).toMatchObject({ status: 'ok', isError: false });
    expect(thread.settled).toBe(true);
    await pass();
    for (const w of await wakes()) await done(w.id);
  });
});

describe('a thread that goes on after its run ended', () => {
  it('holds back an end while the thread waits for work, and tells the end of the run that comes after once', async () => {
    for (const w of await wakes()) await done(w.id);
    const before = (await wakes()).length;
    const threadId = await launch('Tidy the helpers');
    const thread = t3.threads.get(threadId);
    if (!thread) throw new Error('no thread');
    // Its run ends while a command it waits for still runs (T3 Code's wait hasn't settled): that end isn't the job's
    // end. Nobody is told, nothing is posted, and the job shows as finishing.
    thread.delegating = true;
    t3.finish(threadId, 'Still waiting on the tests.');
    await pass();
    expect(await wakes()).toHaveLength(before);
    expect(await resultsOf(threadId)).toEqual([]);
    expect(await watchOf(threadId)).toMatchObject({ state: 'watching', wakes: true });
    expect(await handoffsOf(threadId)).toMatchObject({ state: 'finishing' });

    // The command ended: T3 Code runs the thread again, and this run's answer is the result.
    thread.delegating = false;
    t3.runAgain(threadId);
    await pass();
    expect(await wakes()).toHaveLength(before);
    t3.finish(threadId, 'Merged: three helpers became one.');
    await pass();
    const all = await wakes();
    expect(all).toHaveLength(before + 1);
    const told = await toldOf(threadId);
    expect(told).toMatchObject({ threadId, event: 'finished', reported: true });
    expect(told?.answer).toContain('three helpers became one');
    const results = await resultsOf(threadId);
    expect(results.map((m) => m.text)).toEqual(['Merged: three helpers became one.']);
    for (const w of all) await done(w.id);
    // Told once: the same end again wakes nobody.
    await pass();
    expect(await wakes()).toHaveLength(before + 1);
  });

  it('holds back an end that only says what it waits for, and tells the agent when nothing follows', async () => {
    for (const w of await wakes()) await done(w.id);
    const before = (await wakes()).length;
    const threadId = await launch('Speed up the search');
    // T3 Code knows of nothing still going on, but the thread says it: no result, nobody told.
    t3.finish(threadId, 'Waiting for the benchmark to finish.');
    await pass();
    expect(await wakes()).toHaveLength(before);
    expect(await resultsOf(threadId)).toEqual([]);
    expect(await handoffsOf(threadId)).toMatchObject({ state: 'finishing' });
    // An hour later nothing came: the agent looks, and the person's chat still has no result.
    await db()
      .update(t3Watches)
      .set({
        progress: sql`jsonb_set(${t3Watches.progress}, '{held,since}', to_jsonb(${new Date(t.services.clock().getTime() - T3_WAITS_MS).toISOString()}::text))`,
      })
      .where(eq(t3Watches.threadId, threadId));
    await pass();
    expect(await wakes()).toHaveLength(before + 1);
    expect(await toldOf(threadId)).toMatchObject({ event: 'finished', reported: false });
    expect(await resultsOf(threadId)).toEqual([]);
    for (const w of await wakes()) await done(w.id);
  });

  it('keeps a thread that left a command running unsettled, and tells the run that command’s end starts', async () => {
    const before = (await wakes()).length;
    const threadId = await launch('Build the app');
    const thread = t3.threads.get(threadId);
    if (!thread) throw new Error('no thread');
    // Its run ends while a build it didn't wait for still runs: T3 Code calls the thread finished, so it is told.
    t3.finish(threadId, 'The app is changed. Its Android build still runs.');
    await pass();
    expect(await wakes()).toHaveLength(before + 1);
    expect((await resultsOf(threadId)).map((m) => m.text)).toEqual([
      'The app is changed. Its Android build still runs.',
    ]);
    expect((await watchOf(threadId))?.state).toBe('idle');
    // Settling would stop the build: the thread isn't settled before it has been quiet.
    await pass();
    expect(thread.settled).toBe(false);
    for (const w of await wakes()) await done(w.id);

    // The build ended and T3 Code ran the thread again: the watch is on again, and that run's end is told.
    t3.runAgain(threadId);
    await quietPass();
    expect(thread.settled).toBe(false);
    expect((await watchOf(threadId))?.state).toBe('watching');
    t3.finish(threadId, 'The build passed.');
    await pass();
    expect(await wakes()).toHaveLength(before + 2);
    expect((await toldOf(threadId))?.answer).toContain('The build passed');
    // Nobody wrote after the first report: the same message says how it ended.
    expect((await resultsOf(threadId)).map((m) => m.text)).toEqual(['The build passed.']);
    for (const w of await wakes()) await done(w.id);
    await quietPass();
    expect(thread.settled).toBe(false);
  });

  it('tries a settle T3 Code refused again later', async () => {
    const step = await turn({ trigger: 'automation' });
    const res = await step.call('t3_thread_launch', { projectId: 'mcp:project-1', title: 'Rename the page' });
    const threadId = JSON.parse(res.content).threadId as string;
    t3.finish(threadId, 'Renamed.');
    await step.end();
    await pass();
    t3.knobs.failSettles = 1;
    await quietPass();
    expect(t3.threads.get(threadId)?.settled).toBe(false);
    expect(progressOf((await watchOf(threadId))?.progress).settle).not.toBeNull();
    await quietPass();
    expect(t3.threads.get(threadId)?.settled).toBe(true);
    expect(progressOf((await watchOf(threadId))?.progress).settle).toBeNull();
  });
});

describe('the job’s result in the thread', () => {
  const REPORT =
    'The login works again: the session cookie lasted too short.\n\n## Left for you\n1. **Keep the old page?** It is unused.\n   - Choices: Keep it | Remove it';
  let threadId = '';
  let resultId = '';

  it('posts T3 Code’s report in the thread it was handed over from, and tells the agent so', async () => {
    const before = (await wakes()).length;
    threadId = await launch('Fix the login');
    // The thread was told how to write its report.
    const brief = String(t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1)?.args.message);
    expect(brief).toContain(JOB_REPORT_MARK);
    expect(brief).toContain('## Before and after');
    t3.finish(threadId, REPORT);
    await pass();
    const [result, more] = await resultsOf(threadId);
    expect(more).toBeUndefined();
    expect(result).toMatchObject({
      text: REPORT,
      conversationId: IDS.dmDusty,
      threadRootId: ROOT,
      authorId: IDS.dusty,
      editedAt: null,
    });
    expect(result?.jobResult).toMatchObject({
      handoffId: threadId,
      outcome: 'completed',
      cut: false,
      sends: [],
    });
    resultId = result?.id as string;
    expect(await wakes()).toHaveLength(before + 1);
    expect(await toldOf(threadId)).toMatchObject({ event: 'finished', reported: true });
    expect(await watchOf(threadId)).toMatchObject({ resultMessageId: resultId, state: 'idle' });
    expect((await handoffsOf(threadId))?.resultMessageId).toBe(resultId);
    // The agent tells the person what came of it: the report itself, folded in the apps, notifies nobody.
    await t.services.background.settle();
    expect(await db().select().from(notifications).where(eq(notifications.messageId, resultId))).toEqual([]);
    for (const w of await wakes()) await done(w.id);
  });

  it('takes the thread’s before and after pictures at its own link, and shows them with the next result', async () => {
    setPictureWays(t.services, () => [{ way: 'lan', web: 'http://box.example' }]);
    const uploads = jobPictureUploads(t.services);
    const server = createServer((req, res) => {
      if (!uploads(req, res, (req.url ?? '').split('?')[0] ?? '')) res.writeHead(405).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const id = await launch('Tidy the map page');
      const brief = String(t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1)?.args.message);
      const path = /http:\/\/box\.example(\/job-pictures\/[^?]+)\?/.exec(brief)?.[1] as string;
      expect(path).toBeTruthy();
      const send = (name: string, when: string, body: Uint8Array = PNG, link = path) =>
        fetch(`${origin}${link}?name=${encodeURIComponent(name)}&when=${when}`, {
          method: 'POST',
          body,
        }).then((r) => r.status);
      await pass();
      expect(await send('Map', 'before')).toBe(200);
      expect(await send('Map', 'after')).toBe(200);
      // Only a before: it waits for its after.
      expect(await send('Alerts', 'before')).toBe(200);
      expect(await send('Map', 'after', new TextEncoder().encode('no picture'))).toBe(415);
      expect(await send('Map', 'later')).toBe(400);
      expect(await send('Map', 'after', PNG, `${path.slice(0, -4)}AAAA`)).toBe(404);
      const page = await fetch(`${origin}${path}?name=Map&when=after`, {
        method: 'POST',
        body: PNG,
        headers: { origin: 'https://example.com' },
      });
      expect(page.status).toBe(403);

      t3.finish(id, 'The map page is tidy.');
      await pass();
      const [result] = await resultsOf(id);
      const [shown, more] = result?.jobResult?.pictures ?? [];
      expect(more).toBeUndefined();
      expect(shown).toMatchObject({ name: 'Map', beforeId: expect.any(String), afterId: expect.any(String) });
      expect(result?.attachmentIds).toEqual([shown?.beforeId, shown?.afterId]);
      const files = await db()
        .select()
        .from(attachments)
        .where(eq(attachments.messageId, result?.id as string));
      expect(files).toHaveLength(2);
      const [left] = await db().select().from(t3Launches).where(eq(t3Launches.threadId, id));
      expect(left?.pictures).toMatchObject([{ name: 'Alerts', afterId: null }]);
      for (const w of await wakes()) await done(w.id);
    } finally {
      setPictureWays(t.services, () => []);
      await new Promise((r) => server.close(r));
    }
  });

  it('sends the person’s answers to the thread together, and the next end updates the same message', async () => {
    // The follow-up starts its own job even though it uses the completed job's thread.
    await db()
      .update(t3Watches)
      .set({ merge: { state: 'wanted' }, reviews: { required: ['reviewer'] } })
      .where(eq(t3Watches.threadId, threadId));
    const { cookie } = await sessionFor(t.services, IDS.mara);
    const ep = api.messages.jobAnswers;
    const answer = () =>
      t.api.inject({
        method: ep.method,
        url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', messageId: resultId })}`,
        headers: { cookie },
        payload: {
          answers: [
            { point: 2, title: 'Rename the cookie?', choice: null, words: 'Call it session.' },
            { point: 1, title: 'Keep the old page?', choice: 'Remove it', words: null },
          ],
        },
      });
    const res = await answer();
    expect(res.statusCode).toBe(200);
    expect(res.json().message.jobResult.sends).toEqual([
      expect.objectContaining({ doneAt: null, outcome: null }),
    ]);
    const sent = String(t3.calls.filter((c) => c.name === 't3_thread_send').at(-1)?.args.message);
    expect(sent).toContain('1. Keep the old page?: Remove it');
    expect(sent).toContain('2. Rename the cookie?: Call it session.');
    expect(await watchOf(threadId)).toMatchObject({
      state: 'watching',
      wakes: true,
      resultMessageId: resultId,
      merge: null,
      reviews: null,
    });
    // One sending at a time.
    expect((await answer()).statusCode).toBe(409);

    await pass();
    t3.finish(threadId, 'Done: the old page is gone and the cookie is called session.');
    await pass();
    const results = await resultsOf(threadId);
    expect(results.map((m) => m.id)).toEqual([resultId]);
    expect(results[0]).toMatchObject({
      text: 'Done: the old page is gone and the cookie is called session.',
      editedAt: null,
    });
    expect(results[0]?.jobResult?.sends).toEqual([
      expect.objectContaining({ outcome: 'completed', doneAt: expect.any(String) }),
    ]);
    expect(await toldOf(threadId)).toMatchObject({ event: 'finished', reported: true });
    // The agent is woken to tell Mara; the updated report itself notifies nobody.
    await t.services.background.settle();
    expect(
      await db()
        .select()
        .from(notifications)
        .where(and(eq(notifications.messageId, resultId), like(notifications.dedupKey, 'job-result:%'))),
    ).toEqual([]);
    for (const w of await wakes()) await done(w.id);
  });

  it('posts a new message for the next end once someone wrote in the thread after it', async () => {
    await db().insert(messages).values({
      id: 'msg_after_result_1',
      burrowId: t.burrowId,
      conversationId: IDS.dmDusty,
      authorId: IDS.mara,
      createdAt: t.services.clock(),
      text: 'Thanks. Now the logout too.',
      threadRootId: ROOT,
    });
    const a = await turn();
    await a.call('t3_thread_send', { threadId, message: 'Fix the logout too.' });
    await a.end();
    await pass();
    t3.finish(threadId, 'The logout works too.');
    await pass();
    const results = await resultsOf(threadId);
    expect(results.map((m) => m.text)).toEqual([
      'Done: the old page is gone and the cookie is called session.',
      'The logout works too.',
    ]);
    expect((await watchOf(threadId))?.resultMessageId).toBe(results[1]?.id);
    for (const w of await wakes()) await done(w.id);
  });

  it('keeps the report when someone asks the thread for more in T3 Code itself', async () => {
    const job = await launch('Tidy the code');
    t3.finish(job, REPORT);
    await pass();
    const [report] = await resultsOf(job);
    for (const w of await wakes()) await done(w.id);

    // The person answers in T3 Code on their phone, and that run is stopped: its last words are no report.
    t3.message(job, '1. Remove the old page.');
    await quietPass();
    expect((await watchOf(job))?.state).toBe('watching');
    t3.finish(job, 'Now removing the old page.', 'interrupted');
    await pass();
    let results = await resultsOf(job);
    expect(results.map((m) => m.text)).toEqual([REPORT, NO_REPORT_WORDS.stopped]);
    expect(results[0]?.id).toBe(report?.id);
    expect(results[0]?.jobResult).toMatchObject({ outcome: 'completed' });
    expect(results[1]?.jobResult).toMatchObject({ outcome: 'stopped' });
    // The agent is told what the person wrote there, so it doesn't overrule them.
    expect(await toldOf(job)).toMatchObject({ personSaid: ['1. Remove the old page.'] });
    for (const w of await wakes()) await done(w.id);

    // The agent asks it to finish: that run's report is a message of its own too.
    const a = await turn();
    await a.call('t3_thread_send', { threadId: job, message: 'Finish removing the old page.' });
    await a.end();
    await pass();
    t3.finish(job, 'The old page is gone.');
    await pass();
    results = await resultsOf(job);
    expect(results.map((m) => m.text)).toEqual([REPORT, NO_REPORT_WORDS.stopped, 'The old page is gone.']);
    expect((await watchOf(job))?.resultMessageId).toBe(results[2]?.id);
    // Told once: the agent's own message isn't the person's.
    expect(await toldOf(job)).toMatchObject({ personSaid: [] });
    for (const w of await wakes()) await done(w.id);
  });

  it('keeps the report when the run that carries out the person’s answers is stopped', async () => {
    const job = await launch('Clean up the settings');
    t3.finish(job, REPORT);
    await pass();
    const [report] = await resultsOf(job);
    for (const w of await wakes()) await done(w.id);
    const { cookie } = await sessionFor(t.services, IDS.mara);
    const ep = api.messages.jobAnswers;
    const res = await t.api.inject({
      method: ep.method,
      url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', messageId: report?.id as string })}`,
      headers: { cookie },
      payload: { answers: [{ point: 1, title: 'Keep the old page?', choice: 'Remove it', words: null }] },
    });
    expect(res.statusCode).toBe(200);
    await pass();
    t3.finish(job, 'Removing the old page now.', 'interrupted');
    await pass();
    const results = await resultsOf(job);
    expect(results.map((m) => m.id)).toEqual([report?.id]);
    expect(results[0]?.text).toBe(REPORT);
    expect(results[0]?.jobResult).toMatchObject({ outcome: 'completed' });
    expect(results[0]?.jobResult?.sends).toEqual([
      expect.objectContaining({ outcome: 'stopped', doneAt: expect.any(String) }),
    ]);
    for (const w of await wakes()) await done(w.id);
  });

  it('takes the person’s own message to the job', async () => {
    const { cookie } = await sessionFor(t.services, IDS.mara);
    const ep = api.conversations.handoffSend;
    const res = await t.api.inject({
      method: ep.method,
      url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', conversationId: IDS.dmDusty })}`,
      headers: { cookie },
      payload: { handoffId: threadId, text: 'Also tidy the logout page.', mode: 'steer' },
    });
    expect(res.statusCode).toBe(200);
    expect(t3.calls.filter((c) => c.name === 't3_thread_send').at(-1)?.args.message).toBe(
      'Also tidy the logout page.',
    );
    expect((await watchOf(threadId))?.state).toBe('watching');
    t3.finish(threadId, 'The logout page is tidy.');
    await pass();
    for (const w of await wakes()) await done(w.id);
  });

  it('says a failed job ran into a problem when it wrote no report', async () => {
    const failed = await launch('Upgrade the database');
    t3.finish(failed, null, 'failed');
    await pass();
    const [result] = await resultsOf(failed);
    expect(result?.text).toContain('ran into a problem');
    expect(result?.jobResult).toMatchObject({ outcome: 'failed' });
    expect(await toldOf(failed)).toMatchObject({ reported: true });
    for (const w of await wakes()) await done(w.id);
  });
});

describe('a thread at work is read the moment it ends', () => {
  it('holds a wait open at T3 Code and wakes the agent without waiting for the next pass, unless it answers at once', async () => {
    const before = (await wakes()).length;
    const threadId = await launch('Rename the helper');
    t3.knobs.holdsWaits = true;
    // Short holds: releasing the watcher waits for the holds of the other threads still at work to time out.
    const watcher = new T3Watcher(t.services, { holdMs: 600 }).holdWaits();
    try {
      // The pass reads it at work, then a wait for its end stays open at T3 Code.
      await watcher.pass();
      expect(await wakes()).toHaveLength(before);
      const holds = () =>
        t3.calls.filter(
          (c) => c.name === 't3_thread_wait' && c.args.threadId === threadId && c.args.timeoutMs === 600,
        );
      await vi.waitFor(() => expect(holds()).toHaveLength(1));
      expect(holds()[0]?.args.untilDelegatedWorkSettled).toBe(true);
      t3.finish(threadId, 'Renamed in four files.');
      // No pass in between: the wait came back, and the thread was read at once.
      await vi.waitFor(async () => expect(await wakes()).toHaveLength(before + 1), { timeout: 4000 });
      expect((await watchOf(threadId))?.state).toBe('idle');
    } finally {
      t3.knobs.holdsWaits = false;
      await watcher.releaseWaits();
    }
    for (const w of await wakes()) if (w.state === 'queued') await done(w.id);

    // A T3 Code that can't hold the call answers the wait at once: asked once, not in a loop, and left to the passes.
    const quick = await launch('Tidy the imports');
    const once = new T3Watcher(t.services, { holdMs: 1500 }).holdWaits();
    await once.pass();
    await once.releaseWaits();
    const asked = t3.calls.filter(
      (c) => c.name === 't3_thread_wait' && c.args.threadId === quick && c.args.timeoutMs === 1500,
    );
    expect(asked).toHaveLength(1);
    t3.finish(quick, 'Done.');
    await pass();
    for (const w of await wakes()) if (w.state === 'queued') await done(w.id);
  });
});

describe('turns that wait for their thread themselves', () => {
  it('an automation’s step wakes nobody, and its completed threads are settled', async () => {
    // Cut short or not: Whombat reports the step's own end.
    for (const end of ['done', 'cancelled'] as const) {
      const before = (await wakes()).length;
      const step = await turn({ trigger: 'automation' });
      const res = await step.call('t3_thread_launch', { projectId: 'mcp:project-1', title: 'A step' });
      const threadId = JSON.parse(res.content).threadId as string;
      expect(await watchOf(threadId)).toMatchObject({ state: 'watching', wakes: false });
      // What it asks is the step's to answer, or waits in T3 Code.
      t3.ask(threadId, `request-${threadId}`, 'Which branch?', ['main', 'dev']);
      await pass();
      t3.finish(threadId, 'Tested and fixed.');
      // Not while the step is at work; once it is over the completed thread is settled.
      await pass();
      expect(t3.threads.get(threadId)?.settled).toBe(false);
      await step.end(end);
      await pass();
      expect(await wakes()).toHaveLength(before);
      expect((await watchOf(threadId))?.state).toBe('idle');
      await quietPass();
      expect(t3.threads.get(threadId)?.settled).toBe(true);
    }
  });

  it('the job keeps moving, every step counted, while the step waits for it; it is told nothing', async () => {
    const before = (await wakes()).length;
    const step = await turn({ trigger: 'automation' });
    const res = await step.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Fix the upload',
      message: 'Fix it.',
      workspaceStrategy: { type: 'worktree', baseRef: 'main', branch: 'tracker/fix-22' },
    });
    const threadId = JSON.parse(res.content).threadId as string;
    t3.step(threadId, { type: 'command_execution', text: '$ rg upload apps' });
    await pass();
    expect(await handoffsOf(threadId)).toMatchObject({ state: 'working', stage: 'reading' });
    // More happens between two reads than its latest few items: a test written from the shell, a long think, the
    // tests. Each counts.
    t3.step(threadId, {
      type: 'command_execution',
      text: "$ cat > apps/web/src/upload.test.ts <<'EOF'\nit('uploads', () => {});",
    });
    for (let n = 0; n < 6; n++) t3.step(threadId, { type: 'reasoning', text: 'Thinking' });
    t3.step(threadId, { type: 'command_execution', text: '$ pnpm --filter web test' });
    await pass();
    const job = await handoffsOf(threadId);
    expect(job?.stage).toBe('tests');
    expect(job?.stages.map((s: Json) => s.stage)).toEqual(['reading', 'editing', 'tests']);
    expect(job?.steps.map((s: Json) => s.text)).toContain('Changing upload.test.ts');
    expect(progressOf((await watchOf(threadId))?.progress).branch).toBe('tracker/fix-22');

    // Its end shows at once; the step waiting for it is told nothing and the thread isn't settled under it.
    t3.finish(threadId, 'Fixed and tested.');
    await pass();
    expect(await handoffsOf(threadId)).toMatchObject({ state: 'ended', outcome: 'completed' });
    expect(t3.threads.get(threadId)?.settled).toBe(false);
    expect((await watchOf(threadId))?.state).toBe('watching');
    await step.end();
    await pass();
    expect(await wakes()).toHaveLength(before);
    expect((await watchOf(threadId))?.state).toBe('idle');
    await quietPass();
    expect(t3.threads.get(threadId)?.settled).toBe(true);
  });

  it('a failed thread of a step stays in T3 Code’s list', async () => {
    const before = (await wakes()).length;
    const step = await turn({ trigger: 'automation' });
    const res = await step.call('t3_thread_launch', { projectId: 'mcp:project-1', title: 'A failing step' });
    const threadId = JSON.parse(res.content).threadId as string;
    t3.finish(threadId, 'The tests failed.', 'failed');
    await step.end();
    await pass();
    expect(await wakes()).toHaveLength(before);
    expect((await watchOf(threadId))?.state).toBe('idle');
    await quietPass();
    expect(t3.threads.get(threadId)?.settled).toBe(false);
  });
});

describe('the thread shows what T3 Code does with the work (T3-24, T3-25)', () => {
  it('shows it at work at once, then its steps, a permission it waits for and its end, each as a frame', async () => {
    const frames: Json[] = [];
    const off = t.services.bus.onFrame((f) => {
      if (f.event.type === 'conversation.handoffs' && f.topic === `conv:${IDS.dmDusty}`) frames.push(f.event);
    });
    const sent = (threadId: string) =>
      (frames.at(-1)?.handoffs as Json[] | undefined)?.find((h) => h.id === threadId);
    try {
      const threadId = await launch('Show the work');
      // Before the watcher read it: at work, from the thread it was handed over in.
      expect(await handoffsOf(threadId)).toMatchObject({
        to: 't3code',
        state: 'working',
        rootId: ROOT,
        agentId: IDS.dusty,
        title: 'Dusty - Show the work',
      });
      expect(sent(threadId)?.state).toBe('working');

      t3.step(threadId, { type: 'command_execution', text: '$ pnpm --filter web test\nrunning' });
      await pass();
      const working = await handoffsOf(threadId);
      expect(working).toMatchObject({ state: 'working', program: 'Codex · gpt-5.5' });
      expect(working?.steps.at(-1)).toMatchObject({ text: 'Running the tests', done: false });
      expect(working?.url).toContain(encodeURIComponent(threadId));
      expect(sent(threadId)?.steps).toEqual(working?.steps);

      t3.askPermission(threadId, 'hello.txt');
      await pass();
      expect(await handoffsOf(threadId)).toMatchObject({ state: 'needs_ok', asks: 'hello.txt' });
      // Dusty was woken to say so; its turn is over.
      for (const w of await wakes()) await done(w.id);

      t3.finish(threadId, 'Done.');
      await pass();
      expect(await handoffsOf(threadId)).toMatchObject({ state: 'ended', outcome: 'completed' });
      expect(sent(threadId)).toMatchObject({ state: 'ended', outcome: 'completed' });
      for (const w of await wakes()) await done(w.id);
    } finally {
      off();
    }
  });
});

describe('a follow-up goes to the thread that did the work', () => {
  it('starts a settled thread again, and each run’s whole answer is its result message', async () => {
    const threadId = await launch('Look at the export');
    const looked = 'The export drops its last row.\n\n**Where**\n\n- `export.ts` stops one row early.';
    t3.finish(threadId, looked);
    await pass();
    for (const w of await wakes()) await done(w.id);
    expect(await settleAs(threadId)).toMatchObject({ status: 'ok', isError: false });
    // Told and settled, with its whole answer to read in the thread, not only its first sentence.
    expect(t3.threads.get(threadId)?.settled).toBe(true);
    expect((await resultsOf(threadId)).at(-1)?.text).toBe(looked);
    // The list of jobs leaves out what the result message says: twenty answers made it too large to send.
    const first = await handoffsOf(threadId);
    expect(first).toMatchObject({ state: 'ended', answer: null, receipt: null, plan: [] });
    expect(first?.resultMessageId).toBe((await resultsOf(threadId)).at(-1)?.id);

    // “Now fix it”: the same thread, which T3 Code makes active again by itself.
    const a = await turn();
    const sent = await a.call('t3_thread_send', { threadId, message: 'Now fix it: you may change things.' });
    expect(sent).toMatchObject({ status: 'ok', isError: false });
    await a.end();
    expect(t3.threads.get(threadId)?.settled).toBe(false);
    expect((await watchOf(threadId))?.state).toBe('watching');
    // While the new run works the last run's answer isn't shown as this one's.
    await pass();
    expect(await handoffsOf(threadId)).toMatchObject({ state: 'working', answer: null });

    t3.finish(threadId, 'Fixed: the export keeps its last row.\n\nA test covers it.');
    await pass();
    expect((await handoffsOf(threadId))?.state).toBe('ended');
    const second = (await resultsOf(threadId)).at(-1)?.text;
    expect(second).toContain('A test covers it.');
    expect(second).not.toContain('stops one row early');
    for (const w of await wakes()) await done(w.id);
  });
});

describe('the person’s own words reach T3 Code', () => {
  /** What Mara wrote in the thread (the seeded message the turn answers). */
  const ASKED = 'what did we decide about invoice numbering last year?';
  const sentTo = (name: string) => t3.calls.filter((c) => c.name === name).map((c) => String(c.args.message));

  it('adds what she wrote to the brief of a turn her message started, once per thread', async () => {
    const a = await turn({ messageId: ROOT });
    const res = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Invoice numbering',
      message: 'Look up how invoices are numbered in the billing code.',
    });
    const threadId = JSON.parse(res.content).threadId as string;
    const brief = sentTo('t3_thread_launch').at(-1) as string;
    expect(brief.startsWith('Look up how invoices are numbered in the billing code.')).toBe(true);
    expect(brief).toContain(PERSON_WORDS_MARK);
    expect(brief).toContain(ASKED);
    // Her words come before how to work, and a second message of the same turn doesn't repeat them.
    expect(brief.indexOf(ASKED)).toBeLessThan(brief.indexOf('You may start subagents.'));
    await a.call('t3_thread_send', { threadId, message: 'Also check the credit notes.' });
    expect(sentTo('t3_thread_send').at(-1)).toBe('Also check the credit notes.');
    await a.end();
    // A later turn of hers that continues the thread carries what she wrote then.
    const b = await turn({ messageId: ROOT });
    await b.call('t3_thread_send', { threadId, message: 'Now fix it.' });
    expect(sentTo('t3_thread_send').at(-1)).toContain(ASKED);
    await b.end();
    for (const w of await wakes()) await done(w.id);
  });

  it('tells a later turn in the thread which T3 Code threads it handed work to, newest first', async () => {
    const [row] = await db()
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.agentId, IDS.dusty), eq(dispatches.messageId, ROOT)))
      .limit(1);
    if (!row) throw new Error('no turn of hers');
    const context = await buildDispatchContext(t.services, { ...row, state: 'running' });
    const listed = context.t3Handoffs ?? [];
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.length).toBeLessThanOrEqual(T3_HANDOFFS_MAX);
    // The thread she last had continued comes first, by its id, on the connection's handle.
    expect(listed[0]).toMatchObject({ connection: 't3', title: 'Dusty - Invoice numbering' });
    expect(t3.threads.has(listed[0]?.threadId as string)).toBe(true);
    // Her own message started the turn: its brief gets her words, and the turn is told so.
    expect(context.t3PersonWords).toBe(true);
    // Another thread of the chat has none of them.
    const elsewhere = await buildDispatchContext(t.services, {
      ...row,
      state: 'running',
      threadRootId: 'msg_dm-dusty-1402',
    });
    expect(elsewhere.t3Handoffs ?? null).toBeNull();
  });

  it('adds nothing in a turn no message of hers started', async () => {
    const step = await turn({ trigger: 'automation', messageId: ROOT });
    await step.call('t3_thread_launch', { projectId: 'mcp:project-1', title: 'A step', message: 'Do it.' });
    const wake = await turn();
    await wake.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'No message',
      message: 'Do it.',
    });
    for (const brief of sentTo('t3_thread_launch').slice(-2)) expect(brief).not.toContain(PERSON_WORDS_MARK);
    await step.end();
    await wake.end();
  });
});

describe('the repository a thread works in', () => {
  it('is its project’s: at once for a thread the agent starts, and looked up later for one without it', async () => {
    t3.knobs.projects = [
      { id: 'mcp:project-1', title: 'Demo site', workspaceRoot: '/srv/demo' },
      {
        id: 'mcp:project-shop',
        title: 'Shop',
        workspaceRoot: '/srv/shop',
        repositoryIdentity: { displayName: 'acme/shop' },
      },
    ];
    const a = await turn();
    const res = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-shop',
      title: 'Find what’s broken',
      message: 'Do it.',
    });
    await a.end();
    const threadId = JSON.parse(res.content).threadId as string;
    expect((await watchOf(threadId))?.repo).toBe('acme/shop');

    // A hand-over from before repositories were kept: it is looked up from the thread's project.
    await db().update(t3Watches).set({ repo: null }).where(eq(t3Watches.threadId, threadId));
    await fillWatchRepos(t.services);
    expect((await watchOf(threadId))?.repo).toBe('acme/shop');

    // A project without a repository is marked as having none, so it isn't asked again.
    const plain = await launch('No repository here');
    expect((await watchOf(plain))?.repo).toBe('');
  });
});

describe('finish lines and their brief', () => {
  it('strips finishLine before T3 Code sees it, refuses bad values, records and updates it on the watch', async () => {
    const before = t3.calls.length;
    const a = await turn({ trigger: 'dm' });
    const bad = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Bad line',
      message: 'Do it.',
      finishLine: 'production',
    });
    expect(bad).toMatchObject({ status: 'failed', reason: 'invalid_arguments' });
    expect(t3.calls.length).toBe(before);

    const started = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Add finish line',
      message: 'Build the thing.',
      finishLine: 'pr',
    });
    expect(started).toMatchObject({ status: 'ok', isError: false });
    const threadId = JSON.parse(started.content).threadId as string;
    const launchCall = t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1);
    expect('finishLine' in (launchCall?.args ?? {})).toBe(false);
    expect(String(launchCall?.args.message)).toContain(FINISH_BRIEF_MARK);
    expect(String(launchCall?.args.message)).toContain(PLAN_WAIT_MARKER);
    expect((await watchOf(threadId))?.finishLine).toBe('pr');

    // A send without finishLine keeps the watch's line and doesn't repeat the brief.
    await a.call('t3_thread_send', { threadId, message: 'Also add a test.' });
    const firstSend = t3.calls.filter((c) => c.name === 't3_thread_send').at(-1);
    expect(String(firstSend?.args.message)).not.toContain(FINISH_BRIEF_MARK);
    expect((await watchOf(threadId))?.finishLine).toBe('pr');

    // A send with the same finishLine keeps it and doesn't repeat the brief.
    await a.call('t3_thread_send', { threadId, message: 'Keep going.', finishLine: 'pr' });
    const sameSend = t3.calls.filter((c) => c.name === 't3_thread_send').at(-1);
    expect('finishLine' in (sameSend?.args ?? {})).toBe(false);
    expect(String(sameSend?.args.message)).not.toContain(FINISH_BRIEF_MARK);

    // A send with a new finishLine updates the watch and gives the updated line without repeating the full brief.
    await a.call('t3_thread_send', { threadId, message: 'Land it now.', finishLine: 'landed' });
    const changeSend = t3.calls.filter((c) => c.name === 't3_thread_send').at(-1);
    expect('finishLine' in (changeSend?.args ?? {})).toBe(false);
    expect(String(changeSend?.args.message)).toContain('land --no-ship');
    expect(String(changeSend?.args.message)).not.toContain(FINISH_BRIEF_MARK);
    expect((await watchOf(threadId))?.finishLine).toBe('landed');

    // A thread started without finishLine (a look) gets none until a send carries one, then gets the full brief once.
    const looked = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Look first',
      message: 'Check how auth works.',
    });
    const lookId = JSON.parse(looked.content).threadId as string;
    expect((await watchOf(lookId))?.finishLine).toBeNull();
    await a.call('t3_thread_send', { threadId: lookId, message: 'Now fix it.', finishLine: 'beta' });
    const upgraded = t3.calls.filter((c) => c.name === 't3_thread_send').at(-1);
    expect('finishLine' in (upgraded?.args ?? {})).toBe(false);
    expect(String(upgraded?.args.message)).toContain(FINISH_BRIEF_MARK);
    expect(String(upgraded?.args.message)).toContain('Beta');
    expect((await watchOf(lookId))?.finishLine).toBe('beta');
    await a.end();

    // An automation turn gets the scheduled-run rule instead of big-job stop and council.
    const auto = await turn({ trigger: 'automation' });
    await auto.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Nightly fix',
      message: 'Fix nightly failure.',
      finishLine: 'landed',
    });
    const autoCall = t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1);
    expect('finishLine' in (autoCall?.args ?? {})).toBe(false);
    expect(String(autoCall?.args.message)).toContain('scheduled run');
    expect(String(autoCall?.args.message)).not.toContain(PLAN_WAIT_MARKER);
    await auto.end();
  });
});

describe('the plan stop and its go-ahead guard', () => {
  it('sets goAheadSince, wakes with plan true, strips the marker, blocks non-person sends and settles, and clears on go-ahead', async () => {
    const beforeWakes = (await wakes()).length;
    const a = await turn({ trigger: 'dm' });
    const started = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Big contract change',
      message: 'Redesign the protocol.',
      finishLine: 'beta',
    });
    await a.end();
    const threadId = JSON.parse(started.content).threadId as string;

    t3.finish(threadId, `Plan:\n1. Add the new field.\n2. Update the server.\n\n${PLAN_WAIT_MARKER}`);
    await pass();

    // Watch records goAheadSince, stays watching, doesn't settle, and wakes with plan: true.
    const waiting = await watchOf(threadId);
    expect(waiting?.goAheadSince).not.toBeNull();
    expect(waiting?.state).toBe('watching');
    expect(await wakes()).toHaveLength(beforeWakes + 1);
    const wake = await toldOf(threadId);
    expect(wake).toMatchObject({ event: 'finished', plan: true });
    expect(wake?.answer).toContain('Add the new field.');
    expect(wake?.answer).not.toContain(PLAN_WAIT_MARKER);
    const [resultMsg] = await resultsOf(threadId);
    expect(resultMsg?.text).toContain('Add the new field.');
    expect(resultMsg?.text).not.toContain(PLAN_WAIT_MARKER);

    // Replying in the waiting-plan wake defaults asks to true even without a trailing question mark, and respects false.
    const wakeDispatchId = waiting?.dispatchId;
    if (!wakeDispatchId) throw new Error('expected waiting plan wake dispatch');
    await db().update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, wakeDispatchId));
    const wakeToken = await tokenForDispatch(t.services, wakeDispatchId);
    const wakeMcp = await mcpClient(t.baseUrl, wakeToken.token);
    try {
      const asked = await wakeMcp.client.callTool({
        name: 'reply_in_thread',
        arguments: {
          messageId: ROOT,
          text: 'The plan adds the field and updates the server.\nREPLIES: Implement everything, use your suggestions | Cancel',
        },
      });
      expect(asked.structuredContent).toMatchObject({
        status: 'ok',
        asks: true,
        suggestions: ['Implement everything, use your suggestions', 'Cancel'],
      });
      const explicitNo = await wakeMcp.client.callTool({
        name: 'reply_in_thread',
        arguments: { messageId: ROOT, text: 'Noted.', asks: false },
      });
      expect(explicitNo.structuredContent).toMatchObject({ status: 'ok', asks: false });
    } finally {
      await wakeMcp.close();
    }
    for (const w of await wakes()) await done(w.id);

    // Another pass and a quiet pass keep the plan waiting, never re-wake and never settle; the watch goes quiet.
    await pass();
    await quietPass();
    expect(await wakes()).toHaveLength(beforeWakes + 1);
    expect((await watchOf(threadId))?.state).toBe('idle');
    expect((await watchOf(threadId))?.goAheadSince).not.toBeNull();
    expect(t3.threads.get(threadId)?.settled).toBe(false);

    // Settling is refused while the plan waits.
    expect(await settleAs(threadId)).toMatchObject({ status: 'blocked' });
    expect(t3.threads.get(threadId)?.settled).toBe(false);

    // Non-person turns (wake, automation) cannot send the thread on or answer pending requests, but may read.
    const sendsBefore = t3.calls.filter((c) => c.name === 't3_thread_send').length;
    for (const trigger of ['t3_thread', 'automation'] as const) {
      const nonPerson = await turn({ trigger });
      const sendBlocked = await nonPerson.call('t3_thread_send', { threadId, message: 'Go ahead.' });
      expect(sendBlocked).toMatchObject({ status: 'blocked', message: GO_AHEAD_REFUSAL });
      const respondBlocked = await nonPerson.call('t3_pending_request', {
        action: 'respond',
        threadId,
        requestId: 'r1',
        answers: { q1: 'Yes' },
      });
      expect(respondBlocked).toMatchObject({ status: 'blocked', message: GO_AHEAD_REFUSAL });
      const readOk = await nonPerson.call('t3_thread_read', { threadId });
      expect(readOk).toMatchObject({ status: 'ok', isError: false });
      const listOk = await nonPerson.call('t3_pending_request', { action: 'list', threadId });
      expect(listOk).toMatchObject({ status: 'ok', isError: false });
      await nonPerson.end();
    }
    expect(t3.calls.filter((c) => c.name === 't3_thread_send')).toHaveLength(sendsBefore);

    // The person's own turn may send it on; arming clears goAheadSince.
    const personTurn = await turn({ trigger: 'dm' });
    const sent = await personTurn.call('t3_thread_send', { threadId, message: 'Go ahead with the plan.' });
    expect(sent).toMatchObject({ status: 'ok', isError: false });
    await personTurn.end();
    expect((await watchOf(threadId))?.goAheadSince).toBeNull();
    expect((await watchOf(threadId))?.finishLine).toBe('beta');

    // Once the build run finishes without the marker, wake has plan: false and the thread can be settled.
    t3.finish(threadId, 'Built and landed.');
    await pass();
    expect(await toldOf(threadId)).toMatchObject({ event: 'finished', plan: false });
    expect((await watchOf(threadId))?.state).toBe('idle');
    for (const w of await wakes()) await done(w.id);
    expect(await settleAs(threadId)).toMatchObject({ status: 'ok', isError: false });
    expect(t3.threads.get(threadId)?.settled).toBe(true);
  });

  it('holds a plan the launching turn read itself, and that turn can’t send it on', async () => {
    const a = await turn({ trigger: 'dm' });
    const started = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Another big change',
      message: 'Redesign the keys.',
      finishLine: 'beta',
    });
    const threadId = JSON.parse(started.content).threadId as string;
    t3.finish(threadId, `Plan:\n1. Rotate the keys.\n\n${PLAN_WAIT_MARKER}`);
    await a.call('t3_thread_wait', { threadId, timeoutMs: 1000 });
    expect((await watchOf(threadId))?.goAheadSince).not.toBeNull();
    expect(await a.call('t3_thread_send', { threadId, message: 'Go ahead.' })).toMatchObject({
      status: 'blocked',
      message: GO_AHEAD_REFUSAL,
    });
    await a.end();
  });
});

describe('live job controls (queue, model switch, activity, restart, stop)', () => {
  async function jobClient() {
    const { cookie } = await sessionFor(t.services, IDS.mara);
    return async <B>(
      ep: { method: string; base: string; path: string },
      payload?: B,
      extraParams: Record<string, string> = {},
    ) =>
      t.api.inject({
        method: ep.method as 'GET' | 'POST',
        url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', conversationId: IDS.dmDusty, ...extraParams })}`,
        headers: { cookie },
        ...(payload !== undefined ? { payload } : {}),
      });
  }

  it('reads and edits the whole queued instruction and refuses stale or incomplete drafts', async () => {
    const handoffId = await launch('Edit a long instruction');
    const thread = t3.threads.get(handoffId);
    if (!thread) throw new Error('expected a thread');
    const call = await jobClient();
    const queuedRunId = 'queued:1';
    const original = `  Check the plan.\n${'    Keep this line.\n'.repeat(220)}\nLast instruction.  `;
    const item = { queuedRunId, text: original, createdAt: new Date().toISOString() };
    thread.queued = [item];
    await pass();
    const activity = await call(api.conversations.handoffActivity, undefined, { handoffId });
    const preview = activity.json().queued[0].text;
    expect(preview).toHaveLength(500);
    const ids = { handoffId, queuedRunId };
    const read = () => call(api.conversations.handoffQueueItem, undefined, ids);
    const edit = (text: string, revision?: string) =>
      call(api.conversations.handoffQueue, { ...ids, action: 'edit', text, revision });
    const full = await read();
    expect(full.statusCode).toBe(200);
    expect(full.json().text).toBe(original);
    const revision = full.json().revision;
    expect((await edit(preview.replace('Check', 'Update'))).statusCode).toBe(409);
    const changed = original.replace('Check', 'Update');
    expect((await edit(changed, revision)).statusCode).toBe(200);
    expect(thread.queued[0]?.text).toBe(changed);
    expect((await edit(original, revision)).statusCode).toBe(409);
    expect(thread.queued[0]?.text).toBe(changed);

    const latest = (await read()).json().revision;
    thread.queued = [{ ...item, text: 'z'.repeat(16_001) }];
    expect((await read()).statusCode).toBe(409);
    expect((await edit('A replacement', latest)).statusCode).toBe(409);
    expect(t3.calls.filter((c) => c.args.threadId === handoffId && c.args.action === 'edit')).toHaveLength(1);
    t3.finish(handoffId, 'Done');
    const promote = await call(api.conversations.handoffQueue, { ...ids, action: 'promote' });
    expect(promote.statusCode).toBe(409);
    expect(t3.calls.some((c) => c.args.threadId === handoffId && c.args.action === 'promote_to_steer')).toBe(
      false,
    );
  });

  it('queues, edits, promotes and cancels follow-ups, switches model, reads activity and stops a running job', async () => {
    const threadId = await launch('Improve the handoff card');
    t3.step(threadId, { type: 'file_change', text: 'apps/web/src/Handoff.tsx' });
    await pass();
    const call = await jobClient();

    // Queue a follow-up message without wiping the running turn's steps.
    const queuedRes = await call(api.conversations.handoffSend, {
      handoffId: threadId,
      text: 'Also test dark mode',
      mode: 'queue',
    });
    expect(queuedRes.statusCode).toBe(200);
    const queuedBody = queuedRes.json() as {
      handoffs: { id: string; queued?: { id: string; text: string }[] }[];
    };
    const queuedItem = queuedBody.handoffs.find((h) => h.id === threadId)?.queued?.[0];
    expect(queuedItem?.text).toBe('Also test dark mode');
    if (!queuedItem) throw new Error('expected queued item');

    // Edit the queued message.
    const editRes = await call(api.conversations.handoffQueue, {
      handoffId: threadId,
      action: 'edit',
      queuedRunId: queuedItem.id,
      text: 'Check both light and dark mode',
    });
    expect(editRes.statusCode).toBe(200);
    expect(
      (editRes.json() as { handoffs: { id: string; queued?: { text: string }[] }[] }).handoffs.find(
        (h) => h.id === threadId,
      )?.queued?.[0]?.text,
    ).toBe('Check both light and dark mode');

    // Read remote activity + queue through the box.
    const actRes = await call(api.conversations.handoffActivity, undefined, { handoffId: threadId });
    expect(actRes.statusCode).toBe(200);
    expect(actRes.json()).toMatchObject({
      handoffId: threadId,
      queued: [expect.objectContaining({ text: 'Check both light and dark mode' })],
    });

    // Promote the queued message to steer now, then queue another and cancel it.
    const targetRunId = t3.threads.get(threadId)?.runs.at(-1);
    const promoteRes = await call(api.conversations.handoffQueue, {
      handoffId: threadId,
      action: 'promote',
      queuedRunId: queuedItem.id,
    });
    expect(promoteRes.statusCode).toBe(200);
    expect(t3.calls.filter((c) => c.name === 't3_queue').at(-2)?.args).toMatchObject({
      action: 'promote_to_steer',
      queuedRunId: queuedItem.id,
      targetRunId,
    });

    const q2Res = await call(api.conversations.handoffSend, {
      handoffId: threadId,
      text: 'Temporary note',
      mode: 'queue',
    });
    const q2Id = (q2Res.json() as { handoffs: { id: string; queued?: { id: string }[] }[] }).handoffs.find(
      (h) => h.id === threadId,
    )?.queued?.[0]?.id;
    if (!q2Id) throw new Error('expected second queued item id');
    const cancelRes = await call(api.conversations.handoffQueue, {
      handoffId: threadId,
      action: 'cancel',
      queuedRunId: q2Id,
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(
      (cancelRes.json() as { handoffs: { id: string; queued?: unknown[] }[] }).handoffs.find(
        (h) => h.id === threadId,
      )?.queued,
    ).toEqual([]);

    // Switch AI model live via t3_thread_configure.
    const cfgRes = await call(api.conversations.handoffConfigure, {
      handoffId: threadId,
      ai: { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh', fast: null },
    });
    expect(cfgRes.statusCode).toBe(200);
    expect(
      (cfgRes.json() as { handoffs: { id: string; program: string | null }[] }).handoffs.find(
        (h) => h.id === threadId,
      )?.program,
    ).toBe('Claude · claude-opus-5-5');
    expect(t3.calls.filter((c) => c.name === 't3_thread_configure').at(-1)?.args).toMatchObject({
      threadId,
      modelSelection: {
        instanceId: 'claudeAgent',
        model: 'claude-opus-5-5',
        options: { effort: 'xhigh' },
      },
    });

    // Restart turn via mode: 'restart'.
    const restartRes = await call(api.conversations.handoffSend, {
      handoffId: threadId,
      text: 'Start over with a simpler layout.',
      mode: 'restart',
    });
    expect(restartRes.statusCode).toBe(200);
    expect(t3.calls.filter((c) => c.name === 't3_thread_send').at(-1)?.args).toMatchObject({
      threadId,
      mode: 'restart',
    });

    // Stop the running job via t3_thread_interrupt.
    const stopRes = await call(api.conversations.handoffStop, {
      handoffId: threadId,
      reason: 'Wrong direction',
    });
    expect(stopRes.statusCode).toBe(200);
    expect(t3.calls.filter((c) => c.name === 't3_thread_interrupt').at(-1)?.args).toMatchObject({
      threadId,
      stop: true,
      reason: 'Wrong direction',
    });
    expect((await watchOf(threadId))?.status).toBe('interrupted');
    expect((await watchOf(threadId))?.state).toBe('idle');
    for (const w of await wakes()) await done(w.id);
  });
});

describe('required review evidence', () => {
  it('saves the verdicts for the watch and leaves machine-readable lines out of Chat', async () => {
    const a = await turn({ trigger: 'dm' });
    const started = await a.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Review a fix',
      message: 'Fix the title.',
      finishLine: 'pr',
    });
    await a.end();
    const threadId = JSON.parse(started.content).threadId as string;
    await db()
      .update(t3Watches)
      .set({ reviews: { required: ['codex/one'] }, goOn: true })
      .where(eq(t3Watches.threadId, threadId));
    const proof = { revision: '1'.repeat(40), verdicts: { 'codex/one': 'fail' } };
    t3.finish(threadId, 'The reviewer found a problem.\nWhombat reviews: ' + JSON.stringify(proof));
    await pass();
    expect(await watchOf(threadId)).toMatchObject({ reviews: { proof }, goOn: false });
    expect((await watchOf(threadId))?.goAheadSince).not.toBeNull();
    expect((await toldOf(threadId))?.plan).toBe(true);
    expect((await resultsOf(threadId))[0]?.text).toBe('The reviewer found a problem.');
  });
});
